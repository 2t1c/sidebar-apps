// Find in the book (BookSearchModel): folding like SearchIndex.fold, a literal phrase across spaces and
// line breaks, offsets back in the paragraph's own text, snippets, overlapping matches, an empty query,
// grouping by chapter, the summary line, Enter's order, and a very long book staying fast.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./book-search-model.js");
const SearchIndex = require("./search-index.js");

const hits = (paragraphs, q) => M.find(M.prepare(paragraphs), q).results.map((r) => paragraphs[r.index].slice(r.start, r.end));

test("folds case, accents and đ the same way as SearchIndex.fold", () => {
  for (const s of ["Café", "ĐƯỜNG phố", "Ångström", "naïve", "Tiếng Việt có dấu", "ÉCOLE", "đ Đ"]) assert.equal(M.fold(s), SearchIndex.fold(s));
  // One character at a time gives the same text as the whole string (spaces aside).
  for (const s of ["Tiếng Việt có dấu", "Café crème", "été"]) assert.equal(M.foldText(s).s, SearchIndex.fold(s));
  assert.deepEqual(hits(["She sat in the Café, then the CAFE."], "cafe"), ["Café", "CAFE"]);
  assert.deepEqual(hits(["Con đường này dài.", "Đường phố Sài Gòn."], "duong"), ["đường", "Đường"]);
  assert.deepEqual(hits(["Con đường này dài."], "ĐƯỜNG"), ["đường"]);
  assert.deepEqual(hits(["Tiếng Việt rất hay."], "tieng viet"), ["Tiếng Việt"]);
});

test("a separate accent mark stays with its letter", () => {
  const p = ["The café opened."]; // é written as e + combining acute
  const [r] = M.find(M.prepare(p), "café").results;
  assert.equal(p[0].slice(r.start, r.end), "café");
});

test("a phrase matches literally, across spaces and line breaks inside a paragraph, never across paragraphs", () => {
  const p = ["The memory\npalace is old.", "A memory  \t palace again.", "Memory", "palace"];
  assert.deepEqual(hits(p, "memory palace"), ["memory\npalace", "memory  \t palace"]);
  assert.deepEqual(hits(p, "  Memory   PALACE  "), ["memory\npalace", "memory  \t palace"]);
  // Literal: no stemming, no reordering, punctuation counts.
  assert.deepEqual(hits(["practising practice practices"], "practice"), ["practice", "practice"]);
  assert.equal(M.find(M.prepare(["palace memory"]), "memory palace").total, 0);
  assert.deepEqual(hits(["Well, then. Well then."], "well, then"), ["Well, then"]);
});

test("offsets point into the paragraph's own text (highlights and Listen use the same ones)", () => {
  const p = ["Đây là\n\nmột câu.", "x"];
  const [r] = M.find(M.prepare(p), "la mot").results;
  assert.deepEqual([r.index, r.start, r.end], [0, 4, 11]);
  assert.equal(p[0].slice(r.start, r.end), "là\n\nmột");
});

test("matches don't overlap, and come in reading order", () => {
  assert.deepEqual(M.find(M.prepare(["aaaa"]), "aa").results.map((r) => r.start), [0, 2]);
  assert.deepEqual(M.find(M.prepare(["aaa"]), "aa").results.map((r) => r.start), [0]);
  const res = M.find(M.prepare(["b a", "a", "c a a"]), "a").results.map((r) => [r.index, r.start]);
  assert.deepEqual(res, [[0, 2], [1, 0], [2, 2], [2, 4]]);
});

test("an empty query (or only spaces) finds nothing", () => {
  for (const q of ["", "   ", "\n\t", null, undefined]) assert.deepEqual(M.find(M.prepare(["a b c"]), q), { query: "", total: 0, results: [] });
  assert.deepEqual(M.find(M.prepare([]), "a").results, []);
});

test("results stop at keep; the total counts every match", () => {
  const p = Array.from({ length: 50 }, () => "the the the");
  const r = M.find(M.prepare(p), "the", 20);
  assert.equal(r.total, 150);
  assert.equal(r.results.length, 20);
});

test("snippets: the words around the match, cut at a word, … only where cut", () => {
  const text = "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty.";
  const at = text.indexOf("ten");
  const s = M.snippet(text, at, at + 3, 20, 25);
  assert.equal(s.match, "ten");
  assert.ok(s.before.startsWith("…") && s.before.endsWith("nine "), s.before);
  assert.ok(s.after.endsWith("…") && s.after.startsWith(" eleven"), s.after);
  // Whole words only at the cut ends.
  const words = new Set(text.replace(/\./g, "").split(" "));
  for (const w of s.before.replace("…", "").trim().split(" ")) assert.ok(words.has(w), w);
  for (const w of s.after.replace("…", "").trim().split(" ")) assert.ok(words.has(w), w);
  // At the start and the end of a paragraph: nothing cut, no ….
  const first = M.snippet("Memory palaces work.", 0, 6);
  assert.deepEqual(first, { before: "", match: "Memory", after: " palaces work." });
  const last = M.snippet("They work, memory palaces.", 18, 25);
  assert.deepEqual(last, { before: "They work, memory ", match: "palaces", after: "." });
  // Line breaks show as spaces.
  assert.deepEqual(M.snippet("a\nb\nc", 2, 3), { before: "a ", match: "b", after: " c" });
});

test("grouped under their chapter, in reading order; the summary line", () => {
  const toc = [{ index: 2, title: "Two" }, { index: 0, title: "One" }, { index: 5, title: "Three" }];
  const results = [{ index: 1 }, { index: 1 }, { index: 3 }, { index: 6 }].map((r, k) => ({ ...r, start: k, end: k + 1 }));
  const g = M.group(results, toc);
  assert.deepEqual(g.map((x) => [x.section && x.section.title, x.items.length]), [["One", 2], ["Two", 1], ["Three", 1]]);
  assert.equal(M.chapters(g), 3);
  assert.deepEqual(M.group([{ index: 0 }], []).map((x) => x.section), [null]);
  assert.equal(M.summary(23, 6), "23 matches in 6 chapters");
  assert.equal(M.summary(1, 1), "1 match in 1 chapter");
  assert.equal(M.summary(4, 0), "4 matches");
  assert.equal(M.summary(4, 2, "section"), "4 matches in 2 sections");
  assert.equal(M.summary(23, 6, "chapter", 2), "3 of 23 matches in 6 chapters");
  assert.equal(M.summary(0, 0), "");
});

test("Enter goes to the first match after where you are, then on, round the end; ↑ goes back", () => {
  const r = [{ index: 1, start: 5 }, { index: 3, start: 0 }, { index: 3, start: 9 }, { index: 8, start: 2 }];
  assert.equal(M.firstFrom(r, 0, 0), 0);
  assert.equal(M.firstFrom(r, 3, 4), 2);
  assert.equal(M.firstFrom(r, 9, 0), 0); // past the last: back to the first
  assert.equal(M.step(4, -1, 1, 2), 2);
  assert.equal(M.step(4, -1, -1, 2), 1);
  assert.equal(M.step(4, -1, -1, 0), 3);
  assert.equal(M.step(4, 3, 1), 0);
  assert.equal(M.step(4, 0, -1), 3);
  assert.equal(M.step(0, -1, 1), -1);
});

test("a very long book stays fast: folding once, then each search", () => {
  // 30,000 paragraphs, about 4.6 million characters, with Vietnamese and accented text mixed in.
  const base = ["The memory palace is an old trick for remembering long lists of things in order.", "Người ta đi trên con đường dài, nghĩ về những điều đã học.", "Café culture spread across Europe; people argued in coffee houses."];
  const paragraphs = Array.from({ length: 30000 }, (_, i) => `${base[i % 3]} ${base[(i + 1) % 3]} Paragraph ${i}.`);
  const prep = M.prepare(paragraphs);
  let t0 = performance.now();
  const first = M.find(prep, "con đường");
  const firstMs = performance.now() - t0;
  t0 = performance.now();
  const again = M.find(prep, "memory palace");
  const againMs = performance.now() - t0;
  t0 = performance.now();
  const many = M.find(prep, "e");
  const manyMs = performance.now() - t0;
  console.log(`# long book: ${paragraphs.length} paragraphs, ${paragraphs.reduce((n, p) => n + p.length, 0)} chars; first search (folds the book) ${firstMs.toFixed(0)} ms, next search ${againMs.toFixed(0)} ms, "e" (${many.total} matches) ${manyMs.toFixed(0)} ms`);
  assert.equal(first.total, 20000);
  assert.equal(again.total, 20000);
  assert.equal(many.results.length, M.KEEP);
  // Wide limits on purpose: this runs beside browser suites on a loaded machine (measured alone:
  // about 160 ms, 4 ms and 9 ms). It guards against the search going quadratic, not against noise.
  assert.ok(firstMs < 8000, `first search ${firstMs} ms`);
  assert.ok(againMs < 2000, `next search ${againMs} ms`);
  assert.ok(manyMs < 3000, `"e" ${manyMs} ms`);
});

test("fresh: a prepared text is rebuilt when the paragraphs are replaced (round 2 fix L6)", () => {
  const paras = ["One memory palace.", "Two."];
  const prep = M.prepare(paras);
  assert.equal(M.fresh(prep, paras), true);
  assert.equal(M.fresh(null, paras), false);
  assert.equal(M.fresh(prep, ["One memory palace.", "Two."]), false); // a new array (OCR, a sync)
  const grown = paras.slice(); grown.push("Three memory palace.");
  assert.equal(M.fresh(prep, grown), false);
  assert.equal(M.find(M.prepare(grown), "memory palace").total, 2);
});
