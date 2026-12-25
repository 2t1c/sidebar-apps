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

const { foldText, switcherScore } = vm.runInNewContext(
  sourceBetween(panel, "function foldText(text)", "\nfunction switcherToolIcon") + "\n({ foldText, switcherScore })");

test("search ignores case and Vietnamese accents", () => {
  assert.equal(foldText("Tiếng Việt Đà Nẵng"), "tieng viet da nang");
  assert.ok(switcherScore("tieng", "Ghi chú tiếng Việt") > 0);
  assert.ok(switcherScore("DA NANG", "Chuyến đi Đà Nẵng") > 0);
});

test("prefix beats word start beats substring beats scattered letters", () => {
  const prefix = switcherScore("type", "Typefully");
  const word = switcherScore("tasks", "Google Tasks");
  const inside = switcherScore("fully", "Typefully");
  const scattered = switcherScore("tyfy", "Typefully");
  assert.ok(prefix > word && word > inside && inside > scattered && scattered >= 0, [prefix, word, inside, scattered].join(","));
});

test("one or two letters only match the start of a word", () => {
  assert.ok(switcherScore("le", "Leanne payout") > 0);
  assert.ok(switcherScore("ta", "Google Tasks") > 0);
  assert.equal(switcherScore("le", "Collapse to ribbon"), -1);
});

test("no match is -1 and an empty query matches everything equally", () => {
  assert.equal(switcherScore("zzz", "Typefully"), -1);
  assert.equal(switcherScore("   ", "Anything"), 0);
});
