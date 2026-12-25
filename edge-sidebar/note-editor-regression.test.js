const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
// Panel code runs in fresh contexts; give each one the shared writing model, as sidepanel.html does.
const WritingModel = require("./writing-model.js");
const runInNewContext = vm.runInNewContext.bind(vm);
vm.runInNewContext = (code, scope = {}, ...rest) => { if (scope && !scope.WritingModel) scope.WritingModel = WritingModel; return runInNewContext(code, scope, ...rest); };

const panel = require("./test-support.js").panelSource();
const db = fs.readFileSync(require.resolve("./clipdb.js"), "utf8");

function sourceBetween(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing ${start}`);
  return source.slice(from, to);
}

test("Write transfers quick text and selected notebook before clearing quick capture", () => {
  const code = sourceBetween(panel, "function startFullNote()", "\nnoteCompose.addEventListener");
  const saved = new Map();
  let opened = null;
  let grew = 0;
  const noteInput = { value: "  # Research\n- [ ] Draft  " };
  const scope = { noteInput, clipNotebooks: [{ id: "research" }], clipNotebookId: "research",
    NOTE_DRAFT_KEY: "draft", Date, JSON,
    localStorage: { setItem: (key, value) => saved.set(key, value) },
    openNoteEditor: (...args) => { assert.ok(saved.has("draft")); opened = args; },
    growNote: () => { grew++; }, toast: () => {} };
  vm.runInNewContext(code + "\nstartFullNote();", scope);
  assert.equal(opened[1].text, "  # Research\n- [ ] Draft  ");
  assert.equal(opened[1].notebookId, "research");
  assert.equal(noteInput.value, "");
  assert.equal(grew, 1);
  assert.equal(JSON.parse(saved.get("draft")).text, opened[1].text);
});

test("Write retains quick text when draft storage is unavailable", () => {
  const code = sourceBetween(panel, "function startFullNote()", "\nnoteCompose.addEventListener");
  const noteInput = { value: "Do not lose me" };
  let opened = false;
  let warning = "";
  vm.runInNewContext(code + "\nstartFullNote();", { noteInput, clipNotebooks: [], clipNotebookId: "all",
    NOTE_DRAFT_KEY: "draft", Date, JSON,
    localStorage: { setItem: () => { throw Error("quota"); } },
    openNoteEditor: () => { opened = true; }, growNote: () => {}, toast: (message) => { warning = message; } });
  assert.equal(noteInput.value, "Do not lose me");
  assert.equal(opened, false);
  assert.match(warning, /preserve/);
});

test("empty draft for an existing note is recovered", async () => {
  const code = sourceBetween(panel, "async function recoverNoteDraft()", "\nasync function finishNoteEditor");
  const item = { id: "n1", kind: "note", text: "Earlier writing", notebookId: null };
  let opened = null;
  const scope = { NOTE_DRAFT_KEY: "draft", JSON,
    localStorage: { getItem: () => JSON.stringify({ id: "n1", text: "", notebookId: null }), removeItem: () => {} },
    ClipDB: { all: async () => [item] },
    openNoteEditor: (...args) => { opened = args; }, toast: () => {} };
  await vm.runInNewContext(code + "\nrecoverNoteDraft()", scope);
  assert.equal(opened[0], item);
  assert.equal(opened[1].text, "");
});

test("toolbar rejects formatting that would exceed the note limit", () => {
  const code = sourceBetween(panel, "function applyNoteFormat(kind, focusInput = true)", "\nfunction startFullNote");
  let dirtied = 0;
  const input = { value: "x".repeat(99999), selectionStart: 0, selectionEnd: 0,
    focus() {}, setRangeText() { throw Error("must not mutate"); } };
  const status = { textContent: "" };
  vm.runInNewContext(code + "\napplyNoteFormat('bold');", {
    noteEditorInput: input, noteEditorStatus: status, noteEditorRich: { hidden: true },
    NOTE_MAX_TEXT: 100000, markNoteDirty: () => { dirtied++; }, setNoteEditorMode: () => {} });
  assert.equal(input.value.length, 99999);
  assert.equal(dirtied, 0);
  assert.match(status.textContent, /100,000/);
});

test("blank heading and checklist actions start an empty block to type into", () => {
  const code = sourceBetween(panel, "function applyNoteFormat(kind, focusInput = true)", "\nfunction startFullNote");
  const Markdown = require("./note-markdown.js");
  for (const { kind, initial, expected, type } of [
    { kind: "heading", initial: "", expected: "## ", type: "heading" },
    { kind: "task", initial: "Intro\n\n", expected: "Intro\n\n- [ ] ", type: "list" }
  ]) {
    let dirtied = 0;
    const input = { value: initial, selectionStart: initial.length, selectionEnd: initial.length, focused: false,
      focus() { this.focused = true; },
      setRangeText(text, start, end) {
        this.value = this.value.slice(0, start) + text + this.value.slice(end);
        this.selectionStart = this.selectionEnd = start + text.length;
      },
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } };
    vm.runInNewContext(code + `\napplyNoteFormat('${kind}');`, {
      noteEditorInput: input, noteEditorStatus: { textContent: "" },
      NOTE_MAX_TEXT: 100000, markNoteDirty: () => { dirtied++; }, setNoteEditorMode: () => {} });
    assert.equal(input.value, expected);
    assert.equal(input.selectionStart, expected.length);
    assert.equal(input.selectionEnd, expected.length);
    assert.equal(input.focused, true);
    assert.equal(dirtied, 1);
    input.setRangeText("Write draft", input.selectionStart, input.selectionEnd);
    const block = Markdown.parse(input.value).at(-1);
    assert.equal(block.type, type);
    if (kind === "task") assert.equal(block.items[0].task, true);
  }
  // Pressing the same button again takes the block format off.
  const input = { value: "## Title", selectionStart: 5, selectionEnd: 5, focus() {}, setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } };
  vm.runInNewContext(code + "\napplyNoteFormat('heading');", { noteEditorInput: input, noteEditorStatus: { textContent: "" },
    NOTE_MAX_TEXT: 100000, markNoteDirty: () => {}, setNoteEditorMode: () => {} });
  assert.equal(input.value, "Title");
  assert.equal(input.selectionStart, 2);
});

test("heading and checklist actions retain existing line text and caret position", () => {
  const code = sourceBetween(panel, "function applyNoteFormat(kind, focusInput = true)", "\nfunction startFullNote");
  for (const { kind, expected, caret } of [
    { kind: "heading", expected: "## Research", caret: 7 },
    { kind: "task", expected: "- [ ] Research", caret: 10 }
  ]) {
    const input = { value: "Research", selectionStart: 4, selectionEnd: 4,
      focus() {},
      setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); },
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } };
    vm.runInNewContext(code + `\napplyNoteFormat('${kind}');`, {
      noteEditorInput: input, noteEditorStatus: { textContent: "" },
      NOTE_MAX_TEXT: 100000, markNoteDirty: () => {}, setNoteEditorMode: () => {} });
    assert.equal(input.value, expected);
    assert.equal(input.selectionStart, caret);
    assert.equal(input.selectionEnd, caret);
  }
});

test("rich Write renders stored headings and tasks without changing their Markdown", () => {
  const code = sourceBetween(panel, "function parseRichLine(source, literal = false)", "\nfunction syncRichToSource");
  const document = {
    createElement(tag) {
      return { tag, className: "", dataset: {}, children: [], attributes: {},
        appendChild(child) { this.children.push(child); return child; },
        querySelector(selector) { return this.children.find((child) => selector === ".note-rich-content" && child.className === "note-rich-content"); },
        setAttribute(name, value) { this.attributes[name] = value; },
        get textContent() { return this.children.map((child) => child.textContent).join(""); } };
    },
    createTextNode(value) { return { textContent: value }; }
  };
  const api = vm.runInNewContext(code + "\n({ parseRichLine, makeRichLine, richLineSource })", { document });
  const headingSource = "  ##  Research plan  ";
  const heading = api.makeRichLine(headingSource);
  assert.match(heading.className, /heading/);
  assert.equal(heading.querySelector(".note-rich-content").textContent, "Research plan  ");
  assert.equal(api.richLineSource(heading), headingSource);

  const taskSource = "- [x] Review sources";
  const task = api.makeRichLine(taskSource);
  assert.match(task.className, /task checked/);
  assert.equal(task.children[0].type, "checkbox");
  assert.equal(task.children[0].checked, true);
  assert.equal(api.richLineSource(task), taskSource);
  task.querySelector(".note-rich-content").children[0].textContent = "Review citations";
  assert.equal(api.richLineSource(task), "- [x] Review citations");
  task.dataset.prefix = "- [ ] ";
  assert.equal(api.richLineSource(task), "- [ ] Review citations");
});

test("rich Write keeps fenced Markdown literal and exposes tasks only after the closing fence", () => {
  const code = sourceBetween(panel, "function parseRichLine(source, literal = false)", "\nfunction syncRichToSource");
  const document = {
    createElement(tag) {
      return { tag, className: "", dataset: {}, children: [], attributes: {},
        appendChild(child) { this.children.push(child); return child; },
        querySelector(selector) { return this.children.find((child) => selector === ".note-rich-content" && child.className === "note-rich-content"); },
        setAttribute(name, value) { this.attributes[name] = value; },
        get textContent() { return this.children.map((child) => child.textContent).join(""); } };
    },
    createTextNode(value) { return { textContent: value }; }
  };
  const api = vm.runInNewContext(code + "\n({ richLineDescriptors, makeRichLine, richLineSource })", { document });
  const source = "# Outside\n```md\n- [ ] literal\n## literal\n```\n- [ ] real";
  const rows = api.richLineDescriptors(source).map(({ source: line, parsed }) => api.makeRichLine(line, parsed));
  assert.match(rows[0].className, /heading/);
  for (const index of [1, 2, 3, 4]) {
    assert.match(rows[index].className, /plain/);
    assert.equal(rows[index].children.some((child) => child.tag === "input"), false);
  }
  assert.equal(rows[2].querySelector(".note-rich-content").textContent, "- [ ] literal");
  assert.equal(rows[5].children[0].type, "checkbox");
  assert.equal(rows.map(api.richLineSource).join("\n"), source);
  const unclosed = api.richLineDescriptors("```\n- [ ] still literal");
  assert.equal(unclosed[1].parsed.kind, "plain");
});

test("whole-editor and row-boundary selections map to the complete Markdown source", () => {
  const code = sourceBetween(panel, "function richSourcePosition(node, offset, side", "\nfunction richSelectionOffsets");
  const first = { childNodes: [{}], dataset: { prefix: "## " } };
  const second = { childNodes: [{}, {}], dataset: { prefix: "- [ ] " } };
  const rows = [first, second];
  const root = { childNodes: rows };
  const sources = new Map([[first, "## Goals"], [second, "- [ ] Task"]]);
  const scope = { noteEditorRich: root, richRows: () => rows,
    richLineSource: (row) => sources.get(row), richRowFor: (node) => rows.includes(node) ? node : null,
    richContent: () => ({ textContent: "" }) };
  const position = vm.runInNewContext(code + "\nrichSourcePosition", scope);
  assert.equal(position(root, 0).position, 0);
  assert.equal(position(root, 1).position, 9);
  assert.equal(position(root, 2).position, 19);
  assert.equal(position(first, 0).position, 0);
  assert.equal(position(first, 1).position, 8);
  assert.equal(position(second, 0).position, 9);
  assert.equal(position(second, 1).position, 15);
  assert.equal(position(second, 2).position, 19);
  assert.equal(position(root, 0).structural, true);
  assert.equal(position(root, 2).structural, true);
});

test("whole-editor typing, paste, and cut replace the selected Markdown safely", () => {
  const beforeCode = sourceBetween(panel, "function handleRichBeforeInput(event)", "\nnoteEditorRich.addEventListener(\"beforeinput\"");
  const cutCode = sourceBetween(panel, "function handleRichCut(event)", "\nnoteEditorRich.addEventListener(\"cut\"");
  const row = {};
  const source = "## Goals\n- [ ] Task";
  let replacement = null;
  let deletionUnit = null;
  // Typing over and cutting go through richReplace, pasting through richInsertMarkdown (both edit the
  // visible characters; they used to splice the raw Markdown with replaceRichSourceSelection).
  const scope = { richSelectionOffsets: () => ({ start: 0, end: source.length, row, endRow: row, structural: true }),
    richReplace: (...args) => { replacement = args.slice(0, 3); },
    richInsertMarkdown: (...args) => { replacement = args.slice(0, 3); },
    deleteRichSelection: (_direction, selection, unit) => { replacement = [selection.start, selection.end, ""]; deletionUnit = unit; },
    syncRichToSource: () => source,
    window: { getSelection: () => ({ toString: () => "Goals\nTask" }) } };
  const beforeInput = vm.runInNewContext(beforeCode + "\nhandleRichBeforeInput", scope);
  const cut = vm.runInNewContext(cutCode + "\nhandleRichCut", scope);
  let prevented = false;
  beforeInput({ inputType: "insertText", data: "Replacement", cancelable: true,
    preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(replacement, [0, source.length, "Replacement"]);
  prevented = false;
  beforeInput({ inputType: "insertFromPaste", dataTransfer: { getData: () => "Pasted note" }, cancelable: true,
    preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(replacement, [0, source.length, "Pasted note"]);
  prevented = false;
  let copied = null;
  cut({ preventDefault() { prevented = true; }, clipboardData: { setData: (...args) => { copied = args; } } });
  assert.equal(prevented, true);
  assert.deepEqual(copied, ["text/plain", "Goals\nTask"]);
  assert.deepEqual(replacement, [0, source.length, ""]);
  prevented = false;
  beforeInput({ inputType: "deleteByCut", cancelable: true, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(replacement, [0, source.length, ""]);
  beforeInput({ inputType: "deleteWordBackward", cancelable: true, preventDefault() {} });
  assert.equal(deletionUnit, "word");
  beforeInput({ inputType: "deleteSoftLineBackward", cancelable: true, preventDefault() {} });
  assert.equal(deletionUnit, "line");
});

test("macOS deletion modifiers select character, word, and line units", () => {
  const code = sourceBetween(panel, "function richKeyDeleteUnit(event)", "\nnoteEditorRich.addEventListener(\"keydown\"");
  const unit = vm.runInNewContext(code + "\nrichKeyDeleteUnit");
  assert.equal(unit({ metaKey: false, altKey: false, ctrlKey: false }), "character");
  assert.equal(unit({ metaKey: false, altKey: true, ctrlKey: false }), "word");
  assert.equal(unit({ metaKey: false, altKey: false, ctrlKey: true }), "word");
  assert.equal(unit({ metaKey: true, altKey: false, ctrlKey: false }), "line");
});

test("rich Backspace and Delete target text, formatting prefixes, row joins, selections, and emoji", () => {
  const code = sourceBetween(panel, "const NOTE_GRAPHEMES =", "\nfunction deleteRichSelection");
  const plainA = { dataset: { prefix: "" } };
  const plainB = { dataset: { prefix: "" } };
  const heading = { dataset: { prefix: "## " } };
  const task = { dataset: { prefix: "- [ ] " } };
  const sources = new Map([[plainA, "hello"], [plainB, "world"], [heading, "## Hi"], [task, "- [ ] First"]]);
  const range = vm.runInNewContext(code + "\nrichDeletionRange", {
    richLineSource: (row) => sources.get(row), Intl, richLineStarts: () => ({ rows: null }) }); // no line cache here
  const at = (start, row, end = start) => ({ start, end, row });
  assert.deepEqual({ ...range("hello\nworld", [plainA, plainB], at(3, plainA), "backward") }, { start: 2, end: 3 });
  assert.deepEqual({ ...range("hello\nworld", [plainA, plainB], at(3, plainA), "forward") }, { start: 3, end: 4 });
  assert.deepEqual({ ...range("hello\nworld", [plainA, plainB], at(6, plainB), "backward") }, { start: 5, end: 6 });
  assert.deepEqual({ ...range("hello\nworld", [plainA, plainB], at(5, plainA), "forward") }, { start: 5, end: 6 });
  assert.deepEqual({ ...range("hello\nworld", [plainA, plainB], at(1, plainA, 8), "backward") }, { start: 1, end: 8 });
  assert.deepEqual({ ...range("## Hi", [heading], at(3, heading), "backward") }, { start: 0, end: 3 });
  assert.deepEqual({ ...range("## Hi", [heading], at(3, heading), "forward") }, { start: 3, end: 4 });
  assert.deepEqual({ ...range("- [ ] First", [task], at(6, task), "backward") }, { start: 0, end: 6 });
  const emoji = { dataset: { prefix: "" } };
  sources.set(emoji, "A😀B");
  assert.deepEqual({ ...range("A😀B", [emoji], at(3, emoji), "backward") }, { start: 1, end: 3 });
  assert.deepEqual({ ...range("A😀B", [emoji], at(1, emoji), "forward") }, { start: 1, end: 3 });
  for (const [prefix, row] of [["", plainA], ["## ", heading], ["- [ ] ", task]]) {
    let text = prefix + "abcdef";
    let caret = prefix.length + 4;
    for (const expected of [prefix + "abcef", prefix + "abef"]) {
      sources.set(row, text);
      const deletion = range(text, [row], at(caret, row), "backward");
      text = text.slice(0, deletion.start) + text.slice(deletion.end);
      caret = deletion.start;
      assert.equal(text, expected);
    }
    sources.set(row, text);
    const deletion = range(text, [row], at(caret, row), "forward");
    text = text.slice(0, deletion.start) + text.slice(deletion.end);
    assert.equal(text, prefix + "abf");
  }
  sources.set(plainA, "alpha beta gamma");
  assert.deepEqual({ ...range("alpha beta gamma", [plainA], at(10, plainA), "backward", "word") }, { start: 6, end: 10 });
  assert.deepEqual({ ...range("alpha beta gamma", [plainA], at(10, plainA), "backward", "line") }, { start: 0, end: 10 });
  assert.deepEqual({ ...range("alpha beta gamma", [plainA], at(6, plainA), "forward", "word") }, { start: 6, end: 10 });
  assert.deepEqual({ ...range("alpha beta gamma", [plainA], at(6, plainA), "forward", "line") }, { start: 6, end: 16 });
  sources.set(task, "- [ ] alpha beta");
  assert.deepEqual({ ...range("- [ ] alpha beta", [task], at(16, task), "backward", "word") }, { start: 12, end: 16 });
  assert.deepEqual({ ...range("- [ ] alpha beta", [task], at(16, task), "backward", "line") }, { start: 6, end: 16 });
  assert.deepEqual({ ...range("- [ ] alpha beta", [task], at(6, task, 16), "backward", "word") }, { start: 6, end: 16 });
});

test("forward Delete on an empty line removes only the line break; the next line keeps its marker", () => {
  const code = sourceBetween(panel, "const NOTE_GRAPHEMES =", "\nfunction deleteRichSelection");
  const row = (kind, prefix) => ({ dataset: { prefix }, classList: ["note-rich-line", kind] });
  const empty = row("plain", ""), para = row("plain", ""), head = row("heading", "## "), item = row("bullet", "- "), quote = row("quote", "> ");
  const sources = new Map([[empty, ""], [para, "para"], [head, "## Plan"], [item, "- item"], [quote, "> quote"]]);
  const range = vm.runInNewContext(code + "\nrichDeletionRange", { richLineSource: (r) => sources.get(r), Intl, richLineStarts: () => ({ rows: null }) });
  const del = (rows, start) => { const text = rows.map((r) => sources.get(r)).join("\n"); const d = range(text, rows, { start, end: start, row: rows[0] }, "forward"); return text.slice(0, d.start) + text.slice(d.end); };
  assert.equal(del([empty, head], 0), "## Plan");
  assert.equal(del([empty, item], 0), "- item");
  assert.equal(del([empty, quote], 0), "> quote");
  // A line with text still pulls the next line's text up without its marker.
  assert.equal(del([para, item], 4), "paraitem");
  assert.equal(del([para, head], 4), "paraPlan");
});

test("malformed rich DOM never discards the prior draft or visible replacement text", () => {
  const code = sourceBetween(panel, "function richLineSource(row)", "\nfunction richStructureIntact");
  const root = { childNodes: [], classList: { toggle() {} } };
  const input = { value: "## Goals\n- [ ] Task" };
  const scope = { noteEditorRich: root, noteEditorInput: input,
    richRows: () => root.childNodes.filter((node) => node.classList?.contains?.("note-rich-line")),
    richContent: () => null };
  const sync = vm.runInNewContext(code + "\nsyncRichToSource", scope);
  assert.equal(sync(), "## Goals\n- [ ] Task");
  root.childNodes = [{ nodeType: 3, textContent: "Replacement" }];
  assert.equal(sync(), "Replacement");
  const brokenRow = { nodeType: 1, dataset: { prefix: "- [ ] ", originalSource: "- [ ] Task" },
    childNodes: [{ nodeType: 3, textContent: "Changed" }], classList: { contains: () => true } };
  root.childNodes = [brokenRow];
  assert.equal(sync(), "- [ ] Changed");
});

test("text typed beside a new empty task span is saved and flagged for repair", () => {
  const code = sourceBetween(panel, "function richLineSource(row)", "\nfunction renderRichEditor");
  const content = { nodeType: 1, textContent: "", className: "note-rich-content" };
  const box = { nodeType: 1, matches: (selector) => selector === 'input[type="checkbox"]', textContent: "" };
  const rogueText = { nodeType: 3, textContent: "Second" };
  const row = { nodeType: 1, dataset: { prefix: "- [ ] ", originalPrefix: "- [ ] ", originalContent: "", originalSource: "- [ ] " },
    childNodes: [box, rogueText, content], classList: { contains: () => true } };
  const root = { childNodes: [row], classList: { toggle() {} } };
  const input = { value: "- [ ] " };
  const scope = { noteEditorRich: root, noteEditorInput: input, richRows: () => [row],
    richContent: () => content };
  const api = vm.runInNewContext(code + "\n({ syncRichToSource, richStructureIntact })", scope);
  assert.equal(api.richStructureIntact(), false);
  assert.equal(api.syncRichToSource(), "- [ ] Second");
  assert.equal(input.value, "- [ ] Second");
});

test("editing a rich task updates its checkbox label without replacing the checkbox", () => {
  const code = sourceBetween(panel, "function updateRichTaskLabel(row)", "\nfunction richLineSource");
  const box = { checked: false, label: "Mark “Task” complete",
    setAttribute(name, value) { if (name === "aria-label") this.label = value; } };
  const content = { textContent: "Draft" };
  const row = { querySelector: (selector) => selector === ".note-rich-content" ? content : box };
  const scope = { row, richContent: (current) => current.querySelector(".note-rich-content") };
  vm.runInNewContext(code + "\nupdateRichTaskLabel(row);", scope);
  assert.equal(box.label, "Mark “Draft” complete");
  box.checked = true;
  vm.runInNewContext(code + "\nupdateRichTaskLabel(row);", scope);
  assert.equal(box.label, "Mark “Draft” incomplete");
});

test("typing into a newly continued task refreshes its checkbox label", () => {
  const code = sourceBetween(panel, "function updateRichTaskLabel(row)", "\nfunction richLineSource");
  const box = { checked: false, label: "Mark “task” complete",
    setAttribute(name, value) { if (name === "aria-label") this.label = value; } };
  const content = { textContent: "Second" };
  const row = { classList: { contains: () => true },
    querySelector: (selector) => selector === ".note-rich-content" ? content : box };
  const scope = { richRows: () => [row], richContent: (current) => current.querySelector(".note-rich-content") };
  vm.runInNewContext(code + "\nupdateRichTaskLabels();", scope);
  assert.equal(box.label, "Mark “Second” complete");
});

test("oversize editor text stays dirty and does not reach IndexedDB", async () => {
  const code = sourceBetween(panel, "function saveNoteEditor()", "\nfunction setNoteEditorMode");
  let remembered = 0;
  let dbCalls = 0;
  const status = { textContent: "" };
  const result = await vm.runInNewContext(code + "\nsaveNoteEditor()", {
    noteEditorSaveTimer: null, clearTimeout, noteEditorDirty: true,
    noteEditorInput: { value: "x".repeat(100001) }, editorNotebookId: () => null,
    noteEditorStatus: status, noteEditorSaveTask: Promise.resolve(true), NOTE_MAX_TEXT: 100000,
    rememberNoteDraft: () => { remembered++; },
    ClipDB: { addNote: () => { dbCalls++; }, update: () => { dbCalls++; } }
  });
  assert.equal(result, false);
  assert.equal(dbCalls, 0);
  assert.equal(remembered, 1);
  assert.match(status.textContent, /100,000/);
});

test("new note storage preserves Markdown whitespace and rejects truncation", async () => {
  const code = sourceBetween(db, "async function addNote(text, notebookId = null)", "\n  function cleanNotebookName");
  let stored = null;
  let serial = 0;
  const scope = { MAX_TEXT: 100000, STORE: "items", NOTEBOOKS: "notebooks", Date,
    newId: () => `id-${++serial}`,
    open: async () => ({ transaction: () => ({ objectStore: () => ({ put: (record) => { stored = record; } }) }) }),
    txDone: async (_transaction, result) => result() };
  const api = vm.runInNewContext(code + "\n({ addNote })", scope);
  const markdown = "  # Research\n\n- [ ] Draft  ";
  await api.addNote(markdown);
  assert.equal(stored.text, markdown);
  await assert.rejects(api.addNote("x".repeat(100001)), /100,000/);
  assert.equal(stored.text, markdown);
});

test("formatted Write recognizes headings, lists, quotes, tasks, and local images", () => {
  const code = sourceBetween(panel, "function parseRichLine(source, literal = false)", "\nfunction richFenceSignature");
  const parse = vm.runInNewContext(code + "\nparseRichLine");
  assert.equal(parse("# Research").level, 1);
  assert.equal(parse("## Research").level, 2);
  assert.equal(parse("- Draft").kind, "bullet");
  assert.equal(parse("2. Draft").marker, "2.");
  assert.equal(parse("> Citation").content, "Citation");
  assert.equal(parse("- [ ] Verify").kind, "task");
  assert.equal(parse("![Image](note-image:12345678)").imageId, "12345678");
  assert.equal(parse("- [ ] literal", true).kind, "plain");
});

test("inline formatting shows only the words: no Markdown markers in the page (notes-native)", () => {
  // It used to keep every marker in the row as hidden text (6 marker spans here); the row now holds
  // its Markdown beside the page and the page shows text only.
  const code = sourceBetween(panel, "function appendRichInline(parent, source)", "\nfunction richFenceSignature");
  const document = {
    createElement(tag) { return { tag, className: "", dataset: {}, children: [], appendChild(child) { this.children.push(child); },
      get textContent() { return this.children.map((child) => child.textContent).join(""); } }; },
    createTextNode(value) { return { textContent: value }; }
  };
  const parent = document.createElement("span");
  const render = vm.runInNewContext(code + "\nappendRichInline", { document });
  render(parent, "Read **carefully**, *edit*, and [source](https://example.com).");
  assert.equal(parent.textContent, "Read carefully, edit, and source.");
  assert.equal(parent.children.some((child) => child.tag === "strong"), true);
  assert.equal(parent.children.some((child) => child.tag === "em"), true);
  const link = parent.children.find((child) => child.className === "note-rich-link");
  assert.equal(link.dataset.url, "https://example.com");
  assert.equal(link.textContent, "source");
  const all = (node) => [node, ...(node.children || []).flatMap(all)];
  assert.equal(all(parent).some((node) => node.className === "note-rich-marker"), false);
});

test("a fenced code line renders as one text node, never bold; its row maps 1:1", () => {
  const code = sourceBetween(panel, "function parseRichLine(source, literal = false)", "\nfunction syncRichToSource");
  const document = {
    createElement(tag) {
      return { tag, className: "", dataset: {}, children: [], attributes: {},
        appendChild(child) { this.children.push(child); return child; },
        querySelector(selector) { return this.children.find((child) => selector === ".note-rich-content" && child.className === "note-rich-content"); },
        setAttribute(name, value) { this.attributes[name] = value; },
        get textContent() { return this.children.map((child) => child.textContent).join(""); } };
    },
    createTextNode(value) { return { textContent: value }; }
  };
  const api = vm.runInNewContext(code + "\n({ richLineDescriptors, makeRichLine, richLineSource })", { document });
  const rows = api.richLineDescriptors("```js\nconst a = **b**;\n```\n**real**").map(({ source, parsed }) => api.makeRichLine(source, parsed));
  const literal = rows[1].querySelector(".note-rich-content");
  assert.equal(literal.children.length, 1);
  assert.equal(literal.children[0].tag, undefined, "a text node");
  assert.equal(literal.textContent, "const a = **b**;");
  assert.equal(rows[1].dataset.literal, "1");
  assert.match(rows[1].className, /literal/);
  assert.equal(rows[3].querySelector(".note-rich-content").textContent, "real");
  assert.equal(rows.map(api.richLineSource).join("\n"), "```js\nconst a = **b**;\n```\n**real**");
});

test("a table row shows its cells' words only: pipes stay hidden, no marker inside a cell, the row maps cell by cell", () => {
  const code = sourceBetween(panel, "function parseRichLine(source, literal = false)", "\nfunction syncRichToSource");
  const document = {
    createElement(tag) {
      return { tag, className: "", dataset: {}, children: [], attributes: {}, style: { setProperty() {} },
        appendChild(child) { this.children.push(child); return child; },
        querySelector(selector) { return this.children.find((child) => selector === ".note-rich-content" && child.className === "note-rich-content"); },
        setAttribute(name, value) { this.attributes[name] = value; },
        get textContent() { return this.children.map((child) => child.textContent).join(""); } };
    },
    createTextNode(value) { return { textContent: value }; }
  };
  const api = vm.runInNewContext(code + "\n({ richLineDescriptors, makeRichLine, richLineSource, richRowState })", { document });
  const source = "| **Name** | *Age* |\n| --- | --- |\n| Ann | [x](https://e.com) |";
  const rows = api.richLineDescriptors(source).map(({ source: line, parsed }) => api.makeRichLine(line, parsed));
  const all = (node) => [node, ...(node.children || []).flatMap(all)];
  const head = rows[0].querySelector(".note-rich-content");
  const hidden = all(head).filter((node) => node.className === "note-rich-marker").map((node) => node.textContent);
  assert.deepEqual(hidden, ["|", "|", "|"], "only the pipes are hidden text");
  assert.equal(head.textContent, "| Name | Age |");
  assert.ok(all(head).some((node) => node.tag === "strong" && node.textContent === "Name"));
  assert.ok(all(head).some((node) => node.tag === "em" && node.textContent === "Age"));
  assert.equal(rows[0].dataset.literal, undefined, "a table row is not edited as plain text any more");
  assert.equal(api.richRowState.get(rows[0]).literal, "table");
  assert.equal(api.richRowState.get(rows[0]).map.vis, head.textContent, "the row's map is what the page shows");
  assert.equal(rows[1].dataset.literal, "1", "the --- line is kept as it is");
  assert.equal(rows[2].querySelector(".note-rich-content").textContent, "| Ann | x |");
  assert.equal(rows.map(api.richLineSource).join("\n"), source);
});

test("Backspace and Delete at a bold line's visible start and end take the line break, not a marker", () => {
  const code = sourceBetween(panel, "const NOTE_GRAPHEMES =", "\nfunction deleteRichSelection");
  const one = { dataset: { prefix: "" }, classList: ["note-rich-line", "plain"] };
  const two = { dataset: { prefix: "" }, classList: ["note-rich-line", "plain"] };
  const sources = new Map([[one, "first line"], [two, "**bold** text"]]);
  const range = vm.runInNewContext(code + "\nrichDeletionRange", { richLineSource: (r) => sources.get(r), Intl, richLineStarts: () => ({ rows: null }) });
  const text = "first line\n**bold** text";
  // The caret before "b" is source 11 or 13 (before or after the hidden **): both are visible column 0.
  for (const caret of [11, 13]) assert.deepEqual({ ...range(text, [one, two], { start: caret, end: caret, row: two }, "backward") }, { start: 10, end: 11 });
  sources.set(two, "**bold**");
  for (const caret of [17, 19]) assert.deepEqual({ ...range("first line\n**bold**\nx", [one, two, { dataset: { prefix: "" }, classList: [] }], { start: caret, end: caret, row: two }, "forward") }, { start: 19, end: 20 });
  // Inside the bold word the range covers letters only.
  assert.deepEqual({ ...range("first line\n**bold**\nx", [one, two], { start: 14, end: 14, row: two }, "backward") }, { start: 11, end: 14 }, "the first letter, with the markers before it (editRange keeps them whole)");
  assert.deepEqual({ ...range("first line\n**bold**\nx", [one, two], { start: 13, end: 13, row: two }, "backward", "word") }, { start: 10, end: 11 }, "at the visible start, even ⌥⌫ joins the lines");
});

test("image insertion uses durable note media and does not alter the Clipboard item", async () => {
  const code = sourceBetween(panel, "async function insertNoteImage(blob)", "\nfunction closeNoteClipShelf");
  let inserted = null;
  let removed = null;
  const blob = { type: "image/png" };
  const scope = { noteEditorGeneration: 3, noteEditor: { hidden: false },
    ClipDB: { addNoteImage: async (value) => { assert.equal(value, blob); return { id: "image-12345678" }; },
      removeNoteImage: async (id) => { removed = id; } },
    insertNoteText: (value, block) => { inserted = [value, block]; return true; }, toast() {} };
  const insert = vm.runInNewContext(code + "\ninsertNoteImage", scope);
  await insert(blob);
  assert.deepEqual(inserted, ["![Image](note-image:image-12345678)", true]);
  assert.equal(removed, null);
  scope.insertNoteText = () => false;
  await insert(blob);
  assert.equal(removed, "image-12345678");
});

test("saved Clipboard text inserts at the captured caret as plain text or a quote", () => {
  const code = sourceBetween(panel, "function captureNoteInsertion()", "\nasync function insertNoteImage(blob)");
  const input = { value: "Before\nAfter", selectionStart: 7, selectionEnd: 7, hidden: false,
    focus() {}, setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } };
  let dirty = 0;
  const scope = { noteEditorRich: { hidden: true }, noteEditorInput: input,
    noteInsertSelection: null, noteEditorChangeVersion: 0, NOTE_MAX_TEXT: 100000, noteEditorStatus: { textContent: "" },
    markNoteDirty: () => { dirty++; scope.noteEditorChangeVersion++; } };
  const api = vm.runInNewContext(code + "\n({ captureNoteInsertion, insertNoteText })", scope);
  api.captureNoteInsertion();
  assert.equal(api.insertNoteText("> Research quote", true), true);
  assert.equal(input.value, "Before\nAfter\n> Research quote\n");
  assert.equal(dirty, 1);
  assert.equal(api.insertNoteText(" detail"), true);
  assert.equal(input.value, "Before\nAfter\n> Research quote\n detail");
  input.value = "";
  input.setSelectionRange(0, 0);
  api.captureNoteInsertion();
  assert.equal(api.insertNoteText("![Image](note-image:12345678)", true), true);
  assert.equal(input.value, "![Image](note-image:12345678)\n");
  assert.equal(input.selectionStart, input.value.length);
  input.value = "Hello";
  input.setSelectionRange(0, 5);
  api.captureNoteInsertion();
  input.value = "World";
  input.setSelectionRange(5, 5);
  scope.noteEditorChangeVersion++;
  assert.equal(api.insertNoteText(" from research"), true);
  assert.equal(input.value, "World from research");
  input.value = "Hello World";
  input.setSelectionRange(0, 5);
  api.captureNoteInsertion();
  input.setSelectionRange(6, 11);
  assert.equal(api.insertNoteText("Research"), true);
  assert.equal(input.value, "Hello Research");
  for (const { original, expected } of [
    { original: "## Hello\nThis paragraph", expected: "## Hello\n> Quote\nThis paragraph" },
    { original: "This paragraph has more words", expected: "This paragraph has more words\n> Quote\n" }
  ]) {
    input.value = original;
    input.setSelectionRange(3, 3);
    api.captureNoteInsertion();
    assert.equal(api.insertNoteText("> Quote", true), true);
    assert.equal(input.value, expected);
  }
});
