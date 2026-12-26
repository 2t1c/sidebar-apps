const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = require("./test-support.js").panelSource();
function functionSource(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Could not find ${start}`);
  return source.slice(first, last);
}

test("calendar navigation scrolls the page to a column minute (through its layout) below the pinned week", () => {
  const page = { scrollTop: 200, getBoundingClientRect: () => ({ top: 0 }) };
  const timeline = { getBoundingClientRect: () => ({ top: 300 }) };
  const dock = { offsetHeight: 100 };
  const Slots = require("./calendar-slot-model.js");
  const context = { CalendarSlotModel: Slots, weekCol: { layout: Slots.dayLayout({ whole: true, hourHeight: 66 }) },
    $: (selector) => selector.includes("task-calendar-scroll") ? page
      : selector === "#task-timeline" ? timeline : dock };
  vm.runInNewContext(functionSource("function calendarPageScroller() {", "\nfunction suppressNextTaskPlanClick"), context);
  context.scrollCalendarToMinute(600, 70);
  assert.equal(page.scrollTop, 990);
});

test("calendar arrow controls never trigger the global app carousel", () => {
  let onKeyDown;
  let cycles = 0;
  const context = {
    document: { addEventListener(type, handler) { if (type === "keydown") onKeyDown = handler; } },
    manageView: { hidden: true }, moreMenu: { hidden: true }, railLibrary: { hidden: true }, clipView: { hidden: true },
    focusView: { hidden: true }, calendarView: { hidden: false }, listenView: { hidden: true }, cycleApp: () => { cycles++; }
  };
  vm.runInNewContext(functionSource('document.addEventListener("keydown", (e) => {\n  if (!manageView.hidden', '\n// Global shortcut relay:'), context);
  let prevented = false;
  onKeyDown({ key: "ArrowDown", target: { tagName: "SPAN" }, preventDefault() { prevented = true; } });
  assert.equal(cycles, 0);
  assert.equal(prevented, false, "the focused calendar task handles its own arrow key");
  context.calendarView.hidden = true;
  onKeyDown({ key: "ArrowDown", target: { tagName: "SPAN" }, preventDefault() { prevented = true; } });
  assert.equal(cycles, 1, "app carousel still works outside built-in views");
});

// The calendars' one write path (panel/tasks.js writeTaskTime / moveTaskTo / undoTaskChange, and
// Today's scheduleTaskAt and commitTodayResize) against the real model and store. The worker answers
// after `delay` ms and storage echoes the new state to the panel a moment after that, as in Edge.
function calendarWrites({ tasks, delay = 0, today = "2026-11-10" } = {}) {
  const Model = require("./task-calendar-model.js");
  const Store = require("./task-calendar-store.js");
  const Slots = require("./calendar-slot-model.js");
  let stored = Model.normalize({ version: 2, tasks });
  const sent = [];
  const toasts = [];
  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const context = {
    TaskCalendarModel: Model, CalendarSlotModel: Slots, taskCalendarState: stored, taskSelectedDay: today, pendingTaskPlanFocus: null,
    taskEditor: { hidden: true }, taskEditorId: null, renders: 0,
    renderFocusTasks() { context.renders++; }, renderTaskCalendar() {}, renderTaskTimeDetails() {}, restoreTaskActionFocus() {}, closeTodaySlot() {},
    toast: (text, actions) => toasts.push({ text, actions }),
    taskClockMinutes: (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3)), taskSlotTime: hhmm, todayHHMM: hhmm,
    keepInSight: () => {}, todayDayKey: () => today, taskDayLabel: (day) => day, todayTaskLength: (task) => Math.min(task.estimateMinutes || 30, 1440),
    shiftTaskDate: (day, n) => { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + n); return Model.dateKey(d.getTime()); },
    chrome: { storage: { local: { get: async () => ({ [Model.STORAGE_KEY]: stored }) } } }
  };
  const queue = Store.createMutationQueue(async () => stored, async (next) => {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    stored = next;
    // storage.onChanged reaches the panel a moment after the worker has answered.
    setTimeout(() => {
      const echo = context.keepLocalWrites(Model.normalize(JSON.parse(JSON.stringify(next))));
      if (JSON.stringify(echo) !== JSON.stringify(context.taskCalendarState)) context.showTaskState(echo);
    }, 5);
  });
  context.sendTaskMutation = async (mutation) => { sent.push(JSON.parse(JSON.stringify(mutation))); await queue(mutation); };
  vm.runInNewContext([
    functionSource("const taskTimeWrites", "\n// Arrow keys on a block"),
    functionSource("async function undoTaskChange(", "\nasync function changeTask("),
    functionSource("async function scheduleTaskAt(", "\nconst scheduleTodayTask"),
    functionSource("async function commitTodayResize(", "\nfunction todayResizeHandle")
  ].join("\n"), context);
  return { context, sent, toasts, stored: (id) => stored.tasks.find((task) => task.id === id), settle: (ms = 30) => new Promise((r) => setTimeout(r, ms)) };
}
const block = (id, startTime, durationMinutes, extra = {}) => ({ id, title: id, status: "todo", scheduledDate: "2026-11-10", startTime, durationMinutes, createdAt: 1, updatedAt: 1, ...extra });

test("a second move of the same block while the first is still being saved goes through (the reported bug)", async () => {
  const w = calendarWrites({ tasks: [block("alpha", "09:00", 60), block("beta", "10:00", 90)], delay: 300 });
  const first = w.context.scheduleTaskAt("2026-11-10", "alpha", 600); // onto Beta's start
  await w.settle(100);
  const second = w.context.scheduleTaskAt("2026-11-10", "alpha", 660); // and again, before the first is saved
  await Promise.all([first, second]);
  await w.settle();
  assert.equal(w.stored("alpha").startTime, "11:00");
  assert.equal(w.toasts.filter((t) => /changed|Couldn/.test(t.text)).length, 0, JSON.stringify(w.toasts.map((t) => t.text)));
  // Each guard holds stored values: the second one is what the first wrote.
  assert.deepEqual(w.sent.map((m) => m.expected.startTime), ["09:00", "10:00"]);
  assert.equal(w.stored("beta").startTime, "10:00", "the block underneath is never touched");
});

test("a move shows at once, before the worker answers, and quick arrow presses add up", async () => {
  const w = calendarWrites({ tasks: [block("alpha", "09:00", 60)], delay: 200 });
  const moves = [1, 2, 3, 4].map(() => w.context.moveTaskTo("alpha", { kind: "time", day: "2026-11-10", by: 15 }));
  await w.settle(1);
  assert.equal(w.context.taskCalendarState.tasks[0].startTime, "09:15", "shown before the answer");
  await Promise.all(moves);
  await w.settle();
  assert.equal(w.stored("alpha").startTime, "10:00");
  assert.equal(w.context.taskCalendarState.tasks[0].startTime, "10:00");
});

test("moving a block sends only its day and start; planning a listed task gives it its estimate; every write is guarded with stored values", async () => {
  const w = calendarWrites({ tasks: [block("draft", "09:00", 60, { estimateMinutes: 90, effort: 3.5 }),
    { id: "research", title: "Research", status: "todo", scheduledDate: null, estimateMinutes: 45, createdAt: 1, updatedAt: 1 }] });
  await w.context.moveTaskTo("draft", { kind: "time", day: "2026-11-10", minutes: 570 });
  assert.deepEqual(w.sent[0].fields, { scheduledDate: "2026-11-10", startTime: "09:30" });
  assert.deepEqual(w.sent[0].expected, { status: "todo", scheduledDate: "2026-11-10", startTime: "09:00", durationMinutes: 60 });
  assert.equal(w.stored("draft").effort, 3.5);
  await w.context.moveTaskTo("research", { kind: "day", day: "2026-11-11" });
  assert.deepEqual(w.sent[1].fields, { scheduledDate: "2026-11-11" });
  await w.context.scheduleTaskAt("2026-11-12", "research", 630);
  assert.deepEqual(w.sent[2].fields, { scheduledDate: "2026-11-12", startTime: "10:30", durationMinutes: 45 });
  assert.deepEqual(w.sent[2].expected, { status: "todo", scheduledDate: "2026-11-11", startTime: null, durationMinutes: null });
  assert.ok(w.toasts.every((t) => t.actions?.[0]?.label === "Undo"));
});

test("Undo puts back exactly what was there (a move, a plan, a resize)", async () => {
  const w = calendarWrites({ tasks: [block("alpha", "09:00", 60), { id: "list", title: "List", status: "todo", scheduledDate: "2026-11-10", estimateMinutes: 20, createdAt: 1, updatedAt: 1 }] });
  const shape = (id) => { const t = w.stored(id); return [t.scheduledDate, t.startTime, t.durationMinutes]; };
  for (const [id, act] of [["alpha", () => w.context.moveTaskTo("alpha", { kind: "time", day: "2026-11-11", minutes: 600 })],
    ["list", () => w.context.scheduleTaskAt("2026-11-10", "list", 600)],
    ["alpha", () => w.context.commitTodayResize({ refresh() {} }, w.context.taskCalendarState.tasks[0], null, 90)]]) {
    const before = shape(id);
    w.toasts.length = 0;
    await act();
    assert.notDeepEqual(shape(id), before);
    await w.toasts.at(-1).actions[0].run();
    await w.settle();
    assert.deepEqual(shape(id), before, id);
  }
});

test("resizing sends only the length, guarded, with Undo; arrow keys on the edge add up", async () => {
  const w = calendarWrites({ tasks: [block("draft", "09:00", 60)], delay: 50 });
  await w.context.commitTodayResize({ refresh() {} }, w.context.taskCalendarState.tasks[0], null, 90);
  assert.deepEqual(w.sent[0].fields, { durationMinutes: 90 });
  assert.deepEqual(w.sent[0].expected, { status: "todo", scheduledDate: "2026-11-10", startTime: "09:00", durationMinutes: 60 });
  assert.equal(w.toasts[0].actions[0].label, "Undo");
  const step = (t) => t.durationMinutes + 15;
  await Promise.all([1, 2].map(() => w.context.commitTodayResize({ refresh() {} }, w.context.taskCalendarState.tasks[0], null, step)));
  assert.equal(w.stored("draft").durationMinutes, 120);
});

test("the guard fires only for a real change, and says what happened", async () => {
  const w = calendarWrites({ tasks: [block("alpha", "09:00", 60), block("gone", "11:00", 30)] });
  // Marked done in another window: storage has it, this panel hasn't heard yet.
  const Model = require("./task-calendar-model.js");
  // …and "gone" deleted there.
  const done = Model.remove(Model.complete(Model.normalize({ version: 2, tasks: [block("alpha", "09:00", 60), block("gone", "11:00", 30)] }), "alpha", 5), "gone");
  w.context.chrome.storage.local.get = async () => ({ [Model.STORAGE_KEY]: done });
  w.context.sendTaskMutation = async () => { throw new Error("This task changed while you were moving it. Try again."); };
  await w.context.moveTaskTo("alpha", { kind: "time", day: "2026-11-10", minutes: 600 });
  assert.match(w.toasts.at(-1).text, /marked done meanwhile/);
  assert.equal(w.context.taskCalendarState.tasks[0].startTime, "09:00", "the block goes back where it was");
  await w.context.moveTaskTo("gone", { kind: "time", day: "2026-11-10", minutes: 600 });
  assert.match(w.toasts.at(-1).text, /deleted meanwhile/);
});

test("an older storage echo doesn't undo a change already shown", () => {
  const w = calendarWrites({ tasks: [block("alpha", "09:00", 60)] });
  const Model = require("./task-calendar-model.js");
  const old = Model.normalize({ version: 2, tasks: [block("alpha", "09:00", 60)] });
  vm.runInContext('taskLocalWrites.set("alpha", 50)', w.context);
  w.context.taskCalendarState = Model.update(old, "alpha", { startTime: "10:00" }, 50);
  assert.equal(w.context.keepLocalWrites(old).tasks[0].startTime, "10:00");
  const caughtUp = Model.update(old, "alpha", { startTime: "10:00" }, 50);
  assert.equal(w.context.keepLocalWrites(caughtUp).tasks[0].startTime, "10:00");
  assert.equal(vm.runInContext('taskLocalWrites.has("alpha")', w.context), false);
});
