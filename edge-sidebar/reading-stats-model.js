// Reading and listening time for the Reading dashboard. Pure; used by the Reader (reader-reading.js),
// the worker (listen-player.js counts listening per item), the side panel (panel/reading.js) and tests.
// Stored compactly in storage.local:
//   reading_stats_v1 (Reader pages): { days: { "YYYY-MM-DD": { items: { id: { ms, p: [[a, b]] } }, s } }, cur }
//     ms: active reading time; p: paragraph ranges you had on screen while active; s: the day's longest session.
//   listen_items_v1 (worker):         { days: { "YYYY-MM-DD": { items: { id: ms }, s } }, cur }
//     listening per item, beside Listen's own per-day total (listen_stats_v1, listen-model.js).
//   cur: { last, ms } the session going on: active time with no gap over SESSION_GAP, so a new Reader
//     page (a reload, the next chapter) carries on the same session.
// Days older than KEEP_DAYS go; weekly totals are rolled up for good by panel/reading.js (rollWeeks).
// `var`: see listen-model.js.
var ReadingStatsModel = (() => {
  const READ_KEY = "reading_stats_v1";
  const LISTEN_ITEMS_KEY = "listen_items_v1";
  const IDLE_MS = 120000;      // reading counts until two minutes after the last scroll, turn or selection
  const SESSION_GAP = 300000;  // a pause over five minutes starts a new session
  const KEEP_DAYS = 63;        // nine weeks: this week, last week and a four-week average with room to spare
  const ACTIVE_DAY_MS = 60000; // a day counts (dots, streak) from one minute

  const pad2 = (n) => String(n).padStart(2, "0");
  function dayKey(t) { const d = new Date(t); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
  function dayStart(day) { const [y, m, d] = String(day).split("-").map(Number); return new Date(y, m - 1, d).getTime(); }
  // Day by day through the calendar (not ±24 h steps, which drift on daylight-saving days).
  function shiftDay(day, n) { const [y, m, d] = String(day).split("-").map(Number); return dayKey(new Date(y, m - 1, d + n).getTime()); }
  const daysBetween = (a, b) => Math.round((dayStart(b) - dayStart(a)) / 86400000);
  // The week starts on Monday (as Listen's "This week").
  function mondayOf(t) { const d = new Date(t); return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime()); }
  const weekDays = (monday) => Array.from({ length: 7 }, (_, i) => shiftDay(monday, i));

  // ── Tracking (the Reader) ──
  // Time between two ticks that counts as reading: the page was visible and focused, and only up to
  // IDLE_MS after the last activity (an open page you walked away from stops counting).
  function activeMs(lastTick, now, lastActivity, visible = true, idleMs = IDLE_MS) {
    if (!visible || !(now > lastTick)) return 0;
    return Math.max(0, Math.min(now, lastActivity + idleMs) - lastTick);
  }
  // Merge [a, b] into sorted, non-overlapping ranges (touching ones join).
  function addRange(ranges, a, b) {
    if (!Number.isFinite(a)) return ranges || [];
    if (!Number.isFinite(b) || b < a) b = a;
    const out = [];
    for (const [x, y] of [...(ranges || []), [a, b]].sort((p, q) => p[0] - q[0])) {
      const last = out[out.length - 1];
      if (last && x <= last[1] + 1) last[1] = Math.max(last[1], y);
      else out.push([x, y]);
    }
    return out;
  }
  const rangeCount = (ranges) => (ranges || []).reduce((n, [a, b]) => n + (b - a + 1), 0);

  // The session goes on when this span starts within SESSION_GAP of the last one.
  function withSession(stats, from, to) {
    const cur = stats.cur && from - stats.cur.last <= SESSION_GAP ? stats.cur : { last: from, ms: 0 };
    return { last: Math.max(cur.last, to), ms: cur.ms + Math.max(0, to - from) };
  }
  // Spread a span over the days it touches (split at midnight): fn(day, ms).
  function eachDay(from, to, fn) {
    let t = from;
    while (t < to) {
      const d = new Date(t);
      const end = Math.min(to, new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime());
      fn(dayKey(t), end - t);
      t = end;
    }
  }
  function prune(days, now) {
    const oldest = shiftDay(dayKey(now), -KEEP_DAYS);
    for (const key of Object.keys(days)) if (key < oldest) delete days[key];
    return days;
  }

  // Active reading from `from` to `to` on an item; paras: [a, b] paragraphs on screen meanwhile.
  function addReading(stats, id, from, to, paras = null) {
    if (!id || !(to > from)) return stats || { days: {} };
    const s = { days: { ...((stats && stats.days) || {}) }, cur: stats && stats.cur };
    const cur = withSession(s, from, to);
    eachDay(from, to, (day, ms) => {
      const d = s.days[day] ? { ...s.days[day], items: { ...s.days[day].items } } : { items: {}, s: 0 };
      const it = { ms: 0, p: [], ...(d.items[id] || {}) };
      d.items[id] = { ms: it.ms + ms, p: paras ? addRange(it.p, paras[0], paras[1]) : it.p };
      d.s = Math.max(d.s || 0, cur.ms);
      s.days[day] = d;
    });
    s.cur = cur;
    prune(s.days, to);
    return s;
  }
  // Listening on an item from `from` to `to` (the worker, while the voice speaks).
  function addListenSpan(stats, id, from, to) {
    if (!id || !(to > from)) return stats || { days: {} };
    const s = { days: { ...((stats && stats.days) || {}) }, cur: stats && stats.cur };
    const cur = withSession(s, from, to);
    eachDay(from, to, (day, ms) => {
      const d = s.days[day] ? { ...s.days[day], items: { ...s.days[day].items } } : { items: {}, s: 0 };
      d.items[id] = (d.items[id] || 0) + ms;
      d.s = Math.max(d.s || 0, cur.ms);
      s.days[day] = d;
    });
    s.cur = cur;
    prune(s.days, to);
    return s;
  }

  // ── Totals ──
  // src: { read: reading_stats_v1, listen: listen_stats_v1, items: listen_items_v1 }.
  function dayTotals(src, day) {
    const r = (src.read && src.read.days && src.read.days[day]) || null;
    const li = (src.items && src.items.days && src.items.days[day]) || null;
    let readMs = 0, paragraphs = 0;
    const items = {};
    for (const [id, it] of Object.entries((r && r.items) || {})) {
      readMs += it.ms || 0;
      paragraphs += rangeCount(it.p);
      items[id] = { read: it.ms || 0, listen: 0 };
    }
    for (const [id, ms] of Object.entries((li && li.items) || {})) items[id] = { read: 0, ...items[id], listen: ms };
    // Listen's own day total is the truth for listening (it predates per-item counting).
    const listenMs = (src.listen && src.listen.days && src.listen.days[day]) || Object.values((li && li.items) || {}).reduce((a, b) => a + b, 0);
    return { day, readMs, listenMs, ms: readMs + listenMs, paragraphs, items, session: Math.max((r && r.s) || 0, (li && li.s) || 0) };
  }
  const isActive = (t) => t.ms >= ACTIVE_DAY_MS;

  // Days in a row with at least a minute, up to today (still alive when today has nothing yet).
  function streak(src, today) {
    let day = isActive(dayTotals(src, today)) ? today : shiftDay(today, -1);
    let n = 0;
    while (n <= KEEP_DAYS && isActive(dayTotals(src, day))) { n++; day = shiftDay(day, -1); }
    return n;
  }
  // The longest run of active days in what's kept.
  function longestStreak(src, today) {
    let best = 0, run = 0;
    for (let i = KEEP_DAYS; i >= 0; i--) {
      if (isActive(dayTotals(src, shiftDay(today, -i)))) best = Math.max(best, ++run);
      else run = 0;
    }
    return best;
  }

  // An item counts as finished on the day it was finished (Listen's done, or Mark as read).
  const finishedAt = (item) => (item && item.status === "done" ? item.readAt || item.updatedAt || 0 : 0);

  // One week (Monday → Sunday): per-day bars, totals, top items, finished items.
  // queue: Listen's queue (for titles and what got finished).
  function weekSummary(src, monday, queue = [], today = null) {
    const days = weekDays(monday).map((day) => dayTotals(src, day));
    const items = {};
    for (const d of days) for (const [id, t] of Object.entries(d.items)) {
      const it = items[id] || (items[id] = { id, read: 0, listen: 0 });
      it.read += t.read; it.listen += t.listen;
    }
    const byId = new Map((queue || []).map((q) => [q.id, q]));
    const top = Object.values(items).map((it) => ({ ...it, ms: it.read + it.listen, title: (byId.get(it.id) || {}).title || "" }))
      .filter((it) => it.ms >= ACTIVE_DAY_MS).sort((a, b) => b.ms - a.ms).slice(0, 3);
    const start = dayStart(monday), end = dayStart(shiftDay(monday, 7));
    const finished = (queue || []).filter((q) => { const at = finishedAt(q); return at >= start && at < end; }).sort((a, b) => finishedAt(a) - finishedAt(b));
    const sum = (k) => days.reduce((n, d) => n + d[k], 0);
    // Paragraphs covered: each item's ranges merged over the week (read again on another day counts once).
    const ranges = {};
    for (const day of weekDays(monday)) for (const [id, it] of Object.entries(((src.read && src.read.days && src.read.days[day]) || {}).items || {})) {
      for (const [a, b] of it.p || []) ranges[id] = addRange(ranges[id], a, b);
    }
    const paragraphs = Object.values(ranges).reduce((n, r) => n + rangeCount(r), 0);
    return {
      monday, days: days.map((d) => ({ day: d.day, readMs: d.readMs, listenMs: d.listenMs, ms: d.ms, active: isActive(d), future: today ? d.day > today : false })),
      readMs: sum("readMs"), listenMs: sum("listenMs"), ms: sum("ms"), paragraphs,
      activeDays: days.filter(isActive).length, session: Math.max(0, ...days.map((d) => d.session)), top, finished,
    };
  }

  // ── Weekly totals kept for good ──
  // { "YYYY-MM-DD" (Monday): { readMs, listenMs } }. A week's numbers only ever grow here, so the days
  // that drop out of the daily stats don't shrink it.
  function rollWeeks(weeks, src, now) {
    const out = { ...(weeks || {}) };
    const today = dayKey(now);
    for (let i = 0; i * 7 <= KEEP_DAYS; i++) {
      const monday = shiftDay(mondayOf(now), -7 * i);
      let readMs = 0, listenMs = 0;
      for (const day of weekDays(monday)) { if (day > today) break; const t = dayTotals(src, day); readMs += t.readMs; listenMs += t.listenMs; }
      if (!readMs && !listenMs) continue;
      const old = out[monday] || { readMs: 0, listenMs: 0 };
      out[monday] = { readMs: Math.max(old.readMs, readMs), listenMs: Math.max(old.listenMs, listenMs) };
    }
    return out;
  }
  const weekMs = (w) => (w ? (w.readMs || 0) + (w.listenMs || 0) : 0);

  // Rate of change: this week against last week and the four weeks before it, and twelve weeks of totals.
  // A week in progress is compared as it stands (said plainly in the UI: "so far").
  function trend(weeks, monday) {
    const at = (n) => weekMs((weeks || {})[shiftDay(monday, -7 * n)]);
    const thisMs = at(0), lastMs = at(1);
    // Weeks before the first one recorded don't count as zeros (you hadn't started).
    const first = Object.keys(weeks || {}).sort()[0] || monday;
    const known = [1, 2, 3, 4].filter((n) => shiftDay(monday, -7 * n) >= first).map(at);
    const avg4Ms = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
    const pct = (a, b) => (b > 0 ? Math.round(((a - b) / b) * 100) : null);
    return { thisMs, lastMs, avg4Ms, vsLast: pct(thisMs, lastMs), vsAvg: pct(thisMs, avg4Ms), spark: Array.from({ length: 12 }, (_, i) => at(11 - i)) };
  }
  // This week is the best in how many weeks (itself included; 1 when last week was better), and
  // whether it's the best of every week kept. → { weeks, ever }
  function bestIn(weeks, monday) {
    const mine = weekMs((weeks || {})[monday]);
    const keys = Object.keys(weeks || {}).filter((k) => k < monday).sort();
    if (!mine || !keys.length) return { weeks: 0, ever: false };
    let n = 1;
    for (let k = shiftDay(monday, -7); k >= keys[0]; k = shiftDay(k, -7)) {
      if (weekMs(weeks[k]) >= mine) return { weeks: n, ever: false };
      n++;
    }
    return { weeks: n, ever: true };
  }
  // "▲ 32% on last week", "▼ 12% on last week", "Same as last week".
  function changeText(pct, what = "last week") {
    if (pct === null || pct === undefined) return "";
    if (Math.abs(pct) < 1) return `Same as ${what}`;
    return `${pct > 0 ? "▲" : "▼"} ${Math.min(999, Math.abs(pct))}% on ${what}`;
  }

  // ── Personal bests ──
  // best: { streak, week, session }, each { v, at, key, newAt }; key says which run, week or day it
  // is, so a record that keeps growing (this week, today's streak) is beaten once, not on every look.
  // current: { streak, streakKey (the day the run began), weekMs, week (its Monday), session, sessionDay }.
  // broken: the kinds beaten just now. The first record of a kind isn't a "new best" (nothing to beat).
  function updateBests(best, current, now) {
    const out = { ...(best || {}) };
    const broken = [];
    const consider = (kind, v, key) => {
      if (!(v > 0)) return;
      const old = out[kind];
      if (!old) { out[kind] = { v, at: now, key, newAt: null }; return; }
      if (v <= old.v) return;
      if (old.key === key) { out[kind] = { ...old, v }; return; }
      broken.push(kind);
      out[kind] = { v, at: now, key, newAt: now };
    };
    consider("streak", current.streak, current.streakKey);
    consider("week", current.weekMs, current.week);
    consider("session", current.session, current.sessionDay);
    return { best: out, broken };
  }
  // A "New best" tag shows for a week after the record was beaten.
  const isNewBest = (b, now) => !!(b && b.newAt && now - b.newAt < 7 * 86400000);

  // "1 h 18 min", "45 min", "under a minute".
  function formatDuration(ms) {
    const min = Math.round((ms || 0) / 60000);
    if (min < 1) return "under a minute";
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
  }
  // Short form for tight spots: "1h 18m", "45m".
  function shortDuration(ms) {
    const min = Math.round((ms || 0) / 60000);
    return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}`;
  }

  return { READ_KEY, LISTEN_ITEMS_KEY, IDLE_MS, SESSION_GAP, KEEP_DAYS, ACTIVE_DAY_MS, dayKey, dayStart, shiftDay, daysBetween, mondayOf, weekDays,
    activeMs, addRange, rangeCount, addReading, addListenSpan, dayTotals, streak, longestStreak, finishedAt, weekSummary,
    rollWeeks, weekMs, trend, bestIn, changeText, updateBests, isNewBest, formatDuration, shortDuration };
})();
if (typeof module !== "undefined") module.exports = ReadingStatsModel;
