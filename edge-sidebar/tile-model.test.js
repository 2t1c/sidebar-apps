const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("./tile-model.js");

const area = { left: 0, top: 25, width: 1440, height: 875 };

test("layout splits the work area; the stable side can be left or right", () => {
  assert.deepEqual(T.layout(area, 0.5, "left"), {
    stable: { left: 0, top: 25, width: 720, height: 875 },
    swap: { left: 720, top: 25, width: 720, height: 875 },
  });
  const right = T.layout(area, 0.6, "right");
  assert.deepEqual(right.stable, { left: 576, top: 25, width: 864, height: 875 });
  assert.deepEqual(right.swap, { left: 0, top: 25, width: 576, height: 875 });
});

test("layout never makes a side narrower than the minimum", () => {
  const { stable, swap } = T.layout(area, 0.05);
  assert.equal(stable.width, T.MIN_WIDTH);
  assert.equal(swap.width, 1440 - T.MIN_WIDTH);
});

test("resizing one window gives the other the rest of the width", () => {
  const moved = { left: 0, top: 25, width: 900, height: 875 };
  const { partner, ratio } = T.partnerFor(area, moved, "stable", "left");
  assert.deepEqual(partner, { left: 900, top: 25, width: 540, height: 875 });
  assert.equal(ratio, 0.625);
  const fromSwap = T.partnerFor(area, { left: 500, top: 25, width: 940, height: 875 }, "swap", "left");
  assert.deepEqual(fromSwap.partner, { left: 0, top: 25, width: 500, height: 875 });
  assert.equal(fromSwap.ratio, +(500 / 1440).toFixed(4));
});

test("picks the display that holds most of the window", () => {
  const displays = [
    { isPrimary: true, workArea: { left: 0, top: 25, width: 1440, height: 875 } },
    { isPrimary: false, workArea: { left: 1440, top: 0, width: 1920, height: 1080 } },
  ];
  assert.equal(T.displayFor(displays, { left: 1500, top: 50, width: 800, height: 600 }).left, 1440);
  assert.equal(T.displayFor(displays, { left: 100, top: 50, width: 800, height: 600 }).left, 0);
});

test("cycling walks the stable window's tabs, skipping the stable one, and wraps", () => {
  const tabs = [{ id: 1, index: 0 }, { id: 2, index: 1 }, { id: 3, index: 2 }, { id: 4, index: 3 }];
  // Tab 2 is stable; the swap tab came from index 2 (between 2 and 3 once it returns).
  assert.equal(T.cycleTarget(tabs, 2, 2, 1), 3);
  assert.equal(T.cycleTarget(tabs, 2, 2, -1), 1);
  assert.equal(T.cycleTarget(tabs, 2, 4, 1), 1);
  assert.equal(T.cycleTarget(tabs, 2, 0, -1), 4);
  assert.equal(T.cycleTarget([{ id: 2, index: 0 }], 2, 1, 1), null);
});

test("returning tabs go back where they came from, within bounds", () => {
  assert.equal(T.returnIndex(3, 5), 3);
  assert.equal(T.returnIndex(9, 5), 5);
  assert.equal(T.returnIndex(undefined, 5), 5);
});

test("swapping keeps every tab's place in the strip", () => {
  // Strip a b c d e; b is on the swap side (home 1) so the strip shows a c d e.
  const strip = ["a", "c", "d", "e"];
  const swap = (list, home, takenId, returning) => {
    const taken = list.indexOf(takenId);
    const { returnAt, nextHome } = T.slots(home, taken, true);
    const next = list.filter((x) => x !== takenId);
    next.splice(returnAt, 0, returning);
    return { list: next, home: nextHome };
  };
  let s = swap(strip, 1, "c", "b");      // next: c in, b back
  assert.deepEqual(s, { list: ["a", "b", "d", "e"], home: 2 });
  s = swap(s.list, s.home, "b", "c");    // previous: b in, c back
  assert.deepEqual(s, { list: ["a", "c", "d", "e"], home: 1 });
  s = swap(s.list, s.home, "e", "b");    // click e: b back
  assert.deepEqual(s, { list: ["a", "b", "c", "d"], home: 4 });
  assert.deepEqual(T.slots(2, null), { returnAt: 2, nextHome: null });
});
