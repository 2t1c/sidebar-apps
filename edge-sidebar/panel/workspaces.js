// Workspaces view: save this window's tabs as a workspace, switch the window between workspaces.
// The worker (workspaces.js) does the tab work and keeps a bound window's workspace saved.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

const workspacesView = $("#workspaces-view");
const workspacesBtn = $("#workspaces-btn");
const workspaceListEl = $("#ws-list");
const workspaceNameBox = $("#ws-name");
const workspaceNameInput = $("#ws-name-input");
const workspaceMenu = $("#ws-menu");
const WORKSPACE_COLOR_NAMES = { amber: "Amber", green: "Green", blue: "Blue", violet: "Violet", rose: "Rose", grey: "Grey" };
let workspaceList = [];
let workspaceBoundId = null;
let workspaceWindowId = null;
let workspaceBusyId = null;
let workspaceRenamingId = null;
let workspaceMenuAnchor = null;

const workspaceImeEnter = (event) => event.isComposing || event.keyCode === 229;
// Names in toasts stay on one line.
const workspaceQuote = (name) => `“${name.length > 28 ? `${name.slice(0, 27).trimEnd()}…` : name}”`;

async function workspaceWindow() {
  if (panelWindowId != null) return panelWindowId;
  if (workspaceWindowId == null) { try { workspaceWindowId = (await chrome.windows.getCurrent()).id; } catch {} }
  return workspaceWindowId;
}

async function workspaceSend(op, extra = {}) {
  const windowId = await workspaceWindow();
  try { return (await chrome.runtime.sendMessage({ type: "workspace", op, windowId, ...extra })) || { ok: false }; }
  catch { return { ok: false, error: "Workspaces need the extension reloaded at edge://extensions." }; }
}

// The list and this window's binding are read straight from storage; every change goes through the worker.
async function loadWorkspaces() {
  try { workspaceList = WorkspaceModel.validate((await chrome.storage.local.get(WorkspaceModel.STORE_KEY))[WorkspaceModel.STORE_KEY]); }
  catch { workspaceList = []; }
  const windowId = await workspaceWindow();
  try {
    const bindings = WorkspaceModel.validateBindings((await chrome.storage.session.get(WorkspaceModel.BINDINGS_KEY))[WorkspaceModel.BINDINGS_KEY]);
    workspaceBoundId = windowId != null ? bindings[windowId] || null : null;
  } catch { workspaceBoundId = null; }
  if (!workspaceList.some((w) => w.id === workspaceBoundId)) workspaceBoundId = null;
  renderWorkspaces();
}

function boundWorkspace() { return workspaceList.find((w) => w.id === workspaceBoundId) || null; }

function renderWorkspaces() {
  if (workspacesView.hidden) return;
  domainEl.textContent = boundWorkspace()?.name || "";
  if (workspaceRenamingId) return; // don't pull the field out from under the typing
  const now = Date.now();
  workspaceListEl.replaceChildren(...workspaceList.map((ws) => {
    const here = ws.id === workspaceBoundId;
    const row = document.createElement("li");
    row.className = "ws-row";
    row.dataset.id = ws.id;
    row.classList.toggle("here", here);
    row.classList.toggle("busy", ws.id === workspaceBusyId);
    const open = document.createElement("button");
    open.type = "button";
    open.className = "ws-open";
    if (here) open.setAttribute("aria-current", "true");
    open.title = here ? "Open in this window" : `Switch this window to ${ws.name}`;
    const dot = document.createElement("span");
    dot.className = "ws-dot";
    dot.dataset.color = ws.color;
    const text = document.createElement("span");
    text.className = "ws-text";
    const name = document.createElement("span");
    name.className = "ws-row-name";
    name.textContent = ws.name;
    const meta = document.createElement("span");
    meta.className = "ws-meta";
    meta.textContent = ws.id === workspaceBusyId ? "Opening…" : WorkspaceModel.metaLabel(ws, now, here);
    text.append(name, meta);
    open.append(dot, text);
    open.addEventListener("click", () => switchWorkspace(ws.id));
    const more = document.createElement("button");
    more.type = "button";
    more.className = "ws-more";
    more.setAttribute("aria-label", `More for ${ws.name}`);
    more.setAttribute("aria-haspopup", "menu");
    setIcon(more, "more");
    more.addEventListener("click", (event) => { event.stopPropagation(); toggleWorkspaceMenu(ws.id, more); });
    row.append(open, more);
    return row;
  }));
  $("#ws-empty").hidden = workspaceList.length > 0;
}

function openWorkspaces() {
  if (!workspacesView.hidden) return;
  closeClip();
  closeListen();
  closeFocus();
  closeCalendar();
  if (!manageView.hidden) {
    if (!commitManageEdits()) return;
    manageView.hidden = true;
    manageView.style.display = "none";
    framesEl.hidden = false;
    updateEmptyState();
  }
  setMenuOpen(false);
  hideLoadHelper();
  workspacesView.hidden = false;
  workspacesBtn.classList.add("on");
  title.textContent = "Workspaces";
  domainEl.textContent = boundWorkspace()?.name || "";
  renderTower();
  updateAccent();
  renderWorkspaces();
  loadWorkspaces();
  workspacesView.focus();
}

function closeWorkspaces() {
  if (workspacesView.hidden) return;
  closeWorkspaceMenu(false);
  cancelWorkspaceSave();
  workspaceRenamingId = null;
  workspacesView.hidden = true;
  workspacesBtn.classList.remove("on");
  restoreTitle();
  renderTower();
  updateAccent();
}

// ── Save this window ───────────────────────────────────────────────────────
async function startWorkspaceSave() {
  const windowId = await workspaceWindow();
  let tabs = [];
  try { tabs = WorkspaceModel.snapshot(await chrome.tabs.query(windowId != null ? { windowId } : { currentWindow: true })); } catch {}
  if (!tabs.length) { toast("This window has no web pages to save."); return; }
  workspaceNameInput.value = WorkspaceModel.defaultName(tabs, workspaceList.map((w) => w.name));
  $("#ws-save").hidden = true;
  workspaceNameBox.hidden = false;
  workspaceNameInput.focus();
  workspaceNameInput.select();
}

function cancelWorkspaceSave() {
  workspaceNameBox.hidden = true;
  $("#ws-save").hidden = false;
}

async function commitWorkspaceSave() {
  const name = WorkspaceModel.cleanName(workspaceNameInput.value);
  if (!name) { workspaceNameInput.focus(); return; }
  cancelWorkspaceSave();
  const r = await workspaceSend("save", { name });
  if (!r.ok) { toast(r.error || "Couldn't save this window."); return; }
  await loadWorkspaces();
  toast(`Saved ${workspaceQuote(r.workspace?.name || name)}. This window now keeps it up to date.`);
}

$("#ws-save").addEventListener("click", () => startWorkspaceSave());
$("#ws-name-save").addEventListener("click", () => commitWorkspaceSave());
$("#ws-name-cancel").addEventListener("click", () => { cancelWorkspaceSave(); $("#ws-save").focus(); });
workspaceNameInput.addEventListener("keydown", (event) => {
  if (workspaceImeEnter(event)) return;
  if (event.key === "Enter") { event.preventDefault(); commitWorkspaceSave(); }
  else if (event.key === "Escape") { event.preventDefault(); cancelWorkspaceSave(); $("#ws-save").focus(); }
});

// ── Switch, open, update ───────────────────────────────────────────────────
async function switchWorkspace(id) {
  if (id === workspaceBoundId || workspaceBusyId) return;
  const ws = workspaceList.find((w) => w.id === id);
  if (!ws) return;
  workspaceBusyId = id;
  renderWorkspaces();
  const r = await workspaceSend("switch", { id });
  workspaceBusyId = null;
  await loadWorkspaces();
  if (!r.ok) { toast(r.error || "Couldn't switch workspaces."); return; }
  if (r.focusedWindowId) { toast(`${workspaceQuote(ws.name)} is open in another window.`); return; }
  const unsaved = r.unsaved || [];
  if (unsaved.length) {
    toast(`Opened ${workspaceQuote(ws.name)}. Closed ${WorkspaceModel.tabCount(unsaved.length)} that weren't in a workspace.`,
      [{ label: "Undo", run: () => workspaceSend("reopen", { tabs: unsaved }).then(loadWorkspaces) }], 8000);
  }
}

async function openWorkspaceInNewWindow(id) {
  const ws = workspaceList.find((w) => w.id === id);
  const r = await workspaceSend("openNew", { id });
  if (!r.ok) toast(r.error || "Couldn't open a new window.");
  else if (r.focusedWindowId && ws) toast(`${workspaceQuote(ws.name)} is open in another window.`);
  loadWorkspaces();
}

async function updateWorkspaceFromWindow(id) {
  const ws = workspaceList.find((w) => w.id === id);
  const r = await workspaceSend("update", { id });
  if (!r.ok) { toast(r.error || "Couldn't update that workspace."); return; }
  await loadWorkspaces();
  if (ws) toast(`${workspaceQuote(ws.name)} now has this window's tabs.`);
}

// ── Rename, colour, delete ─────────────────────────────────────────────────
function startWorkspaceRename(id) {
  const row = workspaceListEl.querySelector(`.ws-row[data-id="${CSS.escape(id)}"]`);
  const ws = workspaceList.find((w) => w.id === id);
  if (!row || !ws) return;
  workspaceRenamingId = id;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "ws-rename";
  input.maxLength = WorkspaceModel.MAX_NAME;
  input.value = ws.name;
  input.setAttribute("aria-label", "Workspace name");
  let done = false;
  const finish = async (keep) => {
    if (done) return;
    done = true;
    workspaceRenamingId = null;
    const name = WorkspaceModel.cleanName(input.value);
    if (keep && name && name !== ws.name) {
      ws.name = name; // shows right away; the worker's write follows
      renderWorkspaces();
      const r = await workspaceSend("rename", { id, name });
      if (!r.ok) toast(r.error || "Couldn't rename that workspace.");
      loadWorkspaces();
    } else renderWorkspaces();
    workspaceListEl.querySelector(`.ws-row[data-id="${CSS.escape(id)}"] .ws-more`)?.focus();
  };
  input.addEventListener("keydown", (event) => {
    if (workspaceImeEnter(event)) return;
    if (event.key === "Enter") { event.preventDefault(); finish(true); }
    else if (event.key === "Escape") { event.preventDefault(); finish(false); }
  });
  input.addEventListener("blur", () => finish(true));
  row.querySelector(".ws-open").replaceWith(input);
  input.focus();
  input.select();
}

async function setWorkspaceColor(id, color) {
  const ws = workspaceList.find((w) => w.id === id);
  if (ws) { ws.color = color; renderWorkspaces(); }
  await workspaceSend("color", { id, color });
  loadWorkspaces();
}

async function deleteWorkspace(id) {
  const ws = workspaceList.find((w) => w.id === id);
  if (!ws) return;
  workspaceList = workspaceList.filter((w) => w.id !== id);
  renderWorkspaces();
  const r = await workspaceSend("delete", { id });
  await loadWorkspaces();
  if (!r.ok) { toast(r.error || "Couldn't delete that workspace."); return; }
  toast(`Deleted ${workspaceQuote(ws.name)}.`, [{ label: "Undo", run: async () => {
    await workspaceSend("restore", { workspace: r.workspace, index: r.index, windowIds: r.windowIds });
    loadWorkspaces();
  } }], 6000);
}

// ── ⋯ menu ─────────────────────────────────────────────────────────────────
function workspaceMenuItem(label, run, extra = "") {
  const b = document.createElement("button");
  b.type = "button";
  b.setAttribute("role", "menuitem");
  b.className = extra;
  b.textContent = label;
  b.addEventListener("click", () => { closeWorkspaceMenu(false); run(); });
  return b;
}

function toggleWorkspaceMenu(id, anchor) {
  if (!workspaceMenu.hidden && workspaceMenu.dataset.id === id) { closeWorkspaceMenu(); return; }
  const ws = workspaceList.find((w) => w.id === id);
  if (!ws) return;
  const here = id === workspaceBoundId;
  const items = [workspaceMenuItem("Open in new window", () => openWorkspaceInNewWindow(id))];
  if (!here) items.push(workspaceMenuItem("Update with this window's tabs", () => updateWorkspaceFromWindow(id)));
  items.push(workspaceMenuItem("Rename", () => startWorkspaceRename(id)));
  const colors = document.createElement("div");
  colors.className = "ws-colors";
  colors.setAttribute("role", "group");
  colors.setAttribute("aria-label", "Colour");
  for (const color of WorkspaceModel.COLORS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ws-swatch";
    b.dataset.color = color;
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", String(ws.color === color));
    b.setAttribute("aria-label", WORKSPACE_COLOR_NAMES[color] || color);
    b.title = WORKSPACE_COLOR_NAMES[color] || color;
    b.addEventListener("click", () => { closeWorkspaceMenu(false); setWorkspaceColor(id, color); });
    colors.appendChild(b);
  }
  items.push(colors);
  if (here) items.push(workspaceMenuItem("Stop saving this window", async () => { await workspaceSend("unbind"); loadWorkspaces(); }));
  items.push(workspaceMenuItem("Delete", () => deleteWorkspace(id), "danger"));
  workspaceMenu.replaceChildren(...items);
  workspaceMenu.dataset.id = id;
  workspaceMenuAnchor = anchor;
  workspaceMenu.hidden = false;
  anchor.setAttribute("aria-expanded", "true");
  // Under the ⋯ button, flipped above it when there's no room below.
  const view = workspacesView.getBoundingClientRect();
  const at = anchor.getBoundingClientRect();
  const height = workspaceMenu.offsetHeight;
  const below = at.bottom - view.top + 4;
  workspaceMenu.style.top = `${below + height > view.height - 8 ? Math.max(8, at.top - view.top - height - 4) : below}px`;
  workspaceMenu.style.right = `${Math.max(8, view.right - at.right)}px`;
  workspaceMenu.querySelector("button")?.focus();
}

function closeWorkspaceMenu(restoreFocus = true) {
  if (workspaceMenu.hidden) return;
  workspaceMenu.hidden = true;
  workspaceMenuAnchor?.setAttribute("aria-expanded", "false");
  if (restoreFocus && workspaceMenuAnchor?.isConnected) workspaceMenuAnchor.focus();
  workspaceMenuAnchor = null;
}

workspaceMenu.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const buttons = [...workspaceMenu.querySelectorAll("button")];
  const at = buttons.indexOf(document.activeElement);
  buttons[(at + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
});
document.addEventListener("pointerdown", (event) => {
  if (!workspaceMenu.hidden && !workspaceMenu.contains(event.target) && !workspaceMenuAnchor?.contains(event.target)) closeWorkspaceMenu(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || workspacesView.hidden || event.defaultPrevented) return;
  event.preventDefault();
  if (!workspaceMenu.hidden) closeWorkspaceMenu();
  else closeWorkspaces();
});

workspacesBtn.addEventListener("click", () => { if (workspacesView.hidden) openWorkspaces(); else closeWorkspaces(); });

chrome.storage.onChanged.addListener((changes, area) => {
  if ((area === "local" && changes[WorkspaceModel.STORE_KEY]) || (area === "session" && changes[WorkspaceModel.BINDINGS_KEY])) loadWorkspaces();
});

// ⌘K: one row per workspace (except the one this window shows), plus save and open.
function workspaceSwitcherItems() {
  const items = workspaceList.filter((ws) => ws.id !== workspaceBoundId).map((ws) => ({
    kind: "Workspace", title: `Workspace: ${ws.name}`, hint: WorkspaceModel.tabCount(ws.tabs.length), glyph: "action",
    searchOnly: workspaceList.length > 6, run: () => switchWorkspace(ws.id),
  }));
  items.push({ kind: "Action", title: "Save window as workspace", glyph: "action", run: () => { openWorkspaces(); return startWorkspaceSave(); } });
  items.push({ kind: "Action", title: "Open workspaces", glyph: "action", run: () => openWorkspaces() });
  return items;
}

loadWorkspaces();
