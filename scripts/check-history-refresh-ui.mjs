// Exercise the real WASM readers with synthetic IPC. No native clipboard, data
// store or permissions are involved. Run after building apps/desktop/dist.
import assert from 'node:assert/strict';
import { withCompiledUiTest } from './compiled-ui-test.mjs';

await withCompiledUiTest(async ({ page, evaluate, waitFor, fixture }) => {
  await page('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 248, deviceScaleFactor: 1, mobile: false,
  });
  await page('Page.navigate', { url: fixture + '/?fixture=visual&window_role=main' });
  await waitFor(`document.querySelectorAll('.clip-card').length === 8 &&
    document.querySelector('.kind-image .card-media') && document.querySelector('[data-drop-board]')`);
  await evaluate(`(() => {
    const invoke = window.__TAURI__.core.invoke;
    const f = window.historyTest = {
      reads: 0, facets: 0, boards: 0, counts: 0, status: 0, running: 0, peak: 0, requests: [],
      setHidden(hidden) {
        Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
        document.dispatchEvent(new Event('visibilitychange'));
      },
      input(text) {
        const box = document.querySelector('#history-search');
        box.focus();
        box.value = text;
        box.dispatchEvent(new Event('input', { bubbles: true }));
      },
    };
    window.__TAURI__.core.invoke = async (command, args) => {
      if (command === 'history_revision' && f.revision) {
        f.probes++;
        return [...f.revision];
      }
      if (command === 'list_history') {
        f.reads++;
        if (f.holdRead) {
          f.holdRead = false;
          const snapshot = await invoke(command, args);
          await new Promise(resolve => { f.releaseOld = resolve; });
          return snapshot;
        }
      }
      if (command === 'rename_clip') {
        const row = window.sourceIconFixture.clips.find(item => item.id === args.request.clip_id);
        row.title = args.request.title;
        return null;
      }
      if (command === 'list_pinboard_tabs') f.boards++;
      if (command === 'list_pinboards') f.counts++;
      if (command === 'capture_status') f.status++;
      if (command === 'list_search_facets') f.facets++;
      if (command === 'search_history') {
        f.requests.push(args.request.text);
        if (args.request.text === 'Documentation') {
          await new Promise(resolve => { f.release = resolve; });
        }
      }
      if (command === 'get_clip_thumbnail') {
        f.peak = Math.max(f.peak, ++f.running);
        try {
          await new Promise(resolve => setTimeout(resolve, 60));
          return await invoke(command, args);
        } finally {
          f.running--;
        }
      }
      return invoke(command, args);
    };
  })()`);
  await waitFor('historyTest.reads >= 2 && historyTest.boards >= 1 && historyTest.status >= 1');
  assert.equal(await evaluate('historyTest.counts'), 0, 'tab refresh skips membership counts');
  assert.equal(await evaluate('historyTest.facets'), 0, 'closed filters do no aggregate reads');
  await evaluate(`document.querySelector('.filter-toggle').click()`);
  await waitFor('historyTest.facets === 1');
  await evaluate(`document.querySelector('.filter-toggle').click()`);

  // While the rail is hidden, even a native capture notification should not
  // restart periodic history work. A visibility change wakes all readers.
  const counts = '[historyTest.reads, historyTest.boards, historyTest.status, historyTest.facets]';
  await evaluate(`historyTest.setHidden(true);
    window.sourceIconFixture.clips[0].title = 'Updated while hidden';
    window.dragEventFixture.emit('history-changed', {clipIds: []});`);
  const hidden = await evaluate(counts);
  await evaluate('new Promise(resolve => setTimeout(resolve, 1200))');
  assert.deepEqual(await evaluate(counts), hidden);
  await evaluate('historyTest.setHidden(false)');
  await waitFor(`document.querySelector('.card-title')?.textContent === 'Updated while hidden'`);
  await waitFor(`historyTest.boards > ${hidden[1]} && historyTest.status > ${hidden[2]}`);

  // Unannounced external changes still reach the UI through reconciliation.
  await evaluate(`window.sourceIconFixture.clips[0].title = 'Background edit'`);
  await waitFor(`document.querySelector('.card-title')?.textContent === 'Background edit'`);
  // Keep an old native result in flight until a rename has committed.
  await evaluate(`historyTest.holdRead = true;
    window.dragEventFixture.emit('history-changed', {clipIds: []})`);
  await waitFor('!!historyTest.releaseOld');
  await evaluate(`document.querySelector('.clip-card').click();
    window.copyrailDispatchKey('r', false, true)`);
  await waitFor(`document.querySelector('.content-title-field input')`);
  await evaluate(`(() => {
    const title = document.querySelector('.content-title-field input');
    title.value = 'New title';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.save-content').click();
  })()`);
  await waitFor(`document.querySelector('.card-title').textContent === 'New title'`);
  await evaluate(`(() => {
    historyTest.reverted = false;
    historyTest.observer = new MutationObserver(() => {
      if (document.querySelector('.card-title')?.textContent !== 'New title') historyTest.reverted = true;
    });
    historyTest.observer.observe(document.querySelector('.card-track'),
      { subtree: true, childList: true, characterData: true });
    historyTest.beforeRelease = historyTest.reads;
    historyTest.releaseOld();
  })()`);
  await waitFor('historyTest.reads > historyTest.beforeRelease');
  await evaluate('historyTest.observer.disconnect()');
  assert.equal(await evaluate('historyTest.reverted'), false, 'a stale response cannot undo a rename');
  await evaluate(`historyTest.input('Documentation')`);
  await waitFor('!!historyTest.release');
  await evaluate(`historyTest.input('R'); historyTest.input('Ru'); historyTest.input('Rust')`);
  await waitFor(`!document.querySelector('.clip-card')`);
  await evaluate('historyTest.release()');
  await waitFor(`document.querySelector('.card-title')?.textContent === 'Rust code'`);
  assert.equal(await evaluate(`document.querySelectorAll('.clip-card').length`), 1);
  assert.deepEqual(await evaluate('historyTest.requests.slice(0, 2)'), ['Documentation', 'Rust']);
  assert.equal(await evaluate('document.activeElement.id'), 'history-search');

  // A media-heavy page should fill promptly without one native worker per row.
  await evaluate(`(() => {
    const clips = window.sourceIconFixture.clips;
    const image = clips[2];
    clips.splice(0, clips.length, ...Array.from({length: 20}, (_, index) => ({
      ...image, id: '00000000-0000-4000-8000-' + String(500 + index).padStart(12, '0'),
      content_hash: Array(32).fill(index),
    })));
    historyTest.input('');
  })()`);
  await waitFor(`document.querySelectorAll('.card-media').length === 20 && historyTest.running === 0`);
  assert.equal(await evaluate('historyTest.peak'), 4);
  await evaluate(`window.heldImage = document.querySelector('.card-media');
    window.nextRead = historyTest.reads + 2;`);
  await waitFor('historyTest.reads >= window.nextRead');
  assert.ok(await evaluate(`window.heldImage === document.querySelector('.card-media')`));
  // Revisions are measured *before* the baseline read. Further polls
  // can skip the entire IPC page, then either kind of write must invalidate it.
  await evaluate('historyTest.revision = [1, 1]; historyTest.probes = 0');
  await waitFor('historyTest.probes >= 2');
  const baseline = await evaluate('historyTest.reads');
  await waitFor('historyTest.probes >= 4');
  assert.equal(await evaluate('historyTest.reads'), baseline);
  await evaluate(`document.querySelectorAll('.clip-card')[2].click()`);
  await waitFor(`document.querySelectorAll('.clip-card')[2].getAttribute('aria-selected') === 'true'`);
  await evaluate(`document.querySelector('.pinboard.active').click()`);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.clip-card[aria-selected="true"]'),
    card => card === document.querySelector('.clip-card'))`), [true], 'reselect the first card immediately');
  assert.equal(await evaluate('historyTest.reads'), baseline, 'reactivation uses the loaded page');
  for (const index of [0, 1]) {
    await evaluate(`window.sourceIconFixture.clips[0].title = 'Changed ${index}'; historyTest.revision[${index}]++;`);
    await waitFor(`document.querySelector('.card-title')?.textContent === 'Changed ${index}'`);
  }
  await evaluate(`window.sourceIconFixture.clips[0].title = 'Explicit event';
    window.dragEventFixture.emit('history-changed', {clipIds: []});`);
  await waitFor(`document.querySelector('.card-title')?.textContent === 'Explicit event'`);
  console.log('History refresh checks passed for visibility, fallback, search races and bounded media requests.');
});
