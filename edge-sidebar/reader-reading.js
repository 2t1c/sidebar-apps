// Active reading time in the Reader, for the Reading dashboard (reading-stats-model.js has the shape).
// A tick every 5 s counts the time since the last one when the page is visible and focused and you
// did something lately (scrolled, turned a page, selected, pressed a key: up to two minutes after it),
// and Listen isn't speaking (that time is listening, counted by the worker). The paragraphs on screen
// meanwhile are noted as covered. Saved every 30 s and when the page is hidden or closed, under a
// lock so two Reader windows never write over each other. Loaded after reader.js (uses ReaderHost).
(() => {
  const S = ReadingStatsModel;
  const host = window.ReaderHost;
  if (!host || !host.itemId) return;
  const T = { tickMs: 5000, saveMs: 30000, idleMs: S.IDLE_MS };
  let lastTick = Date.now(), lastActivity = Date.now(), lastSave = Date.now();
  let lastIndex = -1;
  let speaking = false;
  let pending = [];   // [{ from, to, a, b }] spans not saved yet

  const poke = () => { lastActivity = Date.now(); };
  for (const type of ["scroll", "wheel", "keydown", "pointerdown", "selectionchange"]) document.addEventListener(type, poke, { capture: true, passive: true });
  addEventListener("focus", poke);

  function tick(now = Date.now()) {
    const visible = !document.hidden && document.hasFocus() && !speaking;
    const ms = S.activeMs(lastTick, now, lastActivity, visible, T.idleMs);
    if (ms > 0) {
      const i = host.visibleIndex ? host.visibleIndex() : -1;
      let a = i, b = i;
      // Paging or scrolling on from the last paragraph covers what's between (a jump elsewhere doesn't).
      if (i >= 0 && lastIndex >= 0 && i > lastIndex && i - lastIndex <= 40) a = lastIndex;
      if (i >= 0) lastIndex = i;
      pending.push({ from: lastTick, to: lastTick + ms, a: i >= 0 ? a : null, b: i >= 0 ? b : null });
    }
    lastTick = now;
    if (pending.length && now - lastSave >= T.saveMs) save();
  }

  async function write() {
    const spans = pending;
    pending = [];
    if (!spans.length) return;
    const d = await chrome.storage.local.get(S.READ_KEY).catch(() => ({}));
    let stats = d[S.READ_KEY] || { days: {} };
    for (const s of spans) stats = S.addReading(stats, host.itemId, s.from, s.to, s.a === null ? null : [s.a, s.b]);
    await chrome.storage.local.set({ [S.READ_KEY]: stats }).catch(() => { pending = spans.concat(pending); });
  }
  function save() {
    lastSave = Date.now();
    return navigator.locks ? navigator.locks.request("reading-stats", write) : write();
  }

  setInterval(() => tick(), T.tickMs);
  document.addEventListener("visibilitychange", () => { if (document.hidden) { tick(); save(); } else { lastTick = Date.now(); poke(); } });
  addEventListener("pagehide", () => { tick(); save(); });
  addEventListener("blur", () => { tick(); });

  // Listen speaking (any item) is listening time, not reading.
  chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === "listenState") speaking = !!(msg.state && msg.state.playing); });
  chrome.runtime.sendMessage({ type: "listenGetState" }).then((r) => { speaking = !!(r && r.state && r.state.playing); }).catch(() => {});

  // For tests: tick with a given clock, save now, and the timing knobs.
  window.__readingTracker = { T, tick, save, pending: () => pending.slice(), set lastActivity(v) { lastActivity = v; }, set lastTick(v) { lastTick = v; } };
})();
