// Reading plan in the sidebar: a book on My books gets a small calendar button (Reading plan) that
// opens the popover (reading-plan-ui.js); Today shows one quiet row per plan in #today-plan:
// "12 of 24 min today", a thin bar, "finish by Dec 3", and "Add to calendar", which puts a block
// "Read · <title>" at the next free time today (once a day: the task id is kept in the plan).
// Tap a row to open the Reader at your place. Hidden with no plans. Today's target is fixed the
// first time it's worked out each day (ReadingPlanModel.fixToday) and saved, so reading doesn't
// shrink it. Loaded after panel/today.js and panel/listen.js; panel files share one global scope.

const RPM = ReadingPlanModel;

// ── My books: the plan button on each tile (drawn by panel/listen.js; this only adds to them) ──
let readingPlansNow = { plans: {} };
function decorateReadingPlanTiles() {
  for (const li of document.querySelectorAll("#listen-shelf-list .listen-book[data-id]")) {
    const id = li.dataset.id;
    const tools = li.querySelector(".listen-book-tools");
    if (!tools) continue;
    const has = !!readingPlansNow.plans[id];
    let b = tools.querySelector(".listen-book-plan");
    if (!b) {
      b = document.createElement("button");
      b.type = "button";
      b.className = "listen-book-plan";
      b.innerHTML = iconSvg("calendar", 12);
      b.addEventListener("click", (event) => { event.stopPropagation(); ReadingPlanUI.open(id, b, { onChange: readingPlanChanged }); });
      tools.append(b);
    }
    const title = li.querySelector(".listen-book-title")?.textContent || "this book";
    const label = has ? `Reading plan for ${title}: finish by ${RPM.dueLabel(readingPlansNow.plans[id].due, todayDayKey())}` : `Reading plan for ${title}`;
    if (b.getAttribute("aria-label") !== label) { b.title = has ? `Reading plan · finish by ${RPM.dueLabel(readingPlansNow.plans[id].due, todayDayKey())}` : "Reading plan…"; b.setAttribute("aria-label", label); }
    li.classList.toggle("has-plan", has);
  }
}
new MutationObserver(() => decorateReadingPlanTiles()).observe($("#listen-shelf-list"), { childList: true });
function readingPlanChanged(state) {
  if (state) readingPlansNow = state;
  decorateReadingPlanTiles();
  renderTodayPlan();
}

// ── Today ──
// One card for the daily habits (#today-habits): the reading plans' rows (#today-plan), then the
// writing goal's row (#today-write, panel/writing-goal.js). The card shows while either has a row.
const todayHabits = document.createElement("section");
todayHabits.id = "today-habits";
todayHabits.className = "today-card today-habits";
todayHabits.hidden = true;
todayHabits.setAttribute("aria-label", "Habits");
$("#today-anytime").after(todayHabits);
new MutationObserver(() => {
  const empty = [...todayHabits.children].every((part) => part.hidden);
  if (todayHabits.hidden !== empty) todayHabits.hidden = empty;
}).observe(todayHabits, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
const todayPlan = document.createElement("div");
todayPlan.id = "today-plan";
todayPlan.className = "today-plan";
todayPlan.hidden = true;
todayPlan.setAttribute("role", "group");
todayPlan.setAttribute("aria-label", "Reading plan");
todayHabits.append(todayPlan);
let todayPlanKey = "", todayPlanRun = 0;

// The rows, and what changes with the day (today's fixed target, a finished book, a plan whose book
// is gone) saved first, in one write.
async function renderTodayPlan() {
  if (focusView.hidden) return;
  const run = ++todayPlanRun;
  const day = todayDayKey();
  const d = await ReadingPlanUI.data();
  if (run !== todayPlanRun) return;
  readingPlansNow = d.plans;
  const binned = new Set(d.removed.map((r) => r.id));
  let dirty = false;
  const next = RPM.normalize(d.plans);
  const rows = [];
  for (const plan of Object.values(d.plans.plans).sort((a, b) => a.setAt - b.setAt)) {
    const item = d.queue.find((q) => q.id === plan.itemId && q.source === "file");
    if (!item) {
      if (!binned.has(plan.itemId)) { delete next.plans[plan.itemId]; dirty = true; } // the book is gone for good
      continue; // in Recently removed: the plan waits for a Restore
    }
    if (item.archivedAt) continue; // archived: the plan is paused (kept as it is) until Unarchive
    const f = ReadingPlanUI.facts(d, item, day);
    let p = plan;
    if (f.finished || !(f.leftNow > 0)) {
      if (p.finishedOn && p.finishedOn < day) { delete next.plans[p.itemId]; dirty = true; continue; } // said once, the day it finished
      if (!p.finishedOn) { p = { ...p, finishedOn: day }; next.plans[p.itemId] = p; dirty = true; }
    } else {
      const fixed = RPM.fixToday(p, f);
      if (fixed.changed) { p = fixed.plan; next.plans[p.itemId] = p; dirty = true; }
    }
    rows.push({ item, plan: p, view: RPM.view(p, f) });
  }
  if (dirty) {
    // Saved under the lock against what's stored then (another page may have just written).
    readingPlansNow = await ReadingPlanUI.mutate((s) => {
      for (const id of Object.keys(s.plans)) if (!next.plans[id] && d.plans.plans[id]) delete s.plans[id];
      for (const [id, p] of Object.entries(next.plans)) {
        const cur = s.plans[id];
        if (!cur || cur.setAt !== p.setAt) continue; // changed meanwhile: its own render will see it
        s.plans[id] = { ...p, today: p.today && cur.today && cur.today.day === p.today.day && cur.today.taskId ? { ...p.today, taskId: cur.today.taskId } : p.today };
      }
      return s;
    }).catch(() => readingPlansNow);
    if (run !== todayPlanRun) return;
    decorateReadingPlanTiles();
  }
  drawTodayPlan(rows, day);
}

// The block a plan put on today's calendar, if it's still there.
function readingPlanTask(view, day) {
  const task = view.taskId && taskCalendarState.tasks.find((t) => t.id === view.taskId);
  return task && task.scheduledDate === day && TaskCalendarModel.timeblock(task) ? task : null;
}

function drawTodayPlan(rows, day) {
  const sig = JSON.stringify(rows.map(({ item, view }) => {
    const task = readingPlanTask(view, day);
    return [item.id, item.title, view.kind, view.line, view.dueLine, view.fraction, task ? task.startTime : null];
  }));
  todayPlan.hidden = !rows.length;
  if (sig === todayPlanKey && todayPlan.childElementCount) return; // unchanged: keep hover and focus
  todayPlanKey = sig;
  const list = document.createElement("ul");
  list.className = "today-plan-list";
  for (const { item, view } of rows) list.append(todayPlanRow(item, view, day));
  todayPlan.replaceChildren(list);
}

function todayPlanRow(item, view, day) {
  const li = document.createElement("li");
  li.className = `today-plan-row is-${view.kind}`;
  li.dataset.id = item.id;
  const open = document.createElement("button");
  open.type = "button";
  open.className = "today-plan-open";
  const name = document.createElement("span");
  name.className = "today-plan-title";
  name.textContent = item.title;
  const line = document.createElement("span");
  line.className = "today-plan-line";
  // "12 of 24 min today" and "finish by Dec 3" share a line, and wrap apart in a narrow panel.
  const count = document.createElement("span");
  count.textContent = view.line;
  line.append(count);
  if (view.kind === "active" || view.kind === "done") { const due = document.createElement("span"); due.className = "today-plan-due"; due.textContent = view.dueLine; line.append(due); }
  open.append(name, line);
  if (view.kind === "active" || view.kind === "done") {
    const bar = document.createElement("span");
    bar.className = "today-plan-bar";
    const fill = document.createElement("i");
    fill.style.transform = `scaleX(${view.fraction.toFixed(3)})`;
    bar.append(fill);
    open.append(bar);
  }
  if (view.kind === "past") {
    open.title = "Pick a new finish date";
    open.setAttribute("aria-label", `${item.title}: past your date. Pick a new one`);
    open.addEventListener("click", () => ReadingPlanUI.open(item.id, open, { onChange: readingPlanChanged }));
  } else {
    open.title = "Open in Reader";
    open.setAttribute("aria-label", `${item.title}: ${[...line.children].map((x) => x.textContent).join(", ")}. Open in Reader`);
    open.addEventListener("click", () => listenSend({ type: "listenQueue", op: "open", id: item.id }));
  }
  li.append(open);
  if (view.kind === "finished") {
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "today-card-quiet today-plan-cal";
    clear.textContent = "Clear";
    clear.setAttribute("aria-label", `Clear the finished plan for ${item.title}`);
    clear.addEventListener("click", async () => readingPlanChanged(await ReadingPlanUI.mutate((s) => RPM.removePlan(s, item.id))));
    li.append(clear);
    return li;
  }
  const task = readingPlanTask(view, day);
  if (task) {
    // A short chip: the calendar icon and "5:15 pm"; the whole sentence is its tooltip.
    const at = document.createElement("button");
    at.type = "button";
    at.className = "today-card-quiet today-plan-cal on";
    at.innerHTML = iconSvg("calendar", 12);
    at.append(RPM.clockOf(task.startTime));
    at.title = `On your calendar at ${RPM.clockOf(task.startTime)}`;
    at.setAttribute("aria-label", `On your calendar at ${RPM.clockOf(task.startTime)}. Show it`);
    at.addEventListener("click", () => showReadingBlock(task.id));
    li.append(at);
  } else if (view.kind === "active") {
    const add = document.createElement("button");
    add.type = "button";
    add.className = "today-card-quiet today-plan-cal";
    add.textContent = "Add to calendar";
    add.setAttribute("aria-label", `Add a reading block for ${item.title} to today's calendar`);
    add.addEventListener("click", () => addReadingBlock(item.id, add));
    li.append(add);
  }
  return li;
}

// One block a day per plan: under the plan lock, the stored plan and the stored tasks are read again,
// so a double click or a second window never adds two.
async function addReadingBlock(itemId, btn) {
  if (btn.disabled) return;
  btn.disabled = true;
  let message = "";
  try {
    await ReadingPlanUI.mutate(async (s) => {
      const plan = s.plans[itemId];
      const day = todayDayKey();
      if (!plan || !plan.today || plan.today.day !== day) return null;
      const stored = (await chrome.storage.local.get(TaskCalendarModel.STORAGE_KEY).catch(() => ({})))[TaskCalendarModel.STORAGE_KEY];
      const tasks = TaskCalendarModel.normalize(stored).tasks;
      if (plan.today.taskId && tasks.some((t) => t.id === plan.today.taskId && t.scheduledDate === day && TaskCalendarModel.timeblock(t))) return null;
      const d = await ReadingPlanUI.data();
      const item = d.queue.find((q) => q.id === itemId);
      if (!item) return null;
      const view = RPM.view(plan, ReadingPlanUI.facts(d, item, day));
      if (view.kind !== "active") return null;
      // What's still to read today, rounded up to 5 minutes (the whole target before you start).
      const length = RPM.blockMinutes(view.target - view.doneMin);
      const busy = todayDayBlocks(tasks.filter((t) => t.scheduledDate === day)).map((b) => ({ start: b.start, end: b.end }));
      const start = RPM.nextFree(busy, todayNowMinute() + 1, length);
      if (start === null) { message = "No free time left on today's calendar"; return null; }
      const id = `read-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      await sendTaskMutation({ op: "add", fields: RPM.blockFields(item.title, day, start, length, id) });
      message = `On your calendar at ${RPM.clockLabel(start)}`;
      return RPM.withPlan(s, { ...plan, today: { ...plan.today, taskId: id } });
    });
  } catch (error) { message = error.message || "Couldn't add it to the calendar"; }
  btn.disabled = false;
  if (message) toast(message);
  todayPlanKey = "";
  renderTodayPlan();
}

// The "4:30 pm" chip (on your calendar): bring that block into view and open its options.
function showReadingBlock(taskId) {
  const card = $(`#today-cal-grid .task-time-block[data-task-id="${CSS.escape(taskId)}"]`);
  if (card) card.scrollIntoView({ block: "center", behavior: "auto" });
  openTodayBlockMenu(taskId, "today");
}

todayRenderers.push(() => { renderTodayPlan(); });
// Reading, listening, moving through a book, or a plan set in the Reader: the rows follow (Listen
// rewrites its queue every sentence, so this waits a moment).
let todayPlanTimer = null;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !ReadingPlanUI.KEYS.some((k) => changes[k])) return;
  if (changes[RPM.KEY]) { readingPlansNow = RPM.normalize(changes[RPM.KEY].newValue); decorateReadingPlanTiles(); }
  clearTimeout(todayPlanTimer);
  todayPlanTimer = setTimeout(renderTodayPlan, changes[RPM.KEY] ? 0 : 800);
});
ReadingPlanUI.data().then((d) => { readingPlansNow = d.plans; decorateReadingPlanTiles(); });
