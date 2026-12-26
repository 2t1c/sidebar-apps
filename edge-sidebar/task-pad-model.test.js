const test = require("node:test");
const assert = require("node:assert/strict");
const Pad = require("./task-pad-model.js");
const Tasks = require("./task-calendar-model.js");
const Store = require("./task-calendar-store.js");

test("text, bullets and checkboxes survive a round trip", () => {
  const text = "Call the vendor\n- first point\n\n- [ ] open step\n- [x] done step";
  assert.deepEqual(Pad.parse(text).map((r) => [r.kind, r.text, r.done]), [["text", "Call the vendor", false], ["bullet", "first point", false],
    ["text", "", false], ["check", "open step", false], ["check", "done step", true]]);
  assert.equal(Pad.serialize(Pad.parse(text)), text);
  assert.equal(Pad.serialize(Pad.parse("a\r\n- [ ]\n\n")), "a");
  assert.equal(Pad.serialize(Pad.parse("")), "");
});

test("progress counts written checkboxes only", () => {
  assert.equal(Pad.label("- [x] a\n- [ ] b\n- [ ]\n- c"), "1/2 subtasks");
  assert.equal(Pad.label("- c\nnotes"), "");
});

test("typing a marker changes the line once its space is there", () => {
  assert.equal(Pad.typed("text", "-"), null);
  assert.equal(Pad.typed("text", "- ").kind, "bullet");
  assert.equal(Pad.typed("text", "[]"), null);
  assert.equal(Pad.typed("text", "[] ").kind, "check");
  assert.equal(Pad.typed("bullet", "[] step").text, "step");
  assert.equal(Pad.typed("check", "- x"), null);
  assert.equal(Pad.typed("text", "-5 degrees"), null);
});

test("lines pasted into a row: unmarked ones take its kind, marks are read", () => {
  const into = Pad.split(Pad.row("check", "", true), "one\ntwo\n- [x] three", 7);
  assert.deepEqual(into.rows.map((r) => [r.kind, r.text, r.done]), [["check", "one", true], ["check", "two", false], ["check", "three", true]]);
  assert.deepEqual([into.at, into.column], [1, 3]);
  const plain = Pad.split(Pad.row("text"), "a\n- b", 5);
  assert.deepEqual([plain.rows[1].kind, plain.rows[1].text, plain.at, plain.column], ["bullet", "b", 1, 1]);
});

test("a task keeps its scratchpad: add, edit, move, finish, delete and undo", () => {
  let state = Store.apply(null, { op: "add", fields: { id: "t", title: "Tracking", details: "- [ ] a\r\n- b\n" }, now: 1 });
  assert.equal(state.tasks[0].details, "- [ ] a\n- b");
  state = Store.apply(state, { op: "update", id: "t", fields: { scheduledDate: "2026-12-26" }, now: 2 });
  state = Store.apply(state, { op: "update", id: "t", fields: { details: "- [x] a" }, now: 3 });
  state = Store.apply(state, { op: "complete", id: "t", now: 4 });
  const saved = Tasks.normalize(JSON.parse(JSON.stringify(state))).tasks[0];
  assert.deepEqual([saved.details, saved.title, saved.scheduledDate], ["- [x] a", "Tracking", "2026-12-26"]);
  const gone = Store.apply(state, { op: "remove", id: "t" });
  assert.equal(Store.apply(gone, { op: "restore", task: saved }).tasks[0].details, "- [x] a");
  assert.equal(Store.apply(state, { op: "update", id: "t", fields: { details: "" }, now: 5 }).tasks[0].details, "");
});

test("older tasks have an empty scratchpad; a too long one is refused, not cut", () => {
  assert.equal(Tasks.normalize({ tasks: [{ id: "o", title: "Old" }] }).tasks[0].details, "");
  assert.throws(() => Tasks.add(null, { title: "Long", details: "x".repeat(10001) }), /10,000/);
});
