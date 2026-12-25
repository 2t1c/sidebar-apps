// Copies the Node server's data/ folder into the Worker's R2 bucket, key for key (books/…,
// audio/…, speech/…, state.json, spend.json, speech-spend.json, jobs.json), with wrangler.
// The keys are the paths under data/, the same ones server/lib/store.mjs uses on both targets.
//
//   node scripts/migrate-to-r2.mjs                 list what would be copied (nothing is sent)
//   node scripts/migrate-to-r2.mjs --go            copy it (needs wrangler installed and logged in)
//   options: --data <folder> (default: DATA_DIR, else ./data)  --bucket reader-ipad
//            --skip-speech (leave the live-voice cache behind)
//            --overwrite (the bucket already has a library: replace it with this one, losing what
//            was changed there since)
//
// Run it with the Node server stopped (or at least idle), so state.json isn't changing meanwhile.
// It uses `npx --no-install wrangler`, so it never downloads wrangler by itself.
import { readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const opt = (name, d) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : d; };
const go = args.includes("--go");
const dataDir = resolve(opt("data", process.env.DATA_DIR || "./data"));
const bucket = opt("bucket", "reader-ipad");
const skipSpeech = args.includes("--skip-speech");

const TYPES = { ".json": "application/json", ".mp3": "audio/mpeg", ".epub": "application/epub+zip", ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8" };
const typeOf = (key) => TYPES[(/\.[^./]+$/.exec(key) || [""])[0]] || "application/octet-stream";

// Everything under data/ except unfinished uploads (tmp/) and half-written files (*.tmp).
function walk(dir, out = []) {
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, d.name);
    if (d.isDirectory()) walk(p, out);
    else if (d.isFile() && !d.name.endsWith(".tmp") && d.name !== ".DS_Store") out.push(p);
  }
  return out;
}
const files = walk(dataDir)
  .map((p) => ({ path: p, key: relative(dataDir, p).split(sep).join("/"), size: statSync(p).size }))
  .filter((f) => !f.key.startsWith("tmp/") && !(skipSpeech && f.key.startsWith("speech/")))
  .sort((a, b) => (a.key < b.key ? -1 : 1));

const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
const total = files.reduce((n, f) => n + f.size, 0);
console.log(`${files.length} files, ${mb(total)}, from ${dataDir} to R2 bucket "${bucket}"${go ? "" : " (dry run: add --go to copy)"}`);
// wrangler's `r2 object put` takes files up to about 300 MB.
const tooBig = files.filter((f) => f.size > 300e6);
if (tooBig.length) { console.error(`Too big for wrangler (use the S3 API or rclone for these): ${tooBig.map((f) => f.key).join(", ")}`); process.exit(1); }

// wrangler doesn't need the Reader's own secrets.
const { READER_SECRET, OPENROUTER_API_KEY, ...env } = process.env;

// state.json is the last thing a migration copies and the first thing a live server writes: if it's in
// the bucket, places and highlights there may be newer than these. Only a clear "not there" goes on.
if (go && !args.includes("--overwrite")) {
  const r = spawnSync("npx", ["--no-install", "wrangler", "r2", "object", "get", `${bucket}/state.json`, "--pipe", "--remote"], { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"], env });
  if (r.status === 0) { console.error(`Bucket "${bucket}" already has a library (state.json). Nothing was copied. To replace it with ${dataDir} anyway, add --overwrite.`); process.exit(1); }
  if (!/specified key does not exist/i.test(r.stderr || "")) { console.error(`Couldn't check whether bucket "${bucket}" already has a library. Nothing was copied.\n${r.stderr || r.error || ""}`); process.exit(1); }
}

let done = 0;
for (const f of files) {
  if (!go) { console.log(`  ${f.key}  ${mb(f.size)}`); continue; }
  // --remote: wrangler 4 writes to the local dev bucket unless told otherwise.
  execFileSync("npx", ["--no-install", "wrangler", "r2", "object", "put", `${bucket}/${f.key}`, "--file", f.path, "--content-type", typeOf(f.key), "--remote"], { stdio: ["ignore", "ignore", "inherit"], env });
  done++;
  console.log(`  [${done}/${files.length}] ${f.key}  ${mb(f.size)}`);
}
if (go) console.log(`Copied ${done} files. Open the Worker's /r/<secret>/ and check the library before switching the iPad over.`);
