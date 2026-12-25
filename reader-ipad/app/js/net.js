// Talking to the server, and what this device keeps for when it can't.
// - Every path is relative ("api/books"), so the app works under its secret /r/<secret>/ prefix.
// - Synced state (place, bookmarks, speed, voices) lives in localStorage with an outbox of changes;
//   the outbox is sent whenever the server can be reached, and replaying it is always safe.
// - Books and saved web articles (text + pictures) are kept in IndexedDB through the extension's
//   BookStore (an article's record has kind "web", its pictures are keyed "img0", "img1"…).

// What the app calls this device: a phone (by the screen's short side), else an iPad.
const Device = (() => {
  const phone = Math.min(screen.width, screen.height) < 600;
  return { phone, here: phone ? "this phone" : "this iPad", system: phone ? "Your phone" : "iPadOS" };
})();

const Net = (() => {
  const STATE_KEY = "reader-state-v1", OUTBOX_KEY = "reader-outbox-v1", LIBRARY_KEY = "reader-library-v1", ARTICLES_KEY = "reader-articles-v1", DEVICE_KEY = "reader-device-v1";
  const load = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
  const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
  let device = load(DEVICE_KEY, "");
  if (!device) { device = `${Device.phone ? "phone" : /iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 ? "ipad" : "web"}-${Math.random().toString(36).slice(2, 8)}`; save(DEVICE_KEY, device); }
  let state = load(STATE_KEY, {});
  let outbox = load(OUTBOX_KEY, []);
  const listeners = new Set();
  let online = navigator.onLine;
  const emit = (what) => { for (const fn of listeners) try { fn(what); } catch {} };

  async function api(path, init = {}) {
    const res = await fetch(path, { ...init, headers: { "X-Reader": "1", ...(init.headers || {}) }, cache: "no-store" });
    setOnline(true);
    return res;
  }
  async function apiJson(path, init) {
    const res = await api(path, init);
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok && !(data && data.status)) throw Object.assign(new Error((data && (data.error || data.message)) || `The server answered ${res.status}.`), { status: res.status, data });
    return Object.assign(data || {}, { httpStatus: res.status });
  }
  function setOnline(on) { if (online !== on) { online = on; emit("online"); } }
  // A failed fetch (TypeError) means the server can't be reached: offline, as far as the app cares.
  const unreachable = (error) => error instanceof TypeError || (error && error.name === "TypeError");

  // ── Sync ──
  // Keep only the newest op per field, per bookmark and per highlight: the outbox never grows without bound.
  function compact(list) {
    const last = new Map();
    for (const op of list) last.set(`${op.book}|${op.field}|${op.field === "bookmark" || op.field === "highlight" ? op.value.id : ""}`, op);
    return [...last.values()];
  }
  function change(book, field, value) {
    const op = { book, field, value, updatedAt: Date.now(), device };
    if (!SyncModel.applyOp(state, op)) return;
    outbox = compact([...outbox, op]);
    save(STATE_KEY, state); save(OUTBOX_KEY, outbox);
    emit("state");
    flushSoon();
  }
  let flushTimer = null, flushing = null;
  function flushSoon(ms = 1200) { clearTimeout(flushTimer); flushTimer = setTimeout(flush, ms); }
  async function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      const sending = outbox.slice();
      try {
        const data = await apiJson("api/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ops: sending }) });
        // Ops added while this was in flight stay queued.
        outbox = outbox.filter((op) => !sending.includes(op));
        state = SyncModel.merge(state, data.books || {});
        save(STATE_KEY, state); save(OUTBOX_KEY, outbox);
        emit("synced");
        return true;
      } catch (error) {
        if (unreachable(error)) setOnline(false);
        return false;
      } finally { flushing = null; }
    })();
    return flushing;
  }
  addEventListener("online", () => flush());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) flush(); });
  setInterval(() => { if (!document.hidden) flush(); }, 30000);

  // ── Library: books, and saved web articles beside them ──
  async function books() {
    try {
      const data = await apiJson("api/books");
      save(LIBRARY_KEY, data.books);
      save(ARTICLES_KEY, data.articles || []);
      return { books: data.books, articles: data.articles || [], offline: false };
    } catch (error) {
      if (!unreachable(error)) throw error;
      setOnline(false);
      return { books: load(LIBRARY_KEY, []), articles: load(ARTICLES_KEY, []), offline: true };
    }
  }
  const cachedBooks = () => load(LIBRARY_KEY, []);
  const cachedArticles = () => load(ARTICLES_KEY, []);
  function forgetBook(id) { save(LIBRARY_KEY, cachedBooks().filter((b) => b.id !== id)); save(ARTICLES_KEY, cachedArticles().filter((a) => a.id !== id)); }

  // A book's record for the Reader, from this device or else from the server.
  async function local(id) { return BookStore.get(id).catch(() => null); }

  // Download a book onto this device: its text (read on the server already, or read here from the
  // original file and sent back), then its pictures.
  async function download(meta, progress = () => {}) {
    if (meta.kind === "web") return downloadArticle(meta, progress);
    let text = null;
    progress("Getting the text…");
    const res = await api(`api/books/${meta.id}/text`);
    if (res.ok) text = await res.json();
    else if (res.status === 404) {
      progress("Downloading the file…");
      const file = await api(`api/books/${meta.id}/file`);
      if (!file.ok) throw new Error("Couldn't download the book.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = await readFile(bytes, meta.kind, meta.fileName, (pct) => progress(`Opening the book… ${pct}%`));
      const sent = await sendText(meta.id, parsed);
      await keep(meta.id, { ...parsed, textAt: (sent.book && sent.book.textAt) || 0 }, parsed.images);
      return local(meta.id);
    } else throw new Error(`The server answered ${res.status}.`);
    const paths = [...new Set([text.cover, ...(text.figures || []).map((f) => f.src)].filter(Boolean))];
    const images = {};
    let n = 0;
    for (const path of paths) {
      progress(`Getting pictures… ${++n} of ${paths.length}`);
      try {
        const r = await api(`api/books/${meta.id}/image?path=${encodeURIComponent(path)}`);
        if (r.ok) images[path] = await r.blob();
      } catch {}
    }
    await keep(meta.id, { ...text, title: meta.title, author: meta.author, lang: meta.lang, kind: meta.kind, textAt: meta.textAt || 0 }, images);
    return local(meta.id);
  }
  // A book on this device whose text is the server's (not an older one: the extension sends a book's
  // text again when it changes, e.g. a PDF's text recognised by OCR; textAt says which text it is).
  async function bookFresh(meta) {
    const record = await local(meta.id);
    return !!record && (record.textAt || 0) >= (meta.textAt || 0);
  }

  // A saved article onto this device: its copy, then its pictures. `copySavedAt` says which copy it
  // is, so a newer one sent from the extension is fetched again (BookStore sets its own savedAt).
  async function downloadArticle(meta, progress) {
    progress("Getting the article…");
    const res = await api(`api/articles/${meta.id}`);
    if (!res.ok) throw new Error(res.status === 404 ? "This article was removed from the library." : `The server answered ${res.status}.`);
    const copy = await res.json();
    const images = {};
    const keys = (copy.figures || []).map((f) => f.src);
    let n = 0;
    for (const key of keys) {
      progress(`Getting pictures… ${++n} of ${keys.length}`);
      try {
        const r = await api(`api/articles/${meta.id}/images/${key}`);
        if (r.ok) images[key] = await r.blob();
      } catch {}
    }
    await BookStore.remove(meta.id).catch(() => {}); // a newer copy's pictures replace the old ones
    await keep(meta.id, { ...copy, kind: "web", author: copy.byline || "", toc: ArticleModel.contents(copy.paragraphs, copy.levels), skips: [], copySavedAt: copy.savedAt }, images);
    return local(meta.id);
  }
  // On this device, and the copy the server has (not an older one).
  async function articleFresh(meta) {
    const record = await local(meta.id);
    return !!record && (record.copySavedAt || 0) >= (meta.savedAt || 0);
  }
  async function removeArticle(id) { await apiJson(`api/articles/${id}`, { method: "DELETE" }); forgetBook(id); }

  // The extension's readers, then the same shaping its panel does (back matter, language).
  async function readFile(bytes, kind, name, progress) {
    const book = kind === "epub" ? await BookParse.readEpub(bytes, progress) : kind === "pdf" ? await BookParse.readPdf(bytes, progress) : /\.(md|markdown)$/i.test(name || "") ? BookModel.markdownBook(new TextDecoder().decode(bytes)) : BookModel.textBook(new TextDecoder().decode(bytes));
    if (!book.paragraphs.length) throw new Error(kind === "pdf" ? "This PDF has no text to read." : "No readable text was found in this file.");
    const { toc, skips } = BookModel.markBackMatter(book.toc || [], book.paragraphs.length);
    return { ...book, toc, skips, title: book.title || BookModel.titleFromFile(name), author: book.author || "",
      lang: ListenModel.detectLang(book.paragraphs.slice(0, 40).join(" "), book.lang), images: book.images || {} };
  }
  async function sendText(id, book) {
    const { images, ...text } = book;
    return apiJson(`api/books/${id}/text`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(text) });
  }
  async function keep(id, book, images) {
    const { images: _drop, ...record } = book;
    await BookStore.put({ ...record, id });
    if (images && Object.keys(images).length) await BookStore.putImages(id, images);
  }

  // Upload a file from this device: send it, read it here, send the text back, keep it here.
  async function upload(file, progress = () => {}) {
    const kind = /\.epub$/i.test(file.name) ? "epub" : /\.pdf$/i.test(file.name) ? "pdf" : /\.(txt|text|md|markdown)$/i.test(file.name) ? "txt" : "";
    if (!kind) throw new Error("Choose an .epub, .pdf, .txt or .md file.");
    progress(`Uploading ${file.name}…`);
    const data = await apiJson(`api/books?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file });
    const meta = data.book;
    // Already read (here before, by another device, or plain text read by the server): that text is the
    // book's, so every device counts the same paragraphs.
    if (meta.parsed) { if (!(await local(meta.id)) || !(await bookFresh(meta))) await download(meta, progress); }
    else {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let book;
      try { book = await readFile(bytes, kind, file.name, (pct) => progress(`Opening ${file.name}… ${pct}%`)); }
      catch (error) {
        // A file that can't be read isn't left in the library as a book that won't open.
        // (Unless another device has read it meanwhile: then it opens, with what that device sent.)
        if (!data.existing) await removeFromServer(meta.id, { unread: true }).catch(() => {});
        throw error;
      }
      const sent = await sendText(meta.id, book);
      await keep(meta.id, { ...book, textAt: (sent.book && sent.book.textAt) || 0 }, book.images);
    }
    return { meta, existing: data.existing };
  }

  async function removeFromServer(id, { unread = false } = {}) { await apiJson(`api/books/${id}${unread ? "?unread=1" : ""}`, { method: "DELETE" }); forgetBook(id); }

  return {
    api, apiJson, unreachable, change, flush, books, cachedBooks, cachedArticles, local, download, articleFresh, bookFresh, upload, removeFromServer, removeArticle, readFile,
    state: (book) => state[book] || SyncModel.empty(),
    get device() { return device; }, get online() { return online; }, get pending() { return outbox.length; },
    on: (fn) => listeners.add(fn),
  };
})();
