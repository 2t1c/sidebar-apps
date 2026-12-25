// Copied from edge-sidebar/book-store.js by scripts/sync-shared.mjs. Don't edit here.
// Text of ebooks and PDFs opened in Listen, kept in IndexedDB (chrome.storage is too small for
// books). One record per Listen queue item: { id, title, author, paragraphs, levels, toc, skips,
// figures, links, notes, anchors, noteTexts, cover, savedAt }. A book's images are kept apart
// (store "images", key [id, path]) so playback never has to load them. A PDF also keeps the file itself
// and its page map (store "pdf": [id, "file"] → Blob, [id, "map"] → PdfViewModel map) for the Reader's
// "PDF pages" view; kept apart for the same reason.
// Shared by the worker (playback), the panel (opening files) and the Reader page.
const BookStore = (() => {
  const DB_NAME = "sidebar-listen-books";
  const STORE = "books";
  const IMAGES = "images";
  const PDF = "pdf";
  const MAX_FILE = 512 * 1024 * 1024; // a PDF bigger than this isn't kept (text view only)
  let opening = null;

  function db() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 3);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "id" });
        if (!req.result.objectStoreNames.contains(IMAGES)) req.result.createObjectStore(IMAGES);
        if (!req.result.objectStoreNames.contains(PDF)) req.result.createObjectStore(PDF);
      };
      req.onsuccess = () => {
        const conn = req.result;
        // Another page upgrading the database, or the browser closing it, ends this connection:
        // the next call opens a fresh one instead of using a closed one.
        conn.onversionchange = () => { conn.close(); if (opening === mine) opening = null; };
        conn.onclose = () => { if (opening === mine) opening = null; };
        resolve(conn);
      };
      req.onerror = () => { if (opening === mine) opening = null; reject(req.error); };
      // An older page of the extension still holds the old version open: say so once, then wait for it.
      req.onblocked = () => console.warn("BookStore: waiting for another page to close the old database");
    });
    const mine = opening;
    return opening;
  }

  function attempt(conn, mode, work, store) {
    return new Promise((resolve, reject) => {
      const tx = conn.transaction(store, mode);
      const req = work(tx.objectStore(store));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  // A connection that was closed underneath us (InvalidStateError) is reopened and the work tried once more.
  async function run(mode, work, store = STORE) {
    const conn = await db();
    try { return await attempt(conn, mode, work, store); }
    catch (error) {
      if (!error || error.name !== "InvalidStateError") throw error;
      if (opening && (await opening.catch(() => null)) === conn) opening = null;
      return attempt(await db(), mode, work, store);
    }
  }

  return {
    put: (book) => run("readwrite", (store) => store.put({ ...book, savedAt: Date.now() })),
    get: (id) => (id ? run("readonly", (store) => store.get(id)) : Promise.resolve(undefined)),
    remove: async (id) => {
      await run("readwrite", (store) => store.delete(IDBKeyRange.bound([id, ""], [id, "\uffff"])), IMAGES);
      await run("readwrite", (store) => store.delete(IDBKeyRange.bound([id, ""], [id, "\uffff"])), PDF);
      return run("readwrite", (store) => store.delete(id));
    },
    ids: () => run("readonly", (store) => store.getAllKeys()),
    // images: { path: Blob }
    putImages: (id, images) => run("readwrite", (store) => { for (const [path, blob] of Object.entries(images || {})) store.put(blob, [id, path]); return null; }, IMAGES),
    images: async (id) => {
      const range = IDBKeyRange.bound([id, ""], [id, "\uffff"]);
      const [keys, blobs] = await Promise.all([run("readonly", (s) => s.getAllKeys(range), IMAGES), run("readonly", (s) => s.getAll(range), IMAGES)]);
      return Object.fromEntries(keys.map((key, i) => [key[1], blobs[i]]));
    },
    image: (id, path) => run("readonly", (store) => store.get([id, path]), IMAGES),
    // The original PDF and its page map.
    pdfFile: (id) => run("readonly", (store) => store.get([id, "file"]), PDF),
    hasPdfFile: async (id) => !!(await run("readonly", (store) => store.getKey([id, "file"]), PDF)),
    pdfMap: (id) => run("readonly", (store) => store.get([id, "map"]), PDF),
    putPdfMap: (id, map) => run("readwrite", (store) => store.put(map, [id, "map"]), PDF),
    // Keeps the file when there's room for it: { kept, reason }. Never throws (the book works without it).
    putPdfFile: async (id, blob) => {
      if (!blob || !blob.size) return { kept: false, reason: "empty" };
      if (blob.size > MAX_FILE) return { kept: false, reason: "too big" };
      try {
        const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
        if (est && est.quota && est.usage + blob.size * 1.2 > est.quota) return { kept: false, reason: "no room" };
        await run("readwrite", (store) => store.put(new Blob([blob], { type: "application/pdf" }), [id, "file"]), PDF);
        return { kept: true };
      } catch (error) { return { kept: false, reason: error && error.name === "QuotaExceededError" ? "no room" : "failed" }; }
    },
    removePdf: (id) => run("readwrite", (store) => store.delete(IDBKeyRange.bound([id, ""], [id, "\uffff"])), PDF),
    // Text recognition (ocr-runner.js): each page's recognised lines as they arrive, [id, "ocr:00012"]
    // \u2192 { page, lines, width, height } in the same store (so they go with the PDF), kept until done again.
    putOcrPage: (id, record) => run("readwrite", (store) => store.put(record, [id, `ocr:${String(record.page).padStart(5, "0")}`]), PDF),
    ocrPages: (id) => run("readonly", (store) => store.getAll(IDBKeyRange.bound([id, "ocr:"], [id, "ocr:\uffff"])), PDF),
    clearOcr: (id) => run("readwrite", (store) => store.delete(IDBKeyRange.bound([id, "ocr:"], [id, "ocr:\uffff"])), PDF),
    // The original file of an EPUB or text book (a PDF's is its "file" above), kept beside it in the
    // same store ([id, "original"]) so iPad sync can name and send the book by the file itself.
    // Same rules as putPdfFile: { kept, reason }, never throws.
    putOriginal: async (id, blob, type = "") => {
      if (!blob || !blob.size) return { kept: false, reason: "empty" };
      if (blob.size > MAX_FILE) return { kept: false, reason: "too big" };
      try {
        const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
        if (est && est.quota && est.usage + blob.size * 1.2 > est.quota) return { kept: false, reason: "no room" };
        await run("readwrite", (store) => store.put(new Blob([blob], { type: type || blob.type || "application/octet-stream" }), [id, "original"]), PDF);
        return { kept: true };
      } catch (error) { return { kept: false, reason: error && error.name === "QuotaExceededError" ? "no room" : "failed" }; }
    },
    // The book's original file, whatever its kind (a PDF's "file", else the kept "original"), or undefined.
    original: async (id) => (await run("readonly", (store) => store.get([id, "file"]), PDF)) || run("readonly", (store) => store.get([id, "original"]), PDF),
  };
})();
if (typeof module !== "undefined") module.exports = BookStore;
