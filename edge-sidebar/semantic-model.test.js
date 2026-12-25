// Meaning search (SemanticModel): vectors and their compact form, the bag-of-words model, nearest
// paragraphs within a scope, reciprocal rank fusion, passage windows, related words (the books' own
// and an AI model's, with a mocked fetch: no real request, nothing spent), the "why" line, and the
// whole hybrid search (every source gets its closest passages; weak ones say so).
const test = require("node:test");
const assert = require("node:assert/strict");
globalThis.SearchIndex = require("./search-index.js");
const SM = require("./semantic-model.js");

// A tiny lexicon in 4 dimensions: family words, war words, faith words.
const DIM = 4;
const unit = (a) => SM.normalize(Float32Array.from(a));
const LEX = new Map(Object.entries({
  childhood: unit([1, 0, 0, 0.1]), mother: unit([0.9, 0.1, 0, 0]), father: unit([0.95, 0, 0.05, 0]), family: unit([1, 0.05, 0, 0]), upbringing: unit([0.97, 0, 0, 0.1]), school: unit([0.7, 0.3, 0, 0.2]),
  battle: unit([0, 1, 0, 0]), cannon: unit([0.05, 0.95, 0, 0]), army: unit([0, 0.9, 0.1, 0]), soldiers: unit([0, 1, 0.05, 0]),
  church: unit([0, 0, 1, 0]), pope: unit([0, 0.1, 0.95, 0]), faith: unit([0.05, 0, 1, 0.05]),
}));

test("quantize: Int8 with one scale each; cosines survive the rounding", () => {
  const a = unit([0.3, -0.8, 0.5, 0.1]), b = unit([0.31, -0.79, 0.52, 0.05]);
  const { q, s } = SM.quantize(Float32Array.from([...a, ...b, 0, 0, 0, 0]), DIM);
  assert.equal(q.length, 12);
  assert.equal(s[2], 0, "an all-zero vector gets scale 0");
  assert.ok(Math.max(...[...q].map(Math.abs)) <= 127);
  const back = SM.dequantize(q, s, 0, DIM);
  assert.ok(Math.abs(SM.cosine(back, a) - 1) < 1e-3);
  assert.ok(Math.abs(SM.cosineAt(a, q, s, 1, DIM) - SM.cosine(a, b)) < 0.01);
  assert.equal(SM.cosineAt(a, q, s, 2, DIM), 0);
});

test("normalize, center, base64: unit vectors, the shared part taken away", () => {
  const v = SM.normalize([3, 4]);
  assert.ok(Math.abs(v[0] - 0.6) < 1e-6 && Math.abs(v[1] - 0.8) < 1e-6);
  assert.deepEqual([...SM.normalize([0, 0])], [0, 0]);
  const c = SM.center(unit([1, 1, 0, 0]), Float32Array.from([0.7, 0.7, 0, 0].map((x) => x * 0.9)));
  assert.ok(Math.abs(Math.hypot(...c) - 1) < 1e-5);
  const f = Float32Array.from([1.5, -2, 0.25]);
  assert.deepEqual([...SM.fromBase64(Buffer.from(f.buffer).toString("base64"))], [1.5, -2, 0.25]);
});

const BOOK = [
  "Chapter One",
  "His childhood was spent with his mother and father, and the family moved often.",
  "The mother taught the children at home before school, and the father was rarely there.",
  "The battle began at dawn: cannon fired and the army advanced, soldiers falling everywhere.",
  "Another battle followed, the soldiers exhausted and the cannon silent by noon.",
  "The pope and the church argued about faith for many years while the army waited.",
  "• • •",
  "In later years the family gathered again, the mother old and the father long dead, and the childhood home was sold.",
  "The army crossed the river and the cannon followed the soldiers into battle.",
  "At the next battle the soldiers held the line until the cannon arrived.",
  "The church bells rang and the pope blessed the faith of the people.",
  "Faith and the church mattered less to the army than its cannon.",
  "Soldiers sang in camp the night before the battle.",
];
const idx = (id, paragraphs) => SearchIndex.build({ id, paragraphs });

test("vocabulary and the store: one vector per paragraph that has known words, centred, compact", () => {
  const words = SM.vocabulary(BOOK);
  assert.ok(words.includes("childhood") && words.includes("cannon") && !words.includes("the") && !words.includes("•"));
  const index = idx("b", BOOK);
  const st = SM.buildStore(BOOK, index, LEX, DIM);
  assert.equal(st.n, BOOK.length);
  assert.equal(st.have[0], 0, "a heading with no known words has no vector");
  assert.equal(st.have[6], 0);
  assert.equal(st.done, 11);
  assert.equal(st.q.length, BOOK.length * DIM);
  assert.equal(st.mean.length, DIM);
  // Nearest to "upbringing": the family paragraphs, never the battles; the scope is kept.
  const qv = SM.queryVector("His upbringing", [], LEX, index, st);
  const near = SM.nearest(st, [{ vec: qv }], { lens: index.lens, top: 3 });
  assert.deepEqual(near.map((h) => h.index).sort(), [1, 2, 7]);
  const scoped = SM.nearest(st, [{ vec: qv }], { lens: index.lens, ranges: [[3, 6]] });
  assert.ok(scoped.every((h) => h.index >= 3 && h.index < 6));
  assert.equal(SM.queryVector("Unknownword", [], LEX, index, st), null);
  // Related words widen the question's meaning: "faith" pulls the church paragraph up.
  const withFaith = SM.queryVector("His upbringing", ["faith", "pope"], LEX, index, st);
  const simOf5 = (v) => SM.nearest(st, [{ vec: v }], { lens: index.lens }).find((h) => h.index === 5).sim;
  assert.ok(simOf5(withFaith) > simOf5(qv) + 0.1);
  assert.deepEqual(SM.wordsOf("His upbringing", ["Corsica 1769", "faith"]), ["upbringing", "corsica", "faith"]);
});

test("levels: strong, related, weak", () => {
  assert.equal(SM.levelOf(0.5), "strong");
  assert.equal(SM.levelOf(0.33), "related");
  assert.equal(SM.levelOf(0.1), "weak");
  assert.equal(SM.levelOf(NaN), "");
});

test("weightsFor: quoted phrases and names lean on words; sentences on meaning", () => {
  assert.equal(SM.weightsFor('"deliberate practice"').kind, "phrase");
  assert.ok(SM.weightsFor('"deliberate practice"').sem < 0.5);
  assert.equal(SM.weightsFor("Brienne").kind, "name");
  assert.equal(SM.weightsFor("What did Ericsson find in Berlin?").kind, "name");
  assert.equal(SM.weightsFor("His upbringing").kind, "natural");
  assert.equal(SM.weightsFor("practice -> talent", { template: true }).kind, "terms");
  const n = SM.weightsFor("How did he treat his generals?");
  assert.ok(n.sem > n.bm);
});

test("fuse: reciprocal ranks add up across lists, weights scale them", () => {
  const a = [{ id: "x", index: 1 }, { id: "x", index: 2 }, { id: "y", index: 9 }];
  const b = [{ id: "x", index: 2 }, { id: "x", index: 5 }];
  const f = SM.fuse([{ name: "bm", hits: a, weight: 1 }, { name: "sem", hits: b, weight: 1 }], 60);
  assert.equal(f[0].index, 2);
  assert.deepEqual(f[0].ranks, { bm: 2, sem: 1 });
  assert.ok(Math.abs(f[0].score - (1 / 62 + 1 / 61)) < 1e-12);
  const g = SM.fuse([{ name: "bm", hits: a, weight: 0 }, { name: "sem", hits: b, weight: 1 }]);
  assert.equal(g.length, 2, "a zero-weight list adds nothing");
});

test("windowOf: neighbours close in meaning or with the words join, up to three; never headings or outside the scope", () => {
  const sims = { 4: 0.5, 5: 0.52, 6: 0.49, 7: 0.1 };
  assert.deepEqual(SM.windowOf(5, 10, { sims }), [4, 6]);
  assert.deepEqual(SM.windowOf(5, 10, { sims, max: 2 }), [4, 5], "the closer neighbour first");
  assert.deepEqual(SM.windowOf(6, 10, { sims }), [5, 6], "the far one stays out");
  assert.deepEqual(SM.windowOf(5, 10, { sims, heading: (i) => i === 4 }), [5, 6]);
  assert.deepEqual(SM.windowOf(5, 10, { sims, ranges: [[5, 9]] }), [5, 6]);
  assert.deepEqual(SM.windowOf(2, 10, { words: (i) => i === 3 }), [2, 3]);
  assert.deepEqual(SM.windowOf(0, 1, {}), [0, 0]);
  const d = SM.dedupe([{ id: "a", index: 5, window: [4, 6] }, { id: "a", index: 6, window: [6, 6] }, { id: "b", index: 6, window: [6, 6] }, { id: "a", index: 8, window: [8, 8] }]);
  assert.deepEqual(d.map((h) => `${h.id}${h.index}`), ["a5", "b6", "a8"]);
});

test("localTerms: words that recur in the best passages and are rare elsewhere", () => {
  const paragraphs = ["Corsica was poor; his family lived in Ajaccio.", "In Ajaccio the family owned land; Corsica was proud.", "The family went to Ajaccio church.", ...Array.from({ length: 40 }, (_, i) => `The army marched on day ${i} and the family waited.`)];
  const index = idx("n", paragraphs);
  const terms = SM.localTerms([index], [{ id: "n", index: 0 }, { id: "n", index: 1 }, { id: "n", index: 2 }], SearchIndex.stems("upbringing"), 4, { text: (id, d) => paragraphs[d] });
  assert.ok(terms.includes("Ajaccio") && terms.includes("Corsica"), terms.join());
  assert.ok(!terms.includes("family"), "everywhere in the book: not telling");
});

test("parseTerms: JSON or a list; short terms only, no sentences, nothing in the question, each once", () => {
  assert.deepEqual(SM.parseTerms('{"terms":["childhood","Corsica","early life","Childhood","His upbringing"]}', "His upbringing?"), ["childhood", "Corsica", "early life"]);
  assert.deepEqual(SM.parseTerms("Sure:\n- childhood\n- Brienne school\n- He was raised in Corsica by his mother.\n- family", "upbringing"), ["childhood", "Brienne school", "family"]);
  assert.deepEqual(SM.parseTerms("Childhood, family, Corsica, Corsican, Corsican, Corsican.", "His upbringing"), ["Childhood", "family", "Corsica", "Corsican"]);
  assert.deepEqual(SM.parseTerms("", "q"), []);
  assert.ok(SM.parseTerms(Array.from({ length: 30 }, (_, i) => `term${String.fromCharCode(97 + (i % 26))}${i}`).join(", "), "q").length <= SM.MAX_TERMS);
});

test("expand: the request asks for words only and never an answer; the reply is cleaned; key only in the header", async () => {
  const [sys, user] = SM.expansionMessages("His upbringing?", "Napoleon: A Life");
  assert.match(sys.content, /Never answer the question/);
  assert.match(user.content, /His upbringing/);
  const calls = [];
  const fakeFetch = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ choices: [{ message: { content: '{"terms":["childhood","Corsica","Brienne"]}' } }], usage: { cost: 0.00012 } }) }; };
  const out = await SM.expand(fakeFetch, "sk-test", "anthropic/claude-haiku-4.5", "His upbringing?");
  assert.deepEqual(out.terms, ["childhood", "Corsica", "Brienne"]);
  assert.equal(out.cost, 0.00012);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk-test");
  assert.ok(!calls[0].init.body.includes("sk-test"));
  await assert.rejects(SM.expand(async () => ({ ok: false, status: 402 }), "k", "m", "q"), /credits/);
  await assert.rejects(SM.expand(fakeFetch, "", "m", "q"), /No OpenRouter key/);
  assert.ok(SM.expansionEstimate("His upbringing?") < 0.001);
  assert.equal(SM.expansionKey("m", "  His  Upbringing? "), "expand|m|his upbringing?");
});

test("explain: at most six words", () => {
  assert.equal(SM.explain(["childhood", "Brienne"], false), "matches: childhood, Brienne");
  assert.equal(SM.explain([], true), "similar meaning");
  assert.equal(SM.explain(["childhood"], true), "matches: childhood · similar meaning");
  assert.equal(SM.explain([], false), "");
  for (const s of [SM.explain(["a b c", "d e", "f g h"], true), SM.explain(["one", "two", "three", "four", "five", "six", "seven"], false), SM.explain(["a very long phrase of words here"], false)])
    assert.ok(s.replace(/[·:,]/g, " ").split(/\s+/).filter(Boolean).length <= SM.MAX_WHY, s);
});

test("hybrid: words and meaning together; a source without the words still gets its closest passages, marked weak", () => {
  const ARTICLE = ["Why commit to anything?", "Commitment is frightening because it closes doors, the essay says.", "Optimising every choice leaves people restless and alone."];
  const indexes = [idx("book", BOOK), idx("art", ARTICLE)];
  const lex = new Map([...LEX, ["commitment", unit([0.2, 0.2, 0.2, 1])], ["choice", unit([0.1, 0.1, 0.3, 0.9])], ["essay", unit([0.1, 0, 0.1, 0.9])]]);
  const stores = { book: SM.buildStore(BOOK, indexes[0], lex, DIM), art: SM.buildStore(ARTICLE, indexes[1], lex, DIM) };
  const text = (id, d) => (id === "book" ? BOOK : ARTICLE)[d];
  const query = { groups: [{ alts: ["upbringing"] }], hints: [] };
  const vecsFor = (id, terms) => { const v = SM.queryVector("His upbringing", terms, lex, indexes.find((x) => x.id === id), stores[id]); return v ? [{ vec: v }] : []; };
  const r = SM.hybrid(indexes, query, { stores, vecsFor, text, terms: ["childhood", "mother"], perSource: 4, heading: (id, d) => id === "book" && d === 0 });
  // The word "upbringing" is nowhere, yet the family paragraphs come first.
  assert.ok([1, 2, 7].includes(r.bySource.book[0].index), JSON.stringify(r.bySource.book[0]));
  assert.ok(r.bySource.book[0].matched.includes("childhood") || r.bySource.book[0].matched.includes("mother"));
  assert.match(r.bySource.book[0].reason, /^matches: /);
  assert.ok(r.bySource.book.every((h) => h.window[0] <= h.index && h.index <= h.window[1] && h.window[1] - h.window[0] <= 2));
  assert.ok(r.bySource.book.every((h) => h.index !== 0), "a heading is never a hit");
  // The article has none of the words: its closest passages anyway, weak, "similar meaning".
  assert.ok(r.bySource.art.length >= 1);
  assert.ok(r.bySource.art.every((h) => h.level === "weak" || h.level === "related"));
  assert.equal(r.bySource.art[0].reason, "similar meaning");
  assert.deepEqual(r.terms, ["childhood", "mother"]);
  // Words only (no vectors): BM25 + the related words.
  const w = SM.hybrid(indexes, query, { text, terms: ["childhood", "mother"], perSource: 4 });
  assert.ok(w.bySource.book.length >= 2 && w.bySource.art.length === 0);
  assert.ok(w.bySource.book.every((h) => h.sim === null));
  // No terms given and local on: the books' own related words are used and returned.
  const loc = SM.hybrid(indexes, { groups: [{ alts: ["battle"] }], hints: [] }, { stores, vecsFor: (id, t) => { const v = SM.queryVector("battle", t, lex, indexes.find((x) => x.id === id), stores[id]); return v ? [{ vec: v }] : []; }, text, local: true, perSource: 4 });
  assert.equal(loc.bySource.book[0].level, "strong");
  assert.ok(Array.isArray(loc.terms));
});

test("hybrid: a related word found everywhere doesn't search (it would find nothing in particular)", () => {
  const paragraphs = Array.from({ length: 60 }, (_, i) => (i === 7 ? "Napoleon read Plutarch in the school library." : `Napoleon marched on day ${i}.`));
  const index = idx("n", paragraphs);
  const r = SM.hybrid([index], { groups: [{ alts: ["reading"] }], hints: [] }, { text: (id, d) => paragraphs[d], terms: ["Napoleon", "library"], perSource: 5 });
  assert.equal(r.all[0].index, 7);
  assert.ok(r.all.length <= 2, JSON.stringify(r.all.map((h) => h.index)));
});

test("hybrid: a quoted phrase leads with the passages that have it as written; back matter is left out", () => {
  const paragraphs = ["The artillery school at Châlons trained Louis, and the school was strict.", "He was posted to the School of Artillery at Auxonne, where he studied.", "School days ended; artillery came later, at another school.", "Index", "School of Artillery, at Auxonne 24–6"];
  const index = idx("n", paragraphs);
  const query = { groups: [{ alts: ["school"] }, { alts: ["artillery"] }], hints: [] };
  const raw = '"School of Artillery"';
  const r = SM.hybrid([index], query, { raw, text: (id, d) => paragraphs[d], weights: SM.weightsFor(raw), perSource: 5, skip: (id, d) => d >= 3 });
  assert.equal(r.all[0].index, 1);
  assert.ok(r.all.every((h) => h.index < 3), "the index entry (back matter) is never a passage");
  const scoped = SM.hybrid([index], query, { raw, text: (id, d) => paragraphs[d], perSource: 5, skip: (id, d) => d >= 3, ranges: { n: [[3, 5]] } });
  assert.equal(scoped.all[0].index, 4, "unless your scope is there");
});

test("weightsFor: a title-case question is still an idea when the books write its words in lower case", () => {
  assert.equal(SM.weightsFor("His Upbringing").kind, "name");
  assert.equal(SM.weightsFor("His Upbringing", { isName: (w) => w === "Brienne" }).kind, "natural");
  assert.equal(SM.weightsFor("Life at Brienne", { isName: (w) => w === "Brienne" }).kind, "name");
});
