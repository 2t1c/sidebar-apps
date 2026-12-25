// Find in the book: the literal phrase you typed, in reading order, for the Reader's Search panel
// (reader-search.js). Case, accents and đ are folded like SearchIndex.fold (so "cafe" finds "Café" and
// "duong" finds "Đường"); runs of spaces and line breaks count as one space, so a phrase can cross a
// line break inside a paragraph (never two paragraphs). No stemming, no ranking: the phrase itself.
// Matches don't overlap (like the browser's find): "aa" in "aaaa" is found twice.
// Offsets are characters in the paragraph's own text, the same ones highlights and Listen use.
// Pure; shared by the Reader and tests. `var`, so the Reader finds it as window.BookSearchModel.
var BookSearchModel = (() => {
  const KEEP = 10000;      // matches kept for the list and Enter (the total is counted in full)
  const SHOW = 300;        // matches drawn in the list
  // The same folding as SearchIndex.fold (search-index.js), one character at a time so every folded
  // character can point back at the character it came from.
  const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[đĐ]/g, "d").toLowerCase();
  const cache = new Map();
  const foldChar = (ch) => { let f = cache.get(ch); if (f === undefined) { f = fold(ch); cache.set(ch, f); } return f; };
  const isSpace = (c) => c === 32 || (c >= 9 && c <= 13) || c === 160 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;

  // A text folded, with spaces collapsed: { s, map } where map[k] is the index in `text` that s[k] came from.
  function foldText(text) {
    const t = String(text || "");
    const n = t.length;
    let map = new Int32Array(n + 1);
    let out = "", k = 0, space = false, chunk = 0;
    const parts = [];
    for (let i = 0; i < n; i++) {
      const c = t.charCodeAt(i);
      if (isSpace(c)) {
        if (space) continue;
        space = true;
        out += " "; map[k++] = i;
      } else {
        space = false;
        if (c < 128) { out += c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : t[i]; map[k++] = i; }
        else {
          const f = foldChar(t[i]);
          if (k + f.length >= map.length) { const bigger = new Int32Array(map.length * 2 + f.length); bigger.set(map); map = bigger; }
          for (let j = 0; j < f.length; j++) map[k++] = i;
          out += f;
        }
      }
      if (++chunk === 4096) { parts.push(out); out = ""; chunk = 0; }
    }
    parts.push(out);
    return { s: parts.join(""), map: map.subarray(0, k) };
  }
  // What the phrase is matched as: folded, spaces collapsed, trimmed ("" finds nothing).
  const queryOf = (q) => foldText(q).s.trim();

  // The book's text, folded once (lazily, a paragraph at a time) and kept for every search after.
  function prepare(paragraphs) { return { paragraphs: paragraphs || [], folded: new Array((paragraphs || []).length) }; }
  // Whether a prepared text is still the item's (the paragraphs weren't replaced: OCR, a book sync).
  const fresh = (prep, paragraphs) => !!prep && prep.paragraphs === paragraphs && prep.folded.length === (paragraphs || []).length;
  function foldedAt(prep, i) { let f = prep.folded[i]; if (!f) f = prep.folded[i] = foldText(prep.paragraphs[i]); return f; }

  // Every match of the phrase: { query, total, results: [{ index, start, end }] } in reading order;
  // results stops at `keep`, total counts them all.
  function find(prep, q, keep = KEEP) {
    const query = queryOf(q);
    const out = { query, total: 0, results: [] };
    if (!query || !prep) return out;
    for (let i = 0; i < prep.paragraphs.length; i++) {
      const { s, map } = foldedAt(prep, i);
      if (s.length < query.length) continue;
      for (let k = s.indexOf(query); k >= 0; k = s.indexOf(query, k + query.length)) {
        out.total++;
        if (out.results.length >= keep) continue;
        const last = map[k + query.length - 1];
        // The match ends where the next folded character starts (so marks dropped by folding, like a
        // separate accent, stay with their letter); a letter that folded to several keeps its whole self.
        let end = k + query.length < s.length ? map[k + query.length] : prep.paragraphs[i].length;
        if (end <= last) end = last + 1;
        out.results.push({ index: i, start: map[k], end });
      }
    }
    return out;
  }

  // A short line around a match: { before, match, after }, cut at a word and marked "…" where cut.
  function snippet(text, start, end, before = 40, after = 70) {
    const t = String(text || "");
    const flat = (s) => s.replace(/\s+/g, " ");
    let a = Math.max(0, start - before), b = Math.min(t.length, end + after);
    if (a > 0) { const sp = t.slice(a, start).search(/\s/); if (sp >= 0 && a + sp + 1 < start) a += sp + 1; }
    if (b < t.length) { const tail = t.slice(end, b); const sp = tail.search(/\s\S*$/); if (sp > 0) b = end + sp; }
    const pre = flat(t.slice(a, start)), post = flat(t.slice(end, b));
    return { before: a > 0 ? `…${pre}` : pre.trimStart(), match: flat(t.slice(start, end)), after: b < t.length ? `${post.trimEnd()}…` : post.trimEnd() };
  }

  // The section a paragraph is in: the last contents entry at or before it (ListenModel.sectionAt).
  function sectionAt(toc, index) {
    let hit = null;
    for (const t of toc || []) if (t && t.index <= index && (!hit || t.index >= hit.index)) hit = t;
    return hit;
  }
  // Results in runs under their section: [{ section, items }] (section null before the first entry).
  function group(results, toc) {
    const out = [];
    const list = (toc || []).filter((t) => t && Number.isFinite(t.index)).sort((x, y) => x.index - y.index);
    for (const r of results || []) {
      const s = list.length ? sectionAt(list, r.index) : null;
      const last = out[out.length - 1];
      if (last && last.section === s) last.items.push(r); else out.push({ section: s, items: [r] });
    }
    return out;
  }
  // How many sections the (kept) matches are in.
  const chapters = (groups) => new Set(groups.map((g) => g.section)).size;
  // "23 matches in 6 chapters", "1 match", "3 of 23 matches in 6 chapters".
  function summary(total, sections, noun = "chapter", current = -1) {
    if (!total) return "";
    const head = current >= 0 ? `${current + 1} of ${total} ${total === 1 ? "match" : "matches"}` : `${total} ${total === 1 ? "match" : "matches"}`;
    return sections > 0 ? `${head} in ${sections} ${sections === 1 ? noun : `${noun}s`}` : head;
  }
  // The first match at or after a place (for the first Enter), else the first one.
  function firstFrom(results, index, charIndex = 0) {
    const k = (results || []).findIndex((r) => r.index > index || (r.index === index && r.start >= charIndex));
    return k >= 0 ? k : 0;
  }
  // The next (dir 1) or previous (dir −1) match, round the end; -1 before any is chosen.
  function step(count, current, dir, from = 0) {
    if (!count) return -1;
    if (current < 0) return dir > 0 ? from % count : (from - 1 + count) % count;
    return (current + dir + count) % count;
  }

  return { KEEP, SHOW, fold, foldText, queryOf, prepare, fresh, find, snippet, sectionAt, group, chapters, summary, firstFrom, step };
})();
if (typeof module !== "undefined") module.exports = BookSearchModel;
