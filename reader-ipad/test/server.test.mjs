// Server logic: secret path, library, sync, cloud audio with OpenRouter mocked (no real calls).
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { createApp } from "../server/app.mjs";
import { stripSecret, createLimiter, capCheck, checkSecret } from "../server/lib/guard.mjs";

const SECRET = "test_secret_0123456789abcdefghijklmnop";
const KEY = "sk-or-test-never-sent";

// A fake OpenRouter: the models list with a price, and speech that returns "MP3" bytes.
function fakeOpenRouter() {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.includes("/models")) return new Response(JSON.stringify({ data: [{ id: "microsoft/mai-voice-2.1-flash", name: "MAI", pricing: { prompt: "0.000005" }, supported_voices: ["en-US-Harper:MAI-Voice-2.1-Flash", "en-US-Jasper:MAI-Voice-2.1-Flash"] }] }));
    if (url.includes("/audio/speech")) {
      const body = JSON.parse(init.body);
      return new Response(Buffer.from(`[mp3:${body.voice}:${body.speed}:${body.input.length}]`), { headers: { "Content-Type": "audio/mpeg" } });
    }
    return new Response("nope", { status: 404 });
  };
  return { calls, fetchImpl };
}

async function start(overrides = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "reader-test-"));
  const fake = fakeOpenRouter();
  const handler = createApp({ secret: SECRET, dataDir, openrouterKey: KEY, fetchImpl: fake.fetchImpl, log: () => {}, ...overrides });
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = (path, init = {}) => fetch(`${base}/r/${SECRET}${path}`, { ...init, headers: { "X-Reader": "1", ...(init.headers || {}) } });
  return { base, api, fake, dataDir, close: () => { server.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

// A tiny EPUB-like zip with one picture.
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, raw] of files) {
    const data = deflateRawSync(raw), nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data); centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const TEXT = "Chapter One\n\nThe first sentence is here. A second one follows it.\n\nChapter Two\n\nAnother part of the book, with enough words to read aloud.\n\nIndex\n\nNapoleon, 1, 2, 3";

test("the secret: too short or odd characters refuse to start; only the exact prefix opens the app", () => {
  assert.throws(() => checkSecret(""), /READER_SECRET is not set/);
  assert.throws(() => checkSecret("short"), /at least 32/);
  assert.throws(() => checkSecret("x".repeat(31) + "/"), /at least 32|may only/);
  assert.equal(stripSecret(`/r/${SECRET}/api/books`, SECRET), "/api/books");
  assert.equal(stripSecret(`/r/${SECRET}`, SECRET), "");
  assert.equal(stripSecret(`/r/${SECRET.slice(0, -1)}x/api`, SECRET), null);
  assert.equal(stripSecret(`/api/books`, SECRET), null);
});

test("spending cap: per chapter and per day, and an unknown price blocks", () => {
  assert.equal(capCheck({ cost: 1, spentToday: 0, dailyCap: 5, requestCap: 2 }).ok, true);
  assert.match(capCheck({ cost: 2.5, spentToday: 0, dailyCap: 5, requestCap: 2 }).message, /limit for one chapter/);
  assert.match(capCheck({ cost: 1, spentToday: 4.5, dailyCap: 5, requestCap: 2 }).message, /today's limit: \$4\.50 of \$5\.00/);
  assert.equal(capCheck({ cost: null, spentToday: 0, dailyCap: 5, requestCap: 2 }).ok, false);
});

test("rate limiter allows `limit` per window per address", () => {
  let t = 0;
  const l = createLimiter({ limit: 2, windowMs: 1000, now: () => t });
  assert.ok(l.take("a")); assert.ok(l.take("a")); assert.ok(!l.take("a")); assert.ok(l.take("b"));
  t = 1500; assert.ok(l.take("a"));
});

test("everything outside the secret path is a plain 404; robots.txt disallows all; no-index headers", async () => {
  const s = await start();
  try {
    for (const path of ["/", "/index.html", "/api/books", `/r/wrong${SECRET.slice(5)}/`, "/r/", `/r/${SECRET}x/`]) {
      const res = await fetch(s.base + path);
      assert.equal(res.status, 404, path);
      assert.equal(await res.text(), "Not found");
    }
    const robots = await fetch(`${s.base}/robots.txt`);
    assert.match(await robots.text(), /Disallow: \//);
    const redirect = await fetch(`${s.base}/r/${SECRET}`, { redirect: "manual" });
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.get("location"), `/r/${SECRET}/`);
    const app = await fetch(`${s.base}/r/${SECRET}/`);
    assert.equal(app.status, 200);
    assert.match(app.headers.get("x-robots-tag"), /noindex/);
    assert.equal(app.headers.get("referrer-policy"), "no-referrer");
    assert.match(await app.text(), /<meta name="robots" content="noindex/);
    const traversal = await fetch(`${s.base}/r/${SECRET}/..%2f..%2fpackage.json`);
    assert.equal(traversal.status, 404);
  } finally { s.close(); }
});

test("changes need the X-Reader header", async () => {
  const s = await start();
  try {
    const res = await fetch(`${s.base}/r/${SECRET}/api/sync`, { method: "POST", body: "{}" });
    assert.equal(res.status, 403);
  } finally { s.close(); }
});

test("upload: a text file is read at once; the same bytes again are the same book; bad types refused", async () => {
  const s = await start();
  try {
    const up = await s.api("/api/books?name=My%20Book.txt", { method: "POST", body: TEXT });
    assert.equal(up.status, 201);
    const { book } = await up.json();
    assert.match(book.id, /^b[0-9a-f]{16}$/);
    assert.equal(book.parsed, true);
    assert.equal(book.title, "My Book");
    assert.deepEqual(book.toc.map((t) => t.title), ["Chapter One", "Chapter Two"]);
    const again = await (await s.api("/api/books?name=copy.txt", { method: "POST", body: TEXT })).json();
    assert.equal(again.existing, true);
    assert.equal(again.book.id, book.id);
    const list = await (await s.api("/api/books")).json();
    assert.equal(list.books.length, 1);
    const text = await (await s.api(`/api/books/${book.id}/text`)).json();
    assert.equal(text.paragraphs[1], "The first sentence is here. A second one follows it.");
    const bad = await s.api("/api/books?name=x.exe", { method: "POST", body: "MZ" });
    assert.equal(bad.status, 400);
    const file = await s.api(`/api/books/${book.id}/file`, { headers: { Range: "bytes=0-6" } });
    assert.equal(file.status, 206);
    assert.equal(await file.text(), "Chapter");
  } finally { s.close(); }
});

test("upload size limit and per-address upload limit", async () => {
  const s = await start({ maxUploadMb: 0.00001, uploadLimit: 2 });
  try {
    const big = await s.api("/api/books?name=a.txt", { method: "POST", body: "x".repeat(100) });
    assert.equal(big.status, 413);
    await s.api("/api/books?name=b.txt", { method: "POST", body: "tiny" });
    const third = await s.api("/api/books?name=c.txt", { method: "POST", body: "tiny" });
    assert.equal(third.status, 429);
  } finally { s.close(); }
});

test("an EPUB: stored unread, its text sent back by a device, pictures served from the zip", async () => {
  const s = await start();
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const epub = zip([["mimetype", Buffer.from("application/epub+zip")], ["OEBPS/images/cover.png", png]]);
    const { book } = await (await s.api("/api/books?name=Napoleon.epub", { method: "POST", body: epub })).json();
    assert.equal(book.parsed, false);
    assert.equal((await s.api(`/api/books/${book.id}/text`)).status, 404);
    const put = await s.api(`/api/books/${book.id}/text`, { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Napoleon", author: "Andrew Roberts", paragraphs: ["One.", "Two."], toc: [], cover: "OEBPS/images/cover.png" }) });
    assert.equal(put.status, 200);
    const meta = (await put.json()).book;
    assert.equal(meta.parsed, true);
    assert.equal(meta.title, "Napoleon");
    assert.equal(meta.chars, 8);
    const img = await s.api(`/api/books/${book.id}/image?path=${encodeURIComponent("OEBPS/images/cover.png")}`);
    assert.equal(img.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), png);
    assert.equal((await s.api(`/api/books/${book.id}/image?path=nothing.png`)).status, 404);
    const bad = await s.api(`/api/books/${book.id}/text`, { method: "PUT", body: JSON.stringify({ paragraphs: [] }) });
    assert.equal(bad.status, 400);
    assert.equal((await s.api(`/api/books/${book.id}`, { method: "DELETE" })).status, 200);
    assert.equal((await (await s.api("/api/books")).json()).books.length, 0);
  } finally { s.close(); }
});

test("sync: last write wins per field, replay is harmless, deleted bookmarks stay deleted", async () => {
  const s = await start();
  try {
    const sync = async (ops) => (await (await s.api("/api/sync", { method: "POST", body: JSON.stringify({ ops }) })).json()).books;
    const b = "b0123456789abcdef";
    let books = await sync([
      { book: b, field: "progress", value: { index: 10, charIndex: 4 }, updatedAt: 100, device: "mac" },
      { book: b, field: "rate", value: 1.25, updatedAt: 100, device: "mac" },
      { book: b, field: "bookmark", value: { id: "m1", index: 3, charIndex: 0, snippet: "Hi" }, updatedAt: 100, device: "mac" },
    ]);
    assert.deepEqual(books[b].progress.value, { index: 10, charIndex: 4 });
    // The iPad was offline and made an older change; it loses. A newer one wins.
    books = await sync([{ book: b, field: "progress", value: { index: 5, charIndex: 0 }, updatedAt: 90, device: "ipad" }]);
    assert.equal(books[b].progress.value.index, 10);
    books = await sync([{ book: b, field: "progress", value: { index: 42, charIndex: 17 }, updatedAt: 200, device: "ipad" }, { book: b, field: "bookmark", value: { id: "m1", deleted: true }, updatedAt: 150, device: "ipad" }]);
    assert.deepEqual(books[b].progress.value, { index: 42, charIndex: 17 });
    assert.equal(books[b].bookmarks.m1.deleted, true);
    // The Mac's old bookmark op replayed: still deleted. Bad values are ignored.
    books = await sync([{ book: b, field: "bookmark", value: { id: "m1", index: 3, charIndex: 0 }, updatedAt: 100, device: "mac" }, { book: b, field: "rate", value: 99, updatedAt: 300 }, { book: b, field: "secret", value: 1, updatedAt: 300 }]);
    assert.equal(books[b].bookmarks.m1.deleted, true);
    assert.equal(books[b].rate.value, 1.25);
    assert.equal(books[b].secret, undefined);
  } finally { s.close(); }
});

test("cloud audio: estimate first, then made once, cached, logged, and the key never leaves the server", async () => {
  const s = await start();
  try {
    const { book } = await (await s.api("/api/books?name=Two%20Chapters.txt", { method: "POST", body: TEXT })).json();
    const est = await (await s.api(`/api/audio/${book.id}/estimate?speed=1.25`)).json();
    assert.equal(est.enabled, true);
    assert.equal(est.perMillion, 5);
    assert.equal(est.speed, 1.25);
    assert.equal(est.voice, "en-US-Harper:MAI-Voice-2.1-Flash");
    assert.deepEqual(est.chapters.map((c) => c.title), ["Chapter One", "Chapter Two"]);
    const ch = est.chapters[0];
    assert.ok(Math.abs(ch.cost - ch.chars * 5 / 1e6) < 1e-12);
    assert.equal(ch.ready, false);
    const body = JSON.stringify({ chapter: 1, voice: "en-US-Jasper:MAI-Voice-2.1-Flash", speed: 1.25 });
    let r = await s.api(`/api/audio/${book.id}/chapter`, { method: "POST", body });
    assert.ok([200, 202].includes(r.status));
    let j = await r.json();
    // The app polls the estimate (cheap, not rate-limited) until the chapter is ready.
    for (let i = 0; i < 50; i++) {
      const e = await (await s.api(`/api/audio/${book.id}/estimate?speed=1.25&voice=${encodeURIComponent("en-US-Jasper:MAI-Voice-2.1-Flash")}`)).json();
      if (e.chapters[0].ready) break;
      await new Promise((ok) => setTimeout(ok, 20));
    }
    j = await (await s.api(`/api/audio/${book.id}/chapter`, { method: "POST", body })).json();
    assert.equal(j.status, "ready");
    const mp3 = await s.api(`/api/audio/${book.id}/${j.key}.mp3`);
    assert.equal(mp3.headers.get("content-type"), "audio/mpeg");
    assert.match(await mp3.text(), /^\[mp3:en-US-Jasper:MAI-Voice-2\.1-Flash:1\.25:\d+\]$/);
    const speechCalls = s.fake.calls.filter((c) => c.url.includes("/audio/speech"));
    assert.equal(speechCalls.length, 1, "made once even though it was asked for several times");
    assert.equal(speechCalls[0].init.headers.Authorization, `Bearer ${KEY}`);
    const spend = await (await s.api("/api/spending")).json();
    assert.equal(spend.dailyCap, 5);
    assert.ok(spend.spentToday > 0);
    assert.equal(spend.recent[0].chapter, 1);
    assert.equal(spend.recent[0].status, "made");
    // Nothing the app can read contains the key.
    for (const path of ["/api/books", `/api/audio/${book.id}/estimate`, "/api/spending", "/"]) assert.ok(!(await (await s.api(path)).text()).includes(KEY), path);
  } finally { s.close(); }
});

test("cloud audio caps: over the per-chapter or daily cap → a clear message and no paid call", async () => {
  const s = await start({ dailyCap: 0.0001, requestCap: 2 });
  try {
    const { book } = await (await s.api("/api/books?name=t.txt", { method: "POST", body: TEXT + " more words ".repeat(10) })).json();
    const r = await s.api(`/api/audio/${book.id}/chapter`, { method: "POST", body: JSON.stringify({ chapter: 1 }) });
    assert.equal(r.status, 402);
    const j = await r.json();
    assert.equal(j.status, "over-cap");
    assert.match(j.message, /today's limit/);
    assert.equal(s.fake.calls.filter((c) => c.url.includes("/audio/speech")).length, 0);
  } finally { s.close(); }
  const t = await start({ requestCap: 0.00001 });
  try {
    const { book } = await (await t.api("/api/books?name=t.txt", { method: "POST", body: TEXT })).json();
    const j = await (await t.api(`/api/audio/${book.id}/chapter`, { method: "POST", body: JSON.stringify({ chapter: 1 }) })).json();
    assert.match(j.message, /limit for one chapter/);
  } finally { t.close(); }
});

test("cloud audio without a key or price: explained, never called", async () => {
  const s = await start({ openrouterKey: "" });
  try {
    const { book } = await (await s.api("/api/books?name=t.txt", { method: "POST", body: TEXT })).json();
    const r = await s.api(`/api/audio/${book.id}/chapter`, { method: "POST", body: JSON.stringify({ chapter: 1 }) });
    assert.equal(r.status, 503);
    assert.match((await r.json()).message, /isn't set up/);
  } finally { s.close(); }
  const t = await start({ fetchImpl: async () => { throw new Error("offline"); } });
  try {
    const { book } = await (await t.api("/api/books?name=t.txt", { method: "POST", body: TEXT })).json();
    const j = await (await t.api(`/api/audio/${book.id}/chapter`, { method: "POST", body: JSON.stringify({ chapter: 1 }) })).json();
    assert.equal(j.status, "over-cap");
    assert.match(j.message, /price of this voice isn't known/);
  } finally { t.close(); }
});

test("generate requests are rate-limited per address", async () => {
  const s = await start({ generateLimit: 1 });
  try {
    const { book } = await (await s.api("/api/books?name=t.txt", { method: "POST", body: TEXT })).json();
    await s.api(`/api/audio/${book.id}/chapter`, { method: "POST", body: JSON.stringify({ chapter: 1 }) });
    const second = await s.api(`/api/audio/${book.id}/chapter`, { method: "POST", body: JSON.stringify({ chapter: 2 }) });
    assert.equal(second.status, 429);
  } finally { s.close(); }
});

test("cloud audio chapters: parts that hold whole chapters are split into those chapters", async () => {
  const s = await start();
  try {
    const { book } = await (await s.api("/api/books?name=Parts.epub", { method: "POST", body: zip([["mimetype", Buffer.from("x")]]) })).json();
    const long = "Word ".repeat(40000).trim(); // 200k characters per chapter body… too long for one Part
    const paragraphs = ["PART ONE", "1. Corsica", long, "2. Revolution", long, "PART TWO", "3. Consul", long, "Notes", "1 a note"];
    const toc = [{ title: "PART ONE", index: 0, level: 1 }, { title: "1. Corsica", index: 1, level: 2 }, { title: "2. Revolution", index: 3, level: 2 },
      { title: "PART TWO", index: 5, level: 1 }, { title: "3. Consul", index: 6, level: 2 }, { title: "Notes", index: 8, level: 1, skip: true }];
    await s.api(`/api/books/${book.id}/text`, { method: "PUT", body: JSON.stringify({ paragraphs, toc, skips: [[8, 10]] }) });
    const est = await (await s.api(`/api/audio/${book.id}/estimate`)).json();
    assert.deepEqual(est.chapters.map((c) => [c.title, c.start, c.end]), [["1. Corsica", 0, 3], ["2. Revolution", 3, 5], ["3. Consul", 5, 8]]);
    // A part sharing its first chapter's paragraph is named after the chapter.
    const toc2 = [{ title: "PART ONE", index: 1, level: 1 }, { title: "1. Corsica", index: 1, level: 2 }, { title: "2. Revolution", index: 3, level: 2 }, { title: "PART TWO", index: 5, level: 1 }, { title: "3. Consul", index: 5, level: 2 }];
    await s.api(`/api/books/${book.id}/text`, { method: "PUT", body: JSON.stringify({ paragraphs, toc: toc2, skips: [[8, 10]] }) });
    const est2 = await (await s.api(`/api/audio/${book.id}/estimate`)).json();
    assert.deepEqual(est2.chapters.map((c) => c.title), ["1. Corsica", "2. Revolution", "3. Consul"]);
  } finally { s.close(); }
});

// ── Live narration: one piece of text → one MP3 (api/speech) ──
const HARPER = "en-US-Harper:MAI-Voice-2.1-Flash", JASPER = "en-US-Jasper:MAI-Voice-2.1-Flash";
const speak = (s, text, voice = HARPER, headers = {}) => s.api("/api/speech", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ text, voice }) });
const speechCalls = (s) => s.fake.calls.filter((c) => c.url.includes("/audio/speech"));

test("live speech: behind the secret path and the X-Reader header", async () => {
  const s = await start();
  try {
    assert.equal((await fetch(`${s.base}/api/speech`, { method: "POST", body: "{}" })).status, 404);
    assert.equal((await fetch(`${s.base}/r/${SECRET.slice(0, -1)}x/api/speech`, { method: "POST", headers: { "X-Reader": "1" }, body: "{}" })).status, 404);
    assert.equal((await fetch(`${s.base}/r/${SECRET}/api/speech`, { method: "POST", body: JSON.stringify({ text: "Hi." }) })).status, 403);
    assert.equal(speechCalls(s).length, 0);
  } finally { s.close(); }
});

test("live speech: the info says it's on, with voices, price and today's spend", async () => {
  const s = await start();
  try {
    const info = await (await s.api("/api/speech")).json();
    assert.equal(info.enabled, true);
    assert.equal(info.voice, HARPER);
    assert.deepEqual(info.voices, [HARPER, JASPER]);
    assert.equal(info.perMillion, 5);
    assert.equal(info.maxChars, 1500);
    assert.equal(info.spentToday, 0);
    assert.equal(info.liveToday, 0);
    assert.equal(info.dailyCap, 5);
    assert.equal(info.recent, undefined);
  } finally { s.close(); }
  const t = await start({ openrouterKey: "" });
  try { assert.equal((await (await t.api("/api/speech")).json()).enabled, false); } finally { t.close(); }
});

test("live speech: input is checked before anything is paid for", async () => {
  const s = await start();
  try {
    for (const [body, pattern] of [[{ text: "" }, /no text/], [{ text: "   " }, /no text/], [{ text: 42 }, /no text/], [{ text: "x".repeat(1501) }, /At most 1500/], [{ text: "Hello.", voice: "nobody" }, /voice isn't available/]]) {
      const r = await s.api("/api/speech", { method: "POST", body: JSON.stringify(body) });
      assert.equal(r.status, 400, JSON.stringify(body).slice(0, 40));
      const j = await r.json();
      assert.equal(j.code, "invalid");
      assert.match(j.error, pattern);
    }
    assert.equal((await s.api("/api/speech", { method: "POST", body: "{not json" })).status, 400);
    assert.equal((await s.api("/api/speech", { method: "POST", body: JSON.stringify({ text: "x".repeat(30000) }) })).status, 413);
    assert.equal(speechCalls(s).length, 0);
  } finally { s.close(); }
});

test("live speech: made once at speed 1, cached on disk by model+voice+text, counted against the cap", async () => {
  const s = await start();
  try {
    const text = "The first sentence is here. A second one follows it.";
    const r = await speak(s, text);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "audio/mpeg");
    assert.equal(r.headers.get("x-cached"), "0");
    assert.equal(await r.text(), `[mp3:${HARPER}:1:${text.length}]`);
    const body = JSON.parse(speechCalls(s)[0].init.body);
    assert.deepEqual(body, { model: "microsoft/mai-voice-2.1-flash", input: text, voice: HARPER, response_format: "mp3", speed: 1 });
    assert.equal(speechCalls(s)[0].init.headers.Authorization, `Bearer ${KEY}`);
    const cost = text.length * 5 / 1e6;
    assert.ok(Math.abs(Number(r.headers.get("x-live-today")) - cost) < 1e-9);
    // Again (a replay, or the other device): from the disk, no new call, nothing more spent.
    const again = await speak(s, text);
    assert.equal(again.headers.get("x-cached"), "1");
    assert.equal(await again.text(), `[mp3:${HARPER}:1:${text.length}]`);
    assert.equal(speechCalls(s).length, 1);
    // Another voice is another piece.
    await (await speak(s, text, JASPER)).arrayBuffer();
    assert.equal(speechCalls(s).length, 2);
    const spend = await (await s.api("/api/spending")).json();
    assert.ok(Math.abs(spend.liveToday - 2 * cost) < 1e-9);
    assert.ok(Math.abs(spend.spentToday - 2 * cost) < 1e-9);
    const { readdirSync } = await import("node:fs");
    const dirs = readdirSync(join(s.dataDir, "speech"));
    assert.equal(dirs.flatMap((d) => readdirSync(join(s.dataDir, "speech", d))).filter((f) => /^[0-9a-f]{64}\.mp3$/.test(f)).length, 2);
    // A restarted server finds the same pieces (and the spend) on the disk.
    const handler = createApp({ secret: SECRET, dataDir: s.dataDir, openrouterKey: KEY, fetchImpl: async () => { throw new Error("must not be called"); }, log: () => {} });
    const server2 = createServer(handler);
    await new Promise((ok) => server2.listen(0, "127.0.0.1", ok));
    try {
      const r2 = await fetch(`http://127.0.0.1:${server2.address().port}/r/${SECRET}/api/speech`, { method: "POST", headers: { "X-Reader": "1" }, body: JSON.stringify({ text, voice: HARPER }) });
      assert.equal(r2.status, 200);
      assert.equal(r2.headers.get("x-cached"), "1");
      assert.ok(Math.abs(Number(r2.headers.get("x-spent-today")) - 2 * cost) < 1e-9);
    } finally { server2.close(); }
    // Nothing the app can read contains the key.
    assert.ok(!(await (await s.api("/api/speech")).text()).includes(KEY));
  } finally { s.close(); }
});

test("live speech: two asks for the same piece at once make one call", async () => {
  const s = await start();
  try {
    const text = "Asked for twice at the same moment.";
    const [a, b] = await Promise.all([speak(s, text), speak(s, text)]);
    assert.equal(a.status, 200); assert.equal(b.status, 200);
    assert.equal(await a.text(), await b.text());
    assert.equal(speechCalls(s).length, 1);
  } finally { s.close(); }
});

test("live speech: over today's cap → 402 over-cap and no paid call; cached pieces still play", async () => {
  const s = await start({ dailyCap: 0.001 });
  try {
    const short = "Short and cheap.";
    assert.equal((await speak(s, short)).status, 200);              // $0.00008
    const r = await speak(s, "A longer piece of text. ".repeat(20)); // $0.0024: over what's left
    assert.equal(r.status, 402);
    const j = await r.json();
    assert.equal(j.code, "over-cap");
    assert.match(j.error, /Today's limit for cloud audio is reached: \$0\.00 of \$0\.00/);
    assert.equal(speechCalls(s).length, 1);
    assert.equal((await speak(s, short)).status, 200);
  } finally { s.close(); }
  // Chapter downloads and live pieces share the day's cap.
  const t = await start({ dailyCap: 0.0001 });
  try {
    const { book } = await (await t.api("/api/books?name=t.txt", { method: "POST", body: TEXT })).json();
    assert.equal((await speak(t, "x".repeat(15))).status, 200); // $0.000075
    const j = await (await t.api(`/api/audio/${book.id}/chapter`, { method: "POST", body: JSON.stringify({ chapter: 1 }) })).json();
    assert.equal(j.status, "over-cap");
  } finally { t.close(); }
});

test("live speech: OpenRouter out of credits → 402 credits; other failures → clear codes; nothing cached", async () => {
  const calls = [];
  let answer = 402;
  const fetchImpl = async (url, init) => {
    if (url.includes("/models")) return fakeOpenRouter().fetchImpl(url, init);
    calls.push(url);
    return new Response(JSON.stringify({ error: { message: "Insufficient credits" } }), { status: answer });
  };
  const s = await start({ fetchImpl });
  try {
    let r = await speak(s, "No credits left.");
    assert.equal(r.status, 402);
    let j = await r.json();
    assert.equal(j.code, "credits");
    assert.match(j.error, /credits/i);
    assert.equal(calls.length, 1, "a 402 isn't retried");
    answer = 401;
    j = await (await speak(s, "Bad key.")).json();
    assert.equal(j.code, "key");
    answer = 500;
    r = await speak(s, "Server trouble.");
    assert.equal(r.status, 502);
    assert.equal((await r.json()).code, "failed");
    assert.equal(calls.length, 4, "a 500 is retried once");
    assert.equal((await (await s.api("/api/spending")).json()).liveToday, 0);
    answer = 200;
  } finally { s.close(); }
});

test("live speech: without a key → 503 disabled; new pieces are rate-limited per address, replays aren't", async () => {
  const s = await start({ openrouterKey: "" });
  try {
    const r = await speak(s, "Hello there.");
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, "disabled");
  } finally { s.close(); }
  const t = await start({ speechLimit: 1 });
  try {
    assert.equal((await speak(t, "First piece.")).status, 200);
    const r = await speak(t, "Second piece.");
    assert.equal(r.status, 429);
    assert.equal((await r.json()).code, "limited");
    assert.equal((await speak(t, "First piece.")).status, 200);
    assert.equal(speechCalls(t).length, 1);
  } finally { t.close(); }
});
