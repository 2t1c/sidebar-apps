// Manage apps view: list, details, drag to reorder, add and reset.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

// --- Manage view ----------------------------------------------------------
let manageDrafts = [];
let manageNotesPosition = 0;
let manageFocusPosition = 0;
let manageCalendarPosition = 0;
let selectedManageId = null;
let deletedManageDraft = null;
let nextManageId = 1;
const NOTES_DRAFT = { id: NOTES_ID, name: "Clipboard & notes", url: "", mode: "built-in" };
const FOCUS_DRAFT = { id: FOCUS_ID, name: "Focus & daily ritual", url: "", mode: "built-in" };
const CALENDAR_DRAFT = { id: CALENDAR_ID, name: "Task calendar", url: "", mode: "built-in" };

function manageSequence() {
  return orderedEntries(manageDrafts, manageNotesPosition, manageFocusPosition, manageCalendarPosition)
    .map((entry) => entry === NOTES_ID ? NOTES_DRAFT : entry === FOCUS_ID ? FOCUS_DRAFT : entry === CALENDAR_ID ? CALENDAR_DRAFT : entry);
}

function applyManageOrder(sequence) {
  const notesIndex = sequence.findIndex((draft) => draft.id === NOTES_ID);
  manageNotesPosition = sequence.slice(0, notesIndex).filter((draft) => draft.id !== FOCUS_ID && draft.id !== CALENDAR_ID).length;
  manageFocusPosition = sequence.filter((draft) => draft.id !== CALENDAR_ID).findIndex((draft) => draft.id === FOCUS_ID);
  manageCalendarPosition = sequence.findIndex((draft) => draft.id === CALENDAR_ID);
  manageDrafts = sequence.filter((draft) => draft.id !== NOTES_ID && draft.id !== FOCUS_ID && draft.id !== CALENDAR_ID);
}

function forceCloseManage() {
  if (!commitManageEdits()) return;
  manageView.hidden = true;
  manageView.style.display = "none";
  framesEl.hidden = false;
  updateEmptyState();
  const app = apps[activeIndex];
  title.textContent = app ? app.name : "Sidebar Apps";
  domainEl.textContent = app ? appSubtitle(app.name, app.url) : "";
}

if (manageDone) manageDone.addEventListener("click", forceCloseManage);
if (manageBack) manageBack.addEventListener("click", forceCloseManage);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !railActionMenu.hidden) {
    e.preventDefault();
    hideRailActionMenu();
    return;
  }
  if (e.key === "Escape" && !manageView.hidden) {
    e.preventDefault();
    forceCloseManage();
  }
});

if (resetBtn) resetBtn.addEventListener("click", () => {
  if (!confirm("Reset all apps to defaults? This will discard your custom apps.")) return;
  apps = DEFAULT_APPS.map(normalizeApp);
  notesPosition = apps.length;
  focusPosition = apps.length + 1;
  calendarPosition = apps.length + 2;
  manageNotesPosition = notesPosition;
  manageFocusPosition = focusPosition;
  manageCalendarPosition = calendarPosition;
  saveNotesPosition();
  saveFocusPosition();
  saveCalendarPosition();
  frameUrls = {};
  frameUrlsDirty = true;
  flushFrameUrls();
  activeIndex = 0;
  splitUrl = null;
  pendingSplit = false;
  saveSplit();
  save();
  renderTower();
  manageDrafts = apps.map((app) => ({ ...app, originalUrl: app.url, id: nextManageId++ }));
  selectedManageId = null;
  deletedManageDraft = null;
  manageUndo.hidden = true;
  renderManageList();
  pruneFrames();
});

addRowBtn.addEventListener("click", () => {
  const draft = { id: nextManageId++, name: "", url: "", mode: "embed", zoom: 1, inRail: true };
  manageDrafts.push(draft);
  selectedManageId = draft.id;
  renderManageList();
  manageName.focus();
});

addCurrentBtn.addEventListener("click", async () => {
  let tab;
  try { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); }
  catch { toast("Could not read the current tab."); return; }
  const url = normalizeUrl(tab?.url);
  if (!url) { toast("This tab cannot be added. Open a website first."); return; }
  const existing = manageDrafts.find((draft) => normalizeUrl(draft.url) === url);
  if (existing) {
    selectManageApp(existing.id);
    toast("This website is already in your sidebar.");
    return;
  }
  const draft = { id: nextManageId++, name: (tab.title || domainOf(url)).trim(), url, mode: "embed", zoom: 1, inRail: true };
  manageDrafts.push(draft);
  selectedManageId = draft.id;
  renderManageList();
  manageName.focus();
});

// --- Drag-to-reorder ------------------------------------------------------
// Rows are only draggable while the grip is held.
let dragRow = null;

function clearDropMarkers() {
  appsList.querySelectorAll(".drop-above, .drop-below")
    .forEach((el) => el.classList.remove("drop-above", "drop-below"));
}

function wireRowDrag(node) {
  const handle = node.querySelector(".drag-handle");
  handle.addEventListener("mousedown", () => { node.draggable = true; });
  handle.addEventListener("mouseup", () => { node.draggable = false; });

  node.addEventListener("dragstart", (e) => {
    dragRow = node;
    node.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    try { e.dataTransfer.setData("text/plain", ""); } catch {}
  });

  node.addEventListener("dragover", (e) => {
    if (!dragRow || node === dragRow) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const r = node.getBoundingClientRect();
    clearDropMarkers();
    node.classList.add(e.clientY > r.top + r.height / 2 ? "drop-below" : "drop-above");
  });

  node.addEventListener("drop", (e) => {
    if (!dragRow || node === dragRow) return;
    e.preventDefault();
    const r = node.getBoundingClientRect();
    if (e.clientY > r.top + r.height / 2) node.after(dragRow);
    else node.before(dragRow);
    clearDropMarkers();
  });

  node.addEventListener("dragend", () => {
    node.draggable = false;
    node.classList.remove("dragging");
    clearDropMarkers();
    if (dragRow) {
      dragRow = null;
      const byId = new Map(manageSequence().map((draft) => [String(draft.id), draft]));
      applyManageOrder([...appsList.querySelectorAll(".app-row")].map((row) => byId.get(row.dataset.id)));
      renderManageList();
    }
  });
}

function renderManageList() {
  appsList.innerHTML = "";
  manageCount.textContent = `${manageDrafts.length} website${manageDrafts.length === 1 ? "" : "s"} + 3 built-ins`;
  manageSequence().forEach((app) => {
    const node = rowTemplate.content.firstElementChild.cloneNode(true);
    node.dataset.id = app.id;
    node.querySelector(".row-select").addEventListener("click", () => selectManageApp(app.id));
    const icon = node.querySelector(".row-icon");
    if (app.id === NOTES_ID) {
      node.classList.add("built-in");
      icon.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="3" width="8" height="4" rx="1.5"/><path d="M16 5h1.5A1.5 1.5 0 0 1 19 6.5v13a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-13A1.5 1.5 0 0 1 6.5 5H8"/><path d="M9 12h6M9 16h4"/></svg>';
    } else if (app.id === FOCUS_ID) {
      node.classList.add("built-in");
      icon.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 13V8m0 5 3 2M9 2h6"/></svg>';
    } else if (app.id === CALENDAR_ID) {
      node.classList.add("built-in");
      icon.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M8 15h3m3 0h3"/></svg>';
    } else {
      const fallback = document.createElement("span");
      fallback.className = "fallback";
      fallback.textContent = (app.name || "A").slice(0, 1).toUpperCase();
      paintFallback(fallback, app.name || "App");
      icon.appendChild(fallback);
      if (normalizeUrl(app.url)) applyResolvedIcon(icon, app.url);
    }
    updateManageRow(node, app);
    wireRowDrag(node);
    appsList.appendChild(node);
  });
  renderManageDetails();
}

function updateManageRow(row, app) {
  row.classList.toggle("selected", app.id === selectedManageId);
  row.querySelector(".row-select").setAttribute("aria-current", app.id === selectedManageId ? "true" : "false");
  row.querySelector(".row-title").textContent = app.name.trim() || "Untitled app";
  row.querySelector(".row-domain").textContent = app.id === NOTES_ID ? "Built in · notebooks & clipboard" : app.id === FOCUS_ID ? "Built in · timer & daily ritual" : app.id === CALENDAR_ID ? "Built in · local task planner" : domainOf(normalizeUrl(app.url) || app.url) || "Add a website URL";
  row.querySelector(".row-rail-label").hidden = app.id === NOTES_ID || app.id === FOCUS_ID || app.id === CALENDAR_ID || app.inRail !== false;
  const modeLabel = row.querySelector(".row-mode-label");
  const opensInTab = app.id !== NOTES_ID && app.id !== FOCUS_ID && app.id !== CALENDAR_ID && app.mode === "tab";
  modeLabel.textContent = opensInTab ? (app.keep ? "Keeps running" : "Tab") : "";
  modeLabel.hidden = !opensInTab;
}

function selectedManageDraft() {
  return selectedManageId === NOTES_ID ? NOTES_DRAFT : selectedManageId === FOCUS_ID ? FOCUS_DRAFT : selectedManageId === CALENDAR_ID ? CALENDAR_DRAFT : manageDrafts.find((draft) => draft.id === selectedManageId);
}

function selectManageApp(id) {
  selectedManageId = id;
  renderManageList();
  if (id !== NOTES_ID && id !== FOCUS_ID && id !== CALENDAR_ID) manageName.focus();
  manageDetails.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

function renderManageDetails() {
  const draft = selectedManageDraft();
  manageView.classList.toggle("editing", !!draft);
  manageDetails.hidden = !draft;
  if (!draft) return;
  const builtIn = draft.id === NOTES_ID || draft.id === FOCUS_ID || draft.id === CALENDAR_ID;
  manageDetails.querySelectorAll(".manage-field").forEach((field) => { field.hidden = builtIn; });
  manageInRail.closest(".manage-rail-setting").hidden = builtIn;
  manageInRail.checked = draft.inRail !== false;
  manageDetails.querySelector(".manage-open-setting").hidden = builtIn;
  manageDetails.querySelector(".manage-mode-help").hidden = builtIn;
  manageNotesInfo.hidden = !builtIn;
  manageNotesInfo.textContent = draft.id === CALENDAR_ID
    ? "Built into Sidebar Apps. Your task calendar shares its local tasks with Focus and stays here when you reorder it."
    : draft.id === FOCUS_ID
    ? "Built into Sidebar Apps. Your focus rounds, trends, and daily checklist stay on this device when you reorder this item."
    : "Built into Sidebar Apps. Your notes and saved copies stay here when you reorder this item.";
  manageDelete.hidden = builtIn;
  manageDetailTitle.textContent = draft.name.trim() || "New app";
  manageName.value = draft.name;
  manageUrl.value = draft.url;
  manageMode.querySelectorAll("button").forEach((button) => {
    const on = button.dataset.mode === (draft.mode === "tab" && draft.keep ? "keep" : draft.mode);
    button.classList.toggle("on", on);
    button.setAttribute("aria-pressed", String(on));
  });
  const index = manageSequence().indexOf(draft);
  manageMoveUp.disabled = index === 0;
  manageMoveDown.disabled = index === manageDrafts.length + 2;
  showManageError("");
  const row = [...appsList.children].find((item) => item.dataset.id === String(draft.id));
  row?.scrollIntoView({ block: "nearest" });
}

function showManageError(message, field) {
  manageError.textContent = message;
  manageError.hidden = !message;
  manageName.setAttribute("aria-invalid", String(field === "name"));
  manageUrl.setAttribute("aria-invalid", String(field === "url"));
}

function refreshSelectedManageRow() {
  const draft = selectedManageDraft();
  if (!draft || draft.id === NOTES_ID || draft.id === FOCUS_ID || draft.id === CALENDAR_ID) return;
  const row = [...appsList.children].find((item) => Number(item.dataset.id) === draft.id);
  if (row) {
    updateManageRow(row, draft);
    const fallback = row.querySelector(".fallback");
    if (fallback) {
      fallback.textContent = (draft.name || "A").slice(0, 1).toUpperCase();
      paintFallback(fallback, draft.name || "App");
    }
  }
  manageDetailTitle.textContent = draft.name.trim() || "New app";
}

manageName.addEventListener("input", () => {
  const draft = selectedManageDraft();
  if (!draft || draft.id === NOTES_ID || draft.id === FOCUS_ID || draft.id === CALENDAR_ID) return;
  draft.name = manageName.value;
  showManageError("");
  refreshSelectedManageRow();
});

manageUrl.addEventListener("input", () => {
  const draft = selectedManageDraft();
  if (!draft || draft.id === NOTES_ID || draft.id === FOCUS_ID || draft.id === CALENDAR_ID) return;
  draft.url = manageUrl.value;
  showManageError("");
  refreshSelectedManageRow();
});

manageMode.querySelectorAll("button").forEach((button) => button.addEventListener("click", () => {
  const draft = selectedManageDraft();
  if (!draft || draft.id === NOTES_ID || draft.id === FOCUS_ID || draft.id === CALENDAR_ID) return;
  // "Keep running" is a tab-mode app that stays in one pinned tab.
  draft.keep = button.dataset.mode === "keep";
  draft.mode = draft.keep ? "tab" : button.dataset.mode;
  renderManageDetails();
  refreshSelectedManageRow();
}));

manageInRail.addEventListener("change", () => {
  const draft = selectedManageDraft();
  if (!draft || draft.id === NOTES_ID || draft.id === FOCUS_ID || draft.id === CALENDAR_ID) return;
  draft.inRail = manageInRail.checked;
  refreshSelectedManageRow();
});

manageDetailClose.addEventListener("click", () => { selectedManageId = null; renderManageList(); });

function moveSelectedManageDraft(direction) {
  const sequence = manageSequence();
  const index = sequence.findIndex((draft) => draft.id === selectedManageId);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= sequence.length) return;
  [sequence[index], sequence[next]] = [sequence[next], sequence[index]];
  applyManageOrder(sequence);
  renderManageList();
  appsList.children[next]?.querySelector(".row-select")?.focus();
}

manageMoveUp.addEventListener("click", () => moveSelectedManageDraft(-1));
manageMoveDown.addEventListener("click", () => moveSelectedManageDraft(1));

function removeManageDraft(id) {
  const index = manageDrafts.findIndex((draft) => draft.id === id);
  if (index < 0) return;
  const sequence = manageSequence();
  const sequenceIndex = sequence.findIndex((draft) => draft.id === id);
  const [draft] = sequence.splice(sequenceIndex, 1);
  deletedManageDraft = { draft, index, sequenceIndex };
  applyManageOrder(sequence);
  manageUndoText.textContent = `Removed ${draft.name.trim() || "app"}`;
  manageUndo.hidden = false;
  selectedManageId = manageDrafts[Math.min(index, manageDrafts.length - 1)]?.id ?? null;
  renderManageList();
}

manageDelete.addEventListener("click", () => removeManageDraft(selectedManageId));

manageUndoBtn.addEventListener("click", () => {
  if (!deletedManageDraft) return;
  const sequence = manageSequence();
  sequence.splice(deletedManageDraft.sequenceIndex, 0, deletedManageDraft.draft);
  applyManageOrder(sequence);
  selectedManageId = deletedManageDraft.draft.id;
  deletedManageDraft = null;
  manageUndo.hidden = true;
  renderManageList();
});

// Accepts "typefully.com" as well as a full URL; rejects anything that can't
// become a loadable http(s) address, so a typo can't create a dead tower icon.
function normalizeUrl(raw) {
  let u = (raw || "").trim();
  if (!u || u === "https://" || u === "http://") return null;
  if (!/^https?:\/\//i.test(u)) {
    if (/^[\w-]+(\.[\w-]+)+/.test(u)) u = "https://" + u;
    else return null;
  }
  try {
    const parsed = new URL(u);
    if (!/^https?:$/.test(parsed.protocol)) return null;
    if (!parsed.hostname.includes(".")) return null;
    return parsed.href;
  } catch { return null; }
}

function commitManageEdits() {
  const seen = new Set();
  const next = [];
  for (const draft of manageDrafts) {
    const name = draft.name.trim();
    const url = normalizeUrl(draft.url);
    let error = "";
    let field = "";
    if (!name) { error = "Enter an app name."; field = "name"; }
    else if (!url) { error = "Enter a valid website URL."; field = "url"; }
    else if (seen.has(url)) { error = "This website is already in your sidebar."; field = "url"; }
    if (error) {
      selectedManageId = draft.id;
      renderManageList();
      const row = [...appsList.children].find((item) => Number(item.dataset.id) === draft.id);
      row?.classList.add("invalid");
      showManageError(error, field);
      (field === "name" ? manageName : manageUrl).focus();
      manageDetails.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      return false;
    }
    seen.add(url);
    const app = { name, url, mode: draft.mode === "tab" ? "tab" : "embed", zoom: clampZoom(draft.zoom), inRail: draft.inRail !== false };
    if (app.mode === "tab" && draft.keep) app.keep = true;
    if (Number.isInteger(draft.account)) app.account = draft.account;
    next.push(app);
  }
  const prevUrl = apps[activeIndex] && apps[activeIndex].url;
  const activeDraft = manageDrafts.find((draft) => draft.originalUrl === prevUrl);
  const splitDraft = manageDrafts.find((draft) => draft.originalUrl === splitUrl);
  const prevSplitUrl = splitUrl;
  apps = next;
  const found = activeDraft ? manageDrafts.indexOf(activeDraft) : -1;
  activeIndex = found !== -1 ? found : Math.min(Math.max(activeIndex, 0), apps.length - 1);
  if (!apps[activeIndex] || apps[activeIndex].mode === "tab") {
    activeIndex = apps.findIndex((app) => app.mode === "embed");
  }
  if (splitDraft) splitUrl = normalizeUrl(splitDraft.url);
  if (splitUrl && !apps.some((app) => app.url === splitUrl && app.mode !== "tab")) {
    splitUrl = null;
  }
  if (splitUrl !== prevSplitUrl) saveSplit();
  if (notesPosition !== manageNotesPosition) {
    notesPosition = clampNotesPosition(manageNotesPosition, apps.length);
    saveNotesPosition();
  }
  if (focusPosition !== manageFocusPosition) {
    focusPosition = clampFocusPosition(manageFocusPosition, apps.length);
    saveFocusPosition();
  }
  if (calendarPosition !== manageCalendarPosition) {
    calendarPosition = clampCalendarPosition(manageCalendarPosition, apps.length);
    saveCalendarPosition();
  }
  save();
  renderTower();
  pruneFrames();
  deletedManageDraft = null;
  manageUndo.hidden = true;
  return true;
}
