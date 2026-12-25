const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./day-rhythm-model.js");

test("a reflection lists what got done, then a place to write, then Tomorrow", () => {
  const text = M.reflectionText({ dateLabel: "Monday, October 20", focusMs: 80 * 60000, rounds: 3,
    done: [{ title: "Write newsletter", actualMs: 45 * 60000 }, { title: "Call Leanne", actualMs: 0 }] });
  assert.equal(text, [
    "# Monday, October 20", "## Done today", "- [x] Write newsletter · 45m focused", "- [x] Call Leanne",
    "Focused 1h 20m in 3 rounds.", "", "## How did today go?", "", "", "## Tomorrow", "- [ ] "].join("\n"));
  assert.match(M.reflectionText({ dateLabel: "x" }), /No tasks finished today\./);
});

test("reopening refreshes Done today and keeps the writing", () => {
  const before = M.reflectionText({ dateLabel: "D", done: [{ title: "A", actualMs: 0 }] }).replace("## How did today go?\n\n", "## How did today go?\nGood day.\n");
  const after = M.refreshDone(before, { done: [{ title: "A", actualMs: 0 }, { title: "B", actualMs: 30 * 60000 }], focusMs: 30 * 60000, rounds: 1 });
  assert.match(after, /## Done today\n- \[x\] A\n- \[x\] B · 30m focused\nFocused 30m in 1 round\.\n\n## How did today go\?\nGood day\./);
  assert.equal(M.refreshDone("no headings", { done: [] }), "no headings");
});

test("Tomorrow lines are the checkboxes under the Tomorrow heading", () => {
  const text = "# D\n## Done today\n- [x] Old\n## Tomorrow\n- [ ] Call Leanne 9am\n- [x] Gym\n- [ ] \nnot a task\n## Notes\n- [ ] not tomorrow";
  assert.deepEqual(M.tomorrowLines(text), [{ text: "Call Leanne 9am", checked: false }, { text: "Gym", checked: true }]);
  assert.deepEqual(M.tomorrowLines("## Ngày mai\n- [ ] Viết bài"), [{ text: "Viết bài", checked: false }]);
  assert.deepEqual(M.tomorrowLines("nothing"), []);
});

test("plan keeps, renames, creates and drops", () => {
  const links = [{ taskId: "a", text: "Call Le" }, { taskId: "b", text: "Gym" }, { taskId: "c", text: "Read" }];
  const lines = [{ text: "Call Leanne" }, { text: "Gym" }, { text: "New thing" }, { text: "Another" }];
  const { items, dropped } = M.plan(links, lines);
  assert.deepEqual(items.map((i) => [i.kind, i.link?.taskId || null, i.line.text]),
    [["rename", "a", "Call Leanne"], ["keep", "b", "Gym"], ["rename", "c", "New thing"], ["create", null, "Another"]]);
  assert.deepEqual(dropped, []);
  const second = M.plan(links, [{ text: "Gym" }]);
  assert.deepEqual(second.items.map((i) => i.kind), ["keep"]);
  assert.deepEqual(second.dropped.map((l) => l.taskId), ["a", "c"]);
  // A line added at the top doesn't rename the others.
  const third = M.plan([{ taskId: "a", text: "A" }, { taskId: "b", text: "B" }], [{ text: "New" }, { text: "A" }, { text: "B" }]);
  assert.deepEqual(third.items.map((i) => [i.kind, i.link?.taskId || null]), [["create", null], ["keep", "a"], ["keep", "b"]]);
});

test("carried over: open tasks from earlier days, oldest first", () => {
  const tasks = [
    { id: 1, status: "todo", scheduledDate: "2026-10-19", startTime: "09:00" },
    { id: 2, status: "done", scheduledDate: "2026-10-18" },
    { id: 3, status: "todo", scheduledDate: "2026-10-20" },
    { id: 4, status: "todo", scheduledDate: null },
    { id: 5, status: "todo", scheduledDate: "2026-10-17" },
  ];
  assert.deepEqual(M.carriedOver(tasks, "2026-10-20").map((t) => t.id), [5, 1]);
});

test("a plan line adopts the open task on the same day with the same title, not a second one", () => {
  const tasks = [
    { id: "a", status: "todo", scheduledDate: "2026-11-16", title: "Call  Leanne" },
    { id: "b", status: "done", scheduledDate: "2026-11-16", title: "Gym" },
    { id: "c", status: "todo", scheduledDate: "2026-11-17", title: "Gym" },
    { id: "d", status: "todo", scheduledDate: "2026-11-16", title: "Gọi mẹ" },
  ];
  assert.equal(M.adoptable(tasks, { title: "call leanne", scheduledDate: "2026-11-16" }).id, "a");
  assert.equal(M.adoptable(tasks, { title: "Gym", scheduledDate: "2026-11-16" }), null, "a done task isn't adopted");
  assert.equal(M.adoptable(tasks, { title: "Gym", scheduledDate: "2026-11-18" }), null, "another day isn't");
  assert.equal(M.adoptable(tasks, { title: "Gọi mẹ", scheduledDate: "2026-11-16" }).id, "d", "decomposed Vietnamese matches");
  assert.equal(M.adoptable(tasks, { title: "Call Leanne", scheduledDate: "2026-11-16" }, new Set(["a"])), null, "a task this list already links");
  assert.equal(M.adoptable(tasks, { title: "", scheduledDate: "2026-11-16" }), null);
});
