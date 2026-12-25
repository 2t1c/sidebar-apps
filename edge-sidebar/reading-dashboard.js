// The Reading dashboard's logic: a few highlights to revisit each day, note
// reminders, milestones, the headline and the weekly brief's text. Pure and deterministic (no AI, no
// network); used by panel/reading.js and tests. Numbers come from reading-stats-model.js, the
// "compared with most readers" estimate from reading-percentile-model.js.
// The dashboard's own state (storage.local DASH_KEY):
//   { since, weeks: { Monday: { readMs, listenMs } }, finished: { id: { at, book } }, best, earned: { id: at },
//     hl: rotation slot, bm: rotation slot, opened: { highlightId: at }, briefs: { Monday: { noteId, headline } }, briefWeek,
//     cwBest (longest Copywork streak), moments: [text] (milestones and records waiting to be announced) }
//   A rotation slot: { seen: { id: { n, last, keep } }, hidden: { id: 1 }, day, ids, prev }.
// `var`: see listen-model.js.
var ReadingDashboard = (() => {
  const S = typeof ReadingStatsModel !== "undefined" ? ReadingStatsModel : require("./reading-stats-model.js");
  const P = typeof ReadingPercentileModel !== "undefined" ? ReadingPercentileModel : require("./reading-percentile-model.js");
  const DASH_KEY = "reading_dash_v1";
  const NOTEBOOK = "Reading briefs";
  const BRIEF_HOUR = 18;       // Sunday from 6pm
  const MAX_REMINDERS = 5;
  const fmt = S.formatDuration;
  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const clip = (t, max = 180) => { const s = oneLine(t); return s.length > max ? `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : s; };
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  // A small stable hash, so ties are broken the same way all day (and differently the next).
  function hash(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

  // ── Revisit: a few of your highlights brought back each day ──
  // A gentle reminder of what you found, not a quiz. Something shown rests a while before it comes
  // back, longer each time (1, 2, 4 … 64 days); "Keep showing" keeps it coming back every other day.
  // Rested ones come first, then ones with a note, never shown, shown longest ago, older. What was
  // shown last time is never shown again the next time. The pick holds for the whole day.
  // entries: [{ id, createdAt, note }]; slot: a rotation slot. → { ids, slot }
  function rotate(entries, slot, today, n = 3) {
    const s = { seen: {}, hidden: {}, day: "", ids: [], prev: [], ...(slot || {}) };
    const live = new Map((entries || []).filter((e) => e && e.id && !s.hidden[e.id]).map((e) => [e.id, e]));
    if (s.day === today) return { ids: s.ids.filter((id) => live.has(id)), slot: s };
    const last = new Set(s.ids || []);
    const score = (e) => {
      const seen = s.seen[e.id];
      const since = seen ? S.daysBetween(seen.last, today) : Infinity;
      const interval = seen ? (seen.keep ? 1 : Math.min(64, 2 ** Math.max(0, seen.n - 1))) : 0;
      const age = Math.max(0, S.daysBetween(S.dayKey(e.createdAt || Date.now()), today));
      return (since >= interval ? 1e6 : 0) + (oneLine(e.note) ? 1e5 : 0) + (seen ? 0 : 5e4) + Math.min(since, 365) * 100 + Math.min(age, 365) * 10 + (hash(e.id + today) % 10);
    };
    const ids = [...live.values()].filter((e) => !last.has(e.id)).sort((a, b) => score(b) - score(a)).slice(0, n).map((e) => e.id);
    const seen = { ...s.seen };
    for (const id of ids) seen[id] = { n: ((seen[id] && seen[id].n) || 0) + 1, last: today, keep: !!(seen[id] && seen[id].keep) };
    return { ids, slot: { ...s, seen, day: today, ids, prev: [...last] } };
  }
  // "Keep showing": back tomorrow-ish and every other day; "Don't show again": gone from the rotation.
  function keep(slot, id) { const s = { seen: {}, hidden: {}, ...(slot || {}) }; return { ...s, seen: { ...s.seen, [id]: { n: 0, last: "", ...s.seen[id], keep: true } } }; }
  function hide(slot, id) { const s = { seen: {}, hidden: {}, ...(slot || {}) }; return { ...s, hidden: { ...s.hidden, [id]: 1 }, ids: (s.ids || []).filter((x) => x !== id) }; }

  // Every bookmark in the queue as a rotation entry (id "itemId:bookmarkId").
  const bookmarkEntries = (queue) => (queue || []).flatMap((item) => (Array.isArray(item.bookmarks) ? item.bookmarks : [])
    .map((b) => ({ id: `${item.id}:${b.id}`, itemId: item.id, mark: b, title: item.title || "", createdAt: b.createdAt, note: b.note || b.label || "" })));

  // ── Reminders ──
  // Up to five things to come back to, taken in turn from each kind:
  //   highlights with your note written 1–4 weeks ago whose item you haven't opened since (and you
  //   haven't opened from here); open questions in your research projects (oldest first); Copywork's
  //   Franklin steps waiting: Rebuild due three days after the hints, then Imitate.
  // lastSeen: { itemId: "YYYY-MM-DD" } the last day you read or listened to it. skip: ids already shown above.
  function reminders({ highlights = [], titles = {}, lastSeen = {}, opened = {}, hidden = {}, projects = null, copywork = [], skip = [], now = Date.now() }) {
    const today = S.dayKey(now);
    const skipSet = new Set(skip);
    const notes = highlights.filter((h) => {
      if (!oneLine(h.note) || skipSet.has(h.id) || hidden[h.id]) return false;
      const age = S.daysBetween(S.dayKey(h.createdAt), today);
      if (age < 7 || age > 28) return false;
      const written = S.dayKey(Math.max(h.createdAt || 0, h.updatedAt || 0));
      return !(lastSeen[h.itemId] && lastSeen[h.itemId] > written) && !(opened[h.id] >= (h.updatedAt || h.createdAt));
    }).sort((a, b) => a.createdAt - b.createdAt).map((h) => ({
      kind: "note", id: h.id, title: clip(h.note, 120), sub: `Your note on “${clip(h.text, 60)}” · ${titles[h.itemId] || "Untitled"} · ${ago(h.createdAt, now)}`, highlight: h,
    }));
    const questions = (projects || []).filter((p) => p && !p.archived).flatMap((p) => (p.questions || [])
      .filter((q) => q.status !== "answered" && oneLine(q.text)).map((q) => ({ q, p })))
      .sort((a, b) => (a.q.createdAt || 0) - (b.q.createdAt || 0)).map(({ q, p }) => ({
        kind: "question", id: `${p.id}:${q.id}`, title: clip(q.text, 120), sub: `Open question · ${oneLine(p.title) || "Project"}`, projectId: p.id, questionId: q.id, noteId: p.noteId || null,
      }));
    const steps = (copywork || []).flatMap((note) => {
      const cw = note && note.copywork;
      if (!cw) return [];
      const lastDay = [...(cw.days || [])].sort().pop() || S.dayKey(cw.createdAt || now);
      const idle = S.daysBetween(lastDay, today);
      const hints = (cw.hints || []).some((h) => oneLine(h));
      const title = clip(cw.text, 80);
      const from = oneLine(cw.title) || "Copywork";
      if (hints && !oneLine(cw.rebuild) && idle >= 3) return [{ kind: "copywork", id: `${note.id}:rebuild`, title: `Rebuild due: “${title}”`, sub: `Copywork · ${from} · hints written ${ago(S.dayStart(lastDay), now)}`, noteId: note.id }];
      if (oneLine(cw.rebuild) && !oneLine(cw.imitate) && idle >= 1) return [{ kind: "copywork", id: `${note.id}:imitate`, title: `Imitate next: “${title}”`, sub: `Copywork · ${from}`, noteId: note.id }];
      return [];
    });
    const lists = [notes, questions, steps];
    const out = [];
    for (let i = 0; out.length < MAX_REMINDERS && lists.some((l) => l.length > i); i++) for (const l of lists) if (l[i] && out.length < MAX_REMINDERS) out.push(l[i]);
    return out;
  }
  function ago(t, now) {
    const d = S.daysBetween(S.dayKey(t), S.dayKey(now));
    if (d <= 0) return "today";
    if (d === 1) return "yesterday";
    if (d < 14) return `${d} days ago`;
    return `${Math.round(d / 7)} weeks ago`;
  }

  // ── Milestones ──
  // totals: { hours, books, articles, highlights, streak (the best), projects, copyworkStreak (the best) }.
  const MILESTONES = [
    { id: "book-1", kind: "book", title: "First book finished", of: "books", goal: 1 },
    { id: "books-10", kind: "book", title: "10 books finished", of: "books", goal: 10 },
    { id: "articles-25", kind: "book", title: "25 articles finished", of: "articles", goal: 25 },
    { id: "hours-10", kind: "time", title: "10 hours", of: "hours", goal: 10 },
    { id: "hours-50", kind: "time", title: "50 hours", of: "hours", goal: 50 },
    { id: "hours-100", kind: "time", title: "100 hours", of: "hours", goal: 100 },
    { id: "hours-250", kind: "time", title: "250 hours", of: "hours", goal: 250 },
    { id: "streak-7", kind: "streak", title: "7-day streak", of: "streak", goal: 7 },
    { id: "streak-30", kind: "streak", title: "30-day streak", of: "streak", goal: 30 },
    { id: "streak-100", kind: "streak", title: "100-day streak", of: "streak", goal: 100 },
    { id: "highlights-100", kind: "highlight", title: "100 highlights", of: "highlights", goal: 100 },
    { id: "highlights-500", kind: "highlight", title: "500 highlights", of: "highlights", goal: 500 },
    { id: "project-1", kind: "project", title: "First research project", of: "projects", goal: 1 },
    { id: "copywork-7", kind: "pen", title: "First Copywork week", of: "copyworkStreak", goal: 7 },
  ];
  const UNITS = { books: ["book", "books"], articles: ["article", "articles"], highlights: ["highlight", "highlights"], projects: ["project", "projects"] };
  // What's still needed: "6 h to 50 hours", "3 days to a 7-day streak", "12 highlights to 100 highlights".
  function leftText(m, value) {
    const left = Math.max(0, m.goal - value);
    if (m.of === "hours") return `${left >= 1 ? `${Math.ceil(left)} h` : `${Math.ceil(left * 60)} min`} to ${m.title}`;
    if (m.of === "streak") return `${plural(Math.ceil(left), "day")} to a ${m.title}`;
    if (m.of === "copyworkStreak") return `${plural(Math.ceil(left), "day")} of Copywork to a full week`;
    const [one, many] = UNITS[m.of] || ["", ""];
    return `${Math.ceil(left)} ${Math.ceil(left) === 1 ? one : many} to ${m.goal === 1 ? m.title.toLowerCase() : m.title}`;
  }
  // earned: { id: at }. → { earned: [{ ...m, at }] newest first, newly: [ids], next: { ...m, value, pct, left } | null, earnedMap }
  function milestones(totals, earned, now) {
    const map = { ...(earned || {}) };
    const newly = [];
    for (const m of MILESTONES) if (!map[m.id] && (totals[m.of] || 0) >= m.goal) { map[m.id] = now; newly.push(m.id); }
    const done = MILESTONES.filter((m) => map[m.id]).map((m) => ({ ...m, at: map[m.id] })).sort((a, b) => b.at - a.at);
    // The next one: the unearned milestone you're furthest along (the smallest goal on a tie).
    const next = MILESTONES.filter((m) => !map[m.id] && (totals[m.of] || 0) > 0)
      .map((m) => ({ ...m, value: totals[m.of] || 0, pct: Math.min(0.99, (totals[m.of] || 0) / m.goal) }))
      .sort((a, b) => b.pct - a.pct || a.goal - b.goal)[0] || null;
    return { earned: done, newly, next: next && { ...next, left: leftText(next, next.value) }, earnedMap: map };
  }

  // ── The headline (the dashboard's and the brief's) ──
  // Deterministic: the first that's true, in this order. facts: { ms, trend, bestIn, newly (milestone
  // titles), finished, streak, percentile, partial (week still going) }.
  function headline(f) {
    const total = fmt(f.ms);
    if (!(f.ms >= S.ACTIVE_DAY_MS)) {
      if (f.newly && f.newly.length) return `Milestone: ${f.newly[0]}`;
      if (f.finished) return f.finished === 1 ? "A finish this week" : `${f.finished} finished this week`;
      return f.partial ? "A new week — open a book to start it" : "A quiet week";
    }
    if (f.bestIn && f.bestIn.ever && f.bestIn.weeks >= 3) return `Your best week yet — ${total}`;
    if (f.bestIn && f.bestIn.weeks >= 3) return `Your best week in ${f.bestIn.weeks} weeks — ${total}`;
    if (f.newly && f.newly.length) return `Milestone: ${f.newly[0]} — ${total} this week`;
    const up = f.trend && f.trend.vsLast;
    if (up !== null && up !== undefined && up >= 10) return `Up ${Math.min(999, up)}% on last week — ${total}`;
    if (f.finished >= 2) return `${f.finished} finished this week — ${total} of reading and listening`;
    if (f.streak >= 7) return `${f.streak} days in a row — ${total} this week`;
    if (f.finished === 1) return `A finish this week — ${total} of reading and listening`;
    if (up !== null && up !== undefined && up <= -10 && !f.partial) {
      const ahead = P.aheadOf(f.percentile || 0);
      return `A lighter week — ${total}${ahead ? `, ${ahead}` : ""}`;
    }
    return `${total} of reading and listening${f.partial ? " so far" : ""}`;
  }
  // The comparison line: "▲ 32% on last week · ▲ 10% on your 4-week average".
  function changeLine(trend) {
    return [S.changeText(trend.vsLast, "last week"), S.changeText(trend.vsAvg, "your 4-week average")].filter(Boolean).join(" · ");
  }

  // ── The weekly brief ──
  // Sunday from 6pm (local) the week's brief is due; opening the panel later catches up with the
  // latest week only (a missed week isn't written after the fact). → the Monday it's for, or "".
  function briefWeekDue(now, lastWeek = "") {
    const d = new Date(now);
    const monday = S.mondayOf(now);
    const week = d.getDay() === 0 && d.getHours() >= BRIEF_HOUR ? monday : S.shiftDay(monday, -7);
    return week > (lastWeek || "") ? week : "";
  }
  const weekLabel = (monday, locale = "en-US") => { try { return new Date(S.dayStart(monday)).toLocaleDateString(locale, { month: "short", day: "numeric" }); } catch { return monday; } };
  const quote = (h, title) => [`> “${clip(h.text, 280)}”`, `> — ${title || "Untitled"}`, ...(oneLine(h.note) ? [">", `> Your note: ${clip(h.note, 280)}`] : [])];

  // The note's text. b: { monday, summary (weekSummary), headline, change, percentile, milestones (titles),
  //   highlightsCount, resurfaced: [{ highlight, title }], questions: [text], nextUp: [{ title, line }] }.
  function briefText(b) {
    const w = b.summary;
    const lines = [`# Reading brief · week of ${weekLabel(b.monday)}`, "", `**${b.headline}**`];
    const extra = [b.change, b.percentile, ...(b.milestones || []).map((m) => `Milestone: ${m}`)].filter(Boolean);
    if (extra.length) lines.push("", ...extra.map((x) => `- ${x}`));
    lines.push("", "## The week",
      `- ${fmt(w.readMs)} reading · ${fmt(w.listenMs)} listening`,
      `- Active ${w.activeDays} of 7 days${b.streak ? ` · ${plural(b.streak, "day")} in a row` : ""}`,
      `- ${plural(w.paragraphs, "paragraph")} covered · ${w.finished.length} finished · ${plural(b.highlightsCount || 0, "highlight")}`);
    if (w.top.length) lines.push("", "## Most time", ...w.top.map((t) => `- ${t.title || "Untitled"} · ${fmt(t.ms)}`));
    if (w.finished.length) lines.push("", "## Finished", ...w.finished.map((q) => `- ${q.title || "Untitled"}`));
    if ((b.resurfaced || []).length) { lines.push("", "## Highlights to revisit"); for (const r of b.resurfaced) lines.push("", ...quote(r.highlight, r.title)); }
    if ((b.questions || []).length) lines.push("", "## Open questions", ...b.questions.map((q) => `- ${q}`));
    if ((b.nextUp || []).length) lines.push("", "## Next up", ...b.nextUp.map((n) => `- ${n.title}${n.line ? ` · ${n.line}` : ""}`));
    return lines.join("\n");
  }

  // The Today tab's evening line: "Read 1 h 18 min · 4 highlights" (listening counts; nothing when idle).
  function todayLabel({ ms = 0, highlights = 0 } = {}) {
    const parts = [];
    if (ms >= S.ACTIVE_DAY_MS) parts.push(`Read ${fmt(ms)}`);
    if (highlights > 0) parts.push(plural(highlights, "highlight"));
    return parts.join(" · ");
  }

  // ── Everything the dashboard shows, from what's stored ──
  // data: { read, listen, items (the three stats keys), queue, dash (DASH_KEY), highlights,
  //   projects (null when research projects don't exist), copyworkNotes, copywork: { streak, passages } }.
  // → { view, dash (updated: weekly roll-up, bests, milestones, today's picks), events: { broken, newly }, brief | null }
  function build(data, now = Date.now()) {
    const L = typeof ListenModel !== "undefined" ? ListenModel : require("./listen-model.js");
    const src = { read: data.read, listen: data.listen, items: data.items };
    const queue = data.queue || [];
    const highlights = (data.highlights || []).filter((h) => h && h.id && h.text);
    const titles = Object.fromEntries(queue.map((q) => [q.id, q.title || ""]));
    const today = S.dayKey(now), monday = S.mondayOf(now);
    const dash = { weeks: {}, finished: {}, best: {}, earned: {}, hl: null, bm: null, opened: {}, briefs: {}, briefWeek: "", cwBest: 0, ...(data.dash || {}) };
    // Since when there's anything to count (the oldest kept day, or now).
    const kept = [src.read, src.items, src.listen].flatMap((x) => Object.keys((x && x.days) || {})).sort()[0];
    dash.since = Math.min(dash.since || now, kept ? S.dayStart(kept) : now);
    dash.weeks = S.rollWeeks(dash.weeks, src, now);
    dash.finished = { ...dash.finished };
    for (const q of queue) if (q.status === "done" && !dash.finished[q.id]) dash.finished[q.id] = { at: S.finishedAt(q) || now, book: q.source === "file" };

    const week = S.weekSummary(src, monday, queue, today);
    const trend = S.trend(dash.weeks, monday);
    const bestIn = S.bestIn(dash.weeks, monday);
    const streak = S.streak(src, today);
    const runEnd = S.dayTotals(src, today).ms >= S.ACTIVE_DAY_MS ? today : S.shiftDay(today, -1);
    const sessionDay = week.days.reduce((a, d) => (S.dayTotals(src, d.day).session > S.dayTotals(src, a).session ? d.day : a), monday);
    const bests = S.updateBests(dash.best, { streak: Math.max(streak, 0), streakKey: S.shiftDay(runEnd, -(streak - 1)), weekMs: week.ms, week: monday, session: week.session, sessionDay }, now);
    dash.best = bests.best;

    // "Compared with most readers": average minutes a day over the last four weeks (or since you
    // started, but never fewer than seven days, so one long first day doesn't overclaim).
    const span = Math.max(7, Math.min(28, S.daysBetween(S.dayKey(dash.since), today) + 1));
    let recent = 0;
    for (let i = 0; i < span; i++) recent += S.dayTotals(src, S.shiftDay(today, -i)).ms;
    const perDay = recent / span / 60000;
    const pct = P.dailyPercentile(perDay);
    const bookTimes = Object.values(dash.finished).filter((f) => f.book).map((f) => f.at);
    const perYear = P.booksPerYear(bookTimes, dash.since, now);

    // All-time totals and milestones.
    const projects = Array.isArray(data.projects) ? data.projects.filter((p) => p && p.id !== "inbox") : null;
    dash.cwBest = Math.max(dash.cwBest || 0, (data.copywork && data.copywork.streak) || 0);
    const totals = {
      hours: Object.values(dash.weeks).reduce((n, w) => n + S.weekMs(w), 0) / 3600000,
      books: bookTimes.length, articles: Object.values(dash.finished).filter((f) => !f.book).length,
      highlights: highlights.length, streak: Math.max(dash.best.streak ? dash.best.streak.v : 0, S.longestStreak(src, today)),
      projects: projects ? projects.length : 0, copyworkStreak: dash.cwBest,
      passages: (data.copywork && data.copywork.passages) || 0,
      questions: projects ? projects.reduce((n, p) => n + (p.questions || []).length, 0) : 0,
    };
    const miles = milestones(totals, dash.earned, now);
    dash.earned = miles.earnedMap;

    // Today's revisit: three highlights and one bookmark.
    const hlPick = rotate(highlights, dash.hl, today, 3);
    dash.hl = hlPick.slot;
    const byId = new Map(highlights.map((h) => [h.id, h]));
    const revisit = hlPick.ids.map((id) => byId.get(id)).filter(Boolean).map((h) => ({ highlight: h, title: titles[h.itemId] || "Untitled" }));
    const marks = bookmarkEntries(queue);
    const bmPick = rotate(marks, dash.bm, today, 1);
    dash.bm = bmPick.slot;
    const bookmark = marks.find((m) => m.id === bmPick.ids[0]) || null;

    // The last day you read or listened to each item (a highlight's item opened since = revisited).
    const lastSeen = {};
    for (const x of [src.read, src.items]) for (const [day, d] of Object.entries((x && x.days) || {})) for (const id of Object.keys(d.items || {})) if (!lastSeen[id] || lastSeen[id] < day) lastSeen[id] = day;
    const remind = reminders({ highlights, titles, lastSeen, opened: dash.opened, hidden: (dash.hl && dash.hl.hidden) || {}, projects, copywork: data.copyworkNotes || [], skip: hlPick.ids, now });

    const nextUp = L.upNext(queue).filter((q) => L.progress(q).started && !q.archivedAt).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 3)
      .map((q) => { const p = L.progress(q); return { id: q.id, title: q.title || "Untitled", line: `${p.pct}% · ${L.formatLeft(p.left)} left` }; });
    const inWeek = (t, m) => t >= S.dayStart(m) && t < S.dayStart(S.shiftDay(m, 7));
    const todayT = S.dayTotals(src, today);
    const newlyTitles = miles.newly.map((id) => MILESTONES.find((m) => m.id === id).title);
    const dashHead = headline({ ms: week.ms, trend, bestIn, newly: newlyTitles, finished: week.finished.length, streak, percentile: pct, partial: true });
    const view = {
      today, monday, week, trend, bestIn, streak, perDay, pct, perYear, totals, since: dash.since,
      headline: dashHead,
      // The headline already says how it compares with last week: the line then gives the average only.
      change: /^Up \d+% on last week/.test(dashHead) ? S.changeText(trend.vsAvg, "your 4-week average") : changeLine(trend), percentileLine: P.dailyLine(perDay), booksLine: P.booksLine(perYear),
      best: dash.best, newBest: ["streak", "week", "session"].filter((k) => S.isNewBest(dash.best[k], now)),
      milestones: miles, highlightsThisWeek: highlights.filter((h) => inWeek(h.createdAt, monday)).length,
      revisit, bookmark, reminders: remind, nextUp,
      todayLabel: todayLabel({ ms: todayT.ms, highlights: highlights.filter((h) => S.dayKey(h.createdAt) === today).length }),
      latestBrief: latestBrief(dash, now),
    };

    // The weekly brief, when one is due (and the week had anything in it).
    let brief = null;
    const due = briefWeekDue(now, dash.briefWeek);
    if (due) {
      const sum = S.weekSummary(src, due, queue);
      const count = highlights.filter((h) => inWeek(h.createdAt, due)).length;
      if (sum.ms >= S.ACTIVE_DAY_MS || count || sum.finished.length) {
        const t = S.trend(dash.weeks, due), b = S.bestIn(dash.weeks, due);
        const earnedThen = miles.earned.filter((m) => inWeek(m.at, due) || miles.newly.includes(m.id)).map((m) => m.title);
        const runFrom = S.shiftDay(due, 6);
        const head = headline({ ms: sum.ms, trend: t, bestIn: b, newly: earnedThen, finished: sum.finished.length, streak: S.streak(src, runFrom), percentile: pct, partial: false });
        const questions = (projects || []).filter((p) => !p.archived).flatMap((p) => (p.questions || []).filter((q) => q.status !== "answered" && oneLine(q.text)).map((q) => `${clip(q.text, 140)} (${oneLine(p.title) || "Project"})`)).slice(0, 5);
        brief = { week: due, headline: head, text: briefText({ monday: due, summary: sum, headline: head, change: changeLine(t), percentile: P.dailyLine(perDay), milestones: earnedThen,
          streak: S.streak(src, runFrom), highlightsCount: count, resurfaced: revisit, questions, nextUp }) };
      } else dash.briefWeek = due; // an empty week gets no brief
    }
    return { view, dash, events: { broken: bests.broken, newly: miles.newly }, brief };
  }
  // The latest brief, shown as a card on the dashboard for the week after it's written.
  function latestBrief(dash, now) {
    const week = Object.keys(dash.briefs || {}).sort().pop();
    if (!week) return null;
    const written = S.dayStart(S.shiftDay(week, 6));
    return now - written < 8 * 86400000 ? { week, ...dash.briefs[week] } : null;
  }

  return { DASH_KEY, NOTEBOOK, BRIEF_HOUR, MAX_REMINDERS, MILESTONES, rotate, keep, hide, bookmarkEntries, reminders, ago, milestones, leftText, headline, changeLine, briefWeekDue, weekLabel, briefText, todayLabel, build, latestBrief };
})();
if (typeof module !== "undefined") module.exports = ReadingDashboard;
