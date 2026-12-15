// Actual compiled UI at adjacent AppKit-aligned viewport sizes. No native
// placement or original Paste comparison is implied by these measurements.
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { withCompiledUiTest } from './compiled-ui-test.mjs';
const root = new URL('../apps/desktop/dist/', import.meta.url);
const fingerprint = async () => Object.fromEntries(await Promise.all((await readdir(root)).filter(n => /\.(wasm|css|js|html)$/.test(n)).sort().map(async n => [n, createHash('sha256').update(await readFile(new URL(n, root))).digest('hex')])));
const assets = await fingerprint();
await withCompiledUiTest(async ({ page, evaluate, waitFor, fixture, screenshot, browser, artifacts }) => {
  const results = [];
  const key = async (key, code, virtual) => {
    await page('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: virtual });
    await page('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: virtual });
  };
  for (const scale of [1, 2]) {
    await page('Emulation.setDeviceMetricsOverride', { width: 1440, height: 248, deviceScaleFactor: scale, mobile: false });
    await page('Page.navigate', { url: `${fixture}/?fixture=visual` });
    await waitFor(`document.querySelectorAll('.clip-card').length===8`);
    await evaluate(`document.querySelector('.kind-text').click()`);
    const metrics = () => evaluate(`(() => {
      const card=document.querySelector('.kind-text'), title=card.querySelector('.card-title');
      const r=card.getBoundingClientRect(), s=getComputedStyle(card), t=getComputedStyle(title);
      return {width:r.width,height:r.height,font:t.fontSize,lineHeight:t.lineHeight,transform:s.transform,
        active:document.querySelector('.keyboard-active')?.dataset.dropClip,
        count:document.querySelectorAll('.clip-card').length};
    })()`);
    const before = await metrics();
    assert.equal(before.width, 196);
    for (const [width, phase] of [[1439, 'resize'], [1440, 'ready'], [1439, 'blur']]) {
      await key(' ', 'Space', 32);
      await waitFor(`document.querySelector('.preview-text') && window.previewFrameFixture.open`);
      const calls = await evaluate('window.previewFrameFixture.calls.length');
      await page('Emulation.setDeviceMetricsOverride', { width: width===1439?959:960, height: 759, deviceScaleFactor: scale, mobile: false });
      // Keep the immediate resize race, and also exercise Escape after the
      // preview receives focus and after the browser drops it to the body.
      if (phase !== 'resize') {
        await waitFor(`document.activeElement?.matches('.workspace-ready > .preview-overlay')`);
      }
      if (phase === 'blur') {
        await evaluate('document.activeElement.blur()');
        assert.equal(await evaluate('document.activeElement === document.body'), true);
      }
      await key('Escape', 'Escape', 27);
      await waitFor(`!document.querySelector('.preview-overlay')`);
      await waitFor(`!window.previewFrameFixture.open`);
      await waitFor(`document.activeElement?.id==='history-results'`);
      assert.deepEqual(await evaluate(`window.previewFrameFixture.calls.slice(${calls})`), [false], phase);
      await page('Emulation.setDeviceMetricsOverride', { width, height: 248, deviceScaleFactor: scale, mobile: false });
      await waitFor(`window.innerWidth===${width}`);
      const after = await metrics();
      assert.deepEqual(after, before, 'native grid changes must not resize cards, typography, selection or data');
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true);
      results.push({ scale, width, phase, card: after });
    }
    await screenshot(`window-grid-${scale}x.png`);
  }
  assert.deepEqual(await fingerprint(), assets);
  const report = { result: 'passed', browser, nativeEndToEnd: false, assetSha256: assets, results };
  await writeFile(join(artifacts, 'window-grid-report.json'), JSON.stringify(report, null, 2)+'\n');
  console.log(JSON.stringify(report));
});
