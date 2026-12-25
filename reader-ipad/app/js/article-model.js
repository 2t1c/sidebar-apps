// Saved web articles (from the Edge sidebar's Listen): checking a copy the extension sends, the
// summary the library lists, and what the Reader shows around the text. Pure; used by the server
// (server/lib/articles.mjs) and the app.
// A copy is the extension's record (listen-model.js, "Saved copies of web articles"):
//   { id, source: "web", rich, url, title, site, lang, byline, published, paragraphs,
//     levels: [[i, level]], links: [[i, start, end, href]], figures: [{ before, src: "imgN", alt }], savedAt }
// Its pictures are sent apart, one request each, keyed by the figure's src ("img0", "img1"…).
const ArticleModel = (() => {
  const LIMITS = {
    copyBytes: 4e6,         // the JSON body of one copy
    paragraphs: 20000,
    paragraphChars: 100000, // one paragraph
    chars: 2e6,             // all paragraphs together
    links: 20000,
    figures: 60,
    imageBytes: 8e6,        // one picture (the extension leaves out anything bigger)
  };
  const ID = /^[A-Za-z0-9_-]{4,64}$/;
  const BOOK_ID = /^b[0-9a-f]{16}$/;
  const IMAGE_KEY = /^img\d{1,3}$/;
  // An article's id is the extension's queue id (e.g. "lmf3k2a9xq1"); a book's id is never one.
  const validId = (id) => ID.test(String(id || "")) && !BOOK_ID.test(String(id));
  const validImageKey = (key) => IMAGE_KEY.test(String(key || ""));
  const IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/svg+xml": "svg" };
  const TYPE_OF_EXT = Object.fromEntries(Object.entries(IMAGE_TYPES).map(([t, e]) => [e, t]));
  const baseType = (contentType) => String(contentType || "").split(";")[0].trim().toLowerCase().replace("image/jpg", "image/jpeg");

  // What the bytes are, from their first few (a declared type can be wrong; a non-image is refused).
  function sniffImage(bytes) {
    const b = bytes || [];
    const at = (i, ...v) => v.every((x, k) => b[i + k] === x);
    const ascii = (i, s) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
    if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
    if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
    if (ascii(0, "GIF8")) return "image/gif";
    if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
    if (ascii(4, "ftyp") && (ascii(8, "avif") || ascii(8, "avis"))) return "image/avif";
    const head = new TextDecoder().decode(b.slice ? b.slice(0, 1024) : new Uint8Array(0)).replace(/^﻿/, "").trimStart();
    if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return "image/svg+xml";
    return "";
  }
  // The type to store a picture as: what the bytes are, if the request said it's an image.
  function imageType(contentType, bytes) {
    if (!/^image\//.test(baseType(contentType))) return "";
    const found = sniffImage(bytes);
    return IMAGE_TYPES[found] ? found : "";
  }

  const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
  const int = (v) => Number.isInteger(v) && v >= 0;
  function webHref(href) {
    try { const u = new URL(String(href || "").trim()); return /^https?:$/.test(u.protocol) ? u.href : ""; } catch { return ""; }
  }
  const fail = (error) => ({ ok: false, error });

  // A copy as sent by the extension → the copy kept on the server, or why it was refused. The text
  // must be right (else 400); links, headings and pictures that don't fit are dropped, not refused.
  function clean(input, id, now = Date.now()) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return fail("The article copy is missing.");
    if (input.id !== undefined && input.id !== id) return fail("The copy's id doesn't match the address.");
    const paragraphs = input.paragraphs;
    if (!Array.isArray(paragraphs) || !paragraphs.length || !paragraphs.every((p) => typeof p === "string")) return fail("The article's text is missing.");
    if (paragraphs.length > LIMITS.paragraphs) return fail(`The article has over ${LIMITS.paragraphs} paragraphs.`);
    let chars = 0;
    for (const p of paragraphs) { if (p.length > LIMITS.paragraphChars) return fail("A paragraph is too long."); chars += p.length; }
    if (chars > LIMITS.chars) return fail("The article is too long.");
    if (input.savedAt !== undefined && !(Number.isFinite(input.savedAt) && input.savedAt > 0)) return fail("savedAt must be a time in ms.");
    const n = paragraphs.length;
    const levels = (Array.isArray(input.levels) ? input.levels : []).filter((l) => Array.isArray(l) && int(l[0]) && l[0] < n && Number.isInteger(l[1]) && l[1] >= 1 && l[1] <= 6).map(([i, level]) => [i, level]);
    const links = [];
    for (const l of Array.isArray(input.links) ? input.links.slice(0, LIMITS.links) : []) {
      if (!Array.isArray(l) || !int(l[0]) || l[0] >= n || !int(l[1]) || !int(l[2]) || l[2] <= l[1] || l[2] > paragraphs[l[0]].length) continue;
      const href = webHref(l[3]);
      if (href) links.push([l[0], l[1], l[2], href]);
    }
    const figures = [];
    const keys = new Set();
    for (const f of Array.isArray(input.figures) ? input.figures : []) {
      if (!f || !validImageKey(f.src) || keys.has(f.src) || !int(f.before)) continue;
      if (figures.length >= LIMITS.figures) break;
      keys.add(f.src);
      figures.push({ before: Math.min(f.before, n), src: f.src, alt: str(f.alt, 300) });
    }
    const url = webHref(input.url);
    const lang = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(String(input.lang || "")) ? input.lang : "en";
    const copy = {
      id, source: "web", rich: input.rich !== false, url, title: str(input.title, 500).trim() || url || "Untitled article", site: str(input.site, 200), lang,
      byline: str(input.byline, 200), published: str(input.published, 64), paragraphs, levels, links, figures, savedAt: Number.isFinite(input.savedAt) ? input.savedAt : now,
    };
    return { ok: true, copy };
  }

  // What the library lists for an article (no text): enough for its row, its progress and its times.
  function summary(copy, updatedAt = Date.now()) {
    const lengths = copy.paragraphs.map((p) => p.length);
    const words = copy.paragraphs.reduce((w, p) => w + (p.match(/\S+/g) || []).length, 0);
    return { id: copy.id, kind: "web", title: copy.title, site: copy.site, url: copy.url, byline: copy.byline, published: copy.published, lang: copy.lang, rich: copy.rich,
      savedAt: copy.savedAt, updatedAt, count: lengths.length, chars: lengths.reduce((a, b) => a + b, 0), words, lengths, skips: [],
      toc: contents(copy.paragraphs, copy.levels), images: copy.figures.map((f) => f.src) };
  }

  // Contents from the headings (as the extension's tocFromLevels), only when there are 2 or more.
  function tocFromLevels(paragraphs, levels) {
    return (levels || []).filter(([i, level]) => level && (paragraphs || [])[i]).map(([i, level]) => {
      const t = paragraphs[i];
      return { title: t.length > 90 ? t.slice(0, 90).replace(/\s+\S*$/, "") + "…" : t, index: i, level };
    });
  }
  const contents = (paragraphs, levels) => { const toc = tocFromLevels(paragraphs, levels); return toc.length >= 2 ? toc : []; };

  // "October 17, 2026" from an ISO date or date-time ("" when it can't be read). A bare date is a day.
  function formatDate(value, locale = "en-US") {
    const s = String(value || "").trim();
    if (!s) return "";
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return "";
    const opts = { year: "numeric", month: "long", day: "numeric", ...(/^\d{4}-\d{2}-\d{2}$/.test(s) ? { timeZone: "UTC" } : {}) };
    try { return d.toLocaleDateString(locale, opts); } catch { return ""; }
  }
  // "example.com · October 17, 2026" (under the title in the Reader).
  const metaLine = (a) => [a && a.site, formatDate(a && a.published)].filter(Boolean).join(" · ");
  // About 230 words a minute read silently.
  const readMinutes = (words) => Math.max(1, Math.round((words || 0) / 230));
  // Every picture is on this device (its text is there too, or nothing is).
  const offlineReady = (meta, keys) => { const have = new Set(keys || []); return (meta.images || []).every((k) => have.has(k)); };

  return { LIMITS, IMAGE_TYPES, TYPE_OF_EXT, validId, validImageKey, sniffImage, imageType, clean, summary, tocFromLevels, contents, formatDate, metaLine, readMinutes, offlineReady, webHref };
})();
if (typeof module !== "undefined") module.exports = ArticleModel;
