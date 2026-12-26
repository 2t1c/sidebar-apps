// The scratchpad in the task editor: details, bullets and checkboxes for one task. One row per line,
// each its own textarea, so Vietnamese typing, spellcheck and the caret stay native. An existing task
// saves as you type; a new one is saved with the task. Model: task-pad-model.js.
const taskPad = (() => {
  const box = $("#task-pad");
  const status = $("#task-pad-status");
  const PLACEHOLDER = "Details, “- ” for a bullet, “[] ” for a checkbox";
  let taskId = null;   // null while the task is new
  let dirty = false;
  let seen = "";       // the stored text this panel last saw
  let timer = 0;
  let last = null;     // the line you were last on: the buttons act on it
  const sent = new Map(); // task id → text sent, until storage has echoed it
  const kept = new Map(); // task id → text whose save was refused after its editor closed

  const rowEls = () => [...box.children];
  const fieldOf = (el) => el.querySelector("textarea");
  const read = (el) => ({ kind: el.dataset.kind, text: fieldOf(el).value, done: el.querySelector("input")?.checked === true });
  const text = () => TaskPadModel.serialize(rowEls().map(read));

  function dress(el, { kind, done }) {
    el.dataset.kind = kind;
    el.classList.toggle("done", kind === "check" && done);
    el.querySelector(".task-pad-mark")?.remove();
    fieldOf(el).setAttribute("aria-label", kind === "check" ? "Subtask" : kind === "bullet" ? "Bullet" : "Scratchpad line");
    if (kind === "text") return;
    const mark = document.createElement(kind === "check" ? "input" : "span");
    mark.className = "task-pad-mark";
    if (kind === "check") {
      mark.type = "checkbox";
      mark.checked = done;
      mark.setAttribute("aria-label", `Done: ${fieldOf(el).value || "subtask"}`);
    } else mark.setAttribute("aria-hidden", "true");
    el.prepend(mark);
  }
  function make(row) {
    const el = document.createElement("div");
    el.className = "task-pad-row";
    const field = document.createElement("textarea");
    field.rows = 1;
    field.value = row.text;
    el.append(field);
    dress(el, row);
    return el;
  }
  function focusRow(el, at) {
    const field = fieldOf(el);
    field.focus({ preventScroll: true });
    field.setSelectionRange(at, at);
    el.scrollIntoView({ block: "nearest" });
  }
  function show(value) {
    box.replaceChildren(...TaskPadModel.parse(value).map(make));
    last = null;
    refresh();
  }
  function refresh() {
    const els = rowEls();
    els.forEach((el, i) => { fieldOf(el).placeholder = i === 0 && els.length === 1 && el.dataset.kind === "text" ? PLACEHOLDER : ""; });
    status.textContent = TaskPadModel.label(text());
  }

  function changed() {
    dirty = true;
    refresh();
    clearTimeout(timer);
    if (taskId) timer = setTimeout(() => flush().catch(() => {}), 400);
  }
  // Writes what's unsaved. Rejects with the store's message; the text then stays unsaved and on screen.
  async function flush() {
    clearTimeout(timer);
    if (!dirty || !taskId) return;
    const id = taskId, value = text();
    dirty = false;
    sent.set(id, value);
    try { await sendTaskMutation({ op: "update", id, fields: { details: value } }); }
    catch (error) {
      if (taskId === id) { dirty = true; status.textContent = error.message || "Couldn't save the scratchpad."; }
      else kept.set(id, value);
      throw error;
    } finally { setTimeout(() => { if (sent.get(id) === value) sent.delete(id); }, 1000); }
  }

  function open(task) {
    taskId = task?.id || null;
    dirty = false;
    seen = task?.details || "";
    show(kept.get(taskId) ?? sent.get(taskId) ?? seen);
    // Text a refused save left behind comes back, still unsaved, and is tried again.
    if (kept.delete(taskId)) changed();
  }
  function close() {
    const value = text();
    flush().catch((error) => toast(`Scratchpad not saved. ${error.message || ""}`.trim(),
      [{ label: "Copy text", run: () => navigator.clipboard.writeText(value).then(() => toast("Copied"), () => toast("Couldn't copy it")) }], 15000));
    taskId = null;
    dirty = false;
  }
  // Ticked or edited in another window: show it, unless you have something unsaved here.
  function sync() {
    const task = taskId && taskCalendarState.tasks.find((item) => item.id === taskId);
    if (!task || task.details === seen) return;
    seen = task.details;
    if (dirty || sent.has(taskId) || seen === text()) return;
    const at = rowEls().findIndex((el) => el.contains(document.activeElement));
    show(seen);
    const el = rowEls()[Math.min(at, box.children.length - 1)];
    if (at >= 0) focusRow(el, fieldOf(el).value.length);
  }

  function spread(el, caret) {
    const { rows, at, column } = TaskPadModel.split(read(el), fieldOf(el).value, caret);
    const next = rows.map(make);
    el.replaceWith(...next);
    focusRow(next[at], column);
    changed();
  }
  // Joins a row onto the one above it.
  function join(el) {
    const above = el.previousElementSibling;
    const field = fieldOf(above), at = field.value.length;
    field.value += fieldOf(el).value;
    el.remove();
    focusRow(above, at);
    changed();
  }
  function setKind(kind) {
    const el = last?.isConnected ? last : box.lastElementChild;
    const row = read(el);
    dress(el, { ...row, kind: row.kind === kind ? "text" : kind, done: false });
    const field = fieldOf(el);
    focusRow(el, document.activeElement === field ? field.selectionStart : field.value.length);
    changed();
  }

  box.addEventListener("focusin", (event) => { last = event.target.closest(".task-pad-row"); });
  box.addEventListener("input", (event) => {
    const field = event.target;
    if (field.tagName !== "TEXTAREA") return;
    const el = field.parentElement;
    if (!event.isComposing) {
      if (field.value.includes("\n")) { spread(el, field.selectionStart); return; }
      const next = TaskPadModel.typed(el.dataset.kind, field.value);
      if (next) {
        const at = Math.max(0, field.selectionStart - (field.value.length - next.text.length));
        field.value = next.text;
        dress(el, next);
        focusRow(el, at);
      }
    }
    changed();
  });
  box.addEventListener("change", (event) => {
    if (event.target.type !== "checkbox") return;
    event.target.parentElement.classList.toggle("done", event.target.checked);
    changed();
    flush().catch(() => {});
  });
  box.addEventListener("keydown", (event) => {
    // While an IME composes (Vietnamese Telex…) its keys are its own; Esc then cancels only that.
    if (event.isComposing || event.keyCode === 229) { if (event.key === "Escape") event.stopPropagation(); return; }
    const field = event.target;
    if (field.tagName !== "TEXTAREA" || event.metaKey || event.ctrlKey || event.altKey) return;
    const el = field.parentElement;
    const caret = field.selectionStart === field.selectionEnd ? field.selectionStart : -1;
    if (event.key === "Enter") {
      event.preventDefault();
      // Enter on an empty bullet or checkbox ends the list.
      if (el.dataset.kind !== "text" && !field.value) { dress(el, { kind: "text" }); focusRow(el, 0); changed(); return; }
      field.setRangeText("\n", field.selectionStart, field.selectionEnd, "end");
      spread(el, field.selectionStart);
    } else if (event.key === "Backspace" && caret === 0) {
      if (el.dataset.kind !== "text") { event.preventDefault(); dress(el, { kind: "text" }); focusRow(el, 0); changed(); }
      else if (el.previousElementSibling) { event.preventDefault(); join(el); }
    } else if (event.key === "Delete" && caret === field.value.length && el.nextElementSibling) {
      event.preventDefault();
      join(el.nextElementSibling);
    } else if (!event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      // Inside a wrapped line the arrows are the field's; at its edge they cross to the next row.
      const down = event.key === "ArrowDown";
      const before = field.selectionStart;
      setTimeout(() => {
        const edge = down ? field.value.length : 0;
        const to = down ? el.nextElementSibling : el.previousElementSibling;
        if (!to || document.activeElement !== field || field.selectionStart !== edge) return;
        focusRow(to, Math.min(before, fieldOf(to).value.length));
      }, 0);
    }
  });
  // A click on the empty part of the pad writes on its last line.
  box.addEventListener("pointerdown", (event) => {
    if (event.target !== box) return;
    event.preventDefault();
    focusRow(box.lastElementChild, fieldOf(box.lastElementChild).value.length);
  });
  for (const [id, kind] of [["#task-pad-check", "check"], ["#task-pad-bullet", "bullet"]]) {
    $(id).addEventListener("pointerdown", (event) => event.preventDefault()); // keep the caret
    $(id).addEventListener("click", () => setKind(kind));
  }
  window.addEventListener("pagehide", () => { flush().catch(() => {}); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush().catch(() => {}); });

  return { open, close, flush, sync, text };
})();
