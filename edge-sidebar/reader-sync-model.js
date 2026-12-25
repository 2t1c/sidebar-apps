// iPad sync, the pure part. Saved web articles (their copy and pictures), their highlights, place and
// bookmarks go to the iPad Reader's server (reader-ipad, docs/articles-api.md), and what was changed on
// the iPad comes back. This file holds the one mapping between the extension's highlight shape and the
// server's, and decides what to send and what to take; reader-sync.js (worker) does the requests and
// the storage. Shared by the worker, the side panel and tests. `var`: see listen-model.js.
//
// Highlight here (HighlightStore):  { id, itemId, color, note, index, start, endIndex, end, text, prefix, suffix, heading, createdAt, updatedAt }
// Highlight there (a "highlight" op's value, SyncModel): { id, index, start, endIndex?, end, quote, color, note, prefix?, suffix?, heading?, createdAt }
// (the server adds item = the op's book, updatedAt and device). itemId ↔ item, text ↔ quote; the rest
// keeps its name. A highlight the iPad made has no endIndex (one paragraph) and maybe no context.
var ReaderSyncModel = (() => {
  const KEY = "reader_sync_v1";      // chrome.storage.local: the link, the outbox and what the server has
  const ALARM = "reader-sync";
  const PERIOD_MIN = 2;              // pull every 2 minutes while the browser runs
  const MIN_SECRET = 32;             // the server's READER_SECRET is at least this long
  const COLORS = ["yellow", "green", "blue", "pink"];
  const LIMITS = { quote: 50000, note: 10000, context: 200, heading: 500, ops: 5000 }; // the server's
  const COPY_FIELDS = ["id", "source", "rich", "url", "title", "site", "lang", "byline", "published", "paragraphs", "levels", "links", "figures", "savedAt"];

  // ── The link the user pastes: https://…/r/<secret>/ (http:// only for this Mac) ──
  // → { base, host, masked } or { error }. Never echo the link back: `masked` hides the secret.
  function parseLink(text) {
    const raw = String(text || "").trim();
    if (!raw) return { error: "Paste the Reader link from your iPad." };
    let u;
    try { u = new URL(raw); } catch { return { error: "That isn't a link. Copy the whole address of the Reader." }; }
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]" || u.hostname.endsWith(".localhost");
    if (!(u.protocol === "https:" || (u.protocol === "http:" && local))) return { error: "The link must start with https:// (http:// works only for localhost)." };
    const m = /^\/r\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(u.pathname);
    if (!m || m[1].length < MIN_SECRET) return { error: "That isn't the Reader's link: it has /r/ and a long code in it." };
    return { base: `${u.origin}/r/${m[1]}/`, host: u.host, masked: `${u.host}/r/••••/` };
  }

  // ── Shapes ──
  const int = (v) => Number.isInteger(v) && v >= 0;
  // A highlight here → the server's value, or null when the server would refuse it (too long, bad offsets).
  function toWire(h) {
    if (!h || typeof h.id !== "string" || typeof h.text !== "string" || !h.text || !int(h.index) || !int(h.start) || !int(h.end)) return null;
    const endIndex = int(h.endIndex) ? h.endIndex : h.index;
    if (endIndex < h.index || (endIndex === h.index && h.end <= h.start) || h.text.length > LIMITS.quote) return null;
    const v = { id: h.id, index: h.index, start: h.start, end: h.end, quote: h.text, color: COLORS.includes(h.color) ? h.color : COLORS[0],
      note: String(h.note || "").slice(0, LIMITS.note), createdAt: Number.isFinite(h.createdAt) ? h.createdAt : h.updatedAt };
    if (endIndex !== h.index) v.endIndex = endIndex;
    if (h.prefix) v.prefix = String(h.prefix).slice(-LIMITS.context);
    if (h.suffix) v.suffix = String(h.suffix).slice(0, LIMITS.context);
    if (h.heading) v.heading = String(h.heading).slice(0, LIMITS.heading);
    return v;
  }
  // The server's highlight → one here (null for a tombstone or a broken record).
  function fromWire(itemId, v) {
    if (!v || v.deleted || typeof v.id !== "string" || !int(v.index) || !int(v.start) || !int(v.end) || !Number.isFinite(v.updatedAt)) return null;
    return { id: v.id, itemId, color: COLORS.includes(v.color) ? v.color : COLORS[0], note: String(v.note || ""),
      index: v.index, start: v.start, endIndex: int(v.endIndex) && v.endIndex >= v.index ? v.endIndex : v.index, end: v.end,
      text: String(v.quote || ""), prefix: String(v.prefix || ""), suffix: String(v.suffix || ""), heading: String(v.heading || ""),
      createdAt: Number.isFinite(v.createdAt) ? v.createdAt : v.updatedAt, updatedAt: v.updatedAt };
  }
  // A saved copy (BookStore) as the server takes it (PUT api/articles/<id>), or null if it isn't a web article's.
  function copyBody(copy) {
    if (!copy || copy.source !== "web" || !Array.isArray(copy.paragraphs) || !copy.paragraphs.length) return null;
    const out = {};
    for (const k of COPY_FIELDS) if (copy[k] !== undefined) out[k] = copy[k];
    return out;
  }
  const op = (book, field, value, updatedAt, device) => ({ book, field, value, updatedAt, device });
  // The newest op per field, bookmark and highlight (the last one on a tie): replaying it is always safe.
  function compact(ops) {
    const last = new Map();
    for (const o of ops || []) {
      const key = `${o.book}|${o.field}|${o.field === "bookmark" || o.field === "highlight" ? o.value.id : ""}`;
      const was = last.get(key);
      if (!was || o.updatedAt >= was.updatedAt) last.set(key, o);
    }
    return [...last.values()];
  }

  // ── Highlights ──
  // known: { id: updatedAt }, the newest version the server has (or has been sent) of each highlight.
  // tombs: [{ id, itemId, updatedAt }], highlights deleted here (HighlightStore keeps them until sent).
  // → { ops, known }: new and edited highlights, and deletes of ones the server knows.
  function highlightOps(itemId, local, tombs, known, device) {
    const next = { ...(known || {}) };
    const ops = [];
    const here = new Set();
    for (const h of local || []) {
      here.add(h.id);
      const at = Number(h.updatedAt) || 0;
      if (next[h.id] !== undefined && next[h.id] >= at) continue;
      const value = toWire(h);
      if (!value) continue;
      ops.push(op(itemId, "highlight", value, at, device));
      next[h.id] = at;
    }
    for (const t of tombs || []) {
      if (t.itemId !== itemId || here.has(t.id) || next[t.id] === undefined) continue; // never sent: nothing to delete there
      const at = Math.max(Number(t.updatedAt) || 0, next[t.id] + 1);
      ops.push(op(itemId, "highlight", { id: t.id, deleted: true }, at, device));
      next[t.id] = at;
    }
    return { ops, known: next };
  }
  // The server's highlights of an item ({ id: record }) against the ones here. → { put: [record],
  // drop: [id], known }. A newer one there replaces this one; a delete there removes it here unless
  // it was changed here since; one deleted here (a tombstone not sent yet) isn't brought back.
  function pullHighlights(itemId, remote, local, tombs, known) {
    const mine = new Map((local || []).map((h) => [h.id, h]));
    const dead = new Map((tombs || []).filter((t) => t.itemId === itemId).map((t) => [t.id, t]));
    const next = { ...(known || {}) };
    const put = [], drop = [], seen = new Set();
    for (const r of Object.values(remote || {})) {
      if (!r || typeof r.id !== "string" || !Number.isFinite(r.updatedAt)) continue;
      seen.add(r.id);
      const h = mine.get(r.id), k = next[r.id];
      const at = h ? Number(h.updatedAt) || 0 : 0;
      next[r.id] = r.updatedAt;
      if (r.deleted) { if (h && at <= r.updatedAt) drop.push(r.id); continue; }
      const t = dead.get(r.id);
      if (t && (Number(t.updatedAt) || 0) >= r.updatedAt) continue;   // deleted here; that delete is on its way
      if (h) { if (r.updatedAt > at) { const rec = fromWire(itemId, r); if (rec) put.push(rec); } continue; }
      if (k !== undefined && k >= r.updatedAt) continue;               // this version was here and is gone
      const rec = fromWire(itemId, r);
      if (rec) put.push(rec);
    }
    // Missing there: sent again if it's still here (the server lost the item's state), else forgotten.
    for (const id of Object.keys(next)) if (!seen.has(id) && !dead.has(id)) delete next[id];
    return { put, drop, known: next };
  }

  // ── Bookmarks (the queue item's, { id, index, charIndex, snippet, at, createdAt }) ──
  // known: { id: { u: updatedAt, d?: true } }. There's no tombstone here: a known bookmark that's gone
  // from the item was removed.
  function bookmarkOps(itemId, marks, known, device, now = Date.now()) {
    const next = { ...(known || {}) };
    const ops = [];
    const here = new Set();
    for (const m of marks || []) {
      if (!m || typeof m.id !== "string" || !int(m.index)) continue;
      here.add(m.id);
      if (next[m.id] && !next[m.id].d) continue;
      const at = Math.max(Number(m.createdAt) || now, next[m.id] ? next[m.id].u + 1 : 0);
      ops.push(op(itemId, "bookmark", { id: m.id, index: m.index, charIndex: Math.max(0, Number(m.charIndex) || 0), snippet: String(m.snippet || "").slice(0, 300) }, at, device));
      next[m.id] = { u: at };
    }
    for (const [id, k] of Object.entries(next)) {
      if (k.d || here.has(id)) continue;
      const at = Math.max(now, k.u + 1);
      ops.push(op(itemId, "bookmark", { id, deleted: true }, at, device));
      next[id] = { u: at, d: true };
    }
    return { ops, known: next };
  }
  // → { add: [{ id, index, charIndex, snippet, createdAt }], remove: [id], known }
  function pullBookmarks(remote, marks, known) {
    const here = new Set((marks || []).map((m) => m.id));
    const next = { ...(known || {}) };
    const add = [], remove = [];
    for (const r of Object.values(remote || {})) {
      if (!r || typeof r.id !== "string" || !Number.isFinite(r.updatedAt)) continue;
      const k = next[r.id];
      if (k && k.u > r.updatedAt) continue;                 // a newer change here is on its way
      if (r.deleted) { if (here.has(r.id)) remove.push(r.id); next[r.id] = { u: r.updatedAt, d: true }; continue; }
      if (k && k.u >= r.updatedAt && !here.has(r.id)) continue; // removed here
      if (!here.has(r.id) && int(r.index)) add.push({ id: r.id, index: r.index, charIndex: Math.max(0, Number(r.charIndex) || 0), snippet: String(r.snippet || ""), createdAt: Number(r.createdAt) || r.updatedAt });
      next[r.id] = { u: r.updatedAt };
    }
    return { add, remove, known: next };
  }

  // ── Place (the queue item's index and charIndex) ──
  // known: { value: { index, charIndex } | null, updatedAt } once compared with the server; until then
  // nothing is sent (pullProgress decides first whose place is newer).
  const samePlace = (a, b) => !!a && !!b && a.index === b.index && (a.charIndex || 0) === (b.charIndex || 0);
  // A time in the future says nothing (this Mac's clock was ahead once): it never makes a place the newer one.
  const past = (at, now) => (Number(at) <= now ? Number(at) : 0);
  function progressOp(itemId, item, known, device, now = Date.now()) {
    if (!known || !item || item.status === "done") return null;
    const value = { index: Math.max(0, Math.floor(Number(item.index) || 0)), charIndex: Math.max(0, Math.floor(Number(item.charIndex) || 0)) };
    if (samePlace(known.value, value)) return null;
    // Stamped with when the place moved (placeAt), not when it's sent, so the newest one wins.
    return op(itemId, "progress", value, Math.max(item.placeAt ? past(item.placeAt, now) : now, (Number(known.updatedAt) || 0) + 1), device);
  }
  // The server's place for an item. → { apply: { index, charIndex } | null, known }. A newer place from
  // another device is taken, unless the place here moved later, or the item is playing here (or finished):
  // then this one is sent.
  function pullProgress(remote, item, known, device, playing = false, now = Date.now()) {
    if (!remote || !remote.value || !Number.isFinite(remote.updatedAt)) return { apply: null, known: known || { value: null, updatedAt: 0 } };
    if (known && remote.updatedAt <= (Number(known.updatedAt) || 0)) return { apply: null, known };
    const theirs = { value: remote.value, updatedAt: remote.updatedAt };
    if (remote.device === device) return { apply: null, known: theirs };
    const local = item ? { index: Number(item.index) || 0, charIndex: Number(item.charIndex) || 0 } : null;
    if (samePlace(local, remote.value)) return { apply: null, known: theirs };
    const oursNewer = item && (known ? !samePlace(local, known.value) && past(item.placeAt, now) > remote.updatedAt
      : past(item.placeAt || item.updatedAt, now) >= remote.updatedAt);
    if (!item || oursNewer || playing || item.status === "done") return { apply: null, known: { value: null, updatedAt: remote.updatedAt } };
    return { apply: { index: remote.value.index, charIndex: remote.value.charIndex || 0 }, known: theirs };
  }

  // ── Archived (a book's queue item: archivedAt or not; on the server the "archived" field, true or false) ──
  // known: { value, updatedAt } once compared with the server; until then nothing is sent
  // (pullArchived decides first whose is newer).
  function archivedOp(itemId, item, known, device, now = Date.now()) {
    if (!known || !item) return null;
    const value = !!item.archivedAt;
    if (known.value === value) return null;
    return op(itemId, "archived", value, Math.max(value ? Number(item.archivedAt) || now : now, (Number(known.updatedAt) || 0) + 1), device);
  }
  // → { apply: "archive" | "unarchive" | null, known }. A newer change from another device is taken; the
  // first time, a book archived here since then keeps its own (and it's sent).
  function pullArchived(remote, item, known) {
    if (!remote || typeof remote.value !== "boolean" || !Number.isFinite(remote.updatedAt)) return { apply: null, known: known || { value: false, updatedAt: 0 } };
    if (known && remote.updatedAt <= (Number(known.updatedAt) || 0)) return { apply: null, known };
    const theirs = { value: remote.value, updatedAt: remote.updatedAt };
    const here = !!(item && item.archivedAt);
    if (!item || here === remote.value) return { apply: null, known: theirs };
    if (!known && here && Number(item.archivedAt) > remote.updatedAt) return { apply: null, known: theirs };
    return { apply: remote.value ? "archive" : "unarchive", known: theirs };
  }

  // ── Requests ──
  // A failed request worth trying again later (offline, the server busy or down) vs one that never will work.
  const retryable = (status) => !status || status === 408 || status === 429 || status >= 500;
  // Wait before the next automatic try: 30 s, 1, 2, 4… minutes, at most 30.
  const backoff = (attempts) => Math.min(30 * 60e3, 30e3 * 2 ** Math.max(0, (attempts || 1) - 1));
  // A failure in words, without the link.
  function errorText(status) {
    if (!status) return "Can't reach the Reader";
    if (status === 404) return "The Reader doesn't know this link";
    if (status === 429) return "The Reader is busy";
    if (status === 413) return "Too big for the Reader";
    if (status >= 500) return "The Reader had a problem";
    return `The Reader answered ${status}`;
  }

  // ── The status line ──
  function ago(ms) {
    const s = Math.max(0, ms) / 1000;
    if (s < 45) return "just now";
    if (s < 90 * 60) return `${Math.max(1, Math.round(s / 60))} min ago`;
    if (s < 36 * 3600) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} days ago`;
  }
  // status: { linked, syncing, lastSync, error, pending } → "last synced 2 min ago", "off"…
  function statusText(status, now = Date.now()) {
    const s = status || {};
    if (!s.linked) return "off";
    if (s.syncing) return "syncing…";
    const waiting = s.pending ? ` · ${s.pending} waiting` : "";
    if (s.error) return `${s.error.charAt(0).toLowerCase()}${s.error.slice(1)}, will retry${waiting}`;
    if (!s.lastSync) return `not synced yet${waiting}`;
    return `last synced ${ago(now - s.lastSync)}${waiting}`;
  }
  const statusLine = (status, now) => `iPad sync · ${statusText(status, now)}`;

  return { KEY, ALARM, PERIOD_MIN, MIN_SECRET, COLORS, LIMITS, parseLink, toWire, fromWire, copyBody, compact, highlightOps, pullHighlights,
    bookmarkOps, pullBookmarks, progressOp, pullProgress, archivedOp, pullArchived, retryable, backoff, errorText, ago, statusText, statusLine };
})();
if (typeof module !== "undefined") module.exports = ReaderSyncModel;
