// An in-memory stand-in for an R2 bucket binding: head, get (with a range), put (with onlyIf
// etagMatches; a stream is read whole), delete, list (prefix, cursor, at most `pageSize` keys).
// Every call yields first, so two "isolates" sharing it really do interleave. It counts what it's
// asked, so tests can check e.g. that a 55 MB EPUB is only ever read in ranges.
export function createFakeR2({ pageSize = 1000 } = {}) {
  const objects = new Map(); // key → { bytes, etag, uploaded }
  const calls = { head: 0, get: 0, rangeGet: 0, put: 0, putConflict: 0, delete: 0, list: 0, gets: [] };
  let version = 0;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const meta = (key, o) => ({ key, size: o.bytes.length, etag: o.etag, httpEtag: `"${o.etag}"`, uploaded: o.uploaded });

  async function toBytes(value) {
    if (typeof value === "string") return new TextEncoder().encode(value);
    if (value instanceof ReadableStream) return new Uint8Array(await new Response(value).arrayBuffer());
    if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    throw new TypeError("Unsupported value for put()");
  }

  return {
    objects, calls,
    async head(key) { calls.head++; await tick(); const o = objects.get(key); return o ? meta(key, o) : null; },
    async get(key, { range } = {}) {
      calls.get++;
      if (range) calls.rangeGet++;
      calls.gets.push({ key, range: range || null });
      await tick();
      const o = objects.get(key);
      if (!o) return null;
      let start = 0, end = o.bytes.length;
      if (range) {
        if (range.suffix !== undefined) start = Math.max(0, end - range.suffix);
        else { start = range.offset || 0; if (range.length !== undefined) end = Math.min(end, start + range.length); }
      }
      const bytes = o.bytes.slice(start, end);
      return {
        ...meta(key, o), range: range ? { offset: start, length: bytes.length } : undefined,
        get body() { return new Blob([bytes]).stream(); },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        text: async () => new TextDecoder().decode(bytes),
        json: async () => JSON.parse(new TextDecoder().decode(bytes)),
      };
    },
    async put(key, value, { onlyIf } = {}) {
      calls.put++;
      const bytes = await toBytes(value);
      await tick();
      const now = objects.get(key);
      if (onlyIf && onlyIf.etagMatches !== undefined && (!now || now.etag !== onlyIf.etagMatches)) { calls.putConflict++; return null; }
      if (onlyIf && onlyIf.etagDoesNotMatch === "*" && now) { calls.putConflict++; return null; }
      const o = { bytes, etag: `v${++version}`, uploaded: new Date() };
      objects.set(key, o);
      return meta(key, o);
    },
    async delete(keys) { calls.delete++; await tick(); for (const k of [].concat(keys)) objects.delete(k); },
    async list({ prefix = "", cursor, limit = pageSize } = {}) {
      calls.list++;
      await tick();
      const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const from = cursor ? Number(cursor) : 0;
      const page = all.slice(from, from + Math.min(limit, pageSize));
      const truncated = from + page.length < all.length;
      return { objects: page.map((k) => meta(k, objects.get(k))), truncated, cursor: truncated ? String(from + page.length) : undefined, delimitedPrefixes: [] };
    },
  };
}

// Workers Static Assets, for the tests: the files in app/, by path.
export function createFakeAssets(dir) {
  return {
    async fetch(request) {
      const { readFileSync, statSync } = await import("node:fs");
      const { join, normalize } = await import("node:path");
      const path = decodeURIComponent(new URL(request.url).pathname);
      const file = normalize(join(dir, path));
      if (!file.startsWith(dir + "/")) return new Response("Not found", { status: 404 });
      try { if (!statSync(file).isFile()) throw 0; } catch { return new Response("Not found", { status: 404 }); }
      return new Response(request.method === "HEAD" ? null : readFileSync(file), { headers: { ETag: '"asset"' } });
    },
  };
}
