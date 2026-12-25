"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("./reading-place-model.js");
const L = require("./listen-model.js");
const S = require("./reader-sync-model.js");
const O = require("./reader-picture-model.js");

// ── Looking around, then reading on ──
const walk = (moves) => { let wait = P.look(0); const out = []; for (const [at, screens] of moves) { const s = P.step(wait, screens, at); wait = s.wait; out.push(s.read); } return out; };

test("flicking through pages after a jump never counts as reading", () => {
  assert.deepEqual(walk([[1000, 1], [2500, 1], [4000, 1], [9000, 1], [15000, 1], [24000, 1]]), [false, false, false, false, false, false]);
});
test("staying on a page and then turning it does, forwards only", () => {
  assert.deepEqual(walk([[1000, 1], [12000, 1]]), [false, true]);
  assert.deepEqual(walk([[12000, -1], [13000, 1]]), [false, false], "back first: the wait starts again");
  assert.deepEqual(walk([[P.STAY - 1, 1]]), [false]);
  assert.deepEqual(walk([[P.STAY, 1]]), [true]);
});
test("a long jump is never reading on, however long you waited", () => {
  assert.deepEqual(walk([[60000, 4], [65000, 0.3], [70500, 0.3]]), [false, false, true]);
});
test("scrolling: small steps within the screen add up to reading, a quick run doesn't", () => {
  assert.deepEqual(walk([[3000, 0.2], [7000, 0.2], [11000, 0.2]]), [false, false, true]);
  assert.deepEqual(walk([[1000, 0.5], [2000, 0.5], [11500, 0.2]]), [false, false, false], "0.5 + 0.5 left the screen at 2 s");
  assert.deepEqual(walk([[1000, -0.2], [12000, 0.1], [13000, 0.3]]), [false, false, true], "a little back, then on");
});
// ── Too fast to be reading ──
const flick = (moves) => { let r = P.calm(0); return moves.map(([at, screens]) => { r = P.rush(r, screens, at); return r.fast; }); };
const every = (n, ms, screens = 1) => Array.from({ length: n }, (_, i) => [i * ms, screens]);

test("one, two, even three quick turns are reading; a fourth is flicking", () => {
  assert.deepEqual(flick(every(4, 150)), [false, false, false, true]);
  assert.deepEqual(flick(every(4, 150, -1)), [false, false, false, true], "backwards too");
});
test("a fast reader never counts as flicking, a glance at each page does", () => {
  assert.ok(!flick(every(200, P.PACE)).includes(true));
  assert.ok(flick(every(6, 1000)).includes(true), "a page a second, by the sixth");
  assert.ok(flick(every(5, 700)).includes(true));
});
test("scrolling counts the same however it is cut up", () => {
  assert.ok(!flick(every(100, 16, 0.02)).includes(true), "a swipe of two screens");
  assert.ok(flick(every(300, 16, 0.03)).includes(true), "a long one of nine");
  assert.ok(!flick(every(2000, 16, 0.008)).includes(true), "sixteen screens in half a minute");
});
test("after a long flick two seconds a screen is calm again soon", () => {
  let r = P.calm(0);
  for (const [at, s] of every(100, 40)) r = P.rush(r, s, at);
  assert.equal(P.ahead(r, 4000 + (P.RUSH + 1) * P.PACE), 0);
});
test("time away from the window doesn't count, time before it does", () => {
  const wait = P.resume(P.look(0), 6000, 50000);
  assert.ok(!P.step(wait, 1, 50000 + P.STAY - 6001).read);
  assert.ok(P.step(wait, 1, 50000 + P.STAY - 6000).read);
  assert.equal(P.resume(P.look(7000), 6000, 50000).since, 50000, "started again while away: starts now");
});
test("before and same compare the paragraph, then the character", () => {
  assert.ok(P.before({ index: 2, charIndex: 90 }, { index: 3, charIndex: 0 }) && P.before({ index: 3 }, { index: 3, charIndex: 1 }) && !P.before({ index: 3, charIndex: 1 }, { index: 3, charIndex: 1 }));
  assert.ok(P.same({ index: 3 }, { index: 3, charIndex: 0 }) && !P.same({ index: 3 }, { index: 3, charIndex: 2 }));
});

test("a place waits in localStorage until the worker has it", async () => {
  const kept = new Map(), sent = [];
  let awake = false, stored = false;
  global.localStorage = new Proxy({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) }, { ownKeys: () => [...kept.keys()], getOwnPropertyDescriptor: (t, k) => ({ value: kept.get(k), enumerable: true, configurable: true }) });
  global.chrome = { runtime: { sendMessage: (m) => { sent.push(m); return awake ? Promise.resolve(stored ? { ok: true } : { ok: false }) : Promise.reject(new Error("asleep")); } } };
  const msg = { op: "place", id: "b", index: 3, charIndex: 7, at: 5 };
  await P.post(msg);
  assert.deepEqual(P.late("b"), msg);
  awake = true;
  await P.post(msg);
  assert.deepEqual(P.late("b"), msg, "answered, but the write failed");
  stored = true;
  P.postLate();
  await new Promise((r) => setTimeout(r));
  assert.deepEqual([sent.length, P.late("b"), kept.size], [3, null, 0]);
  kept.set(P.LATE + "x", "{broken");
  P.postLate();
  assert.equal(kept.size, 0);
  delete global.localStorage; delete global.chrome;
});

// ── The place in the queue ──
const book = (more = {}) => ({ id: "b", source: "file", lengths: [10, 20, 30, 40], index: 1, charIndex: 5, status: "next", addedAt: 1, updatedAt: 100, placeAt: 100, ...more });
const other = { id: "o", source: "file", lengths: [5], index: 0, charIndex: 0, status: "next", addedAt: 1, updatedAt: 200 };

test("place: saves the place, its time, and moves the item up the lists", () => {
  const q = L.place([other, book()], "b", { index: 3, charIndex: 12, at: 500, count: 4 });
  assert.deepEqual([q[1].index, q[1].charIndex, q[1].placeAt, q[1].updatedAt], [3, 12, 500, 500]);
  assert.equal(q[0], other, "nothing else is touched");
  assert.equal(L.shelf(q)[0].id, "b");
});
test("place: touch false keeps its spot in the lists", () => {
  const q = L.place([other, book()], "b", { index: 3, charIndex: 12, at: 500 }, { touch: false });
  assert.deepEqual([q[1].index, q[1].updatedAt], [3, 100]);
  assert.equal(L.shelf(q)[0].id, "o");
});
test("place: nothing to change → null", () => {
  const at = { index: 2, charIndex: 0, at: 500 };
  assert.equal(L.place([other], "b", at), null, "gone");
  assert.equal(L.place([book()], "b", { index: 1, charIndex: 5, at: 500 }), null, "the same place");
  assert.equal(L.place([book({ placeAt: 900 })], "b", at), null, "a newer place (another window, the iPad)");
  assert.equal(L.place([book()], "b", { ...at, count: 9 }), null, "the text was replaced");
  assert.equal(L.place([book()], "b", { index: -1, charIndex: 0, at: 500 }), null);
  assert.equal(L.place([book()], "b", { index: 99, charIndex: 0, at: 500 })[0].index, 3, "kept inside the book");
});
test("place: a finished item stays finished, where it is in the list", () => {
  const q = L.place([book({ status: "done", index: 0, charIndex: 0 })], "b", { index: 2, charIndex: 3, at: 500 });
  assert.deepEqual([q[0].status, q[0].index, q[0].updatedAt], ["done", 2, 100]);
  assert.equal(L.progress(q[0]).started, false);
});
test("place: backwards is fine, and a picture's page is remembered until the place moves", () => {
  const q = L.place([book()], "b", { index: 0, charIndex: 0, at: 500, fig: "map.png" });
  assert.deepEqual([q[0].index, q[0].placeFig], [0, "map.png"]);
  assert.equal(L.place(q, "b", { index: 0, charIndex: 4, at: 600 })[0].placeFig, undefined);
  assert.equal(L.update(q, "b", { index: 2, charIndex: 0 }, 700)[0].placeFig, undefined);
  assert.equal(L.update(q, "b", { rate: 2 }, 700)[0].placeFig, "map.png");
});
test("update: the place's time moves only with the place, unless it brings its own", () => {
  assert.equal(L.update([book()], "b", { rate: 2 }, 700)[0].placeAt, 100);
  assert.equal(L.update([book()], "b", { index: 2 }, 700)[0].placeAt, 700);
  assert.equal(L.update([book()], "b", { index: 2, placeAt: 300 }, 700)[0].placeAt, 300);
});

// ── iPad sync: the newest place wins ──
test("sync: the place is sent with the time it moved", () => {
  const known = { value: { index: 1, charIndex: 5 }, updatedAt: 100 };
  assert.equal(S.progressOp("b", book({ index: 2, placeAt: 500 }), known, "mac", 9000).updatedAt, 500);
  assert.equal(S.progressOp("b", book({ index: 2, placeAt: 50 }), known, "mac", 9000).updatedAt, 101, "always after what the server has");
  assert.equal(S.progressOp("b", book({ index: 2, placeAt: undefined }), known, "mac", 9000).updatedAt, 9000);
});
test("sync: a place from the iPad is taken only when it is newer than the reading here", () => {
  const known = { value: { index: 1, charIndex: 5 }, updatedAt: 100 }, here = book({ index: 2, charIndex: 0, placeAt: 500 });
  const remote = (at) => ({ value: { index: 3, charIndex: 1 }, updatedAt: at, device: "ipad" });
  assert.deepEqual(S.pullProgress(remote(600), here, known, "mac").apply, { index: 3, charIndex: 1 });
  const kept = S.pullProgress(remote(400), here, known, "mac");
  assert.equal(kept.apply, null);
  assert.equal(S.progressOp("b", here, kept.known, "mac", 9000).updatedAt, 500, "and ours is sent");
  assert.deepEqual(S.pullProgress(remote(400), book(), known, "mac").apply, { index: 3, charIndex: 1 }, "not moved here: theirs");
  assert.equal(S.pullProgress(remote(400), here, null, "mac").apply, null);
});

// ── Pictures ──
test("pictures: ornaments and dividers aren't worth enlarging", () => {
  assert.ok(O.worth(800, 600) && O.worth(120, 120) && O.worth(400, 90));
  assert.ok(!O.worth(90, 90) && !O.worth(600, 40) && !O.worth(24, 24) && !O.worth(0, 0));
});
test("pictures: fit, zoom to its own size, and the point under the pointer stays", () => {
  assert.equal(O.fit(3000, 2000, 1000, 800), 1 / 3);
  assert.equal(O.fit(200, 100, 1000, 800), 2, "a small one grows, twice at most");
  assert.equal(O.zoomed(1 / 3), 1);
  assert.equal(O.zoomed(1), 2);
  assert.equal(O.clamp(0.01, 0.5), 0.5);
  assert.equal(O.clamp(99, 0.5), 4);
  // 1000 px wide box, a picture 3000 px wide fitted at 1/3: its point under x = 250 is 750 px in.
  assert.equal(Math.round(O.keep(250, 0, 1 / 3, 1)), 500);
});
test("pictures: the caption is the line after it when it reads like one, else a real alt text", () => {
  assert.equal(O.caption("img", "Figure 3.  The harbour in 1820"), "Figure 3. The harbour in 1820");
  assert.equal(O.caption("A map of the coast", "The next morning they left."), "A map of the coast");
  assert.equal(O.caption("image001.png", "The next morning they left."), "");
  assert.equal(O.caption("Image 4", null), "");
});

// ── Where an item opens; what reading keeps ──
test("placeOf: a finished item without a kept place opens at the top", () => {
  assert.deepEqual(L.placeOf({ status: "done", index: 0, charIndex: 400 }), { index: 0, charIndex: 0 });
  assert.deepEqual(L.placeOf({ status: "done", index: 4, charIndex: 2, placeAt: 9 }), { index: 4, charIndex: 2 }, "reread since");
  assert.deepEqual(L.placeOf({ status: "next", index: 4 }), { index: 4, charIndex: 0 });
});
test("place: an article read from Saved remembers it came from there, with its place in the order", () => {
  const web = { id: "w", url: "https://example.com", paragraphs: ["one two", "three four"], index: 0, charIndex: 0, status: "next", addedAt: 40, updatedAt: 50 };
  const [read] = L.place([web], "w", { index: 1, charIndex: 0, at: 500 });
  assert.deepEqual([read.readLater, L.savedAt(read), L.savedAt(web)], [40, 40, 40]);
  assert.equal(L.place([{ ...web, index: 1 }], "w", { index: 1, charIndex: 3, at: 500 })[0].readLater, undefined, "listened to already");
  assert.equal(L.place([book({ index: 0, charIndex: 0 })], "b", { index: 1, charIndex: 0, at: 500 })[0].readLater, undefined, "a book");
});

test("iPad sync: a place here stamped in the future (the clock was ahead) isn't the newer one", () => {
  const S = require("./reader-sync-model.js");
  const here = { status: "next", index: 4, charIndex: 0, placeAt: 5000, updatedAt: 5000 }, remote = { value: { index: 60, charIndex: 0 }, updatedAt: 900, device: "ipad" };
  assert.deepEqual(S.pullProgress(remote, here, undefined, "mac", false, 1000).apply, { index: 60, charIndex: 0 }, "the first comparison");
  assert.deepEqual(S.pullProgress(remote, here, { value: { index: 1, charIndex: 0 }, updatedAt: 100 }, "mac", false, 1000).apply, { index: 60, charIndex: 0 }, "a later one");
  assert.equal(S.pullProgress(remote, here, undefined, "mac", false, 6000).apply, null, "not in the future: it counts");
  assert.equal(S.progressOp("b", here, { value: { index: 1, charIndex: 0 }, updatedAt: 100 }, "mac", 1000).updatedAt, 101, "sent, but not as read now");
});
