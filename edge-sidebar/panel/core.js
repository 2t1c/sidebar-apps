// Shared state: default apps, storage keys, DOM references, saving, icons and accent colour.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

const DEFAULT_APPS = [
  { name: "Typefully",  url: "https://typefully.com/",     mode: "embed" },
  { name: "Messenger",  url: "https://www.messenger.com/", mode: "tab"   },
  { name: "YouTube",    url: "https://www.youtube.com/",   mode: "embed" },
  { name: "Instagram",  url: "https://www.instagram.com/", mode: "embed" },
  { name: "ChatGPT",    url: "https://chatgpt.com/",       mode: "embed" },
  { name: "Claude",     url: "https://claude.ai/",         mode: "embed" },
  { name: "Google",     url: "https://www.google.com/webhp?igu=1", mode: "embed" },
  { name: "Gemini",     url: "https://gemini.google.com/app", mode: "embed" },
  { name: "Google Tasks", url: "https://tasks.google.com/embed/?origin=https://mail.google.com&fullWidth=1", mode: "embed" },
  { name: "Calendar",   url: "https://calendar.google.com/calendar/u/0/r", mode: "embed" },
  { name: "Sheets",     url: "https://docs.google.com/spreadsheets/u/0/", mode: "embed" },
  { name: "Gmail",      url: "https://mail.google.com/",   mode: "tab"   },
  { name: "Pinterest",  url: "https://www.pinterest.com/", mode: "embed" }
];

const STORAGE_KEY   = "sidebar_apps_v7";
const ACTIVE_KEY    = "sidebar_active_v7";
const COLLAPSED_KEY = "sidebar_collapsed_v7";
const SPLIT_KEY     = "sidebar_split_v7";
const NOTES_POSITION_KEY = "sidebar_notes_position_v1";
const FOCUS_POSITION_KEY = "sidebar_focus_position_v1";
const CALENDAR_POSITION_KEY = "sidebar_task_calendar_position_v1";
const FOCUS_STATE_KEY = "sidebar_focus_state_v1";
const FOCUS_SITES_KEY = "sidebar_focus_sites_v1";
const FOCUS_SITE_TRACKING_KEY = "sidebar_focus_site_tracking_enabled_v1";
const FOCUS_BLOCKER_KEY = "sidebar_focus_blocker_v1";
const FOCUS_TASK_TARGET_KEY = "sidebar_focus_task_target_v1";
const FOCUS_DISCLOSURE_KEY = "sidebar_focus_disclosure_v1";
const NOTES_ID = "notes";
const FOCUS_ID = "focus";
const CALENDAR_ID = "task-calendar";
// Where you were INSIDE each app. Per-device, so it stays in local storage.
const FRAME_URLS_KEY = "frame_urls_v1";

// Max live iframes kept in memory at once (LRU-evicted beyond this)
const MAX_LIVE_FRAMES = 4;
const FRAME_ALLOW = "clipboard-read; clipboard-write; camera; microphone; fullscreen";
const ZOOM_MIN = 0.4;
const ZOOM_MAX = 2;
const ZOOM_STEP = 0.1;

const $ = (sel) => document.querySelector(sel);
const framesEl    = $("#frames");
const title       = $("#app-title");
const domainEl    = $("#app-domain");
const towerApps   = $("#tower-apps");
const railIndicator = $("#rail-indicator");
const railActionMenu = $("#rail-action-menu");
const railEditApp = $("#rail-edit-app");
const railPinApp = $("#rail-pin-app");
const railDeleteApp = $("#rail-delete-app");
const railLibraryBtn = $("#rail-library-btn");
const railLibraryCount = $("#rail-library-count");
const railLibrary = $("#rail-library");
const railLibraryClose = $("#rail-library-close");
const railLibrarySearch = $("#rail-library-search");
const railLibraryList = $("#rail-library-list");
const addBtn      = $("#add-btn");
const settingsBtn = $("#settings-btn");
const reloadBtn   = $("#reload-btn");
const popoutBtn   = $("#popout-btn");
const closePanelBtn = $("#close-panel-btn");
const zoomInBtn   = $("#zoom-in");
const zoomOutBtn  = $("#zoom-out");
const zoomLabel   = $("#zoom-label");
const splitBtn    = $("#split-btn");
const accountBtn  = $("#account-btn");
const accountBadge = $("#account-badge");
const moreBtn     = $("#more-btn");
const moreMenu    = $("#more-menu");
const progressEl  = $("#progress");
const emptyState  = $("#empty-state");
const peekBar     = $("#peek-bar");
const peekDomain  = $("#peek-domain");
const peekKeep    = $("#peek-keep");
const peekClose   = $("#peek-close");
const homeBtn     = $("#home-btn");
const clipBtn     = $("#clip-btn");
const focusBtn    = $("#focus-btn");
const calendarBtn = $("#task-calendar-btn");
const focusPulse  = $("#focus-pulse");
const focusView   = $("#focus-view");
const calendarView = $("#task-calendar-view");
const focusBadge  = $("#focus-badge");
const tidyBtn     = $("#tidy-btn");
const clipView    = $("#clip-view");
const noteInput   = $("#note-input");
const noteCompose = $("#note-compose");
const noteEditor = $("#note-editor");
const noteEditorBack = $("#note-editor-back");
const noteEditorDone = $("#note-editor-done");
const noteEditorTitle = $("#note-editor-title");
const noteEditorDate = $("#note-editor-date");
const noteEditorStatus = $("#note-editor-status");
const noteEditorNotebook = $("#note-editor-notebook");
const noteEditorToolbar = $("#note-editor-toolbar");
const noteEditorMore = $("#note-editor-more");
const noteEditorInsert = $("#note-editor-insert");
const noteEditorMoreActions = $("#note-editor-more-actions");
const noteEditorInsertActions = $("#note-editor-insert-actions");
const noteEditorWrite = $("#note-editor-write");
const noteEditorSource = $("#note-editor-source");
const noteEditorRich = $("#note-editor-rich");
const noteEditorInput = $("#note-editor-input");
const noteEditorImage = $("#note-editor-image");
const noteEditorImageFile = $("#note-editor-image-file");
const noteEditorClip = $("#note-editor-clip");
const noteEditorClipShelf = $("#note-editor-clip-shelf");
const clipNotebookList = $("#clip-notebook-list");
const clipNotebookNew = $("#clip-notebook-new");
const clipNotebookManage = $("#clip-notebook-manage");
const clipNotebookEditor = $("#clip-notebook-editor");
const clipNotebookName = $("#clip-notebook-name");
const clipNotebookCancel = $("#clip-notebook-cancel");
const clipNotebookActions = $("#clip-notebook-actions");
const clipNotebookRename = $("#clip-notebook-rename");
const clipNotebookDelete = $("#clip-notebook-delete");
const clipSearch  = $("#clip-search");
const clipFilters = $("#clip-filters");
const clipFilterSelect = $("#clip-filter-select");
const clipList    = $("#clip-list");
const clipEmpty   = $("#clip-empty");
const clipStatus  = $("#clip-status");
const clipWatch   = $("#clip-watch");
const clipClear   = $("#clip-clear");
const toastEl     = $("#toast");
const toastMsg    = $("#toast-msg");
const toastActions = $("#toast-actions");
const manageView  = $("#manage-view");
const topbar      = $("#topbar");
const appsList    = $("#apps-list");
const addRowBtn   = $("#add-row-btn");
const addCurrentBtn = $("#add-current-btn");
const resetBtn    = $("#reset-btn");
const manageDone  = $("#manage-done");
const manageBack  = $("#manage-back");
const rowTemplate = $("#app-row-template");
const manageCount = $("#manage-count");
const manageDetails = $("#manage-details");
const manageDetailTitle = $("#manage-detail-title");
const manageDetailClose = $("#manage-detail-close");
const manageName = $("#manage-name");
const manageUrl = $("#manage-url");
const manageMode = $("#manage-mode");
const manageInRail = $("#manage-in-rail");
const manageError = $("#manage-error");
const manageNotesInfo = $("#manage-notes-info");
const manageDelete = $("#manage-delete");
const manageMoveUp = $("#manage-move-up");
const manageMoveDown = $("#manage-move-down");
const manageUndo = $("#manage-undo");
const manageUndoText = $("#manage-undo-text");
const manageUndoBtn = $("#manage-undo-btn");
const appEl       = $("#app");
const contentEl   = $("#content");
const loadHelper  = $("#load-helper");
const helperTab   = $("#helper-tab");
const helperReload = $("#helper-reload");
const helperClose = $("#helper-close");

let apps = [];
let notesPosition = 0;
let focusPosition = 0;
let calendarPosition = 0;
let activeIndex = 0;
let splitUrl = null;      // URL of the app shown in the bottom split pane, or null
let pendingSplit = false; // split toggled on but bottom pane not chosen yet
let lastSyncedJson = "";  // guards against reacting to our own sync writes
// Peek: a temporary app shown in the panel that is NOT part of the saved list.
// It lives only in memory, so closing the panel always disposes of it.
let peekApp = null;
let peekActive = false;

// frame key (account-adjusted URL) -> last URL seen inside that frame
let frameUrls = {};
let frameUrlsDirty = false;

function sameOrigin(a, b) {
  try { return new URL(a).origin === new URL(b).origin; } catch { return false; }
}

// Ask each live frame where it currently is. Frames answer via frame-tracker.js.
function pingFrames() {
  framesEl.querySelectorAll("iframe.app-frame").forEach((f) => {
    if (f.dataset.peek === "1") return;          // peeks are never remembered
    try {
      if (f.contentWindow) {
        f.contentWindow.postMessage({ __sidebarApps: "ping", key: f.dataset.url }, "*");
      }
    } catch {}
  });
}

window.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || d.__sidebarApps !== "url" || typeof d.href !== "string" || !d.key) return;
  let f = null;
  try { f = framesEl.querySelector('iframe[data-url="' + CSS.escape(d.key) + '"]'); } catch {}
  if (!f || f.dataset.peek === "1") return;
  // Only remember somewhere still inside the same site — not an OAuth detour.
  if (!sameOrigin(d.href, d.key)) return;
  if (frameUrls[d.key] === d.href) return;
  frameUrls[d.key] = d.href;
  frameUrlsDirty = true;
});

function flushFrameUrls() {
  if (!frameUrlsDirty) return;
  frameUrlsDirty = false;
  chrome.storage.local.set({ [FRAME_URLS_KEY]: frameUrls }).catch(() => {});
}

setInterval(pingFrames, 3000);
setInterval(flushFrameUrls, 5000);

// The app the chrome (zoom, account, reload, popout) should act on.
function currentApp() { return peekActive && peekApp ? peekApp : apps[activeIndex]; }

// Tell the background this panel is open (port disconnect = panel closed).
// Page ribbons hide while the panel is open so there's only ever one strip.
// The background service worker can be asleep or mid-restart when we connect,
// so: always check lastError on disconnect (else the console warns) and
// reconnect with a retry cap — that keeps ribbon-hide state correct across
// background restarts.
let statePortRetries = 0;
let panelWindowId = null;
let statePortAlive = false;

function connectStatePort() {
  if (!chrome.runtime?.id) return; // extension reloaded out from under us
  let port;
  try {
    port = chrome.runtime.connect({ name: "sidepanel" });
  } catch {
    statePortAlive = false;
    if (++statePortRetries <= 20) setTimeout(connectStatePort, 1000);
    return;
  }
  statePortAlive = true;
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // read it — silences "Unchecked runtime.lastError"
    statePortAlive = false;
    if (++statePortRetries <= 20) setTimeout(connectStatePort, 500);
  });
  chrome.windows.getCurrent().then((w) => {
    statePortRetries = 0; // connected and usable — reset the retry budget
    panelWindowId = w.id;
    try { port.postMessage({ type: "hello", windowId: w.id }); } catch {}
  }).catch(() => {});
}

connectStatePort();

// If the retry budget ran out (background was down a long time), revive on
// interaction rather than staying disconnected forever.
function reviveStatePort() {
  if (statePortAlive || !chrome.runtime?.id) return;
  statePortRetries = 0;
  connectStatePort();
}
window.addEventListener("focus", reviveStatePort);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) reviveStatePort();
});

// Close the column, leaving the page ribbon. Announce the close FIRST so the
// ribbon reappears the instant the column goes away, then close ourselves.
function closePanel() {
  pingFrames();          // one last position check
  setTimeout(flushFrameUrls, 60);
  // Note: the page ribbon can only exist on http/https pages. On browser-
  // internal pages (edge://, new tab, PDFs) closing leaves no ribbon — the
  // panel's width is browser-controlled, so an in-panel "collapsed" fallback
  // just shows an empty wide column, which is worse. Reopen via toolbar icon
  // or Option+< there.
  const done = () => window.close();
  try {
    chrome.runtime.sendMessage({ type: "panelClosing", windowId: panelWindowId }).then(done, done);
    setTimeout(done, 150); // fallback if the message stalls
  } catch {
    done();
  }
}

function clampZoom(z) {
  const n = Number(z);
  if (!Number.isFinite(n)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(n * 10) / 10));
}

function normalizeApp(a) {
  // Legacy "wide" mode becomes embed at 75% zoom
  let mode = ["embed", "tab"].includes(a.mode) ? a.mode : "embed";
  let zoom = clampZoom(a.zoom ?? 1);
  if (a.mode === "wide") { mode = "embed"; zoom = 0.75; }
  const app = { name: a.name || "App", url: a.url || "about:blank", mode, zoom, inRail: a.inRail !== false };
  if (mode === "tab" && a.keep) app.keep = true; // "Keep running": one pinned tab that outlives the sidebar
  if (Number.isInteger(a.account) && a.account >= 0 && a.account <= 9) app.account = a.account;
  return app;
}

// Existing app lists keep their membership. Only the legacy Google search URL
// is upgraded; DEFAULT_APPS seeds a list on first install, never after removal.
function migrateApps(list) {
  let changed = false;
  const next = list.map((a) => {
    if (/^https?:\/\/(www\.)?google\.com\/?$/i.test(a.url.trim())) {
      changed = true;
      return { ...a, url: "https://www.google.com/webhp?igu=1" };
    }
    return a;
  });
  return { next, changed };
}

// The app list lives in storage.sync so the tower follows your browser profile
// across machines. Per-device state (which app is open, collapsed, split, zoom
// target) stays in storage.local. If sync is unavailable or over quota, we fall
// back to local so nothing is ever lost.
// storage.sync allows only ~120 writes/minute; zoom clicks and drags can easily
// exceed that and start failing silently. Coalesce writes behind a short timer
// and always flush before the panel goes away.
let syncTimer = null;
let syncDirty = false;

async function flushApps() {
  clearTimeout(syncTimer);
  syncTimer = null;
  if (!syncDirty) return;
  syncDirty = false;
  const snapshot = apps.slice();
  try {
    await chrome.storage.sync.set({ [STORAGE_KEY]: snapshot });
    lastSyncedJson = JSON.stringify(snapshot);
  } catch (e) {
    console.error("sync save failed, using local:", e);
    chrome.storage.local.set({ [STORAGE_KEY]: snapshot }).catch(() => {});
  }
}

function saveApps() {
  syncDirty = true;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(flushApps, 500);
}

function save() {
  // activeIndex is per-device and storage.local has no write-rate quota
  chrome.storage.local.set({ [ACTIVE_KEY]: activeIndex }).catch(() => {});
  saveApps();
}

function clampNotesPosition(value, count = apps.length) {
  return Number.isInteger(value) ? Math.max(0, Math.min(value, count)) : count;
}

function saveNotesPosition() {
  const value = clampNotesPosition(notesPosition);
  notesPosition = value;
  chrome.storage.local.set({ [NOTES_POSITION_KEY]: value }).catch(() => {});
  chrome.storage.sync.set({ [NOTES_POSITION_KEY]: value }).catch(() => {});
}

function clampFocusPosition(value, count = apps.length) {
  return Number.isInteger(value) ? Math.max(0, Math.min(value, count + 1)) : count + 1;
}

function saveFocusPosition() {
  focusPosition = clampFocusPosition(focusPosition);
  chrome.storage.local.set({ [FOCUS_POSITION_KEY]: focusPosition }).catch(() => {});
  chrome.storage.sync.set({ [FOCUS_POSITION_KEY]: focusPosition }).catch(() => {});
}

function clampCalendarPosition(value, count = apps.length) {
  return Number.isInteger(value) ? Math.max(0, Math.min(value, count + 2)) : count + 2;
}

function saveCalendarPosition() {
  calendarPosition = clampCalendarPosition(calendarPosition);
  chrome.storage.local.set({ [CALENDAR_POSITION_KEY]: calendarPosition }).catch(() => {});
  chrome.storage.sync.set({ [CALENDAR_POSITION_KEY]: calendarPosition }).catch(() => {});
}

// Notes position counts website apps before it (the existing synced format).
// Focus position counts entries after Notes is inserted. Task calendar counts
// entries after both older built-ins, preserving existing saved rail order.
function orderedEntries(websites = apps, notesAt = notesPosition, focusAt = focusPosition, calendarAt = calendarPosition) {
  const sequence = websites.slice();
  sequence.splice(clampNotesPosition(notesAt, websites.length), 0, NOTES_ID);
  sequence.splice(clampFocusPosition(focusAt, websites.length), 0, FOCUS_ID);
  sequence.splice(clampCalendarPosition(calendarAt, websites.length), 0, CALENDAR_ID);
  return sequence;
}

// Never lose a pending write when the panel closes or the window goes away
window.addEventListener("pagehide", () => {
  // Last chance before the panel is torn down
  if (frameUrlsDirty) {
    frameUrlsDirty = false;
    chrome.storage.local.set({ [FRAME_URLS_KEY]: frameUrls }).catch(() => {});
  }
  if (!syncDirty) return;
  syncDirty = false;
  chrome.storage.sync.set({ [STORAGE_KEY]: apps.slice() }).catch(() => {});
});

function saveSplit() {
  chrome.storage.local.set({ [SPLIT_KEY]: splitUrl });
}

// Site's own favicon first (distinguishes docs/calendar/gemini.google.com, which
// the Google s2 service collapses into one generic "G"), then s2 as fallback.
// Stable hue per app name, so a missing favicon still looks designed and
// never changes colour between renders.
function hueForName(name) {
  let hash = 0;
  const str = String(name || "?");
  for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  return hash % 360;
}

function paintFallback(el, name) {
  const hue = hueForName(name);
  el.style.background = `hsl(${hue} 52% 46%)`;
  el.style.color = "#fff";
}

// Icons are resolved and cached by the background worker (multi-source, with
// validation) — the panel just asks for one.
function applyResolvedIcon(plate, url) {
  chrome.runtime.sendMessage({ type: "getIcon", url })
    .then((r) => {
      const icon = (r && r.icon) || null;
      if (icon || !iconData.has(url)) iconData.set(url, icon);
      if (currentApp()?.url === url && clipView.hidden) updateAccent();
      if (!icon || !plate.isConnected) return;
      plate.textContent = "";
      const img = document.createElement("img");
      img.src = icon;
      img.alt = "";
      plate.appendChild(img);
    })
    .catch(() => {
      if (!iconData.has(url)) iconData.set(url, null);
      if (currentApp()?.url === url && clipView.hidden) updateAccent();
    });
}

// The current app's favicon gently tints the panel chrome. Monochrome icons
// keep the house blue; the built-in Notes item has a fixed violet accent.
const iconData = new Map();
const accentCache = new Map();
// Built-in views use the theme accent so contrast holds in light and dark.
const themeAccent = () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#f3c76f";
let accentToken = 0;

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  let h = 0, s = 0;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}

async function accentFromIcon(dataUrl) {
  if (accentCache.has(dataUrl)) return accentCache.get(dataUrl);
  let color = null;
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const size = 24;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, size, size);
    const pixels = ctx.getImageData(0, 0, size, size).data;
    const buckets = Array.from({ length: 24 }, () => ({ weight: 0, hue: 0, saturation: 0 }));
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 140) continue;
      const [h, s, l] = rgbToHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
      if (s < 0.28 || l < 0.14 || l > 0.9) continue;
      const weight = s * (1 - Math.abs(l - 0.5));
      const bucket = buckets[Math.floor(h / 15) % 24];
      bucket.weight += weight;
      bucket.hue += h * weight;
      bucket.saturation += s * weight;
    }
    const best = buckets.reduce((winner, bucket) => bucket.weight > (winner?.weight || 0) ? bucket : winner, null);
    if (best && best.weight > 1.2) {
      const hue = Math.round(best.hue / best.weight);
      const saturation = Math.round(Math.min(0.88, Math.max(0.62, best.saturation / best.weight)) * 100);
      color = `hsl(${hue} ${saturation}% 64%)`;
    }
  } catch {}
  accentCache.set(dataUrl, color);
  return color;
}

// True while a built-in view (Clipboard, Focus, Calendar, Listen, Workspaces) covers the apps.
function builtInViewOpen() {
  return !clipView.hidden || !focusView.hidden || !calendarView.hidden ||
    !document.getElementById("listen-view").hidden || !document.getElementById("workspaces-view").hidden;
}

async function updateAccent() {
  const token = ++accentToken;
  let color = themeAccent();
  if (!builtInViewOpen()) {
    const app = currentApp();
    if (app && app.mode !== "tab" && iconData.has(app.url)) {
      const icon = iconData.get(app.url);
      color = icon ? (await accentFromIcon(icon)) || themeAccent()
                   : `hsl(${hueForName(app.name || app.url)} 70% 64%)`;
    }
  }
  if (token === accentToken) document.documentElement.style.setProperty("--app-accent", color);
}

function domainOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}
