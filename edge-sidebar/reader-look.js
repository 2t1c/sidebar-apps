// The Reader's look and the focus line.
// Look (Aa › Theme, Font, Line width, Line spacing): applied before the first paint (this file runs in
// <head>), remembered in localStorage (ReaderLookModel.KEY), followed by other Reader tabs. Font, width
// and spacing lay the text out again through ReaderHost.keepPlace, so pages turn back to the same
// character and scroll keeps the top paragraph where it was. Light, Sepia and Dark are for the Reader
// only; "Same as the app" follows theme-boot.js. Sepia is the light theme plus data-paper="sepia".
// Focus line (More › Focus line): fades all the text but one line: the line being spoken while Listen
// plays (or the place a pacer gives through ReaderLook.follow), else the line you last clicked, else
// the top line on screen. Drawn as the CSS highlight "reader-dim" (text colour only), so nothing moves
// and Peripheral reading's marks stay; off in PDF pages. Pure parts in reader-look-model.js.
(() => {
  const M = ReaderLookModel;
  const root = document.documentElement;
  const HL = typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function";
  const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
  let look = M.normalize(read(M.KEY));

  // ── Theme: pin data-theme while the Reader has its own; theme-boot.js may set it again at any time ──
  const media = matchMedia("(prefers-color-scheme: dark)");
  const appTheme = () => { const p = read("sidebar-theme-pref"); return p === "autumn" || p === "parchment" ? p : media.matches ? "autumn" : "parchment"; };
  function applyTheme() {
    const t = M.theme(look, appTheme());
    if (root.dataset.theme !== t.theme) root.dataset.theme = t.theme;
    if (t.paper) { if (root.dataset.paper !== t.paper) root.dataset.paper = t.paper; } else if ("paper" in root.dataset) delete root.dataset.paper;
  }
  new MutationObserver(applyTheme).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  media.addEventListener("change", applyTheme);
  function applyVars() { for (const [k, v] of Object.entries(M.vars(look))) root.style.setProperty(k, v); }
  applyTheme();
  applyVars();

  // A new look: the theme repaints at once; font, width and spacing keep your place.
  function setLook(next, save = true) {
    const was = look;
    look = M.normalize(next);
    if (save) write(M.KEY, JSON.stringify(look));
    applyTheme();
    const relaid = ["font", "width", "spacing"].some((f) => was[f] !== look[f]);
    const host = window.ReaderHost;
    if (relaid && host && host.keepPlace) host.keepPlace(applyVars); else applyVars();
    if (relaid) { lines = new Map(); if (window.ReaderPeripheral && ReaderPeripheral.spots()) ReaderPeripheral.draw(); }
    renderButtons();
    drawSoon();
  }
  addEventListener("storage", (event) => {
    if (event.key === M.KEY) setLook(event.newValue, false);
    else if (event.key === "sidebar-theme-pref" || event.key === null) applyTheme();
  });

  // ── Focus line ──
  let on = read(M.FOCUS_KEY) === "1";
  let spoken = null;   // { index, charIndex } being spoken while Listen plays
  let paced = null;    // a place given by a pacer (ReaderLook.follow)
  let pinned = null;   // the place you last clicked
  let lines = new Map(); // paragraph element → its lines [{ start, end, first, last }] (first/last: word ranges)
  let shownLine = null;  // the line drawn now: { el, start, end }
  const $ = (s) => document.querySelector(s);
  const textEl = () => $("#reader-text");
  const pdfOn = () => document.body.classList.contains("pdf-view");
  const paged = () => document.body.classList.contains("pages");

  function textNodes(el) {
    const out = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest("[data-x]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    for (let n; (n = w.nextNode());) out.push(n);
    return out;
  }
  // A paragraph's lines, measured once per layout (words grouped by row: PeripheralModel.lines).
  function linesOf(el) {
    if (lines.has(el)) return lines.get(el);
    const words = [];
    let pos = 0;
    for (const n of textNodes(el)) {
      for (const w of PeripheralModel.words(n.data)) {
        const r = document.createRange(); r.setStart(n, w.start); r.setEnd(n, w.end);
        words.push({ start: pos + w.start, end: pos + w.end, range: r, box: [...r.getClientRects()].find((b) => b.width && b.height) || null });
      }
      pos += n.length;
    }
    const out = PeripheralModel.lines(words).map((l) => ({ ...M.spans([l])[0], first: l.words[0].range, last: l.words[l.words.length - 1].range }));
    lines.set(el, out);
    return out;
  }
  function lineFor(p) {
    const t = textEl();
    const el = t && p ? t.querySelector(`[data-i="${p.index}"]`) : null;
    if (!el) return null;
    const ls = linesOf(el), i = M.lineAt(ls, p.charIndex || 0);
    return i < 0 ? null : { el, ...ls[i] };
  }
  // The part of the window where text can be read.
  function view() {
    if (paged()) return $("#reader-pages").getBoundingClientRect();
    const top = $(".reader-top");
    return { left: 0, right: innerWidth, top: top ? top.getBoundingClientRect().bottom : 0, bottom: innerHeight };
  }
  function lineRange(line) {
    const r = document.createRange();
    r.setStart(line.first.startContainer, line.first.startOffset);
    r.setEnd(line.last.endContainer, line.last.endOffset);
    return r;
  }
  function onScreen(line, v = view()) {
    const b = line && [...line.first.getClientRects()].find((x) => x.height);
    return !!b && b.top >= v.top - 1 && b.bottom <= v.bottom + 1 && b.left >= v.left - 2 && b.right <= v.right + 2;
  }
  // The top line you can see: pages, the character at the top of the spread; scroll, the first text
  // under the top bar.
  function topPlace() {
    const host = window.ReaderHost;
    if (!host || !host.spotAt) return null;
    const v = view(), t = textEl().getBoundingClientRect();
    const x0 = Math.max(t.left, v.left) + 6;
    for (let y = Math.max(t.top, v.top) + 6; y < Math.min(v.bottom, v.top + 240); y += 6) {
      for (const x of [x0, x0 + 40, x0 + 120]) { const s = host.spotAt(x, y); if (s) return s; }
    }
    return paged() && host.place ? host.place() : null;
  }

  function clear() { if (HL) CSS.highlights.delete("reader-dim"); shownLine = null; }
  function draw() {
    const t = textEl();
    if (!HL || !on || pdfOn() || !t || !t.firstChild) { clear(); return; }
    const v = view();
    const cache = new Map();
    const line = (p) => { if (!p) return null; const k = `${p.index}:${p.charIndex}`; if (!cache.has(k)) cache.set(k, lineFor(p)); return cache.get(k); };
    const p = M.pick({ spoken: paced || spoken, pinned, top: topPlace() }, (q) => onScreen(line(q), v));
    const l = p && line(p);
    if (!l) { clear(); return; }
    if (shownLine && shownLine.el === l.el && shownLine.start === l.start && shownLine.end === l.end && CSS.highlights.has("reader-dim")) return;
    const r = lineRange(l);
    const before = document.createRange(), after = document.createRange();
    before.setStart(t, 0); before.setEnd(r.startContainer, r.startOffset);
    after.setStart(r.endContainer, r.endOffset); after.setEnd(t, t.childNodes.length);
    const h = new Highlight(before, after);
    h.priority = 3; // above Peripheral reading's marks (0), so only the line's own marks stand out
    CSS.highlights.set("reader-dim", h);
    shownLine = { el: l.el, start: l.start, end: l.end, text: r.toString() };
  }
  let frame = 0;
  function drawSoon() { if (!on && !shownLine) return; cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); }
  const relaid = () => { lines = new Map(); shownLine = null; drawSoon(); };

  function setOn(next) {
    on = !!next;
    write(M.FOCUS_KEY, on ? "1" : "0");
    renderButtons();
    if (on) draw(); else clear();
  }

  // ── The menu rows ──
  function renderButtons() {
    for (const b of document.querySelectorAll("#reader-look [data-look]")) b.setAttribute("aria-pressed", String(look[b.dataset.look] === b.dataset.value));
    const f = $("#reader-focus-line");
    if (f) { f.setAttribute("aria-pressed", String(on)); f.setAttribute("aria-label", on ? "Focus line: on" : "Focus line: off"); }
  }

  function wire() {
    const host = window.ReaderHost;
    const group = $("#reader-look");
    if (group) group.addEventListener("click", (event) => {
      const b = event.target.closest("[data-look]");
      if (b) setLook(M.set(look, b.dataset.look, b.dataset.value));
    });
    const f = $("#reader-focus-line");
    if (f) f.addEventListener("click", () => {
      setOn(!on);
      if (host && host.showToast) host.showToast(on ? "Focus line on: the line you're reading stays clear" : "Focus line off");
    });
    renderButtons();
    // The line you click becomes the focus line (not a link, note, bookmark or a selection).
    const t = textEl();
    if (t) t.addEventListener("click", (event) => {
      if (event.target.closest("a, button, [data-x], figure, .reader-end")) return;
      const sel = getSelection();
      if (sel && !sel.isCollapsed) return;
      const s = host && host.spotAt ? host.spotAt(event.clientX, event.clientY) : null;
      if (s) { pinned = s; drawSoon(); }
    });
    addEventListener("scroll", drawSoon, true); // the window (scroll) and the pages strip (page turns)
    addEventListener("resize", relaid);
    if (host && host.onRender) host.onRender(relaid);
    if (t && typeof MutationObserver === "function") new MutationObserver(relaid).observe(t, { childList: true });
    if (typeof MutationObserver === "function") new MutationObserver(relaid).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    if (document.fonts) { document.fonts.ready.then(relaid); document.fonts.addEventListener("loadingdone", relaid); }
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || !host) return;
      if (msg.type === "listenWord" && msg.readerItem === host.itemId) { spoken = { index: msg.index, charIndex: msg.charIndex }; drawSoon(); return; }
      if (msg.type === "listenState") {
        const s = msg.state && msg.state.id === host.itemId ? msg.state : null;
        spoken = s && s.playing ? { index: s.index, charIndex: s.charIndex || 0 } : null;
        drawSoon();
      }
    });
    if (host && host.ready) host.ready.then(() => {
      const l = host.listening && host.listening();
      if (l && l.playing) spoken = { index: l.index, charIndex: l.charIndex };
      relaid();
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire, { once: true }); else wire();

  window.ReaderLook = {
    get look() { return { ...look }; },
    set: (field, value) => setLook(M.set(look, field, value)),
    focusLine: () => on,
    setFocusLine: (v) => setOn(v),
    // A pacer moving through the text: the focus line follows it; null hands back to Listen / clicks.
    follow: (place) => { paced = place && place.index >= 0 ? { index: place.index, charIndex: place.charIndex || 0 } : null; drawSoon(); },
    line: () => (shownLine ? shownLine.text : ""), // the text of the focus line now (tests)
    draw,
  };
})();
