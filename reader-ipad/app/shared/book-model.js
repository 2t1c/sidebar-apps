// Copied from edge-sidebar/book-model.js by scripts/sync-shared.mjs. Don't edit here.
// Pure helpers for reading ebooks and PDFs aloud: a small zip reader, EPUB package files
// (container, OPF, NCX), and turning blocks of text or PDF text runs into paragraphs plus contents.
// The DOM work (XHTML parsing, pdf.js) lives in panel/books.js; this file is shared with tests.
const BookModel = (() => {
  const clean = (t) => String(t || "").replace(/[  -   　]/g, " ").replace(/[­​-‍﻿]/g, "").replace(/\s+/g, " ").trim();
  const speakable = (t) => /[\p{L}\p{N}]/u.test(t);

  // ── Zip: find the central directory, then read entries on demand ──
  // inflateRaw(bytes) → Promise<Uint8Array> is passed in (DecompressionStream in the browser, zlib in tests).
  function zipEntries(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw new Error("This file isn't a valid EPUB (no zip directory).");
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    if (at === 0xffffffff) throw new Error("This EPUB uses a zip format that isn't supported (zip64).");
    const entries = new Map();
    const utf8 = new TextDecoder();
    for (let n = 0; n < count && at + 46 <= bytes.length; n++) {
      if (view.getUint32(at, true) !== 0x02014b50) break;
      const method = view.getUint16(at + 10, true);
      const csize = view.getUint32(at + 20, true);
      const size = view.getUint32(at + 24, true);
      const nameLen = view.getUint16(at + 28, true), extraLen = view.getUint16(at + 30, true), commentLen = view.getUint16(at + 32, true);
      const offset = view.getUint32(at + 42, true);
      const name = utf8.decode(bytes.subarray(at + 46, at + 46 + nameLen));
      entries.set(name, { name, method, csize, size, offset });
      at += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  async function zipRead(bytes, entry, inflateRaw) {
    if (!entry) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const local = entry.offset;
    if (view.getUint32(local, true) !== 0x04034b50) throw new Error(`Damaged entry in the EPUB: ${entry.name}`);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + entry.csize);
    if (entry.method === 0) return data;
    if (entry.method === 8) return inflateRaw(data);
    throw new Error(`Unsupported compression in the EPUB: ${entry.name}`);
  }

  // Zip names are case-sensitive, but some books link with different case or %-escapes.
  function findEntry(entries, path) {
    if (entries.has(path)) return entries.get(path);
    let decoded = path;
    try { decoded = decodeURIComponent(path); } catch {}
    if (entries.has(decoded)) return entries.get(decoded);
    const lower = decoded.toLowerCase();
    for (const [name, entry] of entries) if (name.toLowerCase() === lower) return entry;
    return null;
  }

  // Resolve href against the folder of `base` ("OEBPS/content.opf" + "text/a.xhtml#x" → "OEBPS/text/a.xhtml").
  function resolvePath(base, href) {
    const clean = String(href || "").split("#")[0];
    const parts = base.includes("/") ? base.split("/").slice(0, -1) : [];
    for (const piece of clean.split("/")) {
      if (piece === "..") parts.pop();
      else if (piece && piece !== ".") parts.push(piece);
    }
    let path = parts.join("/");
    try { path = decodeURIComponent(path); } catch {}
    return path;
  }
  const fragmentOf = (href) => { const at = String(href || "").indexOf("#"); return at >= 0 ? String(href).slice(at + 1) : ""; };

  // ── Package files (regex is enough for these small, machine-written XML files) ──
  const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  function decodeEntities(text) {
    return String(text || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === "#") { const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(code) ? String.fromCodePoint(code) : m; }
      return ENTITIES[e.toLowerCase()] ?? m;
    });
  }
  function attrs(tag) {
    const out = {};
    for (const m of String(tag).matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? "");
    return out;
  }
  const stripTags = (s) => clean(decodeEntities(String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ")));

  function parseContainer(xml) {
    const m = /<rootfile\b[^>]*>/i.exec(String(xml || ""));
    const path = m && attrs(m[0])["full-path"];
    if (!path) throw new Error("This EPUB has no package file.");
    return path;
  }

  function parseOpf(xml) {
    const src = String(xml || "");
    const meta = (name) => { const m = new RegExp(`<(?:dc:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:dc:)?${name}>`, "i").exec(src); return m ? stripTags(m[1]) : ""; };
    const manifest = new Map();
    for (const m of src.matchAll(/<item\b[^>]*>/gi)) {
      const a = attrs(m[0]);
      if (a.id) manifest.set(a.id, { href: a.href || "", type: a["media-type"] || "", props: a.properties || "" });
    }
    const spineTag = /<spine\b[^>]*>/i.exec(src);
    const spine = [...src.matchAll(/<itemref\b[^>]*>/gi)].map((m) => { const a = attrs(m[0]); return { idref: a.idref, linear: a.linear !== "no" }; }).filter((s) => s.idref);
    const ncxId = spineTag ? attrs(spineTag[0]).toc : "";
    let navHref = "", ncxHref = "";
    for (const item of manifest.values()) {
      if (/\bnav\b/.test(item.props)) navHref = item.href;
      if (item.type === "application/x-dtbncx+xml") ncxHref = ncxHref || item.href;
    }
    if (ncxId && manifest.has(ncxId)) ncxHref = manifest.get(ncxId).href;
    return { title: meta("title"), author: meta("creator"), lang: meta("language"), manifest, spine, navHref, ncxHref };
  }

  // NCX contents: navPoints nest, so depth comes from open/close tags in order.
  function parseNcx(xml) {
    const out = [];
    let depth = 0, pending = null;
    for (const m of String(xml || "").matchAll(/<navPoint\b[^>]*>|<\/navPoint>|<text\b[^>]*>([\s\S]*?)<\/text>|<content\b[^>]*>/gi)) {
      const tag = m[0];
      if (/^<navPoint/i.test(tag)) { depth++; pending = { label: "", src: "", level: depth }; }
      else if (/^<\/navPoint/i.test(tag)) { depth--; pending = null; }
      else if (/^<text/i.test(tag)) { if (pending && !pending.label) pending.label = stripTags(m[1]); }
      else if (pending && !pending.src) { pending.src = attrs(tag).src || ""; if (pending.label && pending.src) out.push(pending); }
    }
    return out;
  }

  // ── Building a block's text: whitespace collapsed exactly like clean(), with links, note
  // markers and images recorded at their character offsets ──
  // Feed it pieces in reading order; it never re-cleans, so offsets stay true.
  function textBuilder() {
    let text = "";
    const links = [], notes = [], figures = [];
    return {
      add(piece) {
        for (const ch of String(piece || "")) {
          if (/[\u00ad\u200b-\u200d\ufeff]/.test(ch)) continue;
          if (/\s/.test(ch)) { if (text && !text.endsWith(" ")) text += " "; continue; }
          text += ch;
        }
      },
      get length() { return text.length; },
      link(start, href) { if (href && text.length > start) links.push({ start: Math.min(start, text.length), end: text.length, href }); },
      note(label, href) { notes.push({ at: text.length, label: clean(label), href: href || "" }); },
      figure(src, alt) { if (src) figures.push({ src, alt: clean(alt) }); },
      done() {
        const out = text.endsWith(" ") ? text.slice(0, -1) : text;
        const fit = (n) => Math.min(n, out.length);
        return { text: out, links: links.map((l) => ({ ...l, start: fit(l.start), end: fit(l.end) })).filter((l) => l.end > l.start),
          notes: notes.map((n) => ({ ...n, at: fit(n.at) })), figures };
      },
    };
  }

  // ── Turning blocks into a book ──
  // blocks: [{ text, level (0 body, 1–6 heading), ids: [element ids at or inside the block], doc,
  //   links: [{ start, end, href }], notes: [{ at, label, href }], figures: [{ src, alt }] }]
  //   hrefs are already "zip/path.xhtml#frag" (inside the book) or "http…" (outside).
  // nav: [{ label, path, frag, level }] from the book's own contents, already resolved to zip paths.
  // Images and notes never become paragraphs, so Listen's paragraph numbers don't depend on them.
  function bookFromBlocks(blocks, nav = []) {
    const paragraphs = [], levels = [], idIndex = new Map(), docStart = new Map();
    const links = [], notes = [], figures = [], targets = new Set();
    for (const block of blocks || []) {
      const text = clean(block.text);
      const pendingIds = (block.ids || []).map((id) => `${block.doc || ""}#${id}`);
      if (block.doc && !docStart.has(block.doc)) docStart.set(block.doc, paragraphs.length);
      for (const key of pendingIds) if (!idIndex.has(key)) idIndex.set(key, paragraphs.length);
      for (const f of block.figures || []) figures.push({ before: paragraphs.length, src: f.src, alt: f.alt || "" });
      if (!speakable(text)) continue;
      const p = paragraphs.length;
      // Offsets were recorded on the block's own (already clean) text; clean() only trims here.
      const shift = text === block.text ? 0 : Math.max(0, String(block.text).indexOf(text));
      for (const l of block.links || []) { links.push([p, Math.max(0, l.start - shift), Math.min(text.length, l.end - shift), l.href]); if (!/^https?:/i.test(l.href)) targets.add(l.href); }
      for (const n of block.notes || []) { notes.push([p, Math.max(0, Math.min(text.length, n.at - shift)), n.label, n.href]); if (n.href) targets.add(n.href); }
      if (block.level) levels.push([p, block.level]);
      paragraphs.push(text);
    }
    // Where each link and note inside the book points: a paragraph number.
    const anchors = {};
    for (const key of targets) {
      const [path, frag] = key.split("#");
      const at = frag ? idIndex.get(key) : docStart.get(path); // an anchor that isn't in the text goes nowhere
      if (at !== undefined && at < paragraphs.length) anchors[key] = at;
    }
    // The book's own contents when it maps onto the text; otherwise its h1–h3 headings.
    let toc = [];
    const headingAt = new Set(levels.map(([i]) => i));
    for (const entry of nav || []) {
      let index = entry.frag && idIndex.has(`${entry.path}#${entry.frag}`) ? idIndex.get(`${entry.path}#${entry.frag}`) : docStart.get(entry.path);
      // A contents link to a chapter's title starts the chapter at the headings just before it ("4", then "Italy").
      while (index > 0 && headingAt.has(index) && headingAt.has(index - 1)) index--;
      if (index === undefined || index >= paragraphs.length) continue;
      const title = clean(entry.label);
      if (!title || toc.some((t) => t.index === index && t.title === title)) continue;
      toc.push({ title, index, level: Math.min(3, entry.level || 1) });
    }
    toc = toc.sort((a, b) => a.index - b.index);
    if (toc.length < 2) toc = headingToc(paragraphs, levels);
    return { paragraphs, levels, toc, links, notes, figures, anchors };
  }

  // Headings that sit next to each other ("4" then "Italy") become one entry: "4 · Italy".
  function headingToc(paragraphs, levels) {
    const toc = [];
    for (const [index, level] of levels || []) {
      if (level > 3) continue;
      const prev = toc[toc.length - 1];
      const title = paragraphs[index].length > 90 ? paragraphs[index].slice(0, 90).replace(/\s+\S*$/, "") + "…" : paragraphs[index];
      if (prev && prev.end === index - 1) { prev.title = `${prev.title} · ${title}`; prev.end = index; continue; }
      toc.push({ title, index, level, end: index });
    }
    return toc.map(({ end, ...t }) => t);
  }

  // Text a reader shouldn't hear: footnote markers and back-links ("12", "*", "†", "[3]").
  const isNoteMark = (text) => /^[\s\d*†‡§¶#\[\]().,–-]{1,8}$/.test(String(text || "")) && String(text).trim().length > 0;

  // ── PDF: text runs → lines → paragraphs ──
  // items: [{ str, x, y, w, h, k? }] in page units (y grows upward, as pdf.js reports it), in content order.
  // When the items carry k (their number in the page's text content) and `page` is given, every line
  // also gets `src`: where each of its characters came from (see srcOf), for the Reader's page view.
  function pdfLines(items, page = null) {
    const lines = [];
    let line = null;
    const traced = page !== null;
    const add = (piece, item) => {
      line.text += piece;
      if (!traced) return;
      for (let c = 0; c < piece.length; c++) line.src.push(item && Number.isInteger(item.k) ? srcOf(page, item.k, c) : -1);
    };
    for (const item of items || []) {
      const str = String(item.str || "");
      if (!str.trim() && !line) continue;
      const h = Math.abs(item.h) || 10;
      if (line && Math.abs(item.y - line.y) <= Math.max(line.h, h) * 0.5 && item.x >= line.right - Math.max(line.h, h) * 2) {
        const gap = item.x - line.right;
        const needsSpace = gap > h * 0.15 && !/\s$/.test(line.text) && !/^\s/.test(str);
        if (needsSpace) add(" ", null);
        add(str, item);
        line.right = Math.max(line.right, item.x + (item.w || 0));
        line.h = Math.max(line.h, str.trim() ? h : 0);
        continue;
      }
      if (!str.trim()) continue;
      line = { text: "", x: item.x, y: item.y, h, right: item.x + (item.w || 0), ...(traced ? { src: [] } : {}) };
      add(str, item);
      lines.push(line);
    }
    return lines.map((l) => (traced ? { ...l, ...cleanTraced(l.text, l.src) } : { ...l, text: clean(l.text) })).filter((l) => l.text);
  }

  // ── Where a PDF paragraph's characters are on the page ──
  // A character's source is one number: page (0-based) · 2^32 + text item · 2^16 + character in the
  // item; -1 for a space put in between runs (or an item too big to number). pdfBook turns these into
  // spans per paragraph: [at, page, item, char, length] runs, flat, five numbers each.
  const SRC_PAGE = 2 ** 32, SRC_ITEM = 2 ** 16;
  const srcOf = (page, item, ch) => (item >= 0 && item < SRC_ITEM && ch < SRC_ITEM ? page * SRC_PAGE + item * SRC_ITEM + ch : -1);
  const srcParts = (src) => [Math.floor(src / SRC_PAGE), Math.floor(src / SRC_ITEM) % SRC_ITEM, src % SRC_ITEM];
  // clean() for text with a source per UTF-16 unit: the text comes out exactly as clean(text) does.
  const dropped = (c) => c === 0xad || (c >= 0x200b && c <= 0x200d) || c === 0xfeff;
  const blank = (c) => c === 32 || (c >= 9 && c <= 13) || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
  function cleanTraced(text, src) {
    let out = "", space = false;
    const outSrc = [];
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (dropped(c)) continue;
      if (blank(c)) { space = true; continue; }
      if (space && out) { out += " "; outSrc.push(-1); }
      space = false;
      out += text[i];
      outSrc.push(src[i] ?? -1);
    }
    return { text: out, src: outSrc };
  }
  function spansOf(src) {
    const out = [];
    let run = null;
    for (let i = 0; i < src.length; i++) {
      const s = src[i];
      if (s < 0) { run = null; continue; }
      if (run && s === run.next) { out[run.at + 4]++; run.next++; continue; }
      const [page, item, ch] = srcParts(s);
      run = { at: out.length, next: s + 1 };
      out.push(i, page, item, ch, 1);
    }
    return out;
  }

  const median = (values) => { const v = values.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : 0; };
  const pageNumber = /^(page\s*)?(\d{1,4}|[ivxlcdm]{1,7})(\s*(of|\/)\s*\d{1,4})?$/i;
  const ENDS_SENTENCE = /[.!?…:"”’)\]]$/;

  // pages: [{ lines, width, height }]; outline: [{ title, page (0-based), level }]. When the lines
  // carry `src` (pdfLines with a page), the book also has `spans`: one flat list per paragraph.
  function pdfBook(pages, outline = []) {
    const list = (pages || []).map((p) => ({ ...p, lines: p.lines || [] }));
    // Running headers and footers: the same text (numbers ignored) near the top or bottom of many pages.
    const edge = (line, page) => line.y > page.height * 0.88 || line.y < page.height * 0.12;
    const keyOf = (text) => text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ");
    const seen = new Map();
    for (const page of list) {
      for (const key of new Set(page.lines.filter((l) => edge(l, page)).map((l) => keyOf(l.text)))) seen.set(key, (seen.get(key) || 0) + 1);
    }
    const repeats = (key) => list.length >= 3 && (seen.get(key) || 0) >= Math.max(2, Math.ceil(list.length * 0.3));
    for (const page of list) page.lines = page.lines.filter((l) => !(edge(l, page) && (pageNumber.test(l.text) || repeats(keyOf(l.text)))));

    const all = list.flatMap((p) => p.lines);
    const weighted = [];
    for (const l of all) for (let i = 0; i < Math.min(40, Math.ceil(l.text.length / 10)); i++) weighted.push(l.h);
    const body = median(weighted) || 10;
    const gaps = [];
    for (const page of list) for (let i = 1; i < page.lines.length; i++) {
      const d = page.lines[i - 1].y - page.lines[i].y;
      if (d > 0 && Math.abs(page.lines[i].h - body) < body * 0.2) gaps.push(d);
    }
    const spacing = median(gaps) || body * 1.3;

    const traced = all.some((l) => Array.isArray(l.src));
    const paragraphs = [], levels = [], pageStart = [], spans = [];
    let current = null, prev = null;
    const flush = () => {
      if (current && speakable(current.text)) {
        if (current.level) levels.push([paragraphs.length, current.level]);
        if (traced) { const t = cleanTraced(current.text, current.src); paragraphs.push(t.text); spans.push(spansOf(t.src)); }
        else paragraphs.push(clean(current.text));
      }
      current = null;
    };
    const srcOfLine = (line) => (Array.isArray(line.src) && line.src.length === line.text.length ? line.src : Array(line.text.length).fill(-1));
    const append = (text, src) => { current.text += text; if (traced) for (const s of src) current.src.push(s); };
    list.forEach((page, p) => {
      const left = median(page.lines.filter((l) => Math.abs(l.h - body) < body * 0.2).map((l) => l.x)) || 0;
      const right = Math.max(0, ...page.lines.map((l) => l.right));
      pageStart[p] = paragraphs.length + (current ? 1 : 0);
      page.lines.forEach((line, i) => {
        const heading = line.h >= body * 1.25 && line.text.length < 120 ? (line.h >= body * 1.6 ? 1 : 2) : 0;
        let start = !current;
        if (current && heading !== current.level) start = true;
        else if (current && !heading) {
          const samePage = i > 0;
          const gap = samePage ? prev.y - line.y : 0;
          const shortPrev = prev.right < right - Math.max(body * 4, (right - left) * 0.12);
          const indented = line.x > left + body * 0.8;
          if (samePage && gap > spacing * 1.45) start = true;
          else if (ENDS_SENTENCE.test(prev.text) && (shortPrev || indented)) start = true;
        }
        if (start) {
          flush();
          if (i === 0) pageStart[p] = paragraphs.length;
          current = { text: "", level: heading, src: [] };
          append(line.text, traced ? srcOfLine(line) : null);
        } else if (/[\p{L}]-$/u.test(current.text) && /^\p{Ll}/u.test(line.text)) {
          current.text = current.text.slice(0, -1);
          if (traced) current.src.pop();
          append(line.text, traced ? srcOfLine(line) : null);
        } else { append(" ", [-1]); append(line.text, traced ? srcOfLine(line) : null); }
        prev = line;
      });
    });
    flush();
    const chars = paragraphs.reduce((n, t) => n + t.length, 0);
    let toc = [];
    for (const entry of outline || []) {
      const index = pageStart[entry.page];
      if (index === undefined || index >= paragraphs.length || !clean(entry.title)) continue;
      toc.push({ title: clean(entry.title), index, level: Math.min(3, entry.level || 1) });
    }
    toc = toc.sort((a, b) => a.index - b.index);
    if (toc.length < 2) toc = headingToc(paragraphs, levels);
    return { paragraphs, levels, toc, chars, ...(traced ? { spans } : {}) };
  }

  // Back matter and front-matter pages nobody wants read aloud: kept in the contents (marked skip)
  // and in the Reader, but playback steps over them unless you play one yourself.
  const BACK_MATTER = /^(?:the\s+)?(notes|end ?notes|footnotes|notes (?:on|and) sources|sources|source notes|bibliography|select(?:ed)? bibliography|further reading|references|works cited|index|general index|acknowledge?ments|picture credits|illustration credits|credits|permissions|list of (?:illustrations|maps|figures|plates|tables|abbreviations)|illustrations|maps|copyright|copyright page|also by\b.*|other books by\b.*|books by\b.*|about the authors?|about the publisher|praise for\b.*|photographs|plates|title page|half title|dedication|contents|table of contents|cover|colophon)$/i;
  function isBackMatter(title) {
    const t = clean(title).replace(/^[\divxlc]+[.):]?\s+/i, "").replace(/[.:]$/, "");
    return t.length <= 60 && BACK_MATTER.test(t);
  }
  // Marks those contents entries and returns the paragraph ranges they cover: each runs to the next
  // entry at the same or a higher level (its own sub-entries are skipped with it).
  function markBackMatter(toc, count) {
    const list = (toc || []).map((t) => ({ ...t }));
    const skips = [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].skip || !isBackMatter(list[i].title)) continue;
      const level = list[i].level || 1;
      let j = i + 1;
      while (j < list.length && (list[j].level || 1) > level) { list[j].skip = true; j++; }
      list[i].skip = true;
      const end = j < list.length ? list[j].index : count;
      if (end > list[i].index) skips.push([list[i].index, end]);
    }
    const merged = [];
    for (const [a, b] of skips.sort((x, y) => x[0] - y[0])) {
      const last = merged[merged.length - 1];
      // Only overlapping ranges merge: each section stays its own, so playing one doesn't open the next.
      if (last && a < last[1]) last[1] = Math.max(last[1], b); else merged.push([a, b]);
    }
    return { toc: list, skips: merged };
  }

  // A PDF made of page images has (almost) no text.
  const hasText = (chars, pages) => chars >= Math.max(40, Math.min(400, pages * 20));

  // ── Plain text: blank lines separate paragraphs; wrapped lines inside one are joined ──
  function textBook(text) {
    const src = String(text || "").replace(/\r\n?/g, "\n");
    const pieces = /\n\s*\n/.test(src) ? src.split(/\n\s*\n/) : src.split("\n");
    const paragraphs = [], levels = [];
    for (const piece of pieces) {
      const t = clean(piece);
      if (!speakable(t)) continue;
      if (t.length < 70 && /^(chapter|part|book|prologue|epilogue|introduction|preface|section)\b/i.test(t) && !/[.!?,;]$/.test(t)) levels.push([paragraphs.length, 1]);
      paragraphs.push(t);
    }
    return { paragraphs, levels, toc: headingToc(paragraphs, levels) };
  }

  // A Markdown file (.md): read as prose, without the marks. "#" lines become headings in Contents,
  // list items and quotes their own paragraphs; links keep their words, pictures and code blocks are
  // skipped, and **bold**, _italic_, `code`, ~~strike~~ and HTML tags lose their marks.
  function mdInline(t) {
    return String(t)
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")             // pictures: their alt text
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")           // [[page|alias]]
      .replace(/\[\[([^\]]+)\]\]/g, "$1")                      // [[page]]
      .replace(/\[\^[^\]]+\]/g, "")                            // footnote marks
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")                 // [words](url)
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")                // [words][ref]
      .replace(/<(https?:[^>]+)>/g, "$1")
      .replace(/<\/?[a-z][^>]*>/gi, " ")                        // HTML tags
      .replace(/`+([^`]*)`+/g, "$1")
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
      .replace(/(^|[^\w*])[*_](?=\S)([^*_\n]*?\S)[*_](?!\w)/g, "$1$2")
      .replace(/~~([\s\S]*?)~~/g, "$1")
      .replace(/==([\s\S]*?)==/g, "$1");
  }
  function markdownBook(text) {
    let lines = String(text || "").replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
    // Front matter (--- … --- at the very top).
    if (/^---\s*$/.test(lines[0] || "")) { const end = lines.indexOf("---", 1); if (end > 0) lines = lines.slice(end + 1); }
    const paragraphs = [], levels = [];
    let buf = [], fence = null;
    const push = (raw, level) => {
      const t = clean(mdInline(raw));
      if (!speakable(t)) return;
      if (level) levels.push([paragraphs.length, Math.min(level, 3)]);
      paragraphs.push(t);
    };
    const flush = () => { if (buf.length) push(buf.join(" ")); buf = []; };
    for (const line of lines) {
      const fenceMark = /^\s*(```+|~~~+)/.exec(line);
      if (fence) { if (fenceMark && fenceMark[1][0] === fence[0] && fenceMark[1].length >= fence.length) fence = null; continue; }
      if (fenceMark) { flush(); fence = fenceMark[1]; continue; }
      if (!line.trim()) { flush(); continue; }
      let m;
      if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) { flush(); push(m[2], m[1].length); continue; }
      if (/^\s{0,3}(=+|-+)\s*$/.test(line) && buf.length) { const h = buf.join(" "); buf = []; push(h, /=/.test(line) ? 1 : 2); continue; } // underlined heading
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); continue; }      // a rule
      if (/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line)) continue;  // table separator
      if (/^\s*\|.*\|\s*$/.test(line)) { flush(); push(line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()).filter(Boolean).join(", ")); continue; }
      if ((m = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line))) { flush(); buf.push(m[1]); continue; }
      buf.push(line.replace(/^\s*(>\s?)+/, ""));
    }
    flush();
    return { paragraphs, levels, toc: headingToc(paragraphs, levels) };
  }

  const titleFromFile = (name) => clean(String(name || "").replace(/\.[a-z0-9]+$/i, "").replace(/[_]+/g, " ")) || "Untitled";

  // Image types by file extension, for blobs read out of the zip.
  const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp", avif: "image/avif" };
  const mimeOf = (path) => MIME[String(path).split(".").pop().toLowerCase()] || "";

  // The cover: EPUB 3 "cover-image" property, or EPUB 2 <meta name="cover" content="id">.
  function coverOf(opfXml, manifest) {
    for (const item of manifest.values()) if (/\bcover-image\b/.test(item.props)) return item.href;
    const meta = [...String(opfXml || "").matchAll(/<meta\b[^>]*>/gi)].map((m) => attrs(m[0])).find((a) => a.name === "cover");
    const item = meta && manifest.get(meta.content);
    if (item && /^image\//.test(item.type)) return item.href;
    for (const item of manifest.values()) if (/^image\//.test(item.type) && /cover/i.test(item.href)) return item.href;
    return "";
  }

  return { clean, textBuilder, mimeOf, coverOf, zipEntries, zipRead, findEntry, resolvePath, fragmentOf, decodeEntities, parseContainer, parseOpf, parseNcx,
    bookFromBlocks, headingToc, isNoteMark, isBackMatter, markBackMatter, pdfLines, pdfBook, hasText, textBook, markdownBook, mdInline, titleFromFile,
    srcOf, srcParts, cleanTraced, spansOf };
})();
if (typeof module !== "undefined") module.exports = BookModel;
