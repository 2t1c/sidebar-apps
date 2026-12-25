// Embedded app frames: Google account switching, the persistent frame pool, zoom and split layout.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

// --- Google multi-account -------------------------------------------------
// Google's own account switcher navigates to accounts.google.com, which refuses
// to run in a frame — the browser breaks it out into a tab, which is why
// switching inside the panel never worked. The supported way to target a
// specific signed-in account is the /u/N/ path segment, so we rewrite the URL.
const GOOGLE_U_AFTER_FIRST_SEGMENT = new Set([
  "mail.google.com",     // /mail/u/N/
  "drive.google.com",    // /drive/u/N/
  "docs.google.com",     // /spreadsheets/u/N/, /document/u/N/, ...
  "calendar.google.com", // /calendar/u/N/
  "keep.google.com",
  "contacts.google.com",
  "photos.google.com"
]);

function isGoogleAccountUrl(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)google\.com$/.test(u.hostname)) return false;
    // Embed endpoints authenticate via query params, not /u/N
    if (u.hostname === "tasks.google.com") return false;
    if (/\/embed/.test(u.pathname)) return false;
    return true;
  } catch { return false; }
}

function withGoogleAccount(url, n) {
  let u;
  try { u = new URL(url); } catch { return url; }
  const segs = u.pathname.split("/").filter(Boolean);
  const at = segs.findIndex((s, i) => s === "u" && /^\d+$/.test(segs[i + 1] || ""));
  if (at !== -1) {
    segs[at + 1] = String(n);                                        // replace existing /u/N
  } else if (GOOGLE_U_AFTER_FIRST_SEGMENT.has(u.hostname) && segs.length) {
    segs.splice(1, 0, "u", String(n));                               // /mail/u/N/...
  } else {
    segs.splice(0, 0, "u", String(n));                               // /u/N/app (Gemini, Groups)
  }
  u.pathname = "/" + segs.join("/");
  return u.href;
}

function accountIndexOf(app) {
  if (!app) return 0;
  if (Number.isInteger(app.account)) return app.account;
  try {
    const segs = new URL(app.url).pathname.split("/").filter(Boolean);
    const i = segs.findIndex((s, k) => s === "u" && /^\d+$/.test(segs[k + 1] || ""));
    if (i !== -1) return parseInt(segs[i + 1], 10);
  } catch {}
  return 0;
}

// The URL actually loaded for an app (account-adjusted). Frames are keyed on
// this, so each account gets its own live frame.
function effectiveUrl(app) {
  if (!app) return "about:blank";
  if (!Number.isInteger(app.account) || !isGoogleAccountUrl(app.url)) return app.url;
  return withGoogleAccount(app.url, app.account);
}

// --- Persistent frame manager -------------------------------------------
// One iframe per app URL, kept alive across switches so apps retain state
// (scroll position, drafts, playback). LRU-capped at MAX_LIVE_FRAMES.
let frameOrder = []; // app URLs, most-recently-used last

function getFrame(app) {
  const key = effectiveUrl(app); // account-adjusted, so each account has its own frame
  let f = framesEl.querySelector(`iframe[data-url="${CSS.escape(key)}"]`);
  if (!f) {
    f = document.createElement("iframe");
    f.className = "app-frame";
    f.dataset.url = key;
    f.dataset.appUrl = app.url; // identity of the owning app, across accounts
    f.dataset.fresh = "1";
    f.setAttribute("allow", FRAME_ALLOW);
    if (peekApp && app === peekApp) f.dataset.peek = "1";
    f.addEventListener("load", () => {
      if (f.classList.contains("active")) hideProgress();
      // A blocked subframe navigation can leave an iframe on a browser error.
      // We cannot distinguish that from a successful in-flight load here, so
      // offer the existing, dismissible reload helper after Focus ends.
      if (FocusBlockerModel.matches(f.dataset.appUrl,
        FocusBlockerModel.blockedSites(focusBlockerConfig, focusState))) {
        f.dataset.focusBlockedLoad = "1";
      }
      renderFocusFrameBlocks();
    });
    // Resume where you left off inside this app, when we know and it's the same site
    const resume = f.dataset.peek === "1" ? null : frameUrls[key];
    f.src = resume && sameOrigin(resume, key) ? resume : key;
    framesEl.appendChild(f);
    showProgress();
  }
  // Bump LRU order
  frameOrder = frameOrder.filter((u) => u !== key);
  frameOrder.push(key);
  // Evict oldest frames beyond the cap — never the active or split frame
  while (frameOrder.length > MAX_LIVE_FRAMES) {
    const splitApp = splitUrl ? apps.find((a) => a.url === splitUrl) : null;
    const keep = new Set([effectiveUrl(apps[activeIndex]), splitApp ? effectiveUrl(splitApp) : null]);
    const victim = frameOrder.find((u) => !keep.has(u));
    if (!victim) break;
    frameOrder = frameOrder.filter((u) => u !== victim);
    const ef = framesEl.querySelector(`iframe[data-url="${CSS.escape(victim)}"]`);
    if (ef) ef.remove();
  }
  return f;
}

function activeFrame() {
  return framesEl.querySelector("iframe.app-frame.active");
}

// Drop frames for apps that no longer exist (after manage-view edits)
function pruneFrames() {
  // Match on the owning app, so cached frames for other Google accounts survive
  const appUrls = new Set(apps.map((a) => a.url));
  if (peekApp) appUrls.add(peekApp.url);
  const liveKeys = new Set();
  framesEl.querySelectorAll("iframe.app-frame").forEach((el) => {
    if (appUrls.has(el.dataset.appUrl)) liveKeys.add(el.dataset.url);
    else el.remove();
  });
  frameOrder = frameOrder.filter((u) => liveKeys.has(u));
  // Drop remembered positions for apps that no longer exist
  for (const k of Object.keys(frameUrls)) {
    if (!apps.some((a) => sameOrigin(k, a.url))) { delete frameUrls[k]; frameUrlsDirty = true; }
  }
  if (splitUrl && !appUrls.has(splitUrl)) {
    splitUrl = null;
    pendingSplit = false;
    saveSplit();
  }
  applyLayout();
}

// --- Layout: zoom + split ------------------------------------------------
// Zoom z renders the frame at (100/z)% size scaled by z — percentage-based,
// so it adapts to panel resizes without observers.
function positionFrame(f, z, topPct, heightPct) {
  f.style.top = topPct + "%";
  if (z === 1) {
    f.style.width = "100%";
    f.style.height = heightPct + "%";
    f.style.transform = "";
  } else {
    f.style.width = (100 / z) + "%";
    f.style.height = (heightPct / z) + "%";
    f.style.transform = `scale(${z})`;
  }
}

function applyLayout() {
  const topApp = currentApp();
  framesEl.querySelectorAll("iframe.app-frame").forEach((el) => {
    el.classList.remove("active", "split-bottom");
    el.style.top = "";
    el.style.height = "";
    el.style.width = "";
    el.style.transform = "";
  });
  if (!topApp || topApp.mode === "tab") {
    updateZoomLabel();
    renderFocusFrameBlocks();
    return;
  }
  const tf = getFrame(topApp);
  tf.classList.add("active");
  // Split is suppressed while peeking — a peek is a single temporary view.
  const bottomApp = !peekActive && splitUrl && splitUrl !== topApp.url
    ? apps.find((a) => a.url === splitUrl && a.mode !== "tab")
    : null;
  if (bottomApp) {
    const bf = getFrame(bottomApp);
    bf.classList.add("split-bottom");
    positionFrame(tf, topApp.zoom || 1, 0, 50);
    positionFrame(bf, bottomApp.zoom || 1, 50, 50);
  } else {
    positionFrame(tf, topApp.zoom || 1, 0, 100);
  }
  updateZoomLabel();
  renderFocusFrameBlocks();
}

function updateZoomLabel() {
  const app = currentApp();
  zoomLabel.textContent = Math.round(((app && app.zoom) || 1) * 100) + "%";
  splitBtn.classList.toggle("on", !!splitUrl || pendingSplit);
  updateAccountBtn();
}

// Shown only for Google apps that support the /u/N/ account segment
function updateAccountBtn() {
  const app = currentApp();
  const show = !!app && app.mode !== "tab" && isGoogleAccountUrl(app.url);
  accountBtn.hidden = !show;
  if (!show) return;
  const n = accountIndexOf(app);
  if (accountBadge) accountBadge.textContent = "u" + n;
  accountBtn.title = `Google account #${n} — click to switch (cycles u0–u3)`;
}

accountBtn.addEventListener("click", () => {
  const app = currentApp();
  if (!app || !isGoogleAccountUrl(app.url)) return;
  app.account = (accountIndexOf(app) + 1) % 4;
  if (!peekActive) save();
  applyLayout(); // swaps to that account's frame, creating it if needed
});

function setZoom(z) {
  const app = currentApp();
  if (!app || app.mode === "tab") return;
  app.zoom = clampZoom(z);
  if (!peekActive) save();   // a peek is never persisted
  applyLayout();
}

zoomInBtn.addEventListener("click", () => {
  const app = apps[activeIndex];
  setZoom(((app && app.zoom) || 1) + ZOOM_STEP);
});

zoomOutBtn.addEventListener("click", () => {
  const app = apps[activeIndex];
  setZoom(((app && app.zoom) || 1) - ZOOM_STEP);
});

zoomLabel.addEventListener("click", () => setZoom(1));

// Split view: current app stays on top; while split is on, tower clicks fill
// the bottom pane. Toggle off to return to single view.
splitBtn.addEventListener("click", () => {
  if (splitUrl || pendingSplit) {
    splitUrl = null;
    pendingSplit = false;
  } else {
    const topApp = apps[activeIndex];
    const other = [...frameOrder].reverse().find(
      (u) => topApp && u !== topApp.url && apps.some((a) => a.url === u && a.mode !== "tab")
    );
    if (other) splitUrl = other;
    else pendingSplit = true; // next tower click fills the bottom pane
  }
  saveSplit();
  renderTower();
  applyLayout();
});
