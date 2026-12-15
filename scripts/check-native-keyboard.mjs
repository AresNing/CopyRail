// Run only an isolated debug build with synthetic clips and no paste permission.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

execFileSync('cargo', ['build', '--locked', '-p', 'pasters-desktop',
  '--no-default-features', '--features', 'tauri/custom-protocol'], { stdio: 'inherit' });

for (const layout of [[], ['--compact']]) {
  const temp = mkdtempSync(join(tmpdir(), 'copyrail-keyboard-'));
  let result;
  try {
    result = spawnSync('target/debug/pasters-desktop', ['--native-ui-test', ...layout], {
      encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL',
      env: { ...process.env, TMPDIR: temp, COPYRAIL_KEYBOARD_TEST: '1' },
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  assert.ifError(result.error);
  const log = result.stderr;
  assert.equal(result.status, 0, log.slice(-2000));
  assert.ok(log.includes('Native UI test layout: compact=' + Boolean(layout.length) + ' pdf=false'));
  assert.equal(log.match(/^Native UI test denied command: restore_clip$/gm)?.length, 1);
  assert.match(log, /^Native rail keyboard passed$/m);
  console.log('AppKit keyboard passed', layout.length ? 'compact' : 'expanded');
}
