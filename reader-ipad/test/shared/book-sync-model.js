// Copied from edge-sidebar/book-sync-model.js by scripts/sync-shared.mjs. Don't edit here.
// iPad sync for books (EPUB, PDF, text), the pure part. reader-sync.js (worker) does the requests and
// the storage; this file decides which server book is which shelf book, what to send and what to take.
// Shared by the worker, the side panel (the shelf's "On iPad" line) and tests. `var`: see listen-model.js.
//
// Identity: a book here has a queue id (l…); on the server it is "b" + the first 16 hex characters of
// the SHA-256 of its original file (what POST api/books names it), or, for a book whose file isn't
// kept here (EPUBs opened before files were kept), of its paragraphs as JSON (POST api/books/text).
// The worker keeps the mapping: reader_sync_v1.books = { localId: { sid, textAt, status, … } }.
// Matching a shelf book to a server book, in order: the file's hash; the same title, author and number
// of paragraphs; the same title, author and kind when exactly one server book has them (its text then
// decides by textAt, below). Only then is anything uploaded, so a book already there isn't sent twice.
//
// Paragraphs must be the same on both sides (highlights and places are paragraph offsets): the iPad
// reads a book with the extension's own reader (reader-ipad scripts/sync-shared.mjs copies it), and a
// book sent from here is sent with its text, read here. When the two texts differ anyway (a PDF's text
// replaced by OCR here, an older reader's text on one side), the newer text (textAt) wins and replaces
// the other; on a tie the server's stays (other devices already have it). Highlights are then found
// again in the new text by their quote and context (HighlightModel.anchor) and sent with the new offsets.
var BookSyncModel = (() => {
  const ID = /^b[0-9a-f]{16}$/;
  const KINDS = ["epub", "pdf", "txt"];
  // The text fields the server keeps (library.saveText), as the Reader on the iPad needs them.
  const TEXT_FIELDS = ["paragraphs", "levels", "toc", "skips", "figures", "links", "notes", "anchors", "noteTexts", "cover", "title", "author", "lang"];

  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  // The server's id for a file whose SHA-256 is `hash` (hex).
  const idOfHash = (hash) => (typeof hash === "string" && /^[0-9a-f]{16,}$/.test(hash) ? `b${hash.slice(0, 16)}` : "");
  const validId = (id) => ID.test(String(id || ""));
  const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  // A file name the server accepts for this book (it tells the kind by the extension). From the
  // queue item's fileKey ("name|size|lastModified") when there is one, else the title.
  function fileNameOf(item, kind) {
    const k = KINDS.includes(kind) ? kind : "epub";
    const key = String((item && item.fileKey) || "");
    const parts = key.split("|");
    let name = key.startsWith("ipad:") ? parts.slice(1).join("|") : parts.length >= 3 ? parts.slice(0, -2).join("|") : ""; // "ipad:<id>|Notes.md": see recordFrom
    if (!name) name = `${String((item && item.title) || "Untitled").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 150) || "Untitled"}.${k}`;
    if (!new RegExp(`\\.${k === "txt" ? "(txt|text|md|markdown)" : k}$`, "i").test(name)) name += `.${k}`;
    return name.slice(0, 200);
  }

  // A book's stored record (BookStore) → the text the server keeps (PUT api/books/<id>/text, or POST
  // api/books/text with kind and fileName). Null when it has no text (a scanned PDF before OCR).
  function textBody(record, { textAt, kind, fileName } = {}) {
    if (!record || !Array.isArray(record.paragraphs) || !record.paragraphs.length || !record.paragraphs.every((p) => typeof p === "string")) return null;
    const out = {};
    for (const k of TEXT_FIELDS) if (record[k] !== undefined) out[k] = record[k];
    if (Number.isFinite(textAt) && textAt > 0) out.textAt = textAt;
    if (kind) out.kind = kind;
    if (fileName) out.fileName = fileName;
    return out;
  }
  // The server's text (GET api/books/<id>/text) and meta → a record for BookStore.
  // A Markdown book keeps its file's name in fileKey: sent again, it must be read as Markdown there too.
  function recordFrom(localId, meta, text, fileKey) {
    const t = text || {};
    const md = /\.(md|markdown)$/i.test(String(meta.fileName || "")) ? `|${meta.fileName}` : "";
    return {
      id: localId, kind: KINDS.includes(meta.kind) ? meta.kind : "epub", fileKey: fileKey || `ipad:${meta.id}${md}`,
      title: meta.title || t.title || "Untitled", author: meta.author || t.author || "", lang: meta.lang || t.lang || "en",
      paragraphs: Array.isArray(t.paragraphs) ? t.paragraphs : [], levels: arr(t.levels), toc: arr(t.toc), skips: arr(t.skips), figures: arr(t.figures),
      links: arr(t.links), notes: arr(t.notes), anchors: obj(t.anchors), noteTexts: obj(t.noteTexts), cover: typeof t.cover === "string" ? t.cover : "",
      textAt: Number(meta.textAt) || 0,
    };
  }
  const arr = (v) => (Array.isArray(v) ? v : []);
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  // A record → the book Listen adds to the queue (listenAddBook's shape: no text, its lengths).
  function queueBook(record) {
    const { paragraphs, levels, figures, links, notes, anchors, noteTexts, textAt, ...meta } = record;
    return { ...meta, lengths: (paragraphs || []).map((p) => p.length) };
  }
  // The pictures a text points at (its cover and figures), each once.
  const imagePaths = (text) => [...new Set([text && text.cover, ...arr(text && text.figures).map((f) => f && f.src)].filter((p) => typeof p === "string" && p))];

  // ── Matching ──
  // local: { hash?, title, author, kind, count }; books: the server's list (api/books); taken: ids
  // already mapped to another shelf book. → { id, how: "hash" | "title" | "loose" } or null.
  function match(local, books, taken = new Set()) {
    const list = (books || []).filter((b) => b && validId(b.id) && !taken.has(b.id));
    const byHash = local.hash && list.find((b) => b.id === idOfHash(local.hash));
    if (byHash) return { id: byHash.id, how: "hash" };
    const t = norm(local.title), a = norm(local.author);
    if (!t) return null;
    const same = list.filter((b) => norm(b.title) === t && norm(b.author) === a);
    const exact = same.find((b) => b.parsed && b.count === local.count);
    if (exact) return { id: exact.id, how: "title" };
    const kindToo = same.filter((b) => b.kind === local.kind && b.parsed);
    return kindToo.length === 1 && local.count > 0 ? { id: kindToo[0].id, how: "loose" } : null;
  }
  // Server books to bring onto the shelf: read (parsed), not mapped, and not the same book as one
  // here or in Recently removed (by title, author and paragraph count: a fresh link mustn't add a
  // second copy of a book the shelf already has).
  function pullList(books, taken, locals) {
    const here = new Set((locals || []).map((l) => `${norm(l.title)}|${norm(l.author)}|${l.count}`));
    return (books || []).filter((b) => b && validId(b.id) && b.parsed && b.count > 0 && !taken.has(b.id) && !here.has(`${norm(b.title)}|${norm(b.author)}|${b.count}`));
  }

  // ── Whose text ──
  // local: { count, textAt, dirty } (dirty: when the text here was replaced, not sent yet);
  // remote: the server's meta { parsed, count, textAt }; known: the textAt both sides last agreed on
  // (undefined the first time). → "push" (send this text), "pull" (take the server's), "same".
  function textDecision(local, remote, known) {
    if (!remote) return "same";
    const theirs = Number(remote.textAt) || 0;
    if (!remote.parsed) return local.count > 0 ? "push" : "same";
    if (local.dirty && local.count > 0 && local.dirty > theirs) return "push";
    if (known === undefined) {
      if (remote.count === local.count) return "same";
      return local.count > 0 && (Number(local.textAt) || 0) > theirs ? "push" : "pull";
    }
    return theirs > known ? "pull" : "same";
  }

  // Highlights found again in a new text: each one whose place moved (or that can't be found: kept as
  // it is) → the records to store, with updatedAt moved on so the new offsets are sent.
  // anchor: HighlightModel.anchor.
  function reanchor(paragraphs, highlights, anchor, now = Date.now()) {
    const out = [];
    for (const h of highlights || []) {
      const at = anchor(paragraphs, h);
      if (!at) continue;
      const end = Number.isInteger(h.endIndex) ? h.endIndex : h.index;
      if (at.index === h.index && at.start === h.start && at.endIndex === end && at.end === h.end) continue;
      out.push({ ...h, index: at.index, start: at.start, endIndex: at.endIndex, end: at.end, updatedAt: Math.max(now, (Number(h.updatedAt) || 0) + 1) });
    }
    return out;
  }
  // ── A place or bookmark in a text that was replaced ──
  // Found by its words, or not at all. Its paragraph, unchanged (one that comes more than once: the one
  // with the same neighbours); else the words just after it (or, at a paragraph's end, before it), when
  // they come only once. → { index, charIndex } or null.
  function findPlace(before, after, at) {
    const i = Number(at && at.index) || 0, c = Math.max(0, Number(at && at.charIndex) || 0);
    const p = (before || [])[i];
    if (typeof p !== "string" || !p.trim()) return null;
    const same = [];
    after.forEach((q, j) => { if (q === p) same.push(j); });
    const only = same.length > 1 ? same.filter((j) => after[j - 1] === before[i - 1] && after[j + 1] === before[i + 1]) : same;
    if (same.length) return only.length === 1 ? { index: only[0], charIndex: Math.min(c, p.length) } : null;
    const ends = p.slice(c).trim().length < 24;
    for (const n of [80, 40, 24]) {
      const words = ends ? p.slice(Math.max(0, c - n), c) : p.slice(c, c + n);
      if (words.trim().length < 20) return null;
      const hit = once(after, words);
      if (hit === "many") return null;
      if (hit) return { index: hit.index, charIndex: hit.at + (ends ? words.length : 0) };
    }
    return null;
  }
  // Where these words come in the paragraphs: { index, at } when only once, "many", or null.
  function once(paragraphs, words) {
    let found = null;
    for (let j = 0; j < paragraphs.length; j++) {
      const at = paragraphs[j].indexOf(words);
      if (at < 0) continue;
      if (found || paragraphs[j].indexOf(words, at + 1) >= 0) return "many";
      found = { index: j, at };
    }
    return found;
  }
  // The place in the new text: found, else the start of the nearest paragraph before it that's still
  // there (at most 200 back: each is looked for in the whole text), else kept inside the book.
  function movePlace(before, after, at) {
    const found = findPlace(before, after, at);
    if (found) return found;
    const from = Math.min(Number(at.index) || 0, (before || []).length);
    for (let i = from - 1; i >= 0 && i >= from - 200; i--) {
      const near = findPlace(before, after, { index: i, charIndex: 0 });
      if (near) return { index: near.index, charIndex: 0 };
    }
    return clampPlace(at, after.map((p) => p.length));
  }
  // A bookmark in the new text, or null to leave it as it is (already right there, or not found). Its own
  // words (the snippet) say whether it was made in the old text, so one the iPad made in the new text
  // isn't moved again.
  function moveMark(before, after, mark) {
    const words = String((mark && mark.snippet) || "").replace(/…$/, "").trim();
    const has = (p) => typeof p === "string" && (!words || p.includes(words));
    const moved = has((before || [])[mark.index]) ? findPlace(before, after, mark) : null;
    if (moved) return moved.index === mark.index && moved.charIndex === (Number(mark.charIndex) || 0) ? null : moved;
    if (!words || has(after[mark.index])) return null;
    const hit = words.length >= 20 ? once(after, words) : null;
    return hit && hit !== "many" ? { index: hit.index, charIndex: hit.at } : null;
  }
  // A place kept inside a book whose text changed length.
  function clampPlace(item, lengths) {
    const n = (lengths || []).length;
    if (!n) return { index: 0, charIndex: 0 };
    const index = Math.max(0, Math.min(Number(item.index) || 0, n - 1));
    return { index, charIndex: Math.max(0, Math.min(Number(item.charIndex) || 0, lengths[index] || 0)) };
  }

  // Can this file go up? limit: the server's (api/books limits.uploadBytes; Node 200 MB, Worker 95 MB).
  const fits = (size, limit) => Number.isFinite(size) && size > 0 && (!Number.isFinite(limit) || limit <= 0 || size <= limit);

  // ── The shelf's line under each book ──
  // status: "on" | "syncing" | "too big" | "no text" | "removed" | "failed" | "" (not sent).
  const BADGES = { on: "On iPad ✓", syncing: "Syncing to iPad…", "too big": "Too big for the iPad", "no text": "No text for the iPad yet", removed: "Not on the iPad", failed: "Not sent to the iPad" };
  const badge = (status) => BADGES[status] || "";
  // How many books are on the iPad, for the iPad sync section: "3 books on the iPad · 1 too big".
  function booksLine(statuses) {
    const list = Object.values(statuses || {});
    const on = list.filter((s) => s === "on").length, big = list.filter((s) => s === "too big").length, going = list.filter((s) => s === "syncing").length;
    if (!on && !big && !going) return "";
    return [`${on} ${on === 1 ? "book" : "books"} on the iPad`, going ? `${going} syncing` : "", big ? `${big} too big` : ""].filter(Boolean).join(" · ");
  }

  return { ID, KINDS, TEXT_FIELDS, hex, idOfHash, validId, norm, fileNameOf, textBody, recordFrom, queueBook, imagePaths, match, pullList, textDecision, reanchor, findPlace, movePlace, moveMark, clampPlace, fits, BADGES, badge, booksLine };
})();
if (typeof module !== "undefined") module.exports = BookSyncModel;
