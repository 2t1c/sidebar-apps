// Focus: Flowmodoro timer, daily checklist, distraction blocker, 14-day trend, site time.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

// ══ Focus & daily ritual ══════════════════════════════════════════════════
let focusState = FocusModel.empty();
let focusSitesState = { version: 1, days: {}, active: null };
let focusSitesEnabled = true;
let focusBlockerConfig = { enabled: true, sites: [] };
let focusBlockerBusy = false;
let focusBlockerListSignature = "";
let focusRenderedDay = "";
const focusClock = $("#focus-clock");
const focusPrimary = $("#focus-primary");
const focusFinish = $("#focus-finish");
const focusNext = $("#focus-next");
const focusCheckForm = $("#focus-check-form");
const focusCheckInput = $("#focus-check-input");
const focusBreakAdjust = $("#focus-break-adjust");
const focusBreakMinus = $("#focus-break-minus");
const focusBreakPlus = $("#focus-break-plus");
const focusCheckin = $("#focus-checkin");
const focusCheckinSelect = $("#focus-checkin-select");
const focusSitesToggle = $("#focus-sites-enabled");
const focusBlockerSection = $(".focus-blocker");
const focusBlockerToggle = $("#focus-blocker-enabled");
const focusBlockerForm = $("#focus-blocker-form");
const focusBlockerInput = $("#focus-blocker-input");
const focusBlockerCurrent = $("#focus-blocker-current");
const focusBlockerList = $("#focus-blocker-list");
const focusBlockerError = $("#focus-blocker-error");
const focusDisclosureIds = ["focus-ritual-details", "focus-history-details", "focus-settings-details"];
const topbarFocus = $("#topbar-focus");
let focusDisclosuresReady = false;
let focusCheckComposing = false;

function restoreFocusDisclosures(saved) {
  const today = FocusModel.dateKey(Date.now());
  const ritual = FocusModel.checklistStatus(focusState, Date.now());
  for (const id of focusDisclosureIds) {
    const remembered = saved?.open?.[id];
    const newDayRitual = id === "focus-ritual-details" && saved?.day !== today;
    $("#" + id).open = !newDayRitual && typeof remembered === "boolean"
      ? remembered : id === "focus-ritual-details" && ritual.total > ritual.done;
  }
  focusDisclosuresReady = true;
}

for (const id of focusDisclosureIds) {
  $("#" + id).addEventListener("toggle", () => {
    if (!focusDisclosuresReady) return;
    const open = Object.fromEntries(focusDisclosureIds.map((sectionId) => [sectionId, $("#" + sectionId).open]));
    chrome.storage.local.set({ [FOCUS_DISCLOSURE_KEY]: { day: FocusModel.dateKey(Date.now()), open } }).catch(() => {});
  });
}

function persistFocus() {
  const saved = chrome.storage.local.set({ [FOCUS_STATE_KEY]: focusState })
    .then(() => true)
    .catch(() => { toast("Could not save focus data"); return false; });
  renderFocus(true);
  renderFocusTaskTarget();
  return saved;
}

function formatFocusClock(ms) {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  const s = seconds % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function formatFocusTotal(ms) {
  const minutes = Math.round(ms / 60000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours}h${rest ? ` ${rest}m` : ""}` : `${minutes}m`;
}

function renderFocusPulse(now = Date.now()) {
  const today = FocusModel.daily(focusState, now, 1)[0];
  const inBreak = focusState.phase === "break" && !!focusState.break;
  const worked = FocusModel.intervalTotal(FocusModel.liveIntervals(focusState, now));
  const remaining = inBreak ? FocusModel.breakRemaining(focusState, now) : 0;
  const running = inBreak ? focusState.break.startedAt !== null : focusState.focus.startedAt !== null;
  const status = inBreak ? remaining <= 0 ? "Break done" : running ? "Break" : "Break paused"
    : running ? "Focus" : worked ? "Paused" : "Start focus";
  const clock = formatFocusClock(inBreak ? remaining : worked);
  $("#focus-pulse-status").textContent = status;
  $("#focus-pulse-clock").textContent = clock;
  $("#focus-pulse-clock").hidden = !inBreak && !worked;
  $("#focus-pulse-today").textContent = formatFocusTotal(today.ms);
  $("#focus-pulse-rounds").textContent = String(today.rounds);
  $("#focus-pulse-stat-today").hidden = !today.ms;
  $("#focus-pulse-stat-rounds").hidden = !today.rounds;
  focusPulse.classList.toggle("running", running && !inBreak);
  focusPulse.classList.toggle("breaking", running && inBreak);
  // The strip only takes a row while a round or break is under way; idle, Focus is the small
  // button in the topbar (and neither shows on Today itself, where the timer is).
  const active = inBreak || focusState.focus.startedAt !== null || worked > 0;
  focusPulse.classList.toggle("idle", !active);
  topbarFocus.hidden = active;
  focusPulse.setAttribute("aria-label", `Open Focus. ${status} ${clock}. Today ${formatFocusTotal(today.ms)} focused, ${today.rounds} completed rounds.`);
}

function renderFocusSites(now) {
  const summary = FocusModel.siteBreakdown(focusSitesEnabled ? focusSitesState : { days: focusSitesState.days, active: null }, now);
  $("#focus-sites-total").textContent = summary.totalMs ? formatFocusTotal(summary.totalMs) : "";
  $("#focus-sites-today").textContent = summary.todayMs ? `Today ${formatFocusTotal(summary.todayMs)}` : "";
  $("#focus-sites-total").hidden = !summary.totalMs || Boolean(summary.todayMs);
  focusSitesToggle.checked = focusSitesEnabled;
  const list = $("#focus-sites-list");
  // Runs every second: rebuild the rows only when what they show changes.
  const signature = `${focusSitesEnabled}|${summary.last14.slice(0, 5).map((item) => `${item.site}:${formatFocusTotal(item.ms)}:${formatFocusTotal(summary.today.find((t) => t.site === item.site)?.ms || 0)}:${Math.round(item.ms / Math.max(summary.last14[0]?.ms || 0, 1) * 100)}`).join("|")}`;
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  list.replaceChildren();
  const empty = $("#focus-sites-empty");
  empty.hidden = summary.last14.length > 0;
  empty.textContent = focusSitesEnabled
    ? "No site time yet. Start a focus round while using a website."
    : "Tracking is off. Your earlier site totals remain on this device.";
  const max = Math.max(summary.last14[0]?.ms || 0, 1);
  const todayBySite = new Map(summary.today.map((item) => [item.site, item.ms]));
  for (const item of summary.last14.slice(0, 5)) {
    const row = document.createElement("li");
    row.className = "focus-site-row";
    const host = document.createElement("span");
    host.className = "host"; host.textContent = item.site; host.title = item.site;
    const time = document.createElement("span");
    time.className = "time";
    time.textContent = `${formatFocusTotal(item.ms)} · today ${formatFocusTotal(todayBySite.get(item.site) || 0)}`;
    const track = document.createElement("span");
    track.className = "track"; track.setAttribute("aria-hidden", "true");
    const fill = document.createElement("span");
    fill.className = "fill";
    fill.style.width = `${Math.max(2, Math.round(item.ms / max * 100))}%`;
    track.appendChild(fill);
    row.append(host, time, track);
    list.appendChild(row);
  }
}

function renderFocusFrameBlocks() {
  const sites = FocusBlockerModel.blockedSites(focusBlockerConfig, focusState);
  const top = $("#focus-frame-block-top");
  const bottom = $("#focus-frame-block-bottom");
  const topFrame = framesEl.querySelector("iframe.app-frame.active");
  const bottomFrame = framesEl.querySelector("iframe.app-frame.split-bottom");
  const split = !!bottomFrame;
  for (const [overlay, frame, splitClass] of [[top, topFrame, "split-top"], [bottom, bottomFrame, "split-bottom"]]) {
    const site = frame && FocusBlockerModel.normalizeSite(frame.dataset.appUrl || frame.src);
    const blocked = !!(site && FocusBlockerModel.matches(site, sites));
    overlay.hidden = !blocked;
    overlay.classList.toggle(splitClass, split);
    overlay.querySelector("p").textContent = `${site || "This site"} is on your distraction list.`;
    if (frame === topFrame && frame?.dataset.focusBlockedLoad && !blocked &&
        focusView.hidden && calendarView.hidden && clipView.hidden && manageView.hidden) {
      delete frame.dataset.focusBlockedLoad;
      scheduleLoadHelper();
    }
  }
}

function renderFocusBlocker() {
  const sites = focusBlockerConfig.sites;
  const active = FocusBlockerModel.blockedSites(focusBlockerConfig, focusState).length > 0;
  focusBlockerSection.classList.toggle("active", active);
  focusBlockerToggle.checked = focusBlockerConfig.enabled;
  focusBlockerToggle.disabled = focusBlockerBusy;
  focusBlockerInput.disabled = focusBlockerBusy;
  focusBlockerForm.querySelector("button").disabled = focusBlockerBusy;
  focusBlockerCurrent.disabled = focusBlockerBusy;
  // The settings fold only speaks up while sites are actually being blocked.
  $("#focus-blocker-status").textContent = sites.length && focusBlockerConfig.enabled && active ? `Blocking ${sites.length} site${sites.length === 1 ? "" : "s"}` : "";
  const signature = `${focusBlockerBusy}:${sites.join("\u0000")}`;
  if (signature !== focusBlockerListSignature) {
    focusBlockerListSignature = signature;
    focusBlockerList.replaceChildren();
    for (const site of sites) {
      const row = document.createElement("li");
      row.className = "focus-blocker-site";
      const label = document.createElement("span");
      label.textContent = site;
      label.title = site;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.innerHTML = iconSvg("close", 13);
      remove.disabled = focusBlockerBusy;
      remove.setAttribute("aria-label", `Remove ${site} from distraction blocker`);
      remove.addEventListener("click", () => mutateFocusBlocker({ op: "remove", site }));
      row.append(label, remove);
      focusBlockerList.appendChild(row);
    }
  }
  $("#focus-blocker-empty").hidden = sites.length > 0;
  renderFocusFrameBlocks();
}

function showFocusBlockerError(message) {
  focusBlockerError.textContent = message;
  focusBlockerError.hidden = !message;
}

async function mutateFocusBlocker(mutation) {
  if (focusBlockerBusy) return false;
  focusBlockerBusy = true;
  renderFocusBlocker();
  try {
    const response = await chrome.runtime.sendMessage({ type: "focusBlockerMutate", mutation });
    if (!response) throw new Error("Sidebar Apps needs a reload for this control. Save open drafts, then reload it at edge://extensions.");
    if (response.ok !== true) throw new Error(response.error || "Could not update distraction sites.");
    showFocusBlockerError("");
    return true;
  } catch (error) {
    showFocusBlockerError(error.message || "Could not update distraction sites.");
    return false;
  } finally {
    focusBlockerBusy = false;
    renderFocusBlocker();
  }
}

async function addFocusBlockerSite(raw) {
  const site = FocusBlockerModel.normalizeSite(raw);
  if (!site) { showFocusBlockerError("Enter a normal website domain or URL."); return false; }
  return mutateFocusBlocker({ op: "add", site });
}

function renderFocusChecklist(now) {
  const checked = new Set(focusState.checks[FocusModel.dateKey(now)] || []);
  const status = FocusModel.checklistStatus(focusState, now);
  $("#focus-check-progress").textContent = status.total ? `${status.done} / ${status.total}` : "";
  const incomplete = status.total > 0 && status.done !== status.total;
  focusBadge.hidden = !incomplete;
  focusBtn.title = incomplete ? "Focus & daily ritual · checklist incomplete" : "Focus & daily ritual";
  focusBtn.setAttribute("aria-label", incomplete ? "Focus and daily ritual, checklist incomplete" : "Focus and daily ritual");
  const holder = $("#focus-check-items");
  holder.replaceChildren();
  for (const item of focusState.checklist) {
    const row = document.createElement("div");
    row.className = "focus-check-item" + (checked.has(item.id) ? " checked" : "");
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = checked.has(item.id);
    box.addEventListener("change", () => { focusState = FocusModel.toggleCheck(focusState, item.id, Date.now()); persistFocus(); });
    const name = document.createElement("span");
    name.textContent = item.text;
    label.append(box, name);
    const edit = document.createElement("button");
    edit.type = "button"; edit.innerHTML = iconSvg("edit", 14); edit.title = `Edit ${item.text}`; edit.setAttribute("aria-label", edit.title);
    let editor = null;
    const saveEdit = () => {
      if (!editor) return;
      const cleaned = editor.value.trim().replace(/\s+/g, " ").slice(0, 180);
      if (!cleaned) { editor.focus(); return; }
      item.text = cleaned;
      persistFocus();
    };
    edit.addEventListener("click", () => {
      if (editor) { saveEdit(); return; }
      editor = document.createElement("input");
      editor.type = "text"; editor.maxLength = 180; editor.value = item.text;
      editor.className = "focus-check-editor";
      editor.setAttribute("aria-label", "Edit daily step");
      name.replaceWith(editor);
      row.classList.add("editing");
      edit.innerHTML = iconSvg("check", 14); edit.title = "Save daily step"; edit.setAttribute("aria-label", edit.title);
      remove.innerHTML = iconSvg("undo", 14); remove.title = "Cancel edit"; remove.setAttribute("aria-label", remove.title);
      let composing = false;
      editor.addEventListener("compositionstart", () => { composing = true; });
      editor.addEventListener("compositionend", () => { composing = false; });
      editor.addEventListener("keydown", (event) => {
        if (event.key === "Enter") { event.preventDefault(); if (!event.isComposing && event.keyCode !== 229 && !composing) saveEdit(); }
        if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); renderFocus(true); }
      });
      editor.focus(); editor.select();
    });
    const remove = document.createElement("button");
    remove.type = "button"; remove.innerHTML = iconSvg("close", 14); remove.title = `Remove ${item.text}`; remove.setAttribute("aria-label", remove.title);
    remove.addEventListener("click", () => {
      if (editor) { renderFocus(true); return; }
      focusState.checklist = focusState.checklist.filter((entry) => entry.id !== item.id);
      for (const ids of Object.values(focusState.checks)) { const at = ids.indexOf(item.id); if (at >= 0) ids.splice(at, 1); }
      persistFocus();
    });
    row.append(label, edit, remove);
    holder.appendChild(row);
  }
}

function renderFocus(forceChecklist = false) {
  const now = Date.now();
  renderFocusPulse(now);
  const day = FocusModel.dateKey(now);
  const trend = FocusModel.daily(focusState, now, 14);
  const today = trend[trend.length - 1];
  const roundNumber = today.rounds + 1;
  const inBreak = focusState.phase === "break" && !!focusState.break;
  const running = inBreak ? focusState.break.startedAt !== null : focusState.focus.startedAt !== null;
  const focusMs = FocusModel.intervalTotal(FocusModel.liveIntervals(focusState, now));
  const remaining = inBreak ? FocusModel.breakRemaining(focusState, now) : 0;
  $("#focus-phase").textContent = inBreak ? "Break" : running ? "Focusing" : "Paused";
  $("#focus-round-label").textContent = inBreak ? "Next round" : `Round ${roundNumber}`;
  focusView.querySelector(".focus-timer-card").classList.toggle("is-break", inBreak);
  focusClock.textContent = formatFocusClock(inBreak ? remaining : focusMs);
  const hint = inBreak ? remaining <= 0 ? "Break's over." : ""
    : running || focusMs ? "" : "Counts up until you finish the round.";
  $("#focus-timer-hint").textContent = hint;
  $("#focus-timer-hint").hidden = !hint;
  focusBreakAdjust.hidden = !inBreak;
  if (inBreak) {
    $("#focus-break-length").textContent = `${Math.round(focusState.break.durationMs / 60000)} min`;
    focusBreakMinus.disabled = focusState.break.durationMs <= 60000;
    focusBreakPlus.disabled = focusState.break.durationMs >= 120 * 60000;
  }
  const due = FocusModel.checkinDue(focusState, now);
  focusCheckin.hidden = !due;
  if (due) $("#focus-checkin-text").textContent = `${focusState.checkinMinutes} minutes in.`;
  focusCheckinSelect.value = String(focusState.checkinMinutes);
  focusPrimary.textContent = inBreak ? remaining <= 0 ? "Next round" : running ? "Pause break" : focusState.break.elapsedMs ? "Resume break" : "Start break" : running ? "Pause" : focusMs ? "Resume" : "Start focus";
  // Offer Finish only once there is work to record.
  focusFinish.hidden = inBreak || focusMs < 1000;
  focusNext.hidden = !inBreak;
  focusNext.textContent = remaining <= 0 ? "" : "Skip break";
  focusNext.hidden = !inBreak || remaining <= 0;
  const total = trend.reduce((sum, item) => sum + item.ms, 0);
  $("#focus-trend-total").textContent = total ? formatFocusTotal(total) : "";
  const max = Math.max(...trend.map((item) => item.ms), 60000);
  const bars = $("#focus-trend-bars");
  // Updated in place: this runs every second while a round is under way, and a rebuilt bar loses its
  // hover tooltip and flickers.
  if (bars.children.length !== trend.length) bars.replaceChildren(...trend.map(() => document.createElement("span")));
  for (let index = 0; index < trend.length; index++) {
    const item = trend[index];
    const bar = bars.children[index];
    bar.className = (item.ms ? "" : "zero ") + (index === trend.length - 1 ? "today" : "");
    bar.style.height = `${Math.max(3, Math.round(item.ms / max * 62))}px`;
    bar.title = `${item.date}: ${formatFocusTotal(item.ms)}, ${item.rounds} round${item.rounds === 1 ? "" : "s"}`;
  }
  bars.setAttribute("aria-label", `Focus over the last 14 days, ${formatFocusTotal(total)} total. Today ${formatFocusTotal(today.ms)} in ${today.rounds} completed rounds.`);
  renderFocusSites(now);
  renderFocusBlocker();
  if (focusRenderedDay !== day || forceChecklist) renderFocusChecklist(now);
  focusRenderedDay = day;
}

async function openFocus() {
  if (!focusView.hidden) return;
  closeCalendar();
  closeListen();
  if (typeof closeWorkspaces === "function") closeWorkspaces();
  if (!manageView.hidden) {
    if (!commitManageEdits()) return;
    manageView.hidden = true;
    manageView.style.display = "none";
    framesEl.hidden = false;
    updateEmptyState();
  }
  if (!clipView.hidden) {
    if (!noteEditor.hidden && !(await finishNoteEditor())) return;
    closeClip();
  }
  setMenuOpen(false);
  hideLoadHelper();
  focusView.hidden = false;
  appEl.classList.add("focus-mode");
  title.textContent = "Focus";
  domainEl.textContent = "";
  renderFocus(true);
  renderTower();
  updateAccent();
  focusView.focus();
}

function closeFocus() {
  if (focusView.hidden) return;
  focusView.hidden = true;
  appEl.classList.remove("focus-mode");
  renderFocusFrameBlocks();
  restoreTitle();
  renderTower();
  updateAccent();
}

function closeCalendar() {
  if (calendarView.hidden) return;
  finishTaskPlanDrag(false);
  if (todaySlot?.where === "week") closeTodaySlot();
  calendarView.hidden = true;
  appEl.classList.remove("calendar-mode");
  renderFocusFrameBlocks();
  restoreTitle();
  renderTower();
  updateAccent();
}

focusBtn.addEventListener("click", () => { if (focusView.hidden) openFocus(); else closeFocus(); });
focusPulse.addEventListener("click", () => openFocus());
topbarFocus.addEventListener("click", () => openFocus());
async function finishFocusRound() {
  const now = Date.now();
  const next = FocusModel.finish(focusState, now);
  focusState = next;
  if (!(await persistFocus()) || next.phase !== "break") return;
  const round = next.rounds.at(-1);
  const targetId = round?.taskId;
  if (targetId && round && taskCalendarState.tasks.some((task) => task.id === targetId)) {
    await changeTask({ op: "recordSession", id: targetId, round, now });
  }
}
focusPrimary.addEventListener("click", () => {
  const now = Date.now();
  if (focusState.phase === "break") {
    focusState = FocusModel.breakRemaining(focusState, now) <= 0 ? FocusModel.nextRound(focusState)
      : focusState.break.startedAt !== null ? FocusModel.pause(focusState, now) : FocusModel.startBreak(focusState, now);
  } else {
    focusState = focusState.focus.startedAt !== null ? FocusModel.pause(focusState, now) : FocusModel.start(focusState, now, focusTaskTargetId);
  }
  persistFocus();
});
focusFinish.addEventListener("click", finishFocusRound);
focusNext.addEventListener("click", () => { focusState = FocusModel.nextRound(focusState); persistFocus(); });
focusBreakMinus.addEventListener("click", () => { focusState = FocusModel.adjustBreak(focusState, -1); persistFocus(); });
focusBreakPlus.addEventListener("click", () => { focusState = FocusModel.adjustBreak(focusState, 1); persistFocus(); });
focusCheckinSelect.addEventListener("change", () => { focusState = FocusModel.setCheckinMinutes(focusState, Number(focusCheckinSelect.value)); persistFocus(); });
$("#focus-checkin-continue").addEventListener("click", () => { focusState = FocusModel.acknowledgeCheckin(focusState, Date.now()); persistFocus(); });
$("#focus-checkin-finish").addEventListener("click", finishFocusRound);
focusSitesToggle.addEventListener("change", () => {
  focusSitesEnabled = focusSitesToggle.checked;
  renderFocusSites(Date.now());
  chrome.storage.local.set({ [FOCUS_SITE_TRACKING_KEY]: focusSitesEnabled }).catch(() => toast("Could not update site tracking"));
});
focusBlockerToggle.addEventListener("change", () => mutateFocusBlocker({ op: "enabled", enabled: focusBlockerToggle.checked }));
focusBlockerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (await addFocusBlockerSite(focusBlockerInput.value)) {
    focusBlockerInput.value = "";
    focusBlockerInput.focus();
  }
});
focusBlockerCurrent.addEventListener("click", async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.url || !FocusBlockerModel.normalizeSite(tab.url)) {
      showFocusBlockerError("Open a website tab in Edge first.");
      return;
    }
    await addFocusBlockerSite(tab.url);
  } catch { showFocusBlockerError("Could not read the current tab."); }
});
for (const overlay of document.querySelectorAll(".focus-frame-block")) {
  overlay.querySelector("button").addEventListener("click", () => openFocus());
}
focusCheckInput.addEventListener("compositionstart", () => { focusCheckComposing = true; });
focusCheckInput.addEventListener("compositionend", () => { focusCheckComposing = false; });
focusCheckInput.addEventListener("keydown", (event) => { if (event.key === "Enter" && (event.isComposing || event.keyCode === 229 || focusCheckComposing)) event.preventDefault(); });
focusCheckForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (focusCheckComposing) return;
  const value = focusCheckInput.value.trim().replace(/\s+/g, " ");
  if (!value) return;
  focusState.checklist.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text: value.slice(0, 180) });
  focusCheckInput.value = "";
  persistFocus();
  focusCheckInput.focus();
});
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !focusView.hidden) { event.preventDefault(); closeFocus(); } });
setInterval(() => {
  renderFocusPulse();
  if (!focusView.hidden || focusRenderedDay !== FocusModel.dateKey(Date.now())) renderFocus();
  if (!focusView.hidden || !calendarView.hidden) updateTaskLiveTime();
}, 1000);
window.addEventListener("focus", () => renderFocus());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[FOCUS_STATE_KEY] && changes[FOCUS_STATE_KEY].newValue) {
    focusState = FocusModel.normalize(changes[FOCUS_STATE_KEY].newValue);
    renderFocus(true);
    updateTaskLiveTime();
    if (!taskEditor.hidden) renderTaskTimeDetails();
    reconcileTaskSessions();
  }
  if (area === "local" && changes.sidebar_open_focus?.newValue) consumeFocusRequest();
  if (area === "local" && changes[FOCUS_SITES_KEY]) {
    focusSitesState = changes[FOCUS_SITES_KEY].newValue || { version: 1, days: {}, active: null };
    renderFocusSites(Date.now());
  }
  if (area === "local" && changes[FOCUS_SITE_TRACKING_KEY]) {
    focusSitesEnabled = changes[FOCUS_SITE_TRACKING_KEY].newValue !== false;
    focusSitesToggle.checked = focusSitesEnabled;
  }
  if (area === "local" && changes[FOCUS_BLOCKER_KEY]) {
    focusBlockerConfig = FocusBlockerModel.normalizeConfig(changes[FOCUS_BLOCKER_KEY].newValue);
    renderFocusBlocker();
  }
});
async function consumeFocusRequest() {
  const data = await chrome.storage.local.get(["sidebar_open_focus"]).catch(() => ({}));
  const request = data.sidebar_open_focus;
  if (!request) return;
  if (request && typeof request === "object" && request.windowId != null) {
    const currentWindow = await chrome.windows.getCurrent().catch(() => null);
    if (!currentWindow || currentWindow.id !== request.windowId) return;
  }
  chrome.storage.local.remove("sidebar_open_focus").catch(() => {});
  const when = Number(request?.t ?? request);
  if (Date.now() - when < 15000) openFocus();
}
