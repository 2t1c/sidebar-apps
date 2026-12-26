// A task's scratchpad (pure; tested in task-pad-model.test.js). Stored on the task as Markdown text
// (`details`): "- [ ] step", "- [x] step", "- point", anything else is a plain line.
const TaskPadModel = (() => {
  const CHECK = /^\s*(?:[-*•]\s+)?\[([ xX]?)\](?:\s+(.*))?$/;
  const BULLET = /^\s*[-*•](?:\s+(.*))?$/;
  const row = (kind, text = "", done = false) => ({ kind, text, done });
  function parseLine(line) {
    let hit = CHECK.exec(line);
    if (hit) return row("check", hit[2] || "", /x/i.test(hit[1]));
    hit = BULLET.exec(line);
    return hit ? row("bullet", hit[1] || "") : row("text", line);
  }
  const lines = (text) => String(text || "").replace(/\r\n?/g, "\n").split("\n");
  const parse = (text) => lines(text).map(parseLine);
  const line = ({ kind, text, done }) => kind === "check" ? `- [${done ? "x" : " "}] ${text}`.trimEnd() : kind === "bullet" ? `- ${text}`.trimEnd() : text.trimEnd();
  // Empty lines at the end are where you were about to write, not content.
  function serialize(rows) {
    let end = rows.length;
    while (end && !rows[end - 1].text.trim()) end--;
    return rows.slice(0, end).map(line).join("\n");
  }
  function progress(text) {
    const steps = parse(text).filter((r) => r.kind === "check" && r.text.trim());
    return { done: steps.filter((r) => r.done).length, total: steps.length };
  }
  function label(text) {
    const { done, total } = progress(text);
    return total ? `${done}/${total} subtasks` : "";
  }
  // What a line becomes while you type: "- " a bullet, "[] " a checkbox (the space makes it).
  function typed(kind, text) {
    if (kind !== "check" && /^(?:[-*•] )?\[[ xX]?\] /.test(text)) return parseLine(text);
    if (kind === "text" && /^[-*•] /.test(text)) return parseLine(text);
    return null;
  }
  // Several lines arriving in one row (Enter, paste, drop). Unmarked lines take the row's kind, so a
  // plain list pasted into a checkbox becomes checkboxes. `caret` → the row and column it lands on.
  function split(from, value, caret) {
    const before = lines(value.slice(0, caret)), all = lines(value);
    const rows = all.map((text, i) => {
      if (i === 0) return { ...from, text };
      const next = parseLine(text);
      return next.kind === "text" && from.kind !== "text" ? row(from.kind, text) : next;
    });
    const at = before.length - 1;
    const cut = all[at].length - rows[at].text.length; // a marker taken off the front
    return { rows, at, column: Math.max(0, before[at].length - cut) };
  }
  return { row, parse, serialize, progress, label, typed, split };
})();
if (typeof module !== "undefined") module.exports = TaskPadModel;
