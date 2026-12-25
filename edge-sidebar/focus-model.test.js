const test = require("node:test");
const assert = require("node:assert/strict");
const Focus = require("./focus-model.js");

test("running focus recovers elapsed time after a panel reload", () => {
  const start = new Date(2026, 8, 27, 9, 0).getTime();
  const state = Focus.normalize(JSON.parse(JSON.stringify(Focus.start(Focus.empty(), start))));
  assert.equal(Focus.intervalTotal(Focus.liveIntervals(state, start + 45 * 60000)), 45 * 60000);
  assert.equal(Focus.daily(state, start + 45 * 60000).at(-1).ms, 45 * 60000);
});

test("pausing does not create a round and resuming counts only worked time", () => {
  const start = new Date(2026, 8, 27, 9, 0).getTime();
  let state = Focus.start(Focus.empty(), start);
  state = Focus.pause(state, start + 25 * 60000);
  assert.equal(state.rounds.length, 0);
  state = Focus.start(state, start + 40 * 60000);
  state = Focus.pause(state, start + 55 * 60000);
  assert.equal(Focus.intervalTotal(state.focus.intervals), 40 * 60000);
});

test("finishing records one round and never double counts it in the trend", () => {
  const start = new Date(2026, 8, 27, 9, 0).getTime();
  let state = Focus.start(Focus.empty(), start);
  state = Focus.finish(state, start + 50 * 60000);
  state = Focus.finish(state, start + 50 * 60000);
  assert.equal(state.rounds.length, 1);
  assert.equal(Focus.daily(state, start + 51 * 60000).at(-1).ms, 50 * 60000);
  assert.equal(Focus.daily(state, start + 51 * 60000).at(-1).rounds, 1);
  assert.equal(state.break.durationMs, 10 * 60000);
});

test("a focus interval spanning local midnight is split across two days", () => {
  const start = new Date(2026, 8, 27, 23, 50).getTime();
  let state = Focus.start(Focus.empty(), start);
  state = Focus.finish(state, start + 20 * 60000);
  const days = Focus.daily(state, start + 21 * 60000);
  assert.equal(days.at(-2).ms, 10 * 60000);
  assert.equal(days.at(-1).ms, 10 * 60000);
  assert.equal(days.at(-1).rounds, 1);
});

test("daily ritual checks reset by local date without deleting yesterday's record", () => {
  const today = new Date(2026, 8, 27, 9, 0).getTime();
  const tomorrow = new Date(2026, 8, 28, 9, 0).getTime();
  const state = Focus.empty();
  state.checklist.push({ id: "write", text: "Set a writing goal" });
  const checked = Focus.toggleCheck(state, "write", today);
  assert.deepEqual(Focus.checklistStatus(checked, today), { done: 1, total: 1 });
  assert.deepEqual(Focus.checklistStatus(checked, tomorrow), { done: 0, total: 1 });
  assert.equal(checked.checks[Focus.dateKey(today)][0], "write");
});

test("expired breaks stop at zero and can move to the next focus round", () => {
  const start = new Date(2026, 8, 27, 9, 0).getTime();
  let state = Focus.finish(Focus.start(Focus.empty(), start), start + 25 * 60000);
  state = Focus.startBreak(state, start + 25 * 60000);
  assert.equal(Focus.breakRemaining(state, start + 35 * 60000), 0);
  state = Focus.nextRound(state);
  assert.equal(state.phase, "focus");
  assert.equal(state.rounds.length, 1);
});

test("Flowmodoro break can be adjusted in one-minute steps within safe bounds", () => {
  const start = new Date(2026, 8, 27, 9, 0).getTime();
  let state = Focus.finish(Focus.start(Focus.empty(), start), start + 50 * 60000);
  assert.equal(state.break.durationMs, 10 * 60000);
  state = Focus.adjustBreak(state, 1);
  assert.equal(state.break.durationMs, 11 * 60000);
  state = Focus.adjustBreak(state, -100);
  assert.equal(state.break.durationMs, 60000);
  state = Focus.adjustBreak(state, 1000);
  assert.equal(state.break.durationMs, 120 * 60000);
});

test("site breakdown combines committed days with the open active tab, without paths", () => {
  const now = new Date(2026, 8, 27, 12, 0).getTime();
  const today = Focus.dateKey(now);
  const yesterday = Focus.dateKey(new Date(2026, 8, 26, 12, 0).getTime());
  const data = { days: {
    [today]: { "example.com": 10 * 60000, "research.org": 3 * 60000, "https://bad.example/path": 999999 },
    [yesterday]: { "research.org": 20 * 60000 }
  }, active: { site: "example.com", startedAt: now - 30000 } };
  const summary = Focus.siteBreakdown(data, now);
  assert.equal(summary.todayMs, 13 * 60000 + 30000);
  assert.equal(summary.today[0].site, "example.com");
  assert.equal(summary.last14[0].site, "research.org");
  assert.equal(summary.last14.some((item) => item.site.includes("/")), false);
});

test("stale active tab contributes at most 90 seconds after sleep", () => {
  const now = new Date(2026, 8, 27, 12, 0).getTime();
  const summary = Focus.siteBreakdown({ days: {}, active: { site: "example.com", startedAt: now - 20 * 60000 } }, now);
  assert.equal(summary.todayMs, 90000);
});

test("active site interval splits across local midnight", () => {
  const now = new Date(2026, 8, 28, 0, 0, 30).getTime();
  const summary = Focus.siteBreakdown({ days: {}, active: { site: "example.com", startedAt: now - 60000 } }, now);
  assert.equal(summary.todayMs, 30000);
  assert.equal(summary.totalMs, 60000);
});

test("stale active site credits the first 90 seconds across midnight", () => {
  const start = new Date(2026, 8, 27, 23, 59, 30).getTime();
  const now = new Date(2026, 8, 28, 0, 10).getTime();
  const summary = Focus.siteBreakdown({ days: {}, active: { site: "example.com", startedAt: start } }, now);
  assert.equal(summary.todayMs, 60000);
  assert.equal(summary.totalMs, 90000);
  assert.equal(summary.today[0].site, "example.com");
});

test("gentle check-ins count worked time, pause cleanly, and can be turned off", () => {
  const start = new Date(2026, 8, 27, 9, 0).getTime();
  let state = Focus.start(Focus.empty(), start);
  state = Focus.pause(state, start + 20 * 60000);
  assert.equal(Focus.checkinDue(state, start + 60 * 60000), false);
  state = Focus.start(state, start + 60 * 60000);
  assert.equal(Focus.checkinDue(state, start + 84 * 60000), false);
  assert.equal(Focus.checkinDue(state, start + 85 * 60000), true);
  state = Focus.acknowledgeCheckin(state, start + 85 * 60000);
  assert.equal(Focus.checkinDue(state, start + 86 * 60000), false);
  state = Focus.setCheckinMinutes(state, 0);
  assert.equal(Focus.checkinDue(state, start + 200 * 60000), false);
  state = Focus.setCheckinMinutes(state, 25);
  assert.equal(Focus.checkinDue(state, start + 110 * 60000), true);
});

test("finished Focus rounds retain their selected task through normalization", () => {
  const start = new Date(2026, 8, 27, 9, 0).getTime();
  const finished = Focus.finish(Focus.start(Focus.empty(), start, "draft-article"), start + 42 * 60000);
  assert.equal(finished.rounds[0].taskId, "draft-article");
  assert.equal(Focus.normalize(finished).rounds[0].taskId, "draft-article");
  assert.equal(Focus.intervalTotal(finished.rounds[0].intervals), 42 * 60000);
});

test("a Focus round keeps its starting task across pauses and later task selections", () => {
  const start = new Date(2026, 8, 27, 9, 0).getTime();
  const first = Focus.start(Focus.empty(), start, "draft-article");
  const paused = Focus.pause(first, start + 10000);
  const resumed = Focus.start(paused, start + 20000, "other-task");
  assert.equal(resumed.focus.taskId, "draft-article");
  const finished = Focus.finish(resumed, start + 30000);
  assert.equal(finished.rounds[0].taskId, "draft-article");
  assert.equal(Focus.normalize(finished).rounds[0].taskId, "draft-article");
  const unassigned = Focus.finish(Focus.start(Focus.empty(), start), start + 10000);
  assert.equal(unassigned.rounds[0].taskId, null);
});
