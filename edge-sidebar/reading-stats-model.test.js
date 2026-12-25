const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("./reading-stats-model.js");

const at = (day, h = 12, m = 0) => { const [y, mo, d] = day.split("-").map(Number); return new Date(y, mo - 1, d, h, m).getTime(); };
const MIN = 60000;

test("active vs idle: only time up to two minutes after the last activity counts, never when hidden", () => {
  const t0 = at("2026-10-20", 10);
  assert.equal(S.activeMs(t0, t0 + 15000, t0, true), 15000);                 // just scrolled
  assert.equal(S.activeMs(t0 + 110000, t0 + 125000, t0, true), 10000);        // idle limit lands mid-tick
  assert.equal(S.activeMs(t0 + 130000, t0 + 145000, t0, true), 0);            // walked away
  assert.equal(S.activeMs(t0, t0 + 15000, t0, false), 0);                     // tab hidden or not focused
  assert.equal(S.activeMs(t0, t0, t0, true), 0);
});

test("paragraph ranges merge and count", () => {
  let r = S.addRange([], 5, 9);
  r = S.addRange(r, 10, 12);       // touching joins
  r = S.addRange(r, 20, 20);
  assert.deepEqual(r, [[5, 12], [20, 20]]);
  assert.equal(S.rangeCount(r), 9);
  assert.deepEqual(S.addRange(r, 1, 30), [[1, 30]]);
});

test("reading time per item per day splits at midnight; sessions carry across pages within five minutes", () => {
  let s = S.addReading(null, "a", at("2026-10-20", 23, 50), at("2026-10-21", 0, 10), [3, 7]);
  assert.equal(s.days["2026-10-20"].items.a.ms, 10 * MIN);
  assert.equal(s.days["2026-10-21"].items.a.ms, 10 * MIN);
  assert.deepEqual(s.days["2026-10-21"].items.a.p, [[3, 7]]);
  s = S.addReading(s, "b", at("2026-10-21", 0, 13), at("2026-10-21", 0, 20)); // a 3 min gap: same session
  assert.equal(s.cur.ms, 27 * MIN);
  assert.equal(s.days["2026-10-21"].s, 27 * MIN);
  s = S.addReading(s, "b", at("2026-10-21", 1, 0), at("2026-10-21", 1, 5));   // 40 min later: new session
  assert.equal(s.cur.ms, 5 * MIN);
  assert.equal(s.days["2026-10-21"].s, 27 * MIN);
  // Old days go.
  s = S.addReading(s, "a", at("2027-01-10"), at("2027-01-10") + MIN);
  assert.equal(s.days["2026-10-20"], undefined);
});

test("listening per item (worker) and the dashboard's week from seeded stats", () => {
  const monday = "2026-10-19";
  const read = S.addReading(S.addReading(null, "book", at("2026-10-19", 9), at("2026-10-19", 9, 40), [0, 30]), "art", at("2026-10-21", 9), at("2026-10-21", 9, 20), [0, 9]);
  const items = S.addListenSpan(null, "book", at("2026-10-20", 8), at("2026-10-20", 8, 30));
  const listen = { days: { "2026-10-20": 30 * MIN, "2026-10-22": 15 * MIN } }; // Listen's own totals (incl. an item before per-item counting)
  const queue = [{ id: "book", title: "Napoleon" }, { id: "art", title: "An article", status: "done", readAt: at("2026-10-21", 9, 21) }, { id: "old", title: "Old", status: "done", readAt: at("2026-10-01") }];
  const w = S.weekSummary({ read, listen, items }, monday, queue, "2026-10-22");
  assert.equal(w.readMs, 60 * MIN);
  assert.equal(w.listenMs, 45 * MIN);
  assert.equal(w.ms, 105 * MIN);
  assert.equal(w.activeDays, 4);
  assert.deepEqual(w.days.map((d) => d.active), [true, true, true, true, false, false, false]);
  assert.equal(w.days[6].future, true);
  assert.equal(w.paragraphs, 41);
  assert.deepEqual(w.top.map((t) => [t.title, t.ms / MIN]), [["Napoleon", 70], ["An article", 20]]);
  assert.deepEqual(w.finished.map((q) => q.id), ["art"]);
  assert.equal(S.streak({ read, listen, items }, "2026-10-22"), 4);
  assert.equal(S.streak({ read, listen, items }, "2026-10-23"), 4);   // today empty so far: still alive
  assert.equal(S.streak({ read, listen, items }, "2026-10-24"), 0);
  assert.equal(S.longestStreak({ read, listen, items }, "2026-10-24"), 4);
});

test("weekly roll-up never shrinks; trends against last week and the 4-week average", () => {
  const now = at("2026-10-22");
  const read = S.addReading(null, "a", at("2026-10-20", 9), at("2026-10-20", 10));
  let weeks = S.rollWeeks({ "2026-10-19": { readMs: 3 * 3600000, listenMs: 0 }, "2026-10-12": { readMs: 0, listenMs: 30 * MIN } }, { read, listen: null, items: null }, now);
  assert.equal(weeks["2026-10-19"].readMs, 3 * 3600000, "the stored, bigger total stays");
  weeks = { ...weeks, "2026-10-12": { readMs: 0, listenMs: 2 * 3600000 }, "2026-10-05": { readMs: 3600000, listenMs: 0 } };
  const t = S.trend(weeks, "2026-10-19");
  assert.equal(t.vsLast, 50);
  assert.equal(t.avg4Ms, 1.5 * 3600000);             // only weeks since the first one recorded count
  assert.equal(t.vsAvg, 100);
  assert.equal(t.spark.length, 12);
  assert.equal(t.spark[11], 3 * 3600000);
  assert.equal(S.changeText(32), "▲ 32% on last week");
  assert.equal(S.changeText(-12), "▼ 12% on last week");
  assert.equal(S.changeText(0), "Same as last week");
  assert.equal(S.changeText(null), "");
});

test("best week in N weeks", () => {
  const h = 3600000;
  const weeks = { "2026-08-31": { readMs: 9 * h }, "2026-09-07": { readMs: 2 * h }, "2026-09-14": { readMs: 3 * h }, "2026-09-21": { readMs: 1 * h }, "2026-09-28": { readMs: 4 * h }, "2026-10-05": { readMs: 2 * h }, "2026-10-12": { readMs: 3 * h }, "2026-10-19": { readMs: 5 * h } };
  assert.deepEqual(S.bestIn(weeks, "2026-10-19"), { weeks: 7, ever: false });
  assert.deepEqual(S.bestIn({ ...weeks, "2026-10-19": { readMs: 10 * h } }, "2026-10-19"), { weeks: 8, ever: true });
  assert.deepEqual(S.bestIn({ ...weeks, "2026-10-19": { readMs: 1 * h } }, "2026-10-19"), { weeks: 1, ever: false });
});

test("personal bests: the first record isn't a 'new best'; beating it is, once per week/run/day", () => {
  const now = at("2026-10-22");
  let r = S.updateBests(null, { streak: 3, streakKey: "2026-10-20", weekMs: 5 * MIN, week: "2026-10-19", session: 20 * MIN, sessionDay: "2026-10-22" }, now);
  assert.deepEqual(r.broken, []);
  assert.equal(S.isNewBest(r.best.week, now), false);
  const later = at("2026-10-29");
  r = S.updateBests(r.best, { streak: 4, streakKey: "2026-10-26", weekMs: 9 * MIN, week: "2026-10-26", session: 10 * MIN, sessionDay: "2026-10-29" }, later);
  assert.deepEqual(r.broken.sort(), ["streak", "week"]);
  assert.equal(S.isNewBest(r.best.week, later), true);
  assert.equal(S.isNewBest(r.best.week, later + 8 * 86400000), false);
  r = S.updateBests(r.best, { streak: 5, streakKey: "2026-10-26", weekMs: 12 * MIN, week: "2026-10-26" }, later + 86400000);
  assert.deepEqual(r.broken, [], "the same run and week growing isn't beaten again");
  assert.equal(r.best.week.v, 12 * MIN);
  assert.equal(r.best.week.newAt, later);
});

test("durations", () => {
  assert.equal(S.formatDuration(78 * MIN), "1 h 18 min");
  assert.equal(S.formatDuration(120 * MIN), "2 h");
  assert.equal(S.formatDuration(45 * MIN), "45 min");
  assert.equal(S.formatDuration(10000), "under a minute");
  assert.equal(S.shortDuration(78 * MIN), "1h 18m");
});
