// End-to-end for saved web articles and highlights: an article pushed through the API (as the Edge
// extension will), then two iPad-sized browser contexts in headless Chrome: the article in the
// library, read with its pictures and links, narration with the word lit up next to highlights,
// highlights made, edited, removed and synced between the two, and the article offline.
// Silent: Chrome is muted, speechSynthesis is a fake, OpenRouter is a local fake (no real calls).
// Run: npm run e2e:articles (needs no EPUB).
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 21290 + Math.floor(Math.random() * 500);
const CDP_PORT = 21990 + Math.floor(Math.random() * 400);
const SECRET = randomBytes(24).toString("base64url");
const BASE = `http://127.0.0.1:${PORT}/r/${SECRET}/`;
const shots = join(root, "test", "e2e", "shots");
mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A real PNG of one colour (so the page can show and measure it).
function png(w, h, [r, g, b]) {
  const chunk = (type, data) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0); return Buffer.concat([len, t, data, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from([r, g, b])))]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}

// ── Fake OpenRouter: silent MP3s, as in ipad-e2e.mjs ──
const FRAME = Buffer.alloc(417); FRAME.set([0xff, 0xfb, 0x90, 0xc0]);
const silentMp3 = (chars) => Buffer.concat(Array.from({ length: Math.max(4, Math.ceil(chars / 8)) }, () => FRAME));
const fakeOr = createServer((req, res) => {
  if (req.url.startsWith("/api/v1/models")) { res.end(JSON.stringify({ data: [{ id: "microsoft/mai-voice-2.1-flash", name: "MAI Voice", pricing: { prompt: "0.000005" }, supported_voices: ["en-US-Harper:MAI-Voice-2.1-Flash"] }] })); return; }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => { const b = JSON.parse(body); res.writeHead(200, { "Content-Type": "audio/mpeg" }); res.end(silentMp3(b.input.length)); });
});
await new Promise((r) => fakeOr.listen(0, "127.0.0.1", r));

const TMP = process.env.E2E_TMP || tmpdir();
const dataDir = mkdtempSync(join(TMP, "reader-art-e2e-data-"));
let server = null;
function startServer() {
  server = spawn(process.execPath, [join(root, "server", "server.mjs")], {
    env: { ...process.env, READER_SECRET: SECRET, DATA_DIR: dataDir, PORT: String(PORT), HOST: "127.0.0.1", OPENROUTER_API_KEY: "sk-or-e2e-fake", OPENROUTER_BASE: `http://127.0.0.1:${fakeOr.address().port}/api/v1` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
}
startServer();
for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE)).ok) break; } catch {} await sleep(100); }

// ── Chrome over raw CDP (the same small harness as ipad-e2e.mjs) ──
const profile = mkdtempSync(join(TMP, "reader-art-e2e-chrome-"));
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
  await s("Page.enable"); await s("Runtime.enable");
  const page = {
    name, s,
    async ev(expr) {
      const r = await s("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
      return r.result.value;
    },
    async go(url) { await s("Page.navigate", { url }); await sleep(800); },
    async until(expr, ms = 15000, label = expr) {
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
    async tapEl(selector) {
      const r = await page.ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el || el.closest("[hidden]")) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
      if (!r) throw new Error(`${name}: no visible element ${selector}`);
      await page.tap(r.x, r.y);
    },
    async shot(file) { const r = await s("Page.captureScreenshot", { format: "png" }); writeFileSync(join(shots, `${file}.png`), Buffer.from(r.data, "base64")); },
    debug: () => page.ev("Reader.debug()"),
  };
  await s("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true, screenOrientation: width > height ? { type: "landscapePrimary", angle: 90 } : { type: "portraitPrimary", angle: 0 } });
  await s("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  return page;
}

let failed = 0, passed = 0;
const check = (label, ok, detail = "") => { console.log(`${ok ? "✔" : "✘"} ${label}${ok ? "" : `  → ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`); ok ? passed++ : failed++; };

// Chrome headless has no voices: a pretend engine that sends a word event every 25 ms.
const FAKE_SPEECH = `(() => {
  class U { constructor(text) { this.text = text; this.rate = 1; this.voice = null; this.lang = ""; } }
  const voices = [{ name: "Samantha", lang: "en-US" }, { name: "Ava (Premium)", lang: "en-US" }];
  let timer = null, current = null;
  const synth = { speaking: false, pending: false, getVoices: () => voices, addEventListener() {},
    speak(u) { this.cancel(); current = u; this.speaking = true; let i = 0; const words = [...u.text.matchAll(/\\S+/g)];
      setTimeout(() => u.onstart && u.onstart({}), 5);
      timer = setInterval(() => { if (i < words.length) { u.onboundary && u.onboundary({ name: "word", charIndex: words[i].index, charLength: words[i][0].length }); i++; } else { clearInterval(timer); synth.speaking = false; u.onend && u.onend({}); } }, 25); },
    cancel() { clearInterval(timer); if (current && this.speaking) { const u = current; current = null; this.speaking = false; u.onerror && u.onerror({ error: "interrupted" }); } } };
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = U;
})();`;

// The article, as the extension's articleCopy() makes it.
const ID = "lmh7e2e9ab1";
const body = (n) => `Paragraph ${n}: honeybee scouts explore the land around the old hive, and each one returns to dance for the site it found. The dance is long when the site is good and short when it is poor, so the better sites draw more scouts over time.`;
const paragraphs = ["How Bees Choose a Home", ...Array.from({ length: 6 }, (_, i) => body(i + 1)), "The Quorum", ...Array.from({ length: 6 }, (_, i) => body(i + 7)), "What It Means for Us", ...Array.from({ length: 6 }, (_, i) => body(i + 13))];
paragraphs[2] = "Read the original study for the details. " + paragraphs[2];
const COPY = {
  id: ID, source: "web", rich: true, url: "https://example.com/bees", title: "How Bees Choose a Home", site: "example.com", lang: "en", byline: "Dana Reyes", published: "2026-10-17",
  paragraphs, levels: [[0, 1], [7, 2], [14, 2]], links: [[2, 9, 23, "https://example.com/study"]],
  figures: [{ before: 1, src: "img0", alt: "A swarm on a branch" }, { before: 8, src: "img1", alt: "Scouts dancing" }], savedAt: Date.now(),
};
const api = (path, init = {}) => fetch(`${BASE}${path}`, { ...init, headers: { "X-Reader": "1", ...(init.headers || {}) } });

// Select characters [from, to) of paragraph i (as a long press and drag would).
const SELECT = (i, from, to, j = i, to2 = to) => `(() => {
  const nodesOf = (el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.parentElement.closest("[data-x]") ? 2 : 1 }); const out = []; for (let n; (n = w.nextNode());) out.push(n); return out; };
  const point = (el, off) => { let pos = 0; for (const n of nodesOf(el)) { if (off <= pos + n.length) return [n, off - pos]; pos += n.length; } };
  const a = document.querySelector('#r-text [data-i="${i}"]'), b = document.querySelector('#r-text [data-i="${j}"]');
  const r = document.createRange(); r.setStart(...point(a, ${from})); r.setEnd(...point(b, ${to2}));
  const s = getSelection(); s.removeAllRanges(); s.addRange(r); return r.toString(); })()`;
// The middle of a highlight's first box on screen.
const HL_POINT = (hid) => `(() => { const h = SyncModel.highlights(Net.state(Reader.debug().id)).find((x) => x.id === ${JSON.stringify(hid)}); if (!h) return null;
  const el = document.querySelector('#r-text [data-i="' + h.index + '"]'); const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.parentElement.closest("[data-x]") ? 2 : 1 });
  let pos = 0, r = document.createRange(), started = false; for (let n; (n = w.nextNode());) { if (!started && h.start <= pos + n.length) { r.setStart(n, h.start - pos); started = true; } if (started && h.end <= pos + n.length) { r.setEnd(n, h.end - pos); break; } pos += n.length; }
  const b = [...r.getClientRects()].find((x) => x.width > 4); return b ? { x: b.left + Math.min(20, b.width / 2), y: b.top + b.height / 2 } : null; })()`;
const STATE = `SyncModel.highlights(Net.state(Reader.debug().id)).map((h) => ({ id: h.id, color: h.color, note: h.note, index: h.index, start: h.start, end: h.end, quote: h.quote }))`;

try {
  // ── The extension pushes an article (copy, then its two pictures) ──
  const put = await api(`api/articles/${ID}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(COPY) });
  const img0 = await api(`api/articles/${ID}/images/img0`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: png(240, 160, [196, 140, 40]) });
  const img1 = await api(`api/articles/${ID}/images/img1`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: png(200, 200, [60, 120, 200]) });
  check("the article and its pictures are accepted through the API", put.status === 201 && img0.status === 201 && img1.status === 201, [put.status, img0.status, img1.status]);

  const A = await newPage("A", 1180, 820);
  await A.s("Page.addScriptToEvaluateOnNewDocument", { source: FAKE_SPEECH });
  await A.go(BASE);
  await A.until(`document.querySelectorAll("#lib-articles .article").length === 1`, 10000, "the Articles section");
  const row = await A.ev(`({ head: document.getElementById("lib-articles-head").textContent, wrap: !document.getElementById("lib-articles-wrap").hidden, empty: !document.getElementById("lib-empty").hidden,
    site: document.querySelector("#lib-articles .article-site").textContent, title: document.querySelector("#lib-articles .article-title").textContent, line: document.querySelector("#lib-articles .book-line").textContent })`);
  await A.shot("art-01-library");
  check("the library shows the article in its own Articles section: site · date, title, read and listen time", row.wrap && !row.empty && row.head === "Articles" && row.site === "example.com · October 17, 2026" && row.title === COPY.title && /^\d+ min read · \d+ min listen · Not downloaded$/.test(row.line), row);

  // ── Open it: downloaded with its pictures, laid out like the extension's Reader ──
  await A.tapEl("#lib-articles .article-open");
  await A.until(`location.hash === "#/article/${ID}" && document.querySelectorAll("#r-text [data-i]").length > 5`, 15000, "the article opening");
  await A.until(`[...document.querySelectorAll("#r-text figure img")].every((i) => i.complete && i.naturalWidth > 0) && document.querySelectorAll("#r-text figure img").length >= 1`, 5000).catch(() => {});
  const view = await A.ev(`(async () => { const d = Reader.debug(); const imgs = await BookStore.images(d.id); const link = document.querySelector('#r-text [data-i="2"] .reader-link');
    return { d, author: document.querySelector(".reader-author")?.textContent, meta: document.querySelector(".reader-meta")?.textContent, original: document.querySelector(".reader-original")?.href,
      headings: [...document.querySelectorAll("#r-text .reader-h")].map((h) => h.tagName + ":" + h.textContent), stored: Object.keys(imgs).sort(), shownImgs: [...document.querySelectorAll("#r-text figure img")].map((i) => i.src.slice(0, 5)),
      link: link && { text: link.textContent, href: link.href, target: link.target }, toc: [...document.querySelectorAll("#r-toc-list .toc-item")].map((b) => b.firstChild.textContent), tocTab: !document.getElementById("r-tab-toc").hidden, audioBtn: !document.getElementById("r-audio").hidden }; })()`);
  await A.shot("art-02-reader");
  check("the Reader shows the byline and \"site · date · Original page\" under the title", view.author === "Dana Reyes" && view.meta === "example.com · October 17, 2026 · Original page ↗" && view.original === "https://example.com/bees", view);
  check("headings, paragraphs and both pictures (kept on the device) are laid out", view.headings.length === 3 && /^H2:How Bees/.test(view.headings[0]) && /^H3:The Quorum/.test(view.headings[1]) && view.stored.join() === "img0,img1" && view.shownImgs.length >= 1 && view.shownImgs.every((s) => s === "blob:"), view);
  check("links open outside the app (absolute https, new tab), contents come from its 3 headings, no chapter-audio button", view.link && view.link.text === "original study" && view.link.href === "https://example.com/study" && view.link.target === "_blank" && view.toc.length === 3 && view.tocTab && !view.audioBtn && view.d.article, view);

  // ── Highlights: select, pick a colour ──
  await A.ev(`localStorage.setItem("reader-narration-v1", "apple"); true`);
  const quote = await A.ev(SELECT(3, 16, 46));
  await A.until(`!document.getElementById("r-hl-bar").hidden`, 3000, "the highlight bar");
  await A.shot("art-03-select");
  await A.tapEl(`#r-hl-bar [data-hl-color="green"]`);
  await sleep(300);
  let hs = await A.ev(STATE);
  const drawn = await A.ev(`({ green: CSS.highlights.has("hl-green"), bar: document.getElementById("r-hl-bar").hidden, sel: getSelection().isCollapsed })`);
  check("selecting text shows the colour bar; green makes a highlight of exactly that text, drawn in the page", hs.length === 1 && hs[0].color === "green" && hs[0].quote === quote.trim() && hs[0].index === 3 && hs[0].start === 16 && drawn.green && drawn.bar && drawn.sel, { hs, quote, drawn });
  // Across two paragraphs: one highlight per paragraph.
  await A.ev(SELECT(4, 100, 0, 5, 30));
  await A.until(`!document.getElementById("r-hl-bar").hidden`, 3000);
  await A.tapEl(`#r-hl-bar [data-hl-color="blue"]`);
  await sleep(300);
  hs = await A.ev(STATE);
  check("a selection across two paragraphs makes one highlight in each", hs.length === 3 && hs.filter((h) => h.color === "blue").map((h) => h.index).join() === "4,5", hs);

  // ── Tap a highlight: change its colour, add a note ──
  const first = hs.find((h) => h.color === "green");
  let pt = await A.ev(HL_POINT(first.id));
  await A.tap(pt.x, pt.y);
  const pop = await A.ev(`({ shown: !document.getElementById("r-hl-pop").hidden, pressed: document.querySelector('#r-hl-pop [aria-pressed="true"]')?.dataset.hlColor, play: !document.getElementById("r-play-here").hidden })`);
  check("tapping a highlight opens its popover (its colour marked), not Play from here", pop.shown && pop.pressed === "green" && !pop.play, pop);
  await A.tapEl(`#r-hl-pop [data-hl-color="pink"]`);
  await A.tapEl("#r-hl-pop-edit");
  await A.until(`!document.getElementById("r-hl-note").hidden`, 2000, "the note editor");
  await A.ev(`document.getElementById("r-hl-note-text").value = "Waggle dance = a vote"; true`);
  await A.shot("art-04-note");
  await A.tapEl("#r-hl-note-save");
  await sleep(300);
  hs = await A.ev(STATE);
  const edited = hs.find((h) => h.id === first.id);
  check("the popover changes the colour to pink and saves a note (shown underlined)", edited.color === "pink" && edited.note === "Waggle dance = a vote" && (await A.ev(`CSS.highlights.has("hl-pink") && CSS.highlights.has("hl-note") && !CSS.highlights.has("hl-green")`)), edited);
  await A.tapEl("#r-toc-toggle");
  await A.tapEl("#r-tab-hls");
  const list = await A.ev(`[...document.querySelectorAll("#r-hl-list li")].map((li) => ({ quote: li.querySelector(".hl-quote").className, note: li.querySelector(".hl-note-text")?.textContent || "" }))`);
  await A.shot("art-05-highlight-list");
  check("the Highlights tab lists them in reading order with colour and note", list.length === 3 && /hl-pink/.test(list[0].quote) && list[0].note === "Waggle dance = a vote" && /hl-blue/.test(list[1].quote), list);
  await A.tapEl("#r-scrim");

  // ── Narration over highlights: the word lights up, the highlights stay ──
  const para = await A.ev(`(() => { const v = document.getElementById("r-pages").getBoundingClientRect(); const p = document.querySelector('#r-text [data-i="1"]'); const r = [...p.getClientRects()].find((x) => x.left >= v.left && x.right <= v.right && x.height > 12); return r ? { x: r.left + r.width / 2, y: r.top + 8 } : null; })()`);
  if (para) { await A.tap(para.x, para.y); await A.tapEl("#r-play-here"); }
  await A.until(`Reader.debug().mode === "speech" && CSS.highlights.has("reader-word")`, 5000, "narration").catch(() => {});
  await sleep(500);
  const n1 = await A.ev(`({ d: Reader.debug(), word: CSS.highlights.has("reader-word"), sentence: CSS.highlights.has("reader-sentence"), mine: ["hl-pink", "hl-blue"].every((n) => CSS.highlights.has(n)), pri: CSS.highlights.get("reader-word")?.priority > CSS.highlights.get("hl-blue")?.priority })`);
  await sleep(600);
  const n2 = await A.ev(`Reader.debug().current`);
  await A.shot("art-06-narration");
  check("tap a paragraph → Play from here reads the article, the word lit up over the highlights, moving on", para && n1.d.mode === "speech" && n1.d.voice === "apple" && n1.d.current.index >= 1 && n1.word && n1.sentence && n1.mine && n1.pri && (n2.index > n1.d.current.index || n2.charIndex > n1.d.current.charIndex), { para, n1, n2 });
  await A.ev(`document.getElementById("r-play").click(); true`);
  // The cloud voice reads articles too (fake OpenRouter, silent).
  await A.ev(`localStorage.setItem("reader-narration-v1", "cloud"); true`);
  if (para) { await A.tap(para.x, para.y); await A.tapEl("#r-play-here"); }
  const cloud = await A.until(`Reader.debug().voice === "cloud" && !CloudNarrator.element.paused && CSS.highlights.has("reader-word")`, 10000, "the cloud voice").catch(() => false);
  check("the cloud voice reads the article with the word lit up", !!cloud, await A.debug());
  await A.ev(`document.getElementById("r-play").click(); true`);
  // The place being read is saved a moment after it moves (as for books).
  await A.until(`SyncModel.value(Net.state(Reader.debug().id), "progress", null)`, 6000, "A's place saved");
  await A.ev(`Net.flush()`);
  await A.until(`Net.pending === 0`, 5000, "A's sync");
  const prog = await A.ev(`SyncModel.value(Net.state(Reader.debug().id), "progress", null)`);

  // ── A second iPad: the same highlights, and changes going both ways ──
  const B = await newPage("B", 820, 1180);
  await B.s("Page.addScriptToEvaluateOnNewDocument", { source: FAKE_SPEECH });
  await B.go(BASE);
  await B.until(`document.querySelectorAll("#lib-articles .article").length === 1`, 10000, "B's library");
  await B.tapEl("#lib-articles .article-open");
  await B.until(`document.querySelectorAll("#r-text [data-i]").length > 5`, 15000, "B opening the article");
  await sleep(600);
  const bView = await B.ev(`({ d: Reader.debug(), hs: ${STATE}, pink: CSS.highlights.has("hl-pink"), blue: CSS.highlights.has("hl-blue") })`);
  check("B (another browser) gets A's highlights with colours and note, and A's place", bView.hs.length === 3 && bView.hs.some((h) => h.color === "pink" && h.note === "Waggle dance = a vote") && bView.blue && bView.d.cols === 1 && prog && bView.d.visible[0] <= prog.index && bView.d.visible[1] >= prog.index, { bView, prog });
  await B.shot("art-07-B-synced");
  // B removes the blue highlight in paragraph 4 and recolours the pink one yellow.
  const blue4 = bView.hs.find((h) => h.color === "blue" && h.index === 4);
  await B.ev(`(() => { const h = SyncModel.highlights(Net.state(Reader.debug().id)).find((x) => x.id === ${JSON.stringify(blue4.id)}); Reader.debug(); return !!h; })()`);
  await B.ev(`Reader.debug().id && (document.querySelector('#r-text [data-i="4"]').scrollIntoView(), true)`);
  // Go to it through the Highlights list, then tap it.
  await B.tapEl("#r-toc-toggle");
  await B.tapEl("#r-tab-hls");
  await B.tapEl(`#r-hl-list li[data-id="${blue4.id}"] .mark-go`);
  await sleep(400);
  pt = await B.ev(HL_POINT(blue4.id));
  if (pt) await B.tap(pt.x, pt.y);
  await B.until(`!document.getElementById("r-hl-pop").hidden`, 2000, "B's popover").catch(() => {});
  await B.tapEl("#r-hl-pop-del");
  await B.ev(`(() => { const h = SyncModel.highlights(Net.state(Reader.debug().id)).find((x) => x.color === "pink"); Net.change(Reader.debug().id, "highlight", HighlightModel.edit(h, { color: "yellow" })); return true; })()`);
  await B.ev(`Net.flush()`);
  await B.until(`Net.pending === 0`, 5000, "B's sync");
  await A.ev(`Net.flush()`);
  await A.until(`${STATE}.length === 2`, 5000, "A receiving B's changes").catch(() => {});
  const aAfter = await A.ev(`({ hs: ${STATE}, yellow: CSS.highlights.has("hl-yellow"), pink: CSS.highlights.has("hl-pink") })`);
  check("B's delete and recolour reach A, which redraws without reopening", aAfter.hs.length === 2 && !aAfter.hs.some((h) => h.id === blue4.id) && aAfter.hs.find((h) => h.id === first.id).color === "yellow" && aAfter.yellow && !aAfter.pink, aAfter);
  // And A's new highlight reaches B.
  await A.ev(SELECT(9, 0, 40));
  await A.until(`!document.getElementById("r-hl-bar").hidden`, 3000);
  await A.tapEl(`#r-hl-bar [data-hl-color="pink"]`);
  await A.ev(`Net.flush()`);
  await A.until(`Net.pending === 0`, 5000);
  await B.ev(`Net.flush()`);
  await B.until(`${STATE}.some((h) => h.index === 9 && h.color === "pink")`, 5000, "B receiving A's new highlight").catch(() => {});
  const serverState = (await (await api("api/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()).books[ID];
  const live = Object.values(serverState.highlights).filter((h) => !h.deleted);
  check("A's new highlight reaches B; the server keeps 3 live highlights and the removed one as a tombstone", (await B.ev(`${STATE}.length`)) === 3 && live.length === 3 && serverState.highlights[blue4.id].deleted === true, serverState.highlights);

  // ── Offline: the server is gone; the article, its pictures and highlights still open ──
  server.kill();
  await sleep(400);
  await A.ev(`location.hash = "#/"; true`);
  await A.s("Page.reload", { ignoreCache: false });
  await sleep(1500);
  await A.until(`document.querySelectorAll("#lib-articles .article").length === 1`, 10000, "offline library");
  const offRow = await A.ev(`({ status: document.getElementById("lib-status").textContent, line: document.querySelector("#lib-articles .book-line").textContent })`);
  check("offline reload: the library lists the article as on this iPad (pictures too)", offRow.status === "Offline" && /On this iPad$/.test(offRow.line), offRow);
  await A.tapEl("#lib-articles .article-open");
  await A.until(`document.querySelectorAll("#r-text [data-i]").length > 5`, 10000, "the article offline");
  await A.ev(`document.getElementById("r-toc-toggle").click(); [...document.querySelectorAll("#r-toc-list .toc-item")][1].click(); true`);
  await sleep(500);
  await A.until(`[...document.querySelectorAll("#r-text figure img")].length === 2 && [...document.querySelectorAll("#r-text figure img")].every((i) => i.complete && i.naturalWidth > 0)`, 5000, "pictures offline").catch(() => {});
  const off = await A.ev(`({ imgs: [...document.querySelectorAll("#r-text figure img")].map((i) => [i.src.slice(0, 5), i.naturalWidth]), hs: ${STATE}.length, drawn: CSS.highlights.has("hl-pink"), dot: document.getElementById("r-sync").dataset.state })`);
  await A.shot("art-08-offline");
  check("offline: the article opens with both pictures from the device and its highlights drawn", off.imgs.length === 2 && off.imgs.every(([s, w]) => s === "blob:" && w > 0) && off.hs === 3 && off.drawn && off.dot === "offline", off);
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  failed++;
  console.log(`✘ ${error.message}`);
  if (errors.length) console.log(`  page errors: ${errors.join(" | ")}`);
} finally {
  console.log(`\n${passed} passed, ${failed} failed. Screenshots in test/e2e/shots/art-*.png`);
  try { ws.close(); } catch {}
  chrome.kill();
  if (server) server.kill();
  fakeOr.close();
  await sleep(300);
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}
