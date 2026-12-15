import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

async function runScript(t, failure = '', script = 'build-release.sh', args = ['--verify']) {
  const dir = await mkdtemp(join(tmpdir(), 'copyrail-release-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, 'scripts');
  await mkdir(bin);
  await mkdir(join(dir, 'apps/desktop'), { recursive: true });
  for (const file of ['build-release.sh', 'dev.sh', 'trunk.sh', 'check.sh']) {
    await copyFile(new URL(file, import.meta.url), join(bin, file));
  }
  const stub = (name, body) => writeFile(join(bin, name), '#!/bin/sh\nset -eu\n' + body + '\n', { mode: 0o755 });
  await stub('uname', 'if [ "$1" = -s ]; then echo Darwin; else echo arm64; fi');
  await stub('rustup', 'echo "$BIN/cargo"');
  await stub('trunk', `
    [ "$(basename "$PWD")" = desktop ]
    echo "trunk $*" >> "$TRACE"
    case "$FAIL" in
      exit) exit 23 ;;
      signal) kill -TERM $$ ;;
    esac`);
  await stub('cargo', `
    echo "cargo $*" >> "$TRACE"
    if [ "$FAIL" = rust ] && [ "$1" = test ]; then exit 31; fi
    if [ "$FAIL" = private ]; then
      case "$*" in *native_private_*) exit 32 ;; esac
    fi`);
  const trace = join(dir, 'commands');
  const result = spawnSync(join(bin, script), args, {
    cwd: dir, encoding: 'utf8',
    env: { PATH: bin + ':/usr/bin:/bin', HOME: dir, BIN: bin, TRACE: trace, FAIL: failure },
  });
  assert.ifError(result.error);
  return { ...result, commands: (await readFile(trace, 'utf8')).trim().split('\n') };
}

test('release builds the frontend once and checks Rust and native previews before bundling', async t => {
  const { status, stderr, commands } = await runScript(t);
  assert.equal(status, 0, stderr);
  assert.deepEqual(commands.map(line => line.split(' ').slice(0, 2).join(' ')), [
    'trunk build', 'cargo fmt', 'cargo test', 'cargo clippy', 'cargo clippy',
    'cargo test', 'cargo run', 'cargo run', 'cargo run', 'cargo run', 'cargo tauri',
  ]);
  assert.match(commands[0], /--config Trunk.toml --release --locked/);
  assert.equal(commands[5], 'cargo test --locked -p paste-platform --lib native_private_ -- --ignored --test-threads=1');
  assert.deepEqual(commands.slice(6, 10).map(command => command.split('--example ')[1]), [
    'render_source_icons', 'render_pdf_previews', 'render_drag_previews', 'render_drop_feedback',
  ]);
  assert.match(commands.at(-1), /--config src-tauri\/tauri.release.conf.json --config \{"build":\{"beforeBuildCommand":""\}\} -- --no-default-features --locked$/);
});

for (const [failure, code] of [['exit', 23], ['signal', 143]]) {
  test(`Trunk ${failure} preserves status ${code} and stops before Rust and packaging`, async t => {
    const { status, stderr, commands } = await runScript(t, failure);
    assert.equal(status, code, stderr);
    assert.ok(stderr.includes(`Trunk build failed (status ${code})`), stderr);
    assert.equal(commands.length, 1);
    assert.match(commands[0], /^trunk build /);
  });
}

test('a failed Rust check still prevents packaging after a successful frontend build', async t => {
  const { status, stderr, commands } = await runScript(t, 'rust');
  assert.equal(status, 31, stderr);
  assert.match(commands.at(-1), /^cargo test /);
});

test('a failed private pasteboard check stops the local update before packaging', async t => {
  const { status, stderr, commands } = await runScript(t, 'private');
  assert.equal(status, 32, stderr);
  assert.match(commands.at(-1), /native_private_ -- --ignored --test-threads=1$/);
});

test('debug launch embeds the static UI and forwards isolated test arguments', async t => {
  const args = ['--native-ui-test', '--compact'];
  const { status, stderr, commands } = await runScript(t, '', 'dev.sh', args);
  assert.equal(status, 0, stderr);
  assert.deepEqual(commands, [
    'trunk build --config Trunk.toml --locked --skip-version-check',
    'cargo run -p pasters-desktop --no-default-features --features tauri/custom-protocol --locked -- --native-ui-test --compact',
  ]);
});
