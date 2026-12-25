// Reading plan: pick a book and a finish date; Today says how many minutes to read today, from your
// real pace. Pure; used by the side panel (panel/reading-plan.js), the Reader (reader-plan.js) and
// tested in reading-plan-model.test.js.
// Stored in storage.local:
//   reading_plans_v1: { plans: { itemId: { itemId, due: "YYYY-MM-DD", setAt, finishedOn?,
//                       today: { day, leftChars, minutes, taskId } | null } } }
//   (leftChars and minutes are null until today's target is worked out)
//   - One plan per book (a My books item, source "file"); several books can have one.
//   - today is today's target, fixed the first time it's worked out on a day, so reading doesn't
//     shrink it: leftChars is what was left at the start of the day (what's left now plus what you
//     read or heard today, at your pace), minutes the target from it. taskId is the calendar block
//     added for that day ("Add to calendar"), so it's never added twice.
//   - finishedOn: the day the book was first seen finished; the plan shows "Finished" that day and
//     is dropped after.
// Minutes a day = characters left (skipped back matter weighs 0: ListenModel.weightsOf) ÷ your pace
// (ReaderPaceModel.readingPace: this book, then all books, else DEFAULT_CPM) ÷ days left including
// today; whole minutes, at least MIN_MINUTES.
// `var`: see listen-model.js.
var ReadingPlanModel = (() => {
  const KEY = "reading_plans_v1";
  const MIN_MINUTES = 5;
  const DEFAULT_CPM = 1300; // ReaderPaceModel.DEFAULT_CPM
  const STEP = 5;           // calendar blocks: lengths and starts on 5 minutes
  const QUICK = [["week", "1 week"], ["2weeks", "2 weeks"], ["month", "1 month"]];

  const pad2 = (n) => String(n).padStart(2, "0");
  const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
  const validDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && dayKey(dayStart(s)) === s;
  function dayStart(day) { const [y, m, d] = String(day).split("-").map(Number); return new Date(y, m - 1, d).getTime(); }
  function shiftDay(day, n) { const [y, m, d] = String(day).split("-").map(Number); return dayKey(new Date(y, m - 1, d + n).getTime()); }
  const daysBetween = (a, b) => Math.round((dayStart(b) - dayStart(a)) / 86400000);

  // ── The stored record ──
  function normalize(raw) {
    const plans = {};
    for (const [id, p] of Object.entries((raw && raw.plans) || {})) {
      if (!id || !p || !validDay(p.due)) continue;
      const num = (v) => (Number.isFinite(v) ? Math.max(0, v) : null);
      const t = p.today && validDay(p.today.day)
        ? { day: p.today.day, leftChars: num(p.today.leftChars), minutes: num(p.today.minutes), taskId: typeof p.today.taskId === "string" ? p.today.taskId : null } : null;
      plans[id] = { itemId: id, due: p.due, setAt: Number(p.setAt) || 0, ...(validDay(p.finishedOn) ? { finishedOn: p.finishedOn } : {}), today: t };
    }
    return { plans };
  }
  // A new or changed finish date: today's target is worked out again (a block already added stays yours).
  function setPlan(state, itemId, due, now = Date.now()) {
    if (!itemId || !validDay(due)) throw new Error("Pick a finish date.");
    const s = normalize(state);
    const old = s.plans[itemId];
    const day = dayKey(now);
    const taskId = old && old.today && old.today.day === day ? old.today.taskId : null;
    s.plans[itemId] = { itemId, due, setAt: now, today: taskId ? { day, leftChars: null, minutes: null, taskId } : null };
    return s;
  }
  function removePlan(state, itemId) { const s = normalize(state); delete s.plans[itemId]; return s; }
  function withPlan(state, plan) { const s = normalize(state); s.plans[plan.itemId] = plan; return s; }

  // ── Dates ──
  // 1 week, 2 weeks, 1 month from today (a month: the same date next month, or its last day).
  function quickDue(today, choice) {
    if (choice === "week") return shiftDay(today, 7);
    if (choice === "2weeks") return shiftDay(today, 14);
    const [y, m, d] = today.split("-").map(Number);
    const last = new Date(y, m + 1, 0).getDate();
    return dayKey(new Date(y, m, Math.min(d, last)).getTime());
  }
  // Days to read in, today included: 1 on the finish date, 0 or less once it's passed.
  const daysLeft = (today, due) => daysBetween(today, due) + 1;
  // "Dec 3", or "Dec 3, 2027" in another year.
  function dueLabel(due, today, locale = "en-US") {
    const same = due.slice(0, 4) === String(today).slice(0, 4);
    try { return new Date(dayStart(due)).toLocaleDateString(locale, { month: "short", day: "numeric", ...(same ? {} : { year: "numeric" }) }); } catch { return due; }
  }

  // ── Minutes ──
  const total = (weights) => (weights || []).reduce((n, w) => n + (w ? w + 1 : 0), 0);
  // Characters left from a place (as ListenModel.offsetIn counts them); a finished book has none.
  function charsLeft(weights, index = 0, charIndex = 0, done = false) {
    if (done) return 0;
    let at = 0;
    for (let i = 0; i < index && i < weights.length; i++) at += weights[i] ? weights[i] + 1 : 0;
    at += weights[index] ? Math.max(0, charIndex || 0) : 0;
    return Math.max(0, total(weights) - at);
  }
  const paceOf = (cpm) => (cpm > 0 ? cpm : DEFAULT_CPM);
  // What was left when today began: what's left now plus what today's reading and listening covered.
  const leftAtDayStart = (leftNow, doneMs, cpm, all) => Math.min(Math.max(all, leftNow), leftNow + Math.max(0, doneMs || 0) * paceOf(cpm) / 60000);
  // Whole minutes a day; 0 with nothing left, null once the date has passed.
  function dailyMinutes(leftChars, cpm, days) {
    if (!(leftChars > 0)) return 0;
    if (!(days >= 1)) return null;
    return Math.max(MIN_MINUTES, Math.round(leftChars / paceOf(cpm) / days));
  }
  // Today's target, fixed the first time it's worked out today. ctx: { day, leftNow, doneMs, cpm, all }.
  // Returns { plan, changed }: changed means the plan should be saved.
  function fixToday(plan, ctx) {
    const t = plan.today;
    if (t && t.day === ctx.day && Number.isFinite(t.minutes)) return { plan, changed: false };
    const days = daysLeft(ctx.day, plan.due);
    if (days < 1) return { plan, changed: false };
    const leftChars = Math.round(leftAtDayStart(ctx.leftNow, ctx.doneMs, ctx.cpm, ctx.all));
    const minutes = dailyMinutes(leftChars, ctx.cpm, days) || 0;
    const taskId = t && t.day === ctx.day ? t.taskId : null;
    return { plan: { ...plan, today: { day: ctx.day, leftChars, minutes, taskId } }, changed: true };
  }

  // What Today shows for a plan. ctx: { day, leftNow, doneMs, finished }; the plan's today is fixed.
  // kind: "finished" | "past" | "done" (today's minutes read) | "active".
  function view(plan, ctx) {
    const doneMin = Math.floor(Math.max(0, ctx.doneMs || 0) / 60000);
    const base = { due: plan.due, dueLine: `finish by ${dueLabel(plan.due, ctx.day)}`, doneMin, target: 0, fraction: 0, taskId: (plan.today && plan.today.day === ctx.day && plan.today.taskId) || null };
    if (ctx.finished || !(ctx.leftNow > 0)) return { ...base, kind: "finished", line: "Finished", fraction: 1 };
    if (daysLeft(ctx.day, plan.due) < 1) return { ...base, kind: "past", line: "Past your date · pick a new one" };
    const target = plan.today && plan.today.day === ctx.day && Number.isFinite(plan.today.minutes) ? plan.today.minutes : 0;
    const fraction = target > 0 ? Math.min(1, doneMin / target) : 1;
    if (doneMin >= target) return { ...base, kind: "done", target, fraction: 1, line: "Done for today" };
    return { ...base, kind: "active", target, fraction, line: `${doneMin} of ${target} min today` };
  }
  // "About 24 min a day" for the popover (null: the date has passed; "": nothing left).
  function aboutLine(minutes) { return minutes === null ? null : minutes > 0 ? `About ${minutes} min a day` : ""; }

  // ── The calendar block ──
  const blockMinutes = (target) => Math.max(STEP, Math.ceil(Math.max(0, target) / STEP) * STEP);
  // The first start at or after `from` (rounded up to 5 minutes) where `length` minutes fit between
  // busy blocks ([{ start, end }] in minutes) and end by `dayEnd`; null when nothing fits today.
  function nextFree(busy, from, length, dayEnd = 1440) {
    const blocks = (busy || []).filter((b) => b.end > b.start).sort((a, b) => a.start - b.start);
    let at = Math.ceil(Math.max(0, from) / STEP) * STEP;
    for (const b of blocks) {
      if (b.end <= at) continue;
      if (b.start >= at + length) break;
      at = Math.ceil(b.end / STEP) * STEP;
    }
    return at + length <= dayEnd ? at : null;
  }
  const hhmm = (minute) => `${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`;
  // "4:30 pm", "9 am".
  function clockLabel(minute) {
    const h = Math.floor(minute / 60) % 24, m = minute % 60;
    return `${h % 12 || 12}${m ? `:${pad2(m)}` : ""} ${h < 12 ? "am" : "pm"}`;
  }
  // The task the calendar gets: "Read · <title>", today, at `start`, for the target rounded up to 5 minutes.
  function blockFields(title, day, start, target, id) {
    return { id, title: `Read · ${String(title || "Book").trim()}`.slice(0, 200), scheduledDate: day, startTime: hhmm(start), durationMinutes: blockMinutes(target) };
  }
  const clockOf = (startTime) => { const [h, m] = String(startTime || "").split(":").map(Number); return Number.isFinite(h) && Number.isFinite(m) ? clockLabel(h * 60 + m) : ""; };

  return { KEY, MIN_MINUTES, DEFAULT_CPM, QUICK, dayKey, validDay, shiftDay, daysBetween, normalize, setPlan, removePlan, withPlan,
    quickDue, daysLeft, dueLabel, total, charsLeft, paceOf, leftAtDayStart, dailyMinutes, fixToday, view, aboutLine,
    blockMinutes, nextFree, hhmm, clockLabel, blockFields, clockOf };
})();
if (typeof module !== "undefined") module.exports = ReadingPlanModel;
