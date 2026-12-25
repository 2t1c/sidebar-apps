// Copywork in the sidebar's Notes: an entry of the "Copywork" notebook opens here instead of the
// note editor. The source (title, author or site, chapter or heading, Open passage → the Reader at the
// exact place), the passage (hidden in blind mode), playing it (whole or sentence by sentence, speed,
// loop), "My copy" where you type it out by hand (pasting the source is turned away, gently), the
// X-ray (Spot first: you name what you see, then Reveal; then the named devices by layer, the frame
// beneath each sentence, the rhythm strip and the arc, one sentence at a time), and the Franklin
// method: hints for each sentence, Rebuild from the hints with the original hidden, and Imitate,
// frame by frame (your sentence goes under the frame's "My lines" in the swipe file).
// Nothing you write is compared or scored.
// Also: the swipe file note opens as a frame library (filters by layer and device, frames only, My
// lines), the Copywork notebook shows a home card, the Today tab gets one frame a day and its evening
// line counts today's passages, and Notes' "/frame" lists the saved frames (copyworkFrameChoices).
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.
// The model code is in copywork-model.js and craft-model.js; the shared part in copywork.js.

let copyworkNoteId = null;      // the entry open in the Copywork view
let copyworkCw = null;          // its session (note.copywork)
let copyworkMode = "";          // "entry" | "swipe" | ""
let copyworkActiveState = null; // Copywork.active()
let copyworkSaveTimer = null;
let copyworkLastInput = 0;
let copyworkBypass = null;      // "Edit as text" on the swipe file: open that note in the plain editor once
let copyworkJournalCache = null;
let copyworkCraftResult = null;
let copyworkPlaying = false, copyworkHeard = false;
let copyworkSwipeFilter = { layer: "", device: "", frames: false };
let copyworkLibrary = { note: null, entries: [] }; // the swipe file, read with the journal (for /frame and Today)
let copyworkSpotting = false;   // the Spot step is open (before the X-ray is revealed)
let copyworkSpotSel = null;     // [start, end] in the passage, the words selected to name
let copyworkLayer = "";         // the X-ray's layer ("" = every layer, no names)
let copyworkSentence = 0;       // the sentence the X-ray card shows
let copyworkCardKey = "";       // the passage and sentence the card last showed (for its cross-fade)
const COPYWORK_EDITED = ["writing", "hints", "rebuild", "topic", "imitate", "timeMs", "days", "frameLines", "spot"]; // what this view writes
const COPYWORK_DAY_KEY = "copywork_frame_day_v1"; // { day, key, used: { frameKey: ms } }: the Today frame

const copyworkView = document.createElement("section");
copyworkView.id = "copywork-view";
copyworkView.hidden = true;
copyworkView.setAttribute("aria-label", "Copywork");
clipView.append(copyworkView);

const cwEl = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const cwBtn = (cls, text, title, fn) => { const b = cwEl("button", cls, text); b.type = "button"; if (title) b.title = title; b.addEventListener("click", fn); return b; };
// A plain icon + text button (icons from panel/icons.js).
const cwIconBtn = (cls, icon, label, title, fn) => { const b = cwBtn(cls, "", title, fn); b.dataset.iconLabel = label; setIcon(b, icon, 14); if (!label) b.setAttribute("aria-label", title); return b; };

// ── Devices and layers (CraftModel.DEVICES / LAYERS; the old types when an analysis has none) ──
const CW_GROUP_LAYER = { structure: "structure", phrase: "figures", word: "word" };
function copyworkLayers() {
  const L = typeof CraftModel !== "undefined" && CraftModel.LAYERS;
  const list = Array.isArray(L) ? L.map((l) => (typeof l === "string" ? { key: l, label: l } : { key: l.key || l.id, label: l.label || l.key || l.id }))
    : L && typeof L === "object" ? Object.entries(L).map(([key, v]) => ({ key, label: typeof v === "string" ? v : v.label || key })) : [];
  return list.length ? list : [{ key: "structure", label: "Structure" }, { key: "sound", label: "Sound" }, { key: "figures", label: "Figures" }, { key: "word", label: "Word choice" }];
}
function copyworkDevices() {
  const D = typeof CraftModel !== "undefined" && CraftModel.DEVICES;
  if (D && Object.keys(D).length) return Object.entries(D).map(([key, d]) => ({ key, label: d.label || key, layer: d.layer || "figures", hint: d.hint || "", type: d.type || "phrase" }));
  return Object.entries(CraftModel.TYPES).map(([key, t]) => ({ key, label: t.label, layer: CW_GROUP_LAYER[t.group] || "figures", hint: t.hint, type: key }));
}
const copyworkDeviceOf = (key) => copyworkDevices().find((d) => d.key === key || CopyworkModel.tagOf(d.key) === key) || null;
// An analysis mark's device: { key, label, layer } (a version-1 mark has only its type).
function copyworkItemDevice(it) {
  const key = it.device || it.type || "phrase";
  const d = copyworkDeviceOf(key);
  const t = CraftModel.TYPES[it.type] || CraftModel.TYPES.phrase;
  return { key, label: d ? d.label : t.label, layer: it.layer || (d && d.layer) || CW_GROUP_LAYER[t.group] || "figures", hint: d ? d.hint : t.hint };
}
// A swipe entry's device and layer, from its tag (or its heading).
function copyworkEntryDevice(e) {
  const d = copyworkDeviceOf(e.tag);
  return { key: d ? d.key : e.tag, label: d ? d.label : e.heading || e.tag, layer: d ? d.layer : "" };
}

// notes.js asks first: true when the note is a Copywork entry or the swipe file (opened here).
function copyworkOpens(item) {
  if (!item) return false;
  if (copyworkBypass === item.id) { copyworkBypass = null; return false; }
  if (item.copywork) { openCopyworkEntry(item); return true; }
  if (item.copyworkSwipe) { openCopyworkSwipe(item); return true; }
  return false;
}

function showCopyworkView(mode) {
  copyworkMode = mode;
  clipView.classList.add("copywork");
  copyworkView.hidden = false;
  copyworkView.scrollTop = 0;
}
async function closeCopyworkView() {
  await copyworkFlush();
  copyworkView.hidden = true;
  copyworkView.replaceChildren();
  clipView.classList.remove("copywork");
  copyworkMode = ""; copyworkNoteId = null; copyworkCw = null; copyworkCraftResult = null; copyworkSpotting = false; copyworkSpotSel = null;
  await renderClip();
}

// ── An entry ──
async function openCopyworkEntry(note) {
  if (copyworkNoteId && copyworkNoteId !== note.id) await copyworkFlush();
  copyworkNoteId = note.id;
  copyworkCw = { hints: [], ...note.copywork };
  copyworkCraftResult = null;
  copyworkHeard = false;
  copyworkSpotting = false; copyworkSpotSel = null; copyworkLayer = ""; copyworkSentence = 0;
  // The entry you open is the one the Reader shows (keeping its options when it already was).
  const a = await Copywork.active();
  copyworkActiveState = a && a.noteId === note.id ? a : await Copywork.setActive({ noteId: note.id, itemId: copyworkCw.itemId, mode: "passage", cursor: 0, loop: false, rate: 1, blind: false, craft: false });
  const state = await chrome.runtime.sendMessage({ type: "listenGetState" }).catch(() => null);
  copyworkPlaying = !!(state && state.state && state.state.id === copyworkCw.itemId && state.state.playing);
  showCopyworkView("entry");
  renderCopyworkEntry();
  // The cached or local analysis (the X-ray already on in the Reader shows it, with no Spot step; the
  // frames in Imitate use it). Opening an entry never sends a request: only a press does.
  copyworkLoadCraft(false);
}

function renderCopyworkEntry() {
  const cw = copyworkCw, a = copyworkActiveState || {};
  if (!cw) return;
  const blind = !!a.blind;
  const sentences = CopyworkModel.sentences(cw);
  const head = cwEl("header", "cw-header");
  head.append(
    cwBtn("cw-back", "←", "Back to Notes", () => closeCopyworkView()),
    (() => { const h = cwEl("div", "cw-heading"); h.append(cwEl("span", "cw-kicker", "Copywork"), cwEl("small", "cw-date", new Date(cw.createdAt || Date.now()).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }))); return h; })(),
    (() => { const s = cwEl("span", "cw-saved", "Saved"); s.id = "cw-saved"; s.setAttribute("role", "status"); return s; })(),
    cwBtn("cw-done", "Done", "Back to Notes", () => closeCopyworkView()),
  );

  // The source, and the passage.
  const source = cwEl("section", "cw-source");
  source.append(cwEl("h3", "cw-title", cw.title || "Untitled"));
  const line = CopyworkModel.sourceLine(cw);
  if (line) source.append(cwEl("p", "cw-from", line));
  const open = cwBtn("cw-open", "Open passage ↗", "Show the passage in the Reader", () => Copywork.openPassage(cw));
  open.id = "cw-open";
  source.append(open);
  const passage = cwEl("div", "cw-passage");
  passage.id = "cw-passage";
  if (blind) {
    passage.classList.add("blind");
    passage.append(cwEl("p", "cw-blind-note", "Hidden: write from what you hear."), cwBtn("cw-reveal", "Reveal the passage", "Show the text again", () => copyworkReveal()));
  } else copyworkPassageText(passage);
  source.append(passage);
  const noteBox = cwEl("div", "cw-annot");
  noteBox.id = "cw-annot";
  noteBox.hidden = true;
  source.append(noteBox);

  // Playing it.
  const play = cwEl("section", "cw-play");
  play.setAttribute("aria-label", "Listen to the passage");
  const row = cwEl("div", "cw-row");
  const rate = cwEl("select", "cw-rate");
  rate.setAttribute("aria-label", "Speed");
  for (const r of CopyworkModel.RATES) { const o = cwEl("option", "", `${r}×`); o.value = String(r); rate.append(o); }
  rate.value = String(a.rate || 1);
  rate.addEventListener("change", () => copyworkOption({ rate: Number(rate.value) }, true));
  const pressed = (b, on) => { b.setAttribute("aria-pressed", String(!!on)); return b; };
  row.append(
    cwBtn("cw-btn", "▶ Passage", "Play the whole passage", () => { copyworkHeard = false; Copywork.playPassage(cw); }),
    cwBtn("cw-btn", "▶ Sentences", "Sentence by sentence: plays one, then waits", () => { copyworkHeard = false; Copywork.playSentence(cw, a.mode === "sentence" ? a.cursor || 0 : 0); }),
    (() => { const b = cwBtn("cw-btn", "Next ⌘↵", "Next sentence (⌘/Ctrl+Enter)", () => copyworkNext()); b.id = "cw-next"; return b; })(),
    cwBtn("cw-btn", "↻ Again", "Hear this sentence again (R, or ⌘/Ctrl+Shift+Enter while typing)", () => { copyworkHeard = false; Copywork.repeat(cw); }),
    (() => { const b = cwBtn("cw-btn", "❚❚", "Pause", () => Copywork.pause(cw.itemId)); b.id = "cw-pause"; b.hidden = !copyworkPlaying; return b; })(),
    rate,
    pressed(cwBtn("cw-toggle", "Loop", "Play it again and again", () => copyworkOption({ loop: !a.loop }, true)), a.loop),
    pressed(cwBtn("cw-toggle", "Blind", "Hide the text: write only from what you hear", () => copyworkOption({ blind: !a.blind })), a.blind),
  );
  const status = cwEl("p", "cw-status");
  status.id = "cw-status";
  play.append(row, status);

  // My copy.
  const copy = cwEl("section", "cw-copy");
  copy.append(cwEl("label", "cw-label", "My copy"));
  const writing = copyworkArea("writing", "Type the passage out by hand, as you read or hear it…", 8);
  copy.querySelector("label").htmlFor = writing.id;
  const warn = cwEl("p", "cw-warn", "Copywork works through your fingers: type it out instead of pasting. (Pasting your own words is fine.)");
  warn.id = "cw-warn";
  warn.hidden = true;
  const count = cwEl("p", "cw-count");
  count.id = "cw-count";
  copy.append(writing, warn, count);

  // The X-ray (Craft): Spot first, then the analysis.
  const craft = cwEl("details", "cw-craft");
  craft.id = "cw-craft";
  craft.open = !!a.craft || copyworkSpotting;
  craft.append(cwEl("summary", "", "X-ray · what makes it work"), (() => { const b = cwEl("div", "cw-craft-body"); b.id = "cw-craft-body"; return b; })());
  craft.addEventListener("toggle", () => copyworkCraftToggled(craft.open));

  // The Franklin method.
  const franklin = cwEl("section", "cw-franklin");
  franklin.append(cwEl("h3", "cw-h", "Franklin method"));
  const hints = cwEl("details", "cw-step");
  hints.id = "cw-hints";
  hints.append(cwEl("summary", "", "1 · Hints: a few words for each sentence"));
  const hintList = cwEl("ol", "cw-hint-list");
  sentences.forEach((s, k) => {
    const li = cwEl("li", "cw-hint");
    li.append(cwEl("span", "cw-sent", blind ? `Sentence ${k + 1}` : s.text));
    const input = cwEl("input", "cw-hint-input");
    input.type = "text";
    input.maxLength = 200;
    input.placeholder = "A short hint…";
    input.setAttribute("aria-label", `Hint for sentence ${k + 1}`);
    input.value = (copyworkCw.hints || [])[k] || "";
    input.dataset.k = String(k);
    input.id = `cw-hint-${k}`; // keeps the caret here when the entry is drawn again
    copyworkGuard(input);
    input.addEventListener("input", () => { const h = (copyworkCw.hints || []).slice(); while (h.length < sentences.length) h.push(""); h[k] = input.value; copyworkChange({ hints: h }); });
    li.append(input);
    hintList.append(li);
  });
  hints.append(hintList);
  if ((cw.hints || []).some(Boolean)) hints.open = true;

  const rebuild = cwEl("details", "cw-step");
  rebuild.id = "cw-rebuild";
  rebuild.append(cwEl("summary", "", "2 · Rebuild it from your hints"));
  rebuild.append(cwEl("p", "cw-help", "Later (a day or two is ideal), hide the original and write the passage again from your hints alone. Then reveal it and look at what the author did differently."));
  const hideBtn = cwBtn("cw-btn primary", blind ? "The original is hidden" : "Hide the original and start", "Blind mode, in the Reader too", () => copyworkOption({ blind: true }));
  hideBtn.id = "cw-rebuild-start";
  hideBtn.disabled = blind;
  rebuild.append(hideBtn);
  const shown = (cw.hints || []).map((h, k) => [h, k]).filter(([h]) => String(h || "").trim());
  if (shown.length) { const ol = cwEl("ol", "cw-hints-shown"); for (const [h, k] of shown) { const li = cwEl("li", "", h); li.value = k + 1; ol.append(li); } rebuild.append(ol); }
  else rebuild.append(cwEl("p", "cw-help faint", "Write hints in step 1 first."));
  rebuild.append(copyworkArea("rebuild", "Rebuild the passage from your hints…", 6));
  if (blind) rebuild.append(cwBtn("cw-reveal", "Reveal the original", "Show the text again", () => copyworkReveal()));
  if (String(cw.rebuild || "").trim()) rebuild.open = true;

  // 3 · Imitate: frame by frame (your sentence goes to the swipe file's "My lines"), then the whole shape.
  const imitate = cwEl("details", "cw-step");
  imitate.id = "cw-imitate";
  imitate.append(cwEl("summary", "", "3 · Imitate, frame by frame"));
  const topic = cwEl("input", "cw-topic");
  topic.type = "text";
  topic.maxLength = 120;
  topic.placeholder = "Your topic (e.g. “why I wake at 5am”)";
  topic.setAttribute("aria-label", "Topic to write about");
  topic.value = cw.topic || "";
  topic.addEventListener("input", () => copyworkChange({ topic: topic.value }));
  imitate.append(cwEl("p", "cw-help", "Keep the author's structure; change the subject. Pick a frame, write your sentence into it."), topic);
  const fill = cwEl("div", "cw-fill");
  fill.id = "cw-fill";
  imitate.append(fill);
  const whole = cwEl("div", "cw-whole");
  whole.append(cwEl("p", "cw-sub", "The whole passage, sentence by sentence"));
  const shape = cwEl("ol", "cw-skeleton");
  for (const s of CopyworkModel.skeleton(cw.text)) shape.append(cwEl("li", "", s.replace(/^\d+\.\s*/, "")));
  whole.append(shape, copyworkArea("imitate", "Write it about your topic, in the same shape…", 6));
  imitate.append(whole);
  if (String(cw.imitate || "").trim() || (cw.frameLines || []).length) imitate.open = true;
  franklin.append(hints, rebuild, imitate);

  copyworkView.replaceChildren(head, cwEl("div", "cw-scroll"));
  copyworkView.querySelector(".cw-scroll").append(source, play, copy, craft, franklin);
  copyworkRenderStatus();
  copyworkRenderCount();
  copyworkRenderCraft();
  copyworkRenderFill();
}

// A writing area (writing, rebuild, imitate) that saves as you type and turns away the pasted source.
function copyworkArea(field, placeholder, rows) {
  const area = cwEl("textarea", "cw-area");
  area.id = field === "writing" ? "cw-writing" : `cw-${field}-area`; // not the step's own id (the caret is kept by id on a redraw)
  area.rows = rows;
  area.maxLength = 20000;
  area.placeholder = placeholder;
  area.spellcheck = false; // copying exactly: no red lines on the author's spelling
  area.value = (copyworkCw && copyworkCw[field]) || "";
  area.setAttribute("aria-label", placeholder.replace(/…$/, ""));
  copyworkGuard(area);
  area.addEventListener("input", () => { copyworkChange({ [field]: area.value }); copyworkRenderCount(); });
  return area;
}
// Pasting (or dropping) the passage itself is stopped, with a word about why.
function copyworkGuard(field) {
  const stop = (event, text) => {
    // Your own words paste as usual (and stay out of the clipboard view's own paste handler).
    if (!copyworkCw || !CopyworkModel.pastedSource(text, copyworkCw.text)) { event.stopPropagation(); return; }
    event.preventDefault();
    const warn = $("#cw-warn");
    if (warn) { warn.hidden = false; clearTimeout(copyworkGuard.timer); copyworkGuard.timer = setTimeout(() => { warn.hidden = true; }, 6000); }
    toast("Type it out instead of pasting: that's the exercise");
  };
  field.addEventListener("paste", (event) => stop(event, event.clipboardData ? event.clipboardData.getData("text/plain") : ""));
  field.addEventListener("drop", (event) => stop(event, event.dataTransfer ? event.dataTransfer.getData("text/plain") : ""));
}

// ── Marked text ──
// text[from, to) with marks: [{ start, end, cls, title, name, act }] (the shortest mark that covers a
// character wins; a name shows as small text after the mark, drawn by CSS so it's never copied).
function copyworkMarked(text, from, to, marks) {
  const out = document.createDocumentFragment();
  const cover = (at) => marks.filter((x) => x.start <= at && at < x.end).sort((x, y) => (x.end - x.start) - (y.end - y.start))[0] || null;
  let pos = from;
  while (pos < to) {
    const here = cover(pos);
    let stop = pos + 1;
    while (stop < to && cover(stop) === here) stop++;
    const chunk = text.slice(pos, stop);
    if (!here) out.append(chunk);
    else {
      const span = cwEl("span", here.cls, chunk);
      if (here.title) span.title = here.title;
      if (here.name && stop === Math.min(here.end, to)) { span.dataset.name = here.name; span.classList.add("named"); }
      if (here.n !== undefined) span.dataset.n = String(here.n);
      if (here.act) {
        span.tabIndex = 0;
        span.addEventListener("click", here.act);
        span.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) here.act(); });
      }
      out.append(span);
    }
    pos = stop;
  }
  return out;
}
// The analysis marks to draw: the X-ray's, on its chosen layer (with names), once revealed.
function copyworkXrayMarks(withNames) {
  const r = copyworkCraftResult;
  if (!r || !(copyworkActiveState && copyworkActiveState.craft) || copyworkSpotting) return [];
  return r.items.map((it, n) => ({ it, n, d: copyworkItemDevice(it) })).filter(({ d }) => !copyworkLayer || d.layer === copyworkLayer)
    .map(({ it, n, d }) => ({ start: it.start, end: it.end, n, cls: `cw-a l-${d.layer}`, title: `${d.label}: ${it.note}`, name: withNames && copyworkLayer ? d.label : "", act: () => copyworkShowAnnotation(it) }));
}
// Your own marks in Spot.
function copyworkSpotMarks() {
  const spot = (copyworkCw && copyworkCw.spot) || {};
  const marks = (spot.marks || []).map((m) => { const d = copyworkDeviceOf(m.device); return { start: m.start, end: m.end, cls: "cw-mine", name: d ? d.label : m.device, title: `You named it: ${d ? d.label : m.device}` }; });
  if (copyworkSpotSel) marks.push({ start: copyworkSpotSel[0], end: copyworkSpotSel[1], cls: "cw-picking" });
  return marks;
}

// The passage: the X-ray's marks when it's on, your own while you Spot.
function copyworkPassageText(box) {
  const cw = copyworkCw;
  const marks = copyworkSpotting ? copyworkSpotMarks() : copyworkXrayMarks(true);
  box.replaceChildren();
  box.classList.toggle("spotting", copyworkSpotting);
  const text = String(cw.text || "");
  let off = 0;
  for (const lineText of text.split("\n")) {
    const p = cwEl("p", "cw-line");
    p.dataset.off = String(off);
    p.append(copyworkMarked(text, off, off + lineText.length, marks));
    box.append(p);
    off += lineText.length + 1;
  }
}
function copyworkShowAnnotation(a) {
  const box = $("#cw-annot");
  if (!box) return;
  const d = copyworkItemDevice(a);
  box.replaceChildren(cwEl("span", `cw-type l-${d.layer}`, d.label), cwEl("p", "cw-note", a.note), cwBtn("cw-btn", "Save to swipe file", "", (e) => copyworkSaveSwipe(a, e.currentTarget)));
  box.hidden = false;
}
// A swipe-file write from the panel: its button off while it's saving, and /frame and Today's frame
// brought up to date at once after it (this page never hears its own clipChanged).
async function copyworkSwipeWrite(button, write) {
  if (button) { if (button.disabled) return null; button.disabled = true; }
  try { return await write(); }
  finally { if (button) button.disabled = false; copyworkRefreshJournal(); }
}
async function copyworkSaveSwipe(a, button) {
  try {
    const r = await copyworkSwipeWrite(button, () => Copywork.addToSwipe({ ...Copywork.swipeEntryFor(copyworkCw, a), ...(a.device ? { device: a.device } : {}) }));
    if (r) toast(r.added ? "Saved to the swipe file" : "Already in the swipe file");
  } catch { toast("Couldn't save to the swipe file"); }
}
// A frame of the passage, as a swipe entry: its own stretch of text (start–end: part of a sentence, or a
// run of two or three), its frame and device.
function copyworkFrameEntry(f) {
  const cw = copyworkCw;
  const spans = CopyworkModel.sentenceSpans(cw.text);
  const [first, last] = CopyworkModel.frameRun(f);
  const s = Number.isFinite(f.start) && Number.isFinite(f.end) && f.end > f.start ? [f.start, f.end] : [(spans[first] || [0])[0], (spans[last] || spans[first] || [0, 0])[1]];
  const d = f.device ? copyworkDeviceOf(f.device) : null;
  const base = Copywork.swipeEntryFor(cw, { type: d ? d.type : "phrase", start: s[0], quote: String(cw.text).slice(s[0], s[1]).trim(), note: d && d.hint ? d.hint[0].toUpperCase() + d.hint.slice(1) + "." : "A sentence frame to reuse." });
  return { ...base, ...(f.device ? { device: f.device } : {}), frame: f.frame };
}
async function copyworkSaveFrame(f, button) {
  try {
    const r = await copyworkSwipeWrite(button, () => Copywork.addToSwipe(copyworkFrameEntry(f)));
    if (r) toast(r.added ? "Frame saved to the swipe file" : r.updated ? "Frame added to its swipe entry" : "Already in the swipe file");
  } catch { toast("Couldn't save to the swipe file"); }
}

// "Sentence 2 of 7 · ⌘↵ next" and the pause button.
function copyworkRenderStatus() {
  const el = $("#cw-status");
  if (!el || !copyworkCw) return;
  const a = copyworkActiveState || {};
  const n = CopyworkModel.sentences(copyworkCw).length;
  const k = Math.min(a.cursor || 0, Math.max(0, n - 1));
  el.textContent = a.mode === "sentence"
    ? `Sentence ${k + 1} of ${n}${copyworkPlaying ? " · playing" : copyworkHeard ? (k + 1 < n ? " · ⌘↵ for the next, R to hear it again" : " · that was the last one") : ""}`
    : copyworkPlaying ? "Playing the passage" : copyworkHeard ? "Heard. Play it again, or go sentence by sentence." : `${n} ${n === 1 ? "sentence" : "sentences"} · ${CopyworkModel.countWords(copyworkCw.text)} words`;
  const pause = $("#cw-pause");
  if (pause) pause.hidden = !copyworkPlaying;
  const next = $("#cw-next");
  if (next) next.disabled = a.mode === "sentence" && k + 1 >= n;
}
function copyworkRenderCount() {
  const el = $("#cw-count");
  if (!el || !copyworkCw) return;
  const mine = CopyworkModel.countWords(copyworkCw.writing), theirs = CopyworkModel.countWords(copyworkCw.text);
  el.textContent = `${mine} of ${theirs} words · ${CopyworkModel.timeLabel(copyworkCw.timeMs)} writing`;
}

// ── The X-ray in the entry ──
// Opening it: Spot first when you've never spotted or skipped this passage (and the X-ray isn't on
// already); closing it turns it off in the Reader too.
function copyworkCraftToggled(open) {
  const a = copyworkActiveState || {};
  const spot = (copyworkCw && copyworkCw.spot) || null;
  if (open && !a.craft && !copyworkSpotting && !spot) { copyworkSpotting = true; copyworkRenderCraft(); copyworkRedrawPassage(); return; }
  if (!open && copyworkSpotting) { copyworkSpotting = false; copyworkSpotSel = null; copyworkRedrawPassage(); return; }
  if (copyworkSpotting) return;
  if (open !== !!a.craft) Copywork.patchActive({ craft: open });
  if (open) copyworkLoadCraft(true);
}
function copyworkRedrawPassage() { const p = $("#cw-passage"); if (p && !p.classList.contains("blind")) copyworkPassageText(p); }

async function copyworkLoadCraft(run) {
  const cw = copyworkCw, id = copyworkNoteId;
  if (!cw) return;
  const body = $("#cw-craft-body");
  if (run && body && !copyworkCraftResult && !copyworkSpotting) body.replaceChildren(cwEl("p", "cw-help", "Looking at the passage…"));
  const r = await Copywork.craft(cw, { run }).catch(() => null);
  if (copyworkNoteId !== id || !copyworkCw) return;
  if (!r && copyworkCraftResult) return;
  copyworkCraftResult = r;
  copyworkRenderCraft();
  copyworkRenderFill();
  copyworkRedrawPassage();
}
// Local numbers when an analysis has none: words per sentence.
const copyworkRhythm = (r, text) => (r && Array.isArray(r.rhythm) && r.rhythm.length ? r.rhythm : CopyworkModel.sentenceSpans(text).map(([a, b]) => CopyworkModel.countWords(text.slice(a, b))));
const copyworkFramesOf = (r) => (r && Array.isArray(r.frames) ? r.frames.filter((f) => f && typeof f.frame === "string" && CopyworkModel.frameSlots(f.frame).length) : []);
// A frame drawn with its slots set apart from the fixed words.
function copyworkFrameView(frame, cls = "cw-frame") {
  const p = cwEl("p", cls);
  for (const part of CopyworkModel.frameParts(frame)) p.append(part.slot ? cwEl("span", "cw-slot", part.text) : part.text);
  p.setAttribute("aria-label", `Frame: ${frame}`);
  return p;
}

function copyworkRenderCraft() {
  const body = $("#cw-craft-body");
  if (!body) return;
  if ((copyworkActiveState || {}).blind) { body.replaceChildren(cwEl("p", "cw-help", "Hidden while you write blind. Reveal the passage to see its X-ray.")); return; }
  if (copyworkSpotting) { copyworkRenderSpot(body); return; }
  const r = copyworkCraftResult;
  if (!r || !(copyworkActiveState && copyworkActiveState.craft)) { body.replaceChildren(cwEl("p", "cw-help", "Open to see what makes this passage work.")); return; }
  const name = CraftModel.modelLabel;
  const sourceLine = r.source === "model"
    ? `${name(r.model)} via OpenRouter · ${r.cost !== null && r.cost !== undefined ? `cost ${CraftModel.costLabel(r.cost)}` : `about ${CraftModel.costLabel(r.estimate)}`}${r.cached ? " · saved" : ""}`
    : r.nokey ? "Local rules. Add an OpenRouter key in Listen › Audio downloads for a closer reading (about $0.002 a passage). Names such as metaphor need the model."
      : r.error ? `${r.error} Showing the local rules.` : `Local rules · asking ${name(r.model)} would cost about ${CraftModel.costLabel(r.estimate)}`;
  const src = cwEl("p", "cw-craft-source", sourceLine);
  src.id = "cw-craft-source";
  const text = String(copyworkCw.text || "");
  const spans = CopyworkModel.sentenceSpans(text);
  const items = r.items.map((it) => ({ it, d: copyworkItemDevice(it) }));

  // Layers, one at a time (or every layer, without names).
  const tabs = cwEl("div", "cw-layers");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Layer");
  const tab = (key, label) => {
    const n = items.filter(({ d }) => !key || d.layer === key).length;
    const b = cwBtn(`cw-layer${copyworkLayer === key ? " on" : ""}${key ? ` l-${key}` : ""}`, label, n ? "" : "Nothing on this layer", () => { copyworkLayer = key; copyworkRenderCraft(); copyworkRedrawPassage(); });
    b.setAttribute("aria-pressed", String(copyworkLayer === key));
    if (!n && key) b.classList.add("empty");
    return b;
  };
  tabs.append(tab("", "All"), ...copyworkLayers().map((l) => tab(l.key, l.label)));

  // The rhythm strip (a bar per sentence; tap one to see it) and the arc beneath.
  const rhythm = copyworkRhythm(r, text);
  const max = Math.max(1, ...rhythm);
  copyworkSentence = Math.min(copyworkSentence, Math.max(0, spans.length - 1));
  const strip = cwEl("div", "cw-rhythm");
  strip.setAttribute("aria-label", "Sentence lengths");
  rhythm.forEach((n, k) => {
    const b = cwBtn(`cw-bar${k === copyworkSentence ? " on" : ""}`, "", `Sentence ${k + 1}: ${n} ${n === 1 ? "word" : "words"}`, () => { copyworkSentence = k; copyworkRenderCraft(); });
    b.style.setProperty("--h", String(Math.max(0.12, n / max)));
    b.setAttribute("aria-pressed", String(k === copyworkSentence));
    strip.append(b);
  });
  const arcBox = cwEl("div", "cw-arc");
  const arc = Array.isArray(r.arc) ? r.arc.filter((p) => p && Number.isFinite(p.start) && Number.isFinite(p.end)) : [];
  if (arc.length && spans.length) {
    // Each part over the sentences it starts, so it lines up with the bars.
    const sentenceAt = (pos) => { const k = spans.findIndex(([, b]) => pos < b); return k < 0 ? spans.length - 1 : k; };
    let lastK = -1;
    for (const part of arc) {
      const k0 = Math.max(lastK + 1, Number.isInteger(part.from) ? part.from : sentenceAt(part.start));
      const k1 = Math.min(spans.length - 1, Math.max(k0, Number.isInteger(part.to) ? part.to : sentenceAt(Math.max(part.start, part.end - 1))));
      if (k0 >= spans.length) break;
      const seg = cwEl("span", `cw-arc-part r-${String(part.role || "").replace(/[^a-z]/g, "")}`);
      seg.style.flexGrow = String(k1 - k0 + 1);
      seg.append(cwEl("b", "", part.role || ""), ...(part.label ? [cwEl("small", "", part.label)] : []));
      seg.title = [part.role, part.label].filter(Boolean).join(": ");
      arcBox.append(seg);
      lastK = k1;
    }
  }
  const strips = cwEl("div", "cw-strips");
  strips.append(strip, ...(arcBox.childNodes.length ? [arcBox] : []));

  // One sentence at a time: its marks (named), its frame, what each mark does.
  const card = cwEl("div", "cw-xcard");
  card.id = "cw-xcard";
  const k = copyworkSentence, sp = spans[k];
  if (sp) {
    const nav = cwEl("div", "cw-xnav");
    const prev = cwIconBtn("cw-icon", "chevronLeft", "", "Previous sentence", () => { copyworkSentence = Math.max(0, k - 1); copyworkRenderCraft(); });
    const next = cwIconBtn("cw-icon", "chevronRight", "", "Next sentence", () => { copyworkSentence = Math.min(spans.length - 1, k + 1); copyworkRenderCraft(); });
    prev.disabled = k === 0; next.disabled = k + 1 >= spans.length;
    const part = arc.find((p) => (Number.isInteger(p.from) ? p.from <= k && k <= p.to : p.start <= sp[0] && sp[0] < p.end));
    nav.append(prev, cwEl("span", "cw-xpos", `Sentence ${k + 1} of ${spans.length}${part && part.role ? ` · ${part.role}` : ""}`), next);
    const inSentence = items.filter(({ it }) => it.start < sp[1] && sp[0] < it.end);
    const shownHere = inSentence.filter(({ d }) => !copyworkLayer || d.layer === copyworkLayer);
    const sentence = cwEl("p", "cw-xsent");
    sentence.append(copyworkMarked(text, sp[0], sp[1], shownHere.map(({ it, d }) => ({ start: it.start, end: it.end, cls: `cw-a l-${d.layer}`, name: d.label, title: it.note, act: () => copyworkShowAnnotation(it) }))));
    card.append(nav, sentence);
    // Moving to another sentence cross-fades the card (not on the first draw, not on other redraws).
    const cardKey = `${text.length}|${spans.length}|${k}`;
    const turned = copyworkCardKey && copyworkCardKey !== cardKey && copyworkCardKey.startsWith(`${text.length}|${spans.length}|`);
    copyworkCardKey = cardKey;
    if (turned) sentence.classList.add("changed");
    // The frames drawn beneath this sentence: those whose run ends here (a long sentence may have
    // several; a frame over two or three sentences shows the earlier ones above it).
    const here = CopyworkModel.framesEndingAt(copyworkFramesOf(r), k);
    for (const f of here) {
      const fr = cwEl("div", "cw-xframe" + (turned ? " changed" : ""));
      const d = f.device ? copyworkDeviceOf(f.device) : null;
      const [first] = CopyworkModel.frameRun(f);
      const label = `Frame${first < k ? ` · ${CopyworkModel.frameRunLabel(f).toLowerCase()}` : ""}${d ? ` · ${d.label}` : ""}${f.source === "local" ? " · a rough guess (local rules)" : ""}`;
      fr.append(cwEl("span", "cw-sub", label));
      if (first < k && spans[first]) fr.append(cwEl("p", "cw-xprev", text.slice(spans[first][0], sp[0]).trim()));
      fr.append(copyworkFrameView(f.frame), cwIconBtn("cw-plain", "bookmark", "Save frame", "Save this frame to the swipe file", (e) => copyworkSaveFrame(f, e.currentTarget)));
      card.append(fr);
    }
    if (!here.length) card.append(cwEl("p", "cw-help", r.version === 1 ? "Frames come with a fresh X-ray of this passage." : "No frame worth reusing in this sentence."));
    if (shownHere.length) {
      const ul = cwEl("ul", "cw-xmarks");
      for (const { it, d } of shownHere) {
        const li = cwEl("li", `l-${d.layer}`);
        li.append(cwEl("span", `cw-type l-${d.layer}`, d.label), cwEl("span", "cw-note", it.note));
        ul.append(li);
      }
      card.append(ul);
    } else if (inSentence.length) card.append(cwEl("p", "cw-help", "Nothing on this layer here."));
  }

  // Every mark, in a list to save from.
  const all = cwEl("details", "cw-fold");
  all.append(cwEl("summary", "", "Every mark in the passage"));
  const list = cwEl("ol", "cw-craft-list");
  items.forEach(({ it: a, d }) => {
    const li = cwEl("li", `cw-craft-item l-${d.layer}`);
    const t = cwEl("div", "cw-craft-text");
    t.append(cwEl("span", `cw-type l-${d.layer}`, d.label), cwEl("span", "cw-quote", a.quote.replace(/\s+/g, " ")), cwEl("span", "cw-note", a.note));
    li.append(t, cwBtn("cw-save", "Save", "Save to the swipe file", (e) => copyworkSaveSwipe(a, e.currentTarget)));
    list.append(li);
  });
  all.append(list);

  // What you spotted, beside what the X-ray found (no score: just both).
  const compare = copyworkCompare(items);

  // Settings: which model (OpenRouter's list, fetched when you open this).
  const settings = cwEl("details", "cw-settings");
  settings.append(cwEl("summary", "", "Copywork settings"));
  const pick = cwEl("select", "cw-model");
  pick.id = "cw-model";
  pick.setAttribute("aria-label", "Model for the X-ray");
  const fillModels = async (refresh) => {
    const [models, s] = await Promise.all([Copywork.models(refresh), Copywork.settings()]);
    const chosen = CraftModel.pick(models, s.model);
    pick.replaceChildren(...(models.length ? models : [{ id: chosen, name: chosen, price: CraftModel.FALLBACK_PRICE }]).slice(0, 60).map((m) => {
      const o = cwEl("option", "", `${m.name}${m.price && (m.price.prompt || m.price.completion) ? ` · $${(m.price.prompt * 1e6).toFixed(2)}/$${(m.price.completion * 1e6).toFixed(2)} per M` : ""}`);
      o.value = m.id;
      return o;
    }));
    pick.value = chosen;
  };
  settings.addEventListener("toggle", () => { if (settings.open && !pick.options.length) fillModels(false); });
  pick.addEventListener("change", async () => { await Copywork.setModel(pick.value); copyworkCraftResult = null; copyworkLoadCraft(true); });
  settings.append(cwEl("label", "cw-help", "Model for the X-ray (one request per passage, saved afterwards)"), pick,
    cwBtn("cw-btn", "Refresh the list", "Get OpenRouter's model list again", () => fillModels(true)));
  body.replaceChildren(src, tabs, strips, card, ...(compare ? [compare] : []), all, settings);
}

// ── Spot: name what you see before the X-ray ──
function copyworkRenderSpot(body) {
  const spot = (copyworkCw && copyworkCw.spot) || { marks: [] };
  const text = String(copyworkCw.text || "");
  const intro = cwEl("p", "cw-help", "Before the X-ray: select words in the passage and name what you see, as many as you like. Then reveal what's there.");
  // The passage again, right here, so you can select and name without scrolling away.
  const own = cwEl("div", "cw-spot-text");
  own.id = "cw-spot-text";
  const marks = copyworkSpotMarks();
  let off = 0;
  for (const lineText of text.split("\n")) {
    const p = cwEl("p", "cw-line");
    p.dataset.off = String(off);
    p.append(copyworkMarked(text, off, off + lineText.length, marks));
    own.append(p);
    off += lineText.length + 1;
  }
  const pickBox = cwEl("div", "cw-spot-pick");
  pickBox.id = "cw-spot-pick";
  if (copyworkSpotSel) {
    pickBox.append(cwEl("p", "cw-spot-sel", `“${text.slice(copyworkSpotSel[0], copyworkSpotSel[1]).replace(/\s+/g, " ")}”`), copyworkDevicePicker((d) => copyworkSpotAdd(d)));
  } else pickBox.append(cwEl("p", "cw-help faint", "Select a few words in the passage above."));
  const mine = cwEl("ul", "cw-spot-marks");
  mine.id = "cw-spot-marks";
  for (const [i, m] of (spot.marks || []).entries()) {
    const d = copyworkDeviceOf(m.device);
    const li = cwEl("li");
    li.append(cwEl("span", `cw-type l-${d ? d.layer : "figures"}`, d ? d.label : m.device), cwEl("span", "cw-quote", text.slice(m.start, m.end).replace(/\s+/g, " ")),
      cwIconBtn("cw-icon", "close", "", "Remove this mark", () => { const marks = spot.marks.filter((_, j) => j !== i); copyworkChange({ spot: { ...spot, marks } }); copyworkRenderCraft(); copyworkRedrawPassage(); }));
    mine.append(li);
  }
  const actions = cwEl("div", "cw-row");
  const reveal = cwBtn("cw-btn primary", "Reveal the X-ray", "Show what the X-ray finds, beside your marks", () => copyworkSpotDone(false));
  reveal.id = "cw-spot-reveal";
  actions.append(reveal, cwBtn("cw-plain", "Skip", "Go straight to the X-ray", () => copyworkSpotDone(true)));
  body.replaceChildren(intro, own, pickBox, ...(mine.childNodes.length ? [mine] : []), actions);
}
// The device list: grouped by layer, narrowed as you type, ↑↓ and Enter from the keyboard.
function copyworkDevicePicker(onPick) {
  const box = cwEl("div", "cw-picker");
  const input = cwEl("input", "cw-picker-input");
  input.type = "search";
  input.placeholder = "What is it? Type to search";
  input.setAttribute("aria-label", "Name the device");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  const list = cwEl("div", "cw-picker-list");
  list.id = "cw-picker-list";
  list.setAttribute("role", "listbox");
  input.setAttribute("aria-controls", list.id);
  let shown = [], index = 0;
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    shown = copyworkDevices().filter((d) => !q || d.label.toLowerCase().includes(q) || d.key.toLowerCase().includes(q) || d.hint.toLowerCase().includes(q));
    index = Math.min(index, Math.max(0, shown.length - 1));
    list.replaceChildren();
    for (const l of copyworkLayers()) {
      const group = shown.filter((d) => d.layer === l.key);
      if (!group.length) continue;
      list.append(cwEl("p", `cw-picker-layer l-${l.key}`, l.label));
      for (const d of group) {
        const o = cwBtn("cw-picker-item", "", d.hint, () => onPick(d));
        o.id = `cw-pick-${d.key}`;
        o.setAttribute("role", "option");
        o.setAttribute("aria-selected", String(shown[index] === d));
        o.append(cwEl("span", "", d.label), cwEl("small", "", d.hint));
        o.addEventListener("mousedown", (e) => e.preventDefault());
        list.append(o);
      }
    }
    if (!shown.length) list.append(cwEl("p", "cw-help", "No device by that name."));
    const sel = shown[index];
    if (sel) { input.setAttribute("aria-activedescendant", `cw-pick-${sel.key}`); list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }
  };
  // ↑↓ walk the list in its drawn order (layer by layer).
  const ordered = () => copyworkLayers().flatMap((l) => shown.filter((d) => d.layer === l.key));
  input.addEventListener("input", () => { index = 0; draw(); });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const order = ordered();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const at = Math.max(0, order.indexOf(shown[index]));
      shown = order; index = (at + (e.key === "ArrowDown" ? 1 : -1) + order.length) % Math.max(1, order.length);
      draw();
    } else if (e.key === "Enter") { e.preventDefault(); const d = order.length ? (order.includes(shown[index]) ? shown[index] : order[0]) : null; if (d) onPick(d); }
    else if (e.key === "Escape") { e.preventDefault(); copyworkSpotSel = null; copyworkRenderCraft(); copyworkRedrawPassage(); }
  });
  box.append(input, list);
  draw();
  setTimeout(() => input.focus(), 0);
  return box;
}
function copyworkSpotAdd(d) {
  if (!copyworkSpotSel || !copyworkCw) return;
  const spot = copyworkCw.spot || { marks: [] };
  const [start, end] = copyworkSpotSel;
  const marks = [...(spot.marks || []).filter((m) => !(m.start === start && m.end === end && m.device === d.key)), { start, end, device: d.key }].sort((x, y) => x.start - y.start);
  copyworkSpotSel = null;
  copyworkChange({ spot: { ...spot, marks } });
  getSelection()?.removeAllRanges();
  copyworkRenderCraft();
  copyworkRedrawPassage();
}
function copyworkSpotDone(skipped) {
  if (!copyworkCw) return;
  const spot = copyworkCw.spot || { marks: [] };
  copyworkSpotting = false; copyworkSpotSel = null;
  copyworkChange({ spot: { ...spot, marks: spot.marks || [], revealed: !skipped, skipped: !!skipped, at: Date.now() } });
  Copywork.patchActive({ craft: true }).then((a) => { if (a) copyworkActiveState = a; });
  copyworkActiveState = { ...(copyworkActiveState || {}), craft: true };
  copyworkRenderCraft();
  copyworkLoadCraft(true);
}
// The words selected in the passage while spotting → copyworkSpotSel (whole words).
document.addEventListener("selectionchange", () => {
  if (!copyworkSpotting || copyworkMode !== "entry" || !copyworkCw) return;
  const sel = getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  const host = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest("#cw-spot-text, #cw-passage");
  const box = host(range.startContainer);
  if (!box || host(range.endContainer) !== box) return;
  const at = (node, offset) => {
    const line = (node.nodeType === 1 ? node : node.parentElement).closest(".cw-line");
    if (!line) return null;
    const r = document.createRange();
    r.setStart(line, 0);
    r.setEnd(node, offset);
    return Number(line.dataset.off) + r.toString().length;
  };
  const a = at(range.startContainer, range.startOffset), b = at(range.endContainer, range.endOffset);
  if (a === null || b === null) return;
  const snapped = CopyworkModel.snapWords(copyworkCw.text, a, b);
  clearTimeout(copyworkSpotSel_timer);
  copyworkSpotSel_timer = setTimeout(() => {
    if (!snapped || (copyworkSpotSel && copyworkSpotSel[0] === snapped[0] && copyworkSpotSel[1] === snapped[1])) return;
    copyworkSpotSel = snapped;
    copyworkRenderCraft();
  }, 250);
});
let copyworkSpotSel_timer = null;
// After Reveal: your marks (with what the X-ray named there too), then what else was there.
function copyworkCompare(items) {
  const spot = (copyworkCw && copyworkCw.spot) || null;
  if (!spot || !spot.revealed || !(spot.marks || []).length) return null;
  const text = String(copyworkCw.text || "");
  const box = cwEl("section", "cw-compare");
  box.id = "cw-compare";
  const overlaps = (m, it) => it.start < m.end && m.start < it.end;
  const mine = cwEl("ul", "cw-spot-marks");
  for (const m of spot.marks) {
    const d = copyworkDeviceOf(m.device);
    const there = [...new Set(items.filter(({ it }) => overlaps(m, it)).map(({ d: x }) => x.label))];
    const li = cwEl("li");
    li.append(cwEl("span", `cw-type l-${d ? d.layer : "figures"}`, d ? d.label : m.device), cwEl("span", "cw-quote", text.slice(m.start, m.end).replace(/\s+/g, " ")),
      ...(there.length ? [cwEl("span", "cw-note", `The X-ray marks here: ${there.join(", ")}`)] : []));
    mine.append(li);
  }
  const rest = items.filter(({ it }) => !spot.marks.some((m) => overlaps(m, it)));
  const others = cwEl("ul", "cw-spot-marks");
  for (const { it, d } of rest) {
    const li = cwEl("li");
    li.append(cwEl("span", `cw-type l-${d.layer}`, d.label), cwEl("span", "cw-quote", it.quote.replace(/\s+/g, " ")));
    others.append(li);
  }
  box.append(cwEl("p", "cw-sub", "What you noticed"), mine, ...(rest.length ? [cwEl("p", "cw-sub", "What else was there"), others] : []));
  return box;
}

// ── 3 · Imitate, frame by frame ──
function copyworkRenderFill() {
  const box = $("#cw-fill");
  if (!box || !copyworkCw) return;
  if ((copyworkActiveState || {}).blind) { box.replaceChildren(); return; }
  const frames = copyworkFramesOf(copyworkCraftResult);
  if (!frames.length) { box.replaceChildren(cwEl("p", "cw-help faint", copyworkCraftResult ? "No frames in this passage yet: write the whole shape below." : "Looking for the passage's frames…")); return; }
  const list = cwEl("ol", "cw-fill-list");
  for (const f of frames) {
    const li = cwEl("li", "cw-fill-item");
    li.dataset.k = String(f.sentence);
    const run = CopyworkModel.frameRunLabel(f);
    const d = f.device ? copyworkDeviceOf(f.device) : null;
    li.append(cwEl("span", "cw-sub", `${run}${d ? ` · ${d.label}` : ""}`), copyworkFrameView(f.frame));
    const done = (copyworkCw.frameLines || []).filter((l) => l.k === f.sentence && l.frame === f.frame);
    if (done.length) { const ul = cwEl("ul", "cw-lines"); for (const l of done) ul.append(cwEl("li", "", l.text)); li.append(ul); }
    const write = cwIconBtn("cw-plain", "edit", done.length ? "Write another" : "Write yours", "Write a sentence with this frame", () => {
      write.hidden = true;
      li.append(copyworkLineBox(f.frame, async (line) => {
        const lines = [...(copyworkCw.frameLines || []), { k: f.sentence, frame: f.frame, text: line, at: Date.now() }];
        copyworkChange({ frameLines: lines });
        await copyworkFlush();
        try { await copyworkSwipeWrite(null, () => Copywork.addSwipeLine(copyworkFrameEntry(f), line)); copyworkMarkUsed(f.frame); toast("Saved under the frame's My lines"); }
        catch { toast("Saved here; couldn't add it to the swipe file"); }
        copyworkRenderFill();
      }, () => { write.hidden = false; }, copyworkCw.topic));
    });
    li.append(write);
    list.append(li);
  }
  box.replaceChildren(list);
}

// A small box to write one sentence with a frame: it starts as the frame with its first slot
// selected; Tab goes to the next slot while any remain; typing replaces it. ⌘/Ctrl+Enter saves.
function copyworkLineBox(frame, onSave, onCancel, topic = "") {
  const box = cwEl("div", "cw-linebox");
  if (topic) box.append(cwEl("p", "cw-help", `About: ${topic}`));
  const area = cwEl("textarea", "cw-area cw-line-input");
  area.rows = 2;
  area.maxLength = 600;
  area.value = frame;
  area.spellcheck = true;
  area.setAttribute("aria-label", `Your sentence, with the frame ${frame}`);
  const region = { start: 0, tail: 0 };
  const selectSlot = (back = false) => {
    const s = WritingModel.nextSlot(area.value, region, back ? area.selectionStart : area.selectionEnd, back);
    if (!s) return false;
    area.setSelectionRange(s[0], s[1]);
    return true;
  };
  area.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) { if (selectSlot(e.shiftKey)) e.preventDefault(); return; }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); save.click(); }
    if (e.key === "Escape") { e.preventDefault(); cancel.click(); }
  });
  const actions = cwEl("div", "cw-row");
  const save = cwBtn("cw-btn primary", "Save line", "Save it under the frame's My lines (⌘/Ctrl+Enter)", async () => {
    const line = area.value.replace(/\s+/g, " ").trim();
    if (!line || line === frame.trim()) { toast("Write your own words into the frame first"); return; }
    if (WritingModel.slotRanges(line).length) { toast("Fill the [slots] first (Tab goes to the next one)"); return; }
    save.disabled = true;
    await onSave(line);
    box.remove();
  });
  const cancel = cwBtn("cw-plain", "Cancel", "", () => { box.remove(); if (onCancel) onCancel(); });
  actions.append(save, cancel);
  box.append(area, actions, cwEl("p", "cw-help faint", "Tab: next slot · ⌘/Ctrl+Enter: save"));
  setTimeout(() => { area.focus(); selectSlot(); }, 0);
  return box;
}
// When a frame was last used (written with, or offered on Today).
async function copyworkMarkUsed(frame) {
  const d = (await chrome.storage.local.get(COPYWORK_DAY_KEY).catch(() => ({})))[COPYWORK_DAY_KEY] || {};
  await chrome.storage.local.set({ [COPYWORK_DAY_KEY]: { ...d, used: { ...(d.used || {}), [CopyworkModel.frameKey(frame)]: Date.now() } } }).catch(() => {});
}

// ── Changes, saving, playing ──
function copyworkChange(patch) {
  if (!copyworkCw) return;
  const now = Date.now();
  copyworkCw = { ...copyworkCw, ...patch, timeMs: CopyworkModel.addTime(copyworkCw.timeMs, copyworkLastInput, now), days: CopyworkModel.markDay(copyworkCw.days, now) };
  copyworkLastInput = now;
  const saved = $("#cw-saved");
  if (saved) saved.textContent = "Saving…";
  clearTimeout(copyworkSaveTimer);
  copyworkSaveTimer = setTimeout(copyworkFlush, 600);
}
async function copyworkFlush() {
  clearTimeout(copyworkSaveTimer);
  copyworkSaveTimer = null;
  if (!copyworkNoteId || !copyworkCw) return;
  const id = copyworkNoteId, cw = copyworkCw;
  const mine = Object.fromEntries(COPYWORK_EDITED.filter((k) => cw[k] !== undefined).map((k) => [k, cw[k]]));
  try {
    const out = await Copywork.patch(id, mine);
    // Keep where the Reader found the passage (it may have moved in a new copy of the text).
    if (out && out.copywork && copyworkNoteId === id) copyworkCw = { ...copyworkCw, ...Object.fromEntries(["index", "start", "endIndex", "end"].map((k) => [k, out.copywork[k]])) };
    const saved = $("#cw-saved"); if (saved && copyworkNoteId === id) saved.textContent = copyworkSaveTimer ? "Saving…" : "Saved";
  }
  catch { const saved = $("#cw-saved"); if (saved) saved.textContent = "Not saved"; toast("Couldn't save the Copywork entry"); }
}
async function copyworkOption(patch, replay = false) {
  const a = await Copywork.patchActive(patch);
  if (a) copyworkActiveState = a;
  if (replay && copyworkPlaying && copyworkCw) { if (copyworkActiveState.mode === "sentence") await Copywork.repeat(copyworkCw); else await Copywork.playPassage(copyworkCw); }
}
async function copyworkNext() {
  if (!copyworkCw) return;
  copyworkHeard = false;
  if (!(await Copywork.next(copyworkCw))) toast("That was the last sentence");
}
async function copyworkReveal() {
  if (!copyworkCw) return;
  copyworkCw = { ...copyworkCw, revealed: true };
  Copywork.patch(copyworkNoteId, { revealed: true }).catch(() => {});
  await copyworkOption({ blind: false });
}
// ⌘/Ctrl+Enter: the next sentence (typing or not). ⌘/Ctrl+Shift+Enter, or R when not typing: again.
copyworkView.addEventListener("keydown", (event) => {
  if (copyworkMode !== "entry" || !copyworkCw || event.isComposing || event.keyCode === 229) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault(); event.stopPropagation();
    if (event.shiftKey) { copyworkHeard = false; Copywork.repeat(copyworkCw); } else copyworkNext();
    return;
  }
  if (!typing && (event.key === "r" || event.key === "R") && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); copyworkHeard = false; Copywork.repeat(copyworkCw); }
});

// ── The swipe file: a frame library ──
async function openCopyworkSwipe(note) {
  if (copyworkNoteId) await copyworkFlush();
  copyworkNoteId = null; copyworkCw = null;
  showCopyworkView("swipe");
  renderCopyworkSwipe(note);
}
function renderCopyworkSwipe(note) {
  const entries = CopyworkModel.parseSwipe(note.text).map((e) => ({ ...e, d: copyworkEntryDevice(e) }));
  const f = copyworkSwipeFilter;
  const head = cwEl("header", "cw-header");
  head.append(cwBtn("cw-back", "←", "Back to Notes", () => closeCopyworkView()),
    (() => { const h = cwEl("div", "cw-heading"); h.append(cwEl("span", "cw-kicker", CopyworkModel.SWIPE_TITLE), cwEl("small", "cw-date", `${entries.length} saved · ${entries.filter((e) => e.frame).length} frames`)); return h; })(),
    cwBtn("cw-done", "Edit as text", "Open this note in the note editor", () => { copyworkBypass = note.id; closeCopyworkView().then(() => openNoteEditor(note)); }));
  const scroll = cwEl("div", "cw-scroll");
  // Filters: layer (tabs), device (a menu of the devices saved), frames only.
  const filters = cwEl("div", "cw-filters");
  const layers = cwEl("div", "cw-layers");
  layers.setAttribute("role", "group");
  layers.setAttribute("aria-label", "Layer");
  const known = new Set(entries.map((e) => e.d.layer));
  const tab = (key, label) => {
    const b = cwBtn(`cw-layer${f.layer === key ? " on" : ""}${key ? ` l-${key}` : ""}`, label, "", () => { copyworkSwipeFilter = { ...f, layer: key, device: "" }; renderCopyworkSwipe(note); });
    b.setAttribute("aria-pressed", String(f.layer === key));
    return b;
  };
  layers.append(tab("", "All"), ...copyworkLayers().filter((l) => known.has(l.key)).map((l) => tab(l.key, l.label)));
  const device = cwEl("select", "cw-device");
  device.id = "cw-swipe-device";
  device.setAttribute("aria-label", "Device");
  const inLayer = entries.filter((e) => !f.layer || e.d.layer === f.layer);
  const devices = [...new Map(inLayer.map((e) => [e.d.key, e.d.label])).entries()];
  device.append(...[["", `Every device · ${inLayer.length}`], ...devices.map(([k, l]) => [k, `${l} · ${inLayer.filter((e) => e.d.key === k).length}`])].map(([v, t]) => { const o = cwEl("option", "", t); o.value = v; return o; }));
  device.value = devices.some(([k]) => k === f.device) ? f.device : "";
  device.addEventListener("change", () => { copyworkSwipeFilter = { ...f, device: device.value }; renderCopyworkSwipe(note); });
  const framesOnly = cwBtn(`cw-toggle${f.frames ? " on" : ""}`, "Frames only", "Show only entries with a frame", () => { copyworkSwipeFilter = { ...f, frames: !f.frames }; renderCopyworkSwipe(note); });
  framesOnly.id = "cw-swipe-frames";
  framesOnly.setAttribute("aria-pressed", String(f.frames));
  const row = cwEl("div", "cw-filter-row");
  row.append(device, framesOnly);
  filters.append(layers, row);

  const list = cwEl("ol", "cw-swipe-list");
  const shown = inLayer.filter((e) => (!f.device || e.d.key === f.device) && (!f.frames || e.frame));
  for (const e of shown) {
    const li = cwEl("li", "cw-swipe-item"); // its layer shows in the device label's colour, not an edge
    li.append(cwEl("span", `cw-type${e.d.layer ? ` l-${e.d.layer}` : ""}`, e.d.label || e.heading), cwEl("p", "cw-quote", e.quote));
    if (e.frame) li.append(copyworkFrameView(e.frame));
    if (e.note) li.append(cwEl("p", "cw-note", e.note));
    const actions = cwEl("div", "cw-entry-actions");
    const at = CopyworkModel.parseLink(e.link);
    if (at) actions.append(cwBtn("cw-open", `${e.source || "Open"} ↗`, "Open the passage in the Reader", () => chrome.runtime.sendMessage({ type: "listenQueue", op: "reader", id: at.itemId, index: at.index, charIndex: at.charIndex }).catch(() => {})));
    else if (e.source) actions.append(cwEl("p", "cw-from", e.source));
    li.append(actions);
    if (e.frame) {
      const mine = cwEl("div", "cw-mylines");
      if (e.lines.length) { mine.append(cwEl("p", "cw-sub", "My lines")); const ul = cwEl("ul", "cw-lines"); for (const l of e.lines) ul.append(cwEl("li", "", l)); mine.append(ul); }
      const write = cwIconBtn("cw-plain", "edit", e.lines.length ? "Write another" : "Write a line", "Write a sentence with this frame", () => {
        write.hidden = true;
        mine.append(copyworkLineBox(e.frame, async (line) => {
          try {
            await copyworkSwipeWrite(null, () => Copywork.addSwipeLine(e, line));
            copyworkMarkUsed(e.frame);
            toast("Saved under My lines");
            const fresh = (await ClipDB.all()).find((x) => x.id === note.id);
            if (fresh && copyworkMode === "swipe") renderCopyworkSwipe(fresh);
          } catch { toast("Couldn't save to the swipe file"); }
        }, () => { write.hidden = false; }));
      });
      mine.append(write);
      li.append(mine);
    }
    list.append(li);
  }
  if (!entries.length) scroll.append(cwEl("p", "cw-help", "Nothing saved yet. In a Copywork entry, open the X-ray and save a phrase or a frame you like."));
  else if (!shown.length) scroll.append(cwEl("p", "cw-help", f.frames ? "No frames here yet. Save one from a sentence's X-ray." : "Nothing saved here."));
  scroll.append(filters, list);
  copyworkView.replaceChildren(head, scroll);
}

// ── The Copywork notebook's home card ──
const copyworkRenderClipBase = renderClip;
renderClip = async function (...args) {
  const out = await copyworkRenderClipBase.apply(this, args);
  copyworkHome();
  return out;
};
async function copyworkHome() {
  const book = clipNotebooks.find((b) => b.id === clipNotebookId);
  if (!book || book.name.toLocaleLowerCase() !== CopyworkModel.NOTEBOOK.toLocaleLowerCase()) return;
  const notes = await Copywork.sessions();
  const j = CopyworkModel.journal(notes.map((n) => n.copywork));
  copyworkJournalCache = j;
  const li = cwEl("li", "cw-home");
  li.id = "cw-home";
  const stats = cwEl("div", "cw-stats");
  const stat = (n, label) => { const s = cwEl("div", "cw-stat"); s.append(cwEl("strong", "", n), cwEl("span", "", label)); return s; };
  stats.append(stat(String(j.streak), j.streak === 1 ? "day streak" : "day streak"), stat(String(j.passages), j.passages === 1 ? "passage" : "passages"),
    stat(j.words.toLocaleString(), j.words === 1 ? "word" : "words"), stat(CopyworkModel.timeLabel(j.timeMs), "writing"));
  const all = await ClipDB.all().catch(() => []);
  const swipe = all.find((it) => it.kind === "note" && it.copyworkSwipe);
  const actions = cwEl("div", "cw-row");
  if (swipe) actions.append(cwBtn("cw-btn", `Swipe file · ${CopyworkModel.parseSwipe(swipe.text).length}`, "Saved phrases and structures", () => openCopyworkSwipe(swipe)));
  li.append(cwEl("p", "cw-kicker", "Copywork"), stats, actions,
    cwEl("p", "cw-help", "Start in the Reader: select a passage › Copywork this passage, or ✎ beside Play from here, or over a contents entry."));
  for (const old of clipList.querySelectorAll(".cw-home")) old.remove();
  if (clipNotebookId === book.id) clipList.prepend(li);
}

// ── Today: the evening line's count (panel/rhythm.js asks), and one frame a day ──
function copyworkTodayLabel() { return CopyworkModel.todayLabel(copyworkJournalCache); }
let copyworkJournalTimer = null;
async function copyworkRefreshJournal() {
  const all = await ClipDB.all().catch(() => []);
  const notes = all.filter((it) => it.kind === "note" && it.copywork);
  copyworkJournalCache = CopyworkModel.journal(notes.map((n) => n.copywork));
  const swipe = all.find((it) => it.kind === "note" && it.copyworkSwipe) || null;
  copyworkLibrary = { note: swipe, entries: swipe ? CopyworkModel.parseSwipe(swipe.text) : [] };
  try { if (typeof renderTodayWrap === "function") renderTodayWrap(); } catch {}
  copyworkRenderTodayFrame();
  return copyworkLibrary;
}
// "Edit as text" on the swipe file: once the editor saves it, /frame and Today's frame follow.
const copyworkSaveNoteEditorBase = saveNoteEditor;
saveNoteEditor = function (...args) {
  const result = copyworkSaveNoteEditorBase.apply(this, args);
  const id = noteEditorItemId;
  if (id && copyworkLibrary.note && copyworkLibrary.note.id === id) Promise.resolve(result).then(() => copyworkRefreshJournal()).catch(() => {});
  return result;
};
// Notes' "/frame" (panel/writing.js): the saved frames, newest last in the file → first here.
function copyworkFrameChoices() {
  const seen = new Set();
  return copyworkLibrary.entries.filter((e) => e.frame && CopyworkModel.frameSlots(e.frame).length).reverse()
    .filter((e) => { const k = CopyworkModel.frameKey(e.frame); if (seen.has(k)) return false; seen.add(k); return true; })
    .map((e) => ({ frame: e.frame, device: copyworkEntryDevice(e).label, entry: e }));
}
// The line on Today: "Frame for today · Not [x], but [y]. · Write one". It opens a box for one
// sentence (saved to the frame's My lines). Nothing shows with no frames saved.
const copyworkTodayFrame = cwEl("section", "today-frame");
copyworkTodayFrame.id = "today-frame";
copyworkTodayFrame.hidden = true;
copyworkTodayFrame.setAttribute("aria-label", "Frame for today");
$("#today-anytime")?.after(copyworkTodayFrame);
let copyworkTodayPick = null;
async function copyworkRenderTodayFrame() {
  if (copyworkTodayFrame.querySelector(".cw-linebox")) return; // writing in it: leave it be
  const stored = (await chrome.storage.local.get(COPYWORK_DAY_KEY).catch(() => ({})))[COPYWORK_DAY_KEY] || {};
  const day = CopyworkModel.dayKey(Date.now());
  const pick = CopyworkModel.dailyFrame(copyworkLibrary.entries, day, stored.day ? { day: stored.day, key: stored.key } : null, stored.used || {});
  copyworkTodayPick = pick;
  if (!pick) { copyworkTodayFrame.hidden = true; copyworkTodayFrame.replaceChildren(); return; }
  const key = CopyworkModel.frameKey(pick.frame);
  if (stored.day !== day || stored.key !== key) await chrome.storage.local.set({ [COPYWORK_DAY_KEY]: { day, key, used: { ...(stored.used || {}), [key]: Date.now() } } }).catch(() => {});
  if (copyworkTodayFrame.querySelector(".cw-linebox")) return;
  const open = cwBtn("today-frame-open", "", "Write one sentence with today's frame", () => {
    if (copyworkTodayFrame.querySelector(".cw-linebox")) return;
    open.setAttribute("aria-expanded", "true");
    copyworkTodayFrame.append(copyworkLineBox(pick.frame, async (line) => {
      try {
        // The swipe file as it is now: a frame taken out of it by hand since is never put back.
        await copyworkRefreshJournal();
        const key = CopyworkModel.frameKey(pick.frame);
        const still = copyworkLibrary.entries.find((e) => e.frame && CopyworkModel.frameKey(e.frame) === key);
        if (!still) toast("That frame isn't in the swipe file any more");
        else { await copyworkSwipeWrite(null, () => Copywork.addSwipeLine(still, line)); await copyworkMarkUsed(still.frame); toast("Saved under the frame's My lines"); }
      } catch { toast("Couldn't save to the swipe file"); }
      open.setAttribute("aria-expanded", "false");
      setTimeout(copyworkRenderTodayFrame, 0); // after the box is gone: "Write another"
    }, () => open.setAttribute("aria-expanded", "false")));
  });
  open.setAttribute("aria-expanded", "false");
  const label = cwEl("span", "today-frame-label", "Frame for today");
  const frame = copyworkFrameView(pick.frame, "today-frame-text");
  const done = (pick.lines || []).length;
  const go = cwEl("span", "today-frame-go");
  go.innerHTML = iconSvg("chevronRight", 14);
  open.setAttribute("aria-label", `Frame for today: ${pick.frame}. ${done ? "Write another sentence with it" : "Write one sentence with it"}`);
  open.append(label, frame, go);
  copyworkTodayFrame.replaceChildren(open);
  copyworkTodayFrame.hidden = false;
}
if (typeof todayRenderers !== "undefined") todayRenderers.push(() => { copyworkRenderTodayFrame(); });

// ── Opened from the Reader; changes from the Reader and Listen ──
async function copyworkConsumeOpen() {
  const d = await chrome.storage.local.get(Copywork.OPEN_KEY).catch(() => ({}));
  const req = d[Copywork.OPEN_KEY];
  if (!req) return;
  chrome.storage.local.remove(Copywork.OPEN_KEY).catch(() => {});
  if (Date.now() - req.t > 20000) return;
  const note = await Copywork.note(req.noteId).catch(() => null);
  if (!note) return;
  await openClip();
  if (!noteEditor.hidden && !(await finishNoteEditor())) return;
  openNoteEditor(note);
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[Copywork.OPEN_KEY] && changes[Copywork.OPEN_KEY].newValue) copyworkConsumeOpen();
  if (changes[Copywork.ACTIVE_KEY] && copyworkMode === "entry") {
    const next = changes[Copywork.ACTIVE_KEY].newValue || null;
    const before = copyworkActiveState || {};
    copyworkActiveState = next && next.noteId === copyworkNoteId ? next : copyworkActiveState;
    if (!next || next.noteId !== copyworkNoteId) return;
    // The X-ray turned on elsewhere (the Reader): it has been seen, so no Spot step.
    if (next.craft && !before.craft && copyworkSpotting) { copyworkSpotting = false; copyworkSpotSel = null; }
    // Blind or Craft changed (here or in the Reader): draw the entry again, keeping the caret.
    if (!!before.blind !== !!next.blind || !!before.craft !== !!next.craft || before.loop !== next.loop || before.rate !== next.rate) {
      const focused = document.activeElement && document.activeElement.id;
      const caret = document.activeElement && "selectionStart" in document.activeElement ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
      const scroll = copyworkView.querySelector(".cw-scroll") ? copyworkView.querySelector(".cw-scroll").scrollTop : 0;
      renderCopyworkEntry();
      // Turned on elsewhere: that page asks the model; this one shows what's cached (copyworkCraftReady redraws it).
      if (next.craft) copyworkLoadCraft(false);
      const sc = copyworkView.querySelector(".cw-scroll"); if (sc) sc.scrollTop = scroll;
      const el = focused && document.getElementById(focused);
      if (el) { el.focus(); if (caret && "setSelectionRange" in el) { try { el.setSelectionRange(caret[0], caret[1]); } catch {} } }
    } else copyworkRenderStatus();
  }
});
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg) return;
  if (msg.type === "listenState" && copyworkMode === "entry" && copyworkCw) {
    const now = !!(msg.state && msg.state.id === copyworkCw.itemId && msg.state.playing);
    if (now !== copyworkPlaying) { copyworkPlaying = now; if (now) copyworkHeard = false; copyworkRenderStatus(); }
  }
  if (msg.type === "listenPassageEnd" && copyworkCw && msg.id === copyworkCw.itemId) { copyworkHeard = !msg.loop; copyworkRenderStatus(); }
  if (msg.type === "copyworkCraftReady" && copyworkCw && msg.itemId === copyworkCw.itemId) copyworkLoadCraft(false);
  if (msg.type === "clipChanged") { clearTimeout(copyworkJournalTimer); copyworkJournalTimer = setTimeout(copyworkRefreshJournal, 800); }
});
addEventListener("pagehide", () => { if (copyworkSaveTimer) copyworkFlush(); });
document.addEventListener("visibilitychange", () => { if (document.hidden && copyworkSaveTimer) copyworkFlush(); });
// A request made before the panel opened is taken after boot.js restores the last view (see boot.js).
copyworkRefreshJournal();
