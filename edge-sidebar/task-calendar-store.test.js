const test = require("node:test");
const assert = require("node:assert/strict");
const Model = require("./task-calendar-model.js");
const Store = require("./task-calendar-store.js");

const task = (id, title, now) => Model.add(Model.empty(), { id, title }, now).tasks[0];

test("task mutation operations apply through the shared model", () => {
  let state = Store.apply(Model.empty(), { op: "add", fields: { id: "a", title: "Draft" }, now: 10 });
  state = Store.apply(state, { op: "update", id: "a", fields: { title: "Write" }, now: 20 });
  assert.equal(state.tasks[0].title, "Write");
  state = Store.apply(state, { op: "complete", id: "a", now: 30 });
  assert.equal(state.tasks[0].completedAt, 30);
  state = Store.apply(state, { op: "reopen", id: "a", now: 40 });
  assert.equal(state.tasks[0].status, "todo");
  state = Store.apply(state, { op: "remove", id: "a" });
  assert.equal(state.tasks.length, 0);
});

test("a queued planning move rejects stale time blocks and preserves concurrent edits", async () => {
  let persisted = Model.add(Model.empty(), { id: "a", title: "Draft", scheduledDate: "2026-09-29",
    startTime: "09:00", durationMinutes: 60, estimateMinutes: 90, effort: 3.5 }, 1);
  const mutate = Store.createMutationQueue(async () => persisted, async (next) => { persisted = next; });
  await mutate({ op: "update", id: "a", fields: { durationMinutes: 75 }, now: 2 });
  await assert.rejects(mutate({ op: "update", id: "a", fields: { scheduledDate: "2026-09-30", startTime: "10:00" },
    expected: { status: "todo", scheduledDate: "2026-09-29", startTime: "09:00", durationMinutes: 60 }, now: 3 }), /changed while you were moving/);
  assert.equal(persisted.tasks[0].durationMinutes, 75);
  assert.equal(persisted.tasks[0].scheduledDate, "2026-09-29");
  await mutate({ op: "update", id: "a", fields: { scheduledDate: "2026-09-30", startTime: "10:00" },
    expected: { status: "todo", scheduledDate: "2026-09-29", startTime: "09:00", durationMinutes: 75 }, now: 4 });
  assert.equal(persisted.tasks[0].estimateMinutes, 90);
  assert.equal(persisted.tasks[0].effort, 3.5);
  assert.equal(persisted.tasks[0].durationMinutes, 75);
});

test("restore adds the full saved snapshot once without changing timestamps", () => {
  const snapshot = Model.update(Model.add(Model.empty(), { id: "saved", title: "Research" }, 123),
    "saved", { actualMinutes: 47 }, 123).tasks[0];
  const restored = Store.apply(Model.empty(), { op: "restore", task: snapshot });
  assert.deepEqual(restored.tasks[0], snapshot);
  assert.deepEqual(Store.apply(restored, { op: "restore", task: snapshot }), restored);
  assert.throws(() => Store.apply(Model.empty(), { op: "restore", task: { id: "broken", title: "Bad" } }), /invalid/i);
});

test("recorded Focus rounds are exact, idempotent, and survive completion", () => {
  const round = { id: "round-one", finishedAt: 92000, intervals: [[0, 45000], [46000, 91000]] };
  let state = Store.apply(Model.empty(), { op: "add", fields: { id: "a", title: "Draft", actualMinutes: 5 }, now: 1 });
  state = Store.apply(state, { op: "complete", id: "a", now: 2 });
  state = Store.apply(state, { op: "recordSession", id: "a", round, now: 92000 });
  assert.equal(state.tasks[0].priorActualMs, 5 * 60000);
  assert.equal(state.tasks[0].actualMs, 390000);
  assert.equal(state.tasks[0].actualMinutes, 7);
  assert.equal(state.tasks[0].completedAt, 2);
  assert.equal(Model.taskTime(state.tasks[0], null, null).sessions[0].ms, 90000);
  const once = structuredClone(state);
  state = Store.apply(state, { op: "recordSession", id: "a", round, now: 93000 });
  assert.deepEqual(state, once);
  assert.deepEqual(Store.apply(state, { op: "recordSession", id: "a", round, now: 94000 }), once);
});

test("retroactive link moves a finished round deliberately and unlink restores totals", () => {
  const round = { id: "retrospective", finishedAt: 150000, intervals: [[0, 60000], [70000, 150000]] };
  let state = Model.add(Model.empty(), { id: "a", title: "Write" }, 1);
  state = Model.add(state, { id: "b", title: "Edit", actualMinutes: 2 }, 2);
  state = Store.apply(state, { op: "linkRound", id: "a", round, now: 150000 });
  assert.equal(state.tasks[0].actualMs, 140000);
  assert.deepEqual([...Model.linkedRoundIds(state)], [round.id]);
  assert.throws(() => Store.apply(state, { op: "recordSession", id: "b", round, now: 150001 }), /already linked/);
  state = Store.apply(state, { op: "linkRound", id: "b", round, now: 150002 });
  assert.equal(state.tasks[0].actualMs, 0);
  assert.equal(state.tasks[1].actualMs, 260000);
  assert.deepEqual([...Model.linkedRoundIds(state)], [round.id]);
  assert.throws(() => Store.apply(state, { op: "unlinkRound", id: "a", roundId: round.id, now: 150003 }), /another task/);
  state = Store.apply(state, { op: "unlinkRound", id: "b", roundId: round.id, now: 150004 });
  assert.equal(state.tasks[1].actualMs, 120000);
  assert.equal(Model.linkedRoundIds(state).size, 0);
  assert.deepEqual([...Model.ignoredRoundIds(state)], [round.id]);
  assert.deepEqual(Store.apply(state, { op: "recordSession", id: "b", round, now: 150005 }), state,
    "crash reconciliation must not reattach a deliberately unlinked round");
  state = Store.apply(state, { op: "linkRound", id: "a", round, now: 150006 });
  assert.equal(state.tasks[0].actualMs, 140000);
  assert.equal(Model.ignoredRoundIds(state).size, 0, "explicit relinking clears the tombstone");
});

test("restoring a removed task keeps a round reassigned while it was gone", () => {
  const round = { id: "moved-while-deleted", finishedAt: 60000, intervals: [[0, 60000]] };
  let state = Model.add(Model.empty(), { id: "a", title: "A" }, 1);
  state = Model.add(state, { id: "b", title: "B" }, 2);
  state = Store.apply(state, { op: "recordSession", id: "a", round, now: 60000 });
  const snapshot = structuredClone(state.tasks[0]);
  state = Store.apply(state, { op: "remove", id: "a" });
  state = Store.apply(state, { op: "linkRound", id: "b", round, now: 60001 });
  state = Store.apply(state, { op: "restore", task: snapshot });
  assert.equal(state.tasks.find((task) => task.id === "b").actualMs, 60000);
  assert.equal(state.tasks.find((task) => task.id === "a").actualMs, 0);
  assert.equal(Model.linkedRoundIds(state).size, 1);
});

test("simultaneous windows recording the same round credit it once", async () => {
  const round = { id: "shared", finishedAt: 61000, intervals: [[0, 61000]] };
  let persisted = Model.add(Model.empty(), { id: "a", title: "A" }, 1);
  const mutate = Store.createMutationQueue(async () => persisted, async (next) => { persisted = next; });
  await Promise.all([
    mutate({ op: "recordSession", id: "a", round, now: 61000 }),
    mutate({ op: "recordSession", id: "a", round, now: 61001 })
  ]);
  assert.equal(persisted.tasks[0].actualMs, 61000);
  assert.equal(persisted.tasks[0].focusSessions.length, 1);
});

test("deleting a linked task tombstones its rounds until Undo restores the link", () => {
  const round = { id: "deleted-task-round", finishedAt: 60000, intervals: [[0, 60000]] };
  let state = Model.add(Model.empty(), { id: "a", title: "A" }, 1);
  state = Store.apply(state, { op: "recordSession", id: "a", round, now: 60000 });
  const snapshot = structuredClone(state.tasks[0]);
  state = Store.apply(state, { op: "remove", id: "a" });
  assert.deepEqual([...Model.ignoredRoundIds(state)], [round.id]);
  assert.deepEqual(Store.apply(state, { op: "recordSession", id: "a", round, now: 60001 }), state,
    "a delayed finish/reconcile cannot resurrect the removed task's round");
  state = Store.apply(state, { op: "restore", task: snapshot });
  assert.equal(state.tasks[0].actualMs, 60000);
  assert.equal(Model.ignoredRoundIds(state).size, 0);
});

test("unlinking an already unlinked round still records intentional exclusion", () => {
  const round = { id: "legacy-round", finishedAt: 60000, intervals: [[0, 60000]] };
  let state = Model.add(Model.empty(), { id: "a", title: "A" }, 1);
  state = Store.apply(state, { op: "unlinkRound", id: "a", roundId: round.id, now: 2 });
  assert.deepEqual([...Model.ignoredRoundIds(state)], [round.id]);
  state = Store.apply(state, { op: "recordSession", id: "a", round, now: 60000 });
  assert.equal(state.tasks[0].actualMs, 0);
  assert.equal(state.ignoredRoundIds.length, 1);
});

test("credit adds positive whole minutes to the latest actual time", () => {
  let state = Model.add(Model.empty(), { id: "a", title: "Write", actualMinutes: 12 }, 10);
  state = Store.apply(state, { op: "credit", id: "a", minutes: 7, now: 20 });
  assert.equal(state.tasks[0].actualMinutes, 19);
  assert.equal(state.tasks[0].updatedAt, 20);
  for (const minutes of [0, -1, 1.5, "5"]) {
    assert.throws(() => Store.apply(state, { op: "credit", id: "a", minutes }), /positive whole/);
  }
});

test("queued multiwindow changes each read latest storage and write once", async () => {
  let persisted = Model.empty();
  let writes = 0;
  const mutate = Store.createMutationQueue(
    async () => { await new Promise((resolve) => setTimeout(resolve, 1)); return structuredClone(persisted); },
    async (next) => { await new Promise((resolve) => setTimeout(resolve, 1)); persisted = structuredClone(next); writes++; }
  );
  await Promise.all([
    mutate({ op: "add", fields: { id: "a", title: "Window A" }, now: 10 }),
    mutate({ op: "add", fields: { id: "b", title: "Window B" }, now: 11 }),
    mutate({ op: "credit", id: "a", minutes: 5, now: 12 }),
    mutate({ op: "credit", id: "a", minutes: 8, now: 13 })
  ]);
  assert.equal(writes, 4);
  assert.deepEqual(persisted.tasks.map((item) => item.id), ["a", "b"]);
  assert.equal(persisted.tasks[0].actualMinutes, 13);
});

test("a rejected mutation does not stop later queued changes", async () => {
  let persisted = Model.empty();
  const mutate = Store.createMutationQueue(
    async () => persisted,
    async (next) => { persisted = next; }
  );
  const rejected = mutate({ op: "credit", id: "missing", minutes: 1, now: 1 });
  const later = mutate({ op: "add", fields: { id: "good", title: "Keep going" }, now: 2 });
  await assert.rejects(rejected, /not found/i);
  await later;
  assert.equal(persisted.tasks[0].id, "good");
});

test("a failed storage write does not leak an unsaved state into the next mutation", async () => {
  let persisted = Model.empty();
  let failOnce = true;
  const mutate = Store.createMutationQueue(
    async () => persisted,
    async (next) => {
      if (failOnce) { failOnce = false; throw new Error("disk unavailable"); }
      persisted = next;
    }
  );
  await assert.rejects(mutate({ op: "add", fields: { id: "lost", title: "Unwritten" }, now: 1 }), /disk unavailable/);
  await mutate({ op: "add", fields: { id: "saved", title: "Written" }, now: 2 });
  assert.deepEqual(persisted.tasks.map((item) => item.id), ["saved"]);
});
