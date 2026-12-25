// Time left at your pace, the chapter line and the pacer's sums (ReaderPaceModel).
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./reader-pace-model.js");
const L = require("./listen-model.js");

const day = (items) => ({ items, s: 0 });

test("Listen's 1× speed and the usual reading pace match ListenModel", () => {
  assert.equal(M.LISTEN_CPM, 1 / L.secondsFor(1, 1) * 60);
  assert.equal(M.DEFAULT_CPM, L.READ_CHARS_PER_MINUTE);
  assert.equal(M.rateFor(900), 1);
  assert.equal(M.rateFor(1800), 2);
  assert.equal(M.rateFor(null), 1300 / 900);
});

test("characters of a paragraph range, skipped ones weigh nothing", () => {
  assert.equal(M.rangeChars([10, 0, 20, 5], 0, 2), 11 + 21);
  assert.equal(M.rangeChars([10, 20], 1, 9), 21);
});

test("reading pace: this book once it has three minutes, else all books, else none", () => {
  const w = Array(100).fill(99); // 100 chars a paragraph with the space
  const stats = { days: { "2026-11-18": day({ a: { ms: 240000, p: [[0, 39]] }, b: { ms: 60000, p: [[0, 9]] } }) } };
  assert.equal(M.readingPace(stats, { a: w, b: w }, "a"), 4000 / 4); // 4,000 chars in 4 min
  // b alone has one minute: the pace of both books together.
  assert.equal(M.readingPace(stats, { a: w, b: w }, "b"), 5000 / 5);
  assert.equal(M.readingPace({ days: {} }, { a: w }, "a"), null);
  assert.equal(M.readingPace(null, {}, "a"), null);
  // Days add up; a pace out of reason is clamped.
  const two = { days: { d1: day({ a: { ms: 120000, p: [[0, 9]] } }), d2: day({ a: { ms: 120000, p: [[10, 19]] } }) } };
  assert.equal(M.readingPace(two, { a: w }, "a"), 2000 / 4);
  const skim = { days: { d1: day({ a: { ms: 180000, p: [[0, 99]] } }) } };
  assert.equal(M.readingPace(skim, { a: Array(100).fill(9999) }, "a"), 4000);
});

test("characters a word, from a sample", () => {
  assert.equal(M.charsPerWord(["short"]), 6);
  const p = Array(20).fill("one two three four five");
  assert.ok(Math.abs(M.charsPerWord(p) - 24 / 5) < 1e-9);
  assert.equal(M.wordsPerMinute(1500, 6), 250);
});

test("chapter span and how far through it", () => {
  const toc = [{ index: 0, title: "One", level: 1 }, { index: 3, title: "Part", level: 2 }, { index: 5, title: "Two", level: 1 }];
  assert.deepEqual(M.chapterSpan(toc, 1, 10), [0, 5]);
  assert.deepEqual(M.chapterSpan(toc, 4, 10), [3, 5]);
  assert.deepEqual(M.chapterSpan(toc, 7, 10), [5, 10]);
  assert.deepEqual(M.chapterSpan([], 7, 10), [0, 10]);
  // It ends where ListenModel says the chapter ends.
  for (const i of [0, 2, 3, 4, 6, 9]) assert.equal(M.chapterSpan(toc, i, 10)[1], L.chapterEnd(toc, i, 10));
  const w = Array(10).fill(9);
  assert.equal(M.chapterFraction(w, toc, 5, 0), 0);
  assert.equal(M.chapterFraction(w, toc, 7, 5), (20 + 5) / 50);
  assert.equal(M.chapterFraction(w, [], 5, 0), 0.5);
  assert.equal(M.chapterFraction([], [], 0, 0), 0);
});

test("pacer speed steps and limits", () => {
  assert.equal(M.stepWpm(250, 1), 275);
  assert.equal(M.stepWpm(250, -1), 225);
  assert.equal(M.stepWpm(800, 1), 800);
  assert.equal(M.stepWpm(100, -1), 100);
  assert.equal(M.stepWpm(262, 1), 275);
  assert.equal(M.validWpm("300"), 300);
  assert.equal(M.validWpm("x"), 250);
  assert.equal(M.validWpm(5000), 250);
  assert.equal(M.zoneMs(5, 300), 1000);
  assert.equal(M.zoneMs(0, 300), 200);
  assert.equal(M.zoneMs(1, 800), 120);
});

test("finding zones by place", () => {
  const z = [{ index: 1, start: 0, end: 10 }, { index: 1, start: 11, end: 20 }, { index: 2, start: 0, end: 8 }];
  assert.equal(M.indexAt(z, { index: 1, charIndex: 11 }), 1);
  assert.equal(M.indexAt(z, { index: 1, charIndex: 12 }), -1);
  assert.equal(M.indexAt(z, null), -1);
  assert.equal(M.firstFrom(z, { index: 1, charIndex: 5 }), 1);
  assert.equal(M.firstFrom(z, { index: 0, charIndex: 99 }), 0);
  assert.equal(M.firstFrom(z, { index: 3, charIndex: 0 }), -1);
  assert.equal(M.firstAfter(z, z[1]), 2);
  assert.equal(M.firstAfter(z, z[2]), -1);
  assert.equal(M.firstAfter([{ index: 4, start: 0, end: 3 }], z[2]), 0);
});
