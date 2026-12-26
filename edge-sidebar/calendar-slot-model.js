// Pure calendar slot math shared by pointer and keyboard scheduling. Both calendars fold free
// time, so pixels and minutes only meet through a day layout (dayLayout / yAt / minuteAt).
const CalendarSlotModel = (() => {
  const STEP = 15;
  const DAY = 1440;
  function snapMinute(minutes) {
    if (!Number.isFinite(minutes)) return 0;
    return Math.max(0, Math.min(DAY - STEP, Math.floor(minutes / STEP) * STEP));
  }
  function clampStart(startMinute, durationMinutes) {
    if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > DAY) throw new Error("Invalid time block length.");
    return Math.min(snapMinute(startMinute), Math.floor((DAY - durationMinutes) / STEP) * STEP);
  }
  function localDateKey(now) {
    const date = new Date(now);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }
  function defaultMinute(day, now = Date.now()) {
    if (day !== localDateKey(now)) return 9 * 60;
    const date = new Date(now);
    return Math.max(0, Math.min(DAY - STEP, Math.ceil((date.getHours() * 60 + date.getMinutes()) / STEP) * STEP));
  }
  function defaultDuration(startMinute, preferred = 60) {
    const start = snapMinute(startMinute);
    const length = Number.isInteger(preferred) && preferred > 0 ? preferred : 60;
    return Math.min(length, DAY - start);
  }
  function time(minutes) {
    if (!Number.isInteger(minutes) || minutes < 0 || minutes >= DAY) throw new Error("Invalid calendar time.");
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  }
  // A day column (Today and the week): hours with something in them (or near now) at full height, and every
  // free stretch of `minGap` hours or more folded into one slim row. Segments are
  // { kind: "hours" | "gap", start, end, top, height } in minutes and pixels; `expanded` lists
  // hours the person opened, which keeps any free stretch containing them at full height.
  function dayLayout({ blocks = [], now = null, whole = false, expanded = [], keep = [], hourHeight = 56, gapHeight = 28,
    minGap = 2, before = 1, after = 2, foldPast = false } = {}) {
    if (!Number.isFinite(hourHeight) || hourHeight <= 0 || !Number.isFinite(gapHeight) || gapHeight <= 0) throw new Error("Invalid calendar layout.");
    const busy = new Array(24).fill(Boolean(whole));
    const opened = new Set(expanded.map(Number));
    const mark = (hour) => { if (hour >= 0 && hour < 24) busy[hour] = true; };
    // foldPast: a block that ended before the hours around now doesn't hold its hours open.
    const pastEnd = foldPast && Number.isFinite(now) ? (Math.floor(now / 60) - before) * 60 : -1;
    let past = [];
    for (const block of blocks) {
      const start = Math.max(0, Math.min(DAY - 1, Number(block.start) || 0));
      const end = Math.max(start + 1, Math.min(DAY, Number(block.end) || 0));
      const hours = [];
      for (let hour = Math.floor(start / 60); hour < Math.ceil(end / 60); hour++) hours.push(hour);
      if (end <= pastEnd && !hours.some((h) => opened.has(h))) past.push(hours); else hours.forEach(mark);
    }
    if (Number.isFinite(now)) { const hour = Math.floor(now / 60); for (let h = hour - before; h <= hour + after; h++) mark(h); }
    for (const minute of keep) if (Number.isFinite(minute)) mark(Math.floor(minute / 60));
    // Never half a block: one that reaches into an hour that shows is shown whole.
    for (let grew = true; grew;) {
      grew = false;
      past = past.filter((hours) => { if (!hours.some((h) => busy[h])) return true; hours.forEach(mark); grew = true; return false; });
    }
    const segments = [];
    let top = 0;
    const push = (kind, start, end) => {
      const last = segments[segments.length - 1];
      const height = kind === "gap" ? gapHeight : (end - start) * hourHeight / 60;
      if (last && last.kind === "hours" && kind === "hours") { last.end = end; last.height += height; }
      else segments.push({ kind, start, end, top, height });
      top += height;
    };
    for (let hour = 0; hour < 24;) {
      if (busy[hour]) { push("hours", hour * 60, (hour + 1) * 60); hour++; continue; }
      let end = hour;
      while (end < 24 && !busy[end]) end++;
      let open = false;
      for (let h = hour; h < end; h++) if (opened.has(h)) open = true;
      push(end - hour >= minGap && !open ? "gap" : "hours", hour * 60, end * 60);
      hour = end;
    }
    return { segments, height: top, hourHeight };
  }
  function segmentAtMinute(layout, minute) {
    const m = Math.max(0, Math.min(DAY, minute));
    return layout.segments.find((s) => m >= s.start && m < s.end) || layout.segments[layout.segments.length - 1];
  }
  // Minute → pixel offset from the top of the day column (linear inside a folded row).
  function yAt(layout, minute) {
    const segment = segmentAtMinute(layout, minute);
    const m = Math.max(0, Math.min(DAY, minute));
    return segment.top + (m - segment.start) * segment.height / (segment.end - segment.start);
  }
  // Pixel offset → { minute, segment }. In a folded row the minute is proportional; callers
  // that need precision use the segment's start instead.
  function minuteAt(layout, y) {
    const offset = Math.max(0, Math.min(layout.height, y));
    const segment = layout.segments.find((s) => offset >= s.top && offset < s.top + s.height) || layout.segments[layout.segments.length - 1];
    return { minute: Math.min(DAY, segment.start + (offset - segment.top) * (segment.end - segment.start) / segment.height), segment };
  }
  // Where a block dropped at pixel offset `y` starts: the nearest quarter-hour, or the start of a
  // folded row, kept inside the day for its length.
  function dropMinute(layout, y, duration) {
    const hit = minuteAt(layout, y);
    const raw = hit.segment.kind === "gap" ? hit.segment.start : hit.minute;
    return clampStart(Math.round(raw / STEP) * STEP, duration);
  }
  // Overlapping blocks sit side by side. Items are { start, end } sorted by start; each gets
  // `lane` and `lanes`. A block counts as at least 30 minutes long, so short ones stay readable.
  function lanes(items) {
    let group = [], groupEnd = -1;
    const settle = () => {
      const ends = [];
      for (const item of group) {
        let lane = ends.findIndex((end) => end <= item.start);
        if (lane < 0) lane = ends.length;
        ends[lane] = Math.max(item.end, item.start + 30);
        item.lane = lane;
      }
      for (const item of group) item.lanes = ends.length;
    };
    for (const item of items) {
      if (group.length && item.start >= groupEnd) { settle(); group = []; groupEnd = -1; }
      group.push(item);
      groupEnd = Math.max(groupEnd, item.end, item.start + 30);
    }
    if (group.length) settle();
    return items;
  }

  return { STEP, snapMinute, clampStart, defaultMinute, defaultDuration, time,
    dayLayout, yAt, minuteAt, dropMinute, lanes };
})();
if (typeof module !== "undefined") module.exports = CalendarSlotModel;
