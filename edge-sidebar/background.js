// Shared clipboard store (IndexedDB)
importScripts("clipdb.js");
importScripts("dev-silent-tts.js");
importScripts("focus-site-model.js");
importScripts("focus-blocker-model.js");
importScripts("focus-blocker-store.js");
importScripts("task-calendar-model.js");
importScripts("task-calendar-store.js");
importScripts("listen-model.js");
importScripts("book-store.js");
importScripts("highlight-model.js");
importScripts("highlight-store.js");
importScripts("audio-export-model.js");
importScripts("cloud-voice-model.js");
importScripts("reading-stats-model.js");
importScripts("listen-player.js");
importScripts("offline-audio-model.js");
importScripts("offline-audio.js"); // Download for offline: a book's cloud-voice audio fetched ahead
importScripts("bookmarks-model.js");
importScripts("bookmarks-notes.js"); // bookmarks kept in Notes by themselves
importScripts("highlights-export-model.js");
importScripts("highlights-folder.js"); // one Markdown file per book in Downloads › Sidebar Highlights
importScripts("reader-sync-model.js");
importScripts("book-sync-model.js");
importScripts("pdf-view-model.js"); // iPad sync fits a PDF's page map onto a newer text
importScripts("reader-sync.js");
// Text recognition for scanned PDFs (ocr-runner.js). BookModel (pdfBook) may already be loaded.
if (typeof BookModel === "undefined") importScripts("book-model.js");
importScripts("ocr-model.js");
importScripts("ocr-runner.js");
importScripts("tile-model.js");
importScripts("tile.js");
importScripts("workspace-model.js");
importScripts("workspaces.js");

const FOCUS_BLOCKER_KEY = "sidebar_focus_blocker_v1";
const mutateFocusBlocker = FocusBlockerStore.createMutationQueue(
  async () => (await chrome.storage.local.get(FOCUS_BLOCKER_KEY))[FOCUS_BLOCKER_KEY],
  async (next) => chrome.storage.local.set({ [FOCUS_BLOCKER_KEY]: next })
);
const mutateTaskCalendar = TaskCalendarStore.createMutationQueue(
  async () => (await chrome.storage.local.get(TaskCalendarModel.STORAGE_KEY))[TaskCalendarModel.STORAGE_KEY],
  async (next) => chrome.storage.local.set({ [TaskCalendarModel.STORAGE_KEY]: next })
);

// Clicking the toolbar icon opens the side panel. This is a reliable user-gesture
// source, unlike content-script messages (which cannot open the panel).
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error(err));

// Serve Pinterest/Instagram to the panel with a mobile user-agent: their mobile
// sites tolerate embedding far better and fit the narrow panel width. The rule is
// scoped to tabId -1 (requests not originating from a tab — i.e. the side panel),
// so normal browsing of these sites keeps the desktop UA.
const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const MOBILE_UA_DOMAINS = ["pinterest.com", "instagram.com"];

async function installSessionRules() {
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [1000],
      addRules: [
        {
          id: 1000,
          priority: 2,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              { header: "user-agent", operation: "set", value: MOBILE_UA }
            ]
          },
          condition: {
            requestDomains: MOBILE_UA_DOMAINS,
            tabIds: [-1],
            resourceTypes: [
              "sub_frame", "xmlhttprequest", "script", "stylesheet",
              "image", "font", "media", "websocket", "other"
            ]
          }
        }
      ]
    });
  } catch (e) {
    console.error("session rules failed:", e);
  }
}
installSessionRules();

// Re-inject the ribbon into tabs that don't already have a live one. Runs on
// every service-worker boot (install, update, enable, browser start), because
// toggling the extension does NOT reliably fire onInstalled — that's what left
// open tabs running a stale content script after an edit.
async function refreshRibbons() {
  try {
    const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
    for (const tab of tabs) {
      // Ping first so live tabs aren't re-injected (avoids a visible rebuild)
      let alive = false;
      try {
        const r = await chrome.tabs.sendMessage(tab.id, { type: "ribbonPing" });
        alive = !!(r && r.alive);
      } catch { alive = false; }
      if (!alive) {
        chrome.scripting
          .executeScript({ target: { tabId: tab.id }, files: ["content.js"] })
          .catch(() => {}); // tabs we can't touch (store pages etc.) — skip quietly
      }
    }
  } catch (e) {
    console.error("ribbon refresh failed:", e);
  }
}

refreshRibbons();
chrome.runtime.onStartup.addListener(refreshRibbons);

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const all = await chrome.storage.local.get(null);
    const staleKeys = Object.keys(all).filter((k) => k.startsWith("strip_hidden_"));
    if (staleKeys.length) await chrome.storage.local.remove(staleKeys);
  } catch (e) {
    console.error("clearing hidden flags failed:", e);
  }
  refreshRibbons();
});

// Right-click → add the current page (or a link) to the sidebar.
// Context-menu clicks are a trusted user gesture, so sidePanel.open() works here.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "add-page",
      title: "Add this page to Sidebar Apps",
      contexts: ["page"]
    });
    chrome.contextMenus.create({
      id: "add-link",
      title: "Add link to Sidebar Apps",
      contexts: ["link"]
    });
    chrome.contextMenus.create({ id: "sep", type: "separator", contexts: ["page", "link"] });
    chrome.contextMenus.create({
      id: "peek-link",
      title: "Peek link in Sidebar",
      contexts: ["link"]
    });
    chrome.contextMenus.create({
      id: "peek-page",
      title: "Peek this page in Sidebar",
      contexts: ["page"]
    });
    chrome.contextMenus.create({ id: "split-link", title: "Open link on the swap side (split screen)", contexts: ["link"] });
    chrome.contextMenus.create({ id: "listen-selection", title: "Listen to selection", contexts: ["selection"] });
    chrome.contextMenus.create({ id: "listen-page", title: "Listen to this page", contexts: ["page"] });
    chrome.contextMenus.create({ id: "listen-here", title: "Listen from here", contexts: ["page", "selection"] });
    // Save (with its offline copy, nothing plays): on the page, and on the toolbar button's own menu.
    chrome.contextMenus.create({ id: "save-page", title: "Save page", contexts: ["page"] });
    chrome.contextMenus.create({ id: "save-page-action", title: "Save page", contexts: ["action"] });
    chrome.contextMenus.create({
      id: "clip-image",
      title: "Save image to Sidebar clipboard",
      contexts: ["image"]
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const id = info.menuItemId;
  if (id === "split-link") {
    if (info.linkUrl && /^https?:/.test(info.linkUrl)) Tile.command("open", { url: info.linkUrl, windowId: tab?.windowId });
    return;
  }
  const isPeek = id === "peek-link" || id === "peek-page";
  const isLink = id === "add-link" || id === "peek-link";
  if (!isPeek && id !== "add-link" && id !== "add-page") return;

  const url = isLink ? info.linkUrl : (info.pageUrl || (tab && tab.url));
  if (!url || !/^https?:/.test(url)) return; // an iframe can't load chrome:// etc.

  let name;
  try {
    name = !isLink && tab && tab.title
      ? tab.title.slice(0, 24)
      : new URL(url).hostname.replace(/^www\./, "");
  } catch { name = "App"; }

  // Open the panel synchronously to preserve the gesture; write the payload in
  // parallel — the panel picks it up on load or via storage.onChanged.
  if (tab && tab.windowId !== undefined) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch((e) => console.error("open failed:", e));
  }
  // Peek is deliberately ephemeral: it is never written into the saved app list.
  const key = isPeek ? "sidebar_peek" : "sidebar_pending_add";
  chrome.storage.local.set({ [key]: { name, url, t: Date.now() } }).catch(() => {});
});

// Ask the panel to close itself (window.close() from inside the panel).
// This replaces the old disable/re-enable trick, which could leave the panel
// permanently disabled for a tab if the re-enable step never ran.
function closePanelForWindow(windowId) {
  // Broadcast "closed" up front so ribbons reappear the instant the column goes
  panelPorts.delete(windowId);
  broadcastPanelState(windowId, false);
  chrome.runtime.sendMessage({ type: "closeSelf", windowId }).catch(() => {});
}

// --- Panel open/closed tracking -------------------------------------------
// The panel connects a port on load and says which window it belongs to.
// Port disconnect = panel closed. Page ribbons in that window hide while the
// panel is open so there's only ever one visible strip.
const panelPorts = new Map(); // windowId -> port
Listen.init({ isPanelOpen: (windowId) => windowId !== null && windowId !== undefined && panelPorts.has(windowId), ensureMediaHost: () => ensureOffscreen() });
OfflineAudio.init();

async function broadcastPanelState(windowId, open) {
  try {
    const tabs = await chrome.tabs.query({ windowId, url: ["http://*/*", "https://*/*"] });
    for (const tab of tabs) {
      chrome.tabs.sendMessage(tab.id, { type: "panelState", open }).catch(() => {});
    }
  } catch {}
  Listen.broadcast(false); // the page's mini player hides while the panel is open
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "sidepanel") return;
  let winId = null;
  port.onMessage.addListener((m) => {
    if (m && m.type === "hello" && typeof m.windowId === "number") {
      winId = m.windowId;
      panelPorts.set(winId, port);
      broadcastPanelState(winId, true);
    }
  });
  port.onDisconnect.addListener(() => {
    if (winId !== null && panelPorts.get(winId) === port) {
      panelPorts.delete(winId);
      broadcastPanelState(winId, false);
    }
  });
});

// Keyboard shortcuts (reliable gesture source)
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === "listen-page" && tab) { Listen.fromTab(tab, "page"); return; }
  if (command === "listen-toggle") { Listen.command("toggle"); return; }
  if (command === "read-later" && tab) { Listen.fromTab(tab, "save"); return; } // "Save this page" (id kept for keys already set)
  if (command === "split-toggle") { Tile.command("toggle", { windowId: tab?.windowId }); return; }
  if (command === "split-next") { Tile.command("next"); return; }
  if (command === "split-prev") { Tile.command("prev"); return; }
  if (command === "open-switcher") {
    const wid = tab && tab.windowId;
    if (wid !== undefined) chrome.sidePanel.open({ windowId: wid }).catch(() => {});
    chrome.storage.local.set({ sidebar_open_switcher: Date.now() }).catch(() => {});
    return;
  }
  if (command === "open-clipboard") {
    // Open synchronously (the key press is the user gesture), then ask the
    // panel to show the clipboard with the note box focused.
    const wid = tab && tab.windowId;
    if (wid !== undefined) chrome.sidePanel.open({ windowId: wid }).catch(() => {});
    chrome.storage.local.set({ sidebar_open_clip: Date.now() }).catch(() => {});
    return;
  }
  const win = await chrome.windows.getCurrent();
  const windowId = win.id;

  if (command === "open-panel") {
    try { await chrome.sidePanel.open({ windowId }); }
    catch (e) { console.error("open panel failed:", e); }
    return;
  }
  if (command === "close-panel") {
    await closePanelForWindow(windowId);
    return;
  }
  if (command === "next-app" || command === "prev-app") {
    // Works even while an embedded app holds keyboard focus
    chrome.runtime
      .sendMessage({ type: "cycleApp", dir: command === "next-app" ? 1 : -1 })
      .catch(() => {});
  }
});

// Messages from the page ribbon and the panel.

// ── Favicon resolver ───────────────────────────────────────────────────────
// Tries several sources per site, validates that what came back is genuinely an
// image, normalises it to a ${ICON_PX}px PNG, and caches the data URI so the tower
// and the ribbon both render instantly (and offline) afterwards.
const ICON_CACHE_KEY = "icon_cache_v2";
const ICON_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ICON_PX = 64;
const iconInFlight = new Map();
let genericHashP = null;

async function sha1Hex(buf) {
  const d = await crypto.subtle.digest("SHA-1", buf);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Google's s2 service answers UNKNOWN domains with a placeholder globe rather
// than a 404 — that's the "icon" that looked broken. Hash it once so we can
// recognise and reject it instead of shipping a generic globe.
function genericGlobeHash() {
  if (!genericHashP) {
    genericHashP = (async () => {
      try {
        const probe = "nx-" + Math.random().toString(36).slice(2) + ".invalid";
        const r = await fetch("https://www.google.com/s2/favicons?domain=" + probe + "&sz=" + ICON_PX);
        if (!r.ok) return null;
        return await sha1Hex(await r.arrayBuffer());
      } catch { return null; }
    })();
  }
  return genericHashP;
}

// Some products serve no discoverable icon to an unauthenticated request: they
// have no /favicon.ico and their HTML redirects to sign-in. Third-party services
// then hand back a generic company logo, which is how Calendar, Tasks and Google
// Search all ended up wearing the same "G". These are verified, stable, distinct.
const ICON_OVERRIDES = {
  "calendar.google.com": "https://www.gstatic.com/images/branding/product/2x/calendar_48dp.png",
  "tasks.google.com":    "https://www.gstatic.com/images/branding/product/2x/tasks_48dp.png",
  "gemini.google.com":   "https://www.gstatic.com/images/branding/product/2x/gemini_48dp.png",
  "drive.google.com":    "https://www.gstatic.com/images/branding/product/2x/drive_48dp.png",
  "keep.google.com":     "https://www.gstatic.com/images/branding/product/2x/keep_48dp.png"
};

function iconSources(u) {
  const o = u.origin, h = u.hostname;
  const list = [];
  if (ICON_OVERRIDES[h]) list.push(ICON_OVERRIDES[h]);
  list.push(
    o + "/apple-touch-icon.png",              // usually the crispest
    o + "/apple-touch-icon-precomposed.png",
    o + "/favicon.ico",
    "https://icons.duckduckgo.com/ip3/" + h + ".ico", // 404s honestly on unknown hosts
    "https://www.google.com/s2/favicons?domain=" + h + "&sz=" + ICON_PX
  );
  return list;
}

function bytesToBase64(bytes) {
  let str = "", CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) str += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(str);
}

// Keep the original bytes when we can't re-encode (SVG, odd ICO, or a worker
// without OffscreenCanvas). Losing the icon entirely would be worse.
function bytesDataUrl(buf, ct) {
  return "data:" + String(ct || "image/png").split(";")[0] + ";base64," +
         bytesToBase64(new Uint8Array(buf));
}

async function pngFromBitmap(bmp) {
  const cv = new OffscreenCanvas(ICON_PX, ICON_PX);
  const ctx = cv.getContext("2d");
  const s = Math.min(ICON_PX / bmp.width, ICON_PX / bmp.height);
  const w = bmp.width * s, h = bmp.height * s;
  ctx.drawImage(bmp, (ICON_PX - w) / 2, (ICON_PX - h) / 2, w, h);
  const blob = await cv.convertToBlob({ type: "image/png" });
  return "data:image/png;base64," + bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

async function tryIconSource(src, genericHash) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const r = await fetch(src, { signal: ctl.signal, redirect: "follow" });
    if (!r.ok) return null;
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (ct && !ct.startsWith("image/")) return null;   // an HTML 404 page
    const buf = await r.arrayBuffer();
    if (buf.byteLength < 100) return null;             // 1x1 pixel / empty body
    if (genericHash && src.indexOf("s2/favicons") !== -1) {
      if (await sha1Hex(buf) === genericHash) return null; // the placeholder globe
    }
    const hash = await sha1Hex(buf);
    let bmp = null, data = null;
    try { bmp = await createImageBitmap(new Blob([buf])); } catch { bmp = null; }
    if (bmp) {
      if (bmp.width < 16 || bmp.height < 16) { if (bmp.close) bmp.close(); return null; }
      try { data = await pngFromBitmap(bmp); } catch { data = null; }
      if (bmp.close) bmp.close();
    }
    if (!data && buf.byteLength <= 60000) data = bytesDataUrl(buf, ct);
    return data ? { data, hash } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveIcon(appUrl) {
  let u;
  try { u = new URL(appUrl); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const key = u.origin;

  const store = await chrome.storage.local.get([ICON_CACHE_KEY]).catch(() => ({}));
  const cache = (store && store[ICON_CACHE_KEY]) || {};
  const hit = cache[key];
  if (hit && hit.data && Date.now() - hit.t < ICON_TTL_MS) return hit.data;
  if (iconInFlight.has(key)) return iconInFlight.get(key);

  const job = (async () => {
    const gh = await genericGlobeHash();
    for (const src of iconSources(u)) {
      const got = await tryIconSource(src, gh);
      if (!got) continue;

      // If a DIFFERENT app already uses this exact image, the source handed us a
      // generic brand logo rather than this product's icon. Keep looking.
      let taken = false;
      try {
        const cur = await chrome.storage.local.get([ICON_CACHE_KEY]);
        const map = (cur && cur[ICON_CACHE_KEY]) || {};
        for (const [origin, ent] of Object.entries(map)) {
          if (origin !== key && ent && ent.hash === got.hash) { taken = true; break; }
        }
      } catch {}
      if (taken) continue;

      try {
        const s2 = await chrome.storage.local.get([ICON_CACHE_KEY]);
        const c2 = (s2 && s2[ICON_CACHE_KEY]) || {};
        c2[key] = { data: got.data, hash: got.hash, t: Date.now(), src };
        await chrome.storage.local.set({ [ICON_CACHE_KEY]: c2 });
      } catch {}
      return got.data;
    }
    return null;
  })();

  iconInFlight.set(key, job);
  try { return await job; } finally { iconInFlight.delete(key); }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "focusBlockerMutate") {
    mutateFocusBlocker(msg.mutation)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || "Could not save distraction sites." }));
    return true;
  }

  if (msg && msg.type === "taskCalendarMutate") {
    mutateTaskCalendar(msg.mutation)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || "Could not save task." }));
    return true;
  }

  // Icon request from the tower or the page ribbon
  if (msg && msg.type === "getIcon" && msg.url) {
    resolveIcon(msg.url)
      .then((icon) => sendResponse({ icon: icon || null }))
      .catch(() => sendResponse({ icon: null }));
    return true;
  }

  // Ribbon icon click → open the panel with that app.
  // CRITICAL: sidePanel.open() must be called synchronously here — the click's
  // user gesture propagates through the message but dies at the first await.
  if (msg && msg.type === "openApp" && msg.url) {
    const windowId = sender.tab && sender.tab.windowId;
    if (windowId !== undefined) {
      chrome.sidePanel.open({ windowId }).catch((e) => console.error("sidePanel.open failed:", e));
    }
    // Queue which app to show; the panel reads it on load or via storage.onChanged.
    // Timestamp makes the value unique so repeat clicks on the same app still
    // fire onChanged (identical values don't).
    chrome.storage.local.set({ sidebar_pending_open: { url: msg.url, t: Date.now() } }).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  // Listen: the ribbon's headphones button, the players' controls, and the panel's queue.
  if (msg && msg.type === "listenPage" && sender.tab) {
    // Already listening: the headphones open the sidebar's Listen controls instead of starting over.
    // sidePanel.open() must run synchronously here to keep the click's user gesture.
    const current = Listen.state();
    if (current && current.total > 0 && !(current.error && !current.paragraph)) {
      chrome.sidePanel.open({ windowId: sender.tab.windowId }).catch((e) => console.error("sidePanel.open failed:", e));
      chrome.storage.local.set({ sidebar_open_listen: Date.now() }).catch(() => {});
      return false;
    }
    Listen.fromTab(sender.tab, "page");
    return false;
  }
  if (msg && msg.type === "listenCommand") { Listen.command(msg.cmd, msg.value); return false; }
  if (msg && msg.type === "listenLeftOff" && sender.tab) { Listen.showLeftOff(sender.tab); return false; }
  if (msg && msg.type === "listenFollow") { Listen.setFollow(msg.following, sender.tab, msg.readerItem); return false; }
  if (msg && msg.type === "tile") { Tile.command(msg.op, msg).then((r) => sendResponse(r || { ok: true })); return true; }
  if (msg && msg.type === "tileState") { Tile.state().then((state) => sendResponse({ state })); return true; }
  // A place is answered once it's stored: the Reader keeps its own copy until then (ReadingPlaceModel.post).
  if (msg && msg.type === "listenQueue" && msg.op === "place") { Listen.place(msg.id, msg).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false })); return true; }
  if (msg && msg.type === "listenQueue") { Listen.queueOp(msg.op, msg.id, msg, sender.tab); return false; }
  // iPad sync's settings and status (side panel), and a pull when a Reader page opens.
  if (msg && msg.type === "readerSync") { ReaderSync.handle(msg).then(sendResponse, () => sendResponse({ ok: false, error: "iPad sync isn't available." })); return true; }
  if (msg && msg.type === "listenAddBook" && msg.book) {
    Listen.addBook(msg.book).then((r) => sendResponse(r ? { item: r.item, existing: r.existing } : {})).catch((e) => sendResponse({ error: e.message }));
    return true;
  }
  if (msg && msg.type === "listenGetState") { sendResponse({ state: Listen.state() }); return false; }
  // Media keys, AirPods and Now Playing arrive from the offscreen page (offscreen-media.js).
  if (msg && msg.type === "listenMediaAction") { Listen.mediaAction(msg.action, msg.value); return false; }
  if (msg && msg.type === "listenMediaGet") { sendResponse({ state: Listen.mediaState() }); return false; }
  // Cloud voices: the offscreen page reports on the piece it plays; the panel asks for the voice menu.
  if (msg && msg.type === "listenCloudEvent") { Listen.cloudEvent(msg); return false; }
  if (msg && msg.type === "listenOffline") { OfflineAudio.handle(msg).then(sendResponse); return true; }
  if (msg && msg.type === "listenCloudVoices") { Listen.cloudVoices(msg.lang).then((cloud) => sendResponse({ cloud })); return true; }
  if (msg && msg.type === "listenActiveTab") {
    const query = msg.windowId !== undefined ? { active: true, windowId: msg.windowId } : { active: true, lastFocusedWindow: true };
    chrome.tabs.query(query).then(([tab]) => Listen.fromTab(tab, ListenModel.tabMode(msg.mode) === "save" ? "save" : "page")).catch(() => {});
    return false;
  }

  // Built-in Notes ribbon click follows the same gesture-safe panel path.
  if (msg && msg.type === "openClip") {
    const windowId = sender.tab && sender.tab.windowId;
    if (windowId !== undefined) {
      chrome.sidePanel.open({ windowId }).catch((e) => console.error("sidePanel.open failed:", e));
    }
    chrome.storage.local.set({ sidebar_open_clip: Date.now() }).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (msg && msg.type === "openFocus") {
    const windowId = sender.tab && sender.tab.windowId;
    if (windowId !== undefined) {
      chrome.sidePanel.open({ windowId }).catch((e) => console.error("sidePanel.open failed:", e));
    }
    chrome.storage.local.set({ sidebar_open_focus: { t: Date.now(), windowId } }).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (msg && msg.type === "openTaskCalendar") {
    const windowId = sender.tab && sender.tab.windowId;
    if (windowId !== undefined) {
      chrome.sidePanel.open({ windowId }).catch((e) => console.error("sidePanel.open failed:", e));
    }
    chrome.storage.local.set({ sidebar_open_task_calendar: { t: Date.now(), windowId } }).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (msg && msg.type === "manageApp" && typeof msg.url === "string") {
    const windowId = sender.tab && sender.tab.windowId;
    if (windowId !== undefined) {
      chrome.sidePanel.open({ windowId }).catch((e) => console.error("sidePanel.open failed:", e));
    }
    chrome.storage.local.set({ sidebar_manage_action: {
      url: msg.url, action: msg.action === "delete" ? "delete" : "edit", t: Date.now()
    } }).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  // Panel's ⊟ announces it is about to close — flip ribbons back on right away
  if (msg && msg.type === "panelClosing") {
    if (typeof msg.windowId === "number") {
      panelPorts.delete(msg.windowId);
      broadcastPanelState(msg.windowId, false);
    } else {
      // Window unknown — reset every window we're tracking
      for (const wid of [...panelPorts.keys()]) {
        panelPorts.delete(wid);
        broadcastPanelState(wid, false);
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  // Ribbon asks whether the panel is open in its window (on page load)
  if (msg && msg.type === "getPanelState") {
    const windowId = sender.tab && sender.tab.windowId;
    sendResponse({ open: windowId !== undefined && panelPorts.has(windowId) });
    return false;
  }

  // "Keep running" apps (from the panel or the ribbon) → their one pinned tab.
  if (msg && msg.type === "openKeptApp" && msg.url) {
    openKeptApp(msg.url, msg.windowId ?? sender.tab?.windowId).catch((e) => console.error("openKeptApp failed:", e));
    sendResponse({ ok: true });
    return false;
  }
  // Ribbon click on a tab-mode app → plain new tab.
  if (msg && msg.type === "openTab" && msg.url) {
    if (msg.keep) { openKeptApp(msg.url, sender.tab?.windowId).catch(() => {}); sendResponse({ ok: true }); return false; }
    chrome.tabs.create({ url: msg.url }).catch((e) => console.error("openTab failed:", e));
    sendResponse({ ok: true });
    return false;
  }

  if (msg && msg.type === "closePanel") {
    (async () => {
      let windowId = sender.tab && sender.tab.windowId;
      if (windowId === undefined) {
        try {
          const win = await chrome.windows.getCurrent();
          windowId = win.id;
        } catch {}
      }
      if (windowId !== undefined) await closePanelForWindow(windowId);
      sendResponse({ ok: true });
    })();
    return true;
  }
});


// ── Clipboard ──────────────────────────────────────────────────────────────
// Copies on web pages arrive from clip-capture.js; screenshots and copies from
// other apps come from the offscreen watcher (offscreen.html). Everything is
// stored in IndexedDB (clipdb.js) and expires after 24 hours unless pinned.
let offscreenLock = null;
async function ensureOffscreen() {
  if (!chrome.offscreen) return;
  if (offscreenLock) return offscreenLock;
  offscreenLock = (async () => {
    try {
      if (chrome.runtime.getContexts) {
        const ctx = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
        if (ctx && ctx.length) return;
      }
      // One offscreen page does both jobs: the clipboard watcher, and Listen's media session
      // (media keys, AirPods, Now Playing), which needs a silent <audio> while Listen plays.
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["CLIPBOARD", "AUDIO_PLAYBACK"],
        justification: "Keeps a 24-hour history of what you copy, for the sidebar clipboard, and lets media keys and AirPods control Listen."
      });
    } catch {}                                   // already exists, or unsupported
  })();
  try { await offscreenLock; } finally { offscreenLock = null; }
}
ensureOffscreen();
chrome.runtime.onStartup.addListener(ensureOffscreen);

chrome.alarms.get("clip-maint").then((a) => {
  if (!a) chrome.alarms.create("clip-maint", { periodInMinutes: 30 });
}).catch(() => {});
// Books in Listen's Recently removed are deleted 30 days after removal (also checked on worker start).
chrome.alarms.get("listen-removed").then((a) => {
  if (!a) chrome.alarms.create("listen-removed", { periodInMinutes: 24 * 60 });
}).catch(() => {});
// iPad sync pulls every 2 minutes while a Reader link is set (the alarm exists only then).
ReaderSync.init();
chrome.alarms.onAlarm.addListener((a) => {
  if (a && a.name === "listen-removed") Listen.purgeRemoved();
  if (a && a.name === ReaderSyncModel.ALARM) ReaderSync.tick();
  if (a && a.name === "clip-maint") {
    ClipDB.prune().catch(() => {});
    ensureOffscreen();
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;
  if (msg.type === "clipCapture" && typeof msg.text === "string") {
    const src = msg.source && typeof msg.source.url === "string"
      ? { url: msg.source.url.slice(0, 2000), title: String(msg.source.title || "").slice(0, 300) }
      : null;
    ClipDB.addText(msg.text, src).then((r) => { if (r && r.changed) ClipDB.notify(); }).catch(() => {});
    return false;
  }
  if (msg.type === "clipWatchGetConfig") {
    chrome.storage.local.get(["clip_watch"])
      .then((d) => sendResponse({ enabled: d.clip_watch !== false }))
      .catch(() => sendResponse({ enabled: true }));
    return true;
  }
  if (msg.type === "clipWatchStatus") {
    chrome.storage.local.set({ clip_watch_status: { ok: !!msg.ok, at: Date.now() } }).catch(() => {});
    return false;
  }
  if (msg.type === "clipEnsure") {
    ensureOffscreen();
    return false;
  }
  return false;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.clip_watch) {
    chrome.runtime.sendMessage({ type: "clipWatchConfig", enabled: changes.clip_watch.newValue !== false })
      .catch(() => {});
  }
});

// ── Focus website usage ────────────────────────────────────────────────────
// Only foreground hostnames are recorded while the Focus timer is running.
// The site ledger stays in chrome.storage.local; paths, page titles, and full
// URLs are never written to it. Every event closes the previous segment and
// begins a new one, while the minute alarm bounds gaps after sleep or a worker
// restart. Reconciliations are serialized so tab, idle, and Focus events cannot
// overwrite each other's duration updates.
const FOCUS_STATE_KEY = "sidebar_focus_state_v1";
const FOCUS_SITES_KEY = "sidebar_focus_sites_v1";
const FOCUS_SITE_ENABLED_KEY = "sidebar_focus_site_tracking_enabled_v1";
const FOCUS_SITE_ALARM = "focus-site-tick";
const FOCUS_BLOCK_RULE_ID = 2000;
let focusSiteQueue = Promise.resolve();
let focusBlockerQueue = Promise.resolve();

function focusBlockOverlay(blocked) {
  const id = "sidebar-focus-block-overlay";
  const existing = document.getElementById(id);
  if (!blocked) {
    if (existing) {
      const priorFocus = existing.__sidebarPriorFocus;
      existing.__sidebarCleanup?.();
      existing.remove();
      if (document.hasFocus() && priorFocus?.isConnected && typeof priorFocus.focus === "function") {
        priorFocus.focus({ preventScroll: true });
      }
    }
    return;
  }
  if (existing) { existing.__sidebarRefocus?.(); return; }
  if (!document.documentElement) return;

  const host = document.createElement("div");
  host.id = id;
  host.__sidebarPriorFocus = document.activeElement;
  host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;display:block!important;background:#0c1b14!important;";
  const shadow = host.attachShadow({ mode: "closed" });
  // Keyboard events inside an iframe do not bubble into the blocked page's
  // window. A visual overlay alone leaves page-wide shortcuts and focused
  // inputs active behind it.
  const frame = document.createElement("iframe");
  frame.setAttribute("title", "Focus distraction blocker");
  frame.setAttribute("src", "about:blank");
  frame.style.cssText = "display:block;width:100%;height:100%;border:0;background:#0c1b14;";
  shadow.append(frame);
  document.documentElement.append(host);

  let button = null;
  function focusOverlay() {
    if (!host.isConnected || !document.hasFocus() || !button) return;
    try { frame.contentWindow.focus(); } catch {}
    button.focus({ preventScroll: true });
  }
  host.__sidebarRefocus = focusOverlay;
  function buildFrame() {
    const doc = frame.contentDocument;
    if (!doc?.body || doc.body.hasChildNodes()) return;
    doc.documentElement.style.cssText = "height:100%;margin:0;background:#0c1b14;";
    doc.body.style.cssText = "box-sizing:border-box;min-height:100%;margin:0;padding:24px;display:grid;place-items:center;background:#0c1b14;";
    const card = doc.createElement("div");
    card.style.cssText = "box-sizing:border-box;width:min(100%,460px);padding:36px;border:1px solid #3b5546;border-radius:24px;background:#14271e;color:#f7eedd;font:16px/1.55 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;text-align:center;box-shadow:0 24px 80px #0008;";
    const mark = doc.createElement("div");
    mark.textContent = "✦";
    mark.style.cssText = "font-size:34px;color:#f3c76f;margin-bottom:12px;";
    const title = doc.createElement("h1");
    title.textContent = "Stay in your flow";
    title.style.cssText = "margin:0 0 10px;font:bold 30px/1.2 Georgia,serif;color:#f7eedd;";
    const desc = doc.createElement("p");
    desc.textContent = "This site is on your distraction list while Focus is running.";
    desc.style.cssText = "margin:0 0 24px;color:#cecbb6;";
    button = doc.createElement("button");
    button.textContent = "Open Focus";
    button.type = "button";
    button.style.cssText = "cursor:pointer;border:0;border-radius:12px;background:#f3c76f;color:#2a1d08;padding:12px 22px;font:600 15px -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;";
    button.addEventListener("click", () => chrome.runtime.sendMessage({ type: "openFocus" }).catch(() => {}));
    card.append(mark, title, desc, button);
    doc.body.append(card);
    // A lone button must not let Tab escape back to links or editors in the
    // blocked page. Keep all other keys inside this separate document.
    doc.addEventListener("keydown", (event) => {
      if (event.key === "Tab") { event.preventDefault(); button.focus({ preventScroll: true }); }
    }, true);
    focusOverlay();
  }
  frame.addEventListener("load", buildFrame);
  buildFrame();

  const redirectFocus = (event) => {
    if (event.target !== host && event.target !== frame) queueMicrotask(focusOverlay);
  };
  const stopPageKey = (event) => {
    if (!host.isConnected) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    focusOverlay();
  };
  const onWindowFocus = () => queueMicrotask(focusOverlay);
  document.addEventListener("focusin", redirectFocus, true);
  for (const type of ["keydown", "keypress", "keyup", "beforeinput"]) {
    window.addEventListener(type, stopPageKey, true);
  }
  window.addEventListener("focus", onWindowFocus, true);
  document.addEventListener("visibilitychange", onWindowFocus, true);
  host.__sidebarCleanup = () => {
    document.removeEventListener("focusin", redirectFocus, true);
    for (const type of ["keydown", "keypress", "keyup", "beforeinput"]) {
      window.removeEventListener(type, stopPageKey, true);
    }
    window.removeEventListener("focus", onWindowFocus, true);
    document.removeEventListener("visibilitychange", onWindowFocus, true);
  };
}

async function reconcileFocusBlocker() {
  const data = await chrome.storage.local.get([FOCUS_STATE_KEY, FOCUS_BLOCKER_KEY]);
  const sites = FocusBlockerModel.blockedSites(data[FOCUS_BLOCKER_KEY], data[FOCUS_STATE_KEY]);
  const nextRule = FocusBlockerModel.networkRule(sites, FOCUS_BLOCK_RULE_ID);
  try {
    const rules = await chrome.declarativeNetRequest.getDynamicRules();
    const current = rules.find((rule) => rule.id === FOCUS_BLOCK_RULE_ID);
    if (JSON.stringify(current || null) !== JSON.stringify(nextRule)) {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: [FOCUS_BLOCK_RULE_ID],
        addRules: nextRule ? [nextRule] : []
      });
    }
  } catch (error) {
    console.error("Focus network rules failed:", error);
  }

  // Declarative rules cover future loads. Keep already-open pages in place and
  // cover them; removing the overlay on pause restores the exact page state.
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.allSettled(tabs.filter((tab) => Number.isInteger(tab.id)).map((tab) =>
    chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: focusBlockOverlay,
      args: [FocusBlockerModel.matches(tab.url, sites)]
    })
  ));
}

function queueFocusBlockerReconcile() {
  focusBlockerQueue = focusBlockerQueue.then(reconcileFocusBlocker, reconcileFocusBlocker)
    .catch((error) => console.error("Focus blocker failed:", error));
  return focusBlockerQueue;
}

async function currentFocusSite() {
  const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  const win = windows.find((item) => item.focused && !item.incognito);
  // Research often means reading without touching the keyboard. Keep the
  // active site eligible for five minutes before treating the Mac as idle.
  if (!win || await chrome.idle.queryState(300) !== "active") return null;
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  const site = FocusSiteModel.siteFromTab(tab);
  if (!site || !Number.isInteger(tab.id)) return null;
  return { site, tabId: tab.id, windowId: win.id };
}

async function reconcileFocusSite() {
  const data = await chrome.storage.local.get([FOCUS_STATE_KEY, FOCUS_SITES_KEY, FOCUS_SITE_ENABLED_KEY, FOCUS_BLOCKER_KEY]);
  const focus = data[FOCUS_STATE_KEY];
  const running = focus?.phase === "focus" && Number.isFinite(focus.focus?.startedAt);
  let next = running && data[FOCUS_SITE_ENABLED_KEY] !== false ? await currentFocusSite() : null;
  if (next && FocusBlockerModel.matches(next.site, FocusBlockerModel.blockedSites(data[FOCUS_BLOCKER_KEY], focus))) next = null;
  const updated = FocusSiteModel.advance(data[FOCUS_SITES_KEY], next, Date.now());
  if (JSON.stringify(updated) !== JSON.stringify(data[FOCUS_SITES_KEY])) {
    await chrome.storage.local.set({ [FOCUS_SITES_KEY]: updated });
  }
}

function queueFocusSiteReconcile() {
  focusSiteQueue = focusSiteQueue.then(reconcileFocusSite, reconcileFocusSite)
    .catch((error) => console.error("Focus site tracking failed:", error));
  return focusSiteQueue;
}

chrome.idle.setDetectionInterval(300);
chrome.alarms.get(FOCUS_SITE_ALARM).then((alarm) => {
  if (!alarm) chrome.alarms.create(FOCUS_SITE_ALARM, { periodInMinutes: 1 });
}).catch(() => {});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FOCUS_SITE_ALARM) queueFocusSiteReconcile();
});
chrome.tabs.onActivated.addListener(queueFocusSiteReconcile);
chrome.tabs.onRemoved.addListener(queueFocusSiteReconcile);
chrome.tabs.onReplaced.addListener(queueFocusSiteReconcile);
chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.url) queueFocusSiteReconcile();
});
chrome.windows.onFocusChanged.addListener(queueFocusSiteReconcile);
chrome.windows.onRemoved.addListener(queueFocusSiteReconcile);
chrome.idle.onStateChanged.addListener(queueFocusSiteReconcile);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes[FOCUS_STATE_KEY] || changes[FOCUS_SITE_ENABLED_KEY] || changes[FOCUS_BLOCKER_KEY])) {
    queueFocusSiteReconcile();
  }
  if (area === "local" && (changes[FOCUS_STATE_KEY] || changes[FOCUS_BLOCKER_KEY])) {
    queueFocusBlockerReconcile();
  }
});
queueFocusSiteReconcile();
chrome.runtime.onStartup.addListener(queueFocusSiteReconcile);
queueFocusBlockerReconcile();
chrome.runtime.onStartup.addListener(queueFocusBlockerReconcile);

// Right-click an image → "Save image to Sidebar clipboard"
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "clip-image" || !info.srcUrl) return;
  try {
    const r = await fetch(info.srcUrl);
    const blob = await r.blob();
    const res = await ClipDB.addImage(blob, {
      url: info.pageUrl || (tab && tab.url) || "",
      title: (tab && tab.title) || ""
    });
    if (res && res.changed) ClipDB.notify();
  } catch (err) {
    console.error("saving image to clipboard failed", err);
  }
});

// Right-click → Listen to selection / this page / from here, or Save page (the old menu ids, until
// the menus are made again on update, save too)
chrome.contextMenus.onClicked.addListener((info, tab) => {
  const modes = { "listen-selection": "selection", "listen-page": "page", "listen-here": "here", "save-page": "save", "save-page-action": "save", "listen-later": "save", "read-later": "save", "read-later-action": "save" };
  if (modes[info.menuItemId] && tab) Listen.fromTab(tab, modes[info.menuItemId]);
});

// "Keep running" apps live in one pinned tab each, so closing the sidebar never stops them (music,
// timers, calls). Opening the app again brings that tab forward instead of starting a second copy.
async function openKeptApp(url, windowId) {
  let origin;
  try { origin = new URL(url).origin; } catch { return; }
  const pinned = await chrome.tabs.query({ pinned: true });
  const found = pinned.find((tab) => { try { return new URL(tab.url || tab.pendingUrl).origin === origin; } catch { return false; } });
  if (found) {
    await chrome.tabs.update(found.id, { active: true });
    await chrome.windows.update(found.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url, pinned: true, active: true, ...(Number.isInteger(windowId) ? { windowId } : {}) });
}
