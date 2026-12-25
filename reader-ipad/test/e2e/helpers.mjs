// Shared by the phone and Worker end-to-end tests: a local server (Node, or the Worker under a purely
// local `wrangler dev`) with a throwaway secret and an empty temp store, a fake OpenRouter (no network,
// no spending), small generated books, and headless browser pages at a given size with touch. Nothing
// here reads .env or .dev.vars, and every temp folder and process goes when the test ends.
import "../../../edge-sidebar-dev/tmp-cleanup.mjs";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const pick = (from, n) => from + Math.floor(Math.random() * n);
export const newSecret = () => randomBytes(24).toString("base64url");

// ── Fake OpenRouter: a price list and silent MP3s ──
export async function fakeOpenRouter() {
  const calls = [];
  const FRAME = Buffer.alloc(417); FRAME.set([0xff, 0xfb, 0x90, 0xc0]);
  const server = createServer((req, res) => {
    if (req.url.startsWith("/api/v1/models")) { res.end(JSON.stringify({ data: [{ id: "microsoft/mai-voice-2.1-flash", name: "MAI Voice", pricing: { prompt: "0.000005" }, supported_voices: ["en-US-Harper:MAI-Voice-2.1-Flash"] }] })); return; }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => { const b = JSON.parse(body); calls.push(b); res.writeHead(200, { "Content-Type": "audio/mpeg" }); res.end(Buffer.concat(Array.from({ length: Math.max(4, Math.ceil(b.input.length / 8)) }, () => FRAME))); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { calls, base: `http://127.0.0.1:${server.address().port}/api/v1`, close: () => server.close() };
}

// ── Servers ──
async function waitFor(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if ((await fetch(url)).status === 200) return; } catch {} await sleep(150); }
  throw new Error("the server didn't start");
}
export async function startNode({ secret, port, dataDir, openrouter = "" }) {
  const child = spawn(process.execPath, [join(root, "server", "server.mjs")], { stdio: ["ignore", "ignore", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, READER_SECRET: secret, DATA_DIR: dataDir, PORT: String(port), HOST: "127.0.0.1", OPENROUTER_API_KEY: openrouter ? "sk-or-e2e-fake" : "", ...(openrouter ? { OPENROUTER_BASE: openrouter } : {}) } });
  child.stderr.on("data", (d) => process.stderr.write(`[server] ${String(d).split(secret).join("<secret>")}`));
  await waitFor(`http://127.0.0.1:${port}/r/${secret}/`, 10000);
  return { stop: async () => { child.kill(); await sleep(400); } };
}
// `wrangler dev`, local only: its own config, secrets file, R2 folder and HOME in a temp folder (so the
// project's .dev.vars and any wrangler login are never read), no metrics, and every proxy-aware request
// outside this Mac refused.
export async function startWorker({ secret, port, inspectorPort, dir, openrouter = "", main = join(root, "worker", "index.mjs"), vars = {}, wait = `/r/${secret}/` }) {
  mkdirSync(join(dir, "home"), { recursive: true });
  const all = { TZ: "Asia/Saigon", AUDIO_DAILY_CAP_USD: "5", AUDIO_REQUEST_CAP_USD: "2", MAX_UPLOAD_MB: "95", ...(openrouter ? { OPENROUTER_BASE: openrouter } : {}), ...vars };
  // The same settings as wrangler.toml, with absolute paths.
  writeFileSync(join(dir, "wrangler.toml"), `name = "reader-ipad"
main = ${JSON.stringify(main)}
compatibility_date = "2025-09-01"
[assets]
directory = ${JSON.stringify(join(root, "app"))}
binding = "ASSETS"
run_worker_first = true
html_handling = "none"
not_found_handling = "none"
[[r2_buckets]]
binding = "BOOKS"
bucket_name = "reader-ipad"
[vars]
${Object.entries(all).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join("\n")}
[triggers]
crons = ["* * * * *"]
`);
  writeFileSync(join(dir, ".dev.vars"), `READER_SECRET=${secret}\nOPENROUTER_API_KEY=${openrouter ? "sk-or-e2e-fake" : ""}\n`);
  const log = [];
  const child = spawn(process.execPath, [join(root, "node_modules", "wrangler", "bin", "wrangler.js"), "dev", "--local", "--config", join(dir, "wrangler.toml"), "--persist-to", join(dir, "state"),
    "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(inspectorPort), "--show-interactive-dev-session=false"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: join(dir, "home"), TMPDIR: dir, CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_SEND_ERROR_REPORTS: "false", WRANGLER_HIDE_BANNER: "true", CLOUDFLARE_CF_FETCH_ENABLED: "false",
      HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost" } });
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => log.push(String(d).split(secret).join("<secret>")));
  try { await waitFor(`http://127.0.0.1:${port}${wait}`, 60000); }
  catch (error) { child.kill(); throw new Error(`${error.message}: ${log.join("").slice(-1500)}`); }
  // wrangler stops its workerd on SIGINT.
  return { log, stop: async () => { child.kill("SIGINT"); for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i++) await sleep(100); if (child.exitCode === null) child.kill("SIGKILL"); await sleep(300); } };
}

// ── Generated books ──
const WORDS = "the river moved slowly past old houses while a reader on the bank turned another page and thought about how a good sentence carries its weight across time without ever asking to be noticed by anyone".split(" ");
export function sentence(seed, n = 14) { let x = seed * 7919 + 13; const out = []; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) % 2147483648; out.push(WORDS[x % WORDS.length]); } const s = out.join(" "); return s[0].toUpperCase() + s.slice(1) + "."; }
export const para = (seed, sentences = 4) => Array.from({ length: sentences }, (_, i) => sentence(seed * 31 + i)).join(" ");
// An EPUB with a cover, `pictures` noise PNGs (each about `pictureKb` KB) spread over the chapters, a
// footnote in the first chapter and `chapters` × `paras` paragraphs. Made with Python's zipfile.
export function makeEpub(file, { title, author, chapters = 3, paras = 8, pictures = 1, pictureKb = 20 }) {
  const id = (i) => `pic${i}`;
  const perChapter = (c) => Array.from({ length: pictures }, (_, i) => i).filter((i) => i % chapters === c);
  const files = {
    "META-INF/container.xml": `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    "OEBPS/content.opf": `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${title}</dc:identifier><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator><dc:language>en</dc:language><meta name="cover" content="cover"/></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>${Array.from({ length: pictures }, (_, i) => `<item id="${id(i)}" href="images/${id(i)}.png" media-type="image/png"/>`).join("")}${Array.from({ length: chapters }, (_, c) => `<item id="c${c}" href="c${c}.xhtml" media-type="application/xhtml+xml"/>`).join("")}</manifest><spine>${Array.from({ length: chapters }, (_, c) => `<itemref idref="c${c}"/>`).join("")}</spine></package>`,
    "OEBPS/nav.xhtml": `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>${Array.from({ length: chapters }, (_, c) => `<li><a href="c${c}.xhtml">Chapter ${c + 1}: a title that is long enough to wrap on a phone</a></li>`).join("")}</ol></nav></body></html>`,
  };
  for (let c = 0; c < chapters; c++) {
    const pics = perChapter(c);
    files[`OEBPS/c${c}.xhtml`] = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Chapter ${c + 1}</title></head><body><h1>Chapter ${c + 1}: a title that is long enough to wrap on a phone</h1>${Array.from({ length: paras }, (_, k) => `<p>${title} ${c + 1}.${k + 1} ${para(c * 1000 + k + 1)}${c === 0 && k === 0 ? `<a epub:type="noteref" href="#n1">1</a>` : ""}</p>${k % 8 === 3 && pics.length ? `<figure><img src="images/${id(pics.shift())}.png" alt="Picture"/></figure>` : ""}`).join("")}${pics.map((i) => `<figure><img src="images/${id(i)}.png" alt="Picture"/></figure>`).join("")}${c === 0 ? `<aside epub:type="footnote" id="n1"><p>1. A short note about the first paragraph.</p></aside>` : ""}</body></html>`;
  }
  const spec = `${file}.json`;
  writeFileSync(spec, JSON.stringify({ files, pictures, kb: pictureKb }));
  execFileSync("python3", ["-I", "-c", `import json,sys,zipfile,zlib,struct,random
d=json.load(open(sys.argv[1])); rnd=random.Random(7)
def png(kb):
    w=max(16,int((kb*1024/3/0.75)**0.5)); h=max(12,int(w*0.75))
    raw=b"".join(b"\\0"+rnd.randbytes(w*3) for _ in range(h))
    ch=lambda t,b: struct.pack(">I",len(b))+t+b+struct.pack(">I",zlib.crc32(t+b))
    return b"\\x89PNG\\r\\n\\x1a\\n"+ch(b"IHDR",struct.pack(">IIBBBBB",w,h,8,2,0,0,0))+ch(b"IDAT",zlib.compress(raw,1))+ch(b"IEND",b"")
z=zipfile.ZipFile(sys.argv[2],"w")
z.writestr(zipfile.ZipInfo("mimetype"),"application/epub+zip",compress_type=zipfile.ZIP_STORED)
for k,v in d["files"].items(): z.writestr(k,v,compress_type=zipfile.ZIP_DEFLATED)
z.writestr("OEBPS/images/cover.png",png(30),compress_type=zipfile.ZIP_DEFLATED)
for i in range(d["pictures"]): z.writestr("OEBPS/images/pic%d.png"%i,png(d["kb"]),compress_type=zipfile.ZIP_DEFLATED)
z.close()`, spec, file]);
  rmSync(spec);
  return file;
}

// ── Browser ──
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export async function startBrowser(cdpPort) {
  const profile = mkdtempSync(join(tmpdir(), "reader-phone-chrome-"));
  const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
  let version;
  for (let i = 0; i < 200 && !version; i++) { try { version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json(); } catch {} await sleep(150); }
  if (!version) throw new Error("the browser didn't start");
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let seq = 0;
  const pending = new Map(), errors = [], sessions = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    if (m.method === "Runtime.exceptionThrown") errors.push(`${sessions.get(m.sessionId) || "?"}: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
  };
  const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  async function page(name, width, height, shotsDir) {
    const { browserContextId } = await cdp("Target.createBrowserContext");
    const { targetId } = await cdp("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await cdp("Target.attachToTarget", { targetId, flatten: true });
    sessions.set(sessionId, name);
    const s = (method, params) => cdp(method, params, sessionId);
    await s("Page.enable"); await s("Runtime.enable"); await s("DOM.enable");
    const p = {
      name, s,
      async size(w, h) {
        await s("Emulation.setDeviceMetricsOverride", { width: w, height: h, screenWidth: w, screenHeight: h, deviceScaleFactor: 2, mobile: true, screenOrientation: w > h ? { type: "landscapePrimary", angle: 90 } : { type: "portraitPrimary", angle: 0 } });
        await s("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      },
      async ev(expr) {
        const r = await s("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
        return r.result.value;
      },
      async go(url) { await s("Page.navigate", { url }); await sleep(800); },
      async until(expr, ms = 15000, label = expr) {
        const end = Date.now() + ms;
        let last;
        while (Date.now() < end) { try { last = await p.ev(expr); if (last) return last; } catch {} await sleep(150); }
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
        await sleep(350);
      },
      async tapEl(selector) {
        const r = await p.ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
        if (!r) throw new Error(`${name}: no element ${selector}`);
        await p.tap(r.x, r.y);
      },
      async files(selector, paths) {
        const { root: doc } = await s("DOM.getDocument", { depth: 1 });
        const { nodeId } = await s("DOM.querySelector", { nodeId: doc.nodeId, selector });
        await s("DOM.setFileInputFiles", { nodeId, files: paths });
      },
      async shot(file) { if (!shotsDir) return; const r = await s("Page.captureScreenshot", { format: "png" }); writeFileSync(join(shotsDir, `${file}.png`), Buffer.from(r.data, "base64")); },
      debug: () => p.ev("Reader.debug()"),
    };
    await p.size(width, height);
    return p;
  }
  return { page, errors, close: async () => { try { ws.close(); } catch {} chrome.kill(); await sleep(300); rmSync(profile, { recursive: true, force: true }); } };
}

export function checker() {
  const c = { passed: 0, failed: 0, check(label, ok, detail = "") { console.log(`${ok ? "✔" : "✘"} ${label}${ok ? "" : `  → ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`); ok ? c.passed++ : c.failed++; } };
  return c;
}

// Elements on the page now that are out of the window, or smaller to tap than 44 px (buttons in the book's
// own text are left out, as is the page-turn strip at each edge).
export const LAYOUT = `(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && el.checkVisibility(); };
  const name = (el) => (el.id ? "#" + el.id : "." + String(el.className).split(" ")[0]) + " " + Math.round(el.getBoundingClientRect().width) + "×" + Math.round(el.getBoundingClientRect().height);
  const small = [], outside = [];
  for (const el of document.querySelectorAll("button, select, summary, label.switch, textarea")) {
    if (!vis(el) || el.closest("#r-text") || el.classList.contains("turn")) continue;
    const r = el.getBoundingClientRect();
    if (r.height < 43.5 || r.width < 43.5) small.push(name(el));
    if (r.left < -0.5 || r.right > innerWidth + 0.5) outside.push(name(el));
  }
  for (const el of document.querySelectorAll(".sheet, .drawer, .player, .hl-bar, .note-pop, .toast, .float-pill, .reader-top, .chip-play, .chip-resume")) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5) outside.push(name(el));
  }
  // Text that doesn't fit its box in the player and the top line.
  const clash = [];
  const boxes = [...document.querySelectorAll("#r-bar > *")].filter(vis).map((el) => ({ el, r: (() => { const g = document.createRange(); g.selectNodeContents(el); return el.tagName === "BUTTON" ? el.getBoundingClientRect() : g.getBoundingClientRect(); })() })).filter((b) => b.r.width);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) { const a = boxes[i].r, b = boxes[j].r; if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) clash.push(name(boxes[i].el) + " / " + name(boxes[j].el)); }
  return { small, outside, clash, scrollX: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth };
})()`;
export const layoutOk = (l) => l.small.length === 0 && l.outside.length === 0 && l.clash.length === 0 && l.scrollX <= 0;
