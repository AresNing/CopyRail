import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkBuild, ensureBuildTools, replaceApp, withSnapshot } from './update-local.mjs';

async function fixture(t) {
  const parent = await mkdtemp(join(tmpdir(), 'copyrail-update-test-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const source = join(parent, 'source');
  const installed = join(parent, 'CopyRail.app');
  await mkdir(source);
  await mkdir(installed);
  await writeFile(join(source, 'version'), 'new');
  await writeFile(join(installed, 'version'), 'old');
  const read = path => readFile(join(path, 'version'), 'utf8');
  const checks = {
    inspect: async path => assert.equal(await read(path), 'old'),
    processes: () => [],
    verifyBundle: read,
  };
  return { parent, source, installed, checks, read };
}

test('build identity, target, version and feature profile must agree', () => {
  const plist = { CFBundleShortVersionString: '1.1.0', LSMinimumSystemVersion: '13.0' };
  const build = { formatVersion: 1, productName: 'CopyRail', appIdentifier: 'io.pasters.desktop',
    version: '1.1.0', debugBuild: false, cloudTransportCompiled: false };
  checkBuild(plist, build, '1.1.0');
  for (const [key, value] of Object.entries({
    appIdentifier: 'io.pasters.localqa', productName: 'Other', formatVersion: 0,
    version: '1.0.0', debugBuild: true, cloudTransportCompiled: true,
  })) assert.throws(() => checkBuild(plist, { ...build, [key]: value }, '1.1.0'));
  assert.throws(() => checkBuild({ ...plist, LSMinimumSystemVersion: '14.0' }, build, '1.1.0'));
});

test('compatible build tools are reused and incompatible tools require setup', () => {
  const version = (trunk, tauri) => (command, args) => {
    if (command === 'trunk') return trunk;
    assert.deepEqual([command, ...args], ['cargo', 'tauri', '--version']);
    return tauri;
  };
  ensureBuildTools('tools', true, version('trunk 0.21.14\n', 'tauri-cli 2.11.0\n'));
  ensureBuildTools('tools', false, version('trunk 0.21.14', 'cargo-tauri 2.9.3'));
  for (const [trunk, tauri] of [
    ['trunk 0.21.140', 'tauri-cli 2.11.0'],
    ['trunk 0.21.14', 'tauri-cli 1.6.0'],
    ['trunk 0.21.14', 'tauri-cli 20.0.0'],
  ]) assert.throws(() => ensureBuildTools('tools', false, version(trunk, tauri)), /--setup/);
});

test('setup installs missing or incompatible tools locally and verifies the effective versions again', () => {
  const installed = [];
  const tools = 'target/local-tools';
  const execute = (command, args) => {
    if (args[0] === 'install') {
      assert.equal(command, 'cargo');
      assert.equal(args[args.indexOf('--root') + 1], tools);
      assert.ok(args.includes('--locked'));
      installed.push([args.at(-1), args[args.indexOf('--version') + 1]]);
    } else if (command === 'trunk') {
      if (!installed.length) throw Error('missing Trunk');
      return 'trunk 0.21.14';
    } else {
      assert.deepEqual([command, ...args], ['cargo', 'tauri', '--version']);
      return installed.length === 2 ? 'tauri-cli 2.11.0' : 'tauri-cli 1.6.0';
    }
  };
  ensureBuildTools(tools, true, execute);
  assert.deepEqual(installed, [['trunk', '0.21.14'], ['tauri-cli', '^2']]);
  assert.throws(() => ensureBuildTools(tools, true, command =>
    command === 'trunk' ? 'trunk 0.21.14' : 'tauri-cli 1.6.0'), /tauri.*1\.6\.0/);
});

test('replacement verifies the final app and removes the staged previous version', async t => {
  const { parent, source, installed, checks, read } = await fixture(t);
  assert.equal(await replaceApp(source, installed, 'new', checks), 'new');
  assert.equal(await read(installed), 'new');
  assert.deepEqual((await readdir(parent)).sort(), ['CopyRail.app', 'source']);
});

test('busy, unrelated and invalid installations remain intact', async t => {
  const { parent, source, installed, checks, read } = await fixture(t);
  for (const invalid of [
    { processes: () => [{ executable: join(installed, 'Contents/MacOS/pasters-desktop') }] },
    { checkSources: () => { throw Error('source changed'); } },
    { inspect: () => { throw Error('wrong identity'); } },
    { verifyBundle: () => { throw Error('invalid candidate'); } },
    { verifyBundle: path => path === installed ? 'corrupted' : 'new' },
    { verifyBundle: path => { if (path === installed) throw Error('invalid after move'); return 'new'; } },
  ]) {
    await assert.rejects(replaceApp(source, installed, 'new', { ...checks, ...invalid }));
    assert.equal(await read(installed), 'old');
    assert.deepEqual((await readdir(parent)).sort(), ['CopyRail.app', 'source']);
  }
});

test('a bundle swapped immediately before backup is restored instead of discarded', async t => {
  const { parent, source, installed, checks, read } = await fixture(t);
  const old = join(parent, 'moved');
  await assert.rejects(replaceApp(source, installed, 'new', {
    ...checks,
    async move(from, to) {
      if (from === installed) {
        await rename(installed, old);
        await mkdir(installed);
        await writeFile(join(installed, 'version'), 'concurrent');
      }
      await rename(from, to);
    },
  }), /Installation changed/);
  assert.equal(await read(installed), 'concurrent');
  assert.equal(await read(old), 'old');
  assert.deepEqual((await readdir(parent)).sort(), ['CopyRail.app', 'moved', 'source']);
});

test('rollback never deletes a bundle swapped after the final identity check', async t => {
  const { parent, source, installed, checks, read } = await fixture(t);
  await assert.rejects(replaceApp(source, installed, 'new', {
    ...checks,
    verifyBundle: path => path === installed ? 'corrupted' : 'new',
    async move(from, to) {
      if (from === installed && to.endsWith('/CopyRail.app')) {
        await rename(installed, join(parent, 'moved'));
        await mkdir(installed);
        await writeFile(join(installed, 'version'), 'concurrent');
      }
      await rename(from, to);
    },
  }), /Installed binary changed/);
  assert.equal(await read(installed), 'concurrent');
  const stage = (await readdir(parent)).find(name => name.startsWith('.copyrail-update-'));
  assert.equal(await read(join(parent, stage, 'previous.app')), 'old');
});

test('refuses symlink destinations before staging', async t => {
  const { source, installed, checks, read } = await fixture(t);
  await rm(installed, { recursive: true });
  await symlink(source, installed);
  await assert.rejects(replaceApp(source, installed, 'new', checks), /Symlink/);
  assert.equal(await read(source), 'new');
});

test('the build snapshot includes the keyboard lint workflow and detects changes to it', async t => {
  const { parent } = await fixture(t);
  execFileSync('git', ['init', '--quiet'], { cwd: parent });
  const workflow = '.github/workflows/ci.yml';
  await mkdir(join(parent, '.github/workflows'), { recursive: true });
  await writeFile(join(parent, workflow), 'name: checks');
  await withSnapshot(parent, async (work, checkSources) => {
    assert.equal(await readFile(join(work, workflow), 'utf8'), 'name: checks');
    await checkSources();
    await writeFile(join(parent, workflow), 'name: changed');
    await assert.rejects(checkSources(), /Source changed/);
  });
});

test('the snapshot includes new source, excludes stale build outputs and cleans up on failure', async t => {
  const { parent } = await fixture(t);
  execFileSync('git', ['init', '--quiet'], { cwd: parent });
  await mkdir(join(parent, 'apps/desktop/dist'), { recursive: true });
  await writeFile(join(parent, '.gitignore'), '/apps/desktop/dist/\n');
  await writeFile(join(parent, 'apps/desktop/new.rs'), 'source');
  await writeFile(join(parent, 'apps/desktop/dist/app.wasm'), 'stale');
  let directory;
  await assert.rejects(withSnapshot(parent, async (work, checkSources) => {
    directory = work;
    assert.deepEqual(await readdir(join(work, 'apps/desktop')), ['new.rs']);
    await mkdir(join(work, 'target'));
    await checkSources();
    await writeFile(join(parent, 'apps/desktop/new.rs'), 'changed');
    await assert.rejects(checkSources(), /Source changed/);
    await writeFile(join(parent, 'apps/desktop/new.rs'), 'source');
    await writeFile(join(parent, 'scripts.rs'), 'outside the build');
    await checkSources();
    await writeFile(join(parent, 'apps/desktop/extra.rs'), 'new');
    await assert.rejects(checkSources(), /Source changed/);
    throw Error('simulated check failure');
  }), /simulated check failure/);
  await assert.rejects(readdir(directory), { code: 'ENOENT' });
  assert.equal(await readFile(join(parent, 'apps/desktop/dist/app.wasm'), 'utf8'), 'stale');
});

test('a concurrent replacement survives a failed final verification with the backup intact', async t => {
  const { parent, source, installed, checks, read } = await fixture(t);
  await assert.rejects(replaceApp(source, installed, 'new', {
    ...checks,
    async verifyBundle(path) {
      if (path !== installed) return read(path);
      await rename(installed, join(parent, 'moved'));
      await mkdir(installed);
      await writeFile(join(installed, 'version'), 'concurrent');
      throw Error('verification interrupted');
    },
  }), /verification interrupted/);
  assert.equal(await read(installed), 'concurrent');
  const stage = (await readdir(parent)).find(name => name.startsWith('.copyrail-update-'));
  assert.equal(await read(join(parent, stage, 'previous.app')), 'old');
});

test('a first install also checks that the verified directory is still ours', async t => {
  const { parent, source, installed, checks, read } = await fixture(t);
  await rm(installed, { recursive: true });
  await assert.rejects(replaceApp(source, installed, 'new', {
    ...checks,
    async verifyBundle(path) {
      if (path === installed) {
        await rename(installed, join(parent, 'moved'));
        await mkdir(installed);
        await writeFile(join(installed, 'version'), 'concurrent');
      }
      return 'new';
    },
  }), /Another installer/);
  assert.equal(await read(installed), 'concurrent');
  assert.equal((await readdir(parent)).some(n => n.startsWith('.copyrail-update-')), false);
});
