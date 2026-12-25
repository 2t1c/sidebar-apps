// Full note editor: formatted and Markdown views, toolbar, images, drafts.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

// ══ Full note editor ═══════════════════════════════════════════════════════
// The quick capture above stays one-line/Enter-to-save. Longer notes use a
// dedicated writing canvas. A synchronous local draft protects the last typed
// text while IndexedDB autosave is in flight or the side panel is closing.
const NOTE_DRAFT_KEY = "sidebar_note_editor_draft_v1";
const NOTE_MAX_TEXT = 100000;
let noteEditorItemId = null;
let noteEditorLastSavedText = "";
let noteEditorLastSavedNotebook = null;
let noteEditorDirty = false;
let noteEditorChangeVersion = 0;
let noteEditorSaveTimer = null;
let noteEditorSaveTask = Promise.resolve(true);
let noteEditorFinishing = null;
let noteEditorGeneration = 0;
let noteImageRenderVersion = 0;
const noteImageObjectUrls = new Set();
const noteClipObjectUrls = new Set();
let noteInsertSelection = null;
let noteRichLastSelection = { start: 0, end: 0 };
let noteRichFenceSignature = "";
const NOTE_PLACE_KEY = "sidebar-note-places-v1"; // { [noteId]: { start, end, top, at } }, see rememberNotePlace
let noteReturnPending = false;  // left a note for another app on the rail; coming back reopens it
let noteClosedForApp = 0;        // when finishNoteEditor last closed a note on the way to another view

function editorNotebookId() { return noteEditorNotebook.value || null; }

function noteDraftSnapshot() {
  return { id: noteEditorItemId, text: noteEditorInput.value,
    notebookId: editorNotebookId(), updatedAt: Date.now() };
}

function rememberNoteDraft() {
  try { localStorage.setItem(NOTE_DRAFT_KEY, JSON.stringify(noteDraftSnapshot())); return true; }
  catch { return false; }
}

function markNoteDirty() {
  noteEditorDirty = true;
  noteEditorChangeVersion++;
  rememberNoteDraft();
  clearTimeout(noteEditorSaveTimer);
  if (noteEditorInput.value.length > NOTE_MAX_TEXT) {
    noteEditorStatus.textContent = "100,000 character limit";
    return;
  }
  noteEditorSaveTimer = setTimeout(saveNoteEditor, 450);
  if (typeof writingRecordChange === "function") writingRecordChange();
}

function saveNoteEditor() {
  clearTimeout(noteEditorSaveTimer);
  noteEditorSaveTimer = null;
  if (!noteEditorDirty) return noteEditorSaveTask;
  const text = noteEditorInput.value;
  if (text.length > NOTE_MAX_TEXT) {
    noteEditorStatus.textContent = "100,000 character limit";
    rememberNoteDraft();
    return Promise.resolve(false);
  }
  const notebookId = editorNotebookId();
  const version = noteEditorChangeVersion;
  noteEditorDirty = false;
  if (!noteEditorItemId && !text.trim()) {
    // An earlier write may still be creating the note. Apply the empty edit
    // after it settles so fast type-then-clear never resurrects stale text.
    noteEditorSaveTask = noteEditorSaveTask.then(async () => {
      if (noteEditorItemId) {
        await ClipDB.update(noteEditorItemId, { text: "", notebookId, editedAt: Date.now() });
        noteEditorLastSavedText = "";
        noteEditorLastSavedNotebook = notebookId;
        ClipDB.notify();
        renderClip();
      }
      if (version === noteEditorChangeVersion && !noteEditorDirty) {
        try { localStorage.removeItem(NOTE_DRAFT_KEY); } catch {}
        noteEditorStatus.textContent = noteEditorItemId ? "Saved" : "Start writing";
      }
      return true;
    }).catch(() => {
      noteEditorDirty = true;
      noteEditorStatus.textContent = "Couldn't save · try again";
      rememberNoteDraft();
      return false;
    });
    return noteEditorSaveTask;
  }
  noteEditorSaveTask = noteEditorSaveTask.then(async () => {
    if (text === noteEditorLastSavedText && notebookId === noteEditorLastSavedNotebook && noteEditorItemId) {
      if (version === noteEditorChangeVersion && !noteEditorDirty) {
        try { localStorage.removeItem(NOTE_DRAFT_KEY); } catch {}
        noteEditorStatus.textContent = "Saved";
      }
      return true;
    }
    if (noteEditorItemId) {
      const saved = await ClipDB.update(noteEditorItemId, { text, notebookId, editedAt: Date.now() });
      if (!saved) throw new Error("Note unavailable");
    } else {
      const saved = await ClipDB.addNote(text, notebookId);
      if (!saved?.item) throw new Error("Couldn't create note");
      noteEditorItemId = saved.item.id;
      noteEditorDate.textContent = new Date(saved.item.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
      noteEditorTitle.textContent = "Edit note";
    }
    noteEditorLastSavedText = text;
    noteEditorLastSavedNotebook = notebookId;
    if (version === noteEditorChangeVersion && !noteEditorDirty) {
      try { localStorage.removeItem(NOTE_DRAFT_KEY); } catch {}
      noteEditorStatus.textContent = "Saved";
    }
    ClipDB.notify();
    renderClip();
    return true;
  }).catch(() => {
    noteEditorDirty = true;
    noteEditorStatus.textContent = "Couldn't save · try again";
    rememberNoteDraft();
    return false;
  });
  return noteEditorSaveTask;
}

function parseRichLine(source, literal = false) {
  if (literal) return { kind: "plain", prefix: "", content: source, checked: false, literal: true };
  const heading = /^(\s{0,3}#{1,6}\s+)(.*)$/.exec(source);
  if (heading) return { kind: "heading", level: (heading[1].match(/#/g) || []).length,
    prefix: heading[1], content: heading[2], checked: false };
  const task = /^(\s{0,3}(?:[-*+]|\d+\.)\s+\[([ xX])\]\s*)(.*)$/.exec(source);
  if (task) return { kind: "task", prefix: task[1], content: task[3], checked: /[xX]/.test(task[2]) };
  if (WritingModel.isTableSep(source)) return { kind: "table-sep", prefix: source, content: "", checked: false };
  if (WritingModel.isTableRow(source)) return { kind: "table", prefix: "", content: source, checked: false };
  const image = /^!\[([^\]\n]*)\]\(note-image:([\w-]+)\)$/.exec(source);
  if (image) return { kind: "image", prefix: "", content: source, checked: false, imageId: image[2], alt: image[1] };
  const bullet = /^(\s{0,3}[-*+]\s+)(.*)$/.exec(source);
  if (bullet) return { kind: "bullet", prefix: bullet[1], content: bullet[2], checked: false };
  const number = /^(\s{0,3}(\d+)\.\s+)(.*)$/.exec(source);
  if (number) return { kind: "number", prefix: number[1], content: number[3], marker: number[2] + ".", checked: false };
  if (/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(source)) return { kind: "divider", prefix: source, content: "", checked: false };
  const quote = /^(\s{0,3}>\s?)(.*)$/.exec(source);
  if (quote) return { kind: "quote", prefix: quote[1], content: quote[2], checked: false };
  return { kind: "plain", prefix: "", content: source, checked: false };
}

// Bold, italic, code and links render formatted, and their Markdown markers are not in the page at
// all: the row keeps its source and a map between the two (richRowState). WritingModel.parseInline
// decides what's what.
function appendRichInline(parent, source) {
  for (const segment of WritingModel.parseInline(source)) {
    if (segment.kind === "marker") continue;
    let host = parent;
    if (segment.bold) { const strong = document.createElement("strong"); host.appendChild(strong); host = strong; }
    if (segment.italic) { const em = document.createElement("em"); host.appendChild(em); host = em; }
    if (segment.kind === "text") { host.appendChild(document.createTextNode(segment.text)); continue; }
    if (segment.kind === "code") {
      const code = document.createElement("code");
      code.appendChild(document.createTextNode(segment.inner));
      host.appendChild(code);
      continue;
    }
    const link = document.createElement("span");
    link.className = "note-rich-link";
    link.dataset.url = segment.url;
    link.appendChild(document.createTextNode(segment.label));
    host.appendChild(link);
  }
}

// A table row: each cell is a grid cell drawn like any line (no markers in the page); the pipes between
// them stay in the DOM as hidden text, and the row's map (WritingModel.tableMap) counts them one to one.
function appendRichTableRow(content, row, source) {
  const cells = WritingModel.tableCells(source);
  row.style.setProperty("--cols", String(Math.max(1, cells.length)));
  const marker = (text) => {
    const hidden = document.createElement("span");
    hidden.className = "note-rich-marker";
    hidden.appendChild(document.createTextNode(text));
    content.appendChild(hidden);
  };
  let last = 0;
  for (const cell of cells) {
    marker(source.slice(last, cell.start));
    const box = document.createElement("span");
    box.className = "note-rich-cell";
    appendRichInline(box, cell.text);
    content.appendChild(box);
    last = cell.end;
  }
  marker(source.slice(last));
}

function richFenceSignature(source) {
  return String(source).replace(/\r\n?/g, "\n").split("\n")
    .flatMap((line, index) => /^\s*```/.test(line) ? [index] : []).join(",");
}

function richLineDescriptors(source) {
  let inFence = false;
  return String(source).replace(/\r\n?/g, "\n").split("\n").map((line) => {
    const boundary = /^\s*```/.test(line);
    const descriptor = { source: line, parsed: parseRichLine(line, inFence || boundary) };
    if (boundary) inFence = !inFence;
    return descriptor;
  });
}

function richLineClass(parsed) {
  // An item under another one ("  - x") is drawn one step in.
  const nested = /^[ \t]/.test(parsed.prefix) && ["task", "bullet", "number"].includes(parsed.kind);
  return `note-rich-line ${parsed.kind}${parsed.level ? ` h${parsed.level}` : ""}${parsed.checked ? " checked" : ""}${nested ? " nested" : ""}${parsed.literal ? " literal" : ""}`;
}

function makeRichLine(source, parsed = parseRichLine(source)) {
  const row = document.createElement("div");
  row.className = richLineClass(parsed);
  row.dataset.prefix = parsed.prefix;
  row.dataset.originalPrefix = parsed.prefix;
  row.dataset.originalContent = parsed.content;
  row.dataset.originalSource = source;
  if (parsed.marker) row.dataset.marker = parsed.marker;
  if (parsed.imageId) row.dataset.imageId = parsed.imageId;
  // Code, pictures and dividers show their text as it is; other rows show what it reads as (a table
  // row cell by cell: its map is "table").
  const literal = parsed.literal || ["image", "table-sep", "divider"].includes(parsed.kind);
  if (literal) row.dataset.literal = "1";
  const mode = literal ? true : parsed.kind === "table" ? "table" : false;
  richRowState.set(row, { content: parsed.content, map: WritingModel.inlineMap(parsed.content, mode), literal: mode });
  if (parsed.kind === "task") {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = parsed.checked;
    box.contentEditable = "false";
    box.setAttribute("aria-label", `Mark “${parsed.content.trim() || "task"}” ${parsed.checked ? "incomplete" : "complete"}`);
    row.appendChild(box);
  }
  const content = document.createElement("span");
  content.className = "note-rich-content";
  // Code lines show exactly what was typed (a fenced **b** is not bold).
  if (parsed.kind === "image" || parsed.literal) content.appendChild(document.createTextNode(parsed.content));
  else if (parsed.kind === "table") appendRichTableRow(content, row, parsed.content);
  else appendRichInline(content, parsed.content);
  row.appendChild(content);
  if (parsed.kind === "image") {
    const image = document.createElement("img");
    image.className = "note-rich-image";
    image.alt = parsed.alt || "Note image";
    image.dataset.noteImageId = parsed.imageId;
    image.contentEditable = "false";
    row.appendChild(image);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "note-rich-image-remove";
    remove.dataset.richControl = "remove-image";
    remove.setAttribute("aria-label", "Remove image from note");
    remove.innerHTML = iconSvg("close", 14);
    row.appendChild(remove);
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "note-rich-image-edit";
    edit.dataset.richControl = "edit-image";
    edit.setAttribute("aria-label", "Edit image: crop, frame, background");
    edit.title = "Edit image";
    edit.textContent = "Edit";
    row.appendChild(edit);
  }
  return row;
}

function richRows() { return [...noteEditorRich.children].filter((child) => child.classList.contains("note-rich-line")); }
function richContent(row) { return row.querySelector(".note-rich-content"); }
function updateRichTaskLabel(row) {
  const box = row?.querySelector('input[type="checkbox"]');
  if (!box) return;
  const content = richContent(row);
  box.setAttribute("aria-label", `Mark “${(content.innerText ?? content.textContent).trim() || "task"}” ${box.checked ? "incomplete" : "complete"}`);
}
function updateRichTaskLabels() {
  for (const row of richRows()) if (row.classList.contains("task")) updateRichTaskLabel(row);
}
function richLineSource(row) {
  const prefix = row.dataset.prefix || "";
  const editable = richContent(row);
  const content = richRowText(row);
  // A row the editor drew knows its Markdown; text the browser has just typed into it is worked out
  // from what it showed (richRowEdit) until reconcileRichRows() makes it the row's own.
  const state = typeof richRowState !== "undefined" ? richRowState.get(row) : null;
  if (state) return prefix + (content === state.map.vis ? state.content : richRowEdit(row, state, content).content);
  if (!editable && !content) return row.dataset.originalSource || "";
  if (prefix === row.dataset.originalPrefix && content === row.dataset.originalContent) return row.dataset.originalSource;
  return prefix + content;
}

// Each row the editor draws: { content (its Markdown after the block prefix), map
// (WritingModel.inlineMap: visible text ↔ Markdown), literal (true: code, picture, divider, 1:1;
// "table": a table row, its cells mapped one by one) }.
const richRowState = new WeakMap();

// A row's text as it shows. Chromium may insert typed text next to an empty span after a task Enter
// or root refocus, so every visible sibling counts, in DOM order.
function richRowText(row) {
  return [...(row.childNodes || row.children || [])]
    .filter((node) => !(node.nodeType === 1 && (node.matches?.('input[type="checkbox"]') ||
      node.matches?.('[data-rich-control], .note-rich-image'))))
    .map((node) => node.textContent || "").join("");
}

// Where a collapsed caret sits in a row's text, or null.
function richRowCaret(row) {
  if (typeof getSelection !== "function" || typeof document === "undefined" || !document.createRange) return null;
  const selection = getSelection();
  if (!selection?.rangeCount || !selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!row.contains?.(range.startContainer)) return null;
  const before = document.createRange();
  before.selectNodeContents(row);
  before.setEnd(range.startContainer, range.startOffset);
  return before.toString().length;
}

function richRowStart(row) {
  let at = 0;
  for (const other of richRows()) { if (other === row) return at; at += richLineSource(other).length + 1; }
  return at;
}

// The format a character typed at visible column v of a row gets: the one ⌘B / ⌘I switched on there,
// else the character before's (at a line's start, its first character's).
function richTypingFormat(row, state, v) {
  const pending = typeof writingPending === "function" ? writingPending() : null;
  if (pending && pending.pos === richRowStart(row) + (row.dataset.prefix || "").length + state.map.v2s(v)) return pending;
  const c = state.map.chars?.[v > 0 ? v - 1 : 0];
  return { bold: Boolean(c?.bold), italic: Boolean(c?.italic) };
}

// What a row's Markdown becomes after the browser changed its text (typing, spellcheck, text
// replacement, dictation, IME): the change is found against what the row showed and made on its
// visible characters (WritingModel.editLine). Worked out once per text.
function richRowEdit(row, state, text) {
  if (state.edit && state.edit.text === text) return state.edit.result;
  let result;
  if (state.literal === true) result = { content: text, caret: null, format: null };
  else {
    const old = state.map.vis;
    const caret = richRowCaret(row);
    let a = -1, b = -1, insert = "";
    if (caret !== null && text.length > old.length) {
      // Typed at the caret: an "a" typed before an "a" goes where it was typed.
      const from = caret - (text.length - old.length);
      if (from >= 0 && text.slice(0, from) === old.slice(0, from) && text.slice(caret) === old.slice(from)) { a = b = from; insert = text.slice(from, caret); }
    }
    if (a < 0) {
      const span = WritingModel.changeSpan(old, text);
      a = span.start; b = span.endOlder; insert = text.slice(span.start, span.endNewer);
    }
    const edit = WritingModel.editLine(state.content, a, b, insert, a === b ? richTypingFormat(row, state, a) : null, state.literal);
    result = { content: edit.text, caret: edit.caret, format: edit.format };
  }
  result.map = WritingModel.inlineMap(result.content, state.literal);
  state.edit = { text, result };
  return result;
}

// The visible text ↔ Markdown map of a row as it is now.
function richRowMap(row) {
  const state = richRowState.get(row);
  const text = richRowText(row);
  if (!state) return WritingModel.inlineMap(text, true);
  return text === state.map.vis ? state.map : richRowEdit(row, state, text).map;
}

function syncRichToSource() {
  const nodes = [...noteEditorRich.childNodes];
  if (!nodes.length) return noteEditorInput.value;
  const recovered = nodes.map((node) => node.nodeType === 1 && node.classList.contains("note-rich-line") ?
    richLineSource(node) : node.textContent || "").join("\n");
  if (!recovered && noteEditorInput.value && !richRows().length) return noteEditorInput.value;
  noteEditorInput.value = recovered;
  noteEditorRich.classList.toggle("is-empty", !noteEditorInput.value);
  return noteEditorInput.value;
}

function richStructureIntact() {
  const nodes = [...noteEditorRich.childNodes];
  return nodes.length > 0 && nodes.every((node) => node.nodeType === 1 &&
    node.classList.contains("note-rich-line") && richContent(node) &&
    [...node.childNodes].every((child) => child === richContent(node) ||
      (child.nodeType === 1 && child.matches?.('input[type="checkbox"], [data-rich-control], .note-rich-image'))));
}

// A redraw (Enter, formatting, undo…) keeps the images that are already showing instead of
// building new ones: a new <img> starts empty and reloads, so the note would collapse and
// jump on every keystroke. Returns the images that still need loading.
function keepLoadedNoteImages(oldRoot, newRoot) {
  const loaded = new Map();
  for (const image of oldRoot.querySelectorAll(".note-rich-image")) {
    if (!image.src || !noteImageObjectUrls.has(image.src)) continue; // never one whose URL was freed
    const id = image.dataset.noteImageId;
    if (!loaded.has(id)) loaded.set(id, []);
    loaded.get(id).push(image);
  }
  const pending = [];
  for (const image of [...newRoot.querySelectorAll(".note-rich-image")]) {
    const kept = loaded.get(image.dataset.noteImageId)?.shift();
    if (kept) { kept.alt = image.alt; image.replaceWith(kept); } else pending.push(image);
  }
  return pending;
}

// Redraws only the lines that changed (Enter, Backspace, formatting, undo…); the rest of a long note
// stays as it is. A page the browser has mangled is drawn again from scratch.
function renderRichEditor() {
  const scrollTop = noteEditorRich.scrollTop;
  const descriptors = richLineDescriptors(noteEditorInput.value);
  const old = richStructureIntact() ? richRows() : null;
  let head = 0, tail = 0;
  if (old) {
    // An image row is kept only while its picture is still showing (closing a note frees them).
    const showing = (row) => !row.classList.contains("image") || noteImageObjectUrls.has(row.querySelector(".note-rich-image")?.src);
    const same = (row, d) => row.dataset.originalSource === d.source && row.className === richLineClass(d.parsed) &&
      richLineSource(row) === d.source && showing(row);
    while (head < old.length && head < descriptors.length && same(old[head], descriptors[head])) head++;
    while (tail < old.length - head && tail < descriptors.length - head &&
      same(old[old.length - 1 - tail], descriptors[descriptors.length - 1 - tail])) tail++;
  } else noteImageRenderVersion++;
  const fresh = document.createElement("div");
  fresh.append(...descriptors.slice(head, descriptors.length - tail).map(({ source, parsed }) => makeRichLine(source, parsed)));
  const gone = document.createElement("div");
  gone.append(...(old ? old.slice(head, old.length - tail) : [...noteEditorRich.childNodes]));
  const toLoad = keepLoadedNoteImages(gone, fresh);
  const anchor = old && tail ? old[old.length - tail] : null;
  const added = [...fresh.childNodes];
  if (old) { const lines = document.createDocumentFragment(); lines.append(...added); noteEditorRich.insertBefore(lines, anchor); }
  else noteEditorRich.replaceChildren(...added);
  // Free the object URLs of images that are no longer in the note.
  const inUse = new Set([...noteEditorRich.querySelectorAll(".note-rich-image")].map((image) => image.src).filter(Boolean));
  for (const url of [...noteImageObjectUrls]) if (!inUse.has(url)) { URL.revokeObjectURL(url); noteImageObjectUrls.delete(url); }
  const renderVersion = noteImageRenderVersion;
  for (const image of toLoad) {
    ClipDB.getNoteImage(image.dataset.noteImageId).then((saved) => {
      if (renderVersion !== noteImageRenderVersion || !image.isConnected) return;
      if (!saved?.blob) { image.alt = "Image unavailable"; return; }
      const url = URL.createObjectURL(saved.blob);
      noteImageObjectUrls.add(url);
      image.src = url;
    }).catch(() => { image.alt = "Image unavailable"; });
  }
  noteRichFenceSignature = richFenceSignature(noteEditorInput.value);
  noteEditorRich.classList.toggle("is-empty", !noteEditorInput.value);
  noteEditorRich.scrollTop = scrollTop;
}

function richRowFor(node) {
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  const row = element?.closest(".note-rich-line");
  return row && noteEditorRich.contains(row) ? row : null;
}

function richSourcePosition(node, offset, side = "before") {
  const layout = richLineStarts();
  const rows = layout.rows;
  if (node === noteEditorRich) {
    // A boundary between the editor's children: count the lines before it.
    const boundary = Math.max(0, Math.min([...noteEditorRich.childNodes].slice(0, offset).filter((child) => layout.index.has(child)).length, rows.length));
    const position = boundary < rows.length ? layout.starts[boundary] : layout.total;
    return { position, row: rows[Math.min(boundary, rows.length - 1)] || null, structural: true };
  }
  const row = richRowFor(node);
  if (!row) return null;
  const content = richContent(row);
  const rowIndex = layout.index.get(row) ?? -1;
  const before = rowIndex < 0 ? 0 : layout.starts[rowIndex];
  if (node === row) {
    const position = offset <= 0 ? before : offset >= row.childNodes.length ? before + richLineSource(row).length :
      before + (row.dataset.prefix || "").length;
    return { position, row, structural: true };
  }
  if (!content) return { position: before + richLineSource(row).length, row, structural: true };
  let column = 0;
  if (content === node || content.contains(node)) {
    const range = document.createRange();
    range.selectNodeContents(content);
    range.setEnd(node, offset);
    column = range.toString().length;
  } else if (offset > 0) column = content.textContent.length;
  // The page shows text only: the column becomes a Markdown offset through the row's map.
  return { position: before + (row.dataset.prefix || "").length + richRowMap(row).v2s(column, side), row, structural: false };
}

// Where each line starts in the Markdown source. Caret maths runs many times per keystroke, so this
// is worked out once per change to the page: the observer's pending records say when it's stale.
let richLayout = null;
let richLayoutWatch = null;
function richLineStarts() {
  if (!richLayoutWatch && typeof MutationObserver === "function") {
    richLayoutWatch = new MutationObserver(() => { richLayout = null; });
    richLayoutWatch.observe(noteEditorRich, { subtree: true, childList: true, characterData: true, attributes: true });
  }
  if (!richLayoutWatch || richLayoutWatch.takeRecords().length) richLayout = null;
  if (richLayout) return richLayout;
  const rows = richRows(), index = new Map(), starts = [], lengths = [];
  let at = 0;
  rows.forEach((row, i) => {
    const length = richLineSource(row).length;
    index.set(row, i); starts.push(at); lengths.push(length);
    at += length + 1;
  });
  richLayout = { rows, index, starts, lengths, total: Math.max(0, at - 1) };
  return richLayout;
}

function richSelectionOffsets() {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return { ...noteRichLastSelection, row: null, endRow: null, structural: false };
  const range = selection.getRangeAt(0);
  // A caret sits right after the character before it; a selection holds exactly its characters
  // (from just before the first to just after the last, inside any markers around them).
  const first = richSourcePosition(range.startContainer, range.startOffset, range.collapsed ? "before" : "after");
  const last = range.collapsed ? first : richSourcePosition(range.endContainer, range.endOffset, "before");
  if (!first || !last) return { ...noteRichLastSelection, row: null, endRow: null, structural: false };
  noteRichLastSelection = { start: first.position, end: Math.max(first.position, last.position) };
  return { ...noteRichLastSelection, row: first.row, endRow: last.row,
    structural: first.structural || last.structural };
}

function richDomPoint(sourceOffset, hint = null) {
  const { rows, starts, lengths } = richLineStarts();
  const target = Math.max(0, sourceOffset);
  // The line holding the offset (binary search over where lines start).
  let lo = 0, hi = rows.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= target) lo = mid; else hi = mid - 1; }
  let remaining = rows.length ? target - starts[lo] : 0;
  for (let i = lo; i < rows.length; i++) {
    const row = rows[i];
    const lineLength = lengths[i];
    if (remaining <= lineLength || i === rows.length - 1) {
      const content = richContent(row);
      let column = Math.max(0, Math.min(content.textContent.length, richRowMap(row).s2v(Math.max(0, remaining - (row.dataset.prefix || "").length))));
      const textNodes = [];
      const collect = (node) => {
        if (node.nodeType === 3) textNodes.push(node);
        else for (const child of node.childNodes || []) collect(child);
      };
      collect(content);
      if (!textNodes.length) textNodes.push(content.appendChild(document.createTextNode("")));
      const look = (node) => { const el = node.parentElement; return { bold: Boolean(el?.closest("strong")), italic: Boolean(el?.closest("em")), unit: el?.closest(".note-rich-link, code") || null }; };
      const fits = (f) => hint && f.bold === Boolean(hint.bold) && f.italic === Boolean(hint.italic);
      for (let j = 0; j < textNodes.length; j++) {
        const text = textNodes[j];
        if (column <= text.textContent.length) {
          const next = textNodes[j + 1];
          if (column === text.textContent.length && next) {
            if (text.parentElement?.classList.contains("note-rich-marker")) { // tables keep hidden pipes
              const visible = textNodes.slice(j + 1).find((node) => !node.parentElement?.classList.contains("note-rich-marker"));
              if (visible) return { node: visible, offset: 0 };
            }
            // Between two formats the caret goes where the next letter belongs: with the text before it,
            // unless the format switched on there (⌘B / ⌘I) is the next text's, or it would end a link.
            const a = look(text), b = look(next);
            if ((fits(b) && !fits(a)) || (a.unit && !b.unit)) return { node: next, offset: 0 };
          }
          return { node: text, offset: column };
        }
        column -= text.textContent.length;
      }
      const last = textNodes.at(-1);
      return { node: last, offset: last.textContent.length };
    }
    remaining -= lineLength + 1;
  }
  return null;
}

function focusRichSourceSelection(start, end = start) {
  const pending = start === end && typeof writingPending === "function" ? writingPending() : null;
  const first = richDomPoint(start, pending && pending.pos === start ? pending : null);
  const last = start === end ? first : richDomPoint(end);
  if (!first || !last) return;
  noteEditorRich.focus();
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  noteRichLastSelection = { start, end };
  revealRichCaret();
}

// After a redraw (Enter, Backspace, paste, undo…) the caret stays on screen, with a little room
// below it, the way typing keeps it in view. Typewriter scrolling does its own.
function revealRichCaret() {
  if (noteEditorRich.hidden || noteEditor.hidden) return;
  if (typeof typewriterScroll === "function" && noteTypewriter && document.documentElement.classList.contains("writing-focus")) return;
  const selection = window.getSelection();
  if (!selection.rangeCount) return;
  const range = selection.getRangeAt(0).cloneRange();
  range.collapse(false);
  let rect = range.getBoundingClientRect();
  if (!rect.height) rect = (richRowFor(range.endContainer) || noteEditorRich).getBoundingClientRect();
  const box = noteEditorRich.getBoundingClientRect();
  if (!box.height) return;
  const room = Math.min(rect.height * 2, box.height / 4);
  if (rect.bottom > box.bottom - room) noteEditorRich.scrollTop += rect.bottom - (box.bottom - room);
  else if (rect.top < box.top + room / 2) noteEditorRich.scrollTop -= box.top + room / 2 - rect.top;
}

// The note becomes `value` (one edit for undo), drawn again, with the selection at start…end.
function setRichSource(value, start, end = start) {
  if (value.length > NOTE_MAX_TEXT) { noteEditorStatus.textContent = "100,000 character limit"; return false; }
  noteEditorInput.value = value;
  markNoteDirty();
  renderRichEditor();
  focusRichSourceSelection(start, end);
  return true;
}

// The Markdown from start to end becomes `replacement`, exactly as given: for code that works on the
// source itself (journal pieces, the "/" menu, smart quotes and arrows, [] → checkbox, the link field).
// What the user types, deletes, cuts or pastes goes through richReplace / richInsertMarkdown instead.
function replaceRichSourceSelection(start, end, replacement, synced = false) {
  const value = synced ? noteEditorInput.value : syncRichToSource();
  const updated = value.slice(0, start) + replacement + value.slice(end);
  if (updated.length > NOTE_MAX_TEXT) {
    noteEditorStatus.textContent = "100,000 character limit";
    return false;
  }
  noteEditorInput.value = updated;
  markNoteDirty();
  renderRichEditor();
  focusRichSourceSelection(start + replacement.length);
  return true;
}

// One edit made like a word processor (WritingModel): one change for undo, the row drawn again, the
// caret placed, and the format the next letter should get remembered at the caret.
function richApplyEdit(edit) {
  if (edit.value.length > NOTE_MAX_TEXT) { noteEditorStatus.textContent = "100,000 character limit"; return false; }
  noteEditorInput.value = edit.value;
  markNoteDirty();
  renderRichEditor();
  if (typeof writingSetPending === "function") writingSetPending(edit.format ? { pos: edit.caret, bold: Boolean(edit.format.bold), italic: Boolean(edit.format.italic) } : null);
  focusRichSourceSelection(edit.caret);
  return true;
}
const richPendingAt = (pos) => { const pending = typeof writingPending === "function" ? writingPending() : null; return pending && pending.pos === pos ? pending : null; };
// Typing over a selection, deleting, cutting: start…end become `text` on the visible characters, so
// no marker is ever left half.
function richReplace(start, end, text, synced = false, format = null) {
  const value = synced ? noteEditorInput.value : syncRichToSource();
  return richApplyEdit(WritingModel.editRange(value, start, end, text, format || (start === end ? richPendingAt(start) : null)));
}
// Pasting: plain text into bold stays bold, Markdown keeps its own formatting and blocks.
function richInsertMarkdown(start, end, markdown) {
  const value = syncRichToSource();
  return richApplyEdit(WritingModel.insertMarkdown(value, start, end, markdown, start === end ? richPendingAt(start) : null));
}
// Enter: the line splits with each half's markers closed; the new line starts with `nextPrefix`.
function richSplitLine(start, end, nextPrefix = "") {
  const value = syncRichToSource();
  return richApplyEdit(WritingModel.splitLine(value, start, end, nextPrefix, start === end ? richPendingAt(start) : null));
}

const NOTE_GRAPHEMES = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const NOTE_WORDS = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;

function richPreviousCharacter(source, position) {
  if (!NOTE_GRAPHEMES) return position - (Array.from(source.slice(0, position)).at(-1)?.length || 0);
  // Only the last few characters matter (an emoji or a letter with its accents), not the whole note.
  const from = Math.max(0, position - 64);
  let previous = from;
  for (const segment of NOTE_GRAPHEMES.segment(source.slice(from, position))) previous = from + segment.index;
  return previous;
}

function richNextCharacter(source, position) {
  if (!NOTE_GRAPHEMES) return position + (Array.from(source.slice(position))[0]?.length || 0);
  const first = NOTE_GRAPHEMES.segment(source.slice(position))[Symbol.iterator]().next().value;
  return first ? position + first.segment.length : position;
}

function richPreviousWord(source, position, lineStart) {
  if (!NOTE_WORDS) return richPreviousCharacter(source, position);
  const words = [...NOTE_WORDS.segment(source.slice(lineStart, position))];
  const word = words.findLast((part) => part.isWordLike);
  return word ? lineStart + word.index : richPreviousCharacter(source, position);
}

function richNextWord(source, position, lineEnd) {
  if (!NOTE_WORDS) return richNextCharacter(source, position);
  const word = [...NOTE_WORDS.segment(source.slice(position, lineEnd))].find((part) => part.isWordLike);
  return word ? position + word.index + word.segment.length : richNextCharacter(source, position);
}

function richDeletionRange(source, rows, selection, direction, unit = "character") {
  const { start, end, row } = selection;
  if (!row || rows.indexOf(row) < 0) return null;
  if (start !== end) return { start, end };
  const layout = richLineStarts();
  const cached = layout.rows === rows;
  const index = cached ? layout.index.get(row) : rows.indexOf(row);
  const lineStart = cached ? layout.starts[index] : rows.slice(0, index).reduce((length, previous) => length + richLineSource(previous).length + 1, 0);
  const prefix = row.dataset.prefix || "";
  const contentStart = lineStart + prefix.length;
  const line = richLineSource(row);
  const lineEnd = lineStart + line.length;
  // Characters, words and the line's start and end are what the row shows, never its Markdown markers.
  const map = WritingModel.inlineMap(line.slice(prefix.length), richLineKind(row) === "table" ? "table" : row.dataset?.literal === "1");
  const shown = map.vis;
  const column = map.s2v(Math.max(0, start - contentStart));
  const span = (a, b) => ({ start: contentStart + map.v2s(a, "after"), end: contentStart + map.v2s(b, "before") });
  if (direction === "backward") {
    if (column === 0 && prefix) return { start: lineStart, end: contentStart };
    if (column === 0) return lineStart > 0 ? { start: lineStart - 1, end: lineStart } : null;
    const from = unit === "line" ? 0 : unit === "word" ? richPreviousWord(shown, column, 0) : richPreviousCharacter(shown, column);
    return span(from, column);
  }
  // Delete at the end of a line pulls the next line's text up; a list marker, heading or quote sign
  // in front of that text goes, as in a word processor ("para" + "- item" → "paraitem"). On a line with
  // no text of its own only the line break goes: the next line keeps its "## ", "- " or "> ".
  if (column >= shown.length) {
    if (index >= rows.length - 1) return null;
    const next = rows[index + 1];
    const marker = lineEnd > contentStart && /^(heading|bullet|number|task|quote)$/.test(richLineKind(next)) ? (next.dataset.prefix || "").length : 0;
    return { start: lineEnd, end: lineEnd + 1 + marker };
  }
  const to = unit === "line" ? shown.length : unit === "word" ? richNextWord(shown, column, shown.length) : richNextCharacter(shown, column);
  return span(column, to);
}

function richLineKind(row) { return row?.classList?.[1] || ""; }

function deleteRichSelection(direction, selection = richSelectionOffsets(), unit = "character") {
  const source = syncRichToSource();
  const range = richDeletionRange(source, richLineStarts().rows, selection, direction, unit);
  if (range && range.start < range.end) richReplace(range.start, range.end, "", true);
  return Boolean(selection.row);
}

function setNoteEditorMode(mode) {
  const selected = mode === "source" ? "source" : "write";
  if (selected === "write" && !noteEditorInput.hidden) {
    noteRichLastSelection = { start: noteEditorInput.selectionStart, end: noteEditorInput.selectionEnd };
  }
  if (selected !== "write" && !noteEditorRich.hidden) syncRichToSource();
  noteEditorRich.hidden = selected !== "write";
  noteEditorInput.hidden = selected !== "source";
  for (const [button, active] of [[noteEditorWrite, selected === "write"], [noteEditorSource, selected === "source"]]) {
    button.classList.toggle("on", active);
    button.setAttribute("aria-pressed", String(active));
  }
  if (selected === "source") noteEditorInput.focus();
  else {
    renderRichEditor();
    focusRichSourceSelection(Math.min(noteRichLastSelection.start, noteEditorInput.value.length),
      Math.min(noteRichLastSelection.end, noteEditorInput.value.length));
  }
}

function openNoteEditor(item = null, recovered = null) {
  // Copywork entries and the swipe file open in their own view (panel/copywork.js).
  if (item && !recovered) clipRevealNotebookOf(item);
  if (item && !recovered && typeof copyworkOpens === "function" && copyworkOpens(item)) return;
  clearTimeout(noteEditorSaveTimer);
  noteReturnPending = false;
  noteClosedForApp = 0;
  rememberNotePlace(); // another note was open: keep its place
  noteEditorGeneration++;
  noteEditorItemId = item?.id || null;
  noteEditorLastSavedText = item?.text || "";
  noteEditorLastSavedNotebook = item?.notebookId || null;
  noteEditorInput.value = recovered ? recovered.text : (item?.text || "");
  noteRichLastSelection = { start: 0, end: 0 };
  noteInsertSelection = null;
  closeNoteClipShelf();
  setNoteToolbarMenu(null);
  noteEditorChangeVersion = 0;
  noteEditorDirty = false;
  noteEditorSaveTask = Promise.resolve(true);
  noteEditorTitle.textContent = item ? "Edit note" : "New note";
  noteEditorDate.textContent = new Date(item?.createdAt || Date.now()).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  noteEditorStatus.textContent = item ? "Saved" : "";
  noteEditorNotebook.replaceChildren();
  const addNotebookOption = (id, name) => {
    const option = document.createElement("option");
    option.value = id;
    option.textContent = name;
    noteEditorNotebook.appendChild(option);
  };
  addNotebookOption("", "Unfiled");
  clipNotebooks.forEach((book) => addNotebookOption(book.id, book.name));
  const selectedId = recovered ? recovered.notebookId : item ? item.notebookId :
    (clipNotebooks.some((book) => book.id === clipNotebookId) ? clipNotebookId : "");
  noteEditorNotebook.value = selectedId;
  if (noteEditorNotebook.selectedIndex < 0) noteEditorNotebook.value = "";
  noteEditor.hidden = false;
  clipView.classList.add("writing");
  // Older notes can hold markers like "**Dear Sam **" that would show stars; tidy them on open.
  const repaired = WritingModel.repairMarkdown(noteEditorInput.value);
  const wasRepaired = repaired !== noteEditorInput.value;
  noteEditorInput.value = repaired;
  const place = item ? notePlace(item.id) : null;
  setNoteEditorMode(false);
  // After the mode switch: leaving Markdown mode takes the textarea's caret, which isn't this note's place.
  if (place) {
    focusRichSourceSelection(Math.min(place.start, repaired.length), Math.min(place.end, repaired.length));
    noteEditorRich.scrollTop = place.top;
  }
  if (typeof writingReset === "function") writingReset();
  if (wasRepaired && !recovered) markNoteDirty();
  if (recovered && (recovered.text !== noteEditorLastSavedText || editorNotebookId() !== noteEditorLastSavedNotebook)) {
    markNoteDirty();
    if (noteEditorInput.value.length <= NOTE_MAX_TEXT) noteEditorStatus.textContent = "Draft recovered";
  }
  // Journal entries get the day's pieces and their own page look (panel/journal.js).
  if (typeof journalEditorOpened === "function") journalEditorOpened(item, recovered);
}

async function recoverNoteDraft() {
  let draft = null;
  try { draft = JSON.parse(localStorage.getItem(NOTE_DRAFT_KEY) || "null"); } catch {}
  if (!draft || typeof draft.text !== "string" || (!draft.text.trim() && !draft.id)) return;
  const items = await ClipDB.all().catch(() => []);
  const item = items.find((it) => it.id === draft.id && it.kind === "note") || null;
  if (!item && !draft.text.trim()) return;
  if (item && item.text === draft.text && (item.notebookId || null) === (draft.notebookId || null)) {
    try { localStorage.removeItem(NOTE_DRAFT_KEY); } catch {}
    return;
  }
  openNoteEditor(item, draft);
  toast("Recovered your writing draft");
}

// Done, ← and Esc go to the list ({ toList: true }); opening Focus or Today from the rail closes the
// note too, and coming back to Clipboard then reopens it where you were (noteReturnAfterApp).
async function finishNoteEditor({ toList = false } = {}) {
  if (noteEditor.hidden) return true;
  if (noteEditorFinishing) return noteEditorFinishing;
  noteEditorFinishing = (async () => {
    if (!noteEditorRich.hidden) syncRichToSource();
    rememberNotePlace();
    noteEditorRich.contentEditable = "false";
    noteEditorInput.readOnly = true;
    noteEditorNotebook.disabled = true;
    const saved = await saveNoteEditor();
    noteEditorRich.contentEditable = "true";
    noteEditorInput.readOnly = false;
    noteEditorNotebook.disabled = false;
    if (!saved || noteEditorDirty) return false;
    // Closed on the way to another view: Focus and Today close the Clipboard right after this.
    noteClosedForApp = !toList && noteEditorItemId ? Date.now() : 0;
    noteEditor.hidden = true;
    noteEditorGeneration++;
    clipView.classList.remove("writing");
    noteImageRenderVersion++;
    for (const url of noteImageObjectUrls) URL.revokeObjectURL(url);
    noteImageObjectUrls.clear();
    noteEditorInput.value = "";
    await renderClip();
    noteInput.focus();
    return true;
  })();
  try { return await noteEditorFinishing; }
  finally { noteEditorFinishing = null; }
}

function applyNoteFormat(kind, focusInput = true) {
  const input = noteEditorInput;
  const value = input.value;
  const start = input.selectionStart;
  const end = input.selectionEnd;
  const selected = value.slice(start, end);
  const fits = (from, to, replacement) => {
    if (value.length - (to - from) + replacement.length <= NOTE_MAX_TEXT) return true;
    noteEditorStatus.textContent = "100,000 character limit";
    if (focusInput) input.focus();
    return false;
  };
  let replacement = "", selectFrom = 0, selectTo = 0;
  // Bold, italic and the block formats are on/off toggles, like a word processor.
  const pending = typeof writingPending === "function" ? writingPending() : null;
  const toggled = kind === "bold" || kind === "italic" ? WritingModel.toggleInline(value, start, end, kind, pending)
    : ["heading", "bullets", "numbers", "task", "quote"].includes(kind) ? WritingModel.toggleBlock(value, start, end, kind) : undefined;
  if (toggled !== undefined) {
    if (!toggled) { if (focusInput) input.focus(); return false; }
    if (toggled.pending) {
      // No text to format: in the formatted view the next characters you type get it. The Markdown
      // view has no hidden markers, so there it starts an empty pair to type into.
      if (noteEditorRich.hidden) {
        const marker = kind === "bold" ? "**" : "*";
        if (!fits(start, start, marker + marker)) return false;
        input.setRangeText(marker + marker, start, start, "end");
        input.setSelectionRange(start + marker.length, start + marker.length);
        markNoteDirty();
      } else if (typeof writingSetPending === "function") writingSetPending(toggled.pending);
      if (focusInput) input.focus();
      return true;
    }
    if (!fits(0, value.length, toggled.value)) return false;
    input.value = toggled.value;
    input.setSelectionRange(toggled.start, toggled.end);
    markNoteDirty();
    if (focusInput) input.focus();
    return true;
  }
  // The link action: wrap the selection and select the URL to fill in.
  const label = selected || "link text";
  replacement = `[${label}](https://)`;
  selectFrom = replacement.indexOf("https://");
  selectTo = selectFrom + "https://".length;
  if (!fits(start, end, replacement)) return;
  input.setRangeText(replacement, start, end, "end");
  input.setSelectionRange(start + selectFrom, start + selectTo);
  markNoteDirty();
  if (focusInput) input.focus();
  return true;
}

function applyRichFormat(kind) {
  const { start, end } = richSelectionOffsets();
  syncRichToSource();
  noteEditorInput.setSelectionRange(start, end);
  if (!applyNoteFormat(kind, false)) return;
  const selectionStart = noteEditorInput.selectionStart;
  const selectionEnd = noteEditorInput.selectionEnd;
  renderRichEditor();
  if (kind === "link") { noteRichLastSelection = { start: selectionStart, end: selectionEnd }; return; }
  focusRichSourceSelection(selectionStart, selectionEnd);
}

function captureNoteInsertion() {
  const selection = noteEditorRich.hidden ?
    { start: noteEditorInput.selectionStart, end: noteEditorInput.selectionEnd } : richSelectionOffsets();
  noteInsertSelection = { start: selection.start, end: selection.end };
}

function insertNoteText(text, block = false) {
  // The shelf stays open while the user can move the caret or change modes.
  // The rich editor remembers its last in-editor range after focus moves to a
  // shelf button; the source textarea retains selectionStart/selectionEnd.
  captureNoteInsertion();
  if (!noteEditorRich.hidden) syncRichToSource();
  let { start, end } = noteInsertSelection;
  const source = noteEditorInput.value;
  // A quote or image is a whole block. Place it after the current line so
  // inserting from the middle of a heading/list cannot split its Markdown.
  if (block) {
    const lineEnd = source.indexOf("\n", end);
    start = end = lineEnd < 0 ? source.length : lineEnd;
  }
  const before = block && start > 0 && source[start - 1] !== "\n" ? "\n" : "";
  const after = block && source[end] !== "\n" ? "\n" : "";
  const replacement = before + text + after;
  if (source.length - (end - start) + replacement.length > NOTE_MAX_TEXT) {
    noteEditorStatus.textContent = "100,000 character limit";
    return false;
  }
  noteEditorInput.value = source.slice(0, start) + replacement + source.slice(end);
  markNoteDirty();
  const caret = start + replacement.length + (block && source[end] === "\n" ? 1 : 0);
  noteInsertSelection = { start: caret, end: caret };
  if (noteEditorRich.hidden) {
    noteEditorInput.focus();
    noteEditorInput.setSelectionRange(caret, caret);
  } else {
    renderRichEditor();
    focusRichSourceSelection(caret);
  }
  return true;
}

async function insertNoteImage(blob) {
  if (!blob) return;
  const generation = noteEditorGeneration;
  const saved = await ClipDB.addNoteImage(blob).catch(() => null);
  if (!saved) { toast("Couldn't add this image"); return; }
  if (generation !== noteEditorGeneration || noteEditor.hidden) {
    await ClipDB.removeNoteImage(saved.id).catch(() => {});
    return;
  }
  const inserted = insertNoteText(`![Image](note-image:${saved.id})`, true);
  if (!inserted) await ClipDB.removeNoteImage(saved.id).catch(() => {});
}

// The image editor saves an edited copy as a new note image; the note then points at the copy.
// The original stays stored, so ⌘Z brings it back.
function replaceNoteImageReference(oldId, newId) {
  if (noteEditor.hidden) return false;
  if (!noteEditorRich.hidden) syncRichToSource();
  const before = noteEditorInput.value;
  const after = before.split(`(note-image:${oldId})`).join(`(note-image:${newId})`);
  if (after === before) return false;
  noteEditorInput.value = after;
  markNoteDirty();
  if (!noteEditorRich.hidden) renderRichEditor();
  return true;
}

function closeNoteClipShelf() {
  noteEditorClipShelf.hidden = true;
  noteEditorClip.setAttribute("aria-expanded", "false");
  for (const url of noteClipObjectUrls) URL.revokeObjectURL(url);
  noteClipObjectUrls.clear();
}

function setNoteToolbarMenu(name) {
  if (name && !noteEditorClipShelf.hidden) closeNoteClipShelf();
  noteEditorMoreActions.hidden = name !== "more";
  noteEditorInsertActions.hidden = name !== "insert";
  noteEditorMore.setAttribute("aria-expanded", String(name === "more"));
  noteEditorInsert.setAttribute("aria-expanded", String(name === "insert"));
}

async function openNoteClipShelf() {
  setNoteToolbarMenu(null);
  captureNoteInsertion();
  noteEditorClipShelf.hidden = false;
  noteEditorClip.setAttribute("aria-expanded", "true");
  noteEditorClipShelf.replaceChildren();
  const heading = document.createElement("div");
  heading.className = "note-editor-clip-heading";
  heading.textContent = "Saved Clipboard";
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  close.addEventListener("click", closeNoteClipShelf);
  heading.appendChild(close);
  noteEditorClipShelf.appendChild(heading);
  const search = document.createElement("input");
  search.type = "search";
  search.className = "note-editor-clip-search";
  search.placeholder = "Search saved copies and images";
  search.setAttribute("aria-label", "Search saved Clipboard items");
  noteEditorClipShelf.appendChild(search);
  const results = document.createElement("div");
  noteEditorClipShelf.appendChild(results);
  let items = [];
  try { items = (await ClipDB.all()).filter((item) => item.kind !== "note"); }
  catch { toast("Couldn't load saved copies"); closeNoteClipShelf(); return; }
  if (noteEditorClipShelf.hidden) return;
  const renderResults = () => {
    for (const url of noteClipObjectUrls) URL.revokeObjectURL(url);
    noteClipObjectUrls.clear();
    const query = search.value.trim().toLocaleLowerCase();
    const matching = query ? items.filter((item) =>
      `${item.kind} ${item.text || ""} ${item.source || ""}`.toLocaleLowerCase().includes(query)) : items;
    results.replaceChildren();
    if (!matching.length) {
      const empty = document.createElement("p");
      empty.textContent = query ? "No saved items match." : "Saved copies and images will appear here.";
      results.appendChild(empty);
    }
    for (const item of matching) {
    const row = document.createElement("div");
    row.className = "note-editor-clip-item";
    const preview = document.createElement("span");
    preview.className = "note-editor-clip-text";
    preview.textContent = item.kind === "image" ? "Saved image" : item.text;
    if (item.kind === "image" && item.blob) {
      const thumbnail = document.createElement("img");
      thumbnail.className = "note-editor-clip-thumb";
      thumbnail.alt = "";
      const url = URL.createObjectURL(item.blob);
      noteClipObjectUrls.add(url);
      thumbnail.src = url;
      row.appendChild(thumbnail);
    }
    row.appendChild(preview);
    const action = (label, callback) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", callback);
      row.appendChild(button);
    };
    if (item.kind === "image") action("Insert image", async () => { await insertNoteImage(item.blob); closeNoteClipShelf(); });
    else {
      action("Insert", () => { insertNoteText(item.text); closeNoteClipShelf(); });
      action("Quote", () => {
        const quote = String(item.text || "").replace(/\r\n?/g, "\n").split("\n").map((line) => "> " + line).join("\n");
        insertNoteText(quote, true);
        closeNoteClipShelf();
      });
    }
      results.appendChild(row);
    }
  };
  search.addEventListener("input", renderResults);
  renderResults();
}

function startFullNote() {
  const quickText = noteInput.value;
  if (!quickText.trim()) { openNoteEditor(); return; }
  const notebookId = clipNotebooks.some((book) => book.id === clipNotebookId) ? clipNotebookId : null;
  const draft = { id: null, text: quickText, notebookId, updatedAt: Date.now() };
  try { localStorage.setItem(NOTE_DRAFT_KEY, JSON.stringify(draft)); }
  catch { toast("Couldn't preserve this note yet — try again"); return; }
  openNoteEditor(null, draft);
  noteInput.value = "";
  growNote();
}

noteCompose.addEventListener("click", startFullNote);
noteEditorBack.addEventListener("click", () => finishNoteEditor({ toList: true }));
noteEditorDone.addEventListener("click", () => finishNoteEditor({ toList: true }));
noteEditorInput.addEventListener("input", () => { markNoteDirty(); captureNoteInsertion(); });
noteEditorNotebook.addEventListener("change", markNoteDirty);
noteEditorWrite.addEventListener("click", () => { setNoteToolbarMenu(null); setNoteEditorMode(false); });
noteEditorSource.addEventListener("click", () => { setNoteToolbarMenu(null); setNoteEditorMode("source"); });
noteEditorMore.addEventListener("click", () => setNoteToolbarMenu(noteEditorMoreActions.hidden ? "more" : null));
noteEditorInsert.addEventListener("click", () => setNoteToolbarMenu(noteEditorInsertActions.hidden ? "insert" : null));
noteEditorImage.addEventListener("click", () => { captureNoteInsertion(); setNoteToolbarMenu(null); noteEditorImageFile.click(); });
noteEditorImageFile.addEventListener("change", async () => {
  const file = noteEditorImageFile.files?.[0];
  noteEditorImageFile.value = "";
  if (file) await insertNoteImage(file);
});
noteEditorClip.addEventListener("click", () => {
  const opening = noteEditorClipShelf.hidden;
  if (opening) openNoteClipShelf(); else closeNoteClipShelf();
});
for (const editor of [noteEditorRich, noteEditorInput]) {
  editor.addEventListener("pointerup", () => { if (!noteEditorClipShelf.hidden) captureNoteInsertion(); });
  editor.addEventListener("keyup", () => { if (!noteEditorClipShelf.hidden) captureNoteInsertion(); });
}
noteEditorInput.addEventListener("select", () => { if (!noteEditorClipShelf.hidden) captureNoteInsertion(); });
noteEditorToolbar.addEventListener("mousedown", (event) => {
  if (event.target.closest("button")) event.preventDefault();
});
noteEditorToolbar.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-format]");
  if (!button) return;
  setNoteToolbarMenu(null);
  if (noteEditorRich.hidden) applyNoteFormat(button.dataset.format);
  // Link asks for the address in a small field under the words, like Docs (panel/writing.js).
  else if (button.dataset.format === "link" && typeof openNoteLinkField === "function") openNoteLinkField();
  else applyRichFormat(button.dataset.format);
});
// Vietnamese (Telex), accents and other input methods build a word in several steps. Touching
// the DOM mid-word duplicates letters and makes the line jump, so wait until the word is committed.
let noteRichComposing = false;
let noteRichJustComposed = false;
noteEditorRich.addEventListener("compositionstart", () => { noteRichComposing = true; });
noteEditorRich.addEventListener("compositionend", () => {
  noteRichComposing = false;
  noteRichJustComposed = true; // Chromium follows with one more input event for the same word
  setTimeout(() => { noteRichJustComposed = false; }, 0);
  handleRichEdit();
});
noteEditorRich.addEventListener("input", (event) => {
  if (event.target.matches?.('input[type="checkbox"]')) return;
  if (event.isComposing || noteRichComposing) return;
  if (noteRichJustComposed) { noteRichJustComposed = false; return; }
  handleRichEdit();
});
function handleRichEdit() {
  const malformed = !richStructureIntact();
  if (malformed) {
    syncRichToSource();
    renderRichEditor();
    focusRichSourceSelection(noteEditorInput.value.length);
  } else {
    updateRichTaskLabels();
    const done = reconcileRichRows();
    // A new line or a code fence typed in changes more than this row.
    if (done && (done.lines || richFenceSignature(noteEditorInput.value) !== noteRichFenceSignature)) {
      renderRichEditor();
      focusRichSourceSelection(done.caret);
    }
    // Typing on keeps the format just used (a space after bold, then the next word, stays bold).
    if (done && done.caret !== null && typeof writingSetPending === "function") {
      writingSetPending(done.format ? { pos: done.caret, bold: Boolean(done.format.bold), italic: Boolean(done.format.italic) } : null);
    }
  }
  markNoteDirty();
  captureNoteInsertion();
  if (typeof writingAfterTyping === "function") writingAfterTyping();
}

// The browser typed into the page (so spellcheck, text replacement, dictation, emoji and IME keep
// working); this makes each changed row's new Markdown its own and draws the row again only when
// it should look different (a closing ** typed, a "# " heading, a letter that landed in the wrong
// format), putting the caret back. → { caret, format, lines } or null when nothing changed.
function reconcileRichRows() {
  const before = richSelectionOffsets();
  let at = 0, changed = false, caret = null, format = null, lines = false, redrawn = false;
  for (const row of richRows()) {
    const state = richRowState.get(row);
    const text = state ? richRowText(row) : null;
    if (!state || text === state.map.vis) { at += richLineSource(row).length + 1; continue; }
    const edit = richRowEdit(row, state, text);
    const prefix = row.dataset.prefix || "";
    const source = prefix + edit.content;
    if (source.includes("\n")) lines = true;
    const fresh = makeRichLine(source, parseRichLine(source, row.classList.contains("literal")));
    const content = richContent(row);
    const clean = [...row.childNodes].every((child) => child === content || (child.nodeType === 1 && child.matches?.('input[type="checkbox"], [data-rich-control], .note-rich-image')));
    if (clean && fresh.className === row.className && richContent(fresh).innerHTML === content?.innerHTML) {
      richRowState.set(row, richRowState.get(fresh));
      for (const key of ["prefix", "originalPrefix", "originalContent", "originalSource"]) row.dataset[key] = fresh.dataset[key];
    } else {
      const toLoad = keepLoadedNoteImages(row, fresh);
      row.replaceWith(fresh);
      redrawn = true;
      for (const image of toLoad) {
        ClipDB.getNoteImage(image.dataset.noteImageId).then((saved) => {
          if (!saved?.blob || !image.isConnected) return;
          const url = URL.createObjectURL(saved.blob);
          noteImageObjectUrls.add(url);
          image.src = url;
        }).catch(() => {});
      }
    }
    if (edit.caret !== null) { caret = at + prefix.length + edit.caret; format = edit.format; }
    at += source.length + 1;
    changed = true;
  }
  if (!changed) return null;
  syncRichToSource();
  if (redrawn) focusRichSourceSelection(caret ?? before.start, caret ?? before.end);
  return { caret: caret ?? before.start, format, lines };
}
noteEditorRich.addEventListener("change", (event) => {
  if (!event.target.matches?.('input[type="checkbox"]')) return;
  const box = event.target;
  const row = box.closest(".note-rich-line");
  row.dataset.prefix = row.dataset.prefix.replace(/\[[ xX]\]/, box.checked ? "[x]" : "[ ]");
  row.classList.toggle("checked", box.checked);
  updateRichTaskLabel(row);
  syncRichToSource();
  markNoteDirty();
});
noteEditorRich.addEventListener("paste", (event) => {
  const image = [...(event.clipboardData?.items || [])].find((item) => item.kind === "file" && item.type.startsWith("image/"));
  if (image) {
    event.preventDefault();
    captureNoteInsertion();
    insertNoteImage(image.getAsFile());
    return;
  }
  const plain = event.clipboardData?.getData("text/plain");
  if (!plain) return;
  event.preventDefault();
  const { start, end } = richSelectionOffsets();
  richInsertMarkdown(start, end, plain.replace(/\r\n?/g, "\n"));
});
noteEditorInput.addEventListener("paste", (event) => {
  const image = [...(event.clipboardData?.items || [])].find((item) => item.kind === "file" && item.type.startsWith("image/"));
  if (!image) return;
  event.preventDefault();
  captureNoteInsertion();
  insertNoteImage(image.getAsFile());
});
noteEditorRich.addEventListener("dragover", (event) => {
  if ([...(event.dataTransfer?.items || [])].some((item) => item.kind === "file" && item.type.startsWith("image/")) ||
      [...(event.dataTransfer?.files || [])].some((file) => file.type.startsWith("image/"))) event.preventDefault();
});
noteEditorRich.addEventListener("drop", (event) => {
  const image = [...(event.dataTransfer?.files || [])].find((file) => file.type.startsWith("image/"));
  if (!image) return;
  event.preventDefault();
  captureNoteInsertion();
  insertNoteImage(image);
});
noteEditorRich.addEventListener("click", (event) => {
  const edit = event.target.closest('[data-rich-control="edit-image"]');
  if (edit) {
    const imageId = edit.closest(".note-rich-line")?.dataset.imageId;
    if (imageId && typeof openImageEditor === "function") openImageEditor(imageId);
    return;
  }
  const remove = event.target.closest('[data-rich-control="remove-image"]');
  if (!remove) return;
  const row = remove.closest(".note-rich-line");
  const rows = richRows();
  const index = rows.indexOf(row);
  if (index < 0) return;
  const start = rows.slice(0, index).reduce((length, previous) => length + richLineSource(previous).length + 1, 0);
  const end = start + richLineSource(row).length + (index < rows.length - 1 ? 1 : 0);
  replaceRichSourceSelection(start, end, "");
});
function handleRichCut(event) {
  const { start, end } = richSelectionOffsets();
  if (start === end) return;
  event.preventDefault();
  const source = syncRichToSource();
  if (typeof writingFillClipboard === "function") writingFillClipboard(event.clipboardData, start, end);
  else event.clipboardData?.setData("text/plain", window.getSelection()?.toString() || source.slice(start, end));
  richReplace(start, end, "");
}
noteEditorRich.addEventListener("cut", handleRichCut);
function handleRichBeforeInput(event) {
  const { start, end, row } = richSelectionOffsets();
  if (!row || !event.cancelable) return;
  const type = event.inputType;
  // Edit ▸ Bold / Italic in the menu bar: the browser would add a <b> that is never saved.
  if (type === "formatBold" || type === "formatItalic") { event.preventDefault(); applyRichFormat(type === "formatBold" ? "bold" : "italic"); return; }
  if (type.startsWith("delete")) {
    if (type === "deleteByCut" && start === end) return;
    event.preventDefault();
    const unit = /Word/.test(type) ? "word" : /Line/.test(type) ? "line" : "character";
    deleteRichSelection(/Forward/.test(type) ? "forward" : "backward", { start, end, row }, unit);
    return;
  }
  if (start === end) return;
  // Spellcheck and autocorrect replace their own range (not always the selection): the browser does
  // it and handleRichEdit picks it up.
  if (!type.startsWith("insert") || type === "insertReplacementText") return;
  const paragraph = type === "insertParagraph" || type === "insertLineBreak";
  const replacement = paragraph ? "\n" : event.data ?? event.dataTransfer?.getData("text/plain");
  if (replacement == null) return;
  event.preventDefault();
  if (paragraph) richSplitLine(start, end);
  else if (/^insertFrom/.test(type)) richInsertMarkdown(start, end, replacement.replace(/\r\n?/g, "\n"));
  else richReplace(start, end, replacement);
}
noteEditorRich.addEventListener("beforeinput", handleRichBeforeInput);
// Dragging text inside the note would move it in two steps the editor can't keep whole; it stays put.
noteEditorRich.addEventListener("dragstart", (event) => {
  const element = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
  if (!element?.closest?.(".note-rich-image")) event.preventDefault();
});
function richKeyDeleteUnit(event) {
  return event.metaKey ? "line" : (event.altKey || event.ctrlKey) ? "word" : "character";
}
noteEditorRich.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    syncRichToSource();
    saveNoteEditor();
    return;
  }
  // A word being composed (Vietnamese Telex, accents) owns these keys until it's committed.
  if (event.target.matches?.('input[type="checkbox"]') || event.isComposing || event.keyCode === 229 || noteRichComposing) return;
  if (!["Enter", "Backspace", "Delete", "Tab"].includes(event.key)) return;
  const selection = richSelectionOffsets();
  const { start, end, row } = selection;
  if (!row) return;
  // Tab / Shift+Tab move list items a level in or out. Elsewhere Tab stays in the page (it used to
  // jump to the toolbar mid-sentence). Shift+Tab on a line that isn't a list item is the keyboard's way
  // out: it moves focus to the toolbar. Tables, "/" menu and frame slots take Tab before this.
  if (event.key === "Tab") {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    const source = syncRichToSource();
    const moved = WritingModel.listIndent(source, start, end, event.shiftKey ? -1 : 1);
    if (moved) { setRichSource(moved.value, moved.start, moved.end); return; }
    if (event.shiftKey && !WritingModel.isListLine(richLineSource(row))) {
      const way = [...noteEditor.querySelectorAll("#note-editor-toolbar > button, .note-editor-header button")].filter((b) => b.offsetParent && !b.disabled).pop();
      if (way) way.focus();
    }
    return;
  }
  // Backspace at the start of an item under another one moves it out a level first.
  if (event.key === "Backspace" && start === end && !event.metaKey && !event.altKey && !event.ctrlKey &&
      row.classList.contains("nested") && start === richLineStarts().starts[richLineStarts().index.get(row)] + (row.dataset.prefix || "").length) {
    event.preventDefault();
    const moved = WritingModel.listIndent(syncRichToSource(), start, end, -1);
    if (moved) setRichSource(moved.value, moved.start, moved.end);
    return;
  }
  if (event.key === "Backspace" || event.key === "Delete") {
    event.preventDefault();
    deleteRichSelection(event.key === "Backspace" ? "backward" : "forward", selection, richKeyDeleteUnit(event));
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    replaceRichListEnter(row, start, end);
  }
});

// Enter in a list continues it like Notes or Notion: the next bullet, the next number, a new
// checkbox. Enter on an empty item ends the list instead.
function replaceRichListEnter(row, start, end) {
  const prefix = row.dataset.prefix || "";
  const isList = ["task", "bullet", "number"].some((kind) => row.classList.contains(kind));
  if (!isList) { richSplitLine(start, end, ""); return; }
  if (!richContent(row).textContent.trim()) {
    // An empty item under another one moves out a level; an empty top item ends the list.
    const moved = row.classList.contains("nested") && WritingModel.listIndent(syncRichToSource(), start, end, -1);
    if (moved) setRichSource(moved.value, moved.start, moved.end);
    else replaceRichSourceSelection(Math.max(0, start - prefix.length), end, "");
    return;
  }
  const indent = (/^\s*/.exec(prefix) || [""])[0];
  let next = prefix;
  if (row.classList.contains("task")) next = `${indent}- [ ] `;
  else if (row.classList.contains("number")) next = prefix.replace(/\d+/, (n) => String(Number(n) + 1));
  richSplitLine(start, end, next);
}
document.addEventListener("selectionchange", () => {
  if (noteEditor.hidden) return;
  if (!noteEditorRich.hidden) {
    const selection = richSelectionOffsets();
    if (selection.row && !noteEditorClipShelf.hidden) noteInsertSelection = {
      start: selection.start, end: selection.end };
  } else if (document.activeElement === noteEditorInput && !noteEditorClipShelf.hidden) captureNoteInsertion();
});
noteEditorInput.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    saveNoteEditor();
    return;
  }
  // Tab / Shift+Tab on list lines in Markdown too (elsewhere Tab leaves the field as usual).
  if (event.key !== "Tab" || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.keyCode === 229) return;
  const moved = WritingModel.listIndent(noteEditorInput.value, noteEditorInput.selectionStart, noteEditorInput.selectionEnd, event.shiftKey ? -1 : 1);
  const onList = WritingModel.isListLine(noteEditorInput.value.slice(noteEditorInput.value.lastIndexOf("\n", noteEditorInput.selectionStart - 1) + 1));
  if (!moved && !onList) return;
  event.preventDefault();
  if (!moved) return;
  noteEditorInput.value = moved.value;
  noteEditorInput.setSelectionRange(moved.start, moved.end);
  markNoteDirty();
});

// Each note reopens where you left it: the caret and the scroll position (kept for the 60 most
// recent notes, in this browser only).
function rememberNotePlace() {
  if (!noteEditorItemId || noteEditor.hidden) return;
  const source = noteEditorRich.hidden;
  const place = source ? { start: noteEditorInput.selectionStart, end: noteEditorInput.selectionEnd, top: noteEditorInput.scrollTop }
    : { ...noteRichLastSelection, top: noteEditorRich.scrollTop };
  try {
    const places = JSON.parse(localStorage.getItem(NOTE_PLACE_KEY) || "{}");
    places[noteEditorItemId] = { start: place.start, end: place.end, top: Math.round(place.top), at: Date.now() };
    const kept = Object.entries(places).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 60);
    localStorage.setItem(NOTE_PLACE_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {}
}
// Switching to another app on the rail with a note open, then coming back to Clipboard, brings you
// back into that note (Done, Esc and ← still go to the list).
function noteLeftForApp() {
  // The note is open (an app on the rail), or was closed a moment ago by Focus or Today.
  if (!noteEditor.hidden) { rememberNotePlace(); noteReturnPending = true; }
  else noteReturnPending = Date.now() - noteClosedForApp < 3000;
  noteClosedForApp = 0;
}
async function noteReturnAfterApp() {
  if (!noteReturnPending) return;
  noteReturnPending = false;
  await noteEditorSaveTask; // a new note gets its id when its first save lands
  const id = noteEditorItemId;
  if (!id || !noteEditor.hidden) return;
  const item = (await ClipDB.all().catch(() => [])).find((it) => it.id === id && it.kind === "note");
  if (item && noteEditor.hidden && !clipView.hidden) openNoteEditor(item);
}
function notePlace(id) {
  try { const place = JSON.parse(localStorage.getItem(NOTE_PLACE_KEY) || "{}")[id]; return place && Number.isFinite(place.start) ? place : null; }
  catch { return null; }
}
window.addEventListener("pagehide", () => { rememberNotePlace(); if (!noteEditor.hidden && noteEditorDirty) saveNoteEditor(); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) rememberNotePlace();
  if (document.hidden && !noteEditor.hidden && noteEditorDirty) saveNoteEditor();
});

function growNote() {
  noteInput.style.height = "auto";
  noteInput.style.height = Math.min(noteInput.scrollHeight, 140) + "px";
  // Only scroll once the note outgrows the box; otherwise no stray scrollbar
  noteInput.style.overflowY = noteInput.scrollHeight > 140 ? "auto" : "hidden";
}
noteInput.addEventListener("input", growNote);
noteInput.addEventListener("keydown", async (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.keyCode === 229) return;  // IME-safe
  e.preventDefault();
  const text = noteInput.value.trim();
  if (!text) return;
  let r = null;
  try { r = await ClipDB.addNote(text, clipNotebooks.some((book) => book.id === clipNotebookId) ? clipNotebookId : null); } catch {}
  if (!r) { toast("Couldn't save that note"); return; }
  noteInput.value = "";
  growNote();
  ClipDB.notify();
  renderClip();
  toast("Note saved");
});

function openNotebookEditor(id = null) {
  clipNotebookEditing = id;
  clipNotebookActions.hidden = true;
  clipNotebookManage.setAttribute("aria-expanded", "false");
  clipNotebookEditor.hidden = false;
  clipNotebookName.value = id ? (clipNotebooks.find((book) => book.id === id)?.name || "") : "";
  clipNotebookName.focus();
  clipNotebookName.select();
}

function closeNotebookEditor() {
  clipNotebookEditing = null;
  clipNotebookEditor.hidden = true;
  clipNotebookName.value = "";
}

clipNotebookNew.addEventListener("click", () => openNotebookEditor());
clipNotebookCancel.addEventListener("click", closeNotebookEditor);
clipNotebookManage.addEventListener("click", () => {
  clipNotebookActions.hidden = !clipNotebookActions.hidden;
  clipNotebookManage.setAttribute("aria-expanded", String(!clipNotebookActions.hidden));
});
clipNotebookRename.addEventListener("click", () => {
  if (clipNotebooks.some((book) => book.id === clipNotebookId)) openNotebookEditor(clipNotebookId);
});
clipNotebookDelete.addEventListener("click", async () => {
  const id = clipNotebookId;
  const book = clipNotebooks.find((n) => n.id === id);
  if (!book) return;
  clipNotebookActions.hidden = true;
  try {
    const removed = await ClipDB.deleteNotebook(id);
    if (!removed) return;
    clipNotebookId = "unfiled";
    ClipDB.notify();
    await renderClip();
    toast(`Deleted ${book.name} · items moved to Unfiled`, [{ label: "Undo", run: async () => {
      await ClipDB.restoreNotebook(removed);
      ClipDB.notify();
      clipNotebookId = id;
      renderClip();
    } }], 6000);
  } catch { toast("Couldn't delete notebook"); }
});
clipNotebookName.addEventListener("compositionstart", () => { clipNotebookComposing = true; });
clipNotebookName.addEventListener("compositionend", () => { clipNotebookComposing = false; });
clipNotebookName.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Escape") { e.preventDefault(); closeNotebookEditor(); }
  else if (e.key === "Enter" && (e.isComposing || e.keyCode === 229 || clipNotebookComposing)) e.preventDefault();
});
clipNotebookEditor.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (clipNotebookComposing) return;
  const name = clipNotebookName.value.trim().replace(/\s+/g, " ");
  if (!name) { toast("Give the notebook a name"); clipNotebookName.focus(); return; }
  try {
    const renaming = !!clipNotebookEditing;
    const saved = clipNotebookEditing
      ? await ClipDB.renameNotebook(clipNotebookEditing, name)
      : await ClipDB.createNotebook(name);
    if (!saved) { toast("That notebook name is already in use"); clipNotebookName.focus(); return; }
    clipNotebookId = saved.id;
    closeNotebookEditor();
    ClipDB.notify();
    renderClip();
    toast(renaming ? "Notebook renamed" : "Notebook created");
  } catch { toast("Couldn't save notebook"); }
});

clipSearch.addEventListener("input", () => {
  clearTimeout(clipSearchTimer);
  clipSearchTimer = setTimeout(renderClip, 80);
});

clipFilterSelect.addEventListener("change", () => {
  clipFilter = clipFilterSelect.value;
  renderClip();
});

clipWatch.addEventListener("change", () => {
  chrome.storage.local.set({ clip_watch: clipWatch.checked }).catch(() => {});
  refreshClipStatus();
});

clipClear.addEventListener("click", async () => {
  if (!confirm("Clear copied items? Notes and pinned items are kept.")) return;
  try { await ClipDB.clearUnpinned(); } catch {}
  renderClip();
});

// ⌘V anywhere in the clipboard view adds what's on your clipboard — including
// a screenshot. Text pasted into the note box or search box goes there instead.
document.addEventListener("paste", async (e) => {
  if (clipView.hidden || e.defaultPrevented) return;
  const dt = e.clipboardData;
  if (!dt) return;
  const file = [...dt.items]
    .filter((i) => i.kind === "file" && i.type.startsWith("image/"))
    .map((i) => i.getAsFile())
    .find(Boolean);
  const intoField = e.target === noteInput || e.target === noteEditorInput || noteEditorRich.contains(e.target) || e.target === clipSearch ||
                    (e.target && e.target.classList && e.target.classList.contains("note-edit"));
  if (!file && intoField) return;
  e.preventDefault();
  const text = file ? "" : dt.getData("text/plain");
  let r = null;
  try { r = file ? await ClipDB.addImage(file, null) : await ClipDB.addText(text, null); } catch {}
  if (r && r.changed) { ClipDB.notify(); renderClip(); toast(file ? "Image added" : "Added"); }
  else if (!file && ClipDB.looksSecret(text)) toast("Skipped — that looked like a password");
});

// Drag image files (e.g. a screenshot saved to your Desktop) onto the view
clipView.addEventListener("dragover", (e) => {
  if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) {
    e.preventDefault();
    clipView.classList.add("dropping");
  }
});
clipView.addEventListener("dragleave", (e) => {
  if (e.target === clipView) clipView.classList.remove("dropping");
});
clipView.addEventListener("drop", async (e) => {
  clipView.classList.remove("dropping");
  const files = [...((e.dataTransfer && e.dataTransfer.files) || [])].filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  e.preventDefault();
  let added = 0;
  for (const f of files) {
    try { const r = await ClipDB.addImage(f, null); if (r && r.changed) added++; } catch {}
  }
  if (added) { ClipDB.notify(); renderClip(); toast(added === 1 ? "Image added" : added + " images added"); }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !clipView.hidden) {
    // Esc while a word is being composed only cancels the word; it never closes the note.
    if (e.isComposing || e.keyCode === 229 || noteRichComposing) return;
    e.preventDefault();
    if (!noteEditor.hidden && (!noteEditorMoreActions.hidden || !noteEditorInsertActions.hidden)) {
      const trigger = noteEditorMoreActions.hidden ? noteEditorInsert : noteEditorMore;
      setNoteToolbarMenu(null);
      trigger.focus();
      return;
    }
    if (!noteEditor.hidden && !noteEditorClipShelf.hidden) {
      closeNoteClipShelf();
      return;
    }
    if (!noteEditor.hidden) finishNoteEditor({ toList: true }); else closeClip();
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.type !== "clipChanged") return;
  if (!clipView.hidden) renderClip();
  else clipBtn.classList.add("has-new");
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.clip_watch_status && !clipView.hidden) refreshClipStatus();
  if (changes.sidebar_open_clip && changes.sidebar_open_clip.newValue) consumeClipRequest();
});

// Coming back to the panel: pick up a screenshot you just copied
window.addEventListener("focus", async () => {
  if (await readSystemClipboard()) {
    if (!clipView.hidden) renderClip(); else clipBtn.classList.add("has-new");
  }
});

// The "Open clipboard & notes" shortcut lands here
async function consumeClipRequest() {
  let d = {};
  try { d = await chrome.storage.local.get(["sidebar_open_clip"]); } catch {}
  const t = d && d.sidebar_open_clip;
  if (!t) return;
  chrome.storage.local.remove("sidebar_open_clip").catch(() => {});
  if (Date.now() - t < 15000) openClip();
}

async function checkClipBadge() {
  try {
    await ClipDB.prune();
    const d = await chrome.storage.local.get(["clip_seen_at"]);
    const newest = (await ClipDB.all()).find((it) => it.kind !== "note");
    if (newest && newest.createdAt > (d.clip_seen_at || 0)) clipBtn.classList.add("has-new");
  } catch {}
  chrome.runtime.sendMessage({ type: "clipEnsure" }).catch(() => {});
}

// Writing page: light or dark paper, independent of the sidebar theme. Remembered on this device.
const notePaperButton = $("#note-editor-paper");
function applyNotePaper(paper) {
  const effective = paper || (document.documentElement.dataset.theme === "autumn" ? "dark" : "light");
  noteEditor.dataset.paper = effective;
  const next = effective === "dark" ? "light" : "dark";
  notePaperButton.title = `Switch writing page to ${next}`;
  notePaperButton.setAttribute("aria-label", notePaperButton.title);
}
function savedNotePaper() { try { return localStorage.getItem("sidebar-note-paper") || ""; } catch { return ""; } }
notePaperButton.addEventListener("click", () => {
  const next = noteEditor.dataset.paper === "dark" ? "light" : "dark";
  try { localStorage.setItem("sidebar-note-paper", next); } catch {}
  applyNotePaper(next);
});
applyNotePaper(savedNotePaper());
window.addEventListener("storage", (event) => { if (event.key === "sidebar-note-paper" || event.key === null) applyNotePaper(savedNotePaper()); });
