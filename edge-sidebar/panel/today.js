// Today: the Focus timer and today's calendar in one view (it lives in the Focus view and takes
// the rail spot of both). Top to bottom it tells one story: what am I doing now (one card that is
// either "Now / Next" or the running timer, in the same place), my day (type to plan, then the
// day's calendar with free stretches folded), what isn't planned yet (the inbox), then the folds
// (Start the day, Last 14 days, Focus settings). Day | Week switches to the week calendar.
// Loaded after panel/tasks.js; panel files share one global scope.

const todayDayKey = () => TaskCalendarModel.dateKey(Date.now());
const todayNowMinute = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const todayLongDate = () => new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
const todayHHMM = (minutes) => minutes >= 1440 ? "24:00" : taskSlotTime(minutes);

// Day | Week: the same control, in the same place, in both views.
function calendarSwitch(active) {
  const group = document.createElement("div");
  group.className = "cal-switch";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Calendar view");
  for (const [view, label] of [["day", "Day"], ["week", "Week"]]) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.cal = view;
    button.textContent = label;
    button.setAttribute("aria-pressed", String(view === active));
    button.title = view === "day" ? "Today: focus and today's calendar" : "The week calendar";
    if (view === "week" && active === "day") button.id = "today-week";
    if (view === "day" && active === "week") button.id = "task-back-today";
    button.addEventListener("click", () => {
      if (view === active) return;
      if (view === "day") openFocus();
      else { taskSelectedDay = todayDayKey(); openCalendar(); }
    });
    group.appendChild(button);
  }
  return group;
}

// ── Markup (built once, placed inside the Focus view) ─────────────────────────
const todayHead = document.createElement("header");
todayHead.className = "today-head";
todayHead.innerHTML = `<h2 id="today-date"></h2><p id="today-summary"></p>`;
todayHead.querySelector("#today-date").after(calendarSwitch("day"));
const todaySection = document.createElement("section");
todaySection.className = "today-section";
todaySection.setAttribute("aria-label", "Today's schedule");
todaySection.innerHTML = `<div id="today-now" class="today-now" hidden></div>
  <div class="today-day">
    <div id="today-cal" class="today-cal" aria-label="Today's calendar"><div id="today-cal-grid" class="today-cal-grid"></div></div>
    <button type="button" id="today-cal-more" class="today-cal-more"></button>
  </div>
  <div id="today-anytime" class="today-anytime" hidden><ol id="today-list" class="today-list task-list" aria-label="Not planned yet: tasks waiting for a time"></ol></div>
  <p id="today-empty" class="today-empty">Click a time to plan it, or type below.</p>`;
const todayTimerCard = focusView.querySelector(".focus-timer-card");
{
  const scroll = focusView.querySelector(".focus-scroll");
  // Type to plan stays in reach under the scrolling day.
  const dock = document.createElement("div");
  dock.className = "today-dock";
  dock.innerHTML = `<form id="today-quick" class="task-quick-plan today-quick">
      <p id="today-quick-preview" class="task-quick-preview" aria-live="polite"></p>
      <input id="today-quick-input" type="text" autocomplete="off" spellcheck="false" placeholder="Add to today… “Write 2pm 45m”" aria-label="Add a task to today, with an optional time" />
    </form>`;
  scroll.after(dock);
  scroll.insertBefore(todayHead, todayTimerCard);
  todayTimerCard.after(todaySection);
  // The running timer takes the Now card's place: same spot, same shape.
  $("#today-now").after(todayTimerCard);
  // One inbox, under the calendar: the old task list section goes; the task editor sits
  // under the calendar so editing still happens in place.
  const tasksSection = $("#focus-task-list").closest("section");
  $("#today-cal-more").after($("#focus-task-editor-slot"));
  tasksSection.hidden = true;
  tasksSection.style.display = "none";
}

// ── Quick add (same parser as the calendar's Type to plan; no day means today) ─
const todayQuickInput = $("#today-quick-input");
const todayQuickPreview = $("#today-quick-preview");
let todayQuickComposing = false;
function renderTodayQuickPreview() {
  const fields = todayQuickInput.value.trim() ? quickPlanFields(todayQuickInput.value, todayDayKey()) : null;
  todayQuickPreview.textContent = fields ? `${fields.title} → ${describeFields(fields)}  ·  Enter to add` : "";
}
todayQuickInput.addEventListener("input", renderTodayQuickPreview);
todayQuickInput.addEventListener("compositionstart", () => { todayQuickComposing = true; });
todayQuickInput.addEventListener("compositionend", () => { todayQuickComposing = false; renderTodayQuickPreview(); });
todayQuickInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.isComposing || event.keyCode === 229)) { event.preventDefault(); return; }
  if (event.key === "Escape" && todayQuickInput.value) { event.preventDefault(); event.stopPropagation(); todayQuickInput.value = ""; renderTodayQuickPreview(); }
});
$("#today-quick").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (todayQuickComposing) return;
  const fields = quickPlanFields(todayQuickInput.value, todayDayKey());
  if (!fields) return;
  try {
    await sendTaskMutation({ op: "add", fields });
    todayQuickInput.value = "";
    renderTodayQuickPreview();
    if (fields.scheduledDate !== todayDayKey()) toast(`Planned: ${fields.title} · ${describeFields(fields)}`);
  } catch (error) { toast(error.message || "Couldn't add that task"); }
});

// ── Now / next ───────────────────────────────────────────────────────────────
// The block happening now (or the next one today), with a way to focus on it in one click.
function todayBlocks() {
  return TaskCalendarModel.forDay(taskCalendarState, todayDayKey())
    .filter((task) => task.status === "todo")
    .map((task) => ({ task, block: TaskCalendarModel.timeblock(task) }))
    .filter((entry) => entry.block)
    .map((entry) => ({ ...entry, start: taskClockMinutes(entry.block.startTime), end: taskClockMinutes(entry.block.endTime) }))
    .sort((a, b) => a.start - b.start);
}
function currentAndNext() {
  const now = todayNowMinute();
  const blocks = todayBlocks();
  return { current: blocks.find((b) => b.start <= now && now < b.end) || null, next: blocks.find((b) => b.start > now) || null };
}
function focusOnTask(taskId) {
  if (!focusRoundInProgress()) {
    focusTaskTargetSelect.value = taskId;
    focusTaskTargetSelect.dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (focusState.phase !== "focus" || focusState.focus.startedAt === null) focusPrimary.click();
}
// Idle, the Now card shows what's on and starts a round on it; once a round or break is under
// way the timer card takes its place.
function todayTimerActive() {
  const inBreak = focusState.phase === "break" && !!focusState.break;
  return inBreak || focusState.focus.startedAt !== null || FocusModel.intervalTotal(FocusModel.liveIntervals(focusState, Date.now())) > 0;
}
function renderTodayTimer() {
  const active = todayTimerActive();
  todayTimerCard.hidden = !active;
  todayTimerCard.style.display = active ? "" : "none";
  return active;
}

function renderTodayNow() {
  const holder = $("#today-now");
  if (renderTodayTimer()) { holder.hidden = true; return; }
  const { current, next } = currentAndNext();
  const entry = current || next;
  holder.hidden = false;
  holder.classList.toggle("is-now", Boolean(current));
  holder.classList.toggle("is-free", !entry);
  const text = document.createElement("div");
  text.className = "today-now-text";
  const label = document.createElement("span");
  label.className = "today-now-label";
  const title = document.createElement("strong");
  const go = document.createElement("button");
  go.type = "button";
  go.className = "today-now-go today-start";
  if (!entry) {
    // Nothing on the calendar right now: a plain round, one tap away.
    title.textContent = "Free right now";
    go.textContent = "Start focus";
    go.addEventListener("click", () => focusPrimary.click());
  } else {
    label.textContent = current ? `Now · until ${entry.block.endTime}` : `Next · ${entry.block.startTime}–${entry.block.endTime}`;
    title.textContent = entry.task.title;
    title.title = entry.task.title;
    go.textContent = "Focus on this";
    go.addEventListener("click", () => focusOnTask(entry.task.id));
  }
  if (label.textContent) text.append(label);
  text.append(title);
  holder.replaceChildren(text, go);
}

// ── One day column, shared by Today and the week ─────────────────────────────
// Today's calendar and the week's selected day are the same column: hours with something in them
// (and, on today, the hours around now) at full height; free stretches of two hours or more fold
// to a slim row you can open. The same blocks, hover, click-or-drag to add, title box, resize and
// block menu and one drag work in both. The maths lives in CalendarSlotModel (dayLayout / yAt /
// minuteAt / dropMinute / lanes, unit-tested). A column is { where, grid, zone, more, expanded,
// layout, day(), now(), shown(), refresh(), redraw(), busy(), waiting(), scroller(), coveredTop() }.
const TODAY_HOUR = 56;
const TODAY_GAP = 28;
// Both calendars start folded around now each time you open them. "Show the whole day" ⇄ "Fold"
// (one switch for both) and hours opened by hand last until you leave the calendars or the day ends.
let todayWholeDay = false;
let todayFoldDay = null;
const todayExpanded = new Set();
try { localStorage.removeItem("sidebar-today-whole-day"); } catch {} // it used to be remembered for good
function foldCalendars() {
  todayWholeDay = false;
  todayExpanded.clear();
  weekCol.expanded.clear();
}
// Moving a block to a time that has gone by keeps it in sight instead of folding it away.
function keepInSight(day, start) {
  if (day === todayDayKey()) for (const col of [todayCol, weekCol]) if (start < todayNowMinute()) col.expanded.add(Math.floor(start / 60));
}
let todayLayout = CalendarSlotModel.dayLayout({ whole: true, hourHeight: TODAY_HOUR, gapHeight: TODAY_GAP });
let todaySlot = null; // { where, day, minutes, duration, ranged, preferredId } while the type-a-title box is open
let todaySlotComposing = false;
let todayCreate = null; // a click-or-drag on empty time, in either column
let todayResize = null; // a block's bottom edge being dragged, in either column
const todayGrid = $("#today-cal-grid");
const todaySlotForm = document.createElement("form");
todaySlotForm.className = "today-slot";
todaySlotForm.innerHTML = `<input type="text" autocomplete="off" spellcheck="false" aria-label="Title for a new task at this time" />`;
const todaySlotInput = todaySlotForm.querySelector("input");
const todayMenu = document.createElement("div");
todayMenu.className = "today-block-menu";
todayMenu.setAttribute("role", "dialog");
const calY = (col, minute) => CalendarSlotModel.yAt(col.layout, minute);
const calSpan = (col, start, end) => calY(col, end) - calY(col, start);
const calGridY = (col, clientY) => clientY - col.grid.getBoundingClientRect().top;
const todayY = (minute) => calY(todayCol, minute);
const todaySpan = (start, end) => calSpan(todayCol, start, end);
const todayGridY = (clientY) => calGridY(todayCol, clientY);

const todayCol = {
  where: "today", grid: todayGrid, more: $("#today-cal-more"), expanded: todayExpanded,
  get layout() { return todayLayout; }, set layout(value) { todayLayout = value; },
  day: () => todayDayKey(), now: () => todayNowMinute(),
  refresh: () => renderTodayCalendar(), // the column again (opening a fold)
  redraw: () => renderToday(true), // everything, after a gesture that held redraws back
  busy: () => Boolean(todayDrag),
  // Nothing left today: the hours ahead stay open, so the day itself is what you see.
  idleHours: (blocks, now) => blocks.some((b) => b.end > now) ? [] : [3, 4].map((h) => now + h * 60).filter((m) => m < 1440),
  waiting: () => todayWaitingTasks(),
  zone: $("#today-cal"), // where a drop lands on this column
  shown: () => !focusView.hidden,
  // The scroller a drag scrolls near its edges, and how much of its top is covered.
  scroller: () => focusView.querySelector(".focus-scroll"), coveredTop: () => 0,
  keysHint: "; Up and Down move it 15 minutes"
};
// The week's day column: the day chosen in the week strip. The same drag also drops on a day chip;
// Left/Right keys move a block a day.
const weekCol = {
  where: "week", grid: $("#task-timeline"), more: null, expanded: new Set(), shownDay: null,
  layout: CalendarSlotModel.dayLayout({ whole: true, hourHeight: TODAY_HOUR, gapHeight: TODAY_GAP }),
  day: () => taskSelectedDay,
  now: () => taskSelectedDay === todayDayKey() ? todayNowMinute() : null,
  refresh: () => renderWeekColumn(TaskCalendarModel.forDay(taskCalendarState, taskSelectedDay)),
  redraw: () => renderTaskCalendar(),
  busy: () => Boolean(todayDrag),
  waiting: () => weekWaitingTasks(),
  zone: $("#task-timeline-scroll"),
  shown: () => !calendarView.hidden,
  scroller: () => calendarPageScroller(), coveredTop: () => $("#task-week-dock").offsetHeight,
  // A free day that isn't today keeps 08:00–11:00 open, so there is always a time to click.
  idleHours: (blocks, now) => now === null && !blocks.length ? [8 * 60, 9 * 60, 10 * 60] : [],
  keysHint: "; Up and Down move it 15 minutes; Left and Right move a day",
  decorate: (copy, task) => {
    if (task.status !== "todo") return;
    copy.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      const target = { kind: "day", shift: event.key === "ArrowRight" ? 1 : -1 };
      moveTaskTo(task.id, target).then((moved) => { if (moved) followTaskInWeek(task.id, target.day); });
    });
  }
};
const calendarCols = { today: todayCol, week: weekCol };
const slotCol = () => todaySlot && calendarCols[todaySlot.where];

function todayDayBlocks(tasks) {
  return tasks.map((task) => ({ task, block: TaskCalendarModel.timeblock(task) }))
    .filter((entry) => entry.block)
    .map((entry) => { const start = taskClockMinutes(entry.block.startTime); return { ...entry, start, end: Math.min(1440, start + entry.block.durationMinutes), lane: 0, lanes: 1 }; })
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

// One block on a column: its state (done fades, the live one fills, past ones dim), click for
// options, drag to move, arrows to move, the bottom edge to resize.
function calendarBlockCard(col, { task, block, start, end, lane, lanes }, now) {
  const live = task.status === "todo" && now !== null && start <= now && now < end;
  const card = document.createElement("ul");
  card.className = "task-list task-time-block" + (task.status === "done" ? " done" : "") + (block.durationMinutes < 45 ? " compact" : "")
    + (live ? " today-current" : "") + (task.status === "todo" && now !== null && end <= now ? " today-past" : "");
  card.dataset.taskId = task.id;
  card.style.top = `${calY(col, start) + 2}px`;
  card.style.height = `${Math.max(22, calSpan(col, start, end) - 4)}px`;
  // Blocks share the width side by side and never cover the strip at the right (--cal-strip), so a
  // new block can always be started beside them.
  card.style.left = `calc(52px + (100% - 56px - var(--cal-strip)) * ${lane / lanes})`;
  card.style.width = `calc((100% - 56px - var(--cal-strip)) / ${lanes} - 4px)`;
  const row = taskRow(task);
  row.dataset.fixedMeta = "1"; // the live round clock doesn't replace the block's times
  const copy = row.querySelector(".task-row-copy");
  copy.setAttribute("role", "button");
  copy.setAttribute("tabindex", "0");
  copy.setAttribute("aria-haspopup", "dialog");
  copy.setAttribute("aria-label", `${task.title}, ${block.startTime} to ${block.endTime}${task.status === "done" ? ", done" : live ? ", now" : ""}. Enter for options` + (task.status === "todo" ? col.keysHint : ""));
  copy.title = `${task.title} · ${block.startTime}–${block.endTime}` + (task.status === "todo" ? "\nDrag to move · drag the bottom edge to resize · click for options" : "");
  // A click anywhere on the block (not its checkbox or bottom edge) opens its options; a drag from
  // anywhere on it moves it (beginCalendarDrag).
  card.addEventListener("click", (event) => {
    if (event.target.closest(".task-check, .task-resize-handle")) return;
    openTodayBlockMenu(task.id, col.where);
  });
  copy.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openTodayBlockMenu(task.id, col.where); return; }
    if (task.status !== "todo" || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    event.stopPropagation();
    // From where the task is when the move goes out, so held or quick presses add up.
    moveTaskTo(task.id, { kind: "time", day: col.day(), by: event.key === "ArrowDown" ? 15 : -15 });
  });
  col.decorate?.(copy, task, card);
  // Every block says when it runs; short ones put the time on the title's line.
  const when = copy.querySelector("small") || copy.appendChild(document.createElement("small"));
  when.textContent = `${block.startTime}–${block.endTime}${block.durationMinutes >= 45 && taskActualLabel(task) ? ` · ${taskActualLabel(task)}` : ""}`;
  if (task.status === "todo") row.appendChild(todayResizeHandle(col, task, block, start, card));
  card.appendChild(row);
  if (todayDrag?.moved && todayDrag.taskId === task.id) card.classList.add("dragging");
  return card;
}

// Draw a column: hour lines, folded rows, blocks and the now line. What a gesture has on screen
// (the title box, hover, menu, previews) stays.
function renderCalendarColumn(col, tasks) {
  const now = col.now();
  const blocks = col.blocks = CalendarSlotModel.lanes(todayDayBlocks(tasks));
  if (todaySlot && slotCol() === col && todaySlot.day !== col.day()) closeTodaySlot();
  const slot = slotCol() === col ? todaySlot : null;
  const keep = [...(slot ? [slot.minutes, slot.minutes + slot.duration - 1] : []), ...(col.idleHours?.(blocks, now) || [])];
  col.layout = CalendarSlotModel.dayLayout({ blocks, now, whole: todayWholeDay, foldPast: true, expanded: [...col.expanded], keep, hourHeight: TODAY_HOUR, gapHeight: TODAY_GAP });
  const grid = col.grid;
  // A focused length handle keeps focus (so arrow keys keep resizing); otherwise the block does.
  const active = grid.contains(document.activeElement) && !todayMenu.contains(document.activeElement) && !todaySlotForm.contains(document.activeElement) ? document.activeElement : null;
  const focusedHandle = active?.matches(".task-resize-handle") ? active.dataset.taskId : null;
  const focusedId = active?.closest("[data-task-id]")?.dataset.taskId;
  const focusedGap = active?.closest(".today-cal-gap")?.dataset.start;
  const keepers = [todaySlotForm, col.hover, todayMenu, todayDrag?.preview, todayCreate?.preview].filter(Boolean);
  // Where each block was on screen, so a redraw can glide blocks that moved and fade in new ones
  // (not on the first draw of a day, and never while a gesture is under way).
  const glide = col.drawnDay === col.day() && !todayDrag && !todayCreate && !todayResize;
  const was = new Map(glide ? [...grid.querySelectorAll(".task-time-block[data-task-id]")].map((el) => [el.dataset.taskId, el.getBoundingClientRect().top]) : []);
  col.drawnDay = col.day();
  for (const el of [...grid.children]) if (!keepers.includes(el)) el.remove();
  grid.style.height = `${col.layout.height}px`;
  const parts = [];
  const hourLine = (top, hour) => {
    const marker = document.createElement("div");
    marker.className = "task-hour" + (hour === null ? " last" : "");
    marker.setAttribute("aria-hidden", "true");
    marker.style.top = `${top}px`;
    if (hour !== null) {
      const label = document.createElement("span");
      label.className = "task-hour-label";
      label.textContent = `${String(hour).padStart(2, "0")}:00`;
      marker.appendChild(label);
    }
    return marker;
  };
  for (const segment of col.layout.segments) {
    if (segment.kind === "hours") {
      for (let hour = segment.start / 60; hour < segment.end / 60; hour++) parts.push(hourLine(calY(col, hour * 60), hour));
      continue;
    }
    const gap = document.createElement("button");
    gap.type = "button";
    gap.className = "today-cal-gap";
    gap.dataset.start = String(segment.start);
    gap.dataset.end = String(segment.end);
    gap.style.top = `${segment.top}px`;
    gap.style.height = `${segment.height}px`;
    gap.innerHTML = `<span class="today-cal-gap-time"></span><span class="today-cal-gap-free"></span>`;
    // Earlier today: what's folded in here, and whether any of it is still open.
    const inside = blocks.filter((entry) => entry.start >= segment.start && entry.start < segment.end);
    const left = inside.filter((entry) => entry.task.status !== "done").length;
    const holds = inside.length ? `${inside.length} task${inside.length === 1 ? "" : "s"} · ${left ? `${left} not done` : "all done"}` : "free";
    gap.lastChild.textContent = holds;
    gap.firstChild.textContent = `${todayHHMM(segment.start)}–${todayHHMM(segment.end)}`;
    gap.title = "Show these hours";
    gap.setAttribute("aria-label", `${todayHHMM(segment.start)} to ${todayHHMM(segment.end)}: ${holds}. Show these hours`);
    gap.addEventListener("click", () => openCalendarGap(col, segment, true));
    parts.push(gap);
  }
  parts.push(hourLine(col.layout.height, null));
  for (const entry of blocks) if (CalendarSlotModel.minuteAt(col.layout, calY(col, entry.start)).segment.kind !== "gap") parts.push(calendarBlockCard(col, entry, now));
  if (now !== null) {
    const line = document.createElement("div");
    line.className = "task-now-line";
    line.setAttribute("aria-hidden", "true");
    line.style.top = `${calY(col, now)}px`;
    parts.push(line);
  }
  grid.prepend(...parts);
  if (glide) calendarSettle(grid, was);
  if (slot) placeTodaySlot();
  if (todayMenu.isConnected && todayMenu.dataset.where === col.where) placeTodayBlockMenu();
  if (focusedHandle) (grid.querySelector(`.task-resize-handle[data-task-id="${focusedHandle}"]`) || grid.querySelector(`[data-task-id="${focusedHandle}"] .task-row-copy`))?.focus({ preventScroll: true });
  else if (focusedId) grid.querySelector(`[data-task-id="${focusedId}"] .task-row-copy`)?.focus({ preventScroll: true });
  else if (focusedGap) (grid.querySelector(`.today-cal-gap[data-start="${focusedGap}"]`) || grid.querySelector(".task-row-copy"))?.focus({ preventScroll: true });
  const folded = col.layout.segments.some((s) => s.kind === "gap");
  col.more.textContent = todayWholeDay ? "Fold the day" : "Show the whole day";
  col.more.hidden = !todayWholeDay && !folded && col.expanded.size === 0;
  col.fold?.(blocks, now);
}

// After a redraw: a block that moved (arrow keys, a drop, a fold opening above it) glides from where
// it was by transform; a block that wasn't there fades in. Nothing waits for it, and a new redraw
// simply starts from the new place.
function calendarSettle(grid, was) {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const dur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--dur")) * 1000 || 180;
  const easing = getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim() || "ease-out";
  for (const card of grid.querySelectorAll(".task-time-block[data-task-id]")) {
    if (!was.has(card.dataset.taskId)) { card.classList.add("entering"); continue; }
    const dy = was.get(card.dataset.taskId) - card.getBoundingClientRect().top;
    if (!still && Math.abs(dy) > 0.5) card.animate([{ translate: `0 ${dy}px` }, { translate: "0 0" }], { duration: dur, easing });
  }
}

function renderTodayCalendar() {
  const day = todayDayKey();
  if (todayFoldDay !== day) { if (todayFoldDay) foldCalendars(); todayFoldDay = day; }
  const tasks = TaskCalendarModel.forDay(taskCalendarState, day);
  renderCalendarColumn(todayCol, tasks);

  // The inbox sits under the calendar: everything still waiting for a time (today's first,
  // then undated, then later days), and what you finished today without a time.
  // While the morning card is asking about leftovers, they aren't listed twice.
  const morningAsks = typeof rhythmMorningShowing === "function" && rhythmMorningShowing();
  const inbox = [...todayWaitingTasks().filter((task) => !(morningAsks && task.scheduledDate && task.scheduledDate < day)),
    ...tasks.filter((task) => task.status === "done" && !TaskCalendarModel.timeblock(task))];
  const list = $("#today-list");
  const focused = document.activeElement?.closest?.("#today-list [data-task-id]")?.dataset.taskId;
  // Grouped rather than tagged; the group names are the headings.
  const groupOf = (task) => task.scheduledDate === day ? "Any time today" : !task.scheduledDate ? "Inbox" : task.scheduledDate < day ? "Carried over" : "Later";
  const items = [];
  let lastGroup = null;
  for (const task of inbox) {
    const group = groupOf(task);
    if (group !== lastGroup) {
      const head = document.createElement("li");
      head.className = "today-inbox-group";
      head.setAttribute("role", "presentation");
      head.textContent = group;
      items.push(head);
    }
    lastGroup = group;
    const row = taskRow(task);
    if (group === "Any time today") useDayRowMeta(row, task);
    markTodayDraggable(row, task);
    items.push(row);
  }
  list.replaceChildren(...items);
  $("#today-anytime").hidden = inbox.length === 0;
  $("#today-empty").hidden = tasks.length > 0 || inbox.length > 0;
  if (focused) list.querySelector(`[data-task-id="${focused}"] button`)?.focus({ preventScroll: true });
}

// The week's day column. A new day starts folded again; a gesture in progress holds the redraw.
function renderWeekColumn(tasks) {
  if (weekCol.shownDay !== taskSelectedDay) { weekCol.expanded.clear(); weekCol.shownDay = taskSelectedDay; }
  if (todayCreate?.col === weekCol || todayResize?.col === weekCol) return;
  renderCalendarColumn(weekCol, tasks);
}

// A click on a fold that holds tasks shows those tasks; a free one, or a drag resting on it, opens
// every hour in it.
function openCalendarGap(col, segment, tasksOnly = false) {
  const inside = tasksOnly ? (col.blocks || []).filter((b) => b.start >= segment.start && b.start < segment.end) : [];
  for (const b of inside) col.expanded.add(Math.floor(b.start / 60));
  if (!inside.length) for (let hour = segment.start / 60; hour < segment.end / 60; hour++) col.expanded.add(hour);
  col.refresh();
}
const openTodayGap = (segment) => openCalendarGap(todayCol, segment);

function toggleCalendarWholeDay(col) {
  todayWholeDay = !todayWholeDay;
  if (!todayWholeDay) foldCalendars();
  col.refresh();
}
$("#today-cal-more").addEventListener("click", () => toggleCalendarWholeDay(todayCol));
weekCol.more = document.createElement("button");
weekCol.more.type = "button";
weekCol.more.id = "task-cal-more";
weekCol.more.className = "today-cal-more";
$("#task-timeline-scroll").after(weekCol.more);
weekCol.more.addEventListener("click", () => toggleCalendarWholeDay(weekCol));

// ── Hover ("+ 14:30" where a click would plan), click a time (30 minutes) or drag down empty
// time (any length): the same in both columns. ────────────────────────────────
function hideTodayHover() { for (const col of Object.values(calendarCols)) if (col.hover) col.hover.hidden = true; }
const calendarFree = (event) => !event.target.closest(".task-time-block, .today-cal-gap, .today-slot, .today-block-menu");
function attachCalendarColumn(col) {
  const grid = col.grid;
  const hover = col.hover = document.createElement("div");
  hover.className = "cal-hover";
  hover.setAttribute("aria-hidden", "true");
  hover.hidden = true;
  grid.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch" || event.buttons || todayDrag?.moved || todayCreate || todayResize || col.busy() || !calendarFree(event)) { hover.hidden = true; return; }
    const hit = CalendarSlotModel.minuteAt(col.layout, calGridY(col, event.clientY));
    if (hit.segment.kind !== "hours") { hover.hidden = true; return; }
    const minute = Math.min(1410, Math.floor(hit.minute / 30) * 30);
    // Beside a block (in the free strip) the hint is only the strip, so it doesn't sit under the block.
    const beside = (col.blocks || []).some((b) => minute < b.end && minute + 30 > b.start);
    hover.classList.toggle("in-strip", beside);
    hover.textContent = beside ? "+" : `+ ${taskSlotTime(minute)}`;
    hover.style.top = `${calY(col, minute) + 2}px`;
    hover.style.height = `${Math.max(18, calSpan(col, minute, minute + 30) - 4)}px`;
    if (!hover.isConnected) grid.appendChild(hover);
    hover.hidden = false;
  });
  grid.addEventListener("pointerleave", () => { hover.hidden = true; });
  grid.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.pointerType === "touch" || todayDrag || todayResize || todayCreate || col.busy() || !calendarFree(event)) return;
    const y0 = calGridY(col, event.clientY);
    const hit = CalendarSlotModel.minuteAt(col.layout, y0);
    if (hit.segment.kind !== "hours") return;
    event.preventDefault();
    closeTodayBlockMenu();
    const create = todayCreate = { col, y0, from: hit.minute, start: null, end: null, preview: null };
    const onMove = (move) => {
      if (todayCreate !== create) return;
      if (move.buttons === 0) { finish(false); return; } // the button went up where we didn't hear it
      const y = calGridY(col, move.clientY);
      if (!create.preview && Math.abs(y - create.y0) < 6) return;
      hover.hidden = true;
      const to = CalendarSlotModel.minuteAt(col.layout, y).minute;
      create.start = Math.floor(Math.min(create.from, to) / 15) * 15;
      create.end = Math.min(1440, Math.max(create.start + 15, Math.ceil(Math.max(create.from, to) / 15) * 15));
      if (!create.preview) {
        create.preview = document.createElement("div");
        create.preview.className = "task-drag-highlight today-cal-range";
        create.preview.setAttribute("aria-hidden", "true");
        create.preview.appendChild(document.createElement("span"));
        grid.appendChild(create.preview);
      }
      create.preview.style.top = `${calY(col, create.start) + 1}px`;
      create.preview.style.height = `${Math.max(14, calSpan(col, create.start, create.end) - 2)}px`;
      create.preview.firstChild.textContent = `${todayHHMM(create.start)}–${todayHHMM(create.end)} · ${taskMinutes(create.end - create.start)}`;
    };
    const finish = (save) => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onCancel);
      create.preview?.remove();
      if (todayCreate === create) todayCreate = null;
      if (!save) { col.redraw(); return; } // draw anything that changed meanwhile
      if (create.preview) openCalendarSlot(col, create.start, create.end - create.start, true);
      else openCalendarSlot(col, Math.min(1410, Math.floor(create.from / 30) * 30), 30);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (key) => { if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); finish(false); } };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onCancel);
  });
}
attachCalendarColumn(todayCol);
attachCalendarColumn(weekCol);

// Then a title box at that time, with the tasks still waiting for a time below it. Type a new
// one and press Enter (the chosen length unless the text says), or pick one.
const todayPicks = document.createElement("div");
todayPicks.className = "today-slot-picks";
todayPicks.setAttribute("role", "listbox");
todayPicks.setAttribute("aria-label", "Or pick a task waiting for a time");
todaySlotForm.appendChild(todayPicks);

// Waiting tasks: left over from earlier days (timed or not), today's "any time", the inbox,
// then later days.
function todayWaitingTasks() {
  const day = todayDayKey();
  const rank = (task) => task.scheduledDate && task.scheduledDate < day ? 0 : task.scheduledDate === day ? 1 : !task.scheduledDate ? 2 : 3;
  return TaskCalendarModel.openTasks(taskCalendarState)
    .filter((task) => !TaskCalendarModel.timeblock(task) || (task.scheduledDate && task.scheduledDate < day))
    .sort((a, b) => rank(a) - rank(b) || String(a.scheduledDate || "").localeCompare(String(b.scheduledDate || "")));
}
// In the week: tasks without a time, the chosen day's first, then the inbox, then other days.
function weekWaitingTasks() {
  const day = taskSelectedDay;
  const rank = (task) => task.scheduledDate === day ? 0 : !task.scheduledDate ? 1 : 2;
  return TaskCalendarModel.openTasks(taskCalendarState)
    .filter((task) => !TaskCalendarModel.timeblock(task))
    .sort((a, b) => rank(a) - rank(b) || String(a.scheduledDate || "").localeCompare(String(b.scheduledDate || "")));
}
// Only what isn't already obvious: the column's own day needs no label.
const todayWaitingLabel = (task, day = todayDayKey()) => task.scheduledDate === day ? "" : !task.scheduledDate ? "Inbox"
  : taskDayLabel(task.scheduledDate, { weekday: "short", month: "short", day: "numeric" });
const todayTaskLength = (task) => Math.min(task.estimateMinutes || 30, 1440);

function renderTodayPicks() {
  const col = slotCol();
  const query = todaySlotInput.value.trim().toLowerCase();
  let waiting = col.waiting().filter((task) => !query || task.title.toLowerCase().includes(query));
  const preferred = todaySlot.preferredId && waiting.find((task) => task.id === todaySlot.preferredId);
  if (preferred) waiting = [preferred, ...waiting.filter((task) => task !== preferred)];
  waiting = waiting.slice(0, 6);
  const at = taskSlotTime(todaySlot.minutes);
  todayPicks.replaceChildren(...waiting.map((task) => {
    const pick = document.createElement("button");
    pick.type = "button";
    pick.setAttribute("role", "option");
    pick.dataset.taskId = task.id;
    const name = document.createElement("strong");
    name.textContent = task.title;
    const where = document.createElement("small");
    where.textContent = [todayWaitingLabel(task, todaySlot.day), task.estimateMinutes ? taskMinutes(task.estimateMinutes) : ""].filter(Boolean).join(" · ");
    pick.append(name);
    if (where.textContent) pick.append(where);
    pick.title = `Plan ${task.title} at ${at}`;
    // Keep the cursor in the title box until the click lands.
    pick.addEventListener("pointerdown", (event) => event.preventDefault());
    pick.addEventListener("click", () => scheduleTaskAt(todaySlot.day, task.id, todaySlot.minutes, todaySlot.ranged ? todaySlot.duration : null));
    return pick;
  }));
  todayPicks.hidden = waiting.length === 0;
  const range = todaySlot.ranged ? `${at}–${todayHHMM(todaySlot.minutes + todaySlot.duration)}` : at;
  todaySlotInput.placeholder = waiting.length || query ? `New task at ${range}, or pick one…` : `New task at ${range}…`;
}

// Put an existing task on a day's calendar at a time (or move one that's already there).
// Moving or planning offers Undo.
async function scheduleTaskAt(day, taskId, minutes, length = null) {
  closeTodaySlot();
  return moveTaskTo(taskId, { kind: "time", day, minutes, ...(length ? { duration: length } : {}) });
}
const scheduleTodayTask = (taskId, minutes, length = null) => scheduleTaskAt(todayDayKey(), taskId, minutes, length);

function placeTodaySlot() {
  const col = slotCol();
  todaySlotForm.style.top = `${calY(col, todaySlot.minutes) + 2}px`;
  todaySlotForm.style.setProperty("--slot-span", `${Math.max(22, calSpan(col, todaySlot.minutes, todaySlot.minutes + todaySlot.duration) - 4)}px`);
  if (todaySlotForm.parentElement !== col.grid) col.grid.appendChild(todaySlotForm);
  renderTodayPicks();
}
// `preferredId` puts that waiting task first in the list and on the keyboard focus, so Enter
// plans it (the week's Schedule buttons and Ready to plan chips).
function openCalendarSlot(col, minutes, duration = 30, ranged = false, preferredId = null) {
  closeTodayBlockMenu();
  hideTodayHover();
  todaySlot = { where: col.where, day: col.day(), minutes, duration: Math.min(duration, 1440 - minutes), ranged, preferredId };
  todaySlotInput.value = "";
  // A time inside a folded stretch opens it first.
  if (CalendarSlotModel.minuteAt(col.layout, calY(col, minutes)).segment.kind === "gap") col.refresh();
  placeTodaySlot();
  ((preferredId && todayPicks.querySelector(`[data-task-id="${preferredId}"]`)) || todaySlotInput).focus({ preventScroll: true });
}
const openTodaySlot = (minutes, duration = 30, ranged = false) => openCalendarSlot(todayCol, minutes, duration, ranged);
function closeTodaySlot() {
  todaySlot = null;
  todaySlotForm.remove();
}
todaySlotInput.addEventListener("input", () => { if (todaySlot) renderTodayPicks(); });
todaySlotInput.addEventListener("compositionstart", () => { todaySlotComposing = true; });
todaySlotInput.addEventListener("compositionend", () => { todaySlotComposing = false; if (todaySlot) renderTodayPicks(); });
todaySlotForm.addEventListener("keydown", (event) => {
  // While an IME composes (Vietnamese Telex…), its keys are its own: Esc cancels only the
  // composition (the box and the title stay; nothing above closes either), Enter doesn't submit.
  if (event.isComposing || event.keyCode === 229 || todaySlotComposing) {
    if (event.key === "Enter") event.preventDefault();
    if (event.key === "Escape") event.stopPropagation();
    return;
  }
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeTodaySlot(); return; }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  // Arrows walk from the title box into the list and back.
  const items = [...todayPicks.children];
  if (!items.length) return;
  event.preventDefault();
  const at = items.indexOf(document.activeElement);
  const next = event.key === "ArrowDown" ? (at < 0 ? 0 : Math.min(items.length - 1, at + 1)) : at - 1;
  (next < 0 ? todaySlotInput : items[next]).focus({ preventScroll: true });
});
todaySlotForm.addEventListener("focusout", () => {
  setTimeout(() => { if (todaySlot && !todaySlotForm.contains(document.activeElement) && !todaySlotInput.value.trim()) closeTodaySlot(); }, 150);
});
todaySlotForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (todaySlotComposing || !todaySlot) return;
  const day = todaySlot.day;
  const fields = quickPlanFields(todaySlotInput.value, day, { day, minutes: todaySlot.minutes, duration: todaySlot.duration });
  if (!fields) return;
  try {
    await sendTaskMutation({ op: "add", fields });
    closeTodaySlot();
    if (fields.scheduledDate !== day) toast(`Planned: ${fields.title} · ${describeFields(fields)}`);
  } catch (error) { toast(error.message || "Couldn't add that task"); }
});

// ── A block's options: one click away, Esc closes (Today and the week) ────────
// `where` is "today" (Today's column) or "week" (the week's day column).
const blockMenuHost = () => (calendarCols[todayMenu.dataset.where] || todayCol).grid;
function closeTodayBlockMenu(restoreFocus = false) {
  const wasOpen = todayMenu.dataset.open === "1";
  delete todayMenu.dataset.open;
  if (!todayMenu.isConnected) return;
  const host = blockMenuHost();
  const id = todayMenu.dataset.taskId;
  todayMenu.remove();
  if (restoreFocus && wasOpen) host.querySelector(`[data-task-id="${id}"] .task-row-copy`)?.focus({ preventScroll: true });
}
function placeTodayBlockMenu() {
  const host = blockMenuHost();
  const card = host.querySelector(`.task-time-block[data-task-id="${todayMenu.dataset.taskId}"]`);
  if (!card) { closeTodayBlockMenu(); return; }
  if (!todayMenu.isConnected) host.appendChild(todayMenu);
  const below = card.offsetTop + card.offsetHeight + 4;
  const height = todayMenu.offsetHeight || 150;
  todayMenu.style.top = `${below + height > host.offsetHeight + 40 && card.offsetTop > height + 4 ? card.offsetTop - height - 4 : below}px`;
}
function openTodayBlockMenu(taskId, where = "today") {
  const task = taskCalendarState.tasks.find((item) => item.id === taskId);
  const block = task && TaskCalendarModel.timeblock(task);
  if (!block) return;
  if (todayMenu.isConnected && todayMenu.dataset.taskId === taskId && todayMenu.dataset.where === where) { closeTodayBlockMenu(true); return; }
  closeTodayBlockMenu();
  closeTodaySlot();
  hideTodayHover();
  todayMenu.dataset.taskId = taskId;
  todayMenu.dataset.where = where;
  todayMenu.dataset.open = "1";
  todayMenu.setAttribute("aria-label", `${task.title} options`);
  const head = document.createElement("div");
  head.className = "today-block-menu-head";
  const name = document.createElement("strong");
  name.textContent = task.title;
  const when = document.createElement("small");
  when.textContent = `${block.startTime}–${block.endTime} · ${[taskMinutes(block.durationMinutes), TaskPadModel.label(task.details), task.status === "done" ? "done" : ""].filter(Boolean).join(" · ")}`;
  head.append(name, when);
  const action = (icon, label, run, extra = "") => {
    const button = document.createElement("button");
    button.type = "button";
    if (extra) button.className = extra;
    button.innerHTML = `${iconSvg(icon, 15)}<span></span>`;
    button.lastChild.textContent = label;
    button.addEventListener("click", () => { closeTodayBlockMenu(); run(); });
    return button;
  };
  const actions = document.createElement("div");
  actions.className = "today-block-menu-actions";
  const working = focusRoundInProgress() && currentRoundTaskId() === task.id;
  if (task.status === "todo" && !working) actions.appendChild(action("timer", "Focus on this", () => focusOnTask(task.id)));
  actions.appendChild(action("check", task.status === "done" ? "Not done yet" : "Mark done", () => changeTask({ op: task.status === "done" ? "reopen" : "complete", id: task.id })));
  actions.appendChild(action("edit", "Edit details", () => {
    showTaskEditor(where === "week" ? "calendar" : "focus", task.id);
    taskEditor.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }));
  actions.appendChild(action("close", "Delete", () => removeTaskWithUndo(task), "danger"));
  todayMenu.replaceChildren(head, actions);
  blockMenuHost().appendChild(todayMenu);
  placeTodayBlockMenu();
  actions.firstChild.focus({ preventScroll: true });
  todayMenu.scrollIntoView({ block: "nearest" });
}
todayMenu.addEventListener("keydown", (event) => {
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeTodayBlockMenu(true); return; }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = [...todayMenu.querySelectorAll("button")];
  const at = items.indexOf(document.activeElement);
  event.preventDefault();
  items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
});
document.addEventListener("pointerdown", (event) => {
  if (!todayMenu.isConnected || todayMenu.contains(event.target)) return;
  if (event.target.closest?.(`.task-time-block[data-task-id="${todayMenu.dataset.taskId}"]`)) return;
  closeTodayBlockMenu();
}, true);

// ── Resize: drag a block's bottom edge (or arrows on it, 15 minutes a step) ───
// `duration` is the new length, or a function of the task when the write goes out (arrow keys).
async function commitTodayResize(col, task, block, duration) {
  try {
    const written = await writeTaskTime(task.id, (latest) => {
      const length = typeof duration === "function" ? duration(latest) : duration;
      return length === latest.durationMinutes ? null : { durationMinutes: length };
    });
    if (!written) { col.refresh(); return; }
    const start = taskClockMinutes(written.after.startTime);
    toast(`${task.title} · ${written.after.startTime}–${todayHHMM(start + written.after.durationMinutes)}`,
      [{ label: "Undo", run: () => undoTaskChange(task.id, written.before, written.after) }], 6000);
  } catch (error) { toast(error.message || "Couldn't change its length"); col.refresh(); }
}
function todayResizeHandle(col, task, block, start, card) {
  const handle = document.createElement("div");
  handle.className = "task-resize-handle";
  handle.dataset.taskId = task.id;
  handle.setAttribute("role", "slider");
  handle.setAttribute("tabindex", "0");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-label", `Length of ${task.title}`);
  handle.setAttribute("aria-valuemin", "15");
  handle.setAttribute("aria-valuemax", String(1440 - start));
  handle.setAttribute("aria-valuenow", String(block.durationMinutes));
  handle.setAttribute("aria-valuetext", taskMinutes(block.durationMinutes));
  handle.title = "Drag to change the length";
  // The block on screen now (opening a folded stretch mid-resize redraws the column).
  const liveCard = () => col.grid.querySelector(`.task-time-block[data-task-id="${task.id}"]`) || card;
  const preview = (duration) => {
    const card = liveCard();
    card.style.height = `${Math.max(22, calSpan(col, start, start + duration) - 4)}px`;
    const small = card.querySelector(".task-row-copy small");
    if (small) small.textContent = `${block.startTime}–${todayHHMM(start + duration)} · ${taskMinutes(duration)}`;
    handle.setAttribute("aria-valuenow", String(duration));
    handle.setAttribute("aria-valuetext", taskMinutes(duration));
  };
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.pointerType === "touch" || todayResize || todayDrag || col.busy()) return;
    event.preventDefault();
    event.stopPropagation();
    closeTodayBlockMenu();
    hideTodayHover();
    const resize = todayResize = { col, taskId: task.id, duration: block.durationMinutes, moved: false, y0: event.clientY, y: event.clientY, gap: null, gapTimer: 0 };
    card.classList.add("resizing");
    document.body.classList.add("cal-resizing");
    const track = (clientY) => {
      const minute = CalendarSlotModel.minuteAt(col.layout, calGridY(col, clientY)).minute;
      resize.duration = Math.max(15, Math.min(1440 - start, Math.round((minute - start) / 15) * 15));
      preview(resize.duration);
    };
    const onMove = (move) => {
      if (move.buttons === 0) { finish(false); return; } // the button went up where we didn't hear it
      resize.y = move.clientY;
      if (!resize.moved && Math.abs(move.clientY - resize.y0) < 4) return;
      resize.moved = true;
      track(move.clientY);
      // Rest on a folded stretch and it opens, as it does for a move, so the length can be exact.
      const gap = document.elementFromPoint(move.clientX, move.clientY)?.closest(".today-cal-gap");
      if (gap === resize.gap) return;
      clearTimeout(resize.gapTimer);
      resize.gap = gap;
      if (gap) resize.gapTimer = setTimeout(() => {
        if (todayResize !== resize || resize.gap !== gap) return;
        // The redraw is held back during a resize, so open the stretch and draw just the column.
        for (let hour = Number(gap.dataset.start) / 60; hour < Number(gap.dataset.end) / 60; hour++) col.expanded.add(hour);
        todayResize = null;
        col.refresh();
        todayResize = resize;
        resize.gap = null;
        liveCard().classList.add("resizing");
        track(resize.y);
      }, 450);
    };
    const finish = (save) => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onCancel);
      clearTimeout(resize.gapTimer);
      todayResize = null;
      liveCard().classList.remove("resizing");
      document.body.classList.remove("cal-resizing");
      if (save && resize.moved && resize.duration !== block.durationMinutes) commitTodayResize(col, task, block, resize.duration);
      else { preview(block.durationMinutes); col.redraw(); }
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (key) => { if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); finish(false); } };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onCancel);
  });
  handle.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); });
  handle.addEventListener("keydown", (event) => {
    const sign = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (!sign) return;
    event.preventDefault();
    event.stopPropagation();
    const duration = Math.max(15, Math.min(1440 - start, block.durationMinutes + sign * 15));
    if (duration === block.durationMinutes) return;
    preview(duration);
    commitTodayResize(col, task, block, (latest) => Math.max(15, Math.min(1440 - taskClockMinutes(latest.startTime), latest.durationMinutes + sign * 15)));
  });
  return handle;
}

// ── Drag onto a calendar (Today and the week: one drag) ──────────────────────
// Drag any open task (a block from anywhere on it, a listed task, a Ready to plan chip) onto a time
// in either column, on top of whatever is there, or onto one of the week's day chips. Nothing under
// the pointer refuses a drop. The page scrolls when you hold near its edge; holding over a folded
// stretch opens it. The drag follows the pointer exactly; Esc, blur or a lost button cancel it.
const todayScroller = () => focusView.querySelector(".focus-scroll");
const dragDay = (day) => taskDayLabel(day, { weekday: "short", month: "short", day: "numeric" });

function beginCalendarDrag(event, task, source, card = null) {
  if (event.button !== 0 || event.pointerType === "touch" || todayDrag || todayResize || todayCreate || !task || task.status !== "todo") return;
  const block = TaskCalendarModel.timeblock(task);
  const drag = todayDrag = { taskId: task.id, title: task.title, source,
    duration: block ? block.durationMinutes : todayTaskLength(task),
    // A block keeps where you grabbed it; a list task hangs from its top edge.
    grabOffset: card ? event.clientY - card.getBoundingClientRect().top : 8,
    startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY,
    moved: false, armed: false, target: null, chip: null, ghost: null, preview: null, frame: 0, gap: null, gapTimer: 0 };
  drag.onMove = (move) => {
    if (todayDrag !== drag) return;
    if (move.buttons === 0) { endTodayDrag(false); return; } // the button went up where we didn't hear it
    updateTodayDrag(move.clientX, move.clientY);
    if (drag.moved && !drag.frame) drag.frame = requestAnimationFrame(todayDragScroll);
  };
  drag.onUp = (up) => { if (todayDrag === drag && drag.moved) updateTodayDrag(up.clientX, up.clientY); endTodayDrag(true); };
  drag.onCancel = () => endTodayDrag(false);
  drag.onKey = (key) => { if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); endTodayDrag(false); } };
  window.addEventListener("pointermove", drag.onMove, true);
  window.addEventListener("pointerup", drag.onUp, true);
  window.addEventListener("pointercancel", drag.onCancel, true);
  window.addEventListener("keydown", drag.onKey, true);
  window.addEventListener("blur", drag.onCancel);
}

function updateTodayDrag(clientX, clientY) {
  const drag = todayDrag;
  drag.x = clientX; drag.y = clientY;
  if (!drag.moved) {
    if (Math.hypot(clientX - drag.startX, clientY - drag.startY) < 6) return;
    drag.moved = true;
    closeTodaySlot();
    closeTodayBlockMenu();
    hideTodayHover();
    drag.source.classList.add("dragging");
    for (const card of document.querySelectorAll(`.task-time-block[data-task-id="${drag.taskId}"]`)) card.classList.add("dragging");
    drag.ghost = document.createElement("div");
    drag.ghost.className = "task-plan-ghost";
    document.body.appendChild(drag.ghost);
    document.body.classList.add("today-dragging");
  }
  drag.ghost.style.left = `${clientX + 13}px`;
  drag.ghost.style.top = `${clientY + 13}px`;
  const hit = document.elementFromPoint(clientX, clientY);
  const chip = calendarView.hidden ? null : hit?.closest(".task-week-day[data-date]");
  const col = chip ? null : Object.values(calendarCols).find((c) => c.shown() && hit && c.zone.contains(hit));
  // Hold over a folded stretch and it opens, so the drop can be exact.
  const gap = col ? hit.closest(".today-cal-gap") : null;
  if (gap !== drag.gap) {
    clearTimeout(drag.gapTimer);
    drag.gap = gap;
    if (gap) drag.gapTimer = setTimeout(() => {
      if (todayDrag !== drag || drag.gap !== gap) return;
      openCalendarGap(col, { start: Number(gap.dataset.start), end: Number(gap.dataset.end) });
      drag.gap = null;
      updateTodayDrag(drag.x, drag.y);
    }, 450);
  }
  if (drag.chip !== chip) { drag.chip?.classList.remove("task-drop-day"); chip?.classList.add("task-drop-day"); drag.chip = chip; }
  for (const c of Object.values(calendarCols)) c.zone.classList.toggle("drop-target", c === col);
  if (!col) drag.preview?.remove();
  if (chip) {
    drag.target = { kind: "day", day: chip.dataset.date };
    drag.ghost.textContent = `${drag.title} · ${dragDay(chip.dataset.date)}`;
    return;
  }
  if (!col) {
    drag.target = null;
    drag.ghost.textContent = `${drag.title} · ${calendarView.hidden ? "Drop on a time" : "Drop on a day or time"}`;
    return;
  }
  const minute = CalendarSlotModel.dropMinute(col.layout, calGridY(col, clientY) - drag.grabOffset, drag.duration);
  drag.target = { kind: "time", col, day: col.day(), minutes: minute };
  if (!drag.preview) {
    drag.preview = document.createElement("div");
    drag.preview.className = "task-drop-preview";
  }
  if (drag.preview.parentElement !== col.grid) col.grid.appendChild(drag.preview);
  const range = `${taskSlotTime(minute)}–${todayHHMM(minute + drag.duration)}`;
  drag.preview.style.top = `${calY(col, minute) + 2}px`;
  drag.preview.style.height = `${Math.max(20, calSpan(col, minute, minute + drag.duration) - 4)}px`;
  drag.preview.textContent = `${range} · ${drag.title}`;
  drag.ghost.textContent = `${drag.title} · ${range}`;
}
function todayDragScroll() {
  const drag = todayDrag;
  if (!drag) return;
  drag.frame = 0;
  if (!drag.moved) return;
  const col = calendarView.hidden ? todayCol : weekCol;
  const scroller = col.scroller();
  const box = scroller.getBoundingClientRect();
  const top = box.top + col.coveredTop();
  // Not while resting on a day chip (the week's strip is pinned at the top).
  const edge = drag.chip ? 0 : drag.y < top + 48 ? -14 : drag.y > box.bottom - 48 ? 14 : 0;
  // A drag that starts near an edge doesn't scroll until the pointer has left the edge once.
  if (!edge) drag.armed = true;
  const velocity = drag.armed ? edge : 0;
  if (velocity) {
    const before = scroller.scrollTop;
    scroller.scrollTop += velocity;
    if (scroller.scrollTop !== before) updateTodayDrag(drag.x, drag.y);
  }
  drag.frame = requestAnimationFrame(todayDragScroll);
}
function endTodayDrag(save) {
  const drag = todayDrag;
  if (!drag) return;
  todayDrag = null;
  if (drag.frame) cancelAnimationFrame(drag.frame);
  clearTimeout(drag.gapTimer);
  window.removeEventListener("pointermove", drag.onMove, true);
  window.removeEventListener("pointerup", drag.onUp, true);
  window.removeEventListener("pointercancel", drag.onCancel, true);
  window.removeEventListener("keydown", drag.onKey, true);
  window.removeEventListener("blur", drag.onCancel);
  const target = save && drag.moved ? drag.target : null;
  // A block dropped on a time in its own column waits there while it's saved (going back to its old
  // place for the round trip made it flicker).
  const card = target?.kind === "time" && target.col.grid.querySelector(`.task-time-block[data-task-id="${drag.taskId}"]`);
  if (card) card.style.top = `${calY(target.col, target.minutes) + 2}px`;
  drag.source.classList.remove("dragging");
  for (const el of document.querySelectorAll(`.task-time-block[data-task-id="${drag.taskId}"]`)) el.classList.remove("dragging");
  drag.ghost?.remove();
  drag.preview?.remove();
  drag.chip?.classList.remove("task-drop-day");
  for (const c of Object.values(calendarCols)) c.zone.classList.remove("drop-target");
  document.body.classList.remove("today-dragging");
  if (!drag.moved) return;
  // The click that ends a drag shouldn't also open the block's options.
  const stop = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, true), 300);
  // Draw anything held back during the drag; a drop that saves draws itself.
  const redraw = () => { if (!focusView.hidden) renderToday(true); if (!calendarView.hidden) renderTaskCalendar(); };
  if (!target) { redraw(); return; }
  const inWeek = !calendarView.hidden;
  moveTaskTo(drag.taskId, { kind: target.kind, day: target.day, minutes: target.minutes }).then((moved) => {
    if (!moved) redraw();
    else if (inWeek) followTaskInWeek(drag.taskId, target.day);
  });
}
// A drag starts from anywhere on a block's body (its checkbox ticks and its bottom edge resizes),
// from a listed task (Today's inbox, the week's "No set time" and Unscheduled lists) or a Ready to
// plan chip. One listener for both calendars.
document.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || event.pointerType === "touch" || todayDrag || todayResize || todayCreate) return;
  const target = event.target;
  const card = target.closest?.("#today-cal-grid .task-time-block, #task-timeline .task-time-block");
  const item = card ? null : target.closest?.("#today-list .task-row-copy, #task-day-untimed .task-row-copy.planner-draggable, #task-unscheduled-list .task-row-copy.planner-draggable, .task-ready-chip[data-task-id]");
  if (card ? target.closest(".task-check, .task-resize-handle") : !item) return;
  const id = card ? card.dataset.taskId : item.closest("[data-task-id]")?.dataset.taskId;
  const task = taskCalendarState.tasks.find((entry) => entry.id === id);
  beginCalendarDrag(event, task, card || item.closest(".task-row") || item, card);
});

function renderTodaySummary() {
  const tasks = TaskCalendarModel.forDay(taskCalendarState, todayDayKey());
  const open = tasks.filter((task) => task.status === "todo");
  const planned = open.reduce((sum, task) => sum + (TaskCalendarModel.timeblock(task) ? Number(task.durationMinutes) || 0 : 0), 0);
  const focused = FocusModel.daily(focusState, Date.now(), 1)[0].ms;
  const parts = [];
  if (open.length) parts.push(`${open.length} to do`);
  if (planned) parts.push(`${taskMinutes(planned)} planned`);
  if (focused) parts.push(`${formatFocusTotal(focused)} focused`);
  const done = tasks.length - open.length;
  if (done) parts.push(`${done} done`);
  $("#today-summary").textContent = parts.join(" · ");
  // "Tuesday, Nov 10" fits beside Day | Week in a narrow panel; the full date is in the tooltip.
  $("#today-date").textContent = new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  $("#today-date").title = todayLongDate();
}

// The inbox under the calendar: tasks that aren't on today's schedule.
function markTodayDraggable(row, task) {
  if (task.status !== "todo") return;
  const copy = row.querySelector(".task-row-copy");
  copy?.classList.add("today-draggable");
  if (copy) copy.title = TaskCalendarModel.timeblock(task) ? copy.title : "Drag onto the calendar to plan it";
}
// Other parts of Today (the morning and evening cards in panel/rhythm.js) draw with it.
const todayRenderers = [];
// Focus re-renders every second while a round runs; Today redraws only when something it
// shows has changed (tasks, the minute, the round), so hover, drag and typing aren't disturbed.
let todaySignature = "";
function renderToday(force = false) {
  if (focusView.hidden) return;
  const active = renderTodayTimer();
  const signature = [todayNowMinute(), todayDayKey(), active, currentRoundTaskId(), focusState.phase,
    FocusModel.daily(focusState, Date.now(), 1)[0].rounds,
    taskCalendarState.tasks.map((task) => `${task.id}:${task.updatedAt}:${task.status}`).join(",")].join("|");
  if (!force && signature === todaySignature) return;
  if (todayDrag?.moved || todayResize || todayCreate) return; // redraw once the pointer lets go
  todaySignature = signature;
  renderTodaySummary();
  renderTodayNow();
  renderTodayCalendar();
  for (const render of todayRenderers) render();
}

// ── Wiring into the existing Focus and calendar code ─────────────────────────
const openFocusBase = openFocus;
openFocus = async function () {
  if (focusView.hidden && calendarView.hidden) foldCalendars();
  closeTodayBlockMenu();
  if (todaySlot?.where === "week") closeTodaySlot();
  await openFocusBase();
  if (focusView.hidden) return;
  title.textContent = "Today";
  domainEl.textContent = "";
  renderToday(true);
};
const closeFocusBase = closeFocus;
closeFocus = function () {
  closeTodayBlockMenu();
  closeTodaySlot();
  endTodayDrag(false);
  return closeFocusBase();
};
const renderFocusTasksBase = renderFocusTasks;
renderFocusTasks = function () { renderFocusTasksBase(); renderToday(true); renderFocusPulse(); };
const renderFocusBase = renderFocus;
renderFocus = function (...args) { const result = renderFocusBase(...args); renderToday(); return result; };

// One rail spot: the Focus button is "Today"; the calendar's own button stays out of the rail
// (Week opens it; ⌘K still finds it). The Today button stays lit while the week is open.
focusBtn.title = "Today";
focusBtn.setAttribute("aria-label", "Today: focus timer and schedule");
focusBtn.dataset.tooltip = "Today";
const renderTowerBase = renderTower;
renderTower = function (...args) {
  renderTowerBase(...args);
  const item = calendarBtn.closest(".tower-item") || calendarBtn;
  item.hidden = true;
  focusBtn.classList.toggle("active", !focusView.hidden || !calendarView.hidden);
  focusBtn.dataset.tooltip = "Today";
};

// ── The Focus strip (while a round runs) and the topbar's Focus button (idle) name the task ─
// Running: "Focus · Write newsletter 12:34". Idle: what's on now, or next with its time.
const renderFocusPulseBase = renderFocusPulse;
renderFocusPulse = function (now = Date.now()) {
  renderFocusPulseBase(now);
  const status = $("#focus-pulse-status");
  const taskId = currentRoundTaskId();
  const task = taskId && taskCalendarState.tasks.find((item) => item.id === taskId);
  const inBreak = focusState.phase === "break" && !!focusState.break;
  let text = status.textContent;
  if (task && !inBreak) text = `${text} · ${task.title}`;
  else if (!focusRoundInProgress() && !inBreak) {
    const { current, next } = currentAndNext();
    if (current) text = `Now · ${current.task.title}`;
    else if (next) text = `Next ${next.block.startTime} · ${next.task.title}`;
  }
  status.textContent = text;
  focusPulse.title = text;
  topbarFocus.title = text === "Start focus" ? "Open Today to start focusing" : `${text}\nOpen Today to start focusing`;
};

// Keep "now" honest as the clock moves on.
setInterval(() => {
  renderFocusPulse();
  if (todayDrag?.moved || todayResize || todayCreate) return;
  if (!focusView.hidden) { renderTodayNow(); renderTodayCalendar(); }
  if (!calendarView.hidden && !todayDrag && weekCol.now() !== null) weekCol.refresh();
}, 60000);

// One way to add a task: type it. The old multi-field "Add task" / "Plan a task" buttons are
// retired; the full editor stays for changing an existing task.
$("#focus-task-add").hidden = true;
$("#calendar-task-add").hidden = true;

// ── The week: the same Day | Week switch, a heading row, and the same block states ─────────
{
  const dock = $("#task-week-dock");
  const head = document.createElement("div");
  head.className = "task-week-head";
  const label = $("#task-week-label");
  const thisWeek = $("#task-week-today");
  thisWeek.textContent = "This week";
  thisWeek.title = "Jump to this week";
  const titleBox = document.createElement("div");
  titleBox.className = "task-week-title";
  titleBox.append(label, thisWeek);
  head.append(titleBox, calendarSwitch("week"));
  dock.prepend(head);
  // ← day chips → in one row.
  const nav = dock.querySelector(".task-week-nav");
  const strip = document.createElement("div");
  strip.className = "task-week-strip";
  const prev = $("#task-week-prev"), next = $("#task-week-next");
  setIcon(prev, "chevronLeft", 18);
  setIcon(next, "chevronRight", 18);
  strip.append(prev, $("#task-week-grid"), next);
  nav.replaceWith(strip);
  // The Hours | List toggle reads differently from Day | Week.
  for (const button of document.querySelectorAll(".task-view-toggle button")) button.textContent = button.dataset.view === "agenda" ? "List" : "Hours";
}
const openCalendarBase = openCalendar;
openCalendar = async function (...args) {
  if (calendarView.hidden && focusView.hidden) foldCalendars();
  closeTodayBlockMenu();
  const result = await openCalendarBase(...args);
  if (!calendarView.hidden) title.textContent = "Week";
  return result;
};
// "This week" shows only when the strip is on another week.
const renderTaskCalendarWeekBase = renderTaskCalendar;
renderTaskCalendar = function (...args) {
  const result = renderTaskCalendarWeekBase(...args);
  const today = todayDayKey();
  $("#task-week-today").hidden = TaskCalendarModel.week(taskCalendarState, taskSelectedDay).some((day) => day.date === today);
  return result;
};
