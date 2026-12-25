// Peek (temporary app from a link), toasts, and the topbar title.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

// --- Peek ----------------------------------------------------------------
function buildPeekChip() {
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "tower-btn peek-chip" + (peekActive ? " active" : "");
  chip.dataset.tooltip = "Peek · " + domainOf(peekApp.url);
  const plate = document.createElement("span");
  plate.className = "ico";
  const span = document.createElement("span");
  span.className = "fallback";
  span.textContent = (peekApp.name || "?").slice(0, 1).toUpperCase();
  paintFallback(span, peekApp.name || peekApp.url);
  plate.appendChild(span);
  chip.appendChild(plate);
  applyResolvedIcon(plate, peekApp.url);
  chip.addEventListener("click", () => { peekActive = true; showPeek(); });
  return chip;
}

function showPeek() {
  peekActive = true;
  title.textContent = peekApp.name || domainOf(peekApp.url);
  domainEl.textContent = appSubtitle(peekApp.name, peekApp.url);
  peekDomain.textContent = domainOf(peekApp.url);
  peekBar.hidden = false;
  showFrame();
  renderTower();
  updateAccent();
  const f = getFrame(peekApp);
  applyLayout();
  hideLoadHelper();
  if (f.dataset.fresh) { delete f.dataset.fresh; scheduleLoadHelper(); }
}

function startPeek(p) {
  if (!p || !p.url) return;
  // Replace any previous peek outright — only one at a time.
  if (peekApp && peekApp.url !== p.url) dropPeekFrame();
  peekApp = { name: p.name || domainOf(p.url), url: p.url, mode: "embed", zoom: 1 };
  showPeek();
}

function dropPeekFrame() {
  if (!peekApp) return;
  const key = effectiveUrl(peekApp);
  const f = framesEl.querySelector('iframe[data-url="' + CSS.escape(key) + '"]');
  if (f) f.remove();
  frameOrder = frameOrder.filter((u) => u !== key);
}

function endPeek() {
  if (!peekApp) return;
  dropPeekFrame();
  peekApp = null;
  peekActive = false;
  peekBar.hidden = true;
  renderTower();
  if (apps[activeIndex]) open(activeIndex);
  else { applyLayout(); title.textContent = "Sidebar Apps"; domainEl.textContent = ""; updateAccent(); }
}

// Promote the peek into a real, saved app
function keepPeek() {
  if (!peekApp) return;
  const url = peekApp.url;
  let idx = apps.findIndex((a) => a.url === url);
  if (idx === -1) {
    apps.push(normalizeApp({ name: peekApp.name, url, mode: "embed" }));
    idx = apps.length - 1;
  }
  dropPeekFrame();
  peekApp = null;
  peekActive = false;
  peekBar.hidden = true;
  renderTower();
  open(idx);
}

peekClose.addEventListener("click", endPeek);
peekKeep.addEventListener("click", keepPeek);

// Esc dismisses the peek (manage view / menu take precedence)
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!manageView.hidden || !moreMenu.hidden || !clipView.hidden || !focusView.hidden || !calendarView.hidden) return;
  if (peekActive) { e.preventDefault(); endPeek(); }
});

// Picked up whether the panel was already open or is starting fresh
async function consumePeek() {
  const d = await chrome.storage.local.get(["sidebar_peek"]);
  const p = d && d["sidebar_peek"];
  if (!p || !p.url) return false;
  await chrome.storage.local.remove("sidebar_peek");
  startPeek(p);
  return true;
}

// ══ Toast ═════════════════════════════════════════════════════════════════
let toastTimer = null;

function toast(msg, actions, ms) {
  hideLoadHelper();
  toastMsg.textContent = msg;
  toastActions.innerHTML = "";
  (actions || []).forEach((a, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = a.label;
    if (i === 0) b.className = "primary";
    b.addEventListener("click", () => { hideToast(); a.run(); });
    toastActions.appendChild(b);
  });
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms || 3500);
}

function hideToast() { clearTimeout(toastTimer); toastEl.hidden = true; }

function restoreTitle() {
  const a = currentApp();
  title.textContent = a ? (a.name || domainOf(a.url)) : "Sidebar Apps";
  domainEl.textContent = a ? appSubtitle(a.name, a.url) : "";
}

// The domain line only shows when it says something the app name doesn't.
function appSubtitle(name, url) {
  const domain = domainOf(url);
  if (!domain) return "";
  const words = String(name || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const label = domain.split(".")[0].toLowerCase();
  return words.includes(label) || words.join("") === label ? "" : domain;
}
