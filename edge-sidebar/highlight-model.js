// Pure helpers for highlights and notes in the Reader (books and saved web articles). Shared by the
// Reader, the side panel, the worker and tests.
// A highlight is anchored three ways, so it survives a new layout, the two-page spread and a copy of
// the article saved again: paragraph index + character offsets, the quoted text, and a little text on
// either side. Offsets are within the item's own paragraphs (a book's paragraph numbers, notes and all;
// note markers and bookmarks in the Reader are not part of the text). Record (HighlightStore):
// { id, itemId, color, note, index, start, endIndex, end, text, prefix, suffix, heading, createdAt, updatedAt }
// `var`: see listen-model.js.
var HighlightModel = (() => {
  const COLORS = ["yellow", "green", "blue", "pink"];
  const COLOR_NAMES = { yellow: "Yellow", green: "Green", blue: "Blue", pink: "Pink" };
  const CONTEXT = 32;          // characters kept on either side of the quote, to find it again
  const NOTEBOOK = "Highlights";
  const MAX_NOTE = 4000;

  // Paragraphs are seen as one text joined by "\n": a highlight may run across paragraphs.
  function offsetOf(lengths, index, charIndex = 0) {
    let n = 0;
    for (let i = 0; i < index && i < lengths.length; i++) n += lengths[i] + 1;
    return n + Math.max(0, charIndex);
  }
  function locate(lengths, offset) {
    let left = Math.max(0, offset);
    for (let i = 0; i < lengths.length; i++) {
      if (left <= lengths[i]) return { index: i, charIndex: left };
      left -= lengths[i] + 1;
    }
    const last = Math.max(0, lengths.length - 1);
    return { index: last, charIndex: lengths[last] || 0 };
  }
  const lengthsOf = (paragraphs) => (paragraphs || []).map((p) => String(p || "").length);
  const endIndexOf = (h) => (Number.isFinite(h.endIndex) ? h.endIndex : h.index);

  function newId(now = Date.now()) { return `h${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`; }

  // A highlight from a selection { index, start, endIndex, end }. The ends are trimmed of spaces;
  // nothing but spaces gives null. heading: the chapter or section it is in (for Notes and sync).
  function make(paragraphs, itemId, sel, color = "yellow", now = Date.now(), heading = "") {
    const lengths = lengthsOf(paragraphs);
    const joined = (paragraphs || []).join("\n");
    let a = offsetOf(lengths, sel.index, sel.start), b = offsetOf(lengths, Number.isFinite(sel.endIndex) ? sel.endIndex : sel.index, sel.end);
    if (b < a) [a, b] = [b, a];
    a = Math.max(0, Math.min(a, joined.length)); b = Math.max(0, Math.min(b, joined.length));
    while (a < b && /\s/.test(joined[a])) a++;
    while (b > a && /\s/.test(joined[b - 1])) b--;
    if (b <= a) return null;
    const from = locate(lengths, a), to = locate(lengths, b);
    return {
      id: newId(now), itemId, color: COLORS.includes(color) ? color : COLORS[0], note: "",
      index: from.index, start: from.charIndex, endIndex: to.index, end: to.charIndex,
      text: joined.slice(a, b), prefix: joined.slice(Math.max(0, a - CONTEXT), a), suffix: joined.slice(b, b + CONTEXT),
      heading: String(heading || ""), createdAt: now, updatedAt: now,
    };
  }

  // Characters two strings share from the end of `a` and the start of `b` (how well the context matches).
  function tailMatch(a, b) { let n = 0; while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++; return n; }
  function headMatch(a, b) { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; }

  // Where a highlight is in these paragraphs: its offsets when the quoted text is still there; else the
  // occurrence of the quote whose surrounding text matches best (nearest the old place on a tie).
  // { index, start, endIndex, end, moved } or null when the quote is gone (an orphan: listed, not drawn).
  function anchor(paragraphs, h) {
    if (!h || !h.text) return null;
    const lengths = lengthsOf(paragraphs);
    const joined = (paragraphs || []).join("\n");
    const a = offsetOf(lengths, h.index, h.start), b = offsetOf(lengths, endIndexOf(h), h.end);
    const at = (s, moved) => { const from = locate(lengths, s), to = locate(lengths, s + h.text.length); return { index: from.index, start: from.charIndex, endIndex: to.index, end: to.charIndex, moved }; };
    if (h.index < lengths.length && b - a === h.text.length && joined.slice(a, b) === h.text) return at(a, false);
    let best = -1, bestScore = -1;
    for (let s = joined.indexOf(h.text); s >= 0; s = joined.indexOf(h.text, s + 1)) {
      const score = tailMatch(joined.slice(Math.max(0, s - CONTEXT), s), h.prefix || "") + headMatch(joined.slice(s + h.text.length, s + h.text.length + CONTEXT), h.suffix || "");
      if (score > bestScore || (score === bestScore && Math.abs(s - a) < Math.abs(best - a))) { best = s; bestScore = score; }
    }
    return best >= 0 ? at(best, true) : null;
  }

  // Reading order.
  const sorted = (list) => (list || []).slice().sort((x, y) => x.index - y.index || x.start - y.start || x.createdAt - y.createdAt);

  // The part of a placed highlight inside paragraph i: [start, end) or null.
  function partIn(placed, i, length) {
    if (!placed || i < placed.index || i > endIndexOf(placed)) return null;
    const s = i === placed.index ? placed.start : 0;
    const e = i === endIndexOf(placed) ? placed.end : length;
    return e > s ? [s, e] : null;
  }
  // The highlight under a character (the most recent one when they overlap). placed: [{ h, at }].
  function hit(placed, lengths, index, charIndex) {
    const pos = offsetOf(lengths, index, charIndex);
    let found = null;
    for (const p of placed || []) {
      if (!p.at) continue;
      const a = offsetOf(lengths, p.at.index, p.at.start), b = offsetOf(lengths, endIndexOf(p.at), p.at.end);
      if (pos >= a && pos < b && (!found || p.h.createdAt >= found.h.createdAt)) found = p;
    }
    return found;
  }

  const cleanNote = (text) => String(text || "").replace(/\r\n?/g, "\n").trim().slice(0, MAX_NOTE);
  function edit(h, patch, now = Date.now()) {
    const next = { ...h, updatedAt: now };
    if (patch && COLORS.includes(patch.color)) next.color = patch.color;
    if (patch && "note" in patch) next.note = cleanNote(patch.note);
    return next;
  }

  // A short line for lists: the quote, cut at a word near `max` characters.
  function snippet(text, max = 160) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    return t.length > max ? t.slice(0, max).replace(/\s+\S*$/, "") + "…" : t;
  }

  // ── Send to Notes ──
  // The note for an item's highlights, in the Notes editor's Markdown: a title, where it's from, then
  // each quote as a quote block with its note under it, grouped under the chapter or heading it's in.
  // source: { title, url, site, author, kind: "web" | "file", related? }; highlights: sorted, each with `section`
  // (the heading it's under now) or its stored `heading`.
  function noteText(source, highlights, now = Date.now(), locale = "en-US") {
    const s = source || {};
    const lines = [`# ${oneLine(s.title) || "Untitled"}`, ""];
    const url = /^https?:\/\//i.test(s.url || "") ? s.url : "";
    if (url) lines.push(`[${oneLine(s.site) || hostOf(url) || url}](${url})`);
    else if (s.author) lines.push(oneLine(s.author));
    const count = (highlights || []).length;
    let date = "";
    try { date = new Date(now).toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" }); } catch {}
    lines.push(`${count} ${count === 1 ? "highlight" : "highlights"}${date ? ` · updated ${date}` : ""}`);
    if (s.related) lines.push(oneLine(s.related)); // e.g. "Bookmarks: “…” in the Bookmarks notebook"
    let section = null;
    for (const h of highlights || []) {
      const head = oneLine(h.section !== undefined ? h.section : h.heading);
      if (head && head !== section) { lines.push("", `## ${head}`); }
      section = head || section;
      lines.push("");
      for (const part of String(h.text || "").split("\n").map(oneLine).filter(Boolean)) lines.push(`> ${part}`);
      const note = cleanNote(h.note);
      if (note) { lines.push(""); for (const line of note.split("\n")) lines.push(line); }
    }
    return lines.join("\n") + "\n";
  }
  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();
  function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } }

  return { COLORS, COLOR_NAMES, CONTEXT, NOTEBOOK, MAX_NOTE, offsetOf, locate, lengthsOf, endIndexOf, make, anchor, sorted, partIn, hit, edit, cleanNote, snippet, noteText };
})();
if (typeof module !== "undefined") module.exports = HighlightModel;
