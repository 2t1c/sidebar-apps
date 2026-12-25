// Daily writing goal (panel/writing-goal.js). Pure; tested in writing-goal-model.test.js.
// Stored in storage.local:
//   writing_days_v1: { goal: words a day | null, days: { "YYYY-MM-DD": { notes: { id: { start, now, skip } }, ms, goal, reached } } }
//     start: the note's words at its first edit that day; now: its words after the last one;
//     skip: words that came in as a block (a paste of more than PASTE_WORDS, a saved clip, a journal
//     piece), which aren't writing. A note's words that day = now − start − skip, never below 0.
//     ms: active writing time (time between edits, each gap counted up to IDLE_MS, as reading_stats).
//     goal: the goal that day (so changing it later doesn't rewrite past days); reached: the day's
//     "Goal reached" was said (once a day, in any window).
// Days older than KEEP_DAYS go. `var`: see listen-model.js.
var WritingGoalModel = (() => {
  const KEY = "writing_days_v1";
  const GOALS = [150, 300, 500, 750];
  const DEFAULT_GOAL = 300;
  const SPRINTS = [10, 15, 25];
  const PASTE_WORDS = 150;   // a change that adds more than this at once isn't typing
  const IDLE_MS = 120000;    // as ReadingStatsModel.IDLE_MS
  const KEEP_DAYS = 63;
  const DOTS = 14;
  const MIN_GOAL = 10, MAX_GOAL = 20000;

  const pad2 = (n) => String(n).padStart(2, "0");
  function dayKey(t) { const d = new Date(t); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
  // Day by day through the calendar (not ±24 h steps, which drift on daylight-saving days).
  function shiftDay(day, n) { const [y, m, d] = String(day).split("-").map(Number); return dayKey(new Date(y, m - 1, d + n).getTime()); }
  const isDay = (day) => /^\d{4}-\d{2}-\d{2}$/.test(String(day));
  const whole = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

  const validGoal = (n) => Number.isInteger(n) && n >= MIN_GOAL && n <= MAX_GOAL;
  // "500", " 1,000 " → a whole number of words, or null.
  function parseGoal(text) {
    const n = Number(String(text ?? "").replace(/[\s,.]/g, ""));
    return validGoal(n) ? n : null;
  }

  function normNote(n) {
    const start = whole(n && n.start), now = whole(n && n.now), skip = whole(n && n.skip);
    return skip ? { start, now, skip } : { start, now };
  }
  function normDay(d) {
    const notes = Object.create(null);
    for (const [id, n] of Object.entries((d && d.notes) || {})) if (id) notes[id] = normNote(n);
    const out = { notes, ms: whole(d && d.ms) };
    if (d && validGoal(d.goal)) out.goal = d.goal;
    if (d && d.reached) out.reached = true;
    return out;
  }
  function normalize(raw) {
    const days = {};
    for (const [day, d] of Object.entries((raw && raw.days) || {})) if (isDay(day)) days[day] = normDay(d);
    return { goal: raw && validGoal(raw.goal) ? raw.goal : null, days };
  }
  function prune(state, today) {
    const oldest = shiftDay(today, -KEEP_DAYS);
    for (const day of Object.keys(state.days)) if (day < oldest) delete state.days[day];
    return state;
  }
  // A copy of the state with that day's record copied too, ready to change.
  function withDay(state, day) {
    const s = normalize(state);
    s.days[day] = s.days[day] || { notes: Object.create(null), ms: 0 };
    if (s.goal) s.days[day].goal = s.goal;
    return s;
  }

  function setGoal(state, goal, today) {
    if (!validGoal(goal)) throw new Error("Pick a goal from 10 words");
    const s = normalize(state);
    s.goal = goal;
    if (today && s.days[today]) s.days[today].goal = goal; // today follows the new goal; past days keep theirs
    return s;
  }
  function removeGoal(state) { return { ...normalize(state), goal: null }; }

  // One change to a note: its words went from `before` to `after`. bulk: it was a block put in
  // (a saved clip, a journal piece). A change that adds more than PASTE_WORDS is a block too; taking
  // out more than that at once (undoing a paste, cutting a block) takes from the block first.
  function change(state, { day, id, before, after, bulk = false }) {
    if (!isDay(day) || !id) return normalize(state);
    const s = withDay(state, day);
    const d = s.days[day];
    before = whole(before); after = whole(after);
    const n = d.notes[id] ? { skip: 0, ...d.notes[id] } : { start: before, now: before, skip: 0 };
    const delta = after - before;
    if (delta > 0 && (bulk || delta > PASTE_WORDS)) n.skip += delta;
    else if (delta < -PASTE_WORDS) n.skip = Math.max(0, n.skip + delta);
    n.now = after;
    d.notes[id] = normNote(n);
    return prune(s, day);
  }
  function addTime(state, day, ms) {
    if (!isDay(day) || !(ms > 0)) return normalize(state);
    const s = withDay(state, day);
    s.days[day].ms += whole(ms);
    return prune(s, day);
  }
  // The time between two edits that counts as writing (the first edit after opening a note adds none).
  function activeGap(last, now, idleMs = IDLE_MS) {
    if (!(last > 0) || !(now > last)) return 0;
    return Math.min(now - last, idleMs);
  }

  const noteWords = (n) => Math.max(0, (n.now || 0) - (n.start || 0) - (n.skip || 0));
  function dayWords(state, day) {
    const d = state && state.days && state.days[day];
    return d ? Object.values(d.notes || {}).reduce((a, n) => a + noteWords(n), 0) : 0;
  }
  const dayGoal = (state, day) => (state.days[day] && state.days[day].goal) || state.goal || null;
  function met(state, day) {
    const goal = dayGoal(state, day);
    return !!goal && dayWords(state, day) >= goal;
  }
  // Days in a row the goal was met, back from today; today still open doesn't break it.
  function streak(state, today) {
    state = normalize(state);
    if (!state.goal) return 0;
    let day = met(state, today) ? today : shiftDay(today, -1);
    let n = 0;
    while (met(state, day) && n <= KEEP_DAYS) { n++; day = shiftDay(day, -1); }
    return n;
  }
  // The last DOTS days, oldest first.
  function dots(state, today, count = DOTS) {
    state = normalize(state);
    return Array.from({ length: count }, (_, i) => {
      const day = shiftDay(today, i - count + 1);
      return { day, words: dayWords(state, day), met: met(state, day), today: day === today };
    });
  }
  // The first time today's words reach the goal: { state (reached saved), first: true }.
  function reach(state, day) {
    const s = normalize(state);
    if (!s.goal || !s.days[day] || s.days[day].reached || dayWords(s, day) < dayGoal(s, day)) return { state: s, first: false };
    s.days[day].reached = true;
    return { state: s, first: true };
  }

  const fmt = (n) => n.toLocaleString("en-US");
  const wordsLabel = (n) => `${fmt(n)} ${n === 1 ? "word" : "words"}`;
  function view(state, today) {
    state = normalize(state);
    const goal = state.goal ? dayGoal(state, today) : null;
    const words = dayWords(state, today);
    const n = streak(state, today);
    return {
      goal, words, done: !!goal && words >= goal, fraction: goal ? Math.min(1, words / goal) : 0,
      streak: n, ms: (state.days[today] && state.days[today].ms) || 0,
      line: goal ? `${fmt(words)} of ${wordsLabel(goal)}` : wordsLabel(words), // "120 of 300 words"
      bar: goal ? `${fmt(words)} / ${fmt(goal)} today` : "",                   // the editor's "212 / 300 today"
      streakLine: n ? `${n}-day streak` : "",
    };
  }
  // The evening card's "Wrote 240 words".
  function todayLabel(state, today) {
    const words = dayWords(normalize(state), today);
    return words ? `Wrote ${wordsLabel(words)}` : "";
  }
  // "15 min · 240 words" when a writing timer ends.
  function sprintLine(ms, words) { return `${Math.max(1, Math.round(ms / 60000))} min · ${wordsLabel(whole(words))}`; }
  // The countdown: "14:05".
  function clock(msLeft) {
    const s = Math.max(0, Math.ceil(msLeft / 1000));
    return `${Math.floor(s / 60)}:${pad2(s % 60)}`;
  }

  return {
    KEY, GOALS, DEFAULT_GOAL, SPRINTS, PASTE_WORDS, IDLE_MS, KEEP_DAYS, DOTS,
    dayKey, shiftDay, validGoal, parseGoal, normalize, setGoal, removeGoal, change, addTime, activeGap,
    dayWords, met, streak, dots, reach, view, todayLabel, sprintLine, clock,
  };
})();
if (typeof module !== "undefined") module.exports = WritingGoalModel;
