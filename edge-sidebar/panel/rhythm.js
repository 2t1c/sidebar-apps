// The daily rhythm on Today. Morning: what's left from earlier days, one tap each to bring it
// to today or the inbox, and how many tasks last night's plan set up. Evening: "Wrap up the day"
// opens a reflection note in the Journal notebook with what you finished (and your focus time)
// filled in, a place to write, and a Tomorrow list; every checkbox there becomes a task for
// tomorrow (times work: "Call Leanne 9am 30m"). The note stays the source: rename a line and
// the task follows, tick it and the task is done, delete it and an untouched task goes too.
// Loaded after panel/today.js and panel/notes.js; panel files share one global scope.

const RHYTHM_KEY = "sidebar-rhythm-v1";
let rhythmEveningHour = 16; // the wrap-up shows from 4pm (or once a reflection exists)
function rhythmRead() {
  try {
    const saved = JSON.parse(localStorage.getItem(RHYTHM_KEY) || "null");
    if (saved && typeof saved === "object") return { plannedDay: saved.plannedDay || "", reflections: saved.reflections || {} };
  } catch {}
  return { plannedDay: "", reflections: {} };
}
function rhythmWrite(state) {
  // Keep a month of reflections' links; the notes themselves stay in the Journal.
  const cutoff = shiftTaskDate(todayDayKey(), -31);
  for (const day of Object.keys(state.reflections)) if (day < cutoff) delete state.reflections[day];
  try { localStorage.setItem(RHYTHM_KEY, JSON.stringify(state)); } catch {}
}

// ── Markup ───────────────────────────────────────────────────────────────────
const todayMorning = document.createElement("section");
todayMorning.id = "today-morning";
todayMorning.className = "today-card today-morning";
todayMorning.hidden = true;
todayMorning.setAttribute("aria-label", "Plan your day");
todayMorning.innerHTML = `<div class="today-card-head"><strong id="today-morning-title"></strong><span id="today-morning-line"></span></div>
  <ul id="today-carry-list" class="today-carry-list" aria-label="Unfinished from earlier days"></ul>
  <div class="today-card-actions"><button type="button" id="today-carry-all" class="today-card-quiet">Bring all to today</button><button type="button" id="today-morning-done" class="today-now-go">Ready</button></div>`;
const todayWrap = document.createElement("section");
todayWrap.id = "today-wrap";
todayWrap.className = "today-card today-wrap";
todayWrap.hidden = true;
todayWrap.innerHTML = `<div class="today-now-text"><span class="today-now-label">Evening</span><strong>Wrap up the day</strong><small id="today-wrap-line"></small></div>
  <button type="button" id="today-wrap-go" class="today-now-go">Reflect</button>`;
$("#today-now").before(todayMorning);
$("#today-anytime").after(todayWrap);

// ── Morning ──────────────────────────────────────────────────────────────────
function rhythmPrepared(state = rhythmRead()) {
  const today = todayDayKey();
  const last = state.reflections[shiftTaskDate(today, -1)];
  if (!last) return [];
  const ids = new Set(last.links.map((link) => link.taskId));
  return taskCalendarState.tasks.filter((task) => ids.has(task.id) && task.scheduledDate === today);
}
function rhythmMorningShowing() {
  const state = rhythmRead();
  const today = todayDayKey();
  return state.plannedDay !== today && (DayRhythmModel.carriedOver(taskCalendarState.tasks, today).length > 0 || rhythmPrepared(state).length > 0);
}
function renderTodayMorning() {
  const state = rhythmRead();
  const today = todayDayKey();
  const carried = DayRhythmModel.carriedOver(taskCalendarState.tasks, today);
  const prepared = rhythmPrepared(state);
  const show = rhythmMorningShowing();
  todayMorning.hidden = !show;
  if (!show) return;
  const hour = new Date().getHours();
  $("#today-morning-title").textContent = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const parts = [];
  if (prepared.length) parts.push(`${prepared.length} task${prepared.length === 1 ? "" : "s"} ready from last night's plan`);
  if (carried.length) parts.push(`${carried.length} unfinished from before`);
  $("#today-morning-line").textContent = parts.join(" · ");
  $("#today-carry-all").hidden = carried.length < 2;
  $("#today-carry-list").replaceChildren(...carried.map((task) => {
    const row = document.createElement("li");
    row.className = "today-carry-row";
    row.dataset.taskId = task.id;
    const text = document.createElement("span");
    text.className = "today-carry-text";
    const name = document.createElement("strong");
    name.textContent = task.title;
    const when = document.createElement("small");
    const block = TaskCalendarModel.timeblock(task);
    when.textContent = taskDayLabel(task.scheduledDate, { weekday: "short", month: "short", day: "numeric" }) + (block ? ` · ${block.startTime}` : "");
    text.append(name, when);
    const toToday = document.createElement("button");
    toToday.type = "button";
    toToday.textContent = "Today";
    toToday.title = "Plan it for today";
    toToday.addEventListener("click", () => carryTask(task, "today"));
    const toInbox = document.createElement("button");
    toInbox.type = "button";
    toInbox.textContent = "Inbox";
    toInbox.title = "No date for now";
    toInbox.addEventListener("click", () => carryTask(task, "inbox"));
    // Priorities change: a task you no longer need goes (with Undo in the toast).
    const drop = document.createElement("button");
    drop.type = "button";
    drop.className = "today-carry-drop";
    drop.innerHTML = iconSvg("close", 13);
    drop.title = "Not doing it: remove";
    drop.setAttribute("aria-label", `Remove ${task.title}`);
    drop.addEventListener("click", () => removeTaskWithUndo(task));
    row.append(text, toToday, toInbox, drop);
    return row;
  }));
}
// To today: keeps its time if that's still ahead, otherwise it waits in "Any time today".
function carryFields(task, where) {
  if (where === "inbox") return { scheduledDate: null };
  const block = TaskCalendarModel.timeblock(task);
  if (block && taskClockMinutes(block.startTime) > todayNowMinute()) return { scheduledDate: todayDayKey(), startTime: block.startTime, durationMinutes: block.durationMinutes };
  return { scheduledDate: todayDayKey(), startTime: null };
}
async function carryTask(task, where) {
  try { await sendTaskMutation({ op: "update", id: task.id, fields: carryFields(task, where), expected: { status: "todo", scheduledDate: task.scheduledDate } }); }
  catch (error) { toast(error.message || "Couldn't move that task"); }
}
$("#today-carry-all").addEventListener("click", async () => {
  for (const task of DayRhythmModel.carriedOver(taskCalendarState.tasks, todayDayKey())) await carryTask(task, "today");
});
$("#today-morning-done").addEventListener("click", () => {
  const state = rhythmRead();
  state.plannedDay = todayDayKey();
  rhythmWrite(state);
  renderToday(true);
});

// ── Evening ──────────────────────────────────────────────────────────────────
function rhythmDayFacts() {
  const day = todayDayKey();
  const done = TaskCalendarModel.completedOnDay(taskCalendarState, day).reverse();
  const focus = FocusModel.daily(focusState, Date.now(), 1)[0];
  return { done, focusMs: focus.ms, rounds: focus.rounds };
}
function renderTodayWrap() {
  const entry = rhythmRead().reflections[todayDayKey()];
  const show = Boolean(entry) || new Date().getHours() >= rhythmEveningHour;
  todayWrap.hidden = !show;
  if (!show) return;
  const { done, focusMs } = rhythmDayFacts();
  const parts = [`${done.length} done`];
  if (focusMs >= 60000) parts.push(`${DayRhythmModel.minutesLabel(focusMs)} focused`);
  const copywork = typeof copyworkTodayLabel === "function" ? copyworkTodayLabel() : ""; // panel/copywork.js
  if (copywork) parts.push(copywork);
  const reading = typeof readingTodayLabel === "function" ? readingTodayLabel() : ""; // panel/reading.js: "Read 1 h 18 min · 4 highlights"
  if (reading) parts.push(reading);
  const writing = typeof writingTodayLabel === "function" ? writingTodayLabel() : ""; // panel/writing-goal.js: "Wrote 240 words"
  if (writing) parts.push(writing);
  $("#today-wrap-line").textContent = parts.join(" · ") + " · then plan tomorrow";
  $("#today-wrap-go").textContent = entry ? "Continue" : "Reflect";
}
todayRenderers.push(renderTodayMorning, renderTodayWrap);

async function journalNotebookId() {
  const books = await ClipDB.allNotebooks().catch(() => []);
  const journal = books.find((book) => JournalModel.isJournalName(book.name)); // "Journal " counts too
  if (journal) return journal.id;
  const made = await ClipDB.createNotebook("Journal").catch(() => null);
  return made?.id || null;
}

// Opens (or starts) today's entry with "Done today" up to date, the cursor on the writing line.
// One entry a day: the note this reflection made, or a Journal note already started today
// (JournalModel.entryForDay), so the Journal's "Today's entry" and Reflect never make two.
async function openReflection() {
  const day = todayDayKey();
  const state = rhythmRead();
  const facts = rhythmDayFacts();
  const items = await ClipDB.all().catch(() => []);
  let entry = state.reflections[day];
  const journalId = (await ClipDB.allNotebooks().catch(() => [])).find((book) => JournalModel.isJournalName(book.name))?.id || null;
  let note = JournalModel.entryForDay(items, journalId, day, entry?.noteId);
  if (note && entry?.noteId !== note.id) {
    entry = { noteId: note.id, links: [] };
    state.reflections[day] = entry;
    rhythmWrite(state);
  }
  if (note) {
    const text = DayRhythmModel.refreshDone(note.text, facts);
    if (text !== note.text) {
      await ClipDB.update(note.id, { text, editedAt: Date.now() }).catch(() => {});
      note = { ...note, text };
    }
  } else {
    const text = DayRhythmModel.reflectionText({ dateLabel: todayLongDate(), ...facts });
    const saved = await ClipDB.addNote(text, await journalNotebookId());
    if (!saved) { toast("Couldn't start the reflection"); return; }
    note = saved.item;
    entry = { noteId: note.id, links: [] };
    state.reflections[day] = entry;
    rhythmWrite(state);
  }
  // Land under "How did today go?": on its empty line, or after what's already written there
  // (a new paragraph when that ends in a quote or a list; the blank lines it needs are saved).
  const { text: placed, caret } = JournalModel.writingCaret(note.text);
  if (placed !== note.text) {
    await ClipDB.update(note.id, { text: placed, editedAt: Date.now() }).catch(() => {});
    note = { ...note, text: placed };
  }
  await openClip();
  await renderClip();
  openNoteEditor(note);
  setTimeout(() => { if (noteEditorItemId !== note.id) return; noteEditorRich.focus(); focusRichSourceSelection(Math.min(caret, noteEditorInput.value.length)); }, 60);
}
$("#today-wrap-go").addEventListener("click", () => openReflection());

// ── The Tomorrow list → tomorrow's tasks ─────────────────────────────────────
async function readTaskState() {
  const data = await chrome.storage.local.get(TaskCalendarModel.STORAGE_KEY).catch(() => ({}));
  return TaskCalendarModel.normalize(data[TaskCalendarModel.STORAGE_KEY]);
}
let rhythmSyncChain = Promise.resolve();
// One sync at a time, for the reflection and the weekly review alike.
function rhythmQueue(job) {
  rhythmSyncChain = rhythmSyncChain.then(job).catch(() => {});
  return rhythmSyncChain;
}
function syncReflection(day, text) { return rhythmQueue(() => syncReflectionNow(day, text)); }
async function syncReflectionNow(day, text) {
  const state = rhythmRead();
  const entry = state.reflections[day];
  if (!entry) return;
  const links = await rhythmPlanLines(entry.links, DayRhythmModel.tomorrowLines(text), shiftTaskDate(day, 1));
  const latest = rhythmRead();
  if (!latest.reflections[day]) return;
  latest.reflections[day].links = links;
  rhythmWrite(latest);
}
// The Tomorrow-lines → tasks step, for a checkbox list and the day it plans (the reflection's
// Tomorrow → the next day; the weekly review's Next week → the next week's first day, panel/journal.js).
// Same text → same task; a line changed in place renames its task; a new line makes one; ticking
// completes it; a line taken out takes its untouched task with it. A link marked adopted (a task that
// was there before the list named it) is never removed with its line. Returns the links to keep.
// Does a list other than the one being synced (ownLinks, as stored) still link this task? The stored
// links of every reflection and weekly review are counted; the list being synced is still stored as ownLinks.
function rhythmNamedElsewhere(taskId, ownLinks) {
  const count = (links) => (Array.isArray(links) ? links : []).filter((link) => link && link.taskId === taskId).length;
  let all = 0;
  for (const entry of Object.values(rhythmRead().reflections || {})) all += count(entry?.links);
  if (typeof journalPrefs === "function") for (const week of Object.values(journalPrefs().weeks || {})) all += count(week?.links);
  return all > count(ownLinks);
}
async function rhythmPlanLines(oldLinks, allLines, date) {
  const lines = allLines.filter((line) => quickPlanFields(line.text, date));
  const { items, dropped } = DayRhythmModel.plan(oldLinks || [], lines);
  let tasks = (await readTaskState()).tasks;
  const find = (id) => tasks.find((task) => task.id === id);
  const links = [];
  for (const item of items) {
    const fields = quickPlanFields(item.line.text, date);
    let task = item.link && find(item.link.taskId);
    let adopted = false;
    // The same line in another list (a Sunday's Tomorrow and the week's Next week) already made it.
    if (!task) {
      task = DayRhythmModel.adoptable(tasks, fields, new Set(links.map((link) => link.taskId)));
      adopted = !!task;
    }
    if (task && item.kind === "rename" && task.status === "todo" && !adopted) {
      await sendTaskMutation({ op: "update", id: task.id, fields: { title: fields.title, scheduledDate: fields.scheduledDate, startTime: fields.startTime,
        durationMinutes: fields.durationMinutes, estimateMinutes: fields.estimateMinutes } });
    } else if (!task) {
      const before = new Set(tasks.map((t) => t.id));
      await sendTaskMutation({ op: "add", fields });
      tasks = (await readTaskState()).tasks;
      task = tasks.find((t) => !before.has(t.id) && t.title === fields.title);
      if (!task) continue;
    }
    if (item.line.checked && task.status === "todo") await sendTaskMutation({ op: "complete", id: task.id });
    else if (!item.line.checked && task.status === "done" && item.link?.checked) await sendTaskMutation({ op: "reopen", id: task.id });
    links.push({ taskId: task.id, text: item.line.text, checked: item.line.checked, ...(adopted || (item.link?.adopted && item.link.taskId === task.id) ? { adopted: true } : {}) });
  }
  tasks = (await readTaskState()).tasks;
  // A line taken out of the note takes its task with it, unless the task was changed elsewhere since
  // or another list still names it.
  for (const link of dropped) {
    const task = find(link.taskId);
    if (task && !link.adopted && task.status === "todo" && link.syncedAt && task.updatedAt === link.syncedAt &&
        !rhythmNamedElsewhere(task.id, oldLinks)) await sendTaskMutation({ op: "remove", id: task.id });
  }
  tasks = (await readTaskState()).tasks;
  for (const link of links) link.syncedAt = find(link.taskId)?.updatedAt || null;
  return links;
}

// After the editor saves a reflection note, bring tomorrow's tasks in line with it.
function reflectionDayFor(noteId) {
  if (!noteId) return null;
  const state = rhythmRead();
  return Object.keys(state.reflections).find((day) => state.reflections[day].noteId === noteId) || null;
}
let rhythmSyncTimer = 0;
const saveNoteEditorBase = saveNoteEditor;
saveNoteEditor = function (...args) {
  const result = saveNoteEditorBase(...args);
  const noteId = noteEditorItemId;
  const text = noteEditorInput.value;
  Promise.resolve(result).then(() => {
    const day = reflectionDayFor(noteEditorItemId || noteId);
    if (!day) return;
    clearTimeout(rhythmSyncTimer);
    rhythmSyncTimer = setTimeout(() => syncReflection(day, text), 400);
  }).catch(() => {});
  return result;
};
