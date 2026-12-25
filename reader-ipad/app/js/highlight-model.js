// Highlights you make in the Reader: turning a selection into records, finding the one under a tap,
// changing one. Pure; the records are synced by SyncModel ("highlight" ops, last write wins per id).
const HighlightModel = (() => {
  const COLORS = ["yellow", "green", "blue", "pink"];
  const LABELS = { yellow: "Yellow", green: "Green", blue: "Blue", pink: "Pink" };

  // A selection, as one span per paragraph it touches ([{ index, start, end }] with offsets in each
  // paragraph's text), → the pieces worth keeping: spaces at either end trimmed, empty ones dropped.
  function pieces(spans, paragraphs) {
    const out = [];
    for (const s of spans || []) {
      const text = (paragraphs || [])[s.index];
      if (typeof text !== "string") continue;
      let a = Math.max(0, Math.min(s.start, text.length)), b = Math.max(0, Math.min(s.end, text.length));
      while (a < b && /\s/.test(text[a])) a++;
      while (b > a && /\s/.test(text[b - 1])) b--;
      if (b > a) out.push({ index: s.index, start: a, end: b, quote: text.slice(a, b).slice(0, 5000) });
    }
    return out;
  }

  const newId = (now = Date.now(), rand = Math.random) => `h${now.toString(36)}${rand().toString(36).slice(2, 7)}`;
  const CONTEXT = 32; // characters kept on either side, as the extension does (to find it again in a newer copy)
  // A new highlight for `item` from one piece. With the paragraphs, it also keeps a little text on
  // either side (prefix, suffix: the paragraphs seen as one text joined by "\n", like the extension).
  function make(item, piece, color = "yellow", now = Date.now(), rand = Math.random, paragraphs = null) {
    const h = { id: newId(now, rand), item, index: piece.index, start: piece.start, end: piece.end, quote: piece.quote, color: COLORS.includes(color) ? color : "yellow", note: "", createdAt: now, updatedAt: now };
    if (Array.isArray(paragraphs) && typeof paragraphs[piece.index] === "string") {
      const before = paragraphs.slice(0, piece.index).join("\n"), text = paragraphs[piece.index], after = paragraphs.slice(piece.index + 1).join("\n");
      const prefix = ((piece.index ? `${before}\n` : "") + text.slice(0, piece.start)).slice(-CONTEXT);
      const suffix = (text.slice(piece.end) + (piece.index < paragraphs.length - 1 ? `\n${after}` : "")).slice(0, CONTEXT);
      if (prefix) h.prefix = prefix;
      if (suffix) h.suffix = suffix;
    }
    return h;
  }

  // Where a highlight is, one piece per paragraph it covers ([{ index, start, end }]). The extension's
  // highlights may run from paragraph `index` to `endIndex`; lengthOf(i) is paragraph i's length.
  const endOf = (h) => (Number.isInteger(h.endIndex) && h.endIndex > h.index ? h.endIndex : h.index);
  function parts(h, lengthOf) {
    if (!h || h.deleted) return [];
    const last = endOf(h);
    if (last === h.index) return h.end > h.start ? [{ index: h.index, start: h.start, end: h.end }] : [];
    const out = [];
    for (let i = h.index; i <= last; i++) {
      const len = Math.max(0, Number(lengthOf(i)) || 0);
      const start = i === h.index ? Math.min(h.start, len) : 0;
      const end = i === last ? Math.min(h.end, len) : len;
      if (end > start) out.push({ index: i, start, end });
    }
    return out;
  }
  // Does it touch paragraph i?
  const covers = (h, i) => !!h && !h.deleted && i >= h.index && i <= endOf(h);
  // The same highlight with a new colour or note.
  function edit(h, changes, now = Date.now()) {
    const next = { ...h, updatedAt: now };
    if (changes.color !== undefined && COLORS.includes(changes.color)) next.color = changes.color;
    if (changes.note !== undefined) next.note = String(changes.note).slice(0, 10000);
    delete next.device;
    return next;
  }
  // The highlight under a character (the newest, where two overlap). lengthOf is only needed for
  // highlights that run across paragraphs.
  function at(list, index, offset, lengthOf = () => Infinity) {
    let best = null;
    for (const h of list || []) {
      if (!covers(h, index) || (best && h.createdAt < best.createdAt)) continue;
      const part = parts(h, lengthOf).find((p) => p.index === index);
      if (part && offset >= part.start && offset < part.end) best = h;
    }
    return best;
  }
  // Two highlights of one paragraph can overlap; drawing needs each colour's ranges only.
  function byColor(list) {
    const out = Object.fromEntries(COLORS.map((c) => [c, []]));
    for (const h of list || []) if (!h.deleted && out[h.color]) out[h.color].push(h);
    return out;
  }
  const snippet = (text, max = 160) => { const t = String(text || "").replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : t; };

  return { COLORS, LABELS, CONTEXT, pieces, make, parts, covers, edit, at, byColor, snippet, newId };
})();
if (typeof module !== "undefined") module.exports = HighlightModel;
