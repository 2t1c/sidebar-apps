// What syncs between devices, and how two copies are merged. Pure; used by the app and the server.
// Each item (a book, or a saved web article) has a few fields (exact place, speed, voices, whether a
// book is archived), a set of
// bookmarks and a set of highlights. Every field, bookmark and highlight carries its own updatedAt,
// and the newer one wins (last write wins), so changes made offline can be replayed in any order,
// any number of times, and end the same.
const SyncModel = (() => {
  const FIELDS = ["progress", "rate", "voice", "cloudVoice", "fontSize", "archived"];
  // Highlight colours, the same on the iPad and in the extension.
  const COLORS = ["yellow", "green", "blue", "pink"];
  // span: characters in a one-paragraph highlight; paragraphs: how many one highlight may cross;
  // context: the text kept on either side (prefix/suffix, for finding it again in a newer copy).
  const LIMITS = { id: 64, quote: 50000, note: 10000, span: 50000, paragraphs: 20000, context: 200, heading: 500 };
  const ID = /^[A-Za-z0-9_-]{1,64}$/;
  // Ids become keys of plain objects: never one of those an object already answers to ("__proto__"…).
  const own = (id) => typeof id === "string" && !(id in {});

  // Valid values only: a bad op from an old client is dropped rather than stored.
  function validValue(field, value) {
    if (field === "progress") return !!value && Number.isInteger(value.index) && value.index >= 0 && Number.isInteger(value.charIndex || 0) && (value.charIndex || 0) >= 0;
    if (field === "rate") return Number.isFinite(value) && value >= 0.5 && value <= 4;
    if (field === "fontSize") return Number.isFinite(value) && value >= 12 && value <= 40;
    if (field === "archived") return typeof value === "boolean";
    if (field === "voice" || field === "cloudVoice") return typeof value === "string" && value.length <= 200;
    return false;
  }
  function validMark(mark) {
    return !!mark && typeof mark.id === "string" && mark.id.length <= 64 && Number.isInteger(mark.index) && mark.index >= 0;
  }

  // A highlight: { id, item, index, start, endIndex?, end, quote, color, note, prefix?, suffix?, heading?,
  // createdAt, updatedAt }. It starts at character `start` of paragraph `index` and ends (exclusive) at
  // character `end` of paragraph `endIndex` (the same paragraph when there's no endIndex: what the iPad
  // makes). The extension's highlights may run across paragraphs; their quote is the paragraphs'
  // text joined by "\n", and prefix/suffix (a little text either side) and heading (the section it was
  // made in) let a newer copy of the article find it again. Offsets are in the item's paragraphs.
  const int = (v) => Number.isInteger(v) && v >= 0;
  const endIndexOf = (h) => (h.endIndex === undefined ? h.index : h.endIndex);
  const optText = (v, max) => v === undefined || (typeof v === "string" && v.length <= max);
  function validHighlight(h) {
    if (!h || typeof h.id !== "string" || !ID.test(h.id) || !int(h.index) || !int(h.start) || !int(h.end)) return false;
    const last = endIndexOf(h);
    if (!int(last) || last < h.index || last - h.index > LIMITS.paragraphs) return false;
    if (last === h.index && !(h.end > h.start && h.end - h.start <= LIMITS.span)) return false;
    return typeof h.quote === "string" && h.quote.length <= LIMITS.quote && COLORS.includes(h.color)
      && optText(h.note, LIMITS.note) && optText(h.prefix, LIMITS.context) && optText(h.suffix, LIMITS.context) && optText(h.heading, LIMITS.heading)
      && (h.createdAt === undefined || Number.isFinite(h.createdAt));
  }
  // Only the known fields are kept (so a client can't grow state.json with anything else). The
  // optional ones are stored only when they say something, so a one-paragraph highlight from the iPad
  // keeps its old shape.
  function cleanHighlight(h, item, updatedAt, device) {
    if (h.deleted) return { id: h.id, item, deleted: true, updatedAt, device };
    const out = { id: h.id, item, index: h.index, start: h.start, end: h.end, quote: h.quote, color: h.color, note: h.note || "", createdAt: Number.isFinite(h.createdAt) ? h.createdAt : updatedAt, updatedAt, device };
    if (endIndexOf(h) !== h.index) out.endIndex = h.endIndex;
    for (const key of ["prefix", "suffix", "heading"]) if (h[key]) out[key] = h[key];
    return out;
  }

  const empty = () => ({ bookmarks: {} });

  // Newer wins; on a tie the higher device name wins, so every server and device agrees.
  const newer = (a, b) => !a || (b && (b.updatedAt > a.updatedAt || (b.updatedAt === a.updatedAt && String(b.device || "") > String(a.device || ""))));

  // op: { book, field: "progress"|"rate"|…|"bookmark"|"highlight", value, updatedAt, device }
  // (`book` is the item's id: a book's or an article's.)
  // A bookmark or highlight op's value is the record; { id, deleted: true } removes it (kept as a
  // tombstone so an older copy replayed later can't bring it back).
  function applyOp(books, op) {
    if (!op || !own(op.book) || !ID.test(op.book) || !Number.isFinite(op.updatedAt)) return false;
    if ((op.field === "bookmark" || op.field === "highlight") && !(op.value && own(op.value.id))) return false;
    const state = books[op.book] || empty();
    if (op.field === "bookmark") {
      if (!validMark(op.value) && !(op.value && op.value.deleted && typeof op.value.id === "string")) return false;
      const entry = { ...op.value, updatedAt: op.updatedAt, device: op.device || "" };
      if (!newer(state.bookmarks[op.value.id], entry)) return false;
      state.bookmarks[op.value.id] = entry;
    } else if (op.field === "highlight") {
      const h = op.value;
      if (!validHighlight(h) && !(h && h.deleted && typeof h.id === "string" && ID.test(h.id))) return false;
      const entry = cleanHighlight(h, op.book, op.updatedAt, op.device || "");
      state.highlights = state.highlights || {};
      if (!newer(state.highlights[h.id], entry)) return false;
      state.highlights[h.id] = entry;
    } else {
      if (!FIELDS.includes(op.field) || !validValue(op.field, op.value)) return false;
      const entry = { value: op.value, updatedAt: op.updatedAt, device: op.device || "" };
      if (!newer(state[op.field], entry)) return false;
      state[op.field] = entry;
    }
    books[op.book] = state;
    return true;
  }

  // Merge two whole copies (the server's answer into the device's copy).
  function merge(local, remote) {
    const out = JSON.parse(JSON.stringify(local || {}));
    for (const [book, state] of Object.entries(remote || {})) {
      if (!own(book)) continue;
      const mine = out[book] || empty();
      for (const field of FIELDS) if (state[field] && newer(mine[field], state[field])) mine[field] = state[field];
      for (const [id, mark] of Object.entries(state.bookmarks || {})) if (newer(mine.bookmarks[id], mark)) mine.bookmarks[id] = mark;
      for (const [id, h] of Object.entries(state.highlights || {})) {
        mine.highlights = mine.highlights || {};
        if (newer(mine.highlights[id], h)) mine.highlights[id] = h;
      }
      out[book] = mine;
    }
    return out;
  }

  // Bookmarks to show: not deleted, in reading order.
  function bookmarks(state) {
    return Object.values((state && state.bookmarks) || {}).filter((b) => !b.deleted).sort((a, b) => a.index - b.index || (a.charIndex || 0) - (b.charIndex || 0));
  }
  // Highlights to show: not deleted, in reading order.
  function highlights(state) {
    return Object.values((state && state.highlights) || {}).filter((h) => !h.deleted).sort((a, b) => a.index - b.index || a.start - b.start || a.createdAt - b.createdAt);
  }
  const value = (state, field, fallback) => (state && state[field] ? state[field].value : fallback);

  return { FIELDS, COLORS, LIMITS, applyOp, merge, bookmarks, highlights, value, validValue, validHighlight, endIndexOf, empty };
})();
if (typeof module !== "undefined") module.exports = SyncModel;
