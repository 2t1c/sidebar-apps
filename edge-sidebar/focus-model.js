// Pure Focus state and calendar math. The side panel supplies Date.now() and
// persists the returned state; no timer needs to run in the background.
const FocusModel = (() => {
  const MINUTE = 60000;
  const MAX_BREAK_MS = 120 * MINUTE;
  const CHECKIN_OPTIONS = [0, 25, 45, 60];
  const empty = () => ({ version: 1, phase: "focus", focus: { intervals: [], startedAt: null, lastCheckinMs: 0, taskId: null }, break: null, rounds: [], checklist: [], checks: {}, checkinMinutes: 45 });
  const validTime = (value) => Number.isFinite(value) && value >= 0;
  const dateKey = (time) => {
    const d = new Date(time);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const normalizeIntervals = (input) => Array.isArray(input) ? input.filter((pair) =>
    Array.isArray(pair) && validTime(pair[0]) && validTime(pair[1]) && pair[1] >= pair[0]
  ).map((pair) => [pair[0], pair[1]]) : [];
  function normalize(input) {
    const state = empty();
    if (!input || typeof input !== "object") return state;
    state.phase = input.phase === "break" ? "break" : "focus";
    state.focus = {
      intervals: normalizeIntervals(input.focus?.intervals),
      startedAt: validTime(input.focus?.startedAt) ? input.focus.startedAt : null,
      lastCheckinMs: validTime(input.focus?.lastCheckinMs) ? input.focus.lastCheckinMs : 0,
      taskId: typeof input.focus?.taskId === "string" && input.focus.taskId.trim() ? input.focus.taskId : null
    };
    state.checkinMinutes = CHECKIN_OPTIONS.includes(input.checkinMinutes) ? input.checkinMinutes : 45;
    if (input.break && typeof input.break === "object") {
      state.break = {
        durationMs: Math.min(MAX_BREAK_MS, Math.max(MINUTE, Number(input.break.durationMs) || MINUTE)),
        elapsedMs: Math.max(0, Number(input.break.elapsedMs) || 0),
        startedAt: validTime(input.break.startedAt) ? input.break.startedAt : null
      };
    }
    if (state.phase === "break" && !state.break) state.phase = "focus";
    state.rounds = Array.isArray(input.rounds) ? input.rounds.filter((round) => round && validTime(round.finishedAt)).map((round) => ({
      id: String(round.id || round.finishedAt), finishedAt: round.finishedAt, intervals: normalizeIntervals(round.intervals),
      taskId: typeof round.taskId === "string" && round.taskId.trim() ? round.taskId : null
    })) : [];
    state.checklist = Array.isArray(input.checklist) ? input.checklist.filter((item) => item && typeof item.text === "string" && item.text.trim()).map((item) => ({ id: String(item.id), text: item.text.trim().slice(0, 180) })) : [];
    if (input.checks && typeof input.checks === "object") {
      for (const [day, ids] of Object.entries(input.checks)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Array.isArray(ids)) state.checks[day] = ids.map(String);
      }
    }
    return state;
  }
  const clone = (state) => structuredClone(normalize(state));
  const intervalTotal = (intervals) => intervals.reduce((total, [start, end]) => total + Math.max(0, end - start), 0);
  const liveIntervals = (state, now) => state.focus.intervals.concat(state.phase === "focus" && state.focus.startedAt !== null ? [[state.focus.startedAt, Math.max(state.focus.startedAt, now)]] : []);
  function start(state, now, taskId = null) {
    const next = clone(state);
    if (next.phase !== "focus" || next.focus.startedAt !== null) return next;
    if (!next.focus.intervals.length) next.focus.taskId = typeof taskId === "string" && taskId.trim() ? taskId : null;
    next.focus.startedAt = now;
    return next;
  }
  function pause(state, now) {
    const next = clone(state);
    if (next.phase === "focus" && next.focus.startedAt !== null) {
      next.focus.intervals.push([next.focus.startedAt, Math.max(next.focus.startedAt, now)]);
      next.focus.startedAt = null;
    } else if (next.phase === "break" && next.break && next.break.startedAt !== null) {
      next.break.elapsedMs += Math.max(0, now - next.break.startedAt);
      next.break.startedAt = null;
    }
    return next;
  }
  function finish(state, now) {
    const next = pause(state, now);
    if (next.phase !== "focus") return next;
    const duration = intervalTotal(next.focus.intervals);
    if (duration < 1000) return next;
    next.rounds.push({ id: `${now}-${Math.random().toString(36).slice(2, 8)}`, finishedAt: now, intervals: next.focus.intervals,
      taskId: next.focus.taskId });
    next.focus = { intervals: [], startedAt: null, lastCheckinMs: 0, taskId: null };
    next.phase = "break";
    next.break = { durationMs: Math.min(MAX_BREAK_MS, Math.max(MINUTE, Math.round(duration / 5 / MINUTE) * MINUTE)), elapsedMs: 0, startedAt: null };
    return next;
  }
  function startBreak(state, now) {
    const next = clone(state);
    if (next.phase === "break" && next.break && next.break.startedAt === null && breakRemaining(next, now) > 0) next.break.startedAt = now;
    return next;
  }
  function breakRemaining(state, now) {
    const b = state.break;
    if (!b) return 0;
    return Math.max(0, b.durationMs - b.elapsedMs - (b.startedAt === null ? 0 : Math.max(0, now - b.startedAt)));
  }
  function adjustBreak(state, minutes) {
    const next = clone(state);
    if (next.phase !== "break" || !next.break || !Number.isFinite(minutes)) return next;
    next.break.durationMs = Math.min(MAX_BREAK_MS, Math.max(MINUTE, next.break.durationMs + Math.trunc(minutes) * MINUTE));
    return next;
  }
  function checkinDue(state, now) {
    if (state.phase !== "focus" || state.focus.startedAt === null || !state.checkinMinutes) return false;
    const worked = intervalTotal(liveIntervals(state, now));
    return worked >= state.focus.lastCheckinMs + state.checkinMinutes * MINUTE;
  }
  function acknowledgeCheckin(state, now) {
    const next = clone(state);
    if (next.phase === "focus") next.focus.lastCheckinMs = intervalTotal(liveIntervals(next, now));
    return next;
  }
  function setCheckinMinutes(state, minutes) {
    const next = clone(state);
    if (CHECKIN_OPTIONS.includes(minutes)) next.checkinMinutes = minutes;
    return next;
  }
  function nextRound(state) {
    const next = clone(state);
    if (next.phase === "break") { next.phase = "focus"; next.break = null; next.focus = { intervals: [], startedAt: null, lastCheckinMs: 0, taskId: null }; }
    return next;
  }
  function daily(state, now, days = 14) {
    const result = [];
    for (let offset = days - 1; offset >= 0; offset--) {
      const day = new Date(now);
      day.setHours(0, 0, 0, 0);
      day.setDate(day.getDate() - offset);
      result.push({ date: dateKey(day.getTime()), ms: 0, rounds: 0 });
    }
    const byDate = new Map(result.map((day) => [day.date, day]));
    const addInterval = ([start, end]) => {
      let cursor = start;
      while (cursor < end) {
        const day = new Date(cursor);
        const nextMidnight = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
        const stop = Math.min(end, nextMidnight);
        const bucket = byDate.get(dateKey(cursor));
        if (bucket) bucket.ms += stop - cursor;
        cursor = stop;
      }
    };
    for (const round of state.rounds) {
      round.intervals.forEach(addInterval);
      const bucket = byDate.get(dateKey(round.finishedAt));
      if (bucket) bucket.rounds++;
    }
    liveIntervals(state, now).forEach(addInterval);
    return result;
  }
  function checklistStatus(state, now) {
    const ids = new Set(state.checks[dateKey(now)] || []);
    return { done: state.checklist.filter((item) => ids.has(item.id)).length, total: state.checklist.length };
  }
  function toggleCheck(state, id, now) {
    const next = clone(state);
    if (!next.checklist.some((item) => item.id === id)) return next;
    const day = dateKey(now);
    const ids = new Set(next.checks[day] || []);
    if (ids.has(id)) ids.delete(id); else ids.add(id);
    next.checks[day] = [...ids];
    return next;
  }
  function siteBreakdown(input, now, days = 14) {
    const count = Math.max(1, Math.min(31, Math.trunc(days) || 14));
    const keys = [];
    const byDate = new Map();
    for (let offset = count - 1; offset >= 0; offset--) {
      const day = new Date(now);
      day.setHours(0, 0, 0, 0);
      day.setDate(day.getDate() - offset);
      const key = dateKey(day.getTime());
      keys.push(key);
      byDate.set(key, new Map());
    }
    const validSite = (site) => typeof site === "string" && site.length <= 253 && /^[a-z0-9.-]+$/i.test(site);
    const add = (day, site, ms) => {
      if (!byDate.has(day) || !validSite(site) || !Number.isFinite(ms) || ms <= 0) return;
      const bucket = byDate.get(day);
      bucket.set(site, (bucket.get(site) || 0) + ms);
    };
    if (input?.days && typeof input.days === "object") {
      for (const key of keys) {
        const bucket = input.days[key];
        if (!bucket || typeof bucket !== "object") continue;
        for (const [site, ms] of Object.entries(bucket)) add(key, site, ms);
      }
    }
    const active = input?.active;
    if (active && validSite(active.site) && validTime(active.startedAt)) {
      const earliest = new Date(now);
      earliest.setHours(0, 0, 0, 0);
      earliest.setDate(earliest.getDate() - count + 1);
      // Match FocusSiteModel.advance exactly: a stale open interval credits
      // its first 90 seconds, not the last 90 seconds before this render.
      const end = Math.min(now, active.startedAt + 90000);
      let cursor = Math.max(active.startedAt, earliest.getTime());
      while (cursor < end) {
        const date = new Date(cursor);
        const stop = Math.min(end, new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime());
        add(dateKey(cursor), active.site, stop - cursor);
        cursor = stop;
      }
    }
    const totals = new Map();
    const todayMap = byDate.get(keys.at(-1));
    for (const bucket of byDate.values()) {
      for (const [site, ms] of bucket) totals.set(site, (totals.get(site) || 0) + ms);
    }
    const ordered = (map) => [...map.entries()].map(([site, ms]) => ({ site, ms })).sort((a, b) => b.ms - a.ms || a.site.localeCompare(b.site));
    return { today: ordered(todayMap), last14: ordered(totals), todayMs: [...todayMap.values()].reduce((a, b) => a + b, 0), totalMs: [...totals.values()].reduce((a, b) => a + b, 0) };
  }
  return { empty, normalize, dateKey, intervalTotal, liveIntervals, start, pause, finish, startBreak, breakRemaining, adjustBreak, checkinDue, acknowledgeCheckin, setCheckinMinutes, nextRound, daily, checklistStatus, toggleCheck, siteBreakdown };
})();
if (typeof module !== "undefined") module.exports = FocusModel;
