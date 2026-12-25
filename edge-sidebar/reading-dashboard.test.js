const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("./reading-stats-model.js");
const P = require("./reading-percentile-model.js");
const D = require("./reading-dashboard.js");

const at = (day, h = 12) => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d, h).getTime(); };
const DAY = 86400000;

// ── Percentile model ──
test("daily-minutes percentile: bounds, monotonic, known points", () => {
  assert.ok(P.dailyPercentile(0) <= 50, "0 min sits in the middle of the 84% who read nothing");
  assert.equal(P.dailyPercentile(0.5), P.dailyPercentile(0), "under a minute a day counts as none");
  const p17 = P.dailyPercentile(17);
  assert.ok(p17 >= 84 && p17 <= 89, `17 min/day (the population mean) ≈ upper 80s, got ${p17}`);
  assert.ok(Math.abs(P.dailyPercentile(45) - 92) < 0.5, "the readers' median is the 84 + 16/2 = 92nd");
  let last = -1;
  for (let m = 0; m <= 1000; m += 5) { const p = P.dailyPercentile(m); assert.ok(p >= last && p >= 0 && p <= 99); last = p; }
  assert.equal(P.dailyPercentile(100000), 99, "capped: never more than top 1%");
  assert.ok(Math.abs(P.SIGMA - 1.31) < 0.01);
  // The model's population mean really is ~17 min (0.16 × median × e^(σ²/2)).
  assert.ok(Math.abs(0.16 * 45 * Math.exp(P.SIGMA ** 2 / 2) - 17) < 1e-9);
});

test("books-per-year percentile (Pew points) and pace", () => {
  assert.equal(P.booksPercentile(0), 13.5);
  assert.equal(P.booksPercentile(4), 50);
  assert.equal(P.booksPercentile(20), 84);
  assert.ok(P.booksPercentile(12) > P.booksPercentile(5));
  assert.equal(P.booksPercentile(10000), 99);
  let last = -1;
  for (let b = 0; b <= 300; b++) { const p = P.booksPercentile(b); assert.ok(p >= last); last = p; }
  const now = at("2026-10-24");
  assert.deepEqual(P.booksPerYear([now - 10 * DAY, now - 40 * DAY], now - 400 * DAY, now), { books: 2, pace: false });
  assert.deepEqual(P.booksPerYear([now - 10 * DAY, now - 40 * DAY], now - 73 * DAY, now), { books: 10, pace: true });
  assert.deepEqual(P.booksPerYear([now - DAY], now - 10 * DAY, now), { books: null, pace: true }, "too little history to say");
  assert.equal(P.topLabel(95.6), "Top 4%");
  assert.equal(P.topLabel(99.9), "Top 1%");
  assert.equal(P.topLabel(40), null);
  assert.equal(P.dailyLine(30), "Top 10% of readers by daily time (est.)");
  assert.equal(P.dailyLine(0), "");
  assert.equal(P.booksLine({ books: 20, pace: true }), "Top 16% by books a year at this pace (est.)");
  assert.equal(P.aheadOf(91), "still ahead of 9 in 10 people");
  assert.equal(P.aheadOf(70), "");
});

// ── Revisit ──
test("revisit: 3 a day, notes and older first, stable all day, never the same twice in a row", () => {
  const hl = [
    { id: "new", createdAt: at("2026-10-23"), note: "" },
    { id: "old", createdAt: at("2026-06-01"), note: "" },
    { id: "noted", createdAt: at("2026-10-01"), note: "Why?" },
    { id: "mid", createdAt: at("2026-09-01"), note: "" },
    { id: "x5", createdAt: at("2026-08-01"), note: "" },
    { id: "x6", createdAt: at("2026-07-01"), note: "" },
  ];
  let r = D.rotate(hl, null, "2026-10-20");
  assert.deepEqual(r.ids, ["noted", "old", "x6"]);
  assert.deepEqual(D.rotate(hl, r.slot, "2026-10-20").ids, r.ids, "same pick all day");
  const day2 = D.rotate(hl, r.slot, "2026-10-21");
  assert.equal(day2.ids.filter((id) => r.ids.includes(id)).length, 0, "nothing from yesterday's pick");
  assert.deepEqual(day2.ids, ["x5", "mid", "new"]);
  const day3 = D.rotate(hl, day2.slot, "2026-10-22");
  assert.ok(day3.ids.includes("noted"), "a once-shown highlight is due again after a day");
  for (const id of day3.ids) assert.ok(!day2.ids.includes(id));
  // Don't show again / keep showing.
  let slot = D.hide(day3.slot, "noted");
  assert.ok(!D.rotate(hl, slot, "2026-10-30").ids.includes("noted"));
  slot = D.keep(slot, "old");
  assert.equal(slot.seen.old.keep, true);
  // Two highlights only: they alternate rather than repeat.
  const two = hl.slice(0, 2);
  let a = D.rotate(two, null, "2026-10-01"), b = D.rotate(two, a.slot, "2026-10-02");
  assert.equal(a.ids.length, 2); assert.deepEqual(b.ids, []);
  assert.equal(D.rotate(two, b.slot, "2026-10-03").ids.length, 2);
});

test("a highlight rests longer after each showing", () => {
  const hl = [{ id: "a", createdAt: at("2026-01-01"), note: "n" }, { id: "b", createdAt: at("2026-01-02") }, { id: "c", createdAt: at("2026-01-03") }, { id: "d", createdAt: at("2026-01-04") }];
  const slot = { seen: { a: { n: 3, last: "2026-10-18" }, b: { n: 1, last: "2026-10-01" }, c: { n: 1, last: "2026-10-01" }, d: { n: 1, last: "2026-10-01" } }, hidden: {}, day: "2026-10-19", ids: [], prev: [] };
  // a: shown 3 times, interval 4 days, last 2 days ago → not due; the others are long overdue.
  assert.ok(!D.rotate(hl, slot, "2026-10-20", 3).ids.includes("a"));
  assert.ok(D.rotate(hl, slot, "2026-10-23", 4).ids[0] === "a" || D.rotate(hl, slot, "2026-10-23", 4).ids.includes("a"));
});

test("bookmark entries from the queue", () => {
  const e = D.bookmarkEntries([{ id: "i", title: "T", bookmarks: [{ id: "b1", snippet: "s", createdAt: 5 }] }, { id: "j" }]);
  assert.deepEqual(e.map((x) => [x.id, x.title, x.createdAt]), [["i:b1", "T", 5]]);
});

// ── Reminders ──
test("reminders: notes from 1–4 weeks ago not revisited, open questions, Franklin steps; max 5, interleaved", () => {
  const now = at("2026-10-24");
  const h = (id, daysAgo, extra = {}) => ({ id, itemId: "book", text: `quote ${id}`, note: "my note", createdAt: now - daysAgo * DAY, updatedAt: now - daysAgo * DAY, ...extra });
  const highlights = [h("fresh", 3), h("n10", 10), h("n20", 20), h("old", 40), h("plain", 12, { note: "" }), h("other", 15, { itemId: "seen" }), h("opened", 14), h("n21", 21)];
  const projects = [{ id: "p", title: "Free will", noteId: "note-p", questions: [{ id: "q1", text: "What is freedom?", status: "open", createdAt: 2 }, { id: "q0", text: "Done one", status: "answered" }, { id: "q2", text: "Is it compatible?", status: "open", createdAt: 1 }] }, { id: "arch", archived: true, questions: [{ id: "z", text: "no", status: "open" }] }];
  const copywork = [
    { id: "c1", copywork: { text: "A passage", title: "Book", hints: ["h1"], rebuild: "", days: ["2026-10-19"] } },
    { id: "c2", copywork: { text: "Fresh", hints: ["h"], rebuild: "", days: ["2026-10-23"] } },
    { id: "c3", copywork: { text: "Rebuilt", hints: ["h"], rebuild: "done", imitate: "", days: ["2026-10-20"] } },
  ];
  const list = D.reminders({ highlights, titles: { book: "Napoleon" }, lastSeen: { seen: "2026-10-20", book: "2026-09-01" }, opened: { opened: now - DAY }, projects, copywork, now });
  assert.equal(list.length, 5);
  assert.deepEqual(list.map((r) => r.kind), ["note", "question", "copywork", "note", "question"]);
  assert.equal(list[0].id, "n21");
  assert.equal(list[1].title, "Is it compatible?");
  assert.equal(list[1].noteId, "note-p");
  assert.match(list[2].title, /^Rebuild due/);
  assert.ok(!list.some((r) => ["fresh", "old", "plain", "other", "opened"].includes(r.id)));
  // Without projects (feature absent) it still works; skip leaves out what's resurfaced above.
  const none = D.reminders({ highlights, lastSeen: {}, skip: ["n21", "n20"], projects: null, copywork: [], now });
  assert.deepEqual(none.map((r) => r.id), ["other", "opened", "n10"]);
  const steps = D.reminders({ copywork, now });
  assert.deepEqual(steps.map((r) => r.id), ["c1:rebuild", "c3:imitate"]);
});

// ── Milestones ──
test("milestones: earned once with a date; the next one with what's left", () => {
  const now = at("2026-10-24");
  let m = D.milestones({ hours: 44, books: 1, highlights: 12, streak: 5 }, {}, now);
  assert.deepEqual(m.newly.sort(), ["book-1", "hours-10"]);
  assert.equal(m.earned.length, 2);
  assert.equal(m.next.id, "hours-50");
  assert.equal(m.next.left, "6 h to 50 hours");
  m = D.milestones({ hours: 30, books: 1, highlights: 12, streak: 6 }, m.earnedMap, now + DAY);
  assert.deepEqual(m.newly, []);
  assert.equal(m.earned.find((x) => x.id === "book-1").at, now, "keeps the earned date");
  assert.equal(m.next.left, "1 day to a 7-day streak");
  assert.equal(D.leftText(D.MILESTONES.find((x) => x.id === "highlights-100"), 88), "12 highlights to 100 highlights");
  assert.equal(D.leftText(D.MILESTONES.find((x) => x.id === "project-1"), 0), "1 project to first research project");
  // A milestone stays earned even if the number drops (a highlight deleted).
  assert.ok(D.milestones({ hours: 1 }, m.earnedMap, now).earned.some((x) => x.id === "book-1"));
});

// ── Headline, brief and today ──
test("headline: deterministic, celebratory first, honest for lighter weeks", () => {
  const h = 3600000;
  assert.equal(D.headline({ ms: 7 * h + 40 * 60000, bestIn: { weeks: 6, ever: false } }), "Your best week in 6 weeks — 7 h 40 min");
  assert.equal(D.headline({ ms: 7 * h, bestIn: { weeks: 6, ever: true } }), "Your best week yet — 7 h");
  assert.equal(D.headline({ ms: 2 * h, bestIn: { weeks: 1 }, newly: ["50 hours"] }), "Milestone: 50 hours — 2 h this week");
  assert.equal(D.headline({ ms: 2 * h, trend: { vsLast: 32 } }), "Up 32% on last week — 2 h");
  assert.equal(D.headline({ ms: 2 * h, trend: { vsLast: -40 }, percentile: 93 }), "A lighter week — 2 h, still ahead of 9 in 10 people");
  assert.equal(D.headline({ ms: 2 * h, trend: { vsLast: -40 }, percentile: 60 }), "A lighter week — 2 h");
  assert.equal(D.headline({ ms: 2 * h, trend: { vsLast: -40 }, partial: true }), "2 h of reading and listening so far");
  assert.equal(D.headline({ ms: 0, partial: true }), "A new week — open a book to start it");
  assert.equal(D.headline({ ms: 0, newly: ["First book finished"] }), "Milestone: First book finished");
  assert.equal(D.headline({ ms: 0, finished: 1 }), "A finish this week");
  assert.equal(D.changeLine({ vsLast: 32, vsAvg: -5 }), "▲ 32% on last week · ▼ 5% on your 4-week average");
});

test("weekly brief: due Sunday from 6pm (or the first open after), once per week; deterministic text", () => {
  assert.equal(D.briefWeekDue(new Date(2026, 9, 25, 17).getTime(), ""), "2026-10-12", "Sunday before 6pm: last week's");
  assert.equal(D.briefWeekDue(new Date(2026, 9, 25, 18, 5).getTime(), "2026-10-12"), "2026-10-19");
  assert.equal(D.briefWeekDue(new Date(2026, 9, 25, 20).getTime(), "2026-10-19"), "", "written once");
  assert.equal(D.briefWeekDue(new Date(2026, 9, 28, 9).getTime(), "2026-10-12"), "2026-10-19", "missed Sunday: the first open after");
  const summary = { readMs: 3 * 3600000, listenMs: 30 * 60000, activeDays: 5, paragraphs: 120, finished: [{ title: "Napoleon" }], top: [{ title: "Napoleon", ms: 2 * 3600000 }] };
  const text = D.briefText({ monday: "2026-10-19", summary, headline: "Your best week in 6 weeks — 3 h 30 min", change: "▲ 32% on last week", percentile: "Top 9% of readers by daily time (est.)", milestones: ["First book finished"], streak: 5, highlightsCount: 4,
    resurfaced: [{ highlight: { text: "Glory is fleeting", note: "But obscurity is forever" }, title: "Napoleon" }], questions: ["What is freedom? (Free will)"], nextUp: [{ title: "Meditations", line: "40% · 2 h left" }] });
  assert.equal(text, D.briefText({ monday: "2026-10-19", summary, headline: "Your best week in 6 weeks — 3 h 30 min", change: "▲ 32% on last week", percentile: "Top 9% of readers by daily time (est.)", milestones: ["First book finished"], streak: 5, highlightsCount: 4,
    resurfaced: [{ highlight: { text: "Glory is fleeting", note: "But obscurity is forever" }, title: "Napoleon" }], questions: ["What is freedom? (Free will)"], nextUp: [{ title: "Meditations", line: "40% · 2 h left" }] }));
  const lines = text.split("\n");
  assert.equal(lines[0], "# Reading brief · week of Oct 19");
  assert.equal(lines[2], "**Your best week in 6 weeks — 3 h 30 min**");
  for (const want of ["- ▲ 32% on last week", "- Top 9% of readers by daily time (est.)", "- Milestone: First book finished", "- 3 h reading · 30 min listening", "- Active 5 of 7 days · 5 days in a row",
    "- 120 paragraphs covered · 1 finished · 4 highlights", "## Finished", "- Napoleon", "> “Glory is fleeting”", "> Your note: But obscurity is forever", "## Open questions", "- Meditations · 40% · 2 h left"]) assert.ok(lines.includes(want), want);
});

test("Today's evening hook", () => {
  assert.equal(D.todayLabel({ ms: 78 * 60000, highlights: 4 }), "Read 1 h 18 min · 4 highlights");
  assert.equal(D.todayLabel({ ms: 20000, highlights: 1 }), "1 highlight");
  assert.equal(D.todayLabel({}), "");
  assert.equal(S.formatDuration(78 * 60000), "1 h 18 min");
});

// ── build(): the dashboard from seeded storage ──
function seeded() {
  const MIN = 60000;
  let read = null, items = null;
  // Last week (Oct 12–18): 1 h reading on two days. This week (Oct 19–): 2 h 30 min over four days.
  read = S.addReading(read, "book", at("2026-10-13", 9), at("2026-10-13", 9) + 30 * MIN, [0, 10]);
  read = S.addReading(read, "book", at("2026-10-15", 9), at("2026-10-15", 9) + 30 * MIN, [10, 20]);
  for (const day of ["2026-10-19", "2026-10-20", "2026-10-21"]) read = S.addReading(read, "book", at(day, 9), at(day, 9) + 40 * MIN, [20, 40]);
  items = S.addListenSpan(items, "art", at("2026-10-22", 8), at("2026-10-22", 8) + 30 * MIN);
  const listen = { days: { "2026-10-22": 30 * MIN } };
  const queue = [
    { id: "book", title: "Napoleon", source: "file", lengths: [100, 100, 100], index: 1, charIndex: 0, updatedAt: at("2026-10-21") },
    { id: "art", title: "An essay", status: "done", readAt: at("2026-10-22", 9), updatedAt: at("2026-10-22", 9), bookmarks: [{ id: "b1", index: 0, charIndex: 0, snippet: "Mark", createdAt: at("2026-10-02") }] },
  ];
  const highlights = [
    { id: "h1", itemId: "book", text: "Glory is fleeting", note: "obscurity is forever", index: 2, start: 0, createdAt: at("2026-10-05"), updatedAt: at("2026-10-05") },
    { id: "h2", itemId: "book", text: "Second", note: "", index: 3, start: 0, createdAt: at("2026-10-20"), updatedAt: at("2026-10-20") },
    { id: "h3", itemId: "art", text: "Third", note: "", index: 0, start: 0, createdAt: at("2026-10-23"), updatedAt: at("2026-10-23") },
  ];
  return { read, items, listen, queue, highlights, dash: { briefWeek: "2026-10-12" }, projects: null, copyworkNotes: [], copywork: { streak: 0, passages: 0 } };
}

test("build: this week's numbers, trend, percentile, milestones and today's picks from seeded stats", () => {
  const now = new Date(2026, 9, 23, 20).getTime(); // Friday evening
  const { view, dash, brief } = D.build(seeded(), now);
  assert.equal(view.week.ms, 150 * 60000);
  assert.equal(view.week.readMs, 120 * 60000);
  assert.equal(view.week.listenMs, 30 * 60000);
  assert.equal(view.week.activeDays, 4);
  assert.equal(view.week.paragraphs, 21);
  assert.deepEqual(view.week.top.map((t) => t.title), ["Napoleon", "An essay"]);
  assert.deepEqual(view.week.finished.map((q) => q.id), ["art"]);
  assert.equal(view.trend.vsLast, 150);
  assert.equal(view.change, "▲ 150% on your 4-week average", "the headline says last week; the line adds the average");
  assert.equal(view.streak, 4);
  assert.equal(view.highlightsThisWeek, 2);
  assert.match(view.headline, /^Up 150% on last week — 2 h 30 min$/);
  assert.match(view.percentileLine, /^Top \d+% of readers by daily time \(est\.\)$/);
  assert.equal(view.totals.articles, 1);
  assert.equal(Math.round(view.totals.hours * 60), 210);
  assert.ok(dash.weeks["2026-10-19"] && dash.weeks["2026-10-12"]);
  assert.equal(view.revisit.length, 3);
  assert.equal(view.revisit[0].highlight.id, "h1", "the one with a note, oldest, first");
  assert.equal(view.bookmark.mark.id, "b1");
  assert.equal(view.todayLabel, "1 highlight");
  assert.equal(view.nextUp[0].title, "Napoleon");
  assert.equal(brief, null, "Friday: no brief yet (last week's is written)");
});

test("build: the Sunday brief is due once, and its text opens with the headline", () => {
  const sunday = new Date(2026, 9, 25, 19).getTime();
  const first = D.build(seeded(), sunday);
  assert.ok(first.brief);
  assert.equal(first.brief.week, "2026-10-19");
  const lines = first.brief.text.split("\n");
  assert.equal(lines[0], "# Reading brief · week of Oct 19");
  assert.match(lines[2], /^\*\*Up 150% on last week — 2 h 30 min\*\*$/);
  assert.ok(lines.includes("## Highlights to revisit"));
  // After the panel writes it (briefWeek set), it isn't due again that week.
  const again = D.build({ ...seeded(), dash: { ...first.dash, briefWeek: "2026-10-19", briefs: { "2026-10-19": { noteId: "n1", headline: first.brief.headline } } } }, sunday + 3600000);
  assert.equal(again.brief, null);
  assert.equal(again.view.latestBrief.noteId, "n1");
  // An empty week gets no brief, and isn't asked about again.
  const empty = D.build({ queue: [], highlights: [], dash: { briefWeek: "2026-10-12" } }, sunday);
  assert.equal(empty.brief, null);
  assert.equal(empty.dash.briefWeek, "2026-10-19");
});

test("build: a beaten record and a new milestone are reported once", () => {
  const now = new Date(2026, 9, 23, 20).getTime();
  const data = seeded();
  data.dash = { ...data.dash, best: { week: { v: 60 * 60000, at: 1, key: "2026-10-12", newAt: null } }, earned: {} };
  const r = D.build(data, now);
  assert.ok(r.events.broken.includes("week"));
  assert.ok(r.view.newBest.includes("week"));
  const r2 = D.build({ ...data, dash: r.dash }, now + 60000);
  assert.deepEqual(r2.events.broken, []);
  assert.ok(r2.view.newBest.includes("week"), "the tag stays for the week");
  // A finished book earns "First book finished".
  const withBook = seeded();
  withBook.queue[0] = { ...withBook.queue[0], status: "done", readAt: now - 3600000 };
  const m = D.build(withBook, now);
  assert.ok(m.events.newly.includes("book-1"));
  assert.deepEqual(D.build({ ...withBook, dash: m.dash }, now).events.newly, []);
});
