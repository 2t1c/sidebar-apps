// Sidebar clipboard store. Shared by the background worker, the offscreen
// clipboard watcher and the side panel — all run on the extension's origin, so
// they share one IndexedDB database. Items expire 24 hours after they were
// copied unless pinned.
(function (g) {
  const DB_NAME = "sidebar_clipboard";
  const STORE = "items";
  const NOTEBOOKS = "notebooks";
  const NOTE_IMAGES = "note_images";
  const TTL_MS = 24 * 60 * 60 * 1000;
  const MAX_UNPINNED = 400;
  const MAX_TEXT = 100000;
  const INTERNAL_COPY_PREFIX = "clip_internal_copy_v1:";
  const INTERNAL_COPY_MS = 8000;
  const internalCopies = new Map();
  let dbp = null;

  function open() {
    if (!dbp) {
      dbp = new Promise((res, rej) => {
        const r = indexedDB.open(DB_NAME, 3);
        let blocked = false;
        r.onupgradeneeded = () => {
          if (!r.result.objectStoreNames.contains(STORE)) {
            const s = r.result.createObjectStore(STORE, { keyPath: "id" });
            s.createIndex("createdAt", "createdAt");
            s.createIndex("sig", "sig");
          }
          if (!r.result.objectStoreNames.contains(NOTEBOOKS)) {
            r.result.createObjectStore(NOTEBOOKS, { keyPath: "id" });
          }
          if (!r.result.objectStoreNames.contains(NOTE_IMAGES)) {
            r.result.createObjectStore(NOTE_IMAGES, { keyPath: "id" });
          }
        };
        r.onsuccess = () => {
          if (blocked) { r.result.close(); return; }
          r.result.onversionchange = () => { r.result.close(); dbp = null; };
          res(r.result);
        };
        r.onerror = () => { dbp = null; rej(r.error); };
        // An older extension context can retain a connection until the
        // extension reloads. Fail visibly instead of hanging all note reads.
        r.onblocked = () => {
          blocked = true;
          dbp = null;
          rej(new Error("Clipboard database upgrade is waiting for an extension reload"));
        };
      });
    }
    return dbp;
  }

  function txDone(t, getOut) {
    return new Promise((res, rej) => {
      t.oncomplete = () => res(getOut ? getOut() : undefined);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }

  function fnv(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16);
  }

  async function sha1(buf) {
    const d = await crypto.subtle.digest("SHA-1", buf);
    return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
  }

  function newId() {
    return crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
  }

  function textSignature(text) {
    const norm = String(text || "").slice(0, MAX_TEXT).replace(/\s+/g, " ").trim();
    return "t:" + norm.length + ":" + fnv(norm);
  }

  // The panel marks content immediately before writing it to the system
  // clipboard. Session storage shares this short-lived marker with the
  // offscreen watcher; it holds only a signature, never the copied content.
  async function markInternalCopy(value) {
    const sig = value instanceof Blob
      ? "i:" + (await sha1(await value.arrayBuffer()))
      : textSignature(value);
    const expires = Date.now() + INTERNAL_COPY_MS;
    internalCopies.set(sig, expires);
    try {
      const storage = chrome.storage.session;
      const entries = await storage.get(null);
      const stale = Object.keys(entries).filter((key) =>
        key.startsWith(INTERNAL_COPY_PREFIX) && entries[key] <= Date.now());
      if (stale.length) await storage.remove(stale);
      await storage.set({ [INTERNAL_COPY_PREFIX + sig]: expires });
    } catch (err) {
      console.warn("Clipboard copy marker could not be shared with the watcher", err);
    }
    return sig;
  }

  async function clearInternalCopy(sig) {
    if (!sig) return;
    internalCopies.delete(sig);
    try { await chrome.storage.session.remove(INTERNAL_COPY_PREFIX + sig); } catch {}
  }

  async function isInternalCopy(sig) {
    const localExpires = internalCopies.get(sig);
    if (localExpires && localExpires > Date.now()) return true;
    if (localExpires) internalCopies.delete(sig);
    try {
      const key = INTERNAL_COPY_PREFIX + sig;
      const expires = (await chrome.storage.session.get(key))[key];
      if (expires > Date.now()) return true;
      if (expires) chrome.storage.session.remove(key).catch(() => {});
    } catch {}
    return false;
  }

  // Never keep things that look like credentials: known token formats, or a
  // single space-free string using all four character classes (password-shaped).
  const SECRET_PREFIX = /^(sk-|sk_live|sk_test|rk_live|pk_live|ghp_|gho_|ghu_|ghs_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|ya29\.|glpat-|npm_|eyJ[\w-]{8,}\.[\w-]{8,}\.)/;
  function looksSecret(t) {
    const s = String(t || "").trim();
    if (!s || /\s/.test(s) || s.length < 8 || s.length > 300) return false;
    if (SECRET_PREFIX.test(s)) return true;
    if (/^https?:\/\//i.test(s) || /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s)) return false;
    const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(s)).length;
    return classes === 4 && s.length <= 64;
  }

  // Insert, or — if the same content is already stored — bump it back to the
  // top and fill in a missing source. One readwrite transaction, so two
  // capturers seeing the same copy don't create twin rows.
  async function upsert(item, opts) {
    // Explicit page captures have their own source and should keep normal
    // duplicate behavior, even if they match a recent panel copy-back.
    if (!item.source && await isInternalCopy(item.sig)) {
      return { item: null, added: false, changed: false, suppressed: true };
    }
    const bump = !opts || opts.bump !== false;
    const d = await open();
    const t = d.transaction(STORE, "readwrite");
    const s = t.objectStore(STORE);
    let out = null;
    const q = s.index("sig").get(item.sig);
    q.onsuccess = () => {
      const now = Date.now();
      const ex = q.result;
      if (ex) {
        let changed = false;
        if (bump && now - ex.createdAt > 1000) { ex.createdAt = now; changed = true; }
        if (!ex.source && item.source) { ex.source = item.source; changed = true; }
        if (changed) s.put(ex);
        out = { item: ex, added: false, changed };
      } else {
        const rec = Object.assign({ id: newId(), createdAt: now, pinned: false }, item);
        s.put(rec);
        out = { item: rec, added: true, changed: true };
      }
    };
    return txDone(t, () => out);
  }

  async function addText(text, source, opts) {
    text = String(text || "");
    if (!text.trim()) return null;
    if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT);
    if (looksSecret(text)) return null;
    const norm = text.replace(/\s+/g, " ").trim();
    const kind = /^https?:\/\/\S+$/i.test(norm) ? "link" : "text";
    return upsert({
      kind,
      text: kind === "link" ? norm : text,
      sig: textSignature(text),
      source: source || null
    }, opts);
  }

  async function addImage(blob, source, opts) {
    if (!blob || blob.size < 64 || blob.size > 25 * 1024 * 1024) return null;
    let width = 0, height = 0;
    try {
      const bmp = await createImageBitmap(blob);
      width = bmp.width; height = bmp.height;
      if (bmp.close) bmp.close();
    } catch {
      if (!/^image\//.test(blob.type || "")) return null;   // not decodable, not an image
    }
    const mime = /^image\//.test(blob.type || "") ? blob.type : "image/png";
    const typed = blob.type === mime ? blob : new Blob([blob], { type: mime });
    const sig = "i:" + (await sha1(await typed.arrayBuffer()));
    return upsert({ kind: "image", blob: typed, mime, size: typed.size, width, height, sig, source: source || null }, opts);
  }

  // Images inserted into notes have their own durable store. A saved Clipboard
  // image may expire or be deleted, but that must not leave a broken note.
  async function addNoteImage(blob) {
    if (!(blob instanceof Blob) || blob.size < 64 || blob.size > 25 * 1024 * 1024) return null;
    if (!/^image\/(?:png|jpeg|webp|gif|avif)$/i.test(blob.type || "")) return null;
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
      if (!bitmap.width || !bitmap.height) return null;
      const record = { id: newId(), blob, mime: blob.type, size: blob.size,
        width: bitmap.width, height: bitmap.height, createdAt: Date.now() };
      const d = await open();
      const t = d.transaction(NOTE_IMAGES, "readwrite");
      t.objectStore(NOTE_IMAGES).put(record);
      await txDone(t);
      return record;
    } catch { return null; }
    finally { bitmap?.close?.(); }
  }

  async function getNoteImage(id) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9-]{8,100}$/.test(id)) return null;
    const d = await open();
    return new Promise((res, rej) => {
      const r = d.transaction(NOTE_IMAGES, "readonly").objectStore(NOTE_IMAGES).get(id);
      r.onsuccess = () => res(r.result || null);
      r.onerror = () => rej(r.error);
    });
  }

  async function removeNoteImage(id) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9-]{8,100}$/.test(id)) return false;
    const d = await open();
    const t = d.transaction(NOTE_IMAGES, "readwrite");
    t.objectStore(NOTE_IMAGES).delete(id);
    await txDone(t);
    return true;
  }

  // A note you typed yourself: no dedupe, no secret filter, never expires.
  async function addNote(text, notebookId = null) {
    text = String(text || "");
    if (!text.trim()) return null;
    if (text.length > MAX_TEXT) throw new RangeError("Note exceeds 100,000 characters");
    const d = await open();
    const t = d.transaction([NOTEBOOKS, STORE], "readwrite");
    const items = t.objectStore(STORE);
    let out = null;
    const save = (validNotebookId) => {
      const rec = { id: newId(), kind: "note", text, sig: "n:" + newId(),
        source: null, pinned: false, createdAt: Date.now(), notebookId: validNotebookId };
      items.put(rec);
      out = { item: rec, added: true, changed: true };
    };
    if (notebookId) {
      t.objectStore(NOTEBOOKS).get(notebookId).onsuccess = (e) => save(e.target.result ? notebookId : null);
    } else save(null);
    return txDone(t, () => out);
  }

  function cleanNotebookName(name) {
    return String(name || "").trim().replace(/\s+/g, " ").slice(0, 60);
  }

  async function allNotebooks() {
    const d = await open();
    return new Promise((res, rej) => {
      const r = d.transaction(NOTEBOOKS, "readonly").objectStore(NOTEBOOKS).getAll();
      r.onsuccess = () => res((r.result || []).sort((a, b) => a.createdAt - b.createdAt));
      r.onerror = () => rej(r.error);
    });
  }

  // A transaction keeps duplicate names out even if two panel instances save
  // simultaneously. Names compare without case, while display case is kept.
  async function createNotebook(name) {
    name = cleanNotebookName(name);
    if (!name) return null;
    const d = await open();
    const t = d.transaction(NOTEBOOKS, "readwrite");
    const s = t.objectStore(NOTEBOOKS);
    let out = null;
    s.getAll().onsuccess = (e) => {
      if ((e.target.result || []).some((n) => n.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return;
      out = { id: newId(), name, createdAt: Date.now() };
      s.put(out);
    };
    return txDone(t, () => out);
  }

  async function renameNotebook(id, name) {
    name = cleanNotebookName(name);
    if (!name) return null;
    const d = await open();
    const t = d.transaction(NOTEBOOKS, "readwrite");
    const s = t.objectStore(NOTEBOOKS);
    let out = null;
    s.getAll().onsuccess = (e) => {
      const list = e.target.result || [];
      if (list.some((n) => n.id !== id && n.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return;
      const old = list.find((n) => n.id === id);
      if (!old) return;
      out = Object.assign(old, { name });
      s.put(out);
    };
    return txDone(t, () => out);
  }

  // Deleting a notebook only unfiles its items. Keep the legacy noteIds field
  // in the undo payload for callers that saved it before notebooks held copies.
  async function deleteNotebook(id) {
    const d = await open();
    const t = d.transaction([NOTEBOOKS, STORE], "readwrite");
    const notebooks = t.objectStore(NOTEBOOKS);
    const items = t.objectStore(STORE);
    let out = null;
    notebooks.get(id).onsuccess = (e) => {
      const notebook = e.target.result;
      if (!notebook) return;
      out = { notebook, itemIds: [], noteIds: [] };
      notebooks.delete(id);
      items.openCursor().onsuccess = (ce) => {
        const cursor = ce.target.result;
        if (!cursor) return;
        const item = cursor.value;
        if (item.notebookId === id) {
          item.notebookId = null;
          out.itemIds.push(item.id);
          if (item.kind === "note") out.noteIds.push(item.id);
          cursor.update(item);
        }
        cursor.continue();
      };
    };
    return txDone(t, () => out);
  }

  async function restoreNotebook(removed) {
    if (!removed || !removed.notebook) return null;
    const d = await open();
    const t = d.transaction([NOTEBOOKS, STORE], "readwrite");
    t.objectStore(NOTEBOOKS).put(removed.notebook);
    const items = t.objectStore(STORE);
    for (const id of removed.itemIds || removed.noteIds || []) {
      items.get(id).onsuccess = (e) => {
        const item = e.target.result;
        if (item && !item.notebookId) {
          item.notebookId = removed.notebook.id;
          if (item.kind !== "note") item.pinned = true;
          items.put(item);
        }
      };
    }
    return txDone(t, () => removed.notebook);
  }

  async function moveItem(id, notebookId) {
    const d = await open();
    const t = d.transaction([NOTEBOOKS, STORE], "readwrite");
    const items = t.objectStore(STORE);
    let out = null;
    const save = () => {
      items.get(id).onsuccess = (e) => {
        const item = e.target.result;
        if (!item) return;
        item.notebookId = notebookId || null;
        // Copies and images normally expire after 24 hours. Filing one is an
        // explicit save, while moving it back out should not silently expire it.
        if (notebookId && item.kind !== "note") item.pinned = true;
        items.put(item);
        out = item;
      };
    };
    if (notebookId) t.objectStore(NOTEBOOKS).get(notebookId).onsuccess = (e) => { if (e.target.result) save(); };
    else save();
    return txDone(t, () => out);
  }

  // Preserve the old note-facing API for extension contexts still using it.
  const moveNote = (id, notebookId) => moveItem(id, notebookId);

  // Put a record back exactly as it was (undo after delete)
  async function restore(rec) {
    const d = await open();
    const t = d.transaction(STORE, "readwrite");
    t.objectStore(STORE).put(rec);
    return txDone(t, () => rec);
  }

  async function all() {
    const d = await open();
    return new Promise((res, rej) => {
      const r = d.transaction(STORE, "readonly").objectStore(STORE).getAll();
      r.onsuccess = () => res((r.result || []).sort((a, b) => b.createdAt - a.createdAt));
      r.onerror = () => rej(r.error);
    });
  }

  async function update(id, patch) {
    if (typeof patch?.text === "string" && patch.text.length > MAX_TEXT) {
      throw new RangeError("Note exceeds 100,000 characters");
    }
    const d = await open();
    const t = d.transaction(STORE, "readwrite");
    const s = t.objectStore(STORE);
    let out = null;
    const q = s.get(id);
    q.onsuccess = () => { if (q.result) { out = Object.assign(q.result, patch); s.put(out); } };
    return txDone(t, () => out);
  }

  async function removeMany(ids) {
    if (!ids.length) return 0;
    const d = await open();
    const t = d.transaction(STORE, "readwrite");
    const s = t.objectStore(STORE);
    ids.forEach((id) => s.delete(id));
    return txDone(t, () => ids.length);
  }

  const remove = (id) => removeMany([id]);

  async function prune() {
    const items = await all();                  // newest first
    const cutoff = Date.now() - TTL_MS;
    const doomed = [];
    let kept = 0;
    for (const it of items) {
      if (it.pinned || it.notebookId || it.kind === "note") continue;   // filed items and notes stay until deleted
      if (it.createdAt < cutoff) doomed.push(it.id);
      else if (++kept > MAX_UNPINNED) doomed.push(it.id);
    }
    const removed = await removeMany(doomed);
    // Give unsaved drafts and the note-deletion Undo time to settle. After a
    // day, reclaim media that no saved note references anymore.
    const referenced = new Set();
    for (const item of items) {
      if (item.kind !== "note") continue;
      for (const match of String(item.text || "").matchAll(/note-image:([a-zA-Z0-9-]{8,100})/g)) {
        referenced.add(match[1]);
      }
    }
    const d = await open();
    const t = d.transaction(NOTE_IMAGES, "readwrite");
    const store = t.objectStore(NOTE_IMAGES);
    store.openCursor().onsuccess = (event) => {
      const cursor = event.target.result;
      if (!cursor) return;
      if (!referenced.has(cursor.value.id) && cursor.value.createdAt < cutoff) cursor.delete();
      cursor.continue();
    };
    await txDone(t);
    return removed;
  }

  async function clearUnpinned() {
    const items = await all();
    return removeMany(items.filter((it) => !it.pinned && !it.notebookId && it.kind !== "note").map((it) => it.id));
  }

  // ── Backups ──────────────────────────────────────────────────────────────
  async function blobToDataUrl(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return `data:${blob.type || "application/octet-stream"};base64,${btoa(binary)}`;
  }
  async function dataUrlToBlob(url) {
    const [head, data] = url.split(",");
    const mime = (/^data:([^;]+)/.exec(head) || [])[1] || "application/octet-stream";
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  // Everything worth keeping (notes, notebooks, kept copies, note images) as one JSON-ready object.
  async function exportBackup() {
    const d = await open();
    const read = (store) => new Promise((res, rej) => {
      const r = d.transaction(store, "readonly").objectStore(store).getAll();
      r.onsuccess = () => res(r.result || []);
      r.onerror = () => rej(r.error);
    });
    const [items, notebooks, images] = await Promise.all([read(STORE), read(NOTEBOOKS), read(NOTE_IMAGES)]);
    const kept = items.filter((it) => NotesBackupModel.worthKeeping(it));
    const used = new Set(kept.flatMap((it) => [...String(it.text || "").matchAll(/\(note-image:([\w-]+)\)/g)].map((m) => m[1])));
    return {
      app: "sidebar-notes", version: NotesBackupModel.VERSION, exportedAt: Date.now(),
      notebooks: notebooks.map(({ id, name, createdAt }) => ({ id, name, createdAt })),
      items: await Promise.all(kept.map(async (it) => ({
        id: it.id, kind: it.kind, notebookId: it.notebookId || null, pinned: Boolean(it.pinned),
        createdAt: it.createdAt, editedAt: it.editedAt, source: it.source || null,
        ...(it.kind === "image" ? { data: it.blob ? await blobToDataUrl(it.blob) : "" } : { text: it.text || "" }),
      }))),
      images: await Promise.all(images.filter((im) => used.has(im.id) && im.blob)
        .map(async (im) => ({ id: im.id, createdAt: im.createdAt, data: await blobToDataUrl(im.blob) }))),
    };
  }

  // Adds what a backup has and this browser doesn't. Anything already here (same id) is kept as is.
  async function importBackup(payload) {
    const checked = NotesBackupModel.validate(payload);
    if (!checked.ok) throw new Error(checked.error);
    const d = await open();
    const existing = await new Promise((res, rej) => {
      const t = d.transaction([STORE, NOTEBOOKS, NOTE_IMAGES], "readonly");
      const keys = (store) => new Promise((ok, no) => { const r = t.objectStore(store).getAllKeys(); r.onsuccess = () => ok(new Set(r.result)); r.onerror = () => no(r.error); });
      Promise.all([keys(STORE), keys(NOTEBOOKS), keys(NOTE_IMAGES)]).then(res, rej);
    });
    const [itemIds, bookIds, imageIds] = existing;
    const result = { notes: 0, copies: 0, notebooks: 0, images: 0, skipped: 0 };
    const images = [];
    for (const im of checked.images) {
      if (imageIds.has(im.id)) continue;
      const blob = await dataUrlToBlob(im.data);
      let width = 0, height = 0;
      try { const bmp = await createImageBitmap(blob); width = bmp.width; height = bmp.height; bmp.close?.(); } catch { continue; }
      images.push({ id: im.id, blob, mime: blob.type, size: blob.size, width, height, createdAt: im.createdAt });
    }
    const items = [];
    for (const it of checked.items) {
      if (itemIds.has(it.id)) { result.skipped++; continue; }
      const base = { id: it.id, kind: it.kind, source: it.source, pinned: it.pinned, createdAt: it.createdAt,
        notebookId: it.notebookId, ...(it.editedAt ? { editedAt: it.editedAt } : {}) };
      if (it.kind === "image") {
        const blob = await dataUrlToBlob(it.data);
        items.push({ ...base, blob, mime: blob.type, size: blob.size, sig: "r:" + it.id });
      } else {
        items.push({ ...base, text: it.text, sig: it.kind === "note" ? "n:" + newId() : textSignature(it.text) });
      }
      if (it.kind === "note") result.notes++; else result.copies++;
    }
    const books = checked.notebooks.filter((b) => !bookIds.has(b.id));
    const knownBooks = new Set([...bookIds, ...books.map((b) => b.id)]);
    const t = d.transaction([STORE, NOTEBOOKS, NOTE_IMAGES], "readwrite");
    for (const b of books) t.objectStore(NOTEBOOKS).put(b);
    for (const im of images) t.objectStore(NOTE_IMAGES).put(im);
    for (const it of items) t.objectStore(STORE).put({ ...it, notebookId: knownBooks.has(it.notebookId) ? it.notebookId : null });
    await txDone(t);
    result.notebooks = books.length;
    result.images = images.length;
    return result;
  }

  function notify() {
    try { chrome.runtime.sendMessage({ type: "clipChanged" }).catch(() => {}); } catch {}
  }

  g.ClipDB = { addText, addImage, addNoteImage, getNoteImage, removeNoteImage, addNote,
    restore, all, update, remove, removeMany, prune, clearUnpinned,
    allNotebooks, createNotebook, renameNotebook, deleteNotebook, restoreNotebook, moveItem, moveNote,
    markInternalCopy, clearInternalCopy, exportBackup, importBackup,
    notify, looksSecret, TTL_MS };
})(typeof self !== "undefined" ? self : this);
