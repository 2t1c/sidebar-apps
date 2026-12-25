const test = require("node:test");
const assert = require("node:assert/strict");
const Tasks = require("./task-calendar-model.js");

const morning = new Date(2026, 8, 27, 9).getTime();
const afternoon = new Date(2026, 8, 27, 16).getTime();
const tomorrow = new Date(2026, 8, 28, 9).getTime();

test("a task stays in Focus and Calendar views after storage round-trip", () => {
  const original = Tasks.empty();
  const next = Tasks.add(original, {
    id: "draft", title: " Draft article ", scheduledDate: "2026-09-27", startTime: "09:30",
    durationMinutes: 90, estimateMinutes: 75, effort: 3.5
  }, morning);
  assert.equal(original.tasks.length, 0);
  const restored = Tasks.normalize(JSON.parse(JSON.stringify(next)));
  assert.equal(Tasks.openTasks(restored)[0].title, "Draft article");
  assert.equal(Tasks.forDay(restored, "2026-09-27")[0].id, "draft");
  assert.equal(Tasks.week(restored, "2026-09-27").at(-1).tasks[0].id, "draft");
  assert.deepEqual(Tasks.timeblock(restored.tasks[0]), {
    date: "2026-09-27", startTime: "09:30", endTime: "11:00", durationMinutes: 90
  });
  assert.equal(restored.tasks[0].effort, 3.5);
});

test("completed tasks remain in day history and can be reopened", () => {
  let state = Tasks.add(Tasks.empty(), { id: "one", title: "Write outline", estimateMinutes: 45, effort: 2.5 }, morning);
  state = Tasks.complete(state, "one", afternoon);
  state = Tasks.complete(state, "one", tomorrow);
  assert.equal(state.tasks[0].completedAt, afternoon, "repeated completion should not change the completed day");
  assert.equal(Tasks.openTasks(state).length, 0);
  assert.equal(Tasks.completedOnDay(state, "2026-09-27")[0].title, "Write outline");
  const history = Tasks.completedHistory(state, 2, tomorrow);
  assert.equal(history[0].count, 1);
  assert.equal(history[0].estimatedMinutes, 45);
  assert.equal(history[1].count, 0);
  state = Tasks.reopen(state, "one", tomorrow);
  assert.equal(state.tasks[0].completedAt, null);
  assert.equal(Tasks.completedOnDay(state, "2026-09-27").length, 0);
  assert.equal(Tasks.openTasks(state).length, 1);
});

test("editing one task preserves the rest and can clear a timeblock", () => {
  let state = Tasks.add(Tasks.empty(), { id: "a", title: "Read", scheduledDate: "2026-09-27", startTime: "10:00", durationMinutes: 30 }, morning);
  state = Tasks.add(state, { id: "b", title: "Write" }, morning + 1);
  const other = structuredClone(state.tasks[1]);
  state = Tasks.update(state, "a", { scheduledDate: null, estimateMinutes: 60, effort: 4.5, actualMinutes: 48 }, afternoon);
  assert.equal(state.tasks[0].scheduledDate, null);
  assert.equal(state.tasks[0].startTime, null);
  assert.equal(state.tasks[0].durationMinutes, null);
  assert.equal(state.tasks[0].actualMinutes, 48);
  assert.deepEqual(state.tasks[1], other);
  assert.equal(Tasks.unscheduled(state).length, 2);
  state = Tasks.remove(state, "a");
  assert.deepEqual(state.tasks, [other]);
});

test("effort accepts half steps but rejects other values", () => {
  for (const effort of [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]) {
    assert.equal(Tasks.add(Tasks.empty(), { title: "Plan", effort }, morning).tasks[0].effort, effort);
  }
  for (const effort of [0.5, 1.2, 5.5, "abc"]) {
    assert.throws(() => Tasks.add(Tasks.empty(), { title: "Plan", effort }, morning), /Effort/);
  }
});

test("invalid dates and partial or overnight timeblocks are rejected", () => {
  assert.equal(Tasks.validDate("2024-02-29"), true);
  assert.equal(Tasks.validDate("2026-02-29"), false);
  assert.throws(() => Tasks.add(Tasks.empty(), { title: "X", scheduledDate: "2026-02-29" }, morning), /date/);
  assert.throws(() => Tasks.add(Tasks.empty(), { title: "X", startTime: "13:00", durationMinutes: 30 }, morning), /time block/);
  assert.throws(() => Tasks.add(Tasks.empty(), { title: "X", scheduledDate: "2026-09-27", startTime: "23:30", durationMinutes: 60 }, morning), /midnight/);
  assert.throws(() => Tasks.add(Tasks.empty(), { title: "X", scheduledDate: "2026-09-27", startTime: "9:00", durationMinutes: 30 }, morning), /start time/);
});

test("normalization retains legacy tasks with damaged optional fields", () => {
  const state = Tasks.normalize({ tasks: [
    { id: "same", title: " Keep this ", scheduledDate: "bad", effort: 4.3, status: "done", updatedAt: afternoon },
    { id: "same", title: "And this", scheduledDate: "2026-09-28", createdAt: morning }
  ] });
  assert.equal(state.tasks.length, 2);
  assert.notEqual(state.tasks[0].id, state.tasks[1].id);
  assert.equal(state.tasks[0].status, "done");
  assert.equal(state.tasks[0].completedAt, afternoon);
  assert.equal(state.tasks[0].effort, null);
  assert.equal(state.tasks[0].scheduledDate, null);
});

test("repairing duplicate stored IDs stays unique after later task edits", () => {
  const state = Tasks.normalize({ tasks: [
    { id: "a", title: "First" },
    { id: "a-2", title: "Second" },
    { id: "a", title: "Third" }
  ] });
  const ids = state.tasks.map((task) => task.id);
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(Tasks.normalize(state).tasks.map((task) => task.id), ids);
  const updated = Tasks.update(state, ids[2], { title: "Third edited" }, afternoon);
  assert.deepEqual(updated.tasks.map((task) => task.title), ["First", "Second", "Third edited"]);
});

test("week starts on Monday even around a daylight-saving transition", () => {
  const days = Tasks.week(Tasks.empty(), "2026-03-29");
  assert.deepEqual(days.map((item) => item.date), [
    "2026-03-23", "2026-03-24", "2026-03-25", "2026-03-26", "2026-03-27", "2026-03-28", "2026-03-29"
  ]);
});

test("legacy actual minutes migrate to a separate baseline without doubling linked time", () => {
  const legacy = Tasks.normalize({ version: 1, tasks: [
    { id: "old", title: "Prior work", actualMinutes: 47 }
  ] });
  assert.equal(legacy.version, 2);
  assert.equal(legacy.tasks[0].priorActualMs, 47 * 60000);
  assert.equal(legacy.tasks[0].actualMs, 47 * 60000);
  assert.deepEqual(legacy.tasks[0].focusSessions, []);
  const round = { id: "one", finishedAt: 80000, intervals: [[0, 80000]] };
  const linked = Tasks.recordSession(legacy, "old", round, 80000);
  const restored = Tasks.normalize(JSON.parse(JSON.stringify(linked)));
  assert.equal(restored.tasks[0].priorActualMs, 47 * 60000);
  assert.equal(restored.tasks[0].actualMs, 47 * 60000 + 80000);
  assert.equal(restored.tasks[0].actualMinutes, 48);
});

test("task time includes paused and running Focus intervals provisionally", () => {
  const state = Tasks.add(Tasks.empty(), { id: "draft", title: "Draft", actualMinutes: 2 }, 1);
  const paused = { phase: "focus", focus: { intervals: [[1000, 31000]], startedAt: null } };
  assert.deepEqual(Tasks.taskTime(state.tasks[0], paused, "draft", 50000), {
    priorMs: 120000, recordedMs: 0, liveMs: 30000, totalMs: 150000, sessions: []
  });
  const running = { phase: "focus", focus: { intervals: [[1000, 31000]], startedAt: 35000 } };
  assert.equal(Tasks.taskTime(state.tasks[0], running, "draft", 50000).liveMs, 45000);
  assert.equal(Tasks.taskTime(state.tasks[0], running, "other", 50000).liveMs, 0);
  assert.equal(Tasks.taskTime(state.tasks[0], { ...running, phase: "break" }, "draft", 50000).liveMs, 0);
  assert.equal(state.tasks[0].actualMs, 120000, "provisional time does not mutate stored actual time");
});

test("overlapping intervals in a finished round count once", () => {
  const round = { id: "overlap", finishedAt: 90000, intervals: [[0, 60000], [30000, 90000]] };
  let state = Tasks.add(Tasks.empty(), { id: "a", title: "Research" }, 1);
  state = Tasks.recordSession(state, "a", round, 90000);
  assert.deepEqual(state.tasks[0].focusSessions[0].intervals, [[0, 90000]]);
  assert.equal(state.tasks[0].actualMs, 90000);
  assert.throws(() => Tasks.recordSession(state, "a", { id: "bad", finishedAt: 20, intervals: [[20, 10]] }, 20), /valid duration/);
});

test("ignored round IDs persist and normalize without duplicates or invalid entries", () => {
  const state = Tasks.normalize({ version: 2, tasks: [], ignoredRoundIds: ["round-1", "round-1", "", "bad\n", 12] });
  assert.deepEqual(state.ignoredRoundIds, ["round-1"]);
  assert.deepEqual([...Tasks.ignoredRoundIds(JSON.parse(JSON.stringify(state)))], ["round-1"]);
});
