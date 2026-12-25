// The Reader on the iPad. Adapted from the extension's reader.js (same page layout, anchoring,
// notes, links, highlight and "You left off here"), with what the iPad needs instead of the
// extension's worker: touch page turns, narration with a cloud voice (CloudNarrator, live, lock
// screen) or the device's voice (Narrator), or from saved chapter audio (<audio>, lock screen), and
// sync of place, bookmarks, highlights and speed through Net.
// Books and saved web articles (kind "web", from the Edge sidebar) open the same way; an article
// has a title, byline and "site · date" line, contents only from 2+ headings, and flows as one part.
// Highlights: select text, pick a colour (or add a note); tap a highlight to change or remove it.
// They're drawn with the CSS Custom Highlight API under the narration's sentence and word.
// Pages: a two-page spread in landscape, one page in portrait; one chapter is laid out at a time.
const Reader = (() => {
  const $ = (sel) => document.querySelector(sel);
  const view = $("#reader-view");
  const textEl = $("#r-text");
  const viewport = $("#r-pages");
  const audioEl = $("#r-audio-el");
  const HL = typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function";
  const FONT_KEY = "reader-font-size", USE_AUDIO_KEY = "reader-use-audio";
  const PLAY = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';
  const PAUSE = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5h3v14h-3zM13.5 5h3v14h-3z" fill="currentColor"/></svg>';
  const MARK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4.2L6 20V5a1 1 0 0 1 1-1Z"/></svg>';
  const SLEEP_STEPS = [0, 15, 30, 45, 60, "chapter"];

  let id = null, meta = null, book = null, article = false;
  let paragraphs = [], lengths = [], weights = [], toc = [], skips = [];
  let levels = new Map();
  const linksBy = new Map(), notesBy = new Map(), figuresBefore = new Map();
  let images = {};
  let nodes = new Map();
  let segments = [], seg = null, geo = null;
  let mode = null;                         // null | "speech" | "audio"
  let narrator = Narrator;                 // who reads in "speech": CloudNarrator or Narrator (same interface)
  let current = { index: -1, charIndex: 0 };
  let following = true;
  let audioEntry = null, audioMap = null;  // the saved chapter playing, and its text weights
  let sleep = { step: 0, timer: null, chapterEnd: null };
  let progressTimer = null, lastSavedAt = 0;
  let onExit = () => {};
  const rate = () => SyncModel.value(Net.state(id), "rate", 1);
  // Who reads now (or would on play), and the speed it really reads at: Apple's voices stop at 2×.
  const kind = () => (mode === "audio" ? "audio" : mode === "speech" ? (narrator === CloudNarrator ? "cloud" : "apple") : voiceSource());
  const pace = () => NarrationModel.effectiveRate(rate(), kind());
  const fontSize = () => { const n = Number(localStorage.getItem(FONT_KEY)); return n >= 14 && n <= 34 ? n : Device.phone ? 18 : 20; };
  const useAudio = () => localStorage.getItem(USE_AUDIO_KEY) !== "0";
  const marks = () => SyncModel.bookmarks(Net.state(id));
  const hls = () => SyncModel.highlights(Net.state(id));
  // Cloud voice unless Apple was chosen on this iPad (or the server has no cloud audio).
  const voiceSource = () => { let choice = ""; try { choice = localStorage.getItem(NarrationModel.SOURCE_KEY) || ""; } catch {} return NarrationModel.source(choice, CloudNarrator.info); };
  const cloudVoice = () => { const info = CloudNarrator.info; return info ? AudioExportModel.voiceForLang(CloudNarrator.voices(book ? book.lang : "en"), SyncModel.value(Net.state(id), "cloudVoice", "") || info.voice, book ? book.lang : "en") : ""; };

  function message(text) { $("#r-message").textContent = text; $("#r-message").hidden = !text; }

  // ── Building the text (as in the extension: markers and bookmark buttons are data-x, so
  // character offsets skip them) ──
  const isExternal = (href) => /^https?:/i.test(href || "");
  function buildParagraph(i) {
    const text = paragraphs[i];
    const level = levels.get(i);
    const el = document.createElement(level ? `h${Math.min(4, level + 1)}` : "p");
    el.className = level ? "reader-h" : "reader-p";
    el.dataset.i = String(i);
    const list = [
      ...(linksBy.get(i) || []).map(([, start, end, href]) => ({ at: start, end, href, kind: "link" })),
      ...(notesBy.get(i) || []).map(([, at, label, href]) => ({ at, label, href, kind: "note" })),
    ].sort((a, b) => a.at - b.at || (a.kind === "note" ? 1 : -1));
    let pos = 0;
    for (const m of list) {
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
    const img = document.createElement("img");
    img.src = images[f.src] || "";
    img.alt = f.alt || "";
    img.decoding = "async";
    img.addEventListener("load", () => relayoutSoon(), { once: true }); // pages are laid out by height
    fig.append(img);
    return fig;
  }
  function renderRange(a, b) {
    const frag = document.createDocumentFragment();
    let head = null, headAfterFirst = false;
    if (a === 0) {
      if (book.cover && images[book.cover]) frag.append(buildFigure({ src: book.cover, alt: "Cover" }, true));
      head = document.createElement("header");
      head.className = "reader-title";
      // An article's first paragraph is often its title already: then only the lines under it.
      headAfterFirst = article && (paragraphs[0] || "").trim() === String(meta.title || "").trim();
      if (!headAfterFirst) { const h1 = document.createElement("h1"); h1.textContent = meta.title; head.append(h1); }
      const by = article ? book.byline : meta.author;
      if (by) { const p = document.createElement("p"); p.className = "reader-author"; p.textContent = by; head.append(p); }
      if (article) {
        const line = document.createElement("p");
        line.className = "reader-meta";
        const text = ArticleModel.metaLine(book);
        if (text) line.append(text);
        if (book.url) {
          const link = document.createElement("a");
          link.className = "reader-link reader-original";
          link.dataset.href = book.url;
          link.href = book.url; link.target = "_blank"; link.rel = "noopener noreferrer";
          link.textContent = "Original page ↗";
          if (text) line.append(" · ");
          line.append(link);
        }
        if (line.childNodes.length) head.append(line);
      }
      if (!headAfterFirst) frag.append(head);
    }
    nodes = new Map();
    for (let i = a; i < b; i++) {
      for (const f of figuresBefore.get(i) || []) if (images[f.src]) frag.append(buildFigure(f));
      const el = buildParagraph(i);
      nodes.set(i, el);
      frag.append(el);
      if (i === 0 && headAfterFirst) frag.append(head);
    }
    if (b === paragraphs.length) for (const f of figuresBefore.get(b) || []) if (images[f.src]) frag.append(buildFigure(f));
    textEl.replaceChildren(frag);
    seg = [a, b];
    keepAt = null;
    if (geo) geo.spread = 0;
    renderMarks();
    renderHighlights();
    measure();
    repaint();
  }

  // ── Positions inside a paragraph ──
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
  const sentenceRange = (index, charIndex) => rangeIn(nodes.get(index), ...ListenModel.sentenceBounds(paragraphs[index] || "", charIndex || 0));

  // ── Pages ──
  function computeSegments() {
    const n = paragraphs.length;
    // A book's chapters each start a new page; an article flows on (its headings aren't chapters).
    const starts = article ? [0] : [...new Set([0, ...toc.map((t) => t.index).filter((i) => i > 0 && i < n)])].sort((a, b) => a - b);
    const out = [];
    starts.forEach((s, k) => {
      const e = k + 1 < starts.length ? starts[k + 1] : n;
      for (let a = s; a < e; a += 300) out.push([a, Math.min(e, a + 300)]);
    });
    return out;
  }
  const segmentOf = (index) => segments.find(([a, b]) => index >= a && index < b) || segments[segments.length - 1];
  function ensure(index) {
    const s = segmentOf(Math.max(0, Math.min(index, paragraphs.length - 1)));
    if (!seg || s[0] !== seg[0] || s[1] !== seg[1]) renderRange(s[0], s[1]);
  }

  // Two pages side by side in landscape on a wide screen, one page otherwise.
  function measure() {
    const w = innerWidth, h = innerHeight;
    const two = w >= 1000 && w > h;
    const css = getComputedStyle(document.documentElement);
    const notch = Math.max(parseFloat(css.getPropertyValue("--safe-left")) || 0, parseFloat(css.getPropertyValue("--safe-right")) || 0);
    const side = Math.max(two ? 56 : w >= 700 ? 48 : 20, notch + 8);
    const gap = two ? 72 : side * 2;
    const cols = two ? 2 : 1;
    const avail = w - 2 * side;
    const pageW = Math.floor(Math.min(two ? 600 : 680, (avail - gap * (cols - 1)) / cols));
    const width = cols * pageW + gap * (cols - 1);
    const main = $("#r-main");
    main.style.left = `${Math.max(side, (w - width) / 2)}px`;
    main.style.width = `${width}px`;
    textEl.style.columnWidth = `${pageW}px`;
    textEl.style.columnGap = `${gap}px`;
    const stride = pageW + gap;
    const pages = Math.max(1, Math.ceil((textEl.scrollWidth + gap - 2) / stride));
    const spreads = Math.max(1, Math.ceil(pages / cols));
    geo = { cols, pageW, gap, stride, pages, spreads, spread: Math.min(geo ? geo.spread : 0, spreads - 1) };
    viewport.scrollLeft = geo.spread * cols * stride;
  }
  let keepAt = null, relayoutTimer = null;
  function relayoutSoon(keep) {
    if (keep) keepAt = keep;
    clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(() => {
      if (!seg || view.hidden) return;
      const reading = mode && following;
      const at = reading ? { ...current } : keepAt || topOfSpread();
      const atStart = geo && geo.spread === 0;
      measure();
      if (atStart && !reading && !keep) goSpread(0, true);
      else if (nodes.has(at.index)) {
        const r = rangeIn(nodes.get(at.index), at.charIndex, at.charIndex + 1);
        const rect = r && [...r.getClientRects()].find((x) => x.height);
        if (rect) goSpread(Math.floor(pageOfRect(rect) / geo.cols), true);
      }
      keepAt = at;
      placeChips();
      renderPageInfo();
    }, 120);
  }
  // `quiet`: a layout change, not you moving, so the saved place doesn't change.
  function goSpread(n, quiet = false) {
    if (!geo) return;
    geo.spread = Math.max(0, Math.min(n, geo.spreads - 1));
    viewport.scrollLeft = geo.spread * geo.cols * geo.stride;
    keepAt = topOfSpread();
    placeChips();
    renderPageInfo();
    markSection();
    updateMarkButton();
    if (!quiet && !(mode && following)) saveProgress(keepAt.index, keepAt.charIndex);
  }
  const pageOfRect = (r) => Math.floor((r.left - viewport.getBoundingClientRect().left + viewport.scrollLeft + 2) / geo.stride);

  // A page turn you make yourself: past the last page goes on to the next chapter.
  function turn(dir) {
    if (!geo || !seg) return;
    stopFollowing();
    hidePopups();
    const next = geo.spread + dir;
    if (next >= 0 && next < geo.spreads) { goSpread(next); return; }
    const at = segments.findIndex((s) => s[0] === seg[0]);
    const target = segments[at + dir];
    if (!target) return;
    renderRange(target[0], target[1]);
    goSpread(dir > 0 ? 0 : geo.spreads - 1);
  }

  // The paragraph and character at the top of the first visible page.
  function caretAt(x, y) {
    if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); return p ? { node: p.offsetNode, offset: p.offset } : null; }
    if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); return r ? { node: r.startContainer, offset: r.startOffset } : null; }
    return null;
  }
  function topOfSpread() {
    const v = viewport.getBoundingClientRect();
    const pos = caretAt(v.left + 6, v.top + 8);
    const node = pos && pos.node;
    const host = node && (node.nodeType === 3 ? node.parentElement : node);
    const el = host && host.closest && host.closest("[data-i]");
    if (!el || node.nodeType !== 3) return { index: firstVisible(), charIndex: 0 };
    let offset = 0;
    for (const n of textNodes(el)) { if (n === node) return { index: Number(el.dataset.i), charIndex: offset + pos.offset }; offset += n.length; }
    return { index: Number(el.dataset.i), charIndex: 0 };
  }
  function firstVisible() {
    const v = viewport.getBoundingClientRect();
    for (const [i, el] of nodes) if ([...el.getClientRects()].some((r) => r.right > v.left + 2 && r.left < v.right - 2 && r.height)) return i;
    return seg ? seg[0] : 0;
  }
  // Paragraphs on the visible spread.
  function visibleRange() {
    const v = viewport.getBoundingClientRect();
    let a = -1, b = -1;
    for (const [i, el] of nodes) if ([...el.getClientRects()].some((r) => r.right > v.left + 2 && r.left < v.right - 2 && r.height)) { if (a < 0) a = i; b = i; }
    return [a, b];
  }

  function renderPageInfo() {
    const info = $("#r-pageinfo");
    if (!paragraphs.length) { info.textContent = ""; return; }
    const reading = !!(mode && following && current.index >= 0);
    const at = reading ? current.index : firstVisible();
    const into = reading ? current.charIndex : 0;
    const total = ListenModel.weightTotal(weights);
    const pct = total ? Math.floor((ListenModel.offsetIn(weights, at, into) / total) * 100) : 0;
    const here = ListenModel.sectionAt(toc, at);
    const next = toc.filter((t) => t.index > at).sort((a, b) => a.index - b.index)[0];
    const end = next ? next.index : paragraphs.length;
    const left = ListenModel.secondsFor(Math.max(0, ListenModel.offsetIn(weights, end) - ListenModel.offsetIn(weights, at, into)), pace());
    const parts = [];
    if (geo) parts.push(`Page ${Math.min(geo.pages, geo.spread * geo.cols + 1)} of ${geo.pages}`);
    parts.push(`${pct}%`);
    if (here && left > 30) parts.push(`${ListenModel.formatLeft(left)} left in this chapter`);
    info.textContent = parts.join(" · ");
  }

  // ── Contents and bookmarks drawer ──
  let tocButtons = [];
  function renderToc() {
    const list = ListenModel.tocTimes(weights, toc, pace());
    $("#r-toc-toggle").hidden = false;
    tocButtons = list.map((entry) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `toc-item level-${entry.level || 1}${entry.skip ? " skipped" : ""}`;
      if (entry.skip) button.title = "Skipped while listening";
      button.dataset.index = String(entry.index);
      const name = document.createElement("span");
      name.textContent = entry.title;
      const time = document.createElement("span");
      time.className = "toc-time";
      time.textContent = entry.skip ? "Skipped" : ListenModel.formatTime(entry.at);
      button.append(name, time);
      button.addEventListener("click", () => { stopFollowing(); setDrawer(false); showAt(entry.index, 0, false, true); });
      const li = document.createElement("li");
      li.append(button);
      return button;
    });
    $("#r-toc-list").replaceChildren(...tocButtons.map((b) => b.parentElement));
    markSection();
  }
  function renderMarkList() {
    const list = marks();
    $("#r-mark-empty").hidden = list.length > 0 || $("#r-mark-list").hidden;
    $("#r-mark-list").replaceChildren(...list.map((mark) => {
      const li = document.createElement("li");
      const go = document.createElement("button");
      go.type = "button";
      go.className = "mark-go";
      const snip = document.createElement("span");
      snip.textContent = mark.snippet || paragraphs[mark.index] || "";
      const where = document.createElement("small");
      const sec = ListenModel.sectionAt(toc, mark.index);
      where.textContent = sec ? sec.title : "";
      go.append(snip, where);
      go.addEventListener("click", () => { setDrawer(false); stopFollowing(); showAt(mark.index, mark.charIndex, true, true); });
      const del = document.createElement("button");
      del.type = "button";
      del.className = "mark-del";
      del.textContent = "Remove";
      del.addEventListener("click", () => { Net.change(id, "bookmark", { id: mark.id, deleted: true }); renderMarks(); renderMarkList(); updateMarkButton(); });
      li.append(go, del);
      return li;
    }));
  }
  function markSection() {
    const at = mode && following && current.index >= 0 ? current.index : firstVisible();
    const here = ListenModel.sectionAt(toc, at);
    for (const b of tocButtons) b.classList.toggle("current", !!here && Number(b.dataset.index) === here.index);
    $("#r-chapter").textContent = here && !(article && here.title === meta.title) ? here.title : "";
  }
  function setDrawer(open) {
    $("#r-toc").hidden = !open;
    $("#r-scrim").hidden = !open;
    $("#r-toc-toggle").setAttribute("aria-expanded", String(open));
    if (open) { renderMarkList(); renderHlList(); const cur = $("#r-toc-list .current"); if (cur) cur.scrollIntoView({ block: "center" }); }
  }
  // "toc" | "marks" | "hls"
  function setTab(tab) {
    $("#r-tab-toc").setAttribute("aria-selected", String(tab === "toc"));
    $("#r-tab-marks").setAttribute("aria-selected", String(tab === "marks"));
    $("#r-tab-hls").setAttribute("aria-selected", String(tab === "hls"));
    $("#r-toc-list").hidden = tab !== "toc";
    $("#r-mark-list").hidden = tab !== "marks";
    $("#r-hl-list").hidden = tab !== "hls";
    renderMarkList();
    renderHlList();
  }

  // ── Highlights: drawn in the text, listed in the drawer, changed from a small popover ──
  // A highlight made in the extension may run across paragraphs: it's drawn one piece per paragraph.
  const lengthOf = (i) => (paragraphs[i] || "").length;
  const rangesOf = (h) => HighlightModel.parts(h, lengthOf).filter((p) => nodes.has(p.index)).map((p) => rangeIn(nodes.get(p.index), p.start, p.end)).filter(Boolean);
  function renderHighlights() {
    if (!HL) return;
    const groups = HighlightModel.byColor(hls());
    for (const color of HighlightModel.COLORS) {
      const ranges = groups[color].flatMap(rangesOf);
      if (ranges.length) CSS.highlights.set(`hl-${color}`, ranked(new Highlight(...ranges), 0)); else CSS.highlights.delete(`hl-${color}`);
    }
    const noted = hls().filter((h) => h.note).flatMap(rangesOf);
    if (noted.length) CSS.highlights.set("hl-note", ranked(new Highlight(...noted), 0)); else CSS.highlights.delete("hl-note");
  }
  function clearHighlights() { if (HL) for (const name of [...HighlightModel.COLORS.map((c) => `hl-${c}`), "hl-note"]) CSS.highlights.delete(name); }
  function renderHlList() {
    const list = hls();
    $("#r-hl-empty").hidden = list.length > 0 || $("#r-hl-list").hidden;
    $("#r-hl-list").replaceChildren(...list.map((h) => {
      const li = document.createElement("li");
      li.dataset.id = h.id;
      const go = document.createElement("button");
      go.type = "button";
      go.className = "mark-go";
      const quote = document.createElement("span");
      quote.className = `hl-quote hl-${h.color}`;
      quote.textContent = HighlightModel.snippet(h.quote, 200);
      go.append(quote);
      if (h.note) { const note = document.createElement("span"); note.className = "hl-note-text"; note.textContent = h.note; go.append(note); }
      const where = document.createElement("small");
      const sec = ListenModel.sectionAt(toc, h.index);
      where.textContent = sec ? sec.title : "";
      go.append(where);
      go.addEventListener("click", () => { setDrawer(false); stopFollowing(); showAt(h.index, h.start, false, true); });
      const del = document.createElement("button");
      del.type = "button";
      del.className = "mark-del";
      del.textContent = "Remove";
      del.addEventListener("click", () => removeHighlight(h));
      li.append(go, del);
      return li;
    }));
  }
  function saveHighlight(h) { Net.change(id, "highlight", h); renderHighlights(); renderHlList(); }
  function removeHighlight(h) { Net.change(id, "highlight", { id: h.id, deleted: true }); hideHlPop(); renderHighlights(); renderHlList(); toast("Highlight removed"); }

  // The character offset of a DOM point inside paragraph `el` (markers and buttons don't count).
  function offsetOf(el, node, offset) {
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
  // The selection, as pieces of paragraphs (one per paragraph it touches).
  function selectionPieces() {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!textEl.contains(range.commonAncestorContainer)) return null;
    const spans = [];
    for (const [i, el] of nodes) {
      if (!range.intersectsNode(el)) continue;
      const start = el.contains(range.startContainer) ? offsetOf(el, range.startContainer, range.startOffset) : 0;
      const end = el.contains(range.endContainer) ? offsetOf(el, range.endContainer, range.endOffset) : paragraphs[i].length;
      spans.push({ index: i, start, end });
    }
    const pieces = HighlightModel.pieces(spans, paragraphs);
    return pieces.length ? { pieces, range } : null;
  }

  // The bar under a selection: four colours and Note. iPadOS shows its own menu above the selection.
  const hlBar = $("#r-hl-bar"), hlPop = $("#r-hl-pop");
  let selection = null, selTimer = null, popFor = null;
  function hideHlBar() { hlBar.hidden = true; selection = null; }
  function hideHlPop() { hlPop.hidden = true; popFor = null; }
  function placeBelow(el, rects) {
    const list = [...rects].filter((r) => r.height);
    if (!list.length) return;
    const last = list[list.length - 1], first = list[0];
    const below = last.bottom + 10, h = el.offsetHeight || 48;
    const top = below + h < barTop() - 8 ? below : Math.max(topEdge(), first.top - h - 10);
    el.style.top = `${top}px`;
    el.style.left = `${Math.max(8, Math.min(last.left + last.width / 2 - (el.offsetWidth || 220) / 2, innerWidth - (el.offsetWidth || 220) - 8))}px`;
  }
  function checkSelection() {
    if (view.hidden || !id) return;
    const found = selectionPieces();
    // Collapsed: just hide the bar. Its pieces stay, in case iPadOS cleared the selection during
    // the very tap on a colour (that tap still lands).
    if (!found) { hlBar.hidden = true; return; }
    selection = found.pieces;
    hidePlayHere(); hideHlPop(); notePop.hidden = true;
    hlBar.hidden = false;
    placeBelow(hlBar, found.range.getClientRects());
  }
  document.addEventListener("selectionchange", () => { clearTimeout(selTimer); selTimer = setTimeout(checkSelection, 150); });
  // Tapping the bar keeps the selection (the pieces are kept anyway, for iPadOS, which may clear it).
  hlBar.addEventListener("pointerdown", (event) => event.preventDefault());
  hlBar.addEventListener("mousedown", (event) => event.preventDefault());
  function highlightSelection(color) {
    const pieces = selection || (selectionPieces() || {}).pieces;
    if (!pieces || !pieces.length) return [];
    const made = pieces.map((p) => { const h = HighlightModel.make(id, p, color, Date.now(), Math.random, paragraphs); const sec = ListenModel.sectionAt(toc, p.index); if (sec && sec.title) h.heading = String(sec.title).slice(0, 500); return h; });
    for (const h of made) Net.change(id, "highlight", h);
    getSelection().removeAllRanges();
    hideHlBar();
    renderHighlights(); renderHlList();
    return made;
  }
  for (const b of hlBar.querySelectorAll("[data-hl-color]")) b.addEventListener("click", () => { if (highlightSelection(b.dataset.hlColor).length) toast("Highlighted"); });
  $("#r-hl-bar-note").addEventListener("click", () => { const made = highlightSelection("yellow"); if (made.length) editNote(made[0]); });

  // Tapping a highlight: change its colour, add or edit its note, or remove it.
  function highlightAt(x, y, el) {
    const i = Number(el.dataset.i);
    const here = hls().filter((h) => HighlightModel.covers(h, i)).sort((a, b) => b.createdAt - a.createdAt);
    for (const h of here) {
      const part = HighlightModel.parts(h, lengthOf).find((p) => p.index === i);
      const r = part && rangeIn(el, part.start, part.end);
      if (r && [...r.getClientRects()].some((b) => x >= b.left - 1 && x <= b.right + 1 && y >= b.top - 1 && y <= b.bottom + 1)) return h;
    }
    return null;
  }
  function openHlPop(h) {
    hidePlayHere(); notePop.hidden = true;
    popFor = h;
    for (const b of hlPop.querySelectorAll("[data-hl-color]")) b.setAttribute("aria-pressed", String(b.dataset.hlColor === h.color));
    $("#r-hl-pop-note").textContent = h.note || "";
    $("#r-hl-pop-note").hidden = !h.note;
    $("#r-hl-pop-edit").textContent = h.note ? "Edit note" : "Add note";
    hlPop.hidden = false;
    const r = rangesOf(h)[0];
    if (r) placeBelow(hlPop, r.getClientRects());
  }
  const popHighlight = () => (popFor ? hls().find((h) => h.id === popFor.id) : null);
  for (const b of hlPop.querySelectorAll("[data-hl-color]")) b.addEventListener("click", () => { const h = popHighlight(); if (!h) return; saveHighlight(HighlightModel.edit(h, { color: b.dataset.hlColor })); openHlPop(hls().find((x) => x.id === h.id)); });
  $("#r-hl-pop-edit").addEventListener("click", () => { const h = popHighlight(); hideHlPop(); if (h) editNote(h); });
  $("#r-hl-pop-del").addEventListener("click", () => { const h = popHighlight(); if (h) removeHighlight(h); });

  // The note editor (a small sheet): the quote, a text box, Save.
  let noteFor = null;
  function editNote(h) {
    noteFor = h;
    $("#r-hl-note-quote").textContent = HighlightModel.snippet(h.quote, 240);
    $("#r-hl-note-text").value = h.note || "";
    $("#r-hl-note").hidden = false;
    $("#r-hl-note-text").focus();
  }
  // The keyboard covers the bottom of the page: the note sheet keeps inside what's still visible.
  if (window.visualViewport) {
    const fit = () => {
      document.documentElement.style.setProperty("--vv-top", `${Math.round(visualViewport.offsetTop)}px`);
      document.documentElement.style.setProperty("--vv-height", `${Math.round(visualViewport.height)}px`);
    };
    for (const type of ["resize", "scroll"]) visualViewport.addEventListener(type, fit);
    fit();
  }
  function closeNote() { $("#r-hl-note").hidden = true; noteFor = null; }
  $("#r-hl-note-save").addEventListener("click", () => {
    const h = noteFor && hls().find((x) => x.id === noteFor.id);
    if (h) { saveHighlight(HighlightModel.edit(h, { note: $("#r-hl-note-text").value.trim() })); toast("Note saved"); }
    closeNote();
  });
  $("#r-hl-note-cancel").addEventListener("click", closeNote);

  // ── Bookmarks: in the text, at the start of their paragraph ──
  function renderMarks() {
    for (const old of textEl.querySelectorAll(".reader-mark")) old.remove();
    for (const mark of marks()) {
      const el = nodes.get(mark.index);
      if (!el) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "reader-mark";
      button.dataset.x = "";
      button.title = `Bookmark: ${mark.snippet || ""}`;
      button.setAttribute("aria-label", "Play from this bookmark");
      button.innerHTML = MARK;
      button.addEventListener("click", (event) => { event.stopPropagation(); playFrom(mark.index, mark.charIndex); });
      el.prepend(button);
    }
  }
  function marksOnSpread() {
    const [a, b] = visibleRange();
    return a < 0 ? [] : marks().filter((m) => m.index >= a && m.index <= b);
  }
  function updateMarkButton() { $("#r-mark").setAttribute("aria-pressed", String(marksOnSpread().length > 0)); }
  // Bookmark the sentence being read, or the top of the page. Pressed again, it removes them.
  function toggleMark() {
    const here = marksOnSpread();
    if (here.length && !(mode && following)) {
      for (const m of here) Net.change(id, "bookmark", { id: m.id, deleted: true });
      toast("Bookmark removed");
    } else {
      const at = mode && following && current.index >= 0 ? current : topOfSpread();
      const mark = ListenModel.makeBookmark(paragraphs, at.index, at.charIndex);
      Net.change(id, "bookmark", mark);
      toast("Bookmarked");
    }
    renderMarks();
    updateMarkButton();
    renderMarkList();
  }

  // ── Highlight and following ──
  function paint(index, charIndex, length, withWord) {
    if (!HL) return;
    CSS.highlights.delete("reader-word");
    const sentence = sentenceRange(index, charIndex);
    if (!sentence) { CSS.highlights.delete("reader-sentence"); return; }
    CSS.highlights.set("reader-sentence", ranked(new Highlight(sentence), 2));
    if (withWord) {
      const [w0, w1] = ListenModel.wordBounds(paragraphs[index], charIndex, length);
      const word = w1 > w0 ? rangeIn(nodes.get(index), w0, w1) : null;
      if (word) CSS.highlights.set("reader-word", ranked(new Highlight(word), 3));
    }
  }
  // The narration is drawn over your highlights (a higher priority wins where they overlap).
  function ranked(h, priority) { try { h.priority = priority; } catch {} return h; }
  function clearPaint() { if (HL) { CSS.highlights.delete("reader-sentence"); CSS.highlights.delete("reader-word"); } }
  function repaint() {
    if (mode && current.index >= 0 && nodes.has(current.index)) paint(current.index, current.charIndex, 0, false);
    else if (!mode) clearPaint();
    if (leftOffAt && nodes.has(leftOffAt.index)) markLeftOff();
  }
  function rectOf(index, charIndex) {
    const r = sentenceRange(index, charIndex);
    const rects = r ? [...r.getClientRects()].filter((x) => x.height) : [];
    return rects[0] || (nodes.get(index) ? nodes.get(index).getBoundingClientRect() : null);
  }
  const barTop = () => $("#r-bar").getBoundingClientRect().top;
  const topEdge = () => $(".reader-top").getBoundingClientRect().bottom + 4; // nothing floats over the top line
  function reveal(index, charIndex) {
    if (index < 0 || index >= paragraphs.length) return;
    ensure(index);
    const r = rectOf(index, charIndex);
    if (!r || !geo) return;
    const spread = Math.floor(pageOfRect(r) / geo.cols);
    if (spread !== geo.spread) goSpread(spread, true);
  }
  function setFollowing(on) {
    following = on;
    $("#r-back").hidden = following || !mode;
  }
  const stopFollowing = () => { if (mode && following) setFollowing(false); };

  // ── Touch: swipe to turn; tap near an edge to turn; tap text for "Play from here" ──
  let touch = null, swallowClick = false;
  viewport.addEventListener("pointerdown", (event) => { touch = { x: event.clientX, y: event.clientY, t: Date.now() }; });
  viewport.addEventListener("pointerup", (event) => {
    if (!touch) return;
    const dx = event.clientX - touch.x, dy = event.clientY - touch.y;
    touch = null;
    const sel = getSelection();
    if (sel && !sel.isCollapsed) return; // dragging a selection, not turning the page
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.2) { swallowClick = true; turn(dx < 0 ? 1 : -1); setTimeout(() => (swallowClick = false), 350); }
  });
  viewport.addEventListener("pointercancel", () => { touch = null; });
  let wheelSum = 0, wheelLock = 0;
  viewport.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (Date.now() < wheelLock) return;
    wheelSum += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (Math.abs(wheelSum) < 40) return;
    turn(wheelSum > 0 ? 1 : -1);
    wheelSum = 0; wheelLock = Date.now() + 450;
  }, { passive: false });
  addEventListener("keydown", (event) => {
    if (view.hidden || /^(INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName)) return;
    if (/^(ArrowRight|PageDown)$/.test(event.key)) { event.preventDefault(); turn(1); }
    else if (/^(ArrowLeft|PageUp)$/.test(event.key)) { event.preventDefault(); turn(-1); }
    else if (event.key === "Escape") { hidePopups(); hideHlPop(); hideHlBar(); setDrawer(false); closeSheets(); }
    else if (event.key === " " && event.target.tagName !== "BUTTON") { event.preventDefault(); togglePlay(); }
  });
  $("#r-turn-prev").addEventListener("click", () => turn(-1));
  $("#r-turn-next").addEventListener("click", () => turn(1));
  addEventListener("resize", () => { if (!view.hidden) relayoutSoon(); });

  // ── Floating bits ──
  const playHere = $("#r-play-here"), resumeChip = $("#r-resume"), notePop = $("#r-note");
  let playHereIndex = -1, leftOffAt = null, noteFrom = null;
  const chipAnchors = new Map();
  function placeChip(chip, rectFn) {
    chipAnchors.set(chip, rectFn);
    const r = rectFn();
    const v = viewport.getBoundingClientRect();
    const visible = !!(r && r.height && r.left >= v.left - 4 && r.right <= v.right + 4 && r.bottom > topEdge() && r.top < barTop() - 20);
    chip.hidden = !visible;
    if (!visible) return;
    chip.style.top = `${Math.max(topEdge(), r.top - chip.offsetHeight - 6)}px`;
    chip.style.left = `${Math.max(8, Math.min(r.left, innerWidth - chip.offsetWidth - 8))}px`;
  }
  function placeChips() { for (const [chip, fn] of chipAnchors) placeChip(chip, fn); }
  function hidePlayHere() { playHere.hidden = true; playHereIndex = -1; chipAnchors.delete(playHere); }
  function hidePopups() { hidePlayHere(); notePop.hidden = true; }

  textEl.addEventListener("click", (event) => {
    if (swallowClick) return;
    const noteBtn = event.target.closest("[data-note]");
    if (noteBtn) { event.preventDefault(); event.stopPropagation(); openNote(noteBtn); return; }
    const link = event.target.closest(".reader-link");
    if (link) {
      event.preventDefault();
      const href = link.dataset.href;
      if (isExternal(href)) { window.open(href, "_blank", "noopener,noreferrer"); return; }
      const at = book.anchors && book.anchors[href];
      if (at !== undefined) follow(Number(link.closest("[data-i]").dataset.i), at);
      return;
    }
    if (event.target.closest(".reader-mark")) return;
    const sel = getSelection();
    if (sel && !sel.isCollapsed && textEl.contains(sel.anchorNode)) { hidePlayHere(); return; }
    // A highlight: its popover (colour, note, remove), not Play from here.
    const hlEl = event.target.closest("[data-i]");
    const hit = hlEl && highlightAt(event.clientX, event.clientY, hlEl);
    if (hit) { openHlPop(hit); return; }
    hideHlPop();
    // Near the left or right edge: turn the page (like a book app).
    const v = viewport.getBoundingClientRect();
    if (event.clientX < v.left + v.width * 0.12) { turn(-1); return; }
    if (event.clientX > v.right - v.width * 0.12) { turn(1); return; }
    if (event.target.closest("figure")) return;
    const el = event.target.closest("[data-i]");
    notePop.hidden = true;
    if (!el) { hidePlayHere(); return; }
    playHereIndex = Number(el.dataset.i);
    playHere.hidden = false;
    const x = event.clientX, y = event.clientY;
    placeChip(playHere, () => {
      const rects = [...el.getClientRects()].filter((r) => r.height);
      const box = rects.find((r) => r.right > x - 1 && r.left < x + 1) || rects[0];
      return box ? new DOMRect(box.left, Math.max(box.top, y - 14), box.width, 20) : null;
    });
  });
  document.addEventListener("click", (event) => {
    if (view.hidden) return;
    if (!event.target.closest("#r-text, #r-play-here, #r-note")) hidePopups();
    if (!event.target.closest("#r-text, #r-hl-pop")) hideHlPop();
    if (!event.target.closest("#r-settings-pop, #r-settings")) $("#r-settings-pop").hidden = true, $("#r-settings").setAttribute("aria-expanded", "false");
  });
  playHere.addEventListener("click", () => { const i = playHereIndex; hidePlayHere(); if (i >= 0) playFrom(i, 0); });

  function openNote(button) {
    const href = button.dataset.note;
    const text = (book.noteTexts && book.noteTexts[href]) || "";
    const at = book.anchors && book.anchors[href];
    $("#r-note-text").textContent = text || "This note isn't in the book's text.";
    $("#r-note-go").hidden = at === undefined;
    $("#r-note-go").onclick = () => { notePop.hidden = true; follow(Number(button.closest("[data-i]").dataset.i), at); };
    notePop.hidden = false;
    const r = button.getBoundingClientRect();
    notePop.style.left = `${Math.max(12, Math.min(r.left - 40, innerWidth - notePop.offsetWidth - 12))}px`;
    notePop.style.top = r.bottom + notePop.offsetHeight + 12 < barTop() ? `${r.bottom + 8}px` : `${Math.max(topEdge(), r.top - notePop.offsetHeight - 8)}px`;
  }
  $("#r-note-close").addEventListener("click", () => { notePop.hidden = true; });
  function follow(fromIndex, toIndex) {
    stopFollowing();
    noteFrom = fromIndex;
    $("#r-return").hidden = false;
    showAt(toIndex, 0, true);
  }
  $("#r-return").addEventListener("click", () => {
    $("#r-return").hidden = true;
    if (noteFrom !== null) showAt(noteFrom, 0, false);
    noteFrom = null;
  });

  function markLeftOff() {
    if (!leftOffAt) return;
    const r = HL && sentenceRange(leftOffAt.index, leftOffAt.charIndex);
    if (r) CSS.highlights.set("reader-leftoff", ranked(new Highlight(r), 1));
    // Above the part of the sentence on this page (a sentence can start on the page before).
    placeChip(resumeChip, () => {
      if (!leftOffAt) return null;
      const v = viewport.getBoundingClientRect();
      const rects = r ? [...r.getClientRects()].filter((x) => x.height && x.left >= v.left - 4 && x.right <= v.right + 4) : [];
      return rects[0] || rectOf(leftOffAt.index, leftOffAt.charIndex);
    });
  }
  function showLeftOff(index, charIndex) { leftOffAt = { index, charIndex }; markLeftOff(); }
  function clearLeftOff() { leftOffAt = null; resumeChip.hidden = true; chipAnchors.delete(resumeChip); if (HL) CSS.highlights.delete("reader-leftoff"); }
  resumeChip.querySelector("button").addEventListener("click", () => { const at = leftOffAt; clearLeftOff(); if (at) playFrom(at.index, at.charIndex); });

  function showAt(index, charIndex, mark, save = false) {
    if (!paragraphs.length) return;
    const at = Math.max(0, Math.min(index, paragraphs.length - 1));
    ensure(at);
    if (at === seg[0] && !charIndex) goSpread(0, !save);
    else { reveal(at, charIndex || 0); keepAt = { index: at, charIndex: charIndex || 0 }; /* stays on the page while pictures load */ if (save) saveProgress(at, charIndex || 0); }
    if (mark && !mode) paint(at, charIndex || 0, 0, false);
    markSection();
    renderPageInfo();
    updateMarkButton();
  }

  // ── Saving your place (exact paragraph and character), synced ──
  function saveProgress(index, charIndex, now = false) {
    clearTimeout(progressTimer);
    const write = () => {
      const was = SyncModel.value(Net.state(id), "progress", null);
      if (was && was.index === index && was.charIndex === charIndex) return;
      Net.change(id, "progress", { index, charIndex });
      lastSavedAt = (Net.state(id).progress || {}).updatedAt || Date.now();
    };
    if (now) write(); else progressTimer = setTimeout(write, mode ? 2500 : 600);
  }

  // A newer place from another device arrives while this book is open.
  Net.on((what) => {
    if (what !== "synced" || !id || view.hidden) return;
    const p = Net.state(id).progress;
    if (!p || p.device === Net.device || p.updatedAt <= lastSavedAt) return;
    lastSavedAt = p.updatedAt;
    const top = topOfSpread();
    if (Math.abs(p.value.index - top.index) <= 1) return;
    $("#r-moved").hidden = false;
    $("#r-moved-go").onclick = () => { $("#r-moved").hidden = true; stopFollowing(); showAt(p.value.index, p.value.charIndex, true); };
    renderMarks();
  });
  // Highlights changed on another device.
  Net.on((what) => { if (what === "synced" && id && !view.hidden) { renderHighlights(); if (!$("#r-toc").hidden) renderHlList(); if (popFor && !hls().some((h) => h.id === popFor.id)) hideHlPop(); } });
  Net.on((what) => {
    if (what === "online" || what === "synced" || what === "state") {
      const dot = $("#r-sync");
      dot.dataset.state = !Net.online ? "offline" : Net.pending ? "pending" : "ok";
      dot.title = !Net.online ? "Offline. Changes will sync when you're back online." : Net.pending ? "Syncing…" : "In sync";
    }
  });

  // ── Narration: the device's voice, or saved chapter audio ──
  function startAt() {
    if (current.index >= 0) {
      const [a, b] = visibleRange();
      if (current.index >= a && current.index <= b) return { ...current };
    }
    const top = topOfSpread();
    return { index: top.index, charIndex: ListenModel.resumeOffset(paragraphs[top.index] || "", top.charIndex) };
  }
  function playFrom(index, charIndex) {
    clearLeftOff();
    hidePopups();
    setFollowing(true);
    stopAll();
    const saved = useAudio() && SavedAudio.available ? SavedAudio.at(id, index) : null;
    if (saved) { playAudio(saved, index, charIndex); return; }
    if (voiceSource() === "cloud" && CloudNarrator.available) {
      narrator = CloudNarrator;
      CloudNarrator.setVoice(cloudVoice());
      Narrator.prime(); // in this tap, so the Apple voice can take over later if it must
    } else narrator = Narrator;
    if (!narrator.available) { toast("This browser has no voices."); return; }
    mode = "speech";
    current = { index, charIndex };
    narrator.setRate(rate());
    narrator.play(index, charIndex);
    sessionMeta();
    renderBar();
  }
  // The cloud voice gave up (after one retry): the Apple voice goes on from the same place.
  function fallBack(f) {
    toast(NarrationModel.notice(f.status, f.code));
    narrator = Narrator;
    if (!Narrator.available) { mode = null; renderBar(); return; }
    current = { ...f.at };
    Narrator.setRate(rate());
    Narrator.play(f.at.index, f.at.charIndex);
    renderBar();
  }
  function togglePlay() {
    if (mode === "speech") { narrator.toggle(); renderBar(); return; }
    if (mode === "audio") { if (audioEl.paused) audioEl.play().catch(() => {}); else audioEl.pause(); return; }
    const at = leftOffAt || startAt();
    playFrom(at.index, at.charIndex);
  }
  function stopAll() {
    Narrator.stop();
    CloudNarrator.stop();
    if (!audioEl.paused) audioEl.pause();
    if (audioEl.src) { URL.revokeObjectURL(audioEl.src); audioEl.removeAttribute("src"); audioEl.load(); }
    audioEntry = null; audioMap = null;
    mode = null;
  }

  // Both voices report the same way; only the one reading is listened to.
  for (const n of [Narrator, CloudNarrator]) {
    n.on("position", (index, charIndex, length, word) => {
      if (mode !== "speech" || narrator !== n) return;
      const moved = index !== current.index;
      current = { index, charIndex };
      if (following) reveal(index, charIndex);
      if (nodes.has(index)) paint(index, charIndex, length, word);
      if (moved) { markSection(); renderPageInfo(); }
      saveProgress(index, ListenModel.resumeOffset(paragraphs[index] || "", charIndex));
      if (sleep.chapterEnd !== null && index >= sleep.chapterEnd) { n.pause(); setSleep(0); }
      renderTime();
    });
    n.on("state", () => { if (narrator === n) renderBar(); });
    n.on("end", () => { if (narrator !== n) return; mode = null; renderBar(); });
  }
  CloudNarrator.on("fail", (f) => { if (mode === "speech" && narrator === CloudNarrator) fallBack(f); });
  CloudNarrator.on("spend", () => renderCost());

  // Saved audio: the chapter's time maps to its text by characters (the voice keeps a steady pace),
  // so the sentence highlight follows along.
  function chapterMap(entry) {
    const w = [];
    for (let i = entry.start; i < entry.end; i++) w.push(weights[i] || 0);
    return { start: entry.start, w, total: ListenModel.weightTotal(w) };
  }
  const timeOf = (map, index, charIndex) => (map.total ? ListenModel.offsetIn(map.w, index - map.start, charIndex) / map.total : 0);
  function placeOf(map, fraction) { const at = ListenModel.locateIn(map.w, fraction * map.total); return { index: at.index + map.start, charIndex: at.charIndex }; }

  async function playAudio(entry, index, charIndex) {
    const url = await SavedAudio.blobUrl(entry);
    if (!url) { toast("That chapter's audio was cleared from " + Device.here + ". Download it again."); mode = "speech"; Narrator.play(index, charIndex); renderBar(); return; }
    mode = "audio";
    audioEntry = entry;
    audioMap = chapterMap(entry);
    current = { index, charIndex };
    audioEl.src = url;
    audioEl.playbackRate = NarrationModel.audioRate(rate(), entry.speed);
    await new Promise((r) => { if (audioEl.readyState >= 1) r(); else audioEl.addEventListener("loadedmetadata", r, { once: true }); });
    if (index > entry.start || charIndex) audioEl.currentTime = timeOf(audioMap, index, charIndex) * (audioEl.duration || 0);
    audioEl.play().catch(() => toast("Tap play to start the audio."));
    sessionMeta();
    renderBar();
  }
  audioEl.addEventListener("timeupdate", () => {
    if (mode !== "audio" || !audioMap || !audioEl.duration) return;
    const at = placeOf(audioMap, audioEl.currentTime / audioEl.duration);
    const moved = at.index !== current.index;
    current = at;
    if (following) reveal(at.index, at.charIndex);
    if (nodes.has(at.index)) paint(at.index, at.charIndex, 0, false);
    if (moved) { markSection(); renderPageInfo(); }
    saveProgress(at.index, ListenModel.resumeOffset(paragraphs[at.index] || "", at.charIndex));
    if ("mediaSession" in navigator && navigator.mediaSession.setPositionState) {
      try { navigator.mediaSession.setPositionState({ duration: audioEl.duration, position: audioEl.currentTime, playbackRate: audioEl.playbackRate }); } catch {}
    }
    renderTime();
  });
  audioEl.addEventListener("play", renderBar);
  audioEl.addEventListener("pause", renderBar);
  // The chapter ended: on to the next chapter's audio if it's saved, else stop there.
  audioEl.addEventListener("ended", () => {
    if (mode !== "audio" || !audioEntry) return;
    if (sleep.step === SLEEP_STEPS.indexOf("chapter")) { setSleep(0); stopAll(); renderBar(); return; }
    const next = SavedAudio.at(id, audioEntry.end);
    if (next) playAudio(next, next.start, 0); else { stopAll(); renderBar(); toast("End of the saved audio."); }
  });

  function skip(seconds) {
    if (mode === "audio") { audioEl.currentTime = Math.max(0, Math.min(audioEl.duration || 0, audioEl.currentTime + seconds * audioEl.playbackRate)); return; }
    if (mode === "speech") { setFollowing(true); narrator.skip(seconds); return; }
    togglePlay();
  }
  function sectionMove(dir) {
    const at = mode ? current : { index: firstVisible(), charIndex: 0 };
    const target = ListenModel.sectionTarget(toc, lengths, at.index, at.charIndex, dir, pace());
    if (target === null) return;
    if (mode) playFrom(target, 0); else showAt(target, 0, false, true);
  }

  // Lock screen, Control Centre and AirPods.
  function sessionMeta() {
    if (!("mediaSession" in navigator)) return;
    const here = ListenModel.sectionAt(toc, current.index);
    const art = book.cover && images[book.cover] ? [{ src: images[book.cover], sizes: "512x512", type: "image/jpeg" }] : [{ src: "icons/icon-512.png", sizes: "512x512", type: "image/png" }];
    try { navigator.mediaSession.metadata = new MediaMetadata({ title: (audioEntry && audioEntry.title) || (here && here.title) || meta.title, artist: meta.author || "", album: meta.title, artwork: art }); } catch {}
    const set = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch {} };
    set("play", () => togglePlay());
    set("pause", () => togglePlay());
    set("seekbackward", () => skip(-15));
    set("seekforward", () => skip(15));
    set("previoustrack", () => sectionMove(-1));
    set("nexttrack", () => sectionMove(1));
    set("seekto", (d) => { if (mode === "audio" && Number.isFinite(d.seekTime)) audioEl.currentTime = d.seekTime; });
  }

  function setSleep(step) {
    clearTimeout(sleep.timer);
    sleep = { step, timer: null, chapterEnd: null };
    const v = SLEEP_STEPS[step];
    if (v === "chapter") {
      const next = toc.filter((t) => t.index > Math.max(0, current.index)).sort((a, b) => a.index - b.index)[0];
      sleep.chapterEnd = next ? next.index : paragraphs.length;
    } else if (v) sleep.timer = setTimeout(() => { if (mode === "speech") narrator.pause(); if (mode === "audio") audioEl.pause(); setSleep(0); toast("Sleep timer: paused."); }, v * 60000);
    $("#r-sleep-label").textContent = v === "chapter" ? "End of chapter" : v ? `${v} min` : "";
    $("#r-sleep").classList.toggle("on", !!v);
    $("#r-sleep").setAttribute("aria-label", `Sleep timer: ${v === "chapter" ? "end of chapter" : v ? `${v} minutes` : "off"}`);
  }

  function renderTime() {
    let text;
    if (mode === "audio" && audioEl.duration) text = `${ListenModel.formatTime(audioEl.currentTime / audioEl.playbackRate)} / ${ListenModel.formatTime(audioEl.duration / audioEl.playbackRate)}`;
    else {
      const at = mode ? current : startAt();
      const p = ListenModel.progress({ lengths, skips, index: at.index, charIndex: at.charIndex, status: "next" }, pace());
      text = `${ListenModel.formatTime(p.elapsed)} / ${ListenModel.formatTime(p.duration)}`;
    }
    $("#r-time").textContent = text;
  }
  function renderBar() {
    const playing = mode === "speech" ? narrator.playing : mode === "audio" ? !audioEl.paused : false;
    $("#r-play").innerHTML = playing ? PAUSE : PLAY;
    $("#r-play").setAttribute("aria-label", playing ? "Pause" : "Play");
    $("#r-rate").textContent = NarrationModel.rateLabel(rate(), kind());
    $("#r-rate").classList.toggle("long", $("#r-rate").textContent.length > 6);
    const cloud = mode === "speech" && narrator === CloudNarrator;
    $("#r-source").hidden = mode !== "audio" && !cloud;
    $("#r-source").textContent = mode === "audio" ? "Saved audio" : cloud ? "Cloud voice" : "";
    $("#r-back").hidden = following || !mode;
    if ("mediaSession" in navigator) try { navigator.mediaSession.playbackState = playing ? "playing" : mode ? "paused" : "none"; } catch {}
    renderTime();
  }

  $("#r-play").addEventListener("click", togglePlay);
  $("#r-skip-back").addEventListener("click", () => skip(-15));
  $("#r-skip-fwd").addEventListener("click", () => skip(15));
  $("#r-prev").addEventListener("click", () => sectionMove(-1));
  $("#r-next").addEventListener("click", () => sectionMove(1));
  $("#r-rate").addEventListener("click", () => {
    const next = ListenModel.nextRate(rate());
    Net.change(id, "rate", next);
    if (mode === "speech") narrator.setRate(next);
    if (mode === "audio" && audioEntry) audioEl.playbackRate = NarrationModel.audioRate(next, audioEntry.speed);
    renderToc();
    renderBar();
  });
  $("#r-sleep").addEventListener("click", () => setSleep((sleep.step + 1) % SLEEP_STEPS.length));
  $("#r-back").addEventListener("click", () => { setFollowing(true); reveal(current.index, current.charIndex); markSection(); renderPageInfo(); });
  $("#r-mark").addEventListener("click", toggleMark);
  $("#r-toc-toggle").addEventListener("click", () => setDrawer($("#r-toc").hidden));
  $("#r-scrim").addEventListener("click", () => setDrawer(false));
  $("#r-tab-toc").addEventListener("click", () => setTab("toc"));
  $("#r-tab-marks").addEventListener("click", () => setTab("marks"));
  $("#r-tab-hls").addEventListener("click", () => setTab("hls"));
  $("#r-library").addEventListener("click", () => onExit());

  // ── Text and voice settings ──
  function applyFont() {
    textEl.style.setProperty("--read-size", `${fontSize()}px`);
    $("#r-font-size").textContent = String(fontSize());
  }
  function changeFont(delta) {
    const keep = mode && following ? { ...current } : topOfSpread();
    localStorage.setItem(FONT_KEY, String(Math.max(14, Math.min(34, fontSize() + delta))));
    applyFont();
    relayoutSoon(keep);
  }
  $("#r-font-down").addEventListener("click", () => changeFont(-2));
  $("#r-font-up").addEventListener("click", () => changeFont(2));
  for (const b of document.querySelectorAll("[data-theme-pick]")) b.addEventListener("click", () => { ReaderTheme.set(b.dataset.themePick); markTheme(); });
  function markTheme() { for (const b of document.querySelectorAll("[data-theme-pick]")) b.setAttribute("aria-checked", String(b.dataset.themePick === document.documentElement.dataset.themePref)); }
  $("#r-settings").addEventListener("click", (event) => {
    event.stopPropagation();
    const pop = $("#r-settings-pop");
    pop.hidden = !pop.hidden;
    $("#r-settings").setAttribute("aria-expanded", String(!pop.hidden));
    if (!pop.hidden) { markTheme(); fillVoices(); }
  });
  $("#r-use-audio").addEventListener("change", (e) => localStorage.setItem(USE_AUDIO_KEY, e.target.checked ? "1" : "0"));
  // One Voice menu: "Cloud · <voice>" (OpenRouter, through the server) and "Apple · <voice>" (free,
  // offline). Which kind is kept per device; the voices themselves sync ("cloudVoice", "voice").
  function fillVoices() {
    const select = $("#r-voice");
    const lang = book ? book.lang : "en";
    const list = Narrator.voices(lang);
    const saved = SyncModel.value(Net.state(id), "voice", "");
    const pick = list.find((v) => v.name === saved) || list[0];
    Narrator.setVoice(pick ? pick.name : "");
    const options = NarrationModel.options(CloudNarrator.available ? CloudNarrator.voices(lang) : [], list.map((v) => ({ value: v.name, label: Narrator.label(v) })));
    const groups = { cloud: "Cloud voice", apple: "Apple voice · free, offline" };
    select.replaceChildren(...Object.entries(groups).map(([group, label]) => {
      const g = document.createElement("optgroup");
      g.label = label;
      g.append(...options.filter((o) => o.group === group).map((o) => { const el = document.createElement("option"); el.value = o.value; el.textContent = o.label; return el; }));
      return g;
    }).filter((g) => g.children.length));
    select.value = NarrationModel.picked(voiceSource(), cloudVoice(), pick ? pick.name : "", options);
    const best = list.some((v) => /premium|enhanced/i.test(v.name));
    const apple = !CloudVoiceModel.isCloud(select.value);
    $("#r-voice-hint").textContent = !apple ? "" : !list.length ? "No voices yet. They appear once " + Device.system + " has loaded them." : best ? "" : "For the best voice, download Ava (Premium) in Settings › Accessibility › Spoken Content › Voices.";
    $("#r-use-audio").checked = useAudio();
    renderCost();
  }
  function renderCost() {
    const line = $("#r-voice-cost");
    line.textContent = NarrationModel.costLine(CloudNarrator.info);
    line.hidden = !line.textContent;
  }
  $("#r-voice").addEventListener("change", (e) => {
    const value = e.target.value, cloud = CloudVoiceModel.isCloud(value);
    try { localStorage.setItem(NarrationModel.SOURCE_KEY, cloud ? "cloud" : "apple"); } catch {}
    if (cloud) Net.change(id, "cloudVoice", CloudVoiceModel.voiceOf(value));
    else { Net.change(id, "voice", value); Narrator.setVoice(value); }
    // Reading: go on from the same sentence with the new voice.
    if (mode === "speech" && narrator.playing) { const at = { ...current }; stopAll(); playFrom(at.index, ListenModel.resumeOffset(paragraphs[at.index] || "", at.charIndex)); }
    else if (mode === "speech") { stopAll(); renderBar(); }
    fillVoices();
  });
  if (typeof speechSynthesis !== "undefined") speechSynthesis.addEventListener?.("voiceschanged", () => { if (id) { const saved = SyncModel.value(Net.state(id), "voice", ""); const v = Narrator.voices(book.lang).find((x) => x.name === saved) || Narrator.voices(book.lang)[0]; Narrator.setVoice(v ? v.name : ""); } });

  // ── Listen offline: chapter audio from the server ──
  const sheet = $("#r-audio-sheet");
  let pollTimer = null;
  // Chapters asked for and still being made: checked every few seconds, saved here when ready
  // (even if the sheet was closed or another book opened).
  const wanted = new Map();
  let wantedTimer = null;
  function pollWanted() {
    clearTimeout(wantedTimer);
    if (!wanted.size) return;
    wantedTimer = setTimeout(async () => {
      for (const [key, w] of [...wanted]) {
        try {
          const e = await Net.apiJson(`api/audio/${w.book}/estimate?speed=${w.est.speed}&voice=${encodeURIComponent(w.est.voice)}`);
          const c = e.chapters.find((x) => x.key === key);
          if (!c || c.failed) { wanted.delete(key); if (c) toast(`Couldn't make “${c.title}”: ${c.failed}`); continue; }
          if (c.ready) { wanted.delete(key); await saveChapter(c, w.est, w.book); }
        } catch {}
      }
      pollWanted();
    }, 2500);
  }
  function closeSheets() { sheet.hidden = true; clearTimeout(pollTimer); }
  $("#r-audio").addEventListener("click", () => { if (sheet.hidden) openAudioSheet(); else closeSheets(); });
  $("#r-audio-close").addEventListener("click", closeSheets);
  $("#r-cloud-voice").addEventListener("change", (e) => { Net.change(id, "cloudVoice", e.target.value); openAudioSheet(); });

  async function openAudioSheet() {
    sheet.hidden = false;
    const msg = $("#r-audio-msg");
    const note = (text) => { msg.textContent = text; msg.hidden = !text; };
    note("");
    const savedHere = SavedAudio.forBook(id);
    if (!SavedAudio.available) note("Saving audio needs the app's secure (https) address. Apple voices still work.");
    let est = null;
    try {
      // Chapters are made at up to 2× (the speech service's limit); faster listening plays them faster.
      const voice = SyncModel.value(Net.state(id), "cloudVoice", "");
      est = await Net.apiJson(`api/audio/${id}/estimate?speed=${Math.min(2, rate())}${voice ? `&voice=${encodeURIComponent(voice)}` : ""}`);
    } catch (error) {
      if (Net.unreachable(error)) note("You're offline. Saved chapters are below; new ones can be made when you're back online.");
      else note(error.message);
    }
    if (est) {
      if (!est.enabled) note("Cloud audio isn't set up on the server yet (it needs an OpenRouter key). Apple voices still work.");
      else if (est.perMillion === null) note("The voice's price couldn't be checked, so audio can't be made right now.");
      $("#r-cloud-voice").replaceChildren(...est.voices.map((v) => { const o = document.createElement("option"); o.value = v; o.textContent = AudioExportModel.orVoiceLabel(v); return o; }));
      $("#r-cloud-voice").value = est.voice;
      $("#r-spend").textContent = `Spent today: $${est.spentToday.toFixed(2)} of $${est.dailyCap.toFixed(2)}`;
    } else $("#r-spend").textContent = "";
    $("#r-cloud-voice").closest(".row").hidden = !est;
    const chapters = est ? est.chapters : savedHere.map((e) => ({ number: e.chapter, title: e.title, start: e.start, end: e.end, key: e.key }));
    $("#r-chapters").replaceChildren(...chapters.map((c) => chapterRow(c, est)));
    if (est && est.chapters.some((c) => c.working)) { clearTimeout(pollTimer); pollTimer = setTimeout(() => { if (!sheet.hidden) openAudioSheet(); }, 2500); }
  }

  function chapterRow(c, est) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.className = "ch-name";
    name.textContent = c.title;
    const info = document.createElement("small");
    const saved = SavedAudio.forBook(id).find((e) => e.chapter === c.number && (!est || e.key === c.key)) || SavedAudio.forBook(id).find((e) => e.chapter === c.number);
    const actions = document.createElement("span");
    actions.className = "ch-actions";
    const button = (label, fn, accent) => { const b = document.createElement("button"); b.type = "button"; b.className = `pill-btn${accent ? " accent" : ""}`; b.textContent = label; b.addEventListener("click", fn); actions.append(b); return b; };
    if (saved) {
      info.textContent = `Saved on ${Device.here} · ${formatBytes(saved.bytes)}`;
      button("Play", () => { closeSheets(); setFollowing(true); stopAll(); playAudio(saved, saved.start, 0); });
      button("Remove", async () => { await SavedAudio.remove(saved); openAudioSheet(); });
    } else if (est) {
      const desc = AudioExportModel.describeEstimate({ cost: c.cost, seconds: c.seconds, bytes: c.bytes });
      if (c.working) info.textContent = `Making audio… ${c.done} of ${c.total} parts`;
      else if (c.ready) { info.textContent = `Ready on the server · ${desc}`; button("Download", () => saveChapter(c, est, li)); }
      else { info.textContent = c.failed ? `Couldn't make it: ${c.failed}` : desc; if (est.enabled && SavedAudio.available) button("Download for offline", () => makeChapter(c, est, li), true); }
    }
    li.append(name, info, actions);
    return li;
  }

  async function makeChapter(c, est) {
    const cost = c.cost === null ? "an unknown amount" : `about $${c.cost.toFixed(2)}`;
    const ok = await confirmBox(`Make audio for “${c.title}”? It costs ${cost} (${AudioExportModel.describeEstimate({ cost: null, seconds: c.seconds, bytes: c.bytes })}). Spent today: $${est.spentToday.toFixed(2)} of $${est.dailyCap.toFixed(2)}.`, "Make audio");
    if (!ok) return;
    try {
      const r = await Net.apiJson(`api/audio/${id}/chapter`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chapter: c.number, voice: est.voice, speed: est.speed }) });
      if (r.status === "ready") await saveChapter({ ...c, key: r.key }, est);
      else if (r.status === "working") { toast(`Making the audio. It's saved on ${Device.here} when ready; you can keep reading.`); wanted.set(r.key, { book: id, chapter: { ...c, key: r.key }, est }); pollWanted(); }
      else toast(r.message || "Couldn't make the audio.");
    } catch (error) { toast(error.data && error.data.message ? error.data.message : error.message); }
    openAudioSheet();
  }
  async function saveChapter(c, est, bookId = id) {
    toast(`Saving on ${Device.here}…`);
    try {
      await SavedAudio.download(bookId, c, { voice: est.voice, speed: est.speed });
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      toast(`Saved: ${c.title}`);
    } catch (error) { toast(error.message); }
    if (bookId === id && !sheet.hidden) openAudioSheet();
  }

  // ── Opening and closing a book ──
  async function open(bookId, metaIn, exit) {
    onExit = exit || onExit;
    close();
    id = bookId;
    meta = metaIn;
    book = await Net.local(bookId);
    view.hidden = false;
    document.body.classList.add("reading");
    if (!book) { message(`This book isn't on ${Device.here} yet. Connect to the internet to download it.`); return; }
    message("");
    article = book.kind === "web";
    if (article) meta = { ...meta, title: book.title || meta.title, author: book.byline || "" };
    document.title = meta.title;
    paragraphs = book.paragraphs;
    lengths = paragraphs.map((p) => p.length);
    toc = article ? ArticleModel.contents(paragraphs, book.levels) : book.toc || [];
    skips = book.skips || [];
    weights = ListenModel.weightsOf({ lengths, skips });
    levels = new Map(book.levels || []);
    linksBy.clear(); notesBy.clear(); figuresBefore.clear();
    for (const l of book.links || []) { if (!linksBy.has(l[0])) linksBy.set(l[0], []); linksBy.get(l[0]).push(l); }
    for (const n of book.notes || []) { if (!notesBy.has(n[0])) notesBy.set(n[0], []); notesBy.get(n[0]).push(n); }
    for (const f of book.figures || []) { if (!figuresBefore.has(f.before)) figuresBefore.set(f.before, []); figuresBefore.get(f.before).push(f); }
    const blobs = await BookStore.images(bookId).catch(() => ({}));
    images = Object.fromEntries(Object.entries(blobs || {}).map(([path, blob]) => [path, URL.createObjectURL(blob)]));
    textEl.lang = book.lang || "";
    $("#r-book").textContent = meta.title;
    Narrator.load(book);
    CloudNarrator.load(book);
    CloudNarrator.refresh().catch(() => {});
    applyFont();
    renderToc();
    // An article: no chapter audio to make (that's for books), and contents only from its headings.
    $("#r-audio").hidden = article;
    $("#r-tab-toc").hidden = !toc.length;
    setTab(toc.length ? "toc" : "marks");
    // The newest place from any device, if the server answers quickly.
    await Promise.race([Net.flush(), new Promise((r) => setTimeout(r, 1500))]);
    const p = SyncModel.value(Net.state(id), "progress", null);
    const saved = Net.state(id).progress;
    lastSavedAt = saved ? saved.updatedAt : 0;
    await document.fonts.ready.catch(() => {});
    segments = computeSegments();
    seg = null; geo = null;
    const at = p ? Math.max(0, Math.min(p.index, paragraphs.length - 1)) : 0;
    const c = p ? p.charIndex || 0 : 0;
    ensure(at);
    showAt(at, c, false);
    renderBar();
    if (at > 0 || c > 0) setTimeout(() => { if (!mode && id === bookId) showLeftOff(at, c); }, 300);
    sessionMeta();
  }

  function close() {
    if (id) { clearTimeout(progressTimer); }
    stopAll();
    setSleep(0);
    clearLeftOff();
    hidePopups();
    setDrawer(false);
    closeSheets();
    clearPaint();
    clearHighlights();
    hideHlBar(); hideHlPop(); closeNote();
    for (const url of Object.values(images)) URL.revokeObjectURL(url);
    images = {};
    $("#r-moved").hidden = true;
    $("#r-return").hidden = true;
    $("#r-back").hidden = true;
    textEl.replaceChildren();
    chipAnchors.clear();
    id = null; book = null; article = false; seg = null; geo = null; current = { index: -1, charIndex: 0 }; following = true;
    view.hidden = true;
    document.body.classList.remove("reading");
  }
  // Leaving the app or locking the screen: save the place now.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && id && !view.hidden && paragraphs.length) {
      const at = mode ? current : topOfSpread();
      if (at.index >= 0) saveProgress(at.index, ListenModel.resumeOffset(paragraphs[at.index] || "", at.charIndex), true);
      Net.flush();
    }
  });

  // Test hooks: what's on the page now (used by the end-to-end test; harmless otherwise).
  const debug = () => ({ id, spread: geo && geo.spread, spreads: geo && geo.spreads, cols: geo && geo.cols, seg, top: seg ? topOfSpread() : null, visible: seg ? visibleRange() : null,
    mode, current, following, chapter: $("#r-chapter").textContent, marks: marks().length, highlights: id ? hls().length : 0, article, voice: mode === "speech" ? (narrator === CloudNarrator ? "cloud" : "apple") : null });

  return { open, close, debug, get id() { return id; } };
})();

// Small shared UI bits.
function toast(text) {
  const el = document.getElementById("toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 2600);
}
function confirmBox(text, yes = "OK") {
  const box = document.getElementById("confirm");
  document.getElementById("confirm-text").textContent = text;
  document.getElementById("confirm-yes").textContent = yes;
  box.hidden = false;
  return new Promise((resolve) => {
    const done = (v) => { box.hidden = true; resolve(v); };
    document.getElementById("confirm-yes").onclick = () => done(true);
    document.getElementById("confirm-no").onclick = () => done(false);
  });
}
