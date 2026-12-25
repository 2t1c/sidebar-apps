const test = require("node:test");
const assert = require("node:assert/strict");
const W = require("./writing-model.js");

test("typing within a word is one undo step; a space starts the next", () => {
  const h = W.createHistory("");
  let t = 1000;
  for (const v of ["H", "He", "Hel", "Hello", "Hello ", "Hello w", "Hello wo"]) W.record(h, v, "type", (t += 100));
  assert.equal(W.undo(h).value, "Hello ");
  assert.equal(W.undo(h).value, "");
  assert.equal(W.undo(h), null);
  assert.equal(W.redo(h).value, "Hello ");
  assert.equal(W.redo(h).value, "Hello wo");
  assert.equal(W.redo(h), null);
});

test("a pause or a different kind of edit starts a new step", () => {
  const h = W.createHistory("");
  W.record(h, "a", "type", 0);
  W.record(h, "ab", "type", 2000);
  W.record(h, "# ab", "edit", 2100);
  assert.equal(W.undo(h).value, "ab");
  assert.equal(W.undo(h).value, "a");
});

test("undo puts the cursor where the change was; new edits drop the redo branch", () => {
  const h = W.createHistory("abc");
  W.record(h, "abXYZc", "edit", 1);
  const u = W.undo(h);
  assert.deepEqual(u, { value: "abc", selection: { start: 2, end: 2 } });
  assert.deepEqual(W.redo(h).selection, { start: 5, end: 5 });
  W.undo(h);
  W.record(h, "abQc", "edit", 2);
  assert.equal(W.canRedo(h), false);
  assert.equal(W.undo(h).value, "abc");
});

test("smart quotes: opening, closing, apostrophes; code stays straight", () => {
  assert.equal(W.smartQuote('He said "', 9), "“");
  assert.equal(W.smartQuote('He said "hi"', 12), "”");
  assert.equal(W.smartQuote("don'", 4), "’");
  assert.equal(W.smartQuote("('", 2), "‘");
  assert.equal(W.smartQuote("use `x '", 8), null);
  assert.equal(W.smartQuote("```\nprint('", 11), null);
  assert.equal(W.smartQuote("plain", 5), null);
});

test("slash menu: finds /query at line start or after a space", () => {
  assert.deepEqual(W.slashQuery("/"), { query: "", offset: 0 });
  assert.deepEqual(W.slashQuery("Notes /chec"), { query: "chec", offset: 6 });
  assert.equal(W.slashQuery("http://x"), null);
  assert.equal(W.slashQuery("a/b"), null);
  assert.equal(W.filterCommands("chec")[0].id, "task");
  assert.equal(W.filterCommands("todo")[0].id, "task");
  assert.equal(W.filterCommands("h2")[0].id, "h2");
  assert.equal(W.filterCommands("zzz").length, 0);
  assert.equal(W.filterCommands("").length, W.COMMANDS.length);
});

test("changing a block keeps its text", () => {
  assert.deepEqual(W.changeBlock("- item", "h2", "- "), { line: "## item", shift: 1 });
  assert.deepEqual(W.changeBlock("Plain", "task", ""), { line: "- [ ] Plain", shift: 6 });
  assert.deepEqual(W.changeBlock("# Title", "text", "# "), { line: "Title", shift: -2 });
  assert.deepEqual(W.changeBlock("", "divider", ""), { line: "---", shift: null });
  assert.deepEqual(W.changeBlock("Text", "divider", ""), { line: "Text\n---", shift: null });
});

test("counts what a reader sees", () => {
  const md = "# Title\n- [ ] Do **this** now\nRead [the post](https://x.com) and `code`.\n![Image](note-image:abc)\n---";
  assert.equal(W.plainText(md), "Title\nDo this now\nRead the post and code.");
  const s = W.stats(md);
  assert.equal(s.words, 9);
  assert.equal(s.characters, "Title\nDo this now\nRead the post and code.".length);
  assert.equal(s.minutes, 1);
  assert.equal(W.stats("").minutes, 0);
  assert.equal(W.countWords("Hôm nay trời đẹp"), 4);
});

test("a run of deletes is one step; typing after it is another; a space after a pause joins the next word", () => {
  const h = W.createHistory("");
  let t = 0;
  for (const v of ["a", "ab", "abc", "abcd"]) W.record(h, v, "type", (t += 50));
  for (const v of ["abc", "ab"]) W.record(h, v, "type", (t += 50));
  W.record(h, "abx", "type", (t += 50));
  assert.equal(W.undo(h).value, "ab");
  assert.equal(W.undo(h).value, "abcd");
  assert.equal(W.undo(h).value, "");
  const g = W.createHistory("");
  for (const v of ["H", "Hi"]) W.record(g, v, "type", (t += 50));
  W.record(g, "Hi ", "type", (t += 3000));
  W.record(g, "Hi y", "type", (t += 3000));
  W.record(g, "Hi yo", "type", (t += 50));
  assert.equal(W.undo(g).value, "Hi");
  assert.equal(W.undo(g).value, "");
});

test("counts keep literal asterisks and underscores", () => {
  assert.equal(W.plainText("5 * 3 * 15"), "5 * 3 * 15");
  assert.equal(W.plainText("my_variable_name"), "my_variable_name");
  assert.equal(W.plainText("an *italic* and _this_"), "an italic and this");
});

const flagsOf = (md) => W.parseInline(md).filter((s) => s.kind !== "marker").map((s) => `${s.bold ? "B" : ""}${s.italic ? "I" : ""}:${s.text}`).join("|");

test("inline parser: bold, italic, both, nested, literal stars", () => {
  assert.equal(flagsOf("a **b** c"), ":a |B:b|: c");
  assert.equal(flagsOf("***both***"), "BI:both");
  assert.equal(flagsOf("**bold *and italic* here**"), "B:bold |BI:and italic|B: here");
  assert.equal(flagsOf("5 * 3 * 15"), ":5 * 3 * 15");
  assert.equal(flagsOf("snake_case_name"), ":snake_case_name");
  assert.equal(flagsOf("**[link](https://x.y)** and `co*de`"), "B:[link](https://x.y)|: and |:`co*de`");
});

test("bold toggles on and off instead of stacking stars", () => {
  let r = W.toggleInline("hello world", 0, 5, "bold");
  assert.deepEqual(r, { value: "**hello** world", start: 2, end: 7 });
  r = W.toggleInline(r.value, r.start, r.end, "bold");
  assert.deepEqual(r, { value: "hello world", start: 0, end: 5 });
});

test("partly bold selection becomes all bold; part of a bold run can be unbolded", () => {
  let r = W.toggleInline("**hello** world", 2, 15, "bold");
  assert.equal(r.value, "**hello world**");
  r = W.toggleInline("**hello world**", 8, 13, "bold");
  assert.equal(r.value, "**hello** world");
});

test("bold and italic combine and come apart", () => {
  let r = W.toggleInline("one two three", 4, 7, "bold");
  r = W.toggleInline(r.value, r.start, r.end, "italic");
  assert.equal(r.value, "one ***two*** three");
  assert.equal(flagsOf(r.value), ":one |BI:two|: three");
  r = W.toggleInline(r.value, r.start, r.end, "bold");
  assert.equal(r.value, "one *two* three");
  const mixed = W.toggleInline("**one two three**", 6, 9, "italic");
  assert.equal(flagsOf(mixed.value), "B:one |BI:two|B: three");
});

test("no selection, like Docs: the word at the cursor toggles; at a word's edge only what you type next", () => {
  let r = W.toggleInline("## The editorial zone", 9, 9, "italic");
  assert.deepEqual(r, { value: "## The *editorial* zone", start: 10, end: 10 }, "the whole word, the caret where it was (after “ed”)");
  r = W.toggleInline(r.value, 12, 12, "italic");
  assert.deepEqual(r, { value: "## The editorial zone", start: 11, end: 11 });
  // A word that's partly bold becomes all bold; Vietnamese, apostrophes and hyphens are letters of it.
  assert.equal(W.toggleInline("a **bo**ld b", 5, 5, "bold").value, "a **bold** b");
  assert.equal(W.toggleInline("chào người bạn", 7, 7, "bold").value, "chào **người** bạn");
  assert.equal(W.toggleInline("it's well-known", 2, 2, "bold").value, "**it's** well-known");
  assert.equal(W.toggleInline("it's well-known", 10, 10, "bold").value, "it's **well-known**");
  // At a word's edge (after a space, at the line's start or end, an empty line, right after the last letter):
  // the format switches for what you type next; the text doesn't change.
  assert.deepEqual(W.toggleInline("end ", 4, 4, "bold"), { value: "end ", start: 4, end: 4, pending: { pos: 4, bold: true, italic: false } });
  assert.deepEqual(W.toggleInline("end word", 3, 3, "bold").pending, { pos: 3, bold: true, italic: false });
  assert.deepEqual(W.toggleInline("word", 0, 0, "bold").pending, { pos: 0, bold: true, italic: false });
  assert.deepEqual(W.toggleInline("", 0, 0, "italic").pending, { pos: 0, bold: false, italic: true });
  assert.deepEqual(W.toggleInline("**end**", 7, 7, "bold").pending, { pos: 7, bold: false, italic: false });
  assert.deepEqual(W.toggleInline("**end**", 7, 7, "bold", { pos: 7, bold: false, italic: false }).pending, { pos: 7, bold: true, italic: false });
});

test("toggling across lines formats each line's text, not list markers", () => {
  const r = W.toggleInline("- one\n- two", 0, 11, "bold");
  assert.equal(r.value, "- **one**\n- **two**");
  assert.equal(W.toggleInline(r.value, 0, r.value.length, "bold").value, "- one\n- two");
});

test("inline state reports bold / italic for the toolbar", () => {
  assert.deepEqual(W.inlineState("a **bold** b", 4, 8), { bold: true, italic: false });
  assert.deepEqual(W.inlineState("a **bold** b", 0, 8), { bold: false, italic: false });
  assert.deepEqual(W.inlineState("a ***x*** b", 6, 6), { bold: true, italic: true });
});

test("random formatting never changes the words, and word selections format exactly", () => {
  const words = ["alpha", "beta", "gamma", "delta", "eps"];
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const visible = (md) => W.parseInline(md).filter((s) => s.kind !== "marker").map((s) => s.text).join("");
  for (let n = 0; n < 400; n++) {
    let value = words.join(" ");
    for (let k = 0; k < 5; k++) {
      const text = visible(value);
      const a = Math.floor(rand() * value.length), b = Math.min(value.length, a + 1 + Math.floor(rand() * 12));
      const r = W.toggleInline(value, a, b, rand() < 0.5 ? "bold" : "italic");
      if (!r || r.empty) continue;
      assert.equal(visible(r.value), text, `text changed: ${value} → ${r.value}`);
      value = r.value;
    }
  }
  // Whole-word selections (the common case) always apply.
  for (let n = 0; n < 300; n++) {
    let value = words.join(" ");
    for (let k = 0; k < 5; k++) {
      const starts = [0, 6, 11, 17, 23], ends = [5, 10, 16, 22, 26];
      const i = Math.floor(rand() * 5), j = i + Math.floor(rand() * (5 - i));
      const plain = W.toggleInline(words.join(" "), starts[i], ends[j], "bold");
      const vis = visible(value);
      const kind = rand() < 0.5 ? "bold" : "italic";
      // Map plain-text word offsets onto the current Markdown via the parser.
      const segs = W.parseInline(value).filter((s) => s.kind !== "marker");
      const toSrc = (pos) => { let seen = 0; for (const s of segs) { if (pos <= seen + s.text.length) return s.start + (pos - seen); seen += s.text.length; } return value.length; };
      const r = W.toggleInline(value, toSrc(starts[i]), toSrc(ends[j]), kind);
      assert.ok(r && plain, `word selection refused: ${value} [${starts[i]}, ${ends[j]}] ${kind}`);
      assert.equal(visible(r.value), vis);
      const state = W.inlineState(r.value, r.start, r.end);
      assert.ok(state[kind] === !W.inlineState(value, toSrc(starts[i]), toSrc(ends[j]))[kind], `didn't toggle: ${value} → ${r.value}`);
      value = r.value;
    }
  }
});

test("block buttons toggle instead of stacking", () => {
  let r = W.toggleBlock("Title", 0, 5, "heading");
  assert.equal(r.value, "## Title");
  r = W.toggleBlock(r.value, r.start, r.end, "heading");
  assert.equal(r.value, "Title");
  assert.equal(W.toggleBlock("### Small", 4, 4, "heading").value, "Small");
  assert.equal(W.toggleBlock("- item", 2, 2, "task").value, "- [ ] item");
  assert.equal(W.toggleBlock("- [ ] item", 6, 6, "task").value, "item");
  assert.equal(W.toggleBlock("a\nb\nc", 0, 5, "numbers").value, "1. a\n2. b\n3. c");
  assert.equal(W.toggleBlock("1. a\n2. b", 0, 9, "numbers").value, "a\nb");
  assert.equal(W.toggleBlock("> quoted", 3, 3, "heading").value, "## quoted");
  assert.equal(W.toggleBlock("", 0, 0, "heading").value, "## ");
});

test("tables: insert, cells, Tab, Enter, and borders that can't be deleted", () => {
  const t = W.newTable(2, 1);
  assert.equal(t, "|  |  |\n| --- | --- |\n|  |  |");
  assert.deepEqual(W.tableCells("| a | `x|y` |").map((c) => c.text), [" a ", " `x|y` "]);
  assert.deepEqual(W.nextCell(t, 2, 1), { caret: 5 });
  assert.deepEqual(W.nextCell(t, 5, 1), { caret: 24 });          // skips the --- line
  assert.deepEqual(W.nextCell(t, 24, -1), { caret: 5 });
  assert.deepEqual(W.nextCell(t, 26, 1), { addRow: true });
  let r = W.tableEnter(t, 2);                                    // header row: new row after the --- line
  assert.equal(r.value, "|  |  |\n| --- | --- |\n|  |  |\n|  |  |");
  assert.equal(r.caret, 24);
  r = W.tableEnter("| a | b |\n| --- | --- |\n| c | d |\n|  |  |", 37); // empty last row: leave the table
  assert.equal(r.value, "| a | b |\n| --- | --- |\n| c | d |\n");
  assert.ok(W.hitsTableBorder("| a | b |", 1, 1, false));
  assert.ok(!W.hitsTableBorder("| ab | c |", 3, 3, false));
  assert.ok(W.hitsTableBorder("| ab | c |", 2, 2, false)); // the padding space before "ab"
  assert.equal(W.changeBlock("", "table", "").caretInBlock, 2);
  assert.deepEqual(W.stats("| Name | Age |\n| --- | --- |\n| Ann | 30 |"), { words: 4, characters: 16, minutes: 1 });
});

test("notes saved with broken markers are mended when opened", () => {
  // Notes already saved that way are mended when opened.
  assert.equal(W.repairMarkdown("**What do I need to do?\n**"), "**What do I need to do?**\n");
  assert.equal(W.repairMarkdown("5 * 3\n*"), "5 * 3\n*");
});

test("arrows as you type", () => {
  assert.deepEqual(W.smartArrow("a ->", 4), { from: 2, text: "→" });
  assert.deepEqual(W.smartArrow("a —>", 4), { from: 2, text: "→" });
  assert.deepEqual(W.smartArrow("a -->", 5), { from: 2, text: "→" });
  assert.deepEqual(W.smartArrow("x =>", 4), { from: 2, text: "⇒" });
  assert.deepEqual(W.smartArrow("<->", 3), { from: 0, text: "↔" });
  assert.deepEqual(W.smartArrow("go <- ", 6), { from: 3, text: "← " });
  assert.equal(W.smartArrow("`a ->", 5), null);
  assert.equal(W.smartArrow("```\nx ->", 9), null);
  assert.equal(W.smartArrow("a > b", 3), null);
});

test("/frame: slots stepped with Tab inside the inserted frame; frames narrowed by the query", () => {
  const before = "Intro\n", frame = "Not [expected], but [surprise].", after = "\nEnd";
  let value = before + frame + after;
  const region = { start: before.length, tail: after.length };
  const s1 = W.nextSlot(value, region, before.length);
  assert.equal(value.slice(...s1), "[expected]");
  // Typing replaces the slot; the region keeps up; Tab goes on to the next.
  value = value.slice(0, s1[0]) + "the gym" + value.slice(s1[1]);
  const s2 = W.nextSlot(value, region, s1[0] + 7);
  assert.equal(value.slice(...s2), "[surprise]");
  assert.equal(value.slice(...W.nextSlot(value, region, s2[0], true)), "[surprise]", "Shift+Tab wraps to the last when none is before");
  value = value.slice(0, s2[0]) + "the walk home" + value.slice(s2[1]);
  assert.equal(W.nextSlot(value, region, s2[0] + 13), null, "no slot remains");
  assert.equal(W.frameRegion(value, region).end, value.length - after.length);
  // Outside the region, or links and checkboxes: not slots.
  assert.equal(W.nextSlot(before + "[a slot]" + after, region, 0), null);
  assert.deepEqual(W.slotRanges("- [ ] [x] [see](url) [real one]"), [[21, 31]]);
  const frames = [{ frame: "Not [expected], but [surprise].", device: "Antithesis" }, { frame: "We shall [act].", device: "Anaphora" }];
  assert.deepEqual(W.filterFrames(frames, "").length, 2);
  assert.deepEqual(W.filterFrames(frames, "shall").map((f) => f.device), ["Anaphora"]);
  assert.deepEqual(W.filterFrames(frames, "antith").map((f) => f.device), ["Antithesis"]);
  assert.deepEqual([W.frameQuery("frame"), W.frameQuery("frame not but"), W.frameQuery("fr"), W.frameQuery("heading")], ["", "not but", null, null]);
  assert.equal(W.filterCommands("fra")[0].id, "frame");
});

test("Tab moves list items one level in, Shift+Tab one level out (two levels)", () => {
  const v = "- one\n- two\n- three";
  const r = W.listIndent(v, 9, 9, 1);
  assert.equal(r.value, "- one\n  - two\n- three");
  assert.deepEqual([r.start, r.end], [11, 11]);
  assert.equal(W.listIndent(r.value, 11, 11, 1), null, "already nested: nothing to do");
  const back = W.listIndent(r.value, 11, 11, -1);
  assert.equal(back.value, v);
  assert.deepEqual([back.start, back.end], [9, 9]);
  assert.equal(W.listIndent(v, 2, 2, -1), null, "top level: nothing to move out");
  assert.equal(W.listIndent("plain text", 3, 3, 1), null, "not a list");
});

test("indenting keeps tasks ticked, renumbers numbered items, and works on a selection", () => {
  assert.equal(W.listIndent("- [ ] a\n- [x] b", 12, 12, 1).value, "- [ ] a\n  - [x] b");
  assert.equal(W.listIndent("1. a\n2. b\n3. c", 8, 8, 1).value, "1. a\n  1. b\n3. c");
  assert.equal(W.listIndent("1. a\n  1. b\n3. c", 14, 14, 1).value, "1. a\n  1. b\n  2. c");
  assert.equal(W.listIndent("1. a\n  1. b\n  2. c", 9, 9, -1).value, "1. a\n2. b\n  2. c");
  const sel = W.listIndent("- a\n- b\n- c\npara", 6, 11, 1);
  assert.equal(sel.value, "- a\n  - b\n  - c\npara");
  assert.deepEqual([sel.start, sel.end], [8, 15]);
  assert.equal(W.listIndent("- a\n  - ", 8, 8, -1).value, "- a\n- ", "an empty nested item moves out");
  assert.equal(W.listIndent("```\n- code\n```", 6, 6, 1), null, "never inside code");
});

test("a caret inside a removed indent lands on the item's text", () => {
  const r = W.listIndent("- a\n  - b", 5, 5, -1);
  assert.equal(r.value, "- a\n- b");
  assert.equal(r.start, 6);
});

test("changing a nested item's kind keeps it nested", () => {
  assert.equal(W.toggleBlock("- a\n  - b", 8, 8, "task").value, "- a\n  - [ ] b");
  assert.equal(W.toggleBlock("- a\n  - [ ] b", 12, 12, "task").value, "- a\nb");
});

test("/frame: the region keeps both ends right as the note changes, and ends when you leave it", () => {
  const frame = "Not [expected], but [surprise].";
  let value = "Intro\n" + frame;                 // inserted at the end of the note
  let region = { start: 6, end: 6 + frame.length };
  const edit = (from, to, text) => { const next = value.slice(0, from) + text + value.slice(to); region = W.moveRegion(region, value, next); value = next; };
  // Fill one slot (typing replaces it): the end follows.
  const s1 = W.nextSlot(value, region, 6);
  edit(s1[0], s1[1], "the gym");
  assert.equal(value.slice(region.start, region.end), "Not the gym, but [surprise].");
  // Typing above the frame moves both ends.
  edit(0, 0, "Big ");
  assert.equal(value.slice(region.start, region.end), "Not the gym, but [surprise].");
  // Typing at its end on the same line still belongs to it.
  edit(value.length, value.length, "!");
  assert.equal(value.slice(region.start, region.end), "Not the gym, but [surprise].!");
  // A new line started after it ends the region: Tab below no longer jumps back up.
  edit(value.length, value.length, "\n- list item");
  assert.equal(region, null);
  // Text below the frame (written before the region ended) doesn't grow it, and a [word] there is no slot.
  value = "Intro\n" + frame + "\nmy own [word] here";
  region = { start: 6, end: 6 + frame.length };
  edit(value.length, value.length, " and more");
  assert.equal(value.slice(region.start, region.end), frame);
  assert.equal(W.nextSlot(value, region, value.length), null, "the caret below the frame: no slot");
  assert.deepEqual(W.slotRanges(value, region.start, region.end).map(([a, b]) => value.slice(a, b)), ["[expected]", "[surprise]"]);
  // An edit across the frame's edge, or undoing the insert, ends it.
  edit(2, 10, "");
  assert.equal(region, null);
  assert.equal(W.moveRegion({ start: 0, end: 5 }, "abcde", ""), null);
  assert.equal(W.moveRegion({ start: 0, tail: 0 }, "a", "b"), null, "an old tail region isn't moved");
});

test("/frame: a Vietnamese frame's English slots step with Tab", () => {
  const f = "[time] bạn muốn [want], còn cả đời bạn muốn [goal].";
  const region = { start: 0, tail: 0 };
  let v = f;
  const s1 = W.nextSlot(v, region, 0);
  assert.equal(v.slice(...s1), "[time]");
  v = "Sáng nay" + v.slice(s1[1]);
  assert.equal(v.slice(...W.nextSlot(v, region, 8)), "[want]");
  assert.deepEqual(W.filterFrames([{ frame: f, device: "Tricolon" }], "muốn").length, 1);
});

// ── Docs-style editing on visible characters (notes-native) ───────────────
// What the editor does: a visible column of one line → a source offset, through that line's map.
const shown = (md) => md.split("\n").map((line) => W.inlineMap(line.replace(/^\s{0,3}(?:#{1,6}\s+|(?:[-*+]|\d+\.)\s+\[[ xX]\]\s*|[-*+]\s+|\d+\.\s+|>\s?)/, "")).vis).join("\n");
const at = (md, line, v, side = "before") => {
  const lines = md.split("\n");
  const start = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
  const prefix = (/^\s{0,3}(?:#{1,6}\s+|(?:[-*+]|\d+\.)\s+\[[ xX]\]\s*|[-*+]\s+|\d+\.\s+|>\s?)/.exec(lines[line]) || [""])[0];
  return start + prefix.length + W.inlineMap(lines[line].slice(prefix.length)).v2s(v, side);
};
const fmtAt = (md, line, v) => { const c = W.inlineMap(md.split("\n")[line]).chars[v]; return `${c.bold ? "B" : ""}${c.italic ? "I" : ""}`; };

test("inlineMap: visible ↔ source offsets round-trip and never go back", () => {
  for (const text of ["a **b** c", "***bi***", "**a *b* c**", "_it_", "x [lab](https://a.b) y", "a `c` b", "2*3*4", "snake_case_name", "Tiếng **Việt** có dấu", "Emoji 👍🏽 **👨‍👩‍👧** ok", ""]) {
    const map = W.inlineMap(text);
    let last = -1;
    for (let v = 0; v <= map.vis.length; v++) for (const side of ["before", "after"]) {
      const s = map.v2s(v, side);
      assert.equal(map.s2v(s), v, `${text} v=${v} ${side}`);
      assert.ok(s >= last || side === "after", `${text}: v2s went back at ${v}`);
      if (side === "before") last = s;
    }
    assert.equal(map.v2s(0), 0); assert.equal(map.v2s(map.vis.length), text.length);
  }
  assert.equal(W.inlineMap("a **b** c").vis, "a b c");
  assert.equal(W.inlineMap("x [lab](https://a.b) y").vis, "x lab y");
  assert.equal(W.inlineMap("a `c` b").vis, "a c b");
  assert.equal(W.inlineMap("2*3*4").vis, "234");
  assert.equal(W.inlineMap("snake_case_name").vis, "snake_case_name");
  assert.equal(W.inlineMap("**x**", true).vis, "**x**", "literal lines show their text as it is");
});

test("the 13 reproduced cases edit like Docs", () => {
  const del = (md, line, a, b) => W.editRange(md, at(md, line, a, "after"), at(md, line, b), "").value;
  // 1: Backspace at the start of a bold line joins the lines
  assert.equal(W.editRange("first line\n**bold** text", 10, 11, "").value, "first line**bold** text");
  // 2: Delete before "w"
  assert.equal(del("hello **world** end", 0, 6, 7), "hello **orld** end");
  // 3: Delete at the end of a line ending in bold joins the next line
  assert.equal(W.editRange("hello **world**\nnext", 15, 16, "").value, "hello **world**next");
  // 4–6: selections that cover one marker of a pair
  assert.equal(del("hello **world** end", 0, 3, 9), "hel**ld** end");
  assert.equal(W.editRange("hello **world** end", at("hello **world** end", 0, 3, "after"), at("hello **world** end", 0, 9), "X").value, "helX**ld** end");
  assert.equal(del("hello **world** end", 0, 8, 13), "hello **wo**nd");
  // 7: ⌘Backspace after "bold " deletes to the line's start
  assert.equal(del("**bold words** tail", 0, 0, 5), "**words** tail");
  // 8: Backspace at the start of an italic line after an italic line
  assert.equal(W.editRange("*one*\n*two*", 5, 6, "").value, "*onetwo*");
  // 9: Backspace at the end of "**a b**": the bold stays for the next letter
  const nine = W.editRange("**a b**", at("**a b**", 0, 2, "after"), at("**a b**", 0, 3), "");
  assert.equal(nine.value, "**a** ");
  assert.deepEqual(nine.format, { bold: true, italic: false });
  assert.equal(W.editRange(nine.value, nine.caret, nine.caret, "c", nine.format).value, "**a c**");
  // 10: Enter after "one" in "**one two**" is one change; undo brings back the line
  const h = W.createHistory("**one two**");
  const ten = W.splitLine("**one two**", 5, 5);
  W.record(h, ten.value, "edit");
  assert.equal(ten.value, "**one**\n **two**");
  assert.equal(W.undo(h).value, "**one two**");
  // 11: "**Dear**", type " x", one undo: never a plain x
  const h2 = W.createHistory("**Dear**");
  let r = W.editRange("**Dear**", 8, 8, " ");
  W.record(h2, r.value, "type", 1000);
  r = W.editRange(r.value, r.caret, r.caret, "x", r.format);
  W.record(h2, r.value, "type", 1100);
  assert.equal(r.value, "**Dear x**");
  const back = W.undo(h2).value;
  assert.ok(back === "**Dear**" || back === "**Dear** ", back);
  // 12, 13: links stay whole
  assert.equal(del("see [docs](https://a.b/c) now", 0, 8, 9), "see [docs](https://a.b/c)now");
  assert.equal(del("see [docs](https://a.b/c)", 0, 7, 8), "see [doc](https://a.b/c)");
});

test("deleting and typing over formatting never leaves a marker showing", () => {
  const del = (md, line, a, b) => W.editRange(md, at(md, line, a, "after"), at(md, line, b), "");
  // The only bold letter: nothing left, and the next letter is bold again.
  const only = del("**x**", 0, 0, 1);
  assert.equal(only.value, "");
  assert.deepEqual(only.format, { bold: true, italic: false });
  assert.equal(W.editRange("", 0, 0, "y", only.format).value, "**y**");
  // Across three lines.
  const three = "one **two**\nmiddle\n*three* four";
  assert.equal(W.editRange(three, at(three, 0, 5, "after"), at(three, 2, 3), "").value, "one **t**_ee_ four");
  assert.equal(shown(W.editRange(three, at(three, 0, 5, "after"), at(three, 2, 3), "").value), "one tee four");
  // From plain into the middle of bold-italic.
  const bi = "plain ***both*** end";
  assert.equal(shown(del(bi, 0, 3, 8).value), "plath end");
  assert.equal(del(bi, 0, 3, 8).value, "pla***th*** end");
  // Typing over a selection that starts in bold and ends in plain takes the first character's format.
  const mixed = "**bold** plain";
  assert.equal(W.editRange(mixed, at(mixed, 0, 2, "after"), at(mixed, 0, 7), "Z").value, "**boZ**ain");
  // A range starting inside a list prefix; a fenced line is edited as text; a table cell's hidden marker
  // can't be cut in half any more (a range over only markers changes nothing).
  assert.equal(W.editRange("- **item**", 0, 2, "").value, "**item**");
  assert.equal(W.editRange("```\nconst a = **b**;\n```", 14, 16, "").value, "```\nconst a = b**;\n```");
  assert.equal(W.editRange("| **a** | b |", 3, 4, "").value, "| **a** | b |");
  for (const md of [three, bi, mixed, "a **b** c\n*d*"]) for (let a = 0; a < md.length; a++) for (const b of [a, a + 1, a + 3]) {
    const out = W.editRange(md, a, Math.min(md.length, b), "").value;
    assert.ok(!/\*/.test(shown(out)), `${JSON.stringify(md)} ${a}…${b} → ${JSON.stringify(out)}`);
  }
});

test("typing next to formatting: the caret's format, spaces outside markers, typed Markdown still works", () => {
  let r = W.editRange("**Dear**", 8, 8, " ");
  assert.deepEqual(r, { value: "**Dear** ", caret: 9, format: { bold: true, italic: false } });
  r = W.editRange(r.value, r.caret, r.caret, "x", r.format);
  assert.equal(r.value, "**Dear x**");
  assert.equal(W.editRange("**Dear**", 8, 8, "x", { bold: false, italic: false }).value, "**Dear**x");
  assert.equal(W.editRange("Dear ", 5, 5, "T", { bold: true, italic: false }).value, "Dear **T**");
  assert.equal(W.editRange("**Hôm**", 5, 5, " nay").value, "**Hôm nay**");
  // An edit that reads right spliced as it is keeps the line's other bytes (__b__ stays __b__).
  assert.equal(W.editRange("__bold__ and _it_", 4, 4, "x").value, "__boxld__ and _it_");
  // Typing **bold** by hand: the closing ** makes it bold and what follows is plain.
  let v = "a ", caret = 2, format = null;
  for (const ch of "**bold** b") { r = W.editRange(v, caret, caret, ch, format); v = r.value; caret = r.caret; format = r.format; }
  assert.equal(v, "a **bold** b");
  v = "an "; caret = 3; format = null;
  for (const ch of "*idea* here") { r = W.editRange(v, caret, caret, ch, format); v = r.value; caret = r.caret; format = r.format; }
  assert.equal(v, "an *idea* here");
  // Inside a link's label typing joins the label; at its edge it goes outside.
  assert.equal(W.editRange("[docs](u)", 3, 3, "X").value, "[doXcs](u)");
  assert.equal(W.editRange("[docs](u)", 9, 9, "X").value, "[docs](u)X");
  assert.equal(W.editRange("`code` x", 3, 3, "Q").value, "`coQde` x");
});

test("random edits on visible characters: the words never change and no * or _ ever shows", () => {
  let seed = 11;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const letters = "abcdefg hij";
  let ops = 0;
  for (let round = 0; round < 25; round++) {
    let md = "", ref = "";
    for (let step = 0; step < 100; step++, ops++) {
      const map = W.inlineMap(md);
      if (rand() < 0.62 || !ref.length) {
        const v = Math.floor(rand() * (ref.length + 1)), ch = letters[Math.floor(rand() * letters.length)];
        md = W.editRange(md, map.v2s(v), map.v2s(v), ch, { bold: rand() < 0.4, italic: rand() < 0.3 }).value;
        ref = ref.slice(0, v) + ch + ref.slice(v);
      } else {
        const a = Math.floor(rand() * ref.length), b = Math.min(ref.length, a + 1 + Math.floor(rand() * 3));
        md = W.editRange(md, map.v2s(a, "after"), map.v2s(b), "").value;
        ref = ref.slice(0, a) + ref.slice(b);
      }
      assert.equal(W.inlineMap(md).vis, ref, `text changed: ${JSON.stringify(md)}`);
    }
  }
  assert.ok(ops >= 2000);
});

test("random word-level writing (words with their own format, letters typed and deleted inside words) keeps every format", () => {
  let seed = 5, ops = 0;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (n) => Math.floor(rand() * n);
  for (let round = 0; round < 40; round++) {
    let md = "", ref = []; // { ch, bold, italic }
    for (let step = 0; step < 60; step++) {
      const map = W.inlineMap(md), r = rand();
      const bounds = [...new Set([0, ...ref.map((c, i) => (c.ch === " " ? i : -1)).filter((i) => i >= 0), ref.length])];
      const inWord = ref.map((c, i) => (c.ch !== " " && i > 0 && ref[i - 1].ch !== " " ? i : -1)).filter((i) => i > 0);
      if (r < 0.4 || ref.length < 3) {
        const v = bounds[pick(bounds.length)], word = "abcdefgh".slice(0, 1 + pick(4)), fmt = { bold: rand() < 0.35, italic: rand() < 0.25 };
        const text = v === 0 && ref.length ? word + " " : " " + word;
        md = W.editRange(md, map.v2s(v), map.v2s(v), text, fmt).value;
        ref.splice(v, 0, ...text.split("").map((ch) => ({ ch, ...fmt })));
      } else if (r < 0.7 && inWord.length) {
        const v = inWord[pick(inWord.length)];
        md = W.editRange(md, map.v2s(v), map.v2s(v), "x", W.formatAt(md, map.v2s(v))).value;
        ref.splice(v, 0, { ch: "x", bold: ref[v - 1].bold, italic: ref[v - 1].italic });
      } else if (r < 0.85) {
        const inner = ref.map((c, i) => (c.ch !== " " && ref[i - 1] && ref[i + 1] && ref[i - 1].ch !== " " && ref[i + 1].ch !== " " ? i : -1)).filter((i) => i >= 0);
        if (!inner.length) continue;
        const v = inner[pick(inner.length)];
        md = W.editRange(md, map.v2s(v, "after"), map.v2s(v + 1), "").value; ref.splice(v, 1);
      } else {
        const spaces = ref.map((c, i) => (c.ch === " " ? i : -1)).filter((i) => i >= 0);
        if (!spaces.length) continue;
        const a = spaces[pick(spaces.length)]; let b = a + 1; while (b < ref.length && ref[b].ch !== " ") b++;
        md = W.editRange(md, map.v2s(a, "after"), map.v2s(b), "").value; ref.splice(a, b - a);
      }
      ops++;
      const back = W.inlineMap(md).chars;
      assert.equal(back.map((c) => c.ch).join(""), ref.map((c) => c.ch).join(""));
      back.forEach((c, i) => { if (c.ch !== " ") assert.ok(Boolean(c.bold) === ref[i].bold && Boolean(c.italic) === ref[i].italic, `format at ${i}: ${JSON.stringify(md)}`); });
    }
  }
  assert.ok(ops >= 2000, String(ops));
});

test("a run that closes one format and opens another reads right (**a***b*)", () => {
  const flags = (md) => W.inlineMap(md).chars.map((c) => `${c.bold ? "B" : ""}${c.italic ? "I" : ""}${c.ch}`).join("|");
  assert.equal(flags("**d***j*h**i**"), "Bd|Ij|h|Bi");
  assert.equal(flags("***bi***"), "BIb|BIi");
  assert.equal(flags("**bold *both***"), "Bb|Bo|Bl|Bd|B |BIb|BIo|BIt|BIh");
});

test("splitLine: Enter mid-bold, at both ends, over a selection, in a list; the format carries", () => {
  assert.deepEqual(W.splitLine("**What do I need to do?**", 25, 25), { value: "**What do I need to do?**\n", caret: 26, format: { bold: true, italic: false } });
  assert.deepEqual(W.splitLine("**bold**", 0, 0), { value: "\n**bold**", caret: 1, format: { bold: true, italic: false } });
  assert.equal(W.splitLine("**ab cd**", 4, 4).value, "**ab**\n **cd**");
  assert.equal(W.splitLine("one **two** three", 3, 8).value, "one\n**o** three");
  assert.deepEqual(W.splitLine("- **item**", 10, 10, "- "), { value: "- **item**\n- ", caret: 13, format: { bold: true, italic: false } });
  assert.equal(W.splitLine("plain", 3, 3).value, "pla\nin");
  assert.equal(W.splitLine("| a | b |", 5, 5).value, "| a |\n b |");
});

test("joining lines writes one set of markers", () => {
  assert.equal(W.editRange("*one*\n*two*", 5, 6, "").value, "*onetwo*");
  assert.equal(W.editRange("**one**\n*two*", 7, 8, "").value, "**one***two*", "spliced as it is: it reads right");
  assert.equal(shown(W.editRange("**one**\n*two*", 7, 8, "").value), "onetwo");
  assert.equal(W.editRange("## Head\n**bold** line", 7, 8, "").value, "## Head**bold** line");
  assert.equal(W.editRange("para\n- item", 4, 7, "").value, "paraitem");
  assert.equal(W.editRange("Intro\n\n## Plan", 6, 7, "").value, "Intro\n## Plan");
});

test("insertMarkdown: paste keeps the format around it, blocks keep their own lines", () => {
  assert.equal(W.insertMarkdown("**ab**", 3, 3, "x").value, "**axb**");
  assert.equal(W.insertMarkdown("ab", 1, 1, "**y**").value, "a**y**b");
  assert.equal(shown(W.insertMarkdown("*abc*", 2, 2, "1\n2\n3").value), "a1\n2\n3bc");
  assert.equal(W.insertMarkdown("", 0, 0, "- one\n- two").value, "- one\n- two");
  assert.equal(W.insertMarkdown("text\n", 4, 4, "\n- piece\n").value, "text\n- piece\n\n");
  assert.equal(W.insertMarkdown("intro **bold** end", 8, 11, "x").value, "intro **xd** end");
  assert.equal(W.insertMarkdown("ab", 1, 1, "```\ncode\n```").value, "a\n```\ncode\n```\nb");
});

test("formatAt: the character before the caret, a line's first character at its start", () => {
  assert.deepEqual(W.formatAt("a **b** c", 7), { bold: true, italic: false });
  assert.deepEqual(W.formatAt("a **b** c", 2), { bold: false, italic: false });
  assert.deepEqual(W.formatAt("x\n**b** c", 2), { bold: true, italic: false });
  assert.deepEqual(W.formatAt("x\n\ny", 2), { bold: false, italic: false });
  assert.deepEqual(W.formatAt("## *it*", 3), { bold: false, italic: true });
  assert.deepEqual(W.formatAt("```\n**x**\n```", 6), { bold: false, italic: false });
});

test("editLine works in visible columns and never reads a block prefix into the text", () => {
  assert.deepEqual(W.editLine("hello **world** end", 6, 7, ""), { text: "hello **orld** end", caret: 6, format: { bold: true, italic: false } });
  assert.equal(W.editLine("# not a heading here", 0, 1, "").text, " not a heading here");
  assert.equal(W.editLine("**x**", 1, 1, "y").text, "**xy**");
  assert.equal(W.editLine("a | b |", 1, 1, "z").text, "az | b |");
  assert.equal(W.editLine("**x**", 0, 0, "q", null, true).text, "q**x**");
});

test("typing a word after bold is one undo step even though it moves the closing marker", () => {
  const h = W.createHistory("**Dear**");
  let t = 1000, r = { value: "**Dear**", caret: 8, format: null };
  for (const ch of " friend") { r = W.editRange(r.value, r.caret, r.caret, ch, r.format); W.record(h, r.value, "type", (t += 80)); }
  assert.equal(r.value, "**Dear friend**");
  assert.equal(W.undo(h).value, "**Dear**");
  assert.equal(W.redo(h).value, "**Dear friend**");
});

test("table cells edit like any line: no marker shows, cut in half or lost; pipes stay", () => {
  const shownRow = (line) => W.tableMap(line).vis;
  // The row's map: pipes 1:1 (gap), cells as formatted text.
  const m = W.tableMap("| **a** | *b* `c` |");
  assert.equal(m.vis, "| a | b c |");
  assert.deepEqual(m.chars.filter((c) => c.gap).map((c) => c.ch), ["|", "|", "|"]);
  assert.equal(m.chars[2].bold, true);
  assert.equal(m.v2s(2, "after"), 4);   // right before "a", inside the opening **
  assert.equal(m.v2s(3, "before"), 5);  // right after "a", inside the closing **
  assert.equal(m.s2v(4), 2);
  assert.deepEqual(W.inlineMap("| x |", "table").vis, "| x |");
  // Backspace on the last letter of bold in a cell: the letters go, the markers too; the next letter is bold.
  let r = W.editRange("| **ab** | c |", 5, 6, "");
  assert.deepEqual(r, { value: "| **a** | c |", caret: 5, format: { bold: true, italic: false } });
  r = W.editRange("| **a** | c |", 4, 5, "");
  assert.equal(r.value, "|  | c |");
  assert.deepEqual(r.format, { bold: true, italic: false });
  r = W.editRange(r.value, r.caret, r.caret, "z", r.format);
  assert.equal(r.value, "| **z** | c |");
  // Typing: the letter before the caret decides; a space after bold, then a word, stays bold.
  assert.equal(W.editRange("| **ab** | c |", 6, 6, "x").value, "| **abx** | c |");
  r = W.editRange("| **ab** | c |", 6, 6, " ");
  r = W.editRange(r.value, r.caret, r.caret, "y", r.format);
  assert.equal(r.value, "| **ab y** | c |");
  assert.equal(W.editRange("| **ab** | c |", 8, 8, "x", { bold: false, italic: false }).value, "| **ab**x | c |");
  // Typing **bold** by hand in a cell still turns it bold.
  assert.equal(W.editRange("| a | b |", 3, 3, "**q**").value, "| a**q** | b |");
  // Typing over a selection that crosses a marker: exactly the selected letters go.
  assert.equal(W.editRange("| **bold** x |", 6, 12, "Z").value, "| **boZ** |");
  // A selection over two cells empties what it covers in each; the pipes and the bold stay closed.
  r = W.editRange("| **ab** | *cd* |", 5, 13, "");
  assert.equal(r.value, "| **a**|*d* |");
  assert.equal(shownRow(r.value), "| a|d |");
  assert.equal(W.editRange("| a | b |\n| c | d |", 2, 13, "").value, "|  | d |", "across rows: as before (raw)");
  // Paste: plain text into bold stays bold; pasted Markdown keeps its own.
  assert.equal(W.insertMarkdown("| **ab** | c |", 5, 5, "XY").value, "| **aXYb** | c |");
  assert.equal(W.insertMarkdown("| ab | c |", 3, 3, "**X**").value, "| a**X**b | c |");
  // Never a * showing, never a pipe lost, for every single delete in a formatted row.
  for (const row of ["| **ab** | *cd* |", "| ***x*** y | [l](https://e.com) |", "| `c|d` **e** | f |"]) {
    const pipes = W.tableCells(row).length;
    for (let a = 0; a < row.length; a++) for (const b of [a, a + 1, a + 2]) {
      if (W.hitsTableBorder(row, a, a, false) && b === a) continue;
      const out = W.editRange(row, a, Math.min(row.length, b), "").value;
      if (!W.isTableRow(out)) continue; // a range over the outer pipe is raw, as before (the editor blocks it)
      assert.ok(!/\*/.test(shownRow(out)), `${row} ${a}…${b} → ${out}`);
      assert.ok(W.tableCells(out).length >= pipes - 1, `${row} ${a}…${b} → ${out}`);
    }
  }
});

test("table cells: ⌘B / ⌘I like Docs, the caret's format, the borders that can't be deleted", () => {
  // Caret inside a word: the whole word toggles and the caret stays.
  assert.deepEqual(W.toggleInline("| hello | b |", 4, 4, "bold"), { value: "| **hello** | b |", start: 6, end: 6 });
  assert.deepEqual(W.toggleInline("| **hello** | b |", 6, 6, "bold"), { value: "| hello | b |", start: 4, end: 4 });
  assert.equal(W.toggleInline("| he**llo** | b |", 4, 4, "bold").value, "| **hello** | b |", "a partly bold word becomes all bold");
  // At a word's edge (after its last letter, after a space, an empty cell) only what you type next changes.
  for (const [row, at] of [["| hello | b |", 7], ["| hello | b |", 2], ["|  | b |", 2]]) {
    const t = W.toggleInline(row, at, at, "italic");
    assert.equal(t.value, row);
    assert.deepEqual(t.pending, { pos: at, bold: false, italic: true });
  }
  // A selection over two cells: each cell is formatted on its own, never across the pipe.
  assert.equal(W.toggleInline("| ab | cd |", 2, 9, "bold").value, "| **ab** | **cd** |");
  assert.equal(W.toggleInline("| **ab** | **cd** |", 2, 17, "bold").value, "| ab | cd |");
  // A cell that starts like a list item is still just text.
  assert.equal(W.toggleInline("| - x | b |", 4, 5, "bold").value, "| - **x** | b |");
  // The toolbar's state and the typing format.
  assert.deepEqual(W.inlineState("| **ab** | c |", 5, 5), { bold: true, italic: false });
  assert.deepEqual(W.inlineState("| **ab** | c |", 11, 11), { bold: false, italic: false });
  assert.deepEqual(W.formatAt("| **ab** | c |", 6), { bold: true, italic: false });
  assert.deepEqual(W.formatAt("| **ab** | c |", 9), { bold: false, italic: false });
  // Borders, on what shows: the pipe and the padding space next to it, never the hidden **.
  assert.ok(W.hitsTableBorder("| **ab** | c |", 4, 4, false), "before a: the padding space");
  assert.ok(W.hitsTableBorder("| **ab** | c |", 2, 2, false));
  assert.ok(!W.hitsTableBorder("| **ab** | c |", 5, 5, false));
  assert.ok(W.hitsTableBorder("| **ab** |c |", 8, 8, true), "after b: the pipe, behind the closing **");
  assert.ok(W.hitsTableBorder("| **ab** | c |", 6, 6, true), "after b: the padding space before the pipe, behind the closing **");
  // The browser's typing, worked out on the row as it shows (editLine on a "table" row).
  assert.deepEqual(W.editLine("| **a** | b |", 3, 3, "z", { bold: true, italic: false }, "table"), { text: "| **az** | b |", caret: 6, format: { bold: true, italic: false } });
  assert.equal(W.editLine("| **a** | b |", 2, 3, "", null, "table").text, "|  | b |");
  // Undo sees one step for a word typed in a bold cell.
  const h = W.createHistory("| **a** | b |");
  let v = "| **a** | b |", caret = 5, t = 1000;
  for (const ch of "bcd") { const e = W.editRange(v, caret, caret, ch, { bold: true, italic: false }); v = e.value; caret = e.caret; W.record(h, v, "type", (t += 100)); }
  assert.equal(v, "| **abcd** | b |");
  assert.equal(W.undo(h).value, "| **a** | b |");
});
