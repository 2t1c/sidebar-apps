// Copies the Reader's pure code from the Edge extension into the PWA, so there is one source of
// truth: edit those files in edge-sidebar/, then run `npm run sync`. Never edit app/shared/ by hand.
// The extension is only read, never written.
import { cpSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ext = process.env.EDGE_SIDEBAR_DIR || join(root, "..", "edge-sidebar");
const out = join(root, "app", "shared");
const testsOut = join(root, "test", "shared");
if (!existsSync(join(ext, "book-model.js"))) { console.error(`Extension not found at ${ext} (set EDGE_SIDEBAR_DIR).`); process.exit(1); }

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
mkdirSync(testsOut, { recursive: true });
const banner = (src) => `// Copied from edge-sidebar/${src} by scripts/sync-shared.mjs. Don't edit here.\n`;

// Pure modules: copied as they are (each also works with require() in Node).
const MODULES = ["book-model.js", "listen-model.js", "book-store.js", "audio-export-model.js", "cloud-voice-model.js", "pdf-view-model.js"];
for (const name of MODULES) writeFileSync(join(out, name), banner(name) + readFileSync(join(ext, name), "utf8"));

// Their tests, pointed at the copies.
for (const name of MODULES) {
  const test = name.replace(/\.js$/, ".test.js");
  if (!existsSync(join(ext, test))) continue;
  let src = readFileSync(join(ext, test), "utf8");
  for (const m of MODULES) src = src.split(`require("./${m}")`).join(`require("../../app/shared/${m}")`);
  writeFileSync(join(testsOut, test), banner(test) + src);
}

// iPad sync's mapping between the extension's highlights and the server's (reader-sync-model.js): the
// server never runs it, but test/articles.test.mjs checks the shapes it sends against SyncModel.
writeFileSync(join(testsOut, "reader-sync-model.js"), banner("reader-sync-model.js") + readFileSync(join(ext, "reader-sync-model.js"), "utf8"));
// …and its books part (book-sync-model.js): test/books.test.mjs checks what it sends and matches.
writeFileSync(join(testsOut, "book-sync-model.js"), banner("book-sync-model.js") + readFileSync(join(ext, "book-sync-model.js"), "utf8"));

// EPUB and PDF reading lives in panel/books.js next to the panel's UI code; take only the reading
// part (between two markers) and wrap it so it needs no extension APIs. Its PDF reader is
// pdf-extract.js (pdf.js → traced paragraphs and the page map), wrapped with it: the iPad and the
// extension read a book with the same code, so its paragraphs (and highlight offsets) are the same.
const books = readFileSync(join(ext, "panel", "books.js"), "utf8");
const START = "async function bookInflateRaw", END = "function setListenFileStatus";
const a = books.indexOf(START), b = books.indexOf(END);
if (a < 0 || b < a) { console.error("panel/books.js changed shape: markers not found. Update scripts/sync-shared.mjs."); process.exit(1); }
writeFileSync(join(out, "book-parse.js"), `${banner("panel/books.js (reading part)")}// EPUB (DOMParser + zip) and PDF (pdf.js) → a book record. Exposes BookParse.readEpub / readPdf.
const BookParse = (() => {
  // pdf.js is found next to this file, where the extension used chrome.runtime.getURL.
  const base = document.currentScript ? document.currentScript.src : location.href;
  const chrome = { runtime: { getURL: (path) => new URL(path, base).href } };
${readFileSync(join(ext, "pdf-extract.js"), "utf8").trimEnd()}

${books.slice(a, b).trimEnd()}

  return { readEpub, readPdf, inflateRaw: bookInflateRaw };
})();
`);

// Spectral (OFL) and pdf.js (Apache-2.0), with their licences.
cpSync(join(ext, "vendor", "fonts"), join(out, "fonts"), { recursive: true });
mkdirSync(join(out, "vendor"), { recursive: true });
cpSync(join(ext, "vendor", "pdfjs"), join(out, "vendor", "pdfjs"), { recursive: true });

console.log(`Synced from ${ext}:\n  ${readdirSync(out).join("\n  ")}`);
