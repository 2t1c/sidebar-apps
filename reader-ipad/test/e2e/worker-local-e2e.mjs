// The Worker, run by a purely local `wrangler dev` (workerd and a local R2 in a temp folder; a throwaway
// secret; OpenRouter faked on this Mac). What logs/cloudflare-port-report.md listed as "Not tried on
// Cloudflare itself", as far as this Mac can show it: uploads by hash through the real DigestStream and
// FixedLengthStream, a realistic-size book, pictures read in ranges, conditional writes on R2, articles,
// sync, the app's files through ASSETS, the cron route and the audio rounds. Nothing goes to Cloudflare.
// Run: npm run e2e:worker
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { root, sleep, pick, newSecret, fakeOpenRouter, startNode, startWorker, makeEpub, para, checker } from "./helpers.mjs";
const require = createRequire(import.meta.url);
const BookModel = require("../../app/shared/book-model.js");

const c = checker();
const tmp = mkdtempSync(join(tmpdir(), "reader-worker-"));
const secret = newSecret(), port = pick(24600, 80), inspectorPort = pick(24700, 80);
const or = await fakeOpenRouter();
let worker = null, probe = null, passed = 0, failed = 0;
const ok = (label, pass, detail) => { c.check(label, pass, detail); pass ? passed++ : failed++; };
const origin = `http://127.0.0.1:${port}`, base = `${origin}/r/${secret}/`;
const api = (path, init = {}) => fetch(base + path, { ...init, headers: { "X-Reader": "1", ...(init.headers || {}) } });
const json = async (path, body, method = "POST") => { const r = await api(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => null) }; };
const sha = (b) => createHash("sha256").update(b).digest("hex");

try {
  worker = await startWorker({ secret, port, inspectorPort, dir: mkdtempSync(join(tmp, "w-")), openrouter: or.base });

  // ── Only under the secret path ──
  const codes = await Promise.all([`${origin}/`, `${origin}/index.html`, `${origin}/js/app.js`, `${origin}/r/${secret.slice(0, -2)}xx/`, `${origin}/r/${secret.slice(0, -2)}xx/api/books`, `${origin}/r/`].map((u) => fetch(u)));
  ok("outside the secret path (and with a wrong secret) everything is a plain 404 with noindex", codes.every((r) => r.status === 404 && /noindex/.test(r.headers.get("x-robots-tag") || "")) && (await codes[3].text()) === "Not found", codes.map((r) => [r.status, r.headers.get("x-robots-tag")]));
  ok("robots.txt disallows everything", /Disallow: \//.test(await (await fetch(`${origin}/robots.txt`)).text()));
  const noHeader = await fetch(`${base}api/sync`, { method: "POST", body: "{}" });
  ok("a change without the X-Reader header is refused", noHeader.status === 403);

  // ── Assets ──
  const page = await fetch(base);
  const html = await page.text();
  ok("the app's page comes from ASSETS with the same headers (CSP, no-referrer, noindex, no-cache)", page.status === 200 && /id="library-view"/.test(html) && /default-src 'self'/.test(page.headers.get("content-security-policy")) && page.headers.get("referrer-policy") === "no-referrer" && /noindex/.test(page.headers.get("x-robots-tag")) && page.headers.get("cache-control") === "no-cache", [page.status, Object.fromEntries(page.headers)]);
  const shell = [...readFileSync(join(root, "app", "sw.js"), "utf8").match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const missing = [];
  for (const f of shell) { const r = await fetch(base + f); const b = Buffer.from(await r.arrayBuffer()); const want = readFileSync(join(root, "app", f === "./" ? "index.html" : f)); if (r.status !== 200 || !b.equals(want)) missing.push(`${f} ${r.status}`); }
  ok(`every file the app caches (${shell.length}) is served, byte for byte`, missing.length === 0, missing);
  const types = {};
  for (const [f, type] of [["js/app.js", "text/javascript"], ["css/app.css", "text/css"], ["manifest.webmanifest", "application/manifest+json"], ["icons/icon-192.png", "image/png"], ["shared/fonts/spectral-400-normal-latin.woff2", "font/woff2"], ["shared/vendor/pdfjs/pdf.worker.min.mjs", "text/javascript"]]) types[f] = [(await fetch(base + f)).headers.get("content-type"), type];
  ok("with the right types", Object.values(types).every(([got, want]) => String(got).startsWith(want)), types);
  const none = await Promise.all(["nope.js", "../server/app.mjs", "..%2f..%2fpackage.json", "js/", ".assetsignore", "js/.omc/state/subagent-tracking.json"].map((f) => fetch(base + f)));
  ok("a file that isn't in app/ is a 404", none.every((r) => r.status === 404), none.map((r) => r.status));

  // ── A realistic book: about 55 MB, 30 pictures ──
  const epub = makeEpub(join(tmp, "Big.epub"), { title: "A long book", author: "Test Author", chapters: 30, paras: 230, pictures: 30, pictureKb: 1800 });
  const bytes = readFileSync(epub);
  let at = Date.now();
  const up = await api(`api/books?name=${encodeURIComponent("Big book.epub")}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: bytes });
  const { book } = await up.json();
  ok(`a ${Math.round(bytes.length / 1e6)} MB EPUB uploads (streamed through DigestStream and FixedLengthStream) and is named by its SHA-256`, up.status === 201 && book.id === `b${sha(bytes).slice(0, 16)}` && book.size === bytes.length && book.file === true && bytes.length > 40e6, { status: up.status, book, size: bytes.length });
  console.log(`  (${Date.now() - at} ms)`);
  const again = await api(`api/books?name=other.epub`, { method: "POST", body: bytes });
  const againData = await again.json();
  ok("the same file again is the same book", again.status === 200 && againData.existing && againData.book.id === book.id && (await (await api("api/books")).json()).books.length === 1);
  const whole = Buffer.from(await (await api(`api/books/${book.id}/file`)).arrayBuffer());
  ok("the stored file is byte-identical", sha(whole) === sha(bytes));
  const chunked = await new Promise((resolve, reject) => {
    const req = httpRequest(`${base}api/books?name=chunked.txt`, { method: "POST", headers: { "X-Reader": "1", "Transfer-Encoding": "chunked" } }, (res) => { let d = ""; res.on("data", (x) => (d += x)); res.on("end", () => resolve({ status: res.statusCode, data: JSON.parse(d) })); });
    req.on("error", reject); req.write("Hello there. "); setTimeout(() => req.end("This came in pieces.\n\nSecond paragraph."), 60);
  });
  ok("an upload without Content-Length works too", chunked.status === 201 && chunked.data.book.count === 2, chunked);
  const tooBig = await new Promise((resolve) => {
    const req = httpRequest(`${base}api/books?name=big.epub`, { method: "POST", headers: { "X-Reader": "1", "Content-Length": String(96e6) } }, (res) => { resolve(res.statusCode); res.resume(); });
    req.on("error", () => resolve(0)); req.end(Buffer.alloc(96e6)); // all of it: wrangler dev holds an answer back until the body is read
  });
  ok("an upload over 95 MB is refused up front (413)", tooBig === 413, tooBig);

  // ── Text: about what Napoleon's is (2.5 MB) ──
  const paragraphs = Array.from({ length: 10500 }, (_, i) => `${i} ${para(i + 1, 4)}`);
  const text = { paragraphs, levels: [[0, 1]], toc: Array.from({ length: 30 }, (_, i) => ({ title: `Chapter ${i + 1}`, index: i * 233, level: 1 })), skips: [], figures: [{ before: 3, src: "OEBPS/images/pic0.png", alt: "" }], links: [], notes: [], anchors: {}, noteTexts: {}, cover: "OEBPS/images/cover.png", title: "A long book", author: "Test Author", lang: "en" };
  const putText = await json(`api/books/${book.id}/text`, text, "PUT");
  const back = await (await api(`api/books/${book.id}/text`)).json();
  ok(`the text (${(JSON.stringify(text).length / 1e6).toFixed(1)} MB) is saved and read back the same`, putText.status === 200 && putText.data.book.count === 10500 && JSON.stringify(back.paragraphs) === JSON.stringify(paragraphs) && putText.data.book.textAt > 0, putText.data && putText.data.book && putText.data.book.count);
  const older = await json(`api/books/${book.id}/text`, { ...text, paragraphs: ["old"], textAt: 5 }, "PUT");
  ok("an older text doesn't replace it", older.data.book.older === true && (await (await api(`api/books/${book.id}`)).json()).book.count === 10500);

  // ── Pictures out of the stored zip, and sent ones ──
  const entries = BookModel.zipEntries(new Uint8Array(bytes));
  const { inflateRawSync } = require("node:zlib");
  let same = 0;
  at = Date.now();
  for (const name of ["OEBPS/images/cover.png", "OEBPS/images/pic0.png", "OEBPS/images/pic17.png", "OEBPS/images/pic29.png"]) {
    const want = Buffer.from(await BookModel.zipRead(new Uint8Array(bytes), BookModel.findEntry(entries, name), (b) => inflateRawSync(b)));
    const r = await api(`api/books/${book.id}/image?path=${encodeURIComponent(name)}`);
    if (r.status === 200 && r.headers.get("content-type") === "image/png" && /sandbox/.test(r.headers.get("content-security-policy") || "") && Buffer.from(await r.arrayBuffer()).equals(want)) same++;
  }
  ok("pictures come out of the stored EPUB byte for byte (DecompressionStream), sandboxed", same === 4, same);
  console.log(`  (${Date.now() - at} ms for 4 pictures of about 1.8 MB)`);
  const miss = await api(`api/books/${book.id}/image?path=${encodeURIComponent("OEBPS/images/none.png")}`);
  ok("a picture that isn't there is a 404", miss.status === 404);
  const textOnly = await json("api/books/text", { paragraphs: ["Only text.", "No file."], title: "Text only", author: "A", kind: "epub", fileName: "Text only.epub", cover: "c.png", figures: [], textAt: 7 });
  const pngBytes = Buffer.from(await BookModel.zipRead(new Uint8Array(bytes), BookModel.findEntry(entries, "OEBPS/images/cover.png"), (b) => inflateRawSync(b)));
  const putPic = await api(`api/books/${textOnly.data.book.id}/image?path=c.png`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: pngBytes });
  const gotPic = Buffer.from(await (await api(`api/books/${textOnly.data.book.id}/image?path=c.png`)).arrayBuffer());
  ok("a book sent as its text gets its pictures sent and served", textOnly.status === 201 && putPic.status === 201 && gotPic.equals(pngBytes) && (await (await api(`api/books/${textOnly.data.book.id}`)).json()).book.hasFile === false);

  // ── Ranges and ETags ──
  const f = `api/books/${book.id}/file`;
  const r1 = await api(f, { headers: { Range: "bytes=100-199" } }), r2 = await api(f, { headers: { Range: "bytes=-50" } }), r3 = await api(f, { headers: { Range: `bytes=${bytes.length - 10}-` } }), r4 = await api(f, { headers: { Range: `bytes=${bytes.length + 5}-` } });
  const b1 = Buffer.from(await r1.arrayBuffer()), b2 = Buffer.from(await r2.arrayBuffer()), b3 = Buffer.from(await r3.arrayBuffer());
  ok("byte ranges: first-last, the last N, from N, and past the end (416)", r1.status === 206 && b1.equals(bytes.subarray(100, 200)) && r1.headers.get("content-range") === `bytes 100-199/${bytes.length}` && r2.status === 206 && b2.equals(bytes.subarray(-50)) && r3.status === 206 && b3.equals(bytes.subarray(-10)) && r4.status === 416, [r1.status, r2.status, r3.status, r4.status, r1.headers.get("content-range")]);
  const head = await api(f, { method: "HEAD" });
  const etag = head.headers.get("etag");
  const not = await api(f, { headers: { "If-None-Match": etag } });
  ok("HEAD and If-None-Match (304)", head.status === 200 && !!etag && not.status === 304, [head.status, etag, not.status, head.headers.get("content-length")]);

  // ── Markdown and plain text, read by the Worker ──
  const md = "# Notes\n\nSome **bold** words.\n\n## Two\n\n- a point\n- another point\n";
  const mdUp = await (await api("api/books?name=Notes.md", { method: "POST", body: md })).json();
  const mdText = await (await api(`api/books/${mdUp.book.id}/text`)).json();
  ok("a .md file is read as Markdown", JSON.stringify(mdText.paragraphs) === JSON.stringify(BookModel.markdownBook(md).paragraphs) && mdUp.book.kind === "txt", mdText.paragraphs);

  // ── Sync ──
  const op = (field, value, updatedAt, device = "phone-1") => ({ book: book.id, field, value, updatedAt, device });
  const s1 = await json("api/sync", { ops: [op("progress", { index: 12, charIndex: 3 }, 100), op("archived", true, 100), op("bookmark", { id: "m1", index: 4, charIndex: 0, snippet: "x" }, 100), op("highlight", { id: "h1", index: 2, start: 0, end: 5, quote: "hello", color: "green", note: "" }, 100)] });
  const s2 = await json("api/sync", { ops: [op("progress", { index: 1, charIndex: 0 }, 50, "edge-1")] });
  const st = s2.data.books[book.id];
  ok("sync: place, archived, bookmark and highlight stored; an older change doesn't win", s1.status === 200 && st.progress.value.index === 12 && st.archived.value === true && st.bookmarks.m1 && st.highlights.h1.color === "green", st);
  await Promise.all(Array.from({ length: 24 }, (_, i) => json("api/sync", { ops: [op("bookmark", { id: `c${i}`, index: i, charIndex: 0, snippet: "" }, 200 + i, `d${i}`)] })));
  const all = (await json("api/sync", { ops: [] })).data.books[book.id].bookmarks;
  ok("24 devices syncing at once lose nothing", Array.from({ length: 24 }, (_, i) => `c${i}`).every((id) => all[id]), Object.keys(all).length);

  // ── Articles ──
  const art = { id: "artabc12345", source: "web", rich: true, url: "https://example.com/a", title: "An article", site: "example.com", lang: "en", paragraphs: ["One.", "Two."], levels: [], links: [], figures: [{ before: 1, src: "img0", alt: "" }], savedAt: 1000 };
  const a1 = await json(`api/articles/${art.id}`, art, "PUT");
  const aPic = await api(`api/articles/${art.id}/images/img0`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: pngBytes });
  const aGot = await api(`api/articles/${art.id}/images/img0`);
  const aBytes = Buffer.from(await aGot.arrayBuffer());
  const a2 = await json(`api/articles/${art.id}`, { ...art, savedAt: 900 }, "PUT");
  const listed = (await (await api("api/books")).json()).articles;
  ok("articles: created, its picture stored and served, an older copy refused, listed", a1.status === 201 && aPic.status === 201 && aBytes.equals(pngBytes) && a2.data.status === "older" && listed.length === 1, [a1, aPic.status, a2.data]);
  const svg = await json(`api/articles/${art.id}`, { ...art, savedAt: 2000 }, "PUT");
  const svgPut = await api(`api/articles/${art.id}/images/img0`, { method: "PUT", headers: { "Content-Type": "image/svg+xml" }, body: "<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>" });
  const svgGet = await api(`api/articles/${art.id}/images/img0`);
  ok("a newer copy drops the old pictures; an SVG is served sandboxed", svg.data.status === "replaced" && svgPut.status === 201 && /sandbox/.test(svgGet.headers.get("content-security-policy")), [svg.data.status, svgPut.status]);
  const del = await api(`api/articles/${art.id}`, { method: "DELETE" });
  ok("deleting an article removes it and its pictures", del.status === 200 && (await api(`api/articles/${art.id}/images/img0`)).status === 404 && (await (await api("api/articles")).json()).articles.length === 0);

  // ── Audio through the fake OpenRouter: a chapter in rounds, live speech cached, the caps ──
  const small = await (await api("api/books?name=Small.md", { method: "POST", body: ["# Chapter one", ...Array.from({ length: 40 }, (_, i) => para(i + 500, 6)), "# Chapter two", para(900, 6)].join("\n\n") })).json();
  const est = await (await api(`api/audio/${small.book.id}/estimate`)).json();
  const gen = await json(`api/audio/${small.book.id}/chapter`, { chapter: est.chapters[0].number, voice: est.voice, speed: est.speed });
  let done = null;
  for (let i = 0; i < 40 && !done; i++) { await sleep(500); const e = await (await api(`api/audio/${small.book.id}/estimate?voice=${encodeURIComponent(est.voice)}&speed=${est.speed}`)).json(); done = e.chapters.find((x) => x.ready) || (e.chapters.find((x) => x.failed) ? { failed: e.chapters[0].failed } : null); }
  const mp3 = done && done.key ? await api(`api/audio/${small.book.id}/${done.key}.mp3`, { headers: { Range: "bytes=0-99" } }) : null;
  ok("a chapter of audio is made in rounds after each poll and served in ranges (fake OpenRouter)", gen.status === 202 && !!done && !done.failed && mp3.status === 206 && (await mp3.arrayBuffer()).byteLength === 100, { gen, done });
  const sp1 = await api("api/speech", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "A short piece to read.", voice: est.voice }) });
  const sp2 = await api("api/speech", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "A short piece to read.", voice: est.voice }) });
  ok("live speech: made once, then from R2; the spend is counted", sp1.status === 200 && sp1.headers.get("x-cached") === "0" && sp2.headers.get("x-cached") === "1" && Number(sp2.headers.get("x-spent-today")) > 0, [sp1.status, sp2.headers.get("x-cached")]);
  const cron = await fetch(`${origin}/cdn-cgi/local/scheduled`);
  ok("the cron handler runs", cron.status === 200, cron.status);
  ok("the OpenRouter key never appears in an answer", !JSON.stringify([est, await (await api("api/spending")).json(), await (await api("api/speech")).json()]).includes("sk-or"));

  // ── Deleting a book ──
  const gone = await api(`api/books/${book.id}`, { method: "DELETE" });
  const after = await Promise.all([api(`api/books/${book.id}`), api(`api/books/${book.id}/file`), api(`api/books/${book.id}/text`)]);
  ok("deleting a book removes its file, text and synced state", gone.status === 200 && after.every((r) => r.status === 404) && !(await json("api/sync", { ops: [] })).data.books[book.id]);

  // ── The storage layer on its own: two writers that don't share a queue, so R2's onlyIf decides ──
  const probeDir = mkdtempSync(join(tmp, "p-"));
  const probeMain = join(probeDir, "probe.mjs");
  writeFileSync(probeMain, `import { createStore } from ${JSON.stringify(join(root, "server", "lib", "store.mjs"))};
export default { async fetch(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/ready") return new Response("ok");
  const a = createStore(env.BOOKS), b = createStore(env.BOOKS);
  await a.writeJson("n.json", { n: 0, seen: [] });
  let runs = 0;
  const add = (s, tag) => s.update("n.json", (d) => { runs++; d.n++; d.seen.push(tag); }, { n: 0, seen: [] });
  const errors = [];
  await Promise.all(Array.from({ length: 16 }, (_, i) => add(i % 2 ? a : b, i).catch((e) => errors.push(e.message))));
  const end = await a.readJson("n.json", null);
  const first = await env.BOOKS.put("e", "1");
  const stale = await env.BOOKS.put("e", "2", { onlyIf: { etagMatches: "not-the-etag" } });
  const fine = await env.BOOKS.put("e", "3", { onlyIf: { etagMatches: first.etag } });
  const born = await Promise.all(Array.from({ length: 8 }, (_, i) => env.BOOKS.put("born", String(i), { onlyIf: { etagDoesNotMatch: "*" } })));
  for (let i = 0; i < 1100; i += 50) await Promise.all(Array.from({ length: 50 }, (_, k) => env.BOOKS.put("many/" + (i + k), "x")));
  const keys = (await a.keys("many/")).length;
  await a.removePrefix("many/");
  await a.put("tmp/x", new Blob(["hello world"]).stream(), { size: 11 });
  await a.move("tmp/x", "kept/x");
  return Response.json({ n: end.n, seen: end.seen.length, runs, errors, stale: stale === null, fine: !!fine, born: born.filter(Boolean).length, keys, left: (await a.keys("many/")).length,
    moved: new TextDecoder().decode(await a.bytes("kept/x")), tmp: await a.head("tmp/x"), range: new TextDecoder().decode(await a.range("kept/x", 6, 5)) });
} };`);
  probe = await startWorker({ secret: newSecret(), port: port + 100, inspectorPort: inspectorPort + 100, dir: probeDir, main: probeMain, wait: "/ready" });
  const p = await (await fetch(`http://127.0.0.1:${port + 100}/run`)).json();
  ok("R2's onlyIf: 16 changes from two writers that don't know of each other all land, after real conflicts and retries", p.n === 16 && p.seen === 16 && p.runs > 16 && !p.errors.length && p.stale && p.fine, p);
  ok("only one of eight first writes of a file lands", p.born === 1, p.born);
  ok("listing past R2's 1,000-key page, deleting a prefix, moving and reading a range", p.keys === 1100 && p.left === 0 && p.moved === "hello world" && p.tmp === null && p.range === "world", p);

  // ── Moving over: a Node server's data folder, copied key for key into the (local) bucket, the way
  // scripts/migrate-to-r2.mjs --go does it on Cloudflare, opens on the Worker with everything in place ──
  await probe.stop(); probe = null;
  const dataDir = join(tmp, "node-data"), moveDir = mkdtempSync(join(tmp, "m-")), moveSecret = newSecret(), nodePort = port + 200;
  const node = await startNode({ secret: moveSecret, port: nodePort, dataDir });
  const nodeApi = `http://127.0.0.1:${nodePort}/r/${moveSecret}/api/`;
  const post = (path, body, method = "POST") => fetch(nodeApi + path, { method, headers: { "X-Reader": "1" }, body }).then((r) => r.json());
  const small2 = makeEpub(join(tmp, "Small.epub"), { title: "Small", author: "A", chapters: 2, paras: 4, pictures: 1 });
  const mv = (await post("books?name=Small.epub", readFileSync(small2))).book;
  await post(`books/${mv.id}/text`, JSON.stringify({ paragraphs: ["One.", "Two."], title: "Small", author: "A" }), "PUT");
  await post("sync", JSON.stringify({ ops: [{ book: mv.id, field: "progress", value: { index: 1, charIndex: 2 }, updatedAt: 9, device: "ipad-1" }] }));
  await post("articles/artmove12345", JSON.stringify({ ...art, id: "artmove12345" }), "PUT");
  await fetch(`${nodeApi}articles/artmove12345/images/img0`, { method: "PUT", headers: { "X-Reader": "1", "Content-Type": "image/png" }, body: pngBytes });
  await node.stop();
  // The same list and content types as the script's dry run prints; only `--remote` becomes `--local`.
  const dry = execFileSync(process.execPath, [join(root, "scripts", "migrate-to-r2.mjs"), "--data", dataDir], { encoding: "utf8" });
  const keys = [...dry.matchAll(/^  (\S+)  [\d.]+ MB$/gm)].map((m) => m[1]);
  let moved = await startWorker({ secret: moveSecret, port: port + 300, inspectorPort: inspectorPort + 200, dir: moveDir });
  await moved.stop();
  for (const k of keys) execFileSync(process.execPath, [join(root, "node_modules", "wrangler", "bin", "wrangler.js"), "r2", "object", "put", `reader-ipad/${k}`, "--file", join(dataDir, k), "--local", "--config", join(moveDir, "wrangler.toml"), "--persist-to", join(moveDir, "state")],
    { cwd: moveDir, stdio: "ignore", env: { PATH: process.env.PATH, HOME: join(moveDir, "home"), CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_SEND_ERROR_REPORTS: "false", HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost" } });
  probe = moved = await startWorker({ secret: moveSecret, port: port + 300, inspectorPort: inspectorPort + 200, dir: moveDir });
  const mBase = `http://127.0.0.1:${port + 300}/r/${moveSecret}/api/`;
  const mBooks = await (await fetch(`${mBase}books`)).json();
  const mFile = Buffer.from(await (await fetch(`${mBase}books/${mv.id}/file`)).arrayBuffer());
  const mText = await (await fetch(`${mBase}books/${mv.id}/text`)).json();
  const mState = (await (await fetch(`${mBase}sync`, { method: "POST", headers: { "X-Reader": "1" }, body: '{"ops":[]}' })).json()).books[mv.id];
  const mPic = await fetch(`${mBase}articles/artmove12345/images/img0`);
  ok(`a Node data folder (${keys.length} files) copied key for key opens on the Worker: book, file, text, place, article and its picture`, mBooks.books.length === 1 && mBooks.articles.length === 1 && mFile.equals(readFileSync(small2)) && mText.paragraphs.length === 2 && mState.progress.value.index === 1 && mPic.status === 200 && mPic.headers.get("content-type") === "image/png" && Buffer.from(await mPic.arrayBuffer()).equals(pngBytes), { keys, mBooks, mState, pic: [mPic.status, mPic.headers.get("content-type")] });

  const noise = worker.log.join("").split("\n").filter((l) => /error|exception/i.test(l) && !/ 4\d\d | 416/.test(l));
  ok("no errors in the Worker's log", noise.length === 0, noise.slice(0, 5));
} catch (error) {
  failed++;
  console.log(`✘ ${error.message}`);
  if (worker) console.log(worker.log.join("").slice(-2500));
} finally {
  if (worker) await worker.stop();
  if (probe) await probe.stop();
  or.close();
  rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed (local wrangler dev; nothing on Cloudflare)`);
  process.exit(failed ? 1 : 0);
}
