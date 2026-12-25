// Books synced with the extension: a book sent as its text (no file), its pictures, which text is
// newer (textAt), the upload limit in the library list, and the extension's matching
// (BookSyncModel, copied by scripts/sync-shared.mjs) against what the server answers. Both servers
// (Node over a folder, the Worker over an in-memory R2). No OpenRouter calls.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createApp, APP_DIR } from "../server/app.mjs";
import { createWorker } from "../worker/index.mjs";
import { createFakeR2, createFakeAssets } from "./helpers/fake-r2.mjs";

const require = createRequire(import.meta.url);
const BookSyncModel = require("./shared/book-sync-model.js");
const ReaderSyncModel = require("./shared/reader-sync-model.js");
const BookModel = require("../app/shared/book-model.js");
const SyncModel = require("../app/js/sync-model.js");

const SECRET = "books_secret_0123456789abcdefghijklmnop";
const noFetch = async () => { throw new Error("no network in tests"); };
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");

async function nodeTarget(overrides = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "reader-books-"));
  const server = createServer(createApp({ secret: SECRET, dataDir, openrouterKey: "", fetchImpl: noFetch, log: () => {}, ...overrides }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/r/${SECRET}`;
  return { name: "node", limit: 200e6, api: (path, init = {}) => fetch(`${base}${path}`, { ...init, headers: { "X-Reader": "1", ...(init.headers || {}) } }), close: () => { server.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
function workerTarget() {
  const worker = createWorker({ fetchImpl: noFetch, log: () => {} });
  const env = { BOOKS: createFakeR2(), ASSETS: createFakeAssets(APP_DIR), READER_SECRET: SECRET, TZ: "Asia/Saigon" };
  const raw = (path, init = {}) => worker.fetch(new Request(`https://reader.test/r/${SECRET}${path}`, init), env, { waitUntil() {} });
  return { name: "worker", limit: 95e6, api: (path, init = {}) => raw(path, { ...init, headers: { "X-Reader": "1", "CF-Connecting-IP": "9.9.9.9", ...(init.headers || {}) } }), close() {} };
}
const targets = [["node", () => nodeTarget()], ["worker", async () => workerTarget()]];
const postJson = (t, path, body, method = "POST") => t.api(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// A book as the extension stores it (BookStore record), with a cover and a figure.
const record = {
  id: "lmv0abc12", kind: "epub", fileKey: "Napoleon.epub|54289652|1700000000000", title: "Napoleon", author: "Andrew Roberts", lang: "en",
  paragraphs: ["Napoleon", "Chapter One", "He was born in Ajaccio in 1769.", "Corsica had just become French."], levels: [[0, 1], [1, 2]],
  toc: [{ title: "Chapter One", index: 1, level: 1 }], skips: [], figures: [{ before: 2, src: "OEBPS/images/map.png", alt: "Corsica" }], links: [], notes: [], anchors: {}, noteTexts: {},
  cover: "OEBPS/images/cover.png", savedAt: 5,
};

for (const [name, make] of targets) {
  test(`${name}: a Markdown file (.md, .markdown) is read as Markdown, with the extension's paragraphs`, async () => {
    const t = await make();
    try {
      const md = "---\ntags: x\n---\n# Title\n\nSome **bold** words and a [link](https://example.com).\n\n## Part two\n\n- one\n- two\n\n```\ncode\n```\n\nEnd.\n";
      const mine = BookModel.markdownBook(md);
      for (const [i, file] of ["My notes.md", "Other.MARKDOWN"].entries()) {
        const r = await t.api(`/api/books?name=${encodeURIComponent(file)}`, { method: "POST", body: md + " ".repeat(i) });
        assert.equal(r.status, 201);
        const { book } = await r.json();
        assert.equal(book.kind, "txt");
        assert.equal(book.parsed, true);
        assert.equal(book.title, file.replace(/\.\w+$/, ""));
        const text = await (await t.api(`/api/books/${book.id}/text`)).json();
        assert.deepEqual([text.paragraphs, text.levels, text.toc.length], [mine.paragraphs, mine.levels, mine.toc.length]);
        // As the extension takes it onto its shelf, and would send it again: still a Markdown file.
        assert.equal(BookSyncModel.fileNameOf(BookSyncModel.recordFrom("l1", book, text), "txt"), file);
        assert.equal((await t.api(`/api/books/${book.id}/file`)).headers.get("content-type"), "text/plain; charset=utf-8");
      }
      assert.ok(!mine.paragraphs.some((p) => /[*#`]/.test(p)));
      // A book sent as its text only keeps its Markdown name too.
      const sent = await postJson(t, "/api/books/text", BookSyncModel.textBody({ paragraphs: ["Just text."], title: "T" }, { kind: "txt", fileName: "T.md" }));
      assert.equal((await sent.json()).book.kind, "txt");
    } finally { t.close(); }
  });

  test(`${name}: archived goes through sync both ways; the newest change wins`, async () => {
    const t = await make();
    try {
      const { book } = await (await t.api("/api/books?name=a.txt", { method: "POST", body: "Hello there, reader." })).json();
      const op = (value, updatedAt, device) => ({ book: book.id, field: "archived", value, updatedAt, device });
      const sync = async (ops) => (await (await postJson(t, "/api/sync", { ops })).json()).books[book.id];
      assert.equal((await sync([op(true, 100, "edge-1")])).archived.value, true);
      assert.equal((await sync([op(false, 90, "phone-1")])).archived.value, true);
      const s = await sync([op(false, 110, "phone-1")]);
      assert.equal(s.archived.value, false);
      assert.equal(ReaderSyncModel.pullArchived(s.archived, { archivedAt: 100 }, { value: true, updatedAt: 100 }).apply, "unarchive");
    } finally { t.close(); }
  });

  test(`${name}: a book sent as its text is one book (by its paragraphs), with its pictures; the list says the upload limit`, async () => {
    const t = await make();
    try {
      const body = BookSyncModel.textBody(record, { kind: "epub", fileName: BookSyncModel.fileNameOf(record, "epub") });
      const made = await postJson(t, "/api/books/text", body);
      assert.equal(made.status, 201);
      const { book } = await made.json();
      assert.equal(book.id, `b${createHash("sha256").update(JSON.stringify(record.paragraphs)).digest("hex").slice(0, 16)}`);
      assert.equal(book.parsed, true);
      assert.equal(book.count, record.paragraphs.length, "the same paragraphs on both sides");
      assert.equal(book.file, false);
      assert.equal(book.fileName, "Napoleon.epub");
      assert.ok(book.textAt > 0);
      const again = await (await postJson(t, "/api/books/text", body)).json();
      assert.equal(again.existing, true);
      assert.equal(again.book.id, book.id);
      const list = await (await t.api("/api/books")).json();
      assert.equal(list.books.length, 1);
      assert.equal(list.limits.uploadBytes, t.limit);
      // The extension's matching finds it (no second copy is sent).
      assert.deepEqual(BookSyncModel.match({ title: record.title, author: record.author, kind: "epub", count: record.paragraphs.length }, list.books), { id: book.id, how: "title" });
      // No file here: GET meta says so, and the pictures come from what was sent.
      assert.equal((await (await t.api(`/api/books/${book.id}`)).json()).book.hasFile, false);
      assert.equal((await t.api(`/api/books/${book.id}/file`)).status, 404);
      const path = encodeURIComponent("OEBPS/images/map.png");
      assert.equal((await t.api(`/api/books/${book.id}/image?path=${path}`)).status, 404);
      const put = await t.api(`/api/books/${book.id}/image?path=${path}`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: PNG });
      assert.equal(put.status, 201);
      const img = await t.api(`/api/books/${book.id}/image?path=${path}`);
      assert.equal(img.headers.get("content-type"), "image/png");
      assert.match(img.headers.get("content-security-policy") || "", /sandbox/);
      assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG);
      assert.equal((await t.api(`/api/books/${book.id}/image?path=notes.txt`, { method: "PUT", body: "x" })).status, 400, "not a picture's path");
      assert.equal((await t.api(`/api/books/${book.id}/image?path=${path}`, { method: "PUT", body: new Uint8Array(0) })).status, 400);
      const text = await (await t.api(`/api/books/${book.id}/text`)).json();
      assert.deepEqual(text.paragraphs, record.paragraphs);
      assert.equal(text.cover, record.cover);
      assert.equal((await postJson(t, "/api/books/text", { paragraphs: [] })).status, 400);
      assert.equal((await t.api(`/api/books/${book.id}`, { method: "DELETE" })).status, 200);
      assert.equal((await (await t.api("/api/books")).json()).books.length, 0);
      assert.equal((await t.api(`/api/books/${book.id}/image?path=${path}`)).status, 404, "its pictures went with it");
    } finally { t.close(); }
  });

  test(`${name}: an uploaded file is one book with the file; its text, newest first (textAt), replaced only by a newer one`, async () => {
    const t = await make();
    try {
      const bytes = Buffer.from("%PDF-1.4 a pretend pdf, enough bytes to be a file");
      const up = await t.api("/api/books?name=Report.pdf", { method: "POST", body: bytes, headers: { "Content-Length": String(bytes.length) } });
      const { book } = await up.json();
      assert.equal(book.id, BookSyncModel.idOfHash(createHash("sha256").update(bytes).digest("hex")), "the extension names it the same before sending");
      assert.equal(book.file, true);
      assert.equal(book.parsed, false);
      assert.equal(BookSyncModel.textDecision({ count: 3 }, book, undefined), "push");
      const first = await (await postJson(t, `/api/books/${book.id}/text`, { paragraphs: ["One.", "Two.", "Three."], textAt: 1000 }, "PUT")).json();
      assert.equal(first.book.textAt, 1000);
      assert.equal(first.book.count, 3);
      // OCR'd text from the extension, later: it replaces the old one.
      const ocr = await (await postJson(t, `/api/books/${book.id}/text`, { paragraphs: ["One.", "Two and a half.", "Three.", "Four."], textAt: 2000 }, "PUT")).json();
      assert.equal(ocr.book.count, 4);
      // An older text sent late doesn't win.
      const late = await (await postJson(t, `/api/books/${book.id}/text`, { paragraphs: ["Old."], textAt: 1500 }, "PUT")).json();
      assert.equal(late.book.older, true);
      assert.equal(late.book.count, 4);
      assert.equal((await (await t.api(`/api/books/${book.id}/text`)).json()).paragraphs.length, 4);
      const meta = (await (await t.api(`/api/books/${book.id}`)).json()).book;
      assert.equal(meta.hasFile, true);
      assert.equal(BookSyncModel.textDecision({ count: 3 }, meta, 1000), "pull", "the extension takes the newer text");
      // The iPad's own read of a book (no textAt) is "now".
      const iPadRead = await (await postJson(t, `/api/books/${book.id}/text`, { paragraphs: ["A.", "B."] }, "PUT")).json();
      assert.ok(iPadRead.book.textAt >= 2000 && iPadRead.book.count === 2);
    } finally { t.close(); }
  });

  test(`${name}: a book's highlights, place and bookmarks sync under its server id, as the extension sends them`, async () => {
    const t = await make();
    try {
      const { book } = await (await postJson(t, "/api/books/text", BookSyncModel.textBody(record, { kind: "epub" }))).json();
      const ReaderSyncModel = require("./shared/reader-sync-model.js");
      const mine = { id: "hx1", itemId: record.id, color: "blue", note: "", index: 2, start: 0, endIndex: 3, end: 7, text: "He was born in Ajaccio in 1769.\nCorsica", prefix: "Chapter One\n", suffix: " had just", heading: "Chapter One", createdAt: 10, updatedAt: 10 };
      const { ops } = ReaderSyncModel.highlightOps(record.id, [mine], [], {}, "edge-test");
      const wire = ops.map((o) => ({ ...o, book: book.id }));
      wire.push({ book: book.id, field: "progress", value: { index: 3, charIndex: 4 }, updatedAt: 11, device: "edge-test" });
      const data = await (await postJson(t, "/api/sync", { ops: wire })).json();
      const there = data.books[book.id];
      assert.equal(SyncModel.highlights(there).length, 1);
      assert.deepEqual(ReaderSyncModel.fromWire(record.id, there.highlights.hx1), { ...mine, prefix: mine.prefix, suffix: mine.suffix });
      assert.deepEqual(there.progress.value, { index: 3, charIndex: 4 });
      // Deleting the book takes its synced state with it.
      await t.api(`/api/books/${book.id}`, { method: "DELETE" });
      assert.equal((await (await postJson(t, "/api/sync", { ops: [] })).json()).books[book.id], undefined);
    } finally { t.close(); }
  });
}
