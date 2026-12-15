import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const native = file => source('apps/desktop/src-tauri/src/' + file + '.rs')
  .replace(/\/\/.*$/gm, '').replace(/\s+/g, '');

test('keyboard lint preserves target capture and WebView focus ordering', () => {
  const panel = native('native_panel');
  assert.match(panel, /can_become_key_window:true/);
  assert.doesNotMatch(panel, /\|=?NSWindowStyleMask::NonactivatingPanel/);
  const windows = native('window');
  const restore = windows.split('fnrestore_main_window(')[1]?.split('fnpresent_on_current_space(')[0];
  assert.match(restore, /remember_frontmost_application\(\).*present_on_current_space\(window\)/);
  const present = windows.split('fnpresent_on_current_space(')[1]?.split('#[cfg(not(')[0];
  assert.match(present, /native\.orderFrontRegardless\(\).*application\.activate\(\).*native\.makeKeyAndOrderFront\(None\).*\.get_webview\(window\.label\(\)\).*\.set_focus\(\)/);
});

test('keyboard lint keeps test input local to the isolated window', () => {
  const testCode = native('native_keyboard_test');
  assert.match(testCode, /native_test\.is_none\(\).*native\.isKeyWindow\(\).*native\.sendEvent\(/);
  assert.doesNotMatch(testCode, /CGEvent|generalPasteboard|\.post\(/);
  for (const file of ['check-keyboard-ui.mjs', 'check-native-keyboard.mjs']) {
    assert.ok(source('.github/workflows/ci.yml').includes('run: node scripts/' + file), file);
  }
});
