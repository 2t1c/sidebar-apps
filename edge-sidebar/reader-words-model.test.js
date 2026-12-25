// The word list (ReaderWordsModel): entries, sentences, adding, removing and restoring, views.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./reader-words-model.js");
const L = require("./listen-model.js");

const found = { word: "Ephemeral", phonetic: "", senses: [{ part: "adjective", text: "Lasting for a short period of time.", example: "" }, { part: "noun", text: "Something short-lived." }] };
const para = "It was spring. The ephemeral bloom walked past the garden. Then it rained.";
const place = (extra = {}) => ({ itemId: "b1", title: "Words", section: "Chapter One", index: 3, charIndex: para.indexOf("ephemeral"), paragraph: para, ...extra });

test("an entry has the shape the Journal will read", () => {
  const e = M.make(found, place(), 1000, L.sentenceBounds);
  assert.deepEqual(Object.keys(e).sort(), ["at", "charIndex", "id", "index", "itemId", "meaning", "part", "section", "sentence", "title", "word"]);
  assert.equal(e.word, "ephemeral");
  assert.equal(e.meaning, "Lasting for a short period of time.");
  assert.equal(e.part, "adjective");
  assert.equal(e.sentence, "The ephemeral bloom walked past the garden.");
  assert.equal(e.itemId, "b1"); assert.equal(e.index, 3); assert.equal(e.charIndex, 19); assert.equal(e.at, 1000);
  assert.equal(M.make(null, place()), null);
  assert.equal(M.make(found, { ...place(), itemId: "" }), null);
  assert.equal(M.make(found, { ...place(), index: undefined }), null);
});

test("short meanings and long sentences are cut", () => {
  assert.equal(M.shorten("a b c", 10), "a b c");
  const long = "word ".repeat(60);
  const s = M.shorten(long, 40);
  assert.ok(s.length <= 40 && s.endsWith("…"), s);
  const sentence = `${"alpha ".repeat(80)}target ${"omega ".repeat(80)}end.`;
  const out = M.sentenceAt(sentence, sentence.indexOf("target"), L.sentenceBounds);
  assert.ok(out.length <= 282 && out.includes("target") && out.startsWith("…") && out.endsWith("…"), out);
  assert.equal(M.sentenceAt("", 0, L.sentenceBounds), "");
});

test("adding: newest first, the same word in the same paragraph replaced (same id)", () => {
  const a = M.make(found, place(), 1000, L.sentenceBounds);
  const b = M.make({ word: "garden", senses: [{ part: "noun", text: "A plot." }] }, place({ charIndex: 50 }), 2000, L.sentenceBounds);
  let list = M.add(M.add([], a), b);
  assert.deepEqual(list.map((e) => e.word), ["garden", "ephemeral"]);
  const again = M.make(found, place(), 3000, L.sentenceBounds);
  list = M.add(list, again);
  assert.deepEqual(list.map((e) => e.word), ["ephemeral", "garden"]);
  assert.equal(list[0].id, a.id);
  assert.equal(list[0].at, 3000);
  // Another paragraph or book is another entry.
  list = M.add(list, M.make(found, place({ index: 9 }), 4000, L.sentenceBounds));
  list = M.add(list, M.make(found, place({ itemId: "b2" }), 5000, L.sentenceBounds));
  assert.equal(list.length, 4);
  assert.equal(M.add(list, { bad: 1 }).length, 4);
  assert.equal(M.add(Array.from({ length: 5 }, (_, i) => ({ ...a, id: "x" + i, index: i })), b, 3).length, 3);
});

test("remove and restore in its place by time; junk is dropped", () => {
  const mk = (w, at, index) => ({ ...M.make({ word: w, senses: [{ text: "m" }] }, place({ index }), at, L.sentenceBounds), id: w });
  const list = [mk("c", 30, 1), mk("b", 20, 2), mk("a", 10, 3)];
  const gone = M.remove(list, "b");
  assert.deepEqual(gone.map((e) => e.id), ["c", "a"]);
  assert.deepEqual(M.restore(gone, list[1]).map((e) => e.id), ["c", "b", "a"]);
  assert.deepEqual(M.restore(list, list[1]).map((e) => e.id), ["c", "b", "a"]);
  assert.deepEqual(M.clean([null, 3, { id: "x" }, list[0]]).map((e) => e.id), ["c"]);
  assert.deepEqual(M.clean("nope"), []);
});

test("views: this book in reading order, all books newest first", () => {
  const mk = (id, itemId, index, at) => ({ id, word: id, itemId, index, charIndex: 0, at, meaning: "", sentence: "", title: "", section: "" });
  const list = [mk("x", "b1", 9, 30), mk("y", "b2", 1, 20), mk("z", "b1", 2, 10)];
  assert.deepEqual(M.view(list, "b1").map((e) => e.id), ["z", "x"]);
  assert.deepEqual(M.view(list).map((e) => e.id), ["x", "y", "z"]);
  assert.match(M.formatDate(new Date(2026, 10, 19).getTime(), new Date(2026, 10, 20).getTime()), /19 Nov/);
  assert.match(M.formatDate(new Date(2025, 0, 2).getTime(), new Date(2026, 10, 20).getTime()), /2025/);
});
