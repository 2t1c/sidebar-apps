// Research projects (ProjectsModel): Adler's stages as data — sources and inspection verdicts,
// panes, questions with pinned evidence and your notes per author, tagged passages, the glossary
// with each author's phrases, issues with positions, the outline with passage references, the
// Syntopicon across projects, and the project's note block (your text outside it kept).
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("./projects-model.js");

const books = [
  { id: "e", title: "Peak", author: "Anders Ericsson", source: "file" },
  { id: "g", title: "Outliers", author: "Malcolm Gladwell", source: "file" },
  { id: "c", title: "The Talent Code", author: "Daniel Coyle", source: "file" },
  { id: "w", title: "Is talent overrated?", author: "", source: "web" },
];
const make = () => P.create({ title: "Talent", question: "Is talent made or born?", sources: books }, 1000);
const ref = (itemId, index, text = "quote") => ({ itemId, index, start: 0, endIndex: index, end: text.length, text });

test("create, rename, archive; stored records are filled in", () => {
  const p = make();
  assert.match(p.id, /^p/);
  assert.equal(p.title, "Talent");
  assert.deepEqual(p.sources.map((s) => [s.id, s.kind]), [["e", "book"], ["g", "book"], ["c", "book"], ["w", "article"]]);
  assert.equal(P.rename(p, "  New  name ").title, "New name");
  assert.equal(P.rename(p, "   ").title, "Talent");
  assert.equal(P.archive(p).archived, true);
  assert.equal(P.create({ question: "Why do we sleep?" }).title, "Why do we sleep?");
  const old = P.normalize({ id: "x", title: "Old", questions: [{ id: "q1", text: "Q?" }] });
  assert.deepEqual([old.terms, old.questions[0].pinned, old.questions[0].cells], [[], [], {}]);
  assert.equal(P.inbox().id, P.INBOX);
});

test("inspection: verdicts with notes; only relevant and maybe sources become panes", () => {
  let p = make();
  assert.deepEqual(P.paneSources(p), ["e", "g", "c"]); // nothing judged yet: all, three at first
  assert.deepEqual(P.paneSources(p, ["w", "c"]), ["w", "c", "e"]); // the sources with the best passages first
  p = P.setVerdict(p, "e", "relevant", "the core study");
  p = P.setVerdict(p, "g", "maybe");
  p = P.setVerdict(p, "c", "no", "anecdotes only");
  assert.deepEqual(p.sources.map((s) => s.verdict), ["relevant", "maybe", "no", ""]);
  assert.equal(p.sources[2].note, "anecdotes only");
  assert.deepEqual(P.paneSources(p), ["e", "g"]);
  assert.deepEqual(P.paneSources(P.setVerdict(p, "w", "maybe"), ["w", "g", "e"]), ["e", "w", "g"]); // relevant first, then the best passages
  p = P.setPanes(p, ["c", "w", "c"]);
  assert.deepEqual(P.paneSources(p), ["c", "w"]); // your choice wins
  p = P.removeSource(p, "w");
  assert.deepEqual(P.paneSources(p), ["c"]);
  assert.equal(P.addSource(p, books[0]), p); // already there
  const many = P.create({ sources: Array.from({ length: 9 }, (_, i) => ({ id: `b${i}`, title: `B${i}` })) });
  assert.equal(P.paneSources(many).length, P.DEFAULT_PANES);
  assert.equal(P.paneSources(P.setPanes(many, many.sources.map((x) => x.id))).length, P.MAX_PANES);
  assert.deepEqual(P.rankSources([{ itemId: "b" }, { itemId: "a" }, { itemId: "b" }]), ["b", "a"]);
});

test("questions: add (no duplicates), edit, reorder, filter, pin, notes per author", () => {
  let p = make();
  let r = P.addQuestion(p, { question: "How are practice and talent connected?", raw: "practice -> talent", template: "{a} -> {b}", a: "practice", b: "talent" }, { itemId: "e", index: 4, charIndex: 10, text: "a sentence" }, 2000);
  p = r.project;
  const q1 = r.question;
  assert.equal(p.activeQuestion, q1.id);
  assert.deepEqual(q1.context, { itemId: "e", index: 4, charIndex: 10, text: "a sentence" });
  assert.equal(P.addQuestion(p, { question: "how are practice and TALENT connected?" }).existing, true);
  r = P.addQuestion(p, { question: "Why is practice important?" });
  p = r.project;
  const q2 = r.question;
  p = P.editQuestion(p, q2.id, { status: "answered", group: "Practice", tags: ["core", "core", " "], answer: "My own answer.\nTwo lines." });
  assert.deepEqual([p.questions[1].status, p.questions[1].group, p.questions[1].tags, p.questions[1].answer], ["answered", "Practice", ["core"], "My own answer.\nTwo lines."]);
  p = P.moveQuestion(p, q2.id, 0);
  assert.deepEqual(p.questions.map((q) => q.id), [q2.id, q1.id]);
  assert.deepEqual(P.filterQuestions(p, { status: "open" }).map((q) => q.id), [q1.id]);
  assert.deepEqual(P.filterQuestions(p, { tag: "core" }).map((q) => q.id), [q2.id]);
  p = P.pin(p, q1.id, ref("e", 7, "Deliberate practice is…"));
  p = P.pin(p, q1.id, ref("e", 7, "Deliberate practice is…"));
  assert.equal(p.questions[1].pinned.length, 1);
  assert.deepEqual(P.filterQuestions(p, { source: "e" }).map((q) => q.id), [q1.id]);
  p = P.setCell(p, q1.id, "e", "Practice, not talent.");
  p = P.setFound(p, q1.id, { g: 3, c: 0 });
  const g = P.grid(P.setVerdict(p, "c", "no"));
  assert.deepEqual(g.authors.map((s) => s.id), ["e", "g", "w"]);
  const row = g.rows.find((x) => x.question.id === q1.id);
  assert.deepEqual(row.cells.map((c) => c.state), ["noted", "found", "none"]);
  assert.equal(row.cells[0].note, "Practice, not talent.");
  p = P.setCell(p, q1.id, "e", "  ");
  assert.equal(P.grid(p).rows[1].cells[0].state, "pinned");
  p = P.unpin(p, q1.id, ref("e", 7));
  assert.equal(p.questions[1].pinned.length, 0);
  p = P.removeQuestion(p, q1.id);
  assert.equal(p.activeQuestion, null);
  assert.deepEqual(P.questionTags(p), ["core"]);
});

test("tagged passages: tags and topics merge for the same passage; a question link pins it", () => {
  let p = P.addQuestion(make(), { question: "Q?" }).project;
  const qid = p.questions[0].id;
  let r = P.tagPassage(p, ref("g", 3, "10,000 hours"), { tags: ["claim", "bogus"], topics: ["practice"], questionId: qid });
  p = r.project;
  assert.deepEqual(r.passage.tags, ["claim"]);
  assert.equal(p.questions[0].pinned.length, 1);
  r = P.tagPassage(p, ref("g", 3, "10,000 hours"), { tags: ["evidence"], topics: ["expertise", "practice"] });
  p = r.project;
  assert.equal(p.passages.length, 1);
  assert.deepEqual([p.passages[0].tags, p.passages[0].topics], [["claim", "evidence"], ["practice", "expertise"]]);
  p = P.editPassage(p, p.passages[0].id, { tags: ["example"], note: "see ch. 2" });
  assert.deepEqual([p.passages[0].tags, p.passages[0].note], [["example"], "see ch. 2"]);
  assert.equal(P.untag(p, p.passages[0].id).passages.length, 0);
});

test("terms: your neutral term, synonyms, each author's phrases and pinned usages; used for search and autocomplete", () => {
  let r = P.addTerm(make(), "practice");
  let p = r.project;
  const id = r.term.id;
  assert.equal(P.addTerm(p, "Practice").existing, true);
  p = P.editTerm(p, id, { synonyms: ["training", "rehearsal", "training"] });
  p = P.addPhrase(p, id, "e", "deliberate practice");
  p = P.addPhrase(p, id, "e", "Deliberate Practice");
  p = P.addPhrase(p, id, "g", "10,000 hours");
  p = P.pinUsage(p, id, "e", ref("e", 12, "Deliberate practice is purposeful"));
  assert.deepEqual(p.terms[0].synonyms, ["training", "rehearsal"]);
  assert.deepEqual(p.terms[0].authors.e.phrases, ["deliberate practice"]);
  assert.equal(p.terms[0].authors.e.pinned.length, 1);
  assert.deepEqual(P.alternatives(p, "training"), ["training", "practice", "rehearsal"]);
  assert.deepEqual(P.alternatives(p, "talent"), ["talent"]);
  assert.deepEqual(P.perSource(p, "practice"), { e: ["deliberate practice"], g: ["10,000 hours"] });
  p = P.addQuestion(p, { question: "x?", a: "grit", b: "" }).project;
  p = P.setVocab(p, ["violinists", "grit"]);
  assert.deepEqual(P.vocabulary(p), ["practice", "training", "rehearsal", "grit", "violinists"]);
  p = P.removePhrase(p, id, "g", "10,000 hours");
  p = P.unpinUsage(p, id, "e", ref("e", 12));
  assert.deepEqual([p.terms[0].authors.g.phrases, p.terms[0].authors.e.pinned], [[], []]);
  assert.equal(P.removeTerm(p, id).terms.length, 0);
});

test("issues: positions you name, authors placed in one at a time, general and subordinate issues", () => {
  let p = P.addQuestion(make(), { question: "Is talent innate?" }).project;
  const qid = p.questions[0].id;
  let r = P.addIssue(p, { questionId: qid });
  p = r.project;
  const gen = r.issue;
  assert.equal(gen.title, "Is talent innate?");
  p = P.addPosition(p, gen.id, "Yes");
  p = P.addPosition(p, gen.id, "No");
  p = P.addPosition(p, gen.id, "Qualified");
  const [yes, no] = p.issues[0].positions;
  p = P.placeAuthor(p, gen.id, "e", no.id);
  p = P.placeAuthor(p, gen.id, "g", yes.id);
  p = P.placeAuthor(p, gen.id, "g", no.id); // moved, not copied
  assert.deepEqual(p.issues[0].positions.map((o) => o.authors), [[], ["e", "g"], []]);
  assert.deepEqual(P.unplaced(p, p.issues[0]).map((s) => s.id), ["c", "w"]);
  p = P.pin(p, qid, ref("e", 5));
  assert.equal(P.evidenceFor(p, p.issues[0], "e").length, 1);
  r = P.addIssue(p, { title: "Does practice need a teacher?", kind: "subordinate", parentId: gen.id });
  p = r.project;
  assert.deepEqual(P.issueTree(p).map((n) => [n.issue.title, n.children.map((c) => c.title)]), [["Is talent innate?", ["Does practice need a teacher?"]]]);
  p = P.renamePosition(p, gen.id, yes.id, "Born");
  assert.equal(p.issues[0].positions[0].name, "Born");
  p = P.removeIssue(p, gen.id);
  assert.deepEqual(p.issues.map((i) => [i.kind, i.parentId]), [["general", null]]);
  p = P.removePosition(p, p.issues[0].id, "none");
  assert.equal(P.addIssue(p, {}).issue, null);
});

test("analysis: outline lines with depth, order and passage references", () => {
  let p = make();
  let r = P.addLine(p, { text: "Two camps" });
  p = r.project;
  const a = r.line;
  r = P.addLine(p, { text: "Practice camp", depth: 1, after: a.id });
  p = r.project;
  const b = r.line;
  r = P.addLine(p, { text: "Inserted", after: a.id });
  p = r.project;
  assert.deepEqual(p.outline.map((l) => l.text), ["Two camps", "Inserted", "Practice camp"]);
  p = P.moveLine(p, b.id, -1);
  assert.deepEqual(p.outline.map((l) => l.text), ["Two camps", "Practice camp", "Inserted"]);
  p = P.indentLine(p, a.id, 9);
  assert.equal(p.outline[0].depth, 4);
  p = P.addRef(p, b.id, ref("e", 9, "violinists"));
  p = P.addRef(p, b.id, ref("e", 9, "violinists"));
  assert.equal(p.outline[1].refs.length, 1);
  p = P.editLine(p, b.id, "Practice\ncamp");
  assert.equal(p.outline[1].text, "Practice camp");
  p = P.removeRef(p, b.id, ref("e", 9));
  assert.equal(P.removeLine(p, b.id).outline.length, 2);
  // Passages you chose anywhere, once each.
  let q = P.addQuestion(make(), { question: "Q?" }).project;
  q = P.pin(q, q.questions[0].id, ref("e", 1, "one"));
  q = P.tagPassage(q, ref("e", 1, "one"), { tags: ["claim"] }).project;
  q = P.tagPassage(q, ref("g", 2, "two"), { tags: ["claim"] }).project;
  assert.deepEqual(P.chosenPassages(q).map((x) => x.text), ["one", "two"]);
});

test("Syntopicon: topics from terms and tagged passages across projects, searchable", () => {
  let a = P.addTerm(make(), "practice").project;
  a = P.pinUsage(a, a.terms[0].id, "e", ref("e", 3, "Deliberate practice"));
  a = P.tagPassage(a, ref("g", 4, "Ten thousand hours of practice"), { topics: ["Practice", "time"] }).project;
  let b = P.create({ title: "Sleep", sources: [{ id: "s", title: "Why We Sleep", author: "Matthew Walker" }] });
  b = P.tagPassage(b, ref("s", 8, "Sleep consolidates practice"), { topics: ["practice"] }).project;
  const archived = P.archive(P.tagPassage(P.create({ title: "Old" }), ref("x", 1, "gone"), { topics: ["practice"] }).project);
  const index = P.topicIndex([a, b, archived]);
  assert.deepEqual(index.map((t) => [t.topic, t.entries.length, t.projects]), [["practice", 3, 2], ["time", 1, 1]]);
  const practice = index[0];
  assert.deepEqual(practice.entries.map((e) => [e.projectTitle, e.source, e.via]), [["Talent", "Peak", "term"], ["Talent", "Outliers", "tag"], ["Sleep", "Why We Sleep", "tag"]]);
  assert.deepEqual(P.searchTopics(index, "consolidates").map((t) => [t.topic, t.entries.length]), [["practice", 1]]);
  assert.deepEqual(P.searchTopics(index, "TIME").map((t) => t.topic), ["time"]);
  assert.equal(P.searchTopics(index, "").length, 2);
});

test("note block: every stage, with Reader links; your text outside the block is kept", () => {
  let p = make();
  p = P.setVerdict(p, "e", "relevant", "core");
  p = P.setVerdict(p, "c", "no");
  let r = P.addTerm(p, "practice");
  p = P.addPhrase(r.project, r.term.id, "e", "deliberate practice");
  p = P.pinUsage(p, r.term.id, "e", ref("e", 3, "Deliberate practice is purposeful"));
  r = P.addQuestion(p, { question: "How are practice and talent connected?" });
  p = P.pin(r.project, r.question.id, ref("e", 7, "It is practice."));
  p = P.setCell(p, r.question.id, "e", "Practice beats talent.");
  p = P.editQuestion(p, r.question.id, { answer: "My synthesis, in my words." });
  const is = P.addIssue(p, { questionId: r.question.id });
  p = P.addPosition(is.project, is.issue.id, "Practice");
  p = P.placeAuthor(p, is.issue.id, "e", p.issues[0].positions[0].id);
  p = P.addLine(p, { text: "Ericsson's camp", refs: [ref("e", 7, "It is practice.")] }).project;
  p = P.tagPassage(p, ref("g", 2, "10,000 hours"), { tags: ["claim"], topics: ["hours"] }).project;
  const block = P.noteBlock(p, { base: "chrome-extension://x/reader.html", now: Date.UTC(2026, 9, 24, 12) });
  assert.ok(block.startsWith(`*Research project, kept up to date automatically* ${P.START}`));
  assert.ok(block.endsWith(P.END));
  for (const bit of ["**Driving question:** Is talent made or born?", "## Bibliography and inspection", "- Peak — Anders Ericsson · Relevant · core", "The Talent Code — Daniel Coyle · Not relevant",
    "### practice", "- Anders Ericsson: “deliberate practice”", "## Questions", "### 1. How are practice and talent connected?", "- Anders Ericsson: Practice beats talent.",
    "- Malcolm Gladwell: *no passage found yet*", "My synthesis, in my words.", "## Issues", "- Practice: Anders Ericsson", "## Analysis", "- Ericsson's camp [“It is practice.”](chrome-extension://x/reader.html?item=e&p=7)",
    "## Tagged passages", "**claim** #hours — “10,000 hours” — Outliers", "[Open](chrome-extension://x/reader.html?item=e&p=7)"]) assert.ok(block.includes(bit), bit);
  assert.ok(!block.includes("- Daniel Coyle:"), "sources judged not relevant aren't in the grid");
  // Merge: new note, then an edited one keeps your text; no markers → appended.
  const first = P.merge(null, "Talent", block);
  assert.ok(first.startsWith("# Talent\n\n"));
  const edited = `My intro.\n\n${first}\nMy closing thoughts.`;
  const again = P.merge(edited, "Talent", P.noteBlock(P.rename(p, "Renamed"), { base: "b" }));
  assert.ok(again.startsWith("My intro.\n\n# Talent") && again.endsWith("My closing thoughts."));
  assert.equal(again.split(P.START).length, 2);
  assert.ok(P.merge("Just mine.", "T", block).startsWith("Just mine.\n\n*Research project"));
  // Size limit.
  const huge = P.noteBlock(P.tagPassage(p, ref("g", 2, "x".repeat(500)), {}).project, { maxChars: 300 });
  assert.ok(huge.length < 600 && huge.includes("size limit") && huge.endsWith(P.END));
});

test("stages and refs", () => {
  assert.deepEqual(P.STAGES.map((s) => s.step), ["0", "0b", "1", "2", "3", "4", "4b", "5"]);
  assert.ok(P.STAGES.every((s) => s.hint && s.title && s.label && s.adler));
  // The stage bar: six steps covering every stage once.
  assert.deepEqual(P.GROUPS.map((g) => g.title), ["Sources", "Inspect", "Ask", "Collect", "Organize", "Write"]);
  assert.deepEqual(P.GROUPS.flatMap((g) => g.views).sort(), P.STAGES.map((s) => s.id).sort());
  assert.equal(P.groupOf("terms").id, "collect");
  assert.equal(P.groupOf("nope").id, "ask");
  assert.equal(P.refKey(ref("e", 3)), "e:3:0");
  assert.equal(P.ref({ itemId: "e", index: 2, start: 1, end: 9, text: "y".repeat(900) }).text.length, 600);
  assert.equal(P.readerLink("b", { itemId: "a b", index: 3, start: 5 }), "b?item=a%20b&p=3&c=5");
});

test("scope per source: chosen chapters kept on the source, labelled, widened; ranges for search", () => {
  let p = make();
  assert.equal(p.sources[0].scope, null);
  p = P.setScope(p, "e", { name: "Chapter 3 – Chapter 5", titles: ["Chapter 3: Gold", "Chapter 4: Born", "Chapter 5: Mind"], picked: [30, 12], ranges: [[40, 60], [12, 41], [5, 5]] });
  const s = p.sources.find((x) => x.id === "e");
  assert.deepEqual(s.scope.ranges, [[12, 60]]);
  assert.equal(P.scopeLabel(s.scope), "ch. 3–5");
  assert.equal(P.sourceLabel(s), `${s.title} · ch. 3–5`);
  assert.ok(P.authorLabel(s).endsWith(" · ch. 3–5"));
  assert.deepEqual(P.rangesBySource(p), { e: [[12, 60]] });
  assert.equal(P.inScope(s, 12), true);
  assert.equal(P.inScope(s, 60), false);
  assert.equal(P.inScope(p.sources[1], 999), true); // a whole book
  // A saved Inspect scope keeps its id; an empty one is the whole book.
  p = P.setScope(p, "g", { name: "Ignition", titles: ["Ignition"], ranges: [[3, 9]], inspectId: "s1" });
  assert.equal(p.sources.find((x) => x.id === "g").scope.inspectId, "s1");
  assert.equal(P.setScope(p, "g", { ranges: [] }).sources.find((x) => x.id === "g").scope, null);
  p = P.widen(p, "e");
  assert.equal(p.sources.find((x) => x.id === "e").scope, null);
  assert.equal(P.scopeLabel(null), "Whole book");
  assert.equal(P.scopeLabel({ titles: ["Part II", "Part III"] }), "pt. 2–3");
  assert.equal(P.scopeLabel({ titles: ["Chapter 2", "Chapter 7"] }), "ch. 2, 7");
  assert.equal(P.scopeLabel({ titles: ["Ignition", "Master Coaching"] }), "Ignition +1");
  // Older records get a scope field; the note names the scope.
  assert.equal(P.normalize({ id: "x", sources: [{ id: "a", title: "A" }] }).sources[0].scope, null);
  assert.ok(P.noteBlock(p).includes("(Ignition)"));
});

test("stage bar progress hints and the first-run path", () => {
  const empty = P.create({ title: "Empty" });
  const fr = P.firstRun(empty);
  assert.deepEqual(fr.steps.map((x) => x.label), ["Name your question", "Add sources", "Ask"]);
  assert.equal(fr.current, "question");
  assert.equal(P.progress(empty).sources, "none yet");
  assert.equal(P.progress(empty).inspect, "");
  let p = make();
  assert.equal(P.firstRun(P.setQuestion(p, "Is talent made?")).current, "ask");
  p = P.setVerdict(p, "e", "relevant");
  p = P.setScope(p, "g", { titles: ["Chapter 2"], ranges: [[1, 4]] });
  const pr = P.progress(p);
  assert.equal(pr.sources, "4 sources · 1 scoped");
  assert.equal(pr.inspect, "3 to inspect");
  p = P.addQuestion(p, { question: "How are practice and talent related?" }).project;
  p = P.pin(p, p.questions[0].id, ref("e", 3));
  p = P.addTerm(p, "practice").project;
  const pr2 = P.progress(p);
  assert.equal(pr2.ask, "1 question");
  assert.equal(pr2.collect, "1 pinned · 1 term");
  assert.equal(P.firstRun(p).current, null);
});

test("scope labels for parts and chapters written out or numbered", () => {
  const M = require("./projects-model.js");
  assert.equal(M.scopeLabel({ name: "x", titles: ["PART ONE: Rise", "PART TWO: Mastery"] }), "pt. 1–2");
  assert.equal(M.scopeLabel({ name: "x", titles: ["1. Corsica", "2. Revolution", "3. Desire"] }), "ch. 1–3");
  assert.equal(M.scopeLabel({ name: "x", titles: ["Part 3 · ¶ 21–30 · “Line 20…”"] }), "pt. 3");
  assert.equal(M.scopeLabel({ name: "¶ 120–480", titles: [] }), "¶ 120–480");
});

test("Inspect: questions logged but not asked wait, newest first; reword, remove and restore", () => {
  const Q = require("./question-templates.js");
  let p = P.create({ title: "Talent", sources: books });
  let at = 1000;
  for (const t of ["practice -> talent", "habit !", "học tập -> trí nhớ"]) p = P.addQuestion(p, Q.parse(t), null, at++).project;
  assert.deepEqual(P.waiting(p).map((q) => q.text), ["How are học tập and trí nhớ related?", "Why is habit important, and what does it do?", "How are practice and talent related?"]);
  // Asking records found counts: an asked question no longer waits.
  p = P.setFound(p, p.questions[0].id, { e: 2, g: 0 });
  assert.equal(P.waiting(p).length, 2);
  assert.ok(!P.waiting(p).some((q) => q.id === p.questions[0].id));
  // Reworded: parsed again (its shortcut and terms with it); a duplicate wording is refused.
  const vi = p.questions[2];
  p = P.rewordQuestion(p, vi.id, Q.parse("trí nhớ !"));
  const re = p.questions.find((q) => q.id === vi.id);
  assert.equal(re.text, "Why is trí nhớ important, and what does it do?");
  assert.equal(re.a, "trí nhớ");
  assert.equal(re.template, "{a} !");
  assert.equal(P.rewordQuestion(p, vi.id, Q.parse("habit !")), p);
  // Removed, then restored at its old place (Undo).
  const gone = p.questions[1];
  const removed = P.removeQuestion(p, gone.id);
  const back = P.restoreQuestion(removed, gone, 1);
  assert.deepEqual(back.questions.map((q) => q.id), p.questions.map((q) => q.id));
  assert.equal(P.restoreQuestion(back, gone, 0), back);
});

test("collected keywords live in vocab: toggle, newest first, accents count", () => {
  let p = P.create({ title: "Talent", sources: books });
  p = P.collect(p, "practice");
  p = P.collect(p, "học");
  p = P.collect(p, "Practice", true); // the same word again: moved to the front, not doubled
  assert.deepEqual(P.collected(p), ["Practice", "học"]);
  assert.ok(P.isCollected(p, "PRACTICE"));
  assert.ok(P.isCollected(p, "học") && !P.isCollected(p, "hóc"));
  p = P.collect(p, "học"); // the same action un-collects
  assert.deepEqual(P.collected(p), ["Practice"]);
  assert.equal(p.vocabSeen, 0); // a new project: nothing only looked at
});

test("older projects: keywords only looked at (vocab before vocabSeen) are not shown as collected", () => {
  const words = Array.from({ length: 40 }, (_, k) => `word${k}`);
  // A record from before the field: all 40 were put in vocab by looking at keywords.
  const old = P.normalize({ id: "x", title: "Old", vocab: words.slice() });
  assert.equal(old.vocabSeen, 40);
  assert.deepEqual(P.collected(old), []);
  assert.ok(!P.isCollected(old, "word3"));
  assert.equal(P.lookedAt(old).length, 40);
  for (const w of words) assert.ok(P.vocabulary(old).includes(w)); // completion still offers all 40
  // Collecting one of the 40 moves it to the collected part; the rest stay looked at.
  let p = P.collect(old, "word3");
  assert.deepEqual(P.collected(p), ["word3"]);
  assert.equal(p.vocabSeen, 39);
  assert.equal(p.vocab.length, 40);
  p = P.collect(p, "fresh");
  assert.deepEqual(P.collected(p), ["fresh", "word3"]);
  // Un-collecting removes it (as before); un-collecting a looked-at word removes it from that part.
  p = P.collect(p, "word3", false);
  assert.deepEqual(P.collected(p), ["fresh"]);
  assert.equal(p.vocabSeen, 39);
  p = P.collect(p, "word5", false);
  assert.equal(p.vocabSeen, 38);
  assert.ok(!p.vocab.includes("word5"));
  // A stored copy (IndexedDB structured clone / JSON backup) keeps the mark: normalizing again keeps it.
  const back = P.normalize(JSON.parse(JSON.stringify(p)));
  assert.equal(back.vocabSeen, 38);
  assert.deepEqual(P.collected(back), ["fresh"]);
  // A new project starts at 0; an empty old record too.
  assert.equal(P.create({ title: "New" }).vocabSeen, 0);
  assert.equal(P.normalize({ id: "e", title: "Empty" }).vocabSeen, 0);
  // Past 400 words the oldest go first, looked-at ones before collected ones.
  let big = P.normalize({ id: "b", title: "Big", vocab: Array.from({ length: 400 }, (_, k) => `w${k}`) });
  big = P.collect(big, "new1");
  assert.equal(big.vocab.length, 400);
  assert.equal(big.vocabSeen, 399);
  assert.deepEqual(P.collected(big), ["new1"]);
});

test("Undo after removing a question brings back its place, its passage and issue links, and whether it was active (round 2 fix M5)", () => {
  let p = P.addQuestion(make(), { question: "First?" }).project;
  p = P.addQuestion(p, { question: "Second?" }).project;
  const q1 = p.questions[0];
  assert.equal(p.activeQuestion, q1.id);
  p = P.tagPassage(p, ref("g", 3, "10,000 hours"), { questionId: q1.id }).project;
  p = P.tagPassage(p, ref("g", 5, "other"), {}).project;
  p = P.addIssue(p, { questionId: q1.id }).project;
  const links = P.questionLinks(p, q1.id);
  assert.deepEqual({ at: links.at, active: links.active, passages: links.passages.length, issues: links.issues.length }, { at: 0, active: true, passages: 1, issues: 1 });
  const removed = P.removeQuestion(p, q1.id);
  assert.equal(removed.activeQuestion, null);
  assert.equal(removed.passages.filter((x) => x.questionId).length, 0);
  const back = P.restoreQuestion(removed, q1, links.at, undefined, links);
  assert.deepEqual(back.questions.map((q) => q.id), p.questions.map((q) => q.id));
  assert.equal(back.activeQuestion, q1.id);
  assert.deepEqual(back.passages.map((x) => x.questionId), p.passages.map((x) => x.questionId));
  assert.deepEqual(back.issues.map((i) => i.questionId), p.issues.map((i) => i.questionId));
  // Another question made active meanwhile stays active; a passage linked elsewhere meanwhile stays there.
  const q2 = p.questions[1];
  let mid = P.setActiveQuestion(removed, q2.id);
  mid = { ...mid, passages: mid.passages.map((x) => (links.passages.includes(x.id) ? { ...x, questionId: q2.id } : x)) };
  const later = P.restoreQuestion(mid, q1, links.at, undefined, links);
  assert.equal(later.activeQuestion, q2.id);
  assert.equal(later.passages.find((x) => links.passages.includes(x.id)).questionId, q2.id);
});
