// Inspection keywords (KeywordsModel): distinctive words against your other books, key phrases,
// names, where they cluster, and the structure view (chapter lengths). Never summaries.
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("./search-index.js");
const K = require("./keywords-model.js");

const BOOK = [
  "Part One",
  "Anders Ericsson studied violinists at the Berlin Academy of Music for years.",
  "Deliberate practice, he found, is effortful and planned. Deliberate practice needs feedback.",
  "The violinists who practised most became the best. Anders Ericsson called it deliberate practice.",
  "Part Two",
  "Chess players show the same pattern; deliberate practice again explains mastery.",
  "Talent matters less than people think, Ericsson said. The Berlin Academy of Music agreed.",
  "Mental representations grow with deliberate practice and feedback.",
];
const OTHER = [
  "People think talent is everything. Talent, talent, talent.",
  "Practice is good, but people forget the feedback.",
  "Mastery takes time, people say.",
];
const toc = [{ index: 0, title: "Part One", level: 1 }, { index: 4, title: "Part Two", level: 1 }];

test("words: used more here than in your other books, ranked by log-likelihood, with clusters", () => {
  const ix = S.build({ id: "b", paragraphs: BOOK });
  const bg = K.background([ix, S.build({ id: "o", paragraphs: OTHER })], "b");
  const kw = K.inspect({ paragraphs: BOOK, toc }, ix, bg);
  const terms = kw.words.map((w) => w.term);
  assert.ok(terms.includes("deliberate") && terms.includes("Ericsson"), terms.join(","));
  assert.ok(!terms.includes("talent") && !terms.includes("people"), "words the other books use as much are left out");
  const d = kw.words.find((w) => w.term === "deliberate");
  assert.equal(d.count, 5);
  assert.deepEqual(d.sections.map((s) => [s.title, s.count]), [["Part One", 2], ["Part Two", 2]]);
  assert.ok(kw.background);
  for (let i = 1; i < kw.words.length; i++) assert.ok(kw.words[i - 1].score >= kw.words[i].score);
});

test("words without other books: frequent words spread over many paragraphs", () => {
  const ix = S.build({ id: "b", paragraphs: BOOK });
  const kw = K.inspect({ paragraphs: BOOK, toc }, ix, null);
  assert.equal(kw.background, false);
  assert.equal(kw.words[0].term, "deliberate");
});

test("phrases: recurring runs of content words; a pair inside a longer phrase isn't listed twice", () => {
  const ph = K.phrases(BOOK);
  const terms = ph.map((p) => p.term);
  assert.equal(terms[0], "deliberate practice");
  assert.equal(ph[0].count, 5);
  assert.ok(terms.includes("Berlin Academy") || terms.includes("Anders Ericsson"), terms.join(","));
  assert.ok(!terms.some((t) => /\b(the|of|and)\b/i.test(t)), "phrases never start, end or run through stopwords");
});

test("names: capitalised runs seen more than once, not sentence-initial common words", () => {
  const n = K.names(BOOK).map((x) => x.term);
  assert.ok(n.includes("Anders Ericsson"), n.join(","));
  assert.ok(n.includes("Berlin Academy of Music"), n.join(","));
  assert.ok(!n.includes("Deliberate") && !n.includes("The") && !n.includes("Talent"), n.join(","));
});

test("structure: contents with each part's words and share; a chapter includes its sections", () => {
  const st = K.structure([{ index: 0, title: "One", level: 1 }, { index: 1, title: "One.a", level: 2 }, { index: 2, title: "Two", level: 1 }], ["a b", "c d e f", "g h i j"]);
  assert.deepEqual(st.map((s) => [s.title, s.words]), [["One", 6], ["One.a", 4], ["Two", 4]]);
  assert.equal(Math.round(st[0].share * 100), 60);
  assert.deepEqual(K.structure([], ["a b c"]), [{ title: "Whole text", level: 1, index: 0, words: 3, share: 1 }]);
});

test("clusters and section lookup", () => {
  const sections = K.sectionsOf(toc, BOOK.length);
  assert.equal(K.sectionAt(sections, 3), 0);
  assert.equal(K.sectionAt(sections, 4), 1);
  assert.deepEqual(K.clusters([1, 2, 5], sections).map((c) => c.title), ["Part One", "Part Two"]);
  assert.ok(K.g2(10, 100, 1, 1000) > K.g2(2, 100, 1, 1000));
});

test("scope: keywords come only from the scope's paragraphs, against the rest of the book; places kept", () => {
  const book = [
    "Chapter 1", "Violinists practise scales; violinists keep diaries; violinists play daily.", "Violinists and their teachers discuss violinists' habits.", "Violinists again.",
    "Chapter 2", "Chess players study openings; chess players review games; chess openings matter.", "Chess players and chess openings, chess again.", "Chess players play chess openings.",
  ];
  const { part, rest } = K.splitScope(book, [[4, 8]]);
  assert.equal(part.length, book.length);
  assert.equal(part[1], "");
  assert.equal(part[5], book[5]);
  assert.equal(rest[5], "");
  const r = K.inspectScope({ id: "b", paragraphs: book, toc: [{ index: 0, title: "Chapter 1", level: 1 }, { index: 4, title: "Chapter 2", level: 1 }] }, [[4, 8]]);
  const terms = r.words.map((w) => w.term);
  assert.ok(r.scoped && r.background);
  assert.ok(terms.includes("chess"), terms.join());
  assert.ok(!terms.some((t) => /violin/.test(t)), "nothing from outside the scope");
  assert.ok(r.words.every((w) => w.sections.every((s) => s.index === 4)), "clusters inside the scope");
  assert.ok(r.phrases.every((p) => !/violin/i.test(p.term)));
});
