// The journal. Entries are ordinary Markdown notes in the "Journal" notebook, one per day (the
// evening reflection in panel/rhythm.js makes and reopens today's). This file adds:
// - the Journal home, at the top of the list when the Journal notebook is selected (in place of
//   the note cards; clips and images filed there stay below it): today's
//   date with five weeks of written days, what you wrote a week, a month and a year ago, and the
//   days as a timeline;
// - the day's pieces in an entry: focus by task, what you read and listened to, the lines you
//   highlighted and bookmarked that day, and a question chosen from those facts. One tap drops a
//   piece in as plain Markdown (undoable, editable, deletable like anything you type);
// - the weekly review: one note a week drafted from the week (the card on the home offers it), its
//   "Still open" tray that carries a Tomorrow line into next week, and its Next week list turning
//   into tasks through the reflection's own step (rhythmPlanLines in panel/rhythm.js).
// Everything is read from what's stored on this device; nothing is sent anywhere.
// Pure logic: journal-model.js. Loaded after panel/rhythm.js; panel files share one global scope.

const journalHomeEl = $("#journal-home");
const journalTray = $("#journal-tray");
const journalStartButton = $("#clip-journal-start");
// { skipped: { "YYYY-MM-DD": true }: the question you waved away that day,
//   folds: { "YYYY-MM-DD": true | false }: the tray folded (true) or opened by hand in that day's entry,
//   weeks: { "YYYY-MM-DD" (the week's Monday): { noteId, drafts: [fingerprints of the drafts written],
//     links: [Next week line → task, as the reflection keeps them], dismissed } } }
const JOURNAL_PREFS_KEY = "sidebar-journal-v1";
let journalTrayState = null; // { day, today, pieces, question, back, open, expanded:Set } or { review, week, open, lines, data }

function journalPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(JOURNAL_PREFS_KEY) || "null");
    if (saved && typeof saved === "object") return { ...saved, skipped: saved.skipped || {}, folds: saved.folds || {}, weeks: saved.weeks || {} };
  } catch {}
  return { skipped: {}, folds: {}, weeks: {} };
}
function journalSavePrefs(prefs) {
  const cutoff = shiftTaskDate(todayDayKey(), -14);
  for (const day of Object.keys(prefs.skipped)) if (day < cutoff) delete prefs.skipped[day];
  // Folds are kept for the 60 entries changed last (any day: an old entry can be folded too).
  for (const day of Object.keys(prefs.folds).slice(0, -60)) delete prefs.folds[day];
  // Two years of weeks; an older review is still found by its title.
  for (const week of Object.keys(prefs.weeks).sort().slice(0, -104)) delete prefs.weeks[week];
  try { localStorage.setItem(JOURNAL_PREFS_KEY, JSON.stringify(prefs)); } catch {}
}
const journalBook = () => clipNotebooks.find((book) => JournalModel.isJournalName(book.name)) || null;
async function journalBookId(create = false) {
  const books = await ClipDB.allNotebooks().catch(() => []);
  const found = books.find((book) => JournalModel.isJournalName(book.name));
  if (found || !create) return found?.id || null;
  return (await ClipDB.createNotebook(JournalModel.NOTEBOOK).catch(() => null))?.id || null;
}
const journalDateLabel = (day, options) => new Date(JournalModel.dayStart(day)).toLocaleDateString(undefined, options);
function journalEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

// ── The day's facts, from the other tools' stores (read only) ────────────────
async function journalDayData(day) {
  const RS = ReadingStatsModel;
  const keys = [RS.READ_KEY, RS.LISTEN_ITEMS_KEY, ListenModel.STATS_KEY, ListenModel.QUEUE_KEY, ListenModel.REMOVED_KEY];
  const stored = await chrome.storage.local.get(keys).catch(() => ({}));
  const queue = Array.isArray(stored[ListenModel.QUEUE_KEY]) ? stored[ListenModel.QUEUE_KEY] : [];
  const removed = Array.isArray(stored[ListenModel.REMOVED_KEY]) ? stored[ListenModel.REMOVED_KEY].map((entry) => entry && entry.item).filter(Boolean) : [];
  const library = [...queue, ...removed];
  const titleOf = (id) => library.find((item) => item && item.id === id)?.title || "";
  const totals = RS.dayTotals({ read: stored[RS.READ_KEY], listen: stored[ListenModel.STATS_KEY], items: stored[RS.LISTEN_ITEMS_KEY] }, day);
  const reading = Object.entries(totals.items).map(([id, ms]) => ({ id, title: titleOf(id), readMs: ms.read || 0, listenMs: ms.listen || 0 }))
    .sort((a, b) => (b.readMs + b.listenMs) - (a.readMs + a.listenMs));
  const highlights = (await HighlightStore.all().catch(() => []))
    .filter((h) => h && h.createdAt && JournalModel.dayKey(h.createdAt) === day)
    .map((h) => ({ id: h.id, text: h.text || "", title: titleOf(h.itemId), createdAt: h.createdAt }));
  const bookmarks = queue.flatMap((item) => (Array.isArray(item?.bookmarks) ? item.bookmarks : [])
    .filter((mark) => mark && mark.createdAt && JournalModel.dayKey(mark.createdAt) === day)
    .map((mark) => ({ id: mark.id, snippet: mark.snippet, label: mark.label, title: item.title, createdAt: mark.createdAt })));
  const focus = JournalModel.focusByTask(focusState, day, Date.now());
  const taskTitle = (id) => (id && taskCalendarState.tasks.find((task) => task.id === id)?.title) || "";
  const done = TaskCalendarModel.completedOnDay(taskCalendarState, day);
  return {
    pieces: JournalModel.pieces({ focus: focus.tasks.map((f) => ({ ...f, title: taskTitle(f.taskId) })), reading, highlights, bookmarks }),
    facts: { day, focusMs: focus.totalMs, done: done.length, readMs: totals.readMs, listenMs: totals.listenMs, highlights: highlights.length + bookmarks.length },
  };
}

// ── The tray in an entry ────────────────────────────────────────────────────
async function journalEditorOpened(item, recovered = null) {
  const generation = noteEditorGeneration;
  const notebookId = recovered ? recovered.notebookId : item?.notebookId;
  const book = clipNotebooks.find((b) => b.id === notebookId);
  const isJournal = !!book && JournalModel.isJournalName(book.name);
  const review = isJournal && JournalModel.isReview(recovered ? recovered.text : item?.text);
  noteEditor.classList.toggle("is-journal", isJournal);
  journalTrayState = null;
  journalTray.hidden = true;
  journalTray.replaceChildren();
  if (!isJournal) return;
  if (review) { journalReviewOpened(item, book, generation); return; }
  const day = JournalModel.dayKey(item?.createdAt || Date.now());
  const today = day === todayDayKey();
  noteEditorTitle.textContent = today ? "Today's entry" : "Journal";
  const data = await journalDayData(day);
  const items = today ? await ClipDB.all().catch(() => []) : [];
  if (generation !== noteEditorGeneration || noteEditor.hidden) return;
  const back = today ? JournalModel.lookBack(JournalModel.entries(items, book.id).filter((e) => e.id !== noteEditorItemId), day) : [];
  const question = today && !journalPrefs().skipped[day] ? JournalModel.question(data.facts) : null;
  journalTrayState = { day, today, pieces: data.pieces, question, back, open: journalTrayStartsOpen(day), expanded: new Set() };
  renderJournalTray();
}

// Folded or open by hand for this day: as you left it. Otherwise open until something is written.
function journalTrayStartsOpen(day) {
  const folded = journalPrefs().folds[day];
  return typeof folded === "boolean" ? !folded : !JournalModel.hasWriting(noteEditorInput.value);
}

function journalTrayIcon(kind) {
  return iconSvg({ focus: "timer", read: "book", listen: "headphones", highlight: "quote", bookmark: "bookmark" }[kind] || "notebook", 15);
}

function renderJournalTray() {
  const s = journalTrayState;
  if (!s || noteEditor.hidden) { journalTray.hidden = true; return; }
  if (s.review) { renderReviewTray(); return; }
  const text = noteEditorInput.value;
  const questionInEntry = s.question && text.includes(s.question.text);
  const showQuestion = s.question && !questionInEntry;
  const waiting = s.pieces.filter((piece) => !JournalModel.inEntry(text, piece)).length;
  if (!s.pieces.length && !showQuestion && !s.back.length) { journalTray.hidden = true; journalTray.replaceChildren(); return; }
  journalTray.hidden = false;

  const head = journalEl("button", "journal-tray-head");
  head.type = "button";
  head.setAttribute("aria-expanded", String(s.open));
  head.setAttribute("aria-controls", "journal-tray-body");
  head.append(journalEl("span", "journal-tray-title", s.today ? "From today" : `From ${journalDateLabel(s.day, { weekday: "long", month: "short", day: "numeric" })}`));
  if (waiting) head.append(journalEl("span", "journal-tray-count", String(waiting)));
  head.append(journalEl("span", "fold-chevron"));
  head.addEventListener("mousedown", (event) => event.preventDefault()); // keep the caret where you were writing
  head.addEventListener("click", () => {
    s.open = !s.open;
    const prefs = journalPrefs();
    delete prefs.folds[s.day]; // re-added last, so it's the newest
    prefs.folds[s.day] = !s.open;
    journalSavePrefs(prefs);
    renderJournalTray();
  });

  const body = journalEl("div", "journal-tray-body");
  body.id = "journal-tray-body";
  body.hidden = !s.open;
  if (showQuestion) {
    const row = journalEl("div", "journal-question");
    const use = journalEl("button", "journal-question-use", s.question.text);
    use.type = "button";
    use.title = "Write about this";
    use.addEventListener("mousedown", (event) => event.preventDefault());
    use.addEventListener("click", () => journalInsert(`*${s.question.text}*`));
    const skip = journalEl("button", "journal-question-skip");
    skip.type = "button";
    skip.innerHTML = iconSvg("close", 13);
    skip.title = "Not today";
    skip.setAttribute("aria-label", "Skip today's question");
    skip.addEventListener("mousedown", (event) => event.preventDefault());
    skip.addEventListener("click", () => {
      const prefs = journalPrefs();
      prefs.skipped[s.day] = true;
      journalSavePrefs(prefs);
      s.question = null;
      renderJournalTray();
    });
    row.append(use, skip);
    body.append(row);
  }
  if (s.pieces.length) {
    const list = journalEl("ul", "journal-pieces");
    list.setAttribute("aria-label", "Add to your entry");
    for (const piece of s.pieces) {
      const added = JournalModel.inEntry(text, piece);
      const li = journalEl("li");
      const button = journalEl("button", `journal-piece${added ? " added" : ""}`);
      button.type = "button";
      button.dataset.kind = piece.kind;
      button.dataset.piece = piece.id;
      button.disabled = added;
      button.title = added ? "In your entry" : "Add to your entry";
      button.setAttribute("aria-label", `${added ? "In your entry" : "Add to your entry"}: ${piece.label}, ${piece.sub}`);
      const icon = journalEl("span", "journal-piece-icon");
      icon.innerHTML = journalTrayIcon(piece.kind);
      const words = journalEl("span", "journal-piece-text");
      words.append(journalEl("span", "journal-piece-label", piece.label), journalEl("small", "journal-piece-sub", piece.sub));
      const mark = journalEl("span", "journal-piece-add");
      mark.innerHTML = iconSvg(added ? "check" : "plus", 14);
      button.append(icon, words, mark);
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => journalInsert(piece.markdown));
      li.append(button);
      list.append(li);
    }
    body.append(list);
  }
  if (s.back.length) {
    const list = journalEl("ul", "journal-back");
    list.setAttribute("aria-label", "On this day");
    for (const b of s.back) list.append(journalBackRow(b, () => {
      if (s.expanded.has(b.entry.id)) s.expanded.delete(b.entry.id); else s.expanded.add(b.entry.id);
      renderJournalTray();
    }, s.expanded.has(b.entry.id)));
    body.append(list);
  }
  journalTray.replaceChildren(head, body);
}

// "A week ago · Tue, Nov 3" and its first line; in the tray a tap shows more of it, at home it opens.
function journalBackRow(b, onClick, expanded = false) {
  const li = journalEl("li");
  const button = journalEl("button", "journal-back-row");
  button.type = "button";
  if (expanded !== null) button.setAttribute("aria-expanded", String(expanded));
  button.append(journalEl("small", "journal-back-when", `${b.label} · ${journalDateLabel(b.day, { weekday: "short", month: "short", day: "numeric" })}`));
  const more = expanded ? JournalModel.excerpt(b.entry.note.text) : b.entry.line;
  button.append(journalEl("span", `journal-back-line${expanded ? " expanded" : ""}`, more));
  button.addEventListener("mousedown", (event) => { if (!noteEditor.hidden) event.preventDefault(); });
  button.addEventListener("click", onClick);
  li.append(button);
  return li;
}

// A piece goes on the empty line you're on, or after the line you're on; either way the caret
// ends on a fresh empty line below it (a quote gets a blank line after it), never on a heading.
// One edit, so one ⌘Z takes it out.
function journalInsert(markdown) {
  if (noteEditor.hidden) return;
  const rich = !noteEditorRich.hidden;
  const source = rich ? syncRichToSource() : noteEditorInput.value;
  const at = rich ? richSelectionOffsets().start : noteEditorInput.selectionStart;
  const lineStart = source.lastIndexOf("\n", at - 1) + 1;
  let lineEnd = source.indexOf("\n", at);
  if (lineEnd < 0) lineEnd = source.length;
  const block = markdown.replace(/\n+$/, "");
  const gap = block.startsWith(">") ? "\n" : "";
  const empty = !source.slice(lineStart, lineEnd).trim();
  const [from, to, text] = empty ? [lineStart, lineEnd, `${block}\n${gap}`] : [lineEnd, lineEnd, `\n${block}\n${gap}`];
  if (rich) { if (!replaceRichSourceSelection(from, to, text)) return; }
  else {
    if (source.length - (to - from) + text.length > NOTE_MAX_TEXT) { noteEditorStatus.textContent = "100,000 character limit"; return; }
    noteEditorInput.setRangeText(text, from, to, "end");
    markNoteDirty();
    noteEditorInput.focus();
  }
  renderJournalTray();
  if (typeof typewriterScroll === "function") typewriterScroll();
}

// Undo, typing over a piece, or deleting it: the tray follows the note after each save. A weekly
// review's Next week lines become tasks after each save, through the reflection's step.
const journalSaveNoteEditorBase = saveNoteEditor;
let journalReviewSyncTimer = 0;
saveNoteEditor = function (...args) {
  const result = journalSaveNoteEditorBase.apply(this, args);
  if (journalTrayState) Promise.resolve(result).then(() => { if (journalTrayState) renderJournalTray(); }).catch(() => {});
  const noteId = noteEditorItemId;
  const text = noteEditorInput.value;
  const weeks = journalPrefs().weeks;
  const start = noteId && JournalModel.isReview(text) && Object.keys(weeks).find((w) => weeks[w].noteId === noteId);
  if (start) Promise.resolve(result).then((saved) => {
    if (saved === false) return;
    clearTimeout(journalReviewSyncTimer);
    journalReviewSyncTimer = setTimeout(() => journalSyncReview(start, text), 400);
  }).catch(() => {});
  return result;
};

// ── The Journal home ────────────────────────────────────────────────────────
const journalRenderClipBase = renderClip;
renderClip = async function (...args) {
  const out = await journalRenderClipBase.apply(this, args);
  await renderJournalHome();
  return out;
};

async function renderJournalHome() {
  const book = journalBook();
  journalStartButton.hidden = !!book;
  const showing = !!book && clipNotebookId === book.id && !clipSearch.value.trim() && clipFilter === "all";
  clipList.hidden = false;
  if (!showing) {
    // Back to its place beside the list (the list's own redraw may have taken it out already).
    const holder = journalHomeEl.closest(".journal-home-item");
    if (journalHomeEl.parentElement !== clipList.parentElement) clipList.before(journalHomeEl);
    holder?.remove();
    journalHomeEl.hidden = true;
    return;
  }
  const items = await ClipDB.all().catch(() => []);
  if (clipNotebookId !== book.id) return;
  const today = todayDayKey();
  const list = JournalModel.entries(items, book.id);
  const linked = rhythmRead().reflections[today]?.noteId;
  const todays = JournalModel.entryForDay(items, book.id, today, linked);
  const byDay = new Map();
  for (const entry of list) if (!entry.review && !byDay.has(entry.day)) byDay.set(entry.day, entry);

  // Today: the date like the top of a notebook page, five weeks of written days, one way in.
  const card = journalEl("div", "journal-today");
  const date = journalEl("div", "journal-today-date");
  date.append(journalEl("small", "", journalDateLabel(today, { weekday: "long" })), journalEl("strong", "", journalDateLabel(today, { month: "long", day: "numeric" })));
  const weeks = JournalModel.calendar([...byDay.keys()], today);
  const grid = journalEl("div", "journal-weeks");
  grid.setAttribute("role", "group");
  const written = weeks.flat().filter((d) => d.written).length;
  grid.setAttribute("aria-label", `Days with an entry in the last five weeks: ${written}`);
  for (const d of weeks.flat()) {
    const label = journalDateLabel(d.day, { weekday: "short", month: "short", day: "numeric" });
    if (d.written) {
      const dot = journalEl("button", `journal-day written${d.today ? " today" : ""}`);
      dot.type = "button";
      dot.title = `${label}: open the entry`;
      dot.setAttribute("aria-label", dot.title);
      dot.addEventListener("click", () => journalOpenEntry(d.today && todays ? todays : byDay.get(d.day).note, todays));
      grid.append(dot);
    } else {
      const dot = journalEl("span", `journal-day${d.today ? " today" : ""}${d.future ? " future" : ""}`);
      dot.title = d.future ? label : `${label}: no entry`;
      dot.setAttribute("aria-hidden", "true");
      grid.append(dot);
    }
  }
  const go = journalEl("button", "journal-today-go", todays ? "Continue today's entry" : "Write today's entry");
  go.type = "button";
  go.addEventListener("click", () => openReflection());
  card.append(date, grid, go);

  const parts = [card];
  const reviewCard = journalReviewCard(items, book, list, today);
  if (reviewCard) parts.push(reviewCard);
  const back = JournalModel.lookBack(list, today);
  if (back.length) {
    const section = journalEl("section", "journal-section");
    section.append(journalEl("h3", "journal-section-title", "On this day"));
    const ul = journalEl("ul", "journal-back");
    for (const b of back) ul.append(journalBackRow(b, () => journalOpenEntry(b.entry.note, todays), null));
    section.append(ul);
    parts.push(section);
  }

  // The days, newest first, by month.
  const timeline = journalEl("section", "journal-section journal-timeline");
  if (!list.length) timeline.append(journalEl("p", "journal-empty", "No entries yet. Each day you write gets one here."));
  let month = "";
  let ul = null;
  const thisYear = today.slice(0, 4);
  for (const entry of list) {
    const key = entry.day.slice(0, 7);
    if (key !== month) {
      month = key;
      timeline.append(journalEl("h3", "journal-section-title", journalDateLabel(entry.day, entry.day.slice(0, 4) === thisYear ? { month: "long" } : { month: "long", year: "numeric" })));
      ul = journalEl("ul", "journal-days");
      timeline.append(ul);
    }
    const li = journalEl("li");
    if (entry.review) { li.append(journalReviewRow(entry, list)); ul.append(li); continue; }
    const row = journalEl("button", `journal-row${entry.day === today ? " today" : ""}`);
    row.type = "button";
    row.dataset.entryId = entry.id;
    const when = journalEl("span", "journal-row-date");
    when.append(journalEl("strong", "", String(Number(entry.day.slice(8)))), journalEl("small", "", journalDateLabel(entry.day, { weekday: "short" })));
    const line = journalEl("span", `journal-row-line${entry.line ? "" : " quiet"}`, entry.line || "No words yet");
    row.append(when, line);
    if (entry.words) row.append(journalEl("small", "journal-row-words", `${entry.words.toLocaleString()} ${entry.words === 1 ? "word" : "words"}`));
    row.addEventListener("click", () => journalOpenEntry(entry.note, todays));
    li.append(row);
    ul.append(li);
  }
  parts.push(timeline);
  journalHomeEl.replaceChildren(...parts);
  // The home leads the list. Notes are in the timeline, so their cards go; anything else filed
  // in the notebook (clips, links, images) stays below with its usual card and actions.
  if (clipNotebookId !== book.id) return;
  for (const el of clipList.querySelectorAll(":scope > .clip-card.k-note")) el.remove();
  for (const el of clipList.querySelectorAll(":scope > .clip-group")) if (el.textContent === "Notes") el.remove();
  let holder = clipList.querySelector(":scope > .journal-home-item");
  if (!holder) { holder = document.createElement("li"); holder.className = "journal-home-item"; }
  holder.append(journalHomeEl);
  clipList.prepend(holder);
  journalHomeEl.hidden = false;
  clipEmpty.hidden = true;
}

// Today's entry opens through the reflection (done list refreshed, caret on the writing line).
function journalOpenEntry(note, todays = null) {
  if (!note) return;
  if (todays && note.id === todays.id) { openReflection(); return; }
  openNoteEditor(note);
}

// No Journal notebook yet: one button starts it and opens its home.
journalStartButton.addEventListener("click", async () => {
  const id = await journalBookId(true);
  if (!id) { toast("Couldn't start the journal"); return; }
  clipNotebookId = id;
  clipFilter = "all";
  clipFilterSelect.value = "all";
  ClipDB.notify();
  await renderClip();
});

// ── The weekly review ───────────────────────────────────────────────────────
// One note a week, drafted from the week: the glance line (days written, focus, tasks done), focus
// by task, what was done, read and listened to, your days' first lines, a few saved passages (each
// with a link back to the Reader), the Tomorrow lines never done, then three questions and Next week.
// Refreshing on reopen redraws the drafted part only while it is exactly as the app last wrote it
// (fingerprints in sidebar-journal-v1 weeks[start].drafts); the title, your answers and Next week are
// never rewritten. Weeks are the Today calendar's (JournalModel.weekOf → TaskCalendarModel.week).
const journalWeekTitle = (week) => `Week of ${journalDateLabel(week.start, { month: "long", day: "numeric" })}`;
function journalWeekRange(week) {
  const from = new Date(JournalModel.dayStart(week.start)), to = new Date(JournalModel.dayStart(week.end));
  try { return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).formatRange(from, to); }
  catch { return `${journalDateLabel(week.start, { month: "short", day: "numeric" })} – ${journalDateLabel(week.end, { month: "short", day: "numeric" })}`; }
}
// Next week's tasks land on the week's first day after the one reviewed (today, when that's past).
function journalNextWeekDay(week) {
  const next = shiftTaskDate(week.end, 1);
  const today = todayDayKey();
  return next > today ? next : today;
}
// The last few drafts' fingerprints (Undo can bring back an earlier one).
const journalKeepPrint = (prints, print) => [...(prints || []).filter((p) => p !== print), print].slice(-6);

// The week a review belongs to: the one it's linked to, else the week its title names.
function journalReviewWeek(note) {
  if (!note) return null;
  const weeks = journalPrefs().weeks;
  const start = Object.keys(weeks).find((w) => weeks[w].noteId === note.id);
  if (start) return JournalModel.weekOf(start);
  const head = String(note.text || "").split("\n", 1)[0].trim();
  const created = JournalModel.dayKey(note.createdAt || Date.now());
  for (const day of [created, shiftTaskDate(created, -7), shiftTaskDate(created, 7)]) {
    const week = JournalModel.weekOf(day);
    if (head === `# ${journalWeekTitle(week)}`) return week;
  }
  return null;
}

// Everything the draft is made of, from the stores on this device (read only).
async function journalWeekData(week, items, bookId) {
  const RS = ReadingStatsModel;
  const stored = await chrome.storage.local.get([RS.READ_KEY, RS.LISTEN_ITEMS_KEY, ListenModel.STATS_KEY, ListenModel.QUEUE_KEY, ListenModel.REMOVED_KEY]).catch(() => ({}));
  const queue = Array.isArray(stored[ListenModel.QUEUE_KEY]) ? stored[ListenModel.QUEUE_KEY] : [];
  const removed = Array.isArray(stored[ListenModel.REMOVED_KEY]) ? stored[ListenModel.REMOVED_KEY].map((entry) => entry && entry.item).filter(Boolean) : [];
  const library = [...queue, ...removed].filter((item) => item && item.id);
  const titleOf = (id) => library.find((item) => item.id === id)?.title || "";
  const reading = JournalModel.readingForWeek(week.days.map((day) => RS.dayTotals({ read: stored[RS.READ_KEY], listen: stored[ListenModel.STATS_KEY], items: stored[RS.LISTEN_ITEMS_KEY] }, day)), titleOf);
  // A passage links back to the Reader at its place, as "Open in Reader" does in the Bookmarks notebook.
  const reader = chrome.runtime.getURL("reader.html");
  const linkTo = (itemId, index, charIndex) => library.some((item) => item.id === itemId)
    ? { link: BookmarksModel.readerLink(reader, itemId, { index: index | 0, charIndex: charIndex | 0 }), linkLabel: "Open in Reader" } : {};
  const highlights = (await HighlightStore.all().catch(() => [])).filter((h) => h && h.createdAt)
    .map((h) => ({ text: h.text || "", title: titleOf(h.itemId), words: h.note || "", createdAt: h.createdAt, ...linkTo(h.itemId, h.index, h.start) }));
  const bookmarks = queue.flatMap((item) => (Array.isArray(item?.bookmarks) ? item.bookmarks : []).filter((m) => m && m.createdAt)
    .map((m) => ({ text: m.snippet || "", title: item.title, words: m.note || m.label || "", createdAt: m.createdAt, ...linkTo(item.id, m.index, m.charIndex) })));
  const focus = JournalModel.focusForWeek(focusState, week, Date.now());
  const taskTitle = (id) => (id && taskCalendarState.tasks.find((task) => task.id === id)?.title) || "";
  const list = JournalModel.entries(items, bookId).filter((e) => !e.review && e.day >= week.start && e.day <= week.end);
  const weekday = (day) => journalDateLabel(day, { weekday: "short" });
  const days = JournalModel.writtenDays(list, week).map((day) => ({ day, label: weekday(day), line: list.filter((e) => e.day === day && e.line).at(-1)?.line || "" }));
  // The week's Tomorrow lines, with the task each one made when the reflection still knows it.
  const reflections = rhythmRead().reflections;
  const lines = [];
  for (const e of list) {
    const links = reflections[e.day]?.noteId === e.id ? reflections[e.day].links || [] : [];
    for (const line of DayRhythmModel.tomorrowLines(e.note.text)) {
      lines.push({ day: e.day, text: line.text, checked: line.checked, title: quickPlanFields(line.text, shiftTaskDate(e.day, 1))?.title || line.text,
        taskId: links.find((link) => link.text === line.text)?.taskId || null });
    }
  }
  return {
    title: journalWeekTitle(week), days, focusMs: focus.totalMs,
    focus: focus.tasks.map((f) => ({ ...f, title: taskTitle(f.taskId) })),
    done: JournalModel.doneInWeek(taskCalendarState.tasks, week), reading,
    saved: JournalModel.savedForWeek([...highlights, ...bookmarks], week),
    open: JournalModel.stillOpen(lines, taskCalendarState.tasks, week).map((o) => ({ ...o, label: weekday(o.day) })),
  };
}
// The drafted part as it should read now (lines already carried into Next week aren't "still open").
const journalReviewBlock = (data, text) => JournalModel.reviewBlock({ ...data, open: data.open.filter((o) => !JournalModel.carried(text, o.text)) });

// Opens (or starts) a week's review: the same note every time, its draft brought up to date while
// it's untouched, the caret in the first question not yet answered.
async function journalOpenReview(week) {
  const bookId = await journalBookId(true);
  if (!bookId) { toast("Couldn't start the review"); return; }
  const items = await ClipDB.all().catch(() => []);
  const data = await journalWeekData(week, items, bookId);
  const rec = journalPrefs().weeks[week.start] || {};
  let note = JournalModel.reviewForWeek(items, bookId, data.title, rec.noteId);
  let print = null;
  if (note) {
    const block = journalReviewBlock(data, note.text);
    const text = JournalModel.refreshReview(note.text, block, rec.drafts || []);
    if (text !== note.text) {
      await ClipDB.update(note.id, { text, editedAt: Date.now() }).catch(() => {});
      note = { ...note, text };
      print = JournalModel.blockPrint(block);
    }
  } else {
    const saved = await ClipDB.addNote(JournalModel.reviewText(data), bookId);
    if (!saved) { toast("Couldn't start the review"); return; }
    note = saved.item;
    print = JournalModel.blockPrint(JournalModel.reviewBlock(data));
  }
  const prefs = journalPrefs();
  const latest = prefs.weeks[week.start] || {};
  prefs.weeks[week.start] = { ...latest, noteId: note.id, drafts: print ? journalKeepPrint(latest.drafts, print) : (latest.drafts || []) };
  journalSavePrefs(prefs);
  const { text: placed, caret } = JournalModel.reviewCaret(note.text);
  if (placed !== note.text) {
    await ClipDB.update(note.id, { text: placed, editedAt: Date.now() }).catch(() => {});
    note = { ...note, text: placed };
  }
  await renderClip();
  openNoteEditor(note);
  setTimeout(() => { if (noteEditorItemId !== note.id) return; noteEditorRich.focus(); focusRichSourceSelection(Math.min(caret, noteEditorInput.value.length)); }, 60);
}

// A review in the editor: its tray lists the Tomorrow lines still open, each one tap from Next week.
async function journalReviewOpened(item, book, generation) {
  noteEditorTitle.textContent = "Weekly review";
  const week = journalReviewWeek(item);
  if (!week) return;
  const prefs = journalPrefs();
  const rec = prefs.weeks[week.start];
  if (item?.id && !rec?.noteId) { prefs.weeks[week.start] = { ...(rec || {}), noteId: item.id }; journalSavePrefs(prefs); }
  const items = await ClipDB.all().catch(() => []);
  const data = await journalWeekData(week, items, book.id);
  if (generation !== noteEditorGeneration || noteEditor.hidden) return;
  journalTrayState = { review: true, week, data, open: true };
  renderJournalTray();
}

function renderReviewTray() {
  const s = journalTrayState;
  const text = noteEditorInput.value;
  if (!s.data.open.length) { journalTray.hidden = true; journalTray.replaceChildren(); return; }
  journalTray.hidden = false;
  const waiting = s.data.open.filter((o) => !JournalModel.carried(text, o.text)).length;
  const head = journalEl("button", "journal-tray-head");
  head.type = "button";
  head.setAttribute("aria-expanded", String(s.open));
  head.setAttribute("aria-controls", "journal-tray-body");
  head.append(journalEl("span", "journal-tray-title", "Still open"));
  if (waiting) head.append(journalEl("span", "journal-tray-count", String(waiting)));
  head.append(journalEl("span", "fold-chevron"));
  head.addEventListener("mousedown", (event) => event.preventDefault());
  head.addEventListener("click", () => { s.open = !s.open; renderJournalTray(); });
  const body = journalEl("div", "journal-tray-body");
  body.id = "journal-tray-body";
  body.hidden = !s.open;
  const list = journalEl("ul", "journal-pieces");
  list.setAttribute("aria-label", "Carry into next week");
  for (const line of s.data.open) {
    const added = JournalModel.carried(text, line.text);
    const li = journalEl("li");
    const button = journalEl("button", `journal-piece${added ? " added" : ""}`);
    button.type = "button";
    button.dataset.kind = "carry";
    button.disabled = added;
    const sub = added ? "In Next week" : `From ${journalDateLabel(line.day, { weekday: "long" })}'s Tomorrow`;
    button.title = added ? "In Next week" : "Carry into next week";
    button.setAttribute("aria-label", `${added ? "In Next week" : "Carry into next week"}: ${line.text}`);
    const icon = journalEl("span", "journal-piece-icon");
    icon.innerHTML = iconSvg("checkbox", 15);
    const words = journalEl("span", "journal-piece-text");
    words.append(journalEl("span", "journal-piece-label", line.text), journalEl("small", "journal-piece-sub", sub));
    const mark = journalEl("span", "journal-piece-add");
    mark.innerHTML = iconSvg(added ? "check" : "plus", 14);
    button.append(icon, words, mark);
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => journalCarry(line));
    li.append(button);
    list.append(li);
  }
  body.append(list);
  journalTray.replaceChildren(head, body);
}

// One edit from the old text to the new: only the part that differs is replaced, so one ⌘Z undoes it.
function journalReplaceText(source, next) {
  let from = 0;
  while (from < source.length && from < next.length && source[from] === next[from]) from++;
  let a = source.length, b = next.length;
  while (a > from && b > from && source[a - 1] === next[b - 1]) { a--; b--; }
  const insert = next.slice(from, b);
  if (!noteEditorRich.hidden) return replaceRichSourceSelection(from, a, insert);
  if (next.length > NOTE_MAX_TEXT) { noteEditorStatus.textContent = "100,000 character limit"; return false; }
  noteEditorInput.setRangeText(insert, from, a, "end");
  markNoteDirty();
  noteEditorInput.focus();
  return true;
}

// Carry a Tomorrow line into Next week: one edit to the note (and, while the draft is untouched,
// "Still open" drops it in the same edit). The note's Next week list then makes the task on save,
// through the reflection's own step. A line whose task is still open moves that task to next week
// instead of making a second one; that task is never removed with the line.
function journalCarry(line) {
  const s = journalTrayState;
  if (!s?.review || noteEditor.hidden) return;
  const source = noteEditorRich.hidden ? noteEditorInput.value : syncRichToSource();
  if (JournalModel.carried(source, line.text)) return;
  const prefs = journalPrefs();
  const rec = prefs.weeks[s.week.start] || (prefs.weeks[s.week.start] = { noteId: noteEditorItemId });
  const pristine = (rec.drafts || []).includes(JournalModel.draftPrint(source));
  const block = pristine ? JournalModel.reviewBlock({ ...s.data, open: s.data.open.filter((o) => o !== line && !JournalModel.carried(source, o.text)) }) : null;
  const next = JournalModel.carryInto(source, line.text, block);
  // A task still open moves to next week's first day at the same time of day.
  const task = line.taskId ? taskCalendarState.tasks.find((t) => t.id === line.taskId && t.status === "todo") : null;
  const linksBefore = rec.links;
  if (!journalReplaceText(source, next)) return;
  if (block) rec.drafts = journalKeepPrint(rec.drafts, JournalModel.blockPrint(block));
  if (task) rec.links = [...(rec.links || []).filter((link) => link.taskId !== task.id), { taskId: task.id, text: line.text, checked: false, adopted: true }];
  journalSavePrefs(prefs);
  renderJournalTray();
  if (!task) return;
  const day = journalNextWeekDay(s.week);
  const before = { scheduledDate: task.scheduledDate, startTime: task.startTime ?? null, durationMinutes: task.durationMinutes ?? null };
  const written = { status: "todo", scheduledDate: day, startTime: before.startTime };
  sendTaskMutation({ op: "update", id: task.id, fields: { scheduledDate: day }, expected: { status: "todo", scheduledDate: before.scheduledDate, startTime: before.startTime } })
    .then(() => toast(`Moved to ${journalDateLabel(day, { weekday: "short", month: "short", day: "numeric" })}`,
      [{ label: "Undo", run: () => journalUndoCarry(s.week.start, noteEditorItemId, next, source, task.id, linksBefore, before, written) }], 6000))
    .catch((error) => toast(error.message || "Could not move this task."));
}
// Undo a carry in one step: the task back where it was (only while it holds what was written), the
// line out of Next week (only while the note is as the carry left it), and the adopted link gone.
async function journalUndoCarry(start, noteId, carried, source, taskId, linksBefore, before, written) {
  await undoTaskChange(taskId, before, written);
  await rhythmQueue(async () => { // after any Next week sync already under way
    const prefs = journalPrefs();
    const rec = prefs.weeks[start];
    if (!rec) return;
    const had = (linksBefore || []).filter((link) => link.taskId === taskId);
    rec.links = [...(rec.links || []).filter((link) => link.taskId !== taskId), ...had];
    journalSavePrefs(prefs);
  });
  if (!noteEditor.hidden && noteEditorItemId === noteId) {
    const now = noteEditorRich.hidden ? noteEditorInput.value : syncRichToSource();
    if (now === carried) journalReplaceText(now, source);
    renderJournalTray();
  }
}

function journalSyncReview(start, text) {
  return rhythmQueue(async () => {
    const rec = journalPrefs().weeks[start];
    if (!rec) return;
    const links = await rhythmPlanLines(rec.links || [], DayRhythmModel.tomorrowLines(text, JournalModel.NEXT_WEEK), journalNextWeekDay(JournalModel.weekOf(start)));
    const prefs = journalPrefs();
    if (!prefs.weeks[start]) return;
    prefs.weeks[start].links = links;
    journalSavePrefs(prefs);
  });
}

// The week as seven dots, Monday first: filled where a day has an entry.
function journalWeekStrip(week, written, className, today = "") {
  const strip = journalEl("span", className);
  strip.setAttribute("aria-hidden", "true");
  for (const day of week.days) strip.append(journalEl("span", `${written.has(day) ? "on" : ""}${day > today && today ? " future" : ""}`.trim()));
  return strip;
}

// The home's one card for the review: on the week's last day, and for the week just ended.
function journalReviewCard(items, book, list, today) {
  const prefs = journalPrefs();
  const status = (start) => {
    const week = JournalModel.weekOf(start);
    const rec = prefs.weeks[start] || {};
    const note = JournalModel.reviewForWeek(items, book.id, journalWeekTitle(week), rec.noteId);
    const days = JournalModel.writtenDays(list, week);
    const done = JournalModel.doneInWeek(taskCalendarState.tasks, week);
    const focusMs = JournalModel.focusForWeek(focusState, week, Date.now()).totalMs;
    return { written: !!note && JournalModel.reviewHasWriting(note.text), dismissed: !!rec.dismissed,
      hasData: days.length > 0 || done.length > 0 || focusMs >= 60000, note, days, done, focusMs };
  };
  const due = JournalModel.reviewDue(today, status);
  if (!due) return null;
  const s = status(due.week.start);
  const card = journalEl("section", "journal-review");
  card.setAttribute("aria-label", "Weekly review");
  const title = journalEl("div", "journal-review-title");
  title.append(journalEl("strong", "", due.current ? "This week" : "Last week"), journalEl("small", "", journalWeekRange(due.week)));
  const strip = journalWeekStrip(due.week, new Set(s.days), "journal-week-strip journal-review-strip", today);
  const glanceLine = journalEl("p", "journal-review-glance", JournalModel.glance(s));
  const go = journalEl("button", "journal-review-go");
  go.type = "button";
  go.innerHTML = iconSvg("journal", 15);
  go.append(journalEl("span", "", s.note ? "Continue the review" : "Review the week"));
  go.addEventListener("click", () => journalOpenReview(due.week));
  card.append(title, strip, glanceLine, go);
  if (due.dismissable) {
    const skip = journalEl("button", "journal-review-skip", "Not this week");
    skip.type = "button";
    skip.title = "Hide this week's review card";
    skip.addEventListener("click", () => {
      const latest = journalPrefs();
      latest.weeks[due.week.start] = { ...(latest.weeks[due.week.start] || {}), dismissed: true };
      journalSavePrefs(latest);
      renderJournalHome();
    });
    card.append(skip);
  }
  return card;
}

// A review in the timeline: the week as dots where a day's date would be, your first answer.
function journalReviewRow(entry, list) {
  const week = journalReviewWeek(entry.note);
  const row = journalEl("button", "journal-row review");
  row.type = "button";
  row.dataset.entryId = entry.id;
  const when = journalEl("span", "journal-row-date");
  if (week) when.append(journalWeekStrip(week, new Set(JournalModel.writtenDays(list, week)), "journal-week-strip"));
  when.append(journalEl("small", "", "Week"));
  const line = journalEl("span", `journal-row-line${entry.line ? "" : " quiet"}`, entry.line || "No answers yet");
  const range = week ? `Week of ${journalWeekRange(week)}` : "Weekly review";
  const sub = journalEl("small", "journal-row-words", entry.words ? `${range} · ${entry.words.toLocaleString()} ${entry.words === 1 ? "word" : "words"}` : range);
  row.append(when, line, sub);
  row.addEventListener("click", () => (week ? journalOpenReview(week) : openNoteEditor(entry.note)));
  return row;
}
