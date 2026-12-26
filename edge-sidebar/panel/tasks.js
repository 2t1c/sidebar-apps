// Tasks and the Task calendar: task list, week strip, hourly timeline, drag to plan and resize.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

// ══ Local tasks shared by Focus and Task calendar ═══════════════════════════
let taskCalendarState = TaskCalendarModel.empty();
let taskSelectedDay = TaskCalendarModel.dateKey(Date.now());
let taskRenderedDay = taskSelectedDay;
let taskCalendarOpened = false;
let taskEditorId = null;
let taskEditorContext = "focus";
let focusTaskTargetId = null;
let pendingTaskFocus = null;
let taskFormBusy = false;
const taskEditor = $("#task-editor");
const taskForm = $("#task-form");
const taskTitle = $("#task-title");
const taskEstimate = $("#task-estimate");
const taskEffort = $("#task-effort");
const taskDate = $("#task-date");
const taskStart = $("#task-start");
const taskDuration = $("#task-duration");
const taskFormError = $("#task-form-error");
const focusTaskTargetSelect = $("#focus-task-target");
let taskTitleComposing = false;
let pendingTaskPlanFocus = null;
let todayDrag = null; // a task being dragged onto either calendar (panel/today.js)

function taskDateObject(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

function shiftTaskDate(key, days) {
  const date = taskDateObject(key);
  date.setDate(date.getDate() + days);
  return TaskCalendarModel.dateKey(date.getTime());
}

function taskDayLabel(key, options = { weekday: "long", month: "short", day: "numeric" }) {
  return taskDateObject(key).toLocaleDateString(undefined, options);
}

function taskMinutes(minutes) {
  if (!minutes) return "0m";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours}h${rest ? ` ${rest}m` : ""}` : `${rest}m`;
}

function focusRoundInProgress() {
  return focusState.phase === "focus" && (focusState.focus.startedAt !== null || focusState.focus.intervals.length > 0);
}

function currentRoundTaskId() {
  return focusRoundInProgress() ? focusState.focus.taskId : focusTaskTargetId;
}

function taskTimeFor(task, now = Date.now()) {
  return TaskCalendarModel.taskTime(task, focusState, currentRoundTaskId(), now);
}

function taskActualLabel(task, now = Date.now()) {
  const time = taskTimeFor(task, now);
  const phase = time.liveMs ? focusState.focus.startedAt !== null ? " · live" : " · paused" : "";
  return time.totalMs ? `Actual ${formatFocusClock(time.totalMs)}${phase}` : "";
}

function taskClockMinutes(time) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

function taskSlotTime(minutes) {
  return CalendarSlotModel.time(minutes);
}

function defaultTaskSlotMinute(day, now = Date.now()) {
  return CalendarSlotModel.defaultMinute(day, now);
}

function calendarPageScroller() {
  return $("#task-calendar-view .task-calendar-scroll");
}

// The week's day column is drawn by the shared column code in panel/today.js (weekCol): free
// stretches fold, so every minute↔pixel goes through its layout.
function weekY(minute) {
  return CalendarSlotModel.yAt(weekCol.layout, minute);
}

function calendarTimelineTop() {
  const scroller = calendarPageScroller();
  return $("#task-timeline").getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

function scrollCalendarToMinute(minute, margin = 70) {
  const scroller = calendarPageScroller();
  scroller.scrollTop = Math.max(0, calendarTimelineTop() + weekY(minute) - $("#task-week-dock").offsetHeight - margin);
}

// The click that ends a drag shouldn't also open the block's options (the block may have been
// redrawn under the pointer, so this listens on the window).
function suppressNextTaskPlanClick() {
  const stop = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, true), 300);
}

// Both calendars move tasks with one drag (panel/today.js: beginCalendarDrag … endTodayDrag); the
// week only adds its day chips as drop targets. Closing the week ends a drag without saving.
function finishTaskPlanDrag(saveMove) {
  if (typeof endTodayDrag === "function") endTodayDrag(saveMove);
}

// ── A task's time: one way to write it (drags, keys, the title box's picks, resizes, Undo) ──────
// Writes to one task go one after another, and each one's guard is built when it is sent, from the
// task as this panel last wrote or saw it. A change shows at once and is put back if the store
// refuses it. So a second move never waits for a refresh, and the guard fires only when something
// else really changed the task (marked done, deleted, edited in another window).
const taskTimeWrites = new Map(); // task id → its last queued write
const taskLocalWrites = new Map(); // task id → updatedAt of a change shown here before storage echoed it
const taskTimeOf = (task) => ({ status: task.status, scheduledDate: task.scheduledDate, startTime: task.startTime, durationMinutes: task.durationMinutes });

// `change` is the fields to write, or a function of the task as it is when the write goes out
// (returning null when there is nothing to do). `guard` replaces the usual guard (Undo uses what it
// wrote). Resolves to { before, after } (both stored values), or null; rejects with a plain message.
function writeTaskTime(id, change, guard = null) {
  const job = (taskTimeWrites.get(id) || Promise.resolve()).catch(() => {}).then(async () => {
    const task = taskCalendarState.tasks.find((item) => item.id === id);
    if (!task) throw new Error("That task was deleted meanwhile.");
    if (!guard && task.status !== "todo") throw new Error("That task was marked done meanwhile, so it stayed where it was.");
    const fields = typeof change === "function" ? change(task) : change;
    if (!fields) return null;
    const before = taskTimeOf(task);
    const now = Math.max(Date.now(), (task.updatedAt || 0) + 1);
    const next = TaskCalendarModel.update(taskCalendarState, id, fields, now);
    const after = next.tasks.find((item) => item.id === id);
    taskLocalWrites.set(id, now);
    showTaskState(next);
    try {
      await sendTaskMutation({ op: "update", id, fields, expected: guard || before, now });
    } catch (error) {
      // Put the task back as it was (unless something newer has replaced it meanwhile).
      if (taskLocalWrites.get(id) === now) taskLocalWrites.delete(id);
      const shown = taskCalendarState.tasks.find((item) => item.id === id);
      if (shown?.updatedAt === now) showTaskState({ ...taskCalendarState, tasks: taskCalendarState.tasks.map((item) => item.id === id ? task : item) });
      throw new Error(await taskWriteRefusal(id, error));
    }
    if (!taskEditor.hidden && taskEditorId === id) {
      taskDate.value = after.scheduledDate || "";
      taskStart.value = after.startTime || "";
      taskDuration.value = after.durationMinutes || "";
    }
    return { before, after: taskTimeOf(after) };
  });
  taskTimeWrites.set(id, job);
  job.catch(() => {}).finally(() => { if (taskTimeWrites.get(id) === job) taskTimeWrites.delete(id); });
  return job;
}

// Why the store said no, in plain words.
async function taskWriteRefusal(id, error) {
  const message = error?.message || "";
  if (!/changed|not found/i.test(message)) return message || "Couldn't save that change.";
  const data = await chrome.storage.local.get(TaskCalendarModel.STORAGE_KEY).catch(() => ({}));
  const task = TaskCalendarModel.normalize(data?.[TaskCalendarModel.STORAGE_KEY]).tasks.find((item) => item.id === id);
  return !task ? "That task was deleted meanwhile." : task.status === "done" ? "That task was marked done meanwhile, so it stayed where it was."
    : "That task was changed somewhere else meanwhile, so it stayed where it was.";
}

// Move or plan a task. `target` is { kind: "time", day, minutes | by, duration? } (a time on a day,
// or `by` minutes from where it is) or { kind: "day", day | shift } (keep its time, change the day).
// A block keeps its length; a task without a time gets its estimate (or 30 minutes). Every move
// offers Undo. Resolves true when something moved.
async function moveTaskTo(taskId, target) {
  let planned = false;
  let written = null;
  try {
    written = await writeTaskTime(taskId, (task) => {
      const block = TaskCalendarModel.timeblock(task);
      if (target.kind === "day") {
        const day = target.day || shiftTaskDate(task.scheduledDate || taskSelectedDay, target.shift || 0);
        target.day = day;
        return day === task.scheduledDate ? null : { scheduledDate: day };
      }
      const duration = target.duration || (block ? block.durationMinutes : todayTaskLength(task));
      if (target.by !== undefined && !block) return null;
      const from = target.by !== undefined ? taskClockMinutes(block.startTime) + target.by : target.minutes;
      const start = CalendarSlotModel.clampStart(Math.max(0, from), duration);
      if (block && task.scheduledDate === target.day && taskClockMinutes(block.startTime) === start && block.durationMinutes === duration) return null;
      planned = !block;
      target.minutes = start;
      target.duration = duration;
      keepInSight(target.day, start);
      // Moving a block changes only its day and start; planning a task gives it a length too.
      return block && duration === block.durationMinutes ? { scheduledDate: target.day, startTime: taskSlotTime(start) }
        : { scheduledDate: target.day, startTime: taskSlotTime(start), durationMinutes: duration };
    });
  } catch (error) {
    toast(error.message || "Couldn't move that task.");
    return false;
  }
  if (!written) return false;
  const on = (day) => taskDayLabel(day, { weekday: "short", month: "short", day: "numeric" });
  const label = target.kind === "day" ? on(target.day)
    : `${target.day === todayDayKey() ? "" : `${on(target.day)} · `}${taskSlotTime(target.minutes)}–${todayHHMM(target.minutes + target.duration)}`;
  toast(`${planned ? "Planned for" : "Moved to"} ${label}`,
    [{ label: "Undo", run: () => undoTaskChange(taskId, written.before, written.after) }], 6000);
  return true;
}

// Arrow keys on a block: 15 minutes up or down, or a day left or right (the week).
function moveTaskByKeys(task, day, startMinutes = null) {
  if (startMinutes !== null) return moveTaskTo(task.id, { kind: "time", day, minutes: startMinutes });
  return moveTaskTo(task.id, { kind: "day", day });
}

// Schedule buttons and Ready to plan chips: the same title box as a click on the calendar, at the
// next quarter-hour (or 9:00 on another day), with that task first so Enter plans it.
function planTaskInWeek(task) {
  const minute = defaultTaskSlotMinute(taskSelectedDay);
  openCalendarSlot(weekCol, minute, 30, false, task.id);
  scrollCalendarToMinute(minute, 90);
}

function focusDayCalendar(now = Date.now()) {
  if (taskSelectedDay !== TaskCalendarModel.dateKey(now)) return;
  const date = new Date(now);
  scrollCalendarToMinute(date.getHours() * 60 + date.getMinutes(), calendarPageScroller().clientHeight * .32);
}

async function sendTaskMutation(mutation) {
  const response = await chrome.runtime.sendMessage({ type: "taskCalendarMutate", mutation });
  if (response?.ok !== true) throw new Error(response?.error || "Could not update task.");
}

// Undo for a move or a resize: it applies only while the task still holds what was just written,
// so it never overwrites a later edit.
async function undoTaskChange(id, before, written) {
  try { await writeTaskTime(id, { scheduledDate: before.scheduledDate, startTime: before.startTime, durationMinutes: before.durationMinutes }, written); }
  catch { toast("Can't undo: the task has changed since."); }
}

// A move that started in the week follows the task to its day and puts the keyboard back on it.
function followTaskInWeek(id, day) {
  pendingTaskPlanFocus = { id, day };
  if (day !== taskSelectedDay) taskSelectedDay = day;
  renderTaskCalendar();
}

// Show a new task state everywhere (from storage, or a change this panel just made).
function showTaskState(next) {
  taskCalendarState = next;
  renderFocusTasks();
  renderTaskCalendar();
  if (!taskEditor.hidden) { renderTaskTimeDetails(); taskPad.sync(); }
  restoreTaskActionFocus();
}
// A storage echo older than a change this panel has already shown doesn't undo it on screen.
function keepLocalWrites(next) {
  if (!taskLocalWrites.size) return next;
  for (const id of [...taskLocalWrites.keys()]) if (!next.tasks.some((task) => task.id === id)) taskLocalWrites.delete(id);
  return { ...next, tasks: next.tasks.map((task) => {
    const at = taskLocalWrites.get(task.id);
    if (at === undefined) return task;
    if (task.updatedAt >= at) { taskLocalWrites.delete(task.id); return task; }
    return taskCalendarState.tasks.find((item) => item.id === task.id) || task;
  }) };
}

async function changeTask(mutation) {
  try { await sendTaskMutation(mutation); return true; }
  catch (error) { toast(error.message || "Could not update task."); return false; }
}

function restoreTaskActionFocus() {
  const pending = pendingTaskFocus;
  if (!pending) return;
  const task = taskCalendarState.tasks.find((item) => item.id === pending.id);
  if (!task || task.status !== pending.status) return;
  const view = pending.view === "calendar" ? calendarView : focusView;
  pendingTaskFocus = null;
  if (view.hidden) return;
  if (pending.view === "calendar" && pending.status === "todo" && task.scheduledDate && task.scheduledDate !== taskSelectedDay) {
    taskSelectedDay = task.scheduledDate;
    renderTaskCalendar();
  }
  const row = [...view.querySelectorAll(".task-row")].find((item) => item.dataset.taskId === pending.id);
  const next = row?.querySelector(".task-check") || view.querySelector(pending.view === "calendar" ? "#calendar-task-add" : "#focus-task-add");
  next?.focus({ preventScroll: true });
}

function taskMeta(task) {
  const parts = [];
  const steps = TaskPadModel.label(task.details);
  if (task.scheduledDate) {
    const block = TaskCalendarModel.timeblock(task);
    parts.push(block ? `${taskDayLabel(task.scheduledDate, { month: "short", day: "numeric" })} · ${block.startTime}–${block.endTime}`
      : taskDayLabel(task.scheduledDate, { month: "short", day: "numeric" }));
  }
  if (steps) parts.push(steps);
  if (task.estimateMinutes) parts.push(`Est. ${taskMinutes(task.estimateMinutes)}`);
  if (task.effort) parts.push(`Effort ${task.effort}/5`);
  const actual = taskActualLabel(task);
  if (actual) parts.push(actual);
  return parts.join(" · ");
}

async function removeTaskWithUndo(task) {
  // Its open scratchpad may hold more than the row knew; Undo brings that back too.
  if (taskEditorId === task.id) await taskPad.flush().catch(() => {});
  const snapshot = { ...task, ...(taskEditorId === task.id ? { details: taskPad.text() } : {}) };
  if (!(await changeTask({ op: "remove", id: task.id }))) return;
  if (taskEditorId === task.id) closeTaskEditor();
  toast("Task removed", [{ label: "Undo", run: () => changeTask({ op: "restore", task: snapshot }) }], 7000);
}

function taskRow(task, options = {}) {
  const row = document.createElement("li");
  row.className = "task-row" + (task.status === "done" ? " done" : "");
  row.dataset.taskId = task.id;
  const check = document.createElement("button");
  check.type = "button";
  check.className = "task-check";
  check.innerHTML = task.status === "done" ? iconSvg("check", 12) : "";
  check.title = task.status === "done" ? "Reopen task" : "Complete task";
  check.setAttribute("aria-label", `${check.title}: ${task.title}`);
  check.addEventListener("click", async () => {
    const op = task.status === "done" ? "reopen" : "complete";
    pendingTaskFocus = { id: task.id, status: op === "complete" ? "done" : "todo", view: calendarView.hidden ? "focus" : "calendar" };
    check.disabled = true;
    if (!(await changeTask({ op, id: task.id }))) {
      if (pendingTaskFocus?.id === task.id) pendingTaskFocus = null;
      check.disabled = false;
      check.focus({ preventScroll: true });
    } else {
      restoreTaskActionFocus();
      // The redrawn row's check gets the same small pop as a ticked checkbox.
      if (op === "complete") setTimeout(() => document.querySelectorAll(`[data-task-id="${task.id}"] .task-check`).forEach((el) => el.classList.add("tick")), 60);
    }
  });
  const copy = document.createElement("span");
  copy.className = "task-row-copy";
  const name = document.createElement("strong");
  name.textContent = task.title;
  copy.appendChild(name);
  const meta = taskMeta(task);
  if (meta) { const small = document.createElement("small"); small.textContent = meta; copy.appendChild(small); }
  const actions = document.createElement("span");
  actions.className = "task-row-actions";
  let schedule = null;
  if (options.schedule && task.status === "todo" && !TaskCalendarModel.timeblock(task)) {
    schedule = document.createElement("button");
    schedule.type = "button";
    schedule.className = "task-row-schedule";
    schedule.innerHTML = `${iconSvg("plus", 14)}<span>Schedule</span>`;
    schedule.setAttribute("aria-label", `Schedule ${task.title} on ${taskDayLabel(taskSelectedDay)}`);
    schedule.addEventListener("click", () => planTaskInWeek(task));
    actions.appendChild(schedule);
  }
  if (options.plannerDrag && task.status === "todo" && !TaskCalendarModel.timeblock(task)) {
    copy.classList.add("planner-draggable");
    copy.setAttribute("role", "button");
    copy.setAttribute("tabindex", "0");
    copy.setAttribute("aria-label", `Plan ${task.title}. Enter chooses a time; Left and Right arrows move its day.`);
    // Dragging it onto a time or a day chip: the shared calendar drag (panel/today.js).
    copy.addEventListener("click", () => schedule?.click());
    copy.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        schedule?.click();
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        const shift = event.key === "ArrowRight" ? 1 : -1;
        const target = { kind: "day", shift };
        moveTaskTo(task.id, target).then((moved) => { if (moved) followTaskInWeek(task.id, target.day); });
      }
    });
  }
  const edit = document.createElement("button");
  edit.type = "button";
  edit.innerHTML = iconSvg("edit", 14);
  edit.title = "Edit task";
  edit.setAttribute("aria-label", `Edit ${task.title}`);
  edit.addEventListener("click", () => showTaskEditor(calendarView.hidden ? "focus" : "calendar", task.id));
  const remove = document.createElement("button");
  remove.type = "button";
  remove.innerHTML = iconSvg("close", 14);
  remove.title = "Remove task";
  remove.setAttribute("aria-label", `Remove ${task.title}`);
  remove.addEventListener("click", () => removeTaskWithUndo(task));
  actions.append(edit, remove);
  row.append(check, copy, actions);
  return row;
}

function renderFocusTaskTarget() {
  const open = TaskCalendarModel.openTasks(taskCalendarState);
  const roundInProgress = focusRoundInProgress();
  const targetId = currentRoundTaskId();
  const selected = targetId && taskCalendarState.tasks.find((task) => task.id === targetId);
  if (focusTaskTargetId && !roundInProgress && (!selected || selected.status === "done")) {
    focusTaskTargetId = null;
    chrome.storage.local.remove(FOCUS_TASK_TARGET_KEY).catch(() => {});
  }
  focusTaskTargetSelect.disabled = roundInProgress;
  focusTaskTargetSelect.title = roundInProgress ? "Finish this round before changing its task" : "Choose a task for your next focus round";
  focusTaskTargetSelect.replaceChildren();
  const none = document.createElement("option");
  none.value = "";
  none.textContent = "Just focus";
  focusTaskTargetSelect.appendChild(none);
  for (const task of open) {
    const option = document.createElement("option");
    option.value = task.id;
    option.textContent = task.title;
    focusTaskTargetSelect.appendChild(option);
  }
  if (roundInProgress && targetId && !open.some((task) => task.id === targetId)) {
    const option = document.createElement("option");
    option.value = targetId;
    option.textContent = selected ? `${selected.title} · completed` : "Task removed";
    focusTaskTargetSelect.appendChild(option);
  }
  focusTaskTargetSelect.value = targetId || "";
}

function renderFocusTasks() {
  renderFocusTaskTarget();
  const today = TaskCalendarModel.dateKey(Date.now());
  const open = TaskCalendarModel.openTasks(taskCalendarState);
  const done = TaskCalendarModel.completedOnDay(taskCalendarState, today);
  $("#focus-task-progress").textContent = done.length ? `${done.length} done today` : "";
  $("#focus-task-done-count").textContent = String(done.length);
  $("#focus-task-done-head").hidden = !done.length;
  const list = $("#focus-task-list");
  list.replaceChildren(...open.map(taskRow));
  $("#focus-task-empty").hidden = open.length > 0;
  $("#focus-task-done").replaceChildren(...done.map(taskRow));
}

function renderTaskCalendar() {
  // A drag in progress holds the redraw back (it draws once the pointer lets go), as Today does.
  if (todayDrag?.moved) return;
  const today = TaskCalendarModel.dateKey(Date.now());
  const days = TaskCalendarModel.week(taskCalendarState, taskSelectedDay);
  const first = taskDayLabel(days[0].date, { month: "short", day: "numeric" });
  const last = taskDayLabel(days[6].date, { month: "short", day: "numeric" });
  $("#task-week-label").textContent = `${first} – ${last}`;
  const weekGrid = $("#task-week-grid");
  weekGrid.replaceChildren();
  for (const day of days) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.date = day.date;
    // At a glance: today in bold accent, days with something planned in full text, free days dim.
    button.className = "task-week-day" + (day.date === taskSelectedDay ? " selected" : "") + (day.date === today ? " today" : "")
      + (day.tasks.length ? " has-tasks" : "");
    button.setAttribute("aria-pressed", String(day.date === taskSelectedDay));
    button.setAttribute("aria-label", `${taskDayLabel(day.date)}; ${day.tasks.filter((task) => task.status === "todo").length} open tasks`);
    const weekday = document.createElement("small");
    weekday.textContent = taskDayLabel(day.date, { weekday: "short" });
    const date = document.createElement("strong");
    date.textContent = String(taskDateObject(day.date).getDate());
    const dot = document.createElement("span");
    dot.className = "task-week-dot";
    dot.textContent = day.tasks.filter((task) => task.status === "todo").length || "";
    button.append(weekday, date, dot);
    button.addEventListener("click", () => {
      taskSelectedDay = day.date;
      renderTaskCalendar();
      weekGrid.querySelector(`[data-date="${day.date}"]`)?.focus({ preventScroll: true });
    });
    weekGrid.appendChild(button);
  }
  const selectedDayButton = weekGrid.querySelector(".task-week-day.selected");
  if (selectedDayButton) {
    const gridBounds = weekGrid.getBoundingClientRect();
    const dayBounds = selectedDayButton.getBoundingClientRect();
    weekGrid.scrollLeft += (dayBounds.left + dayBounds.width / 2) - (gridBounds.left + gridBounds.width / 2);
  }
  calendarView.style.setProperty("--calendar-week-height", `${$("#task-week-dock").offsetHeight}px`);
  $("#task-day-heading").textContent = taskSelectedDay === today ? "Today" : taskDayLabel(taskSelectedDay);
  const planned = TaskCalendarModel.forDay(taskCalendarState, taskSelectedDay);
  $("#task-day-count").textContent = planned.length ? `${planned.length} task${planned.length === 1 ? "" : "s"}` : "";
  const timed = planned.filter((task) => TaskCalendarModel.timeblock(task));
  const untimed = planned.filter((task) => !TaskCalendarModel.timeblock(task));
  const timeline = $("#task-timeline");
  const pageScroll = calendarPageScroller();
  const retainScroll = timeline.dataset.date === taskSelectedDay ? pageScroll.scrollTop : null;
  timeline.dataset.date = taskSelectedDay;
  renderWeekColumn(planned);
  const firstStart = Math.min(...timed.map((task) => taskClockMinutes(task.startTime)));
  $("#task-jump-now").hidden = taskSelectedDay !== today;
  const untimedHolder = $("#task-day-untimed");
  untimedHolder.replaceChildren();
  if (untimed.length) {
    const caption = document.createElement("div");
    caption.className = "task-subhead";
    caption.textContent = "No set time";
    const list = document.createElement("ul");
    list.className = "task-list";
    list.append(...untimed.map((task) => taskRow(task, { schedule: true, plannerDrag: true })));
    untimedHolder.append(caption, list);
  }
  $("#task-day-empty").hidden = planned.length > 0;
  const unscheduled = TaskCalendarModel.unscheduled(taskCalendarState);
  $("#task-unscheduled-count").textContent = unscheduled.length ? String(unscheduled.length) : "";
  $("#task-unscheduled-list").replaceChildren(...unscheduled.map((task) => taskRow(task, { schedule: true, plannerDrag: true })));
  $("#task-unscheduled-empty").hidden = unscheduled.length > 0;
  const readyTasks = unscheduled.filter((task) => task.status === "todo").slice(0, 4);
  const readyTray = $("#task-ready-tray");
  const readyItems = $("#task-ready-items");
  readyTray.hidden = readyTasks.length === 0;
  readyItems.replaceChildren();
  for (const task of readyTasks) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "task-ready-chip";
    chip.dataset.taskId = task.id; // dragged by the shared calendar drag (panel/today.js)
    chip.textContent = task.title;
    chip.title = "Drag to the timeline or a day; click to choose a time";
    chip.setAttribute("aria-label", `Plan ${task.title}. Drag to a time or day, or press Enter to choose a time.`);
    chip.addEventListener("click", () => planTaskInWeek(task));
    readyItems.appendChild(chip);
  }
  // Another day: today opens around now; other days at their first block, or 8:00.
  if (retainScroll !== null) pageScroll.scrollTop = retainScroll;
  else if (taskSelectedDay === today) focusDayCalendar();
  else if (timed.length) scrollCalendarToMinute(firstStart, 90);
  else scrollCalendarToMinute(8 * 60, 70);
  const recent = TaskCalendarModel.completedHistory(taskCalendarState, 14);
  const completedByDay = new Map();
  for (const task of taskCalendarState.tasks.filter((item) => item.status === "done")) {
    const key = TaskCalendarModel.dateKey(task.completedAt);
    if (!completedByDay.has(key)) completedByDay.set(key, []);
    completedByDay.get(key).push(task);
  }
  const historyHolder = $("#task-history-list");
  historyHolder.replaceChildren();
  const total = taskCalendarState.tasks.filter((item) => item.status === "done").length;
  const recentCount = recent.reduce((sum, day) => sum + day.count, 0);
  $("#task-history-total").textContent = total ? `${total} total · ${recentCount} in 14d` : "";
  for (const date of [...completedByDay.keys()].sort().reverse()) {
    const tasks = completedByDay.get(date).sort((a, b) => b.completedAt - a.completedAt);
    const estimates = tasks.reduce((sum, task) => sum + (task.estimateMinutes || 0), 0);
    const actual = tasks.reduce((sum, task) => sum + task.actualMs, 0);
    const section = document.createElement("section");
    section.className = "task-history-day";
    const heading = document.createElement("div");
    heading.className = "task-subhead";
    heading.textContent = `${taskDayLabel(date)} · ${tasks.length} done · Est. ${taskMinutes(estimates)} · Actual ${formatFocusClock(actual)}`;
    const list = document.createElement("ul");
    list.className = "task-list task-done-list";
    list.append(...tasks.map(taskRow));
    section.append(heading, list);
    historyHolder.appendChild(section);
  }
  if (!total) {
    const empty = document.createElement("p");
    empty.className = "task-empty";
    empty.textContent = "Completed tasks stay here so you can look back or reopen them.";
    historyHolder.appendChild(empty);
  }
  if (pendingTaskPlanFocus?.day === taskSelectedDay && !calendarView.hidden) {
    const moved = taskCalendarState.tasks.find((task) => task.id === pendingTaskPlanFocus.id && task.scheduledDate === pendingTaskPlanFocus.day);
    if (moved) {
      const row = [...timeline.querySelectorAll(".task-time-block .task-row"), ...untimedHolder.querySelectorAll(".task-row")]
        .find((item) => item.dataset.taskId === moved.id);
      row?.querySelector(".task-row-copy")?.focus({ preventScroll: true });
      pendingTaskPlanFocus = null;
    }
  }
}

function renderTaskTimeDetails(now = Date.now()) {
  const details = $("#task-time-details");
  const task = taskEditorId && taskCalendarState.tasks.find((item) => item.id === taskEditorId);
  details.hidden = !task;
  if (!task) return;
  const time = taskTimeFor(task, now);
  $("#task-time-total").textContent = formatFocusClock(time.totalMs);
  const parts = [];
  if (time.priorMs) parts.push(`Earlier ${formatFocusClock(time.priorMs)}`);
  if (time.sessions.length) parts.push(`${time.sessions.length} linked round${time.sessions.length === 1 ? "" : "s"}`);
  if (time.liveMs) parts.push(`+${formatFocusClock(time.liveMs)} this round`);
  $("#task-time-breakdown").textContent = parts.join(" · ") || "No Focus time yet";
  const sessions = $("#task-session-list");
  sessions.replaceChildren();
  for (const round of [...time.sessions].sort((a, b) => b.finishedAt - a.finishedAt)) {
    const row = document.createElement("div");
    row.className = "task-session";
    const label = document.createElement("span");
    label.className = "task-session-label";
    label.textContent = new Date(round.finishedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
    const duration = document.createElement("strong");
    duration.className = "task-session-duration";
    duration.textContent = formatFocusClock(round.ms);
    const unlink = document.createElement("button");
    unlink.type = "button";
    unlink.innerHTML = iconSvg("close", 13);
    unlink.title = "Unlink this Focus round";
    unlink.setAttribute("aria-label", `Unlink Focus round from ${label.textContent}`);
    unlink.addEventListener("click", async () => {
      unlink.disabled = true;
      if (!(await changeTask({ op: "unlinkRound", id: task.id, roundId: round.id }))) unlink.disabled = false;
    });
    row.append(label, duration, unlink);
    sessions.appendChild(row);
  }
  const linked = TaskCalendarModel.linkedRoundIds(taskCalendarState);
  const available = focusState.rounds.filter((round) => {
    if (linked.has(round.id)) return false;
    try { return TaskCalendarModel.sessionDuration(round) > 0; } catch { return false; }
  }).sort((a, b) => b.finishedAt - a.finishedAt);
  const controls = $("#task-link-controls");
  controls.hidden = available.length === 0;
  const select = $("#task-link-round");
  const chosen = select.value;
  select.replaceChildren();
  for (const round of available) {
    const option = document.createElement("option");
    option.value = round.id;
    const when = new Date(round.finishedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
    option.textContent = `${when} · ${formatFocusClock(TaskCalendarModel.sessionDuration(round))}`;
    select.appendChild(option);
  }
  if (available.some((round) => round.id === chosen)) select.value = chosen;
  const warning = $("#task-time-warning");
  warning.hidden = !time.priorMs || !available.length;
}

// In lists already grouped by day (Today, Agenda) a row skips the date: "until 11:30 · Est. 45m".
function dayRowMeta(task) {
  const block = TaskCalendarModel.timeblock(task);
  return [block ? `until ${block.endTime}` : "", taskMeta({ ...task, scheduledDate: null })].filter(Boolean).join(" · ");
}
function useDayRowMeta(row, task) {
  row.dataset.dayRow = "1";
  const small = row.querySelector(".task-row-copy small");
  if (!small) return;
  small.textContent = dayRowMeta(task);
  if (!small.textContent) small.remove();
}

function updateTaskLiveTime(now = Date.now()) {
  const targetId = currentRoundTaskId();
  if (!targetId) return;
  const task = taskCalendarState.tasks.find((item) => item.id === targetId);
  if (!task) return;
  const meta = taskMeta(task);
  for (const row of document.querySelectorAll(".task-row")) {
    if (row.dataset.taskId !== task.id || row.dataset.fixedMeta) continue;
    const copy = row.querySelector(".task-row-copy");
    let small = copy?.querySelector("small");
    if (meta && !small) { small = document.createElement("small"); copy.appendChild(small); }
    if (small) small.textContent = row.dataset.dayRow ? dayRowMeta(task) : meta;
  }
  if (!taskEditor.hidden && taskEditorId === task.id) {
    const time = taskTimeFor(task, now);
    $("#task-time-total").textContent = formatFocusClock(time.totalMs);
  }
}

const taskSessionRecovery = new Set();
async function reconcileTaskSessions() {
  const linked = TaskCalendarModel.linkedRoundIds(taskCalendarState);
  const ignored = TaskCalendarModel.ignoredRoundIds(taskCalendarState);
  const tasks = new Set(taskCalendarState.tasks.map((task) => task.id));
  for (const round of focusState.rounds) {
    if (!round.taskId || !tasks.has(round.taskId) || linked.has(round.id) || ignored.has(round.id) || taskSessionRecovery.has(round.id)) continue;
    taskSessionRecovery.add(round.id);
    sendTaskMutation({ op: "recordSession", id: round.taskId, round, now: round.finishedAt })
      .catch((error) => toast(error.message || "Could not link Focus time"))
      .finally(() => taskSessionRecovery.delete(round.id));
  }
}

function showTaskEditor(context, id = null, initial = null) {
  if (taskFormBusy) return;
  if (!taskEditor.hidden) taskPad.close();
  if (context === "calendar") closeTodaySlot();
  const task = id ? taskCalendarState.tasks.find((item) => item.id === id) : null;
  taskEditorId = task?.id || null;
  taskEditorContext = context;
  (context === "calendar" ? $("#calendar-task-editor-slot") : $("#focus-task-editor-slot")).appendChild(taskEditor);
  taskEditor.hidden = false;
  $("#task-editor-heading").textContent = task ? "Edit task" : "New task";
  taskTitle.value = task?.title || "";
  taskEstimate.value = task?.estimateMinutes || "";
  taskEffort.value = task?.effort || "";
  taskDate.value = task ? (task.scheduledDate || "") : (initial?.scheduledDate || (context === "calendar" ? taskSelectedDay : ""));
  taskStart.value = task?.startTime || initial?.startTime || "";
  taskDuration.value = task?.durationMinutes || initial?.durationMinutes || "";
  taskFormError.hidden = true;
  taskPad.open(task);
  renderTaskTimeDetails();
  taskTitle.focus();
}

function closeTaskEditor(force = false) {
  if (taskFormBusy && !force) return;
  if (!taskEditor.hidden) taskPad.close();
  taskEditor.hidden = true;
  taskEditorId = null;
  taskFormError.hidden = true;
  $("#task-time-details").hidden = true;
}

async function openCalendar() {
  if (!calendarView.hidden) return;
  if (!manageView.hidden) {
    if (!commitManageEdits()) return;
    manageView.hidden = true;
    manageView.style.display = "none";
    framesEl.hidden = false;
    updateEmptyState();
  }
  if (!clipView.hidden) {
    if (!noteEditor.hidden && !(await finishNoteEditor())) return;
    closeClip();
  }
  closeFocus();
  closeListen();
  if (typeof closeWorkspaces === "function") closeWorkspaces();
  setMenuOpen(false);
  hideLoadHelper();
  calendarView.hidden = false;
  appEl.classList.add("calendar-mode");
  title.textContent = "Task calendar";
  domainEl.textContent = "";
  if (!taskCalendarOpened) { $("#task-timeline").dataset.date = ""; taskCalendarOpened = true; }
  renderTaskCalendar();
  renderTower();
  updateAccent();
  calendarView.focus();
}

calendarBtn.addEventListener("click", () => { if (calendarView.hidden) openCalendar(); else closeCalendar(); });
focusTaskTargetSelect.addEventListener("change", () => {
  if (focusTaskTargetSelect.disabled) return;
  focusTaskTargetId = focusTaskTargetSelect.value || null;
  chrome.storage.local.set({ [FOCUS_TASK_TARGET_KEY]: focusTaskTargetId }).catch(() => toast("Could not save selected task"));
});
$("#focus-task-add").addEventListener("click", () => showTaskEditor("focus"));
$("#calendar-task-add").addEventListener("click", () => showTaskEditor("calendar"));
$("#task-timeline-scroll").addEventListener("keydown", (event) => {
  if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  // Enter on the calendar: the title box at the first half-hour in view.
  const scroller = calendarPageScroller();
  const visibleTop = Math.max(0, scroller.scrollTop + $("#task-week-dock").offsetHeight - calendarTimelineTop());
  const hit = CalendarSlotModel.minuteAt(weekCol.layout, visibleTop + Math.min(60, scroller.clientHeight * .15));
  const minute = Math.min(1410, Math.ceil((hit.segment.kind === "gap" ? hit.segment.start : hit.minute) / 30) * 30);
  openCalendarSlot(weekCol, minute);
});
$("#task-editor-cancel").addEventListener("click", () => closeTaskEditor());
$("#task-form-cancel").addEventListener("click", () => closeTaskEditor());
$("#task-link-button").addEventListener("click", async () => {
  const taskId = taskEditorId;
  const roundId = $("#task-link-round").value;
  const round = focusState.rounds.find((item) => item.id === roundId);
  if (!taskId || !round) return;
  const button = $("#task-link-button");
  button.disabled = true;
  try {
    if (await changeTask({ op: "linkRound", id: taskId, round })) {
      renderTaskTimeDetails();
    }
  } finally { button.disabled = false; }
});
taskTitle.addEventListener("compositionstart", () => { taskTitleComposing = true; });
taskTitle.addEventListener("compositionend", () => { taskTitleComposing = false; });
taskTitle.addEventListener("keydown", (event) => { if (event.key === "Enter" && (event.isComposing || event.keyCode === 229 || taskTitleComposing)) event.preventDefault(); });
taskForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (taskTitleComposing || taskFormBusy) return;
  const fields = { title: taskTitle.value, estimateMinutes: taskEstimate.value || null, effort: taskEffort.value || null,
    scheduledDate: taskDate.value || null, startTime: taskStart.value || null, durationMinutes: taskDuration.value || null };
  taskFormBusy = true;
  const saveButton = $("#task-save");
  saveButton.disabled = true;
  taskFormError.hidden = true;
  try {
    await taskPad.flush();
    await sendTaskMutation(taskEditorId ? { op: "update", id: taskEditorId, fields } : { op: "add", fields: { ...fields, details: taskPad.text() } });
    closeTaskEditor(true);
  } catch (error) {
    taskFormError.textContent = error.message || "Check the task details.";
    taskFormError.hidden = false;
  } finally {
    taskFormBusy = false;
    saveButton.disabled = false;
  }
});
$("#task-week-prev").addEventListener("click", () => { taskSelectedDay = shiftTaskDate(taskSelectedDay, -7); renderTaskCalendar(); });
$("#task-week-next").addEventListener("click", () => { taskSelectedDay = shiftTaskDate(taskSelectedDay, 7); renderTaskCalendar(); });
$("#task-week-today").addEventListener("click", () => { taskSelectedDay = TaskCalendarModel.dateKey(Date.now()); renderTaskCalendar(); });
$("#task-jump-now").addEventListener("click", () => focusDayCalendar());
window.addEventListener("resize", () => { if (!calendarView.hidden) renderTaskCalendar(); });
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || calendarView.hidden) return;
  event.preventDefault();
  if (todayDrag) endTodayDrag(false);
  else if (!taskEditor.hidden && taskEditorContext === "calendar") closeTaskEditor();
  else closeCalendar();
});
setInterval(() => {
  const today = TaskCalendarModel.dateKey(Date.now());
  if (today === taskRenderedDay) return;
  taskRenderedDay = today;
  renderFocusTasks();
  renderTaskCalendar();
  reconcileTaskSessions();
}, 30000);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[TaskCalendarModel.STORAGE_KEY]) {
    const next = keepLocalWrites(TaskCalendarModel.normalize(changes[TaskCalendarModel.STORAGE_KEY].newValue));
    if (JSON.stringify(next) !== JSON.stringify(taskCalendarState)) {
      showTaskState(next);
      reconcileTaskSessions();
    }
  }
  if (changes[FOCUS_TASK_TARGET_KEY]) {
    focusTaskTargetId = changes[FOCUS_TASK_TARGET_KEY].newValue || null;
    renderFocusTaskTarget();
  }
  if (changes.sidebar_open_task_calendar?.newValue) consumeCalendarRequest();
});
async function consumeCalendarRequest() {
  const data = await chrome.storage.local.get(["sidebar_open_task_calendar"]).catch(() => ({}));
  const request = data.sidebar_open_task_calendar;
  if (!request) return;
  if (request && typeof request === "object" && request.windowId != null) {
    const currentWindow = await chrome.windows.getCurrent().catch(() => null);
    if (!currentWindow || currentWindow.id !== request.windowId) return;
  }
  chrome.storage.local.remove("sidebar_open_task_calendar").catch(() => {});
  const when = Number(request?.t ?? request);
  if (Date.now() - when < 15000) openCalendar();
}

// ══ Calendar: type to plan, click-a-time-and-type, agenda ════════════════════
// Type to plan: one line like "Call Leanne tomorrow 3pm 30m" (or "Gọi mẹ mai 8h tối") becomes a
// task. A preview under the box shows the day and time it will get; Enter saves.
const quickPlan = document.createElement("form");
quickPlan.className = "task-quick-plan";
quickPlan.innerHTML = `<input id="task-quick-input" type="text" autocomplete="off" spellcheck="false"
  placeholder="Type to plan… “Call Leanne tomorrow 3pm 30m”" aria-label="Type a task with its day and time" />
  <p id="task-quick-preview" class="task-quick-preview" aria-live="polite"></p>`;
document.querySelector(".task-day-section .task-calendar-actions").before(quickPlan);
const quickInput = $("#task-quick-input");
const quickPreview = $("#task-quick-preview");
let quickComposing = false;

function quickPlanFields(text, fallbackDay, slot = null) {
  const plan = PlanTextModel.parse(text);
  if (!plan.title) return null;
  const fields = { title: plan.title, estimateMinutes: plan.estimateMinutes, effort: null };
  if (slot) {
    // Typed into a chosen time: the slot's day and time, unless the text names its own.
    fields.scheduledDate = plan.explicitDay ? plan.date : slot.day;
    fields.startTime = plan.startTime || taskSlotTime(slot.minutes);
    fields.durationMinutes = plan.startTime ? plan.durationMinutes : (plan.estimateMinutes || slot.duration);
    fields.estimateMinutes = null;
  } else {
    fields.scheduledDate = plan.explicitDay ? plan.date : fallbackDay;
    fields.startTime = plan.startTime;
    fields.durationMinutes = plan.startTime ? plan.durationMinutes : null;
  }
  return fields;
}
function describeFields(fields) {
  return PlanTextModel.describe({ date: fields.scheduledDate, startTime: fields.startTime,
    durationMinutes: fields.durationMinutes, estimateMinutes: fields.estimateMinutes });
}
function renderQuickPreview() {
  const fields = quickInput.value.trim() ? quickPlanFields(quickInput.value, taskSelectedDay) : null;
  quickPreview.textContent = fields ? `${fields.title} → ${describeFields(fields)}  ·  Enter to add` : "";
  quickPlan.classList.toggle("has-preview", Boolean(fields));
}
quickInput.addEventListener("input", renderQuickPreview);
quickInput.addEventListener("compositionstart", () => { quickComposing = true; });
quickInput.addEventListener("compositionend", () => { quickComposing = false; renderQuickPreview(); });
quickInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && quickInput.value) { event.preventDefault(); event.stopPropagation(); quickInput.value = ""; renderQuickPreview(); }
});
quickPlan.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (quickComposing || event.isComposing) return;
  const fields = quickPlanFields(quickInput.value, taskSelectedDay);
  if (!fields) return;
  try {
    await sendTaskMutation({ op: "add", fields });
    quickInput.value = "";
    renderQuickPreview();
    if (fields.scheduledDate && fields.scheduledDate !== taskSelectedDay) { taskSelectedDay = fields.scheduledDate; renderTaskCalendar(); }
    toast(`Planned: ${fields.title} · ${describeFields(fields)}`);
    if (fields.startTime && taskAgendaOn !== true) scrollCalendarToMinute(taskClockMinutes(fields.startTime));
  } catch (error) { toast(error.message || "Couldn't add that task"); }
});

// Agenda: the next 7 days as one list (reads better than an hourly grid in a narrow sidebar).
let taskAgendaOn = (() => { try { return localStorage.getItem("sidebar-calendar-agenda") === "1"; } catch { return false; } })();
const agendaToggle = document.createElement("div");
agendaToggle.className = "task-view-toggle";
agendaToggle.setAttribute("role", "radiogroup");
agendaToggle.setAttribute("aria-label", "Calendar view");
agendaToggle.innerHTML = `<button type="button" role="radio" data-view="day">Day</button><button type="button" role="radio" data-view="agenda">Agenda</button>`;
document.querySelector(".task-day-section .focus-section-head").appendChild(agendaToggle);
const agenda = document.createElement("div");
agenda.id = "task-agenda";
agenda.className = "task-agenda";
agenda.hidden = true;
document.querySelector(".task-day-section .task-calendar-actions").after(agenda);

function setAgenda(on) {
  taskAgendaOn = on;
  try { localStorage.setItem("sidebar-calendar-agenda", on ? "1" : "0"); } catch {}
  renderTaskCalendar();
}
agendaToggle.addEventListener("click", (event) => {
  const view = event.target.closest("button")?.dataset.view;
  if (view) setAgenda(view === "agenda");
});

function renderTaskAgenda() {
  const today = TaskCalendarModel.dateKey(Date.now());
  for (const button of agendaToggle.querySelectorAll("button")) button.setAttribute("aria-checked", String((button.dataset.view === "agenda") === taskAgendaOn));
  calendarView.classList.toggle("agenda-mode", taskAgendaOn);
  agenda.hidden = !taskAgendaOn;
  if (!taskAgendaOn) return;
  const focused = document.activeElement?.closest?.("[data-task-id]")?.dataset.taskId;
  agenda.replaceChildren();
  for (let i = 0; i < 7; i++) {
    const day = shiftTaskDate(taskSelectedDay, i);
    const tasks = TaskCalendarModel.forDay(taskCalendarState, day)
      .sort((a, b) => (a.startTime || "99").localeCompare(b.startTime || "99") || a.title.localeCompare(b.title));
    const section = document.createElement("section");
    section.className = "task-agenda-day" + (day === today ? " today" : "");
    const head = document.createElement("button");
    head.type = "button";
    head.className = "task-agenda-head";
    const label = day === today ? "Today" : day === shiftTaskDate(today, 1) ? "Tomorrow" : taskDayLabel(day, { weekday: "long" });
    head.innerHTML = `<strong></strong><span></span>`;
    head.firstChild.textContent = label;
    head.lastChild.textContent = taskDayLabel(day, { month: "short", day: "numeric" });
    head.title = "Open this day";
    head.addEventListener("click", () => {
      taskSelectedDay = day;
      setAgenda(false);
      // Land on the day's first planned block (or 8:00), not midnight.
      const first = tasks.map((t) => TaskCalendarModel.timeblock(t)).filter(Boolean).map((b) => taskClockMinutes(b.startTime)).sort((a, b) => a - b)[0];
      requestAnimationFrame(() => scrollCalendarToMinute(first ?? 8 * 60));
    });
    section.appendChild(head);
    if (!tasks.length) {
      const free = document.createElement("p");
      free.className = "task-agenda-free";
      free.textContent = "Free";
      section.appendChild(free);
    }
    for (const task of tasks) {
      const row = taskRow(task);
      const block = TaskCalendarModel.timeblock(task);
      // The day is in the heading already: the row only says how long, plus estimate/effort.
      useDayRowMeta(row, task);
      const time = document.createElement("span");
      time.className = "task-agenda-time";
      time.textContent = block ? block.startTime : "Any time";
      row.prepend(time);
      section.appendChild(row);
    }
    agenda.appendChild(section);
  }
  if (focused) agenda.querySelector(`[data-task-id="${focused}"] button`)?.focus({ preventScroll: true });
}

// Draw the agenda (or the day) after every calendar render.
const renderTaskCalendarDay = renderTaskCalendar;
renderTaskCalendar = function () {
  renderTaskCalendarDay();
  renderTaskAgenda();
  renderQuickPreview();
};
