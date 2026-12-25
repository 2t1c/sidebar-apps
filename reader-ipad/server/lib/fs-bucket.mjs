// The part of R2's bucket API the Reader uses (head, get with a range, put with onlyIf, delete,
// list), over a folder on disk, so the Node server and the Worker share lib/store.mjs. Keys are
// paths under the folder; a key that would leave it is treated as missing.
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomBytes } from "node:crypto";

export function createFsBucket(root) {
  root = resolve(root);
  mkdirSync(root, { recursive: true });
  const pathOf = (key) => {
    const p = resolve(root, String(key));
    return p.startsWith(root + sep) ? p : null;
  };
  // Same ETag as before the port (size + mtime), so devices' cached copies stay valid.
  function info(key, p) {
    let st;
    try { st = statSync(p); } catch { return null; }
    if (!st.isFile()) return null;
    const etag = `${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}`;
    return { key, size: st.size, etag, httpEtag: `"${etag}"`, uploaded: st.mtime };
  }

  async function head(key) { const p = pathOf(key); return p && info(key, p); }

  async function get(key, { range } = {}) {
    const p = pathOf(key);
    const o = p && info(key, p);
    if (!o) return null;
    let start = 0, end = o.size - 1;
    if (range) {
      if (range.suffix !== undefined) start = Math.max(0, o.size - range.suffix);
      else { start = range.offset || 0; if (range.length !== undefined) end = Math.min(o.size - 1, start + range.length - 1); }
    }
    const length = Math.max(0, end - start + 1);
    const read = () => (length ? createReadStream(p, { start, end }) : Readable.from([]));
    return {
      ...o, range: range ? { offset: start, length } : undefined,
      get body() { return Readable.toWeb(read()); },
      async arrayBuffer() {
        if (!range) { const b = readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
        const chunks = [];
        for await (const c of read()) chunks.push(c);
        const b = Buffer.concat(chunks);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      },
      async text() { return new TextDecoder().decode(await this.arrayBuffer()); },
      async json() { return JSON.parse(await this.text()); },
    };
  }

  // Written to a temporary file, then renamed: a crash never leaves half a file.
  async function put(key, value, { onlyIf } = {}) {
    const p = pathOf(key);
    if (!p) throw new Error("Bad storage key.");
    if (onlyIf && onlyIf.etagDoesNotMatch === "*" && info(key, p)) return null;
    if (onlyIf && onlyIf.etagMatches !== undefined) {
      const now = info(key, p);
      if (!now || now.etag !== onlyIf.etagMatches) return null;
    }
    mkdirSync(dirname(p), { recursive: true });
    const tmp = `${p}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      if (value instanceof ReadableStream) await pipeline(Readable.fromWeb(value), createWriteStream(tmp));
      else writeFileSync(tmp, typeof value === "string" ? value : Buffer.from(value.buffer ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : value));
      renameSync(tmp, p);
    } catch (error) { rmSync(tmp, { force: true }); throw error; }
    return info(key, p);
  }

  async function del(keys) {
    for (const key of [].concat(keys)) {
      const p = pathOf(key);
      if (!p) continue;
      rmSync(p, { force: true });
      // Tidy a book's or a chapter's folder once it's empty (rmdir refuses one that isn't). Not the
      // shared folders (speech/, tmp/), which may be getting a new file at this moment.
      if (/^(books|audio|audio-parts|articles)\/[^/]+\/[^/]+$/.test(String(key))) { try { rmdirSync(dirname(p)); } catch {} }
      if (/^articles\/[^/]+\/images\/[^/]+$/.test(String(key))) { try { rmdirSync(dirname(p)); rmdirSync(dirname(dirname(p))); } catch {} }
    }
  }

  // Everything under a prefix, in key order (one page: a disk has no 1,000-key limit).
  async function list({ prefix = "" } = {}) {
    const objects = [];
    const walk = (dir) => {
      let names;
      try { names = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const d of names) {
        const p = join(dir, d.name);
        if (d.isDirectory()) walk(p);
        else if (d.isFile() && !d.name.endsWith(".tmp")) {
          const key = relative(root, p).split(sep).join("/");
          if (key.startsWith(prefix)) objects.push({ key, size: statSync(p).size });
        }
      }
    };
    // Only walk the folder the prefix points into.
    const slash = prefix.lastIndexOf("/");
    const start = slash >= 0 ? pathOf(prefix.slice(0, slash)) : root;
    if (start && existsSync(start)) walk(start);
    objects.sort((a, b) => (a.key < b.key ? -1 : 1));
    return { objects, truncated: false };
  }

  // Not part of R2: a plain rename (store.move uses it when it's there).
  async function rename(from, to) {
    const a = pathOf(from), b = pathOf(to);
    if (!a || !b) throw new Error("Bad storage key.");
    mkdirSync(dirname(b), { recursive: true });
    renameSync(a, b);
  }

  return { head, get, put, delete: del, list, rename, root };
}
