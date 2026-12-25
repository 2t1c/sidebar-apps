// Split screen, in the worker. Two real windows side by side on one screen:
//   • the stable window keeps showing one tab (the stable tab);
//   • the swap window shows one tab at a time, and changing it is one action: click a tab in the
//     stable window (follow mode), cycle with a key, pick a tab in ⌘K, or open a link there.
// The tab that leaves the swap side goes back to its place in the stable window's tab strip, so
// that strip doubles as the deck of things to swap in. Resizing either window resizes the other.
const Tile = (() => {
  const { SESSION_KEY, SETTINGS_KEY, DEFAULT_SETTINGS } = TileModel;
  let session = null;   // { stableWindowId, swapWindowId, stableTabId, homeIndex }
  let settings = { ...DEFAULT_SETTINGS };
  let busy = 0;         // >0 while we move tabs or windows ourselves
  let quietUntil = 0;   // ignore tab activations that our own moves cause
  const expected = new Map();      // windowId → bounds we just set
  const boundsTimers = new Map();
  let queue = Promise.resolve();

  // One operation at a time, so quick repeated swaps never interleave.
  const run = (fn) => (queue = queue.then(fn).catch((e) => { console.warn("split screen:", e); return { ok: false, error: e?.message || String(e) }; }));

  const ready = (async () => {
    try {
      const [s, st] = await Promise.all([chrome.storage.session.get(SESSION_KEY), chrome.storage.local.get(SETTINGS_KEY)]);
      settings = { ...DEFAULT_SETTINGS, ...(st[SETTINGS_KEY] || {}) };
      session = s[SESSION_KEY] || null;
      if (session && !(await windowExists(session.stableWindowId) && await windowExists(session.swapWindowId))) await clear();
    } catch {}
  })();

  async function windowExists(id) { try { await chrome.windows.get(id); return true; } catch { return false; } }
  async function save() { await chrome.storage.session.set({ [SESSION_KEY]: session }).catch(() => {}); }
  async function saveSettings() { await chrome.storage.local.set({ [SETTINGS_KEY]: settings }).catch(() => {}); }
  async function clear() { session = null; await save(); }

  function state() {
    return session ? { active: true, ...session, stableSide: settings.stableSide, follow: settings.follow }
      : { active: false, stableSide: settings.stableSide, follow: settings.follow };
  }

  async function areaFor(win) {
    try { return TileModel.displayFor(await chrome.system.display.getInfo(), win); } catch { return null; }
  }

  async function place(windowId, bounds) {
    const win = await chrome.windows.get(windowId);
    if (win.state === "fullscreen") {
      await chrome.windows.update(windowId, { state: "normal" });
      await new Promise((r) => setTimeout(r, 800)); // macOS animates out of a full-screen space
    }
    expected.set(windowId, bounds);
    await chrome.windows.update(windowId, { state: "normal", ...bounds });
  }

  async function layoutBoth(area) {
    const { stable, swap } = TileModel.layout(area, settings.ratio, settings.stableSide);
    await place(session.stableWindowId, stable);
    await place(session.swapWindowId, swap);
  }

  async function guarded(fn) {
    busy++;
    try { return await fn(); } finally { quietUntil = Date.now() + 500; busy--; }
  }

  async function activeTab(windowId) { return (await chrome.tabs.query({ windowId, active: true }))[0] || null; }

  // ── Start / end ───────────────────────────────────────────────────────────
  async function start({ windowId, tabId, url } = {}) {
    await ready;
    if (session) {
      if (tabId) return show(tabId);
      if (url) return openUrl(url);
      return { ok: true };
    }
    const win = await chrome.windows.get(windowId, { populate: true });
    if (win.type !== "normal") return { ok: false, error: "Split screen works with normal browser windows." };
    const stableTab = win.tabs.find((t) => t.active);
    const area = await areaFor(win);
    if (!area) return { ok: false, error: "Couldn't read the screen size." };
    let swapId = tabId && tabId !== stableTab.id ? tabId : null;
    if (!swapId && !url) swapId = TileModel.cycleTarget(win.tabs, stableTab.id, stableTab.index + 1, 1);
    const swapTab = swapId ? win.tabs.find((t) => t.id === swapId) : null;
    const { stable, swap } = TileModel.layout(area, settings.ratio, settings.stableSide);
    return guarded(async () => {
      const created = await chrome.windows.create({ ...(swapId ? { tabId: swapId } : url ? { url } : {}), focused: false, type: "normal", ...swap });
      expected.set(created.id, swap);
      session = { stableWindowId: win.id, swapWindowId: created.id, stableTabId: stableTab.id,
        homeIndex: swapTab ? swapTab.index : win.tabs.length };
      await save();
      await place(win.id, stable);
      await chrome.tabs.update(stableTab.id, { active: true }).catch(() => {});
      await chrome.windows.update(win.id, { focused: true }).catch(() => {});
      return { ok: true };
    });
  }

  async function end() {
    await ready;
    if (!session) return { ok: true };
    const s = session;
    await clear();
    return guarded(async () => {
      let stableWin = null;
      try { stableWin = await chrome.windows.get(s.stableWindowId, { populate: true }); } catch {}
      let swapTabs = [];
      try { swapTabs = await chrome.tabs.query({ windowId: s.swapWindowId }); } catch {}
      if (stableWin) {
        // The tab on the swap side goes back to its place; any others go to the end.
        const current = swapTabs.find((t) => t.active);
        if (current) await chrome.tabs.move(current.id, { windowId: s.stableWindowId, index: TileModel.returnIndex(s.homeIndex, stableWin.tabs.length) }).catch(() => {});
        for (const tab of swapTabs) if (tab !== current) await chrome.tabs.move(tab.id, { windowId: s.stableWindowId, index: -1 }).catch(() => {});
        await chrome.tabs.update(s.stableTabId, { active: true }).catch(() => {});
        const area = await areaFor(stableWin);
        if (area) await chrome.windows.update(s.stableWindowId, { state: "normal", ...area }).catch(() => {});
      }
      return { ok: true };
    });
  }

  // ── Swapping ──────────────────────────────────────────────────────────────
  // After a new tab is showing on the swap side, the previous one goes back to the stable window
  // at `returnAt`, and the new tab's own place in the strip is remembered as `nextHome`.
  async function sendBack(previous, returnAt, nextHome) {
    const s = session;
    if (previous) {
      const count = (await chrome.tabs.query({ windowId: s.stableWindowId })).length;
      await chrome.tabs.move(previous.id, { windowId: s.stableWindowId, index: TileModel.returnIndex(returnAt, count) }).catch(() => {});
    }
    s.homeIndex = nextHome ?? (await chrome.tabs.query({ windowId: s.stableWindowId })).length;
    await chrome.tabs.update(s.stableTabId, { active: true }).catch(() => {});
    await save();
  }

  async function show(tabId) {
    await ready;
    if (!session) return { ok: false, error: "Split screen isn't on." };
    const s = session;
    const tab = await chrome.tabs.get(tabId);
    if (tab.windowId === s.swapWindowId) { await chrome.tabs.update(tabId, { active: true }); return { ok: true }; }
    if (tabId === s.stableTabId) return exchange();
    return guarded(async () => {
      const previous = await activeTab(s.swapWindowId);
      const back = previous && previous.id !== tabId ? previous : null;
      const fromStable = tab.windowId === s.stableWindowId;
      const { returnAt, nextHome } = TileModel.slots(s.homeIndex, fromStable ? tab.index : null, Boolean(back));
      await chrome.tabs.move(tabId, { windowId: s.swapWindowId, index: -1 });
      await chrome.tabs.update(tabId, { active: true });
      await sendBack(back, returnAt, nextHome);
      return { ok: true };
    });
  }

  async function openUrl(url) {
    await ready;
    if (!session) return { ok: false, error: "Split screen isn't on." };
    const s = session;
    return guarded(async () => {
      const previous = await activeTab(s.swapWindowId);
      await chrome.tabs.create({ windowId: s.swapWindowId, url, active: true });
      await sendBack(previous, s.homeIndex, null);
      return { ok: true };
    });
  }

  async function cycle(dir) {
    await ready;
    if (!session) return { ok: false, error: "Split screen isn't on." };
    const tabs = await chrome.tabs.query({ windowId: session.stableWindowId });
    const target = TileModel.cycleTarget(tabs, session.stableTabId, session.homeIndex, dir);
    return target ? show(target) : { ok: false, error: "No other tabs in the stable window." };
  }

  // The tab on the swap side becomes the stable one, and the stable tab moves to the swap side.
  async function exchange() {
    await ready;
    if (!session) return { ok: false, error: "Split screen isn't on." };
    const s = session;
    return guarded(async () => {
      const incoming = await activeTab(s.swapWindowId);
      const stableTab = await chrome.tabs.get(s.stableTabId);
      if (!incoming) return { ok: false, error: "Nothing on the swap side." };
      await chrome.tabs.move(stableTab.id, { windowId: s.swapWindowId, index: -1 });
      await chrome.tabs.update(stableTab.id, { active: true });
      await chrome.tabs.move(incoming.id, { windowId: s.stableWindowId, index: stableTab.index });
      s.stableTabId = incoming.id;
      s.homeIndex = stableTab.index + 1;
      await chrome.tabs.update(incoming.id, { active: true });
      await save();
      return { ok: true };
    });
  }

  async function flip() {
    await ready;
    settings.stableSide = settings.stableSide === "left" ? "right" : "left";
    settings.ratio = 1 - settings.ratio;
    await saveSettings();
    if (!session) return { ok: true };
    const win = await chrome.windows.get(session.stableWindowId);
    const area = await areaFor(win);
    if (area) await guarded(() => layoutBoth(area));
    await save();
    return { ok: true };
  }

  async function setFollow(on) {
    await ready;
    settings.follow = Boolean(on);
    await saveSettings();
    await save(); // panels watch the session key
    return { ok: true };
  }

  // ── Following the browser ─────────────────────────────────────────────────
  // Follow mode: a tab you click (or a link that opens) in the stable window goes to the swap side.
  // Everything below goes through run(), the same queue as the swaps, so it never sees a half-done move.
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    setTimeout(() => run(async () => {
      await ready;
      if (!session || !settings.follow || Date.now() < quietUntil) return;
      if (windowId !== session.stableWindowId || tabId === session.stableTabId) return;
      // The stable tab was just closed or dragged away: this tab replaces it instead of moving.
      if (!(await stableTabInPlace())) return adoptStableTab();
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || !tab.active || tab.windowId !== session.stableWindowId) return;
      return show(tabId);
    }), 60);
  });

  async function stableTabInPlace() {
    const tab = await chrome.tabs.get(session.stableTabId).catch(() => null);
    return Boolean(tab && tab.windowId === session.stableWindowId);
  }

  // Whatever the stable window shows now becomes the stable tab.
  async function adoptStableTab() {
    if (!session || (await stableTabInPlace())) return;
    const next = await activeTab(session.stableWindowId).catch(() => null);
    if (next) { session.stableTabId = next.id; await save(); } else await clear();
  }

  chrome.tabs.onRemoved.addListener((tabId, info) => {
    if (info.isWindowClosing) return;
    run(async () => { await ready; if (session && tabId === session.stableTabId) await adoptStableTab(); });
  });
  // The stable tab dragged to another window counts as gone from the stable side.
  chrome.tabs.onDetached.addListener((tabId) => {
    run(async () => { await ready; if (session && tabId === session.stableTabId) await adoptStableTab(); });
  });

  chrome.windows.onRemoved.addListener(async (windowId) => {
    await ready;
    if (session && (windowId === session.stableWindowId || windowId === session.swapWindowId)) await clear();
  });

  // Linked resize: when you drag one window's edge, the other fills the rest of the screen.
  chrome.windows.onBoundsChanged?.addListener((win) => {
    if (!session || busy) return;
    const role = win.id === session.stableWindowId ? "stable" : win.id === session.swapWindowId ? "swap" : null;
    if (!role || win.state !== "normal") return;
    const wanted = expected.get(win.id);
    if (wanted) {
      expected.delete(win.id);
      if (TileModel.sameBounds(win, wanted)) return;
    }
    clearTimeout(boundsTimers.get(win.id));
    boundsTimers.set(win.id, setTimeout(() => run(async () => {
      if (!session) return;
      const area = await areaFor(win);
      if (!area) return;
      const { partner, ratio } = TileModel.partnerFor(area, win, role, settings.stableSide);
      settings.ratio = role === "stable" || role === "swap" ? ratio : settings.ratio;
      await saveSettings();
      const partnerId = role === "stable" ? session.swapWindowId : session.stableWindowId;
      await guarded(() => place(partnerId, partner));
    }), 150));
  });

  // ── Entry point for messages and commands ─────────────────────────────────
  function command(op, args = {}) {
    switch (op) {
      case "start": return run(() => start(args));
      case "toggle": return run(async () => { await ready; return session ? end() : start(args); });
      case "end": return run(end);
      case "show": return run(() => show(args.tabId));
      case "open": return run(async () => { await ready; return session ? openUrl(args.url) : start(args); });
      case "next": return run(() => cycle(1));
      case "prev": return run(() => cycle(-1));
      case "exchange": return run(exchange);
      case "flip": return run(flip);
      case "follow": return run(() => setFollow(args.on));
      default: return Promise.resolve({ ok: false, error: "Unknown split screen action." });
    }
  }

  return { command, state: async () => { await ready; return state(); } };
})();
