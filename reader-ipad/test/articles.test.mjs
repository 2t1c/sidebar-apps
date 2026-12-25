// Saved web articles and highlights: the API on both servers (Node over a folder, the Worker over an
// in-memory R2), the pure ArticleModel / HighlightModel, and highlight sync, incl. two isolates
// writing at once. No OpenRouter calls at all (cloud audio is off here).
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { createApp, APP_DIR } from "../server/app.mjs";
import { createWorker } from "../worker/index.mjs";
import { createFakeR2, createFakeAssets } from "./helpers/fake-r2.mjs";

const require = createRequire(import.meta.url);
const ArticleModel = require("../app/js/article-model.js");
const HighlightModel = require("../app/js/highlight-model.js");
const SyncModel = require("../app/js/sync-model.js");
// The extension's mapping of its highlights to the server's (copied by scripts/sync-shared.mjs).
const ReaderSyncModel = require("./shared/reader-sync-model.js");

const SECRET = "articles_secret_0123456789abcdefghijk";
const noFetch = async () => { throw new Error("no network in tests"); };

// Tiny real pictures (their first bytes are what the server checks).
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');

const ID = "lmf3k2a9xq1";
const copyOf = (over = {}) => ({
  id: ID, source: "web", rich: true, url: "https://example.com/post", title: "How Bees Decide", site: "example.com", lang: "en", byline: "Dana Reyes", published: "2026-10-17",
  paragraphs: ["How Bees Decide", "Scouts dance to vote for a new home.", "The Quorum", "When enough scouts agree, the swarm moves. Read the paper for more."],
  levels: [[0, 1], [2, 2]], links: [[3, 40, 49, "https://example.com/paper"], [3, 0, 4, "javascript:alert(1)"]], figures: [{ before: 1, src: "img0", alt: "A bee" }, { before: 3, src: "img1", alt: "" }], savedAt: 1000,
  ...over,
});

// Both servers, behind one api(path, init) that adds the secret path and X-Reader.
async function nodeTarget(overrides = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "reader-articles-"));
  const server = createServer(createApp({ secret: SECRET, dataDir, openrouterKey: "", fetchImpl: noFetch, log: () => {}, ...overrides }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/r/${SECRET}`;
  const raw = (path, init = {}) => fetch(`${base}${path}`, init);
  const wrong = (path) => fetch(`${base.slice(0, -1)}x${path}`, { headers: { "X-Reader": "1" } });
  return { name: "node", dataDir, raw, wrong, api: (path, init = {}) => raw(path, { ...init, headers: { "X-Reader": "1", ...(init.headers || {}) } }), close: () => { server.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
function workerTarget(bucket = createFakeR2(), env = {}) {
  const worker = createWorker({ fetchImpl: noFetch, log: () => {} });
  const e = { BOOKS: bucket, ASSETS: createFakeAssets(APP_DIR), READER_SECRET: SECRET, TZ: "Asia/Saigon", ...env };
  const ctx = { waitUntil() {} };
  const raw = (path, init = {}) => worker.fetch(new Request(`https://reader.test/r/${SECRET}${path}`, init), e, ctx);
  const wrong = (path) => worker.fetch(new Request(`https://reader.test/r/${SECRET.slice(0, -1)}x${path}`, { headers: { "X-Reader": "1" } }), e, ctx);
  return { name: "worker", bucket, raw, wrong, api: (path, init = {}) => raw(path, { ...init, headers: { "X-Reader": "1", "CF-Connecting-IP": "9.9.9.9", ...(init.headers || {}) } }), close() {} };
}
const targets = [["node", () => nodeTarget()], ["worker", async () => workerTarget()]];
const putCopy = (t, copy, id = ID) => t.api(`/api/articles/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(copy) });
const putImage = (t, key, bytes, type = "image/png", id = ID) => t.api(`/api/articles/${id}/images/${key}`, { method: "PUT", headers: { "Content-Type": type }, body: bytes });
const sync = (t, ops) => t.api("/api/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ops }) }).then((r) => r.json());

for (const [name, make] of targets) {
  test(`${name}: article API needs the secret path and X-Reader on every change`, async () => {
    const t = await make();
    try {
      assert.equal((await t.raw(`/api/articles/${ID}`, { method: "PUT", body: JSON.stringify(copyOf()) })).status, 403, "no X-Reader");
      assert.equal((await t.raw(`/api/articles/${ID}/images/img0`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: PNG })).status, 403);
      assert.equal((await t.raw(`/api/articles/${ID}`, { method: "DELETE" })).status, 403);
      assert.equal((await t.wrong("/api/articles")).status, 404, "a wrong secret is a plain 404");
      assert.equal((await t.api(`/api/articles/b0123456789abcdef`, { method: "PUT", body: "{}" })).status, 400, "a book id is never an article id");
    } finally { t.close(); }
  });

  test(`${name}: upload a copy, list it beside books (kind web), get it back, cleaned`, async () => {
    const t = await make();
    try {
      const res = await putCopy(t, copyOf());
      assert.equal(res.status, 201);
      const { article, status } = await res.json();
      assert.equal(status, "created");
      assert.equal(article.kind, "web");
      assert.deepEqual(article.images, ["img0", "img1"]);
      assert.equal(article.toc.length, 2);
      assert.deepEqual(article.lengths, copyOf().paragraphs.map((p) => p.length));
      const lib = await (await t.api("/api/books")).json();
      assert.deepEqual(lib.books, []);
      assert.equal(lib.articles.length, 1);
      assert.equal(lib.articles[0].title, "How Bees Decide");
      assert.equal((await (await t.api("/api/articles")).json()).articles[0].id, ID);
      assert.equal((await (await t.api(`/api/articles/${ID}/meta`)).json()).article.site, "example.com");
      const got = await (await t.api(`/api/articles/${ID}`)).json();
      assert.deepEqual(got.paragraphs, copyOf().paragraphs);
      assert.deepEqual(got.links, [[3, 40, 49, "https://example.com/paper"]], "a javascript: link is dropped");
      assert.equal(got.figures.length, 2);
      assert.equal((await t.api(`/api/articles/lnothere1`)).status, 404);
    } finally { t.close(); }
  });

  test(`${name}: copies are validated and size-capped`, async () => {
    const t = await make();
    try {
      for (const bad of [{ ...copyOf(), paragraphs: [] }, { ...copyOf(), paragraphs: [1, 2] }, { ...copyOf(), id: "lsomeoneelse" }, { ...copyOf(), savedAt: "yesterday" }, []]) {
        const r = await putCopy(t, bad);
        assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 60));
        assert.ok((await r.json()).error);
      }
      assert.equal((await t.api(`/api/articles/${ID}`, { method: "PUT", body: "{not json" })).status, 400);
      const huge = copyOf({ paragraphs: Array.from({ length: 50 }, () => "x".repeat(99000)) });
      assert.equal((await putCopy(t, huge)).status, 413, "over the 4 MB body cap");
      assert.equal((await t.api("/api/articles")).status, 200);
      assert.equal((await (await t.api("/api/articles")).json()).articles.length, 0, "nothing stored");
    } finally { t.close(); }
  });

  test(`${name}: idempotent by id; a newer copy replaces it (and drops old pictures), an older one doesn't`, async () => {
    const t = await make();
    try {
      await putCopy(t, copyOf());
      assert.equal((await putImage(t, "img0", PNG)).status, 201);
      const again = await putCopy(t, copyOf());
      assert.equal(again.status, 200);
      assert.equal((await again.json()).status, "replaced");
      assert.equal((await t.api(`/api/articles/${ID}/images/img0`)).status, 200, "the same copy again keeps its pictures");
      assert.equal((await (await t.api("/api/articles")).json()).articles.length, 1, "still one article");
      const older = await (await putCopy(t, copyOf({ savedAt: 500, title: "Old" }))).json();
      assert.equal(older.status, "older");
      assert.equal(older.article.title, "How Bees Decide");
      const newer = await (await putCopy(t, copyOf({ savedAt: 2000, title: "How Bees Decide (updated)" }))).json();
      assert.equal(newer.status, "replaced");
      assert.equal((await (await t.api(`/api/articles/${ID}`)).json()).title, "How Bees Decide (updated)");
      assert.equal((await t.api(`/api/articles/${ID}/images/img0`)).status, 404, "a newer copy drops the old pictures");
    } finally { t.close(); }
  });

  test(`${name}: pictures: image types only, sniffed, capped, only the copy's figures, served safely`, async () => {
    const t = await make();
    try {
      assert.equal((await putImage(t, "img0", PNG)).status, 404, "no article yet");
      await putCopy(t, copyOf());
      const ok = await putImage(t, "img0", PNG);
      assert.equal(ok.status, 201);
      assert.deepEqual(await ok.json(), { key: "img0", type: "image/png", size: PNG.length });
      // Declared JPEG, really a PNG: stored as what it is.
      assert.equal((await (await putImage(t, "img1", PNG, "image/jpeg")).json()).type, "image/png");
      assert.equal((await putImage(t, "img1", Buffer.from("<html><script>x</script></html>"), "image/png")).status, 415, "not a picture");
      assert.equal((await putImage(t, "img1", PNG, "text/html")).status, 415, "not declared as an image");
      assert.equal((await putImage(t, "img7", PNG)).status, 404, "no such figure");
      assert.equal((await putImage(t, "../meta", PNG)).status, 404);
      assert.equal((await putImage(t, "img1", Buffer.alloc(0))).status, 400);
      assert.equal((await putImage(t, "img1", Buffer.alloc(8e6 + 10, 0xff))).status, 413, "over 8 MB");
      const got = await t.api(`/api/articles/${ID}/images/img0`);
      assert.equal(got.status, 200);
      assert.equal(got.headers.get("content-type"), "image/png");
      assert.match(got.headers.get("content-security-policy"), /sandbox/);
      assert.deepEqual(Buffer.from(await got.arrayBuffer()), PNG);
      // Replacing a picture with another type leaves one stored file.
      assert.equal((await putImage(t, "img0", JPEG, "image/jpeg")).status, 201);
      const j = await t.api(`/api/articles/${ID}/images/img0`);
      assert.equal(j.headers.get("content-type"), "image/jpeg");
      assert.equal((await putImage(t, "img1", SVG, "image/svg+xml")).status, 201);
      assert.equal((await t.api(`/api/articles/${ID}/images/img1`)).headers.get("content-type"), "image/svg+xml");
      assert.equal((await t.api(`/api/articles/${ID}/images/img5`)).status, 404);
    } finally { t.close(); }
  });

  test(`${name}: delete removes the copy, its pictures and its synced state`, async () => {
    const t = await make();
    try {
      await putCopy(t, copyOf());
      await putImage(t, "img0", PNG);
      await sync(t, [{ book: ID, field: "progress", value: { index: 2, charIndex: 0 }, updatedAt: 5, device: "ipad" }]);
      assert.equal((await t.api(`/api/articles/${ID}`, { method: "DELETE" })).status, 200);
      assert.equal((await t.api(`/api/articles/${ID}`)).status, 404);
      assert.equal((await t.api(`/api/articles/${ID}/images/img0`)).status, 404);
      assert.equal((await (await t.api("/api/articles")).json()).articles.length, 0);
      assert.equal((await sync(t, [])).books[ID], undefined);
      assert.equal((await t.api(`/api/articles/${ID}`, { method: "DELETE" })).status, 404);
      if (t.dataDir) assert.deepEqual(readdirSync(t.dataDir).includes("articles") ? readdirSync(join(t.dataDir, "articles")) : [], [], "no empty folders left");
    } finally { t.close(); }
  });

  test(`${name}: highlights sync per item, last write wins per id, deletes are tombstones`, async () => {
    const t = await make();
    try {
      const h = { id: "h1", item: ID, index: 1, start: 0, end: 6, quote: "Scouts", color: "yellow", note: "", createdAt: 10, updatedAt: 10 };
      await sync(t, [{ book: ID, field: "highlight", value: h, updatedAt: 10, device: "ipad" }]);
      await sync(t, [{ book: ID, field: "highlight", value: { ...h, color: "green", note: "voting", updatedAt: 20 }, updatedAt: 20, device: "mac" }]);
      let books = (await sync(t, [{ book: ID, field: "highlight", value: { ...h, color: "pink", updatedAt: 15 }, updatedAt: 15, device: "ipad" }])).books;
      assert.equal(books[ID].highlights.h1.color, "green", "an older edit doesn't win");
      assert.equal(books[ID].highlights.h1.note, "voting");
      assert.equal(books[ID].highlights.h1.item, ID);
      books = (await sync(t, [{ book: ID, field: "highlight", value: { id: "h1", deleted: true }, updatedAt: 30, device: "ipad" }])).books;
      assert.equal(books[ID].highlights.h1.deleted, true);
      books = (await sync(t, [{ book: ID, field: "highlight", value: { ...h, updatedAt: 25 }, updatedAt: 25, device: "mac" }])).books;
      assert.equal(books[ID].highlights.h1.deleted, true, "an older copy can't bring it back");
      // Bad records are dropped, not stored.
      books = (await sync(t, [
        { book: ID, field: "highlight", value: { ...h, id: "h2", color: "purple" }, updatedAt: 40 },
        { book: ID, field: "highlight", value: { ...h, id: "h3", start: 9, end: 3 }, updatedAt: 40 },
        { book: ID, field: "highlight", value: { ...h, id: "h4", extra: "x".repeat(10) }, updatedAt: 40 },
      ])).books;
      assert.deepEqual(Object.keys(books[ID].highlights).sort(), ["h1", "h4"]);
      assert.equal(books[ID].highlights.h4.extra, undefined, "unknown fields aren't kept");
    } finally { t.close(); }
  });

  test(`${name}: the extension's highlights (across paragraphs, with context) round-trip through sync`, async () => {
    const t = await make();
    try {
      await putCopy(t, copyOf());
      // As highlight-store.js keeps it: paragraphs 1 → 3, the text joined by "\n".
      const p = copyOf().paragraphs;
      const text = [p[1].slice(7), p[2], p[3].slice(0, 15)].join("\n");
      const ext = { id: "hx1", itemId: ID, color: "blue", note: "the vote", index: 1, start: 7, endIndex: 3, end: 15, text, prefix: "Scouts ", suffix: " agree, the swarm", heading: "How Bees Decide", createdAt: 50, updatedAt: 60 };
      const value = ReaderSyncModel.toWire(ext);
      let books = (await sync(t, [{ book: ID, field: "highlight", value, updatedAt: ext.updatedAt, device: "edge-1" }])).books;
      const stored = books[ID].highlights.hx1;
      assert.deepEqual([stored.endIndex, stored.prefix, stored.suffix, stored.heading, stored.quote, stored.item], [3, "Scouts ", " agree, the swarm", "How Bees Decide", text, ID]);
      assert.deepEqual(ReaderSyncModel.fromWire(ID, stored), ext, "the same record comes back to the extension");
      // The iPad edits its colour (HighlightModel.edit keeps every field), then deletes it.
      const edited = HighlightModel.edit(stored, { color: "pink" }, 70);
      books = (await sync(t, [{ book: ID, field: "highlight", value: edited, updatedAt: 70, device: "ipad-1" }])).books;
      assert.deepEqual([books[ID].highlights.hx1.color, books[ID].highlights.hx1.endIndex, books[ID].highlights.hx1.prefix], ["pink", 3, "Scouts "]);
      assert.equal(ReaderSyncModel.fromWire(ID, books[ID].highlights.hx1).color, "pink");
      books = (await sync(t, [{ book: ID, field: "highlight", value: { id: "hx1", deleted: true }, updatedAt: 80, device: "ipad-1" }])).books;
      const pulled = ReaderSyncModel.pullHighlights(ID, books[ID].highlights, [{ ...ext, color: "pink", updatedAt: 70 }], [], { hx1: 70 });
      assert.deepEqual(pulled.drop, ["hx1"], "an iPad delete removes it in the extension");
      // An iPad highlight (one paragraph, no context) maps to a full record there.
      const ipad = HighlightModel.make(ID, { index: 1, start: 0, end: 6, quote: "Scouts" }, "green", 90, Math.random, p);
      books = (await sync(t, [{ book: ID, field: "highlight", value: ipad, updatedAt: 90, device: "ipad-1" }])).books;
      const rec = ReaderSyncModel.fromWire(ID, books[ID].highlights[ipad.id]);
      assert.deepEqual([rec.index, rec.endIndex, rec.start, rec.end, rec.text, rec.prefix, rec.suffix.slice(0, 6)], [1, 1, 0, 6, "Scouts", "How Bees Decide\n", " dance"]);
      // Bad multi-paragraph records are refused.
      books = (await sync(t, [
        { book: ID, field: "highlight", value: { ...value, id: "hbad1", endIndex: 0 }, updatedAt: 99 },
        { book: ID, field: "highlight", value: { ...value, id: "hbad2", prefix: "x".repeat(201) }, updatedAt: 99 },
        { book: ID, field: "highlight", value: { ...value, id: "hok", endIndex: 2, start: 30, end: 3 }, updatedAt: 99 },
      ])).books;
      assert.deepEqual(Object.keys(books[ID].highlights).filter((k) => k.startsWith("h") && k !== "hx1" && k !== ipad.id).sort(), ["hok"], "end before start is fine across paragraphs");
    } finally { t.close(); }
  });
}

test("worker: two isolates writing highlights at the same moment on one R2 bucket both land", async () => {
  const bucket = createFakeR2();
  const mac = workerTarget(bucket), ipad = workerTarget(bucket);
  const item = "lmf3k2a9xq1";
  await sync(mac, [{ book: item, field: "rate", value: 1, updatedAt: 1, device: "mac" }]); // state.json exists
  const h = (id, n) => ({ id, item, index: n, start: 0, end: 4, quote: "text", color: HighlightModel.COLORS[n % 4], note: "", createdAt: 100 + n, updatedAt: 100 + n });
  for (let round = 0; round < 6; round++) {
    await Promise.all([
      sync(mac, [{ book: item, field: "highlight", value: h(`m${round}`, round), updatedAt: 100 + round, device: "mac" }]),
      sync(ipad, [{ book: item, field: "highlight", value: h(`i${round}`, round), updatedAt: 100 + round, device: "ipad" }]),
      // and the same highlight edited on both: the later edit wins everywhere
      sync(mac, [{ book: item, field: "highlight", value: { ...h("shared", 1), note: `mac ${round}` }, updatedAt: 200 + round * 2, device: "mac" }]),
      sync(ipad, [{ book: item, field: "highlight", value: { ...h("shared", 1), note: `ipad ${round}` }, updatedAt: 201 + round * 2, device: "ipad" }]),
    ]);
  }
  const books = (await sync(mac, [])).books;
  assert.equal(Object.keys(books[item].highlights).length, 13, "no highlight lost");
  assert.equal(books[item].highlights.shared.note, "ipad 5");
  assert.ok(bucket.calls.putConflict >= 1, "the race really happened and was retried");
});

test("worker: articles on R2 page through list, and the store keys are the documented ones", async () => {
  const bucket = createFakeR2({ pageSize: 2 });
  const t = workerTarget(bucket);
  for (const n of [1, 2, 3]) await putCopy(t, copyOf({ id: `lart${n}xx`, savedAt: n }), `lart${n}xx`);
  await putImage(t, "img0", PNG, "image/png", "lart1xx");
  const list = (await (await t.api("/api/articles")).json()).articles;
  assert.deepEqual(list.map((a) => a.id), ["lart3xx", "lart2xx", "lart1xx"], "newest first");
  assert.ok(bucket.objects.has("articles/lart1xx/copy.json") && bucket.objects.has("articles/lart1xx/meta.json") && bucket.objects.has("articles/lart1xx/images/img0.png"));
});

test("article and image rate limits (per address)", async () => {
  const t = await nodeTarget({ articleLimit: 2, articleImageLimit: 1 });
  try {
    assert.equal((await putCopy(t, copyOf())).status, 201);
    assert.equal((await putCopy(t, copyOf())).status, 200);
    assert.equal((await putCopy(t, copyOf())).status, 429);
    assert.equal((await putImage(t, "img0", PNG)).status, 201);
    assert.equal((await putImage(t, "img1", PNG)).status, 429);
  } finally { t.close(); }
});

test("existing books and their progress are untouched by articles", async () => {
  const t = await nodeTarget();
  try {
    const up = await (await t.api("/api/books?name=story.txt", { method: "POST", body: "Chapter One\n\nIt was a dark night." })).json();
    const book = up.book.id;
    await sync(t, [{ book, field: "progress", value: { index: 1, charIndex: 3 }, updatedAt: 5, device: "mac" }, { book, field: "bookmark", value: { id: "bm1", index: 1, charIndex: 0 }, updatedAt: 5, device: "mac" }]);
    await putCopy(t, copyOf());
    await sync(t, [{ book: ID, field: "highlight", value: { id: "h1", index: 1, start: 0, end: 6, quote: "Scouts", color: "blue", createdAt: 6 }, updatedAt: 6, device: "ipad" }]);
    await t.api(`/api/articles/${ID}`, { method: "DELETE" });
    const lib = await (await t.api("/api/books")).json();
    assert.equal(lib.books.length, 1);
    assert.equal(lib.books[0].id, book);
    const state = (await sync(t, [])).books[book];
    assert.deepEqual(state.progress.value, { index: 1, charIndex: 3 });
    assert.equal(state.bookmarks.bm1.index, 1);
    // A book's highlights work the same way.
    const books = (await sync(t, [{ book, field: "highlight", value: { id: "hb", index: 1, start: 0, end: 2, quote: "It", color: "pink", createdAt: 7 }, updatedAt: 7, device: "ipad" }])).books;
    assert.equal(SyncModel.highlights(books[book])[0].color, "pink");
  } finally { t.close(); }
});

// ── Pure models ──
test("ArticleModel: ids, picture types by their bytes, contents from 2+ headings, meta line, times", () => {
  assert.ok(ArticleModel.validId("lmf3k2a9xq1"));
  assert.ok(!ArticleModel.validId("b0123456789abcdef"));
  assert.ok(!ArticleModel.validId("../x"));
  assert.ok(!ArticleModel.validId("ab"));
  assert.equal(ArticleModel.imageType("image/jpeg", PNG), "image/png");
  assert.equal(ArticleModel.imageType("image/png; charset=binary", JPEG), "image/jpeg");
  assert.equal(ArticleModel.imageType("application/octet-stream", PNG), "");
  assert.equal(ArticleModel.imageType("image/svg+xml", SVG), "image/svg+xml");
  assert.equal(ArticleModel.imageType("image/png", Buffer.from("hello")), "");
  assert.equal(ArticleModel.sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "image/webp");
  const p = ["Title", "a", "Part", "b"];
  assert.deepEqual(ArticleModel.contents(p, [[0, 1], [2, 2]]).map((t) => t.index), [0, 2]);
  assert.deepEqual(ArticleModel.contents(p, [[0, 1]]), [], "one heading is no contents");
  assert.equal(ArticleModel.metaLine({ site: "example.com", published: "2026-10-17" }), "example.com · October 17, 2026");
  assert.equal(ArticleModel.metaLine({ site: "example.com", published: "soon" }), "example.com");
  assert.equal(ArticleModel.readMinutes(460), 2);
  assert.equal(ArticleModel.readMinutes(10), 1);
  assert.ok(ArticleModel.offlineReady({ images: ["img0"] }, ["img0", "img1"]));
  assert.ok(!ArticleModel.offlineReady({ images: ["img0", "img2"] }, ["img0"]));
  const c = ArticleModel.clean(copyOf({ figures: [{ before: 99, src: "img0" }, { before: 1, src: "img0" }, { before: 1, src: "pic.png" }], levels: [[0, 1], [9, 1], [1, 9]] }), ID).copy;
  assert.deepEqual(c.figures, [{ before: 4, src: "img0", alt: "" }], "clamped, deduplicated, keys only");
  assert.deepEqual(c.levels, [[0, 1]]);
});

test("HighlightModel: selection pieces trimmed per paragraph, the one under a tap, edits", () => {
  const paragraphs = ["  Hello there, world. ", "Second paragraph."];
  const pieces = HighlightModel.pieces([{ index: 0, start: 0, end: 22 }, { index: 1, start: 0, end: 6 }, { index: 5, start: 0, end: 3 }, { index: 1, start: 6, end: 7 }], paragraphs);
  assert.deepEqual(pieces, [{ index: 0, start: 2, end: 21, quote: "Hello there, world." }, { index: 1, start: 0, end: 6, quote: "Second" }]);
  const a = HighlightModel.make("item", pieces[0], "green", 1000, () => 0.5);
  assert.equal(a.color, "green");
  assert.match(a.id, /^h[0-9a-z]+$/);
  assert.ok(SyncModel.validHighlight(a));
  const b = HighlightModel.make("item", { index: 0, start: 8, end: 12, quote: "here" }, "nope", 2000);
  assert.equal(b.color, "yellow");
  assert.equal(HighlightModel.at([a, b], 0, 9).id, b.id, "the newest of two overlapping");
  assert.equal(HighlightModel.at([a, b], 0, 3).id, a.id);
  assert.equal(HighlightModel.at([a, b], 0, 21), null, "end is exclusive");
  const e = HighlightModel.edit({ ...a, device: "mac" }, { color: "blue", note: "hi" }, 3000);
  assert.deepEqual([e.color, e.note, e.updatedAt, e.createdAt, e.device], ["blue", "hi", 3000, 1000, undefined]);
  assert.deepEqual(HighlightModel.byColor([a, b, { ...e, deleted: true }]).green.map((h) => h.id), [a.id]);
  assert.equal(HighlightModel.snippet("word ".repeat(100), 20).length <= 20, true);
});

test("SyncModel: highlights merge from the server into a device copy, newest per id", () => {
  const local = {}, remote = {};
  const h = { id: "h1", index: 0, start: 0, end: 3, quote: "abc", color: "yellow", createdAt: 1 };
  SyncModel.applyOp(local, { book: "x1", field: "highlight", value: { ...h, note: "mine" }, updatedAt: 5, device: "ipad" });
  SyncModel.applyOp(remote, { book: "x1", field: "highlight", value: { ...h, note: "theirs" }, updatedAt: 9, device: "mac" });
  SyncModel.applyOp(remote, { book: "x1", field: "highlight", value: { ...h, id: "h2" }, updatedAt: 2, device: "mac" });
  const merged = SyncModel.merge(local, remote);
  assert.equal(merged.x1.highlights.h1.note, "theirs");
  assert.deepEqual(SyncModel.highlights(merged.x1).map((x) => x.id), ["h1", "h2"]);
  // An old device copy without highlights merges fine.
  assert.equal(SyncModel.merge({ x1: { bookmarks: {} } }, remote).x1.highlights.h2.quote, "abc");
});

test("HighlightModel: a highlight across paragraphs is drawn one piece per paragraph, and tapped in any of them", () => {
  const paragraphs = ["First one here.", "Middle.", "Last one ends."];
  const len = (i) => paragraphs[i].length;
  const h = { id: "hx", index: 0, start: 6, endIndex: 2, end: 4, quote: "one here.\nMiddle.\nLast", color: "blue", createdAt: 5 };
  assert.deepEqual(HighlightModel.parts(h, len), [{ index: 0, start: 6, end: 15 }, { index: 1, start: 0, end: 7 }, { index: 2, start: 0, end: 4 }]);
  assert.deepEqual(HighlightModel.parts({ index: 1, start: 2, end: 5 }, len), [{ index: 1, start: 2, end: 5 }], "one paragraph, as before");
  assert.deepEqual(HighlightModel.parts({ ...h, deleted: true }, len), []);
  assert.ok(HighlightModel.covers(h, 1) && !HighlightModel.covers(h, 3));
  assert.equal(HighlightModel.at([h], 1, 3, len).id, "hx");
  assert.equal(HighlightModel.at([h], 2, 3, len).id, "hx");
  assert.equal(HighlightModel.at([h], 2, 4, len), null, "end is exclusive in the last paragraph");
  assert.equal(HighlightModel.at([h], 0, 2, len), null, "before its start");
  // With the paragraphs, a new one keeps 32 characters of context either side, as the extension does.
  const made = HighlightModel.make("x", { index: 1, start: 0, end: 6, quote: "Middle" }, "yellow", 1, Math.random, paragraphs);
  assert.deepEqual([made.prefix, made.suffix], ["First one here.\n", ".\nLast one ends."]);
  assert.ok(SyncModel.validHighlight(made));
});

test("SyncModel: optional highlight fields are validated and kept only when set", () => {
  const base = { id: "h1", index: 2, start: 5, end: 9, quote: "text", color: "yellow", createdAt: 1 };
  assert.ok(SyncModel.validHighlight(base));
  assert.ok(SyncModel.validHighlight({ ...base, endIndex: 4, start: 40, end: 2 }), "across paragraphs: end may be before start");
  assert.ok(!SyncModel.validHighlight({ ...base, endIndex: 1 }), "it can't end before it begins");
  assert.ok(!SyncModel.validHighlight({ ...base, endIndex: 2, end: 5 }), "the same paragraph: end after start");
  assert.ok(!SyncModel.validHighlight({ ...base, heading: 5 }));
  assert.ok(!SyncModel.validHighlight({ ...base, quote: "x".repeat(SyncModel.LIMITS.quote + 1) }));
  const books = {};
  SyncModel.applyOp(books, { book: "a1", field: "highlight", value: { ...base, endIndex: 2, prefix: "", heading: "" }, updatedAt: 3, device: "d" });
  assert.deepEqual(Object.keys(books.a1.highlights.h1).sort(), ["color", "createdAt", "device", "end", "id", "index", "item", "note", "quote", "start", "updatedAt"], "the iPad's shape when nothing extra is said");
});
