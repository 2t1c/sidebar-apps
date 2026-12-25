// Reading plan (ReadingPlanModel): storage shape, dates, minutes a day, today's fixed target, the calendar block.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./reading-plan-model.js");
const L = require("./listen-model.js");
const P = require("./reader-pace-model.js");

const at = (day, h = 9) => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d, h).getTime(); };

test("the usual pace matches ReaderPaceModel", () => {
  assert.equal(M.DEFAULT_CPM, P.DEFAULT_CPM);
  assert.equal(M.paceOf(null), P.DEFAULT_CPM);
  assert.equal(M.paceOf(2000), 2000);
});

test("set, change and remove a plan; one per book, several books", () => {
  let s = M.setPlan(null, "a", "2026-12-03", at("2026-11-19"));
  s = M.setPlan(s, "b", "2026-12-10", at("2026-11-19"));
  assert.deepEqual(Object.keys(s.plans).sort(), ["a", "b"]);
  assert.equal(s.plans.a.due, "2026-12-03");
  assert.equal(s.plans.a.today, null);
  s = M.setPlan(s, "a", "2026-12-20", at("2026-11-19"));
  assert.equal(Object.keys(s.plans).length, 2);
  assert.equal(s.plans.a.due, "2026-12-20");
  s = M.removePlan(s, "a");
  assert.deepEqual(Object.keys(s.plans), ["b"]);
  assert.throws(() => M.setPlan(s, "c", "2026-13-40"));
  assert.throws(() => M.setPlan(s, "", "2026-12-01"));
});

test("a new date keeps today's calendar block but works the target out again", () => {
  let s = M.setPlan(null, "a", "2026-12-03", at("2026-11-19"));
  s = M.withPlan(s, { ...s.plans.a, today: { day: "2026-11-19", leftChars: 9000, minutes: 12, taskId: "t1" } });
  s = M.setPlan(s, "a", "2026-11-25", at("2026-11-19", 15));
  assert.deepEqual(s.plans.a.today, { day: "2026-11-19", leftChars: null, minutes: null, taskId: "t1" });
  // Another day: nothing carried.
  s = M.setPlan(s, "a", "2026-11-28", at("2026-11-20"));
  assert.equal(s.plans.a.today, null);
});

test("normalize drops broken plans and keeps the shape", () => {
  const s = M.normalize({ plans: { a: { due: "2026-12-03", setAt: 5, today: { day: "2026-11-19", leftChars: 100, minutes: 7, taskId: "x" } }, b: { due: "soon" }, c: null } });
  assert.deepEqual(s, { plans: { a: { itemId: "a", due: "2026-12-03", setAt: 5, today: { day: "2026-11-19", leftChars: 100, minutes: 7, taskId: "x" } } } });
  assert.deepEqual(M.normalize(undefined), { plans: {} });
});

test("quick dates: 1 week, 2 weeks, 1 month (end of month clamps)", () => {
  assert.equal(M.quickDue("2026-11-19", "week"), "2026-11-26");
  assert.equal(M.quickDue("2026-11-19", "2weeks"), "2026-12-03");
  assert.equal(M.quickDue("2026-11-19", "month"), "2026-12-19");
  assert.equal(M.quickDue("2026-01-31", "month"), "2026-02-28");
  assert.equal(M.quickDue("2026-12-15", "month"), "2027-01-15");
});

test("days left include today; the finish date is the last", () => {
  assert.equal(M.daysLeft("2026-11-19", "2026-11-19"), 1);
  assert.equal(M.daysLeft("2026-11-19", "2026-11-26"), 8);
  assert.equal(M.daysLeft("2026-11-20", "2026-11-19"), 0);
  // Daylight-saving days count as one day.
  assert.equal(M.daysLeft("2026-03-07", "2026-03-09"), 3);
  assert.equal(M.dueLabel("2026-12-03", "2026-11-19"), "Dec 3");
  assert.equal(M.dueLabel("2027-01-05", "2026-11-19"), "Jan 5, 2027");
});

test("characters left skip the back matter and match ListenModel", () => {
  const item = { source: "file", lengths: [99, 99, 99, 99], skips: [[3, 4]], index: 1, charIndex: 50 };
  const w = L.weightsOf(item);
  assert.equal(M.charsLeft(w, 1, 50), L.weightTotal(w) - L.offsetIn(w, 1, 50));
  assert.equal(M.charsLeft(w, 1, 50), 300 - 150);
  assert.equal(M.charsLeft(w, 0, 0), 300);
  assert.equal(M.charsLeft(w, 1, 50, true), 0);
  assert.equal(M.charsLeft(w, 9, 0), 0);
});

test("minutes a day: left ÷ pace ÷ days, whole minutes, at least 5", () => {
  assert.equal(M.dailyMinutes(1300 * 24 * 10, 1300, 10), 24);
  assert.equal(M.dailyMinutes(1300 * 24.4 * 10, 1300, 10), 24);
  assert.equal(M.dailyMinutes(1300 * 2 * 3, 1300, 3), 5); // two minutes a day → the minimum
  assert.equal(M.dailyMinutes(0, 1300, 3), 0);
  assert.equal(M.dailyMinutes(1000, 1300, 0), null);
  assert.equal(M.dailyMinutes(1300 * 60, null, 2), 30); // no pace yet: the usual one
  assert.equal(M.aboutLine(24), "About 24 min a day");
  assert.equal(M.aboutLine(0), "");
  assert.equal(M.aboutLine(null), null);
});

test("the pace comes from reading_stats_v1: this book, then all books, else the usual", () => {
  const w = Array(100).fill(99);
  const stats = { days: { "2026-11-18": { items: { a: { ms: 240000, p: [[0, 39]] } }, s: 0 } } };
  const cpm = M.paceOf(P.readingPace(stats, { a: w, b: w }, "a"));
  assert.equal(cpm, 1000);
  assert.equal(M.paceOf(P.readingPace(stats, { a: w, b: w }, "b")), 1000); // b: every book's pace
  assert.equal(M.paceOf(P.readingPace({ days: {} }, { a: w }, "a")), 1300);
});

test("today's target is fixed from the start of the day; reading doesn't shrink it", () => {
  const plan = { itemId: "a", due: "2026-11-28", setAt: 1, today: null }; // 10 days with today
  const all = 400000;
  // First look of the day, before reading: 312,000 left at 1,300 a minute over 10 days → 24.
  let r = M.fixToday(plan, { day: "2026-11-19", leftNow: 312000, doneMs: 0, cpm: 1300, all });
  assert.equal(r.changed, true);
  assert.deepEqual(r.plan.today, { day: "2026-11-19", leftChars: 312000, minutes: 24, taskId: null });
  // Later, after 12 minutes of reading: unchanged.
  const again = M.fixToday(r.plan, { day: "2026-11-19", leftNow: 312000 - 12 * 1300, doneMs: 12 * 60000, cpm: 1500, all });
  assert.equal(again.changed, false);
  assert.equal(again.plan.today.minutes, 24);
  // First look of a day after reading already: what was left at the start comes back from today's time.
  r = M.fixToday(plan, { day: "2026-11-19", leftNow: 312000 - 12 * 1300, doneMs: 12 * 60000, cpm: 1300, all });
  assert.equal(r.plan.today.leftChars, 312000);
  assert.equal(r.plan.today.minutes, 24);
  // …never more than the whole book.
  r = M.fixToday(plan, { day: "2026-11-19", leftNow: 1000, doneMs: 3600000, cpm: 1300, all: 2000 });
  assert.equal(r.plan.today.leftChars, 2000);
  // The next day: worked out again; a calendar block from yesterday doesn't carry.
  const y = { ...plan, today: { day: "2026-11-18", leftChars: 330000, minutes: 23, taskId: "t1" } };
  r = M.fixToday(y, { day: "2026-11-19", leftNow: 312000, doneMs: 0, cpm: 1300, all });
  assert.equal(r.changed, true);
  assert.equal(r.plan.today.taskId, null);
  // A plan whose date changed today keeps its block and gets a new target.
  const c = { ...plan, today: { day: "2026-11-19", leftChars: null, minutes: null, taskId: "t2" } };
  r = M.fixToday(c, { day: "2026-11-19", leftNow: 312000, doneMs: 0, cpm: 1300, all });
  assert.deepEqual(r.plan.today, { day: "2026-11-19", leftChars: 312000, minutes: 24, taskId: "t2" });
  // Past the date: nothing to fix.
  assert.equal(M.fixToday({ ...plan, due: "2026-11-18" }, { day: "2026-11-19", leftNow: 5, doneMs: 0, cpm: 1300, all }).changed, false);
});

test("what Today shows: active, done for today, finished, past the date", () => {
  const plan = { itemId: "a", due: "2026-12-03", setAt: 1, today: { day: "2026-11-19", leftChars: 312000, minutes: 24, taskId: "t9" } };
  let v = M.view(plan, { day: "2026-11-19", leftNow: 300000, doneMs: 12 * 60000 + 30000 });
  assert.equal(v.kind, "active");
  assert.equal(v.line, "12 of 24 min today");
  assert.equal(v.fraction, 0.5);
  assert.equal(v.dueLine, "finish by Dec 3");
  assert.equal(v.taskId, "t9");
  v = M.view(plan, { day: "2026-11-19", leftNow: 280000, doneMs: 24 * 60000 });
  assert.equal(v.kind, "done");
  assert.equal(v.line, "Done for today");
  v = M.view(plan, { day: "2026-11-19", leftNow: 0, doneMs: 0 });
  assert.equal(v.kind, "finished");
  v = M.view(plan, { day: "2026-11-19", leftNow: 50, doneMs: 0, finished: true });
  assert.equal(v.kind, "finished");
  v = M.view({ ...plan, due: "2026-11-18" }, { day: "2026-11-19", leftNow: 5000, doneMs: 0 });
  assert.equal(v.kind, "past");
  assert.equal(v.line, "Past your date · pick a new one");
  // Yesterday's block isn't today's.
  assert.equal(M.view(plan, { day: "2026-11-20", leftNow: 5000, doneMs: 0 }).taskId, null);
});

test("the calendar block: rounded up to 5 minutes, at the next free time today", () => {
  assert.equal(M.blockMinutes(24), 25);
  assert.equal(M.blockMinutes(25), 25);
  assert.equal(M.blockMinutes(3), 5);
  const busy = [{ start: 600, end: 660 }, { start: 670, end: 700 }, { start: 720, end: 780 }];
  assert.equal(M.nextFree(busy, 541, 25), 545);       // 9:01 → 9:05, fits before 10:00
  assert.equal(M.nextFree(busy, 590, 20), 700);       // 9:50: 10:00 busy, 11:00–11:10 too short, 11:40–12:00 fits 20
  assert.equal(M.nextFree(busy, 590, 25), 780);       // 25 doesn't fit until 13:00
  assert.equal(M.nextFree(busy, 1430, 25), null);     // nothing left today
  assert.equal(M.nextFree([], 1410, 30), 1410);       // ends at midnight exactly
  assert.equal(M.nextFree([{ start: 0, end: 1440 }], 0, 5), null);
  assert.equal(M.clockLabel(16 * 60 + 30), "4:30 pm");
  assert.equal(M.clockLabel(9 * 60), "9 am");
  assert.equal(M.clockLabel(0), "12 am");
  assert.equal(M.clockLabel(12 * 60 + 5), "12:05 pm");
  assert.equal(M.clockOf("16:30"), "4:30 pm");
  assert.deepEqual(M.blockFields("Napoleon", "2026-11-19", 990, 24, "rp-1"),
    { id: "rp-1", title: "Read · Napoleon", scheduledDate: "2026-11-19", startTime: "16:30", durationMinutes: 25 });
});

test("the block's fields are a valid task", () => {
  const T = require("./task-calendar-model.js");
  const s = T.add(T.empty(), M.blockFields("A book", "2026-11-19", 1410, 28, "rp-x"), at("2026-11-19"));
  const task = s.tasks.find((t) => t.id === "rp-x");
  assert.equal(task.durationMinutes, 30);
  assert.equal(T.timeblock(task).endTime, "24:00");
});
