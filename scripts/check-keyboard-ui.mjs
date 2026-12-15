// Compiled WASM and real browser input. No programmatic focus or value assignment.
import assert from 'node:assert/strict';
import { withCompiledUiTest } from './compiled-ui-test.mjs';

await withCompiledUiTest(async ({page, evaluate, waitFor, fixture}) => {
  const key = async (key, virtual) => {
    for (const type of ['keyDown','keyUp']) {
      await page('Input.dispatchKeyEvent', {type, key, code: key, windowsVirtualKeyCode: virtual});
    }
  };
  const active = i => `document.activeElement?.id === 'history-results' &&
    document.activeElement.getAttribute('aria-activedescendant') === document.querySelectorAll('.clip-card')[${i}]?.id`;
  for (const compact of [0, 1]) {
    await page('Emulation.setDeviceMetricsOverride', {width: 1100, height: compact ? 148 : 248, deviceScaleFactor: 1, mobile: false});
    await page('Page.navigate', {url: fixture + '/?fixture=visual&window_role=main&compact=' + compact});
    await waitFor(`document.querySelectorAll('.clip-card').length === 8 && ${active(0)}`);
    await key('ArrowRight', 39);
    await waitFor(active(1));
    await key('ArrowLeft', 37);
    await waitFor(active(0));
    await key('ArrowRight', 39);
    await waitFor(active(1));
    const id = await evaluate("document.querySelectorAll('.clip-card')[1].dataset.dropClip");
    await key('Enter', 13);
    await waitFor("window.previewEditFixture.calls.length === 1");
    const [call] = await evaluate("window.previewEditFixture.calls");
    assert.equal(call.command, 'restore_clip');
    assert.deepEqual(call.args.request, {clip_id:id, plain_text:false, paste:true});

    // Hold the saved position until after the user has clicked and typed.
    await evaluate(`(() => {
      const original = window.__TAURI__.core.invoke;
      window.__TAURI__.core.invoke = async (cmd, args) => {
        if (cmd === 'get_rail_opening') await new Promise(resolve => { window.resumeOpening = resolve; });
        return original(cmd, args);
      };
      window.dragEventFixture.emit('pasters-rail-opened', null);
    })()`);
    await waitFor("typeof window.resumeOpening === 'function'");
    const point = await evaluate(`(() => {
      const r = document.querySelector('#history-search').getBoundingClientRect();
      return {x:r.left + r.width/2, y:r.top + r.height/2};
    })()`);
    for (const type of ['mousePressed','mouseReleased']) {
      await page('Input.dispatchMouseEvent', {type, ...point, button:'left', clickCount:1});
    }
    await waitFor("document.activeElement?.id === 'history-search'");
    await page('Input.insertText', {text:'合成排版'});
    await evaluate('window.resumeOpening()');
    await waitFor("document.querySelectorAll('.clip-card').length === 1 && document.querySelector('.clip-card').textContent.includes('合成排版')");
    await page('Input.insertText', {text:'样本'});
    assert.equal(await evaluate("document.activeElement.value"), '合成排版样本');
    await key('ArrowLeft', 37);
    assert.equal(await evaluate("document.activeElement.selectionStart"), 5);
    assert.equal(await evaluate("window.previewEditFixture.calls.length"), 1);
  }
  console.log('Keyboard routing passed in expanded and compact rails');
});
