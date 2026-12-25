// Startup: queued right-click actions, appearance setting, loading saved state.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

// --- Right-click "Add to Sidebar Apps" queue ------------------------------
async function handlePendingAdd() {
  const data = await chrome.storage.local.get(["sidebar_pending_add"]);
  const p = data["sidebar_pending_add"];
  if (!p || !p.url) return false;
  await chrome.storage.local.remove("sidebar_pending_add");
  let idx = apps.findIndex((a) => a.url === p.url);
  if (idx === -1) {
    apps.push(normalizeApp({ name: p.name, url: p.url, mode: "embed" }));
    idx = apps.length - 1;
  }
  renderTower();
  open(idx); // open() saves the list + active index
  return true;
}

// An existing app queued by a page-ribbon click (written by background.js).
// Value is {url, t} (t makes repeat clicks unique); tolerate a bare string too.
async function handlePendingOpen() {
  const data = await chrome.storage.local.get(["sidebar_pending_open"]);
  const p = data["sidebar_pending_open"];
  const url = typeof p === "string" ? p : p && p.url;
  if (!url) return false;
  await chrome.storage.local.remove("sidebar_pending_open");
  const idx = apps.findIndex((a) => a.url === url);
  if (idx === -1) return false;
  open(idx);
  return true;
}

async function handleManageAction() {
  const data = await chrome.storage.local.get(["sidebar_manage_action"]);
  const request = data.sidebar_manage_action;
  if (!request || !request.url) return false;
  await chrome.storage.local.remove("sidebar_manage_action");
  showManage();
  if (request.url === NOTES_ID || request.url === FOCUS_ID || request.url === CALENDAR_ID) selectManageApp(request.url);
  else {
    const draft = manageDrafts.find((app) => app.originalUrl === request.url);
    if (draft) {
      if (request.action === "delete") removeManageDraft(draft.id);
      else selectManageApp(draft.id);
    } else toast("That app is no longer in your sidebar.");
  }
  return true;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes["sidebar_pending_add"] && changes["sidebar_pending_add"].newValue) {
    handlePendingAdd();
  }
  if (changes["sidebar_pending_open"] && changes["sidebar_pending_open"].newValue) {
    handlePendingOpen();
  }
  if (changes["sidebar_peek"] && changes["sidebar_peek"].newValue) {
    consumePeek();
  }
  if (changes["sidebar_manage_action"] && changes["sidebar_manage_action"].newValue) {
    handleManageAction();
  }
});

// Another machine (or window) changed the synced app list — adopt it live.
// Skipped while the manage view is open so it can't clobber in-progress edits.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" || !changes[STORAGE_KEY]) return;
  const incoming = changes[STORAGE_KEY].newValue;
  if (!Array.isArray(incoming)) return;
  const json = JSON.stringify(incoming.map(normalizeApp));
  if (json === lastSyncedJson) return; // our own write echoing back
  if (!manageView.hidden) return;
  lastSyncedJson = json;
  const prevUrl = apps[activeIndex] && apps[activeIndex].url;
  apps = incoming.map(normalizeApp);
  const found = prevUrl ? apps.findIndex((a) => a.url === prevUrl) : -1;
  activeIndex = found !== -1 ? found : Math.min(Math.max(activeIndex, 0), apps.length - 1);
  if (!apps[activeIndex] || apps[activeIndex].mode === "tab") {
    activeIndex = apps.findIndex((app) => app.mode === "embed");
  }
  renderTower();
  pruneFrames();
  updateEmptyState();
  updateAccent();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" || !changes[NOTES_POSITION_KEY] || !manageView.hidden) return;
  const incoming = changes[NOTES_POSITION_KEY].newValue;
  if (!Number.isInteger(incoming) || incoming === notesPosition) return;
  notesPosition = clampNotesPosition(incoming);
  renderTower();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" || !changes[FOCUS_POSITION_KEY] || !manageView.hidden) return;
  const incoming = changes[FOCUS_POSITION_KEY].newValue;
  if (!Number.isInteger(incoming) || incoming === focusPosition) return;
  focusPosition = clampFocusPosition(incoming);
  renderTower();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" || !changes[CALENDAR_POSITION_KEY] || !manageView.hidden) return;
  const incoming = changes[CALENDAR_POSITION_KEY].newValue;
  if (!Number.isInteger(incoming) || incoming === calendarPosition) return;
  calendarPosition = clampCalendarPosition(incoming);
  renderTower();
});

// --- Boot -----------------------------------------------------------------
document.getElementById("manage-version").textContent = `Sidebar Apps ${chrome.runtime.getManifest?.().version || ""}`.trim();
// Appearance: Auto follows the system; Light and Dark pin a theme. The choice is
// mirrored to storage so the page ribbons follow it too.
const THEME_PREF_KEY = "sidebar_theme_pref";
const themePrefControl = document.getElementById("theme-pref");

function showThemePref() {
  const pref = document.documentElement.dataset.themePref || "system";
  for (const button of themePrefControl.querySelectorAll("button")) {
    const on = button.dataset.pref === pref;
    button.classList.toggle("on", on);
    button.setAttribute("aria-pressed", String(on));
  }
}

themePrefControl.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-pref]");
  if (!button) return;
  const pref = button.dataset.pref;
  try {
    if (pref === "system") localStorage.removeItem(SidebarTheme.key);
    else localStorage.setItem(SidebarTheme.key, pref);
  } catch {}
  SidebarTheme.apply();
  showThemePref();
  updateAccent();
  chrome.storage.local.set({ [THEME_PREF_KEY]: pref }).catch(() => {});
});
// Another sidebar window or a system appearance change re-themes this one.
window.addEventListener("storage", (event) => {
  if (event.key === SidebarTheme.key || event.key === null) { showThemePref(); updateAccent(); }
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => updateAccent());
window.addEventListener("focus", () => { showThemePref(); updateAccent(); });
showThemePref();
// Whatever changes the theme (this control, another window, the system), the panel repaints in one
// step: colour transitions are held for that frame (html.theme-switching in sidepanel.css).
new MutationObserver((records) => {
  if (records.every((r) => r.oldValue === document.documentElement.dataset.theme)) return; // re-applied, not changed
  document.documentElement.classList.add("theme-switching");
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove("theme-switching")));
}).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"], attributeOldValue: true });
chrome.storage.local.set({ [THEME_PREF_KEY]: document.documentElement.dataset.themePref || "system" }).catch(() => {});

async function load() {
  const data = await chrome.storage.local.get([STORAGE_KEY, ACTIVE_KEY, SPLIT_KEY, FRAME_URLS_KEY, NOTES_POSITION_KEY, FOCUS_POSITION_KEY, CALENDAR_POSITION_KEY, TaskCalendarModel.STORAGE_KEY, FOCUS_TASK_TARGET_KEY, FOCUS_STATE_KEY, FOCUS_SITES_KEY, FOCUS_SITE_TRACKING_KEY, FOCUS_BLOCKER_KEY, FOCUS_DISCLOSURE_KEY]);
  taskCalendarState = TaskCalendarModel.normalize(data[TaskCalendarModel.STORAGE_KEY]);
  focusTaskTargetId = data[FOCUS_TASK_TARGET_KEY] || null;
  focusState = FocusModel.normalize(data[FOCUS_STATE_KEY]);
  restoreFocusDisclosures(data[FOCUS_DISCLOSURE_KEY]);
  // Preserve the selected task for a round started before task pinning existed.
  if (data[FOCUS_STATE_KEY]?.focus && !Object.hasOwn(data[FOCUS_STATE_KEY].focus, "taskId") && focusRoundInProgress()) {
    focusState.focus.taskId = focusTaskTargetId;
  }
  focusSitesState = data[FOCUS_SITES_KEY] || { version: 1, days: {}, active: null };
  focusSitesEnabled = data[FOCUS_SITE_TRACKING_KEY] !== false;
  focusBlockerConfig = FocusBlockerModel.normalizeConfig(data[FOCUS_BLOCKER_KEY]);
  frameUrls = (data && data[FRAME_URLS_KEY]) || {};
  // Retired state — purge it so a panel saved as "collapsed" isn't stuck.
  chrome.storage.local.remove(COLLAPSED_KEY).catch(() => {});
  appEl.classList.remove("collapsed");

  // Prefer the synced list; first run on this version seeds it from local
  let syncList = null;
  let syncNotesPosition = null;
  let syncFocusPosition = null;
  let syncCalendarPosition = null;
  try {
    const s = await chrome.storage.sync.get([STORAGE_KEY, NOTES_POSITION_KEY, FOCUS_POSITION_KEY, CALENDAR_POSITION_KEY]);
    syncList = s[STORAGE_KEY] || null;
    syncNotesPosition = s[NOTES_POSITION_KEY];
    syncFocusPosition = s[FOCUS_POSITION_KEY];
    syncCalendarPosition = s[CALENDAR_POSITION_KEY];
  } catch {}
  introFirstRun = !syncList && !data[STORAGE_KEY];
  const seedFromLocal = !syncList && !!data[STORAGE_KEY];
  apps = (syncList || data[STORAGE_KEY] || DEFAULT_APPS.slice()).map(normalizeApp);
  lastSyncedJson = JSON.stringify(apps);

  const migrated = migrateApps(apps);
  if (migrated.changed) apps = migrated.next;
  notesPosition = clampNotesPosition(syncNotesPosition ?? data[NOTES_POSITION_KEY]);
  focusPosition = clampFocusPosition(syncFocusPosition ?? data[FOCUS_POSITION_KEY]);
  calendarPosition = clampCalendarPosition(syncCalendarPosition ?? data[CALENDAR_POSITION_KEY]);
  if (migrated.changed || seedFromLocal || !syncList) { saveApps(); await flushApps(); }

  const savedSplit = data[SPLIT_KEY];
  if (savedSplit && apps.some((a) => a.url === savedSplit && a.mode !== "tab")) {
    splitUrl = savedSplit;
  }

  const saved = data[ACTIVE_KEY];
  activeIndex = saved === -1 ? -1 : Math.min(saved ?? 0, apps.length - 1);
  if (activeIndex >= 0 && (!apps[activeIndex] || apps[activeIndex].mode === "tab")) {
    activeIndex = apps.findIndex((app) => app.mode === "embed");
  }
  renderTower();
  renderFocus();
  renderFocusTasks();
  renderTaskCalendar();
  reconcileTaskSessions();

  // A peek or right-click add takes priority over restoring the previous app
  if (await handleManageAction()) {
    const app = apps[activeIndex];
    title.textContent = app ? app.name : "Sidebar Apps";
    domainEl.textContent = app ? appSubtitle(app.name, app.url) : "";
    updateEmptyState();
    return;
  }
  if (await consumePeek()) return;
  if (await handlePendingAdd()) return;
  if (await handlePendingOpen()) return;

  if (apps[activeIndex]) open(activeIndex);
  else {
    title.textContent = "Sidebar Apps";
    domainEl.textContent = "";
  }
  updateEmptyState();
}

load().then(() => {
  checkClipBadge();
  const asked = [consumeClipRequest(), consumeFocusRequest(), consumeCalendarRequest(), consumeSwitcherRequest(), consumeListenRequest()];
  if (typeof copyworkConsumeOpen === "function") asked.push(copyworkConsumeOpen());
  return Promise.allSettled(asked);
}).then(bootIntro);

// While a built-in view (Notes, Today, Listen, calendar, workspaces, settings) covers the apps, the app
// frames underneath are inert: a site still loading behind Notes can't take the cursor while you type.
(() => {
  const views = ["#clip-view", "#focus-view", "#task-calendar-view", "#listen-view", "#workspaces-view", "#manage-view"].map((s) => $(s)).filter(Boolean);
  const sync = () => { framesEl.inert = views.some((v) => !v.hidden); };
  const watch = new MutationObserver(sync);
  for (const v of views) watch.observe(v, { attributes: true, attributeFilter: ["hidden"] });
  sync();
})();
