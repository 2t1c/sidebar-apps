// The journal: one Markdown note per day in the "Journal" notebook. This file is the pure part:
// which note is a day's entry, the first line a timeline shows, what to resurface from a week,
// a month and a year ago, the five-week picture of written days, the day's facts as pieces that
// drop into the entry as plain Markdown, and a question chosen from those facts.
// Used by panel/journal.js, panel/rhythm.js and journal-model.test.js. No storage, no clock of its own.
const JournalModel = (() => {
  const NOTEBOOK = "Journal";
  const HEAD_WRITE = "## How did today go?";
  const pad = (n) => String(n).padStart(2, "0");
  function dayKey(time) { const d = new Date(time); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function dayStart(day) { const [y, m, d] = String(day).split("-").map(Number); return new Date(y, m - 1, d).getTime(); }
  function shiftDay(day, n) { const [y, m, d] = String(day).split("-").map(Number); return dayKey(new Date(y, m - 1, d + n).getTime()); }
  // The same date n months away, or null when that month has no such day (no "a month ago" on Mar 31).
  function shiftMonth(day, n) {
    const [y, m, d] = String(day).split("-").map(Number);
    const at = new Date(y, m - 1 + n, d);
    return at.getDate() === d ? dayKey(at.getTime()) : null;
  }
  const isJournalName = (name) => /^journal$/i.test(String(name || "").trim());
  function minutes(ms) {
    const total = Math.round(ms / 60000);
    if (total < 60) return `${total}m`;
    return `${Math.floor(total / 60)}h${total % 60 ? ` ${total % 60}m` : ""}`;
  }
  const oneLine = (text) => String(text || "").replace(/\s+/g, " ").trim();
  // A title inside *…* must not carry Markdown of its own.
  const cleanTitle = (title) => oneLine(String(title || "").replace(/[*_`[\]#]/g, "")) || "Untitled";

  // ── Entries ──
  const isHeading = (line) => /^\s{0,3}#{1,6}\s+/.test(line);
  // The sections the reflection fills in by itself; the timeline looks past them for your words.
  const AUTO_SECTION = /^\s{0,3}#{1,6}\s+(done today|tomorrow|ngày mai)\s*$/i;
  function plainLine(line) {
    return oneLine(line
      .replace(/^\s*(>\s?)+/, "")
      .replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s*)?/, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|\*|_|`)/g, ""));
  }
  // The first thing you wrote: not a heading, not the done list or Tomorrow, not an image or a rule.
  function firstLine(text) {
    let skipping = false;
    for (const raw of String(text || "").replace(/\r\n?/g, "\n").split("\n")) {
      if (isHeading(raw)) { skipping = AUTO_SECTION.test(raw); continue; }
      if (skipping) continue;
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(raw) || /^\s*!\[/.test(raw)) continue;
      const line = plainLine(raw);
      if (line) return line;
    }
    return "";
  }
  // What you wrote, as plain lines for reading in place (the done list and Tomorrow left out).
  function excerpt(text, max = 600) {
    const out = [];
    let skipping = false, length = 0;
    for (const raw of String(text || "").replace(/\r\n?/g, "\n").split("\n")) {
      if (isHeading(raw)) { skipping = AUTO_SECTION.test(raw); continue; }
      if (skipping || /^\s*!\[/.test(raw)) continue;
      const line = plainLine(raw);
      if (!line) continue;
      if (length + line.length > max) { out.push(line.slice(0, Math.max(0, max - length)).replace(/\s+\S*$/, "") + "…"); break; }
      out.push(line);
      length += line.length;
    }
    return out.join("\n");
  }
  function words(text) {
    const plain = String(text || "").split("\n").filter((line) => !isHeading(line)).map(plainLine).join(" ");
    return plain ? plain.split(/\s+/).filter(Boolean).length : 0;
  }
  const isEntry = (note, journalId) => !!note && note.kind === "note" && !!journalId && note.notebookId === journalId;
  // Every note in the Journal, newest first, with its day and first line. A weekly review is marked
  // (review: true) and its line and words are your answers, not the drafted part.
  function entries(notes, journalId) {
    return (notes || []).filter((note) => isEntry(note, journalId))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((note) => {
        const review = isReview(note.text);
        const own = review ? reviewAnswers(note.text) : note.text;
        return { id: note.id, day: dayKey(note.createdAt), line: firstLine(own), words: words(own), review, note };
      });
  }
  // A day's entry: the note the evening reflection made (when it still exists), otherwise the
  // earliest Journal note written that day with the reflection's shape (a "# " date line and a
  // "## How did today go?" or "## Done today" section). Any other note ("# Ideas for the launch")
  // is left alone, and today's entry is made beside it. Never two entries for one day.
  const REFLECTION_SECTION = /^\s{0,3}##\s+(how did today go\?|done today)\s*$/im;
  // A weekly review is never a day's entry, even if "## Done today" is typed into it.
  const isReflection = (text) => /^\s{0,3}#\s+\S/.test(String(text || "")) && REFLECTION_SECTION.test(String(text || "")) && !isReview(text);
  function entryForDay(notes, journalId, day, linkedId = null) {
    const list = notes || [];
    const linked = linkedId && list.find((note) => note.id === linkedId && note.kind === "note");
    if (linked) return linked;
    return list.filter((note) => isEntry(note, journalId) && dayKey(note.createdAt) === day && isReflection(note.text))
      .sort((a, b) => a.createdAt - b.createdAt)[0] || null;
  }
  // A line that typing must not continue: a quote (and its "— Title" line) or a list item.
  const isBlockLine = (line) => /^\s{0,3}(>|[-*+]\s|\d+\.\s)/.test(line);
  // Where the caret goes when an entry opens, as { text, caret }: the end of what you've written
  // under "How did today go?", or the empty line under it; the end of the note when it has no such
  // section. When what's written there ends in a quote or a list, the caret goes on a fresh line
  // after one blank line (added to text when missing), so what you type is a new paragraph.
  function writingCaret(input, heading = HEAD_WRITE) {
    const source = String(input || "");
    const lines = source.split("\n");
    const at = lines.findIndex((line) => line.trim() === heading);
    if (at < 0) return { text: source, caret: source.length };
    let end = at + 1;
    while (end < lines.length && !isHeading(lines[end])) end++;
    let last = -1;
    for (let i = at + 1; i < end; i++) if (lines[i].trim()) last = i;
    const offsetOf = (index) => lines.slice(0, index).reduce((n, line) => n + line.length + 1, 0);
    if (last < 0) {
      if (at + 1 < lines.length && !isHeading(lines[at + 1])) return { text: source, caret: offsetOf(at + 1) };
      lines.splice(at + 1, 0, "");
      return { text: lines.join("\n"), caret: offsetOf(at + 1) };
    }
    if (!isBlockLine(lines[last])) return { text: source, caret: offsetOf(last) + lines[last].length };
    // Two empty lines after the quote or list: the blank between, then the line to write on.
    let empty = 0;
    while (last + 1 + empty < end && !lines[last + 1 + empty].trim()) empty++;
    for (let i = empty; i < 2; i++) lines.splice(last + 1, 0, "");
    return { text: lines.join("\n"), caret: offsetOf(last + 2) };
  }
  // Has anything been written under "How did today go?" (or anywhere, for an entry without it)?
  function hasWriting(text) {
    const source = String(text || "");
    const lines = source.split("\n");
    const at = lines.findIndex((line) => line.trim() === HEAD_WRITE);
    if (at < 0) return !!firstLine(source);
    for (let i = at + 1; i < lines.length && !isHeading(lines[i]); i++) if (lines[i].trim()) return true;
    return false;
  }

  // ── Looking back ──
  // What you wrote a week, a month and a year ago today; only days with words in them.
  function lookBack(list, today) {
    const spans = [["A week ago", shiftDay(today, -7)], ["A month ago", shiftMonth(today, -1)], ["A year ago", shiftMonth(today, -12)]];
    const out = [];
    for (const [label, day] of spans) {
      if (!day) continue;
      const entry = (list || []).filter((e) => !e.review && e.day === day && e.line).at(-1);
      if (entry && !out.some((o) => o.entry.id === entry.id)) out.push({ label, day, entry });
    }
    return out;
  }
  // Five weeks, Monday first, ending with this week: which days have an entry.
  function calendar(writtenDays, today, weeks = 5) {
    const written = new Set(writtenDays || []);
    const [y, m, d] = today.split("-").map(Number);
    const monday = dayKey(new Date(y, m - 1, d - ((new Date(y, m - 1, d).getDay() + 6) % 7)).getTime());
    const first = shiftDay(monday, -7 * (weeks - 1));
    return Array.from({ length: weeks }, (_, w) => Array.from({ length: 7 }, (_, i) => {
      const day = shiftDay(first, w * 7 + i);
      return { day, written: written.has(day), today: day === today, future: day > today };
    }));
  }

  // ── The day's facts ──
  // Focus time on the day by task: finished rounds plus the one running now, cut at midnight.
  function focusByTask(state, day, now = Date.now()) {
    const from = dayStart(day), to = dayStart(shiftDay(day, 1));
    const byTask = new Map();
    let rounds = 0;
    const add = (taskId, intervals) => {
      let ms = 0;
      for (const [a, b] of intervals || []) ms += Math.max(0, Math.min(b, to) - Math.max(a, from));
      if (ms <= 0) return;
      const key = taskId || "";
      byTask.set(key, (byTask.get(key) || 0) + ms);
    };
    for (const round of (state && state.rounds) || []) {
      add(round.taskId, round.intervals);
      if (round.finishedAt >= from && round.finishedAt < to) rounds++;
    }
    const live = state && state.focus;
    if (live && state.phase === "focus") add(live.taskId, (live.intervals || []).concat(live.startedAt !== null && live.startedAt !== undefined ? [[live.startedAt, Math.max(live.startedAt, now)]] : []));
    const tasks = [...byTask].map(([taskId, ms]) => ({ taskId: taskId || null, ms })).sort((a, b) => b.ms - a.ms);
    return { tasks, totalMs: tasks.reduce((n, t) => n + t.ms, 0), rounds };
  }

  const quote = (text) => String(text || "").replace(/\r\n?/g, "\n").split("\n").map((line) => line.trim()).filter(Boolean).map((line) => `> ${line}`).join("\n");
  const keyOf = (text) => oneLine(text).slice(0, 80);
  // Each fact as a piece: what the tray shows (label, sub) and the plain Markdown it drops in.
  // key: the text that says the piece is already in the entry.
  function pieces({ focus = [], reading = [], highlights = [], bookmarks = [] } = {}) {
    const out = [];
    for (const f of focus) {
      if (f.ms < 60000) continue;
      const line = f.title ? `Focused ${minutes(f.ms)} on ${cleanTitle(f.title)}` : `Focused ${minutes(f.ms)}`;
      out.push({ id: `focus:${f.taskId || "none"}`, kind: "focus", label: f.title ? `${minutes(f.ms)} on ${oneLine(f.title)}` : `${minutes(f.ms)} of focus`,
        sub: f.title ? "Focus" : "Focus, no task chosen", markdown: `- ${line}`, key: line });
    }
    for (const r of reading) {
      const read = r.readMs >= 60000, listened = r.listenMs >= 60000;
      if (!read && !listened) continue;
      const title = `*${cleanTitle(r.title)}*`;
      const line = read && listened ? `Read ${title} for ${minutes(r.readMs)} and listened for ${minutes(r.listenMs)}`
        : read ? `Read ${title} for ${minutes(r.readMs)}` : `Listened to ${title} for ${minutes(r.listenMs)}`;
      const sub = [read ? `Read ${minutes(r.readMs)}` : "", listened ? `listened ${minutes(r.listenMs)}` : ""].filter(Boolean).join(" · ");
      out.push({ id: `read:${r.id}`, kind: listened && !read ? "listen" : "read", label: oneLine(r.title) || "Untitled", sub: sub.charAt(0).toUpperCase() + sub.slice(1),
        markdown: `- ${line}`, key: line });
    }
    for (const h of [...highlights].sort((a, b) => a.createdAt - b.createdAt)) {
      if (!oneLine(h.text)) continue;
      out.push({ id: `hl:${h.id}`, kind: "highlight", label: oneLine(h.text), sub: oneLine(h.title) || "Highlight",
        markdown: `${quote(h.text)}\n> — *${cleanTitle(h.title)}*\n`, key: keyOf(h.text.split("\n")[0]) });
    }
    for (const b of [...bookmarks].sort((a, b) => a.createdAt - b.createdAt)) {
      const text = oneLine(b.snippet);
      if (!text) continue;
      const label = oneLine(b.label);
      out.push({ id: `bm:${b.id}`, kind: "bookmark", label: label || text, sub: `Bookmark · ${oneLine(b.title) || "Untitled"}`,
        markdown: `${quote(text)}\n> — *${cleanTitle(b.title)}*${label ? `, “${label.replace(/[*_`]/g, "")}”` : ""}\n`, key: keyOf(text) });
    }
    return out;
  }
  const inEntry = (text, piece) => !!piece.key && oneLine(text).includes(oneLine(piece.key));

  // ── A question that fits the day ──
  const QUESTIONS = {
    highlight: ["Which line you saved today is still with you, and why?", "What did the passage you marked today make you think of?"],
    reading: ["What idea from today's reading do you want to keep?", "What would you tell a friend about what you read today?"],
    deep: ["What made the long stretch of focus possible today?", "What did today's deep work move forward?"],
    many: ["Of everything you finished today, what mattered most?", "Which of today's wins would you gladly repeat?"],
    scattered: ["What pulled at your attention today?", "What would have made today feel lighter?"],
    rest: ["What did you do today just for yourself?", "What filled you back up today?"],
    any: ["What do you want to remember about today?", "What surprised you today?", "Given today again, what would you do differently?"],
  };
  function hash(text) { let h = 2166136261; for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
  // The kinds of day the facts describe; the day picks one, so the question holds still all day.
  function questionKinds({ focusMs = 0, done = 0, readMs = 0, listenMs = 0, highlights = 0, day = "" } = {}) {
    const kinds = [];
    if (highlights > 0) kinds.push("highlight");
    if (readMs + listenMs >= 30 * 60000) kinds.push("reading");
    if (focusMs >= 120 * 60000) kinds.push("deep");
    if (done >= 5) kinds.push("many");
    const weekday = day ? new Date(dayStart(day)).getDay() : 1;
    if ((weekday === 0 || weekday === 6) && focusMs < 30 * 60000) kinds.push("rest");
    if (!kinds.length && focusMs < 15 * 60000 && done === 0) kinds.push("scattered");
    return kinds.length ? kinds : ["any"];
  }
  function question(facts = {}) {
    const kinds = questionKinds(facts);
    const kind = kinds[hash(facts.day || "") % kinds.length];
    const set = QUESTIONS[kind];
    return { kind, text: set[hash(`${facts.day || ""}:${kind}`) % set.length] };
  }

  // ── The weekly review ──
  // One note a week in the Journal, drafted from what you already did. A week is the Today calendar's
  // week (TaskCalendarModel.week: Monday to Sunday), never a definition of its own.
  // Its shape: a "# Week of …" first line and at least one of its own sections (below). It never has
  // the day's "How did today go?", so the two can't be taken for each other.
  //   # Week of November 9
  //   (drafted: the glance line and the sections that have something in them)
  //   ## What went well?        ← your answers, never touched
  //   ## What got in the way?
  //   ## What matters most next week?
  //   ## Next week              ← checkboxes: they become tasks the way Tomorrow lines do
  const HEAD_NEXT = "## Next week";
  const REVIEW_QUESTIONS = ["## What went well?", "## What got in the way?", "## What matters most next week?"];
  const ANSWER_HEADS = [...REVIEW_QUESTIONS, HEAD_NEXT];
  const NEXT_WEEK = /^\s{0,3}#{1,6}\s+next week\s*$/i;
  const REVIEW_TITLE = /^\s{0,3}#\s+week of\s+\S/i;
  const REVIEW_SECTION = /^\s{0,3}##\s+(focus|done|read and listened|in your words|saved|still open|next week|what went well\?|what got in the way\?|what matters most next week\?)\s*$/im;
  function isReview(text) {
    const source = String(text || "");
    return REVIEW_TITLE.test(source.split("\n", 1)[0]) && REVIEW_SECTION.test(source);
  }
  const taskModel = () => (typeof TaskCalendarModel !== "undefined" ? TaskCalendarModel : require("./task-calendar-model.js"));
  function weekOf(day) {
    const days = taskModel().week({ tasks: [] }, day).map((d) => d.date);
    return { start: days[0], end: days[6], days };
  }
  const inWeek = (week, day) => !!day && day >= week.start && day <= week.end;

  // Which week's review the home shows: on the week's last day, this week's until it's written;
  // the rest of the time, the week just ended until it's written or dismissed. Weeks with nothing in
  // them aren't offered. status(weekStart) → { written, dismissed, hasData }.
  function reviewDue(today, status) {
    const week = weekOf(today);
    if (today === week.end) {
      const s = status(week.start) || {};
      return s.written || !s.hasData ? null : { week, current: true, dismissable: false };
    }
    const last = weekOf(shiftDay(week.start, -1));
    const s = status(last.start) || {};
    return s.written || s.dismissed || !s.hasData ? null : { week: last, current: false, dismissable: true };
  }

  // A week's review: the note linked to it, else the earliest Journal note shaped like a review
  // whose first line is that week's title.
  function reviewForWeek(notes, journalId, title, linkedId = null) {
    const list = notes || [];
    const linked = linkedId && list.find((note) => note.id === linkedId && note.kind === "note");
    if (linked) return linked;
    const head = `# ${title}`.trim();
    return list.filter((note) => isEntry(note, journalId) && isReview(note.text) && String(note.text).split("\n", 1)[0].trim() === head)
      .sort((a, b) => a.createdAt - b.createdAt)[0] || null;
  }

  // ── The week's facts ──
  // Focus over the week's days, by task (the same counting as a day's: rounds cut at midnight).
  function focusForWeek(state, week, now = Date.now()) {
    const byTask = new Map();
    for (const day of week.days) for (const t of focusByTask(state, day, now).tasks) byTask.set(t.taskId || "", (byTask.get(t.taskId || "") || 0) + t.ms);
    const tasks = [...byTask].map(([taskId, ms]) => ({ taskId: taskId || null, ms })).sort((a, b) => b.ms - a.ms);
    return { tasks, totalMs: tasks.reduce((n, t) => n + t.ms, 0) };
  }
  // Tasks finished during the week, in the order they were finished.
  function doneInWeek(tasks, week) {
    return (tasks || []).filter((task) => task && task.status === "done" && task.completedAt && inWeek(week, dayKey(task.completedAt)))
      .sort((a, b) => a.completedAt - b.completedAt);
  }
  // Days of the week with a day's entry (reviews don't count).
  function writtenDays(list, week) {
    return [...new Set((list || []).filter((e) => !e.review && inWeek(week, e.day)).map((e) => e.day))].sort();
  }
  // Reading and listening per item over the week. perDay: [{ items: { id: { read, listen } } }] (ReadingStatsModel.dayTotals).
  function readingForWeek(perDay, titleOf = () => "") {
    const byId = new Map();
    for (const day of perDay || []) for (const [id, ms] of Object.entries((day && day.items) || {})) {
      const sum = byId.get(id) || { readMs: 0, listenMs: 0 };
      sum.readMs += (ms && ms.read) || 0;
      sum.listenMs += (ms && ms.listen) || 0;
      byId.set(id, sum);
    }
    return [...byId].map(([id, ms]) => ({ id, title: titleOf(id), ...ms }))
      .filter((r) => r.readMs >= 60000 || r.listenMs >= 60000)
      .sort((a, b) => (b.readMs + b.listenMs) - (a.readMs + a.listenMs));
  }
  // A few of the week's saved passages: the ones you wrote something on first, then the newest;
  // shown in the order you saved them. Each: { text, title, words (your note or label), link, linkLabel, createdAt }.
  function savedForWeek(list, week, max = 3) {
    const picked = (list || []).filter((s) => s && oneLine(s.text) && inWeek(week, dayKey(s.createdAt)))
      .sort((a, b) => (!!oneLine(b.words) - !!oneLine(a.words)) || b.createdAt - a.createdAt).slice(0, max);
    return picked.sort((a, b) => a.createdAt - b.createdAt);
  }

  // Tomorrow lines from the week's entries that never became done tasks.
  // lines: [{ day, text, title, checked, taskId }] (day: the entry's; title: the task title the line
  // makes; taskId: the task it made, when known). A line counts as done when it's ticked, its task is
  // done, or a task with its title was finished after it was written. Lines written on the week's
  // last day plan the next week, so they're left out. A line written on several days counts once,
  // with its latest day. taskId comes back only while that task is still open.
  function stillOpen(lines, tasks, week) {
    const norm = (s) => oneLine(s).toLowerCase();
    const byId = new Map((tasks || []).map((t) => [t.id, t]));
    const out = new Map();
    for (const line of [...(lines || [])].sort((a, b) => a.day.localeCompare(b.day))) {
      if (!oneLine(line.text) || line.day < week.start || line.day >= week.end) continue;
      const key = norm(line.title || line.text);
      const task = line.taskId ? byId.get(line.taskId) : null;
      const since = dayStart(line.day);
      const done = line.checked || (task && task.status === "done")
        || (tasks || []).some((t) => t.status === "done" && norm(t.title) === key && t.completedAt >= since);
      out.delete(key);
      if (!done) out.set(key, { text: oneLine(line.text), day: line.day, taskId: task && task.status === "todo" ? task.id : null });
    }
    return [...out.values()];
  }

  // ── The draft ──
  const clip = (text, max) => { const line = oneLine(text); return line.length > max ? line.slice(0, max).replace(/\s+\S*$/, "") + "…" : line; };
  const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
  // The line under the title: days written · focus · tasks done (each only when there is some).
  function glance({ days = [], focusMs = 0, done = [] } = {}) {
    return [days.length ? `${plural(days.length, "day")} written` : "", focusMs >= 60000 ? `${minutes(focusMs)} focused` : "",
      done.length ? `${plural(done.length, "task")} done` : ""].filter(Boolean).join(" · ");
  }
  // The drafted part, as lines after the title (a blank line first, one before the questions).
  // data: { days: [{ day, label, line }], focus: [{ title, ms }], focusMs, done: [{ title }],
  //   reading: [{ title, readMs, listenMs }], saved: [...savedForWeek], open: [{ text, label }] }
  // Sections with nothing in them are left out.
  function reviewBlock(data = {}) {
    const out = [""];
    const section = (head, lines) => { if (lines.length) out.push(head, ...lines, ""); };
    const top = glance(data);
    if (top) out.push(top, "");
    const focus = (data.focus || []).filter((f) => f.ms >= 60000);
    const shown = focus.slice(0, 5).map((f) => f.title ? `- ${minutes(f.ms)} on ${cleanTitle(f.title)}` : `- ${minutes(f.ms)} with no task chosen`);
    const rest = focus.slice(5);
    if (rest.length) shown.push(`- ${minutes(rest.reduce((n, f) => n + f.ms, 0))} on ${plural(rest.length, "more task")}`);
    section("## Focus", shown);
    const done = (data.done || []).map((t) => `- ${cleanTitle(t.title)}`);
    section("## Done", done.length > 8 ? [...done.slice(0, 7), `- and ${(done.length - 7).toLocaleString("en-US")} more`] : done);
    section("## Read and listened", (data.reading || []).map((r) => {
      const read = r.readMs >= 60000, listened = r.listenMs >= 60000, title = `*${cleanTitle(r.title)}*`;
      return `- ${read && listened ? `Read ${title} for ${minutes(r.readMs)} and listened for ${minutes(r.listenMs)}` : read ? `Read ${title} for ${minutes(r.readMs)}` : `Listened to ${title} for ${minutes(r.listenMs)}`}`;
    }));
    section("## In your words", (data.days || []).filter((d) => oneLine(d.line)).map((d) => `- **${d.label}** ${clip(d.line, 160)}`));
    const saved = [];
    for (const s of data.saved || []) {
      if (saved.length) saved.push("");
      const words = clip(s.words, 160).replace(/[*_`]/g, "");
      saved.push(quote(clip(s.text, 280)), `> — *${cleanTitle(s.title)}*${words ? `, “${words}”` : ""}${s.link ? ` · [${s.linkLabel || "Open"}](${s.link})` : ""}`);
    }
    section("## Saved", saved);
    section("## Still open", (data.open || []).map((o) => `- ${o.text}${o.label ? ` (${o.label})` : ""}`));
    return out;
  }
  // A new review: the title, the draft, the questions and Next week.
  function reviewText(data = {}) {
    const answers = REVIEW_QUESTIONS.flatMap((head) => [head, "", ""]);
    return [`# ${data.title || "Week"}`, ...reviewBlock(data), ...answers, HEAD_NEXT, "- [ ] "].join("\n");
  }
  // Where the drafted part ends: the first of the review's own answer headings.
  function answersAt(lines) { return lines.findIndex((line) => ANSWER_HEADS.includes(line.trim())); }
  function reviewAnswers(text) {
    const lines = String(text || "").split("\n");
    const at = answersAt(lines);
    return at < 0 ? lines.slice(1).join("\n") : lines.slice(at).join("\n");
  }
  // The drafted part's fingerprint: refreshing replaces it only while it is exactly as the app last
  // wrote it (known: fingerprints of the drafts written). What you type anywhere stays.
  function draftPrint(text) {
    const lines = String(text || "").split("\n");
    const at = answersAt(lines);
    return at < 1 ? null : hash(lines.slice(1, at).join("\n"));
  }
  const blockPrint = (block) => hash(block.join("\n"));
  function refreshReview(text, block, known = []) {
    const lines = String(text || "").split("\n");
    const at = answersAt(lines);
    const print = draftPrint(text);
    if (print === null || !known.includes(print)) return String(text || "");
    return [lines[0], ...block, ...lines.slice(at)].join("\n");
  }
  // Have you written anything: an answer, or a line under Next week.
  function reviewHasWriting(text) {
    const lines = String(text || "").split("\n");
    const at = answersAt(lines);
    if (at < 0) return false;
    return lines.slice(at).some((line) => !isHeading(line) && line.trim() && !/^\s{0,3}[-*+]\s+\[[ xX]\]\s*$/.test(line));
  }
  // The caret: in the first question you haven't answered (after what's there), else the first.
  function reviewCaret(text) {
    const source = String(text || "");
    const lines = source.split("\n");
    for (const head of REVIEW_QUESTIONS) {
      const at = lines.findIndex((line) => line.trim() === head);
      if (at < 0) continue;
      let i = at + 1;
      while (i < lines.length && !isHeading(lines[i]) && !lines[i].trim()) i++;
      if (i >= lines.length || isHeading(lines[i])) return writingCaret(source, head);
    }
    return lines.some((line) => line.trim() === REVIEW_QUESTIONS[0]) ? writingCaret(source, REVIEW_QUESTIONS[0]) : { text: source, caret: source.length };
  }
  // The text of the Next week checkboxes (filled ones), for "already carried".
  function nextWeekTexts(text) {
    const lines = String(text || "").split("\n");
    const at = lines.findIndex((line) => NEXT_WEEK.test(line));
    const out = [];
    for (let i = at + 1; at >= 0 && i < lines.length && !isHeading(lines[i]); i++) {
      const m = /^\s{0,3}[-*+]\s+\[[ xX]\]\s*(.*)$/.exec(lines[i]);
      if (m && m[1].trim()) out.push(oneLine(m[1]));
    }
    return out;
  }
  const carried = (text, line) => nextWeekTexts(text).some((t) => t.toLowerCase() === oneLine(line).toLowerCase());
  // Carry a line into Next week: it takes the first empty checkbox there, or goes after the last
  // item; the section is added at the end when it's missing. block: a fresh draft to put in place
  // of the drafted part (only when it is still as the app wrote it), or null to leave it.
  function carryInto(text, line, block = null) {
    let lines = String(text || "").split("\n");
    if (block) { const at = answersAt(lines); if (at > 0) lines = [lines[0], ...block, ...lines.slice(at)]; }
    const item = `- [ ] ${oneLine(line)}`;
    const at = lines.findIndex((l) => NEXT_WEEK.test(l));
    if (at < 0) {
      while (lines.length && !lines.at(-1).trim()) lines.pop();
      return [...lines, "", HEAD_NEXT, item].join("\n");
    }
    let end = at + 1;
    while (end < lines.length && !isHeading(lines[end])) end++;
    const empty = lines.slice(at + 1, end).findIndex((l) => /^\s{0,3}[-*+]\s+\[ \]\s*$/.test(l));
    if (empty >= 0) lines[at + 1 + empty] = item;
    else {
      let last = at;
      for (let i = at + 1; i < end; i++) if (lines[i].trim()) last = i;
      lines.splice(last + 1, 0, item);
    }
    return lines.join("\n");
  }

  return { NOTEBOOK, HEAD_WRITE, HEAD_NEXT, NEXT_WEEK, REVIEW_QUESTIONS, QUESTIONS, dayKey, dayStart, shiftDay, shiftMonth, isJournalName, minutes, cleanTitle, firstLine, excerpt, words, entries,
    entryForDay, writingCaret, hasWriting, lookBack, calendar, focusByTask, pieces, inEntry, questionKinds, question,
    isReview, weekOf, reviewDue, reviewForWeek, focusForWeek, doneInWeek, writtenDays, readingForWeek, savedForWeek, stillOpen,
    glance, reviewBlock, reviewText, reviewAnswers, draftPrint, blockPrint, refreshReview, reviewHasWriting, reviewCaret, nextWeekTexts, carried, carryInto };
})();
if (typeof module !== "undefined") module.exports = JournalModel;
