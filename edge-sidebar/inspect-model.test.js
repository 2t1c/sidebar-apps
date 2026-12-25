// Inspectional reading of one book (InspectModel): Adler's systematic-skimming checklist with its
// jumps (chapters' opening and closing paragraphs in order, index, blurb, the last pages), the
// record (ticks, starred keywords, your verdict, time), and its note block.
const test = require("node:test");
const assert = require("node:assert/strict");
const I = require("./inspect-model.js");

const long = (w) => `${"word ".repeat(w).trim()}.`;
const paragraphs = [
  "A Book Title", "Preface", long(20), // 0–2
  "Chapter 1", long(30), "short", long(40), long(25), // 3–7
  "Chapter 2", long(30), long(30), long(30), // 8–11
  "About the Author", long(15), // 12–13
  "Notes", long(10), "Index", "practice, 4, 9", // 14–17
];
const book = {
  paragraphs,
  levels: [[0, 1], [1, 1], [3, 1], [8, 1], [12, 1], [14, 1], [16, 1]],
  toc: [{ index: 1, title: "Preface", level: 1 }, { index: 3, title: "Chapter 1", level: 1 }, { index: 8, title: "Chapter 2", level: 1 }, { index: 12, title: "About the Author", level: 1 }, { index: 14, title: "Notes", level: 1 }, { index: 16, title: "Index", level: 1 }],
  skips: [[14, 18]],
};

test("chapters: top-level entries without front and back matter", () => {
  assert.deepEqual(I.chapters(book).map((c) => [c.title, c.index, c.end]), [["Chapter 1", 3, 8], ["Chapter 2", 8, 12]]);
  assert.equal(I.mainEnd(book), 14);
});

test("checklist: every step with its jumps, pivotal openings and closings in order", () => {
  const list = I.checklist(book);
  assert.deepEqual(list.map((s) => s.id), ["title", "contents", "index", "blurb", "pivotal", "dip", "end"]);
  const s = Object.fromEntries(list.map((x) => [x.id, x]));
  assert.deepEqual(s.title.jumps.map((j) => j.index), [0, 1]);
  assert.deepEqual(s.contents.jumps.map((j) => j.label), ["Chapter 1", "Chapter 2"]);
  assert.deepEqual(s.index.jumps.map((j) => j.index), [16]);
  assert.deepEqual(s.blurb.jumps.map((j) => j.label), ["About the Author"]);
  assert.deepEqual(s.pivotal.jumps.map((j) => [j.label, j.index]), [["Chapter 1: opening", 4], ["Chapter 1: closing", 7], ["Chapter 2: opening", 9], ["Chapter 2: closing", 11]]);
  assert.ok(s.dip.jumps.length >= 2 && s.dip.jumps.every((j) => j.index >= 3 && j.index < 14));
  assert.ok(s.end.jumps[0].index >= 3 && s.end.jumps[0].index < 14);
  // No index or blurb in a copy: said so.
  const plain = I.checklist({ paragraphs: [long(30), long(30)], levels: [], toc: [] });
  assert.match(plain.find((x) => x.id === "index").missing, /no index/);
  assert.deepEqual(plain.find((x) => x.id === "pivotal").jumps.map((j) => j.index), [0, 1]);
});

test("record: ticks, starred keywords, verdict, time", () => {
  let r = I.normalize(null, "b1");
  r = I.tick(r, "title");
  r = I.tick(r, "pivotal");
  r = I.tick(r, "title", false);
  assert.deepEqual(Object.keys(r.done), ["pivotal"]);
  assert.equal(I.progress(r), 1);
  r = I.star(r, "practice");
  r = I.star(r, "practice");
  r = I.star(r, "talent");
  r = I.star(r, "talent", false);
  assert.deepEqual(r.starred, ["practice"]);
  r = I.setVerdict(r, { kind: "Practical, psychology", about: "How experts get good.", bogus: "x" });
  assert.deepEqual(r.verdict, { kind: "Practical, psychology", about: "How experts get good.", parts: "" });
  r = I.addSeconds(r, 95.4);
  assert.equal(I.formatTime(r.seconds), "1:35");
  assert.equal(I.VERDICT.length, 3);
});

test("note block and merge: checklist, keywords, verdict, canvas; your text kept", () => {
  let r = I.tick(I.star(I.setVerdict(I.normalize({ itemId: "b1", title: "Peak" }), { about: "Practice, not talent." }), "practice"), "contents");
  const block = I.noteBlock(r, { canvasOutline: "- practice *(keyword)*", readerLink: "R?item=b1" });
  for (const bit of ["Checklist: 1 of 7 done", "- [x] Contents", "- [ ] Index", "**Keywords:** practice", "## My verdict", "**What is it about as a whole?**", "Practice, not talent.", "## Canvas", "- practice *(keyword)*", "[Open in Reader](R?item=b1)"]) assert.ok(block.includes(bit), bit);
  assert.ok(!block.includes("What kind of book"), "empty answers are left out");
  const note = I.merge(null, "Peak", block);
  assert.ok(note.startsWith("# Peak — inspection\n\n"));
  const mine = `${note}\nMy own thoughts.`;
  const again = I.merge(mine, "Peak", I.noteBlock(I.tick(r, "index")));
  assert.ok(again.includes("- [x] Index") && again.endsWith("My own thoughts.") && again.split(I.START).length === 2);
});

test("scaffold: the heading tree, pictures with captions (decoration left out), PDF picture pages", () => {
  const tree = I.headingTree({ paragraphs: ["Part I", "Ch 1", "S 1.1", "text", "Ch 2", "Part II", "Ch 3"], levels: [[0, 1], [1, 2], [2, 3], [4, 2], [5, 1], [6, 2]] });
  assert.deepEqual(tree.map((n) => [n.title, n.children.map((c) => [c.title, c.children.map((g) => g.title)])]),
    [["Part I", [["Ch 1", ["S 1.1"]], ["Ch 2", []]]], ["Part II", [["Ch 3", []]]]]);
  assert.deepEqual(I.headingTree({ paragraphs: ["a", "b", "c"], levels: [], toc: [{ index: 0, title: "One", level: 1 }, { index: 2, title: "Two", level: 1 }] }).map((n) => n.title), ["One", "Two"]);
  const figs = I.figures({ ...book, cover: "c.jpg", figures: [{ before: 5, src: "a.png", alt: "" }, { before: 9, src: "b.png", alt: "The violin study" }, { before: 9, src: "icon.png" }, { before: 0, src: "c.jpg" }] }, { "icon.png": [32, 32], "a.png": [600, 400] });
  assert.deepEqual(figs.map((f) => [f.src, f.index, f.caption]), [["a.png", 5, "Chapter 1"], ["b.png", 9, "The violin study"]]);
  assert.deepEqual(I.imagePages([[], [[40, 40]], [[800, 600]], null, [[300, 90], [130, 500]]]), [2, 4]);
  const map = { spans: [[0, 0, 0, 0, 5], [0, 1, 0, 0, 5], [0, 1, 1, 0, 5, 9, 2, 0, 0, 5], [0, 4, 0, 0, 5]] };
  assert.equal(I.paragraphOfPage(map, 1), 1);
  assert.equal(I.paragraphOfPage(map, 2), 2);
  assert.equal(I.paragraphOfPage(map, 3), 2); // no text on page 3: the paragraph before
});

const sbook = {
  paragraphs: [
    "Part One", "Chapter 1", "Myelin is the insulation that wraps nerve fibres and it grows with deliberate practice over many years.", "Filler sentence that is long enough to count but holds nothing special at all here.",
    "Chapter 2", "Why do some violinists practise for ten thousand hours while others quit within a single year?", "More filler text in chapter two that goes on and on without keywords at all.",
    "Part Two", "Chapter 3", "In 90 percent of cases the most practised students became the best, the study found again.", "About the Book", "This book shows how talent is grown, not given, through practice.",
  ],
  levels: [[0, 1], [1, 2], [4, 2], [7, 1], [8, 2], [10, 1]],
  toc: [{ index: 0, title: "Part One", level: 1 }, { index: 1, title: "Chapter 1", level: 2 }, { index: 4, title: "Chapter 2", level: 2 }, { index: 7, title: "Part Two", level: 1 }, { index: 8, title: "Chapter 3", level: 2 }, { index: 10, title: "About the Book", level: 1 }],
};

test("scope: chosen headings → ranges, names, cut tree and checklist; saved scopes with their own canvases", () => {
  assert.deepEqual(I.scopeRanges(sbook, []), [[0, 12]]);
  assert.deepEqual(I.scopeRanges(sbook, [1, 4]), [[1, 7]]); // ch 1 and 2, merged
  assert.deepEqual(I.scopeRanges(sbook, [0]), [[0, 7]]); // a part holds its chapters
  assert.deepEqual(I.scopeRanges(sbook, [1, 8]), [[1, 4], [8, 10]]);
  assert.equal(I.scopeName(sbook, [1]), "Chapter 1");
  assert.equal(I.scopeName(sbook, [1, 4]), "Chapter 1 – Chapter 2");
  assert.equal(I.scopeName(sbook, [1, 4, 8]), "Chapter 1 + 2 more");
  assert.deepEqual(I.scopedTree(sbook, [[8, 10]]).map((n) => [n.title, n.children.map((c) => c.title)]), [["Part Two", ["Chapter 3"]]]);
  const pivotal = I.checklist(sbook, [[1, 4]]).find((s) => s.id === "pivotal").jumps;
  assert.ok(pivotal.every((j) => j.chapter === "Part One"), JSON.stringify(pivotal)); // chapters at the top level
  let r = I.normalize(null, "b");
  let x = I.addScope(r, sbook, [4, 1]);
  r = x.record;
  assert.equal(x.scope.name, "Chapter 1 – Chapter 2");
  assert.equal(I.addScope(r, sbook, [1, 4]).scope.id, x.scope.id); // the same scope again
  r = I.setCanvas(r, { items: [{ id: "n1" }] });
  assert.equal(r.scopes[0].canvas.items.length, 1);
  assert.equal(r.canvas, null);
  r = I.chooseScope(r, null);
  r = I.setCanvas(r, { items: [{ id: "w" }] });
  assert.deepEqual(I.canvases(r).map((c) => c.name), ["Whole book", "Chapter 1 – Chapter 2"]);
  assert.equal(I.canvasOf(r, x.scope.id).items[0].id, "n1");
  assert.equal(I.removeScope(I.chooseScope(r, x.scope.id), x.scope.id).scope, null);
});

test("blurbs: the OPF description, an About-the-book section, a PDF's last page, an article's lede", () => {
  const opf = '<metadata><dc:title>Peak</dc:title><dc:description>&lt;p&gt;The &amp;quot;secret&amp;quot; of &lt;b&gt;experts&lt;/b&gt;&lt;/p&gt;&lt;p&gt;is &lt;i&gt;practice&lt;/i&gt;, mostly.&lt;/p&gt;</dc:description></metadata>';
  assert.equal(I.opfDescription(opf), 'The "secret" of experts is practice, mostly.');
  assert.equal(I.opfDescription("<metadata/>"), "");
  const b = I.blurbs(sbook, { description: "From the publisher." });
  assert.deepEqual(b.map((x) => [x.source, x.label]), [["description", "Publisher's description"], ["section", "About the Book"]]);
  assert.equal(b[1].text, "This book shows how talent is grown, not given, through practice.");
  assert.equal(I.blurbs(sbook, { kind: "pdf" }).find((x) => x.source === "back").index, 11);
  assert.equal(I.blurbs({ paragraphs: ["Title", "The lede of this article is long enough to count as one."], levels: [[0, 1]] }, { kind: "article" })[0].source, "lede");
});

test("snippets: verbatim lines from different chapters within the scope; shuffle gives the next ones", () => {
  const S = require("./search-index.js");
  const keywords = ["myelin", "practice", "violinist"].map(S.stem);
  const all = I.snippets(sbook, { keywords, count: 6 });
  assert.ok(all.length >= 2);
  assert.equal(new Set(all.slice(0, 2).map((x) => x.chapter)).size, 2); // one per chapter first
  for (const x of all) assert.equal(sbook.paragraphs[x.index].slice(x.start, x.end), x.text); // verbatim, with its place
  assert.ok(all.some((x) => /\?$/.test(x.text)), "the author's question");
  const scoped = I.snippets(sbook, { keywords, ranges: [[8, 10]] });
  assert.deepEqual(scoped.map((x) => x.index), [9]); // a claim with a number
  const next = I.snippets(sbook, { keywords, count: 6, round: 1 });
  assert.ok(next.every((x) => !all.slice(0, 2).some((y) => y.text === x.text && y.chapter === x.chapter) || all.length > 2));
});

test("headings set as two lines are one; a text without headings splits into even parts", () => {
  const book = { paragraphs: ["PART ONE", "Rise", "1", "Corsica", "text a", "2", "Revolution", "text b", "PART TWO", "Mastery", "3", "Consul", "text c"],
    levels: [[0, 1], [1, 1], [2, 2], [3, 2], [5, 2], [6, 2], [8, 1], [9, 1], [10, 2], [11, 2]] };
  const tree = I.headingTree(book);
  assert.deepEqual(tree.map((n) => n.title), ["PART ONE: Rise", "PART TWO: Mastery"]);
  assert.deepEqual(tree[0].children.map((n) => [n.title, n.index]), [["1. Corsica", 2], ["2. Revolution", 5]]);
  assert.deepEqual(I.scopeRanges(book, [0]), [[0, 8]]); // a part runs to the next part
  assert.deepEqual(I.scopeRanges(book, [2]), [[2, 5]]);
  const text = Array.from({ length: 100 }, (_, i) => `Line ${String(i).padStart(3, "0")} of the long article`);
  const parts = I.evenParts(text, 10);
  assert.equal(parts.length, 10);
  assert.deepEqual([parts[0].index, parts[2].title], [0, "Part 3 · ¶ 21–30 · “Line 020 of the long…”"]);
  assert.deepEqual(I.scopeRanges({ paragraphs: text, toc: parts }, [parts[2].index]), [[20, 30]]);
  assert.deepEqual(I.evenParts(["one"]), []);
  // A book's title just before its first chapter stays apart.
  assert.deepEqual(I.headingTree({ paragraphs: ["Peak", "Chapter 1: Practice", "text"], levels: [[0, 1], [1, 1]] }).map((n) => n.title), ["Peak", "Chapter 1: Practice"]);
});
