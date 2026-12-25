// Single mutation path for the task/calendar state. The worker reads storage
// inside the queue, so panels in different windows cannot overwrite each
// other's edits from stale whole-state snapshots.
const TaskCalendarStore = (() => {
  const Model = typeof TaskCalendarModel !== "undefined"
    ? TaskCalendarModel : require("./task-calendar-model.js");

  function timestamp(mutation) {
    const now = mutation.now === undefined ? Date.now() : mutation.now;
    if (!Number.isFinite(now) || now < 0) throw new Error("Invalid task timestamp.");
    return now;
  }

  function taskId(mutation) {
    if (typeof mutation.id !== "string" || !mutation.id.trim()) throw new Error("Choose a task.");
    return mutation.id;
  }

  function assertExpected(state, id, expected) {
    if (expected === undefined) return;
    if (!expected || typeof expected !== "object" || Array.isArray(expected)) throw new Error("Expected task details are invalid.");
    const task = state.tasks.find((item) => item.id === id);
    if (!task) throw new Error("Task not found.");
    for (const key of ["status", "scheduledDate", "startTime", "durationMinutes"]) {
      if (Object.hasOwn(expected, key) && task[key] !== expected[key]) throw new Error("This task changed while you were moving it. Try again.");
    }
  }

  function restore(input, snapshot) {
    const state = Model.normalize(input);
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) ||
      typeof snapshot.id !== "string" || !snapshot.id.trim()) throw new Error("Saved task is missing.");
    if (state.tasks.some((task) => task.id === snapshot.id)) return state;
    const task = Model.normalize({ version: 1, tasks: [snapshot] }).tasks[0];
    if (!task || task.id !== snapshot.id || task.createdAt !== snapshot.createdAt ||
      task.updatedAt !== snapshot.updatedAt || task.completedAt !== snapshot.completedAt ||
      task.status !== snapshot.status) throw new Error("Saved task is invalid.");
    state.tasks.push(task);
    // A round may have been reassigned while this task was removed. Keep the
    // current owner; a single Focus round must never count for two tasks.
    return Model.normalize(state);
  }

  function apply(input, mutation) {
    if (!mutation || typeof mutation !== "object" || Array.isArray(mutation)) throw new Error("Task change is missing.");
    const state = Model.normalize(input);
    switch (mutation.op) {
      case "add": return Model.add(state, mutation.fields, timestamp(mutation));
      case "update": {
        const id = taskId(mutation);
        assertExpected(state, id, mutation.expected);
        return Model.update(state, id, mutation.fields, timestamp(mutation));
      }
      case "complete": return Model.complete(state, taskId(mutation), timestamp(mutation));
      case "reopen": return Model.reopen(state, taskId(mutation), timestamp(mutation));
      case "remove": return Model.remove(state, taskId(mutation));
      case "restore": return restore(state, mutation.task);
      case "recordSession": return Model.recordSession(state, taskId(mutation), mutation.round, timestamp(mutation));
      case "linkRound": return Model.linkRound(state, taskId(mutation), mutation.round, timestamp(mutation));
      case "unlinkRound": return Model.unlinkRound(state, taskId(mutation), mutation.roundId, timestamp(mutation));
      case "credit": {
        return Model.credit(state, taskId(mutation), mutation.minutes, timestamp(mutation));
      }
      default: throw new Error("Unknown task change.");
    }
  }

  function createMutationQueue(read, write) {
    if (typeof read !== "function" || typeof write !== "function") throw new TypeError("Task storage handlers are required.");
    let tail = Promise.resolve();
    return (mutation) => {
      const job = tail.then(async () => {
        const latest = await read();
        const next = apply(latest, mutation);
        await write(next);
        return next;
      });
      // A rejected message must not strand every later mutation in the queue.
      tail = job.catch(() => {});
      return job;
    };
  }

  return { apply, createMutationQueue };
})();
if (typeof module !== "undefined") module.exports = TaskCalendarStore;
