const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const M = require("./intro-model.js");
const html = fs.readFileSync(path.join(__dirname, "sidepanel.html"), "utf8");
const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");

test("only a first run starts the introduction by itself", () => {
  assert.equal(M.resume(undefined, true), 0);
  assert.equal(M.resume(undefined, false), -1, "an update for someone who already uses it");
  assert.equal(M.resume({ state: "done", step: 3 }, true), -1);
});

test("a half-finished introduction carries on where it was", () => {
  assert.equal(M.resume({ state: "open", step: 3 }, false), 3);
  assert.equal(M.resume({ state: "open", step: 99 }, false), M.last);
  assert.equal(M.resume({ state: "open" }, false), 0);
});

test("bold, the shortcut keys and the open key are filled in", () => {
  assert.deepEqual(M.parts("Press {mod}K or **Save** it", { mac: true }), [{ text: "Press ⌘K or ", bold: false }, { text: "Save", bold: true }, { text: " it", bold: false }]);
  assert.equal(M.parts("{mod}K", { mac: false })[0].text, "Ctrl+K");
  assert.equal(M.parts("its icon{open}.", { open: "⌥⇧," })[0].text, "its icon or ⌥⇧,.");
  assert.equal(M.parts("its icon{open}.")[0].text, "its icon.");
});

test("every step points at a real button and names real labels", () => {
  const sources = [html, read("background.js"), read("panel/today.js"), read("panel/listen.js"), read("panel/books.js"), read("panel/clipboard.js")].join("\n");
  for (const step of M.STEPS) {
    assert.ok(step.title && (step.text || step.list), step.id);
    if (step.point) assert.ok(html.includes(`id="${step.point}"`), step.point);
    for (const p of M.parts(step.text || "").filter((x) => x.bold)) assert.ok(sources.includes(p.text), `${step.id}: “${p.text}” isn't in the panel`);
  }
});
