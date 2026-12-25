const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync(require.resolve("./sidepanel.html"), "utf8");
const panel = require("./test-support.js").panelSource();

test("Clipboard type menu offers every stored item kind and preserves search", () => {
  const filter = html.match(/<select id="clip-filter-select"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(filter, "type filter should be a labeled compact menu");
  assert.match(filter[0], /aria-label="Filter saved items by type"/);
  assert.deepEqual([...filter[1].matchAll(/<option value="([^"]+)"/g)].map((match) => match[1]),
    ["all", "note", "text", "link", "image"]);
  assert.match(html, /<div class="clip-discovery">[\s\S]*id="clip-search"[\s\S]*id="clip-filter-select"/);
  assert.match(panel, /clipFilter = clipFilterSelect\.value;\s*renderClip\(\)/);
});

test("note toolbar keeps core writing and insertion actions while opening one menu at a time", () => {
  const toolbar = html.match(/<div id="note-editor-toolbar"[\s\S]*?<\/div>\s*<input type="file"/);
  assert.ok(toolbar);
  for (const action of ["heading", "bold", "task", "italic", "bullets", "numbers", "quote", "link"]) {
    assert.match(toolbar[0], new RegExp(`data-format="${action}"`));
  }
  assert.match(toolbar[0], /id="note-editor-image"/);
  assert.match(toolbar[0], /id="note-editor-clip"/);
  const from = panel.indexOf("function setNoteToolbarMenu(name)");
  const to = panel.indexOf("\nasync function openNoteClipShelf()", from);
  assert.ok(from >= 0 && to > from);
  const makeButton = () => ({ attributes: {}, setAttribute(key, value) { this.attributes[key] = value; } });
  const clipShelf = { hidden: false };
  let shelfCloseCount = 0;
  const scope = {
    noteEditorMoreActions: { hidden: true },
    noteEditorInsertActions: { hidden: true },
    noteEditorMore: makeButton(),
    noteEditorInsert: makeButton(),
    noteEditorClipShelf: clipShelf,
    closeNoteClipShelf() { clipShelf.hidden = true; shelfCloseCount++; }
  };
  vm.runInNewContext(panel.slice(from, to) + "\nsetNoteToolbarMenu('more');", scope);
  assert.equal(scope.noteEditorClipShelf.hidden, true, "opening formatting closes the clip shelf");
  assert.equal(shelfCloseCount, 1);
  assert.equal(scope.noteEditorMoreActions.hidden, false);
  assert.equal(scope.noteEditorInsertActions.hidden, true);
  assert.equal(scope.noteEditorMore.attributes["aria-expanded"], "true");
  vm.runInNewContext("setNoteToolbarMenu('insert')", scope);
  assert.equal(scope.noteEditorMoreActions.hidden, true);
  assert.equal(scope.noteEditorInsertActions.hidden, false);
  assert.equal(scope.noteEditorInsert.attributes["aria-expanded"], "true");
  vm.runInNewContext("setNoteToolbarMenu(null)", scope);
  assert.equal(scope.noteEditorInsertActions.hidden, true);
  assert.equal(scope.noteEditorInsert.attributes["aria-expanded"], "false");
  assert.match(panel.slice(to, to + 110), /async function openNoteClipShelf\(\) \{\s*setNoteToolbarMenu\(null\);/);
});
