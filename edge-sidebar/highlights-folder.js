// The highlights folder, worker side (imported by background.js after bookmarks-notes.js): one Markdown
// file per book or article with highlights or annotated bookmarks, in Downloads › Sidebar Highlights,
// plus a README. What goes in a file: highlights-export-model.js.
// When it writes:
//   • a highlight changed (pages send "highlightsChanged") or an item's bookmarks changed (the Listen
//     queue in storage): that item's file, about 30 s after the last change (alarm, so a sleeping worker
//     still does it; the waiting ids are kept in storage.session);
//   • once a day, and on the first run (so highlights made before this existed get their files): every
//     file again, the README too;
//   • on browser start: every item, but only files whose text changed.
// Files are overwritten in place (conflictAction "overwrite"), with the download bubble turned off
// while writing and each finished download erased from the list (the file stays). An item gone from
// Listen keeps its file as it last was; an item still in Listen whose highlights were all deleted gets
// a short file saying so (an extension can't delete a file it downloaded once the entry is erased).
// State: chrome.storage.local[HighlightsExportModel.STATE_KEY] = { files: { itemId: { name, hash, at } }, fullAt }.
const HighlightsFolder = (() => {
  const M = HighlightsExportModel;
  const ALARM = "highlights-folder";
  const DAILY = "highlights-folder-daily";
  let chain = Promise.resolve();

  async function readState() {
    try { return (await chrome.storage.local.get(M.STATE_KEY))[M.STATE_KEY] || { files: {} }; } catch { return { files: {} }; }
  }

  // Changed items wait here until the alarm goes off; every new change moves the alarm back.
  // Reads and writes of the waiting list run one at a time, so no id is lost between two changes.
  let dirtyChain = Promise.resolve();
  const onDirty = (work) => { const run = dirtyChain.then(work).catch(() => []); dirtyChain = run; return run; };
  function mark(ids) {
    const list = (Array.isArray(ids) ? ids : [ids]).filter((id) => typeof id === "string" && id);
    if (!list.length) return Promise.resolve();
    return onDirty(async () => {
      const prev = (await chrome.storage.session.get(M.DIRTY_KEY))[M.DIRTY_KEY] || [];
      await chrome.storage.session.set({ [M.DIRTY_KEY]: [...new Set([...prev, ...list])] });
      chrome.alarms.create(ALARM, { delayInMinutes: M.DELAY_MIN });
    });
  }
  const takeDirty = () => onDirty(async () => {
    const ids = (await chrome.storage.session.get(M.DIRTY_KEY))[M.DIRTY_KEY] || [];
    await chrome.storage.session.remove(M.DIRTY_KEY);
    return ids;
  });

  // Writes one file quietly and waits until it's on disk; then the downloads list forgets it.
  async function writeFile(filename, text) {
    const id = await chrome.downloads.download({ url: M.dataUrl(text), filename, conflictAction: "overwrite", saveAs: false });
    const state = await new Promise((resolve) => {
      const done = (delta) => {
        if (delta.id !== id || !delta.state || delta.state.current === "in_progress") return;
        chrome.downloads.onChanged.removeListener(done);
        clearTimeout(timer);
        resolve(delta.state.current);
      };
      const timer = setTimeout(() => { chrome.downloads.onChanged.removeListener(done); resolve("timeout"); }, 30000);
      chrome.downloads.onChanged.addListener(done);
      chrome.downloads.search({ id }).then(([d]) => { if (d && d.state !== "in_progress") done({ id, state: { current: d.state } }); }).catch(() => {});
    });
    chrome.downloads.erase({ id }).catch(() => {});
    if (state !== "complete") throw new Error(`couldn't write ${filename} (${state})`);
  }

  // ids: the items to look at, or null for all. force: write even when the text is unchanged.
  async function passNow(ids, { force = false, now = Date.now() } = {}) {
    if (!chrome.downloads || !chrome.downloads.download) return 0;
    const d = await chrome.storage.local.get([ListenModel.QUEUE_KEY, ListenModel.REMOVED_KEY]);
    const queue = Array.isArray(d[ListenModel.QUEUE_KEY]) ? d[ListenModel.QUEUE_KEY] : [];
    const removed = (Array.isArray(d[ListenModel.REMOVED_KEY]) ? d[ListenModel.REMOVED_KEY] : []).map((r) => r && r.item).filter(Boolean);
    const items = new Map([...removed, ...queue].filter((i) => i && i.id).map((i) => [i.id, i]));
    const all = await HighlightStore.all().catch(() => []);
    const byItem = new Map();
    for (const h of all) { if (!byItem.has(h.itemId)) byItem.set(h.itemId, []); byItem.get(h.itemId).push(h); }
    const state = await readState();
    const files = { ...(state.files || {}) };
    const targets = ids ? [...new Set(ids)] : [...new Set([...items.keys(), ...Object.keys(files)])];
    const writes = [];
    for (const id of targets) {
      const item = items.get(id);
      if (!item) continue; // gone from Listen: its file stays as it last was
      let text = M.markdown(item, HighlightModel.sorted(byItem.get(id) || []));
      if (!text) {
        if (!files[id]) continue; // nothing to list and no file yet: none is made
        text = M.emptyMarkdown(item);
      }
      const hash = M.hash(text);
      if (!force && files[id] && files[id].hash === hash) continue;
      const taken = new Set(Object.entries(files).filter(([k]) => k !== id).map(([, f]) => f.name.toLocaleLowerCase()));
      const name = (files[id] && files[id].name) || M.fileName(item, taken);
      writes.push({ id, name, text, hash });
      files[id] = { name, hash, at: now };
    }
    const full = !ids;
    const readme = full && (force || !state.readme || state.readme !== M.hash(M.README));
    if (!writes.length && !readme) return 0;
    let hid = false;
    try { if (chrome.downloads.setUiOptions) { await chrome.downloads.setUiOptions({ enabled: false }); hid = true; } } catch {}
    let written = 0;
    try {
      if (readme) await writeFile(M.path("README.md"), M.README);
      for (const w of writes) {
        try { await writeFile(M.path(w.name), w.text); written++; } catch (e) { console.warn("Highlights folder:", e); delete files[w.id]; if (state.files && state.files[w.id]) files[w.id] = state.files[w.id]; }
      }
    } finally {
      if (hid) chrome.downloads.setUiOptions({ enabled: true }).catch(() => {});
    }
    const next = { ...state, files };
    if (readme) next.readme = M.hash(M.README);
    if (full) next.fullAt = now;
    await chrome.storage.local.set({ [M.STATE_KEY]: next });
    return written;
  }

  // One pass at a time.
  function pass(ids, opts) {
    const run = chain.then(() => passNow(ids, opts));
    chain = run.catch(() => {});
    return run;
  }
  async function flush() { const ids = await takeDirty(); return ids.length ? pass(ids) : 0; }
  const full = (opts = { force: true }) => pass(null, opts);

  chrome.alarms.onAlarm.addListener((a) => {
    if (!a) return;
    if (a.name === ALARM) flush().catch((e) => console.warn("Highlights folder:", e));
    if (a.name === DAILY) full().catch((e) => console.warn("Highlights folder:", e));
  });
  // A page changed an item's highlights (the Reader, the sidebar's list).
  chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === "highlightsChanged" && msg.itemId) mark(msg.itemId); return false; });
  // An item's bookmarks (or highlight count, which iPad sync also changes) differ in the Listen queue.
  chrome.storage.onChanged.addListener((changes, area) => {
    const c = area === "local" && changes[ListenModel.QUEUE_KEY];
    if (c) { const ids = M.changedItems(c.oldValue, c.newValue); if (ids.length) mark(ids); }
  });
  chrome.runtime.onStartup.addListener(() => { full({ force: false }).catch(() => {}); });
  chrome.alarms.get(DAILY).then((a) => { if (!a) chrome.alarms.create(DAILY, { periodInMinutes: M.DAILY_MIN }); }).catch(() => {});
  // First run: every highlight made before this existed gets its file.
  readState().then((s) => { if (!s.fullAt) setTimeout(() => full().catch((e) => console.warn("Highlights folder:", e)), 5000); });

  return { mark, flush, pass, full };
})();
