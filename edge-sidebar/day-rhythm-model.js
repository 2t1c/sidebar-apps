// The daily rhythm: an end-of-day reflection note (what got done, a few lines on how it went,
// and a Tomorrow list that becomes tomorrow's tasks) and the morning carry-over of unfinished
// work. Pure; used by panel/rhythm.js and tests.
const DayRhythmModel = (() => {
  const HEAD_DONE = "## Done today";
  const HEAD_REFLECT = "## How did today go?";
  const HEAD_TOMORROW = "## Tomorrow";
  const isHeading = (line) => /^\s{0,3}#{1,6}\s+/.test(line);
  const TASK = /^\s{0,3}[-*+]\s+\[([ xX])\]\s*(.*)$/;

  function minutesLabel(ms) {
    const minutes = Math.round(ms / 60000);
    if (minutes < 60) return `${minutes}m`;
    return `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`;
  }

  // The "Done today" lines: one ticked box per finished task, with its focus time.
  function doneLines(done) {
    if (!done.length) return ["No tasks finished today."];
    return done.map((task) => `- [x] ${task.title}${task.actualMs >= 60000 ? ` · ${minutesLabel(task.actualMs)} focused` : ""}`);
  }
  function focusLine(focusMs, rounds) {
    return focusMs >= 60000 ? `Focused ${minutesLabel(focusMs)}${rounds ? ` in ${rounds} round${rounds === 1 ? "" : "s"}` : ""}.` : "";
  }

  // A new reflection note for a day.
  function reflectionText({ dateLabel, done = [], focusMs = 0, rounds = 0 }) {
    const focus = focusLine(focusMs, rounds);
    return [`# ${dateLabel}`, HEAD_DONE, ...doneLines(done), ...(focus ? [focus] : []), "", HEAD_REFLECT, "", "", HEAD_TOMORROW, "- [ ] "].join("\n");
  }

  // Reopening the reflection refreshes "Done today" (and the focus line) and keeps the rest as written.
  function refreshDone(text, { done = [], focusMs = 0, rounds = 0 }) {
    const lines = String(text).split("\n");
    const start = lines.findIndex((line) => line.trim() === HEAD_DONE);
    if (start < 0) return text;
    let end = start + 1;
    while (end < lines.length && !isHeading(lines[end])) end++;
    // Keep a blank line before the next heading if there was one.
    const tail = end > start + 1 && lines[end - 1].trim() === "" ? [""] : [];
    const focus = focusLine(focusMs, rounds);
    return [...lines.slice(0, start + 1), ...doneLines(done), ...(focus ? [focus] : []), ...tail, ...lines.slice(end)].join("\n");
  }

  // The checkbox lines under "Tomorrow" (up to the next heading), in order; empty ones are skipped.
  // heading: another list's heading (the weekly review's "Next week" uses the same step).
  const TOMORROW = /^\s{0,3}#{1,6}\s+(tomorrow|ngày mai)\b/i;
  function tomorrowLines(text, heading = TOMORROW) {
    const lines = String(text).split("\n");
    const start = lines.findIndex((line) => heading.test(line));
    if (start < 0) return [];
    const out = [];
    for (let i = start + 1; i < lines.length && !isHeading(lines[i]); i++) {
      const match = TASK.exec(lines[i]);
      if (match && match[2].trim()) out.push({ text: match[2].trim(), checked: /x/i.test(match[1]) });
    }
    return out;
  }

  // Matches the Tomorrow lines to the tasks they made last time. Same text → same task; a line
  // whose text changed at the same position → that task, renamed; anything else is new. Links
  // left over were deleted from the note.
  function plan(links, lines) {
    const used = new Set();
    const result = lines.map((line) => {
      const same = links.findIndex((link, i) => !used.has(i) && link.text === line.text);
      if (same >= 0) { used.add(same); return { kind: "keep", line, link: links[same] }; }
      return null;
    });
    lines.forEach((line, index) => {
      if (result[index]) return;
      if (index < links.length && !used.has(index)) { used.add(index); result[index] = { kind: "rename", line, link: links[index] }; }
      else result[index] = { kind: "create", line };
    });
    return { items: result, dropped: links.filter((_, i) => !used.has(i)) };
  }

  // Open tasks from earlier days: what the morning asks about.
  function carriedOver(tasks, today) {
    return tasks.filter((task) => task.status === "todo" && task.scheduledDate && task.scheduledDate < today)
      .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || String(a.startTime || "99").localeCompare(String(b.startTime || "99")));
  }

  // A new plan line that names a task already open on that day (the same title, ignoring case, spaces
  // and accents' composed form): that task, so two lists naming it make one task. taken: ids already used.
  const sameTitle = (title) => String(title || "").normalize("NFC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
  function adoptable(tasks, fields, taken = new Set()) {
    if (!fields || !fields.title || !fields.scheduledDate) return null;
    const want = sameTitle(fields.title);
    return (tasks || []).find((task) => task.status === "todo" && task.scheduledDate === fields.scheduledDate && !taken.has(task.id) && sameTitle(task.title) === want) || null;
  }

  return { reflectionText, refreshDone, tomorrowLines, plan, carriedOver, minutesLabel, adoptable, HEAD_TOMORROW };
})();
if (typeof module !== "undefined") module.exports = DayRhythmModel;
