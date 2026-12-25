// End-to-end: the real server and the real Napoleon EPUB in headless Chrome at iPad sizes, with
// touch. OpenRouter is a local fake (no real calls, no spending). Run: npm run e2e
// Pattern from edge-sidebar-dev/ui-harness/today-test.mjs (raw CDP over a WebSocket).
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const EPUB = process.env.EPUB || join(homedir(), "Downloads", "Napoleon A Life (Andrew Roberts) (z-library.sk, 1lib.sk, z-lib.sk).epub");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 18790 + Math.floor(Math.random() * 500);
const CDP_PORT = 19490 + Math.floor(Math.random() * 400);
const SECRET = randomBytes(24).toString("base64url");
const BASE = `http://127.0.0.1:${PORT}/r/${SECRET}/`;
const shots = join(root, "test", "e2e", "shots");
mkdirSync(shots, { recursive: true });
if (!existsSync(EPUB)) { console.error(`EPUB not found: ${EPUB}`); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Fake OpenRouter: a price list and real (silent) MP3s, about 0.2 s per 10 characters, so the
// cloud voice plays through pieces quickly. `orFails` makes it answer that status instead. ──
const speechCalls = [];
let orFails = 0;
const FRAME = Buffer.alloc(417); // one MPEG-1 Layer III frame (128 kbps, 44.1 kHz, mono) of silence
FRAME.set([0xff, 0xfb, 0x90, 0xc0]);
const silentMp3 = (chars) => Buffer.concat(Array.from({ length: Math.max(4, Math.ceil(chars / 8)) }, () => FRAME));
const fakeOr = createServer((req, res) => {
  if (req.url.startsWith("/api/v1/models")) {
    res.end(JSON.stringify({ data: [{ id: "microsoft/mai-voice-2.1-flash", name: "MAI Voice", pricing: { prompt: "0.000005" }, supported_voices: ["en-US-Harper:MAI-Voice-2.1-Flash", "en-US-Jasper:MAI-Voice-2.1-Flash"] }] }));
    return;
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const b = JSON.parse(body);
    speechCalls.push({ auth: req.headers.authorization, body: b });
    if (orFails) { res.writeHead(orFails, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: "Insufficient credits" } })); return; }
    res.writeHead(200, { "Content-Type": "audio/mpeg" }); res.end(silentMp3(b.input.length));
  });
});
await new Promise((r) => fakeOr.listen(0, "127.0.0.1", r));

// ── The server ──
const TMP = process.env.E2E_TMP || tmpdir(); // e.g. a RAM disk when the main disk is short of space
const dataDir = mkdtempSync(join(TMP, "reader-e2e-data-"));
let server = null;
function startServer() {
  server = spawn(process.execPath, [join(root, "server", "server.mjs")], {
    env: { ...process.env, READER_SECRET: SECRET, DATA_DIR: dataDir, PORT: String(PORT), HOST: "127.0.0.1", OPENROUTER_API_KEY: "sk-or-e2e-fake", OPENROUTER_BASE: `http://127.0.0.1:${fakeOr.address().port}/api/v1`, AUDIO_DAILY_CAP_USD: "5" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
}
startServer();
for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE)).ok) break; } catch {} await sleep(100); }

// ── Chrome ──
const profile = mkdtempSync(join(TMP, "reader-e2e-chrome-"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
let version;
for (let i = 0; i < 80 && !version; i++) { try { version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(); } catch {} await sleep(150); }
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let seq = 0;
const pending = new Map(), errors = [], sessions = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(`${m.error.message}`)) : p.resolve(m.result); }
  if (m.method === "Runtime.exceptionThrown") errors.push(`${sessions.get(m.sessionId) || "?"}: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
};
const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); });

async function newPage(name, width, height) {
  const { browserContextId } = await cdp("Target.createBrowserContext");
  const { targetId } = await cdp("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await cdp("Target.attachToTarget", { targetId, flatten: true });
  sessions.set(sessionId, name);
  const s = (method, params) => cdp(method, params, sessionId);
  await s("Page.enable"); await s("Runtime.enable"); await s("DOM.enable");
  const page = {
    name, s,
    async size(w, h) {
      await s("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: true, screenOrientation: w > h ? { type: "landscapePrimary", angle: 90 } : { type: "portraitPrimary", angle: 0 } });
      await s("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    },
    async ev(expr) {
      const r = await s("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
      return r.result.value;
    },
    async go(url) { await s("Page.navigate", { url }); await sleep(800); },
    async until(expr, ms = 20000, label = expr) {
      const end = Date.now() + ms;
      let last;
      while (Date.now() < end) { try { last = await page.ev(expr); if (last) return last; } catch {} await sleep(150); }
      throw new Error(`${name}: timed out waiting for ${label} (last: ${JSON.stringify(last)})`);
    },
    async tap(x, y) {
      await s("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await sleep(40);
      await s("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sleep(250);
    },
    async swipe(x0, x1, y) {
      await s("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y }] });
      for (let i = 1; i <= 6; i++) { await s("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + ((x1 - x0) * i) / 6, y }] }); await sleep(16); }
      await s("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sleep(300);
    },
    async tapEl(selector) {
      const r = await page.ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
      if (!r) throw new Error(`${name}: no element ${selector}`);
      await page.tap(r.x, r.y);
    },
    async shot(file) { const r = await s("Page.captureScreenshot", { format: "png" }); writeFileSync(join(shots, `${file}.png`), Buffer.from(r.data, "base64")); },
    debug: () => page.ev("Reader.debug()"),
  };
  await page.size(width, height);
  return page;
}

// A paragraph on the visible spread to tap (not `except`), and where to tap it: the middle of its
// first line, away from the page-turn edges.
const PICK_PARAGRAPH = (except, from = 0, to = 1e9) => `(() => { const v = document.getElementById("r-pages").getBoundingClientRect();
  const found = [];
  for (const p of document.querySelectorAll("#r-text [data-i]")) {
    const i = Number(p.dataset.i);
    if (i < ${from} || i >= ${to}) continue;
    // Rects are the paragraph's part in each page column; tap its first line.
    const r = [...p.getClientRects()].find((x) => x.height > 12 && x.width > 60 && x.left >= v.left - 2 && x.right <= v.right + 2 && x.top >= v.top - 2 && x.top < v.bottom - 60);
    if (r) found.push({ i, x: r.left + r.width / 2, y: Math.max(r.top, v.top) + 8 });
  }
  return found.find((f) => f.i !== ${except}) || found[0] || null; })()`;

let failed = 0, passed = 0;
const check = (label, ok, detail = "") => { console.log(`${ok ? "✔" : "✘"} ${label}${ok ? "" : `  → ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`); ok ? passed++ : failed++; };

// A pretend speech engine for one page: Chrome headless has no voices. It speaks a word every 25 ms
// and sends word events, like Ava (Premium) does on the iPad.
const FAKE_SPEECH = `(() => {
  class U { constructor(text) { this.text = text; this.rate = 1; this.voice = null; this.lang = ""; } }
  const voices = [{ name: "Samantha", lang: "en-US" }, { name: "Ava (Premium)", lang: "en-US" }, { name: "Thomas", lang: "fr-FR" }];
  let timer = null, current = null;
  const synth = { speaking: false, pending: false, getVoices: () => voices, addEventListener() {},
    speak(u) { this.cancel(); window.__lastRate = u.rate; current = u; this.speaking = true; let i = 0; const words = [...u.text.matchAll(/\\S+/g)];
      setTimeout(() => u.onstart && u.onstart({}), 5);
      timer = setInterval(() => { if (i < words.length) { u.onboundary && u.onboundary({ name: "word", charIndex: words[i].index, charLength: words[i][0].length }); i++; } else { clearInterval(timer); synth.speaking = false; u.onend && u.onend({}); } }, 25); },
    cancel() { clearInterval(timer); if (current && this.speaking) { const u = current; current = null; this.speaking = false; u.onerror && u.onerror({ error: "interrupted" }); } } };
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = U;
})();`;

try {
  // ── Safeguards ──
  const rootRes = await fetch(`http://127.0.0.1:${PORT}/`);
  const wrong = await fetch(`http://127.0.0.1:${PORT}/r/${SECRET.slice(0, -2)}xx/`);
  const robots = await (await fetch(`http://127.0.0.1:${PORT}/robots.txt`)).text();
  check("without the secret link everything is a plain 404, and robots.txt disallows all", rootRes.status === 404 && wrong.status === 404 && (await wrong.text()) === "Not found" && /Disallow: \//.test(robots));

  const A = await newPage("A", 1180, 820);
  await A.s("Page.addScriptToEvaluateOnNewDocument", { source: FAKE_SPEECH });
  await A.go(BASE);
  await A.until(`!document.getElementById("library-view").hidden && !document.getElementById("lib-empty").hidden`, 10000, "empty library");
  check("the library opens at the secret link, empty, with Add a book", await A.ev(`!document.getElementById("lib-add").hidden && /No books yet/.test(document.getElementById("lib-empty").textContent)`));
  const swReady = await A.until(`navigator.serviceWorker.ready.then((r) => !!r.active)`, 10000, "service worker").catch(() => false);
  check("the service worker is installed with the app's scope", swReady && (await A.ev(`navigator.serviceWorker.ready.then((r) => r.scope)`)) === BASE);
  const manifest = await A.ev(`fetch("manifest.webmanifest").then((r) => r.json())`);
  check("installable: manifest with standalone display, icons, start_url and scope inside the secret path", manifest.display === "standalone" && manifest.icons.length >= 3 && manifest.start_url === "./" && manifest.scope === "./");

  // ── Upload the real Napoleon EPUB ──
  const { root: doc } = await A.s("DOM.getDocument", { depth: 1 });
  const { nodeId } = await A.s("DOM.querySelector", { nodeId: doc.nodeId, selector: "#lib-file" });
  const t0 = Date.now();
  await A.s("DOM.setFileInputFiles", { nodeId, files: [EPUB] });
  await A.until(`/^#\\/book\\//.test(location.hash) && document.querySelectorAll("#r-text [data-i]").length > 5`, 180000, "the book opening");
  const opened = await A.ev(`(async () => { const d = Reader.debug(); const rec = await BookStore.get(d.id); const imgs = await BookStore.images(d.id);
    return { d, title: document.getElementById("r-book").textContent, paragraphs: rec.paragraphs.length, toc: rec.toc.length, skips: rec.skips.length, images: Object.keys(imgs).length, cover: !!document.querySelector("#r-text .reader-cover img"), notes: rec.notes.length, links: rec.links.length }; })()`);
  console.log(`  (uploaded and opened in ${Math.round((Date.now() - t0) / 1000)} s: ${opened.paragraphs} paragraphs, ${opened.toc} contents entries, ${opened.images} pictures, ${opened.notes} notes)`);
  check("uploading Napoleon reads it on the device and opens it: title, cover, pictures, contents, back matter skipped", /Napoleon/.test(opened.title) && opened.cover && opened.images > 10 && opened.toc > 20 && opened.skips > 0 && opened.paragraphs > 3000, opened);
  const serverBook = (await (await fetch(`${BASE}api/books`)).json()).books[0];
  check("the server has the book, its text sent back by the device", serverBook && serverBook.parsed && serverBook.count === opened.paragraphs && /Roberts/.test(serverBook.author), serverBook);
  await A.until(`document.querySelector("#r-text .reader-cover img")?.complete`, 5000).catch(() => {});
  await sleep(500);
  await A.shot("01-landscape-cover");
  check("landscape 1180×820: a two-page spread", opened.d.cols === 2, opened.d);

  // ── Page turns: swipe, tap the edges ──
  const d0 = await A.debug();
  await A.swipe(900, 300, 400);
  const d1 = await A.debug();
  await A.tap(1150, 400);
  const d2 = await A.debug();
  await A.tap(30, 400);
  const d3 = await A.debug();
  check("swiping left turns to the next spread; tapping the right edge turns forward, the left edge back", d1.spread === d0.spread + 1 && d2.spread === d1.spread + 1 && d3.spread === d1.spread, { d0: d0.spread, d1: d1.spread, d2: d2.spread, d3: d3.spread });
  await A.shot("02-landscape-spread");

  // ── Contents ──
  await A.tapEl("#r-toc-toggle");
  const entry = await A.ev(`(() => { const items = [...document.querySelectorAll("#r-toc-list .toc-item:not(.skipped)")]; const b = items[Math.min(8, items.length - 1)]; b.dataset.pick = "1"; return { title: b.firstChild.textContent, index: Number(b.dataset.index) }; })()`);
  await A.shot("03-contents");
  await A.tapEl(`#r-toc-list [data-pick="1"]`);
  await sleep(400);
  const dc = await A.debug();
  check("Contents: picking a chapter opens it at its start and names it at the top", dc.visible[0] <= entry.index && dc.visible[1] >= entry.index && dc.chapter === entry.title && (await A.ev(`document.getElementById("r-toc").hidden`)), { entry, dc });

  // ── A footnote: go to the chapter of the first note, turn until its marker is on the page ──
  const noteAt = await A.ev(`(async () => { const rec = await BookStore.get(Reader.debug().id); const n = rec.notes.find((x) => x[3] && rec.noteTexts[x[3]]); return n ? n[0] : -1; })()`);
  await A.tapEl("#r-toc-toggle");
  await A.ev(`(() => { const items = [...document.querySelectorAll("#r-toc-list .toc-item")].filter((b) => Number(b.dataset.index) <= ${noteAt}); items[items.length - 1].dataset.pick = "note"; })()`);
  await A.tapEl(`#r-toc-list [data-pick="note"]`);
  let noteVisible = false;
  for (let i = 0; i < 60 && !noteVisible; i++) {
    noteVisible = await A.ev(`(() => { const v = document.getElementById("r-pages").getBoundingClientRect(); return [...document.querySelectorAll("#r-text [data-note]")].some((b) => { const r = b.getBoundingClientRect(); if (r.left > v.left && r.right < v.right) { b.dataset.pick = "1"; return true; } return false; }); })()`);
    if (!noteVisible) await A.tap(1150, 400);
  }
  if (noteVisible) {
    await A.tapEl(`#r-text [data-note][data-pick="1"]`);
    const pop = await A.ev(`({ shown: !document.getElementById("r-note").hidden, text: document.getElementById("r-note-text").textContent })`);
    await A.shot("04-footnote");
    check("a footnote marker opens its note in a popover", pop.shown && pop.text.length > 10 && !/isn't in the book/.test(pop.text), pop);
    await A.tapEl("#r-note-close");
  } else check("a footnote marker opens its note in a popover", false, `no note marker found near paragraph ${noteAt}`);

  // ── Bookmark ──
  await A.tapEl("#r-mark");
  await sleep(300);
  const bm = await A.ev(`({ pressed: document.getElementById("r-mark").getAttribute("aria-pressed"), inText: document.querySelectorAll("#r-text .reader-mark").length, marks: Reader.debug().marks })`);
  check("Bookmark this page: the button lights up and the bookmark sits in the text", bm.pressed === "true" && bm.inText === 1 && bm.marks === 1, bm);
  await A.tapEl("#r-toc-toggle");
  await A.tapEl("#r-tab-marks");
  const markList = await A.ev(`document.querySelectorAll("#r-mark-list li").length`);
  await A.shot("05-bookmarks");
  check("the bookmark is listed under Bookmarks", markList === 1);
  await A.tapEl("#r-scrim");

  // ── The Voice menu: the cloud voice is the default; Apple's voices are there too ──
  await A.tapEl("#r-settings");
  const menu = await A.ev(`({ value: document.getElementById("r-voice").value, labels: [...document.querySelectorAll("#r-voice option")].map((o) => o.textContent), cost: document.getElementById("r-voice-cost").textContent })`);
  check("the Voice menu offers Cloud · Harper (chosen) and Apple voices, with the cloud voice's cost", menu.value === "openrouter:en-US-Harper:MAI-Voice-2.1-Flash" && menu.labels.includes("Cloud · Jasper · en-US") && menu.labels.some((l) => /^Apple · Ava \(Premium\)/.test(l)) && /^Cloud voice · ≈ \$0\.30\/hr$/.test(menu.cost), menu);
  await A.tap(590, 30);

  // ── Narration with the Apple voice (fake engine): word highlight and following ──
  await A.ev(`localStorage.setItem("reader-narration-v1", "apple"); document.getElementById("r-play").click(); true`);
  await sleep(1200);
  const n1 = await A.ev(`({ d: Reader.debug(), word: CSS.highlights.has("reader-word"), sentence: CSS.highlights.has("reader-sentence"), label: document.getElementById("r-play").getAttribute("aria-label") })`);
  await A.shot("06-narration-highlight");
  await sleep(800);
  const n2 = await A.ev(`Reader.debug().current`);
  check("Play reads aloud from the page with the word and sentence lit up, moving forward", n1.d.mode === "speech" && n1.word && n1.sentence && n1.label === "Pause" && (n2.index > n1.d.current.index || n2.charIndex > n1.d.current.charIndex), { n1, n2 });
  // 4× with an Apple voice: kept and synced as 4×, but the voice reads at its 2× maximum and says so.
  await A.ev(`(async () => { for (let i = 0; i < 12 && !document.getElementById("r-rate").textContent.startsWith("4×"); i++) document.getElementById("r-rate").click(); return true; })()`);
  await sleep(400);
  const ap4 = await A.ev(`(() => { const st = Net.state(Reader.id); return { label: document.getElementById("r-rate").textContent, spoke: window.__lastRate, saved: SyncModel.value(st, "rate", 1), time: document.getElementById("r-time").textContent }; })()`).catch((e) => ({ error: e.message }));
  check("4× with an Apple voice: saved as 4×, read at the voice's 2× max, labelled", ap4.label === "4× (voice max 2×)" && ap4.spoke === 2 && ap4.saved === 4, ap4);
  await A.ev(`(async () => { for (let i = 0; i < 12 && document.getElementById("r-rate").textContent !== "1×"; i++) document.getElementById("r-rate").click(); return true; })()`);
  await A.swipe(900, 300, 400);
  const following = await A.ev(`({ back: !document.getElementById("r-back").hidden, following: Reader.debug().following })`);
  await A.tapEl("#r-back");
  const back = await A.ev(`(() => { const d = Reader.debug(); return d.current.index >= d.visible[0] && d.current.index <= d.visible[1] && d.following; })()`);
  check("turning a page while listening stops following and offers Back to reading, which returns to the voice", following.back && !following.following && back, following);
  await A.tapEl("#r-sleep");
  const sleepLabel = await A.ev(`document.getElementById("r-sleep-label").textContent`);
  await A.tapEl("#r-sleep"); await A.tapEl("#r-sleep"); await A.tapEl("#r-sleep"); await A.tapEl("#r-sleep"); await A.tapEl("#r-sleep");
  check("the sleep timer steps through 15 min … end of chapter … off", sleepLabel === "15 min" && (await A.ev(`document.getElementById("r-sleep-label").textContent`)) === "");
  await A.ev(`document.getElementById("r-play").click(); true`);
  await sleep(300);
  check("pause stops the voice", (await A.ev(`document.getElementById("r-play").getAttribute("aria-label")`)) === "Play");
  // Voices: the best one (Premium) is chosen, only voices in the book's language.
  await A.tapEl("#r-settings");
  const voices = await A.ev(`({ options: [...document.querySelectorAll("#r-voice option")].map((o) => o.value), picked: document.getElementById("r-voice").value })`);
  check("the voice list prefers Ava (Premium) and shows only the book's language", voices.picked === "Ava (Premium)" && !voices.options.includes("Thomas"), voices);
  // Text size and theme.
  const before = await A.ev(`getComputedStyle(document.getElementById("r-text")).fontSize`);
  await A.tapEl("#r-font-up");
  await A.tapEl(`[data-theme-pick="sepia"]`);
  await sleep(400);
  const after = await A.ev(`({ size: getComputedStyle(document.getElementById("r-text")).fontSize, theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor })`);
  await A.shot("07-sepia-larger");
  check("text size and the sepia theme apply at once", parseFloat(after.size) > parseFloat(before) && after.theme === "sepia" && after.bg === "rgb(241, 228, 200)", { before, after });
  await A.tapEl(`[data-theme-pick="autumn"]`);
  await A.tapEl("#r-font-down");
  await A.tap(590, 30);

  // ── Narration with the cloud voice (fake OpenRouter, silent MP3s): picked in the Voice menu ──
  await A.tapEl("#r-settings");
  await A.ev(`(() => { const s = document.getElementById("r-voice"); s.value = "openrouter:en-US-Harper:MAI-Voice-2.1-Flash"; s.dispatchEvent(new Event("change")); return true; })()`);
  await A.tap(590, 30);
  const callsBefore = speechCalls.length;
  await A.ev(`document.getElementById("r-play").click(); true`);
  await A.until(`Reader.debug().voice === "cloud" && !CloudNarrator.element.paused && CSS.highlights.has("reader-word")`, 10000, "the cloud voice playing");
  const c1 = await A.ev(`({ d: Reader.debug(), source: document.getElementById("r-source").textContent, label: document.getElementById("r-play").getAttribute("aria-label"), session: navigator.mediaSession.playbackState, title: navigator.mediaSession.metadata && navigator.mediaSession.metadata.title })`);
  await sleep(1500);
  const c2 = await A.ev(`({ d: Reader.debug(), word: CSS.highlights.has("reader-word"), sentence: CSS.highlights.has("reader-sentence") })`);
  const at1 = c1.d.current, at2 = c2.d.current;
  await A.shot("06b-cloud-voice");
  check("Play uses the cloud voice: one <audio> element, word and sentence lit up and moving, lock-screen controls", c1.label === "Pause" && c1.source === "Cloud voice" && c2.word && c2.sentence && (at2.index > at1.index || at2.charIndex > at1.charIndex) && c1.session === "playing" && !!c1.title, { c1, c2 });
  const firstCall = speechCalls[callsBefore];
  check("pieces are fetched at speed 1 through the server (the key stays there), a short lead piece first, the next ones ahead", speechCalls.length - callsBefore >= 3 && firstCall.body.speed === 1 && firstCall.body.input.length <= 240 && speechCalls.slice(callsBefore).every((c) => c.auth === "Bearer sk-or-e2e-fake"), speechCalls.slice(callsBefore).map((c) => c.body.input.length));
  // Speed: playbackRate, pitch kept, no new requests.
  const callsAtRate = speechCalls.length;
  await A.tapEl("#r-rate");
  const sp = await A.ev(`({ rate: CloudNarrator.element.playbackRate, pitch: CloudNarrator.element.preservesPitch, shown: parseFloat(document.getElementById("r-rate").textContent), playing: !CloudNarrator.element.paused })`);
  check("speed changes the audio's playbackRate (pitch kept) without fetching again", sp.rate === sp.shown && sp.rate !== 1 && sp.pitch === true && sp.playing && speechCalls.length - callsAtRate <= 2, sp);
  await A.ev(`(async () => { for (let i = 0; i < 12 && !document.getElementById("r-rate").textContent.startsWith("4×"); i++) document.getElementById("r-rate").click(); return true; })()`);
  await sleep(200);
  const sp4 = await A.ev(`({ rate: CloudNarrator.element.playbackRate, pitch: CloudNarrator.element.preservesPitch, label: document.getElementById("r-rate").textContent, saved: SyncModel.value(Net.state(Reader.id), "rate", 1) })`);
  check("4× with the cloud voice: playbackRate 4, pitch kept, saved as 4×", sp4.rate === 4 && sp4.pitch === true && sp4.label === "4×" && sp4.saved === 4, sp4);
  await A.ev(`(async () => { for (let i = 0; i < 12 && parseFloat(document.getElementById("r-rate").textContent) !== 1; i++) document.getElementById("r-rate").click(); return true; })()`);
  // Pause and resume at the same word.
  await A.ev(`document.getElementById("r-play").click(); true`);
  await sleep(200);
  const p1 = await A.ev(`({ cur: Reader.debug().current, paused: CloudNarrator.element.paused, t: CloudNarrator.element.currentTime, label: document.getElementById("r-play").getAttribute("aria-label") })`);
  await sleep(700);
  const p2 = await A.ev(`({ cur: Reader.debug().current, t: CloudNarrator.element.currentTime })`);
  await A.ev(`document.getElementById("r-play").click(); true`);
  await sleep(900);
  const p3 = await A.ev(`({ cur: Reader.debug().current, paused: CloudNarrator.element.paused, label: document.getElementById("r-play").getAttribute("aria-label") })`);
  check("pause holds the place; resume goes on from the same word", p1.paused && p1.label === "Play" && p2.t === p1.t && p2.cur.index === p1.cur.index && p2.cur.charIndex === p1.cur.charIndex && !p3.paused && p3.label === "Pause" && (p3.cur.index > p1.cur.index || p3.cur.charIndex > p1.cur.charIndex), { p1, p2, p3 });
  // Progress syncs from what the cloud voice is reading.
  await sleep(2800);
  const prog = await A.ev(`({ p: SyncModel.value(Net.state(Reader.debug().id), "progress", null), cur: Reader.debug().current })`);
  check("the place being read is saved (and synced) as it goes", prog.p && prog.p.index >= at1.index && prog.p.index <= prog.cur.index, prog);
  // Tap a paragraph, Play from here.
  const target = await A.ev(PICK_PARAGRAPH((await A.debug()).current.index));
  if (target) {
    await A.tap(target.x, target.y);
    await A.tapEl("#r-play-here");
    await A.until(`Reader.debug().voice === "cloud" && Reader.debug().current.index === ${target.i} && !CloudNarrator.element.paused`, 8000, "playing from the tapped paragraph").catch(() => {});
    const here = await A.ev(`Reader.debug()`);
    check("tapping a paragraph and Play from here reads it with the cloud voice", here.voice === "cloud" && here.current.index === target.i, { target, here: here.current });
    // Again from the same paragraph: what was heard comes from the iPad's cache (the page asks the
    // server only for pieces it never had).
    await sleep(1200);
    const heard = new Set(speechCalls.map((c) => c.body.input));
    const cached = await A.ev(`caches.open("listen-cloud-v1").then((c) => c.keys()).then((k) => k.length)`);
    await A.ev(`(() => { window.__asked = []; const f = window.fetch; window.__fetch = f; window.fetch = (u, init) => { if (String(u).endsWith("api/speech") && init && init.method === "POST") window.__asked.push(JSON.parse(init.body).text); return f(u, init); }; return true; })()`);
    const again = await A.ev(PICK_PARAGRAPH(-1, target.i, target.i + 1));
    if (again) { await A.tap(again.x, again.y); await A.tapEl("#r-play-here"); }
    await sleep(700);
    const replay = await A.ev(`({ d: Reader.debug(), playing: !CloudNarrator.element.paused, asked: window.__asked })`);
    await A.ev(`(() => { window.fetch = window.__fetch; return true; })()`);
    check("hearing a part again plays it from the iPad's cache: nothing heard is asked for again", cached >= 3 && replay.playing && replay.d.current.index === target.i && replay.asked.every((t) => !heard.has(t)), { cached, asked: replay.asked.map((t) => t.slice(0, 30)), again, replay: replay.d.current });
  } else check("tapping a paragraph and Play from here reads it with the cloud voice", false, { reason: "no paragraph to tap", d: await A.debug() });
  // OpenRouter out of credits: the Apple voice takes over from the same place, with a notice.
  orFails = 402;
  await A.tapEl("#r-next");
  await A.until(`Reader.debug().voice === "apple"`, 8000, "the Apple voice taking over").catch(() => {});
  await sleep(500);
  const fb = await A.ev(`({ d: Reader.debug(), toast: document.getElementById("toast").textContent, word: CSS.highlights.has("reader-word"), cloudPaused: CloudNarrator.element.paused, label: document.getElementById("r-play").getAttribute("aria-label") })`);
  await A.shot("06c-cloud-fallback");
  check("when the cloud voice fails (credits used up), the Apple voice goes on from there with a short notice", fb.d.mode === "speech" && fb.d.voice === "apple" && fb.cloudPaused && fb.word && fb.label === "Pause" && /credits are used up · using the Apple voice/.test(fb.toast), fb);
  orFails = 0;
  await A.ev(`document.getElementById("r-play").click(); true`);
  await sleep(300);

  // ── Portrait keeps the place ──
  await A.tap(1150, 400); await A.tap(1150, 400);
  await sleep(500);
  const landTop = (await A.debug()).top;
  await A.size(820, 1180);
  await sleep(900);
  const portrait = await A.debug();
  await A.shot("08-portrait");
  check("portrait 820×1180: one page, still showing the same passage", portrait.cols === 1 && portrait.visible[0] <= landTop.index && portrait.visible[1] >= landTop.index, { landTop, portrait });
  await A.ev(`Net.flush()`);
  await A.until(`Net.pending === 0`, 5000, "sync");
  const savedA = await A.ev(`SyncModel.value(Net.state(Reader.debug().id), "progress", null)`);

  // ── A second device (another browser context, its own storage) ──
  const B = await newPage("B", 820, 1180);
  await B.go(BASE);
  await B.until(`document.querySelectorAll("#lib-grid .book").length === 1`, 10000, "B's library");
  const card = await B.ev(`({ line: document.querySelector("#lib-grid .book-line").textContent, cont: !document.getElementById("lib-continue").hidden })`);
  check("the second device lists the book with A's progress and offers Continue reading", /Not downloaded/.test(card.line) && /%/.test(card.line) && card.cont, card);
  await B.shot("09-B-library");
  await B.tapEl("#lib-grid .book-open");
  await B.until(`document.querySelectorAll("#r-text [data-i]").length > 5`, 120000, "B downloading the book");
  await sleep(800);
  const bd = await B.debug();
  const bImgs = await B.ev(`BookStore.images(Reader.debug().id).then((x) => Object.keys(x).length)`);
  check("B downloads the text and pictures and opens at A's exact place", bd.visible[0] <= savedA.index && bd.visible[1] >= savedA.index && bImgs === opened.images, { savedA, visible: bd.visible, bImgs });
  check("A's bookmark is on B too", bd.marks === 1, bd);
  const resumeShown = await B.until(`!document.getElementById("r-resume").hidden`, 3000).catch(() => false);
  check("B shows You left off here", resumeShown, await B.ev(`({ hl: CSS.highlights.has("reader-leftoff"), rects: (() => { const h = CSS.highlights.get("reader-leftoff"); const r = h && [...h][0]; return r ? [...r.getClientRects()].map((x) => [Math.round(x.left), Math.round(x.top), Math.round(x.width)]) : null; })(), view: (() => { const v = document.getElementById("r-pages").getBoundingClientRect(); return [v.left, v.right, v.top, v.bottom]; })(), d: Reader.debug() })`));
  await B.shot("10-B-portrait-synced");
  for (let i = 0; i < 4; i++) await B.swipe(700, 150, 600);
  await sleep(900);
  await B.ev(`Net.flush()`);
  await B.until(`Net.pending === 0`, 5000);
  const savedB = await B.ev(`SyncModel.value(Net.state(Reader.debug().id), "progress", null)`);
  await A.ev(`Net.flush()`);
  await A.until(`!document.getElementById("r-moved").hidden`, 5000, "A noticing B's move");
  await A.tapEl("#r-moved-go");
  await sleep(500);
  const ad = await A.debug();
  check("B's newer place reaches A, which offers Go there and lands on it", savedB.index > savedA.index && ad.visible[0] <= savedB.index && ad.visible[1] >= savedB.index, { savedA, savedB, visible: ad.visible });

  // ── Listen offline: a chapter of cloud audio (fake OpenRouter), with the cost first ──
  await A.tapEl("#r-audio");
  await A.until(`document.querySelectorAll("#r-chapters li").length > 5`, 10000, "chapter list").catch(async (e) => {
    throw new Error(`${e.message} ${JSON.stringify(await A.ev(`({ sheet: document.getElementById("r-audio-sheet").hidden, msg: document.getElementById("r-audio-msg").textContent, n: document.querySelectorAll("#r-chapters li").length })`))}`);
  });
  const spentSoFar = (await (await fetch(`${BASE}api/spending`)).json()).spentToday;
  const sheetInfo = await A.ev(`({ spend: document.getElementById("r-spend").textContent, first: document.querySelector("#r-chapters li small").textContent, voices: document.querySelectorAll("#r-cloud-voice option").length, names: [...document.querySelectorAll("#r-chapters .ch-name")].map((n) => n.textContent) })`);
  check("Listen offline lists chapters with cost, length and size, and what's been spent today", sheetInfo.spend === `Spent today: $${spentSoFar.toFixed(2)} of $5.00` && /\$\d+\.\d\d · .*min · \d+ MB/.test(sheetInfo.first) && sheetInfo.voices === 2, sheetInfo);
  check("chapters are the book's 31 chapters (not its three parts), named after them", ["1. Corsica", "10. Consul", "23. Russia", "31. St Helena"].every((t) => sheetInfo.names.includes(t)) && !sheetInfo.names.some((t) => /^PART/.test(t)), sheetInfo.names);
  await A.shot("11-listen-offline");
  await A.tapEl("#r-chapters li .pill-btn.accent");
  const confirmText = await A.ev(`document.getElementById("confirm").hidden ? "" : document.getElementById("confirm-text").textContent`);
  check("making audio asks first, with the price", /costs about \$\d+\.\d\d/.test(confirmText), confirmText);
  await A.tapEl("#confirm-yes");
  await A.until(`SavedAudio.all().length === 1`, 30000, "chapter audio saved");
  const spent = await (await fetch(`${BASE}api/spending`)).json();
  check("the chapter is made on the server (key never in the app), saved on the device, and logged against the cap", speechCalls.length > 0 && speechCalls.every((c) => c.auth === "Bearer sk-or-e2e-fake") && spent.spentToday > 0 && spent.recent[0].status === "made", { calls: speechCalls.length, spent });
  await sleep(600);
  await A.tapEl("#r-audio-close");

  // ── Saved on this iPad ──
  await A.ev(`location.hash = "#/saved"; true`);
  await A.until(`document.querySelectorAll("#saved-list > li").length === 1`, 5000);
  const saved = await A.ev(`({ total: document.getElementById("saved-total").textContent, audio: document.querySelectorAll(".saved-audio li").length, text: document.querySelector("#saved-list .saved-head small").textContent })`);
  await A.shot("12-saved-on-ipad");
  check("Saved on this iPad lists the book and its audio with sizes", saved.audio === 1 && /MB/.test(saved.text) && /1 book/.test(saved.total), saved);

  // ── Offline: the server is gone; the app and the book still open ──
  server.kill();
  await sleep(500);
  await A.ev(`location.hash = "#/"; true`);
  await A.s("Page.reload", { ignoreCache: false });
  await sleep(1500);
  await A.until(`document.querySelectorAll("#lib-grid .book").length === 1`, 10000, "offline library");
  const off = await A.ev(`({ status: document.getElementById("lib-status").textContent, line: document.querySelector("#lib-grid .book-line").textContent })`);
  check("offline reload: the app opens from the service worker and the library shows the saved book", off.status === "Offline" && /On this iPad/.test(off.line), off);
  await A.tapEl("#lib-grid .book-open");
  await A.until(`document.querySelectorAll("#r-text [data-i]").length > 5`, 15000, "offline book");
  await sleep(600);
  const offBook = await A.ev(`({ d: Reader.debug(), imgs: document.querySelectorAll("#r-text img").length, dot: document.getElementById("r-sync").dataset.state })`);
  await A.shot("13-offline-reading");
  check("offline: the book opens at the same place, with pictures from the device", offBook.d.visible[0] <= savedB.index + 1 && offBook.d.visible[1] >= savedB.index - 1 && offBook.dot === "offline", offBook);
  const before2 = await A.debug();
  await A.swipe(700, 150, 600);
  await A.tapEl("#r-mark");
  await sleep(1500);
  const queued = await A.ev(`Net.pending`);
  check("offline changes (place, bookmark) wait in the outbox", queued >= 1 && (await A.debug()).spread !== before2.spread, { queued });
  // Offline, a part never heard: the Apple voice reads it, with a notice.
  await A.ev(`document.getElementById("r-play").click(); true`);
  await A.until(`Reader.debug().voice === "apple" && CSS.highlights.has("reader-word")`, 8000, "offline fallback").catch(() => {});
  const offVoice = await A.ev(`({ d: Reader.debug(), toast: document.getElementById("toast").textContent })`);
  check("offline: play falls back to the Apple voice automatically, with a notice", offVoice.d.voice === "apple" && /You're offline · using the Apple voice/.test(offVoice.toast), offVoice);
  await A.ev(`document.getElementById("r-play").click(); true`);
  // Back online: the outbox is replayed.
  startServer();
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE)).ok) break; } catch {} await sleep(100); }
  await A.ev(`Net.flush()`);
  await A.until(`Net.pending === 0`, 8000, "outbox replay");
  const serverState = (await (await fetch(`${BASE}api/sync`, { method: "POST", headers: { "X-Reader": "1", "Content-Type": "application/json" }, body: "{}" })).json()).books[opened.d.id];
  const marksOnServer = Object.values(serverState.bookmarks).filter((b) => !b.deleted).length;
  check("back online, the offline changes reach the server", marksOnServer === 2, serverState);
  // Saved chapter audio still wins over the cloud voice where it exists.
  const savedEntry = await A.ev(`SavedAudio.all()[0]`);
  await A.ev(`(() => { const b = [...document.querySelectorAll("#r-toc-list .toc-item")].find((x) => Number(x.dataset.index) >= ${savedEntry.start} && Number(x.dataset.index) < ${savedEntry.end}); b.click(); return true; })()`);
  await sleep(600);
  let inSaved = await A.ev(PICK_PARAGRAPH(-1, savedEntry.start, savedEntry.end));
  for (let i = 0; i < 12 && !inSaved; i++) { await A.tap(790, 600); inSaved = await A.ev(PICK_PARAGRAPH(-1, savedEntry.start, savedEntry.end)); }
  const afterJump = await A.debug();
  if (inSaved) { await A.tap(inSaved.x, inSaved.y); await A.tapEl("#r-play-here"); }
  await A.until(`Reader.debug().mode === "audio"`, 5000, "saved audio").catch(() => {});
  const savedPlay = await A.ev(`({ mode: Reader.debug().mode, source: document.getElementById("r-source").textContent })`);
  check("a chapter saved on the iPad plays its saved audio, not the cloud voice", savedPlay.mode === "audio" && savedPlay.source === "Saved audio", { savedPlay, inSaved, savedEntry, afterJump });
  await A.ev(`document.getElementById("r-play").click(); true`);
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  failed++;
  console.log(`✘ ${error.message}`);
  if (errors.length) console.log(`  page errors: ${errors.join(" | ")}`);
} finally {
  console.log(`\n${passed} passed, ${failed} failed. Screenshots in test/e2e/shots/`);
  try { ws.close(); } catch {}
  chrome.kill();
  if (server) server.kill();
  fakeOr.close();
  await sleep(300);
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}
