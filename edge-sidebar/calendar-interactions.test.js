const test = require("node:test");
const assert = require("node:assert/strict");
const Tasks = require("./task-calendar-model.js");
const Store = require("./task-calendar-store.js");

test("placing an existing task in a calendar slot keeps its Focus history and estimates", () => {
  const created = Date.UTC(2026, 8, 29, 8);
  let state = Store.apply(Tasks.empty(), { op: "add", now: created,
    fields: { id: "research", title: "Research chapter", estimateMinutes: 75, effort: 4.5 } });
  const round = { id: "round-1", finishedAt: created + 1800000,
    intervals: [[created, created + 1800000]] };
  state = Store.apply(state, { op: "recordSession", id: "research", round, now: round.finishedAt });
  const before = state.tasks[0];
  state = Store.apply(state, { op: "update", id: "research", now: created + 1900000,
    fields: { scheduledDate: "2026-09-29", startTime: "10:15", durationMinutes: 75 } });
  const after = state.tasks[0];
  assert.equal(after.title, before.title);
  assert.equal(after.estimateMinutes, 75);
  assert.equal(after.effort, 4.5);
  assert.equal(after.actualMs, before.actualMs);
  assert.deepEqual(after.focusSessions, before.focusSessions);
  assert.equal(after.status, "todo");
  assert.deepEqual(Tasks.timeblock(after), { date: "2026-09-29", startTime: "10:15", endTime: "11:30", durationMinutes: 75 });
});

test("a date-only task can receive a slot without becoming a duplicate", () => {
  const now = Date.UTC(2026, 8, 29, 8);
  let state = Store.apply(Tasks.empty(), { op: "add", now,
    fields: { id: "draft", title: "Draft", scheduledDate: "2026-09-29", estimateMinutes: 45 } });
  state = Store.apply(state, { op: "update", id: "draft", now: now + 1,
    fields: { scheduledDate: "2026-09-29", startTime: "23:45", durationMinutes: 15 } });
  assert.equal(state.tasks.length, 1);
  assert.equal(Tasks.timeblock(state.tasks[0]).endTime, "24:00");
  assert.equal(state.tasks[0].estimateMinutes, 45);
  assert.throws(() => Store.apply(state, { op: "update", id: "draft", now: now + 2,
    fields: { startTime: "23:45", durationMinutes: 60 } }), /midnight/);
});
