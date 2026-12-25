// The canvas board (CanvasModel) as a page component: a project's canvas in the research view, and a
// book's own canvas. Hand-written SVG; items are small cards (keywords, terms, questions, passages,
// titles, pictures, notes) and frames; arrows go from where you start dragging to where you let go.
// Toolbar: Select (V), Note, Arrow, Frame; Undo/Redo, Fit, Suggest connections. A selected arrow
// gets a small popover: type, label, heads (→ ↔ —), flip, curved, delete.
// Keys: Delete, ⌘Z / ⇧⌘Z, ⌘C / ⌘V, Space-drag to pan (wheel pans, ⌘/Ctrl-wheel zooms).
// Drag-and-drop from lists: data "application/x-canvas-item" = JSON item spec (CanvasModel.addItem).
// CanvasView.create(host, opts) → view; opts: { load() → canvas, save(canvas), sources: () => [{ id, title, author }],
//   openRef(ref), suggest(a, b) → Promise<[suggestion]> (CanvasModel.suggest), title }.
// `var`, so pages find it as window.CanvasView.
var CanvasView = (() => {
  const CM = CanvasModel;
  const NS = "http://www.w3.org/2000/svg";
  const CLIP_KEY = "syntopicon-canvas-clip";
  const svg = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const btn = (label, title, cls = "cv-btn") => { const b = el("button", cls, label); b.type = "button"; if (title) { b.title = title; b.setAttribute("aria-label", title); } return b; };
  const typing = (t) => t && (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable);

  function create(host, opts = {}) {
    let c = CM.normalize(null);
    let tool = "select";
    let sel = { items: new Set(), arrow: null };
    let drag = null, spaceDown = false, saveTimer = null, suggestions = [];
    const hist = CM.history();

    // ── Markup ──
    const root = el("div", "cv");
    root.tabIndex = 0;
    const bar = el("div", "cv-bar");
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Canvas tools");
    const tools = { select: btn("Select", "Select and move (V)"), note: btn("Note", "Add a note: click on the board"), arrow: btn("Arrow", "Draw an arrow: drag from a card or anywhere"), frame: btn("Frame", "Add a frame: drag a rectangle") };
    for (const [k, b] of Object.entries(tools)) { b.dataset.tool = k; b.addEventListener("click", () => setTool(k)); }
    const undoB = btn("Undo", "Undo (⌘Z)"), redoB = btn("Redo", "Redo (⇧⌘Z)"), fitB = btn("Fit", "Show everything"), suggestB = btn("Suggest connections", "Find passages where the selected terms occur together with a cue for a relation");
    const sep = () => el("span", "cv-sep");
    // For the selected cards: flag (F), emphasis (B: normal, bold, bold and larger), isolated.
    const selBar = el("span", "cv-selbar");
    selBar.hidden = true;
    const flagB = btn("⚑", "Flag (F)"), emphB = btn("B", "Emphasis: normal, bold, bold and larger (B)", "cv-btn cv-emph"), isoB = btn("Isolated", "Doesn't connect yet: goes to the Isolated tray");
    selBar.append(flagB, emphB, isoB);
    bar.append(...Object.values(tools), sep(), undoB, redoB, fitB, sep(), suggestB, selBar);
    const stage = svg("svg", { class: "cv-svg" });
    const world = svg("g", { class: "cv-world" });
    // Arrowheads sit above the cards (gHeads) so a head touching a card's border is never hidden by it;
    // they let the pointer through (to the card, or the line's hit area), except the selected arrow's
    // end handles, which are drawn there too so an end on a card's border can always be grabbed.
    const gFrames = svg("g"), gArrows = svg("g"), gItems = svg("g"), gHeads = svg("g", { class: "cv-heads-layer" }), gOver = svg("g");
    world.append(gFrames, gArrows, gItems, gHeads, gOver);
    stage.append(world);
    const empty = el("p", "cv-empty", "Drag keywords, terms, questions or passages here, or double-click for a note. Draw arrows to show how ideas connect.");
    const pop = el("div", "cv-pop");
    pop.hidden = true;
    const sugBox = el("div", "cv-suggest");
    sugBox.hidden = true;
    const tray = el("div", "cv-tray");
    tray.hidden = true;
    const wrap = el("div", "cv-stage");
    wrap.append(stage, empty, pop, sugBox, tray);
    // Measures cards' text in their own font (kind and emphasis), so each card fits its text.
    const probe = el("div", "cv-probe");
    probe.setAttribute("aria-hidden", "true");
    root.append(bar, wrap, probe);
    host.replaceChildren(root);

    // ── Arrow popover ──
    const typeSel = el("select", "cv-type");
    typeSel.setAttribute("aria-label", "Relation");
    const none = el("option", "", "No type");
    none.value = "";
    typeSel.append(none, ...CM.TYPE_KEYS.map((k) => { const o = el("option", "", CM.TYPES[k].name); o.value = k; return o; }));
    const labelIn = el("input", "cv-label");
    labelIn.placeholder = "Label";
    labelIn.setAttribute("aria-label", "Label");
    const heads = el("div", "cv-heads");
    heads.setAttribute("role", "group");
    heads.setAttribute("aria-label", "Arrowheads");
    const headBtns = { end: btn("→", "One way"), both: btn("↔", "Both ways"), none: btn("—", "No arrowhead") };
    for (const [k, b] of Object.entries(headBtns)) { b.dataset.heads = k; b.addEventListener("click", () => editArrow({ heads: k })); heads.append(b); }
    const flipB = btn("Flip", "Flip direction"), curveB = btn("Curved", "Straight or curved"), delB = btn("Delete", "Delete arrow", "cv-btn danger");
    pop.append(typeSel, labelIn, heads, flipB, curveB, delB);
    typeSel.addEventListener("change", () => editArrow({ type: typeSel.value || null }));
    labelIn.addEventListener("change", () => editArrow({ label: labelIn.value }));
    labelIn.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); labelIn.blur(); } });
    flipB.addEventListener("click", () => editArrow({ flip: true }));
    curveB.addEventListener("click", () => { const a = arrowOf(sel.arrow); if (a) editArrow({ curved: !a.curved }); });
    delB.addEventListener("click", () => { if (sel.arrow) change(CM.remove(c, [], [sel.arrow])); sel.arrow = null; render(); });

    flagB.addEventListener("click", () => toggleFlag("flag"));
    emphB.addEventListener("click", cycleEmphasis);
    isoB.addEventListener("click", () => toggleFlag("isolated"));
    function toggleFlag(flag) { if (sel.items.size) change(CM.toggleFlag(c, [...sel.items], flag)); }
    function cycleEmphasis() { if (sel.items.size) change(CM.cycleEmphasis(c, [...sel.items])); }

    // ── State ──
    const arrowOf = (id) => c.arrows.find((a) => a.id === id) || null;
    function change(next, { record = true } = {}) {
      if (!next || next === c) return;
      if (record) hist.push(c);
      c = next;
      render();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { if (opts.save) opts.save(c); }, 350);
    }
    function editArrow(patch) { if (sel.arrow) change(CM.editArrow(c, sel.arrow, patch)); }
    function setTool(t) {
      tool = t;
      for (const [k, b] of Object.entries(tools)) b.setAttribute("aria-pressed", String(k === t));
      root.dataset.tool = t;
    }
    setTool("select");

    // ── Coordinates ──
    const toWorld = (ev) => { const r = stage.getBoundingClientRect(); return { x: (ev.clientX - r.left - c.view.x) / c.view.zoom, y: (ev.clientY - r.top - c.view.y) / c.view.zoom }; };
    function setView(v) { c = { ...c, view: { x: Math.round(v.x), y: Math.round(v.y), zoom: Math.max(0.25, Math.min(2.5, v.zoom)) } }; world.setAttribute("transform", `translate(${c.view.x} ${c.view.y}) scale(${c.view.zoom})`); placePop(); clearTimeout(saveTimer); saveTimer = setTimeout(() => opts.save && opts.save(c), 600); }

    // ── Drawing ──
    const sourcesNow = () => (opts.sources ? opts.sources() : []);
    const fonts = new Map();
    const ctx2d = document.createElement("canvas").getContext("2d");
    if (document.fonts) document.fonts.ready.then(() => { fonts.clear(); render(); });
    function fontOf(i) {
      const key = `${i.kind}:${i.emphasis || 0}`;
      if (!fonts.has(key)) {
        probe.className = `cv-probe k-${i.kind} emph-${i.emphasis || 0}`;
        probe.replaceChildren(el("div", "cv-text"));
        probe.firstChild.append(el("span", "cv-label-text", "x"), el("span", "cv-chip", "x"));
        const cs = getComputedStyle(probe.querySelector(".cv-label-text"));
        fonts.set(key, { font: `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`, line: parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3, chip: probe.querySelector(".cv-chip").getBoundingClientRect().height || 16 });
        probe.replaceChildren();
      }
      return fonts.get(key);
    }
    const chipOf = (i) => { const src = i.ref ? sourcesNow().find((s) => s.id === i.ref.itemId) : null; return src && (i.kind === "passage" || i.kind === "figure" || i.kind === "title") ? src.author || src.title : ""; };
    // A card's metrics for CanvasModel.fitCard: its font, line height, chip row, picture, open button.
    function metricsOf(i, extra = {}) {
      const f = fontOf(i);
      return { measure: (t) => { ctx2d.font = f.font; return ctx2d.measureText(t).width; }, line: f.line, chip: chipOf(i) ? f.chip : 0, thumb: i.kind === "figure" && i.thumb ? 90 : 0, open: i.ref && opts.openRef ? 22 : 0, ...extra };
    }
    function factsLine(f) {
      const x = CM.frameFacts(c, f, sourcesNow());
      const types = Object.entries(x.byType).map(([t, n]) => `${t === "none" ? "untyped" : CM.TYPES[t].label} ${n}`).join(", ");
      return `${x.items} ${x.items === 1 ? "card" : "cards"} · ${x.arrows} ${x.arrows === 1 ? "arrow" : "arrows"}${types ? ` (${types})` : ""} · ${x.passages} ${x.passages === 1 ? "passage" : "passages"} from ${x.sources} ${x.sources === 1 ? "source" : "sources"}, ${x.authors} ${x.authors === 1 ? "author" : "authors"}`;
    }
    function card(i) {
      const g = svg("g", { class: `cv-item k-${i.kind}${sel.items.has(i.id) ? " selected" : ""}${i.isolated ? " isolated" : ""}${i.flag ? " flagged" : ""} emph-${i.emphasis || 0}`, "data-id": i.id, transform: `translate(${i.x} ${i.y})` });
      g.append(svg("rect", { class: "cv-card", width: i.w, height: i.h, rx: i.kind === "keyword" || i.kind === "term" ? 22 : 8 }));
      const fo = svg("foreignObject", { width: i.w, height: i.h });
      const body = el("div", "cv-text");
      if (i.kind === "figure" && i.thumb) { const img = el("img", "cv-thumb"); img.src = i.thumb; img.alt = ""; body.append(img); }
      // The text as laid out by fitCard (wrapped lines; a long one cut with "…", in full on hover).
      const fit = CM.fitCard(i, metricsOf(i));
      body.append(el("span", "cv-label-text", fit.lines.join("\n")));
      const chip = chipOf(i);
      if (chip) body.append(el("span", "cv-chip", chip));
      fo.append(body);
      g.append(fo);
      if (fit.clipped) { const t = svg("title"); t.textContent = i.label; g.append(t); }
      if (i.flag) { const t = svg("text", { class: "cv-flag", x: -4, y: 4 }); t.textContent = "⚑"; g.append(t); }
      if (i.ref && opts.openRef) {
        const open = svg("g", { class: "cv-open", "data-open": i.id, transform: `translate(${i.w - 22} 4)` });
        open.append(svg("rect", { width: 18, height: 18, rx: 4 }), svg("path", { d: "M6 12 12 6M8 6h4v4", fill: "none" }));
        const t = svg("title"); t.textContent = "Show it in its book"; open.append(t);
        g.append(open);
      }
      // The handle to draw an arrow from (on hover and when selected).
      g.append(svg("circle", { class: "cv-handle", "data-handle": i.id, cx: i.w + 8, cy: i.h / 2, r: 6 }));
      return g;
    }
    function frameEl(f) {
      const g = svg("g", { class: `cv-frame${sel.items.has(f.id) ? " selected" : ""}`, "data-id": f.id, transform: `translate(${f.x} ${f.y})` });
      g.append(svg("rect", { class: "cv-frame-box", width: f.w, height: f.h, rx: 10 }));
      const name = svg("text", { class: `cv-frame-name emph-${f.emphasis || 0}`, x: 12, y: -22 }); name.textContent = `${f.flag ? "⚑ " : ""}${f.label}`;
      const facts = svg("text", { class: "cv-frame-facts", x: 12, y: -7 }); facts.textContent = factsLine(f);
      g.append(name, facts, svg("rect", { class: "cv-resize", "data-resize": f.id, x: f.w - 12, y: f.h - 12, width: 12, height: 12 }));
      return g;
    }
    function headsEl(a) {
      const g = CM.geometry(c, a);
      const grp = svg("g", { class: `cv-arrow ${a.type ? `t-${a.type}` : "t-none"}${sel.arrow === a.id ? " selected" : ""}`, "data-heads-of": a.id });
      for (const tri of g.heads) grp.append(svg("polygon", { class: "cv-head", points: tri.map((p) => `${p.x},${p.y}`).join(" ") }));
      if (sel.arrow === a.id) grp.append(svg("circle", { class: "cv-end", "data-end": "from", cx: g.a.x, cy: g.a.y, r: 6 }), svg("circle", { class: "cv-end", "data-end": "to", cx: g.b.x, cy: g.b.y, r: 6 }));
      return grp;
    }
    function arrowEl(a) {
      const g = CM.geometry(c, a);
      const t = a.type ? `t-${a.type}` : "t-none";
      const grp = svg("g", { class: `cv-arrow ${t}${sel.arrow === a.id ? " selected" : ""}`, "data-arrow": a.id });
      grp.append(svg("path", { class: "cv-hit", d: g.d }), svg("path", { class: "cv-line", d: g.d }));
      if (a.label) { const tx = svg("text", { class: "cv-arrow-label", x: g.mid.x, y: g.mid.y - 6, "text-anchor": "middle" }); tx.textContent = a.label; grp.append(tx); }
      return grp;
    }
    function render() {
      // Cards take the size of their text (not stored defaults); arrows then meet the new borders.
      c = CM.fitAll(c, (i) => metricsOf(i));
      world.setAttribute("transform", `translate(${c.view.x} ${c.view.y}) scale(${c.view.zoom})`);
      const shown = { items: c.items, arrows: c.arrows };
      gFrames.replaceChildren(...shown.items.filter((i) => i.kind === "frame").map(frameEl));
      gItems.replaceChildren(...shown.items.filter((i) => i.kind !== "frame").map(card));
      gArrows.replaceChildren(...shown.arrows.map(arrowEl));
      gHeads.replaceChildren(...shown.arrows.map(headsEl));
      const picked0 = [...sel.items].map((id) => CM.byId(c, id)).filter(Boolean);
      selBar.hidden = !picked0.length;
      if (picked0.length) {
        flagB.setAttribute("aria-pressed", String(picked0.every((i) => i.flag)));
        emphB.dataset.level = String(picked0[0].emphasis || 0);
        isoB.setAttribute("aria-pressed", String(picked0.every((i) => i.isolated)));
      }
      renderTray();
      empty.hidden = c.items.length > 0 || c.arrows.length > 0;
      undoB.disabled = !hist.canUndo;
      redoB.disabled = !hist.canRedo;
      const picked = [...sel.items].map((id) => CM.byId(c, id)).filter((i) => i && ["keyword", "term", "title", "question", "note"].includes(i.kind));
      suggestB.disabled = !opts.suggest || picked.length < 1 || picked.length > 2;
      renderPop();
    }
    // The Isolated tray: cards that don't connect yet (click one to select it).
    function renderTray() {
      const list = CM.isolated(c);
      tray.hidden = !list.length;
      if (!list.length) return;
      tray.replaceChildren(el("span", "cv-tray-title", `Isolated · ${list.length}`), ...list.map((i) => {
        const b = btn(i.kind === "passage" ? `“${i.label.slice(0, 40)}”` : (i.label || i.kind).slice(0, 40), "Select it", "cv-tray-item");
        b.addEventListener("click", () => { select([i.id]); const r = stage.getBoundingClientRect(); setView({ ...c.view, x: r.width / 2 - (i.x + i.w / 2) * c.view.zoom, y: r.height / 2 - (i.y + i.h / 2) * c.view.zoom }); });
        return b;
      }));
    }
    function renderPop() {
      const a = arrowOf(sel.arrow);
      pop.hidden = !a;
      if (!a) return;
      typeSel.value = a.type || "";
      if (document.activeElement !== labelIn) labelIn.value = a.label;
      for (const [k, b] of Object.entries(headBtns)) b.setAttribute("aria-pressed", String(a.heads === k));
      curveB.setAttribute("aria-pressed", String(a.curved));
      placePop();
    }
    function placePop() {
      const a = arrowOf(sel.arrow);
      if (!a || pop.hidden) return;
      const g = CM.geometry(c, a);
      const x = g.mid.x * c.view.zoom + c.view.x, y = g.mid.y * c.view.zoom + c.view.y;
      const w = wrap.clientWidth;
      pop.style.left = `${Math.max(8, Math.min(x - pop.offsetWidth / 2, w - pop.offsetWidth - 8))}px`;
      pop.style.top = `${Math.max(8, y + 14)}px`;
    }

    // ── Pointer ──
    const itemEl = (t) => t.closest && t.closest("[data-id]");
    stage.addEventListener("pointerdown", (ev) => {
      if (ev.button === 1 || (ev.button === 0 && spaceDown)) { drag = { kind: "pan", sx: ev.clientX, sy: ev.clientY, v: { ...c.view } }; stage.setPointerCapture(ev.pointerId); ev.preventDefault(); return; }
      if (ev.button !== 0) return;
      root.focus({ preventScroll: true });
      const p = toWorld(ev);
      const openBtn = ev.target.closest && ev.target.closest("[data-open]");
      if (openBtn) { const i = CM.byId(c, openBtn.dataset.open); if (i && i.ref) opts.openRef(i.ref, i); return; }
      const endEl = ev.target.closest && ev.target.closest("[data-end]");
      if (endEl && sel.arrow) { drag = { kind: "end", which: endEl.dataset.end, id: sel.arrow, before: c }; stage.setPointerCapture(ev.pointerId); return; }
      const resize = ev.target.closest && ev.target.closest("[data-resize]");
      if (resize) { const f = CM.byId(c, resize.dataset.resize); drag = { kind: "resize", id: f.id, w: f.w, h: f.h, p0: p, before: c }; stage.setPointerCapture(ev.pointerId); return; }
      const handle = ev.target.closest && ev.target.closest("[data-handle]");
      const arrowHit = ev.target.closest && ev.target.closest("[data-arrow]");
      const hit = itemEl(ev.target);
      if (tool === "arrow" || handle) {
        const from = handle ? { item: handle.dataset.handle } : hit && !CM.byId(c, hit.dataset.id)?.kind?.startsWith("frame") ? { item: hit.dataset.id } : { x: p.x, y: p.y };
        drag = { kind: "arrow", from, p0: p, p };
        stage.setPointerCapture(ev.pointerId);
        return;
      }
      if (tool === "note") { const r = CM.addItem(c, { kind: "note", x: p.x - 90, y: p.y - 40 }); change(r.canvas); select([r.item.id]); setTool("select"); editLabel(r.item.id); return; }
      if (tool === "frame") { drag = { kind: "frame", p0: p, p }; stage.setPointerCapture(ev.pointerId); return; }
      if (arrowHit) { sel = { items: new Set(), arrow: arrowHit.dataset.arrow }; render(); return; }
      if (hit) {
        const id = hit.dataset.id;
        if (ev.shiftKey || ev.metaKey) { if (sel.items.has(id)) sel.items.delete(id); else sel.items.add(id); sel.arrow = null; render(); return; }
        if (!sel.items.has(id)) select([id]);
        drag = { kind: "move", p0: p, last: p, before: c, moved: false };
        stage.setPointerCapture(ev.pointerId);
        return;
      }
      sel = { items: new Set(), arrow: null };
      drag = { kind: "marquee", p0: p, p };
      stage.setPointerCapture(ev.pointerId);
      render();
    });
    stage.addEventListener("pointermove", (ev) => {
      if (!drag) return;
      if (drag.kind === "pan") { setView({ ...drag.v, x: drag.v.x + ev.clientX - drag.sx, y: drag.v.y + ev.clientY - drag.sy }); return; }
      const p = toWorld(ev);
      drag.p = p;
      if (drag.kind === "move") {
        const dx = p.x - drag.last.x, dy = p.y - drag.last.y;
        if (!drag.moved && Math.hypot(p.x - drag.p0.x, p.y - drag.p0.y) < 3) return;
        drag.moved = true;
        // Move without the grid while dragging; snap at the end.
        c = CM.moveItems(c, [...sel.items], dx, dy, floatingIn(sel.items), false);
        drag.last = p;
        render();
        return;
      }
      if (drag.kind === "resize") { c = CM.editItem(drag.before, drag.id, { w: drag.w + p.x - drag.p0.x, h: drag.h + p.y - drag.p0.y }); render(); return; }
      if (drag.kind === "end") {
        const target = CM.itemAt(drag.before, p);
        c = CM.setEnd(drag.before, drag.id, drag.which, target ? { item: target.id } : p);
        render();
        return;
      }
      drawOverlay();
    });
    stage.addEventListener("pointerup", (ev) => {
      const d = drag;
      drag = null;
      gOver.replaceChildren();
      if (!d) return;
      const p = toWorld(ev);
      if (d.kind === "move" && d.moved) { const snapped = CM.moveItems(c, [...sel.items], 0, 0, [], true); c = d.before; change(snapped); return; }
      if (d.kind === "resize" || d.kind === "end") { const next = c; c = d.before; change(next); return; }
      if (d.kind === "arrow") {
        const far = Math.hypot(p.x - d.p0.x, p.y - d.p0.y) > 8;
        const target = CM.itemAt(c, p, d.from.item || null);
        if (!far && !target) return;
        const to = target ? { item: target.id } : { x: p.x, y: p.y };
        const r = CM.addArrow(c, { from: d.from, to });
        if (r.arrow) { change(r.canvas); sel = { items: new Set(), arrow: r.arrow.id }; render(); }
        return;
      }
      if (d.kind === "frame") {
        const w = Math.abs(p.x - d.p0.x), h = Math.abs(p.y - d.p0.y);
        const big = w > 40 && h > 40;
        const r = CM.addItem(c, { kind: "frame", x: Math.min(p.x, d.p0.x), y: Math.min(p.y, d.p0.y), ...(big ? { w, h } : {}) });
        change(r.canvas);
        select([r.item.id]);
        setTool("select");
        return;
      }
      if (d.kind === "marquee") { const ids = CM.inRect(c, { x: d.p0.x, y: d.p0.y, w: p.x - d.p0.x, h: p.y - d.p0.y }); if (ids.length) select(ids); }
    });
    function drawOverlay() {
      gOver.replaceChildren();
      const d = drag;
      if (d.kind === "arrow") {
        const fromPt = d.from.item ? CM.centre(CM.byId(c, d.from.item)) : d.from;
        gOver.append(svg("path", { class: "cv-preview", d: `M${fromPt.x} ${fromPt.y} L${d.p.x} ${d.p.y}` }));
        const t = CM.itemAt(c, d.p, d.from.item || null);
        if (t) gOver.append(svg("rect", { class: "cv-target", x: t.x - 4, y: t.y - 4, width: t.w + 8, height: t.h + 8, rx: 10 }));
      }
      if (d.kind === "marquee" || d.kind === "frame") {
        gOver.append(svg("rect", { class: d.kind === "frame" ? "cv-frame-preview" : "cv-marquee", x: Math.min(d.p0.x, d.p.x), y: Math.min(d.p0.y, d.p.y), width: Math.abs(d.p.x - d.p0.x), height: Math.abs(d.p.y - d.p0.y) }));
      }
    }
    // Floating arrow ends inside the selection's box move with it.
    function floatingIn(ids) {
      const items = [...ids].map((id) => CM.byId(c, id)).filter(Boolean);
      if (!items.length) return [];
      const x0 = Math.min(...items.map((i) => i.x)), y0 = Math.min(...items.map((i) => i.y)), x1 = Math.max(...items.map((i) => i.x + i.w)), y1 = Math.max(...items.map((i) => i.y + i.h));
      const inBox = (e) => !e.item && e.x >= x0 && e.x <= x1 && e.y >= y0 && e.y <= y1;
      return c.arrows.filter((a) => inBox(a.from) || inBox(a.to)).map((a) => a.id);
    }
    stage.addEventListener("dblclick", (ev) => {
      // The first click re-renders the board, so the second can land on a fresh element: find the
      // card under the pointer by position too, and edit it rather than making a new note on top.
      const p = toWorld(ev);
      const hitEl = itemEl(ev.target);
      const hit = hitEl ? hitEl.dataset.id : (CM.itemAt(c, p) || {}).id;
      if (hit) { editLabel(hit); return; }
      const r = CM.addItem(c, { kind: "note", x: p.x - 90, y: p.y - 40 });
      change(r.canvas);
      select([r.item.id]);
      editLabel(r.item.id, true);
    });
    stage.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      if (ev.ctrlKey || ev.metaKey) {
        const r = stage.getBoundingClientRect();
        const mx = ev.clientX - r.left, my = ev.clientY - r.top;
        const z = Math.max(0.25, Math.min(2.5, c.view.zoom * Math.exp(-ev.deltaY * 0.01)));
        setView({ zoom: z, x: mx - (mx - c.view.x) * (z / c.view.zoom), y: my - (my - c.view.y) * (z / c.view.zoom) });
      } else setView({ ...c.view, x: c.view.x - ev.deltaX, y: c.view.y - ev.deltaY });
    }, { passive: false });

    // Edit a card's text in place (notes, frames' names, and any card's label).
    // fresh: a note just made by double-click; left empty, it goes away again.
    function editLabel(id, fresh = false) {
      const i = CM.byId(c, id);
      if (!i) return;
      const node = i.kind === "frame" ? null : gItems.querySelector(`[data-id="${id}"] .cv-label-text`);
      if (i.kind === "frame") {
        const box = el("input", "cv-frame-input");
        box.value = i.label;
        const r = stage.getBoundingClientRect();
        box.style.left = `${i.x * c.view.zoom + c.view.x}px`;
        box.style.top = `${(i.y - 34) * c.view.zoom + c.view.y}px`;
        wrap.append(box);
        box.focus();
        box.select();
        const done = () => { if (!box.isConnected) return; const v = box.value; box.remove(); if (v.trim() && v !== i.label) change(CM.editItem(c, id, { label: v })); };
        box.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.isComposing || e.keyCode === 229) return; if (e.key === "Enter") done(); if (e.key === "Escape") box.remove(); });
        box.addEventListener("blur", done);
        void r;
        return;
      }
      if (!node) return;
      // While typing, the full text wraps in the card and the card grows with it.
      const g = node.closest("[data-id]");
      g.classList.add("editing");
      const grow = () => { const f = CM.fitCard({ ...i, label: node.textContent }, metricsOf(i, { clamp: 1000 })); g.querySelector(".cv-card").setAttribute("height", f.h); g.querySelector(".cv-card").setAttribute("width", f.w); const fo = g.querySelector("foreignObject"); fo.setAttribute("width", f.w); fo.setAttribute("height", f.h); };
      node.addEventListener("input", grow);
      node.contentEditable = "plaintext-only";
      node.textContent = i.label;
      grow();
      node.focus();
      const range = document.createRange(); range.selectNodeContents(node); const s = getSelection(); s.removeAllRanges(); s.addRange(range);
      const done = () => {
        node.contentEditable = "false";
        const v = node.textContent;
        if (fresh && i.kind === "note" && !v.trim()) { change(CM.remove(c, [id])); sel.items.delete(id); render(); return; }
        if (v !== i.label) change(CM.editItem(c, id, { label: v })); else render();
      };
      node.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.isComposing || e.keyCode === 229) return; if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) { e.preventDefault(); node.blur(); } }, { once: false });
      node.addEventListener("blur", done, { once: true });
    }
    function select(ids) { sel = { items: new Set(ids), arrow: null }; render(); }

    // ── Keys ──
    root.addEventListener("keydown", (e) => {
      if (typing(e.target)) return;
      if (e.key === " ") { spaceDown = true; root.classList.add("panning"); e.preventDefault(); return; }
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === "z" || e.key === "Z")) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && (e.key === "c" || e.key === "C")) { if (sel.items.size) { e.preventDefault(); try { localStorage.setItem(CLIP_KEY, JSON.stringify(CM.copy(c, [...sel.items]))); } catch {} } return; }
      if (mod && (e.key === "v" || e.key === "V")) { e.preventDefault(); pasteClip(); return; }
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); removeSelection(); return; }
      if (!mod && sel.items.size && (e.key === "f" || e.key === "F")) { e.preventDefault(); toggleFlag("flag"); return; }
      if (!mod && sel.items.size && (e.key === "b" || e.key === "B")) { e.preventDefault(); cycleEmphasis(); return; }
      if (e.key === "Escape") { sel = { items: new Set(), arrow: null }; setTool("select"); render(); }
    });
    root.addEventListener("keyup", (e) => { if (e.key === " ") { spaceDown = false; root.classList.remove("panning"); } });
    function removeSelection() {
      if (sel.arrow) change(CM.remove(c, [], [sel.arrow]));
      else if (sel.items.size) change(CM.remove(c, [...sel.items]));
      sel = { items: new Set(), arrow: null };
      render();
    }
    function pasteClip(clip = null) {
      let data = clip;
      if (!data) { try { data = JSON.parse(localStorage.getItem(CLIP_KEY) || "null"); } catch { data = null; } }
      if (!data) return [];
      const r = CM.paste(c, data);
      change(r.canvas);
      select(r.ids);
      return r.ids;
    }
    // Undo and redo keep whatever of the selection is still there.
    function restore(state) { c = CM.normalize(state); sel = { items: new Set([...sel.items].filter((id) => CM.byId(c, id))), arrow: arrowOf(sel.arrow) ? sel.arrow : null }; render(); if (opts.save) opts.save(c); }
    function undo() { const prev = hist.undo(c); if (prev) restore(prev); }
    function redo() { const next = hist.redo(c); if (next) restore(next); }
    undoB.addEventListener("click", undo);
    redoB.addEventListener("click", redo);
    fitB.addEventListener("click", fit);
    function fit() { const r = stage.getBoundingClientRect(); setView(CM.fit(c, r.width || 800, r.height || 500)); }

    // ── Drop from lists ──
    wrap.addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("application/x-canvas-item")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
    wrap.addEventListener("drop", (e) => {
      const raw = e.dataTransfer.getData("application/x-canvas-item");
      if (!raw) return;
      e.preventDefault();
      let spec = null;
      try { spec = JSON.parse(raw); } catch { return; }
      const p = toWorld(e);
      add(spec, { x: p.x - 80, y: p.y - 30 });
    });
    // Add a card (from a list's "Add to canvas", a drop, or a page's message); placed at `at`, or
    // below the others. → the item.
    function add(spec, at = null) {
      let place = at;
      if (!place) {
        const bottom = c.items.filter((i) => i.kind !== "frame").reduce((m, i) => Math.max(m, i.y + i.h), 0);
        place = { x: 40 + (c.items.length % 4) * 220, y: c.items.length ? bottom + 30 : 40 };
      }
      const r = CM.addItem(c, { ...spec, ...place });
      if (r.item && !r.existing) change(r.canvas);
      if (r.item) select([r.item.id]);
      return r.item;
    }

    // ── Suggest connections (on request; only ever suggestions) ──
    suggestB.addEventListener("click", async () => {
      const picked = [...sel.items].map((id) => CM.byId(c, id)).filter(Boolean);
      if (!opts.suggest || !picked.length) return;
      const others = picked.length === 2 ? [[picked[0], picked[1]]] : c.items.filter((i) => i.id !== picked[0].id && ["keyword", "term", "title", "question", "note"].includes(i.kind) && i.label.trim()).map((o) => [picked[0], o]);
      sugBox.hidden = false;
      sugBox.replaceChildren(el("p", "cv-suggest-head", "Looking for passages…"));
      const found = [];
      for (const [x, y] of others.slice(0, 12)) {
        const groups = await opts.suggest(x.label, y.label).catch(() => []);
        for (const g of groups) found.push({ ...g, a: x, b: y });
      }
      suggestions = found;
      renderSuggestions();
    });
    function renderSuggestions() {
      const head = el("div", "cv-suggest-head");
      head.append(el("span", "", suggestions.length ? `${suggestions.length} possible ${suggestions.length === 1 ? "connection" : "connections"} — you decide` : "No passages with a cue for a relation."));
      const close = btn("Close", "Close suggestions");
      close.addEventListener("click", () => { sugBox.hidden = true; suggestions = []; gOver.replaceChildren(); });
      head.append(close);
      sugBox.replaceChildren(head, ...suggestions.map((s, k) => {
        const from = s.from === "a" ? s.a : s.b, to = s.from === "a" ? s.b : s.a;
        const li = el("div", `cv-sug t-${s.type}`);
        li.dataset.sug = String(k);
        li.append(el("p", "cv-sug-title", `${from.label} → ${to.label}: ${CM.TYPES[s.type].name}?`));
        for (const p of s.passages.slice(0, 3)) {
          const src = sourcesNow().find((x) => x.id === p.ref.itemId);
          const q = el("button", "cv-sug-quote", `“${p.sentence.length > 200 ? `${p.sentence.slice(0, 198)}…` : p.sentence}”${src ? ` — ${src.author || src.title}` : ""}`);
          q.type = "button";
          q.title = "Show it in its book";
          q.addEventListener("click", () => opts.openRef && opts.openRef(p.ref));
          li.append(q);
        }
        const accept = btn("Accept", "Make this arrow, with these passages as evidence", "cv-btn primary"), dismiss = btn("Dismiss", "Dismiss");
        accept.addEventListener("click", () => {
          const r = CM.addArrow(c, { from: { item: from.id }, to: { item: to.id }, type: s.type, evidence: s.passages.map((p) => p.ref) });
          if (r.arrow) change(r.canvas);
          suggestions.splice(k, 1);
          renderSuggestions();
        });
        dismiss.addEventListener("click", () => { suggestions.splice(k, 1); renderSuggestions(); });
        const row = el("div", "cv-sug-actions");
        row.append(accept, dismiss);
        li.append(row);
        return li;
      }));
      // Dashed previews between the pairs.
      gOver.replaceChildren(...suggestions.map((s) => { const from = s.from === "a" ? s.a : s.b, to = s.from === "a" ? s.b : s.a; const g = CM.geometry(c, { from: { item: from.id }, to: { item: to.id }, heads: "end", curved: false }); return svg("path", { class: `cv-sug-line t-${s.type}`, d: g.d }); }));
    }

    // ── Loading ──
    async function load() {
      c = CM.normalize(opts.load ? await opts.load() : null);
      render();
      // Opened on a board you mostly can't see (saved at another size, or never looked at): show it all.
      requestAnimationFrame(() => {
        const r = stage.getBoundingClientRect();
        const cards = c.items.filter((i) => i.kind !== "frame");
        if (!r.width || !r.height || !cards.length) return;
        const z = c.view.zoom, seen = cards.filter((i) => i.x * z + c.view.x >= 0 && i.y * z + c.view.y >= 0 && (i.x + i.w) * z + c.view.x <= r.width && (i.y + i.h) * z + c.view.y <= r.height).length;
        // Never so far out that the cards can't be read: at most 0.7×, centred on the board.
        if (seen * 2 < cards.length) { const v = CM.fit(c, r.width, r.height); if (v.zoom >= 0.7) setView(v); else { const x0 = Math.min(...cards.map((i) => i.x)), x1 = Math.max(...cards.map((i) => i.x + i.w)), y0 = Math.min(...cards.map((i) => i.y)); setView({ zoom: 0.7, x: r.width / 2 - ((x0 + x1) / 2) * 0.7, y: 24 - y0 * 0.7 }); } }
      });
    }
    load();
    return {
      el: root, add, fit, undo, redo, pasteClip, reload: load, render,
      get canvas() { return c; },
      set(canvas) { c = CM.normalize(canvas); render(); },
      select, selection: () => ({ items: [...sel.items], arrow: sel.arrow }),
      setTool, removeSelection, copySelection: () => CM.copy(c, [...sel.items]),
    };
  }

  // Dragging something from a list onto a canvas: makes the element carry an item spec.
  function draggable(node, spec) {
    node.draggable = true;
    node.addEventListener("dragstart", (e) => { e.dataTransfer.setData("application/x-canvas-item", JSON.stringify(typeof spec === "function" ? spec() : spec)); e.dataTransfer.effectAllowed = "copy"; });
  }

  return { create, draggable, CLIP_KEY };
})();
