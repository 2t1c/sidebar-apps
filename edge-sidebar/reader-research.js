// Research mode in the Reader (loaded after reader.js; uses window.ReaderHost). In every Reader:
//   • the selection popover gets "Ask", "Add to project" and "Add to canvas";
//   • Q opens the question box with the selection as {a}; I adds the selection to a canvas
//     (the research view's project canvas when this is one of its panes, else this book's own canvas);
//   • two kinds of marks, drawn with the Custom Highlight API: "look here" passages ranked 1..N (with
//     small number badges) and the places a keyword or search occurs, each with next / previous;
//   • a scope (a project source's chosen chapters): the text outside it is dimmed, and searching and
//     keyword places stay inside it, until you show the whole book.
// As a pane of the research view (reader.html?item=ID&pane=N) it also answers the view's calls
// (window.ReaderResearch) and tells it when it's focused or something is selected.
// Finding only: these marks point at passages; nothing is written about them.
// `var`, so the research view finds it as window.ReaderResearch.
var ReaderResearch = (() => {
  const host = window.ReaderHost;
  const params = new URLSearchParams(location.search);
  const paneId = params.get("pane");
  const inPane = paneId !== null;
  const parentHost = () => { try { return inPane && window.parent !== window ? window.parent.SyntopiconHost || null : null; } catch { return null; } };
  const HL = typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function";
  const $ = (s) => document.querySelector(s);
  if (inPane) document.body.classList.add("pane");

  let look = [], lookAt = -1;   // [{ index, marks: [[s, e]], rank, start, end (the passage's paragraphs), extra: [[i, s, e]] }]
  let occ = [], occAt = -1, occTerm = "";
  let scope = null, scopeWhole = false; // [[start, end)] paragraphs; scopeWhole: the whole book shown anyway

  // ── Drawing ──
  function paint() {
    if (!HL || !host) return;
    const rangesOf = host.rangesOf;
    const lookSet = new Highlight(), termSet = new Highlight(), current = new Highlight();
    look.forEach((p, k) => {
      // A passage can be the hit with its neighbours (start..end); their words are marked too.
      const a = Math.min(p.index, p.start ?? p.index), b = Math.max(p.index, p.end ?? p.index);
      const len = (host.paragraphs[b] || "").length;
      for (const r of rangesOf(a, 0, b, len)) (k === lookAt ? current : lookSet).add(r);
      for (const [s, e] of p.marks || []) for (const r of rangesOf(p.index, s, p.index, e)) termSet.add(r);
      for (const [i, s, e] of p.extra || []) for (const r of rangesOf(i, s, i, e)) termSet.add(r);
    });
    CSS.highlights.set("syn-look", host.withPriority(lookSet, 0));
    CSS.highlights.set("syn-look-current", host.withPriority(current, 0));
    CSS.highlights.set("syn-term", host.withPriority(termSet, 1));
    const occSet = new Highlight(), occCur = new Highlight();
    occ.forEach((o, k) => { for (const r of rangesOf(o.index, o.start, o.index, o.end)) (k === occAt ? occCur : occSet).add(r); });
    CSS.highlights.set("syn-occ", host.withPriority(occSet, 1));
    CSS.highlights.set("syn-occ-current", host.withPriority(occCur, 2));
    badges();
  }
  // Rank badges at the start of each "look here" paragraph (text view; marked data-x so character
  // offsets skip them).
  function badges() {
    for (const b of document.querySelectorAll("#reader-text .syn-badge")) b.remove();
    look.forEach((p, k) => {
      const node = document.querySelector(`#reader-text [data-i="${p.index}"]`);
      if (!node) return;
      const b = document.createElement("span");
      b.className = `syn-badge${k === lookAt ? " current" : ""}`;
      b.dataset.x = "";
      b.dataset.rank = String(p.rank);
      const inner = document.createElement("span");
      inner.textContent = String(p.rank);
      b.append(inner);
      b.title = `Look here: ${p.rank} of ${look.length}`;
      node.prepend(b);
    });
  }
  if (host) host.onRender(() => { paint(); dim(); });

  // ── Scope ──
  const scoped = () => !!scope && !scopeWhole;
  function dim() {
    for (const n of document.querySelectorAll("#reader-text [data-i]")) n.classList.toggle("syn-out", scoped() && !SearchIndex.inRanges(scope, Number(n.dataset.i)));
  }
  // ranges: the scope (null: the whole book); go: show its start.
  function setScope(ranges, { go = false } = {}) {
    scope = SearchIndex.cleanRanges(ranges);
    scopeWhole = false;
    dim();
    if (go && scope && host) host.show(scope[0][0], 0);
    return !!scope;
  }
  const showWhole = (on) => { scopeWhole = !!on; dim(); return scopeWhole; };

  // ── Look here ──
  function setLook(list) {
    look = (list || []).map((p, k) => ({ index: p.index, marks: p.marks || [], rank: p.rank || k + 1, start: Number.isFinite(p.start) ? p.start : p.index, end: Number.isFinite(p.end) ? p.end : p.index, extra: Array.isArray(p.extra) ? p.extra : [] }));
    lookAt = -1;
    paint();
    return look.length;
  }
  function lookGo(k) {
    if (!look.length) return null;
    lookAt = ((k % look.length) + look.length) % look.length;
    const p = look[lookAt];
    host.show(p.index, p.marks && p.marks[0] ? p.marks[0][0] : 0);
    paint();
    return { at: lookAt, total: look.length, index: p.index, rank: p.rank };
  }
  const lookNext = () => lookGo(lookAt + 1);
  const lookPrev = () => lookGo(lookAt < 0 ? look.length - 1 : lookAt - 1);

  // ── Occurrences (a keyword, a term, or this pane's own search) ──
  function setOccurrences(list, term = "") {
    occ = (list || []).slice(0, 5000);
    occAt = -1;
    occTerm = term;
    paint();
    return occ.length;
  }
  function occGo(k) {
    if (!occ.length) return null;
    occAt = ((k % occ.length) + occ.length) % occ.length;
    const o = occ[occAt];
    host.show(o.index, o.start);
    paint();
    return { at: occAt, total: occ.length, index: o.index };
  }
  const occNext = () => occGo(occAt + 1);
  const occPrev = () => occGo(occAt < 0 ? occ.length - 1 : occAt - 1);
  // A plain search in this text: every place the words occur (as typed, case and accents ignored).
  function find(text) {
    const q = SearchIndex.fold(text).trim();
    if (q.length < 2) return setOccurrences([], "");
    const out = [];
    host.paragraphs.forEach((p, index) => {
      if (scoped() && !SearchIndex.inRanges(scope, index)) return;
      const f = SearchIndex.fold(p);
      for (let at = f.indexOf(q); at >= 0 && out.length < 5000; at = f.indexOf(q, at + q.length)) out.push({ index, start: at, end: at + q.length });
    });
    return setOccurrences(out, text);
  }
  // A keyword's places (word forms count: "practice" finds "practising").
  const keyword = (term) => setOccurrences(SearchIndex.occurrences(host.paragraphs, term, 2000, scoped() ? scope : null), term);
  const clear = () => { setLook([]); setOccurrences([]); };

  // ── The selection ──
  // The selection (or the popover's highlight) as a passage ref: { itemId, index, start, endIndex, end, text }.
  function selected() {
    const spot = host.popSpot() || selectionSpot();
    if (!spot) return null;
    const P = host.paragraphs;
    const text = spot.endIndex > spot.index
      ? [P[spot.index].slice(spot.start), ...P.slice(spot.index + 1, spot.endIndex), P[spot.endIndex].slice(0, spot.end)].join(" ")
      : (P[spot.index] || "").slice(spot.start, spot.end);
    return { itemId: host.itemId, index: spot.index, start: spot.start, endIndex: spot.endIndex, end: spot.end, text: text.trim() };
  }
  // The selection in the laid-out text, when the popover isn't showing it.
  function selectionSpot() {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    const para = (n) => (n.nodeType === 3 ? n.parentElement : n).closest && (n.nodeType === 3 ? n.parentElement : n).closest("#reader-text [data-i]");
    const a = para(r.startContainer), b = para(r.endContainer);
    if (!a || !b) return null;
    const offset = (el, node, off) => {
      let n = 0;
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (t) => (t.parentElement.closest("[data-x]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
      for (let t; (t = w.nextNode());) { if (t === node) return n + off; n += t.length; }
      return n;
    };
    const index = Number(a.dataset.i), endIndex = Number(b.dataset.i);
    const start = r.startContainer.nodeType === 3 ? offset(a, r.startContainer, r.startOffset) : 0;
    const end = r.endContainer.nodeType === 3 ? offset(b, r.endContainer, r.endOffset) : (host.paragraphs[endIndex] || "").length;
    return endIndex > index || end > start ? { index, start, endIndex, end } : null;
  }
  const info = () => { const it = host.item || {}; return { id: host.itemId, title: it.title || "", author: it.author || "", kind: it.source === "file" ? "book" : "article" }; };
  const contextOf = (r) => (r ? { itemId: r.itemId, index: r.index, charIndex: r.start, text: r.text } : null);
  const heading = (index) => { const s = ListenModel.sectionAt((host.item && host.item.toc) || [], index); return s ? s.title : ""; };

  // ── Ask, Add to project, Add to canvas ──
  function ask(prefillFromSelection = true) {
    const r = selected();
    const prefill = prefillFromSelection && r && r.text.length <= 80 ? r.text : "";
    host.hidePopups();
    QuestionBox.open({ prefill, context: contextOf(r), project: parentHost() ? parentHost().projectId() : undefined, onAdded: () => { const p = parentHost(); if (p) p.reload(); } });
  }
  function tag() {
    const r = selected();
    if (!r || !r.text) { host.showToast("Select a passage first"); return; }
    host.hidePopups();
    QuestionBox.tag({ ref: r, source: info(), project: parentHost() ? parentHost().projectId() : undefined, onDone: () => { const p = parentHost(); if (p) p.reload(); } });
  }
  // A card for the canvas from a ref: a few words are a keyword, more a passage.
  function cardFor(r) {
    const short = r.text.split(/\s+/).length <= 4 && r.text.length <= 60;
    return short ? { kind: "keyword", label: r.text } : { kind: "passage", label: r.text, ref: r };
  }
  // To the research view's canvas (as a pane), else to this book's canvas (its current scope).
  async function toCanvas(spec) {
    const p = parentHost();
    if (p && p.addToCanvas) { p.addToCanvas(spec); host.showToast("Added to the canvas"); return; }
    const meta = info();
    let added = null;
    await ProjectsStore.mutateInspection(host.itemId, (rec) => {
      const board = CanvasModel.normalize(InspectModel.canvasOf(rec));
      const bottom = board.items.filter((i) => i.kind !== "frame").reduce((m, i) => Math.max(m, i.y + i.h), 0);
      const r = CanvasModel.addItem(board, { ...spec, x: 40 + (board.items.length % 4) * 220, y: board.items.length ? bottom + 30 : 40 });
      added = r.item;
      return r.existing || !r.item ? null : InspectModel.setCanvas(rec, r.canvas);
    }, { title: meta.title, author: meta.author });
    host.showToast(added ? "Added to this book's canvas" : "Couldn't add it");
  }
  function addSelectionToCanvas() {
    const r = selected();
    if (!r || !r.text) { host.showToast("Select a passage or a word first"); return; }
    host.hidePopups();
    getSelection().removeAllRanges();
    toCanvas(cardFor(r));
  }

  // The popover's research row, under its tools: Ask, Add to project, Add to canvas.
  const pop = $("#reader-hl-pop");
  const tools = pop && pop.querySelector(".reader-hl-tools");
  if (tools) {
    const make = (label, title, fn, id) => { const b = document.createElement("button"); b.type = "button"; b.className = "reader-hl-act"; b.id = id; b.textContent = label; b.title = title; b.addEventListener("click", fn); return b; };
    const row = document.createElement("div");
    row.className = "reader-hl-research";
    row.append(make("Ask", "Add a question about this (Q)", () => ask(true), "reader-ask"), make("Add to project", "Tag this passage in a research project", tag, "reader-tag"), make("Add to canvas", "Put this on a canvas (I)", addSelectionToCanvas, "reader-to-canvas"));
    tools.after(row);
  }

  // Q and I (not while typing, composing or with a modifier).
  addEventListener("keydown", (e) => {
    const t = e.target;
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable || QuestionBox.isOpen()) return;
    if (e.key === "q" || e.key === "Q") { e.preventDefault(); e.stopPropagation(); ask(true); return; }
    if (e.key === "i" || e.key === "I") { if (!selected()) return; e.preventDefault(); e.stopPropagation(); addSelectionToCanvas(); return; }
    if (inPane && (e.key === "]" || e.key === "[")) { e.preventDefault(); const r = e.key === "]" ? lookNext() : lookPrev(); const p = parentHost(); if (p && r) p.paneEvent(paneId, { type: "look", ...r }); }
  }, true);

  // ── As a pane: focus and selection go to the research view ──
  if (inPane) {
    addEventListener("focus", () => { const p = parentHost(); if (p) p.paneEvent(paneId, { type: "focus" }); });
    addEventListener("pointerdown", () => { const p = parentHost(); if (p) p.paneEvent(paneId, { type: "focus" }); }, true);
    document.addEventListener("selectionchange", () => { const p = parentHost(); if (p) p.paneEvent(paneId, { type: "selection" }); });
    if (host && host.ready) host.ready.then(() => { const p = parentHost(); if (p) p.paneEvent(paneId, { type: "ready", info: info() }); });
  }
  const setFocused = (on) => document.body.classList.toggle("pane-focus", !!on);

  // ── One row per pane: the research view's pane header (paneHead) takes over this Reader's top
  // line: it shows the contents button and the chapter, and lists the other controls in its ⋯ menu.
  const headOutside = inPane && !!(parentHost() || {}).paneHead;
  if (headOutside) document.body.classList.add("pane-head");
  const tocToggle = $("#reader-toc-toggle");
  function headState() {
    return { chapter: ($("#reader-chapter") || {}).textContent || "", contents: !!tocToggle && !tocToggle.hidden, open: !!tocToggle && tocToggle.getAttribute("aria-expanded") === "true" };
  }
  // The top line's other controls that show now (the pane hides some of them), for the ⋯ menu.
  const headControls = () => [...document.querySelectorAll(".reader-top button, .reader-top a")]
    .filter((b) => b !== tocToggle && !b.closest("[hidden]") && getComputedStyle(b).display !== "none");
  function headTools() {
    return headControls().map((b) => {
      const count = b.querySelector("span[id$='-count']");
      return { label: b.getAttribute("aria-label") || b.title || b.textContent.trim(), count: count ? count.textContent : "",
        on: b.getAttribute("aria-pressed") === "true" || b.getAttribute("aria-expanded") === "true" };
    });
  }
  const headClick = (k) => { const b = headControls()[k]; if (b) b.click(); return !!b; };
  const toggleContents = () => { if (tocToggle && !tocToggle.hidden) tocToggle.click(); return headState(); };
  if (headOutside) {
    const send = () => { const p = parentHost(); if (p) p.paneEvent(paneId, { type: "head", ...headState() }); };
    const watch = new MutationObserver(send);
    if ($("#reader-chapter")) watch.observe($("#reader-chapter"), { childList: true, characterData: true, subtree: true });
    if (tocToggle) watch.observe(tocToggle, { attributes: true, attributeFilter: ["hidden", "aria-expanded"] });
    if (host && host.ready) host.ready.then(send);
  }

  // ── Listening in a pane ──
  // ▶: play/pause this source when it's the one being read, else start at the current "look here"
  // passage, or at the first paragraph on screen.
  function play() {
    if (host.listening()) { host.togglePlay(); return "toggled"; }
    const p = lookAt >= 0 ? look[lookAt] : null;
    host.playFrom(p ? p.index : Math.max(0, host.visibleIndex()), 0);
    return "started";
  }
  const playFrom = (index) => host.playFrom(index, 0);

  // ── A pane's text size (smaller than the Reader's, to skim several side by side), kept per source ──
  const TEXT_KEY = `syn-pane-text:${host ? host.itemId : ""}`;
  function textSize(px) {
    let v = px;
    if (v === undefined) { try { v = Number(localStorage.getItem(TEXT_KEY)) || 15; } catch { v = 15; } }
    v = Math.max(11, Math.min(26, Math.round(v)));
    document.documentElement.style.setProperty("--pane-text", `${v}px`);
    if (px !== undefined) { try { localStorage.setItem(TEXT_KEY, String(v)); } catch {} dispatchEvent(new Event("resize")); }
    return v;
  }
  if (inPane) textSize();

  return { inPane, paneId, setLook, lookGo, lookNext, lookPrev, setOccurrences, occGo, occNext, occPrev, find, keyword, clear, selected, info, ask, tag, toCanvas, addSelectionToCanvas,
    setScope, showWhole, setFocused, heading, jump: (index, charIndex = 0) => host.show(index, charIndex),
    play, playFrom, textSize, headState, headTools, headClick, toggleContents, at: () => host.visibleIndex(), listening: () => host.listening(),
    state: () => ({ look: look.length, lookAt, occ: occ.length, occAt, occTerm, scope: scope ? scope.map((r) => r.slice()) : null, whole: scopeWhole }) };
})();
