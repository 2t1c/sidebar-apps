// Shared, local-only task data for Focus and the built-in Calendar.
// Callers persist the returned state in chrome.storage.local.
const TaskCalendarModel = (() => {
  const STORAGE_KEY = "sidebar_task_calendar_v1";
  const MAX_TITLE = 300;
  const MAX_DETAILS = 10000;
  const MAX_MINUTES = 1440;
  const MAX_ACTUAL_MS = 100000 * 60000;
  const empty = () => ({ version: 2, tasks: [], ignoredRoundIds: [] });
  const validTimestamp = (value) => Number.isFinite(value) && value >= 0;
  const validActualMs = (value) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_ACTUAL_MS;
  const validRoundId = (value) => typeof value === "string" && !!value.trim() && value.length <= 128 && !/[\u0000-\u001f]/.test(value);
  const intervalTotal = (intervals) => intervals.reduce((sum, [start, end]) => sum + end - start, 0);
  function normalizeRound(source, strict = false) {
    const fail = () => {
      if (strict) throw new Error("Choose a finished Focus round with a valid duration.");
      return null;
    };
    if (!source || typeof source !== "object" || Array.isArray(source) ||
      !validRoundId(source.id) || !validTimestamp(source.finishedAt) ||
      !Array.isArray(source.intervals) || !source.intervals.length || source.intervals.length > 1000) return fail();
    const intervals = [];
    for (const pair of source.intervals) {
      if (!Array.isArray(pair) || pair.length !== 2 || !validTimestamp(pair[0]) ||
        !validTimestamp(pair[1]) || pair[1] < pair[0]) return fail();
      if (pair[1] > pair[0]) intervals.push([pair[0], pair[1]]);
    }
    if (!intervals.length) return fail();
    intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged = [];
    for (const [start, end] of intervals) {
      const last = merged.at(-1);
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    const ms = intervalTotal(merged);
    if (!validActualMs(ms) || ms === 0) return fail();
    return { id: source.id, finishedAt: source.finishedAt, intervals: merged };
  }
  const sessionDuration = (round) => intervalTotal(normalizeRound(round, true).intervals);
  function timeFields(source, sessions) {
    const recordedMs = sessions.reduce((sum, round) => sum + intervalTotal(round.intervals), 0);
    const oldMinutes = optionalMinutes(source.actualMinutes, 100000, 0);
    const oldMs = (Number.isNaN(oldMinutes) || oldMinutes === null ? 0 : oldMinutes) * 60000;
    let priorActualMs;
    if (validActualMs(source.priorActualMs)) priorActualMs = source.priorActualMs;
    else if (sessions.length) {
      // A damaged v2 record without its baseline must not count its derived
      // actualMinutes once more on top of the linked sessions.
      const oldTotal = validActualMs(source.actualMs) ? source.actualMs : oldMs;
      priorActualMs = Math.max(0, oldTotal - recordedMs);
    } else priorActualMs = oldMs;
    const actualMs = Math.min(MAX_ACTUAL_MS, priorActualMs + recordedMs);
    return { priorActualMs, focusSessions: sessions, actualMs, actualMinutes: Math.round(actualMs / 60000) };
  }
  const dateKey = (time) => {
    const date = new Date(time);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [year, month, day] = value.split("-").map(Number);
    if (year < 1 || year > 9999) return false;
    const date = new Date(year, month - 1, day, 12);
    date.setFullYear(year);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  }
  function validStartTime(value) {
    return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  }
  function optionalMinutes(value, max = MAX_MINUTES, minimum = 1) {
    if (value === null || value === undefined || value === "") return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= minimum && number <= max ? number : NaN;
  }
  function optionalEffort(value) {
    if (value === null || value === undefined || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 1 && number <= 5 && number * 2 === Math.round(number * 2) ? number : NaN;
  }
  function startMinutes(time) {
    const [hour, minute] = time.split(":").map(Number);
    return hour * 60 + minute;
  }
  function taskFields(source, strict = false) {
    const title = typeof source.title === "string" ? source.title.trim().slice(0, MAX_TITLE) : "";
    if (!title) {
      if (strict) throw new Error("Add a task name.");
      return null;
    }
    // The scratchpad: Markdown text (task-pad-model.js).
    let details = typeof source.details === "string" ? source.details.replace(/\r\n?/g, "\n").trimEnd() : "";
    if (details.length > MAX_DETAILS) {
      if (strict) throw new Error("The scratchpad holds up to 10,000 characters.");
      details = details.slice(0, MAX_DETAILS);
    }
    let scheduledDate = source.scheduledDate ?? null;
    if (scheduledDate !== null && !validDate(scheduledDate)) {
      if (strict) throw new Error("Choose a valid date.");
      scheduledDate = null;
    }
    let startTime = source.startTime ?? null;
    if (startTime === "") startTime = null;
    if (startTime !== null && !validStartTime(startTime)) {
      if (strict) throw new Error("Choose a valid start time.");
      startTime = null;
    }
    let durationMinutes = optionalMinutes(source.durationMinutes);
    if (Number.isNaN(durationMinutes)) {
      if (strict) throw new Error("Time blocks must be 1–1440 minutes.");
      durationMinutes = null;
    }
    if (startTime !== null && durationMinutes !== null && startMinutes(startTime) + durationMinutes > 1440) {
      if (strict) throw new Error("A time block must end by midnight.");
      startTime = null;
      durationMinutes = null;
    }
    if (!scheduledDate || startTime === null || durationMinutes === null) {
      if (strict && (startTime !== null || durationMinutes !== null)) throw new Error("A time block needs a date, start time, and length.");
      startTime = null;
      durationMinutes = null;
    }
    let estimateMinutes = optionalMinutes(source.estimateMinutes);
    if (Number.isNaN(estimateMinutes)) {
      if (strict) throw new Error("Estimate must be 1–1440 minutes.");
      estimateMinutes = null;
    }
    let effort = optionalEffort(source.effort);
    if (Number.isNaN(effort)) {
      if (strict) throw new Error("Effort must be 1–5 in half-point steps.");
      effort = null;
    }
    let actualMinutes = optionalMinutes(source.actualMinutes, 100000, 0);
    if (Number.isNaN(actualMinutes) || actualMinutes === null) {
      if (strict && source.actualMinutes !== undefined && source.actualMinutes !== null && source.actualMinutes !== "") throw new Error("Actual time must be a whole number of minutes.");
      actualMinutes = 0;
    }
    return { title, details, scheduledDate, startTime, durationMinutes, estimateMinutes, effort, actualMinutes };
  }
  function normalize(input) {
    const state = empty();
    if (!input || typeof input !== "object") return state;
    const ignored = new Set(Array.isArray(input.ignoredRoundIds) ? input.ignoredRoundIds.filter(validRoundId) : []);
    if (!Array.isArray(input.tasks)) {
      state.ignoredRoundIds = [...ignored];
      return state;
    }
    const ids = new Set();
    const roundIds = new Set();
    for (const [index, source] of input.tasks.entries()) {
      if (!source || typeof source !== "object") continue;
      const fields = taskFields(source);
      if (!fields) continue;
      const baseId = typeof source.id === "string" && source.id.trim() && source.id.length <= 128 && !/[\u0000-\u001f]/.test(source.id) ? source.id : `legacy-${index}`;
      let id = baseId;
      let suffix = index;
      while (ids.has(id)) {
        const ending = `-${suffix++}`;
        id = `${baseId.slice(0, 128 - ending.length)}${ending}`;
      }
      ids.add(id);
      const createdAt = validTimestamp(source.createdAt) ? source.createdAt : 0;
      const updatedAt = validTimestamp(source.updatedAt) ? source.updatedAt : createdAt;
      const completed = source.status === "done" || validTimestamp(source.completedAt);
      const completedAt = completed ? (validTimestamp(source.completedAt) ? source.completedAt : updatedAt) : null;
      const sessions = [];
      if (Array.isArray(source.focusSessions)) for (const raw of source.focusSessions) {
        const round = normalizeRound(raw);
        if (!round || roundIds.has(round.id)) continue;
        roundIds.add(round.id);
        sessions.push(round);
      }
      state.tasks.push({ id, ...fields, ...timeFields(source, sessions), status: completed ? "done" : "todo", createdAt, updatedAt, completedAt });
    }
    state.ignoredRoundIds = [...ignored].filter((id) => !roundIds.has(id));
    return state;
  }
  const clone = (input) => normalize(input);
  function atTime(now) {
    if (!validTimestamp(now)) throw new Error("Invalid task timestamp.");
    return now;
  }
  function uniqueId(tasks, requested, now) {
    const raw = requested == null ? `task-${now}-${globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)}` : String(requested);
    if (!raw.trim() || raw.length > 128 || /[\u0000-\u001f]/.test(raw) || tasks.some((task) => task.id === raw)) throw new Error("Task ID is invalid or already used.");
    return raw;
  }
  function add(input, fields, now = Date.now()) {
    const state = clone(input);
    atTime(now);
    if (!fields || typeof fields !== "object") throw new Error("Task details are missing.");
    const task = taskFields(fields, true);
    state.tasks.push({ id: uniqueId(state.tasks, fields.id, now), ...task,
      ...timeFields(task, []), status: "todo", createdAt: now, updatedAt: now, completedAt: null });
    return state;
  }
  function findTask(state, id) {
    const task = state.tasks.find((item) => item.id === id);
    if (!task) throw new Error("Task not found.");
    return task;
  }
  function update(input, id, patch, now = Date.now()) {
    const state = clone(input);
    atTime(now);
    if (!patch || typeof patch !== "object") throw new Error("Task changes are missing.");
    const task = findTask(state, id);
    const editable = ["title", "details", "scheduledDate", "startTime", "durationMinutes", "estimateMinutes", "effort", "actualMinutes"];
    const merged = { ...task };
    for (const key of editable) if (Object.hasOwn(patch, key)) merged[key] = patch[key];
    if (Object.hasOwn(patch, "scheduledDate") && (patch.scheduledDate === null || patch.scheduledDate === "")) {
      merged.scheduledDate = null;
      merged.startTime = null;
      merged.durationMinutes = null;
    } else if (Object.hasOwn(patch, "startTime") && (patch.startTime === null || patch.startTime === "")) {
      merged.startTime = null;
      merged.durationMinutes = null;
    } else if (Object.hasOwn(patch, "durationMinutes") && (patch.durationMinutes === null || patch.durationMinutes === "")) {
      merged.startTime = null;
      merged.durationMinutes = null;
    }
    const fields = taskFields(merged, true);
    if (Object.hasOwn(patch, "actualMinutes")) {
      const recordedMs = task.focusSessions.reduce((sum, round) => sum + intervalTotal(round.intervals), 0);
      const requestedMs = fields.actualMinutes * 60000;
      if (requestedMs < recordedMs) throw new Error("Actual time cannot be less than linked Focus time.");
      task.priorActualMs = requestedMs - recordedMs;
    }
    Object.assign(task, fields, timeFields(task, task.focusSessions), { updatedAt: now });
    return state;
  }
  function complete(input, id, now = Date.now()) {
    const state = clone(input);
    atTime(now);
    const task = findTask(state, id);
    if (task.status !== "done") Object.assign(task, { status: "done", completedAt: now, updatedAt: now });
    return state;
  }
  function reopen(input, id, now = Date.now()) {
    const state = clone(input);
    atTime(now);
    const task = findTask(state, id);
    if (task.status !== "todo") Object.assign(task, { status: "todo", completedAt: null, updatedAt: now });
    return state;
  }
  function remove(input, id) {
    const state = clone(input);
    const index = state.tasks.findIndex((task) => task.id === id);
    if (index < 0) throw new Error("Task not found.");
    const [removed] = state.tasks.splice(index, 1);
    const ignored = new Set(state.ignoredRoundIds);
    for (const round of removed.focusSessions) ignored.add(round.id);
    state.ignoredRoundIds = [...ignored];
    return state;
  }
  function linkedRoundIds(input) {
    return new Set(normalize(input).tasks.flatMap((task) => task.focusSessions.map((round) => round.id)));
  }
  function ignoredRoundIds(input) { return new Set(normalize(input).ignoredRoundIds); }
  function linkRound(input, id, rawRound, now = Date.now(), allowMove = true) {
    const state = clone(input);
    atTime(now);
    const round = normalizeRound(rawRound, true);
    if (!allowMove && state.ignoredRoundIds.includes(round.id)) return state;
    const target = findTask(state, id);
    if (allowMove) state.ignoredRoundIds = state.ignoredRoundIds.filter((ignored) => ignored !== round.id);
    const owner = state.tasks.find((task) => task.focusSessions.some((session) => session.id === round.id));
    if (owner === target) return state;
    if (owner && !allowMove) throw new Error("Focus round is already linked to another task.");
    const saved = owner?.focusSessions.find((session) => session.id === round.id) || round;
    if (target.actualMs + intervalTotal(saved.intervals) > MAX_ACTUAL_MS) throw new Error("Task actual time is too large.");
    if (owner) {
      owner.focusSessions = owner.focusSessions.filter((session) => session.id !== round.id);
      Object.assign(owner, timeFields(owner, owner.focusSessions), { updatedAt: now });
    }
    target.focusSessions.push(saved);
    Object.assign(target, timeFields(target, target.focusSessions), { updatedAt: now });
    return state;
  }
  const recordSession = (input, id, round, now = Date.now()) => linkRound(input, id, round, now, false);
  function unlinkRound(input, id, roundId, now = Date.now()) {
    const state = clone(input);
    atTime(now);
    const task = findTask(state, id);
    if (!validRoundId(roundId)) throw new Error("Choose a Focus round.");
    if (!task.focusSessions.some((session) => session.id === roundId)) {
      if (state.tasks.some((entry) => entry.focusSessions.some((session) => session.id === roundId))) {
        throw new Error("Focus round is linked to another task.");
      }
      if (!state.ignoredRoundIds.includes(roundId)) state.ignoredRoundIds.push(roundId);
      return state;
    }
    task.focusSessions = task.focusSessions.filter((session) => session.id !== roundId);
    Object.assign(task, timeFields(task, task.focusSessions), { updatedAt: now });
    if (!state.ignoredRoundIds.includes(roundId)) state.ignoredRoundIds.push(roundId);
    return state;
  }
  function credit(input, id, minutes, now = Date.now()) {
    const state = clone(input);
    atTime(now);
    if (!Number.isSafeInteger(minutes) || minutes <= 0) throw new Error("Focus credit must be a positive whole number of minutes.");
    const task = findTask(state, id);
    if (task.actualMs + minutes * 60000 > MAX_ACTUAL_MS) throw new Error("Task actual time is too large.");
    task.priorActualMs += minutes * 60000;
    Object.assign(task, timeFields(task, task.focusSessions), { updatedAt: now });
    return state;
  }
  function taskTime(task, focusState, selectedTaskId, now = Date.now()) {
    atTime(now);
    const saved = normalize({ tasks: [task] }).tasks[0];
    if (!saved) throw new Error("Task not found.");
    const sessions = saved.focusSessions.map((round) => ({ ...round, ms: intervalTotal(round.intervals) }));
    let liveMs = 0;
    if (focusState?.phase === "focus" && selectedTaskId === saved.id) {
      const intervals = Array.isArray(focusState.focus?.intervals) ? focusState.focus.intervals.filter((pair) =>
        Array.isArray(pair) && pair.length === 2 && validTimestamp(pair[0]) && validTimestamp(pair[1]) && pair[1] > pair[0]
      ) : [];
      const startedAt = focusState.focus?.startedAt;
      if (validTimestamp(startedAt) && now > startedAt) intervals.push([startedAt, now]);
      if (intervals.length) {
        const liveRound = normalizeRound({ id: "live", finishedAt: now, intervals });
        liveMs = liveRound ? intervalTotal(liveRound.intervals) : 0;
      }
    }
    const recordedMs = saved.actualMs - saved.priorActualMs;
    return { priorMs: saved.priorActualMs, recordedMs, liveMs,
      totalMs: saved.actualMs + liveMs, sessions };
  }
  const bySchedule = (a, b) => (a.scheduledDate || "9999-12-31").localeCompare(b.scheduledDate || "9999-12-31")
    || (a.startTime || "99:99").localeCompare(b.startTime || "99:99") || a.createdAt - b.createdAt || a.id.localeCompare(b.id);
  function openTasks(input) { return clone(input).tasks.filter((task) => task.status === "todo").sort(bySchedule); }
  function forDay(input, day) {
    if (!validDate(day)) throw new Error("Choose a valid date.");
    return clone(input).tasks.filter((task) => task.scheduledDate === day).sort(bySchedule);
  }
  function unscheduled(input) { return clone(input).tasks.filter((task) => task.scheduledDate === null && task.status === "todo").sort(bySchedule); }
  function week(input, date) {
    if (!validDate(date)) throw new Error("Choose a valid date.");
    const [year, month, day] = date.split("-").map(Number);
    const cursor = new Date(year, month - 1, day, 12);
    cursor.setFullYear(year);
    cursor.setDate(cursor.getDate() - ((cursor.getDay() + 6) % 7));
    const tasks = clone(input).tasks;
    return Array.from({ length: 7 }, () => {
      const key = dateKey(cursor.getTime());
      const item = { date: key, tasks: tasks.filter((task) => task.scheduledDate === key).sort(bySchedule) };
      cursor.setDate(cursor.getDate() + 1);
      return item;
    });
  }
  function completedOnDay(input, day) {
    if (!validDate(day)) throw new Error("Choose a valid date.");
    return clone(input).tasks.filter((task) => task.status === "done" && dateKey(task.completedAt) === day)
      .sort((a, b) => b.completedAt - a.completedAt || a.id.localeCompare(b.id));
  }
  function completedHistory(input, days = 14, now = Date.now()) {
    atTime(now);
    const count = Math.max(1, Math.min(366, Math.trunc(Number(days)) || 14));
    const state = clone(input);
    const cursor = new Date(now);
    cursor.setHours(12, 0, 0, 0);
    cursor.setDate(cursor.getDate() - count + 1);
    return Array.from({ length: count }, () => {
      const date = dateKey(cursor.getTime());
      const tasks = state.tasks.filter((task) => task.status === "done" && dateKey(task.completedAt) === date)
        .sort((a, b) => b.completedAt - a.completedAt || a.id.localeCompare(b.id));
      const item = { date, tasks, count: tasks.length,
        estimatedMinutes: tasks.reduce((sum, task) => sum + (task.estimateMinutes || 0), 0),
        actualMinutes: tasks.reduce((sum, task) => sum + task.actualMinutes, 0),
        actualMs: tasks.reduce((sum, task) => sum + task.actualMs, 0) };
      cursor.setDate(cursor.getDate() + 1);
      return item;
    });
  }
  function timeblock(task) {
    if (!task?.scheduledDate || !task.startTime || !task.durationMinutes) return null;
    const end = startMinutes(task.startTime) + task.durationMinutes;
    if (!validDate(task.scheduledDate) || !validStartTime(task.startTime) || end > 1440) return null;
    return { date: task.scheduledDate, startTime: task.startTime,
      endTime: `${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`,
      durationMinutes: task.durationMinutes };
  }
  return { STORAGE_KEY, empty, normalize, dateKey, validDate, add, update, complete, reopen, remove,
    credit, recordSession, linkRound, unlinkRound, linkedRoundIds, ignoredRoundIds, taskTime, sessionDuration,
    openTasks, forDay, unscheduled, week, completedOnDay, completedHistory, timeblock };
})();
if (typeof module !== "undefined") module.exports = TaskCalendarModel;
