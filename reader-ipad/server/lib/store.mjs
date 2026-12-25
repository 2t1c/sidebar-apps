// Storage for the library, audio and small JSON state, over any bucket with R2's API (the subset
// used: head, get with a range, put with onlyIf, delete, list). On Workers that's the R2 binding
// itself; in Node it's lib/fs-bucket.mjs over DATA_DIR; tests use an in-memory fake. Keys are the
// same as the paths under DATA_DIR, so moving data between the two is a straight copy:
//   books/<id>/meta.json · books/<id>/original.<ext> · books/<id>/book.json
//   state.json · spend.json · speech-spend.json · jobs.json
//   audio/<id>/<key>.mp3 · audio-parts/<key>/<n>.mp3 · speech/<hh>/<hash>.mp3 · tmp/<random>
// No Node built-ins here: the Worker uses this file too.

const utf8 = new TextDecoder();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A refused write (R2 takes about one a second per key) is tried again: 0.3, 0.6, 1.2, 2.4, 3 s.
const WRITE_TRIES = 6;
const writeDelay = (n) => Math.min(3000, 300 * 2 ** (n - 1)) * (0.8 + Math.random() * 0.4);

export function createStore(bucket) {
  const head = (key) => bucket.head(key);
  const get = (key, options) => bucket.get(key, options);

  // A stream into R2 needs its length up front (FixedLengthStream, Workers only); one of unknown
  // length is read into memory first there. On disk, and for strings and bytes, it goes as it is.
  async function put(key, value, { size, onlyIf } = {}) {
    let body = value;
    if (value instanceof ReadableStream && typeof FixedLengthStream === "function") {
      body = Number.isFinite(size) ? value.pipeThrough(new FixedLengthStream(size)) : new Uint8Array(await new Response(value).arrayBuffer());
    }
    // A stream is used up by its first try; anything else can be tried again when a write is refused.
    const tries = body instanceof ReadableStream || onlyIf ? 1 : WRITE_TRIES;
    for (let n = 1; ; n++) {
      try { return await bucket.put(key, body, onlyIf ? { onlyIf } : undefined); }
      catch (error) { if (n >= tries) throw error; await wait(writeDelay(n)); }
    }
  }

  async function bytes(key) {
    const obj = await bucket.get(key);
    return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
  }
  // `length` bytes from `offset` (the end of a zip, one picture inside it…).
  async function range(key, offset, length) {
    if (length <= 0) return new Uint8Array(0);
    const obj = await bucket.get(key, { range: { offset, length } });
    return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
  }
  async function readJson(key, fallback) {
    const obj = await bucket.get(key);
    if (!obj) return fallback;
    try { return JSON.parse(utf8.decode(await obj.arrayBuffer())); } catch { return fallback; }
  }
  const writeJson = (key, data) => bucket.put(key, JSON.stringify(data));

  // Read, change, write back, for JSON that two devices (or two Worker isolates) may change at once:
  // the write only lands if nobody wrote in between (onlyIf etagMatches), otherwise it's read and
  // tried again. In one process the queue below already keeps writers in line.
  // fn(data) changes data in place; it returns false for "no change", or a value to store instead. It
  // may be async: what it reads is then read after `key`, and the write still only lands if `key` is
  // as it was. A refused write is tried again after a pause, reading `key` again (so fn must bear being
  // run twice; { retryRefused: false } gives up instead, for one that doesn't).
  const queues = new Map();
  function update(key, fn, fallback, { retryRefused = true } = {}) {
    const run = async () => {
      let refused = 0, absent = false;
      for (let attempt = 0; attempt < 10; attempt++) {
        const obj = await bucket.get(key);
        let data = structuredClone(fallback);
        if (obj) { try { data = JSON.parse(utf8.decode(await obj.arrayBuffer())); } catch {} }
        const out = await fn(data);
        if (out === false) return data;
        if (out !== undefined) data = out;
        // A first write only lands if there's still nothing there. (Turned down while there's nothing: a
        // bucket that doesn't know "*". It's then written as it is.)
        const onlyIf = obj ? { etagMatches: obj.etag } : { etagDoesNotMatch: "*" };
        let done;
        try { done = await bucket.put(key, JSON.stringify(data), !obj && absent ? undefined : { onlyIf }); }
        catch (error) {
          if (!retryRefused || ++refused >= WRITE_TRIES) throw error;
          await wait(writeDelay(refused));
          continue;
        }
        if (done !== null) return data;
        absent = !obj && !(await bucket.head(key));
        await wait(20 + Math.random() * 80 * (attempt + 1));
      }
      throw Object.assign(new Error("The server is busy. Try again."), { status: 503 });
    };
    const last = queues.get(key) || Promise.resolve();
    const next = last.then(run, run);
    const tail = next.catch(() => {});
    queues.set(key, tail);
    tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
    return next;
  }

  // Every key under a prefix (R2 answers at most 1,000 at a time).
  async function keys(prefix) {
    const out = [];
    let cursor;
    do {
      const page = await bucket.list({ prefix, cursor });
      for (const o of page.objects) out.push(o.key);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return out;
  }
  async function remove(keyOrKeys) {
    const list = [].concat(keyOrKeys).filter(Boolean);
    for (let i = 0; i < list.length; i += 1000) await bucket.delete(list.slice(i, i + 1000));
  }
  const removePrefix = async (prefix) => remove(await keys(prefix));

  // Rename: native on disk; on R2 a streamed copy (no bytes held in memory), then a delete.
  async function move(from, to) {
    if (typeof bucket.rename === "function") return bucket.rename(from, to);
    const obj = await bucket.get(from);
    if (!obj) throw new Error(`Nothing stored at ${from}.`);
    await put(to, obj.body, { size: obj.size });
    await bucket.delete(from);
  }

  return { bucket, head, get, put, bytes, range, readJson, writeJson, update, keys, remove, removePrefix, move };
}
