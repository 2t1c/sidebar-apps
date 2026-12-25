// The fixes from the review before going live: the daily cap under simultaneous requests, refused
// writes around paid audio, requests that can't be parsed, safe deletes, the migration's guard.
// OpenRouter is a fake (no real calls); nothing here reaches Cloudflare.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect } from "node:net";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, APP_DIR } from "../server/app.mjs";
import { createWorker } from "../worker/index.mjs";
import { createFakeR2, createFakeAssets } from "./helpers/fake-r2.mjs";
import SyncModel from "../app/js/sync-model.js";

// The pauses between tries (up to 3 s each) are cut short here.
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, Math.min(ms || 0, 10), ...args);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "golive_secret_0123456789abcdefghijklmn";
const HARPER = "en-US-Harper:MAI-Voice-2.1-Flash";

// A Worker on a fake R2. answer(body, n) → the nth speech call's Response; refuse(key, n) → true to
// refuse the nth write of a key (as R2 does when a key is written too often).
function deploy({ env: extra = {}, answer, refuse = () => false } = {}) {
  const bucket = createFakeR2();
  const put = bucket.put, puts = new Map();
  bucket.put = async (key, ...rest) => {
    const n = (puts.get(key) || 0) + 1;
    puts.set(key, n);
    if (refuse(key, n)) throw new Error("put: Reduce your concurrent request rate for the same object. (10058)");
    return put.call(bucket, key, ...rest);
  };
  const speech = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.includes("/models")) return new Response(JSON.stringify({ data: [{ id: "microsoft/mai-voice-2.1-flash", name: "MAI", pricing: { prompt: "0.000005" }, supported_voices: [HARPER] }] }));
    const body = JSON.parse(init.body);
    speech.push(body);
    return answer ? answer(body, speech.length) : new Response(`[mp3:${body.input.length}]`);
  };
  const env = { BOOKS: bucket, ASSETS: createFakeAssets(APP_DIR), READER_SECRET: SECRET, OPENROUTER_API_KEY: "sk-or-test-never-sent", OPENROUTER_BASE: "https://or.test/api/v1", TZ: "Asia/Saigon", ...extra };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const isolate = () => {
    const worker = createWorker({ fetchImpl, log: () => {} });
    return {
      api: (path, init = {}) => worker.fetch(new Request(`https://reader.test/r/${SECRET}${path}`, { ...init, headers: { "X-Reader": "1", "CF-Connecting-IP": "1.2.3.4", ...(init.headers || {}) } }), env, ctx),
      cron: () => worker.scheduled({ cron: "* * * * *" }, env, ctx),
    };
  };
  const settle = async () => { while (pending.length) await Promise.all(pending.splice(0)); };
  const stored = (key) => JSON.parse(new TextDecoder().decode(bucket.objects.get(key).bytes));
  return { bucket, env, speech, settle, stored, isolate, ...isolate() };
}
const post = (who, path, body) => who.api(path, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
const words = (n) => "word ".repeat(n).trim();
const chapters = (n, size) => Array.from({ length: n }, (_, i) => `Chapter ${["One", "Two", "Three", "Four"][i]}\n\n${`Part ${i} ` + words(size)}.`).join("\n\n");
const spendToday = async (w) => (await (await w.api("/api/spending")).json()).spentToday;
// Every dollar the fake was asked for, at $5 per million characters.
const paid = (w) => Math.round(w.speech.reduce((n, b) => n + b.input.length * 5 / 1e6, 0) * 1e6) / 1e6;

// ── H2 ──
for (const [name, isolates] of [["one isolate", 1], ["four isolates", 4]]) {
  test(`chapters asked for at the same moment can't go over the day's cap together (${name})`, async () => {
    const w = deploy({ env: { AUDIO_DAILY_CAP_USD: "0.05" } });
    const { book } = await (await post(w, "/api/books?name=Four.txt", chapters(4, 1600))).json();
    const est = (await (await w.api(`/api/audio/${book.id}/estimate`)).json()).chapters;
    assert.equal(est.length, 4);
    assert.ok(est.every((c) => c.cost > 0.03 && c.cost < 0.05), JSON.stringify(est.map((c) => c.cost)));
    const who = Array.from({ length: isolates }, () => w.isolate());
    const res = await Promise.all([1, 2, 3, 4].map((chapter, i) => post(who[i % isolates], `/api/audio/${book.id}/chapter`, { chapter })));
    assert.deepEqual(res.map((r) => r.status).sort(), [202, 402, 402, 402]);
    await w.settle();
    for (let i = 0; i < 6; i++) { await w.cron(); await w.settle(); }
    assert.ok(paid(w) <= 0.05, `paid $${paid(w)}`);
    assert.ok(await spendToday(w) <= 0.05);
  });
}

test("live pieces asked for at the same moment in different isolates can't go over the day's cap together", async () => {
  const w = deploy({ env: { AUDIO_DAILY_CAP_USD: "0.002" } });
  const res = await Promise.all(Array.from({ length: 6 }, (_, i) => post(w.isolate(), "/api/speech", { text: `${i} ${words(60)}` })));
  assert.equal(res.filter((r) => r.status === 200).length, 1, JSON.stringify(res.map((r) => r.status)));
  assert.ok(paid(w) <= 0.002, `paid $${paid(w)}`);
});

// ── H4 ──
test("a live piece isn't paid for when its cost can't be written down", async () => {
  const w = deploy({ refuse: (key) => key === "speech-spend.json" });
  const r = await post(w, "/api/speech", { text: "Never written down." });
  assert.ok(r.status >= 500);
  assert.equal(w.speech.length, 0);
});

test("writes refused now and then: every live piece paid for is answered, stored and counted", async () => {
  const w = deploy({ refuse: (key, n) => (key === "speech-spend.json" && n % 2 === 0) || (key.startsWith("speech/") && n === 1) });
  const texts = ["The first piece.", "The second piece.", "The third piece."];
  const res = await Promise.all(texts.map((text) => post(w, "/api/speech", { text })));
  assert.deepEqual(res.map((r) => r.status), [200, 200, 200]);
  assert.equal(w.speech.length, 3);
  assert.equal(await spendToday(w), paid(w));
  assert.equal([...w.bucket.objects.keys()].filter((k) => k.startsWith("speech/")).length, 3);
});

test("a paid live piece that can't be stored is still answered, and counted", async () => {
  const w = deploy({ refuse: (key) => key.startsWith("speech/") });
  const r = await post(w, "/api/speech", { text: "Paid, not stored." });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "[mp3:17]");
  assert.equal(await spendToday(w), paid(w));
});

test("a live piece OpenRouter refused costs nothing; one with no answer stays counted (it may have been billed)", async () => {
  const w = deploy({ answer: () => new Response("{}", { status: 400 }) });
  assert.equal((await post(w, "/api/speech", { text: "Refused." })).status, 502);
  assert.equal(await spendToday(w), 0);
  const x = deploy({ answer: () => { throw new TypeError("connection lost"); } });
  assert.equal((await post(x, "/api/speech", { text: "No answer." })).status, 502);
  assert.equal(await spendToday(x), 0.00005);
});

test("a chapter survives refused writes of jobs.json and its parts: each batch paid once, all of it counted", async () => {
  const w = deploy({ refuse: (key, n) => (key === "jobs.json" && n % 3 === 2) || (key.startsWith("audio-parts/") && n === 1) });
  const { book } = await (await post(w, "/api/books?name=One.txt", chapters(2, 1600))).json();
  const est = (await (await w.api(`/api/audio/${book.id}/estimate`)).json()).chapters[0];
  const { key, total } = await (await post(w, `/api/audio/${book.id}/chapter`, { chapter: 1 })).json();
  await w.settle();
  for (let i = 0; i < 4 && !w.bucket.objects.has(`audio/${book.id}/${key}.mp3`); i++) { await w.cron(); await w.settle(); }
  assert.ok(w.bucket.objects.has(`audio/${book.id}/${key}.mp3`));
  assert.equal(w.speech.length, total);
  assert.equal(await spendToday(w), Math.round(est.cost * 1e6) / 1e6);
});

test("a chapter whose parts can't be stored: what was paid is counted", async () => {
  const w = deploy({ refuse: (key) => key.startsWith("audio-parts/") });
  const { book } = await (await post(w, "/api/books?name=One.txt", chapters(2, 1600))).json();
  await post(w, `/api/audio/${book.id}/chapter`, { chapter: 1 });
  await w.settle();
  assert.ok(w.speech.length > 0);
  assert.ok(await spendToday(w) >= paid(w) * 0.99, `counted $${await spendToday(w)} of $${paid(w)}`);
});

test("a part that was stored but not noted in jobs.json is used, not paid for again", async () => {
  // Every write of jobs.json is refused after the round's claim, so no part is noted.
  let open = false;
  const w = deploy({ refuse: (key, n) => key === "jobs.json" && n > 2 && !open });
  const { book } = await (await post(w, "/api/books?name=One.txt", chapters(2, 1600))).json();
  const { key, total } = await (await post(w, `/api/audio/${book.id}/chapter`, { chapter: 1 })).json();
  await w.settle();
  const first = w.speech.length;
  assert.equal(first, Math.min(3, total));
  assert.equal([...w.bucket.objects.keys()].filter((k) => k.startsWith(`audio-parts/${key}/`)).length, first);
  open = true;
  // The claims lapse (two minutes on), then the cron picks the job up.
  const job = w.stored("jobs.json");
  assert.equal(job[key].status, "working", "a refused write isn't a failed chapter");
  for (const i of Object.keys(job[key].claims)) job[key].claims[i] -= 10 * 60e3;
  await w.bucket.put("jobs.json", JSON.stringify(job));
  for (let i = 0; i < 4; i++) { await w.cron(); await w.settle(); }
  assert.ok(w.bucket.objects.has(`audio/${book.id}/${key}.mp3`));
  assert.equal(w.speech.length, total);
});

test("a failed chapter's spend is recorded once even if the job has to be failed twice", async () => {
  let n = 0;
  const w = deploy({ answer: (body) => (++n === 2 ? new Response("{}", { status: 400 }) : new Response(`[mp3:${body.input.length}]`)), refuse: (key, k) => key === "jobs.json" && k >= 5 && k <= 12 });
  const { book } = await (await post(w, "/api/books?name=One.txt", chapters(2, 1600))).json();
  await post(w, `/api/audio/${book.id}/chapter`, { chapter: 1 });
  await w.settle();
  for (let i = 0; i < 2; i++) { await w.cron(); await w.settle(); }
  const spend = await (await w.api("/api/spending")).json();
  assert.ok(spend.recent.length <= 1);
  assert.ok(spend.spentToday > 0);
});

// ── N4 ──
test("a live piece tried twice, first with no answer (it may have been billed), then refused: it stays counted", async () => {
  const w = deploy({ answer: (body, n) => { if (n === 1) throw new TypeError("connection lost"); return new Response("{}", { status: 400 }); } });
  assert.equal((await post(w, "/api/speech", { text: "No answer." })).status, 502);
  assert.equal(w.speech.length, 2);
  assert.equal(await spendToday(w), 0.00005);
});

test("a failed chapter counts a batch that got no answer before it was refused", async () => {
  const tries = new Map();
  const w = deploy({ answer: (body) => {
    const n = (tries.get(body.input) || 0) + 1;
    tries.set(body.input, n);
    if (tries.size === 1 && n === 1) throw new TypeError("connection lost");
    return new Response("{}", { status: 400 });
  } });
  const { book } = await (await post(w, "/api/books?name=One.txt", chapters(2, 1600))).json();
  const { total } = await (await post(w, `/api/audio/${book.id}/chapter`, { chapter: 1 })).json();
  await w.settle();
  const spend = await (await w.api("/api/spending")).json();
  assert.equal(spend.recent[0].status, "failed");
  assert.equal(spend.recent[0].part, 1 / total);
});

test("a failed chapter counts a part that was stored though noting it in jobs.json was refused", async () => {
  let refused = false;
  const w = deploy({
    answer: async (body, n) => { if (n !== 2) return new Response(`[mp3:${body.input.length}]`); await new Promise((r) => realTimeout(r, 500)); refused = false; return new Response("{}", { status: 400 }); },
    refuse: (key) => { if (key.startsWith("audio-parts/")) refused = true; return key === "jobs.json" && refused; },
  });
  const { book } = await (await post(w, "/api/books?name=One.txt", chapters(2, 1600))).json();
  const { total } = await (await post(w, `/api/audio/${book.id}/chapter`, { chapter: 1 })).json();
  await w.settle();
  const spend = await (await w.api("/api/spending")).json();
  assert.equal(spend.recent[0].status, "failed");
  const paidParts = w.speech.length - 1;
  assert.ok(paidParts >= 1);
  assert.ok(Math.abs(spend.recent[0].part - paidParts / total) < 1e-9, `${spend.recent[0].part} of ${paidParts}/${total}`);
});

// ── H5 ──
test("Node: a request that can't be parsed gets 400 and the server keeps running", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "reader-golive-"));
  const handler = createApp({ secret: SECRET, dataDir, log: () => {} });
  const lost = [];
  const server = createServer((req, res) => { handler(req, res).catch((error) => { lost.push(error); res.destroy(); }); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const raw = (text) => new Promise((done) => { let out = ""; const s = connect(port, "127.0.0.1", () => s.end(text)); s.on("data", (d) => (out += d)); s.on("close", () => done(out)); s.on("error", () => done(out)); });
  try {
    for (const first of ["GET // HTTP/1.1", "TRACE / HTTP/1.1", "GET http://[ HTTP/1.1"]) {
      const out = await raw(`${first}\r\nHost: x\r\nConnection: close\r\n\r\n`);
      assert.match(out, /^HTTP\/1\.1 400 /, first);
      assert.match(out, /noindex/i, first);
    }
    assert.deepEqual(lost, []);
    assert.equal((await fetch(`http://127.0.0.1:${port}/robots.txt`)).status, 200);
  } finally { server.close(); rmSync(dataDir, { recursive: true, force: true }); }
});

// ── L4 ──
test("dot files in app/ are never served (Node and Worker); the Worker's upload leaves them out", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "reader-golive-"));
  const server = createServer(createApp({ secret: SECRET, dataDir, log: () => {} }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const w = deploy();
  try {
    for (const path of ["/.assetsignore", "/%2eassetsignore", "/js/.omc/state/subagent-tracking.json", "/js/%2Eomc/state/subagent-tracking.json"]) {
      assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/r/${SECRET}${path}`)).status, 404, path);
      assert.equal((await w.api(path)).status, 404, path);
    }
    assert.equal((await w.api("/js/app.js")).status, 200);
  } finally { server.close(); rmSync(dataDir, { recursive: true, force: true }); }
  assert.match(readFileSync(join(APP_DIR, ".assetsignore"), "utf8"), /^\.\*$/m);
  for (const f of [".gitignore", ".dockerignore"]) assert.match(readFileSync(join(ROOT, f), "utf8"), /^logs\/?$/m, f);
});

// ── H1, L6, N7 ──
test("wrangler.toml: request addresses stay out of the logs, no preview addresses", () => {
  const toml = readFileSync(join(ROOT, "wrangler.toml"), "utf8");
  assert.match(toml.split(/^\[/m)[0], /^preview_urls = false/m);
  assert.match(toml, /^\[observability\]\nenabled = false$/m);
  assert.doesNotMatch(toml, /^enabled = true/m);
  assert.match(toml, /^\[observability\.logs\]\n(?:(?!\[).*\n)*invocation_logs = false/m);
  assert.match(toml, /^\[observability\.traces\]\n(?:(?!\[).*\n)*enabled = false/m);
});

// ── M1 ──
test("a device that couldn't read its upload deletes it only if nobody else has read it", async () => {
  const w = deploy();
  const up = async (name) => (await (await post(w, `/api/books?name=${name}`, `not really an epub ${name}`)).json()).book;
  const unread = await up("Unread.epub"), read = await up("Read.epub");
  await w.api(`/api/books/${read.id}/text`, { method: "PUT", body: JSON.stringify({ title: "Read", paragraphs: ["One.", "Two."] }) });
  await post(w, "/api/sync", { ops: [{ book: read.id, field: "highlight", value: { id: "h1", index: 0, start: 0, end: 3, quote: "One", color: "green" }, updatedAt: 5, device: "edge" }] });
  assert.equal((await w.api(`/api/books/${unread.id}?unread=1`, { method: "DELETE" })).status, 200);
  assert.equal((await w.api(`/api/books/${unread.id}`)).status, 404);
  assert.equal((await w.api(`/api/books/${read.id}?unread=1`, { method: "DELETE" })).status, 409);
  assert.equal((await (await w.api(`/api/books/${read.id}/text`)).json()).paragraphs.length, 2);
  assert.ok((await (await post(w, "/api/sync", { ops: [] })).json()).books[read.id].highlights.h1);
  assert.equal((await w.api(`/api/books/${read.id}`, { method: "DELETE" })).status, 200, "deleting it on purpose still works");
  // The app asks for that kind of delete.
  assert.match(readFileSync(join(APP_DIR, "js", "net.js"), "utf8"), /removeFromServer\(meta\.id, \{ unread: true \}\)/);
});

// ── L2 ──
test("a Markdown file with nothing to read isn't left in the library", async () => {
  const w = deploy();
  const r = await post(w, "/api/books?name=code.md", "```js\nconst a = 1;\n```\n");
  assert.equal(r.status, 400);
  assert.deepEqual((await (await w.api("/api/books")).json()).books, []);
  assert.equal(w.bucket.objects.size, 0);
});

// ── L3 ──
test("sync ids that name an object's own machinery are refused", async () => {
  const w = deploy();
  const op = (book, field = "progress", value = { index: 1, charIndex: 0 }) => ({ book, field, value, updatedAt: 9e15, device: "x" });
  const mark = (id) => ({ id, index: 1, charIndex: 0 });
  await post(w, "/api/sync", JSON.stringify({ ops: [op("__proto__"), op("constructor"), op("toString"), op("a b"), op(""),
    op("b0123456789abcdef", "bookmark", mark("__proto__")), op("b0123456789abcdef", "bookmark", { id: "constructor", deleted: true }),
    op("b0123456789abcdef", "highlight", { id: "constructor", deleted: true })] }));
  assert.equal({}.progress, undefined);
  assert.equal(Object.prototype.bookmarks, undefined);
  const good = { ...op("b0123456789abcdef"), updatedAt: 5 };
  const { books } = await (await post(w, "/api/sync", { ops: [good] })).json();
  assert.deepEqual(Object.keys(books), ["b0123456789abcdef"]);
  assert.equal(books.b0123456789abcdef.progress.value.index, 1);
  assert.deepEqual(books.b0123456789abcdef.bookmarks, {});
  // A server's answer can't do it to a device either.
  const merged = SyncModel.merge({}, JSON.parse('{"__proto__":{"bookmarks":{},"rate":{"value":2,"updatedAt":9}}}'));
  assert.equal({}.rate, undefined);
  assert.equal(merged.rate, undefined);
});

// ── M4 ──
// `npx` is a stand-in that writes down what it was asked, and answers for the bucket.
function migrate(args, { state = "missing", env = {}, withData = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "reader-migrate-"));
  const data = join(dir, "data"), bin = join(dir, "bin"), log = join(dir, "npx.log");
  mkdirSync(join(data, "books", "b1"), { recursive: true }); mkdirSync(bin);
  writeFileSync(join(data, "state.json"), "{}"); writeFileSync(join(data, "books", "b1", "meta.json"), "{}");
  writeFileSync(log, "");
  writeFileSync(join(bin, "npx"), `#!/bin/sh
echo "$@ secret=[$READER_SECRET$OPENROUTER_API_KEY]" >> "${log}"
case "$*" in
  *"object get"*) ${{ there: "echo '{}'; exit 0", missing: "echo 'X [ERROR] The specified key does not exist.' >&2; exit 1", offline: "echo 'X [ERROR] fetch failed' >&2; exit 1" }[state]} ;;
esac
exit 0
`);
  chmodSync(join(bin, "npx"), 0o755);
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "migrate-to-r2.mjs"), ...args], { cwd: dir, encoding: "utf8", env: { PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin`, READER_SECRET: "s3cret", OPENROUTER_API_KEY: "k3y", ...env } });
  const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
  rmSync(dir, { recursive: true, force: true });
  return { status: r.status, out: r.stdout + r.stderr, calls, puts: calls.filter((c) => c.includes("object put")), gets: calls.filter((c) => c.includes("object get")) };
}
test("the migration refuses a bucket that already has state.json, unless --overwrite", () => {
  const first = migrate(["--go"]);
  assert.equal(first.status, 0, first.out);
  assert.equal(first.puts.length, 2);
  assert.ok(first.gets.length === 1 && first.gets[0].includes("--remote") && first.gets[0].includes("--no-install"));
  assert.ok(first.calls.every((c) => c.endsWith("secret=[]")), "wrangler isn't handed the Reader's secrets");
  const again = migrate(["--go"], { state: "there" });
  assert.equal(again.status, 1);
  assert.equal(again.puts.length, 0);
  assert.match(again.out, /--overwrite/);
  const forced = migrate(["--go", "--overwrite"], { state: "there" });
  assert.equal(forced.status, 0);
  assert.equal(forced.puts.length, 2);
  // Not knowing is a refusal too.
  const unsure = migrate(["--go"], { state: "offline" });
  assert.equal(unsure.status, 1);
  assert.equal(unsure.puts.length, 0);
  assert.equal(migrate([]).calls.length, 0, "the dry run asks nothing");
});
test("the migration copies DATA_DIR, as the server uses it; --data wins", () => {
  const dir = mkdtempSync(join(tmpdir(), "reader-migrate-data-"));
  writeFileSync(join(dir, "state.json"), "{}"); writeFileSync(join(dir, "spend.json"), "[]"); writeFileSync(join(dir, "jobs.json"), "{}");
  try {
    assert.match(migrate([], { env: { DATA_DIR: dir } }).out, /^3 files/);
    assert.match(migrate(["--data", "./data"], { env: { DATA_DIR: dir } }).out, /^2 files/);
    assert.match(migrate([]).out, /^2 files/);
    assert.match(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts["migrate:r2"], /--env-file-if-exists=\.env/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.ok(!existsSync(dir));
});
