// Writing features for notes (the editorial zone): undo/redo, the "/" menu, smart paste, focus mode
// with typewriter scrolling, word and character counts, smart quotes, and a quiet "Saved ✓".
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

const noteSlash = $("#note-slash");
const noteStats = $("#note-editor-count"); // the footer's words; panel/writing-goal.js adds its goal and timer after it
const noteFocusButton = $("#note-editor-focus");
const noteTypewriterButton = $("#note-editor-typewriter");
let noteHistory = WritingModel.createHistory("");
let noteHistoryApplying = false;
let noteTypingNow = false;   // the change being recorded came from typing
let noteLastTyped = "";      // the text of the last typed input, for smart quotes
let slashState = null;       // { at, items, index }
let slashDismissedAt = -1;   // Esc on a "/" keeps it as plain text until a new "/" is typed
let noteFrameRegion = null;  // a frame inserted with "/frame": { start, end }, so Tab steps through its [slots]
let noteFrameValue = "";     // the note as noteFrameRegion last matched it (WritingModel.moveRegion)
// "[]" typed on a fresh line, a heading, a quote or a list item (any of those becomes a checkbox).
const CHECKBOX_TYPED = /^(\s{0,3})(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)?\[(\s?|[xX])\]\s?$/;
let noteAutoFormatPaused = -1;
let noteSwallowSpaceAt = -1;   // right after "[]" became a checkbox, the space you were about to type is already there // a line where ⌘Z just undid "[]" → checkbox; don't redo it there
let notePending = null;      // { pos, bold, italic }: the format for the next character typed at pos (⌘B / ⌘I, or the one just typed)
let noteStatsCache = { value: null, text: "" }; // the whole note's count, for the text it was made from
let noteStatsTimer = 0;
let noteTypewriter = (() => { try { return localStorage.getItem("sidebar-note-typewriter") === "1"; } catch { return false; } })();

const pickSelection = (s) => ({ start: s.start, end: s.end });
function editorSelection() {
  return noteEditorRich.hidden ? { start: noteEditorInput.selectionStart, end: noteEditorInput.selectionEnd } : richSelectionOffsets();
}

// ── Undo / redo ────────────────────────────────────────────────────────────
// Every change to the note (typing, formatting, paste, "/" commands) is one entry; ⌘Z and ⇧⌘Z
// step through them in both the formatted and the Markdown view.
function writingReset() {
  noteAutoFormatPaused = -1;
  notePending = null;
  noteHistory = WritingModel.createHistory(noteEditorInput.value, { start: 0, end: 0 });
  closeSlash();
  slashDismissedAt = -1;
  noteFrameRegion = null;
  noteStatsCache = { value: null, text: "" };
  scheduleNoteStats();
}

function writingRecordChange() {
  if (noteFrameRegion) { noteFrameRegion = WritingModel.moveRegion(noteFrameRegion, noteFrameValue, noteEditorInput.value); noteFrameValue = noteEditorInput.value; }
  if (noteHistoryApplying) return;
  const kind = noteTypingNow ? "type" : "edit";
  WritingModel.record(noteHistory, noteEditorInput.value, kind, Date.now(), kind === "type" ? pickSelection(editorSelection()) : null);
  // Other edits place the caret after re-rendering; remember it once they finish.
  queueMicrotask(() => { if (!noteEditor.hidden) WritingModel.setSelection(noteHistory, pickSelection(editorSelection())); });
  scheduleNoteStats();
}

function applyHistoryState(state) {
  if (!state) return;
  noteHistoryApplying = true;
  try {
    noteEditorInput.value = state.value;
    if (noteEditorRich.hidden) {
      noteEditorInput.focus();
      noteEditorInput.setSelectionRange(state.selection.start, state.selection.end);
    } else {
      renderRichEditor();
      focusRichSourceSelection(state.selection.start, state.selection.end);
    }
    markNoteDirty();
  } finally { noteHistoryApplying = false; }
  closeSlash();
  scheduleNoteStats();
  typewriterScroll();
}

function stepHistory(redo) {
  if (!noteEditorRich.hidden) syncRichToSource();

  const state = redo ? WritingModel.redo(noteHistory) : WritingModel.undo(noteHistory);
  applyHistoryState(state);
  // Undoing a "[]" → checkbox keeps the brackets as text on that line while you keep typing there.
  noteAutoFormatPaused = -1;
  if (state && !redo) {
    const lineStart = state.value.lastIndexOf("\n", state.selection.start - 1) + 1;
    const lineEnd = state.value.indexOf("\n", lineStart);
    if (/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)?\[(\s?|[xX])\]/.test(state.value.slice(lineStart, lineEnd < 0 ? undefined : lineEnd))) noteAutoFormatPaused = lineStart;
  }
}

noteEditor.addEventListener("keydown", (event) => {
  const mod = event.metaKey || event.ctrlKey;
  if (!mod || event.altKey || event.isComposing || noteRichComposing) return;
  const key = event.key.toLowerCase();
  if (key !== "z" && !(key === "y" && !event.shiftKey)) return;
  if (!noteEditor.contains(event.target) || event.target.matches?.("select, input:not([type='checkbox'])")) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  stepHistory(key === "y" || event.shiftKey);
}, true);
// Edit ▸ Undo in the menu bar arrives as a beforeinput event instead of a key.
noteEditor.addEventListener("beforeinput", (event) => {
  if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return;
  event.preventDefault();
  event.stopImmediatePropagation();
  stepHistory(event.inputType === "historyRedo");
}, true);

// Mark changes that come from typing, so a run of typing becomes one undo step. These listen on
// the editor in the capture phase, so they run before the handlers in notes.js record the change.
function markTyping() { noteTypingNow = true; setTimeout(() => { noteTypingNow = false; }, 0); }
noteEditor.addEventListener("input", (event) => {
  if (event.target !== noteEditorRich && event.target !== noteEditorInput) return;
  noteLastTyped = event.inputType === "insertText" ? event.data || "" : "";
  if (/^(insertText|insertCompositionText|deleteContent|insertReplacementText)/.test(event.inputType || "")) markTyping();
}, true);
noteEditor.addEventListener("compositionend", (event) => { if (event.target === noteEditorRich) markTyping(); }, true);
// Backspace and Delete are applied by notes.js from keydown; a run of them is one step too.
noteEditor.addEventListener("keydown", (event) => {
  if (event.target === noteEditorRich && (event.key === "Backspace" || event.key === "Delete") && !event.metaKey) markTyping();
}, true);

function writingPending() { return notePending; }
function writingSetPending(pending) { notePending = pending; scheduleNoteStats(); }

// Right after "[]" became a checkbox, the space you were about to type is already there.
noteEditor.addEventListener("beforeinput", (event) => {
  if (noteSwallowSpaceAt < 0 || event.target !== noteEditorRich) return;
  const at = noteSwallowSpaceAt;
  noteSwallowSpaceAt = -1;
  if (event.inputType === "insertText" && event.data === " " && richSelectionOffsets().start === at) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);
// Every edit in the formatted view is made once, on what the page shows (WritingModel.editRange,
// splitLine, editLine through notes.js), so nothing is repaired afterwards: undo never sees a broken
// line in between.

// Called by the editor after it has processed typing in the formatted view.
function writingAfterTyping() {
  if (noteEditorRich.hidden || noteRichComposing) return;
  const { start, end } = richSelectionOffsets();
  if (start !== end) { closeSlash(); return; }
  // "[]" / "[ ]" / "[x]" at the start of a line becomes a checkbox as soon as the "]" is typed (or
  // the space after it). Checked from the text, not the key, so it works with Vietnamese/IME input too.
  {
    const lineStart = noteEditorInput.value.lastIndexOf("\n", start - 1) + 1;
    const before = noteEditorInput.value.slice(lineStart, start);
    const typed = CHECKBOX_TYPED.exec(before);
    const box = typed && `${typed[1]}- [${/[xX]/.test(typed[2]) ? "x" : " "}] `;
    if (lineStart !== noteAutoFormatPaused) noteAutoFormatPaused = -1;
    if (typed && before !== box && noteAutoFormatPaused === -1 && !noteEditorInput.value.slice(start).startsWith("(")) {
      noteLastTyped = "";
      noteTypingNow = false; // its own undo step: ⌘Z brings back the brackets
      const typedSpace = /\s$/.test(before);
      replaceRichSourceSelection(lineStart, start, box);
      noteSwallowSpaceAt = typedSpace ? -1 : lineStart + box.length;
      return;
    }
  }
  // Arrows, also checked from the text so composed input converts too.
  if (/[>\s]$/.test(noteEditorInput.value.slice(Math.max(0, start - 1), start))) {
    const arrow = WritingModel.smartArrow(noteEditorInput.value, start);
    if (arrow) {
      noteLastTyped = "";
      noteTypingNow = false;
      replaceRichSourceSelection(arrow.from, start, arrow.text);
      return;
    }
  }
  if (noteLastTyped === '"' || noteLastTyped === "'") {
    noteLastTyped = "";
    const curly = WritingModel.smartQuote(noteEditorInput.value, start);
    // Its own undo step, so ⌘Z right after brings back the straight quote.
    if (curly) { noteTypingNow = false; replaceRichSourceSelection(start - 1, start, curly); return; }
  }
  updateSlash(start);
  typewriterScroll();
}

// ── "/" menu ───────────────────────────────────────────────────────────────
function updateSlash(caret) {
  const value = noteEditorInput.value;
  const lineStart = value.lastIndexOf("\n", caret - 1) + 1;
  const found = WritingModel.slashQuery(value.slice(lineStart, caret));
  if (!found) { closeSlash(); slashDismissedAt = -1; return; }
  const at = lineStart + found.offset;
  if (at === slashDismissedAt) return;
  const frameQuery = WritingModel.frameQuery(found.query);
  const items = frameQuery !== null ? slashFrameItems(frameQuery) : WritingModel.filterCommands(found.query);
  if (!items.length) { closeSlash(); return; }
  const index = slashState && slashState.at === at ? Math.min(slashState.index, items.length - 1) : 0;
  slashState = { at, items, index };
  renderSlash();
}

// "/frame …": the saved frames (panel/copywork.js reads them from the swipe file), narrowed by what
// follows; with none saved, one line on where frames come from.
function slashFrameItems(query) {
  const all = typeof copyworkFrameChoices === "function" ? copyworkFrameChoices() : [];
  if (!all.length) return [{ id: "frame-none", label: "No frames yet. Save one from a Copywork passage's X-ray.", hint: "", kind: "none" }];
  return WritingModel.filterFrames(all, query).map((f, i) => ({ id: `frame-${i}`, label: f.frame, hint: f.device || "", kind: "frame", frame: f.frame }));
}

function renderSlash() {
  noteSlash.classList.toggle("frames", slashState.items.some((item) => item.kind));
  noteSlash.replaceChildren(...slashState.items.map((item, i) => {
    const option = document.createElement("button");
    option.type = "button";
    option.className = `note-slash-item${item.kind ? ` ${item.kind}` : ""}`;
    option.id = `note-slash-${item.id}`;
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(i === slashState.index));
    const label = document.createElement("span");
    label.textContent = item.label;
    const hint = document.createElement("kbd");
    hint.textContent = item.hint;
    option.append(label, hint);
    option.addEventListener("mousedown", (event) => event.preventDefault()); // keep the caret in the note
    option.addEventListener("click", () => applySlash(item));
    return option;
  }));
  noteSlash.hidden = false;
  slashField().setAttribute("aria-activedescendant", `note-slash-${slashState.items[slashState.index].id}`);
  // Sit just under the caret, inside the editor, flipping above it near the bottom.
  let rect;
  if (noteEditorRich.hidden) rect = textareaCaretRect(noteEditorInput, noteEditorInput.selectionStart);
  else {
    const selection = getSelection();
    rect = selection.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
    if (!rect || (!rect.width && !rect.height)) rect = (richRowFor(selection.anchorNode) || noteEditorRich).getBoundingClientRect();
  }
  const host = noteEditor.getBoundingClientRect();
  const menuHeight = noteSlash.offsetHeight, menuWidth = noteSlash.offsetWidth;
  const below = rect.bottom - host.top + 6;
  const top = below + menuHeight > host.height - 8 ? Math.max(8, rect.top - host.top - menuHeight - 6) : below;
  noteSlash.style.top = `${top}px`;
  noteSlash.style.left = `${Math.max(8, Math.min(rect.left - host.left, host.width - menuWidth - 8))}px`;
  noteSlash.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function closeSlash() {
  slashState = null;
  noteSlash.hidden = true;
  noteEditorRich.removeAttribute("aria-activedescendant");
  noteEditorInput.removeAttribute("aria-activedescendant");
}
// The field the "/" menu belongs to: the formatted view, or the Markdown text in Markdown mode.
const slashField = () => (noteEditorRich.hidden ? noteEditorInput : noteEditorRich);
// Where a character of a textarea is on screen (a hidden copy with the same text and wrapping).
function textareaCaretRect(area, position) {
  const style = getComputedStyle(area);
  const mirror = document.createElement("div");
  for (const p of ["boxSizing", "width", "padding", "border", "font", "letterSpacing", "lineHeight", "textIndent", "wordSpacing", "tabSize"]) mirror.style[p] = style[p];
  Object.assign(mirror.style, { position: "fixed", visibility: "hidden", whiteSpace: "pre-wrap", overflowWrap: "break-word", top: "0", left: "-9999px" });
  mirror.textContent = area.value.slice(0, position);
  const mark = document.createElement("span");
  mark.textContent = "\u200b";
  mirror.append(mark);
  document.body.append(mirror);
  const box = area.getBoundingClientRect();
  const top = box.top + mark.offsetTop - area.scrollTop, left = box.left + mark.offsetLeft - area.scrollLeft;
  const height = parseFloat(style.lineHeight) || mark.offsetHeight;
  mirror.remove();
  return { top, left, bottom: top + height, width: 1, height };
}

// Replace the "/query" with the chosen block, keeping the line's text and the caret's place in it.
function applySlash(item) {
  if (!slashState) return;
  const at = slashState.at;
  closeSlash();
  const source = noteEditorRich.hidden;
  const caret = source ? noteEditorInput.selectionStart : richSelectionOffsets().start;
  const value = source ? noteEditorInput.value : syncRichToSource();
  const end = Math.max(at + 1, caret);
  if (item.id === "frame" || item.kind) { applyFrameSlash(item, at, end, value); return; }
  if (source) { applySlashInSource(item, at, end, value); return; }
  if (item.id === "image" || item.id === "clip") {
    replaceRichSourceSelection(at, end, "");
    if (item.id === "image") $("#note-editor-image").click(); else openNoteClipShelf();
    return;
  }
  // "/query" goes as visible text, so a command typed inside bold leaves no marker half.
  const cut = WritingModel.editRange(value, at, end, "");
  const without = cut.value;
  const lineStart = without.lastIndexOf("\n", cut.caret - 1) + 1;
  let lineEnd = without.indexOf("\n", cut.caret);
  if (lineEnd < 0) lineEnd = without.length;
  const line = without.slice(lineStart, lineEnd);
  const parsed = parseRichLine(line);
  const prefix = parsed.kind === "plain" ? "" : parsed.prefix;
  const changed = WritingModel.changeBlock(line, item.id, prefix);
  if (!changed) return;
  let block = changed.line;
  // A divider or table at the end of the note gets a fresh line below it to keep writing.
  if (changed.shift === null && lineEnd === without.length) block += "\n";
  noteEditorInput.value = without.slice(0, lineStart) + block + without.slice(lineEnd);
  markNoteDirty();
  renderRichEditor();
  const newPrefixLength = (parseRichLine(changed.line.split("\n")[0]).prefix || "").length;
  const position = changed.caretInBlock !== undefined ? lineStart + changed.caretInBlock
    : changed.shift === null ? lineStart + block.length + (lineEnd === without.length ? 0 : 1)
    : Math.max(lineStart + newPrefixLength, cut.caret + changed.shift);
  focusRichSourceSelection(Math.min(position, noteEditorInput.value.length));
}

// "/frame": first the list of saved frames ("/frame " and what you type after it narrows it), then the
// chosen frame in place of "/frame …", its first slot selected. One edit, so one ⌘Z takes it out.
function applyFrameSlash(item, at, end, value) {
  const source = noteEditorRich.hidden;
  const put = (text, select) => {
    const updated = value.slice(0, at) + text + value.slice(end);
    if (updated.length > NOTE_MAX_TEXT) { noteEditorStatus.textContent = "100,000 character limit"; return; }
    noteEditorInput.value = updated;
    markNoteDirty();
    if (source) { noteEditorInput.focus(); noteEditorInput.setSelectionRange(select[0], select[1]); }
    else { renderRichEditor(); focusRichSourceSelection(select[0], select[1]); }
    queueMicrotask(() => { if (!noteEditor.hidden) WritingModel.setSelection(noteHistory, { start: select[0], end: select[1] }); });
  };
  if (item.id === "frame") {
    // Show the frames: keep typing to narrow them.
    if (source) { noteEditorInput.setRangeText("/frame ", at, end, "end"); markNoteDirty(); updateSlash(noteEditorInput.selectionStart); }
    else { replaceRichSourceSelection(at, end, "/frame "); updateSlash(at + 7); }
    return;
  }
  if (item.kind === "none") { put("", [at, at]); return; }
  const updated = value.slice(0, at) + item.frame + value.slice(end);
  const first = WritingModel.slotRanges(updated, at, at + item.frame.length)[0] || [at + item.frame.length, at + item.frame.length];
  noteFrameRegion = { start: at, end: at + item.frame.length };
  noteFrameValue = updated;
  put(item.frame, first);
}
// A block command in Markdown mode: the same change, made on the text itself.
function applySlashInSource(item, at, end, value) {
  if (item.id === "image" || item.id === "clip") {
    noteEditorInput.setRangeText("", at, end, "end"); markNoteDirty();
    if (item.id === "image") $("#note-editor-image").click(); else openNoteClipShelf();
    return;
  }
  const without = value.slice(0, at) + value.slice(end);
  const lineStart = without.lastIndexOf("\n", at - 1) + 1;
  let lineEnd = without.indexOf("\n", at);
  if (lineEnd < 0) lineEnd = without.length;
  const line = without.slice(lineStart, lineEnd);
  const parsed = parseRichLine(line);
  const changed = WritingModel.changeBlock(line, item.id, parsed.kind === "plain" ? "" : parsed.prefix);
  if (!changed) return;
  let block = changed.line;
  if (changed.shift === null && lineEnd === without.length) block += "\n";
  noteEditorInput.value = without.slice(0, lineStart) + block + without.slice(lineEnd);
  markNoteDirty();
  const position = changed.caretInBlock !== undefined ? lineStart + changed.caretInBlock
    : changed.shift === null ? lineStart + block.length + (lineEnd === without.length ? 0 : 1)
    : Math.max(lineStart, at + changed.shift);
  noteEditorInput.focus();
  noteEditorInput.setSelectionRange(Math.min(position, noteEditorInput.value.length), Math.min(position, noteEditorInput.value.length));
}
// The "/" menu in Markdown mode too.
noteEditorInput.addEventListener("input", (event) => {
  if (event.isComposing || noteEditorInput.hidden) return;
  if (noteEditorInput.selectionStart !== noteEditorInput.selectionEnd) { closeSlash(); return; }
  updateSlash(noteEditorInput.selectionStart);
});
noteEditorInput.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== noteEditorInput && !noteEditorInput.hidden) closeSlash(); }, 150));

// Tab in an inserted frame: the next [slot] (Shift+Tab the one before) while any remain.
noteEditor.addEventListener("keydown", (event) => {
  if (!noteFrameRegion || event.key !== "Tab" || event.isComposing || event.keyCode === 229 || noteRichComposing) return;
  if (event.metaKey || event.ctrlKey || event.altKey || (slashState && !noteSlash.hidden)) return;
  if (event.target !== noteEditorRich && event.target !== noteEditorInput) return;
  const source = noteEditorRich.hidden;
  const value = source ? noteEditorInput.value : syncRichToSource();
  const sel = source ? { start: noteEditorInput.selectionStart, end: noteEditorInput.selectionEnd } : richSelectionOffsets();
  if (value !== noteFrameValue) { noteFrameRegion = WritingModel.moveRegion(noteFrameRegion, noteFrameValue, value); noteFrameValue = value; }
  const slot = noteFrameRegion && WritingModel.nextSlot(value, noteFrameRegion, event.shiftKey ? sel.start : sel.end, event.shiftKey);
  if (!slot) { noteFrameRegion = null; return; }
  event.preventDefault();
  event.stopImmediatePropagation();
  if (source) noteEditorInput.setSelectionRange(slot[0], slot[1]); else focusRichSourceSelection(slot[0], slot[1]);
}, true);

// The frame stops owning Tab once the caret leaves it.
document.addEventListener("selectionchange", () => {
  if (!noteFrameRegion || noteEditor.hidden || noteRichComposing) return;
  const source = noteEditorRich.hidden;
  if (source ? document.activeElement !== noteEditorInput : !noteEditorRich.contains(document.activeElement)) return;
  if (noteEditorInput.value !== noteFrameValue) return; // mid-edit: writingRecordChange catches up first
  const sel = source ? { start: noteEditorInput.selectionStart, end: noteEditorInput.selectionEnd } : richSelectionOffsets();
  if (!source && !sel.row) return;
  if (sel.start < noteFrameRegion.start || sel.end > noteFrameRegion.end) noteFrameRegion = null;
});

// Runs before the editor's own Enter handling (capture phase on the editor).
noteEditor.addEventListener("keydown", (event) => {
  if (!slashState || noteSlash.hidden || event.isComposing || event.keyCode === 229 || (event.target !== noteEditorRich && event.target !== noteEditorInput)) return;
  const count = slashState.items.length;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    slashState.index = (slashState.index + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
    renderSlash();
  } else if (event.key === "Enter" || event.key === "Tab") {
    applySlash(slashState.items[slashState.index]);
  } else if (event.key === "Escape") {
    slashDismissedAt = slashState.at;
    closeSlash();
  } else return;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);
noteEditorRich.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== noteEditorRich && document.activeElement !== noteEditorInput) closeSlash(); }, 150));

// ── Tables ─────────────────────────────────────────────────────────────────
// Tab / Shift+Tab move between cells (Tab past the last cell adds a row), Enter adds a row or
// leaves the table from an empty last row, and Backspace/Delete never eat a cell border.
function insertNoteTable() {
  if (noteEditorRich.hidden) setNoteEditorMode(false);
  const { start } = richSelectionOffsets();
  const value = syncRichToSource();
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  let lineEnd = value.indexOf("\n", start);
  if (lineEnd < 0) lineEnd = value.length;
  // On an empty line the table replaces it; a line with text keeps it and the table goes below.
  const changed = WritingModel.changeBlock(value.slice(lineStart, lineEnd), "table", "");
  const tail = lineEnd === value.length ? "\n" : "";
  noteEditorInput.value = value.slice(0, lineStart) + changed.line + tail + value.slice(lineEnd);
  markNoteDirty();
  renderRichEditor();
  focusRichSourceSelection(lineStart + changed.caretInBlock);
}

noteEditor.addEventListener("keydown", (event) => {
  if (event.target !== noteEditorRich || noteEditorRich.hidden || event.isComposing || noteRichComposing) return;
  if (slashState && !noteSlash.hidden) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const isTab = event.key === "Tab", isEnter = event.key === "Enter" && !event.shiftKey;
  const isDelete = event.key === "Backspace" || event.key === "Delete";
  if (!isTab && !isEnter && !isDelete) return;
  const { start, end, row } = richSelectionOffsets();
  if (!row || !/^table/.test(richLineKind(row))) return; // only table lines (reading the whole note on every key was slow)
  const value = syncRichToSource();
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  let lineEnd = value.indexOf("\n", start);
  if (lineEnd < 0) lineEnd = value.length;
  const line = value.slice(lineStart, lineEnd);
  if (!WritingModel.isTableRow(line) && !WritingModel.isTableSep(line)) return;
  if (isDelete) {
    if (!WritingModel.hitsTableBorder(value, start, end, event.key === "Delete")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  let result = null;
  if (isTab) {
    const next = WritingModel.nextCell(value, start, event.shiftKey ? -1 : 1);
    if (next?.caret !== undefined) { focusRichSourceSelection(next.caret); typewriterScroll(); return; }
    if (next?.addRow) result = WritingModel.tableEnter(value, lineEnd);
  } else result = WritingModel.tableEnter(value, start);
  if (!result) return;
  noteEditorInput.value = result.value;
  markNoteDirty();
  renderRichEditor();
  focusRichSourceSelection(result.caret);
  typewriterScroll();
}, true);

// ── Copy ───────────────────────────────────────────────────────────────────
// Copying from the note gives formatted text (bold stays bold in Docs, Notion, mail) and plain
// text with no Markdown symbols for places like X.
function noteClipboardData(markdown) {
  const box = document.createElement("div");
  box.appendChild(NoteMarkdown.render(markdown.replace(/!\[[^\]\n]*\]\(note-image:[\w-]+\)\n?/g, ""), document));
  box.querySelectorAll("input").forEach((input) => input.replaceWith(input.checked ? "☑ " : "☐ "));
  return { html: box.innerHTML, plain: NoteMarkdown.toPlain(markdown) };
}
function writingFillClipboard(clipboardData, start, end) {
  if (!clipboardData) return;
  const { html, plain } = noteClipboardData(WritingModel.sliceMarkdown(noteEditorInput.value, start, end));
  clipboardData.setData("text/plain", plain);
  clipboardData.setData("text/html", html);
}
noteEditor.addEventListener("copy", (event) => {
  if (noteEditorRich.hidden || !noteEditorRich.contains(event.target)) return;
  const { start, end } = richSelectionOffsets();
  if (start === end) return;
  syncRichToSource();
  event.preventDefault();
  writingFillClipboard(event.clipboardData, start, end);
}, true);

// ── Smart paste ────────────────────────────────────────────────────────────
// A link pasted over selected words links them; formatted text (web pages, Google Docs, Notion,
// Substack, X) arrives as clean Markdown: headings, lists, quotes, bold, italic, links, code.
noteEditor.addEventListener("paste", (event) => {
  const data = event.clipboardData;
  if (event.target !== noteEditorRich && !noteEditorRich.contains(event.target)) return;
  if (!data || [...data.items].some((item) => item.kind === "file" && item.type.startsWith("image/"))) return;
  const plain = (data.getData("text/plain") || "").trim();
  const { start, end } = richSelectionOffsets();
  if (start !== end && /^https?:\/\/\S+$/i.test(plain)) {
    const label = syncRichToSource().slice(start, end);
    if (!label.includes("\n") && !/^\[.*\]\(.*\)$/.test(label)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      replaceRichSourceSelection(start, end, `[${label}](${plain})`);
      return;
    }
  }
  const html = data.getData("text/html");
  // Plain web text and copies from this editor go through the normal paste.
  if (!html || /note-rich-line/.test(html) || !/<(h[1-6]|ul|ol|li|blockquote|pre|strong|b|em|i|a|hr|code|table)[\s>]|font-weight:\s*(bold|[6-9]00)|font-style:\s*italic/i.test(html)) return;
  const markdown = htmlToMarkdown(html);
  if (!markdown) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  richInsertMarkdown(start, end, markdown);
}, true);

// ── Link ───────────────────────────────────────────────────────────────────
// More ▸ Link in the formatted view: a small field under the words for the address. Enter links
// them (one undo step); an empty address takes a link off; Esc leaves the words as they were.
const noteLinkField = Object.assign(document.createElement("div"), { className: "note-link", hidden: true });
const noteLinkInput = Object.assign(document.createElement("input"), { type: "url", placeholder: "Paste or type a link", spellcheck: false });
noteLinkInput.setAttribute("aria-label", "Link address");
noteLinkField.append(noteLinkInput);
noteEditor.append(noteLinkField);
let noteLinkTarget = null; // { start, end, label, link: { start, end } | null }
function openNoteLinkField() {
  const value = syncRichToSource();
  let { start, end } = richSelectionOffsets();
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = value.indexOf("\n", start) < 0 ? value.length : value.indexOf("\n", start);
  if (end > lineEnd) end = lineEnd; // one line at a time
  // Inside or across an existing link: edit that link.
  let link = null, url = "";
  for (const m of value.slice(lineStart, lineEnd).matchAll(/\[([^\]\n]+)\]\(([^)\s]+)\)/g)) {
    const a = lineStart + m.index, b = a + m[0].length;
    if (start <= b && end >= a) { link = { start: a, end: b }; url = m[2]; start = a; end = b; break; }
  }
  const label = link ? value.slice(start + 1, start + 1 + value.slice(start + 1).indexOf("](")) : value.slice(start, end);
  noteLinkTarget = { start, end, label, link };
  noteLinkInput.value = url;
  noteLinkField.hidden = false;
  const selection = getSelection();
  let rect = selection.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
  if (!rect || (!rect.width && !rect.height)) rect = (richRowFor(selection.anchorNode) || noteEditorRich).getBoundingClientRect();
  const host = noteEditor.getBoundingClientRect();
  const below = rect.bottom - host.top + 6;
  noteLinkField.style.top = `${below + noteLinkField.offsetHeight > host.height - 8 ? Math.max(8, rect.top - host.top - noteLinkField.offsetHeight - 6) : below}px`;
  noteLinkField.style.left = `${Math.max(8, Math.min(rect.left - host.left, host.width - noteLinkField.offsetWidth - 8))}px`;
  noteLinkInput.focus();
  noteLinkInput.select();
}
function closeNoteLinkField(refocus = true) {
  if (noteLinkField.hidden) return;
  noteLinkField.hidden = true;
  const target = noteLinkTarget;
  noteLinkTarget = null;
  if (refocus && target && !noteEditor.hidden && !noteEditorRich.hidden) focusRichSourceSelection(target.start, target.end);
}
function applyNoteLink() {
  const target = noteLinkTarget;
  if (!target) return;
  let url = noteLinkInput.value.trim();
  if (url && !/^(https?:|mailto:)/i.test(url)) url = /^[\w-]+(\.[\w-]+)+/.test(url) ? `https://${url}` : url;
  closeNoteLinkField(false);
  const label = target.label.trim() ? target.label : url;
  if (!url && !target.link) { focusRichSourceSelection(target.start, target.end); return; }
  const text = url ? `[${label}](${url})` : label;
  syncRichToSource();
  replaceRichSourceSelection(target.start, target.end, text);
}
noteLinkInput.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter") { event.preventDefault(); applyNoteLink(); }
  else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeNoteLinkField(); }
});
noteLinkInput.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== noteLinkInput) closeNoteLinkField(false); }, 150));
new MutationObserver(() => { if (noteEditor.hidden) closeNoteLinkField(false); }).observe(noteEditor, { attributes: true, attributeFilter: ["hidden"] });

function htmlToMarkdown(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, meta, link, title, noscript, template").forEach((node) => node.remove());
  const lines = [];
  const BLOCK = /^(p|div|h[1-6]|ul|ol|li|blockquote|pre|hr|table|thead|tbody|tr|section|article|header|footer|main|aside|figure|figcaption|dl|dt|dd)$/;
  const isBlock = (node) => node.nodeType === 1 && BLOCK.test(node.tagName.toLowerCase());
  const weight = (el) => { const w = el.style?.fontWeight; return w === "bold" || w === "bolder" || Number(w) >= 600; };

  const inline = (node) => {
    if (node.nodeType === 3) return node.data.replace(/\s+/g, " ");
    if (node.nodeType !== 1) return "";
    const tag = node.tagName.toLowerCase();
    if (tag === "br") return "\n";
    if (tag === "img") return "";
    if (isBlock(node)) return ` ${[...node.childNodes].map(inline).join("")} `;
    const inner = [...node.childNodes].map(inline).join("");
    if (!inner.trim()) return inner;
    const lead = /^\s*/.exec(inner)[0], trail = /\s*$/.exec(inner)[0], core = inner.trim();
    if (tag === "code" && !node.closest("pre")) return `${lead}\`${core.replace(/`/g, "'")}\`${trail}`;
    if (tag === "a") {
      const href = node.getAttribute("href") || "";
      return /^(https?:|mailto:)/i.test(href) ? `${lead}[${core}](${href})${trail}` : inner;
    }
    const bold = tag === "strong" || (tag === "b" && node.style.fontWeight !== "normal" && node.style.fontWeight !== "400") || weight(node);
    const italic = tag === "em" || tag === "i" || node.style?.fontStyle === "italic";
    if (bold && !/^\*\*.*\*\*$/.test(core)) return `${lead}**${core}**${trail}`;
    if (italic && !/^\*(?!\*)[\s\S]*\*$/.test(core)) return `${lead}*${core}*${trail}`;
    return inner;
  };

  const pushText = (text, prefix = "") => {
    for (const line of text.split("\n")) {
      const clean = line.replace(/[ \t]+/g, " ").trim();
      if (clean) lines.push(prefix + clean);
    }
  };
  const gap = () => { if (lines.length && lines[lines.length - 1] !== "") lines.push(""); };

  const walk = (parent, depth = 0, quote = "") => {
    let buffer = "";
    const flush = () => { if (buffer.trim()) { pushText(buffer, quote); gap(); } buffer = ""; };
    for (const node of parent.childNodes) {
      // Google Docs wraps a whole copy in <b style="font-weight:normal" id="docs-internal-guid-…">;
      // an inline wrapper around paragraphs and lists is read as the blocks inside it.
      if (node.nodeType === 1 && !isBlock(node) && [...node.querySelectorAll("*")].some(isBlock)) { flush(); walk(node, depth, quote); continue; }
      if (!isBlock(node)) { buffer += inline(node); continue; }
      flush();
      const tag = node.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) { pushText(inline(node).replace(/\n/g, " "), `${quote}${"#".repeat(Math.min(3, Number(tag[1])))} `); gap(); }
      else if (tag === "ul" || tag === "ol") {
        let n = 0;
        for (const li of node.children) {
          if (li.tagName.toLowerCase() !== "li") continue;
          n++;
          const nested = [...li.childNodes].filter((c) => c.nodeType === 1 && /^(ul|ol)$/.test(c.tagName.toLowerCase()));
          const own = [...li.childNodes].filter((c) => !nested.includes(c)).map(inline).join("");
          const marker = tag === "ol" ? `${n}. ` : "- ";
          const box = li.querySelector('input[type="checkbox"]');
          const text = own.replace(/\s+/g, " ").trim();
          // Google Docs writes nested items as one flat list with aria-level="2" on the inner ones.
          const level = Math.max(depth, (Number(li.getAttribute("aria-level")) || 1) - 1);
          if (text || box) lines.push(`${quote}${"  ".repeat(Math.min(level, 1))}${box ? `- [${box.checked ? "x" : " "}] ` : marker}${text}`);
          for (const list of nested) walk({ childNodes: [list] }, depth + 1, quote);
        }
        if (depth === 0) gap();
      }
      else if (tag === "blockquote") { walk(node, depth, `${quote}> `); }
      else if (tag === "pre") { lines.push("```", ...node.textContent.replace(/\n$/, "").split("\n"), "```"); gap(); }
      else if (tag === "hr") { lines.push("---"); gap(); }
      else if (tag === "table") {
        const rows = [...node.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => inline(c).replace(/\s+/g, " ").replace(/\|/g, "\\|").trim()))
          .filter((cells) => cells.some(Boolean));
        rows.forEach((cells, i) => {
          lines.push(`${quote}| ${cells.join(" | ")} |`);
          if (i === 0) lines.push(`${quote}|${cells.map(() => " --- ").join("|")}|`);
        });
        gap();
      }
      else walk(node, depth, quote);
    }
    flush();
  };
  walk(doc.body);
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

// ── Focus mode and typewriter scrolling ────────────────────────────────────
function setWritingFocus(on) {
  document.documentElement.classList.toggle("writing-focus", on);
  noteFocusButton.setAttribute("aria-pressed", String(on));
  noteFocusButton.title = on ? "Leave focus mode (Esc)" : "Focus mode";
  noteFocusButton.setAttribute("aria-label", noteFocusButton.title);
  if (on && !noteEditorRich.hidden) noteEditorRich.focus();
  typewriterScroll();
}
function setTypewriter(on) {
  noteTypewriter = on;
  try { localStorage.setItem("sidebar-note-typewriter", on ? "1" : "0"); } catch {}
  document.documentElement.classList.toggle("typewriter", on);
  noteTypewriterButton.setAttribute("aria-pressed", String(on));
  typewriterScroll();
}
noteFocusButton.addEventListener("click", () => setWritingFocus(!document.documentElement.classList.contains("writing-focus")));
noteTypewriterButton.addEventListener("click", () => { setNoteToolbarMenu(null); setTypewriter(!noteTypewriter); });
document.documentElement.classList.toggle("typewriter", noteTypewriter);
noteTypewriterButton.setAttribute("aria-pressed", String(noteTypewriter));
noteEditor.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !document.documentElement.classList.contains("writing-focus") || (slashState && !noteSlash.hidden)) return;
  if (event.isComposing || event.keyCode === 229 || noteRichComposing) return; // Esc cancels the word being composed
  if (!noteLinkField.hidden) return; // Esc closes the link field first
  event.preventDefault();
  event.stopImmediatePropagation();
  setWritingFocus(false);
}, true);
// Leaving the editor also leaves focus mode.
new MutationObserver(() => { if (noteEditor.hidden) { setWritingFocus(false); closeSlash(); } })
  .observe(noteEditor, { attributes: true, attributeFilter: ["hidden"] });

// While you type, the header, toolbar and counts fade back (opacity only, so nothing moves);
// moving the pointer or tabbing to a control brings them back.
let notePointerAt = null;
noteEditor.addEventListener("input", (event) => {
  if (event.target === noteEditorRich || event.target === noteEditorInput) noteEditor.classList.add("is-typing");
}, true);
document.addEventListener("pointermove", (event) => {
  if (!noteEditor.classList.contains("is-typing")) { notePointerAt = [event.clientX, event.clientY]; return; }
  // A real move, not the jitter a resting hand makes.
  if (notePointerAt && Math.hypot(event.clientX - notePointerAt[0], event.clientY - notePointerAt[1]) < 6) return;
  notePointerAt = [event.clientX, event.clientY];
  noteEditor.classList.remove("is-typing");
});
noteEditor.addEventListener("focusin", (event) => {
  if (event.target !== noteEditorRich && event.target !== noteEditorInput) noteEditor.classList.remove("is-typing");
});
new MutationObserver(() => { if (noteEditor.hidden) noteEditor.classList.remove("is-typing"); })
  .observe(noteEditor, { attributes: true, attributeFilter: ["hidden"] });

function scrollParentOf(node) {
  for (let el = node; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight) return el;
  }
  return null;
}
// Keep the line you're writing a little above the middle of the page.
function typewriterScroll() {
  if (!noteTypewriter || !document.documentElement.classList.contains("writing-focus") || noteEditorRich.hidden) return;
  requestAnimationFrame(() => {
    const selection = getSelection();
    if (!selection.rangeCount || !noteEditorRich.contains(selection.anchorNode)) return;
    let rect = selection.getRangeAt(0).getBoundingClientRect();
    if (!rect.height) rect = (richRowFor(selection.anchorNode) || noteEditorRich).getBoundingClientRect();
    const scroller = scrollParentOf(noteEditorRich);
    if (!scroller) return;
    const box = scroller.getBoundingClientRect();
    scroller.scrollTop += rect.top - (box.top + box.height * 0.42);
  });
}
noteEditorRich.addEventListener("keyup", (event) => { if (/^Arrow|^Page|Home|End/.test(event.key)) typewriterScroll(); });
noteEditorRich.addEventListener("click", typewriterScroll);

// ── Bold / italic shortcuts and toolbar state ──────────────────────────────
// ⌘B and ⌘I toggle like a word processor; the toolbar shows what the selection already has.
noteEditor.addEventListener("keydown", (event) => {
  const mod = event.metaKey || event.ctrlKey;
  if (!mod || event.altKey || event.shiftKey || event.isComposing || noteRichComposing) return;
  const key = event.key.toLowerCase();
  if (key !== "b" && key !== "i") return;
  if (event.target !== noteEditorRich && event.target !== noteEditorInput && !noteEditorRich.contains(event.target)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const kind = key === "b" ? "bold" : "italic";
  if (noteEditorRich.hidden) applyNoteFormat(kind); else applyRichFormat(kind);
}, true);

function renderFormatState() {
  if (noteEditor.hidden) return;
  const value = noteEditorInput.value;
  const { start, end } = editorSelection();
  const state = notePending && start === end && start === notePending.pos ? notePending : WritingModel.inlineState(value, start, end);
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = value.indexOf("\n", start);
  const block = WritingModel.blockKind(value.slice(lineStart, lineEnd < 0 ? value.length : lineEnd));
  for (const button of document.querySelectorAll("#note-editor-toolbar [data-format]")) {
    const kind = button.dataset.format;
    const on = kind === "bold" || kind === "italic" ? state[kind] : kind === block;
    button.setAttribute("aria-pressed", String(on));
  }
}

// ── Text size (zoom) ───────────────────────────────────────────────────────
// ⌘+ / ⌘− / ⌘0 while writing, trackpad pinch, or More ▸ Text size. Remembered across sessions.
const NOTE_ZOOM_STEPS = [0.75, 0.85, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2];
let noteZoom = (() => { try { const z = Number(localStorage.getItem("sidebar-note-zoom")); return NOTE_ZOOM_STEPS.includes(z) ? z : 1; } catch { return 1; } })();
function setNoteZoom(next) {
  noteZoom = NOTE_ZOOM_STEPS.reduce((best, z) => (Math.abs(z - next) < Math.abs(best - next) ? z : best), 1);
  noteEditor.style.setProperty("--note-zoom", String(noteZoom));
  try { localStorage.setItem("sidebar-note-zoom", String(noteZoom)); } catch {}
  $("#note-zoom-value").textContent = `${Math.round(noteZoom * 100)}%`;
  noteStats.dataset.zoom = noteZoom === 1 ? "" : `${Math.round(noteZoom * 100)}%`;
  typewriterScroll();
}
function stepNoteZoom(dir) {
  const i = NOTE_ZOOM_STEPS.indexOf(noteZoom);
  setNoteZoom(NOTE_ZOOM_STEPS[Math.max(0, Math.min(NOTE_ZOOM_STEPS.length - 1, i + dir))]);
}
setNoteZoom(noteZoom);
$("#note-zoom-in").addEventListener("click", (event) => { event.stopPropagation(); stepNoteZoom(1); });
$("#note-zoom-out").addEventListener("click", (event) => { event.stopPropagation(); stepNoteZoom(-1); });
$("#note-zoom-value").addEventListener("click", (event) => { event.stopPropagation(); setNoteZoom(1); });
noteEditor.addEventListener("keydown", (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || noteEditor.hidden) return;
  const dir = event.key === "=" || event.key === "+" ? 1 : event.key === "-" || event.key === "_" ? -1 : event.key === "0" ? 0 : null;
  if (dir === null) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (dir === 0) setNoteZoom(1); else stepNoteZoom(dir);
}, true);
// Pinch on a trackpad arrives as a wheel event with ctrlKey.
let notePinch = 0;
noteEditor.addEventListener("wheel", (event) => {
  if (!event.ctrlKey || noteEditor.hidden) return;
  event.preventDefault();
  notePinch += event.deltaY;
  if (Math.abs(notePinch) >= 40) { stepNoteZoom(notePinch < 0 ? 1 : -1); notePinch = 0; }
}, { passive: false });

// ── Counts and the quiet save label ────────────────────────────────────────
let noteStatsFrame = 0;
function scheduleNoteStats() {
  cancelAnimationFrame(noteStatsFrame);
  noteStatsFrame = requestAnimationFrame(renderNoteStats);
}
// The footer shows the words; characters and read time are in its tooltip.
function showNoteStats(full, short = full.split(" · ")[0]) {
  if (noteStats.textContent !== short) noteStats.textContent = short;
  noteStats.title = full;
}
function renderNoteStats() {
  if (noteEditor.hidden) return;
  renderFormatState();
  const value = noteEditorInput.value;
  const { start, end } = editorSelection();
  const fmt = (n) => n.toLocaleString();
  if (end > start) {
    const s = WritingModel.stats(value.slice(start, end));
    showNoteStats(`${fmt(s.words)} ${s.words === 1 ? "word" : "words"} · ${fmt(s.characters)} characters selected`, `${fmt(s.words)} ${s.words === 1 ? "word" : "words"} selected`);
    return;
  }
  // Counting a long note takes a few milliseconds, so while you type in one the count catches up
  // when you pause instead of on every key; a short note counts at once.
  const whole = () => {
    const s = WritingModel.stats(value);
    noteStatsCache = { value, text: s.words ? `${fmt(s.words)} ${s.words === 1 ? "word" : "words"} · ${fmt(s.characters)} characters · ${s.minutes} min read` : "" };
    showNoteStats(noteStatsCache.text);
  };
  clearTimeout(noteStatsTimer);
  if (noteStatsCache.value === value) showNoteStats(noteStatsCache.text);
  else if (value.length < 6000 || noteStatsCache.value === null) whole();
  else {
    showNoteStats(noteStatsCache.text);
    noteStatsTimer = setTimeout(() => { if (!noteEditor.hidden && noteEditorInput.value === value) { const sel = editorSelection(); if (sel.start === sel.end) whole(); } }, 400);
  }
}
document.addEventListener("selectionchange", () => {
  if (noteEditor.hidden) return;
  // Moving the cursor away drops a format that was switched on for the next character.
  // (Not while a Vietnamese/IME word is being composed: the cursor moves with it.)
  if (notePending && !noteRichComposing) { const { start, end } = editorSelection(); if (start !== end || start !== notePending.pos) notePending = null; }
  scheduleNoteStats();
});
new MutationObserver(() => {
  noteEditorStatus.dataset.state = noteEditorStatus.textContent === "Saved" ? "saved" : "";
}).observe(noteEditorStatus, { childList: true, characterData: true, subtree: true });

$("#note-editor-table").addEventListener("click", () => { setNoteToolbarMenu(null); insertNoteTable(); });
