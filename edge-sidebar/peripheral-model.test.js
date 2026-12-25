// Peripheral reading (PeripheralModel): words, lines from word boxes, zones and their anchors.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./peripheral-model.js");

const box = (left, right, top = 0) => ({ left, right, top, bottom: top + 20 });
// Words of 50px with 10px gaps on a row.
const row = (n, top, startAt = 0) => Array.from({ length: n }, (_, i) => ({ start: startAt + i * 6, end: startAt + i * 6 + 5, box: box(i * 60, i * 60 + 50, top) }));

test("words with their offsets", () => {
  assert.deepEqual(M.words("  The  cat\nsat."), [{ start: 2, end: 5 }, { start: 7, end: 10 }, { start: 11, end: 15 }]);
  assert.deepEqual(M.words(""), []);
});

test("lines: words grouped by row, a wrap starts a new line, empty boxes skipped", () => {
  const ws = [...row(4, 0), { start: 99, end: 99, box: { left: 5, right: 5, top: 0, bottom: 20 } }, ...row(3, 24, 30)];
  const ls = M.lines(ws);
  assert.equal(ls.length, 2);
  assert.deepEqual(ls.map((l) => l.words.length), [4, 3]);
  assert.deepEqual([ls[0].left, ls[0].right], [0, 230]);
});

test("zones: 3 spots split a line in thirds, the anchor is nearest each middle", () => {
  const [line] = M.lines(row(9, 0)); // 0..530 wide
  const zs = M.zones(line, 3);
  assert.equal(zs.length, 3);
  assert.deepEqual(zs.map((z) => z.words.length), [3, 3, 3]);
  assert.deepEqual(zs.map((z) => z.anchor.start), [6, 24, 42]); // words 1, 4, 7: the middle of each third
  const two = M.zones(line, 2);
  assert.deepEqual(two.map((z) => z.words.length), [4, 5]); // the middle word sits on the halfway line: second half
  assert.equal(M.zones(line, 0).length, 0);
});

test("a short line gets one zone per word; zoneAt finds the zone of a character", () => {
  const [line] = M.lines(row(2, 0));
  const zs = M.zones(line, 3);
  assert.equal(zs.length, 2);
  const [long] = M.lines(row(9, 0));
  const z3 = M.zones(long, 3);
  assert.equal(M.zoneAt(z3, 0), 0);
  assert.equal(M.zoneAt(z3, 19), 1);
  assert.equal(M.zoneAt(z3, 50), 2);
  assert.equal(M.zoneAt([], 3), -1);
});

test("the setting cycles off → 2 → 3 → off, with its label", () => {
  assert.equal(M.next(0), 2); assert.equal(M.next(2), 3); assert.equal(M.next(3), 0); assert.equal(M.next("x"), 2);
  assert.equal(M.label(0), "Peripheral reading: off");
  assert.equal(M.label(3), "Peripheral reading: 3 spots a line");
});
