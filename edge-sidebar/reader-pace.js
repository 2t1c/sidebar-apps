// Reader: time left at your own pace, a thin line for the chapter, and the pacer.
// - Time left: the header's "12 min left in chapter · 3 h 10 min in book" counts at Listen's speed while
//   it plays; otherwise at your reading pace (reading_stats_v1, see reader-pace-model.js), or at the
//   pacer's speed while the pacer runs. Its tooltip says which.
// - The chapter line: under the top bar, how far through this chapter you are (the book without contents).
// - The pacer (⋯ › Pacer, or P): Peripheral reading's zones are shaded one after another at the words a
//   minute you set, and the page turns (or the text scrolls) when the pacer reaches the next page. It
//   turns Peripheral reading on (2 stops) if it's off, and stops when Listen starts or Peripheral reading
//   is turned off. While it's on, its control (pause, −, speed, +, ✕) takes the player bar's centre.
//   Speed: localStorage "sidebar-reader-pacer-wpm". Text view only (not PDF pages).
// Loaded after reader.js and reader-peripheral.js; uses ReaderHost and ReaderPeripheral.
(() => {
  const host = window.ReaderHost, M = ReaderPaceModel;
  if (!host || !host.itemId || new URLSearchParams(location.search).has("pane")) return;
  const $ = (s) => document.querySelector(s);
  const WPM_KEY = "sidebar-reader-pacer-wpm";
  const svg = (d, extra = "") => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;
  const PLAY = '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';
  const PAUSE = '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5h3v14h-3zM13.5 5h3v14h-3z" fill="currentColor"/></svg>';
  const ICON_PACER = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h9M4 12h13M4 16h7"/><path d="m17 14 3 2-3 2z" fill="currentColor"/></svg>';

  let wpm = M.WPM.def;
  try { wpm = M.validWpm(localStorage.getItem(WPM_KEY) || M.WPM.def); } catch {}
  let cpw = 6;          // characters a word in this text
  let readCpm = null;   // your reading pace (characters a minute), null until known

  // ── Time left at your pace ──
  let running = false;
  const paceCpm = () => (running ? wpm * cpw : readCpm || M.DEFAULT_CPM);
  host.setPace(() => M.rateFor(paceCpm()));
  async function loadPace() {
    const d = await chrome.storage.local.get([ReadingStatsModel.READ_KEY, ListenModel.QUEUE_KEY]).catch(() => ({}));
    const weights = {};
    for (const q of d[ListenModel.QUEUE_KEY] || []) { const w = ListenModel.weightsOf(q); if (w.length) weights[q.id] = w; }
    if (host.item) weights[host.itemId] = ListenModel.weightsOf(host.item);
    readCpm = M.readingPace(d[ReadingStatsModel.READ_KEY], weights, host.itemId);
    host.refreshStats();
  }
  chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && changes[ReadingStatsModel.READ_KEY]) loadPace(); });

  // The chapter line, inside the top bar (it's sticky, so the line sits on its bottom edge).
  const line = document.createElement("div");
  line.id = "reader-chapter-line";
  line.className = "reader-chapter-line";
  line.setAttribute("aria-hidden", "true");
  line.hidden = true;
  line.append(document.createElement("span"));
  const top = $(".reader-top");
  if (top) top.append(line);
  host.onStats(({ at, into, weights, toc, listening }) => {
    const f = weights.length ? M.chapterFraction(weights, toc, at, into) : 0;
    line.hidden = host.pdf() || !weights.length;
    line.firstChild.style.transform = `scaleX(${f.toFixed(4)})`;
    const stats = $("#reader-stats");
    if (stats) stats.title = listening ? "At Listen's speed"
      : running ? `At the pacer's speed (${wpm} words a minute)`
      : readCpm ? `At your reading pace (about ${M.wordsPerMinute(readCpm, cpw)} words a minute)` : "At a usual reading pace (until the Reader has timed yours)";
  });

  // ── The pacer ──
  const P = () => window.ReaderPeripheral;
  let pos = null;      // { index, charIndex } the zone shaded now starts at
  let timer = null;

  // Zones on screen, in reading order: { index, start, end, count, words }.
  function zones() {
    const map = P() ? P().zones() : new Map();
    const out = [];
    for (const index of [...map.keys()].sort((a, b) => a - b)) for (const z of map.get(index)) {
      if (!z.words.length) continue;
      out.push({ index, start: z.words[0].start, end: z.words[z.words.length - 1].end, count: z.words.length, words: z.words });
    }
    return out;
  }
  const boxOf = (z) => { const b = [...z.words[0].range.getClientRects()].find((r) => r.height); return b || null; };
  // In the scroll layout a zone counts once its line is between the top bar and the bottom bar.
  function inView(z) {
    if (host.paged()) return true;
    const b = boxOf(z);
    return !!b && b.top >= host.readingTop() - 4 && b.bottom <= host.barTop() - 8;
  }
  function show(z) {
    pos = { index: z.index, charIndex: z.start };
    P().pace(pos);
    if (window.ReaderLook && ReaderLook.follow) ReaderLook.follow(pos); // the focus line follows the pacer
    clearTimeout(timer);
    timer = setTimeout(advance, M.zoneMs(z.count, wpm));
  }
  function advance() {
    if (!running) return;
    if (host.pdf() || !P() || !P().spots()) { stop(); return; }
    const list = zones();
    const k = M.indexAt(list, pos);
    if (k < 0) {
      // You moved the page yourself (or it was laid out again): carry on from the first zone on screen.
      const from = Math.max(0, M.firstFrom(list, pos));
      const z = list.slice(from).find(inView) || list.find(inView);
      if (z) show(z); else timer = setTimeout(advance, 300);
      return;
    }
    const next = list[k + 1];
    if (next && inView(next)) { show(next); return; }
    // The next words are on the next page: turn it (pages), or bring the next line to the top (scroll).
    const done = list[k];
    P().pace(null); // nothing shaded while the page turns (the last zone may be under the top bar now)
    host.readingOn(); // reading goes on: the saved place comes along
    if (host.paged()) host.turn(1);
    else {
      const b = next ? boxOf(next) : boxOf(done);
      if (b) scrollBy({ top: (next ? b.top : b.bottom) - host.readingTop(), behavior: "auto" });
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!running) return;
      const after = zones(), j = M.firstAfter(after, done);
      const z = j >= 0 ? after.slice(j).find(inView) : null;
      if (z) show(z); else { stop(); host.showToast("Pacer stopped: end of the text"); }
    }, 360);
  }

  function start() {
    if (running) return;
    if (host.pdf()) { host.showToast("The pacer works in Text view"); return; }
    if (host.listening() && host.listening().playing) { host.showToast("Pause Listen to use the pacer"); return; }
    if (!P()) return;
    if (!P().spots()) { const b = $("#reader-peripheral"); if (b) b.click(); } // turns Peripheral reading on (2 stops)
    running = true;
    render();
    host.refreshStats();
    // From Play from here's paragraph if you just tapped one, else the first line on screen.
    const list = zones(), from = host.playHereAt();
    const k = from ? M.firstFrom(list, from) : -1;
    const z = (k >= 0 ? list.slice(k) : list).find(inView);
    if (z) show(z); else timer = setTimeout(advance, 300);
  }
  function pause() {
    if (!running) return;
    running = false;
    clearTimeout(timer);
    render();
    host.refreshStats();
  }
  function stop() {
    running = false;
    clearTimeout(timer);
    pos = null;
    if (P()) P().pace(null);
    if (window.ReaderLook && ReaderLook.follow) ReaderLook.follow(null);
    control.hidden = true;
    render();
    host.refreshStats();
  }
  const toggle = () => (running ? pause() : start());
  function setWpm(next) {
    wpm = M.validWpm(next);
    try { localStorage.setItem(WPM_KEY, String(wpm)); } catch {}
    render();
    host.refreshStats();
  }

  // The ⋯ menu row, after Peripheral reading (and the focus line, when it's there).
  const menuBtn = document.createElement("button");
  menuBtn.type = "button";
  menuBtn.id = "reader-pacer-toggle";
  menuBtn.className = "reader-icon reader-more-item";
  menuBtn.innerHTML = ICON_PACER;
  const anchor = $("#reader-focus-line") || $("#reader-peripheral");
  if (anchor) anchor.after(menuBtn);
  menuBtn.addEventListener("click", toggle);

  // The small control while the pacer is on: pause/play, slower, speed, faster, stop.
  const control = document.createElement("div");
  control.id = "reader-pacer";
  control.className = "reader-pacer";
  control.setAttribute("role", "group");
  control.setAttribute("aria-label", "Pacer");
  control.hidden = true;
  const btn = (cls, label, html, fn) => { const b = document.createElement("button"); b.type = "button"; b.className = cls; b.title = label; b.setAttribute("aria-label", label); b.innerHTML = html; b.addEventListener("click", fn); return b; };
  const playBtn = btn("reader-play reader-pacer-play", "Pause the pacer (P)", PAUSE, toggle);
  const slower = btn("reader-pacer-slower", "Slower", svg('<path d="M6 12h12"/>'), () => setWpm(M.stepWpm(wpm, -1)));
  const speed = document.createElement("span");
  speed.className = "reader-pacer-speed";
  speed.setAttribute("aria-live", "polite");
  const faster = btn("reader-pacer-faster", "Faster", svg('<path d="M6 12h12M12 6v12"/>'), () => setWpm(M.stepWpm(wpm, 1)));
  const close = btn("reader-pacer-close", "Stop the pacer", svg('<path d="M6 6l12 12M18 6 6 18"/>'), stop);
  control.append(playBtn, slower, speed, faster, close);
  // In the player bar, in place of Listen's buttons (body.pacing hides them), so it never covers the text.
  const transport = $("#reader-bar .reader-transport");
  if (transport) transport.after(control); else document.body.append(control);

  function render() {
    menuBtn.setAttribute("aria-label", running ? "Pause the pacer (P)" : `Pacer: ${wpm} words a minute (P)`);
    menuBtn.title = "Shade each zone of Peripheral reading in turn, at a set speed; the page turns by itself";
    menuBtn.setAttribute("aria-pressed", String(running));
    if (running || pos) control.hidden = false;
    document.body.classList.toggle("pacing", !control.hidden);
    playBtn.innerHTML = running ? PAUSE : PLAY;
    playBtn.title = running ? "Pause the pacer (P)" : "Go on (P)";
    playBtn.setAttribute("aria-label", playBtn.title);
    speed.textContent = `${wpm} wpm`;
    speed.title = `${wpm} words a minute`;
    slower.disabled = wpm <= M.WPM.min;
    faster.disabled = wpm >= M.WPM.max;
  }

  // P starts or pauses it. Typing in a field or composing (Vietnamese input) is left alone.
  addEventListener("keydown", (event) => {
    const t = event.target;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable || event.isComposing || event.keyCode === 229) return;
    if (event.metaKey || event.ctrlKey || event.altKey || (event.key !== "p" && event.key !== "P")) return;
    event.preventDefault();
    toggle();
  }, true);
  // Listen starting (this book or another) stops it; so does turning Peripheral reading off, or PDF pages.
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !pos) return;
    if ((msg.type === "listenState" && msg.state && msg.state.playing) || (msg.type === "listenWord" && msg.readerItem === host.itemId)) stop();
  });
  const peri = $("#reader-peripheral");
  if (peri) peri.addEventListener("click", () => setTimeout(() => { if (pos && P() && !P().spots()) stop(); }, 0));
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });

  render();
  Promise.resolve(host.ready).then(() => { cpw = M.charsPerWord(host.paragraphs); return loadPace(); }).catch(() => {});
  window.ReaderPacer = { start, pause, stop, toggle, running: () => running, at: () => pos, wpm: () => wpm, setWpm, pace: () => paceCpm() };
})();
