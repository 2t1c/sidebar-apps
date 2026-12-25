// Research mode's full-text index (SearchIndex): tokens and stems, BM25 across sources, phrase,
// two-part and heading boosts, marks, occurrences and snippets, and speed on a big book.
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("./search-index.js");

const A = {
  id: "a",
  paragraphs: [
    "Chapter One: Practice",
    "Deliberate practice is what separates experts from the rest of us, the violinists showed.",
    "Talent is often invoked, but the studies point to practice and feedback instead of talent alone.",
    "The weather in Berlin was cold that winter.",
    "Practice, practice, practice.",
  ],
};
const B = {
  id: "b",
  paragraphs: [
    "Talent: a gift you are born with, some say.",
    "Hours of practice matter more than talent when it comes to mastery.",
    "Nothing here about the subject at all, only cooking and gardens.",
  ],
};

test("stems: Porter forms fold together; stopwords, case and accents ignored", () => {
  assert.equal(S.stem("practicing"), S.stem("practice"));
  assert.equal(S.stem("Practiced"), S.stem("practices"));
  assert.equal(S.stem("connected"), "connect");
  assert.equal(S.stem("connection"), "connect");
  assert.equal(S.stem("Talents"), "talent");
  assert.equal(S.stem("ponies"), "poni");
  assert.equal(S.stem("caresses"), "caress");
  assert.equal(S.stem("relational"), "relat");
  assert.equal(S.stem("café"), S.stem("cafe"));
  assert.deepEqual(S.stems("The practice of the masters"), ["practic", "master"]);
  assert.ok(S.isStop("The") && S.isStop("would") && !S.isStop("talent"));
});

test("tokens keep their places in the text", () => {
  const t = S.tokens("Deliberate practice, slowly.");
  assert.deepEqual(t.map((x) => [x.word, x.start, x.end]), [["Deliberate", 0, 10], ["practice", 11, 19], ["slowly", 21, 27]]);
});

test("build: postings, lengths, display forms; hash changes with the text", () => {
  const ix = S.build(A);
  assert.equal(ix.n, 5);
  assert.equal(ix.lens.length, 5);
  assert.deepEqual(S.countOf(ix, "practic"), { tf: 6, df: 4 });
  assert.equal(ix.forms.practic, "practice");
  assert.equal(ix.forms.berlin, "Berlin");
  assert.notEqual(S.hash(A.paragraphs), S.hash([...A.paragraphs.slice(0, 4), "Practice!"]));
  assert.equal(S.hash(A.paragraphs), S.build({ ...A }).hash);
  // Plain data: survives a JSON round trip (IndexedDB keeps it as it is).
  assert.deepEqual(JSON.parse(JSON.stringify(ix)).terms.talent, ix.terms.talent);
});

test("search: BM25 across sources, two-part questions favour paragraphs with both parts", () => {
  const ixs = [S.build(A), S.build(B)];
  const r = S.search(ixs, { groups: [{ alts: ["practice"] }, { alts: ["talent"] }], hints: ["connect"] });
  assert.equal(r.bySource.a[0].index, 2); // practice and talent together
  assert.equal(r.bySource.b[0].index, 1);
  assert.ok(!r.bySource.b.some((h) => h.index === 2)); // nothing about it
  assert.equal(r.all[0].groups, 2);
  // All sources ranked together, best first.
  for (let i = 1; i < r.all.length; i++) assert.ok(r.all[i - 1].score >= r.all[i].score);
  // Only some sources searched.
  assert.deepEqual(Object.keys(S.search(ixs, { groups: [{ alts: ["talent"] }] }, { sources: ["b"] }).bySource), ["b"]);
});

test("search: a multi-word term needs every word, and the exact phrase scores higher", () => {
  const ix = S.build({ id: "c", paragraphs: ["Deliberate practice works.", "Practice is deliberate when planned, they said of it.", "Practice alone."] });
  const text = (id, d) => ["Deliberate practice works.", "Practice is deliberate when planned, they said of it.", "Practice alone."][d];
  const r = S.search([ix], { groups: [{ alts: ["deliberate practice"] }] }, { text });
  assert.deepEqual(r.bySource.c.map((h) => h.index), [0, 1]);
  assert.ok(S.hasPhrase("the practice of medicine", S.stems("practice medicine")));
  assert.ok(!S.hasPhrase("practice, and then, much later, medicine was studied", S.stems("practice medicine")));
});

test("search: synonyms and an author's own phrases count for that source only", () => {
  const ixs = [S.build(A), S.build(B)];
  const q = { groups: [{ alts: ["mastery"], perSource: { a: ["violinists"] } }] };
  const r = S.search(ixs, q);
  assert.deepEqual(r.bySource.a.map((h) => h.index), [1]);
  assert.deepEqual(r.bySource.b.map((h) => h.index), [1]);
});

test("search: a heading with the term lifts its section's paragraphs; one-liners count less", () => {
  const paragraphs = ["Talent", "Some think talent is innate.", "Elsewhere", "Some think talent is innate."];
  const ix = S.build({ id: "h", paragraphs });
  const sections = () => [{ index: 0, title: "Talent" }, { index: 2, title: "Elsewhere" }];
  const r = S.search([ix], { groups: [{ alts: ["talent"] }] }, { sections });
  assert.equal(r.bySource.h[0].index, 1);
  assert.ok(r.bySource.h.find((h) => h.index === 0).score < r.bySource.h.find((h) => h.index === 3).score);
});

test("hints alone never make a hit; nothing to search gives nothing", () => {
  const r = S.search([S.build(A)], { groups: [{ alts: ["violinists"] }], hints: ["weather"] });
  assert.deepEqual(r.bySource.a.map((h) => h.index), [1]);
  assert.deepEqual(S.search([S.build(A)], { groups: [{ alts: ["the of"] }] }).all, []);
  assert.deepEqual(S.search([S.build(A)], null).all, []);
});

test("marks, occurrences and snippets", () => {
  const q = { groups: [{ alts: ["practice"] }, { alts: ["talent"] }] };
  const t2 = A.paragraphs[2];
  assert.deepEqual(S.marks(t2, q).map(([a, b]) => t2.slice(a, b)), ["Talent", "practice", "talent"]);
  const occ = S.occurrences(A.paragraphs, "practice");
  assert.equal(occ.length, 6);
  assert.deepEqual(occ[0], { index: 0, start: 13, end: 21 });
  assert.equal(A.paragraphs[4].slice(occ[3].start, occ[3].end), "Practice");
  const phrase = S.occurrences(["Deliberate practice, and deliberate   practice again; practice deliberate."], "deliberate practice");
  assert.equal(phrase.length, 2);
  const long = `${"word ".repeat(100)}practice ${"tail ".repeat(100)}`;
  const snip = S.snippet(long, [[500, 508]], 120);
  assert.ok(snip.includes("practice") && snip.startsWith("…") && snip.endsWith("…") && snip.length <= 124);
  assert.equal(S.snippet("Short one.", [], 120), "Short one.");
});

test("speed: a 7,200-paragraph book indexes and searches quickly", () => {
  const words = "practice talent memory habit focus skill brain learning study expert violin chess sleep attention motivation".split(" ");
  const paragraphs = Array.from({ length: 7200 }, (_, i) => Array.from({ length: 60 }, (_, k) => words[(i * 7 + k * 13) % words.length] + (k % 9 === 0 ? "s" : "")).join(" ") + ".");
  const t0 = Date.now();
  const ix = S.build({ id: "big", paragraphs });
  const built = Date.now() - t0;
  const t1 = Date.now();
  const r = S.search([ix], { groups: [{ alts: ["practice"] }, { alts: ["talent"] }] });
  const searched = Date.now() - t1;
  assert.equal(r.bySource.big.length, 12);
  assert.ok(built < 4000, `built in ${built} ms`);
  assert.ok(searched < 500, `searched in ${searched} ms`);
});

test("scope: only paragraphs in a source's ranges are found; other sources stay whole; no re-index", () => {
  const ia = S.build(A), ib = S.build(B);
  const q = { groups: [{ alts: ["practice"] }] };
  const whole = S.search([ia, ib], q, { text: (id, d) => (id === "a" ? A : B).paragraphs[d] });
  assert.ok(whole.bySource.a.some((h) => h.index === 1) && whole.bySource.a.some((h) => h.index === 4));
  const terms = JSON.stringify(ia.terms);
  const scoped = S.search([ia, ib], q, { ranges: { a: [[3, 5]] }, text: (id, d) => (id === "a" ? A : B).paragraphs[d] });
  assert.deepEqual(scoped.bySource.a.map((h) => h.index), [4]);
  assert.deepEqual(scoped.bySource.b.map((h) => h.index), whole.bySource.b.map((h) => h.index));
  assert.ok(scoped.all.every((h) => h.id !== "a" || h.index >= 3));
  assert.equal(JSON.stringify(ia.terms), terms, "the index isn't changed");
  // An empty range list (or none) is the whole source.
  assert.deepEqual(S.search([ia], q, { ranges: { a: [] } }).bySource.a.map((h) => h.index).sort(), whole.bySource.a.map((h) => h.index).sort());
});

test("scope ranges: tidied, merged, binary-searched; occurrences within the scope", () => {
  assert.deepEqual(S.cleanRanges([[5, 9], [0, 2], [1, 3], [8, 12], [4, 4]]), [[0, 3], [5, 12]]);
  assert.equal(S.cleanRanges([]), null);
  const r = S.cleanRanges([[0, 3], [10, 20], [40, 41]]);
  assert.deepEqual([0, 2, 3, 9, 10, 19, 20, 40, 41].map((d) => S.inRanges(r, d)), [true, true, false, false, true, true, false, true, false]);
  assert.equal(S.inRanges(null, 99), true);
  assert.equal(S.rangesSize(r, 100), 14);
  const all = S.occurrences(A.paragraphs, "practice");
  const scoped = S.occurrences(A.paragraphs, "practice", 2000, [[4, 5]]);
  assert.ok(all.some((o) => o.index === 1));
  assert.ok(scoped.length === 3 && scoped.every((o) => o.index === 4));
  // Fast on a big book: 20,000 paragraphs, a scope of 50 ranges.
  const big = { id: "big", paragraphs: Array.from({ length: 20000 }, (_, i) => `Paragraph ${i} about practice and talent in chapter ${i % 97}.`) };
  const ib = S.build(big);
  const ranges = Array.from({ length: 50 }, (_, k) => [k * 400, k * 400 + 20]);
  const t0 = Date.now();
  const res = S.search([ib], { groups: [{ alts: ["practice"] }, { alts: ["talent"] }] }, { ranges: { big: ranges }, perSource: 50 });
  assert.ok(Date.now() - t0 < 1500, "scoped search is quick");
  assert.ok(res.bySource.big.length === 50 && res.bySource.big.every((h) => S.inRanges(S.cleanRanges(ranges), h.index)));
});
