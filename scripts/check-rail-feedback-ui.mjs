// Exercise the compiled rail with synthetic clips. No system clipboard access.
import assert from 'node:assert/strict';
import { withCompiledUiTest } from './compiled-ui-test.mjs';

await withCompiledUiTest(async ({ page, evaluate, waitFor, fixture, screenshot }) => {
  const size = (width, height) => page('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  });
  const toggle = async index => {
    await evaluate(`document.querySelectorAll('.clip-card')[${index}].click()`);
    for (const type of ['keyDown', 'keyUp']) {
      await page('Input.dispatchKeyEvent', {
        type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 4,
      });
    }
  };
  const positions = `Array.from(document.querySelectorAll('.clip-card'), card =>
    card.querySelector('.queue-position')?.textContent.trim() ?? null).slice(0, 3)`;
  for (const [theme, locale] of [['light', 'zh-CN'], ['dark', 'en']]) {
    await page('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: theme }],
    });
    for (const height of [248, 191, 148]) {
      await size(720, height);
      const compact = height === 148;
      await page('Page.navigate', {
        url: `${fixture}/?fixture=visual&system_locale=${locale}&compact=${Number(compact)}`,
      });
      await waitFor(`document.querySelectorAll('.clip-card').length === 8 &&
        document.documentElement.lang === '${locale}' &&
        !!document.querySelector('.paste-shell.compact') === ${compact}`);

      // Queue order must be independent of card order, even with the footer hidden.
      await toggle(2);
      await toggle(0);
      await toggle(1);
      await waitFor(`document.querySelector('.stack-button strong')?.textContent === '3'`);
      assert.deepEqual(await evaluate(positions), ['2', '3', '1']);
      const firstLabel = locale === 'en' ? 'Paste queue position 2' : '顺序粘贴第 2 项';
      assert.equal(await evaluate(`document.querySelector('.queue-position').getAttribute('aria-label')`), firstLabel);
      assert.ok(await evaluate(`Array.from(document.querySelectorAll('.queue-position')).every(badge => {
        const bounds = badge.getBoundingClientRect();
        const header = badge.closest('.card-header').getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0 && bounds.top >= header.top &&
          bounds.bottom <= header.bottom && bounds.right <= header.right;
      })`), 'queue indicators must remain visible inside the card header');
      assert.ok(await evaluate(`Array.from(document.querySelectorAll('.clip-card')).every(card => {
        const track = card.closest('.card-track').getBoundingClientRect();
        const rect = card.getBoundingClientRect();
        const title = card.querySelector('.card-title').getBoundingClientRect();
        const content = card.querySelector('.card-content').getBoundingClientRect();
        return rect.bottom <= track.bottom && title.bottom <= content.bottom;
      })`), 'resizing cannot crop cards or titles');
      if (!compact) {
        assert.ok(await evaluate(`Array.from(document.querySelectorAll('.stack-toggle')).every(button =>
          button.offsetWidth >= 24 && button.offsetHeight >= 24)`));
      }
      const dismiss = await evaluate(`(() => {
        const button = document.querySelector('.rail-dismiss');
        const r = button.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        return { x, y, label: button.getAttribute('aria-label'),
          reachable: document.elementFromPoint(x, y) === button && r.right <= innerWidth &&
            r.left >= document.querySelector('.toolbar-actions').getBoundingClientRect().right };
      })()`);
      assert.equal(dismiss.label, locale === 'en' ? 'Hide CopyRail' : '隐藏 CopyRail');
      assert.ok(dismiss.reachable, 'dismiss stays clickable even with a populated queue');
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page('Input.dispatchMouseEvent', { type, x: dismiss.x, y: dismiss.y, button: 'left', clickCount: 1 });
      }
      await waitFor(`window.workspaceFixture.calls.filter(c => c.command === 'hide_window').length === 1`);
      assert.deepEqual(await evaluate(positions), ['2', '3', '1']);
      await screenshot(`rail-feedback-${theme}-${height}.png`);
      await toggle(0);
      assert.deepEqual(await evaluate(positions), [null, '2', '1']);
      await evaluate(`document.querySelector('.stack-button').click()`);
      await waitFor(`!document.querySelector('.queue-position')`);
      await evaluate(`document.querySelector('#history-search').focus()`);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.search-wrap')).outlineStyle`), 'solid');
    }
  }

  // An overflowing tab row must respond to a real horizontal wheel gesture.
  await page('Page.navigate', { url: `${fixture}/?fixture=pinboards&many_boards=1&compact=1` });
  await waitFor(`document.querySelectorAll('[data-drop-board]').length === 80`);
  const point = await evaluate(`(() => {
    const r = document.querySelector('.pinboards').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await page('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: 240, deltaY: 0 });
  await waitFor(`document.querySelector('.pinboards').scrollLeft > 0`);
  await evaluate(`document.querySelector('.organize-button').click()`);
  await waitFor(`document.querySelectorAll('.pin-menu button').length === 80`);
  assert.ok(await evaluate(`(() => {
    const menu = document.querySelector('.pin-menu');
    menu.scrollTop = menu.scrollHeight;
    const last = menu.querySelector('button:last-child').getBoundingClientRect();
    return menu.getBoundingClientRect().bottom <= innerHeight && last.bottom <= innerHeight;
  })()`), 'the last item in an overflowing menu must be reachable on a compact rail');
  console.log('Rail feedback passed for both languages, normal/short/compact layouts, queue order, search focus and horizontal scrolling.');
});
