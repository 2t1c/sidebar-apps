// The Reader's HTTP service for Node: the shared handler (lib/handler.mjs) over a folder on disk
// (DATA_DIR, through lib/fs-bucket.mjs), with plain node:http in front. createApp() returns the
// request handler so tests can run it. The Worker (worker/index.mjs) runs the same handler on R2.
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { createHandler, sendStored, BASE_HEADERS, TYPES, extOf } from "./lib/handler.mjs";
import { createFsBucket } from "./lib/fs-bucket.mjs";
import { createStore } from "./lib/store.mjs";
import { nodePlatform } from "./lib/platform-node.mjs";

const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "app");

// The request body as a Web stream that reads only as fast as it's consumed. Cancelling it (a
// body over its limit), or answering without reading it, drains the rest instead of closing the
// socket, so the answer still gets there.
function bodyOf(req) {
  if (req.method === "GET" || req.method === "HEAD") return {};
  let closed = false;
  const drain = () => { closed = true; req.resume(); };
  const stream = new ReadableStream({
    start(controller) {
      req.on("data", (chunk) => {
        if (closed) return;
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        if (controller.desiredSize <= 0) req.pause();
      });
      req.on("end", () => { if (!closed) { closed = true; controller.close(); } });
      req.on("error", (error) => { if (!closed) { closed = true; controller.error(error); } });
    },
    pull() { if (!closed) req.resume(); },
    cancel: drain,
  }, { highWaterMark: 4 });
  return { stream, drain };
}

export function createApp(config) {
  const store = createStore(createFsBucket(config.dataDir));
  const appFiles = createStore(createFsBucket(APP_DIR));
  const log = config.log || console.log;
  const { handle } = createHandler({
    ...config, store, platform: nodePlatform, log,
    // The PWA's files, from app/ (a path that leaves it, e.g. ..%2f, is simply not found).
    async staticFile(request, rel) {
      let key;
      try { key = decodeURIComponent(rel).replace(/^\/+/, ""); } catch { return null; }
      return sendStored(request, appFiles, key, TYPES[extOf(key)] || "application/octet-stream");
    },
  });

  const ipOf = (req) => (config.trustProxy && req.headers["x-forwarded-for"] ? String(req.headers["x-forwarded-for"]).split(",")[0].trim() : req.socket.remoteAddress || "");

  return async function nodeHandler(req, res) {
    // A request that isn't one (an address like "//", a method like TRACE) must not stop the server.
    let request, drain;
    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      const body = bodyOf(req);
      drain = body.drain;
      request = new Request(new URL(req.url, "http://localhost"), { method: req.method, headers, body: body.stream, duplex: body.stream ? "half" : undefined });
    } catch {
      req.resume();
      res.writeHead(400, { ...BASE_HEADERS, "Content-Type": "text/plain; charset=utf-8" }).end("Bad request");
      return;
    }
    if (drain) res.on("finish", drain);
    // Background work (a chapter being made) runs on in this process; its errors are logged.
    const response = await handle(request, { ip: ipOf(req), defer: (p) => Promise.resolve(p).catch(log) });
    const out = {};
    response.headers.forEach((v, k) => { out[k] = v; });
    res.writeHead(response.status, out);
    if (!response.body || req.method === "HEAD") { res.end(); response.body?.cancel().catch(() => {}); return; }
    const stream = Readable.fromWeb(response.body);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
    res.on("close", () => { if (!res.writableFinished) stream.destroy(); });
  };
}

export { APP_DIR };
