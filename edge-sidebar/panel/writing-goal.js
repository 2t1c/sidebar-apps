// Daily writing goal and the writing timer. One goal (words a day) for all writing: the words you
// add today in any note, Journal entries included (WritingGoalModel; storage writing_days_v1, written
// under the Web Lock "writing-days", re-read inside). Shown in the note editor's counts ("212 / 300
// today" in the footer, a 2px progress line along the editor's bottom edge, "Goal reached ✓" once a day), in Today (#today-write, in the Habits card:
// words, streak, the last 14 days in its tooltip, tap → today's Journal entry, "Start 15 min"), on
// the Journal home and in the evening card ("Wrote 240 words"). The timer ("Write for 10 · 15 · 25 min") is a ring in the footer that empties, with focus mode
// on, and ends with "15 min · 240 words"; Stop, Esc (leaving focus mode) or closing the note end it.
// Hooks: wraps writingReset / writingRecordChange (panel/writing.js) and renderJournalHome
// (panel/journal.js); rhythm.js asks writingTodayLabel(). Loaded after panel/reading-plan.js.

const WG = WritingGoalModel;
let wgState = WG.normalize(null); // what's stored, plus this panel's changes not yet saved
let wgOps = [];                   // changes not yet saved: { kind: "change" | "time" | "reach", ... }
let wgNote = null;                // the open note: { key, words }
let wgPending = null;             // the latest text not yet counted: { key, value }
let wgTimer = 0, wgSaveTimer = 0, wgLastEdit = 0, wgBulkUntil = 0;
let wgSprint = null;              // { minutes, start, end, day, wordsAt, focusWasOn, timer }
let wgSprintDone = "";            // "15 min · 240 words", until the next timer or note
let wgReachedUntil = 0;           // "Goal reached ✓" shows until then
const wgWords = (value) => WritingModel.stats(value).words;

// ── Counting ──
const wgResetBase = writingReset;
writingReset = function (...args) {
  wgCount();
  const out = wgResetBase.apply(this, args);
  wgNote = { key: noteEditorItemId || `new-${Date.now().toString(36)}`, words: wgWords(noteEditorInput.value) };
  wgLastEdit = 0;
  wgSprintDone = "";
  noteGoalInstant = true;
  renderNoteGoal();
  return out;
};
const wgRecordBase = writingRecordChange;
writingRecordChange = function (...args) {
  const out = wgRecordBase.apply(this, args);
  if (!wgNote || noteEditor.hidden) return out;
  const now = Date.now();
  const gap = WG.activeGap(wgLastEdit, now);
  wgLastEdit = now;
  if (gap) wgApply({ kind: "time", day: todayDayKey(), ms: gap });
  wgPending = { key: wgNote.key, value: noteEditorInput.value };
  if (wgBulkUntil > now) { wgBulkUntil = 0; wgCount(true); return out; } // a saved clip or a journal piece
  clearTimeout(wgTimer);
  wgTimer = setTimeout(wgCount, wgPending.value.length < 6000 ? 120 : 600); // a long note counts when you pause
  return out;
};
// Count the text waiting (it was captured with its note, so a note opened since doesn't matter).
function wgCount(bulk = false) {
  clearTimeout(wgTimer);
  const p = wgPending;
  wgPending = null;
  if (!p || !wgNote || p.key !== wgNote.key) return;
  const after = wgWords(p.value);
  if (after === wgNote.words) return;
  wgApply({ kind: "change", day: todayDayKey(), id: p.key, before: wgNote.words, after, bulk });
  wgNote.words = after;
  const day = todayDayKey();
  if (WG.reach(wgState, day).first) { wgApply({ kind: "reach", day }); wgReachedUntil = Date.now() + 4000; setTimeout(renderNoteGoal, 4100); }
  wgChanged();
}
// What's typed before a paste counts on its own, so the paste is measured alone.
noteEditor.addEventListener("paste", () => wgCount(), true);
// Pieces put in from the Journal tray or a saved clip are blocks, not writing.
for (const el of [$("#journal-tray"), $("#note-editor-clip-shelf")]) {
  el.addEventListener("click", (event) => { if (event.target.closest("button")) { wgCount(); wgBulkUntil = Date.now() + 1500; } }, true);
}

function wgReduce(s, op) {
  if (op.kind === "change") return WG.change(s, op);
  if (op.kind === "time") return WG.addTime(s, op.day, op.ms);
  if (op.kind === "reach") return WG.reach(s, op.day).state;
  if (op.kind === "goal") return op.goal ? WG.setGoal(s, op.goal, op.day) : WG.removeGoal(s);
  return s;
}
function wgApply(op) {
  const last = wgOps[wgOps.length - 1];
  if (op.kind === "time" && last && last.kind === "time" && last.day === op.day) last.ms += op.ms;
  else wgOps.push({ ...op });
  wgState = wgReduce(wgState, op);
  clearTimeout(wgSaveTimer);
  wgSaveTimer = setTimeout(wgSave, 1500);
}
// Saved under the lock against what's stored then (another window may have just written).
let wgSaving = Promise.resolve();
function wgSave() {
  clearTimeout(wgSaveTimer);
  if (!wgOps.length) return wgSaving;
  const ops = wgOps;
  wgOps = [];
  wgSaving = wgSaving.then(() => navigator.locks.request("writing-days", async () => {
    const stored = WG.normalize((await chrome.storage.local.get(WG.KEY))[WG.KEY]);
    const next = ops.reduce(wgReduce, stored);
    await chrome.storage.local.set({ [WG.KEY]: next });
    wgState = wgOps.reduce(wgReduce, next);
  })).catch(() => { wgOps = [...ops, ...wgOps]; });
  return wgSaving;
}
new MutationObserver(() => { if (noteEditor.hidden) { wgCount(); wgSave(); } }).observe(noteEditor, { attributes: true, attributeFilter: ["hidden"] });
addEventListener("pagehide", () => { wgCount(); wgSave(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) { wgCount(); wgSave(); } });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[WG.KEY]) return;
  wgState = wgOps.reduce(wgReduce, WG.normalize(changes[WG.KEY].newValue));
  wgChanged();
});
chrome.storage.local.get(WG.KEY).then((r) => { wgState = wgOps.reduce(wgReduce, WG.normalize(r[WG.KEY])); wgChanged(); }).catch(() => {});

async function wgSetGoal(goal) {
  wgApply({ kind: "goal", goal, day: todayDayKey() });
  await wgSave();
  wgChanged();
}
function wgChanged() {
  renderNoteGoal();
  if (!focusView.hidden) { renderTodayWrite(); if (typeof renderTodayWrap === "function") renderTodayWrap(); }
  wgDecorateJournalHome();
}
// The evening card (panel/rhythm.js): "Wrote 240 words".
function writingTodayLabel() { return WG.todayLabel(wgState, todayDayKey()); }

// ── The note editor's counts footer ──
// One quiet line: "226 words · 26 / 20 today" (the words are panel/writing.js's #note-editor-count), the
// timer's ring while it runs, then the quiet choices ("Set a daily goal", "Write for 10 · 15 · 25 min").
// The day's progress is a 2px line along the editor's bottom edge; it fills to the accent once the goal
// is met and stays so for the day. No goal, no line.
const noteGoal = document.createElement("span");
noteGoal.id = "note-goal";
noteGoal.className = "note-goal";
const noteGoalLine = document.createElement("span");
noteGoalLine.className = "note-goal-line";
noteGoalLine.setAttribute("aria-hidden", "true");
noteGoalLine.hidden = true;
noteGoalLine.append(document.createElement("i"));
$("#note-editor-stats").append(noteGoal, noteGoalLine);
let noteGoalKey = "";
let noteGoalInstant = true; // a note just opened: the line takes its place without travelling
const wgButton = (className, text, onClick) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
};
function renderGoalLine(v) {
  const fill = noteGoalLine.firstChild;
  const transform = `scaleX(${v.fraction.toFixed(3)})`;
  noteGoalLine.hidden = !v.goal;
  if (fill.style.transform === transform && noteGoalLine.classList.contains("is-done") === v.done && !noteGoalInstant) return;
  if (noteGoalInstant) fill.style.transition = "none";
  fill.style.transform = transform;
  noteGoalLine.classList.toggle("is-done", v.done);
  if (noteGoalInstant) { void fill.offsetWidth; fill.style.transition = ""; noteGoalInstant = false; }
}
// The timer's ring: a 16px circle that empties as the time runs out; tap (or Enter) stops it.
const WG_RING = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle class="note-goal-ring-track" cx="8" cy="8" r="6"/><circle class="note-goal-ring-arc" cx="8" cy="8" r="6" pathLength="100"/><rect class="note-goal-ring-stop" x="6" y="6" width="4" height="4" rx="1"/></svg>';
function renderNoteGoal() {
  if (noteEditor.hidden) return;
  const v = WG.view(wgState, todayDayKey());
  const reached = wgReachedUntil > Date.now();
  renderGoalLine(v);
  const key = JSON.stringify([v.goal, v.bar, reached, !!wgSprint, wgSprintDone]);
  if (key === noteGoalKey && noteGoal.childElementCount) { if (wgSprint) wgTick(false); return; } // unchanged: keep hover and focus
  noteGoalKey = key;
  // Each group starts with a "·" (the first one hides while the note has no words: CSS).
  const sep = () => { const el = document.createElement("span"); el.className = "note-goal-sep"; el.setAttribute("aria-hidden", "true"); el.textContent = "·"; return el; };
  const parts = [];
  if (v.goal) {
    const count = wgButton("note-goal-count", reached ? "Goal reached ✓" : v.bar, (event) => wgOpenGoal(event.currentTarget));
    count.title = "Change your daily goal";
    count.setAttribute("aria-label", `${v.words} of ${v.goal} words today. Change your daily goal`);
    parts.push(sep(), count);
  }
  if (wgSprint) {
    const ring = wgButton("note-goal-ring", "", () => {
      const had = document.activeElement === ring;
      wgEndSprint();
      if (had) noteGoal.querySelector(".note-goal-min")?.focus({ preventScroll: true }); // keyboard: stay in the footer
    });
    ring.innerHTML = WG_RING;
    parts.push(ring);
  }
  const quiet = document.createElement("span");
  quiet.className = "note-goal-quiet";
  if (!v.goal) quiet.append(wgButton("note-goal-set", "Set a daily goal", (event) => wgOpenGoal(event.currentTarget)));
  if (!wgSprint) {
    if (quiet.childNodes.length) quiet.append(" · ");
    if (wgSprintDone) { const done = document.createElement("span"); done.className = "note-goal-done"; done.textContent = wgSprintDone; quiet.append(done, " · "); }
    quiet.append("Write for ");
    WG.SPRINTS.forEach((m, i) => {
      if (i) quiet.append(" · ");
      const b = wgButton("note-goal-min", String(m), () => wgStartSprint(m));
      b.setAttribute("aria-label", `Write for ${m} minutes`);
      quiet.append(b);
    });
    quiet.append(" min");
  }
  if (quiet.childNodes.length) parts.push(sep(), quiet);
  noteGoal.replaceChildren(...parts);
  if (wgSprint) wgTick(false);
}

// ── The writing timer ──
function wgStartSprint(minutes) {
  if (noteEditor.hidden || wgSprint) return;
  wgCount();
  const now = Date.now();
  const day = todayDayKey();
  const focusWasOn = document.documentElement.classList.contains("writing-focus");
  wgSprint = { minutes, start: now, end: now + minutes * 60000, day, wordsAt: WG.dayWords(wgState, day), focusWasOn, timer: setInterval(wgTick, 1000) };
  wgSprintDone = "";
  if (!focusWasOn) setWritingFocus(true);
  renderNoteGoal();
}
function wgTick(end = true) {
  if (!wgSprint) return;
  const left = wgSprint.end - Date.now();
  if (left <= 0 && end) { wgEndSprint(); return; }
  const ring = noteGoal.querySelector(".note-goal-ring");
  const text = WG.clock(left);
  if (ring && ring.dataset.clock !== text) {
    const total = wgSprint.end - wgSprint.start;
    const mins = Math.max(0, Math.ceil(left / 60000));
    ring.dataset.clock = text;
    ring.querySelector(".note-goal-ring-arc").style.strokeDashoffset = (100 * (1 - Math.max(0, left) / total)).toFixed(2);
    ring.title = `${mins} min left · Stop`;
    ring.setAttribute("aria-label", `Stop the writing timer, ${text} left`);
  }
}
function wgEndSprint() {
  const s = wgSprint;
  if (!s) return;
  wgSprint = null;
  clearInterval(s.timer);
  wgCount();
  const today = todayDayKey();
  const words = today === s.day ? WG.dayWords(wgState, today) - s.wordsAt : WG.dayWords(wgState, s.day) - s.wordsAt + WG.dayWords(wgState, today);
  wgSprintDone = WG.sprintLine(Math.min(Date.now(), s.end) - s.start, Math.max(0, words));
  if (!s.focusWasOn && document.documentElement.classList.contains("writing-focus")) setWritingFocus(false);
  if (noteEditor.hidden) toast(wgSprintDone);
  noteGoalKey = "";
  renderNoteGoal();
}
// Esc (or the focus button) leaves focus mode, and closing the note does too: either ends the timer.
new MutationObserver(() => { if (wgSprint && !document.documentElement.classList.contains("writing-focus")) wgEndSprint(); })
  .observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

// ── The goal popover (the reading plan's look) ──
let wgPop = null, wgPopAnchor = null;
function wgCloseGoal(restore = true) {
  if (!wgPop) return;
  const had = wgPop.contains(document.activeElement);
  wgPop.hidden = true;
  const old = wgPop;
  setTimeout(() => old.remove(), 200);
  wgPop = null;
  removeEventListener("pointerdown", wgOutside, true);
  if (restore && had && wgPopAnchor && wgPopAnchor.isConnected) wgPopAnchor.focus({ preventScroll: true });
}
function wgOutside(event) { if (wgPop && !wgPop.contains(event.target) && !(wgPopAnchor && wgPopAnchor.contains(event.target))) wgCloseGoal(false); }
function wgOpenGoal(from) {
  if (wgPop) { wgCloseGoal(); return; }
  wgPopAnchor = from;
  const pop = document.createElement("div");
  pop.id = "writing-goal-pop";
  pop.className = "reading-plan-pop writing-goal-pop";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "Daily writing goal");
  pop.hidden = true;
  const head = document.createElement("div");
  head.className = "rp-head";
  const title = document.createElement("strong");
  title.textContent = "Daily writing goal";
  const sub = document.createElement("span");
  sub.className = "rp-book";
  sub.textContent = "Words you add in any note, each day";
  head.append(title, sub);
  const quick = document.createElement("div");
  quick.className = "rp-quick";
  quick.setAttribute("role", "group");
  quick.setAttribute("aria-label", "Words a day");
  const input = document.createElement("input");
  input.className = "rp-date-input";
  input.type = "number";
  input.min = "10";
  input.step = "10";
  input.inputMode = "numeric";
  input.setAttribute("aria-label", "Words a day");
  const row = document.createElement("label");
  row.className = "rp-date";
  const rowText = document.createElement("span");
  rowText.textContent = "Words a day";
  row.append(rowText, input);
  const save = wgButton("rp-save", "Save", async () => {
    const goal = WG.parseGoal(input.value);
    if (!goal) { input.focus(); return; }
    wgCloseGoal();
    await wgSetGoal(goal);
  });
  const remove = wgButton("rp-remove", "Remove goal", async () => { wgCloseGoal(); await wgSetGoal(null); });
  remove.hidden = !wgState.goal;
  const picks = WG.GOALS.map((n) => {
    const b = wgButton("rp-pick", String(n), () => { input.value = String(n); update(); });
    b.dataset.goal = String(n);
    return b;
  });
  quick.append(...picks);
  function update() {
    for (const b of picks) b.setAttribute("aria-pressed", String(b.dataset.goal === String(WG.parseGoal(input.value))));
    save.disabled = !WG.parseGoal(input.value);
  }
  input.addEventListener("input", update);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !(event.isComposing || event.keyCode === 229)) { event.preventDefault(); save.click(); }
  });
  input.value = String(wgState.goal || WG.DEFAULT_GOAL);
  const actions = document.createElement("div");
  actions.className = "rp-actions";
  actions.append(remove, save);
  pop.append(head, quick, row, actions);
  pop.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); wgCloseGoal(); } });
  update();
  document.body.append(pop);
  wgPop = pop;
  pop.hidden = false;
  const r = from.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight, gap = 6;
  pop.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)))}px`;
  pop.style.top = `${Math.round(r.bottom + gap + h <= innerHeight - 8 ? r.bottom + gap : Math.max(8, r.top - gap - h))}px`;
  addEventListener("pointerdown", wgOutside, true);
  (picks.find((b) => b.getAttribute("aria-pressed") === "true") || input).focus({ preventScroll: true });
}

// ── Today ──
// The row sits in Today's Habits card, under the reading plans (#today-habits, panel/reading-plan.js).
const todayWrite = document.createElement("div");
todayWrite.id = "today-write";
todayWrite.className = "today-plan today-write";
todayWrite.hidden = true;
todayWrite.setAttribute("role", "group");
todayWrite.setAttribute("aria-label", "Writing goal");
$("#today-plan").after(todayWrite);
let todayWriteKey = "";
function renderTodayWrite() {
  if (focusView.hidden) return;
  const day = todayDayKey();
  const v = WG.view(wgState, day);
  todayWrite.hidden = !wgState.goal;
  if (!wgState.goal) return;
  const dots = WG.dots(wgState, day); // the last 14 days: in the tooltip, not drawn
  const key = JSON.stringify([day, v.line, v.streakLine, v.fraction, dots.map((d) => d.met)]);
  if (key === todayWriteKey && todayWrite.childElementCount) return;
  todayWriteKey = key;
  const li = document.createElement("div");
  li.className = `today-plan-row today-write-row is-${v.done ? "done" : "active"}`;
  const open = wgButton("today-plan-open today-write-open", "", () => openReflection());
  const name = document.createElement("span");
  name.className = "today-plan-title";
  name.textContent = "Write";
  const line = document.createElement("span");
  line.className = "today-plan-line";
  const count = document.createElement("span");
  count.textContent = v.line;
  line.append(count);
  if (v.streakLine) { const st = document.createElement("span"); st.className = "today-plan-due today-write-streak"; st.textContent = v.streakLine; line.append(st); }
  const bar = document.createElement("span");
  bar.className = "today-plan-bar";
  const fill = document.createElement("i");
  fill.style.transform = `scaleX(${v.fraction.toFixed(3)})`;
  bar.append(fill);
  const metDays = dots.filter((d) => d.met).length;
  open.append(name, line, bar);
  open.title = `Goal met ${metDays} of the last ${dots.length} days\nOpen today's Journal entry`;
  open.setAttribute("aria-label", `Write: ${v.line}${v.streakLine ? `, ${v.streakLine}` : ""}. Goal met on ${metDays} of the last ${dots.length} days. Open today's Journal entry`);
  li.append(open);
  if (!v.done) {
    li.append(wgButton("today-card-quiet today-write-start", "Start 15 min", async () => {
      await openReflection();
      wgStartSprint(15);
    }));
  }
  todayWrite.replaceChildren(li);
}
todayRenderers.push(renderTodayWrite);

// ── Journal home: one quiet line on today's card ──
const wgJournalHomeBase = renderJournalHome;
renderJournalHome = async function (...args) {
  const out = await wgJournalHomeBase.apply(this, args);
  wgDecorateJournalHome();
  return out;
};
function wgDecorateJournalHome() {
  const card = journalHomeEl.hidden ? null : journalHomeEl.querySelector(".journal-today");
  if (!card) return;
  const v = WG.view(wgState, todayDayKey());
  const text = v.goal ? [`${v.line} today`, v.streakLine].filter(Boolean).join(" · ") : "Set a daily writing goal";
  let b = card.querySelector(".journal-goal");
  if (!b) { b = wgButton("journal-goal", "", (event) => wgOpenGoal(event.currentTarget)); card.append(b); }
  if (b.textContent !== text) b.textContent = text;
  b.title = v.goal ? "Change your daily goal" : "";
  b.classList.toggle("is-done", v.done);
}
