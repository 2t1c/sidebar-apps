const test = require("node:test");
const assert = require("node:assert/strict");
const RailModel = require("./rail-model.js");

const app = (name, inRail = true) => ({ name, url: `https://${name}.example/`, inRail });
const id = (entry) => typeof entry === "string" ? entry : entry.url;

test("rail keeps built-ins visible and moves excess pinned apps into the drawer", () => {
  const sequence = [app("a"), app("b"), "notes", app("c"), "focus", app("d"), "task-calendar"];
  const result = RailModel.partition(sequence, 5);
  assert.deepEqual(result.visible.map(id), [id(sequence[0]), id(sequence[1]), "notes", "focus", "task-calendar"]);
  assert.deepEqual(result.overflow.map(id), [id(sequence[3]), id(sequence[5])]);
  assert.deepEqual(result.library, []);
});

test("explicit library apps stay searchable even when rail has room", () => {
  const sequence = [app("a", false), "notes", app("b"), "focus", "task-calendar"];
  const result = RailModel.partition(sequence, 12);
  assert.deepEqual(result.visible.map(id), ["notes", id(sequence[2]), "focus", "task-calendar"]);
  assert.deepEqual(result.library.map(id), [id(sequence[0])]);
});

test("reordering visible icons preserves hidden app positions and membership", () => {
  const sequence = [app("a"), app("hidden", false), "notes", app("b"), "focus", "task-calendar"];
  const visible = RailModel.partition(sequence, 5).visible;
  const reordered = RailModel.reorderVisible(sequence, [visible[2], visible[0], visible[1], visible[3], visible[4]], id);
  assert.deepEqual(reordered.map(id), [id(sequence[3]), id(sequence[1]), id(sequence[0]), "notes", "focus", "task-calendar"]);
  assert.equal(reordered[1], sequence[1]);
});
