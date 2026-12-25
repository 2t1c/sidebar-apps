// Workspaces, in the worker. A workspace is a saved set of tabs (workspaces_v1 in storage.local).
// A window can be bound to one (workspace_bindings_v1 in storage.session); while it is, every tab
// change in that window is saved into the workspace after a short pause. Switching replaces the
// window's tabs with another workspace's: the new tabs open first, then the old ones close.
const Workspaces = (() => {
  const M = WorkspaceModel;
  const AUTOSAVE_MS = 1500;
  const busy = new Map();       // windowId → how many of our own tab changes are still running there
  const closing = new Set();    // windows that are closing (their tabs leave one by one)
  const timers = new Map();     // windowId → pending auto-save
  let queue = Promise.resolve();

  // One operation at a time, so an auto-save never interleaves with a switch.
  const run = (fn) => (queue = queue.then(fn).catch((e) => { console.warn("workspaces:", e); return { ok: false, error: e?.message || String(e) }; }));

  async function loadAll() { return M.validate((await chrome.storage.local.get(M.STORE_KEY))[M.STORE_KEY]); }
  async function saveAll(list) { await chrome.storage.local.set({ [M.STORE_KEY]: list }); }
  async function loadBindings() { return M.validateBindings((await chrome.storage.session.get(M.BINDINGS_KEY))[M.BINDINGS_KEY]); }
  async function saveBindings(bindings) { await chrome.storage.session.set({ [M.BINDINGS_KEY]: bindings }); }
  async function windowExists(id) { try { await chrome.windows.get(id); return true; } catch { return false; } }

  async function snapshotWindow(windowId, previous) {
    const tabs = await chrome.tabs.query({ windowId });
    let groups = [];
    try { groups = await chrome.tabGroups.query({ windowId }); } catch {}
    return M.snapshot(tabs, groups, previous);
  }

  // Drop bindings to windows that are gone (the worker may have slept through windows.onRemoved).
  const ready = run(async () => {
    const bindings = await loadBindings();
    const alive = {};
    for (const [w, id] of Object.entries(bindings)) if (await windowExists(Number(w))) alive[w] = id;
    if (Object.keys(alive).length !== Object.keys(bindings).length) await saveBindings(alive);
  });

  // ── Auto-save ─────────────────────────────────────────────────────────────
  function schedule(windowId) {
    if (!Number.isInteger(windowId) || windowId < 0 || closing.has(windowId)) return;
    clearTimeout(timers.get(windowId));
    timers.set(windowId, setTimeout(() => {
      timers.delete(windowId);
      if (busy.get(windowId)) { schedule(windowId); return; }
      run(() => autosaveWindow(windowId));
    }, AUTOSAVE_MS));
  }

  async function autosaveWindow(windowId) {
    if (closing.has(windowId) || busy.get(windowId)) return;
    const id = (await loadBindings())[windowId];
    if (!id) return;
    const list = await loadAll();
    const index = list.findIndex((w) => w.id === id);
    if (index < 0) return;
    let tabs;
    try { tabs = await snapshotWindow(windowId, list[index].tabs); } catch { return; }
    const next = M.autosave(list[index], tabs, Date.now());
    if (!next) return;
    list[index] = next;
    await saveAll(list);
  }

  chrome.tabs.onCreated.addListener((tab) => schedule(tab.windowId));
  chrome.tabs.onRemoved.addListener((tabId, info) => {
    if (info.isWindowClosing) { closing.add(info.windowId); clearTimeout(timers.get(info.windowId)); return; }
    schedule(info.windowId);
  });
  chrome.tabs.onMoved.addListener((tabId, info) => schedule(info.windowId));
  chrome.tabs.onActivated.addListener((info) => schedule(info.windowId));
  chrome.tabs.onAttached.addListener((tabId, info) => schedule(info.newWindowId));
  chrome.tabs.onDetached.addListener((tabId, info) => schedule(info.oldWindowId));
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if ("url" in change || "pinned" in change || "groupId" in change || "title" in change) schedule(tab.windowId);
  });
  if (chrome.tabGroups) {
    for (const event of ["onCreated", "onUpdated", "onRemoved", "onMoved"]) chrome.tabGroups[event]?.addListener((group) => schedule(group.windowId));
  }
  chrome.windows.onRemoved.addListener((windowId) => {
    clearTimeout(timers.get(windowId));
    timers.delete(windowId);
    run(async () => {
      const bindings = await loadBindings();
      if (String(windowId) in bindings) { delete bindings[windowId]; await saveBindings(bindings); }
      closing.delete(windowId);
    });
  });

  // ── Replacing a window's tabs ─────────────────────────────────────────────
  // Opens `tabs` in the window, then closes what was there. The window is never empty: the new tabs
  // exist before the old ones go. Background tabs are discarded so a big workspace opens fast.
  async function replaceTabs(windowId, tabs) {
    const old = await chrome.tabs.query({ windowId });
    const plan = M.restorePlan(tabs);
    const created = [];
    for (const item of plan.tabs) {
      try { created.push({ item, tab: await chrome.tabs.create({ windowId, url: item.url, pinned: item.pinned, active: false }) }); }
      catch {} // e.g. a file page without file access: skip it, open the rest
    }
    if (!created.length) created.push({ item: { group: null }, tab: await chrome.tabs.create({ windowId, active: false }) });
    if (chrome.tabs.group && chrome.tabGroups) {
      for (let g = 0; g < plan.groups.length; g++) {
        const tabIds = created.filter((c) => c.item.group === g).map((c) => c.tab.id);
        if (!tabIds.length) continue;
        try {
          const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
          await chrome.tabGroups.update(groupId, { title: plan.groups[g].title, color: plan.groups[g].color });
        } catch {}
      }
    }
    const shown = created[Math.max(0, created.findIndex((c) => plan.tabs[plan.active] === c.item))] || created[0];
    await chrome.tabs.update(shown.tab.id, { active: true });
    if (old.length) await chrome.tabs.remove(old.map((t) => t.id)).catch(() => {});
    // Discarding a tab before its page has committed loses its URL, so wait for that first. This
    // runs after the answer goes back; the window counts as busy (no auto-save) until it's done.
    hold(windowId);
    Promise.all(created.filter((c) => c !== shown).map((c) => discardWhenCommitted(c.tab.id))).finally(() => release(windowId));
    return created.length;
  }

  async function discardWhenCommitted(tabId, ms = 5000) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      let tab;
      try { tab = await chrome.tabs.get(tabId); } catch { return; }
      if (tab.active || tab.discarded) return;
      if (M.keepUrl(tab.url)) { await chrome.tabs.discard(tabId).catch(() => {}); return; }
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  const hold = (windowId) => busy.set(windowId, (busy.get(windowId) || 0) + 1);
  function release(windowId) {
    const n = (busy.get(windowId) || 1) - 1;
    if (n > 0) busy.set(windowId, n); else busy.delete(windowId);
  }

  async function withWindow(windowId, fn) {
    hold(windowId);
    clearTimeout(timers.get(windowId));
    try { return await fn(); } finally { release(windowId); }
  }

  // ── Operations ────────────────────────────────────────────────────────────
  async function state({ windowId }) {
    const [workspaces, bindings] = await Promise.all([loadAll(), loadBindings()]);
    return { ok: true, workspaces, boundId: windowId != null ? bindings[windowId] || null : null, bindings };
  }

  async function save({ windowId, name }) {
    const list = await loadAll();
    const tabs = await snapshotWindow(windowId);
    if (!tabs.length) return { ok: false, error: "This window has no web pages to save." };
    const now = Date.now();
    const workspace = M.createWorkspace({ id: M.newId(now), name: M.uniqueName(name || M.defaultName(tabs, list.map((w) => w.name)), list.map((w) => w.name)),
      color: M.nextColor(list), tabs, now });
    list.push(workspace);
    await saveAll(list);
    await saveBindings(M.bind(await loadBindings(), windowId, workspace.id));
    return { ok: true, id: workspace.id, workspace };
  }

  async function update({ windowId, id }) {
    const list = await loadAll();
    const workspace = list.find((w) => w.id === id);
    if (!workspace) return { ok: false, error: "That workspace is gone." };
    const tabs = await snapshotWindow(windowId, workspace.tabs);
    if (!tabs.length) return { ok: false, error: "This window has no web pages to save." };
    Object.assign(workspace, { tabs, updatedAt: Date.now() });
    await saveAll(list);
    await saveBindings(M.bind(await loadBindings(), windowId, id));
    return { ok: true };
  }

  async function edit({ id, name, color }) {
    const list = await loadAll();
    const workspace = list.find((w) => w.id === id);
    if (!workspace) return { ok: false, error: "That workspace is gone." };
    if (name !== undefined) {
      const clean = M.cleanName(name);
      if (!clean) return { ok: false, error: "A workspace needs a name." };
      workspace.name = clean;
    }
    if (color !== undefined && M.COLORS.includes(color)) workspace.color = color;
    workspace.updatedAt = Date.now();
    await saveAll(list);
    return { ok: true };
  }

  async function remove({ id }) {
    const list = await loadAll();
    const index = list.findIndex((w) => w.id === id);
    if (index < 0) return { ok: true };
    const [workspace] = list.splice(index, 1);
    await saveAll(list);
    const bindings = await loadBindings();
    const windowIds = M.windowsFor(bindings, id);
    await saveBindings(M.unbindWorkspace(bindings, id));
    return { ok: true, workspace, index, windowIds };
  }

  // Undo for delete: put it back where it was, bound again to its window if that's still free.
  async function restore({ workspace, index, windowIds = [] }) {
    const [clean] = M.validate([workspace]);
    if (!clean) return { ok: false, error: "Couldn't restore that workspace." };
    const list = await loadAll();
    if (!list.some((w) => w.id === clean.id)) list.splice(Math.max(0, Math.min(Number(index) || 0, list.length)), 0, clean);
    await saveAll(list);
    let bindings = await loadBindings();
    for (const w of windowIds) if (!bindings[w] && (await windowExists(w))) bindings = M.bind(bindings, w, clean.id);
    await saveBindings(bindings);
    return { ok: true };
  }

  // Shows a workspace's tabs in this window. A workspace already open in another window is focused there.
  async function switchTo({ windowId, id }) {
    const list = await loadAll();
    const target = list.find((w) => w.id === id);
    if (!target) return { ok: false, error: "That workspace is gone." };
    let bindings = await loadBindings();
    if (bindings[windowId] === id) return { ok: true, already: true };
    for (const other of M.windowsFor(bindings, id)) {
      if (other !== windowId && (await windowExists(other))) {
        await chrome.windows.update(other, { focused: true }).catch(() => {});
        return { ok: true, focusedWindowId: other };
      }
    }
    return withWindow(windowId, async () => {
      const current = list.find((w) => w.id === bindings[windowId]);
      const tabs = await snapshotWindow(windowId, current && current.tabs);
      let unsaved = [];
      if (current) {
        const next = M.autosave(current, tabs, Date.now());
        if (next) { Object.assign(current, next); await saveAll(list); }
      } else unsaved = tabs;
      await replaceTabs(windowId, target.tabs);
      target.lastOpenedAt = Date.now();
      await saveAll(list);
      bindings = M.bind(await loadBindings(), windowId, id);
      await saveBindings(bindings);
      return { ok: true, unsaved };
    });
  }

  // Undo for switching an unbound window: its old tabs come back and the window is unbound.
  async function reopen({ windowId, tabs }) {
    const clean = (Array.isArray(tabs) ? tabs : []).filter((t) => t && M.keepUrl(t.url));
    if (!clean.length) return { ok: false, error: "Nothing to reopen." };
    return withWindow(windowId, async () => {
      const list = await loadAll();
      const bindings = await loadBindings();
      const current = list.find((w) => w.id === bindings[windowId]);
      if (current) {
        const next = M.autosave(current, await snapshotWindow(windowId, current.tabs), Date.now());
        if (next) { Object.assign(current, next); await saveAll(list); }
      }
      await saveBindings(M.bind(bindings, windowId, null));
      await replaceTabs(windowId, clean);
      return { ok: true };
    });
  }

  async function openNew({ id }) {
    const list = await loadAll();
    const target = list.find((w) => w.id === id);
    if (!target) return { ok: false, error: "That workspace is gone." };
    const bindings = await loadBindings();
    for (const other of M.windowsFor(bindings, id)) {
      if (await windowExists(other)) {
        await chrome.windows.update(other, { focused: true }).catch(() => {});
        return { ok: true, focusedWindowId: other };
      }
    }
    const win = await chrome.windows.create({ focused: true, type: "normal" });
    await withWindow(win.id, () => replaceTabs(win.id, target.tabs));
    target.lastOpenedAt = Date.now();
    await saveAll(list);
    await saveBindings(M.bind(await loadBindings(), win.id, id));
    return { ok: true, windowId: win.id };
  }

  async function unbind({ windowId }) {
    await saveBindings(M.bind(await loadBindings(), windowId, null));
    return { ok: true };
  }

  const OPS = { state, save, update, rename: edit, color: edit, delete: remove, restore, switch: switchTo, reopen, openNew, unbind };

  function handle(msg = {}) {
    const op = OPS[msg.op];
    if (!op) return Promise.resolve({ ok: false, error: "Unknown workspace action." });
    return ready.then(() => run(() => op(msg)));
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== "workspace") return false;
    handle(msg).then((r) => sendResponse(r || { ok: true }));
    return true;
  });

  return { handle, ready };
})();
