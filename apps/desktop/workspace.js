// Owned window bridge; no clipboard access or application data is stored here.
window.copyrailWindowRole = function () {
  return window.__TAURI__?.window?.getCurrentWindow?.()?.label || window.__copyrailWorkspaceRole || 'embedded';
};
window.copyrailWorkspacePaint = function () {
  return new Promise(resolve => {
    // A hidden WKWebView can suspend either frame. Cancel the losing task
    // so reopening the window never drains a backlog of stale callbacks.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(finish);
    });
    const fallback = setTimeout(finish, 120);
    function finish() {
      cancelAnimationFrame(frame);
      clearTimeout(fallback);
      const dialog = document.querySelector('.auxiliary-workspace [role="dialog"]');
      if (dialog && !dialog.contains(document.activeElement)) {
        dialog.tabIndex = -1;
        dialog.focus({ preventScroll: true });
      }
      resolve();
    }
  });
};
window.copyrailDispatchKey = function (key, shift, meta) {
  document.querySelector('.paste-shell')?.dispatchEvent(new KeyboardEvent('keydown', {
    key, shiftKey: shift, metaKey: meta, bubbles: true, cancelable: true,
  }));
};
