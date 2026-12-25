// The book library, in the store (lib/store.mjs: a folder on disk in Node, R2 on Workers):
//   books/<id>/meta.json     title, author, kind, sizes, whether the text has been read yet
//   books/<id>/original.ext  the file as uploaded
//   books/<id>/book.json     the text as the Reader needs it (paragraphs, contents, links, notes…)
//   books/<id>/images/<h>    pictures sent with a book that has no original here (see putImage)
//   state.json               synced places, bookmarks and settings (see app/js/sync-model.js)
// A book's id comes from its bytes, so the same file uploaded twice (from any device) is one book.
// A book sent as text only (the extension's books whose file it didn't keep, see createFromText) is
// named by its paragraphs instead, so sending it twice is still one book.
// No Node built-ins here: hashing and inflate come from `platform` (lib/platform-*.mjs).
import { BookModel, ListenModel, SyncModel } from "./shared.mjs";

const KINDS = { epub: "epub", pdf: "pdf", txt: "txt", text: "txt", md: "txt", markdown: "txt" };
const isMarkdown = (name) => /\.(md|markdown)$/i.test(String(name || ""));
export const kindOf = (name) => KINDS[String(name || "").split(".").pop().toLowerCase()] || "";
const validId = (id) => /^b[0-9a-f]{16}$/.test(String(id || ""));
const tooBig = (maxBytes) => Object.assign(new Error(`The file is over ${Math.max(1, Math.round(maxBytes / 1e6))} MB.`), { status: 413 });

export function createLibrary({ store, platform }) {
  const metaKey = (id) => `books/${id}/meta.json`;
  const textKey = (id) => `books/${id}/book.json`;
  const originalKey = (id, kind) => `books/${id}/original.${kind}`;

  const meta = async (id) => (validId(id) ? store.readJson(metaKey(id), null) : null);
  async function list() {
    const ids = (await store.keys("books/")).map((k) => /^books\/(b[0-9a-f]{16})\/meta\.json$/.exec(k)).filter(Boolean).map((m) => m[1]);
    return (await Promise.all(ids.map(meta))).filter(Boolean).sort((a, b) => b.addedAt - a.addedAt);
  }

  // Stream an upload into the store while hashing it; the hash names the book. `size` is the
  // Content-Length when the device sent one (R2 needs it to take a stream).
  async function upload(stream, name, maxBytes, size) {
    const kind = kindOf(name);
    if (!kind) throw Object.assign(new Error("Choose an .epub, .pdf, .txt or .md file."), { status: 400 });
    const tmp = `tmp/${platform.randomHex(8)}`;
    const hash = platform.sha256Stream();
    let total = 0;
    const counted = stream.pipeThrough(new TransformStream({
      async transform(chunk, out) {
        total += chunk.length;
        if (total > maxBytes) throw tooBig(maxBytes);
        await hash.update(chunk);
        out.enqueue(chunk);
      },
    }));
    try { await store.put(tmp, counted, { size }); }
    catch (error) { await store.remove(tmp).catch(() => {}); throw total > maxBytes ? tooBig(maxBytes) : error; }
    if (!total) { await store.remove(tmp); throw Object.assign(new Error("The file is empty."), { status: 400 }); }
    const id = `b${(await hash.digest()).slice(0, 16)}`;
    const known = await meta(id);
    if (known) { await store.remove(tmp); return { book: known, existing: true }; }
    await store.move(tmp, originalKey(id, kind));
    const record = { id, kind, fileName: String(name).slice(0, 200), size: total, title: BookModel.titleFromFile(name), author: "", parsed: false, addedAt: Date.now(), file: true };
    await store.writeJson(metaKey(id), record);
    // Plain text (and Markdown) needs no browser to read it, so it's ready at once. EPUB and PDF are read by the
    // first device that opens them (DOMParser / pdf.js), which sends the result back.
    if (kind === "txt") {
      const raw = new TextDecoder().decode(await store.bytes(originalKey(id, kind)));
      const book = isMarkdown(name) ? BookModel.markdownBook(raw) : BookModel.textBook(raw);
      const { toc, skips } = BookModel.markBackMatter(book.toc, book.paragraphs.length);
      try { await saveText(id, { ...book, toc, skips, title: record.title, lang: ListenModel.detectLang(book.paragraphs.slice(0, 40).join(" ")) }); }
      catch (error) { await remove(id, { unread: true }); throw error; } // nothing to read: not left in the library
    }
    return { book: await meta(id), existing: false };
  }

  // The text, as read on a device: checked for shape, then saved with its summary in meta.json.
  // textAt says which text it is (newest wins between devices: a PDF's text replaced by OCR is sent
  // again with a later textAt); without one it's now.
  const badText = (book) => !book || !Array.isArray(book.paragraphs) || !book.paragraphs.length || !book.paragraphs.every((p) => typeof p === "string");
  async function saveText(id, book) {
    const m = await meta(id);
    if (!m) throw Object.assign(new Error("No such book."), { status: 404 });
    if (badText(book)) throw Object.assign(new Error("The book's text is missing."), { status: 400 });
    // An older text than the one here (sent late, or replayed) doesn't replace it.
    if (Number.isFinite(book.textAt) && m.parsed && Number.isFinite(m.textAt) && book.textAt < m.textAt) return { ...m, older: true };
    const clean = {
      paragraphs: book.paragraphs, levels: arr(book.levels), toc: arr(book.toc), skips: arr(book.skips), figures: arr(book.figures), links: arr(book.links),
      notes: arr(book.notes), anchors: obj(book.anchors), noteTexts: obj(book.noteTexts), cover: typeof book.cover === "string" ? book.cover : "",
    };
    await store.writeJson(textKey(id), clean);
    textCache = { id: null };
    const chars = clean.paragraphs.reduce((n, p) => n + p.length, 0);
    const next = { ...m, title: str(book.title) || m.title, author: str(book.author) || m.author, lang: str(book.lang) || "en",
      parsed: true, chars, count: clean.paragraphs.length, cover: clean.cover, lengths: clean.paragraphs.map((p) => p.length), toc: clean.toc, skips: clean.skips,
      textAt: Number.isFinite(book.textAt) && book.textAt > 0 ? book.textAt : Date.now() };
    await store.writeJson(metaKey(id), next);
    return next;
  }
  // A book that arrives as its text, with no file (the extension read it and didn't keep the file).
  // Its id is the hash of its paragraphs: the same text sent again is the same book.
  async function createFromText(book) {
    if (badText(book)) throw Object.assign(new Error("The book's text is missing."), { status: 400 });
    const kind = KINDS[String(book.kind || "").toLowerCase()] || kindOf(book.fileName) || "txt";
    const id = `b${(await platform.sha256Hex(JSON.stringify(book.paragraphs))).slice(0, 16)}`;
    const known = await meta(id);
    if (known) return { book: known, existing: true };
    const fileName = str(book.fileName) || `${str(book.title) || "Untitled"}.${kind}`;
    await store.writeJson(metaKey(id), { id, kind, fileName, size: 0, title: str(book.title) || BookModel.titleFromFile(fileName), author: str(book.author), parsed: false, addedAt: Date.now(), file: false });
    return { book: await saveText(id, book), existing: false };
  }
  // Has the original file? (Books uploaded before `file` was recorded are looked up.)
  async function hasFile(m) { return m.file !== undefined ? !!m.file && !!(await store.head(originalKey(m.id, m.kind))) : !!(await store.head(originalKey(m.id, m.kind))); }

  // Pictures sent for a book with no original here (its text points at them by their path in the
  // EPUB). Stored by a hash of the path; the type comes from the path, as for pictures in a zip.
  const imageKey = async (id, path) => `books/${id}/images/${(await platform.sha256Hex(String(path))).slice(0, 24)}`;
  async function putImage(id, path, bytes) {
    const type = BookModel.mimeOf(path);
    if (!type || !path || String(path).length > 500) throw Object.assign(new Error("That isn't a picture's path in the book."), { status: 400 });
    await store.put(await imageKey(id, path), bytes);
    return { ok: true, path, type };
  }

  const arr = (v) => (Array.isArray(v) ? v : []);
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  const str = (v) => (typeof v === "string" ? v.slice(0, 300) : "");

  // The text, parsed once per version (a long book's JSON is a few MB; chapter audio reads it often).
  let textCache = { id: null };
  async function text(id) {
    if (!validId(id)) return null;
    const h = await store.head(textKey(id));
    if (!h) return null;
    if (textCache.id === id && textCache.etag === h.etag) return textCache.data;
    const data = await store.readJson(textKey(id), null);
    textCache = data ? { id, etag: h.etag, data } : { id: null };
    return data;
  }
  const originalKeyOf = (m) => (m ? originalKey(m.id, m.kind) : null);

  // A picture inside an EPUB, read straight out of the stored zip with range reads: the zip's
  // directory once (kept for one book), then just that entry's bytes. A 55 MB book is never
  // loaded whole, which matters on Workers (128 MB of memory).
  let zipCache = { id: null };
  async function zipIndex(m) {
    const key = originalKeyOf(m);
    const h = await store.head(key);
    if (!h) return null;
    if (zipCache.id === m.id && zipCache.etag === h.etag) return zipCache;
    const tailLength = Math.min(h.size, 65557);
    const tail = await store.range(key, h.size - tailLength, tailLength);
    const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    let end = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    if (end < 0) return null;
    const dirSize = view.getUint32(end + 12, true), dirOffset = view.getUint32(end + 16, true);
    if (dirOffset === 0xffffffff || dirOffset + dirSize > h.size) return null;
    // The directory followed by its end record, pointed at offset 0, is a zip BookModel can index;
    // each entry keeps its real offset in the stored file.
    const dir = await store.range(key, dirOffset, dirSize);
    const record = tail.slice(end, end + 22);
    new DataView(record.buffer).setUint32(16, 0, true);
    const joined = new Uint8Array(dir.length + record.length);
    joined.set(dir); joined.set(record, dir.length);
    zipCache = { id: m.id, etag: h.etag, key, entries: BookModel.zipEntries(joined) };
    return zipCache;
  }
  async function image(id, path) {
    const m = await meta(id);
    const type = m && BookModel.mimeOf(path);
    if (!type) return null;
    const sent = await store.bytes(await imageKey(id, path));
    if (sent) return { type, data: sent };
    if (m.kind !== "epub") return null;
    const zip = await zipIndex(m);
    const entry = zip && BookModel.findEntry(zip.entries, path);
    if (!entry) return null;
    const local = await store.range(zip.key, entry.offset, 30);
    if (!local || local.length < 30) return null;
    const v = new DataView(local.buffer, local.byteOffset, 30);
    const headerSize = 30 + v.getUint16(26, true) + v.getUint16(28, true);
    const bytes = await store.range(zip.key, entry.offset, headerSize + entry.csize);
    const data = await BookModel.zipRead(bytes, { ...entry, offset: 0 }, platform.inflateRaw);
    return { type, data: new Uint8Array(data) };
  }

  async function remove(id, { unread = false } = {}) {
    const m = await meta(id);
    if (!m || (unread && m.parsed)) return false;
    await store.removePrefix(`books/${id}/`);
    await store.removePrefix(`audio/${id}/`);
    if (zipCache.id === id) zipCache = { id: null };
    if (textCache.id === id) textCache = { id: null };
    await store.update("state.json", (state) => { if (!(id in state)) return false; delete state[id]; }, {});
    return true;
  }

  // Sync: apply the device's queued changes, then answer with every book's merged state. The
  // write only lands if nobody else synced in between (store.update), so the Mac and the iPad
  // syncing at the same moment can't lose each other's changes.
  async function sync(ops) {
    const list = Array.isArray(ops) ? ops.slice(0, 5000) : [];
    if (!list.length) return store.readJson("state.json", {});
    return store.update("state.json", (state) => {
      let changed = false;
      for (const op of list) if (SyncModel.applyOp(state, op)) changed = true;
      return changed ? undefined : false;
    }, {});
  }

  return { list, meta, upload, saveText, createFromText, hasFile, putImage, text, textKey, originalKey: originalKeyOf, image, remove, sync };
}
