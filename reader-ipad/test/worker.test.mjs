// The Cloudflare Worker (worker/index.mjs) run in plain Node: its fetch and scheduled handlers
// against an in-memory R2 bucket and the app/ folder standing in for Workers Static Assets.
// OpenRouter is a fake (no real calls). Several "isolates" can share one bucket.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { createWorker } from "../worker/index.mjs";
import { APP_DIR } from "../server/app.mjs";
import { webPlatform } from "../server/lib/platform-web.mjs";
import { nodePlatform } from "../server/lib/platform-node.mjs";
import { dayKey } from "../server/lib/guard.mjs";
import { createFakeR2, createFakeAssets } from "./helpers/fake-r2.mjs";

const SECRET = "worker_secret_0123456789abcdefghijklmn";
const KEY = "sk-or-worker-test-never-sent";
const HARPER = "en-US-Harper:MAI-Voice-2.1-Flash", JASPER = "en-US-Jasper:MAI-Voice-2.1-Flash";

function fakeOpenRouter() {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.includes("/models")) return new Response(JSON.stringify({ data: [{ id: "microsoft/mai-voice-2.1-flash", name: "MAI", pricing: { prompt: "0.000005" }, supported_voices: [HARPER, JASPER] }] }));
    if (url.includes("/audio/speech")) {
      const body = JSON.parse(init.body);
      return new Response(`[mp3:${body.voice}:${body.speed}:${body.input.length}]`, { headers: { "Content-Type": "audio/mpeg" } });
    }
    return new Response("nope", { status: 404 });
  };
  return { calls, fetchImpl, speech: () => calls.filter((c) => c.url.includes("/audio/speech")) };
}

// One deployed Worker: a bucket, env and a fake OpenRouter. isolate() is another instance on the
// same bucket (its own memory, like a second isolate). call() collects ctx.waitUntil work; settle()
// waits for it, the way the runtime would before the isolate goes idle.
function deploy({ env: extra = {}, pageSize } = {}) {
  const bucket = createFakeR2({ pageSize });
  const or = fakeOpenRouter();
  const env = { BOOKS: bucket, ASSETS: createFakeAssets(APP_DIR), READER_SECRET: SECRET, OPENROUTER_API_KEY: KEY, OPENROUTER_BASE: "https://or.test/api/v1", TZ: "Asia/Saigon", ...extra };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const isolate = () => {
    const worker = createWorker({ fetchImpl: or.fetchImpl, log: () => {} });
    const call = (path, init = {}) => worker.fetch(new Request(`https://reader.test${path}`, init), env, ctx);
    const api = (path, init = {}) => call(`/r/${SECRET}${path}`, { ...init, headers: { "X-Reader": "1", "CF-Connecting-IP": "1.2.3.4", ...(init.headers || {}) } });
    return { worker, call, api, cron: () => worker.scheduled({ cron: "* * * * *" }, env, ctx) };
  };
  const settle = async () => { while (pending.length) await Promise.all(pending.splice(0)); };
  return { bucket, or, env, settle, ...isolate(), isolate };
}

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
// A chapter long enough for several 3,000-character batches (so several rounds on a Worker).
const para = (n) => `Paragraph ${n} ` + "words to be read aloud ".repeat(43).trim() + ".";
const LONG = `Chapter One\n\n${Array.from({ length: 12 }, (_, i) => para(i)).join("\n\n")}\n\nChapter Two\n\nThe short end.`;

test("worker: web platform hashes and inflates like Node; the cap's day follows TZ", async () => {
  for (const s of ["", "hello", JSON.stringify(["b1", 0, 3, "m", "v", 1])]) assert.equal(await webPlatform.sha256Hex(s), createHash("sha256").update(s).digest("hex"));
  const h = webPlatform.sha256Stream();
  await h.update(new Uint8Array([1, 2])); await h.update(new Uint8Array([3]));
  assert.equal(await h.digest(), createHash("sha256").update(Buffer.from([1, 2, 3])).digest("hex"));
  const raw = Buffer.from("A picture's bytes, compressed. ".repeat(50));
  assert.deepEqual(Buffer.from(await webPlatform.inflateRaw(deflateRawSync(raw))), raw);
  assert.deepEqual(Buffer.from(await nodePlatform.inflateRaw(deflateRawSync(raw))), raw);
  // 20:00 UTC on 1 Oct is already 2 Oct in Saigon (UTC+7).
  const t = Date.UTC(2026, 9, 1, 20, 0);
  assert.equal(dayKey(t, "Asia/Saigon"), "2026-10-02");
  assert.equal(dayKey(t, "UTC"), "2026-10-01");
});

test("worker: only the secret path answers; the app's files come from ASSETS with the same headers", async () => {
  const w = deploy();
  for (const path of ["/", "/index.html", "/api/books", `/r/wrong${SECRET.slice(5)}/`, "/r/", `/r/${SECRET}x/`]) {
    const res = await w.call(path);
    assert.equal(res.status, 404, path);
    assert.equal(await res.text(), "Not found");
  }
  assert.match(await (await w.call("/robots.txt")).text(), /Disallow: \//);
  const redirect = await w.call(`/r/${SECRET}`);
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get("location"), `/r/${SECRET}/`);
  const app = await w.call(`/r/${SECRET}/`);
  assert.equal(app.status, 200);
  assert.match(app.headers.get("x-robots-tag"), /noindex/);
  assert.equal(app.headers.get("referrer-policy"), "no-referrer");
  assert.match(app.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(app.headers.get("cache-control"), "no-cache");
  assert.match(await app.text(), /<meta name="robots" content="noindex/);
  const js = await w.call(`/r/${SECRET}/js/app.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /text\/javascript/);
  assert.equal((await w.call(`/r/${SECRET}/..%2f..%2fpackage.json`)).status, 404);
  assert.equal((await w.call(`/r/${SECRET}/api/sync`, { method: "POST", body: "{}" })).status, 403, "changes need X-Reader");
});

test("worker: no READER_SECRET → a plain 500 that says so and serves nothing", async () => {
  const w = deploy({ env: { READER_SECRET: undefined } });
  const res = await w.call("/r/anything/");
  assert.equal(res.status, 500);
  assert.match(await res.text(), /isn't set up yet \(READER_SECRET\)/);
});

test("worker: upload into R2 by hash, the same bytes are one book, ranges, size limit", async () => {
  const w = deploy();
  const up = await w.api("/api/books?name=My%20Book.txt", { method: "POST", body: TEXT, headers: { "Content-Length": String(Buffer.byteLength(TEXT)) } });
  assert.equal(up.status, 201);
  const { book } = await up.json();
  assert.equal(book.id, `b${createHash("sha256").update(TEXT).digest("hex").slice(0, 16)}`);
  assert.equal(book.parsed, true);
  assert.deepEqual(book.toc.map((t) => t.title), ["Chapter One", "Chapter Two"]);
  assert.deepEqual([...w.bucket.objects.keys()].sort(), [`books/${book.id}/book.json`, `books/${book.id}/meta.json`, `books/${book.id}/original.txt`]);
  const again = await (await w.api("/api/books?name=copy.txt", { method: "POST", body: TEXT })).json();
  assert.equal(again.existing, true);
  assert.ok(![...w.bucket.objects.keys()].some((k) => k.startsWith("tmp/")), "the second copy's upload is cleared away");
  const text = await (await w.api(`/api/books/${book.id}/text`)).json();
  assert.equal(text.paragraphs[1], "The first sentence is here. A second one follows it.");
  const file = await w.api(`/api/books/${book.id}/file`, { headers: { Range: "bytes=0-6" } });
  assert.equal(file.status, 206);
  assert.equal(file.headers.get("content-range"), `bytes 0-6/${Buffer.byteLength(TEXT)}`);
  assert.equal(await file.text(), "Chapter");
  assert.equal((await w.api("/api/books?name=x.exe", { method: "POST", body: "MZ" })).status, 400);
  const small = deploy({ env: { MAX_UPLOAD_MB: "0.00001" } });
  const big = await small.api("/api/books?name=a.txt", { method: "POST", body: "x".repeat(100), headers: { "Content-Length": "100" } });
  assert.equal(big.status, 413);
  const sneaky = await small.api("/api/books?name=a.txt", { method: "POST", body: new Blob(["x".repeat(100)]).stream(), duplex: "half" });
  assert.equal(sneaky.status, 413, "a body without a length is still counted");
  assert.equal(small.bucket.objects.size, 0);
});

test("worker: EPUB pictures are read from R2 in ranges (never the whole book) and inflated", async () => {
  const w = deploy();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]);
  const epub = zip([["mimetype", Buffer.from("application/epub+zip")], ["OEBPS/text/one.xhtml", Buffer.from("<p>Hello</p>".repeat(200))], ["OEBPS/images/cover.png", png], ["OEBPS/images/big.jpg", randomBytes(300e3)]]);
  assert.ok(epub.length > 4 * 65557, "big enough that the whole book would show in the reads");
  const { book } = await (await w.api("/api/books?name=Napoleon.epub", { method: "POST", body: epub, headers: { "Content-Length": String(epub.length) } })).json();
  assert.equal(book.parsed, false);
  await w.api(`/api/books/${book.id}/text`, { method: "PUT", body: JSON.stringify({ title: "Napoleon", paragraphs: ["One.", "Two."], cover: "OEBPS/images/cover.png" }) });
  w.bucket.calls.gets.length = 0;
  const img = await w.api(`/api/books/${book.id}/image?path=${encodeURIComponent("OEBPS/images/cover.png")}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), png);
  // Case and %-escapes are forgiven, as on Node; a missing picture is a 404.
  assert.equal((await w.api(`/api/books/${book.id}/image?path=${encodeURIComponent("oebps/IMAGES/cover.png")}`)).status, 200);
  assert.equal((await w.api(`/api/books/${book.id}/image?path=nothing.png`)).status, 404);
  const original = w.bucket.calls.gets.filter((g) => g.key.endsWith("original.epub"));
  assert.ok(original.length >= 3 && original.every((g) => g.range && g.range.length < epub.length), JSON.stringify(original));
  assert.equal((await w.api(`/api/books/${book.id}`, { method: "DELETE" })).status, 200);
  assert.equal([...w.bucket.objects.keys()].filter((k) => k.startsWith("books/")).length, 0);
});

test("worker: two isolates syncing at the same moment both land (conditional writes, retried)", async () => {
  const w = deploy();
  const mac = w.isolate(), ipad = w.isolate();
  const b = "b0123456789abcdef";
  const sync = (who, ops) => who.api("/api/sync", { method: "POST", body: JSON.stringify({ ops }) }).then((r) => r.json());
  await sync(mac, [{ book: b, field: "rate", value: 1.25, updatedAt: 50, device: "mac" }]); // state.json exists
  for (let round = 0; round < 5; round++) {
    await Promise.all([
      sync(mac, [{ book: b, field: "bookmark", value: { id: `m${round}`, index: round, charIndex: 0 }, updatedAt: 100 + round, device: "mac" }]),
      sync(ipad, [{ book: b, field: "bookmark", value: { id: `i${round}`, index: round, charIndex: 0 }, updatedAt: 100 + round, device: "ipad" }]),
    ]);
  }
  const books = (await sync(mac, [])).books;
  assert.equal(Object.keys(books[b].bookmarks).length, 10, "no bookmark lost");
  assert.equal(books[b].rate.value, 1.25);
  assert.ok(w.bucket.calls.putConflict >= 1, "the race really happened and was retried");
});

test("worker: library listing pages through R2's list", async () => {
  const w = deploy({ pageSize: 2 });
  for (const n of [1, 2, 3]) await w.api(`/api/books?name=b${n}.txt`, { method: "POST", body: `Book ${n}\n\nSome text for book ${n}.` });
  assert.equal((await (await w.api("/api/books")).json()).books.length, 3);
});

test("worker: chapter audio is made a round at a time after each request, joined in order, logged once", async () => {
  const w = deploy();
  const { book } = await (await w.api("/api/books?name=Long.txt", { method: "POST", body: LONG })).json();
  const est = await (await w.api(`/api/audio/${book.id}/estimate`)).json();
  assert.equal(est.chapters[0].title, "Chapter One");
  const body = JSON.stringify({ chapter: 1, voice: JASPER, speed: 1.25 });
  const r = await w.api(`/api/audio/${book.id}/chapter`, { method: "POST", body });
  assert.equal(r.status, 202);
  const started = await r.json();
  assert.ok(started.total >= 4, `several batches (${started.total})`);
  await w.settle();
  assert.equal(w.or.speech().length, 3, "one round: 3 batches");
  let progress = (await (await w.api(`/api/audio/${book.id}/estimate?speed=1.25&voice=${encodeURIComponent(JASPER)}`)).json()).chapters[0];
  assert.equal(progress.working, true);
  assert.equal(progress.done, 3);
  // The app polls; each poll moves it on.
  for (let i = 0; i < 10 && !progress.ready; i++) {
    await w.settle();
    progress = (await (await w.api(`/api/audio/${book.id}/estimate?speed=1.25&voice=${encodeURIComponent(JASPER)}`)).json()).chapters[0];
  }
  assert.equal(progress.ready, true);
  assert.equal(w.or.speech().length, started.total, "each batch made exactly once");
  const j = await (await w.api(`/api/audio/${book.id}/chapter`, { method: "POST", body })).json();
  assert.equal(j.status, "ready");
  const mp3 = await w.api(`/api/audio/${book.id}/${j.key}.mp3`);
  assert.equal(mp3.headers.get("content-type"), "audio/mpeg");
  const lengths = w.or.speech().map((c) => JSON.parse(c.init.body).input.length);
  assert.equal(await mp3.text(), lengths.map((n) => `[mp3:${JASPER}:1.25:${n}]`).join(""));
  const part = await w.api(`/api/audio/${book.id}/${j.key}.mp3`, { headers: { Range: "bytes=0-4" } });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), "[mp3:");
  assert.ok(![...w.bucket.objects.keys()].some((k) => k.startsWith("audio-parts/")), "parts tidied away");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(w.bucket.objects.get("jobs.json").bytes)), {});
  const spend = await (await w.api("/api/spending")).json();
  assert.equal(spend.recent.length, 1);
  assert.equal(spend.recent[0].status, "made");
  assert.ok(spend.spentToday > 0);
  assert.equal(w.or.speech()[0].init.headers.Authorization, `Bearer ${KEY}`);
  for (const path of ["/api/books", `/api/audio/${book.id}/estimate`, "/api/spending", "/api/speech", "/"]) assert.ok(!(await (await w.api(path)).text()).includes(KEY), path);
  assert.equal((await w.api(`/api/audio/${book.id}/${j.key}.mp3`, { method: "DELETE" })).status, 200);
  assert.equal((await w.api(`/api/audio/${book.id}/${j.key}.mp3`)).status, 404);
});

test("worker: the cron finishes a chapter nobody is polling, in another isolate", async () => {
  const w = deploy();
  const { book } = await (await w.api("/api/books?name=Long.txt", { method: "POST", body: LONG })).json();
  const { key, total } = await (await w.api(`/api/audio/${book.id}/chapter`, { method: "POST", body: JSON.stringify({ chapter: 1 }) })).json();
  await w.settle();
  assert.equal(w.or.speech().length, 3);
  await w.isolate().cron();
  await w.settle();
  assert.equal(w.or.speech().length, total);
  assert.ok(w.bucket.objects.has(`audio/${book.id}/${key}.mp3`));
  // With nothing left to do the cron reads one small file.
  const before = w.bucket.calls.get;
  await w.isolate().cron();
  await w.settle();
  assert.equal(w.bucket.calls.get - before, 1);
});

test("worker: a failed batch fails the chapter once, counts what was made, and can be asked again", async () => {
  const w = deploy();
  let n = 0;
  const ok = w.or.fetchImpl;
  w.or.fetchImpl = async (url, init) => (url.includes("/audio/speech") && ++n === 2 ? new Response(JSON.stringify({ error: { message: "nope" } }), { status: 400 }) : ok(url, init));
  const or = w.or;
  const failing = createWorker({ fetchImpl: (...a) => or.fetchImpl(...a), log: () => {} });
  const api = (path, init = {}) => failing.fetch(new Request(`https://reader.test/r/${SECRET}${path}`, { ...init, headers: { "X-Reader": "1" } }), w.env, { waitUntil: () => {} });
  const { book } = await (await api("/api/books?name=Long.txt", { method: "POST", body: LONG })).json();
  const pending = [];
  const r = await failing.fetch(new Request(`https://reader.test/r/${SECRET}/api/audio/${book.id}/chapter`, { method: "POST", headers: { "X-Reader": "1" }, body: JSON.stringify({ chapter: 1 }) }), w.env, { waitUntil: (p) => pending.push(p) });
  assert.equal(r.status, 202);
  await Promise.all(pending);
  const c = (await (await api(`/api/audio/${book.id}/estimate`)).json()).chapters[0];
  assert.match(c.failed, /./);
  const spend = await (await api("/api/spending")).json();
  assert.equal(spend.recent[0].status, "failed");
  assert.ok(![...w.bucket.objects.keys()].some((k) => k.startsWith("audio-parts/")));
  const again = await (await api(`/api/audio/${book.id}/chapter`, { method: "POST", body: JSON.stringify({ chapter: 1 }) })).json();
  assert.equal(again.status, "failed");
  const fresh = await (await api(`/api/audio/${book.id}/chapter`, { method: "POST", body: JSON.stringify({ chapter: 1 }) })).json();
  assert.equal(fresh.status, "working");
});

test("worker: live speech is cached in R2 by hash, shared by isolates, capped per day", async () => {
  const w = deploy({ env: { AUDIO_DAILY_CAP_USD: "0.001" } });
  const speak = (who, text, voice = HARPER) => who.api("/api/speech", { method: "POST", body: JSON.stringify({ text, voice }) });
  const info = await (await w.api("/api/speech")).json();
  assert.equal(info.enabled, true);
  assert.deepEqual(info.voices, [HARPER, JASPER]);
  assert.equal(info.dailyCap, 0.001);
  const text = "Short and cheap.";
  const r = await speak(w, text);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-cached"), "0");
  assert.equal(await r.text(), `[mp3:${HARPER}:1:${text.length}]`);
  const hash = createHash("sha256").update(JSON.stringify(["microsoft/mai-voice-2.1-flash", HARPER, text])).digest("hex");
  assert.ok(w.bucket.objects.has(`speech/${hash.slice(0, 2)}/${hash}.mp3`), "same key as the Node server, so migrated pieces are found");
  const other = w.isolate();
  const again = await speak(other, text);
  assert.equal(again.headers.get("x-cached"), "1");
  assert.equal(w.or.speech().length, 1);
  const over = await speak(other, "A longer piece of text. ".repeat(20));
  assert.equal(over.status, 402);
  assert.equal((await over.json()).code, "over-cap");
  assert.equal(w.or.speech().length, 1);
  assert.equal((await w.api("/api/speech", { method: "POST", body: JSON.stringify({ text: "x".repeat(30000) }) })).status, 413);
  const none = deploy({ env: { OPENROUTER_API_KEY: "" } });
  assert.equal((await (await none.api("/api/speech", { method: "POST", body: JSON.stringify({ text: "Hi." }) })).json()).code, "disabled");
});
