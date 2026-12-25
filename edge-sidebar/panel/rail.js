// The right-hand rail: app icons, active indicator, drag to reorder, All apps library.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

// --- Tower ----------------------------------------------------------------
let indicatorPlaced = false;

function positionIndicator(instant = false) {
  const btn = towerApps.querySelector(".tower-btn.active");
  if (!btn) { railIndicator.style.opacity = "0"; return; }
  const item = btn.closest(".tower-item") || btn;
  const height = 20;
  const y = item.offsetTop - towerApps.scrollTop + (item.offsetHeight - height) / 2;
  const minY = towerApps.offsetTop - 2;
  const maxY = towerApps.offsetTop + towerApps.clientHeight - height + 2;
  if (instant) railIndicator.classList.add("no-anim");
  railIndicator.style.transform = `translateY(${Math.round(y)}px)`;
  railIndicator.style.opacity = y >= minY && y <= maxY ? "1" : "0";
  if (instant) { void railIndicator.offsetWidth; railIndicator.classList.remove("no-anim"); }
}

function scheduleIndicator() {
  requestAnimationFrame(() => {
    positionIndicator(!indicatorPlaced);
    indicatorPlaced = true;
  });
}

towerApps.addEventListener("scroll", () => positionIndicator(true), { passive: true });
window.addEventListener("resize", () => renderTower());
let railActionTarget = null;
let railPartition = { visible: [], overflow: [], library: [] };

function railIdentity(entry) {
  return typeof entry === "string" ? entry : entry.url;
}

function railSlots() {
  // The drawer button sits outside this scroll area, so it is always reachable.
  // A reserved slot for Peek keeps a temporary app from forcing extra scroll.
  const height = towerApps.clientHeight || 410;
  return Math.max(3, Math.floor(height / 41) - (peekApp ? 1 : 0));
}

function hideRailActionMenu() {
  railActionMenu.hidden = true;
  railActionTarget = null;
}

function showRailActionMenu(item, identity) {
  if (!railActionMenu.hidden && railActionTarget === identity) { hideRailActionMenu(); return; }
  railActionTarget = identity;
  const builtIn = identity === NOTES_ID || identity === FOCUS_ID || identity === CALENDAR_ID;
  railDeleteApp.hidden = builtIn;
  railPinApp.hidden = builtIn;
  if (!builtIn) railPinApp.textContent = apps.find((app) => app.url === identity)?.inRail === false ? "Pin to rail" : "Move to library";
  railActionMenu.hidden = false;
  const railRect = $("#tower").getBoundingClientRect();
  const itemRect = item.getBoundingClientRect();
  railActionMenu.style.top = `${Math.max(4, Math.min(itemRect.top - railRect.top, railRect.height - railActionMenu.offsetHeight - 4))}px`;
  railEditApp.focus();
}

document.addEventListener("click", (event) => {
  if (!railActionMenu.hidden && !railActionMenu.contains(event.target) && !event.target.closest(".tower-action")) hideRailActionMenu();
});

railEditApp.addEventListener("click", () => {
  const target = railActionTarget;
  hideRailActionMenu();
  if (manageView.hidden) showManage();
  if (target === NOTES_ID || target === FOCUS_ID || target === CALENDAR_ID) selectManageApp(target);
  else {
    const draft = manageDrafts.find((app) => app.originalUrl === target);
    if (draft) selectManageApp(draft.id);
  }
});

railPinApp.addEventListener("click", () => {
  const target = railActionTarget;
  hideRailActionMenu();
  if (!target) return;
  const app = apps.find((item) => item.url === target);
  if (!app) return;
  app.inRail = app.inRail === false;
  saveApps();
  renderTower();
  railLibraryBtn.focus();
});

railDeleteApp.addEventListener("click", () => {
  const target = railActionTarget;
  hideRailActionMenu();
  if (!target || target === NOTES_ID || target === FOCUS_ID || target === CALENDAR_ID) return;
  if (manageView.hidden) showManage();
  const draft = manageDrafts.find((app) => app.originalUrl === target);
  if (draft) removeManageDraft(draft.id);
});

function makeTowerItem(btn, identity, builtIn = false) {
  const item = document.createElement("div");
  item.className = "tower-item";
  item.dataset.identity = identity;
  item.appendChild(btn);
  const action = document.createElement("button");
  action.type = "button";
  action.className = "tower-action";
  action.innerHTML = iconSvg("more", 14);
  action.title = builtIn ? `Manage ${btn.title}` : "Edit or remove app";
  action.setAttribute("aria-label", builtIn ? `Manage ${btn.title}` : `Edit or remove ${btn.title}`);
  action.addEventListener("click", (event) => {
    event.stopPropagation();
    showRailActionMenu(item, identity);
  });
  item.appendChild(action);
  wireTowerDrag(item, identity);
  return item;
}

const towerPlates = new Map(); // `${url}\0${name}` → the icon plate, reused by renderTower
function renderTower() {
  hideRailActionMenu();
  towerApps.innerHTML = "";
  if (peekApp) towerApps.appendChild(buildPeekChip());
  railPartition = RailModel.partition(orderedEntries(), railSlots());
  for (const entry of railPartition.visible) {
    if (entry === NOTES_ID) {
      clipBtn.classList.toggle("active", !clipView.hidden);
      clipBtn.dataset.tooltip = "Clipboard & quick notes";
      towerApps.appendChild(makeTowerItem(clipBtn, NOTES_ID, true));
      continue;
    }
    if (entry === FOCUS_ID) {
      focusBtn.classList.toggle("active", !focusView.hidden);
      towerApps.appendChild(makeTowerItem(focusBtn, FOCUS_ID, true));
      continue;
    }
    if (entry === CALENDAR_ID) {
      calendarBtn.classList.toggle("active", !calendarView.hidden);
      calendarBtn.dataset.tooltip = "Task calendar";
      towerApps.appendChild(makeTowerItem(calendarBtn, CALENDAR_ID, true));
      continue;
    }
    const app = entry;
    const i = apps.indexOf(app);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tower-btn";
    if (!builtInViewOpen() && !peekActive && i === activeIndex) btn.classList.add("active");
    btn.dataset.tooltip = app.name + (app.mode === "tab" ? " (opens in tab)" : "");
    btn.title = app.name;

    // Every favicon sits on an identical plate so mismatched logos read as a set.
    // The plate is kept across redraws (every app or view switch redraws the rail), so a loaded
    // favicon never drops back to the letter tile for a frame.
    const plateKey = `${app.url}\u0000${app.name}`;
    let plate = towerPlates.get(plateKey);
    if (!plate) {
      plate = document.createElement("span");
      plate.className = "ico";
      // Letter tile paints instantly; the resolved favicon swaps in when ready,
      // so there's never a broken-image flash.
      const span = document.createElement("span");
      span.className = "fallback";
      span.textContent = app.name.slice(0, 1).toUpperCase();
      paintFallback(span, app.name);
      plate.appendChild(span);
      applyResolvedIcon(plate, app.url);
      towerPlates.set(plateKey, plate);
    } else if (!plate.querySelector("img")) applyResolvedIcon(plate, app.url); // still a letter: ask again
    btn.appendChild(plate);

    if (splitUrl === app.url && i !== activeIndex) {
      const dot = document.createElement("span");
      dot.className = "split-dot";
      btn.appendChild(dot);
    }

    btn.addEventListener("click", () => activateWebsiteApp(app.url));
    towerApps.appendChild(makeTowerItem(btn, app.url));
  }
  const hiddenCount = railPartition.overflow.length + railPartition.library.length;
  // No count badge on All apps: how many apps sit in the library isn't worth the attention.
  railLibraryCount.hidden = true;
  railLibraryBtn.title = hiddenCount ? `All apps · ${hiddenCount} more` : "All apps";
  railLibraryBtn.setAttribute("aria-label", railLibraryBtn.title);
  const activeApp = apps[activeIndex];
  railLibraryBtn.classList.toggle("active", !!activeApp && !builtInViewOpen() && !peekActive && !railPartition.visible.includes(activeApp));
  if (!railLibrary.hidden) renderRailLibrary();
  scheduleIndicator();
}

function activateWebsiteApp(url) {
  let targetUrl = url;
  if (!manageView.hidden) {
    const targetDraft = manageDrafts.find((draft) => draft.originalUrl === url);
    if (!commitManageEdits()) return;
    targetUrl = targetDraft ? normalizeUrl(targetDraft.url) : url;
    manageView.hidden = true;
    manageView.style.display = "none";
    framesEl.hidden = false;
    updateEmptyState();
  }
  const targetIndex = apps.findIndex((app) => app.url === targetUrl);
  if (targetIndex < 0) return;
  if ((splitUrl || pendingSplit) && targetIndex !== activeIndex && apps[targetIndex].mode !== "tab") {
    splitUrl = apps[targetIndex].url;
    pendingSplit = false;
    saveSplit();
    renderTower();
    applyLayout();
    return;
  }
  open(targetIndex);
}

function hideRailLibrary(restoreFocus = false) {
  railLibrary.hidden = true;
  railLibraryBtn.setAttribute("aria-expanded", "false");
  if (restoreFocus) railLibraryBtn.focus();
}

function showRailLibrary() {
  if (!manageView.hidden) {
    forceCloseManage();
    if (!manageView.hidden) return;
  }
  hideRailActionMenu();
  railLibrary.hidden = false;
  railLibraryBtn.setAttribute("aria-expanded", "true");
  railLibrarySearch.value = "";
  renderRailLibrary();
  railLibrarySearch.focus();
}

function libraryName(entry) {
  if (entry === NOTES_ID) return "Clipboard & notes";
  if (entry === FOCUS_ID) return "Focus";
  if (entry === CALENDAR_ID) return "Task calendar";
  return entry.name;
}

function renderRailLibrary() {
  const query = railLibrarySearch.value.trim().toLowerCase();
  railLibraryList.replaceChildren();
  const sections = [
    ["On the rail", railPartition.visible],
    ["More pinned", railPartition.overflow],
    ["In the library", railPartition.library]
  ];
  let resultCount = 0;
  for (const [heading, entries] of sections) {
    const matched = entries.filter((entry) => {
      const haystack = `${libraryName(entry)} ${typeof entry === "string" ? "" : domainOf(entry.url)}`.toLowerCase();
      return haystack.includes(query);
    });
    if (!matched.length) continue;
    const section = document.createElement("section");
    section.className = "rail-library-section";
    const title = document.createElement("h3");
    title.textContent = heading;
    section.appendChild(title);
    for (const entry of matched) {
      resultCount++;
      const id = railIdentity(entry);
      const name = libraryName(entry);
      const row = document.createElement("div");
      row.className = "rail-library-row";
      row.dataset.identity = id;
      const openButton = document.createElement("button");
      openButton.type = "button";
      openButton.className = "rail-library-open";
      openButton.setAttribute("aria-label", `Open ${name}`);
      const icon = document.createElement("span");
      icon.className = "rail-library-icon";
      if (typeof entry === "string") {
        const source = entry === NOTES_ID ? clipBtn : entry === FOCUS_ID ? focusBtn : calendarBtn;
        icon.appendChild(source.querySelector("svg").cloneNode(true));
      } else {
        const fallback = document.createElement("span");
        fallback.className = "fallback";
        fallback.textContent = name.slice(0, 1).toUpperCase();
        paintFallback(fallback, name);
        icon.appendChild(fallback);
        applyResolvedIcon(icon, entry.url);
      }
      openButton.appendChild(icon);
      const copy = document.createElement("span");
      copy.className = "rail-library-copy";
      const label = document.createElement("strong");
      label.textContent = name;
      const subtitle = document.createElement("small");
      const uses = typeof entry === "string" ? 0 : (appUsage[entry.url]?.count || 0);
      subtitle.textContent = typeof entry === "string" ? "Built-in" : domainOf(entry.url) + (uses ? ` · opened ${uses}×` : "");
      copy.append(label, subtitle);
      openButton.appendChild(copy);
      openButton.addEventListener("click", () => {
        hideRailLibrary();
        if (entry === NOTES_ID) clipBtn.click();
        else if (entry === FOCUS_ID) focusBtn.click();
        else if (entry === CALENDAR_ID) calendarBtn.click();
        else activateWebsiteApp(entry.url);
      });
      row.appendChild(openButton);
      if (typeof entry !== "string") {
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = "rail-library-pin";
        pin.innerHTML = iconSvg(entry.inRail === false ? "plus" : "starFilled", 14);
        pin.title = entry.inRail === false ? `Pin ${name} to rail` : `Move ${name} to library`;
        pin.setAttribute("aria-label", pin.title);
        pin.setAttribute("aria-pressed", String(entry.inRail !== false));
        pin.addEventListener("click", () => {
          entry.inRail = entry.inRail === false;
          saveApps();
          renderTower();
          railLibrarySearch.focus();
        });
        row.appendChild(pin);
      }
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "rail-library-edit";
      edit.innerHTML = iconSvg("more", 14);
      edit.title = `Edit ${name}`;
      edit.setAttribute("aria-label", edit.title);
      edit.addEventListener("click", () => {
        hideRailLibrary();
        showManage();
        const draft = typeof entry === "string" ? entry : manageDrafts.find((app) => app.originalUrl === entry.url)?.id;
        if (draft) selectManageApp(draft);
      });
      row.appendChild(edit);
      section.appendChild(row);
    }
    railLibraryList.appendChild(section);
  }
  if (!resultCount) {
    const empty = document.createElement("p");
    empty.className = "rail-library-empty";
    empty.textContent = query ? "No matching apps" : "No apps yet. Add one from Manage apps.";
    railLibraryList.appendChild(empty);
  }
}

railLibraryBtn.addEventListener("click", () => railLibrary.hidden ? showRailLibrary() : hideRailLibrary(true));
railLibraryClose.addEventListener("click", () => hideRailLibrary(true));
railLibrarySearch.addEventListener("input", renderRailLibrary);
document.addEventListener("click", (event) => {
  // Pinning rerenders the list during this click. The old button is detached by
  // the time the event reaches document, but its composed path still identifies
  // the drawer as the original click target.
  const path = event.composedPath();
  if (!railLibrary.hidden && !path.includes(railLibrary) && !path.includes(railLibraryBtn)) hideRailLibrary();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !railLibrary.hidden) {
    event.preventDefault();
    event.stopImmediatePropagation();
    hideRailLibrary(true);
  }
});

// --- Views ----------------------------------------------------------------
// --- Drag-to-reorder tower icons -----------------------------------------
// Order is read back from the DOM on drop, then mapped to apps by URL so the
// open app keeps its identity regardless of where it lands.
let towerDragEl = null;

function clearTowerMarkers() {
  towerApps.querySelectorAll(".drop-above, .drop-below")
    .forEach((el) => el.classList.remove("drop-above", "drop-below"));
}

function wireTowerDrag(item, identity) {
  item.draggable = true;
  item.dataset.identity = identity;

  item.addEventListener("dragstart", (e) => {
    if (e.target.closest(".tower-action")) { e.preventDefault(); return; }
    towerDragEl = item;
    item.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    try { e.dataTransfer.setData("text/plain", ""); } catch {}
  });

  item.addEventListener("dragover", (e) => {
    if (!towerDragEl || towerDragEl === item) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const r = item.getBoundingClientRect();
    clearTowerMarkers();
    item.classList.add(e.clientY > r.top + r.height / 2 ? "drop-below" : "drop-above");
  });

  item.addEventListener("drop", (e) => {
    if (!towerDragEl || towerDragEl === item) return;
    e.preventDefault();
    const r = item.getBoundingClientRect();
    if (e.clientY > r.top + r.height / 2) item.after(towerDragEl);
    else item.before(towerDragEl);
    clearTowerMarkers();
  });

  item.addEventListener("dragend", () => {
    item.classList.remove("dragging");
    clearTowerMarkers();
    if (!towerDragEl) return;
    towerDragEl = null;
    commitTowerOrder();
  });
}

function commitTowerOrder() {
  const prevUrl = apps[activeIndex] && apps[activeIndex].url;
  const visibleById = new Map(railPartition.visible.map((entry) => [railIdentity(entry), entry]));
  const visibleOrder = [...towerApps.querySelectorAll(".tower-item")]
    .map((item) => visibleById.get(item.dataset.identity)).filter(Boolean);
  const sequence = RailModel.reorderVisible(orderedEntries(), visibleOrder, railIdentity);
  const byUrl = new Map(apps.map((app) => [app.url, app]));
  const nextNotesPosition = Math.max(0, sequence.slice(0, sequence.indexOf(NOTES_ID)).filter((entry) => typeof entry !== "string").length);
  const nextFocusPosition = Math.max(0, sequence.filter((entry) => entry !== CALENDAR_ID).indexOf(FOCUS_ID));
  const nextCalendarPosition = Math.max(0, sequence.indexOf(CALENDAR_ID));
  apps = sequence.filter((entry) => typeof entry !== "string").map((entry) => byUrl.get(entry.url));
  notesPosition = nextNotesPosition;
  focusPosition = nextFocusPosition;
  calendarPosition = nextCalendarPosition;
  const found = prevUrl ? apps.findIndex((a) => a.url === prevUrl) : -1;
  if (found !== -1) activeIndex = found;
  save();
  saveNotesPosition();
  saveFocusPosition();
  saveCalendarPosition();
  renderTower();
}

// ══ A shorter rail ═══════════════════════════════════════════════════════════
// The footer keeps four buttons: ⌘K, Listen, Workspaces, Manage. Tidy tabs lives in ⌘K, and adding
// an app is the same Manage screen as ⚙ (also reachable from All apps).
tidyBtn.hidden = true;
addBtn.hidden = true;

// How often each app is opened, so the rail can keep the ones you actually use.
const APP_USAGE_KEY = "app_usage_v1";
let appUsage = {};
chrome.storage.local.get(APP_USAGE_KEY).then((d) => { appUsage = d[APP_USAGE_KEY] || {}; }).catch(() => {});
function noteAppUse(url) {
  if (!url) return;
  const entry = appUsage[url] || { count: 0, last: 0 };
  entry.count += 1;
  entry.last = Date.now();
  appUsage[url] = entry;
  chrome.storage.local.set({ [APP_USAGE_KEY]: appUsage }).catch(() => {});
}
// Recent use counts more than old use: a week without opening halves an app's weight.
function appUseScore(url, now = Date.now()) {
  const entry = appUsage[url];
  if (!entry) return 0;
  return entry.count / (1 + Math.max(0, now - entry.last) / (7 * 86400000));
}

// "Keep top 4": Typefully plus your most-used apps stay on the rail; the rest move to All apps
// (one click away, and Undo puts them back).
function keepTopApps(limit = 4) {
  const sites = apps.filter((app) => app && app.url);
  if (!sites.length) return;
  const before = sites.map((app) => [app, app.inRail]);
  const ranked = sites.map((app, order) => ({ app, order, score: appUseScore(app.url) }))
    .sort((a, b) => (/typefully/i.test(b.app.url) - /typefully/i.test(a.app.url)) || (b.score - a.score) || (a.order - b.order));
  const keep = new Set(ranked.slice(0, limit).map((entry) => entry.app));
  let moved = 0;
  for (const app of sites) {
    const inRail = keep.has(app);
    if ((app.inRail !== false) !== inRail) moved += inRail ? 0 : 1;
    app.inRail = inRail;
  }
  saveApps();
  renderTower();
  renderRailLibrary();
  toast(moved ? `Rail tidied · ${moved} app${moved === 1 ? "" : "s"} moved to All apps` : "Your rail already has just your top apps", moved ? [{
    label: "Undo",
    run: () => { for (const [app, inRail] of before) app.inRail = inRail; saveApps(); renderTower(); renderRailLibrary(); },
  }] : undefined);
}

{
  const head = document.querySelector(".rail-library-head");
  const tools = document.createElement("div");
  tools.className = "rail-library-tools";
  const tidy = document.createElement("button");
  tidy.type = "button";
  tidy.className = "rail-library-tidy";
  tidy.textContent = "Keep top 4";
  tidy.title = "Keep Typefully and your most-used apps on the rail; move the rest here";
  tidy.addEventListener("click", () => keepTopApps(4));
  const add = document.createElement("button");
  add.type = "button";
  add.className = "rail-library-add";
  add.setAttribute("aria-label", "Add an app");
  add.title = "Add an app";
  add.innerHTML = iconSvg("plus", 15);
  add.addEventListener("click", () => { hideRailLibrary(); showManage(); });
  tools.append(tidy, add);
  head.querySelector("strong").after(tools);
}
