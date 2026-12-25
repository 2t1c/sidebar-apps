// Reader: a book or PDF from Listen, as a book, or a saved web article as a clean page (from its copy
// in IndexedDB, so it opens even when the site changed or is gone). Opened in a tab as
// reader.html?item=ID&p=INDEX.
// Two layouts: pages (a two-page spread, one page on narrow windows; one chapter is laid out at a
// time) and continuous scroll. It shows the book's pictures, links and notes, its contents and your
// bookmarks; follows Listen like a web page does (sentence and word highlight from the worker's
// listenState / listenWord messages, turning pages as it reads); and starts Listen from any
// paragraph. The worker treats this tab as the session's tab for the book. Selected text can be
// highlighted (four colours) with a note; highlights live in HighlightStore and are listed in the
// Highlights panel, which also sends them to the sidebar's Notes. A web article saved with Save is
// marked read at its end. Reading silently saves your place too ("Your place" below), the same one
// Listen uses. A PDF book can also be read as its own pages ("PDF pages", reader-pdf.js):
// Listen's marks, taps, highlights, bookmarks and contents work there too, through the book's PDF map.
(() => {
  const $ = (sel) => document.querySelector(sel);
  const params = new URLSearchParams(location.search);
  const itemId = params.get("item") || "";
  // A pane of the research view (syntopicon.html): reader-pane.js adds the rest; its layout is its own.
  const pane = params.has("pane");
  // iPad sync (when set up) pulls highlights made on the iPad; they arrive as "highlightsChanged".
  if (!pane) try { chrome.runtime.sendMessage({ type: "readerSync", op: "pull" }).catch(() => {}); } catch {}
  const textEl = $("#reader-text");
  const viewport = $("#reader-pages");
  const HL = typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function";
  const LAYOUT_KEY = pane ? "sidebar-reader-layout-pane" : "sidebar-reader-layout";
  const PLAY = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';
  const PAUSE = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5h3v14h-3zM13.5 5h3v14h-3z" fill="currentColor"/></svg>';
  const MARK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4.2L6 20V5a1 1 0 0 1 1-1Z"/></svg>';
  const ICON_PAGES = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6.5C10.4 5 8 4.5 4 4.5v14c4 0 6.4.5 8 2 1.6-1.5 4-2 8-2v-14c-4 0-6.4.5-8 2Z"/><path d="M12 6.5v14"/></svg>';
  const ICON_CLOSE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const ICON_SCROLL = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3.5" width="14" height="17" rx="2"/><path d="M9 8h6M9 12h6M9 16h4"/></svg>';

  let item = null;        // the Listen queue item (title, contents, bookmarks, saved place)
  let book = null;        // the stored book: paragraphs, levels, figures, links, notes, anchors, noteTexts, cover
  let web = false;        // a web article (its saved copy: paragraphs, levels, links, figures, byline, published)
  let paragraphs = [];
  let lengths = [];
  let levels = new Map();
  const linksBy = new Map(), notesBy = new Map(), figuresBefore = new Map();
  let images = {};        // zip path → object URL
  let nodes = new Map();  // paragraph index → element, for the part that is laid out
  let segments = [];      // [start, end) paragraph ranges laid out one at a time in pages mode
  let seg = null;         // the range laid out now
  let layout = "pages";
  let geo = null;         // pages: { cols, pageW, gap, stride, pages, spreads, spread }
  let state = null;       // Listen's state when it is reading this book, else null
  let following = true;
  let current = { index: -1, charIndex: 0 };
  let spoken = null, spokenAt = 0; // where Listen last was by itself (not moved by a place read elsewhere), and when
  let lastSeek = null;
  let forcedAt = 0;
  let settleTimer = null;
  let tocButtons = [];
  let tocGroups = [];            // the folded runs of skipped sections (their buttons)
  const openTocGroups = new Set(); // which of them you've opened (by their first entry's paragraph)
  // The PDF pages view (PDF books only): "text" or "pdf"; pdfView is its ReaderPdf while it shows.
  let view = "text";
  let pdfView = null;
  const pdfEl = $("#reader-pdf");
  const VIEW_KEY = (id) => `sidebar-reader-view:${id}`;
  const TONE_KEY = "sidebar-reader-pdf-tone";
  const pdfOn = () => view === "pdf" && !!pdfView;
  const isPdfBook = () => !!item && item.source === "file" && item.kind === "pdf";
  const scanned = () => !!(book && book.scanned);
  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => {});
  // Smooth unless motion is reduced, or the tab is in the background (where a smooth scroll may never run).
  const motion = () => (document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
  const rate = () => (state && (state.effectiveRate || state.rate)) || 1; // the speed the voice really reads at
  const paged = () => layout === "pages";

  async function readItem() {
    const data = await chrome.storage.local.get(ListenModel.QUEUE_KEY).catch(() => ({}));
    return withToc((data[ListenModel.QUEUE_KEY] || []).find((q) => q.id === itemId) || null);
  }
  // An article saved without contents gets them from its copy's headings.
  function withToc(fresh) {
    if (!fresh || fresh.source === "file" || (fresh.toc || []).length || !book) return fresh;
    return { ...fresh, toc: ListenModel.tocFromLevels(book.paragraphs, book.levels) };
  }

  function message(text) {
    const el = $("#reader-message");
    el.textContent = text;
    el.hidden = !text;
  }

  // ── Building the text ──
  const isExternal = (href) => /^https?:\/\//i.test(href || ""); // only web links leave the book

  // A paragraph with its links and note markers. Markers are marked data-x: they aren't part of the
  // paragraph's text, so character offsets (Listen's highlight) skip them.
  function buildParagraph(i) {
    const text = paragraphs[i];
    const level = levels.get(i);
    const el = document.createElement(level ? `h${Math.min(4, level + 1)}` : "p");
    el.className = level ? "reader-h" : "reader-p";
    el.dataset.i = String(i);
    const marks = [
      ...(linksBy.get(i) || []).map(([, start, end, href]) => ({ at: start, end, href, kind: "link" })),
      ...(notesBy.get(i) || []).map(([, at, label, href]) => ({ at, label, href, kind: "note" })),
    ].sort((a, b) => a.at - b.at || (a.kind === "note" ? 1 : -1));
    let pos = 0;
    for (const m of marks) {
      if (m.at < pos) continue;
      if (m.at > pos) el.append(text.slice(pos, m.at));
      pos = m.at;
      if (m.kind === "link") {
        const a = document.createElement("a");
        a.className = "reader-link";
        a.dataset.href = m.href;
        a.href = isExternal(m.href) ? m.href : "#";
        if (isExternal(m.href)) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
        a.textContent = text.slice(m.at, m.end);
        el.append(a);
        pos = m.end;
      } else {
        const sup = document.createElement("sup");
        sup.className = "reader-noteref";
        sup.dataset.x = "";
        if (m.href) {
          const b = document.createElement("button");
          b.type = "button";
          b.dataset.note = m.href;
          b.textContent = m.label;
          b.setAttribute("aria-label", `Note ${m.label}`);
          sup.append(b);
        } else sup.textContent = m.label;
        el.append(sup);
      }
    }
    if (pos < text.length) el.append(text.slice(pos));
    return el;
  }

  function buildFigure(f, cover = false) {
    const fig = document.createElement("figure");
    fig.className = cover ? "reader-cover" : "reader-fig";
    fig.dataset.x = "";
    fig.dataset.fig = f.src;
    const img = document.createElement("img");
    img.src = images[f.src] || "";
    img.alt = f.alt || "";
    img.loading = cover ? "eager" : "lazy";
    img.decoding = "async";
    // Pages are laid out by height: once a picture has its real size, lay out again.
    img.addEventListener("load", () => { if (paged()) relayoutSoon(); }, { once: true });
    fig.append(img);
    return fig;
  }

  // Lay out paragraphs [a, b): the cover and title before the first, pictures where they were.
  function renderRange(a, b) {
    const frag = document.createDocumentFragment();
    if (a === 0) {
      if (book.cover && images[book.cover]) frag.append(buildFigure({ src: book.cover, alt: "Cover" }, true));
      const head = document.createElement("header");
      head.className = "reader-title";
      const h1 = document.createElement("h1");
      h1.textContent = item.title;
      head.append(h1);
      const byline = web ? book.byline : item.author;
      if (byline) { const by = document.createElement("p"); by.className = "reader-author"; by.textContent = byline; head.append(by); }
      // An article: its site and date (the link to its page is in the top bar).
      const meta = web ? ListenModel.articleMeta({ site: item.site || book.site, published: book.published }) : "";
      if (meta) { const line = document.createElement("p"); line.className = "reader-meta"; line.textContent = meta; head.append(line); }
      frag.append(head);
    }
    nodes = new Map();
    for (let i = a; i < b; i++) {
      for (const f of figuresBefore.get(i) || []) frag.append(buildFigure(f));
      const el = buildParagraph(i);
      nodes.set(i, el);
      frag.append(el);
    }
    if (b === paragraphs.length) for (const f of figuresBefore.get(b) || []) frag.append(buildFigure(f));
    if (b === paragraphs.length && web) frag.append(buildEnd());
    textEl.replaceChildren(frag);
    seg = [a, b];
    keepAt = null;
    if (geo) geo.spread = 0;
    renderMarks();
    renderHighlights();
    renderEnd();
    if (paged()) measure();
    repaint();
  }

  // ── Positions inside a paragraph ──
  // The paragraph's own text nodes (not note markers or the bookmark button).
  function textNodes(el) {
    const out = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest("[data-x]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    for (let n; (n = walker.nextNode());) out.push(n);
    return out;
  }
  function rangeIn(el, from, to) {
    if (!el) return null;
    const list = textNodes(el);
    if (!list.length) return null;
    const range = document.createRange();
    let pos = 0, started = false;
    for (const n of list) {
      const len = n.length;
      if (!started && from <= pos + len) { range.setStart(n, Math.max(0, from - pos)); started = true; }
      if (started && to <= pos + len) { range.setEnd(n, Math.max(0, to - pos)); return range; }
      pos += len;
    }
    if (!started) return null;
    const last = list[list.length - 1];
    range.setEnd(last, last.length);
    return range;
  }
  // Ranges for paragraph text [index:from, endIndex:to) in the view on screen: the laid-out text, or
  // the PDF's text layers in the PDF pages view. Paragraphs not laid out (or pages not drawn) give none.
  function rangesOf(index, from, endIndex, to) {
    if (pdfOn()) return pdfView.ranges(index, from, endIndex, to);
    const out = [];
    for (let i = index; i <= endIndex; i++) {
      if (!nodes.has(i)) continue;
      const s = i === index ? from : 0, e = i === endIndex ? to : lengths[i];
      const r = e > s ? rangeIn(nodes.get(i), s, e) : null;
      if (r) out.push(r);
    }
    return out;
  }
  const sentenceRanges = (index, charIndex) => { const [a, b] = ListenModel.sentenceBounds(paragraphs[index] || "", charIndex || 0); return rangesOf(index, a, index, b); };
  // Whether a paragraph can be marked now. PDF pages are always asked (a page not drawn yet gives no
  // ranges, and is marked once its text is laid out).
  const shown = (index) => pdfOn() || nodes.has(index);

  // ── Layout: pages or scroll ──
  // Pages lay out one chapter at a time (very long ones in pieces), so even a big book turns quickly.
  function computeSegments() {
    const n = paragraphs.length;
    if (!paged()) return [[0, n]];
    // An article flows from page to page; a book starts each chapter on a new page.
    const starts = web ? [0] : [...new Set([0, ...(item.toc || []).map((t) => t.index).filter((i) => i > 0 && i < n)])].sort((a, b) => a - b);
    const out = [];
    starts.forEach((s, k) => {
      const e = k + 1 < starts.length ? starts[k + 1] : n;
      for (let a = s; a < e; a += 300) out.push([a, Math.min(e, a + 300)]);
    });
    return out;
  }
  const segmentOf = (index) => segments.find(([a, b]) => index >= a && index < b) || segments[segments.length - 1];

  // Make sure the paragraph is laid out (in pages mode, its chapter).
  function ensure(index) {
    const s = segmentOf(Math.max(0, Math.min(index, paragraphs.length - 1)));
    if (!seg || s[0] !== seg[0] || s[1] !== seg[1]) renderRange(s[0], s[1]);
  }

  // Page geometry: two pages side by side when there's room, one otherwise; pages at most 38rem wide.
  function measure() {
    const tocW = !$("#reader-toc").hidden && innerWidth >= 1100 ? 280 : 0;
    const sideW = sideWidth();
    const avail = innerWidth - tocW - sideW - 2 * 56;
    const gap = 72;
    const cols = avail >= 900 ? 2 : 1;
    const pageMax = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--page-w")) || 608; // line width (reader-look.js)
    const pageW = Math.floor(Math.min(pageMax, (avail - gap * (cols - 1)) / cols));
    const width = cols * pageW + gap * (cols - 1);
    const main = $("#reader-main");
    main.style.left = `${tocW + Math.max(16, (innerWidth - tocW - sideW - width) / 2)}px`;
    main.style.width = `${width}px`;
    textEl.style.columnWidth = `${pageW}px`;
    textEl.style.columnGap = `${gap}px`;
    const stride = pageW + gap;
    const pages = Math.max(1, Math.ceil((textEl.scrollWidth + gap - 2) / stride));
    const spreads = Math.max(1, Math.ceil(pages / cols));
    geo = { cols, pageW, gap, stride, pages, spreads, spread: Math.min(geo ? geo.spread : 0, spreads - 1) };
    viewport.scrollLeft = geo.spread * cols * stride;
  }
  // The place to keep in view when the layout changes (pictures loading, a resize, pages or scroll):
  // the top of the page you turned to, or (exact) the very place you opened or came back to.
  let keepAt = null;
  // Where a place is drawn now: the exact character (not its sentence: a sentence can start on the
  // page before), or the picture of a picture-only spread (place.fig).
  function placeRect(at) {
    if (at.fig && at.fig.isConnected) return [...at.fig.getClientRects()].find((x) => x.height) || null;
    if (!nodes.has(at.index)) return null;
    const r = rangeIn(nodes.get(at.index), at.charIndex, at.charIndex + 1);
    return (r && [...r.getClientRects()].find((x) => x.height)) || null;
  }
  let relayoutTimer = null;
  function relayoutSoon() {
    clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(relayout, 120);
  }
  function relayout() {
    clearTimeout(relayoutTimer);
    if (pdfOn()) { pdfView.relayout(); placeChips(); renderPageInfo(); return; }
    if (view === "pdf" || !paged() || !seg) return;
    const reading = state && following;
    const at = reading ? { index: current.index, charIndex: current.charIndex } : keepAt || topOfSpread();
    const atStart = geo && geo.spread === 0 && !at.exact; // (a place you opened can be further down the first page)
    measure();
    if (atStart && !reading) goSpread(0);
    else {
      const rect = placeRect(at);
      if (rect) { goSpread(Math.floor(pageOfRect(rect) / geo.cols)); keepAt = at; } // kept as it was, so laying out again and again never creeps back
    }
    placeChips();
    renderPageInfo();
  }
  // Wide windows (1100 px and up): a panel on the right (Highlights, Bookmarks, Search, Inspect) makes
  // room for itself instead of covering the page; narrower, it lies over the text as a drawer.
  const SIDE_PANELS = ["#reader-hl-panel", "#reader-bm-panel", "#reader-search-panel", "#reader-insp", "#reader-xray", "#reader-words-panel"]; // #reader-xray: Copywork's X-ray sheet (reader-copywork.js)
  function sideWidth() {
    if (innerWidth < 1100) return 0;
    for (const sel of SIDE_PANELS) { const el = $(sel); if (el && !el.hidden) return Math.ceil(el.getBoundingClientRect().width); }
    return 0;
  }
  // One side panel at a time, for every panel in SIDE_PANELS: the one that just opened stays, the
  // others close through their own close (registered by each panel: ReaderHost.sidePanel), else
  // they are hidden. No panel lists the others.
  const sideClosers = new Map([["#reader-hl-panel", () => setHlPanel(false)]]);
  let sideOpen = new Set();
  function oneSidePanel() {
    const open = SIDE_PANELS.filter((sel) => { const el = $(sel); return el && !el.hidden; });
    const fresh = open.filter((sel) => !sideOpen.has(sel));
    if (open.length > 1 && fresh.length) {
      const keep = fresh[fresh.length - 1];
      for (const sel of open) if (sel !== keep) { const close = sideClosers.get(sel); if (close) close(); else $(sel).hidden = true; }
    }
    sideOpen = new Set(SIDE_PANELS.filter((sel) => { const el = $(sel); return el && !el.hidden; }));
  }
  let sideNow = 0;
  function syncSide() {
    oneSidePanel();
    const w = sideWidth();
    if (w === sideNow) return;
    sideNow = w;
    document.body.style.setProperty("--side-w", `${w}px`);
    // Open and closed again, the page comes back to the same words: the place before the panel is kept,
    // not the top of the narrower page it moved to.
    const at = paged() && seg && !pdfOn() ? keepAt || topOfSpread() : null;
    if (pdfOn() || (paged() && seg)) relayout(); else placeChips();
    if (at) keepAt = at;
  }
  new MutationObserver(syncSide).observe(document.body, { attributes: true, attributeFilter: ["hidden"], subtree: true });
  addEventListener("resize", syncSide);

  function goSpread(n) {
    if (!geo) return;
    geo.spread = Math.max(0, Math.min(n, geo.spreads - 1));
    viewport.scrollLeft = geo.spread * geo.cols * geo.stride;
    keepAt = topOfSpread();
    placeChips();
    renderPageInfo();
    markSection();
  }
  const pageOfRect = (r) => Math.floor((r.left - viewport.getBoundingClientRect().left + viewport.scrollLeft + 2) / geo.stride);

  // A page turn you make yourself: past the last page goes on to the next chapter.
  function turn(dir) {
    if (pdfOn()) { scrolling(); stopFollowing(); hidePopups(); pdfView.turn(dir); return; }
    if (!paged() || !geo || !seg) return;
    setOut();
    stopFollowing();
    hidePopups();
    const next = geo.spread + dir;
    if (next >= 0 && next < geo.spreads) { goSpread(next); followIfHere(); arriveSoon(dir); return; }
    const at = segments.findIndex((s) => s[0] === seg[0]);
    const target = segments[at + dir];
    if (!target) { arriveSoon(0); return; }
    renderRange(target[0], target[1]);
    goSpread(dir > 0 ? 0 : geo.spreads - 1);
    followIfHere();
    arriveSoon(dir);
  }
  // Turning back to the page being read picks up following again, so the pages keep turning by themselves.
  function followIfHere() {
    if (!state || following || current.index < 0 || !shown(current.index)) return;
    const w = wordRect(current.index, current.charIndex);
    if (w && Math.floor(pageOfRect(w) / geo.cols) === geo.spread) setFollowing(true);
  }

  function setLayout(next, keep) {
    layout = next;
    try { localStorage.setItem(LAYOUT_KEY, next); } catch {}
    document.body.classList.toggle("pages", paged());
    $("#reader-layout").innerHTML = paged() ? ICON_SCROLL : ICON_PAGES;
    $("#reader-layout").title = paged() ? "Scroll instead of pages" : "Show as pages";
    $("#reader-layout").setAttribute("aria-label", $("#reader-layout").title);
    const main = $("#reader-main");
    if (!paged()) { main.style.left = ""; main.style.width = ""; textEl.style.columnWidth = ""; textEl.style.columnGap = ""; geo = null; }
    segments = computeSegments();
    seg = null;
    if (pdfOn()) { pdfView.setPaged(paged()); renderPageInfo(); return; }
    if (!paragraphs.length) return;
    const at = keep ?? 0;
    ensure(at);
    showAt(at, 0, false);
  }

  // The paragraph and character at the top of the first page you can see (pages mode).
  function topOfSpread() {
    if (pdfOn()) return pdfView.top() || { index: 0, charIndex: 0 };
    const v = viewport.getBoundingClientRect();
    const pos = document.caretPositionFromPoint ? document.caretPositionFromPoint(v.left + 6, v.top + 8) : null;
    const node = pos && pos.offsetNode;
    const el = node && (node.nodeType === 3 ? node.parentElement : node).closest && (node.nodeType === 3 ? node.parentElement : node).closest("[data-i]");
    if (!el || node.nodeType !== 3) {
      // A spread showing only a picture: the place is that picture (kept as `fig`, so a relayout
      // turns back to it), counted as the paragraph after it.
      const fig = !pdfOn() && [...textEl.querySelectorAll("figure")].find((f) => [...f.getClientRects()].some((r) => r.height && r.right > v.left + 2 && r.left < v.right - 2));
      if (fig && !nodes.has(firstShown())) { let n = fig.nextElementSibling; while (n && !n.dataset.i) n = n.nextElementSibling; return { index: n ? Number(n.dataset.i) : firstVisible(), charIndex: 0, fig }; }
      // Something lies over the top of the page (a panel, a popover), or it starts with a gap.
      const i = firstVisible();
      return { index: i, charIndex: geo ? firstChar(i, (r) => Math.floor(pageOfRect(r) / geo.cols) >= geo.spread) : 0 };
    }
    let offset = 0;
    for (const n of textNodes(el)) { if (n === node) return { index: Number(el.dataset.i), charIndex: offset + pos.offset }; offset += n.length; }
    return { index: Number(el.dataset.i), charIndex: 0 };
  }

  // A paragraph's first character that is `here` (its box; everything after it is here too).
  function firstChar(i, here) {
    let lo = 0, hi = nodes.has(i) ? lengths[i] : 0;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      let r = null;
      for (let k = mid; !r && k < mid + 8; k++) r = wordRect(i, k); // a space at a line's end has no box
      if (r && !here(r)) lo = mid + 1; else hi = mid;
    }
    return lo < lengths[i] ? lo : 0;
  }

  // The first paragraph you can see, for the chapter name and the page line.
  function firstVisible() {
    if (pdfOn()) { const t = pdfView.top(); return t ? t.index : 0; }
    if (paged()) {
      const shown = firstShown();
      if (shown >= 0) return shown;
      // No text on this spread (only a picture): the first paragraph after it.
      const v = viewport.getBoundingClientRect();
      for (const [i, el] of nodes) if ([...el.getClientRects()].some((r) => r.height && r.left >= v.right - 2)) return i;
      return seg ? seg[0] : 0;
    }
    const col = textEl.getBoundingClientRect(); // a point inside the text column, wherever it sits
    const hit = document.elementFromPoint(col.left + Math.min(col.width / 2, 200), 90);
    const el = hit && hit.closest && hit.closest("[data-i]");
    if (el) return Number(el.dataset.i);
    // The point fell between paragraphs, on a picture, an X-ray name or a chip: the first paragraph
    // crossing the top of the reading area (as in pages), never paragraph 0 by default.
    const line = readingTop();
    const list = [...nodes]; // in reading order, top to bottom: the first whose bottom is below the line
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid][1].getBoundingClientRect().bottom > line) hi = mid; else lo = mid + 1; }
    return lo < list.length ? list[lo][0] : (seg ? seg[0] : 0);
  }
  // Pages: the first paragraph with a line on the spread you see (-1: none, a picture-only spread).
  function firstShown() {
    const v = viewport.getBoundingClientRect();
    for (const [i, el] of nodes) if ([...el.getClientRects()].some((r) => r.right > v.left + 2 && r.left < v.right - 2 && r.height)) return i;
    return -1;
  }
  // Scroll: the top of the reading area (just under the top bar).
  const readingTop = () => { const top = $(".reader-top"); return (top ? Math.max(0, top.getBoundingClientRect().bottom) : 0) + 8; };

  // "Page 3 of 18 · 34%"
  function renderPageInfo() {
    const info = $("#reader-pageinfo");
    if (!item || (!paragraphs.length && !pdfOn())) { info.textContent = ""; return; }
    const reading = !!(state && following && current.index >= 0);
    const top = pdfOn() && !reading ? pdfView.top() : null;
    const at = reading ? current.index : top ? top.index : firstVisible();
    const into = reading ? current.charIndex : top ? top.charIndex : 0;
    const weights = itemWeights();
    const total = ListenModel.weightTotal(weights);
    const pct = total ? Math.floor((ListenModel.offsetIn(weights, at, into) / total) * 100) : 0;
    const parts = [];
    if (pdfOn()) { const row = pdfView.rowPages(); parts.push(row.length > 1 ? `Pages ${row[0] + 1}–${row[row.length - 1] + 1} of ${pdfView.pages}` : `Page ${row[0] + 1} of ${pdfView.pages}`); }
    else if (paged() && geo) parts.push(`Page ${Math.min(geo.pages, geo.spread * geo.cols + 1)} of ${geo.pages}`);
    if (paragraphs.length) parts.push(`${pct}%`);
    info.textContent = parts.join(" · "); // time left (chapter, book) is in the header, with time listened
    renderStats();
    checkEnd();
  }

  // ── Contents ──
  function renderToc() {
    // The PDF pages view lists the PDF's own outline (with page numbers) when it has one.
    const outline = pdfOn() ? pdfView.outline : [];
    if (outline.length >= 2) { renderOutline(outline); return; }
    const toc = ListenModel.tocTimes(ListenModel.weightsOf(item), item.toc || [], rate());
    $("#reader-toc-toggle").hidden = toc.length < 2;
    $("#reader-prev").hidden = $("#reader-next").hidden = toc.length < 2;
    // Each entry shows its length (to the next entry at its level or above: a part's is its total);
    // where it starts in the audio is in its tooltip.
    const total = ListenModel.progress(item, rate()).duration;
    const lengthOf = (k) => {
      const level = toc[k].level || 1;
      const next = toc.slice(k + 1).find((t) => !t.skip && (t.level || 1) <= level);
      return (next ? next.at : total) - toc[k].at;
    };
    const lengthLabel = (s) => (Math.round(s / 60) < 1 ? "< 1 min" : ListenModel.formatLeft(s));
    const row = (entry, k, inGroup) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `reader-toc-item level-${entry.level || 1}${entry.skip ? " skipped" : ""}`;
      button.title = entry.skip ? "Skipped while listening" : `Starts at ${ListenModel.formatTime(entry.at)}`;
      button.dataset.index = String(entry.index);
      const name = document.createElement("span");
      name.textContent = entry.title;
      const time = document.createElement("span");
      time.className = "reader-toc-time";
      time.textContent = entry.skip ? (inGroup ? "" : "Skipped") : lengthLabel(lengthOf(k));
      button.append(name, time);
      button.addEventListener("click", () => {
        lookAround();
        stopFollowing();
        showAt(entry.index, 0, false);
        if (innerWidth < 1100) setToc(false);
      });
      const li = document.createElement("li");
      li.append(button);
      return li;
    };
    // A run of skipped sections (the front matter, the back matter) folds into one row.
    const items = [];
    tocButtons = [];
    tocGroups = [];
    const firstRead = toc.findIndex((t) => !t.skip), lastRead = toc.map((t) => !t.skip).lastIndexOf(true);
    for (let k = 0; k < toc.length;) {
      let end = k;
      while (toc[k].skip && end < toc.length && toc[end].skip) end++;
      if (end - k < 2) { const li = row(toc[k], k, false); tocButtons.push(li.firstChild); items.push(li); k++; continue; }
      const key = toc[k].index;
      const open = openTocGroups.has(key);
      const name = firstRead < 0 || end <= firstRead ? "Front matter" : k > lastRead ? "Back matter" : "Skipped";
      const fold = document.createElement("button");
      fold.type = "button";
      fold.className = "reader-toc-item reader-toc-fold skipped";
      fold.title = `Skipped while listening: ${toc.slice(k, end).map((t) => t.title).join(", ")}`;
      fold.setAttribute("aria-expanded", String(open));
      const label = document.createElement("span");
      label.textContent = `${name} · ${end - k}`;
      const chevron = document.createElement("span");
      chevron.className = "fold-chevron";
      fold.append(label, chevron);
      const list = document.createElement("ol");
      list.className = "reader-toc-sub";
      list.hidden = !open;
      for (let j = k; j < end; j++) { const li = row(toc[j], j, true); tocButtons.push(li.firstChild); list.append(li); }
      fold.addEventListener("click", () => {
        const now = list.hidden;
        list.hidden = !now;
        fold.setAttribute("aria-expanded", String(now));
        if (now) openTocGroups.add(key); else openTocGroups.delete(key);
        markSection();
      });
      const li = document.createElement("li");
      li.append(fold, list);
      items.push(li);
      tocGroups.push(fold);
      k = end;
    }
    $("#reader-toc-list").replaceChildren(...items);
    markSection();
  }
  function renderOutline(outline) {
    $("#reader-toc-toggle").hidden = false;
    $("#reader-prev").hidden = $("#reader-next").hidden = (item.toc || []).length < 2;
    tocGroups = [];
    tocButtons = outline.map((entry, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `reader-toc-item level-${entry.level || 1}`;
      button.dataset.outline = String(i);
      const name = document.createElement("span");
      name.textContent = entry.title;
      const where = document.createElement("span");
      where.className = "reader-toc-time";
      where.textContent = `p. ${entry.page + 1}`;
      button.append(name, where);
      button.addEventListener("click", () => {
        lookAround();
        stopFollowing();
        hidePopups();
        pdfView.goOutline(entry);
        if (innerWidth < 1100) setToc(false);
        markSection();
        renderPageInfo();
      });
      const li = document.createElement("li");
      li.append(button);
      return button;
    });
    $("#reader-toc-list").replaceChildren(...tocButtons.map((b) => b.parentElement));
    markSection();
  }
  function markSection() {
    if (!item) return;
    const outline = pdfOn() ? pdfView.outline : [];
    if (outline.length >= 2) {
      const here = PdfViewModel.outlineAt(outline, pdfView.rowPages().slice(-1)[0]); // a spread: its right page
      const at = here ? outline.indexOf(here) : -1;
      for (const b of tocButtons) b.classList.toggle("current", Number(b.dataset.outline) === at);
      $("#reader-chapter").textContent = here ? here.title : "";
      return;
    }
    const at = state && following && current.index >= 0 ? current.index : firstVisible();
    const here = ListenModel.sectionAt(item.toc || [], at);
    for (const b of tocButtons) b.classList.toggle("current", !!here && Number(b.dataset.index) === here.index);
    // A folded run of skipped sections stands in for the one you're in.
    for (const g of tocGroups) g.classList.toggle("current", g.getAttribute("aria-expanded") !== "true" && !!g.nextElementSibling.querySelector(".current"));
    $("#reader-chapter").textContent = here ? here.title : "";
  }
  function setToc(open) {
    $("#reader-toc").hidden = !open;
    $("#reader-toc-toggle").setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("toc-open", open);
    if (pdfOn()) { pdfView.relayout(); renderPageInfo(); return; }
    relayout();
  }
  $("#reader-toc-toggle").addEventListener("click", () => setToc($("#reader-toc").hidden));
  $("#reader-toc-close").addEventListener("click", () => setToc(false));
  // The panels are one family: closing one (its ✕ or Esc) gives the keyboard back to its button.
  const PANEL_BUTTONS = [["#reader-toc", "#reader-toc-toggle"], ["#reader-hl-panel", "#reader-hl-toggle"], ["#reader-bm-panel", "#reader-bm-toggle"], ["#reader-search-panel", "#reader-search-toggle"]];
  function focusBackSoon() {
    const from = document.activeElement;
    for (const [panel, button] of PANEL_BUTTONS) {
      const el = $(panel);
      if (el && from && el.contains(from)) requestAnimationFrame(() => { if (el.hidden && $(button)) $(button).focus(); });
    }
  }
  document.addEventListener("click", (event) => { if (event.target.closest && event.target.closest(".reader-hl-head [aria-label^='Close']")) focusBackSoon(); }, true);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") focusBackSoon(); }, true);
  $("#reader-layout").addEventListener("click", () => {
    settlePlace();
    const at = placeNow();
    setLayout(paged() ? "scroll" : "pages", at.index);
    if (!pdfOn()) showPlace(at);
  });

  // ── Bookmarks in the margin ──
  function renderMarks() {
    if (pdfView) pdfView.renderMarks();
    for (const old of textEl.querySelectorAll(".reader-mark")) old.remove();
    for (const mark of (item && item.bookmarks) || []) {
      const el = nodes.get(mark.index);
      if (!el) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "reader-mark";
      button.dataset.x = "";
      button.title = `Bookmark: ${mark.snippet}`;
      button.setAttribute("aria-label", "Play from this bookmark");
      button.innerHTML = MARK;
      button.addEventListener("click", (event) => { event.stopPropagation(); playFrom(mark.index, mark.charIndex); });
      el.prepend(button);
    }
  }

  // ── Highlighting and following ──
  function paint(index, charIndex, length, withWord) {
    if (!HL) return;
    CSS.highlights.delete("reader-word");
    const sentence = sentenceRanges(index, charIndex);
    if (!sentence.length) { CSS.highlights.delete("reader-sentence"); return; }
    // Listening marks are drawn above your own highlights (priority), so both always show.
    CSS.highlights.set("reader-sentence", withPriority(new Highlight(...sentence), 1));
    if (withWord) {
      const [w0, w1] = ListenModel.wordBounds(paragraphs[index], charIndex, length);
      const word = w1 > w0 ? rangesOf(index, w0, index, w1) : [];
      if (word.length) CSS.highlights.set("reader-word", withPriority(new Highlight(...word), 2));
    }
  }
  function withPriority(h, n) { h.priority = n; return h; }
  function clearPaint() { if (HL) { CSS.highlights.delete("reader-sentence"); CSS.highlights.delete("reader-word"); } }
  // After the text is laid out again, put the marks back.
  function repaint() {
    if (state && current.index >= 0 && shown(current.index)) paint(current.index, current.charIndex, 0, false);
    else if (state) clearPaint();
    if (leftOffAt && shown(leftOffAt.index)) markLeftOff();
  }

  function rectOf(index, charIndex) {
    if (pdfOn()) return pdfView.rectOf(index, ListenModel.sentenceBounds(paragraphs[index] || "", charIndex || 0)[0]);
    const r = sentenceRanges(index, charIndex)[0];
    const rects = r ? [...r.getClientRects()].filter((x) => x.height) : [];
    return rects[0] || (nodes.get(index) ? nodes.get(index).getBoundingClientRect() : null);
  }
  function wordRect(index, charIndex) {
    const len = lengths[index] || 0, at = Math.max(0, Math.min(charIndex || 0, len - 1));
    const r = len ? rangesOf(index, at, index, at + 1)[0] : null;
    return r ? [...r.getClientRects()].find((x) => x.height) || null : null;
  }
  const barTop = () => { const bar = $("#reader-bar"); return bar.hidden ? innerHeight : bar.getBoundingClientRect().top; };

  // Bring a passage into view: in pages mode, turn to its page (laying out its chapter first).
  function reveal(index, charIndex, force) {
    if (index < 0 || index >= paragraphs.length) return;
    if (!paged() || pdfOn()) keepAt = null;
    if (pdfOn()) { pdfView.reveal(index, charIndex, force); return; }
    ensure(index);
    const r = rectOf(index, charIndex);
    if (!r) return;
    if (paged()) {
      // The word being spoken, not where its sentence began: a sentence that runs onto the next page
      // turns the page when the voice gets there.
      const w = wordRect(index, charIndex) || r;
      const spread = Math.floor(pageOfRect(w) / geo.cols);
      if (spread !== geo.spread) goSpread(spread);
      else if (force) keepAt = { index, charIndex }; // already on this page: from here on, this is the passage to keep in view
      return;
    }
    const inView = r.top >= 70 && r.bottom <= barTop() - 40;
    if (inView && !(force && Date.now() - forcedAt < 900)) return;
    if (force) forcedAt = Date.now();
    // Long jumps go straight there; a long smooth scroll can stall in a busy or background tab.
    const dy = r.top - innerHeight * 0.38;
    scrollBy({ top: dy, behavior: Math.abs(dy) > innerHeight * 2 ? "auto" : motion() });
  }
  function revealSoon() {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { if (state && following) reveal(current.index, current.charIndex, false); }, 900);
  }
  function setFollowing(on) {
    if (following === on) return;
    following = on;
    renderBack();
    send({ type: "listenFollow", following: on, readerItem: itemId });
  }
  // Reading on from a paused Listen: the paused place comes along (savePlace), so nothing is left to go back to.
  const readingOn = () => !!(state && !state.playing && onPlace && canSave());
  const stopFollowing = () => { if (state && following) { if (readingOn()) following = false; else setFollowing(false); } };
  const renderBack = () => { $("#reader-back").hidden = following || !state || readingOn(); };

  // ── Your place, saved while you read silently ──
  // One place per book or article, shared with Listen (the queue item's index and charIndex), saved
  // through the worker. Only you move it: a page turn, a scroll (wheel, touch, keys, the scroll bar) or
  // the pacer, starting from the page that holds it; laying out again, jumps and opening a book never
  // do. Elsewhere you are looking around until you read on (ReadingPlaceModel). While Listen speaks this
  // item the place is Listen's. Research panes never save. Saved once you rest, and when the page hides.
  const REST = 600;
  let onPlace = false;       // the move under way began on the page with the saved place
  let wait = ReadingPlaceModel.look(Date.now());
  let restTimer = 0;         // a move not saved yet
  let restBy = 0;            // pages: how many screens it has gone so far
  let setOutTop = 0;         // scroll and PDF pages: where it began
  let lastMove = 0;          // a scroll event this soon after your wheel, touch or key is yours
  let dragged = false;       // the scroll bar (or Home, End): a jump, not reading on
  let rereading = false;     // a finished item opened again (one finished on this visit keeps no place)
  let run = ReadingPlaceModel.calm(Date.now()); // how far ahead of a fast reader you are
  let runTop = 0;            // scroll and PDF pages: the scroll position counted so far
  let flicked = false;       // this move went faster than anyone reads: looking around
  let carried = null;        // the place before this run took it along: a flick gives it back
  let sent = false;          // paused Listen: your last place is stored first, then its session moves there
  let paced = false;         // the pacer moved the page: always reading
  let leftAt = document.hidden ? Date.now() : 0; // when you left this window (0: you're here)
  let seenAt = Date.now();   // when you last moved here, or came back
  let asking = null;         // the iPad is being asked for a newer place: { since (when you left), moved }
  let opened = false;        // laid out: a jump can be shown
  let replaced = false;      // the text was replaced (OCR): this page's places mean nothing now
  const canSave = () => !pane && !!item && paragraphs.length > 0 && !replaced && (item.status !== "done" || rereading);
  const scroller = () => (pdfOn() ? { top: pdfEl.scrollTop, height: pdfEl.clientHeight } : { top: scrollY, height: innerHeight });
  const figOf = (src) => (src ? [...textEl.querySelectorAll("figure")].find((f) => f.dataset.fig === src) : null) || undefined;
  function savedPlace() {
    const mine = ListenModel.placeOf(item), at = state && current.index >= 0 && !sent ? { index: current.index, charIndex: current.charIndex } : mine;
    return { ...at, fig: ReadingPlaceModel.same(at, mine) ? figOf(item.placeFig) : undefined };
  }
  function onScreen(at) {
    if (pdfOn()) {
      const r = pdfView.rectOf(at.index, at.charIndex), v = pdfEl.getBoundingClientRect();
      return r && r.height ? r.bottom > v.top && r.top < v.bottom : pdfView.rowPages().includes(pdfView.pageOfPlace(at.index, at.charIndex));
    }
    if (!seg) return false;
    if (paged() && !at.index && !at.charIndex && seg[0] === 0 && geo.spread === 0) return true; // the start, with its cover
    const r = placeRect(at) || (nodes.has(at.index) ? wordRect(at.index, at.charIndex) : null);
    if (!r) return false;
    return paged() ? Math.floor(pageOfRect(r) / geo.cols) === geo.spread : r.bottom > readingTop() && r.top < barTop();
  }
  // You start to move (again): is the saved place here?
  function setOut() {
    if (!canSave() || restTimer) return;
    if (Date.now() - seenAt > ReadingPlaceModel.AWAY) askIPad(seenAt);
    seenAt = Date.now();
    if (asking) asking.moved = true;
    const back = !onPlace;
    onPlace = !(state && state.playing) && onScreen(savedPlace());
    if (onPlace && back) { run = ReadingPlaceModel.calm(Date.now()); carried = null; } // at your page again: a new start
    restBy = 0; dragged = false;
    setOutTop = runTop = scroller().top;
  }
  function hurry(screens) {
    const now = Date.now();
    if (!ReadingPlaceModel.ahead(run, now)) carried = null;
    run = ReadingPlaceModel.rush(run, screens, now);
    if (run.fast) flicked = true;
  }
  function arriveSoon(screens) {
    if (!canSave()) return;
    if (screens) hurry(screens);
    restBy += screens;
    clearTimeout(restTimer);
    restTimer = setTimeout(arrive, REST);
  }
  // You scroll by yourself (wheel, touch, keys, the pacer): setOut now, arriveSoon when it stops.
  function scrolling(jump = false) {
    if (paged() && !pdfOn()) return;
    keepAt = null;
    if (!canSave()) return;
    setOut();
    if (jump) dragged = true;
    lastMove = Date.now();
  }
  function scrolled() {
    if (Date.now() - lastMove > 1000) return;
    lastMove = Date.now(); // a long glide is one move
    const s = scroller();
    hurry((s.top - runTop) / Math.max(1, s.height));
    runTop = s.top;
    arriveSoon(0);
  }
  function arrive() {
    clearTimeout(restTimer);
    restTimer = 0;
    if (!canSave()) return;
    const s = scroller(), flick = flicked && !paced, byPacer = paced;
    flicked = paced = false;
    const screens = paged() && !pdfOn() ? restBy : (s.top - setOutTop) / Math.max(1, s.height);
    restBy = 0; setOutTop = s.top;
    if (!screens) { if (readingOn()) following = true; return; }
    if (dragged || flick) onPlace = false;
    const step = ReadingPlaceModel.step(wait, screens, Date.now());
    wait = step.wait;
    if (state && state.playing) { onPlace = false; carried = null; return; }
    if (flick) { if (carried) putPlace(carried); carried = null; awayFromReading(); }
    else if (onPlace || byPacer || step.read) savePlace(screens); else awayFromReading();
  }
  const flushPlace = () => { if (restTimer) arrive(); };
  // Before the page moves by itself (laid out again, another view): your last move is saved, the next isn't yours.
  const settlePlace = () => { flushPlace(); lastMove = 0; };
  // About to jump somewhere by a link, a match or a list: what you read so far is saved first.
  function lookAround() {
    settlePlace();
    onPlace = false;
    wait = ReadingPlaceModel.look(Date.now());
    if (!paged() || pdfOn()) keepAt = null;
    awayFromReading();
  }
  // Away from a paused Listen's place after all: "Back to reading" shows, here and in the sidebar.
  function awayFromReading() {
    if (state && !following) send({ type: "listenFollow", following: false, readerItem: itemId });
    renderBack();
  }
  // The exact place at the top of what you see (null: none, a PDF page without text).
  function topPlace() {
    if (pdfOn()) return pdfView.top();
    if (paged()) return topOfSpread();
    const x = Math.max(0, textEl.getBoundingClientRect().left);
    for (let y = readingTop() + 8; y < readingTop() + 240; y += 6) for (const dx of [6, 46, 126]) { const s = spotAt(x + dx, y); if (s) return s; }
    const i = firstVisible();
    return { index: i, charIndex: firstChar(i, (r) => r.bottom > readingTop()) };
  }
  function savePlace(screens) {
    const top = topPlace(), was = savedPlace(), here = onPlace;
    onPlace = true;
    // A small step forward with the old place still in view: it stays (never back by going forward).
    if (!top || (ReadingPlaceModel.same(top, was) && top.fig === was.fig) || (screens > 0 && ReadingPlaceModel.before(top, was) && onScreen(was))) { if (state) following = true; renderBack(); return; }
    if (!carried) carried = here ? was : top; // (read on from elsewhere: that is where this run began)
    putPlace(top);
    renderBack();
  }
  function putPlace(top) {
    const fig = top.fig ? top.fig.dataset.fig : "";
    const { placeFig: _old, ...rest } = item;
    const at = asking ? Math.min(Date.now(), Math.max(asking.since, spokenAt, item.placeAt <= Date.now() ? item.placeAt : 0) + 1) : Date.now();
    item = { ...rest, index: top.index, charIndex: top.charIndex, placeAt: at, ...(fig ? { placeFig: fig } : {}) };
    sent = !!state;
    if (leftOffAt) clearLeftOff();
    ReadingPlaceModel.post({ type: "listenQueue", op: "place", id: itemId, index: top.index, charIndex: top.charIndex, fig, at, count: paragraphs.length });
  }
  // Exactly this place, not its paragraph: its page, its picture, or (scroll) its line near the top.
  function showPlace(at) {
    if (!paragraphs.length) return;
    const index = Math.max(0, Math.min(at.index, paragraphs.length - 1)), place = { index, charIndex: at.charIndex || 0, fig: at.fig, exact: true };
    if (pdfOn()) pdfView.placeAt(place);
    else {
      ensure(index);
      if (paged() && index === seg[0] && !place.charIndex && !place.fig) { goSpread(0); markSection(); return; } // a chapter opens on its first page
      const r = placeRect(place) || wordRect(index, place.charIndex) || rectOf(index, 0);
      if (paged()) { if (r) goSpread(Math.floor(pageOfRect(r) / geo.cols)); }
      else if (!index && !place.charIndex) scrollTo({ top: 0, behavior: "auto" });
      else if (r) scrollBy({ top: r.top - readingTop() - 48, behavior: "auto" });
    }
    keepAt = place;
    markSection();
    renderPageInfo();
  }
  // In another window or tab the 10 seconds stand still; back here they go on. (The place moved there
  // meanwhile: they start again, see storage.onChanged.)
  // Back after a while (or the first move after one): a place read on the iPad since then is the newer
  // one. Until it has been asked, your moves here are saved as made when you left, so that one wins.
  // Without sync the answer comes at once. Silence, or it can't be reached (the lid just opened, the Wi-Fi
  // isn't back): asked again after ASK, twice that, and so on, and once online again, for TRY at most.
  function askIPad(since) {
    if (pane || asking || (state && state.playing)) return;
    let timer = 0, gap = ReadingPlaceModel.ASK;
    const end = () => { if (asking === mine) { asking = null; clearTimeout(timer); } };
    const ask = async () => {
      if (asking !== mine) return;
      timer = setTimeout(ask, gap); gap *= 2; // again, unless it answers first (the worker joins a pull still under way)
      if (!navigator.onLine) return;
      const { status } = await chrome.runtime.sendMessage({ type: "readerSync", op: "pull", wait: true }).catch(() => null) || {};
      heard(status);
    };
    // Answered: sync is off, or a pull that started after this one asked went through (this one's, or any other).
    const started = Date.now();
    const heard = (status) => { if (status && (!status.linked || (!status.syncing && !status.error && status.lastSync >= started))) setTimeout(end, 200); }; // (its news of the queue first)
    const mine = asking = { since, moved: false, heard, now: () => { clearTimeout(timer); gap = ReadingPlaceModel.ASK; ask(); } };
    setTimeout(end, ReadingPlaceModel.TRY);
    ask();
  }
  addEventListener("online", () => { if (asking) asking.now(); });
  const leave = () => { flushPlace(); leftAt ||= Date.now(); };
  const comeBack = () => {
    if (!leftAt) return;
    wait = ReadingPlaceModel.resume(wait, leftAt, Date.now());
    if (Date.now() - leftAt > ReadingPlaceModel.AWAY) askIPad(leftAt);
    leftAt = 0; seenAt = Date.now();
  };
  addEventListener("pagehide", leave);
  addEventListener("blur", leave);
  addEventListener("focus", comeBack);
  document.addEventListener("visibilitychange", () => (document.hidden ? leave() : comeBack()));

  // Scrolling (scroll mode) or turning pages yourself (pages mode: wheel, trackpad swipe, keys, margins).
  let wheelSum = 0, wheelLock = 0;
  // Side panels, the contents and floating layers (class reader-floating: popovers, menus, dialogs)
  // scroll themselves; only the page turns pages.
  const SCROLLS_ITSELF = [...SIDE_PANELS, "#reader-toc", ".reader-floating"].join(", ");
  addEventListener("wheel", (event) => {
    if (event.target.closest && event.target.closest(SCROLLS_ITSELF)) return;
    if (pdfOn()) {
      // PDF pages scroll by themselves; Ctrl+wheel (and a trackpad pinch) zooms around the pointer.
      if (event.ctrlKey || event.metaKey) { event.preventDefault(); const v = pdfEl.getBoundingClientRect(); pdfView.zoomBy(Math.exp(-event.deltaY * 0.01), event.clientX - v.left, event.clientY - v.top); return; }
      scrolling();
      stopFollowing();
      return;
    }
    if (!paged()) { scrolling(); stopFollowing(); return; }
    event.preventDefault();
    if (Date.now() < wheelLock) return;
    wheelSum += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (Math.abs(wheelSum) < 40) return;
    turn(wheelSum > 0 ? 1 : -1);
    wheelSum = 0; wheelLock = Date.now() + 450;
  }, { passive: false, capture: true });
  addEventListener("touchmove", (event) => { if ((paged() && !pdfOn()) || (event.target.closest && event.target.closest(SCROLLS_ITSELF))) return; scrolling(); stopFollowing(); }, { passive: true, capture: true });
  let touchX = null;
  viewport.addEventListener("pointerdown", (event) => { if (event.pointerType === "touch") touchX = event.clientX; });
  viewport.addEventListener("pointerup", (event) => { if (touchX !== null && Math.abs(event.clientX - touchX) > 50) turn(event.clientX < touchX ? 1 : -1); touchX = null; });
  // Keyboard shortcuts (ListenModel.readerShortcut; listed in the "?" popover). Typing in a field
  // or composing (Vietnamese input) is never taken over.
  addEventListener("keydown", (event) => {
    const t = event.target;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable || event.isComposing || event.keyCode === 229) return;
    if ((!paged() || pdfOn()) && /^(PageUp|PageDown|Home|End|ArrowUp|ArrowDown)$/.test(event.key)) { scrolling(/^(Home|End)$/.test(event.key) || event.metaKey); stopFollowing(); } // ⌘↑ and ⌘↓ are Home and End on a Mac
    // PDF pages: + and − zoom (with or without ⌘/Ctrl), 0 fits again.
    if (pdfOn() && !event.altKey && /^[+=\-0]$/.test(event.key)) {
      event.preventDefault();
      if (event.key === "0") pdfView.setZoom(1); else pdfView.step(event.key === "-" ? -1 : 1);
      return;
    }
    const action = ListenModel.readerShortcut(event, paged() || pdfOn());
    if (!action || (action === "toggle" && t.tagName === "BUTTON")) return; // Space on a button presses it
    event.preventDefault();
    runShortcut(action);
  }, true);
  function runShortcut(action) {
    if (action === "nextPage" || action === "prevPage") { turn(action === "nextPage" ? 1 : -1); return; }
    if (action === "forward" || action === "back") { if (state) send({ type: "listenCommand", cmd: "skip", value: action === "forward" ? 15 : -15 }); return; }
    if (action === "nextChapter" || action === "prevChapter") { sectionMove(action === "nextChapter" ? 1 : -1); return; }
    if (action === "toggle") { togglePlay(); return; }
    if (action === "bookmark") { bookmarkHere(); return; }
    if (action === "contents") { if (!$("#reader-toc-toggle").hidden) setToc($("#reader-toc").hidden); return; }
    if (action === "highlights") { setHlPanel($("#reader-hl-panel").hidden); return; }
    if (action === "bookmarks") { if (window.ReaderBookmarks) ReaderBookmarks.toggle(); return; }
    if (action === "help") { setHelp($("#reader-help").hidden); return; }
    if (action === "close") { const open = !hlPop.hidden || [more, aa].some((m) => m && m.classList.contains("open")); hidePopups(); setHelp(false); setSleepMenu(false); setMore(false); setAa(false); if (!open) { setHlPanel(false); if (window.ReaderBookmarks) ReaderBookmarks.set(false); if (window.ReaderWords) ReaderWords.set(false); } if (innerWidth < 1100) setToc(false); }
  }
  // B: a bookmark at the sentence being read, or (not playing) at the top of the page you see.
  function bookmarkHere() {
    if (state) { send({ type: "listenCommand", cmd: "bookmark" }); return; }
    if (!paragraphs.length) return;
    const at = paged() || pdfOn() ? topOfSpread() : { index: firstVisible(), charIndex: 0 };
    send({ type: "listenQueue", op: "bookmarkAt", id: itemId, index: at.index, charIndex: at.charIndex });
  }

  // ── Keyboard help and the sleep timer menu ──
  function setHelp(open) {
    $("#reader-help").hidden = !open;
    $("#reader-help-toggle").setAttribute("aria-expanded", String(open));
  }
  function setSleepMenu(open) {
    $("#reader-sleep-menu").hidden = !open;
    $("#reader-sleep").setAttribute("aria-expanded", String(open));
  }
  $("#reader-help-toggle").addEventListener("click", () => { setMore(false); setHelp($("#reader-help").hidden); });
  // ── More (⋯): layout, the article's page, OCR, Inspect, shortcuts; and Aa: text size, theme, font, lines.
  // Closed by a class (not [hidden]) so research panes still find these buttons. One at a time; Esc or a
  // click elsewhere closes it.
  const more = $(".reader-more"), aa = $(".reader-aa");
  function setMenu(box, open) {
    if (!box) return;
    const was = box.classList.contains("open"), toggle = box.querySelector("button");
    box.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", String(open));
    if (was && !open && box.contains(document.activeElement)) toggle.focus();
  }
  const setMore = (open) => { if (open) setAa(false); setMenu(more, open); };
  const setAa = (open) => { if (open) setMore(false); setMenu(aa, open); };
  $("#reader-more-toggle").addEventListener("click", () => setMore(!more.classList.contains("open")));
  $("#reader-aa-toggle").addEventListener("click", () => setAa(!aa.classList.contains("open")));
  // Choosing an item closes ⋯; Aa stays open (you try a few).
  $("#reader-more-menu").addEventListener("click", (event) => { if (event.target.closest(".reader-more-menu > button, .reader-more-menu > a")) setMore(false); });

  // ── Text size (book and article text; PDF pages zoom instead) ──
  // The place at the top of the page (or the sentence being read) stays on screen as the size changes:
  // pages are measured again and turned to it; in scroll the first paragraph you see keeps its spot.
  const SIZE_KEY = "sidebar-reader-text-size";
  const SIZES = [16, 17, 18, 20, 22, 24, 27, 30];
  const SIZE_DEFAULT = 20;
  let textSize = SIZE_DEFAULT;
  try { const v = Number(localStorage.getItem(SIZE_KEY)); if (SIZES.includes(v)) textSize = v; } catch {}
  function applyTextSize() {
    document.documentElement.style.setProperty("--read-size", `${textSize}px`);
    $("#reader-size-value").textContent = `${Math.round((textSize / SIZE_DEFAULT) * 100)}%`;
    $("#reader-size-down").disabled = textSize <= SIZES[0];
    $("#reader-size-up").disabled = textSize >= SIZES[SIZES.length - 1];
  }
  // A run of size changes keeps the place it started from (not each new page top, which would creep back).
  let sized = null; // { at, spread, seg } after the last change
  function setTextSize(next) {
    if (!SIZES.includes(next) || next === textSize) return;
    keepPlace(() => {
      textSize = next;
      try { localStorage.setItem(SIZE_KEY, String(next)); } catch {}
      applyTextSize();
    });
  }
  // A change that lays the text out again (text size; the look in reader-look.js: font, line width,
  // line spacing) keeps your place: change() runs between taking the place and putting it back.
  function keepPlace(change) {
    settlePlace();
    const reading = !!(state && following && current.index >= 0);
    const same = sized && paged() && geo && seg && sized.spread === geo.spread && sized.seg === seg[0];
    const at = !paragraphs.length ? null : reading ? { index: current.index, charIndex: current.charIndex } : same ? sized.at : placeNow();
    // Scroll: the paragraph that stays put is your place's while it shows, else the first you see.
    const top = !paged() && !pdfOn() && seg && paragraphs.length && nodes.get(keepAt && onScreen(keepAt) ? keepAt.index : firstVisible());
    const before = top ? top.getBoundingClientRect().top : 0;
    // Scroll: only the correction below moves the page; the browser's scroll anchoring is off while
    // the size changes (it corrected too, and the two together could move the reader away).
    const root = document.scrollingElement || document.documentElement;
    if (top) root.style.overflowAnchor = "none";
    change();
    if (!at || pdfOn()) return;
    if (paged() && seg) {
      measure();
      // The exact character, not its sentence (as relayoutSoon), or the picture of a picture-only spread.
      const rect = placeRect(at);
      goSpread(rect ? Math.floor(pageOfRect(rect) / geo.cols) : 0);
      keepAt = at;
      sized = { at, spread: geo.spread, seg: seg[0] };
    } else if (top) {
      scrollBy(0, top.getBoundingClientRect().top - before);
      placeChips();
      requestAnimationFrame(() => requestAnimationFrame(() => { root.style.overflowAnchor = ""; }));
    }
    repaint();
  }
  const sizeStep = (dir) => setTextSize(SIZES[Math.max(0, Math.min(SIZES.length - 1, SIZES.indexOf(textSize) + dir))]);
  $("#reader-size-down").addEventListener("click", () => sizeStep(-1));
  $("#reader-size-up").addEventListener("click", () => sizeStep(1));
  applyTextSize();
  $("#reader-sleep").addEventListener("click", () => setSleepMenu($("#reader-sleep-menu").hidden));
  for (const b of document.querySelectorAll("[data-sleep]")) {
    b.addEventListener("click", () => {
      const v = b.dataset.sleep;
      send({ type: "listenCommand", cmd: "sleep", value: v === "chapter" ? "chapter" : Number(v) });
      setSleepMenu(false);
    });
  }
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#reader-help, #reader-help-toggle")) setHelp(false);
    if (!event.target.closest("#reader-sleep-menu, #reader-sleep")) setSleepMenu(false);
    if (!event.target.closest(".reader-more")) setMore(false);
    if (!event.target.closest(".reader-aa")) setAa(false);
  });
  // The moon button: off, or the time until it pauses (finishing the sentence first).
  function renderSleep() {
    const btn = $("#reader-sleep");
    btn.hidden = !state;
    if (!state) { setSleepMenu(false); return; }
    const sl = state.sleep;
    btn.classList.toggle("on", !!sl);
    $("#reader-sleep-left").textContent = sl ? (sl.kind === "chapter" ? "Chapter" : ListenModel.formatTime(sl.left)) : "";
    btn.title = sl ? (sl.kind === "chapter" ? "Sleep timer: pauses at the end of this chapter" : `Sleep timer: pauses in ${ListenModel.formatTime(sl.left)}`) : "Sleep timer";
    $('#reader-sleep-menu [data-sleep="chapter"]').hidden = (item.toc || []).length < 2;
    const choice = sl ? String(sl.choice) : "0";
    for (const b of document.querySelectorAll("[data-sleep]")) b.setAttribute("aria-checked", String(b.dataset.sleep === choice));
  }

  // ── Stats in the header: time left in this chapter and the book, time listened ──
  let storedStats = null;   // listen_stats_v1, for when this book isn't playing
  let weightsFor = null, weightsCache = [];
  const itemWeights = () => { if (weightsFor !== item) { weightsFor = item; weightsCache = ListenModel.weightsOf(item); } return weightsCache; };
  // reader-pace.js: the pace to count with while Listen isn't playing (a rate, as Listen's), and the chapter line.
  const paceHooks = { rate: null, stats: [] };
  function renderStats() {
    const el = $("#reader-stats");
    if (!item || !paragraphs.length) { el.hidden = true; return; }
    const reading = !!(state && current.index >= 0);
    const at = reading ? current.index : firstVisible();
    const into = reading ? current.charIndex : 0;
    const w = itemWeights();
    const r = (state && state.playing) || !paceHooks.rate ? rate() : paceHooks.rate();
    const chapter = ListenModel.chapterLeft(w, item.toc || [], at, into, r);
    const book = ListenModel.secondsFor(Math.max(0, ListenModel.weightTotal(w) - ListenModel.offsetIn(w, at, into)), r);
    for (const fn of paceHooks.stats) fn({ at, into, weights: w, toc: item.toc || [], listening: !!(state && state.playing) });
    const heard = state ? { today: state.listenedToday || 0, week: state.listenedWeek || 0 } : ListenModel.listened(storedStats);
    const parts = [];
    if (chapter !== null && chapter >= 30) parts.push(`${ListenModel.formatLeft(chapter)} left in chapter`);
    if (book >= 30) parts.push(`${ListenModel.formatLeft(book)} ${web ? "in article" : "in book"}`);
    if (heard.today >= 60) parts.push(`Today ${ListenModel.formatLeft(heard.today)}`);
    if (heard.week >= 60 && Math.round(heard.week / 60) > Math.round(heard.today / 60)) parts.push(`This week ${ListenModel.formatLeft(heard.week)}`);
    el.textContent = parts.join(" · ");
    el.hidden = !parts.length;
  }

  // A short status line (Bookmarked, Sleep timer ended…) from the worker.
  let toastTimer = null;
  function showToast(text) {
    const el = $("#reader-toast");
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }
  addEventListener("pointerdown", (event) => { if (!paged() && event.target === document.documentElement && event.clientX >= document.documentElement.clientWidth) { scrolling(true); stopFollowing(); } }, true);
  document.addEventListener("visibilitychange", () => { if (document.hidden) stopFollowing(); });
  $("#reader-turn-prev").addEventListener("click", () => turn(-1));
  $("#reader-turn-next").addEventListener("click", () => turn(1));
  $("#reader-back").addEventListener("click", () => {
    lookAround();
    setFollowing(true);
    $("#reader-back").hidden = true;
    reveal(current.index, current.charIndex, true);
    markSection();
    renderPageInfo();
  });
  // Tab onto a link or picture on another page: the browser slides the pages to it; turn to its page instead.
  textEl.addEventListener("focusin", (event) => requestAnimationFrame(() => {
    if (!paged() || pdfOn() || !geo || Math.abs(viewport.scrollLeft - geo.spread * geo.cols * geo.stride) < 2) return;
    const r = [...event.target.getClientRects()].find((x) => x.height);
    goSpread(r ? Math.floor(pageOfRect(r) / geo.cols) : geo.spread);
  }));
  let scrollTick = 0;
  addEventListener("scroll", () => {
    scrolled();
    if (Date.now() - scrollTick < 120) return;
    scrollTick = Date.now();
    placeChips();
    if (!state || !following) { markSection(); renderPageInfo(); }
  }, { passive: true });
  addEventListener("resize", relayoutSoon);

  // ── Floating bits: Play from here, You left off here, notes ──
  const playHere = $("#reader-play-here");
  const resumeChip = $("#reader-resume");
  const notePop = $("#reader-note");
  let playHereAt = null;    // { index, charIndex } Play from here starts at
  let leftOffAt = null;
  let noteFrom = null;      // where a note or link was followed from, for Back
  const chipAnchors = new Map(); // chip → () => DOMRect it sits above
  function placeChip(chip, rectFn) {
    chipAnchors.set(chip, rectFn);
    const r = rectFn();
    const v = pdfOn() ? pdfEl.getBoundingClientRect() : paged() ? viewport.getBoundingClientRect() : { left: 0, right: innerWidth };
    // Shown while its line is on screen (a tall paragraph only needs to overlap the screen).
    const visible = !!(r && r.height && r.left >= v.left - 4 && r.right <= v.right + 4 && r.bottom > 60 && r.top < barTop() - 20);
    chip.hidden = !visible;
    if (!visible) return;
    chip.style.top = `${Math.max(60, r.top - chip.offsetHeight - 6)}px`;
    chip.style.left = `${Math.max(8, Math.min(r.left, innerWidth - chip.offsetWidth - 8))}px`;
  }
  function placeChips() { for (const [chip, fn] of chipAnchors) placeChip(chip, fn); }
  function hidePopups() { hidePlayHere(); notePop.hidden = true; hideHlPop(); }
  function hidePlayHere() { playHere.hidden = true; playHereAt = null; chipAnchors.delete(playHere); }

  textEl.addEventListener("click", (event) => {
    const noteBtn = event.target.closest("[data-note]");
    if (noteBtn) { event.preventDefault(); event.stopPropagation(); openNote(noteBtn); return; }
    const link = event.target.closest(".reader-link");
    if (link) {
      event.preventDefault();
      const href = link.dataset.href;
      if (isExternal(href)) { window.open(href, "_blank", "noopener"); return; }
      const at = book.anchors && book.anchors[href];
      if (at !== undefined) follow(Number(link.closest("[data-i]").dataset.i), at);
      return;
    }
    if (event.target.closest(".reader-mark, figure, .reader-end")) return;
    const el = event.target.closest("[data-i]");
    const sel = getSelection();
    notePop.hidden = true;
    if (!el || (sel && !sel.isCollapsed)) { hidePlayHere(); return; }
    // A tap on one of your highlights opens it (colour, note, delete) instead of Play from here.
    if (copyworkHooks.tap && copyworkHooks.tap(spotAt(event.clientX, event.clientY))) { hidePlayHere(); hideHlPop(); return; } // a Craft note
    const tapped = highlightAt(event.clientX, event.clientY);
    if (tapped) { hidePlayHere(); openHlPop({ mode: "edit", id: tapped.h.id }); return; }
    hideHlPop();
    playHereAt = { index: Number(el.dataset.i), charIndex: 0 };
    playHere.hidden = false;
    // Above the line you clicked (in pages, the clicked column of the paragraph).
    const line = event.clientY > 0 && document.caretRangeFromPoint ? document.caretRangeFromPoint(event.clientX, event.clientY) : null;
    const lineRect = line && line.getBoundingClientRect().height ? line.getBoundingClientRect() : null;
    const dy = lineRect ? lineRect.top + scrollY : null;
    const x = event.clientX;
    placeChip(playHere, () => {
      const rects = [...el.getClientRects()].filter((r) => r.height);
      const box = rects.find((r) => r.right > x - 1 && r.left < x + 1) || rects[0];
      if (dy === null || !box) return box;
      return new DOMRect(box.left, dy - scrollY, box.width, lineRect.height); // stays with its line as you scroll
    });
  });
  document.addEventListener("click", (event) => { if (!event.target.closest("#reader-text, #reader-pdf, #reader-play-here, #reader-note, #reader-hl-pop")) hidePopups(); });
  playHere.addEventListener("click", () => { const at = playHereAt; hidePlayHere(); if (at) playFrom(at.index, at.charIndex); });

  // A note's text in a small popover, with "Go to note" when the note is part of the book's text.
  function openNote(button) {
    const href = button.dataset.note;
    const text = (book.noteTexts && book.noteTexts[href]) || "";
    const at = book.anchors && book.anchors[href];
    $("#reader-note-text").textContent = text || "This note isn't in the book's text.";
    $("#reader-note-go").hidden = at === undefined;
    $("#reader-note-go").onclick = () => { notePop.hidden = true; follow(Number(button.closest("[data-i]").dataset.i), at); };
    notePop.hidden = false;
    const r = button.getBoundingClientRect();
    notePop.style.left = `${Math.max(12, Math.min(r.left - 40, innerWidth - notePop.offsetWidth - 12))}px`;
    notePop.style.top = r.bottom + notePop.offsetHeight + 12 < barTop() ? `${r.bottom + 8}px` : `${Math.max(60, r.top - notePop.offsetHeight - 8)}px`;
  }
  $("#reader-note-close").addEventListener("click", () => { notePop.hidden = true; });

  // Follow a link or note inside the book; "Back" returns to where you were.
  function follow(fromIndex, toIndex) {
    lookAround();
    const at = placeNow();
    noteFrom = () => (at.index >= fromIndex - 1 ? showPlace(at) : showAt(fromIndex, 0, false));
    stopFollowing();
    $("#reader-return").hidden = false;
    showAt(toIndex, 0, true);
  }
  $("#reader-return").addEventListener("click", () => {
    $("#reader-return").hidden = true;
    const back = noteFrom;
    noteFrom = null;
    lookAround();
    if (back) back();
  });
  function clearReturn() { noteFrom = null; $("#reader-return").hidden = true; }

  // Opened again without playing: mark where you left off, with Resume beside it.
  function markLeftOff() {
    if (!leftOffAt || !HL) return;
    const r = sentenceRanges(leftOffAt.index, leftOffAt.charIndex);
    if (r.length) CSS.highlights.set("reader-leftoff", withPriority(new Highlight(...r), 1));
    placeChip(resumeChip, () => rectOf(leftOffAt.index, leftOffAt.charIndex));
  }
  function showLeftOff(index, charIndex) { leftOffAt = { index, charIndex }; markLeftOff(); }
  function clearLeftOff() { leftOffAt = null; resumeChip.hidden = true; chipAnchors.delete(resumeChip); if (HL) CSS.highlights.delete("reader-leftoff"); }
  resumeChip.querySelector("button").addEventListener("click", () => { const at = leftOffAt; clearLeftOff(); if (at) playFrom(at.index, at.charIndex); });

  function playFrom(index, charIndex) {
    clearTimeout(restTimer); restTimer = 0; // Listen's place from here on
    following = true;
    $("#reader-back").hidden = true;
    send({ type: "listenQueue", op: "playAt", id: itemId, index, charIndex });
  }
  function togglePlay() {
    if (scanned()) { showToast("This PDF is scanned pages: there's no text to listen to"); return; }
    flushPlace(); // Play starts where you are now
    if (state) send({ type: "listenCommand", cmd: "toggle" });
    else send({ type: "listenQueue", op: "playAt", id: itemId, ...ListenModel.placeOf(item) });
  }

  // Show a passage (Open passage, a contents entry, a link): lay it out and bring it into view;
  // `mark` also marks its sentence when nothing is being read.
  function showAt(index, charIndex, mark) {
    if (!paragraphs.length) return;
    const at = Math.max(0, Math.min(index, paragraphs.length - 1));
    if (pdfOn()) { pdfView.reveal(at, charIndex || 0, true); pdfMark = mark && !state ? { index: at, charIndex: charIndex || 0 } : null; }
    else {
      ensure(at);
      if (paged() && at === seg[0] && !charIndex) goSpread(0); // a chapter opens on its first page
      else reveal(at, charIndex || 0, true);
    }
    if (mark && !state) paint(at, charIndex || 0, 0, false);
    markSection();
    renderPageInfo();
  }

  // ── The bar ──
  $("#reader-play").addEventListener("click", togglePlay);
  $("#reader-skip-back").addEventListener("click", () => (state ? send({ type: "listenCommand", cmd: "skip", value: -15 }) : togglePlay()));
  $("#reader-skip-fwd").addEventListener("click", () => (state ? send({ type: "listenCommand", cmd: "skip", value: 15 }) : togglePlay()));
  $("#reader-prev").addEventListener("click", () => sectionMove(-1));
  $("#reader-next").addEventListener("click", () => sectionMove(1));
  $("#reader-rate").addEventListener("click", () => { if (state) send({ type: "listenCommand", cmd: "rate", value: ListenModel.nextRate(state.rate) }); });
  function sectionMove(dir) {
    if (state) { send({ type: "listenCommand", cmd: dir > 0 ? "next" : "prev" }); return; }
    const target = ListenModel.sectionTarget(item.toc || [], lengths, firstVisible(), 0, dir);
    if (target !== null) { lookAround(); showAt(target, 0, false); }
  }
  function renderBar() {
    $("#reader-bar").hidden = !item || scanned();
    if (!item || scanned()) return;
    const playing = !!(state && state.playing);
    $("#reader-play").innerHTML = playing ? PAUSE : PLAY;
    $("#reader-play").setAttribute("aria-label", playing ? "Pause" : "Play");
    const p = ListenModel.progress(state ? { ...item, index: state.index, charIndex: state.charIndex, status: "next" } : item, rate());
    // As on the sidebar's Listen card: where you are on the left, time left (−) on the right.
    $("#reader-time").textContent = ListenModel.formatTime(p.elapsed);
    $("#reader-left").textContent = `−${ListenModel.formatTime(p.left)}`;
    $("#reader-rate").textContent = (state && state.rateLabel) || `${rate()}×`;
    $("#reader-rate").hidden = !state;
    renderBack();
    renderSleep();
    renderStats();
  }

  // ── Highlights and notes ──
  // Drawn with the Custom Highlight API (one highlight per colour, plus a dotted underline for those
  // with a note), so the text and its nodes stay exactly as they were: pages, links, bookmarks and
  // Listen's sentence and word marks (drawn above, see paint) are untouched. A highlight is found
  // again by its text when the offsets no longer match (HighlightModel.anchor); one whose text is
  // gone stays in the list, marked, and isn't drawn.
  const hlPop = $("#reader-hl-pop");
  let highlights = [];        // stored records, reading order
  let placed = [];            // [{ h, at }]: at = where it is now, or null
  let hlColor = "yellow";     // the last colour used
  let hlTarget = null;        // the popover's subject: { mode: "new", spot, text } or { mode: "edit", id }
  let flashTimer = null;
  try { hlColor = localStorage.getItem("sidebar-reader-hl-color") || "yellow"; } catch {}

  async function loadHighlights() {
    highlights = await HighlightStore.list(itemId).catch(() => []);
    placeHighlights(true);
  }
  // Where each highlight is now; one found at a new place has its offsets stored again (quietly).
  function placeHighlights(store = false) {
    placed = highlights.map((h) => ({ h, at: HighlightModel.anchor(paragraphs, h) }));
    if (store) for (const p of placed) {
      if (!p.at || !p.at.moved) continue;
      const moved = { ...p.h, index: p.at.index, start: p.at.start, endIndex: p.at.endIndex, end: p.at.end };
      p.h = moved;
      highlights = highlights.map((h) => (h.id === moved.id ? moved : h));
      HighlightStore.put(moved).catch(() => {});
    }
    renderHighlights();
    renderHlPanel();
  }
  function renderHighlights() {
    if (!HL) return;
    const sets = Object.fromEntries(HighlightModel.COLORS.map((c) => [c, new Highlight()]));
    const noted = new Highlight();
    for (const { h, at } of placed) {
      if (!at) continue;
      for (const r of rangesOf(at.index, at.start, HighlightModel.endIndexOf(at), at.end)) {
        (sets[h.color] || sets.yellow).add(r);
        if (h.note) noted.add(r.cloneRange());
      }
    }
    for (const c of HighlightModel.COLORS) CSS.highlights.set(`reader-hl-${c}`, sets[c]);
    CSS.highlights.set("reader-hl-noted", noted);
    for (const fn of copyworkHooks.render) fn(); // Copywork's passage and Craft marks, laid out again with these
  }
  async function saveHighlight(h) {
    await HighlightStore.put(h);
    highlights = HighlightModel.sorted([...highlights.filter((x) => x.id !== h.id), h]);
    placeHighlights();
    HighlightStore.changed(itemId);
  }
  async function deleteHighlight(id) {
    await HighlightStore.remove(id);
    highlights = highlights.filter((h) => h.id !== id);
    placeHighlights();
    HighlightStore.changed(itemId);
  }

  // A point in a paragraph → its character offset (note markers and bookmarks don't count).
  function charOffset(el, node, offset) {
    const r = document.createRange();
    r.setStart(el, 0);
    try { r.setEnd(node, offset); } catch { return 0; }
    let n = 0;
    for (const t of textNodes(el)) {
      if (t === node) return n + offset;
      if (!r.intersectsNode(t)) break;
      n += t.length;
    }
    return n;
  }
  // The selection as { index, start, endIndex, end } in paragraph text, or null outside the text. Either
  // end may lie outside it (a drag up over the toolbar, or past the last line): the part over the text counts.
  function selectionSpot() {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    const inPara = (n) => { const el = (n.nodeType === 3 ? n.parentElement : n).closest("[data-i]"); return el && textEl.contains(el) ? el : null; };
    const hits = [...nodes.values()].filter((el) => r.intersectsNode(el));
    if (!hits.length) return null;
    const a = inPara(r.startContainer), b = inPara(r.endContainer);
    const startEl = a || hits[0], endEl = b || hits[hits.length - 1];
    const index = Number(startEl.dataset.i), endIndex = Number(endEl.dataset.i);
    const start = a ? charOffset(a, r.startContainer, r.startOffset) : 0;
    const end = b ? charOffset(b, r.endContainer, r.endOffset) : lengths[endIndex];
    return endIndex > index || end > start ? { index, start, endIndex, end } : null;
  }
  // The highlight under a point on screen.
  function highlightAt(x, y) {
    const pos = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
    const node = pos && pos.offsetNode;
    const el = node && (node.nodeType === 3 ? node.parentElement : node).closest("[data-i]");
    if (!el || node.nodeType !== 3) return null;
    return HighlightModel.hit(placed, lengths, Number(el.dataset.i), charOffset(el, node, pos.offset));
  }

  // The popover: above the selection (or highlight), below it when there's no room.
  let hlRect = null;
  function placeHlPop(rect) {
    hlRect = rect;
    hlPop.hidden = false;
    const w = hlPop.offsetWidth, h = hlPop.offsetHeight;
    hlPop.style.left = `${Math.max(8, Math.min(rect.left + rect.width / 2 - w / 2, innerWidth - w - 8))}px`;
    hlPop.style.top = `${Math.max(8, rect.top - h - 10 > 60 ? rect.top - h - 10 : Math.min(rect.bottom + 10, innerHeight - h - 8))}px`;
  }
  function openHlPop(target, rect = null) {
    hlTarget = target;
    const editing = target.mode === "edit";
    const h = editing ? highlights.find((x) => x.id === target.id) : null;
    if (editing && !h) { hideHlPop(); return; }
    for (const b of hlPop.querySelectorAll("[data-color]")) b.setAttribute("aria-pressed", String(!!h && h.color === b.dataset.color));
    $("#reader-hl-note-btn").textContent = h && h.note ? "Edit note" : "Add note";
    $("#reader-hl-delete").hidden = !editing;
    $("#reader-hl-shown").hidden = !(h && h.note);
    $("#reader-hl-shown").textContent = h ? h.note : "";
    $("#reader-hl-editor").hidden = true;
    hlPop.dataset.mode = target.mode;
    let box = rect;
    if (!box && h) {
      const p = placed.find((x) => x.h.id === h.id);
      const r = p && p.at ? rangesOf(p.at.index, p.at.start, HighlightModel.endIndexOf(p.at), p.at.end)[0] : null;
      box = r ? [...r.getClientRects()].find((x) => x.height) : null;
    }
    showDefinition(target.mode === "new" ? target.text : h && h.text);
    placeHlPop(box || new DOMRect(innerWidth / 2, innerHeight / 2, 0, 0));
  }
  function hideHlPop() { hlPop.hidden = true; hlTarget = null; showDefinition(""); }

  // A single selected word shows its meaning in the popup (English books; the free dictionary at
  // api.dictionaryapi.dev, sent only that word). Answers are kept for the session.
  const defEl = $("#reader-hl-def");
  const defCache = new Map();
  let defAsk = 0;
  async function lookUp(word) {
    if (defCache.has(word)) return defCache.get(word);
    let found = null;
    for (const w of [word, ...DictionaryModel.baseForms(word)].slice(0, 4)) {
      const res = await fetch(DictionaryModel.url(w)).catch(() => null);
      if (!res) return undefined;                     // offline: don't remember
      if (res.ok) { found = DictionaryModel.parse(await res.json().catch(() => null)); if (found) break; }
      else if (res.status !== 404) return undefined;
    }
    defCache.set(word, found);
    return found;
  }
  async function showDefinition(text) {
    const ask = ++defAsk;
    const lang = (textEl.lang || "en").toLowerCase();
    const word = lang.startsWith("en") && typeof DictionaryModel !== "undefined" ? DictionaryModel.wordOf(text) : "";
    defEl.replaceChildren();
    defEl.hidden = !word;
    if (!word) return;
    const note = (t) => { const p = document.createElement("p"); p.className = "reader-hl-def-none"; p.textContent = t; p.style.margin = "0"; defEl.replaceChildren(p); };
    note(defCache.has(word) ? "" : "Looking up…");
    const found = await lookUp(word);
    if (ask !== defAsk || hlPop.hidden) return;
    if (found === undefined) note("Can't look this word up right now (offline?).");
    else if (!found) note(`No definition found for “${word}”.`);
    else {
      const head = document.createElement("div"); head.className = "reader-hl-def-head";
      const w = document.createElement("span"); w.className = "reader-hl-def-word"; w.textContent = found.word;
      head.append(w);
      if (found.phonetic) { const ph = document.createElement("span"); ph.className = "reader-hl-def-ph"; ph.textContent = found.phonetic; head.append(ph); }
      const list = document.createElement("ol");
      for (const sense of found.senses) {
        const li = document.createElement("li");
        const part = document.createElement("span"); part.className = "reader-hl-def-part"; part.textContent = sense.part;
        li.append(part, sense.text);
        if (sense.example) { const ex = document.createElement("span"); ex.className = "reader-hl-def-ex"; ex.textContent = `“${sense.example}”`; li.append(ex); }
        list.append(li);
      }
      defEl.replaceChildren(head, list);
    }
    // The popup grew: keep it on screen, still beside the word.
    if (hlRect && $("#reader-hl-editor").hidden) placeHlPop(hlRect);
    if (found) for (const fn of lookHooks) fn(found, word); // reader-words.js keeps it (ReaderHost.popSpot is still the word's place)
  }
  const lookHooks = [];
  function showNoteEditor(text) {
    $("#reader-hl-editor").hidden = false;
    $("#reader-hl-shown").hidden = true;
    const area = $("#reader-hl-text");
    area.value = text || "";
    area.focus();
    if (!hlPop.hidden) { const r = hlPop.getBoundingClientRect(); if (r.bottom > innerHeight - 8) hlPop.style.top = `${Math.max(60, innerHeight - r.height - 8)}px`; }
  }
  // New highlight from the selection in the popover; the selection is let go.
  async function createFromSelection(color) {
    if (!hlTarget || hlTarget.mode !== "new") return null;
    const spot = hlTarget.spot;
    const here = ListenModel.sectionAt(item.toc || [], spot.index);
    const h = HighlightModel.make(paragraphs, itemId, spot, color, Date.now(), here ? here.title : "");
    if (!h) return null;
    hlColor = h.color;
    try { localStorage.setItem("sidebar-reader-hl-color", hlColor); } catch {}
    getSelection().removeAllRanges();
    await saveHighlight(h);
    return h;
  }

  // Selecting text (mouse or keyboard) offers the popover once the selection settles, above the first
  // line of it that is on screen.
  let selTimer = null;
  function selectionSettled() {
    clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      if (!$("#reader-hl-editor").hidden && !hlPop.hidden) return;
      const spot = pdfOn() ? pdfView.selectionSpot() : selectionSpot();
      if (!spot) { if (hlTarget && hlTarget.mode === "new") hideHlPop(); return; }
      const sel = getSelection();
      const rects = [...sel.getRangeAt(0).getClientRects()].filter((r) => r.height);
      const seen = rects.find((r) => r.bottom > 60 && r.top < innerHeight && r.right > 0 && r.left < innerWidth);
      hidePlayHere();
      openHlPop({ mode: "new", spot, text: sel.toString() }, seen || rects[0] || sel.getRangeAt(0).getBoundingClientRect());
    }, 180);
  }
  // A drag can end anywhere: in the margin, over the toolbar, off the page. A press on a control or panel isn't a selection.
  let pressedControl = false;
  document.addEventListener("mousedown", (event) => { pressedControl = !!(event.target.closest && event.target.closest("header, aside, button, input, select, textarea, #reader-hl-pop, #reader-note, #reader-pdf-card")); }, true);
  document.addEventListener("mouseup", () => { if (!pressedControl) selectionSettled(); }, true);
  document.addEventListener("keyup", (event) => { if (event.shiftKey || event.key === "Shift" || /^Arrow/.test(event.key)) selectionSettled(); });
  document.addEventListener("selectionchange", () => { const sel = getSelection(); if (sel && sel.isCollapsed && hlTarget && hlTarget.mode === "new" && $("#reader-hl-editor").hidden) hideHlPop(); });

  // Pressing a button in the popover keeps the selection it is about.
  hlPop.addEventListener("mousedown", (event) => { if (!event.target.closest("textarea")) event.preventDefault(); });
  for (const b of hlPop.querySelectorAll("[data-color]")) {
    b.addEventListener("click", async () => {
      if (!hlTarget) return;
      if (hlTarget.mode === "new") { await createFromSelection(b.dataset.color); hideHlPop(); return; }
      const h = highlights.find((x) => x.id === hlTarget.id);
      if (!h) return;
      hlColor = b.dataset.color;
      try { localStorage.setItem("sidebar-reader-hl-color", hlColor); } catch {}
      await saveHighlight(HighlightModel.edit(h, { color: b.dataset.color }));
      openHlPop({ mode: "edit", id: h.id });
    });
  }
  $("#reader-hl-note-btn").addEventListener("click", async () => {
    if (!hlTarget) return;
    if (hlTarget.mode === "new") {
      const rect = hlPop.getBoundingClientRect();
      const h = await createFromSelection(hlColor);
      if (!h) return;
      hlTarget = { mode: "edit", id: h.id };
      openHlPop(hlTarget, new DOMRect(rect.left + rect.width / 2, rect.bottom + 10, 0, 0));
    }
    const h = highlights.find((x) => x.id === hlTarget.id);
    showNoteEditor(h ? h.note : "");
  });
  $("#reader-hl-save").addEventListener("click", async () => {
    const h = hlTarget && highlights.find((x) => x.id === hlTarget.id);
    if (!h) { hideHlPop(); return; }
    await saveHighlight(HighlightModel.edit(h, { note: $("#reader-hl-text").value }));
    hideHlPop();
    showToast("Note saved");
  });
  $("#reader-hl-cancel").addEventListener("click", hideHlPop);
  $("#reader-hl-text").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); $("#reader-hl-save").click(); }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); hideHlPop(); }
  });
  $("#reader-hl-copy").addEventListener("click", async () => {
    const h = hlTarget && hlTarget.mode === "edit" ? highlights.find((x) => x.id === hlTarget.id) : null;
    const text = h ? h.text : hlTarget ? hlTarget.text : "";
    try { await navigator.clipboard.writeText(text); showToast("Copied"); } catch { showToast("Couldn't copy"); }
    hideHlPop();
  });
  $("#reader-hl-listen").addEventListener("click", () => {
    const h = hlTarget && hlTarget.mode === "edit" ? highlights.find((x) => x.id === hlTarget.id) : null;
    const p = h ? placed.find((x) => x.h.id === h.id) : null;
    const spot = p && p.at ? p.at : hlTarget && hlTarget.spot;
    hideHlPop();
    getSelection().removeAllRanges();
    if (spot) playFrom(spot.index, spot.start);
  });
  $("#reader-hl-delete").addEventListener("click", async () => {
    const id = hlTarget && hlTarget.id;
    hideHlPop();
    if (id) { await deleteHighlight(id); showToast("Highlight deleted"); }
  });

  // ── The Highlights panel: every highlight of this item, with its note; jump to one, or send them to Notes ──
  function setHlPanel(open) {
    $("#reader-hl-panel").hidden = !open; // one side panel at a time: oneSidePanel closes the others
    $("#reader-hl-toggle").setAttribute("aria-expanded", String(open));
    if (open) renderHlPanel();
  }
  function renderHlPanel() {
    const count = highlights.length;
    $("#reader-hl-count").textContent = count ? String(count) : "";
    $("#reader-hl-empty").hidden = count > 0;
    $("#reader-hl-send").hidden = !count;
    if ($("#reader-hl-panel").hidden) return;
    $("#reader-hl-list").replaceChildren(...placed.map(({ h, at }) => {
      const li = document.createElement("li");
      li.className = `reader-hl-item c-${h.color}`;
      li.dataset.id = h.id;
      const go = document.createElement("button");
      go.type = "button";
      go.className = "reader-hl-go";
      go.disabled = !at;
      go.title = at ? "Show it in the text" : "This passage isn't in the saved text any more";
      const section = at ? ListenModel.sectionAt(item.toc || [], at.index) : null;
      const where = document.createElement("span");
      where.className = "reader-hl-where";
      where.textContent = at ? (section ? section.title : "") : "Not found in this version";
      const quote = document.createElement("span");
      quote.className = "reader-hl-quote";
      quote.textContent = HighlightModel.snippet(h.text, 220);
      go.append(...(where.textContent ? [where] : []), quote);
      if (h.note) { const note = document.createElement("span"); note.className = "reader-hl-note"; note.textContent = h.note; go.append(note); }
      go.addEventListener("click", () => jumpToHighlight(h.id));
      const del = document.createElement("button");
      del.type = "button";
      del.className = "reader-hl-del";
      del.title = "Delete highlight";
      del.setAttribute("aria-label", "Delete highlight");
      del.innerHTML = ICON_CLOSE;
      del.addEventListener("click", () => deleteHighlight(h.id));
      li.append(go, del);
      return li;
    }));
  }
  // Show a highlight: lay out its page, bring it into view and flash it.
  function jumpToHighlight(id) {
    const p = placed.find((x) => x.h.id === id);
    if (!p || !p.at) return;
    lookAround();
    stopFollowing();
    showAt(p.at.index, p.at.start, false);
    if (innerWidth < 900) setHlPanel(false);
    if (!HL) return;
    const flash = () => {
      const r = rangesOf(p.at.index, p.at.start, HighlightModel.endIndexOf(p.at), p.at.end);
      if (!r.length) return false;
      CSS.highlights.set("reader-hl-flash", withPriority(new Highlight(...r), 3));
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => CSS.highlights.delete("reader-hl-flash"), 1600);
      return true;
    };
    pendingFlash = flash() ? null : flash; // a PDF page still being laid out flashes once its text is there
  }
  let pendingFlash = null;
  const copyworkHooks = { render: [], tap: null }; // see window.ReaderHost
  // For the Bookmarks panel (reader-bookmarks.js): the item, jumping to a bookmark (its sentence
  // flashes, nothing plays), B's bookmark here, and the toast.
  window.ReaderHooks = {
    itemId, item: () => item, ready: () => paragraphs.length > 0,
    jump(index, charIndex) {
      if (!paragraphs.length || index < 0 || index >= paragraphs.length) return;
      lookAround();
      stopFollowing();
      showAt(index, charIndex, false);
      if (!HL) return;
      const flash = () => {
        const r = sentenceRanges(index, charIndex);
        if (!r.length) return false;
        CSS.highlights.set("reader-hl-flash", withPriority(new Highlight(...r), 3));
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => CSS.highlights.delete("reader-hl-flash"), 1600);
        return true;
      };
      pendingFlash = flash() ? null : flash;
    },
    closeHighlights: () => setHlPanel(false),
    bookmarkHere: () => bookmarkHere(),
    toast: (text) => showToast(text),
  };
  $("#reader-hl-toggle").addEventListener("click", () => setHlPanel($("#reader-hl-panel").hidden));
  $("#reader-hl-close").addEventListener("click", () => setHlPanel(false));
  $("#reader-hl-send").addEventListener("click", async () => {
    const button = $("#reader-hl-send");
    button.disabled = true;
    try {
      const r = await HighlightStore.sendToNotes(item, item.toc || []);
      showToast(r.created ? `Sent ${r.count} ${r.count === 1 ? "highlight" : "highlights"} to Notes · Highlights` : "Updated the note in Notes · Highlights");
    } catch { showToast("Couldn't send to Notes"); }
    button.disabled = false;
  });
  // Highlights changed in another tab of this item (or by the sidebar): load them again.
  chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === "highlightsChanged" && msg.itemId === itemId && paragraphs.length) loadHighlights(); });

  // ── Saved: the end of an article ──
  // The last page (or the bottom, scrolling) of a web article says so, with Mark as read. A saved
  // article (one saved with Save, or still unstarted in Saved) is marked read on its own once you
  // reach the end (after turning or scrolling at least once, so a short one isn't marked the moment
  // it opens), unless it's playing.
  let userMoved = false;
  function buildEnd() {
    const end = document.createElement("div");
    end.className = "reader-end";
    end.dataset.x = "";
    const text = document.createElement("p");
    text.className = "reader-end-text";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "reader-end-mark";
    button.addEventListener("click", () => {
      const read = item.status === "done";
      if (!read) finish(); else send({ type: "listenQueue", op: "markUnread", id: itemId });
      if (!read) showToast("Marked as read");
    });
    end.append(text, button);
    return end;
  }
  function renderEnd() {
    const end = textEl.querySelector(".reader-end");
    if (!end || !item) return;
    const read = item.status === "done";
    end.classList.toggle("read", read);
    end.querySelector(".reader-end-text").textContent = read ? (item.readAt ? "Finished · marked as read" : "Finished") : "End of the article";
    end.querySelector(".reader-end-mark").textContent = read ? "Mark as unread" : "Mark as read";
  }
  // Finished from here on: the move that brought you to the end isn't saved after it.
  function finish() {
    clearTimeout(restTimer); restTimer = 0;
    item = { ...item, status: "done" };
    send({ type: "listenQueue", op: "markRead", id: itemId });
  }
  let autoMarked = false, fromSaved = false; // fromSaved: in Saved when it was opened (reading starts it)
  function checkEnd() {
    if (!userMoved || autoMarked || !web || !item || !(item.readLater || fromSaved) || item.status === "done" || state) return;
    const end = textEl.querySelector(".reader-end");
    const r = end && end.getBoundingClientRect();
    if (!r || !r.height) return;
    const v = paged() ? viewport.getBoundingClientRect() : { left: 0, right: innerWidth };
    if (r.left >= v.left - 4 && r.right <= v.right + 4 && r.top < innerHeight - 40 && r.bottom > 0) {
      autoMarked = true;
      finish();
      showToast("Finished · marked as read");
    }
  }
  const movedByHand = () => { userMoved = true; setTimeout(checkEnd, 250); };
  addEventListener("wheel", movedByHand, { passive: true, capture: true });
  addEventListener("keydown", (event) => { if (/^(Arrow|Page|End$|Home$| $)/.test(event.key) && !/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) movedByHand(); }, { capture: true });
  addEventListener("touchmove", movedByHand, { passive: true, capture: true });
  // Pages: dragging a selection past the page edge must not scroll the spread sideways.
  viewport.addEventListener("scroll", () => {
    if (!paged() || !geo) return;
    const want = geo.spread * geo.cols * geo.stride;
    if (Math.abs(viewport.scrollLeft - want) > 1) viewport.scrollLeft = want;
  });

  // ── PDF pages: a PDF book's own pages (reader-pdf.js) ──
  // "Text | PDF pages" in the top bar, remembered per book. The file and its page map are kept with the
  // book (BookStore); a book opened before files were kept asks for the file again (here, or the same
  // file opened again in the sidebar). Switching keeps your place: the paragraph and character being
  // read, or at the top of the screen, is found on the other side. Pages keep their own colours; in the
  // dark theme they can be dimmed or inverted.
  const pdfCard = $("#reader-pdf-card");
  let tone = "";
  try { tone = localStorage.getItem(TONE_KEY) || ""; } catch {}
  let layerFrame = 0, pdfScrollTimer = null;
  let pdfMark = null; // a passage shown with its sentence marked (Open passage), drawn once its page is
  const pdfHost = {
    el: pdfEl,
    markIcon: MARK,
    bookmarks: () => (item && item.bookmarks) || [],
    playFrom: (index, charIndex) => playFrom(index, charIndex),
    bottomInset: () => innerHeight - barTop(),
    // At most every 120 ms while scrolling, and once more when it stops.
    onScrolled: () => {
      scrolled();
      const run = () => { scrollTick = Date.now(); if (pdfOn()) { placeChips(); markSection(); renderPageInfo(); } };
      clearTimeout(pdfScrollTimer);
      if (Date.now() - scrollTick >= 120) run(); else pdfScrollTimer = setTimeout(run, 130);
    },
    onUserScroll: () => { scrolling(true); stopFollowing(); },
    // A page's text is laid out: draw Listen's marks, highlights and a pending flash on it.
    onLayer: () => {
      if (layerFrame) return;
      layerFrame = requestAnimationFrame(() => {
        layerFrame = 0;
        if (!pdfOn()) return;
        repaint(); renderHighlights(); placeChips();
        if (!state && pdfMark) paint(pdfMark.index, pdfMark.charIndex, 0, false);
        if (pendingFlash && pendingFlash()) pendingFlash = null;
      });
    },
    onTap: (at) => tapPdf(at),
    onFollow: (snap) => { lookAround(); stopFollowing(); noteFrom = () => pdfView && pdfView.restore(snap); $("#reader-return").hidden = false; },
    beforeZoom: () => settlePlace(),
    onZoom: () => renderPdfTools(),
    makeMap: (pdf) => makePdfMap(pdf),
  };

  // Where you are: the place being read (while following), else the top of what you see.
  function placeNow() {
    if (state && following && current.index >= 0) return { index: current.index, charIndex: current.charIndex };
    if (!paragraphs.length) return { index: 0, charIndex: 0 };
    return keepAt || topPlace() || { index: 0, charIndex: 0 };
  }
  async function setView(next, from = null) {
    const at = from || placeNow();
    if (!isPdfBook() || next === view) { renderViewSwitch(); return; }
    settlePlace();
    hidePopups(); clearReturn(); hidePdfCard();
    if (next === "pdf") {
      if (!(await BookStore.hasPdfFile(itemId).catch(() => false))) { showPdfCard("missing"); return; }
      view = "pdf";
      document.body.classList.add("pdf-view");
      pdfEl.hidden = false;
      const mine = pdfView = ReaderPdf.create(pdfHost);
      pdfView.setTone(toneNow());
      renderViewSwitch();
      showPdfCard("opening");
      let opened = false;
      try {
        const [file, map] = await Promise.all([BookStore.pdfFile(itemId), BookStore.pdfMap(itemId).catch(() => null)]);
        opened = await mine.open(file, map, paragraphs.length ? at : null, paged());
      } catch (error) { console.warn("Reader: couldn't open the PDF's pages", error); }
      if (pdfView !== mine) return; // switched back meanwhile
      if (!opened) { closePdfView(); if (paragraphs.length) { setLayout(layout, at.index); showPlace(at); } showPdfCard("failed"); renderViewSwitch(); return; }
      keepAt = { ...at, exact: true };
      hidePdfCard();
      pdfEl.focus({ preventScroll: true });
    } else {
      closePdfView();
      if (paragraphs.length) { setLayout(layout, at.index); showPlace(at); }
    }
    try { localStorage.setItem(VIEW_KEY(itemId), view); } catch {}
    renderViewSwitch(); renderToc(); renderHighlights(); repaint(); markSection(); renderPageInfo(); renderBar();
  }
  function closePdfView() {
    if (pdfView) pdfView.close();
    pdfView = null;
    view = "text";
    pdfEl.hidden = true;
    document.body.classList.remove("pdf-view");
    $("#reader-pdf-note").hidden = true;
  }
  function renderViewSwitch() {
    const box = $("#reader-view");
    box.hidden = !isPdfBook() || scanned();
    for (const b of box.querySelectorAll("[data-view]")) b.setAttribute("aria-pressed", String(b.dataset.view === view));
    $("#reader-hl-toggle").hidden = scanned();
    document.body.classList.toggle("scanned", scanned());
    renderNote();
    renderPdfTools();
  }
  const darkTheme = () => document.documentElement.dataset.theme !== "parchment";
  const toneNow = () => (darkTheme() ? tone : "");
  const TONES = ["", "dim", "invert"];
  const TONE_NAMES = { "": "Page colours: as printed", dim: "Page colours: dimmed", invert: "Page colours: inverted" };
  function renderPdfTools() {
    $("#reader-pdf-tools").hidden = !pdfOn();
    if (!pdfOn()) return;
    const z = pdfView.zoom();
    const fitName = paged() ? "Fit page" : "Fit width";
    $("#reader-zoom-fit").textContent = Math.abs(z - 1) < 0.001 ? "Fit" : `${Math.round(z * 100)}%`;
    $("#reader-zoom-fit").title = `${fitName} (0)`;
    $("#reader-zoom-fit").setAttribute("aria-label", fitName);
    $("#reader-zoom-out").disabled = z <= PdfViewModel.ZOOM_MIN;
    $("#reader-zoom-in").disabled = z >= PdfViewModel.ZOOM_MAX;
    const toneBtn = $("#reader-pdf-tone");
    toneBtn.hidden = !darkTheme();
    toneBtn.title = TONE_NAMES[tone] || TONE_NAMES[""];
    toneBtn.setAttribute("aria-label", toneBtn.title);
    toneBtn.dataset.tone = tone;
    pdfView.setTone(toneNow());
  }
  for (const b of document.querySelectorAll("#reader-view [data-view]")) b.addEventListener("click", () => setView(b.dataset.view));
  $("#reader-zoom-in").addEventListener("click", () => { if (pdfOn()) pdfView.step(1); });
  $("#reader-zoom-out").addEventListener("click", () => { if (pdfOn()) pdfView.step(-1); });
  $("#reader-zoom-fit").addEventListener("click", () => { if (pdfOn()) pdfView.setZoom(1); });
  $("#reader-pdf-tone").addEventListener("click", () => {
    tone = TONES[(TONES.indexOf(tone) + 1) % TONES.length];
    try { localStorage.setItem(TONE_KEY, tone); } catch {}
    renderPdfTools();
    showToast(TONE_NAMES[tone]);
  });
  addEventListener("storage", (event) => { if (event.key === "sidebar-theme-pref" || event.key === null) setTimeout(renderPdfTools, 0); });

  // A tap on the PDF's text: one of your highlights opens it; otherwise Play from here, from the
  // sentence you tapped.
  function tapPdf(at) {
    notePop.hidden = true;
    if (!at) { hidePlayHere(); hideHlPop(); return; }
    if (copyworkHooks.tap && copyworkHooks.tap(at)) { hidePlayHere(); hideHlPop(); return; }
    const tapped = HighlightModel.hit(placed, lengths, at.index, at.charIndex);
    if (tapped) { hidePlayHere(); openHlPop({ mode: "edit", id: tapped.h.id }); return; }
    hideHlPop();
    playHereAt = { index: at.index, charIndex: ListenModel.sentenceBounds(paragraphs[at.index] || "", at.charIndex)[0] };
    playHere.hidden = false;
    const span = at.span;
    placeChip(playHere, () => (span.isConnected ? span.getBoundingClientRect() : null));
  }

  // A map made again from the stored file (made before maps were kept, or by an older version).
  async function makePdfMap(pdf) {
    if (book && book.ocr) return ocrMap(pdf);
    showPdfCard("preparing", 0);
    const made = await PdfExtract.read(pdf, (pct) => showPdfCard("preparing", pct));
    const spans = scanned() ? [] : PdfViewModel.remap(paragraphs, { paragraphs: made.book.paragraphs, spans: made.map.spans });
    const map = { ...made.map, spans };
    await BookStore.putPdfMap(itemId, map).catch(() => {});
    return map;
  }

  // The card over the page: asking for the file, or how opening it goes.
  const CARDS = {
    missing: ["Open the PDF again to enable page view", "This book was opened before PDF files were kept, so only its text is here. Choose the same PDF file (or open it again from the sidebar's Listen view) to read its pages.", true],
    wrong: ["That isn't this book's PDF", "Its text is different from this book's. Choose the PDF this book was opened from.", true],
    noroom: ["There's no room to keep this PDF", "Free some space on this computer and try again. The text view works as before.", false],
    failed: ["Couldn't open this PDF's pages", "The file may be damaged. The text view works as before.", false],
    opening: ["Opening the pages…", "", false],
    checking: ["Checking the PDF…", "", false],
    preparing: ["Preparing page view…", "Matching the pages to the book's text (once per book).", false],
  };
  function showPdfCard(kind, pct = null) {
    const [title, text, ask] = CARDS[kind];
    $("#reader-pdf-card-title").textContent = pct === null ? title : `${title} ${pct}%`;
    $("#reader-pdf-card-text").textContent = text;
    $("#reader-pdf-card-text").hidden = !text;
    $("#reader-pdf-choose").hidden = !ask;
    $("#reader-pdf-dismiss").hidden = ["opening", "checking", "preparing"].includes(kind);
    $("#reader-pdf-dismiss").textContent = ask ? "Not now" : "Close";
    pdfCard.dataset.kind = kind;
    pdfCard.hidden = false;
  }
  function hidePdfCard() { pdfCard.hidden = true; }
  $("#reader-pdf-dismiss").addEventListener("click", hidePdfCard);
  $("#reader-pdf-choose").addEventListener("click", () => $("#reader-pdf-file").click());
  $("#reader-pdf-file").addEventListener("change", () => {
    const input = $("#reader-pdf-file");
    const file = input.files && input.files[0];
    input.value = "";
    if (file) attachPdf(file);
  });
  // A PDF chosen here: the same file (or one with the same text) is kept with the book.
  async function attachPdf(file) {
    showPdfCard("checking");
    let doc = null;
    try {
      doc = await PdfExtract.open(new Uint8Array(await file.arrayBuffer()));
      const made = await PdfExtract.read(doc, (pct) => showPdfCard("preparing", pct));
      const spans = scanned() ? [] : PdfViewModel.remap(paragraphs, { paragraphs: made.book.paragraphs, spans: made.map.spans });
      const same = `${file.name}|${file.size}|${file.lastModified}` === item.fileKey;
      if (!same && !scanned() && PdfViewModel.coverage(spans) < 0.6) { showPdfCard("wrong"); return; }
      const kept = await BookStore.putPdfFile(itemId, file);
      if (!kept.kept) { showPdfCard("noroom"); return; }
      await BookStore.putPdfMap(itemId, { ...made.map, spans });
    } catch (error) { console.warn("Reader: couldn't read that PDF", error); showPdfCard("failed"); return; }
    finally { if (doc) doc.destroy(); }
    hidePdfCard();
    await setView("pdf");
  }
  // The same file opened again in the sidebar: the page view is ready.
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== "bookPdfAdded" || msg.id !== itemId) return;
    if (!pdfCard.hidden && pdfCard.dataset.kind === "missing") { hidePdfCard(); setView("pdf"); }
  });

  // ── Text recognition (OCR): scanned pages, or a broken text layer, read on this Mac (ocr-runner.js) ──
  // The note under the top bar says how far it is (with Cancel), offers Recognise text when the book
  // needs it, and says what to do when the helper isn't installed. The top bar's scan button starts it
  // (or Redo text recognition, for a book already done). When the new text is in, the page reloads at
  // your place (moved onto the new text by the worker).
  let ocrState = null, ocrNeed = "", ocrLater = false;
  try { ocrLater = sessionStorage.getItem(`sidebar-ocr-later:${itemId}`) === "1"; } catch {}
  async function loadOcr() {
    ocrNeed = isPdfBook() ? OcrModel.needs(book, item.lang) : "";
    ocrState = ((await chrome.storage.local.get(OcrModel.STATE_KEY).catch(() => ({})))[OcrModel.STATE_KEY] || {})[itemId] || null;
    renderNote();
  }
  function ocrLine() {
    const s = ocrState, status = s && s.status;
    const active = OcrModel.active(s);
    if (scanned()) {
      if (active) return { text: `Scanned pages: no text layer yet. ${OcrModel.label(s)}`, cancel: true };
      if (status === "nohost" || status === "failed") return { text: `Scanned pages: this PDF has no text layer. ${OcrModel.label(s)}`, go: status === "failed" ? "Try again" : "" };
      if (status === "done" && s.empty) return { text: "Scanned pages: this PDF has no text layer, and text recognition (OCR) found no text on its pages." };
      return { text: "Scanned pages: this PDF has no text layer, so listening, highlights and search need text. Recognise its text (OCR) on this Mac to read it aloud.", go: "Recognise text" };
    }
    if (active) return { text: OcrModel.label(s), cancel: true };
    if ((status === "nohost" || status === "failed") && !ocrLater) return { text: OcrModel.label(s), go: status === "failed" ? "Try again" : "", later: true };
    if (ocrNeed === "broken" && !(book && book.ocr) && status !== "done" && !ocrLater) return { text: "This PDF's own text looks broken (words split by stray spaces, misread letters). Recognise its text (OCR) on this Mac for clean listening.", go: "Recognise text", later: true };
    return null;
  }
  function renderNote() {
    const note = $("#reader-pdf-note");
    const line = item ? ocrLine() : null;
    const unmatched = pdfOn() && !scanned() && pdfView.pages && !pdfView.traced;
    const text = line ? line.text : unmatched ? "These pages couldn't be matched to the book's text, so Listen's marks and highlights show in the Text view only." : "";
    note.hidden = !text || (scanned() && !pdfOn());
    $("#reader-pdf-note-text").textContent = text;
    $("#reader-ocr-go").hidden = !(line && line.go);
    if (line && line.go) $("#reader-ocr-go").textContent = line.go;
    $("#reader-ocr-cancel").hidden = !(line && line.cancel);
    $("#reader-ocr-later").hidden = !(line && line.later);
    const btn = $("#reader-ocr");
    btn.hidden = !isPdfBook() || OcrModel.active(ocrState);
    btn.title = book && book.ocr ? "Redo text recognition (OCR)" : "Recognise text (OCR)";
    btn.setAttribute("aria-label", btn.title);
  }
  async function startOcr(redo = false) {
    const reply = await chrome.runtime.sendMessage({ type: "ocr", op: redo ? "redo" : "start", id: itemId, kind: scanned() ? "scanned" : ocrNeed }).catch(() => null);
    if (reply && reply.state) { ocrState = reply.state; renderNote(); }
    if (!reply || !reply.ok) showToast((reply && reply.error && reply.error.length < 100 && reply.error) || "Text recognition couldn't start");
    else showToast(redo ? "Recognising the text again…" : "Recognising the text…");
  }
  $("#reader-ocr-go").addEventListener("click", () => startOcr(false));
  $("#reader-ocr-cancel").addEventListener("click", () => send({ type: "ocr", op: "cancel", id: itemId }));
  $("#reader-ocr-later").addEventListener("click", () => { ocrLater = true; try { sessionStorage.setItem(`sidebar-ocr-later:${itemId}`, "1"); } catch {} renderNote(); });
  $("#reader-ocr").addEventListener("click", () => startOcr(!!(book && book.ocr)));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[OcrModel.STATE_KEY]) return;
    ocrState = (changes[OcrModel.STATE_KEY].newValue || {})[itemId] || null;
    if (item) renderNote();
  });
  // The recognised text replaced the book's: start again with it, at your place.
  chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === "bookTextReplaced" && msg.id === itemId) { replaced = true; setTimeout(() => location.reload(), 150); } });
  // An OCR'd book's lost map is made again from its recognised pages.
  async function ocrMap(pdf) {
    const old = await BookStore.pdfMap(itemId).catch(() => null);
    const pages = [];
    for (const p of await BookStore.ocrPages(itemId).catch(() => [])) pages[p.page] = p;
    const sizes = old && Array.isArray(old.sizes) && old.sizes.length === pdf.numPages ? old.sizes : (await PdfExtract.pages(pdf)).sizes;
    const outline = old && old.outline ? old.outline : await PdfExtract.outline(pdf);
    const built = OcrModel.build(pages, sizes, outline);
    const spans = PdfViewModel.remap(paragraphs, { paragraphs: built.paragraphs, spans: built.spans });
    const map = { v: PdfViewModel.VERSION, pages: pdf.numPages, sizes, spans, outline, ocr: { v: OcrModel.VERSION, lines: sizes.map((_, n) => (pages[n] && pages[n].lines) || []) } };
    await BookStore.putPdfMap(itemId, map).catch(() => {});
    return map;
  }

  // ── Listen's messages ──
  chrome.runtime.onMessage.addListener((msg, _sender, answer) => {
    // Answered only once it's laid out: the worker opens a Reader that doesn't answer again, at that place.
    if (msg && msg.type === "readerShow" && msg.id === itemId) {
      if (!opened && !pane) return;
      if (paragraphs.length) showPassage(msg.index, msg.charIndex);
      if (!pane) answer({ ok: true });
      return;
    }
    if (msg && msg.type === "readerSyncStatus" && asking) { asking.heard(msg.status); return; }
    if (!msg || !paragraphs.length) return;
    if (msg.type === "listenWord" && msg.readerItem === itemId && state && msg.index === current.index) {
      current.charIndex = msg.charIndex;
      if (following) reveal(msg.index, msg.charIndex, false);
      if (shown(msg.index)) paint(msg.index, msg.charIndex, msg.length, true);
      return;
    }
    if (msg.type === "listenToast" && msg.text && !document.hidden) { showToast(msg.text); return; }
    if (msg.type !== "listenState") return;
    const next = msg.state && msg.state.id === itemId ? msg.state : null;
    const rateChanged = (next ? next.effectiveRate || next.rate : 1) !== rate();
    if (!next) {
      if (state && state.playing) spokenAt = Date.now();
      if (state) { clearPaint(); current = { index: -1, charIndex: 0 }; lastSeek = null; following = true; }
      state = null; sent = false;
      renderBar();
      return;
    }
    const spoke = next.playing || !!(state && state.playing);
    state = next;
    pdfMark = null;
    if (leftOffAt) clearLeftOff();
    const moved = next.seek !== lastSeek;
    const newParagraph = next.index !== current.index;
    // Paused, and you read on silently: the paused place came along (savePlace).
    const along = !next.playing && !moved && (newParagraph || (next.charIndex || 0) !== current.charIndex);
    lastSeek = next.seek;
    current = { index: next.index, charIndex: next.charIndex || 0 };
    if (spoke || moved) { spoken = current; spokenAt = Date.now(); }
    if (next.playing || moved || ReadingPlaceModel.same(current, item)) sent = false;
    if (moved) {
      clearTimeout(restTimer); restTimer = 0;
      following = true;
      reveal(current.index, current.charIndex, true);
      paint(current.index, current.charIndex, 0, false);
      revealSoon();
    } else if (newParagraph) {
      if (following && next.playing) reveal(current.index, current.charIndex, false);
      if (shown(current.index)) paint(current.index, current.charIndex, 0, false);
    }
    if (along) { if (!newParagraph && shown(current.index)) paint(current.index, current.charIndex, 0, false); if (!following && onPlace && !restTimer && onScreen(current)) following = true; }
    if (next.playing) onPlace = false;
    if (pdfView) pdfView.pin(pdfView.pageOfPlace(current.index, current.charIndex));
    if (newParagraph || moved) { markSection(); renderPageInfo(); }
    if (rateChanged) renderToc();
    renderBar();
  });

  // Bookmarks and progress saved by the worker show up here too.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[ListenModel.STATS_KEY]) { storedStats = changes[ListenModel.STATS_KEY].newValue || null; if (!state) renderStats(); }
    if (area !== "local" || !changes[ListenModel.QUEUE_KEY] || !item) return;
    let fresh = withToc((changes[ListenModel.QUEUE_KEY].newValue || []).find((q) => q.id === itemId));
    if (!fresh) return;
    let follow = false;
    // A slow write's news of an earlier page of yours: the later one is on its way.
    if ((fresh.placeAt || 0) < (item.placeAt || 0) && item.placeAt <= Date.now()) fresh = { ...fresh, index: item.index, charIndex: item.charIndex, placeAt: item.placeAt, placeFig: item.placeFig };
    else if ((fresh.placeAt || 0) > (item.placeAt || 0)) sent = false; // moved by another
    if (!ReadingPlaceModel.same({ index: fresh.index || 0, charIndex: fresh.charIndex }, { index: item.index || 0, charIndex: item.charIndex })) { // moved elsewhere (the iPad, another window)
      carried = null;
      // Listen's own news of where it read or paused: no place from elsewhere, nothing to follow.
      const own = !!spoken && ((fresh.placeAt || 0) <= spokenAt || ReadingPlaceModel.same(spoken, { index: fresh.index || 0, charIndex: fresh.charIndex }));
      // You were away and haven't moved since: the page goes to the new place. Else it stays, and the move under way doesn't count.
      const away = asking ? !asking.moved : Date.now() - (leftAt || seenAt) > ReadingPlaceModel.AWAY;
      follow = opened && away && !own && !pane && !restTimer && !(state && state.playing) && fresh.status !== "done" && onScreen(savedPlace());
      if (!own) onPlace = false;
      if (!restTimer) wait = ReadingPlaceModel.look(Date.now());
    }
    const marksChanged = JSON.stringify(fresh.bookmarks || []) !== JSON.stringify(item.bookmarks || []);
    item = fresh;
    if (follow) { if (leftOffAt) clearLeftOff(); const to = ListenModel.placeOf(item); showPlace({ ...to, fig: figOf(item.placeFig) }); }
    if (marksChanged) renderMarks();
    renderEnd();
    renderBar();
  });

  // Open at a passage: bring it into view and mark the sentence. While another part plays, stop following.
  function showPassage(index, charIndex) {
    if (index < 0 || index >= paragraphs.length) return;
    lookAround();
    if (state && index !== current.index) setFollowing(false);
    showAt(index, charIndex, true);
  }

  async function boot() {
    item = await readItem();
    book = item ? await BookStore.get(itemId).catch(() => null) : null;
    web = !!item && item.source !== "file";
    // An article without a stored copy shows the text its queue item still has.
    if (web && !(book && Array.isArray(book.paragraphs) && book.paragraphs.length) && Array.isArray(item.paragraphs) && item.paragraphs.length) book = ListenModel.copyFromItem(item);
    if (!item || !book || !Array.isArray(book.paragraphs) || (!book.paragraphs.length && !book.scanned)) {
      document.title = "Reader";
      message(!item ? "This isn't in Listen any more. Open it again from the Listen view in the sidebar."
        : web ? "This article's text isn't saved here yet. Use Open in Reader in the sidebar's Listen view to fetch it from its page."
        : "This book isn't in Listen any more. Open the file again from the Listen view in the sidebar.");
      return;
    }
    item = withToc(item);
    fromSaved = ListenModel.isSaved(item);
    document.body.classList.toggle("web", web);
    // "Original page": the article's own page, in a new tab (web links only).
    const original = $("#reader-original");
    const url = web ? ListenModel.webHref(item.url || book.url) : "";
    original.hidden = !url;
    if (url) { original.href = url; original.title = url; }
    document.title = item.title;
    paragraphs = book.paragraphs;
    lengths = paragraphs.map((p) => p.length);
    // The last page turn of a Reader that closed while the worker slept.
    const left = ReadingPlaceModel.late(itemId);
    if (left && left.at > (item.placeAt || 0) && left.count === paragraphs.length) item = { ...item, index: left.index, charIndex: left.charIndex, placeAt: left.at, placeFig: left.fig };
    ReadingPlaceModel.postLate();
    levels = new Map(book.levels || []);
    for (const l of book.links || []) { if (!linksBy.has(l[0])) linksBy.set(l[0], []); linksBy.get(l[0]).push(l); }
    for (const n of book.notes || []) { if (!notesBy.has(n[0])) notesBy.set(n[0], []); notesBy.get(n[0]).push(n); }
    for (const f of book.figures || []) { if (!figuresBefore.has(f.before)) figuresBefore.set(f.before, []); figuresBefore.get(f.before).push(f); }
    const blobs = await BookStore.images(itemId).catch(() => ({}));
    images = Object.fromEntries(Object.entries(blobs || {}).map(([path, blob]) => [path, URL.createObjectURL(blob)]));
    textEl.lang = item.lang || "";
    $("#reader-book").textContent = item.title;
    if (!pane && innerWidth >= 1100 && (item.toc || []).length >= 2) { $("#reader-toc").hidden = false; $("#reader-toc-toggle").setAttribute("aria-expanded", "true"); document.body.classList.add("toc-open"); }
    renderToc();
    await loadHighlights();
    await loadOcr();
    storedStats = (await chrome.storage.local.get(ListenModel.STATS_KEY).catch(() => ({})))[ListenModel.STATS_KEY] || null;
    const reply = await chrome.runtime.sendMessage({ type: "listenGetState" }).catch(() => null);
    const live = reply && reply.state && reply.state.id === itemId ? reply.state : null;
    if (live) { state = live; lastSeek = live.seek; current = { index: live.index, charIndex: live.charIndex || 0 }; if (live.playing) spoken = current; }
    await document.fonts.ready.catch(() => {});
    let saved = "pages";
    try { saved = localStorage.getItem(LAYOUT_KEY) || "pages"; } catch {}
    const p = params.has("p") ? Number(params.get("p")) : live ? live.index : ListenModel.placeOf(item).index;
    const c = params.has("p") ? Number(params.get("c")) || 0 : live ? live.charIndex : ListenModel.placeOf(item).charIndex;
    const at = Math.max(0, Math.min(p, paragraphs.length - 1));
    // The place asked for in the link is used once; a reload goes to where you are.
    if (params.has("p")) history.replaceState(null, "", `${location.pathname}?item=${encodeURIComponent(itemId)}`);
    renderViewSwitch();
    setLayout(saved === "scroll" ? "scroll" : "pages", at);
    if (live) paint(current.index, current.charIndex, 0, false);
    renderBar();
    rereading = item.status === "done";
    const mine = savedPlace();
    if ((at || c) && !(live && live.playing) && ReadingPlaceModel.same({ index: at, charIndex: c }, mine)) { // your place: exactly the page you left
      showPlace(mine);
      if (!live) paint(at, c, 0, false);
    } else showAt(at, c, at !== 0 || c > 0);
    wait = ReadingPlaceModel.look(Date.now());
    // A PDF read as pages last time (a scanned one always) opens as pages again.
    let wantPdf = scanned();
    try { wantPdf ||= isPdfBook() && localStorage.getItem(VIEW_KEY(itemId)) === "pdf"; } catch {}
    if (wantPdf && (scanned() || await BookStore.hasPdfFile(itemId).catch(() => false))) await setView("pdf", { index: at, charIndex: c });
    opened = true;
    // Opened at the saved place of a book that isn't playing: mark it, with Resume.
    if (!live && ListenModel.progress(item).started && at === (item.index || 0)) setTimeout(() => showLeftOff(at, item.charIndex || 0), 300);
  }
  // ── Copywork (reader-copywork.js): what it needs from the Reader ──
  // Its marks are drawn with the highlights (render), a tap on a Craft note is its own (tap), and it
  // starts from the selection or highlight in the popover, Play from here, or a contents entry.
  function spotAt(x, y) {
    const pos = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
    const node = pos && pos.offsetNode;
    const el = node && node.nodeType === 3 && node.parentElement.closest("[data-i]");
    return el ? { index: Number(el.dataset.i), charIndex: charOffset(el, node, pos.offset) } : null;
  }
  window.ReaderHost = {
    itemId, ready: null, highlights: HL, rangesOf, withPriority, showToast, hidePopups, spotAt, // spotAt: the X-ray lights the sentence you point at
    get item() { return item; }, get book() { return book; }, get paragraphs() { return paragraphs; }, get lengths() { return lengths; },
    // The popover's subject as a selection: the selected text, or the highlight you tapped.
    popSpot: () => {
      if (!hlTarget) return null;
      if (hlTarget.mode === "new") return hlTarget.spot;
      const p = placed.find((x) => x.h.id === hlTarget.id);
      return p && p.at ? { index: p.at.index, start: p.at.start, endIndex: HighlightModel.endIndexOf(p.at), end: p.at.end } : null;
    },
    playHereAt: () => playHereAt,
    // The first paragraph on screen (reader-reading.js counts what you've covered); -1 before the text is in.
    visibleIndex: () => (paragraphs.length ? firstVisible() : -1),
    show: (index, charIndex) => { lookAround(); stopFollowing(); showAt(index, charIndex || 0, false); },
    // Listening (the research view's panes play from here): start, play/pause, and what's being read.
    playFrom: (index, charIndex) => playFrom(index, charIndex || 0),
    togglePlay: () => togglePlay(),
    listening: () => (state ? { playing: !!state.playing, index: state.index, charIndex: state.charIndex || 0 } : null),
    onRender: (fn) => copyworkHooks.render.push(fn),
    onTap: (fn) => { copyworkHooks.tap = fn; },
    // A side panel's own close (one of SIDE_PANELS): called when another side panel opens.
    sidePanel: (sel, close) => { sideClosers.set(sel, close); },
    // Search (reader-search.js): where you are, a place's PDF page (PDF pages view only), and going to a match.
    place: () => topPlace() || { index: 0, charIndex: 0 },
    // The pacer scrolls for you: that is reading on, not a jump.
    readingOn: () => { scrolling(); paced = true; },
    // The look (reader-look.js): lay the text out again around a change and keep the place.
    keepPlace: (change) => keepPlace(change),
    pdfPage: (index, charIndex) => (pdfOn() ? pdfView.pageOfPlace(index, charIndex) : null),
    showMatch: (index, charIndex, from) => showMatch(index, charIndex, from),
    // Time left and the pacer (reader-pace.js), the word list (reader-words.js).
    paged: () => paged() && !pdfOn(), pdf: () => pdfOn(), turn: (dir) => turn(dir), readingTop: () => readingTop(), barTop: () => barTop(),
    setPace: (fn) => { paceHooks.rate = fn; }, onStats: (fn) => paceHooks.stats.push(fn), refreshStats: () => renderStats(),
    onLookUp: (fn) => lookHooks.push(fn),
  };
  // A match: shown like a passage, then exactly (its own page or line, not its sentence's start); Back
  // returns to `from`, where the search's first jump was made.
  function showMatch(index, charIndex, from) {
    if (!paragraphs.length) return;
    lookAround();
    stopFollowing();
    if (from) { noteFrom = () => showPlace(from); $("#reader-return").hidden = false; }
    if (!pdfOn()) ensure(index);
    const r = !pdfOn() && nodes.has(index) ? rangeIn(nodes.get(index), charIndex, charIndex + 1) : null;
    const rect = r && [...r.getClientRects()].find((x) => x.height);
    if (!rect) { showAt(index, charIndex, false); return; }
    if (paged() && geo) { const s = Math.floor(pageOfRect(rect) / geo.cols); if (s !== geo.spread) goSpread(s); }
    else if (!paged() && (rect.top < 70 || rect.bottom > barTop() - 40)) scrollBy({ top: rect.top - innerHeight * 0.38, behavior: "auto" });
    markSection();
    renderPageInfo();
  }
  window.ReaderHost.ready = boot();
})();
