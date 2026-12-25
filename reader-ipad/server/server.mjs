// Starts the Reader service. Settings come from the environment (see .env.example).
import { createServer } from "node:http";
import { createServer as createHttps } from "node:https";
import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { createApp } from "./app.mjs";

const env = process.env;
const num = (v, d) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
let handler;
try {
  handler = createApp({
    secret: env.READER_SECRET,
    dataDir: resolve(env.DATA_DIR || "./data"),
    openrouterKey: env.OPENROUTER_API_KEY || "",
    openrouterBase: env.OPENROUTER_BASE || "https://openrouter.ai/api/v1",
    ttsModel: env.TTS_MODEL || undefined,
    ttsVoice: env.TTS_VOICE || undefined,
    dailyCap: num(env.AUDIO_DAILY_CAP_USD, 5),
    requestCap: num(env.AUDIO_REQUEST_CAP_USD, 2),
    maxUploadMb: num(env.MAX_UPLOAD_MB, 200),
    trustProxy: env.TRUST_PROXY === "1",
  });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const port = num(env.PORT, 8790);
const host = env.HOST || "0.0.0.0";
// Optional HTTPS for testing on the iPad over Wi-Fi (service workers need a secure page).
const tls = env.TLS_CERT && env.TLS_KEY ? { cert: readFileSync(env.TLS_CERT), key: readFileSync(env.TLS_KEY) } : null;
const server = tls ? createHttps(tls, handler) : createServer(handler);
server.requestTimeout = 0; // big uploads on slow Wi-Fi
server.listen(port, host, () => {
  const scheme = tls ? "https" : "http";
  const path = `/r/${env.READER_SECRET}/`;
  console.log(`Reader is running.\n  This Mac:  ${scheme}://localhost:${port}${path}`);
  for (const list of Object.values(networkInterfaces())) for (const a of list || []) if (a.family === "IPv4" && !a.internal) console.log(`  Same Wi-Fi: ${scheme}://${a.address}:${port}${path}`);
  if (!env.OPENROUTER_API_KEY) console.log("  Cloud audio is off (no OPENROUTER_API_KEY). Apple voices still work.");
});
