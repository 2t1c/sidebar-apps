// Highlights and notes made in the Reader, kept in IndexedDB ("sidebar-reader-highlights"), apart
// from the books and article copies (BookStore), so saving a copy again never touches them.
//   highlights: one record per highlight (shape in highlight-model.js), keyPath id, index "itemId".
//   exports:    { itemId, noteId, at }: the note in Notes that "Send to Notes" wrote, so sending again
//               updates that note instead of adding another.
//   deleted:    { id, itemId, updatedAt }: a highlight you deleted, kept until iPad sync has sent the
//               delete (reader-sync.js), so the iPad's copy can't bring it back. keyPath id, index "itemId".
// Shared by the Reader, the side panel and the worker (which deletes an item's highlights once the
// item is gone for good). Pages that change highlights say so ({ type: "highlightsChanged", itemId }),
// and the worker keeps a count on the queue item (so a finished article with highlights is kept).
const HighlightStore = (() => {
  const DB_NAME = "sidebar-reader-highlights";
  const STORE = "highlights";
  const EXPORTS = "exports";
  const DELETED = "deleted";
  let opening = null;

  function db() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        const conn = req.result;
        if (!conn.objectStoreNames.contains(STORE)) conn.createObjectStore(STORE, { keyPath: "id" }).createIndex("itemId", "itemId");
        if (!conn.objectStoreNames.contains(EXPORTS)) conn.createObjectStore(EXPORTS, { keyPath: "itemId" });
        if (!conn.objectStoreNames.contains(DELETED)) conn.createObjectStore(DELETED, { keyPath: "id" }).createIndex("itemId", "itemId");
      };
      req.onsuccess = () => {
        const conn = req.result;
        conn.onversionchange = () => { conn.close(); opening = null; };
        resolve(conn);
      };
      req.onerror = () => { opening = null; reject(req.error); };
    });
    return opening;
  }

  async function run(stores, mode, work) {
    const conn = await db();
    return new Promise((resolve, reject) => {
      const tx = conn.transaction(stores, mode);
      let out;
      const req = work(tx, (v) => { out = v; });
      tx.oncomplete = () => resolve(out !== undefined ? out : req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  const list = (itemId) => run(STORE, "readonly", (tx) => tx.objectStore(STORE).index("itemId").getAll(itemId)).then((l) => HighlightModel.sorted(l || []));
  const all = () => run(STORE, "readonly", (tx) => tx.objectStore(STORE).getAll()).then((l) => l || []);
  // A highlight saved again (or one that came from the iPad) is no longer deleted.
  const put = (h) => run([STORE, DELETED], "readwrite", (tx) => { tx.objectStore(STORE).put(h); tx.objectStore(DELETED).delete(h.id); return null; });
  // You deleted it: it goes, and a tombstone says when (for iPad sync).
  const remove = (id, now = Date.now()) => run([STORE, DELETED], "readwrite", (tx) => {
    const store = tx.objectStore(STORE);
    store.get(id).onsuccess = (e) => {
      const h = e.target.result;
      store.delete(id);
      if (h) tx.objectStore(DELETED).put({ id, itemId: h.itemId, updatedAt: Math.max(now, (Number(h.updatedAt) || 0) + 1) });
    };
    return null;
  });
  // Deleted on the iPad: it goes here too, with no tombstone (there's nothing to send).
  const drop = (id) => run(STORE, "readwrite", (tx) => { tx.objectStore(STORE).delete(id); return null; });
  const tombstones = (itemId) => run(DELETED, "readonly", (tx) => (itemId === undefined ? tx.objectStore(DELETED).getAll() : tx.objectStore(DELETED).index("itemId").getAll(itemId))).then((l) => l || []);
  const clearTombstones = (ids) => run(DELETED, "readwrite", (tx) => { for (const id of ids || []) tx.objectStore(DELETED).delete(id); return null; });
  // Everything an item had: its highlights, their tombstones and where it was sent in Notes (the note itself stays: it's yours).
  const removeItem = (itemId) => run([STORE, EXPORTS, DELETED], "readwrite", (tx) => {
    for (const name of [STORE, DELETED]) {
      const store = tx.objectStore(name);
      store.index("itemId").getAllKeys(itemId).onsuccess = (e) => { for (const key of e.target.result || []) store.delete(key); };
    }
    tx.objectStore(EXPORTS).delete(itemId);
    return null;
  });
  const exportOf = (itemId) => run(EXPORTS, "readonly", (tx) => tx.objectStore(EXPORTS).get(itemId));
  const setExport = (record) => run(EXPORTS, "readwrite", (tx) => { tx.objectStore(EXPORTS).put(record); return null; });

  // Tell open pages, and the worker (it keeps the count on the queue item).
  async function changed(itemId) {
    const count = (await list(itemId).catch(() => [])).length;
    try {
      chrome.runtime.sendMessage({ type: "highlightsChanged", itemId, count }).catch(() => {});
      chrome.runtime.sendMessage({ type: "listenQueue", op: "highlights", id: itemId, count }).catch(() => {});
    } catch {}
    return count;
  }

  // "Send to Notes": the item's highlights as one note in the "Highlights" notebook (made if missing).
  // Sending again rewrites the same note (if it was deleted, a new one is made). Needs ClipDB (clipdb.js).
  // item: the Listen queue item; toc: its contents (for the chapter each quote is in). → { noteId, created, count }
  async function sendToNotes(item, toc = []) {
    if (typeof ClipDB === "undefined") throw new Error("Notes aren't available here");
    const highlights = await list(item.id);
    if (!highlights.length) return { noteId: null, created: false, count: 0 };
    const withSections = highlights.map((h) => {
      const here = typeof ListenModel !== "undefined" ? ListenModel.sectionAt(toc, h.index) : null;
      return { ...h, section: here ? here.title : h.heading };
    });
    const web = item.source !== "file";
    // The item's note in "Bookmarks" (kept by bookmarks-notes.js), named so the two notes point at each other.
    let related = "";
    try {
      const key = "listen_bookmark_notes_v1";
      if (((await chrome.storage.local.get(key))[key] || {})[item.id]) related = `Bookmarks: “${String(item.title || "Untitled").trim()} — bookmarks” in the Bookmarks notebook`;
    } catch {}
    const text = HighlightModel.noteText({ title: item.title, url: web ? item.url : "", site: item.site, author: web ? "" : [item.title, item.author].filter(Boolean).join(" · "), kind: web ? "web" : "file", related }, withSections);
    const notebooks = await ClipDB.allNotebooks();
    const wanted = HighlightModel.NOTEBOOK.toLocaleLowerCase();
    let book = notebooks.find((n) => n.name.toLocaleLowerCase() === wanted) || await ClipDB.createNotebook(HighlightModel.NOTEBOOK);
    if (!book) book = (await ClipDB.allNotebooks()).find((n) => n.name.toLocaleLowerCase() === wanted) || null; // made meanwhile elsewhere
    const source = web && /^https?:/i.test(item.url || "") ? { url: item.url, title: item.title || "" } : null;
    const previous = await exportOf(item.id).catch(() => null);
    let note = previous && previous.noteId ? await ClipDB.update(previous.noteId, { text, editedAt: Date.now(), source, notebookId: book ? book.id : null }) : null;
    const created = !note;
    if (!note) {
      const added = await ClipDB.addNote(text, book ? book.id : null);
      note = added && added.item;
      if (note && source) await ClipDB.update(note.id, { source });
    }
    if (!note) throw new Error("Couldn't save the note");
    await setExport({ itemId: item.id, noteId: note.id, at: Date.now() });
    ClipDB.notify();
    return { noteId: note.id, created, count: highlights.length };
  }

  return { list, all, put, remove, drop, tombstones, clearTombstones, removeItem, exportOf, setExport, changed, sendToNotes };
})();
if (typeof module !== "undefined") module.exports = HighlightStore;
