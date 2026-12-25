const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const panel = require("./test-support.js").panelSource();

function sourceBetween(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing ${start}`);
  return text.slice(from, to);
}
const code = sourceBetween(panel, "function replaceRichListEnter(row, start, end)", "\n}\n") + "\n}";

function enter(kind, prefix, content, start = 20, end = start) {
  const calls = [];
  const row = { dataset: { prefix }, classList: { contains: (k) => k === kind } };
  vm.runInNewContext(code + "\nreplaceRichListEnter(row, start, end);", {
    row, start, end, richContent: () => ({ textContent: content }),
    replaceRichSourceSelection: (...args) => calls.push(args),
    // Splitting the line goes through richSplitLine (closed markers on both halves); it used to be a
    // raw "\n" + next prefix through replaceRichSourceSelection.
    richSplitLine: (start, end, next) => calls.push([start, end, `\n${next}`]),
  });
  return calls[0];
}

test("Enter continues bullets, numbers and checkboxes", () => {
  assert.deepEqual(enter("bullet", "- ", "first"), [20, 20, "\n- "]);
  assert.deepEqual(enter("number", "1. ", "one"), [20, 20, "\n2. "]);
  assert.deepEqual(enter("number", "  9. ", "nine"), [20, 20, "\n  10. "]);
  assert.deepEqual(enter("task", "- [x] ", "done thing"), [20, 20, "\n- [ ] "]);
});

test("Enter on an empty list item ends the list", () => {
  assert.deepEqual(enter("bullet", "- ", "", 12), [10, 12, ""]);
  assert.deepEqual(enter("task", "- [ ] ", "  ", 16), [10, 16, ""]);
});

test("Enter elsewhere is a plain new line", () => {
  assert.deepEqual(enter("plain", "", "text"), [20, 20, "\n"]);
  assert.deepEqual(enter("heading", "# ", "Title"), [20, 20, "\n"]);
});
