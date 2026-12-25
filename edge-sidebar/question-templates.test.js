// Question shortcuts (QuestionTemplates): every default shortcut, editable templates and their
// checks, the live suggestions as you type, term autocomplete, and the search query.
const test = require("node:test");
const assert = require("node:assert/strict");
const Q = require("./question-templates.js");

test("every default shortcut expands to its full question", () => {
  const cases = [
    ["practice -> talent", "How are practice and talent related?"],
    ["practice → talent", "How are practice and talent related?"],
    ["practice->talent", "How are practice and talent related?"],
    ["focus [importance]", "Why is focus important, and what does it do?"],
    ["focus !", "Why is focus important, and what does it do?"],
    ["nature vs nurture", "What is the difference between nature and nurture?"],
    ["nature <> nurture", "What is the difference between nature and nurture?"],
    ["habit ?def", "How does each author define habit?"],
    ["burnout [cause]", "What causes burnout?"],
    ["sleep loss [effect]", "What does sleep loss lead to?"],
    ["grit [example]", "What are examples of grit?"],
    ["spaced repetition [evidence]", "What evidence is there about spaced repetition?"],
    ["memory [how]", "How does memory work?"],
    ["mastery [when]", "When does mastery happen?"],
    ["the renaissance [who]", "Who is involved in the renaissance?"],
  ];
  for (const [input, question] of cases) assert.equal(Q.parse(input).question, question, input);
  const p = Q.parse("  deliberate practice  ->  innate talent ");
  assert.deepEqual([p.a, p.b, p.template, p.terms], ["deliberate practice", "innate talent", "{a} -> {b}", ["deliberate practice", "innate talent"]]);
  assert.ok(p.hints.includes("related"));
});

test("plain questions stay as typed, with a question mark; their content words are the terms", () => {
  const p = Q.parse("What do the authors say about deliberate practice");
  assert.equal(p.question, "What do the authors say about deliberate practice?");
  assert.equal(p.template, null);
  assert.deepEqual(p.terms, ["deliberate", "practice"]);
  assert.equal(Q.parse("Is talent innate?").question, "Is talent innate?");
  assert.equal(Q.parse("   "), null);
});

test("templates are editable; broken ones are refused with a reason", () => {
  const mine = [{ pattern: "{a} => {b}", question: "Does {a} cause {b}?", hints: "cause" }, { pattern: "{a} ~", question: "Is {a} overrated?" }];
  assert.equal(Q.parse("praise => effort", mine).question, "Does praise cause effort?");
  assert.equal(Q.parse("grit ~", mine).question, "Is grit overrated?");
  assert.equal(Q.parse("grit !", mine).template, null); // only your templates count
  assert.equal(Q.check({ pattern: "{b} x", question: "?" }), "The pattern needs {a}.");
  assert.equal(Q.check({ pattern: "{a}", question: "Why {a}?" }), "The pattern needs a symbol or word besides {a}/{b}.");
  assert.equal(Q.check({ pattern: "{a} !", question: "{a} and {b}?" }), "The question uses {b}, which the pattern doesn't have.");
  assert.equal(Q.check({ pattern: "{a} {a} !", question: "x" }), "Each of {a} and {b} can appear once.");
  assert.equal(Q.check({ pattern: "{a} !", question: "" }), "Needs a pattern and a question.");
  assert.equal(Q.clean([{ pattern: "{a}", question: "bad" }, ...mine]).length, 2);
  assert.equal(Q.clean([]).length, Q.DEFAULTS.length); // nothing saved: the defaults
});

test("suggest: live expansion as you type", () => {
  const all = Q.suggest("practice");
  assert.equal(all[0].question, "How are practice and … related?");
  assert.equal(all[0].insert, "practice -> ");
  assert.deepEqual(all.slice(0, 2).map((x) => [x.insert, x.primary]), [["practice -> ", true], ["practice !", true]]); // restricted inquiry first
  assert.equal(new Set(all.map((s) => s.question)).size, all.length); // "->" and "→" aren't offered twice
  assert.deepEqual(Q.suggest("practice -").map((s) => s.insert), ["practice -> "]);
  assert.deepEqual(Q.suggest("practice [ca").map((s) => s.question), ["What causes practice?"]);
  const done = Q.suggest("practice -> talent");
  assert.ok(done[0].complete && done[0].question === "How are practice and talent related?");
  assert.deepEqual(Q.suggest("What do the authors say about deliberate practice"), []);
  assert.deepEqual(Q.suggest(""), []);
});

test("termAt and complete: autocomplete the term being typed from your vocabulary", () => {
  assert.deepEqual(Q.termAt("practice -> tal"), { start: 12, end: 15, text: "tal" });
  assert.deepEqual(Q.termAt("delib"), { start: 0, end: 5, text: "delib" });
  assert.equal(Q.termAt("practice -> ").text, "");
  const vocab = ["talent", "Talent code", "natural talent", "practice", "Talent"];
  assert.deepEqual(Q.complete("tal", vocab), ["talent", "Talent code", "natural talent"]);
  assert.deepEqual(Q.complete("t", vocab), []);
  assert.deepEqual(Q.complete("tiếng", ["Tiếng Việt", "tieng anh"]), ["Tiếng Việt", "tieng anh"]);
});

test("query: terms become groups with your synonyms and each author's phrases", () => {
  const p = Q.parse("practice -> talent");
  const q = Q.query(p, (t) => (t === "practice" ? ["practice", "training"] : [t]), (t) => (t === "practice" ? { e: ["deliberate practice"] } : {}));
  assert.deepEqual(q.groups, [{ alts: ["practice", "training"], perSource: { e: ["deliberate practice"] } }, { alts: ["talent"], perSource: {} }]);
  assert.ok(q.hints.includes("related"));
  assert.deepEqual(Q.query(null), { groups: [], hints: [] });
});

test("insertTerm: a collected keyword goes in at the caret, spaced", () => {
  assert.deepEqual(Q.insertTerm("", 0, 0, "practice"), { value: "practice", caret: 8 });
  assert.deepEqual(Q.insertTerm("practice -> ", 12, 12, "talent"), { value: "practice -> talent", caret: 18 });
  assert.deepEqual(Q.insertTerm("practice", 8, 8, "talent"), { value: "practice talent", caret: 15 });
  assert.deepEqual(Q.insertTerm("x -> y", 5, 6, "trí nhớ"), { value: "x -> trí nhớ", caret: 12 });
  assert.equal(Q.parse(Q.insertTerm("học tập -> ", 11, 11, "trí nhớ").value).question, "How are học tập and trí nhớ related?");
});

test("forms and insertPattern: the shortcuts as you see them, primary first, from your own templates", () => {
  const f = Q.forms(Q.DEFAULTS);
  assert.deepEqual(f.slice(0, 2).map((x) => x.shows), ["a -> b", "a !"]);
  assert.ok(f[0].primary && f[1].primary && !f[2].primary);
  assert.deepEqual(f[0].spellings, ["a -> b", "a → b"]);
  assert.equal(f.length, 11);
  // Edited templates are what's shown (no primary flag: the first two are primary).
  const mine = [{ pattern: "{a} ~ {b}", question: "Does {a} explain {b}?" }, { pattern: "{a} ??", question: "What is {a}?" }, { pattern: "{a} [cause]", question: "What causes {a}?" }];
  assert.deepEqual(Q.forms(mine).map((x) => [x.shows, x.primary]), [["a ~ b", true], ["a ??", true], ["a [cause]", false]]);
  // Inserting: the caret where the first missing term goes; a word typed already becomes {a}.
  assert.deepEqual(Q.insertPattern("", "{a} -> {b}"), { value: " -> ", caret: 0 });
  assert.deepEqual(Q.insertPattern("practice", "{a} -> {b}"), { value: "practice -> ", caret: 12 });
  assert.deepEqual(Q.insertPattern("thói quen", "{a} !"), { value: "thói quen !", caret: 11 });
  assert.deepEqual(Q.insertPattern("habit !", "{a} [cause]"), { value: "habit ! [cause]", caret: 7 }); // what was typed stays (round 2 fix L4)
  assert.equal(Q.parse(`practice${Q.insertPattern("", "{a} -> {b}").value}talent`).question, "How are practice and talent related?");
});

test("insertPattern never throws away what's typed: a question or a shortcut stays, the pattern after it (round 2 fix L4)", () => {
  assert.deepEqual(Q.insertPattern("Why does sleep matter?", "{a} -> {b}"), { value: "Why does sleep matter? -> ", caret: 22 });
  assert.deepEqual(Q.insertPattern("habit -> sleep", "{a} !"), { value: "habit -> sleep !", caret: 14 });
  assert.deepEqual(Q.insertPattern("practice", "{a} -> {b}"), { value: "practice -> ", caret: 12 });
});
