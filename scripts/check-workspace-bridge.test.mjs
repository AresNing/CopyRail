import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../apps/desktop/workspace.js', import.meta.url), 'utf8');

function bridge() {
  let id = 0;
  const frames = new Map();
  const timers = new Map();
  const window = {};
  const input = {};
  const dialog = {
    contains: element => element === input,
    focus(options) {
      assert.equal(options.preventScroll, true);
      document.activeElement = dialog;
    },
  };
  const document = { querySelector: () => dialog, activeElement: null };
  runInNewContext(source, {
    window, document,
    requestAnimationFrame: callback => frames.set(++id, callback) && id,
    cancelAnimationFrame: key => frames.delete(key),
    setTimeout: (callback, delay) => {
      assert.equal(delay, 120);
      timers.set(++id, callback);
      return id;
    },
    clearTimeout: key => timers.delete(key),
  });
  function tick(queue) {
    const [[key, callback]] = queue;
    queue.delete(key);
    callback();
  }
  return { window, document, input, dialog, frames, timers, tick };
}

test('visible workspace waits two frames, cancels the timeout and preserves input focus', async () => {
  const { window, document, input, frames, timers, tick } = bridge();
  const painted = window.copyrailWorkspacePaint();
  tick(frames);
  assert.equal(document.activeElement, null);
  document.activeElement = input;
  tick(frames);
  await painted;
  assert.equal(document.activeElement, input);
  assert.equal(frames.size + timers.size, 0);
});

test('a hidden workspace cancels either suspended frame when the timeout wins', async () => {
  for (const afterFirstFrame of [false, true]) {
    const { window, document, dialog, frames, timers, tick } = bridge();
    const painted = window.copyrailWorkspacePaint();
    if (afterFirstFrame) tick(frames);
    tick(timers);
    await painted;
    assert.equal(dialog.tabIndex, -1);
    assert.equal(document.activeElement, dialog);
    assert.equal(frames.size + timers.size, 0);
  }
});
