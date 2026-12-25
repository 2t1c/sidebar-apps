// Always-visible app ribbon injected on the right edge of every page.
// Clicking an icon asks the background to open the side panel with that app —
// the click's user gesture propagates through the message, which is what
// makes sidePanel.open() legal there.
(function () {
  if (window.top !== window.self) return;
  if (!/^https?:/.test(location.protocol)) return;

  // "Listen from here" reads from the paragraph that was right-clicked; listen-page.js (same
  // isolated world) picks this up when the menu item runs.
  document.addEventListener("contextmenu", (event) => { window.__sidebarContextTarget = event.target; }, true);

  // A saved Listen article opened again: ask the worker to mark where you left off.
  // (Same URL rule as ListenModel.normalizeUrl: no anchor, no tracking parameters.)
  try {
    const norm = (url) => { try { const u = new URL(url); u.hash = ""; for (const k of [...u.searchParams.keys()]) if (/^(utm_|ref$|ref_src$|s$|t$|fbclid$|gclid$)/i.test(k)) u.searchParams.delete(k); return u.toString(); } catch { return url; } };
    chrome.storage.local.get("listen_queue_v1").then((d) => {
      const here = norm(location.href);
      const item = (d.listen_queue_v1 || []).find((q) => q.source !== "file" && q.status !== "done" && norm(q.url) === here);
      if (item && ((item.index || 0) > 0 || (item.charIndex || 0) > 0)) chrome.runtime.sendMessage({ type: "listenLeftOff" }).catch(() => {});
    }).catch(() => {});
  } catch {}

  // After an extension reload the previous content script's context is dead —
  // its ribbon still sits in the DOM but every click is a no-op. Always replace
  // any existing ribbon rather than bailing out, so the live script owns it.
  const stale = document.getElementById("__sidebar_apps_host__");
  if (stale) stale.remove();

  // True only while this script can still reach the extension APIs.
  const extAlive = () => {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; }
  };

  const STORAGE_KEY = "sidebar_apps_v7";
  const NOTES_POSITION_KEY = "sidebar_notes_position_v1";
  const FOCUS_POSITION_KEY = "sidebar_focus_position_v1";
  const TASK_CALENDAR_POSITION_KEY = "sidebar_task_calendar_position_v1";
  const FOCUS_STATE_KEY = "sidebar_focus_state_v1";
  const ACTIVE_KEY = "sidebar_active_v7";
  const HIDDEN_KEY = "strip_hidden_" + location.origin;
  const THEME_PREF_KEY = "sidebar_theme_pref";
  const darkMedia = matchMedia("(prefers-color-scheme: dark)");
  let themePref = "system";

  let apps = [];
  let notesPosition = 0;
  let focusPosition = 0;
  let taskCalendarPosition = 0;
  let focusNeedsAttention = false;
  let activeIdx = -1;
  let host, shadow, stripEl, peekEl, appsEl, closeEl, actionMenuEl;
  let actionTarget = null;
  let userHidden = false; // − button, persisted per-origin
  let panelOpen = false;  // side panel open in this window → ribbon yields

  function localDateKey(now = Date.now()) {
    const date = new Date(now);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  function refreshFocusAttention(state) {
    const list = Array.isArray(state?.checklist) ? state.checklist : [];
    const done = new Set(state?.checks?.[localDateKey()] || []);
    focusNeedsAttention = list.length > 0 && list.some((item) => !done.has(item.id));
  }

  async function refreshFocusBadge() {
    if (!extAlive()) return;
    try {
      const data = await chrome.storage.local.get([FOCUS_STATE_KEY]);
      const before = focusNeedsAttention;
      refreshFocusAttention(data[FOCUS_STATE_KEY]);
      if (before !== focusNeedsAttention) render();
    } catch {}
  }

  function scheduleFocusDayRollover() {
    const now = new Date();
    const nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
    setTimeout(() => { refreshFocusBadge(); scheduleFocusDayRollover(); }, Math.max(1000, nextDay - now.getTime() + 1000));
  }

  // Match the panel: Light / Dark when chosen there, otherwise the system appearance.
  function applyTheme() {
    if (!host) return;
    const dark = themePref === "autumn" || (themePref !== "parchment" && darkMedia.matches);
    host.dataset.theme = dark ? "dark" : "light";
  }

  function updateVisibility() {
    if (!stripEl) return;
    // Panel open  -> collapse handle (click = back to ribbon)
    // Ribbon hidden -> peek handle (click = show ribbon)
    // Otherwise     -> the ribbon itself
    stripEl.style.display = !panelOpen && !userHidden ? "" : "none";
    peekEl.style.display = !panelOpen && userHidden ? "flex" : "none";
    if (closeEl) closeEl.style.display = panelOpen ? "flex" : "none";
  }

  const cssText = `
    /* One palette per theme; the host's data-theme picks it. */
    :host {
      --rb-bg: rgba(20, 39, 30, 0.92);
      --rb-menu: #1c3428;
      --rb-border: rgba(244, 226, 180, 0.16);
      --rb-hover: rgba(244, 226, 180, 0.10);
      --rb-plate: rgba(244, 226, 180, 0.04);
      --rb-text: #f7eedd;
      --rb-text-dim: #cecbb6;
      --rb-text-faint: #abb39c;
      --rb-accent: #f3c76f;
      --rb-danger: #ff8593;
      --rb-shadow: 0 4px 16px rgba(0, 0, 0, 0.26);
    }
    :host([data-theme="light"]) {
      --rb-bg: rgba(253, 254, 254, 0.92);
      --rb-menu: #fdfefe;
      --rb-border: rgba(21, 58, 42, 0.16);
      --rb-hover: rgba(29, 97, 69, 0.10);
      --rb-plate: rgba(21, 58, 42, 0.04);
      --rb-text: #15271f;
      --rb-text-dim: #3e5348;
      --rb-text-faint: #51645a;
      --rb-accent: #1d6145;
      --rb-danger: #b23a08;
      --rb-shadow: 0 4px 16px rgba(18, 48, 36, 0.14);
    }
    /* Compact floating pill on the right edge, vertically centered like a
       side-mounted macOS Dock. Sized to its icons; scrolls internally if the
       app list is long. Never touches the top-right corner. */
    .strip {
      /* Centered with auto margins rather than a transform: transforms on a
         fixed element are fragile if any page style touches them. */
      position: fixed;
      top: 0;
      bottom: 0;
      height: fit-content;
      margin-top: auto;
      margin-bottom: auto;
      right: 0;
      width: 46px;
      max-height: calc(100vh - 160px);
      box-sizing: border-box;
      padding: 6px 0 8px;
      border-radius: 10px 0 0 10px;
      background: var(--rb-bg);
      backdrop-filter: blur(14px) saturate(140%);
      -webkit-backdrop-filter: blur(14px) saturate(140%);
      border: 1px solid var(--rb-border);
      border-right: none;
      box-shadow: var(--rb-shadow);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      pointer-events: auto;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .collapse-btn {
      width: 30px;
      height: 20px;
      border: none;
      background: transparent;
      color: var(--rb-text-faint);
      cursor: pointer;
      font-size: 14px;
      line-height: 1;
      border-radius: 6px;
      padding: 0;
      margin-bottom: 2px;
      transition: background 0.12s, color 0.12s;
    }
    .collapse-btn:hover { background: var(--rb-hover); color: var(--rb-text); }
    .apps {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      overflow-y: auto;
      width: 100%;
      scrollbar-width: none;
    }
    .apps::-webkit-scrollbar { width: 0; }
    .app-item { position: relative; width: 36px; height: 36px; flex: none; }
    .app-action { position: absolute; right: -5px; top: -8px; width: 24px; height: 24px; display: grid; place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--rb-text-faint); cursor: pointer; opacity: 0; pointer-events: none; }
    .app-action span { width: 16px; height: 16px; display: grid; place-items: center; border: 1px solid var(--rb-border); border-radius: 6px; background: var(--rb-menu); font-size: 11px; line-height: 1; }
    .app-action:hover span { color: var(--rb-text); }
    .app-item:hover .app-action, .app-item:focus-within .app-action { opacity: 1; pointer-events: auto; }
    .app-action:focus-visible { opacity: 1; outline: 2px solid var(--rb-accent); }
    .action-menu { position: absolute; right: 42px; z-index: 12; width: 108px; padding: 4px; border: 1px solid var(--rb-border); border-radius: 10px; background: var(--rb-menu); box-shadow: var(--rb-shadow); }
    .action-menu[hidden], .action-menu button[hidden] { display: none; }
    .action-menu button { display: block; width: 100%; min-height: 27px; border: 0; border-radius: 6px; background: transparent; color: var(--rb-text); font: 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; text-align: left; cursor: pointer; }
    .action-menu button:hover, .action-menu button:focus-visible { background: var(--rb-hover); }
    .action-menu .remove { color: var(--rb-danger); }
    .app-btn {
      position: relative;
      width: 36px;
      height: 36px;
      border: none;
      background: transparent;
      border-radius: 10px;
      cursor: pointer;
      padding: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background 0.16s ease;
      flex-shrink: 0;
    }
    .app-btn:hover { background: var(--rb-hover); }
    .app-btn:focus-visible { outline: 2px solid var(--rb-accent); outline-offset: 1px; }
    .app-btn.active { background: var(--rb-hover); }
    /* accent marker on the currently-open app */
    .app-btn.active::before {
      content: "";
      position: absolute;
      left: -1px;
      top: 50%;
      width: 3px;
      height: 16px;
      margin-top: -8px;
      border-radius: 0 3px 3px 0;
      background: var(--rb-accent);
      pointer-events: none;
    }
    /* identical plate under every favicon so a ragged set reads as one dock */
    .ico {
      width: 28px;
      height: 28px;
      border-radius: 6px;
      background: var(--rb-plate);
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      opacity: 0.9;
      transition: opacity 0.16s ease;
      pointer-events: none;
    }
    .app-btn:hover .ico,
    .app-btn.active .ico { opacity: 1; }
    .ico img { width: 22px; height: 22px; object-fit: contain; border-radius: 4px; pointer-events: none; }
    .notes-btn .ico, .focus-btn .ico, .task-calendar-btn .ico { color: var(--rb-text-dim); }
    .notes-btn .ico svg { width: 18px; height: 18px; pointer-events: none; }
    .focus-btn .ico svg { width: 19px; height: 19px; pointer-events: none; }
    .task-calendar-btn .ico svg { width: 19px; height: 19px; pointer-events: none; }
    .listen-btn { margin-top: 4px; }
    .listen-btn .ico { color: var(--rb-text-dim); }
    .listen-btn .ico svg { width: 18px; height: 18px; pointer-events: none; }
    .listen-btn.playing .ico { color: var(--rb-accent); }
    .focus-btn.needs-attention::after { content: ""; position: absolute; right: 2px; bottom: 2px; width: 7px; height: 7px; border-radius: 50%; background: var(--rb-accent); box-shadow: 0 0 0 2px var(--rb-menu); }
    .ico .fallback {
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      font-weight: 600;
      pointer-events: none;
    }
    /* styled tooltip (native title is slow and looks foreign) */
    .app-btn[data-tip]:hover::after {
      opacity: 0;
      animation: tipIn 0.12s ease 0.4s forwards;
      content: attr(data-tip);
      position: absolute;
      right: 46px;
      top: 50%;
      transform: translateY(-50%);
      background: var(--rb-menu);
      color: var(--rb-text);
      padding: 5px 9px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 500;
      white-space: nowrap;
      border: 1px solid var(--rb-border);
      box-shadow: var(--rb-shadow);
      pointer-events: none;
      z-index: 10;
    }
    /* Edge handles: .peek reveals the ribbon, .panel-close collapses the
       open side panel back to the ribbon. Same size/position, opposite arrows. */
    .peek {
      position: fixed;
      top: 50%;
      right: 0;
      transform: translateY(-50%);
      width: 16px;
      height: 48px;
      border: 1px solid var(--rb-border);
      border-right: none;
      background: var(--rb-bg);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      color: var(--rb-text-dim);
      border-radius: 10px 0 0 10px;
      box-shadow: var(--rb-shadow);
      cursor: pointer;
      font-size: 10px;
      pointer-events: auto;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 0;
      transition: width 0.12s, color 0.12s;
    }
    .peek:hover { width: 20px; color: var(--rb-text); }
    .panel-close { color: var(--rb-accent); }
    .panel-close:hover { color: var(--rb-text); }

    @keyframes tipIn { to { opacity: 1; } }

    @media (prefers-reduced-motion: reduce) {
      .strip, .app-btn, .ico, .peek { transition: none !important; }
      .app-btn[data-tip]:hover::after {
        animation-delay: 0s;
        animation-duration: 0.01ms;
      }
    }
  `;

  function init() {
    host = document.createElement("div");
    host.id = "__sidebar_apps_host__";
    host.style.cssText =
      "all: initial; position: fixed; top: 0; right: 0; height: 100vh; width: 0; z-index: 2147483647; pointer-events: none;";
    applyTheme();
    darkMedia.addEventListener("change", applyTheme);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) applyTheme(); });
    (document.body || document.documentElement).appendChild(host);
    shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `
      <div class="strip" id="strip">
        <button class="collapse-btn" id="collapse" title="Hide ribbon on this site">›</button>
        <div class="apps" id="apps"></div>
        <button class="app-btn listen-btn" id="listen" type="button" data-tip="Listen to this page" aria-label="Listen to this page"><span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4.5" height="6.5" rx="1.5"/><rect x="16.5" y="14" width="4.5" height="6.5" rx="1.5"/></svg></span></button>
        <div class="action-menu" id="action-menu" hidden><button type="button" id="action-edit">Edit app</button><button type="button" class="remove" id="action-remove">Remove app</button></div>
      </div>
      <button class="peek" id="peek" title="Show ribbon">⏵</button>
      <button class="peek panel-close" id="panel-close" title="Collapse to ribbon">⏴</button>
    `;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(cssText);
      shadow.adoptedStyleSheets = [sheet];
    } catch {
      const st = document.createElement("style");
      st.textContent = cssText;
      shadow.prepend(st);
    }
    stripEl = shadow.getElementById("strip");
    peekEl = shadow.getElementById("peek");
    closeEl = shadow.getElementById("panel-close");
    const listenEl = shadow.getElementById("listen");
    listenEl.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!extAlive()) { host.remove(); return; }
      try { chrome.runtime.sendMessage({ type: "listenPage" }).catch(() => {}); }
      catch { host.remove(); }
    });
    appsEl = shadow.getElementById("apps");
    actionMenuEl = shadow.getElementById("action-menu");
    shadow.getElementById("action-edit").addEventListener("click", (event) => { event.stopPropagation(); sendManageAction("edit"); });
    shadow.getElementById("action-remove").addEventListener("click", (event) => { event.stopPropagation(); sendManageAction("delete"); });
    document.addEventListener("click", () => { actionMenuEl.hidden = true; actionTarget = null; });
    document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !actionMenuEl.hidden) { actionMenuEl.hidden = true; actionTarget = null; } });

    shadow.getElementById("collapse").addEventListener("click", () => {
      userHidden = true;
      if (extAlive()) chrome.storage.local.set({ [HIDDEN_KEY]: true }).catch(() => {});
      updateVisibility();
    });
    closeEl.addEventListener("click", () => {
      if (!extAlive()) { host.remove(); return; }
      // Optimistic: flip to ribbon immediately, the broadcast confirms it
      panelOpen = false;
      updateVisibility();
      try { chrome.runtime.sendMessage({ type: "closePanel" }).catch(() => {}); }
      catch { host.remove(); }
    });

    peekEl.addEventListener("click", () => {
      userHidden = false;
      if (extAlive()) chrome.storage.local.remove(HIDDEN_KEY).catch(() => {});
      updateVisibility();
    });

    // App list lives in storage.sync (falls back to local if sync is empty)
    try {
      Promise.all([
        chrome.storage.sync.get([STORAGE_KEY, NOTES_POSITION_KEY, FOCUS_POSITION_KEY, TASK_CALENDAR_POSITION_KEY]).catch(() => ({})),
        chrome.storage.local.get([STORAGE_KEY, NOTES_POSITION_KEY, FOCUS_POSITION_KEY, TASK_CALENDAR_POSITION_KEY, FOCUS_STATE_KEY, HIDDEN_KEY, ACTIVE_KEY, THEME_PREF_KEY]).catch(() => ({}))
      ]).then(([sync, local]) => {
        apps = sync[STORAGE_KEY] || local[STORAGE_KEY] || [];
        const savedPosition = sync[NOTES_POSITION_KEY] ?? local[NOTES_POSITION_KEY];
        notesPosition = Number.isInteger(savedPosition) ? Math.max(0, Math.min(savedPosition, apps.length)) : apps.length;
        const savedFocusPosition = sync[FOCUS_POSITION_KEY] ?? local[FOCUS_POSITION_KEY];
        focusPosition = Number.isInteger(savedFocusPosition) ? Math.max(0, Math.min(savedFocusPosition, apps.length + 1)) : apps.length + 1;
        const savedCalendarPosition = sync[TASK_CALENDAR_POSITION_KEY] ?? local[TASK_CALENDAR_POSITION_KEY];
        taskCalendarPosition = Number.isInteger(savedCalendarPosition) ? Math.max(0, Math.min(savedCalendarPosition, apps.length + 2)) : apps.length + 2;
        refreshFocusAttention(local[FOCUS_STATE_KEY]);
        themePref = local[THEME_PREF_KEY] || "system";
        applyTheme();
        activeIdx = typeof local[ACTIVE_KEY] === "number" ? local[ACTIVE_KEY] : -1;
        render();
        userHidden = !!local[HIDDEN_KEY];
        updateVisibility();
      }).catch(() => host.remove());
    } catch { host.remove(); return; }

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[THEME_PREF_KEY]) {
        themePref = changes[THEME_PREF_KEY].newValue || "system";
        applyTheme();
      }
      if ((area === "sync" || area === "local") && changes[STORAGE_KEY]) {
        const v = changes[STORAGE_KEY].newValue;
        if (Array.isArray(v)) { apps = v; render(); }
      }
      if (area === "local" && changes[ACTIVE_KEY]) {
        const v = changes[ACTIVE_KEY].newValue;
        activeIdx = typeof v === "number" ? v : -1;
        render();
      }
      if ((area === "sync" || area === "local") && changes[NOTES_POSITION_KEY]) {
        const value = changes[NOTES_POSITION_KEY].newValue;
        if (Number.isInteger(value)) { notesPosition = Math.max(0, Math.min(value, apps.length)); render(); }
      }
      if ((area === "sync" || area === "local") && changes[FOCUS_POSITION_KEY]) {
        const value = changes[FOCUS_POSITION_KEY].newValue;
        if (Number.isInteger(value)) { focusPosition = Math.max(0, Math.min(value, apps.length + 1)); render(); }
      }
      if ((area === "sync" || area === "local") && changes[TASK_CALENDAR_POSITION_KEY]) {
        const value = changes[TASK_CALENDAR_POSITION_KEY].newValue;
        if (Number.isInteger(value)) { taskCalendarPosition = Math.max(0, Math.min(value, apps.length + 2)); render(); }
      }
      if (area === "local" && changes[FOCUS_STATE_KEY]) { refreshFocusAttention(changes[FOCUS_STATE_KEY].newValue); render(); }
    });

    // Hide the ribbon while the side panel is open (its tower replaces us)
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === "ribbonPing") { sendResponse({ alive: true }); return; }
      if (msg && msg.type === "panelState") {
        panelOpen = !!msg.open;
        updateVisibility();
      }
      if (msg && msg.type === "listenState") {
        const listen = shadow.getElementById("listen");
        const playing = !!(msg.state && msg.tabId !== undefined && msg.state.playing);
        listen.classList.toggle("playing", playing);
        listen.dataset.tip = msg.state ? "Listening controls" : "Listen to this page";
        listen.setAttribute("aria-label", listen.dataset.tip);
      }
    });

    // Pull-based safety net: broadcasts can be missed if the background worker
    // restarts, which would strand the ribbon hidden. Re-check whenever the
    // user comes back to this tab.
    refreshPanelState();
    scheduleFocusDayRollover();
    window.addEventListener("focus", () => { refreshPanelState(); refreshFocusBadge(); });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) { refreshPanelState(); refreshFocusBadge(); }
    });
  }

  function refreshPanelState() {
    if (!chrome.runtime?.id) return;
    chrome.runtime.sendMessage({ type: "getPanelState" })
      .then((r) => {
        panelOpen = !!(r && r.open);
        updateVisibility();
      })
      .catch(() => {});
  }

  function render() {
    appsEl.innerHTML = "";
    actionMenuEl.hidden = true;
    actionTarget = null;
    const sequence = apps.slice();
    sequence.splice(Math.min(notesPosition, apps.length), 0, "notes");
    sequence.splice(Math.min(focusPosition, apps.length + 1), 0, "focus");
    sequence.splice(Math.min(taskCalendarPosition, apps.length + 2), 0, "task-calendar");
    for (const entry of sequence) {
      if (entry === "notes") {
        const notes = document.createElement("button");
        notes.className = "app-btn notes-btn";
        notes.dataset.tip = "Clipboard & quick notes";
        notes.setAttribute("aria-label", "Open Clipboard and quick notes");
        notes.innerHTML = '<span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="3" width="8" height="4" rx="1.5"/><path d="M16 5h1.5A1.5 1.5 0 0 1 19 6.5v13a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-13A1.5 1.5 0 0 1 6.5 5H8"/><path d="M9 12h6M9 16h4"/></svg></span>';
        notes.addEventListener("click", (e) => {
          e.stopPropagation();
          if (!extAlive()) { host.remove(); return; }
          try { chrome.runtime.sendMessage({ type: "openClip" }).catch(() => {}); }
          catch { host.remove(); }
        });
        appendRibbonItem(notes, "notes", true);
        continue;
      }
      // Today (the focus button) holds the calendar too, so the calendar has no ribbon spot of its own.
      if (entry === "task-calendar") continue;
      if (entry === "focus") {
        const focus = document.createElement("button");
        focus.className = "app-btn focus-btn" + (focusNeedsAttention ? " needs-attention" : "");
        focus.dataset.tip = "Today";
        focus.setAttribute("aria-label", "Open Today: focus timer and schedule" + (focusNeedsAttention ? ", checklist incomplete" : ""));
        focus.innerHTML = '<span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 13V8m0 5 3 2M9 2h6"/></svg></span>';
        focus.addEventListener("click", (event) => {
          event.stopPropagation();
          if (!extAlive()) { host.remove(); return; }
          try { chrome.runtime.sendMessage({ type: "openFocus" }).catch(() => {}); }
          catch { host.remove(); }
        });
        appendRibbonItem(focus, "focus", true);
        continue;
      }
      if (entry === "task-calendar") {
        const calendar = document.createElement("button");
        calendar.className = "app-btn task-calendar-btn";
        calendar.dataset.tip = "Task calendar";
        calendar.setAttribute("aria-label", "Open task calendar");
        calendar.innerHTML = '<span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M8 15h3"/></svg></span>';
        calendar.addEventListener("click", (event) => {
          event.stopPropagation();
          if (!extAlive()) { host.remove(); return; }
          try { chrome.runtime.sendMessage({ type: "openTaskCalendar" }).catch(() => {}); }
          catch { host.remove(); }
        });
        appendRibbonItem(calendar, "task-calendar", true);
        continue;
      }
      // Apps kept in the sidebar's All apps library stay off the page ribbon too.
      if (entry && entry.inRail === false) continue;
      const app = entry;
      const idx = apps.indexOf(app);
      const btn = document.createElement("button");
      btn.className = "app-btn" + (idx === activeIdx ? " active" : "");
      btn.dataset.tip = app.name + (app.mode === "tab" ? " · opens in tab" : "");
      btn.setAttribute("aria-label", btn.dataset.tip);
      const plate = document.createElement("span");
      plate.className = "ico";
      addFallback(plate, app);
      btn.appendChild(plate);
      requestIcon(plate, app.url);

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        // Context dies when the extension reloads; a dead ribbon should get out
        // of the way instead of silently swallowing clicks.
        if (!extAlive()) { host.remove(); return; }
        const type = app.mode === "tab" ? "openTab" : "openApp";
        try {
          chrome.runtime.sendMessage({ type, url: app.url, keep: Boolean(app.keep) }).catch(() => {});
        } catch { host.remove(); }
      });
      appendRibbonItem(btn, app.url);
    }
  }

  function appendRibbonItem(button, identity, builtIn = false) {
    const item = document.createElement("div");
    item.className = "app-item";
    item.appendChild(button);
    const action = document.createElement("button");
    action.type = "button";
    action.className = "app-action";
    action.innerHTML = '<span aria-hidden="true">⋯</span>';
    action.setAttribute("aria-label", builtIn ? `Manage ${button.dataset.tip}` : `Edit or remove ${button.dataset.tip}`);
    action.addEventListener("click", (event) => {
      event.stopPropagation();
      actionTarget = identity;
      shadow.getElementById("action-remove").hidden = builtIn;
      actionMenuEl.hidden = false;
      const itemRect = item.getBoundingClientRect();
      const stripRect = stripEl.getBoundingClientRect();
      actionMenuEl.style.top = `${Math.max(4, Math.min(itemRect.top - stripRect.top, stripRect.height - actionMenuEl.offsetHeight - 4))}px`;
      shadow.getElementById("action-edit").focus();
    });
    item.appendChild(action);
    appsEl.appendChild(item);
  }

  function sendManageAction(action) {
    const identity = actionTarget;
    actionMenuEl.hidden = true;
    actionTarget = null;
    if (!identity || !extAlive()) return;
    try { chrome.runtime.sendMessage({ type: "manageApp", url: identity, action }).catch(() => {}); }
    catch { host.remove(); }
  }

  // Ask the background worker for a validated, cached favicon
  function requestIcon(plate, url) {
    if (!extAlive()) return;
    try {
      chrome.runtime.sendMessage({ type: "getIcon", url }).then((r) => {
        if (!r || !r.icon || !plate.isConnected) return;
        plate.textContent = "";
        const img = document.createElement("img");
        img.src = r.icon;
        img.alt = "";
        plate.appendChild(img);
      }).catch(() => {});
    } catch {}
  }

  // Stable hue per app name so a missing favicon still looks designed
  function addFallback(parent, app) {
    const name = String(app.name || "?");
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
    const hue = hash % 360;
    const span = document.createElement("span");
    span.className = "fallback";
    span.textContent = name.slice(0, 1).toUpperCase();
    span.style.background =
      `linear-gradient(135deg, hsl(${hue} 58% 52%), hsl(${(hue + 38) % 360} 56% 38%))`;
    span.style.color = "#fff";
    parent.appendChild(span);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
