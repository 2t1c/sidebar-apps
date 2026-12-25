// Chapter audio saved on this device: MP3s in Cache Storage ("reader-audio-v1"), with an index in
// localStorage (book, chapter, paragraph range, size), so the "Saved on this iPad" list and the
// player know what's here without opening the cache. Played from a blob with an <audio> element,
// which keeps going with the screen locked.
const SavedAudio = (() => {
  const CACHE = "reader-audio-v1";
  const INDEX = "reader-audio-index-v1";
  const read = () => { try { return JSON.parse(localStorage.getItem(INDEX)) || []; } catch { return []; } };
  const write = (list) => { try { localStorage.setItem(INDEX, JSON.stringify(list)); } catch {} };
  const urlOf = (book, key) => `api/audio/${book}/${key}.mp3`;

  async function download(book, chapter, extra = {}) {
    const res = await Net.api(urlOf(book, chapter.key));
    if (!res.ok) throw new Error("Couldn't download the audio.");
    const blob = await res.blob();
    const cache = await caches.open(CACHE);
    await cache.put(new Request(urlOf(book, chapter.key)), new Response(blob, { headers: { "Content-Type": "audio/mpeg", "Content-Length": String(blob.size) } }));
    const entry = { book, key: chapter.key, chapter: chapter.number, title: chapter.title, start: chapter.start, end: chapter.end, bytes: blob.size, savedAt: Date.now(), ...extra };
    write([...read().filter((e) => !(e.book === book && e.chapter === chapter.number)), entry]);
    return entry;
  }

  // The newest saved chapter covering a paragraph.
  const at = (book, index) => read().filter((e) => e.book === book && index >= e.start && index < e.end).sort((a, b) => b.savedAt - a.savedAt)[0] || null;
  const forBook = (book) => read().filter((e) => e.book === book).sort((a, b) => a.start - b.start);

  async function blobUrl(entry) {
    const cache = await caches.open(CACHE);
    const res = await cache.match(urlOf(entry.book, entry.key));
    if (!res) { write(read().filter((e) => e.key !== entry.key)); return null; } // cleared by iPadOS
    return URL.createObjectURL(await res.blob());
  }

  async function remove(entry) {
    const cache = await caches.open(CACHE);
    await cache.delete(urlOf(entry.book, entry.key));
    write(read().filter((e) => !(e.book === entry.book && e.key === entry.key)));
  }
  async function removeBook(book) { for (const e of forBook(book)) await remove(e); }

  // Drop index entries whose files iPadOS has cleared.
  async function check() {
    if (typeof caches === "undefined") return;
    const cache = await caches.open(CACHE);
    const keep = [];
    for (const e of read()) if (await cache.match(urlOf(e.book, e.key))) keep.push(e);
    write(keep);
  }

  return { download, at, forBook, all: read, blobUrl, remove, removeBook, check, available: typeof caches !== "undefined" };
})();

// Sizes in plain words: "17 MB".
function formatBytes(n) {
  if (!n) return "0 MB";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}
