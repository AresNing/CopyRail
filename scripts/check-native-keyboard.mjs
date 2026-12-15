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
  const mode = layout.length ? 'compact' : 'expanded';
  const log = result.stderr ?? '';
  const context = [
    `Native keyboard (${mode}) status=${result.status} signal=${result.signal}`,
    result.error?.message,
    ...log.split(/\r?\n/).filter(line => /Native UI test|Native rail keyboard|Keyboard state|CopyRail could not/.test(line)).slice(-20),
  ].filter(Boolean).join('\n');
  if (result.error || result.status !== 0 || !log.includes('Native rail keyboard passed')
      || log.includes('Native rail keyboard failed:')) {
    throw new Error(context + '\n' + log.slice(-2000));
  }
  assert.ok(log.includes('Native UI test layout: compact=' + Boolean(layout.length) + ' pdf=false'), context);
  console.log('AppKit keyboard passed', mode);
}
