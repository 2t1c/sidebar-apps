// Copied from edge-sidebar/panel/books.js (reading part) by scripts/sync-shared.mjs. Don't edit here.
// EPUB (DOMParser + zip) and PDF (pdf.js) → a book record. Exposes BookParse.readEpub / readPdf.
const BookParse = (() => {
  // pdf.js is found next to this file, where the extension used chrome.runtime.getURL.
  const base = document.currentScript ? document.currentScript.src : location.href;
  const chrome = { runtime: { getURL: (path) => new URL(path, base).href } };
// Reading a PDF with the vendored pdf.js (vendor/pdfjs, loaded on first use): its text as paragraphs
// (BookModel.pdfBook), traced so every paragraph character points at the text run it came from, its
// page sizes and its outline. This is the book's page map (PdfViewModel) for the Reader's "PDF pages"
// view. Used by the panel when a PDF is opened (panel/books.js) and by the Reader when a map has to be
// made again from a stored file.
const PdfExtract = (() => {
  let loading = null;
  // pdf.js itself (an ES module), with its worker.
  function lib() {
    loading ||= import(chrome.runtime.getURL("vendor/pdfjs/pdf.min.mjs")).then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("vendor/pdfjs/pdf.worker.min.mjs");
      return pdfjs;
    });
    return loading;
  }
  // A document from bytes (pdf.js takes them over). Fonts as FontFaces only when drawing pages.
  async function open(bytes, forDrawing = false) {
    const pdfjs = await lib();
    return pdfjs.getDocument({ data: bytes, isEvalSupported: false, disableFontFace: !forDrawing }).promise;
  }

  // Every page's text runs → lines (traced: each run keeps its number k, the text layer's nth span).
  async function pages(pdf, progress = () => {}) {
    const out = [], sizes = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const { width, height } = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items = content.items.filter((it) => typeof it.str === "string").map((it, k) => ({
        str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: Math.hypot(it.transform[2], it.transform[3]) || it.height, k,
      }));
      out.push({ lines: BookModel.pdfLines(items, n - 1), width, height });
      sizes.push([Math.round(width * 100) / 100, Math.round(height * 100) / 100]);
      page.cleanup();
      if (n % 5 === 0) progress(Math.round((n / pdf.numPages) * 100));
    }
    return { pages: out, sizes };
  }

  // The outline (bookmarks pane), three levels deep: [{ title, page (0-based), top, level }]; top is
  // the destination's height on its page (page units, from the bottom) when it has one.
  async function outline(pdf) {
    const out = [];
    const walk = async (nodes, level) => {
      for (const node of nodes || []) {
        try {
          const dest = typeof node.dest === "string" ? await pdf.getDestination(node.dest) : node.dest;
          if (Array.isArray(dest) && dest[0]) {
            const page = typeof dest[0] === "number" ? dest[0] : await pdf.getPageIndex(dest[0]);
            const kind = dest[1] && dest[1].name;
            const top = kind === "XYZ" ? dest[3] : kind === "FitH" || kind === "FitBH" ? dest[2] : null;
            out.push({ title: BookModel.clean(node.title), page, top: Number.isFinite(top) ? top : null, level });
          }
        } catch {}
        if (level < 3) await walk(node.items, level + 1);
      }
    };
    await walk(await pdf.getOutline().catch(() => null), 1);
    return out.filter((e) => e.title);
  }

  // The book (paragraphs, levels, contents) and its page map. A PDF with (almost) no text is
  // `scanned`: no paragraphs, but its pages can still be read.
  async function read(pdf, progress) {
    const { pages: list, sizes } = await pages(pdf, progress);
    const marks = await outline(pdf);
    const book = BookModel.pdfBook(list, marks);
    const scanned = !BookModel.hasText(book.chars, pdf.numPages);
    const spans = scanned ? [] : book.spans;
    const map = { v: PdfViewModel.VERSION, pages: pdf.numPages, sizes, spans, outline: marks };
    const { spans: _, ...rest } = book;
    return { book: scanned ? { ...rest, paragraphs: [], levels: [], toc: [], scanned: true } : rest, map };
  }

  return { lib, open, pages, outline, read };
})();

async function bookInflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function bookMarkup(text) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, "application/xhtml+xml");
  return doc.getElementsByTagName("parsererror").length ? parser.parseFromString(text, "text/html") : doc;
}

const BOOK_BLOCKS = new Set(["p", "li", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "dd", "dt", "pre", "div", "td", "th", "figure", "figcaption",
  "section", "article", "header", "footer", "main", "body", "table", "tbody", "thead", "tr", "ul", "ol", "dl", "hgroup"]);
const BOOK_SKIP = new Set(["script", "style", "head", "nav", "math", "video", "audio", "object", "iframe"]);
const bookTypeOf = (el) => `${el.getAttribute("epub:type") || ""} ${el.getAttribute("role") || ""}`.toLowerCase();
const XLINK = "http://www.w3.org/1999/xlink";

// Things that aren't part of the reading flow at all: scripts, the book's own nav, footnote boxes
// (their text is shown in a popover from the note marker instead) and page-break markers.
function bookStripNonText(body) {
  for (const el of [...body.querySelectorAll("*")]) {
    if (!el.isConnected) continue;
    if (BOOK_SKIP.has(el.localName) || /\b(footnote|endnote|rearnote|pagebreak|doc-pagebreak|doc-footnote)\b/.test(bookTypeOf(el))) el.remove();
  }
}

// Footnote markers and back-links aren't part of the sentence ("…a marriage bed.¹ He had…"):
// they become note markers in the Reader instead of words Listen would read.
const bookIsNote = (el) => {
  const name = el.localName;
  const noteLike = name === "sup" || name === "a" || /noteref|backlink/.test(bookTypeOf(el)) || /superscript|footnote|noteref|endnote/i.test(el.getAttribute("class") || "");
  return noteLike && BookModel.isNoteMark(el.textContent);
};

// A link target inside the book as "zip/path.xhtml#frag"; outside links stay as they are.
function bookHref(a, docPath) {
  const raw = (a.getAttribute("href") || a.getAttributeNS(XLINK, "href") || "").trim();
  // Allowlist: web links, and paths or #fragments inside the book. Every other scheme
  // (javascript:, data:, blob:, file:, mailto:, chrome-extension:…) is dropped here, at the source.
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//")) return "";
  const path = raw.startsWith("#") ? docPath : BookModel.resolvePath(docPath, raw);
  const frag = BookModel.fragmentOf(raw);
  return frag ? `${path}#${frag}` : path;
}

// The text of some nodes, with links, note markers and images at their offsets.
function bookContent(nodes, docPath) {
  const b = BookModel.textBuilder();
  const walk = (node) => {
    if (node.nodeType === 3) { b.add(node.data); return; }
    if (node.nodeType !== 1) return;
    const name = node.localName;
    if (name === "img" || name === "image") {
      const src = node.getAttribute("src") || node.getAttribute("href") || node.getAttributeNS(XLINK, "href") || "";
      if (src && !/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith("//")) b.figure(BookModel.resolvePath(docPath, src), node.getAttribute("alt") || "");
      return;
    }
    if (name === "svg") { for (const image of node.querySelectorAll("image")) walk(image); return; }
    if (name === "br") { b.add(" "); return; }
    if (bookIsNote(node)) { const a = name === "a" ? node : node.querySelector("a[href]"); b.note(node.textContent, a ? bookHref(a, docPath) : ""); return; }
    if (name === "a" && (node.getAttribute("href") || "").trim()) {
      const start = b.length;
      for (const child of node.childNodes) walk(child);
      b.link(start, bookHref(node, docPath));
      return;
    }
    for (const child of node.childNodes) walk(child);
  };
  nodes.forEach(walk);
  return b.done();
}

// Documents that aren't reading text: a contents page (mostly links) or a page of footnotes
// (every paragraph starts with a back-link). A page with only a picture is kept for the picture.
function bookSkipDoc(body) {
  const total = BookModel.clean(body.textContent).length;
  if (!total) return !body.querySelector("img, image");
  const links = [...body.querySelectorAll("a[href]")];
  const linked = links.reduce((n, a) => n + BookModel.clean(a.textContent).length, 0);
  if (links.length >= 4 && linked / total > 0.6) return true;
  const paras = [...body.querySelectorAll("p")].filter((p) => BookModel.clean(p.textContent));
  const backlinked = paras.filter((p) => {
    const first = p.querySelector("a[href]");
    return first && /#/.test(first.getAttribute("href")) && BookModel.isNoteMark(first.textContent) && BookModel.clean(p.textContent).startsWith(BookModel.clean(first.textContent));
  });
  return paras.length > 0 && paras.length <= 12 && backlinked.length === paras.length;
}

// Paragraph-like blocks in reading order, with the element ids that point at each (for contents
// and links), and their links, note markers and images.
function bookBlocks(body, doc) {
  const blocks = [];
  let pending = [];
  const ids = (el) => [el.id, ...[...el.querySelectorAll("[id]")].map((x) => x.id)].filter(Boolean);
  const emit = (content, level, more) => { blocks.push({ ...content, level, ids: [...pending, ...more], doc }); pending = []; };
  const isBlock = (el) => BOOK_BLOCKS.has(el.localName);
  const hasBlockInside = (el) => [...el.querySelectorAll("*")].some(isBlock);
  const walk = (el) => {
    if (el.id) pending.push(el.id);
    const heading = /^h([1-6])$/.exec(el.localName);
    if (el !== body && isBlock(el) && !hasBlockInside(el)) { emit(bookContent([...el.childNodes], doc), heading ? Number(heading[1]) : 0, ids(el).filter((id) => id !== el.id)); return; }
    let run = [], runIds = [];
    const flush = () => {
      if (run.length) { const content = bookContent(run, doc); if (BookModel.clean(content.text) || content.figures.length) emit(content, 0, runIds); }
      run = []; runIds = [];
    };
    for (const child of el.childNodes) {
      if (child.nodeType === 1 && isBlock(child)) { flush(); walk(child); }
      else { run.push(child); if (child.nodeType === 1) runIds.push(...ids(child)); }
    }
    flush();
  };
  walk(body);
  if (pending.length) emit({ text: "", links: [], notes: [], figures: [] }, 0, []);
  return blocks;
}

// The text a note marker points at, for the Reader's popover (the back-link itself left out).
function bookNoteText(doc, frag, docPath) {
  if (!doc || !frag) return "";
  let el = null;
  try { el = doc.querySelector(`[id="${CSS.escape(frag)}"]`); } catch {}
  if (!el) return "";
  const box = el.closest("p, li, aside, dd, blockquote") || el;
  const text = BookModel.clean(bookContent([...box.childNodes], docPath).text);
  return text.length > 2500 ? text.slice(0, 2500).replace(/\s+\S*$/, "") + "…" : text;
}

// The book's own contents: EPUB 3 nav document, or the EPUB 2 NCX.
async function bookNav(opf, opfPath, read) {
  if (opf.navHref) {
    const navPath = BookModel.resolvePath(opfPath, opf.navHref);
    const text = await read(navPath);
    if (text) {
      const doc = bookMarkup(text);
      const navs = [...doc.getElementsByTagName("nav")];
      const nav = navs.find((n) => /toc/.test(bookTypeOf(n))) || navs[0];
      const out = [];
      const walk = (list, level) => {
        for (const li of [...list.children].filter((c) => c.localName === "li")) {
          const a = [...li.children].find((c) => c.localName === "a");
          if (a && a.getAttribute("href")) out.push({ label: a.textContent, path: BookModel.resolvePath(navPath, a.getAttribute("href")), frag: BookModel.fragmentOf(a.getAttribute("href")), level });
          const sub = [...li.children].find((c) => c.localName === "ol" || c.localName === "ul");
          if (sub) walk(sub, level + 1);
        }
      };
      const top = nav && [...nav.children].find((c) => c.localName === "ol" || c.localName === "ul");
      if (top) walk(top, 1);
      if (out.length) return out;
    }
  }
  if (opf.ncxHref) {
    const ncxPath = BookModel.resolvePath(opfPath, opf.ncxHref);
    const text = await read(ncxPath);
    if (text) return BookModel.parseNcx(text).map((e) => ({ label: e.label, path: BookModel.resolvePath(ncxPath, e.src), frag: BookModel.fragmentOf(e.src), level: e.level }));
  }
  return [];
}

async function readEpub(bytes, progress) {
  const entries = BookModel.zipEntries(bytes);
  const utf8 = new TextDecoder();
  const read = async (path) => { const entry = BookModel.findEntry(entries, path); return entry ? utf8.decode(await BookModel.zipRead(bytes, entry, bookInflateRaw)) : null; };
  const container = await read("META-INF/container.xml");
  if (!container) throw new Error("This file isn't a valid EPUB.");
  const opfPath = BookModel.parseContainer(container);
  const opfText = await read(opfPath);
  if (!opfText) throw new Error("This EPUB's package file is missing.");
  const opf = BookModel.parseOpf(opfText);
  const nav = await bookNav(opf, opfPath, read);
  const blocks = [];
  const docs = new Map(); // parsed documents, for the text of notes
  const spine = opf.spine.filter((s) => s.linear && opf.manifest.has(s.idref));
  for (let i = 0; i < spine.length; i++) {
    const item = opf.manifest.get(spine[i].idref);
    if (/\bnav\b/.test(item.props) || !/html|xml/.test(item.type)) continue;
    const path = BookModel.resolvePath(opfPath, item.href);
    const text = await read(path);
    if (!text) continue;
    const doc = bookMarkup(text);
    docs.set(path, doc);
    const body = doc.body || doc.getElementsByTagName("body")[0];
    if (!body || bookSkipDoc(body)) continue;
    const copy = body.cloneNode(true); // the original stays whole for note look-ups
    bookStripNonText(copy);
    blocks.push(...bookBlocks(copy, path));
    if (i % 8 === 0) { progress(Math.round((i / spine.length) * 90)); await new Promise((r) => setTimeout(r, 0)); }
  }
  const book = BookModel.bookFromBlocks(blocks, nav);
  // The cover goes at the start (and in the Listen view), not again where the cover page was.
  const coverHref = BookModel.coverOf(opfText, opf.manifest);
  const cover = coverHref ? BookModel.resolvePath(opfPath, coverHref) : "";
  book.figures = book.figures.filter((f) => f.src !== cover);
  // Note texts for the popovers.
  const noteTexts = {};
  for (const [, , , href] of book.notes) {
    if (!href || /^https?:/i.test(href) || href in noteTexts) continue;
    const [path, frag] = href.split("#");
    if (!docs.has(path)) { const text = await read(path); docs.set(path, text ? bookMarkup(text) : null); }
    noteTexts[href] = bookNoteText(docs.get(path), frag, path);
  }
  // Images, as blobs, stored with the book.
  progress(95);
  const images = {};
  for (const path of new Set([cover, ...book.figures.map((f) => f.src)].filter(Boolean))) {
    const entry = BookModel.findEntry(entries, path);
    const type = BookModel.mimeOf(path);
    if (!entry || !type) continue;
    try { images[path] = new Blob([await BookModel.zipRead(bytes, entry, bookInflateRaw)], { type }); } catch {}
  }
  book.figures = book.figures.filter((f) => images[f.src]);
  return { ...book, noteTexts, cover: images[cover] ? cover : "", images, title: opf.title, author: opf.author, lang: opf.lang };
}

// The text of a PDF, and its page map for the Reader's "PDF pages" view (pdf-extract.js).
async function readPdf(bytes, progress) {
  const pdf = await PdfExtract.open(bytes);
  try {
    const { book, map } = await PdfExtract.read(pdf, progress);
    const meta = await pdf.getMetadata().catch(() => null);
    const info = (meta && meta.info) || {};
    return { ...book, map, title: BookModel.clean(info.Title), author: BookModel.clean(info.Author), lang: "" };
  } finally { pdf.destroy(); }
}

// Keeps a PDF's file and map with its book, for the page view. False when there's no room for it.
async function keepPdf(id, file, map) {
  const kept = await BookStore.putPdfFile(id, file);
  if (!kept.kept) return false;
  if (map) await BookStore.putPdfMap(id, map);
  chrome.runtime.sendMessage({ type: "bookPdfAdded", id }).catch(() => {}); // an open Reader turns on its page view
  return true;
}

  return { readEpub, readPdf, inflateRaw: bookInflateRaw };
})();
