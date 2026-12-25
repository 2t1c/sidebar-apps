// Highlights and notes in the Reader (HighlightModel): making one from a selection, finding it again
// after the text moved, what a tap hits, and the note "Send to Notes" writes.
const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("./highlight-model.js");

const P = ["Reading is a recent invention.", "The brain reuses old circuits for it. Old circuits learn fast.", "That is the whole story."];

test("make: a selection in one paragraph, ends trimmed, with context and a fresh id", () => {
  const h = H.make(P, "item1", { index: 1, start: 3, endIndex: 1, end: 20 }, "green", 1000, "Chapter 1");
  assert.equal(h.text, "brain reuses old");
  assert.deepEqual([h.index, h.start, h.endIndex, h.end], [1, 4, 1, 20]);
  assert.equal(h.text, P[1].slice(h.start, h.end));
  assert.equal(h.color, "green");
  assert.equal(h.itemId, "item1");
  assert.equal(h.heading, "Chapter 1");
  assert.ok(h.prefix.endsWith("\nThe "));
  assert.ok(h.suffix.startsWith(" circuits"));
  assert.match(h.id, /^h/);
  assert.equal(h.createdAt, 1000);
  assert.equal(H.make(P, "x", { index: 0, start: 7, end: 8 }), null, "a single space is not a highlight");
  assert.equal(H.make(P, "x", { index: 0, start: 0, end: 7 }, "purple").color, "yellow", "unknown colour falls back");
});

test("make: across paragraphs, and a backwards selection", () => {
  const h = H.make(P, "i", { index: 1, start: 51, endIndex: 0, end: 13 });
  assert.deepEqual([h.index, h.start, h.endIndex, h.end], [0, 13, 1, 50]);
  assert.equal(h.text, "recent invention.\nThe brain reuses old circuits for it. Old circuits");
});

test("anchor: unchanged text keeps its offsets; moved text is found by its quote and context", () => {
  const h = H.make(P, "i", { index: 1, start: 38, end: 50 }); // "Old circuits"
  assert.deepEqual(H.anchor(P, h), { index: 1, start: 38, endIndex: 1, end: 50, moved: false });
  // A paragraph added before it, and words added in front: offsets drift, the quote is found again.
  const changed = ["A new first paragraph.", P[0], "Today the brain reuses old circuits for it. Old circuits learn fast.", P[2]];
  const at = H.anchor(changed, h);
  assert.equal(at.moved, true);
  assert.equal(changed[at.index].slice(at.start, at.end), "Old circuits");
  assert.equal(at.index, 2);
  // "Old circuits" vs "old circuits": the quote is exact, so the capitalised one is picked, not the first match.
  assert.equal(at.start, changed[2].indexOf("Old circuits"));
});

test("anchor: two copies of the quote → the one whose surroundings match", () => {
  const text = ["the cat sat. the dog ran.", "later the cat sat again."];
  const h = H.make(text, "i", { index: 1, start: 6, end: 17 }); // "the cat sat" in paragraph 1
  const shifted = ["Intro.", ...text];
  const at = H.anchor(shifted, h);
  assert.deepEqual([at.index, shifted[at.index].slice(at.start, at.end)], [2, "the cat sat"]);
});

test("anchor: a quote that is gone is an orphan (null); across paragraphs still works", () => {
  const h = H.make(P, "i", { index: 2, start: 0, end: 4 });
  assert.equal(H.anchor(["Something else entirely."], h), null);
  const multi = H.make(P, "i", { index: 0, start: 20, endIndex: 1, end: 9 });
  const at = H.anchor(["Intro.", ...P], multi);
  assert.deepEqual([at.index, at.endIndex], [1, 2]);
  assert.equal(H.anchor(P, null), null);
});

test("partIn: the piece of a highlight inside each paragraph", () => {
  const at = { index: 0, start: 20, endIndex: 2, end: 4 };
  assert.deepEqual(H.partIn(at, 0, 30), [20, 30]);
  assert.deepEqual(H.partIn(at, 1, 62), [0, 62]);
  assert.deepEqual(H.partIn(at, 2, 24), [0, 4]);
  assert.equal(H.partIn(at, 3, 10), null);
  assert.equal(H.partIn({ index: 1, start: 5, endIndex: 1, end: 5 }, 1, 10), null);
});

test("hit: a tap finds the highlight under it (the newest when they overlap)", () => {
  const lengths = H.lengthsOf(P);
  const a = { h: { id: "a", createdAt: 1 }, at: { index: 1, start: 4, endIndex: 1, end: 20 } };
  const b = { h: { id: "b", createdAt: 2 }, at: { index: 1, start: 10, endIndex: 2, end: 4 } };
  const orphan = { h: { id: "o", createdAt: 3 }, at: null };
  assert.equal(H.hit([a, b, orphan], lengths, 1, 5).h.id, "a");
  assert.equal(H.hit([a, b, orphan], lengths, 1, 12).h.id, "b");
  assert.equal(H.hit([a, b], lengths, 2, 2).h.id, "b");
  assert.equal(H.hit([a, b], lengths, 1, 20 + 50), null);
  assert.equal(H.hit([a], lengths, 1, 20), null, "the end is exclusive");
});

test("edit: colour and note; a note is trimmed and capped; sorted is reading order", () => {
  const h = H.make(P, "i", { index: 0, start: 0, end: 7 }, "yellow", 1);
  const e = H.edit(h, { color: "blue", note: "  Remember this  \r\n" }, 5);
  assert.equal(e.color, "blue");
  assert.equal(e.note, "Remember this");
  assert.equal(e.updatedAt, 5);
  assert.equal(H.edit(h, { color: "nope" }).color, "yellow");
  assert.equal(H.edit(h, { note: "x".repeat(5000) }).note.length, H.MAX_NOTE);
  const list = [{ index: 2, start: 0, createdAt: 1 }, { index: 0, start: 9, createdAt: 2 }, { index: 0, start: 1, createdAt: 3 }];
  assert.deepEqual(H.sorted(list).map((x) => x.createdAt), [3, 2, 1]);
  assert.equal(H.snippet("word ".repeat(100), 20), "word word word word…");
});

test("noteText: title, source link, quotes as quote blocks with notes, grouped by chapter", () => {
  const hs = [
    { text: "First quote", note: "My thought\nsecond line", section: "Chapter 1" },
    { text: "Second quote\nacross a paragraph", note: "", section: "Chapter 1" },
    { text: "Third quote", note: "", section: "Chapter 2" },
  ];
  const md = H.noteText({ title: "How the brain learns", url: "https://example.com/a", site: "example.com", kind: "web" }, hs, Date.UTC(2026, 9, 24, 12));
  const lines = md.split("\n");
  assert.equal(lines[0], "# How the brain learns");
  assert.ok(lines.includes("[example.com](https://example.com/a)"));
  assert.ok(lines.some((l) => /^3 highlights · updated October 24, 2026$/.test(l)));
  assert.equal(lines.filter((l) => l === "## Chapter 1").length, 1, "one heading per chapter");
  assert.ok(lines.indexOf("## Chapter 2") > lines.indexOf("> Second quote"));
  assert.deepEqual(lines.slice(lines.indexOf("> First quote"), lines.indexOf("> First quote") + 4), ["> First quote", "", "My thought", "second line"]);
  assert.ok(lines.includes("> across a paragraph"));
  // A book: no link, its title and author instead; a stored heading when no section is known.
  const book = H.noteText({ title: "Napoleon", author: "Napoleon · Andrew Roberts", kind: "file" }, [{ text: "Q", heading: "Part One" }], 0);
  assert.match(book, /^# Napoleon\n\nNapoleon · Andrew Roberts\n1 highlight/);
  assert.match(book, /## Part One\n\n> Q\n$/);
  // Not a web link (javascript:, the extension): no link line.
  assert.doesNotMatch(H.noteText({ title: "T", url: "javascript:alert(1)" }, [], 0), /\]\(/);
});
