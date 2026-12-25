// The Reader's HTTP service as a Web-standard handler (Request in, Response out): the PWA's files
// and a small JSON API, all under /r/<READER_SECRET>/. Node (server/app.mjs) and the Worker
// (worker/index.mjs) both run this; they differ only in the store, the platform and how the
// app's own files are found. No Node built-ins here.
import { checkSecret, stripSecret, createLimiter } from "./guard.mjs";
import { createLibrary } from "./library.mjs";
import { createArticles } from "./articles.mjs";
import { ArticleModel } from "./shared.mjs";
import { createTts } from "./tts.mjs";

export const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };
export const extOf = (path) => { const m = /\.[^./]+$/.exec(path); return m ? m[0] : ""; };

// Headers on every answer: never indexed, never leak the secret link in a Referer, no sniffing.
export const BASE_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};
const CSP = "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self' blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const send = (status, body = null, headers = {}) => new Response(body, { status, headers: { ...BASE_HEADERS, ...headers } });
const json = (status, data) => send(status, JSON.stringify(data), { "Content-Type": "application/json", "Cache-Control": "no-store" });
const notFound = () => send(404, "Not found", { "Content-Type": "text/plain; charset=utf-8" });
const fail = (status, message) => json(status, { error: message });

// A stored file with byte ranges, so audio can seek while streaming.
export async function sendStored(request, store, key, type, extra = {}) {
  const head = await store.head(key);
  if (!head) return null;
  const etag = head.httpEtag || `"${head.etag}"`;
  const headers = { "Content-Type": type, "Accept-Ranges": "bytes", ETag: etag, "Cache-Control": "no-cache", ...extra };
  if (request.headers.get("if-none-match") === etag) return send(304, null, headers);
  const isHead = request.method === "HEAD";
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") || "");
  if (range) {
    let start = range[1] ? Number(range[1]) : head.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : head.size - 1;
    start = Math.max(0, start); end = Math.min(head.size - 1, end);
    if (start > end) return send(416, null, { ...headers, "Content-Range": `bytes */${head.size}` });
    const obj = isHead ? null : await store.get(key, { range: { offset: start, length: end - start + 1 } });
    return send(206, obj ? obj.body : null, { ...headers, "Content-Range": `bytes ${start}-${end}/${head.size}`, "Content-Length": String(end - start + 1) });
  }
  const obj = isHead ? null : await store.get(key);
  if (!isHead && !obj) return null;
  return send(200, obj ? obj.body : null, { ...headers, "Content-Length": String(head.size) });
}

// Read a body up to `limit` bytes. Too much → 413, without reading the rest.
async function readBytes(request, limit) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { reader.cancel().catch(() => {}); throw Object.assign(new Error("Too much data."), { status: 413 }); }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
async function readJsonBody(request, limit = 1e6) {
  const bytes = await readBytes(request, limit);
  try { return JSON.parse(new TextDecoder().decode(bytes) || "{}"); }
  catch { throw Object.assign(new Error("That isn't valid JSON."), { status: 400 }); }
}

// config: secret, store, platform, staticFile(request, path) → Response | null, and the audio
// settings (openrouterKey, openrouterBase, ttsModel, ttsVoice, dailyCap, requestCap, timeZone…).
// Returns { handle(request, { ip, defer }), tts }; `defer(promise)` keeps background work going
// after the answer (ctx.waitUntil on Workers).
export function createHandler(config) {
  const secret = checkSecret(config.secret);
  const prefix = `/r/${secret}`;
  const { store, platform } = config;
  const library = createLibrary({ store, platform });
  const articles = createArticles({ store });
  const tts = createTts({ store, platform, library, apiKey: config.openrouterKey, base: config.openrouterBase, model: config.ttsModel, defaultVoice: config.ttsVoice,
    dailyCap: config.dailyCap ?? 5, requestCap: config.requestCap ?? 2, fetchImpl: config.fetchImpl || ((...a) => fetch(...a)), log: config.log || console.log, timeZone: config.timeZone,
    runToEnd: config.runToEnd ?? true, chapterRetries: config.chapterRetries ?? 3 });
  const uploads = createLimiter({ limit: config.uploadLimit ?? 30, windowMs: 3600e3 });
  const generates = createLimiter({ limit: config.generateLimit ?? 40, windowMs: 3600e3 });
  // Live narration: ~100 new pieces an hour at 1×; replays come from the store and don't count.
  const pieces = createLimiter({ limit: config.speechLimit ?? 600, windowMs: 3600e3 });
  const maxUpload = (config.maxUploadMb ?? 200) * 1e6;
  // Saved web articles: a copy and its pictures per article, sent by the extension (a backfill can
  // send many at once, so the limits are generous, but still bounded).
  const articleWrites = createLimiter({ limit: config.articleLimit ?? 300, windowMs: 3600e3 });
  const imageWrites = createLimiter({ limit: config.articleImageLimit ?? 4000, windowMs: 3600e3 });
  const maxCopy = config.maxArticleBytes ?? ArticleModel.LIMITS.copyBytes;
  const maxImage = config.maxImageBytes ?? ArticleModel.LIMITS.imageBytes;
  // A picture's answer: never run as a page (an SVG with a script, opened on its own, does nothing).
  const IMAGE_HEADERS = { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox", "Cache-Control": "private, no-cache" };
  const overLimit = (request, limit) => { const n = Number(request.headers.get("content-length")); return Number.isFinite(n) && n > limit; };

  async function api(request, path, url, { ip, defer }) {
    const method = request.method;
    // A custom header on every change: a page on another site can't send one without permission.
    if (method !== "GET" && method !== "HEAD" && request.headers.get("x-reader") !== "1") return fail(403, "Missing X-Reader header.");
    const parts = path.split("/").filter(Boolean); // ["api", "books", id, …]
    // Books, and saved articles (kind "web") beside them.
    // limits: the biggest file an upload takes here (so a client can skip one that's too big up front).
    if (path === "/api/books" && method === "GET") { const [books, list] = await Promise.all([library.list(), articles.list()]); return json(200, { books, articles: list, limits: { uploadBytes: maxUpload } }); }
    if (path === "/api/articles" && method === "GET") return json(200, { articles: await articles.list() });
    if (parts[1] === "articles" && parts[2]) {
      const id = parts[2];
      if (!ArticleModel.validId(id)) return fail(400, "That isn't an article id.");
      if (parts.length === 3 && method === "PUT") {
        if (!articleWrites.take(ip)) return fail(429, "Too many articles sent. Try again in an hour.");
        if (overLimit(request, maxCopy)) return fail(413, `The article is over ${Math.round(maxCopy / 1e6)} MB.`);
        const r = await articles.put(id, await readJsonBody(request, maxCopy));
        return json(r.status === "created" ? 201 : 200, r);
      }
      if (parts.length === 3 && method === "GET") {
        if (!(await articles.meta(id))) return fail(404, "That article isn't in the library.");
        return (await sendStored(request, store, articles.copyKey(id), "application/json", { "Cache-Control": "no-store" })) || fail(404, "That article isn't in the library.");
      }
      if (parts.length === 4 && parts[3] === "meta" && method === "GET") { const m = await articles.meta(id); return m ? json(200, { article: m }) : fail(404, "That article isn't in the library."); }
      if (parts.length === 3 && method === "DELETE") {
        if (!articleWrites.take(ip)) return fail(429, "Too many changes. Try again in an hour.");
        return (await articles.remove(id)) ? json(200, { ok: true }) : fail(404, "That article isn't in the library.");
      }
      if (parts.length === 5 && parts[3] === "images") {
        const key = parts[4];
        if (method === "PUT") {
          if (!imageWrites.take(ip)) return fail(429, "Too many pictures sent. Try again in an hour.");
          if (overLimit(request, maxImage)) return fail(413, `The picture is over ${Math.round(maxImage / 1e6)} MB.`);
          if (!/^image\//.test(request.headers.get("content-type") || "")) return fail(415, "Send the picture with its image/… Content-Type.");
          const bytes = await readBytes(request, maxImage);
          if (!bytes.length) return fail(400, "The picture is empty.");
          const type = ArticleModel.imageType(request.headers.get("content-type"), bytes);
          if (!type) return fail(415, "That isn't a JPEG, PNG, GIF, WebP, AVIF or SVG picture.");
          return json(201, await articles.putImage(id, key, type, bytes));
        }
        if (method === "GET" || method === "HEAD") {
          const found = await articles.imageKey(id, key);
          return (found && (await sendStored(request, store, found.key, found.type, IMAGE_HEADERS))) || notFound();
        }
      }
      return notFound();
    }
    if (path === "/api/books" && method === "POST") {
      if (!uploads.take(ip)) return fail(429, "Too many uploads. Try again in an hour.");
      const length = Number(request.headers.get("content-length"));
      if (length > maxUpload) { const r = fail(413, `The file is over ${Math.max(1, Math.round(maxUpload / 1e6))} MB.`); r.headers.set("Connection", "close"); return r; }
      if (!request.body) return fail(400, "The file is empty.");
      const { book, existing } = await library.upload(request.body, url.searchParams.get("name") || "", maxUpload, Number.isFinite(length) && length > 0 ? length : undefined);
      return json(existing ? 200 : 201, { book, existing });
    }
    // A book sent as its text (and then its pictures), for one whose file the sender doesn't have.
    if (path === "/api/books/text" && method === "POST") {
      if (!uploads.take(ip)) return fail(429, "Too many uploads. Try again in an hour.");
      if (overLimit(request, 80e6)) return fail(413, "The book's text is over 80 MB.");
      const { book, existing } = await library.createFromText(await readJsonBody(request, 80e6));
      return json(existing ? 200 : 201, { book, existing });
    }
    if (parts[1] === "books" && parts[2]) {
      const id = parts[2];
      const meta = await library.meta(id);
      if (!meta) return fail(404, "That book isn't in the library.");
      const sub = parts[3] || "";
      if (!sub && method === "GET") return json(200, { book: { ...meta, hasFile: await library.hasFile(meta) } });
      // ?unread=1: only while nobody has read it (a device that couldn't read its own upload).
      if (!sub && method === "DELETE") {
        const unread = url.searchParams.get("unread") === "1";
        return (await library.remove(id, { unread })) || !unread ? json(200, { ok: true }) : fail(409, "Another device has read this book.");
      }
      // Sent as stored (it was written as JSON): a long book's text isn't parsed and written again.
      if (sub === "text" && method === "GET") return (await sendStored(request, store, library.textKey(id), "application/json", { "Cache-Control": "no-store" })) || fail(404, "This book hasn't been read yet.");
      if (sub === "text" && method === "PUT") return json(200, { book: await library.saveText(id, await readJsonBody(request, 80e6)) });
      if (sub === "file" && (method === "GET" || method === "HEAD")) {
        const type = meta.kind === "pdf" ? "application/pdf" : meta.kind === "epub" ? "application/epub+zip" : "text/plain; charset=utf-8";
        return (await sendStored(request, store, library.originalKey(meta), type)) || notFound();
      }
      if (sub === "image" && method === "GET") {
        const img = await library.image(id, url.searchParams.get("path") || "");
        return img ? send(200, img.data, { ...IMAGE_HEADERS, "Content-Type": img.type, "Cache-Control": "private, max-age=31536000, immutable" }) : notFound();
      }
      if (sub === "image" && method === "PUT") {
        if (!imageWrites.take(ip)) return fail(429, "Too many pictures sent. Try again in an hour.");
        if (overLimit(request, maxImage)) return fail(413, `The picture is over ${Math.round(maxImage / 1e6)} MB.`);
        const bytes = await readBytes(request, maxImage);
        if (!bytes.length) return fail(400, "The picture is empty.");
        return json(201, await library.putImage(id, url.searchParams.get("path") || "", bytes));
      }
      return notFound();
    }
    if (path === "/api/sync" && method === "POST") {
      const { ops } = await readJsonBody(request, 5e6);
      return json(200, { books: await library.sync(ops), now: Date.now() });
    }
    if (path === "/api/spending" && method === "GET") return json(200, await tts.spending());
    // Live narration: GET says whether the cloud voice is on (voices, price, today's spend); POST
    // { text, voice } answers one piece as MP3, or a JSON { error, code } the app can act on.
    if (path === "/api/speech" && method === "GET") return json(200, await tts.speechInfo());
    if (path === "/api/speech" && method === "POST") {
      const { text, voice } = await readJsonBody(request, 20e3);
      const r = await tts.speech(text, voice, { allow: () => pieces.take(ip) });
      if (r.status === "ready") {
        const spent = await tts.spending();
        return send(200, r.data, { "Content-Type": "audio/mpeg", "Content-Length": String(r.data.length), "Cache-Control": "private, no-store",
          "X-Cached": r.cached ? "1" : "0", "X-Spent-Today": String(spent.spentToday), "X-Live-Today": String(spent.liveToday), "X-Daily-Cap": String(spent.dailyCap) });
      }
      const status = { invalid: 400, disabled: 503, "over-cap": 402, credits: 402, limited: 429, key: 502, busy: 503, failed: 502 }[r.status] || 502;
      return json(status, { error: r.message, code: r.status });
    }
    if (parts[1] === "audio" && parts[2]) {
      const id = parts[2];
      if (!(await library.meta(id))) return fail(404, "That book isn't in the library.");
      if (parts[3] === "estimate" && method === "GET") {
        const e = await tts.estimate(id, url.searchParams.get("voice"), url.searchParams.get("speed"), { defer });
        return e ? json(200, e) : fail(409, "Open this book once on a device first, so its text is ready.");
      }
      if (parts[3] === "chapter" && method === "POST") {
        if (!generates.take(ip)) return fail(429, "Too many audio requests. Try again in an hour.");
        const { chapter, voice, speed } = await readJsonBody(request);
        const r = await tts.generate(id, chapter, voice, speed, { defer });
        const status = { ready: 200, working: 202, disabled: 503, "over-cap": 402, missing: 404, failed: 502 }[r.status] || 200;
        return json(status, r);
      }
      const key = /^([0-9a-f]{24})\.mp3$/.exec(parts[3] || "");
      if (key && (method === "GET" || method === "HEAD")) {
        return (await sendStored(request, store, tts.audioKey(id, key[1]), "audio/mpeg", { "Cache-Control": "private, max-age=31536000, immutable" })) || notFound();
      }
      if (key && method === "DELETE") return json(200, { ok: await tts.removeAudio(id, key[1]) });
    }
    return notFound();
  }

  // The app's own files: the host finds them; the security headers are added here, the same on both.
  async function serveStatic(request, path) {
    const rel = path === "/" ? "/index.html" : path;
    // Dot files and folders (tools leave some in app/) aren't part of the app.
    let plain = "";
    try { plain = decodeURIComponent(rel); } catch {}
    if (!plain || /(^|[\\/])\./.test(plain)) return notFound();
    const res = await config.staticFile(request, rel);
    if (!res || res.status === 404) return notFound();
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(BASE_HEADERS)) out.headers.set(k, v);
    out.headers.set("Content-Security-Policy", CSP);
    const ext = extOf(rel);
    if (ext === ".html" || ext === ".webmanifest") out.headers.set("Cache-Control", "no-cache");
    if (TYPES[ext]) out.headers.set("Content-Type", TYPES[ext]);
    return out;
  }

  async function handle(request, { ip = "", defer = (p) => p } = {}) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/robots.txt") return send(200, "User-agent: *\nDisallow: /\n", { "Content-Type": "text/plain" });
      const path = stripSecret(url.pathname, secret);
      if (path === null) return notFound();
      // The app is at "/r/<secret>/" (with the slash, so its relative links resolve inside it).
      if (path === "") return send(308, null, { Location: `${prefix}/` });
      if (path.startsWith("/api/")) return await api(request, path, url, { ip, defer });
      if (request.method !== "GET" && request.method !== "HEAD") return notFound();
      return await serveStatic(request, path);
    } catch (error) {
      if (!error.status) (config.log || console.error)(error);
      return fail(error.status || 500, error.status ? error.message : "Something went wrong on the server.");
    }
  }

  return { handle, tts, library, articles };
}
