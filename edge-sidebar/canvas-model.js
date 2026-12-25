// A project's canvas: a simple board where you map your answers (pure; used by canvas.js,
// projects-model.js's note block and tests). The tool keeps what you draw; it never draws for you.
//   items:  { id, kind, label, x, y, w, h, ref?, refId? }
//           kind: "keyword" | "term" | "question" | "passage" (a quote with its ref) | "title" (a heading,
//           with its ref) | "figure" (a picture: a small thumbnail data URL in `thumb`, with its ref) | "note" | "frame".
//           A frame is a named chunk: the items whose centre lies inside it belong to it (moving it
//           moves them); frameFacts gives simple facts to compare chunks (no scores).
//   arrows: { id, from: End, to: End, type (optional, TYPES), label, curved, heads: "end"|"both"|"none", evidence: [ref] }
//           End: { item } (attached: it meets the item's border, and follows it) or { x, y } (floating).
//           The flow goes from `from` (where you started dragging) to `to`.
//   Each item (frames too) may carry your marks: flag (a small ⚑), emphasis (0 normal, 1 bold, 2 bold
//   and larger), and isolated (doesn't connect yet: shown in the Isolated tray).
//   view:   { x, y, zoom }
// Suggestions (suggest/relationCues) only point at passages where two terms occur together with a cue
// phrase for a kind of relation; you accept one to make an arrow, or dismiss it.
// `var`: see listen-model.js.
var CanvasModel = (() => {
  const SI = typeof SearchIndex !== "undefined" ? SearchIndex : require("./search-index.js");
  // The relation types: a name, the label they put on the arrow (colour: CSS token --rel-<type>).
  const TYPES = {
    cause: { name: "Cause → effect", label: "causes" },
    solution: { name: "Problem → solution", label: "solved by" },
    part: { name: "Part / scale", label: "part of" },
    contrast: { name: "Contrast", label: "versus" },
    example: { name: "Example", label: "example of" },
    supports: { name: "Supports", label: "supports" },
    contradicts: { name: "Contradicts", label: "contradicts" },
  };
  const TYPE_KEYS = Object.keys(TYPES);
  const HEADS = ["end", "both", "none"];
  const KINDS = ["keyword", "term", "question", "passage", "title", "figure", "note", "frame"];
  // Starting sizes (a card's real size comes from its text: fitCard); frames keep theirs.
  const SIZES = { keyword: [120, 32], term: [120, 32], question: [200, 50], passage: [220, 68], title: [160, 32], figure: [160, 130], note: [160, 32], frame: [520, 340] };
  // Card layout: the widest a card's text may run before it wraps, its narrowest, and the most lines
  // shown (the last cut with "…"; the full text is on hover and when editing). PAD: [x, y] inside.
  const FIT = { keyword: [72, 200, 3], term: [72, 200, 3], question: [120, 200, 8], passage: [160, 220, 3], title: [100, 200, 3], figure: [120, 180, 2], note: [120, 200, 8] };
  const PAD = [10, 6];
  const MAX_THUMB = 80000; // characters of a thumbnail's data URL
  const GRID = 20;
  const HEAD = 11; // arrowhead length, in board units (it scales with the zoom, like the line)

  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const cut = (t, max) => { const s = oneLine(t); return s.length > max ? `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : s; };
  let seq = 0;
  const newId = (prefix, now = Date.now()) => `${prefix}${now.toString(36)}${(seq++ % 1296).toString(36).padStart(2, "0")}${Math.random().toString(36).slice(2, 5)}`;
  const snap = (v) => Math.round(v / GRID) * GRID;
  const blank = () => ({ items: [], arrows: [], view: { x: 0, y: 0, zoom: 1 } });
  function normalize(c) {
    const out = { ...blank(), ...(c || {}) };
    if (!Array.isArray(out.items)) out.items = [];
    if (!Array.isArray(out.arrows)) out.arrows = [];
    out.view = { x: 0, y: 0, zoom: 1, ...(out.view || {}) };
    out.arrows = out.arrows.map((a) => ({ type: null, label: "", curved: false, heads: "end", evidence: [], ...a }));
    out.items = out.items.map(({ priority, detail, ...i }) => { void priority; void detail; return { flag: false, emphasis: 0, isolated: false, ...i }; });
    delete out.level;
    return out;
  }
  const byId = (c, id) => c.items.find((i) => i.id === id) || null;
  const centre = (i) => ({ x: i.x + i.w / 2, y: i.y + i.h / 2 });
  const inside = (pt, r) => pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h;
  const sameRef = (a, b) => a.itemId === b.itemId && a.index === b.index && (a.start | 0) === (b.start | 0);

  // ── Items ──
  // spec: { kind, label, x, y, ref?, refId? }. The same keyword, term, question or passage isn't added
  // twice (→ the item already there, existing: true).
  function addItem(c, spec, now = Date.now()) {
    const kind = KINDS.includes(spec.kind) ? spec.kind : "note";
    const label = kind === "passage" ? cut(spec.label || (spec.ref && spec.ref.text), 200) : String(spec.label || "").slice(0, 1000);
    if (!oneLine(label) && kind !== "note" && kind !== "frame" && !(kind === "figure" && spec.ref)) return { canvas: c, item: null };
    if (kind !== "note" && kind !== "frame") {
      const same = c.items.find((i) => i.kind === kind && (spec.refId ? i.refId === spec.refId : spec.ref && i.ref ? sameRef(i.ref, spec.ref) && (kind !== "figure" || i.src === spec.src) : oneLine(i.label).toLowerCase() === oneLine(label).toLowerCase()));
      if (same) return { canvas: c, item: same, existing: true };
    }
    const [w, h] = SIZES[kind];
    const item = { id: newId("n", now), kind, label: kind === "frame" && !oneLine(label) ? `Frame ${c.items.filter((i) => i.kind === "frame").length + 1}` : label,
      x: snap(Number(spec.x) || 0), y: snap(Number(spec.y) || 0), w: Number(spec.w) || w, h: Number(spec.h) || h,
      ...(spec.ref ? { ref: { itemId: String(spec.ref.itemId), index: spec.ref.index | 0, start: spec.ref.start | 0, endIndex: Number.isFinite(spec.ref.endIndex) ? spec.ref.endIndex : spec.ref.index | 0, end: spec.ref.end | 0, text: cut(spec.ref.text, 600) } } : {}),
      ...(spec.refId ? { refId: String(spec.refId) } : {}),
      ...(kind === "figure" ? { src: String(spec.src || ""), thumb: typeof spec.thumb === "string" && spec.thumb.startsWith("data:image/") && spec.thumb.length <= MAX_THUMB ? spec.thumb : "" } : {}) };
    return { canvas: { ...c, items: [...c.items, item] }, item };
  }
  const editItem = (c, id, patch) => ({ ...c, items: c.items.map((i) => (i.id !== id ? i : {
    ...i, ...(patch.label !== undefined ? { label: String(patch.label).slice(0, 1000) } : {}),
    ...(patch.w !== undefined ? { w: Math.max(80, Math.round(patch.w)) } : {}), ...(patch.h !== undefined ? { h: Math.max(40, Math.round(patch.h)) } : {}) })) });
  // The frame an item is in: the smallest frame holding its centre.
  function frameOf(c, item) {
    if (!item || item.kind === "frame") return null;
    const pt = centre(item);
    return c.items.filter((f) => f.kind === "frame" && inside(pt, f)).sort((a, b) => a.w * a.h - b.w * b.h)[0] || null;
  }
  const frameMembers = (c, frame) => c.items.filter((i) => i.kind !== "frame" && frameOf(c, i) === frame);
  // Move items (and the members of moved frames, and floating ends of arrows in `arrowIds`) by (dx, dy).
  function moveItems(c, ids, dx, dy, arrowIds = [], snapOn = true) {
    const set = new Set(ids);
    for (const id of ids) { const f = byId(c, id); if (f && f.kind === "frame") for (const m of frameMembers(c, f)) set.add(m.id); }
    const mv = (v, d) => (snapOn ? snap(v + d) : Math.round(v + d));
    const as = new Set(arrowIds);
    const end = (e) => (e.item ? e : { x: Math.round(e.x + dx), y: Math.round(e.y + dy) });
    return { ...c, items: c.items.map((i) => (set.has(i.id) ? { ...i, x: mv(i.x, dx), y: mv(i.y, dy) } : i)),
      arrows: c.arrows.map((a) => (as.has(a.id) ? { ...a, from: end(a.from), to: end(a.to) } : a)) };
  }
  // Removing items: arrows attached to them keep their place, with that end floating.
  function remove(c, ids, arrowIds = []) {
    const set = new Set(ids), as = new Set(arrowIds);
    const loose = (e) => { if (!e.item || !set.has(e.item)) return e; const p = centre(byId(c, e.item)); return { x: Math.round(p.x), y: Math.round(p.y) }; };
    return { ...c, items: c.items.filter((i) => !set.has(i.id)), arrows: c.arrows.filter((a) => !as.has(a.id)).map((a) => ({ ...a, from: loose(a.from), to: loose(a.to) })) };
  }

  // ── Card size from its text ──
  // Greedy word wrap at `max` px (measure(text) → px); a word wider than a line is broken.
  function wrap(text, max, measure) {
    const out = [];
    for (const para of String(text || "").split("\n")) {
      let line = "";
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (measure(next) <= max) { line = next; continue; }
        if (line) out.push(line);
        line = word;
        while (measure(line) > max && line.length > 1) {
          let k = line.length - 1;
          while (k > 1 && measure(line.slice(0, k)) > max) k--;
          out.push(line.slice(0, k));
          line = line.slice(k);
        }
      }
      out.push(line);
    }
    return out;
  }
  // m: { measure(text) → px (in the card's font, emphasis included), line: px, chip: px (a source
  // chip's row, 0 for none), thumb: px (a picture's height, 0 for none), open: px kept free on the
  // right for the open button, clamp?: most lines (default: the kind's) }. → { w, h, lines, clipped }
  function fitCard(item, m) {
    const [min, max, most] = FIT[item.kind] || FIT.note;
    const clamp = m.clamp || most;
    const text = item.kind === "passage" ? `“${item.label}”` : String(item.label || "");
    const room = max - 2 * PAD[0] - (m.open || 0);
    let lines = item.label || item.kind !== "figure" ? wrap(text, room, m.measure) : [];
    const clipped = lines.length > clamp;
    if (clipped) {
      lines = lines.slice(0, clamp);
      let last = lines[clamp - 1];
      while (last && m.measure(`${last}…`) > room) last = last.slice(0, -1);
      lines[clamp - 1] = `${last.replace(/\s+$/, "")}…`;
    }
    const textW = Math.max(0, ...lines.map((l) => m.measure(l)));
    const w = Math.round(Math.max(min, Math.min(max, textW + 2 * PAD[0] + (m.open || 0) + 2)));
    const rows = Math.max(lines.length, m.thumb ? 0 : 1);
    const h = Math.round(2 * PAD[1] + rows * m.line + (m.chip ? m.chip + 3 : 0) + (m.thumb ? m.thumb + (rows ? 3 : 0) : 0));
    return { w, h, lines, clipped };
  }
  // Every card sized to its text (frames keep theirs); the same board back when nothing changed.
  function fitAll(c, metricsOf) {
    let changed = false;
    const items = c.items.map((i) => {
      if (i.kind === "frame") return i;
      const f = fitCard(i, metricsOf(i));
      if (f.w === i.w && f.h === i.h) return i;
      changed = true;
      return { ...i, w: f.w, h: f.h };
    });
    return changed ? { ...c, items } : c;
  }

  // ── Your marks: flag, emphasis, isolated ──
  const setFlag = (c, ids, flag, on = true) => { if (!["flag", "isolated"].includes(flag)) return c; const set = new Set(ids); return { ...c, items: c.items.map((i) => (set.has(i.id) && !(flag === "isolated" && i.kind === "frame") ? { ...i, [flag]: !!on } : i)) }; };
  const toggleFlag = (c, ids, flag) => { const list = c.items.filter((i) => ids.includes(i.id)); return setFlag(c, ids, flag, !list.every((i) => i[flag])); };
  const setEmphasis = (c, ids, level) => { const set = new Set(ids); const v = Math.max(0, Math.min(2, level | 0)); return { ...c, items: c.items.map((i) => (set.has(i.id) ? { ...i, emphasis: v } : i)) }; };
  // B: normal → bold → bold and larger → normal (the selection moves together, from the first one's level).
  const cycleEmphasis = (c, ids) => { const first = c.items.find((i) => ids.includes(i.id)); return first ? setEmphasis(c, ids, ((first.emphasis || 0) + 1) % 3) : c; };
  const isolated = (c) => c.items.filter((i) => i.isolated);

  // ── Arrows ──
  const end = (e) => (e && e.item ? { item: String(e.item) } : { x: Math.round(Number(e && e.x) || 0), y: Math.round(Number(e && e.y) || 0) });
  // spec: { from, to, type?, label?, curved?, heads?, evidence? }. Two ends on the same item give nothing.
  function addArrow(c, spec, now = Date.now()) {
    const from = end(spec.from), to = end(spec.to);
    if ((from.item && to.item && from.item === to.item) || (from.item && !byId(c, from.item)) || (to.item && !byId(c, to.item))) return { canvas: c, arrow: null };
    const type = TYPES[spec.type] ? spec.type : null;
    const arrow = { id: newId("e", now), from, to, type, label: oneLine(spec.label !== undefined ? spec.label : type ? TYPES[type].label : "").slice(0, 120),
      curved: !!spec.curved, heads: HEADS.includes(spec.heads) ? spec.heads : "end", evidence: (spec.evidence || []).map((r) => ({ ...r })) };
    return { canvas: { ...c, arrows: [...c.arrows, arrow] }, arrow };
  }
  // patch: { type (null: untyped), label, curved, heads, flip, evidence }. Picking a type puts its label
  // on the arrow unless you wrote your own.
  function editArrow(c, id, patch) {
    return { ...c, arrows: c.arrows.map((a) => {
      if (a.id !== id) return a;
      let next = { ...a };
      if (patch.type !== undefined) {
        const type = TYPES[patch.type] ? patch.type : null;
        const preset = a.type ? TYPES[a.type].label : "";
        if (!a.label || a.label === preset) next.label = type ? TYPES[type].label : "";
        next.type = type;
      }
      if (patch.label !== undefined) next.label = oneLine(patch.label).slice(0, 120);
      if (patch.curved !== undefined) next.curved = !!patch.curved;
      if (HEADS.includes(patch.heads)) next.heads = patch.heads;
      if (patch.flip) next = { ...next, from: next.to, to: next.from };
      if (Array.isArray(patch.evidence)) next.evidence = patch.evidence.map((r) => ({ ...r }));
      return next;
    }) };
  }
  // Attach (to an item) or detach (to a point) one end, by dragging it.
  function setEnd(c, id, which, e) {
    const v = end(e);
    if (v.item && !byId(c, v.item)) return c;
    return { ...c, arrows: c.arrows.map((a) => (a.id !== id || (v.item && (which === "from" ? a.to : a.from).item === v.item) ? a : { ...a, [which]: v })) };
  }
  const addEvidence = (c, id, r) => ({ ...c, arrows: c.arrows.map((a) => (a.id !== id || a.evidence.some((x) => sameRef(x, r)) ? a : { ...a, evidence: [...a.evidence, { ...r }] })) });

  // ── Geometry ──
  // Where the line from an item's centre towards `toward` leaves its box.
  function borderPoint(item, toward) {
    const c0 = centre(item);
    const dx = toward.x - c0.x, dy = toward.y - c0.y;
    if (!dx && !dy) return { x: c0.x, y: item.y };
    const s = Math.min(dx ? (item.w / 2) / Math.abs(dx) : Infinity, dy ? (item.h / 2) / Math.abs(dy) : Infinity);
    return { x: c0.x + dx * s, y: c0.y + dy * s };
  }
  const controlOf = (a, b) => ({ x: (a.x + b.x) / 2 - (b.y - a.y) * 0.22, y: (a.y + b.y) / 2 + (b.x - a.x) * 0.22 });
  // An arrow's drawn geometry: its ends on the items' borders (aimed at the other end, or at the
  // curve's control point), the path, its middle (for the label) and the arrowheads (triangles whose
  // tips touch the border exactly; the line stops at the heads' base so it never shows past a tip).
  // → { a, b, control?, d, mid, heads: [[p, p, p]] }
  function geometry(c, arrow) {
    const at = (e) => (e.item ? centre(byId(c, e.item) || { x: 0, y: 0, w: 0, h: 0 }) : { x: e.x, y: e.y });
    const ca = at(arrow.from), cb = at(arrow.to);
    const ctl0 = arrow.curved ? controlOf(ca, cb) : null;
    const tip = (e, toward) => { const i = e.item && byId(c, e.item); return i ? borderPoint(i, toward) : { x: e.x, y: e.y }; };
    const a = tip(arrow.from, ctl0 || cb), b = tip(arrow.to, ctl0 || ca);
    const control = arrow.curved ? controlOf(a, b) : null;
    const headAt = (p, from) => { const dx = p.x - from.x, dy = p.y - from.y, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
      const bx = p.x - ux * HEAD, by = p.y - uy * HEAD, w = HEAD * 0.48;
      return { tri: [{ x: p.x, y: p.y }, { x: bx - uy * w, y: by + ux * w }, { x: bx + uy * w, y: by - ux * w }], base: { x: bx, y: by } }; };
    const heads = [];
    let s = a, t = b;
    if (arrow.heads === "end" || arrow.heads === "both") { const h = headAt(b, control || a); heads.push(h.tri); t = h.base; }
    if (arrow.heads === "both") { const h = headAt(a, control || b); heads.push(h.tri); s = h.base; }
    const r = (v) => Math.round(v * 10) / 10;
    const d = control ? `M${r(s.x)} ${r(s.y)} Q${r(control.x)} ${r(control.y)} ${r(t.x)} ${r(t.y)}` : `M${r(s.x)} ${r(s.y)} L${r(t.x)} ${r(t.y)}`;
    const mid = control ? { x: 0.25 * a.x + 0.5 * control.x + 0.25 * b.x, y: 0.25 * a.y + 0.5 * control.y + 0.25 * b.y } : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    return { a, b, control, d, mid, heads: heads.map((tri) => tri.map((p) => ({ x: r(p.x), y: r(p.y) }))) };
  }
  // The item under a point (for attaching a dropped end): the topmost non-frame item, else null.
  function itemAt(c, pt, except = null) {
    const hits = c.items.filter((i) => i.id !== except && i.kind !== "frame" && inside(pt, { x: i.x - 6, y: i.y - 6, w: i.w + 12, h: i.h + 12 }));
    return hits.length ? hits[hits.length - 1] : null;
  }
  // Items whose centre is in a rectangle (a drag-select).
  function inRect(c, rect) {
    const r = { x: Math.min(rect.x, rect.x + rect.w), y: Math.min(rect.y, rect.y + rect.h), w: Math.abs(rect.w), h: Math.abs(rect.h) };
    return c.items.filter((i) => inside(centre(i), r)).map((i) => i.id);
  }
  // The view that shows everything in a viewport w × h.
  function fit(c, w, h, margin = 40) {
    if (!c.items.length) return { x: 0, y: 0, zoom: 1 };
    const x0 = Math.min(...c.items.map((i) => i.x)), y0 = Math.min(...c.items.map((i) => i.y));
    const x1 = Math.max(...c.items.map((i) => i.x + i.w)), y1 = Math.max(...c.items.map((i) => i.y + i.h));
    const zoom = Math.max(0.25, Math.min(1.5, Math.min((w - 2 * margin) / Math.max(1, x1 - x0), (h - 2 * margin) / Math.max(1, y1 - y0))));
    return { zoom: Math.round(zoom * 100) / 100, x: Math.round(w / 2 - ((x0 + x1) / 2) * zoom), y: Math.round(h / 2 - ((y0 + y1) / 2) * zoom) };
  }

  // ── Copy and paste ──
  // Items (with frames' members) and the arrows among them.
  function copy(c, ids) {
    const set = new Set(ids);
    for (const id of ids) { const f = byId(c, id); if (f && f.kind === "frame") for (const m of frameMembers(c, f)) set.add(m.id); }
    return { items: c.items.filter((i) => set.has(i.id)).map((i) => ({ ...i })), arrows: c.arrows.filter((a) => a.from.item && a.to.item && set.has(a.from.item) && set.has(a.to.item)).map((a) => JSON.parse(JSON.stringify(a))) };
  }
  // A clip pasted with new ids, moved by (dx, dy) (a second card for the same passage is fine). → { canvas, ids }.
  function paste(c, clip, dx = 40, dy = 40, now = Date.now()) {
    if (!clip || !clip.items || !clip.items.length) return { canvas: c, ids: [] };
    const map = new Map();
    const items = clip.items.map((i) => { const id = newId("n", now); map.set(i.id, id); return { ...JSON.parse(JSON.stringify(i)), id, x: i.x + dx, y: i.y + dy }; });
    const arrows = (clip.arrows || []).map((a) => ({ ...JSON.parse(JSON.stringify(a)), id: newId("e", now), from: { item: map.get(a.from.item) }, to: { item: map.get(a.to.item) } }));
    return { canvas: { ...c, items: [...c.items, ...items], arrows: [...c.arrows, ...arrows] }, ids: items.map((i) => i.id) };
  }

  // ── Frames (chunks): facts to compare them yourself ──
  // Items in the frame, arrows between them (by type; untyped as "none"), evidence passages (passage
  // cards and arrow evidence) and how many sources and authors those span. sources: [{ id, author, title }].
  function frameFacts(c, frame, sources = []) {
    const members = frameMembers(c, frame);
    const set = new Set(members.map((i) => i.id));
    const arrows = c.arrows.filter((a) => a.from.item && a.to.item && set.has(a.from.item) && set.has(a.to.item));
    const byType = {};
    for (const a of arrows) { const t = a.type || "none"; byType[t] = (byType[t] || 0) + 1; }
    const refs = [...arrows.flatMap((a) => a.evidence), ...members.filter((i) => i.ref).map((i) => i.ref)];
    const passages = [];
    for (const r of refs) if (!passages.some((x) => sameRef(x, r))) passages.push(r);
    const itemIds = [...new Set(passages.map((r) => r.itemId))];
    const authors = new Set(itemIds.map((id) => { const s = sources.find((x) => x.id === id); return s ? s.author || s.title : id; }));
    return { items: members.length, arrows: arrows.length, byType, passages: passages.length, sources: itemIds.length, authors: authors.size };
  }

  // ── Undo and redo: snapshots of the board ──
  function history(limit = 100) {
    let back = [], fwd = [];
    return {
      push(state) { back.push(JSON.stringify(state)); if (back.length > limit) back.shift(); fwd = []; },
      undo(current) { if (!back.length) return null; fwd.push(JSON.stringify(current)); return JSON.parse(back.pop()); },
      redo(current) { if (!fwd.length) return null; back.push(JSON.stringify(current)); return JSON.parse(fwd.pop()); },
      get canUndo() { return back.length > 0; }, get canRedo() { return fwd.length > 0; },
    };
  }

  // ── Suggestions: cue phrases for a relation, in sentences where both terms occur ──
  // dir: "fwd" (X cue Y: X → Y), "rev" (X cue Y: Y → X), "lead" (cue X, Y: X → Y). A cue just before
  // both terms ("because X, Y"; "such as X and Y") points from the first.
  const CUES = [
    ["causes|caused|cause|leads to|led to|lead to|results in|resulted in|produces|produced|triggers|triggered|gives rise to|brings about|drives", "cause", "fwd"],
    ["because|because of|due to|caused by|is a result of|as a result of|results from|owing to|stems from|comes from", "cause", "rev"],
    ["problem|problems|obstacle", "solution", "fwd"],
    ["solves|solved|solve|fixes|fix|remedies|overcomes|is the solution to|is a solution to|cure for", "solution", "rev"],
    ["is part of|are part of|part of|component of|element of|belongs to|at the level of|scale of", "part", "fwd"],
    ["consists of|made up of|composed of|comprises|contains|is divided into", "part", "rev"],
    ["however|unlike|whereas|in contrast|by contrast|on the other hand|rather than|instead of|opposite of|opposed to|versus|but", "contrast", "fwd"],
    ["is an example of|is a case of|illustrates|is an instance of|exemplifies", "example", "fwd"],
    ["for example|for instance|such as|e.g.|including", "example", "rev"],
    ["shows|showed|demonstrates|demonstrated|proves|confirms|supports|is evidence for|is evidence of|found that|indicates", "supports", "fwd"],
    ["contradicts|refutes|disproves|undermines|is evidence against|casts doubt on|is inconsistent with", "contradicts", "fwd"],
  ].map(([words, type, dir]) => ({ type, dir, re: new RegExp(`(?:^|[^\\p{L}])(${words.split("|").sort((x, y) => y.length - x.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?=$|[^\\p{L}])`, "giu") }));
  const UNDIRECTED = new Set(["contrast"]);
  function sentences(text) {
    const out = [];
    const re = /[^.!?;]+(?:[.!?;]+["”’)\]]*|$)/g;
    for (let m; (m = re.exec(String(text || "")));) { if (!m[0]) { re.lastIndex++; continue; } if (m[0].trim()) out.push(m[0]); }
    return out;
  }
  const termIn = (sentence, term) => { const hit = SI.occurrences([sentence], term, 1)[0]; return hit ? hit.start : -1; };
  // The relation cues in sentences of `text` that mention both a and b:
  // [{ type, from: "a"|"b", to, cue, sentence }] (each type once per sentence, the cue nearest the terms).
  function relationCues(text, a, b) {
    const out = [];
    for (const s of sentences(text)) {
      const pa = termIn(s, a), pb = termIn(s, b);
      if (pa < 0 || pb < 0 || pa === pb) continue;
      const first = pa < pb ? "a" : "b", second = first === "a" ? "b" : "a";
      const lo = Math.min(pa, pb), hi = Math.max(pa, pb);
      const found = new Map();
      for (const cue of CUES) {
        cue.re.lastIndex = 0;
        for (let m; (m = cue.re.exec(s));) {
          const at = m.index + m[0].length - m[1].length;
          const between = at > lo && at < hi;
          const leading = at < lo && lo - at < 60 && (cue.dir === "rev" || cue.type === "example" || cue.type === "contrast" || cue.type === "solution");
          if (!between && !leading) continue;
          const from = between && cue.dir === "rev" ? second : first;
          const dist = between ? 0 : lo - at;
          const prev = found.get(cue.type);
          if (!prev || dist < prev.dist || (dist === prev.dist && m[1].length > prev.cue.length)) {
            const f = UNDIRECTED.has(cue.type) ? first : from;
            found.set(cue.type, { type: cue.type, from: f, to: f === "a" ? "b" : "a", cue: m[1], sentence: oneLine(s), dist });
          }
        }
      }
      for (const { dist, ...rest } of found.values()) { void dist; out.push(rest); }
    }
    return out;
  }
  // Candidate relations between two terms from passages (search hits: { itemId|id, index, text }),
  // grouped by type and direction, most passages first: [{ key, type, from, to, passages: [{ ref, cue, sentence }] }].
  function suggest(hits, a, b) {
    const groups = new Map();
    for (const h of hits || []) {
      const itemId = h.itemId || h.id;
      for (const cue of relationCues(h.text, a, b)) {
        const key = `${cue.type}:${cue.from}`;
        if (!groups.has(key)) groups.set(key, { key, type: cue.type, from: cue.from, to: cue.to, passages: [] });
        const g = groups.get(key);
        if (g.passages.some((p) => p.ref.itemId === itemId && p.ref.index === h.index)) continue;
        g.passages.push({ ref: { itemId, index: h.index, start: 0, endIndex: h.index, end: String(h.text || "").length, text: cut(cue.sentence, 600) }, cue: cue.cue, sentence: cue.sentence });
      }
    }
    return [...groups.values()].sort((x, y) => y.passages.length - x.passages.length || TYPE_KEYS.indexOf(x.type) - TYPE_KEYS.indexOf(y.type));
  }

  // ── Export: a nested outline (frames → items → arrows) for the project's note ──
  // Each arrow with its direction written out: A → B, A ↔ B, A — B; typed ones say their type.
  function outline(c, opts = {}) {
    const base = opts.base || "";
    const link = (r) => (base && r ? `${base}?item=${encodeURIComponent(r.itemId)}&p=${r.index}${r.start ? `&c=${r.start}` : ""}` : "");
    const name = (i) => (!i ? "a point" : i.kind === "passage" ? `“${cut(i.label, 80)}”` : cut(i.label, 100) || (i.kind === "figure" ? "a picture" : `(empty ${i.kind})`));
    const endName = (e) => (e.item ? name(byId(c, e.item)) : "a point");
    const sym = (a) => (a.heads === "both" ? "↔" : a.heads === "none" ? "—" : "→");
    const arrowLine = (a, indent) => {
      const refs = a.evidence.map((r) => { const l = link(r); return l ? `[“${cut(r.text, 60)}”](${l})` : `“${cut(r.text, 60)}”`; }).join(" ");
      const label = a.label && (!a.type || a.label !== TYPES[a.type].label) ? ` (${a.label})` : "";
      return `${indent}- ${a.type ? `${TYPES[a.type].name}: ` : ""}${endName(a.from)} ${sym(a)} ${endName(a.to)}${label}${refs ? ` ${refs}` : ""}`;
    };
    const itemLine = (i, indent) => { const l = i.ref ? link(i.ref) : ""; return `${indent}- ${marked(i, name(i))} *(${i.kind}${i.isolated ? ", isolated" : ""})*${l ? ` [Open](${l})` : ""}`; };
    const order = (list) => list.slice().sort((p, q) => p.y - q.y || p.x - q.x);
    const marked = (i, text) => `${i.flag ? "⚑ " : ""}${i.emphasis ? `**${text}**` : text}`;
    const lines = [];
    const done = new Set();
    const arrowsTouching = (set) => c.arrows.filter((a) => !done.has(a.id) && ((a.from.item && set.has(a.from.item)) || (a.to.item && set.has(a.to.item))));
    const frames = order(c.items.filter((i) => i.kind === "frame"));
    for (const f of frames) {
      const members = order(frameMembers(c, f));
      lines.push(`- ${f.flag ? "⚑ " : ""}**${cut(f.label, 80)}** *(frame)*`);
      for (const i of members) lines.push(itemLine(i, "  "));
      for (const a of arrowsTouching(new Set(members.map((i) => i.id)))) { done.add(a.id); lines.push(arrowLine(a, "  ")); }
    }
    const rest = order(c.items.filter((i) => i.kind !== "frame" && !frameOf(c, i)));
    const left = c.arrows.filter((a) => !done.has(a.id));
    if (rest.length || left.length) {
      const indent = frames.length ? "  " : "";
      if (frames.length) lines.push("- **Outside frames**");
      for (const i of rest) lines.push(itemLine(i, indent));
      for (const a of left) lines.push(arrowLine(a, indent));
    }
    return lines.join("\n");
  }

  return { TYPES, TYPE_KEYS, HEADS, KINDS, SIZES, FIT, PAD, GRID, wrap, fitCard, fitAll, HEAD, CUES, blank, normalize, byId, centre, addItem, editItem,
    setFlag, toggleFlag, setEmphasis, cycleEmphasis, isolated, frameOf, frameMembers, moveItems, remove,
    addArrow, editArrow, setEnd, addEvidence, borderPoint, geometry, itemAt, inRect, fit, copy, paste, frameFacts, history, sentences, relationCues, suggest, outline };
})();
if (typeof module !== "undefined") module.exports = CanvasModel;
