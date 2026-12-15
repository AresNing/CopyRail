// Build from a fresh source snapshot. A failed check must leave the installed
// app and all pre-existing build directories untouched.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, unlink,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readProcesses, safePath } from './maintain-artifacts.mjs';
import { ensureBuildEnvironment } from './prepare-local-qa.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appName = 'CopyRail.app';
const executable = 'Contents/MacOS/pasters-desktop';
const identity = 'io.pasters.desktop';

function run(cwd, command, ...args) {
  execFileSync(command, args, { cwd, stdio: 'inherit' });
}

export function ensureBuildTools(tools, setup, execute = execFileSync) {
  for (const [command, args, crate, version, supported] of [
    ['trunk', ['--version'], 'trunk', '0.21.14', /^trunk v?0\.21\.14$/i],
    ['cargo', ['tauri', '--version'], 'tauri-cli', '^2', /^(?:cargo-tauri|tauri(?:-cli)?) v?2\.\d+\.\d+$/i],
  ]) {
    // Probe the same command used by the release build, including Cargo's subcommand lookup.
    const probe = () => {
      try { return execute(command, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
      catch { return 'unavailable'; }
    };
    let found = probe();
    if (!supported.test(found) && setup) {
      execute('cargo', ['install', '--root', tools, '--locked', '--version', version, crate],
        { cwd: root, stdio: 'inherit' });
      found = probe();
    }
    assert.ok(supported.test(found), `Expected ${crate} ${version}, found ${found}` +
      (setup ? '. Check your PATH.' : '. Run with --setup.'));
  }
}

function metadata(command, ...args) {
  return JSON.parse(execFileSync(command, args, { encoding: 'utf8', timeout: 15_000 }));
}

async function checkIdentity(app) {
  const path = join(app, 'Contents/Info.plist');
  assert.ok((await safePath(app, path))?.isFile(), 'Missing bundle metadata');
  const info = metadata('/usr/bin/plutil', '-convert', 'json', '-o', '-', path);
  assert.equal(info.CFBundleIdentifier, identity);
  assert.equal(info.CFBundleExecutable, 'pasters-desktop');
  assert.ok((await safePath(app, join(app, executable)))?.isFile(), 'Missing executable');
  return info;
}

export function checkBuild(plist, info, version) {
  assert.equal(plist.CFBundleShortVersionString, version);
  assert.equal(plist.LSMinimumSystemVersion, '13.0');
  assert.equal(info.formatVersion, 1);
  assert.equal(info.appIdentifier, identity);
  assert.equal(info.productName, 'CopyRail');
  assert.equal(info.version, version);
  assert.equal(info.debugBuild, false);
  assert.equal(info.cloudTransportCompiled, false);
}

async function verify(app, version) {
  const plist = await checkIdentity(app);
  run(root, '/usr/bin/codesign', '--verify', '--deep', '--strict', app);
  const binary = join(app, executable);
  assert.equal(execFileSync('/usr/bin/lipo', ['-archs', binary], { encoding: 'utf8' }).trim(), 'arm64');
  // This mode exits before constructing any windows, capture service or store.
  checkBuild(plist, metadata(binary, '--build-info'), version);
  return createHash('sha256').update(await readFile(binary)).digest('hex');
}

export async function replaceApp(source, destination, version, {
  verifyBundle = verify, inspect = checkIdentity, processes = readProcesses, checkSources, move = rename,
} = {}) {
  const parent = dirname(destination);
  assert.equal(destination, join(parent, appName));
  const prior = await safePath(parent, destination);
  if (prior) {
    assert.ok(prior.isDirectory());
    await inspect(destination);
  }
  const stage = await mkdtemp(join(parent, '.copyrail-update-'));
  const candidate = join(stage, appName);
  const backup = join(stage, 'previous.app');
  const checkPrior = entry => {
    assert.ok(entry?.dev === prior?.dev && entry?.ino === prior?.ino && entry?.mtimeMs === prior?.mtimeMs,
      'Installation changed during update');
  };
  let moved = false;
  let keepCandidate = false;
  try {
    await cp(source, candidate, { recursive: true, errorOnExist: true, force: false });
    const staged = await safePath(stage, candidate);
    assert.ok(staged?.isDirectory());
    const digest = await verifyBundle(candidate, version);
    await checkSources?.();
    // Stage on the destination volume. Never stop a running copy or replace
    // a directory changed by another installer while the checks were running.
    checkPrior(await safePath(parent, destination));
    if (prior) {
      assert.ok(!processes().some(({ executable: path }) => path.startsWith(destination + '/')),
        'Quit CopyRail before updating this copy');
      await move(destination, backup);
      moved = true;
      // A replacement between inspection and rename is somebody else's app.
      // Restore it through the normal rollback path before installing anything.
      checkPrior(await safePath(stage, backup));
    }
    await move(candidate, destination);
    const isStaged = entry => entry?.dev === staged.dev && entry.ino === staged.ino;
    try {
      assert.equal(await verifyBundle(destination, version), digest, 'Installed binary changed');
      assert.ok(isStaged(await safePath(parent, destination)), 'Another installer changed the application');
    } catch (error) {
      // Never remove somebody else's bundle on rollback. A concurrent
      // replacement must leave both that app and our prior backup intact.
      if (isStaged(await safePath(parent, destination))) {
        await move(destination, candidate);
        keepCandidate = true;
        if (!isStaged(await safePath(stage, candidate))) {
          if (await safePath(parent, destination)) throw error;
          await move(candidate, destination);
        }
        keepCandidate = false;
      }
      throw error;
    }
    moved = false;
    return digest;
  } catch (error) {
    if (moved && !(await safePath(parent, destination))) {
      await move(backup, destination);
      moved = false;
    }
    throw error;
  } finally {
    // A failed rollback must retain the last known working application.
    if (moved || keepCandidate) console.error('Application recovery files retained at', stage);
    else await rm(stage, { recursive: true, force: true });
  }
}

async function sourceDigest(project, work) {
  const files = execFileSync('git', [
    'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    'apps/desktop', 'crates', 'scripts', 'Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'rustfmt.toml',
    '.github/workflows/ci.yml', // Read by keyboard-lint.test.mjs inside the snapshot.
  ], { cwd: project, encoding: 'utf8' }).split('\0').filter(Boolean);
  const digest = createHash('sha256');
  for (const file of files.sort()) {
    const source = join(project, file);
    const entry = await safePath(project, source);
    if (!entry) continue; // A tracked file can be deleted in the working tree.
    assert.ok(entry.isFile(), file);
    const path = work ? join(work, file) : source;
    if (work) {
      await mkdir(dirname(path), { recursive: true });
      await copyFile(source, path, constants.COPYFILE_EXCL);
    }
    digest.update(file).update('\0').update(createHash('sha256').update(await readFile(path)).digest());
  }
  return digest.digest('hex');
}

export async function withSnapshot(project, operation) {
  const work = await mkdtemp(join(tmpdir(), 'copyrail-build-'));
  try {
    const digest = await sourceDigest(project, work);
    return await operation(work, async () => {
      assert.equal(await sourceDigest(project), digest, 'Source changed during build. Rebuild before installing.');
    });
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function build(work, destination, checkSources) {
  const scripts = (await readdir(join(work, 'scripts'))).sort();
  run(work, process.execPath, '--test', ...scripts.filter(n => n.endsWith('.test.mjs')).map(n => 'scripts/' + n));
  run(work, './scripts/build-release.sh', '--verify');
  run(work, process.execPath, 'scripts/check-native-keyboard.mjs');
  const checks = scripts.filter(name => /^check-.*-ui\.mjs$/.test(name));
  assert.ok(checks.length > 0, 'No compiled UI tests found');
  for (const name of checks) run(work, process.execPath, 'scripts/' + name);
  const config = JSON.parse(await readFile(join(work, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'));
  const app = join(work, 'target/release/bundle/macos', appName);
  run(work, '/usr/bin/codesign', '--force', '--deep', '--sign', '-', '--entitlements',
    'apps/desktop/src-tauri/CopyRail.release.entitlements', app);
  const digest = await replaceApp(app, destination, config.version, { checkSources });
  console.log(JSON.stringify({ app: destination, version: config.version, sha256: digest, uiChecks: checks.length }));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log('node scripts/update-local.mjs [--setup] [--install]\nBuild, verify and replace output/local/CopyRail.app. --install targets /Applications instead. --setup installs missing or incompatible build tools locally (Trunk 0.21.14, Tauri CLI 2.x) and adds the Rust WASM target. Quit the destination app first.');
    return;
  }
  assert.ok(args.every(a => ['--setup', '--install'].includes(a)) && args.length === new Set(args).size, 'Invalid options');
  assert.equal(process.platform, 'darwin');
  assert.equal(process.arch, 'arm64');
  assert.ok(Number(process.versions.node.split('.')[0]) >= 22, 'Node.js 22+ required');
  ensureBuildEnvironment(process.env);
  await access('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', constants.X_OK);
  const target = join(root, 'target');
  await safePath(root, target);
  await mkdir(target, { recursive: true });
  const lock = join(target, '.local-update.lock');
  // macOS shlock checks the recorded PID and reclaims abandoned locks.
  const existing = await safePath(root, lock);
  assert.ok(!existing || existing.isFile(), 'Unexpected update lock type');
  try {
    execFileSync('/usr/bin/shlock', ['-f', lock, '-p', String(process.pid)]);
  } catch (cause) {
    throw new Error('Cannot acquire update lock. Check for another CopyRail build.', { cause });
  }
  try {
    const tools = join(target, 'local-tools');
    await safePath(root, join(tools, 'bin'));
    process.env.PATH = [join(tools, 'bin'), join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin'), process.env.PATH].join(':');
    const setup = args.includes('--setup');
    if (setup) run(root, 'rustup', 'target', 'add', 'wasm32-unknown-unknown');
    ensureBuildTools(tools, setup);
    const parent = args.includes('--install') ? '/Applications' : join(root, 'output/local');
    if (!args.includes('--install')) {
      await safePath(root, parent);
      await mkdir(parent, { recursive: true });
    }
    await withSnapshot(root, (work, checkSources) => build(work, join(parent, appName), checkSources));
  } finally {
    if ((await readFile(lock, 'utf8')).trim() === String(process.pid)) await unlink(lock);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
