const test = require("node:test");
const assert = require("node:assert/strict");
const Slots = require("./calendar-slot-model.js");

test("a direct Schedule action defaults to the next quarter-hour today", () => {
  const now = new Date(2026, 8, 29, 10, 7).getTime();
  assert.equal(Slots.defaultMinute("2026-09-29", now), 10 * 60 + 15);
  assert.equal(Slots.defaultMinute("2026-09-30", now), 9 * 60);
  assert.equal(Slots.defaultMinute("2026-09-28", now), 9 * 60);
  assert.equal(Slots.defaultMinute("2026-09-29", new Date(2026, 8, 29, 23, 59).getTime()), 23 * 60 + 45);
});

test("preferred duration is clamped to midnight without changing other task fields", () => {
  assert.equal(Slots.defaultDuration(9 * 60, 75), 75);
  assert.equal(Slots.defaultDuration(23 * 60 + 45, 75), 15);
  assert.equal(Slots.time(23 * 60 + 45), "23:45");
  assert.throws(() => Slots.time(1440), /Invalid calendar time/);
});

test("placing an untimed task near midnight keeps its whole estimate in the day", () => {
  assert.equal(Slots.clampStart(1425, 60), 1380);
  assert.equal(Slots.clampStart(1425, 50), 1380);
  assert.equal(Slots.clampStart(1400, 15), 1395);
  assert.equal(Slots.clampStart(1200, 1440), 0);
  assert.throws(() => Slots.clampStart(600, 0), /length/);
});

test("today's column folds free stretches of two hours or more, away from now", () => {
  const layout = Slots.dayLayout({ blocks: [{ start: 9 * 60, end: 10 * 60 + 30 }], now: 14 * 60 + 10, hourHeight: 56, gapHeight: 28 });
  const shape = layout.segments.map((s) => [s.kind, s.start / 60, s.end / 60]);
  assert.deepEqual(shape, [["gap", 0, 9], ["hours", 9, 11], ["gap", 11, 13], ["hours", 13, 17], ["gap", 17, 24]]);
  assert.equal(layout.height, 28 + 2 * 56 + 28 + 4 * 56 + 28);
  // A single free hour stays open; nothing folds with whole: true.
  const tight = Slots.dayLayout({ blocks: [{ start: 9 * 60, end: 10 * 60 }, { start: 11 * 60, end: 11 * 60 + 30 }], now: null });
  assert.deepEqual(tight.segments.map((s) => s.kind), ["gap", "hours", "gap"]);
  assert.equal(tight.segments[1].start, 9 * 60);
  assert.equal(tight.segments[1].end, 12 * 60);
  const whole = Slots.dayLayout({ whole: true, hourHeight: 56 });
  assert.deepEqual(whole.segments.map((s) => [s.kind, s.start, s.end]), [["hours", 0, 1440]]);
  assert.equal(whole.height, 24 * 56);
});

test("with foldPast, what ended before the hours around now folds; what's under way or ahead doesn't", () => {
  const shape = (blocks, extra = {}) => Slots.dayLayout({ blocks, now: 15 * 60 + 10, foldPast: true, ...extra }).segments.map((s) => [s.kind, s.start / 60, s.end / 60]);
  const at = (from, to) => ({ start: from * 60, end: to * 60 });
  assert.deepEqual(shape([at(7, 8), at(9, 12), at(20, 21)]), [["gap", 0, 14], ["hours", 14, 18], ["gap", 18, 20], ["hours", 20, 21], ["gap", 21, 24]]);
  assert.deepEqual(shape([at(8, 16)])[1], ["hours", 8, 18], "still under way");
  assert.deepEqual(shape([at(9, 14.25)])[1], ["hours", 9, 18], "ended within the hours around now");
  // A block is shown whole or not at all, and that carries along to one it overlaps.
  assert.deepEqual(shape([at(8, 10.5), at(10, 13)], { keep: [12 * 60] })[1], ["hours", 8, 18]);
  assert.deepEqual(shape([at(9, 12)], { expanded: [9] }), [["gap", 0, 9], ["hours", 9, 12], ["gap", 12, 14], ["hours", 14, 18], ["gap", 18, 24]], "opened: its own hours, not the night before");
  assert.deepEqual(shape([at(9, 12)], { now: null })[1], ["hours", 9, 12], "another day is untouched");
});

test("opening a folded stretch (or keeping a minute) shows it at full height", () => {
  const base = { blocks: [{ start: 9 * 60, end: 10 * 60 }], now: null, hourHeight: 60, gapHeight: 20 };
  const opened = Slots.dayLayout({ ...base, expanded: [3] });
  assert.deepEqual(opened.segments.map((s) => [s.kind, s.start / 60, s.end / 60]), [["hours", 0, 10], ["gap", 10, 24]]);
  const kept = Slots.dayLayout({ ...base, keep: [15 * 60 + 30] });
  assert.deepEqual(kept.segments.map((s) => [s.kind, s.start / 60, s.end / 60]), [["gap", 0, 9], ["hours", 9, 10], ["gap", 10, 15], ["hours", 15, 16], ["gap", 16, 24]]);
});

test("minute and pixel offsets map both ways, through folded rows too", () => {
  const layout = Slots.dayLayout({ blocks: [{ start: 9 * 60, end: 10 * 60 + 30 }], now: 14 * 60 + 10, hourHeight: 56, gapHeight: 28 });
  assert.equal(Slots.yAt(layout, 0), 0);
  assert.equal(Slots.yAt(layout, 9 * 60), 28);
  assert.equal(Slots.yAt(layout, 9 * 60 + 30), 28 + 28);
  assert.ok(Math.abs(Slots.yAt(layout, 14 * 60 + 10) - (28 + 112 + 28 + 56 + 10 * 56 / 60)) < 1e-9);
  assert.equal(Slots.yAt(layout, 1440), layout.height);
  for (const minute of [9 * 60, 9 * 60 + 45, 13 * 60, 14 * 60 + 10, 16 * 60 + 59]) {
    const back = Slots.minuteAt(layout, Slots.yAt(layout, minute));
    assert.ok(Math.abs(back.minute - minute) < 1e-9, `${minute} → ${back.minute}`);
    assert.equal(back.segment.kind, "hours");
  }
  const inGap = Slots.minuteAt(layout, 14);
  assert.equal(inGap.segment.kind, "gap");
  assert.equal(inGap.segment.start, 0);
  assert.equal(Slots.minuteAt(layout, -50).minute, 0);
  assert.equal(Slots.minuteAt(layout, layout.height + 50).minute, 1440);
  assert.throws(() => Slots.dayLayout({ hourHeight: 0 }), /Invalid calendar layout/);
});

test("a drop lands on the nearest quarter-hour, or at the start of a folded row, and stays in the day", () => {
  const layout = Slots.dayLayout({ blocks: [{ start: 9 * 60, end: 10 * 60 + 30 }], now: null, hourHeight: 56, gapHeight: 28 });
  assert.equal(Slots.dropMinute(layout, Slots.yAt(layout, 9 * 60 + 20), 30), 9 * 60 + 15);
  assert.equal(Slots.dropMinute(layout, Slots.yAt(layout, 9 * 60 + 23), 30), 9 * 60 + 30);
  assert.equal(Slots.dropMinute(layout, 10, 60), 0, "a still-folded row: its start");
  assert.equal(Slots.dropMinute(layout, layout.height - 2, 90), 11 * 60, "the last folded row: its start");
  const whole = Slots.dayLayout({ whole: true, hourHeight: 56 });
  assert.equal(Slots.dropMinute(whole, whole.height - 2, 90), 1440 - 90, "the whole block fits before midnight");
});

test("a day that isn't today has no hours kept open around now", () => {
  const empty = Slots.dayLayout({ now: null, hourHeight: 56, gapHeight: 28 });
  assert.deepEqual(empty.segments.map((s) => [s.kind, s.start, s.end]), [["gap", 0, 1440]]);
  const busy = Slots.dayLayout({ blocks: [{ start: 600, end: 660 }], now: null });
  assert.deepEqual(busy.segments.map((s) => s.kind), ["gap", "hours", "gap"]);
});

test("overlapping blocks share lanes; short ones count as 30 minutes", () => {
  const items = Slots.lanes([{ start: 540, end: 600 }, { start: 560, end: 620 }, { start: 600, end: 615 }, { start: 610, end: 640 }, { start: 700, end: 760 }]);
  assert.deepEqual(items.map((i) => [i.lane, i.lanes]), [[0, 3], [1, 3], [0, 3], [2, 3], [0, 1]]);
  const short = Slots.lanes([{ start: 600, end: 610 }, { start: 615, end: 645 }]);
  assert.deepEqual(short.map((i) => [i.lane, i.lanes]), [[0, 2], [1, 2]]);
});
