// Production WASM with synthetic conflicts and an isolated browser profile.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { withCompiledUiTest } from './compiled-ui-test.mjs';

await withCompiledUiTest(async ({ page, evaluate, waitFor, fixture, screenshot, browser, artifacts }) => {
  await page('Emulation.setDeviceMetricsOverride', { width: 1440, height: 248, deviceScaleFactor: 1, mobile: false });
  await page('Page.navigate', { url: `${fixture}/?fixture=shared-conflicts` });
  await waitFor(`document.querySelector('.settings-button')`);
  await evaluate(`document.querySelector('.settings-button').click()`);
  await waitFor('window.previewFrameFixture.open');
  await page('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor(`document.querySelector('.workspace-ready .settings-nav')`);
  await evaluate(`document.querySelector('.settings-nav button:last-child').click()`);
  await waitFor(`document.querySelector('[data-settings-page="advanced"]:not([hidden])')`);
  await waitFor(`document.querySelectorAll('[aria-label="共享内容冲突"] article').length === 3`);
  await evaluate(`(() => {
    const version = document.querySelector('.shared-conflict-version');
    version.open = true; version.querySelector('summary').focus();
    version.scrollIntoView({ block: 'center' });
  })()`);
  // The 2-second status polling must not recreate unchanged keyed cards or
  // collapse their open previews / move keyboard focus.
  await evaluate(`new Promise(r => setTimeout(r, 2300))`);
  assert.equal(await evaluate(`document.querySelector('.shared-conflict-version').open && document.activeElement === document.querySelector('.shared-conflict-version summary')`), true);
  assert.equal(await evaluate(`document.querySelector('.shared-conflict-version p').textContent.includes('<img') && !document.querySelector('.shared-conflict-version img')`), true);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('[aria-label="共享内容冲突"] article'))[1].querySelectorAll('button:disabled').length`), 3);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('[aria-label="共享内容冲突"] article')).every(card => card.scrollWidth <= card.clientWidth + 1)`), true);
  for (const theme of ['light', 'dark']) {
    await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await screenshot(`shared-conflicts-${theme}.png`);
  }
  await evaluate(`document.querySelector('[aria-label="共享内容冲突"] article .shared-conflict-actions button:nth-child(2)').click()`);
  await waitFor(`document.querySelector('[aria-label="共享内容冲突"] article').getAttribute('aria-busy') === 'true'`);
  assert.equal(await evaluate(`document.querySelector('[aria-label="共享内容冲突"] article').querySelectorAll('button:disabled').length`), 3);
  await waitFor(`document.querySelectorAll('[aria-label="共享内容冲突"] article').length === 2`);
  assert.equal(await evaluate(`document.body.textContent.includes('选择已保存并加入共享待发送队列')`), true);
  await evaluate(`Array.from(document.querySelectorAll('[aria-label="共享内容冲突"] article'))[1].querySelector('button').click()`);
  await waitFor(`document.body.textContent.includes('未覆盖任何内容') && document.body.textContent.includes('另一端刚刚编辑，需重新选择')`);
  await evaluate(`Array.from(document.querySelectorAll('[aria-label="共享内容冲突"] article'))[1].querySelector('button').click()`);
  await waitFor(`document.querySelectorAll('[aria-label="共享内容冲突"] article').length === 1`);
  assert.equal(await evaluate(`document.querySelector('[aria-label="共享内容冲突"] article').textContent.includes('只读共享板')`), true);
  console.log(JSON.stringify({ result: 'passed', browser, checks: ['compiled UI', 'preview text escaping', 'polling focus preservation', 'read-only buttons', 'busy buttons', 'choice request and removal', 'stale preview refresh and retry', 'no horizontal card overflow'], screenshots: ['shared-conflicts-light.png', 'shared-conflicts-dark.png'].map(name => join(artifacts, name)), nativeEndToEnd: false }));
});
