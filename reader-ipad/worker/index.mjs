// The Reader on Cloudflare Workers: the same handler as the Node server (server/lib/handler.mjs),
// with R2 (the BOOKS binding) as its store and Workers Static Assets (the ASSETS binding, app/)
// for the PWA's files. Every request runs here first (run_worker_first), so the app's files are
// only reachable under /r/<READER_SECRET>/, like on Node. Settings: wrangler.toml [vars];
// READER_SECRET and OPENROUTER_API_KEY are Worker secrets (`wrangler secret put …`).
// Chapter audio is made a round of 3 batches at a time: one round after each request that asks
// about it (ctx.waitUntil), and the cron below drives whatever is left, so nothing runs for minutes
// inside one request.
import { createHandler } from "../server/lib/handler.mjs";
import { createStore } from "../server/lib/store.mjs";
import { webPlatform } from "../server/lib/platform-web.mjs";

const num = (v, d) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);

// `fetchImpl` and `log` are for the tests; deployed, it's the global fetch and console.
export function createWorker({ fetchImpl, log = console.log } = {}) {
  let app = null;
  // One handler per isolate (its rate limits and caches live as long as the isolate does).
  function appFor(env) {
    if (app) return app;
    app = createHandler({
      secret: env.READER_SECRET,
      store: createStore(env.BOOKS),
      platform: webPlatform,
      openrouterKey: env.OPENROUTER_API_KEY || "",
      openrouterBase: env.OPENROUTER_BASE || "https://openrouter.ai/api/v1",
      ttsModel: env.TTS_MODEL || undefined,
      ttsVoice: env.TTS_VOICE || undefined,
      dailyCap: num(env.AUDIO_DAILY_CAP_USD, 5),
      requestCap: num(env.AUDIO_REQUEST_CAP_USD, 2),
      maxUploadMb: num(env.MAX_UPLOAD_MB, 95), // Workers take request bodies up to 100 MB (Free and Pro)
      timeZone: env.TZ || "Asia/Saigon",       // Workers run in UTC; the cap's day starts at midnight here
      runToEnd: false,
      chapterRetries: 1,                       // a round has to fit in waitUntil's 30 s
      fetchImpl, log,
      staticFile: (request, rel) => env.ASSETS.fetch(new Request(new URL(rel, request.url), { method: request.method, headers: request.headers })),
    });
    return app;
  }

  return {
    async fetch(request, env, ctx) {
      let reader;
      try { reader = appFor(env); }
      catch (error) {
        // The secret is missing or too short: say so (never its value), and serve nothing else.
        log(error.message);
        return new Response("The Reader isn't set up yet (READER_SECRET).", { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex" } });
      }
      const ip = request.headers.get("cf-connecting-ip") || "";
      return reader.handle(request, { ip, defer: (p) => ctx.waitUntil(Promise.resolve(p).catch((e) => log(e.message))) });
    },
    // Every minute (wrangler.toml [triggers]): drive chapter audio still being made, for up to 10
    // minutes (a cron run may last 15). With nothing to do it's one small R2 read.
    async scheduled(event, env, ctx) {
      let reader;
      try { reader = appFor(env); } catch (error) { log(error.message); return; }
      ctx.waitUntil(reader.tts.resume({ until: Date.now() + 10 * 60e3 }).catch((e) => log(e.message)));
    },
  };
}

export default createWorker();
