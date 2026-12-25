// Research projects in IndexedDB ("sidebar-projects"), shared by the research view, the Reader and
// the side panel. Stores:
//   projects: one record per project (shape in projects-model.js), keyPath id;
//   rerank:   cached AI re-rankings { key, ranked, cost, at } (RerankModel.cacheKey);
//   inspections: one record per book or article you inspected (InspectModel), keyPath itemId, with
//             its own canvas; mirrored to a note in the "Inspection" notebook the same way.
// Every change goes through mutate(id, fn): the record is read and written in one transaction, so two
// pages adding a question at once don't lose either. Pages that change a project say so
// ({ type: "projectsChanged", id }), and the project's note in Notes (notebook "Projects") is brought
// up to date a moment later: its automatic block is rewritten, your text outside it is kept.
// The active project (where Q adds questions; the Inbox when there's none) is storage.local[ACTIVE_KEY].
const ProjectsStore = (() => {
  const M = ProjectsModel;
  const DB_NAME = "sidebar-projects";
  const STORE = "projects";
  const RERANK = "rerank";
  const INSPECT = "inspections";
  let opening = null;

  function db() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        const conn = req.result;
        if (!conn.objectStoreNames.contains(STORE)) conn.createObjectStore(STORE, { keyPath: "id" });
        if (!conn.objectStoreNames.contains(RERANK)) conn.createObjectStore(RERANK, { keyPath: "key" });
        if (!conn.objectStoreNames.contains(INSPECT)) conn.createObjectStore(INSPECT, { keyPath: "itemId" });
      };
      req.onsuccess = () => {
        const conn = req.result;
        conn.onversionchange = () => { conn.close(); opening = null; };
        conn.onclose = () => { opening = null; };
        resolve(conn);
      };
      req.onerror = () => { opening = null; reject(req.error); };
    });
    return opening;
  }
  async function run(store, mode, work) {
    const conn = await db();
    return new Promise((resolve, reject) => {
      const tx = conn.transaction(store, mode);
      let out;
      const req = work(tx.objectStore(store), (v) => { out = v; });
      tx.oncomplete = () => resolve(out !== undefined ? out : req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  const list = () => run(STORE, "readonly", (s) => s.getAll()).then((l) => (l || []).map(M.normalize).sort((a, b) => (a.id === M.INBOX) - (b.id === M.INBOX) || b.updatedAt - a.updatedAt));
  const get = (id) => (id ? run(STORE, "readonly", (s) => s.get(id)).then((p) => (p ? M.normalize(p) : null)) : Promise.resolve(null));
  async function create(project) {
    await run(STORE, "readwrite", (s) => { s.put(project); return null; });
    changed(project.id);
    return project;
  }
  async function remove(id) {
    await run(STORE, "readwrite", (s) => { s.delete(id); return null; });
    changed(id);
  }
  // fn(project) → the new project, or null for no change. The Inbox is made when first used.
  // → the project as stored (or as it was, when nothing changed).
  async function mutate(id, fn, { quiet = false } = {}) {
    let changedIt = false;
    const result = await run(STORE, "readwrite", (s, set) => {
      const r = s.get(id);
      r.onsuccess = () => {
        const old = r.result ? M.normalize(r.result) : id === M.INBOX ? M.inbox() : null;
        if (!old) { set(null); return; }
        const next = fn(old);
        if (next && next !== old) { s.put(next); changedIt = true; set(next); } else set(old);
      };
      return null;
    });
    if (changedIt && !quiet) changed(id);
    return result;
  }

  // ── Inspections (one per book or article) ──
  const inspection = (itemId) => run(INSPECT, "readonly", (s) => s.get(itemId)).then((r) => (r ? InspectModel.normalize(r) : null)).catch(() => null);
  const inspections = () => run(INSPECT, "readonly", (s) => s.getAll()).then((l) => (l || []).map((r) => InspectModel.normalize(r))).catch(() => []);
  // fn(record) → the new record (or null: no change); a new record is made with meta { title, author }.
  async function mutateInspection(itemId, fn, meta = {}, { quiet = false } = {}) {
    let changedIt = false;
    const result = await run(INSPECT, "readwrite", (s, set) => {
      const r = s.get(itemId);
      r.onsuccess = () => {
        const old = r.result ? InspectModel.normalize(r.result) : InspectModel.blank(itemId, meta);
        const next = fn(old);
        if (next && next !== old) { s.put(next); changedIt = true; set(next); } else set(old);
      };
      return null;
    });
    if (changedIt && !quiet) {
      try { chrome.runtime.sendMessage({ type: "inspectionChanged", itemId }).catch(() => {}); } catch {}
      scheduleNote(`i:${itemId}`);
    }
    return result;
  }

  // ── Where new questions and tagged passages go ──
  async function activeId() {
    const id = ((await chrome.storage.local.get(M.ACTIVE_KEY).catch(() => ({})))[M.ACTIVE_KEY]) || "";
    if (!id) return M.INBOX;
    const p = await get(id).catch(() => null);
    return p && !p.archived ? id : M.INBOX;
  }
  const setActive = (id) => chrome.storage.local.set({ [M.ACTIVE_KEY]: id || "" }).catch(() => {});

  // ── Cached re-rankings ──
  const rerankGet = (key) => run(RERANK, "readonly", (s) => s.get(key)).catch(() => null);
  const rerankPut = (record) => run(RERANK, "readwrite", (s) => { s.put({ ...record, at: Date.now() }); return null; }).catch(() => {});

  // ── Telling other pages, and the note in Notes ──
  const timers = new Map();
  let chain = Promise.resolve();
  function changed(id) {
    try { chrome.runtime.sendMessage({ type: "projectsChanged", id }).catch(() => {}); } catch {}
    scheduleNote(id);
  }
  function scheduleNote(id, delay = 900) {
    if (typeof ClipDB === "undefined" || !id) return;
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(() => { timers.delete(id); syncNote(id).catch((e) => console.warn("Projects: couldn't update the note", e)); }, delay));
  }
  // One pass at a time, on a fresh read.
  function syncNote(id) {
    const step = chain.then(() => (String(id).startsWith("i:") ? syncInspectionNow(String(id).slice(2)) : syncNoteNow(id)));
    chain = step.catch(() => {});
    return step;
  }
  async function notebookId(name = M.NOTEBOOK) {
    const wanted = name.toLocaleLowerCase();
    const find = async () => (await ClipDB.allNotebooks()).find((n) => n.name.toLocaleLowerCase() === wanted) || null;
    const book = (await find()) || (await ClipDB.createNotebook(name)) || (await find()); // made meanwhile elsewhere
    return book ? book.id : null;
  }
  // → the note's id, or null (an empty Inbox gets no note).
  async function syncNoteNow(id, now = Date.now()) {
    if (typeof ClipDB === "undefined") return null;
    const p = await get(id);
    if (!p) return null;
    if (p.id === M.INBOX && !p.questions.length && !p.passages.length) return null;
    const base = chrome.runtime.getURL("reader.html");
    const block = M.noteBlock(p, { base, now });
    const note = p.noteId ? (await ClipDB.all()).find((n) => n.id === p.noteId && n.kind === "note") : null;
    if (note) {
      const text = M.merge(note.text, p.title, block);
      if (text !== note.text) { await ClipDB.update(note.id, { text, editedAt: now }); ClipDB.notify(); }
      return note.id;
    }
    // A new note (or the old one was deleted): made again with the block.
    const added = await ClipDB.addNote(M.merge(null, p.title, block), await notebookId());
    const made = added && added.item;
    if (!made) return null;
    await mutate(id, (x) => ({ ...x, noteId: made.id }), { quiet: true });
    ClipDB.notify();
    return made.id;
  }

  // The note for an inspected book ("<title> — inspection" in the Inspection notebook).
  async function syncInspectionNow(itemId, now = Date.now()) {
    if (typeof ClipDB === "undefined") return null;
    const r = await inspection(itemId);
    if (!r) return null;
    const base = chrome.runtime.getURL("reader.html");
    const canvases = typeof CanvasModel !== "undefined" ? InspectModel.canvases(r).map((x) => [x.name, CanvasModel.outline(CanvasModel.normalize(x.canvas), { base })]) : [];
    const block = InspectModel.noteBlock(r, { canvases, readerLink: `${base}?item=${encodeURIComponent(itemId)}` });
    const note = r.noteId ? (await ClipDB.all()).find((n) => n.id === r.noteId && n.kind === "note") : null;
    if (note) {
      const text = InspectModel.merge(note.text, r.title, block);
      if (text !== note.text) { await ClipDB.update(note.id, { text, editedAt: now }); ClipDB.notify(); }
      return note.id;
    }
    const added = await ClipDB.addNote(InspectModel.merge(null, r.title, block), await notebookId(InspectModel.NOTEBOOK));
    const made = added && added.item;
    if (!made) return null;
    await mutateInspection(itemId, (x) => ({ ...x, noteId: made.id }), {}, { quiet: true });
    ClipDB.notify();
    return made.id;
  }

  return { inspection, inspections, mutateInspection, list, get, create, remove, mutate, activeId, setActive, rerankGet, rerankPut, changed, scheduleNote, syncNote };
})();
if (typeof module !== "undefined") module.exports = ProjectsStore;
