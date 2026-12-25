// Panel shell: keyboard navigation, overflow menu, loading bar, empty state, open/switch, topbar buttons.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

// --- Keyboard navigation --------------------------------------------------
// Arrow keys move between apps. Tab-mode apps are skipped: they open a browser
// tab rather than changing what the panel shows.
function cycleApp(dir) {
  const n = apps.length;
  if (!n) return;
  let i = activeIndex >= 0 ? activeIndex : (dir > 0 ? -1 : 0);
  for (let step = 0; step < n; step++) {
    i = (i + dir + n) % n;
    if (apps[i] && apps[i].mode !== "tab") {
      open(i);
      const el = towerApps.querySelector(".tower-btn.active");
      if (el) el.focus();
      return;
    }
  }
}

document.addEventListener("keydown", (e) => {
  if (!manageView.hidden || !moreMenu.hidden || !railLibrary.hidden || !clipView.hidden || !focusView.hidden || !calendarView.hidden || !listenView.hidden) return; // those views own the keys
  const t = e.target;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" ||
            t.tagName === "SELECT" || t.isContentEditable)) return;
  let dir = 0;
  if (e.key === "ArrowDown" || e.key === "ArrowRight") dir = 1;
  else if (e.key === "ArrowUp" || e.key === "ArrowLeft") dir = -1;
  if (!dir) return;
  e.preventDefault();
  cycleApp(dir);
});

// Global shortcut relay: an embedded app holds keyboard focus, so the in-panel
// listener above can't see arrows while you're using it. The background sends
// this instead, which works regardless of where focus sits.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "cycleApp" && (msg.dir === 1 || msg.dir === -1)) cycleApp(msg.dir);
});

// --- Overflow menu --------------------------------------------------------
function setMenuOpen(open) {
  moreMenu.hidden = !open;
  moreBtn.classList.toggle("open", open);
}

moreBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  setMenuOpen(moreMenu.hidden);
});

moreMenu.addEventListener("click", () => setMenuOpen(false));

document.addEventListener("click", (e) => {
  if (!moreMenu.hidden && !moreMenu.contains(e.target) && e.target !== moreBtn) setMenuOpen(false);
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !moreMenu.hidden) setMenuOpen(false);
});

// --- Loading bar ----------------------------------------------------------
let progressTimer = null;

function showProgress() {
  clearTimeout(progressTimer);
  progressEl.hidden = false;
  // Never spin forever if an iframe never fires load (blocked embeds)
  progressTimer = setTimeout(() => { progressEl.hidden = true; }, 12000);
}

function hideProgress() {
  clearTimeout(progressTimer);
  progressEl.hidden = true;
}

// --- Empty state ----------------------------------------------------------
function updateEmptyState() {
  const app = currentApp();
  const has = !!app && app.mode !== "tab";
  emptyState.hidden = has || !manageView.hidden;
}

function showFrame() {
  closeClip();
  closeFocus();
  closeCalendar();
  closeListen();
  if (typeof closeWorkspaces === "function") closeWorkspaces();
  framesEl.hidden = false;
  manageView.hidden = true;
  manageView.style.display = "none";
  topbar.style.display = "";
  updateEmptyState();
}

function showManage() {
  if (!manageView.hidden) return;
  hideRailLibrary();
  closeClip();
  closeFocus();
  closeCalendar();
  closeListen();
  if (typeof closeWorkspaces === "function") closeWorkspaces();
  framesEl.hidden = true;
  manageView.hidden = false;
  manageView.style.display = "";
  hideLoadHelper();
  manageDrafts = apps.map((app) => ({ ...app, originalUrl: app.url, id: nextManageId++ }));
  manageNotesPosition = clampNotesPosition(notesPosition, manageDrafts.length);
  manageFocusPosition = clampFocusPosition(focusPosition, manageDrafts.length);
  manageCalendarPosition = clampCalendarPosition(calendarPosition, manageDrafts.length);
  selectedManageId = null;
  deletedManageDraft = null;
  manageUndo.hidden = true;
  renderManageList();
}

// --- "Not loading?" helper -----------------------------------------------
let helperShowTimer = null;
let helperHideTimer = null;

function hideLoadHelper() {
  clearTimeout(helperShowTimer);
  clearTimeout(helperHideTimer);
  loadHelper.hidden = true;
}

function scheduleLoadHelper() {
  hideLoadHelper();
  helperShowTimer = setTimeout(() => {
    loadHelper.hidden = false;
    helperHideTimer = setTimeout(() => { loadHelper.hidden = true; }, 12000);
  }, 4000);
}

helperTab.addEventListener("click", () => {
  const app = currentApp();
  if (app) chrome.tabs.create({ url: effectiveUrl(app) });
  hideLoadHelper();
});

helperReload.addEventListener("click", () => {
  const f = activeFrame();
  if (f) {
    const url = f.dataset.url;
    f.src = "about:blank";
    setTimeout(() => { f.src = url; }, 30);
  }
  hideLoadHelper();
});

helperClose.addEventListener("click", hideLoadHelper);

// --- Open / switch --------------------------------------------------------
function open(i) {
  if (!apps[i]) return;
  const app = apps[i];
  if (typeof noteAppUse === "function") noteAppUse(app.url);

  // Tab mode: open in a new browser tab, don't change sidebar state
  if (app.mode === "tab") {
    if (app.keep) chrome.runtime.sendMessage({ type: "openKeptApp", url: effectiveUrl(app), windowId: panelWindowId }).catch(() => {});
    else chrome.tabs.create({ url: effectiveUrl(app) });
    return;
  }

  activeIndex = i;
  peekActive = false;
  peekBar.hidden = true;
  if (splitUrl === app.url) { splitUrl = null; saveSplit(); }
  title.textContent = app.name;
  domainEl.textContent = appSubtitle(app.name, app.url);
  save();
  renderTower();
  updateAccent();
  showFrame();
  const f = getFrame(app);
  applyLayout();
  hideLoadHelper();
  if (f.dataset.fresh) {
    delete f.dataset.fresh;
    scheduleLoadHelper();
  }
}

// --- Topbar buttons -------------------------------------------------------
reloadBtn.addEventListener("click", () => {
  const f = activeFrame();
  if (!f) return;
  const url = f.dataset.url;
  showProgress();
  f.src = "about:blank";
  setTimeout(() => { f.src = url; }, 30);
});

popoutBtn.addEventListener("click", () => {
  const app = currentApp();
  if (app) chrome.tabs.create({ url: effectiveUrl(app) });
});

// The panel closes itself — window.close() is the one mechanism that can't
// leave the panel in a broken disabled state.
if (homeBtn) homeBtn.addEventListener("click", () => {
  const app = currentApp();
  if (!app) return;
  const key = effectiveUrl(app);
  delete frameUrls[key];
  frameUrlsDirty = true;
  flushFrameUrls();
  const f = activeFrame();
  if (f) { showProgress(); f.src = key; }
});

if (closePanelBtn) closePanelBtn.addEventListener("click", closePanel);

// Close requests from the keyboard shortcut or the page ribbon's − button
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "closeSelf") {
    if (!msg.windowId) { window.close(); return; }
    chrome.windows.getCurrent().then((w) => {
      if (w.id === msg.windowId) window.close();
    }).catch(() => window.close());
  }
});

// --- Tower footer ---------------------------------------------------------
addBtn.addEventListener("click", () => {
  showManage();
});

settingsBtn.addEventListener("click", () => {
  showManage();
});
