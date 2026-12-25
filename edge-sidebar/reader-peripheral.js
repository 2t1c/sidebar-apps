// Peripheral reading (More › Peripheral reading): trains you to take in a line with 2 or 3 stops
// instead of word by word. In each line on screen the word in the middle of each zone is marked: rest
// your eyes there and read the words around it from the side of your vision. While Listen plays, the
// zone being spoken is shaded, so your eyes jump zone to zone at the voice's pace (speed it up as it
// gets easy). Text view only (not PDF pages); marks are worked out for what's on screen, again after
// a page turn, a scroll, a resize or a new layout. Geometry in peripheral-model.js.
(() => {
  const KEY = "sidebar-reader-peripheral";
  const HL = typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function";
  const $ = (s) => document.querySelector(s);
  const textEl = $("#reader-text"), pagesEl = $("#reader-pages");
  const itemId = new URL(location.href).searchParams.get("item");
  let spots = 0;
  try { spots = Number(localStorage.getItem(KEY)) || 0; } catch {}
  if (!PeripheralModel.SPOTS.includes(spots)) spots = 0;
  let zonesByIndex = new Map(); // paragraph index → its zones on screen, in reading order (all lines)
  let now = null;               // { index, charIndex } being spoken
  let paced = null;             // { index, charIndex } the pacer is at (reader-pace.js), while Listen isn't speaking

  const textNodes = (el) => {
    const out = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest("[data-x]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    for (let n; (n = w.nextNode());) out.push(n);
    return out;
  };
  const pdfOn = () => document.body.classList.contains("pdf-view");
  const view = () => (document.body.classList.contains("pages") ? pagesEl.getBoundingClientRect() : { left: 0, right: innerWidth, top: 0, bottom: innerHeight });

  // Each word of a paragraph element with its range and first box; text offsets as the Reader counts them.
  function measure(el) {
    const nodes = textNodes(el), out = [];
    let pos = 0;
    for (const n of nodes) {
      for (const w of PeripheralModel.words(n.data)) {
        const r = document.createRange(); r.setStart(n, w.start); r.setEnd(n, w.end);
        out.push({ start: pos + w.start, end: pos + w.end, range: r, box: [...r.getClientRects()].find((b) => b.width && b.height) || null });
      }
      pos += n.length;
    }
    return out;
  }

  function clear() { if (HL) { CSS.highlights.delete("reader-peri"); CSS.highlights.delete("reader-peri-now"); } zonesByIndex = new Map(); }

  function draw() {
    if (!HL) return;
    if (!spots || pdfOn() || !textEl) { clear(); return; }
    const v = view(), anchors = new Highlight();
    zonesByIndex = new Map();
    for (const el of textEl.querySelectorAll("[data-i]")) {
      const b = el.getBoundingClientRect();
      if (!b.height || b.bottom < v.top || b.top > v.bottom || b.right < v.left || b.left > v.right) continue;
      // Headings are read at a glance.
      if (/^H[1-6]$/.test(el.tagName)) continue;
      const zs = [];
      for (const line of PeripheralModel.lines(measure(el))) {
        if (line.right < v.left || line.left > v.right || line.bottom < v.top || line.top > v.bottom) continue;
        for (const z of PeripheralModel.zones(line, spots)) { if (z.anchor) anchors.add(z.anchor.range); zs.push(z); }
      }
      if (zs.length) zonesByIndex.set(Number(el.dataset.i), zs);
    }
    anchors.priority = 0;
    CSS.highlights.set("reader-peri", anchors);
    drawNow();
  }

  // The zone being spoken, shaded.
  function drawNow() {
    if (!HL) return;
    const at = now || paced;
    const zs = at && zonesByIndex.get(at.index);
    const z = zs ? zs[PeripheralModel.zoneAt(zs, at.charIndex)] : null;
    if (!z) { CSS.highlights.delete("reader-peri-now"); return; }
    const first = z.words[0].range, last = z.words[z.words.length - 1].range;
    const r = document.createRange(); r.setStart(first.startContainer, first.startOffset); r.setEnd(last.endContainer, last.endOffset);
    const h = new Highlight(r); h.priority = 0;
    CSS.highlights.set("reader-peri-now", h);
  }

  let frame = 0, timer = null;
  const soon = () => { if (!spots) return; cancelAnimationFrame(frame); clearTimeout(timer); timer = setTimeout(() => { frame = requestAnimationFrame(draw); }, 80); };
  addEventListener("resize", soon);
  addEventListener("scroll", soon, true);   // the window (scroll layout) and the pages strip (page turns)
  if (window.ReaderHost && ReaderHost.onRender) ReaderHost.onRender(soon);
  if (textEl && typeof ResizeObserver === "function") new ResizeObserver(soon).observe(textEl);
  if (textEl && typeof MutationObserver === "function") new MutationObserver(soon).observe(textEl, { childList: true });
  document.fonts && document.fonts.ready.then(soon);

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === "listenWord" && msg.readerItem === itemId) { now = { index: msg.index, charIndex: msg.charIndex }; if (spots) drawNow(); return; }
    if (msg.type === "listenState") {
      const s = msg.state && msg.state.id === itemId ? msg.state : null;
      now = s && s.playing ? { index: s.index, charIndex: s.charIndex || 0 } : null;
      if (spots) drawNow();
    }
  });

  // The menu item: Off → 2 spots → 3 spots.
  const btn = $("#reader-peripheral");
  function render() {
    document.body.classList.toggle("peripheral", !!spots);
    if (!btn) return;
    btn.setAttribute("aria-label", PeripheralModel.label(spots));
    btn.title = spots ? "Rest your eyes on the marked words; take in the rest from the side. Click for more spots or off." : "Mark 2–3 stops per line to train reading with your side vision";
    btn.setAttribute("aria-pressed", String(!!spots));
  }
  if (btn) btn.addEventListener("click", () => {
    spots = PeripheralModel.next(spots);
    try { localStorage.setItem(KEY, String(spots)); } catch {}
    render();
    if (spots) draw(); else clear();
    const toast = window.ReaderHost && ReaderHost.toast;
    if (toast) toast(spots ? `${spots} stops a line: rest your eyes on the marked words, read the rest from the side` : "Peripheral reading off");
  });
  render();
  if (spots) soon();
  // pace(place): the pacer's zone to shade (null: none).
  window.ReaderPeripheral = { draw, spots: () => spots, zones: () => zonesByIndex, pace: (p) => { paced = p; if (spots) drawNow(); } };
})();
