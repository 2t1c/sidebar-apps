// Quick switcher (⌘K / Ctrl+K): jump to any app, built-in tool, note or task, or run a common action.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

const switcherEl = $("#switcher");
const switcherInput = $("#switcher-input");
const switcherList = $("#switcher-list");
const switcherEmpty = $("#switcher-empty");
const SWITCHER_LIMIT = 30;
let switcherResults = [];
let switcherIndex = 0;
let switcherNotes = [];
let switcherArticles = [];
let switcherTabs = [];
let switcherTile = { active: false };
let switcherComposing = false;
let switcherReturnFocus = null;

const SWITCHER_GLYPHS = {
  note: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h4"/>',
  task: '<circle cx="12" cy="12" r="8"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  action: '<path d="M9 18 15 12 9 6"/>',
};

// Case- and accent-insensitive, so "tieng viet" finds "Tiếng Việt".
function foldText(text) {
  return String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[đĐ]/g, "d").toLowerCase();
}

// Higher is better; -1 means no match. Prefix beats word start beats substring beats scattered letters.
// One or two letters only match the start of a word, so short queries stay precise.
function switcherScore(query, text) {
  const q = foldText(query).trim();
  if (!q) return 0;
  const t = foldText(text);
  if (t.startsWith(q)) return 400 - t.length;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = t.search(new RegExp(`(^|[\\s·/._-])${escaped}`));
  if (word >= 0) return 300 - word;
  if (q.length < 3) return -1;
  const at = t.indexOf(q);
  if (at >= 0) return 200 - at;
  let i = 0;
  for (const ch of t) { if (ch === q[i]) i++; if (i === q.length) return 100 - t.length; }
  return -1;
}

function switcherToolIcon(buttonId) {
  const svg = document.querySelector(`#${buttonId} svg`);
  return svg ? svg.cloneNode(true) : null;
}

function switcherCandidates() {
  const items = [];
  apps.forEach((app, index) => items.push({
    kind: "App", title: app.name || domainOf(app.url), hint: app.mode === "tab" ? (app.keep ? "Keeps running in a pinned tab" : "Opens in a tab") : domainOf(app.url),
    app, run: () => open(index),
  }));
  items.push({ kind: "Tool", title: "Clipboard & notes", icon: () => switcherToolIcon("clip-btn"), run: () => openClip() });
  items.push({ kind: "Tool", title: "Focus", icon: () => switcherToolIcon("focus-btn"), run: () => openFocus() });
  items.push({ kind: "Tool", title: "Task calendar", icon: () => switcherToolIcon("task-calendar-btn"), run: () => openCalendar() });
  items.push({ kind: "Tool", title: "Listen", icon: () => switcherToolIcon("listen-btn"), run: () => openListen() });
  if (typeof openReadingDashboard === "function") items.push({ kind: "Tool", title: "Reading dashboard", hint: "This week, milestones, highlights to revisit", glyph: "action", run: () => openReadingDashboard() });
  items.push({ kind: "Action", title: "Listen to this tab", glyph: "action", run: () => listenToCurrentTab("page") });
  items.push({ kind: "Action", title: "Save this tab", hint: "Offline copy to read or listen to later, nothing plays", glyph: "action", run: () => listenToCurrentTab("save") });
  if (listenState && listenState.total) {
    items.push({ kind: "Action", title: listenState.playing ? "Pause listening" : "Resume listening", glyph: "action",
      run: () => listenSend({ type: "listenCommand", cmd: "toggle" }) });
  }
  // Split screen: one stable window, one swap window (tile.js in the worker).
  const tile = (op, extra = {}) => chrome.runtime.sendMessage({ type: "tile", op, windowId: panelWindowId, ...extra }).catch(() => {});
  if (!switcherTile.active) {
    items.push({ kind: "Action", title: "Split screen: keep this tab stable", glyph: "action", run: () => tile("start") });
  } else {
    items.push({ kind: "Action", title: "Split: next tab on the swap side", glyph: "action", run: () => tile("next") });
    items.push({ kind: "Action", title: "Split: previous tab on the swap side", glyph: "action", run: () => tile("prev") });
    items.push({ kind: "Action", title: "Split: make the swap tab stable", glyph: "action", run: () => tile("exchange") });
    items.push({ kind: "Action", title: "Split: switch sides", glyph: "action", run: () => tile("flip") });
    items.push({ kind: "Action", title: switcherTile.follow ? "Split: stop sending clicked tabs to the swap side" : "Split: send clicked tabs to the swap side",
      glyph: "action", run: () => tile("follow", { on: !switcherTile.follow }) });
    items.push({ kind: "Action", title: "End split screen", glyph: "action", run: () => tile("end") });
  }
  for (const tab of switcherTabs) {
    items.push({ kind: "Tab", title: tab.title || domainOf(tab.url), hint: switcherTile.active ? "Show on the swap side" : `Split screen with ${domainOf(tab.url)}`,
      glyph: "action", searchOnly: true, run: () => tile(switcherTile.active ? "show" : "start", { tabId: tab.id }) });
  }
  if (typeof workspaceSwitcherItems === "function") items.push(...workspaceSwitcherItems());
  if (typeof projectSwitcherItems === "function") items.push(...projectSwitcherItems());
  items.push({ kind: "Action", title: `Focus: ${focusPrimary.textContent}`, glyph: "action", run: () => focusPrimary.click() });
  items.push({ kind: "Action", title: "Show the introduction", hint: "A one-minute look around", glyph: "action", run: () => startIntro() });
  items.push({ kind: "Action", title: "New note", glyph: "action", run: async () => { await openClip(); startFullNote(); } });
  items.push({ kind: "Action", title: "Plan a task", glyph: "action", run: async () => { await openFocus(); $("#today-quick-input").focus(); } });
  if (typeof openReflection === "function") items.push({ kind: "Action", title: "Wrap up the day: reflect and plan tomorrow", glyph: "action", run: () => openReflection() });
  items.push({ kind: "Action", title: "Tidy tabs", glyph: "action", run: () => tidyTabs() });
  items.push({ kind: "Action", title: "Back up notes now", glyph: "action", run: () => backupNotes() });
  items.push({ kind: "Action", title: "Restore notes from a backup", glyph: "action", run: async () => { await openClip(); $("#notes-restore").click(); } });
  items.push({ kind: "Action", title: "Manage apps", glyph: "action", run: () => showManage() });
  items.push({ kind: "Action", title: "Collapse to ribbon", glyph: "action", run: () => closePanel() });
  for (const note of switcherNotes) {
    const summary = NoteMarkdown.summarize(note.text);
    items.push({ kind: "Note", title: summary.title || "Untitled note", hint: summary.excerpt || "", glyph: "note", searchOnly: true,
      run: async () => { await openClip(); openNoteEditor(note); } });
  }
  for (const article of switcherArticles) {
    items.push({ kind: "Article", title: article.title, hint: article.archivedAt ? [article.site, "Archived"].filter(Boolean).join(" · ") : article.site, glyph: "action", searchOnly: true,
      run: () => listenSend({ type: "listenQueue", op: "play", id: article.id }) });
  }
  for (const task of TaskCalendarModel.openTasks(taskCalendarState)) {
    const block = TaskCalendarModel.timeblock(task);
    const when = task.scheduledDate ? taskDayLabel(task.scheduledDate) + (block ? ` · ${block.startTime}` : "") : "Unscheduled";
    items.push({ kind: "Task", title: task.title, hint: when, glyph: "task", searchOnly: true, run: async () => {
      if (task.scheduledDate) {
        await openCalendar();
        taskSelectedDay = task.scheduledDate;
        renderTaskCalendar();
        showTaskEditor("calendar", task.id);
      } else {
        await openFocus();
        showTaskEditor("focus", task.id);
      }
    } });
  }
  return items;
}

const SWITCHER_KIND_ORDER = { App: 0, Tool: 1, Workspace: 2, Note: 3, Task: 4, Article: 5, Tab: 6, Action: 7 };

function renderSwitcher() {
  const query = switcherInput.value;
  const scored = [];
  for (const item of switcherCandidates()) {
    if (!query.trim()) { if (!item.searchOnly) scored.push({ item, score: 0 }); continue; }
    const score = Math.max(switcherScore(query, item.title), switcherScore(query, item.hint) - 150);
    if (score >= 0) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score || SWITCHER_KIND_ORDER[a.item.kind] - SWITCHER_KIND_ORDER[b.item.kind]);
  switcherResults = scored.slice(0, SWITCHER_LIMIT).map((entry) => entry.item);
  switcherIndex = Math.min(switcherIndex, Math.max(0, switcherResults.length - 1));
  switcherList.replaceChildren(...switcherResults.map((item, index) => {
    const row = document.createElement("li");
    row.id = `switcher-option-${index}`;
    row.className = "switcher-row";
    row.setAttribute("role", "option");
    const icon = document.createElement("span");
    icon.className = "switcher-icon";
    if (item.app) {
      icon.classList.add("letter");
      icon.textContent = (item.app.name || "?").trim().charAt(0).toUpperCase();
      applyResolvedIcon(icon, item.app.url);
    } else {
      const svg = item.icon ? item.icon() : null;
      if (svg) icon.appendChild(svg);
      else icon.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SWITCHER_GLYPHS[item.glyph] || ""}</svg>`;
    }
    const text = document.createElement("span");
    text.className = "switcher-text";
    const name = document.createElement("span");
    name.className = "switcher-title";
    name.textContent = item.title;
    text.appendChild(name);
    if (item.hint) {
      const hint = document.createElement("span");
      hint.className = "switcher-hint";
      hint.textContent = item.hint;
      text.appendChild(hint);
    }
    const kind = document.createElement("span");
    kind.className = "switcher-kind";
    kind.textContent = item.kind;
    row.append(icon, text, kind);
    row.addEventListener("pointermove", () => { if (switcherIndex !== index) { switcherIndex = index; markSwitcherSelection(); } });
    row.addEventListener("click", () => runSwitcherItem(index));
    return row;
  }));
  switcherEmpty.hidden = switcherResults.length > 0;
  markSwitcherSelection();
}

function markSwitcherSelection() {
  [...switcherList.children].forEach((row, index) => row.setAttribute("aria-selected", String(index === switcherIndex)));
  const current = switcherList.children[switcherIndex];
  if (current) { switcherInput.setAttribute("aria-activedescendant", current.id); current.scrollIntoView({ block: "nearest" }); }
  else switcherInput.removeAttribute("aria-activedescendant");
}

async function openSwitcher() {
  if (!switcherEl.hidden) { switcherInput.select(); return; }
  switcherReturnFocus = document.activeElement;
  try { switcherNotes = (await ClipDB.all()).filter((item) => item.kind === "note"); } catch { switcherNotes = []; }
  try { switcherArticles = (await chrome.storage.local.get(ListenModel.QUEUE_KEY))[ListenModel.QUEUE_KEY] || []; } catch { switcherArticles = []; }
  try { switcherTile = (await chrome.runtime.sendMessage({ type: "tileState" }))?.state || { active: false }; } catch { switcherTile = { active: false }; }
  try {
    // Split on: the stable window's other tabs (the deck). Split off: this window's other tabs.
    const windowId = switcherTile.active ? switcherTile.stableWindowId : panelWindowId;
    const tabs = windowId != null ? await chrome.tabs.query({ windowId }) : [];
    switcherTabs = tabs.filter((tab) => !tab.active && tab.id !== switcherTile.stableTabId && /^https?:/.test(tab.url || ""));
  } catch { switcherTabs = []; }
  switcherInput.value = "";
  switcherIndex = 0;
  switcherEl.hidden = false;
  renderSwitcher();
  switcherInput.focus();
}

function closeSwitcher(restoreFocus = true) {
  if (switcherEl.hidden) return;
  switcherEl.hidden = true;
  if (restoreFocus && switcherReturnFocus?.isConnected) switcherReturnFocus.focus();
  switcherReturnFocus = null;
}

async function runSwitcherItem(index) {
  const item = switcherResults[index];
  if (!item) return;
  closeSwitcher(false);
  try { await item.run(); } catch { toast("Couldn't open that"); }
}

// Capture phase, so views that handle their own keys can't swallow ⌘K.
document.addEventListener("keydown", (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
  event.preventDefault();
  event.stopPropagation();
  if (switcherEl.hidden) openSwitcher(); else closeSwitcher();
}, true);

switcherInput.addEventListener("compositionstart", () => { switcherComposing = true; });
switcherInput.addEventListener("compositionend", () => { switcherComposing = false; });
switcherInput.addEventListener("input", () => { switcherIndex = 0; renderSwitcher(); });
switcherInput.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229 || switcherComposing) return;
  const count = switcherResults.length;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (count) { switcherIndex = (switcherIndex + (event.key === "ArrowDown" ? 1 : -1) + count) % count; markSwitcherSelection(); }
  } else if (event.key === "Enter") {
    event.preventDefault();
    runSwitcherItem(switcherIndex);
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeSwitcher();
  } else return;
  event.stopPropagation();
});
switcherEl.addEventListener("pointerdown", (event) => { if (event.target === switcherEl) closeSwitcher(); });
$("#switcher-btn").addEventListener("click", () => openSwitcher());

// The "Open quick switcher" browser shortcut lands here.
async function consumeSwitcherRequest() {
  let data = {};
  try { data = await chrome.storage.local.get(["sidebar_open_switcher"]); } catch {}
  const at = data && data.sidebar_open_switcher;
  if (!at) return;
  chrome.storage.local.remove("sidebar_open_switcher").catch(() => {});
  if (Date.now() - at < 15000) openSwitcher();
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.sidebar_open_switcher?.newValue) consumeSwitcherRequest();
});
