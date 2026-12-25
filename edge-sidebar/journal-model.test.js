const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./journal-model.js");
const R = require("./day-rhythm-model.js");

const at = (day, h = 12, min = 0) => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d, h, min).getTime(); };
const note = (id, day, text, notebookId = "j", h = 21) => ({ id, kind: "note", notebookId, createdAt: at(day, h), text });

test("days move by the calendar; a month back skips dates that month doesn't have", () => {
  assert.equal(M.shiftDay("2026-03-01", -1), "2026-02-28");
  assert.equal(M.shiftMonth("2026-11-10", -1), "2026-10-10");
  assert.equal(M.shiftMonth("2026-11-10", -12), "2025-11-10");
  assert.equal(M.shiftMonth("2026-03-31", -1), null);
  assert.equal(M.isJournalName(" journal "), true);
  assert.equal(M.isJournalName("Journals"), false);
});

test("the first line skips the date, the done list and Tomorrow, and drops Markdown", () => {
  const text = R.reflectionText({ dateLabel: "Tuesday, November 10", done: [{ title: "Ship it", actualMs: 0 }] })
    .replace("## How did today go?\n", "## How did today go?\n**Calm** day, [walked](https://x.y) a lot.\n");
  assert.equal(M.firstLine(text), "Calm day, walked a lot.");
  assert.equal(M.firstLine(R.reflectionText({ dateLabel: "x" })), "");
  assert.equal(M.firstLine("# Ideas\n> - a *quoted* thought"), "a quoted thought");
  assert.equal(M.firstLine("![Image](note-image:abc)\n---\nAfter the picture"), "After the picture");
  assert.equal(M.words("# Title\nOne two\n- [ ] three"), 3);
  assert.equal(M.excerpt(text), "Calm day, walked a lot.");
  assert.equal(M.excerpt("# D\nOne.\n\n> Two.\n## Tomorrow\n- [ ] Not this"), "One.\nTwo.");
  assert.equal(M.excerpt("# D\nalpha beta gamma", 12), "alpha beta…");
});

test("entries are the Journal's notes, newest first, with their day", () => {
  const notes = [note("a", "2026-11-08", "# Sun\nRest."), note("b", "2026-11-10", "# Tue\nWork."), note("c", "2026-11-10", "x", "other"), { id: "d", kind: "text", notebookId: "j", createdAt: at("2026-11-09"), text: "copy" }];
  assert.deepEqual(M.entries(notes, "j").map((e) => [e.id, e.day, e.line]), [["b", "2026-11-10", "Work."], ["a", "2026-11-08", "Rest."]]);
  assert.deepEqual(M.entries(notes, null), []);
});

test("a day has one entry: the linked reflection, else the first Journal note shaped like one that day", () => {
  const notes = [note("quick", "2026-11-10", "just a thought", "j", 9), note("late", "2026-11-10", "# Tue\n## How did today go?\nb", "j", 22),
    note("early", "2026-11-10", "# Tue\n## Done today\n- [x] a", "j", 20), note("y", "2026-11-09", "# Mon")];
  assert.equal(M.entryForDay(notes, "j", "2026-11-10").id, "early");
  assert.equal(M.entryForDay(notes, "j", "2026-11-10", "y").id, "y");
  assert.equal(M.entryForDay(notes, "j", "2026-11-10", "gone").id, "early");
  assert.equal(M.entryForDay(notes, "j", "2026-11-11"), null);
});

test("a note that only starts with a heading is never taken for today's entry", () => {
  const ideas = note("ideas", "2026-11-10", "# Ideas for the launch\n- a waitlist\n## Pricing\nmaybe $9", "j", 8);
  assert.equal(M.entryForDay([ideas], "j", "2026-11-10"), null);
  // A copied older entry pasted under a plain heading isn't one either unless it has the sections.
  assert.equal(M.entryForDay([note("copy", "2026-11-10", "# Notes from Monday\nGood day.", "j", 8)], "j", "2026-11-10"), null);
  const real = note("real", "2026-11-10", R.reflectionText({ dateLabel: "Tuesday, November 10" }), "j", 21);
  assert.equal(M.entryForDay([ideas, real], "j", "2026-11-10").id, "real");
});

test("the caret lands under How did today go?, after what's already written", () => {
  const fresh = R.reflectionText({ dateLabel: "D" });
  const place = M.writingCaret(fresh);
  assert.equal(place.text, fresh);
  assert.equal(fresh.slice(0, place.caret).split("\n").at(-2), "## How did today go?");
  assert.equal(M.hasWriting(fresh), false);
  const written = fresh.replace("## How did today go?\n", "## How did today go?\nGood day.\nMore.\n");
  assert.deepEqual(M.writingCaret(written), { text: written, caret: written.indexOf("More.") + 5 });
  assert.equal(M.hasWriting(written), true);
  assert.deepEqual(M.writingCaret("# Other\nText"), { text: "# Other\nText", caret: "# Other\nText".length });
  assert.deepEqual(M.writingCaret("# D\n## How did today go?"), { text: "# D\n## How did today go?\n", caret: 25 });
});

test("the caret never continues a quote or a list: it goes on a new paragraph after it", () => {
  const typeAt = ({ text, caret }, typed) => text.slice(0, caret) + typed + text.slice(caret);
  // A quote's "— Title" line right before Tomorrow: a blank line and a writing line are added.
  const quoted = "# D\n## How did today go?\n> Victory belongs to the most persevering.\n> — *Napoleon*\n## Tomorrow\n- [ ] ";
  let place = M.writingCaret(quoted);
  assert.equal(typeAt(place, "Quiet day."), "# D\n## How did today go?\n> Victory belongs to the most persevering.\n> — *Napoleon*\n\nQuiet day.\n## Tomorrow\n- [ ] ");
  // Blank lines already there are used, not added again.
  const spaced = "# D\n## How did today go?\n- Focused 45m on X\n\n\n## Tomorrow";
  place = M.writingCaret(spaced);
  assert.equal(place.text, spaced);
  assert.equal(typeAt(place, "Then."), "# D\n## How did today go?\n- Focused 45m on X\n\nThen.\n## Tomorrow");
  // One blank line after a list item: one more is added for the writing line.
  place = M.writingCaret("## How did today go?\n1. First\n\n## Tomorrow");
  assert.equal(typeAt(place, "x"), "## How did today go?\n1. First\n\nx\n## Tomorrow");
  // At the end of the note.
  assert.equal(typeAt(M.writingCaret("## How did today go?\n- [x] done"), "y"), "## How did today go?\n- [x] done\n\ny");
  assert.equal(M.hasWriting("# Other\nText"), true);
});

test("looking back: a week, a month and a year ago, only days with words", () => {
  const notes = [note("w", "2026-11-03", "# Tue\nA week back."), note("m", "2026-10-10", R.reflectionText({ dateLabel: "x" })), note("y", "2025-11-10", "# Mon\nA year back.")];
  const list = M.entries(notes, "j");
  assert.deepEqual(M.lookBack(list, "2026-11-10").map((b) => [b.label, b.entry.id]), [["A week ago", "w"], ["A year ago", "y"]]);
  assert.deepEqual(M.lookBack([], "2026-11-10"), []);
});

test("five weeks, Monday first, ending with this week", () => {
  const weeks = M.calendar(["2026-11-09", "2026-10-06"], "2026-11-10");
  assert.equal(weeks.length, 5);
  assert.equal(weeks[0][0].day, "2026-10-12");
  assert.equal(weeks[4][0].day, "2026-11-09");
  assert.equal(weeks[4][0].written, true);
  assert.equal(weeks[4][1].today, true);
  assert.equal(weeks[4][2].future, true);
  assert.equal(weeks.flat().filter((d) => d.written).length, 1);
});

test("focus by task: the day's rounds and the running one, cut at midnight", () => {
  const day = "2026-11-10";
  const state = { phase: "focus", rounds: [
    { taskId: "t1", finishedAt: at(day, 10), intervals: [[at(day, 9), at(day, 9, 45)]] },
    { taskId: null, finishedAt: at(day, 0, 20), intervals: [[at("2026-11-09", 23, 50), at(day, 0, 20)]] },
    { taskId: "t1", finishedAt: at("2026-11-09", 15), intervals: [[at("2026-11-09", 14), at("2026-11-09", 15)]] },
  ], focus: { taskId: "t2", intervals: [], startedAt: at(day, 20) } };
  const f = M.focusByTask(state, day, at(day, 20, 30));
  assert.deepEqual(f.tasks.map((t) => [t.taskId, t.ms / 60000]), [["t1", 45], ["t2", 30], [null, 20]]);
  assert.equal(f.rounds, 2);
  assert.equal(f.totalMs, 95 * 60000);
});

test("pieces drop in as plain Markdown, and know when they're already in the entry", () => {
  const p = M.pieces({
    focus: [{ taskId: "t1", title: "Write *newsletter*", ms: 45 * 60000 }, { taskId: null, ms: 20 * 60000 }, { taskId: "t3", title: "Tiny", ms: 30000 }],
    reading: [{ id: "b1", title: "Napoleon", readMs: 42 * 60000, listenMs: 18 * 60000 }, { id: "b2", title: "Essay", readMs: 0, listenMs: 25 * 60000 }, { id: "b3", title: "Skim", readMs: 20000, listenMs: 0 }],
    highlights: [{ id: "h1", text: "Victory belongs to the most persevering.", title: "Napoleon", createdAt: 2 }],
    bookmarks: [{ id: "k1", snippet: "Glory is fleeting.", label: "", title: "Napoleon", createdAt: 3 }],
  });
  assert.deepEqual(p.map((x) => x.markdown), [
    "- Focused 45m on Write newsletter",
    "- Focused 20m",
    "- Read *Napoleon* for 42m and listened for 18m",
    "- Listened to *Essay* for 25m",
    "> Victory belongs to the most persevering.\n> — *Napoleon*\n",
    "> Glory is fleeting.\n> — *Napoleon*\n",
  ]);
  assert.deepEqual(p.map((x) => x.kind), ["focus", "focus", "read", "listen", "highlight", "bookmark"]);
  assert.equal(p[2].sub, "Read 42m · listened 18m");
  const text = `# D\n## How did today go?\n${p[0].markdown}\n${p[4].markdown}`;
  assert.deepEqual(p.map((x) => M.inEntry(text, x)), [true, false, false, false, true, false]);
});

test("the question fits the day and holds still all day", () => {
  assert.deepEqual(M.questionKinds({ day: "2026-11-10" }), ["scattered"]);
  assert.deepEqual(M.questionKinds({ day: "2026-11-10", focusMs: 3 * 3600000, highlights: 2, readMs: 40 * 60000 }), ["highlight", "reading", "deep"]);
  assert.deepEqual(M.questionKinds({ day: "2026-11-08", focusMs: 0, done: 1 }), ["rest"]);
  assert.deepEqual(M.questionKinds({ day: "2026-11-10", focusMs: 40 * 60000, done: 2 }), ["any"]);
  const q = M.question({ day: "2026-11-10", done: 6 });
  assert.equal(q.kind, "many");
  assert.ok(M.QUESTIONS.many.includes(q.text));
  assert.deepEqual(M.question({ day: "2026-11-10", done: 6 }), q);
  for (const set of Object.values(M.QUESTIONS)) for (const text of set) assert.match(text, /\?$/);
});

// ── The weekly review ──
const T = require("./task-calendar-model.js");
const week = (day) => M.weekOf(day);

test("a review's week is the Today calendar's week, across a month end and a year end", () => {
  for (const day of ["2026-11-10", "2026-11-15", "2026-10-29", "2026-11-01", "2026-12-31", "2027-01-03", "2028-02-29"]) {
    assert.deepEqual(week(day).days, T.week({ tasks: [] }, day).map((d) => d.date), day);
  }
  assert.deepEqual([week("2026-10-29").start, week("2026-10-29").end], ["2026-10-26", "2026-11-01"]);
  assert.deepEqual([week("2026-12-31").start, week("2026-12-31").end], ["2026-12-28", "2027-01-03"]);
  assert.deepEqual([week("2027-01-03").start, week("2027-01-04").start], ["2026-12-28", "2027-01-04"]);
});

test("the home offers a review on the week's last day, and the week just ended until written or dismissed", () => {
  const status = (map) => (start) => ({ hasData: true, ...(map[start] || {}) });
  const sun = M.reviewDue("2026-11-15", status({}));
  assert.deepEqual([sun.week.start, sun.current, sun.dismissable], ["2026-11-09", true, false]);
  assert.equal(M.reviewDue("2026-11-15", status({ "2026-11-09": { written: true } })), null);
  // Monday to Saturday after: last week's, until it's written or dismissed.
  for (const day of ["2026-11-16", "2026-11-21"]) {
    const due = M.reviewDue(day, status({}));
    assert.deepEqual([due.week.start, due.current, due.dismissable], ["2026-11-09", false, true]);
  }
  assert.equal(M.reviewDue("2026-11-17", status({ "2026-11-09": { dismissed: true } })), null);
  assert.equal(M.reviewDue("2026-11-17", status({ "2026-11-09": { written: true } })), null);
  // Mid-week with last week's done: quiet. A week with nothing in it isn't offered.
  assert.equal(M.reviewDue("2026-11-11", status({ "2026-11-02": { written: true } })), null);
  assert.equal(M.reviewDue("2026-11-15", () => ({ hasData: false })), null);
  // Across the year end: Sunday Jan 3 2027 closes the week of Dec 28.
  assert.equal(M.reviewDue("2027-01-03", status({})).week.start, "2026-12-28");
  assert.equal(M.reviewDue("2027-01-05", status({})).week.end, "2027-01-03");
});

const seededWeek = () => {
  const w = week("2026-11-11");
  const notes = [note("mon", "2026-11-09", "# Monday\n## How did today go?\nWalked by the river; the plan finally clicked.\n## Tomorrow\n- [ ] Call Leanne 9am\n- [x] Send invoice"),
    note("wed", "2026-11-11", "# Wednesday\n## How did today go?\nTrời mưa cả ngày, nhưng viết được nhiều.\n## Tomorrow\n- [ ] Draft onboarding email\n- [ ] Call Leanne 9am"),
    note("sun", "2026-11-15", "# Sunday\n## How did today go?\nRest.\n## Tomorrow\n- [ ] Plan the sprint"),
    note("prev", "2026-11-08", "# Last Sunday\n## How did today go?\nOld week.")];
  const tasks = [
    { id: "t1", title: "Launch page", status: "done", completedAt: at("2026-11-10", 17) },
    { id: "t2", title: "Write chapter 3", status: "done", completedAt: at("2026-11-15", 23, 59) },
    { id: "t3", title: "Before the week", status: "done", completedAt: at("2026-11-08", 23, 59) },
    { id: "t4", title: "After the week", status: "done", completedAt: at("2026-11-16", 0, 1) },
    { id: "t5", title: "Draft onboarding email", status: "todo", completedAt: null },
    { id: "t6", title: "Send invoice", status: "todo", completedAt: null }];
  const focus = { rounds: [
    { taskId: "t1", finishedAt: at("2026-11-09", 10), intervals: [[at("2026-11-09", 9), at("2026-11-09", 10)]] },
    { taskId: "t1", finishedAt: at("2026-11-12", 15), intervals: [[at("2026-11-12", 14), at("2026-11-12", 15, 30)]] },
    { taskId: null, finishedAt: at("2026-11-09", 0, 20), intervals: [[at("2026-11-08", 23, 40), at("2026-11-09", 0, 20)]] },
    { taskId: "t2", finishedAt: at("2026-11-16", 0, 30), intervals: [[at("2026-11-15", 23, 30), at("2026-11-16", 0, 30)]] }] };
  return { w, notes, tasks, focus };
};

test("the week's numbers: days written, focus in total and by task, tasks done — cut at the week's edges", () => {
  const { w, notes, tasks, focus } = seededWeek();
  const list = M.entries(notes, "j");
  assert.deepEqual(M.writtenDays(list, w), ["2026-11-09", "2026-11-11", "2026-11-15"]);
  const f = M.focusForWeek(focus, w, at("2026-11-20"));
  // t1: 60 + 90; t2: Sunday 23:30 to midnight only; no task: from midnight Monday only.
  assert.deepEqual(f.tasks.map((t) => [t.taskId, t.ms / 60000]), [["t1", 150], ["t2", 30], [null, 20]]);
  assert.equal(f.totalMs, 200 * 60000);
  assert.deepEqual(M.doneInWeek(tasks, w).map((t) => t.id), ["t1", "t2"]);
  assert.equal(M.glance({ days: M.writtenDays(list, w), focusMs: f.totalMs, done: M.doneInWeek(tasks, w) }), "3 days written · 3h 20m focused · 2 tasks done");
  // An empty week, and a week with one entry.
  const empty = week("2026-11-23");
  assert.deepEqual(M.writtenDays(list, empty), []);
  assert.equal(M.focusForWeek(focus, empty).totalMs, 0);
  assert.deepEqual(M.doneInWeek(tasks, empty), []);
  assert.equal(M.glance({}), "");
  assert.equal(M.glance({ days: M.writtenDays(list, week("2026-11-08")), focusMs: 0, done: [] }), "1 day written");
  assert.deepEqual(M.readingForWeek([{ items: { b1: { read: 30 * 60000, listen: 0 } } }, { items: { b1: { read: 40 * 60000, listen: 50000 }, b2: { read: 50000, listen: 0 } } }], (id) => id.toUpperCase()),
    [{ id: "b1", title: "B1", readMs: 70 * 60000, listenMs: 50000 }]);
});

test("Tomorrow lines that never became done tasks: once each, not the week's last day, not ticked or done", () => {
  const { w, notes, tasks } = seededWeek();
  const lines = [];
  for (const n of notes) for (const l of R.tomorrowLines(n.text)) lines.push({ day: M.dayKey(n.createdAt), text: l.text, checked: l.checked, title: l.text.replace(/ 9am$/, "") });
  lines.find((l) => l.text === "Draft onboarding email").taskId = "t5";
  const open = M.stillOpen(lines, tasks, w);
  assert.deepEqual(open, [{ text: "Draft onboarding email", day: "2026-11-11", taskId: "t5" }, { text: "Call Leanne 9am", day: "2026-11-11", taskId: null }]);
  // Done later by title: it drops out. Ticked in the note: it drops out even with its task open.
  assert.deepEqual(M.stillOpen(lines, [...tasks, { id: "t9", title: "call leanne", status: "done", completedAt: at("2026-11-12") }], w).map((o) => o.text), ["Draft onboarding email"]);
  assert.deepEqual(M.stillOpen([], tasks, w), []);
});

const draftData = () => ({ title: "Week of November 9",
  days: [{ day: "2026-11-09", label: "Mon", line: "Walked by the river." }, { day: "2026-11-11", label: "Wed", line: "Trời mưa cả ngày, nhưng viết được nhiều." }],
  focus: [{ title: "Launch page", ms: 150 * 60000 }, { title: "", ms: 20 * 60000 }, { title: "Tiny", ms: 30000 }], focusMs: 170 * 60000,
  done: [{ title: "Launch page" }, { title: "Write *chapter* 3" }],
  reading: [{ title: "Napoleon: A Life", readMs: 70 * 60000, listenMs: 25 * 60000 }],
  saved: [{ text: "Victory belongs to the most persevering.", title: "Napoleon: A Life", words: "why I keep going", link: "chrome-extension://abc/reader.html?item=bk1&p=2&c=0", linkLabel: "Open in Reader", createdAt: 1 }],
  open: [{ text: "Call Leanne 9am", label: "Wed" }] });

test("the draft: the week at a glance, what you read, saved and wrote, what's still open, then three questions", () => {
  const text = M.reviewText(draftData());
  assert.equal(text, [
    "# Week of November 9", "",
    "2 days written · 2h 50m focused · 2 tasks done", "",
    "## Focus", "- 2h 30m on Launch page", "- 20m with no task chosen", "",
    "## Done", "- Launch page", "- Write chapter 3", "",
    "## Read and listened", "- Read *Napoleon: A Life* for 1h 10m and listened for 25m", "",
    "## In your words", "- **Mon** Walked by the river.", "- **Wed** Trời mưa cả ngày, nhưng viết được nhiều.", "",
    "## Saved", "> Victory belongs to the most persevering.", "> — *Napoleon: A Life*, “why I keep going” · [Open in Reader](chrome-extension://abc/reader.html?item=bk1&p=2&c=0)", "",
    "## Still open", "- Call Leanne 9am (Wed)", "",
    "## What went well?", "", "",
    "## What got in the way?", "", "",
    "## What matters most next week?", "", "",
    "## Next week", "- [ ] "].join("\n"));
  assert.equal(M.isReview(text), true);
  assert.equal(M.reviewHasWriting(text), false);
  // The caret: on the empty line under the first question.
  const { text: placed, caret } = M.reviewCaret(text);
  assert.equal(placed, text);
  assert.equal(text.slice(0, caret).split("\n").at(-2), "## What went well?");
  // An empty week: no empty sections, just the questions.
  assert.equal(M.reviewText({ title: "Week of November 23" }), "# Week of November 23\n\n## What went well?\n\n\n## What got in the way?\n\n\n## What matters most next week?\n\n\n## Next week\n- [ ] ");
  // More than eight done, more than five tasks focused on: the rest are counted.
  const many = M.reviewBlock({ done: Array.from({ length: 10 }, (_, i) => ({ title: `T${i}` })), focus: Array.from({ length: 7 }, (_, i) => ({ title: `F${i}`, ms: 60 * 60000 })) });
  assert.ok(many.includes("- and 3 more") && many.includes("- 2h on 2 more tasks"), many.join("\n"));
});

test("a review is never a day's entry, and a day's entry is never a review", () => {
  const review = M.reviewText(draftData());
  const typedDone = review.replace("## What went well?\n", "## Done today\n- [x] typed by hand\n## What went well?\n");
  const day = R.reflectionText({ dateLabel: "Sunday, November 15", done: [{ title: "Ship", actualMs: 0 }] });
  const notes = [note("rev", "2026-11-15", typedDone, "j", 9), note("rev2", "2026-11-15", review, "j", 10)];
  assert.equal(M.entryForDay(notes, "j", "2026-11-15"), null);
  assert.equal(M.entryForDay([...notes, note("day", "2026-11-15", day, "j", 21)], "j", "2026-11-15").id, "day");
  assert.equal(M.isReview(day), false);
  assert.equal(M.isReview("# Week of planning ideas\n- a list"), false);
  assert.equal(M.reviewForWeek([note("day", "2026-11-15", day)], "j", "Week of November 9"), null);
  // Found by its title; another week's review isn't taken; the linked note wins.
  const other = note("other", "2026-11-16", M.reviewText({ title: "Week of November 16" }));
  const found = M.reviewForWeek([other, note("rev", "2026-11-16", review), note("day", "2026-11-15", day)], "j", "Week of November 9");
  assert.equal(found.id, "rev");
  assert.equal(M.reviewForWeek([other], "j", "Week of November 9", "other").id, "other");
  // The timeline, look-back and the five weeks see a review for what it is.
  const list = M.entries([note("rev", "2026-11-15", review.replace("## What went well?\n", "## What went well?\nThe launch.\n"), "j", 22), note("d", "2026-11-15", day)], "j");
  assert.deepEqual(list.map((e) => [e.id, e.review, e.line, e.words]), [["rev", true, "The launch.", 2], ["d", false, "", 1]]);
  assert.deepEqual(M.writtenDays(list, week("2026-11-15")), ["2026-11-15"]);
  assert.deepEqual(M.lookBack(list, "2026-11-22"), []);
});

test("refreshing the draft never touches what you typed", () => {
  const data = draftData();
  const block = M.reviewBlock(data);
  const first = M.reviewText(data);
  const known = [M.blockPrint(block)];
  assert.equal(M.draftPrint(first), known[0]);
  const answered = first.replace("## What went well?\n", "## What went well?\nTrời mưa, nhưng tuần này tốt.\n").replace("- [ ] ", "- [ ] Ship v3 thứ hai");
  // New facts: the drafted part is redrawn, the answers stay word for word.
  const fresh = M.reviewBlock({ ...data, done: [...data.done, { title: "Sunday chore" }], open: [] });
  const refreshed = M.refreshReview(answered, fresh, known);
  assert.ok(refreshed.includes("- Sunday chore") && !refreshed.includes("## Still open"));
  assert.ok(refreshed.includes("## What went well?\nTrời mưa, nhưng tuần này tốt.\n") && refreshed.endsWith("## Next week\n- [ ] Ship v3 thứ hai"));
  assert.equal(M.reviewHasWriting(answered), true);
  // Typed into the drafted part: it's yours now, and nothing is redrawn.
  const touched = answered.replace("- Launch page\n", "- Launch page (finally!)\n");
  assert.equal(M.refreshReview(touched, fresh, known), touched);
  assert.equal(M.refreshReview(answered, fresh, []), answered);
  // A line in Next week counts as writing; an empty checkbox doesn't.
  assert.equal(M.reviewHasWriting(M.reviewText({ title: "Week of x" })), false);
  assert.equal(M.reviewHasWriting(M.carryInto(M.reviewText({ title: "Week of x" }), "Call Leanne")), true);
  // The caret goes to the first question not yet answered.
  const { caret } = M.reviewCaret(answered);
  assert.equal(answered.slice(0, caret).split("\n").at(-2), "## What got in the way?");
});

test("carrying a line takes the empty checkbox in Next week, then goes after the last one", () => {
  const text = M.reviewText(draftData());
  const once = M.carryInto(text, "Call Leanne 9am");
  assert.ok(once.endsWith("## Next week\n- [ ] Call Leanne 9am"));
  const twice = M.carryInto(once + "\n", "Gọi cho Lan");
  assert.ok(twice.endsWith("## Next week\n- [ ] Call Leanne 9am\n- [ ] Gọi cho Lan\n"), JSON.stringify(twice.slice(-60)));
  assert.deepEqual(M.nextWeekTexts(twice), ["Call Leanne 9am", "Gọi cho Lan"]);
  assert.equal(M.carried(twice, "gọi cho lan"), true);
  assert.equal(M.carried(text, "Call Leanne 9am"), false);
  // With a fresh draft (the old one untouched), Still open drops the carried line in the same edit.
  const block = M.reviewBlock({ ...draftData(), open: [] });
  const both = M.carryInto(text, "Call Leanne 9am", block);
  assert.ok(!both.includes("## Still open") && both.endsWith("- [ ] Call Leanne 9am"));
  // No Next week section (deleted by hand): it comes back at the end.
  assert.ok(M.carryInto("# Week of x\n## What went well?\nGood.\n\n", "A").endsWith("Good.\n\n## Next week\n- [ ] A"));
  // Next week's lines are the Tomorrow step's input: same parsing, its own heading.
  assert.deepEqual(R.tomorrowLines(once, M.NEXT_WEEK), [{ text: "Call Leanne 9am", checked: false }]);
  assert.deepEqual(R.tomorrowLines(once), []);
});
