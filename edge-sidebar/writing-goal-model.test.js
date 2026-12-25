// Daily writing goal (WritingGoalModel): counting, the paste rule, days, streak, prune, labels.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./writing-goal-model.js");
const S = require("./reading-stats-model.js");

const D = "2026-11-25";
const edit = (s, id, before, after, extra = {}) => M.change(s, { day: D, id, before, after, ...extra });

test("goal: off until set, choices, parsing, remove keeps the days", () => {
  let s = M.normalize(null);
  assert.equal(s.goal, null);
  assert.deepEqual(M.GOALS, [150, 300, 500, 750]);
  assert.equal(M.DEFAULT_GOAL, 300);
  assert.equal(M.parseGoal(" 1,000 "), 1000);
  assert.equal(M.parseGoal("abc"), null);
  assert.equal(M.parseGoal("5"), null);
  assert.throws(() => M.setGoal(s, 0));
  s = edit(s, "a", 0, 40);
  s = M.setGoal(s, 300, D);
  assert.equal(s.goal, 300);
  assert.equal(s.days[D].goal, 300);
  s = M.removeGoal(s);
  assert.equal(s.goal, null);
  assert.equal(M.dayWords(s, D), 40);
  assert.equal(M.normalize({ goal: "300", days: { bad: {}, [D]: { notes: { a: { start: -3, now: 5.4 } } } } }).goal, null);
  assert.deepEqual(Object.keys(M.normalize({ days: { bad: {}, [D]: {} } }).days), [D]);
});

test("counting: today's words minus the note's words at its first edit today, never below 0", () => {
  let s = M.setGoal(null, 300);
  s = edit(s, "a", 500, 501);           // an old note: 500 words before today
  s = edit(s, "a", 501, 540);
  assert.equal(M.dayWords(s, D), 40);
  assert.deepEqual(s.days[D].notes.a, { start: 500, now: 540 });
  s = edit(s, "b", 0, 25);              // a journal entry, a second note
  assert.equal(M.dayWords(s, D), 65);
  s = edit(s, "a", 540, 400);           // trimming old text: this note gives 0, not less
  assert.equal(M.dayWords(s, D), 25);
  assert.equal(M.view(s, D).line, "25 of 300 words");
  assert.equal(M.view(s, D).bar, "25 / 300 today");
});

test("paste rule: a block of more than 150 words at once doesn't count; small pastes do; undo takes the block back", () => {
  let s = M.setGoal(null, 300);
  s = edit(s, "a", 100, 150);           // typed 50
  s = edit(s, "a", 150, 350);           // pasted 200: not writing
  assert.equal(M.dayWords(s, D), 50);
  assert.equal(s.days[D].notes.a.skip, 200);
  s = edit(s, "a", 350, 150);           // ⌘Z the paste: still the 50 typed
  assert.equal(M.dayWords(s, D), 50);
  assert.equal(s.days[D].notes.a.skip || 0, 0);
  s = edit(s, "a", 150, 270);           // a 120-word paste counts
  assert.equal(M.dayWords(s, D), 170);
  s = edit(s, "a", 270, 290, { bulk: true }); // a saved clip or a journal piece: never counts
  assert.equal(M.dayWords(s, D), 170);
  s = edit(s, "a", 290, 291);
  assert.equal(M.dayWords(s, D), 171);
});

test("day rollover: a note edited across midnight starts again from its words then; time per day", () => {
  let s = M.setGoal(null, 150);
  s = edit(s, "a", 0, 120);
  s = M.change(s, { day: "2026-11-26", id: "a", before: 120, after: 130 });
  assert.equal(M.dayWords(s, D), 120);
  assert.equal(M.dayWords(s, "2026-11-26"), 10);
  assert.deepEqual(s.days["2026-11-26"].notes.a, { start: 120, now: 130 });
  s = M.addTime(s, D, 90000);
  s = M.addTime(s, D, -5);
  assert.equal(s.days[D].ms, 90000);
  assert.equal(M.activeGap(0, 1000), 0, "the first edit after opening adds no time");
  assert.equal(M.activeGap(1000, 31000), 30000);
  assert.equal(M.activeGap(1000, 1000 + 10 * 60000), M.IDLE_MS, "a long pause counts up to the idle cutoff");
  assert.equal(M.IDLE_MS, S.IDLE_MS);
});

test("streak: days in a row; today still open doesn't break it; a past day keeps its own goal", () => {
  let s = M.setGoal(null, 100);
  const day = (k) => M.shiftDay(D, k);
  for (const k of [-1, -2, -3]) s = M.change(s, { day: day(k), id: "j" + k, before: 0, after: 120 });
  s = M.change(s, { day: day(-5), id: "old", before: 0, after: 300 }); // a gap at -4
  assert.equal(M.streak(s, D), 3, "today not met yet: yesterday's run stands");
  s = edit(s, "t", 0, 99);
  assert.equal(M.streak(s, D), 3);
  s = edit(s, "t", 99, 100);
  assert.equal(M.streak(s, D), 4);
  assert.equal(M.view(s, D).streakLine, "4-day streak");
  // Raising the goal today doesn't undo the days already met.
  s = M.setGoal(s, 500, D);
  assert.equal(M.streak(s, D), 3);
  assert.equal(M.met(s, day(-1)), true);
  // A missed yesterday: no streak until today is met.
  let t = M.setGoal(null, 100);
  t = M.change(t, { day: day(-2), id: "x", before: 0, after: 200 });
  assert.equal(M.streak(t, D), 0);
  assert.equal(M.view(t, D).streakLine, "");
  assert.equal(M.streak(M.removeGoal(s), D), 0, "no goal, no streak");
});

test("days are calendar days, also across daylight-saving changes", () => {
  // The run crosses the end of DST in Europe and the US (late Oct / early Nov) and March's start,
  // in a time zone that has them.
  const tz = process.env.TZ;
  process.env.TZ = "America/New_York";
  for (const today of ["2026-11-03", "2026-10-27", "2026-03-10", "2026-03-31"]) {
    let s = M.setGoal(null, 10);
    for (let k = 0; k < 20; k++) s = M.change(s, { day: M.shiftDay(today, -k), id: "n" + k, before: 0, after: 10 });
    assert.equal(M.streak(s, today), 20, today);
    const dots = M.dots(s, today);
    assert.equal(dots.length, 14);
    assert.equal(dots[13].day, today);
    assert.equal(dots[0].day, M.shiftDay(today, -13));
    assert.equal(new Set(dots.map((d) => d.day)).size, 14);
    assert.ok(dots.every((d) => d.met));
  }
  assert.equal(M.shiftDay("2026-03-01", -1), "2026-02-28");
  assert.equal(M.shiftDay("2026-11-02", -1), "2026-11-01");
  assert.equal(M.shiftDay("2026-12-31", 1), "2027-01-01");
  if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
});

test("prune keeps about nine weeks, like reading stats", () => {
  assert.equal(M.KEEP_DAYS, 63);
  let s = M.setGoal(null, 100);
  s = M.change(s, { day: "2026-09-01", id: "a", before: 0, after: 10 });
  s = M.change(s, { day: M.shiftDay(D, -63), id: "a", before: 0, after: 10 });
  s = edit(s, "a", 0, 5);
  assert.deepEqual(Object.keys(s.days).sort(), [M.shiftDay(D, -63), D]);
});

test("goal reached is said once a day; labels", () => {
  let s = M.setGoal(null, 150);
  s = edit(s, "a", 0, 149);
  assert.equal(M.reach(s, D).first, false);
  s = edit(s, "a", 149, 151);
  const r = M.reach(s, D);
  assert.equal(r.first, true);
  assert.equal(r.state.days[D].reached, true);
  assert.equal(M.reach(r.state, D).first, false);
  assert.equal(M.normalize(JSON.parse(JSON.stringify(r.state))).days[D].reached, true);
  const v = M.view(r.state, D);
  assert.equal(v.done, true);
  assert.equal(v.fraction, 1);
  assert.equal(M.todayLabel(r.state, D), "Wrote 151 words");
  assert.equal(M.todayLabel(M.normalize(null), D), "");
  assert.equal(M.sprintLine(15 * 60000, 240), "15 min · 240 words");
  assert.equal(M.sprintLine(20000, 1), "1 min · 1 word");
  assert.equal(M.clock(14 * 60000 + 5000), "14:05");
  assert.equal(M.clock(-5), "0:00");
  assert.deepEqual(M.SPRINTS, [10, 15, 25]);
});
