// Injected by the router into the editor's HTML documents (see router.py).
// Tells the machine that a person is using the editor: one POST when there is
// input, at most once every 15 s, and nothing at all while the page is idle.
(function () {
  if (window.__gcActivity) return;
  window.__gcActivity = true;

  var INTERVAL_MS = 15000;
  var last = 0;

  function report() {
    var now = Date.now();
    // now < last: the clock was set back; do not go silent until it catches up.
    if (now >= last && now - last < INTERVAL_MS) return;
    last = now;
    try {
      fetch('/__gc/activity', { method: 'POST', keepalive: true, credentials: 'same-origin' })
        .catch(function () {});
    } catch (e) {
      // no fetch, or blocked by the page's policy: nothing to do
    }
  }

  // Capture phase: the editor stops propagation of many of these.
  ['keydown', 'pointerdown', 'wheel', 'paste'].forEach(function (type) {
    window.addEventListener(type, report, { capture: true, passive: true });
  });
})();
