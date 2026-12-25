// Copywork, the shared part (the Reader and the side panel; models in copywork-model.js and
// craft-model.js):
//   - a session is a note in the "Copywork" notebook (made when missing) carrying note.copywork; its
//     text is the entry in Markdown, rewritten on every save (search and backups see it);
//   - the session you're practising is in storage.local (ACTIVE_KEY), so the Reader and the sidebar
//     show the same thing: blind mode, sentence-by-sentence, speed, loop, the Craft annotations;
//   - playing goes through Listen (playAt with a passage: the worker pauses at its end, or loops);
//   - Craft asks OpenRouter once per passage (cached in IndexedDB "sidebar-copywork"), with local
//     rules when there's no key or the request fails. The key is Listen's (storage.local,
//     AudioExportModel.OPENROUTER_KEY); it only ever goes into the request's header and is never logged;
//   - the swipe file is one note in the Copywork notebook (note.copyworkSwipe).
var Copywork = (() => {
  const ACTIVE_KEY = "copywork_active_v1";     // { noteId, itemId, mode: "passage"|"sentence", cursor, loop, rate, blind, craft, at }
  const SETTINGS_KEY = "copywork_settings_v1"; // { model }
  const MODELS_KEY = "copywork_models_v1";     // { at, models }: OpenRouter's text models, looked up at most daily
  const OPEN_KEY = "copywork_open_v1";         // { noteId, t }: the sidebar opens this entry (from the Reader)
  const FAILED_KEY = "copywork_craft_failed";  // storage.session { [cache key]: { error, at } }: the last failed request per passage and model
  const OR_KEY = typeof AudioExportModel !== "undefined" ? AudioExportModel.OPENROUTER_KEY : "listen_openrouter_v1";
  const DB_NAME = "sidebar-copywork";
  const CRAFT = "craft";
  const send = (msg) => { try { return chrome.runtime.sendMessage(msg).catch(() => null); } catch { return Promise.resolve(null); } };

  // ── The notebook and the session notes ──
  async function notebookId(name = CopyworkModel.NOTEBOOK) {
    const wanted = name.toLocaleLowerCase();
    const find = async () => (await ClipDB.allNotebooks()).find((n) => n.name.toLocaleLowerCase() === wanted) || null;
    const book = (await find()) || (await ClipDB.createNotebook(name).catch(() => null)) || (await find()); // made meanwhile elsewhere
    return book ? book.id : null;
  }
  const readerBase = () => { try { return chrome.runtime.getURL("reader.html"); } catch { return "reader.html"; } };
  const linkOf = (cw) => CopyworkModel.readerLink(readerBase(), cw);
  async function note(noteId) { return (await ClipDB.all()).find((it) => it.id === noteId && it.kind === "note") || null; }
  async function sessions() { return (await ClipDB.all().catch(() => [])).filter((it) => it.kind === "note" && it.copywork); }

  // A new session for a passage of a Listen item. passage: a highlight-shaped anchor (HighlightModel.make):
  // { index, start, endIndex, end, text, prefix, suffix }. → the note
  async function create(item, passage, heading = "", extra = {}) {
    const web = item.source !== "file";
    const cw = {
      v: 1, itemId: item.id, kind: web ? "web" : item.kind === "pdf" ? "pdf" : "book",
      title: item.title || "", author: web ? "" : item.author || "", site: web ? item.site || "" : "", url: web && /^https?:/i.test(item.url || "") ? item.url : "",
      heading: heading || "", index: passage.index, start: passage.start, endIndex: passage.endIndex, end: passage.end,
      text: passage.text, prefix: passage.prefix || "", suffix: passage.suffix || "",
      createdAt: Date.now(), writing: "", hints: [], rebuild: "", topic: "", imitate: "", timeMs: 0, days: [], revealed: false, ...extra,
    };
    const book = await notebookId();
    const added = await ClipDB.addNote(CopyworkModel.entryText(cw, linkOf(cw)), book);
    const made = added && added.item;
    if (!made) throw new Error("Couldn't save the entry");
    const saved = await ClipDB.update(made.id, { copywork: cw, source: cw.url ? { url: cw.url, title: cw.title } : null });
    ClipDB.notify();
    await setActive({ noteId: made.id, itemId: item.id, mode: "passage", cursor: 0, loop: false, rate: 1, blind: false, craft: false });
    return saved || { ...made, copywork: cw };
  }
  async function save(noteId, cw) {
    const out = await ClipDB.update(noteId, { copywork: cw, text: CopyworkModel.entryText(cw, linkOf(cw)), editedAt: Date.now() });
    ClipDB.notify();
    return out;
  }
  // Only some fields, onto what's stored now: the sidebar writes what you typed, the Reader where the
  // passage is (and that it was revealed), and neither undoes the other's change.
  // One at a time in this page, each on a fresh read.
  let patching = Promise.resolve();
  function patch(noteId, fields) {
    const run = patching.then(async () => {
      const current = await note(noteId);
      return current && current.copywork ? save(noteId, { ...current.copywork, ...fields }) : null;
    });
    patching = run.catch(() => {});
    return run;
  }

  // ── The session being practised ──
  async function active() { return (await chrome.storage.local.get(ACTIVE_KEY).catch(() => ({})))[ACTIVE_KEY] || null; }
  async function setActive(value) { await chrome.storage.local.set({ [ACTIVE_KEY]: value ? { ...value, at: Date.now() } : null }).catch(() => {}); return value; }
  async function patchActive(patch) { const now = await active(); if (!now) return null; return setActive({ ...now, ...patch }); }
  function onActive(fn) { chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && changes[ACTIVE_KEY]) fn(changes[ACTIVE_KEY].newValue || null); }); }

  // ── Playing, through Listen ──
  // The whole passage, or sentence k (then it waits for Next or Repeat). opts: the active session's
  // loop and rate. A passage stops at its end even with another item playing (that one stops).
  function playRange(cw, from, to, a) {
    return send({ type: "listenQueue", op: "playAt", id: cw.itemId, index: from.index, charIndex: from.charIndex, passage: { to, loop: !!(a && a.loop), rate: (a && a.rate) || 1 } });
  }
  async function playPassage(cw) {
    const a = await active();
    const b = CopyworkModel.bounds(cw);
    await patchActive({ mode: "passage" });
    return playRange(cw, b.from, b.to, a);
  }
  async function playSentence(cw, k) {
    const a = await active();
    const list = CopyworkModel.sentences(cw);
    if (!list.length) return false;
    const at = Math.max(0, Math.min(k, list.length - 1));
    await patchActive({ mode: "sentence", cursor: at });
    await playRange(cw, list[at].from, list[at].to, a);
    return true;
  }
  // Next sentence (false after the last one), or the one just heard again.
  async function next(cw) {
    const a = await active();
    const list = CopyworkModel.sentences(cw);
    const k = a && a.mode === "sentence" ? (a.cursor || 0) + 1 : 0;
    if (k >= list.length) return false;
    return playSentence(cw, k);
  }
  async function repeat(cw) { const a = await active(); return playSentence(cw, a && a.mode === "sentence" ? a.cursor || 0 : 0); }
  async function pause(itemId) {
    const reply = await send({ type: "listenGetState" });
    if (reply && reply.state && reply.state.id === itemId && reply.state.playing) send({ type: "listenCommand", cmd: "toggle" });
  }
  // Open the Reader at the passage (a Reader already showing the item jumps there).
  const openPassage = (cw) => send({ type: "listenQueue", op: "reader", id: cw.itemId, index: cw.index, charIndex: cw.start || 0 });

  // From the Reader: open the sidebar (call while handling the click: the gesture is needed) and
  // ask it to show this entry.
  function openSidebar(windowId) { try { if (windowId !== undefined && chrome.sidePanel && chrome.sidePanel.open) chrome.sidePanel.open({ windowId }).catch(() => {}); } catch {} }
  const requestOpen = (noteId) => chrome.storage.local.set({ [OPEN_KEY]: { noteId, t: Date.now() } }).catch(() => {});

  // ── Craft ──
  let dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(CRAFT)) req.result.createObjectStore(CRAFT, { keyPath: "key" }); };
      req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); dbp = null; }; resolve(req.result); };
      req.onerror = () => { dbp = null; reject(req.error); };
    });
    return dbp;
  }
  async function idb(mode, work) {
    const conn = await db();
    return new Promise((resolve, reject) => {
      const tx = conn.transaction(CRAFT, mode);
      const req = work(tx.objectStore(CRAFT));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
    });
  }
  const cached = (key) => idb("readonly", (s) => s.get(key)).catch(() => null);
  // A reading shown but not saved would be paid for again: say so in the console (never the passage or the key).
  const keep = (record) => idb("readwrite", (s) => s.put(record)).then(() => true, (error) => { console.warn("Copywork: couldn't save the X-ray reading", error && error.name); return false; });

  async function settings() { return { model: "", ...((await chrome.storage.local.get(SETTINGS_KEY).catch(() => ({})))[SETTINGS_KEY] || {}) }; }
  async function setModel(model) { await chrome.storage.local.set({ [SETTINGS_KEY]: { ...(await settings()), model } }).catch(() => {}); }
  async function apiKey() { const saved = (await chrome.storage.local.get(OR_KEY).catch(() => ({})))[OR_KEY]; return saved && typeof saved.key === "string" ? saved.key.trim() : ""; }
  // OpenRouter's text models (a public list; no key needed), at most once a day.
  async function models(refresh = false) {
    const stored = (await chrome.storage.local.get(MODELS_KEY).catch(() => ({})))[MODELS_KEY];
    if (!refresh && stored && Array.isArray(stored.models) && stored.models.length && Date.now() - stored.at < 86400000) return stored.models;
    try {
      const r = await fetch(CraftModel.OR_MODELS);
      if (!r.ok) throw new Error(String(r.status));
      const list = CraftModel.textModels((await r.json()).data);
      if (list.length) await chrome.storage.local.set({ [MODELS_KEY]: { at: Date.now(), models: list } }).catch(() => {});
      return list.length ? list : (stored && stored.models) || [];
    } catch { return (stored && stored.models) || []; }
  }
  async function modelChoice() {
    const [s, list] = await Promise.all([settings(), chrome.storage.local.get(MODELS_KEY).catch(() => ({}))]);
    const known = (list[MODELS_KEY] && list[MODELS_KEY].models) || [];
    const model = CraftModel.pick(known, s.model);
    return { model, price: CraftModel.priceOf(known, model) };
  }

  // The passage's X-ray (CraftModel's version 2 analysis: marks, frames, arc, rhythm). Without `run`,
  // only what's saved (or the local rules, with an estimate of what asking would cost); with `run`,
  // asks the model once (another page asking the same passage is waited for). A result saved before
  // version 2 shows as version 1 (`older`), from any model, and asking again upgrades it.
  // → { version, items, frames, arc, rhythm, source: "model"|"local", model, cost, estimate, error, nokey, cached, pending, older }
  async function cachedAny(text, model) {
    const own = await cached(CraftModel.cacheKey(text, model));
    if (own) return own;
    const tail = `|${CraftModel.textKey(text)}`;
    const all = await idb("readonly", (s) => s.getAll()).catch(() => []);
    return (all || []).filter((r) => r && typeof r.key === "string" && r.key.endsWith(tail)).sort((x, y) => (y.version || 1) - (x.version || 1) || (y.at || 0) - (x.at || 0))[0] || null;
  }
  // When a paid request may be sent: only with `run`, which a caller passes only as the direct result
  // of the user's own press on that page (X-ray, Ask, Ask again, Try again). Page loads, storage
  // changes from other pages and redraws call without it: they read the cache and get `pending`
  // (nothing saved), `older` (a version 1 reading), `otherModel` (another model's reading) or `error`
  // (the last request for it failed), so the page can offer Ask with its estimate.
  // Across pages: a Web Lock per passage and model ("copywork-craft:<cache key>"). Inside it the cache
  // is read again before asking, so a second page waits and then finds the saved reading; a page that
  // closes releases its lock at once; one passage's lock never touches another's. A page that waited
  // while another's request failed shows that error and doesn't send again.
  // { wait: true }: when another page is asking now, wait for it (sends nothing), then read the cache.
  const lockName = (ck) => `copywork-craft:${ck}`;
  const locks = () => (typeof navigator !== "undefined" && navigator.locks) || null;
  async function busy(ck) {
    const l = locks();
    if (!l) return false;
    const q = await l.query().catch(() => null);
    return !!(q && (q.held || []).some((x) => x.name === lockName(ck)));
  }
  async function failedOf(ck) { const all = (await chrome.storage.session.get(FAILED_KEY).catch(() => ({})))[FAILED_KEY] || {}; return Object.prototype.hasOwnProperty.call(all, ck) ? all[ck] : null; }
  async function setFailed(ck, error) {
    const all = { ...((await chrome.storage.session.get(FAILED_KEY).catch(() => ({})))[FAILED_KEY] || {}) };
    if (error) all[ck] = { error, at: Date.now() }; else delete all[ck];
    const kept = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 30));
    await chrome.storage.session.set({ [FAILED_KEY]: kept }).catch(() => {});
  }
  // One request at a time per passage in this page: a second ask while one is out waits for it.
  const inflight = new Map();
  function craft(cw, { run = false, wait = false } = {}) {
    if (!run) return craftOnce(cw, wait ? "wait" : "read");
    const k = String(cw.text || "");
    if (!inflight.has(k)) inflight.set(k, craftOnce(cw, "run").finally(() => inflight.delete(k)));
    return inflight.get(k);
  }
  async function craftOnce(cw, mode) {
    const text = String(cw.text || "");
    const local = CraftModel.analyse(text);
    const key = await apiKey();
    const { model, price } = await modelChoice();
    const estimate = CraftModel.estimate(text, price);
    const ck = CraftModel.cacheKey(text, model);
    const read = async () => {
      const hit = await cachedAny(text, model);
      const saved = hit && Array.isArray(hit.items) ? { ...CraftModel.upgrade(hit, text), model: hit.model || model, cost: hit.cost, estimate, cached: true } : null;
      if (saved && saved.version === 2 && hit.key !== ck) { saved.otherModel = true; saved.chosen = model; } // labelled with its own model; Ask offers the one chosen now
      else if (saved && saved.version !== 2) saved.older = true;
      return saved;
    };
    let saved = await read();
    if (saved && saved.version === 2 && !saved.otherModel) return saved;
    if (!key) return saved || { ...local, model, estimate, nokey: true };
    if (mode !== "run") {
      if (await busy(ck)) {
        if (mode !== "wait") return { ...(saved || { ...local, model, estimate }), chosen: model, busy: true };
        await locks().request(lockName(ck), { mode: "shared" }, () => {}).catch(() => {});
        return craftOnce(cw, "read");
      }
      const failed = await failedOf(ck);
      const out = saved || { ...local, model, estimate, pending: true };
      return failed ? { ...out, chosen: model, error: failed.error } : out;
    }
    const asked = Date.now();
    const waited = await busy(ck);
    const ask = async () => {
      // Inside the lock: what another page saved (or failed) meanwhile.
      const done = await cached(ck);
      if (done && done.version === 2 && Array.isArray(done.items)) return { ...CraftModel.upgrade(done, text), model, cost: done.cost, estimate, cached: true };
      saved = await read();
      const fallback = (error) => (saved ? { ...saved, error } : { ...local, model, estimate, error });
      const failed = waited ? await failedOf(ck) : null;
      if (failed && failed.at >= asked) return fallback(failed.error);
      const fail = async (error) => { await setFailed(ck, error); send({ type: "copyworkCraftReady", key: ck, itemId: cw.itemId, failed: true }); return fallback(error); };
      try {
        const r = await fetch(CraftModel.OR_CHAT, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "X-Title": "Sidebar Apps Copywork" },
          body: JSON.stringify(CraftModel.request(model, text, { title: cw.title, author: cw.author })),
        });
        if (!r.ok) return fail(CraftModel.errorText(r.status));
        const data = await r.json();
        const got = CraftModel.parse(data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : "", text);
        if (!got.items.length && !got.frames.length) return fail(`The model's answer had nothing to show; these are ${saved ? "the earlier reading" : "the local rules"}.`);
        const spent = CraftModel.cost(data.usage, price);
        await keep({ key: ck, model, at: Date.now(), version: 2, items: got.items, frames: got.frames, arc: got.arc, cost: spent });
        await setFailed(ck, null);
        send({ type: "copyworkCraftReady", key: ck, itemId: cw.itemId });
        return { ...got, model, cost: spent, estimate };
      } catch (error) {
        console.warn("Copywork: the X-ray request failed", error && error.message); // never the request (it holds the key)
        return fail(CraftModel.errorText(0));
      }
    };
    const l = locks();
    return l ? l.request(lockName(ck), ask) : ask();
  }

  // ── The swipe file ──
  // entry: { type, quote, note, source, link }. → { noteId, added }
  // entry: { type, device?, quote, frame?, note, source, link }. Under the device's heading (the old
  // type's for an entry with no device). → { noteId, added, updated }
  const swipeLabel = (entry) => {
    const d = CraftModel.DEVICES && entry.device && CraftModel.DEVICES[entry.device];
    return d && d.label ? d.label : (CraftModel.TYPES[entry.type] || CraftModel.TYPES.phrase).label;
  };
  // Change the swipe file's text with fn(text) → { text, added, updated }, making the note when missing.
  // One write at a time, each on a fresh read: through one chain in this page (as patch() does) and,
  // across pages (the Reader and the sidebar), one Web Lock, so two saves never drop an entry or
  // make two swipe files.
  let swiping = Promise.resolve();
  function editSwipe(fn) {
    const l = locks();
    const run = swiping.then(() => (l ? l.request("copywork-swipe", () => editSwipeNow(fn)) : editSwipeNow(fn)));
    swiping = run.catch(() => {});
    return run;
  }
  async function editSwipeNow(fn) {
    const book = await notebookId();
    const all = await ClipDB.all();
    const swipe = all.find((it) => it.kind === "note" && it.copyworkSwipe && (!book || it.notebookId === book))
      || all.find((it) => it.kind === "note" && it.copyworkSwipe);
    const r = fn(swipe ? swipe.text : "");
    let id = swipe && swipe.id;
    if (swipe) { if (r.added || r.updated) await ClipDB.update(swipe.id, { text: r.text, editedAt: Date.now() }); }
    else {
      const added = await ClipDB.addNote(r.text, book);
      id = added && added.item && added.item.id;
      if (id) await ClipDB.update(id, { copyworkSwipe: true });
    }
    ClipDB.notify();
    return { noteId: id || null, added: r.added, updated: !!r.updated };
  }
  const addToSwipe = (entry) => editSwipe((text) => CopyworkModel.swipeAdd(text, entry, swipeLabel(entry)));
  // A sentence you wrote with an entry's frame, under its "My lines" (the entry added first if needed).
  const addSwipeLine = (entry, line) => editSwipe((text) => CopyworkModel.swipeAddLine(text, entry, line, swipeLabel(entry)));
  // An annotation as a swipe file entry (with a link to the exact phrase in the Reader).
  function swipeEntryFor(cw, a) {
    const at = CopyworkModel.placeAt(cw, a.start);
    const source = [cw.title, cw.kind === "web" ? "" : cw.author, cw.heading].map((t) => String(t || "").trim()).filter(Boolean).join(" · ");
    return { type: a.type, quote: a.quote, note: a.note, source, link: CopyworkModel.readerLink(readerBase(), { itemId: cw.itemId, index: at.index, start: at.charIndex }) };
  }

  return { ACTIVE_KEY, SETTINGS_KEY, OPEN_KEY, OR_KEY, notebookId, linkOf, note, sessions, create, save, patch, active, setActive, patchActive, onActive,
    playPassage, playSentence, next, repeat, pause, openPassage, openSidebar, requestOpen, settings, setModel, apiKey, models, modelChoice, craft, cached,
    addToSwipe, addSwipeLine, swipeLabel, swipeEntryFor };
})();
if (typeof module !== "undefined") module.exports = Copywork;
