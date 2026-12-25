// Listen: open an ebook (EPUB), a PDF or a text file. The text is pulled out here (EPUB with
// DOMParser and a small zip reader, PDF with the vendored pdf.js through pdf-extract.js), stored in
// IndexedDB (book-store.js), added to the Listen queue by the worker, and opened in the Reader page.
// A PDF also keeps its file and page map, for the Reader's "PDF pages" view.
// Loaded as a classic script after panel/listen.js; files share one global scope.

const listenFileInput = $("#listen-file");
const listenFileButton = $("#listen-open-file");
const listenFileStatus = $("#listen-file-status");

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

function setListenFileStatus(text, warn = false) {
  listenFileStatus.textContent = text;
  listenFileStatus.hidden = !text;
  listenFileStatus.classList.toggle("listen-warning", warn);
}

// The Open button, or the shelf's last tile when the shelf shows.
// While several files are added (listenFileBatch), the buttons stay off until the last one.
let listenFileBatch = false;
function setListenFileBusy(busy) {
  if (!busy && listenFileBatch) return;
  listenFileButton.disabled = busy;
  for (const button of document.querySelectorAll(".listen-book-add button")) button.disabled = busy;
}

// open: false when several files are added at once (the shelf gets them; nothing opens).
// Returns { ok, title, existed, restored } or { error }.
async function openListenFile(file, { open = true, label = "" } = {}) {
  const kind = /\.epub$/i.test(file.name) ? "epub" : /\.pdf$/i.test(file.name) ? "pdf" : /\.(txt|text|md|markdown)$/i.test(file.name) ? "txt" : "";
  if (!kind) { if (open) setListenFileStatus("Choose an .epub, .pdf, .txt or .md file.", true); return { error: "not an .epub, .pdf, .txt or .md file" }; }
  const fileKey = `${file.name}|${file.size}|${file.lastModified}`;
  // Opened before: go back to it, with its place and bookmarks. A book in Recently removed comes
  // back from there (exactly as it was) instead of being added twice.
  let queue = [], removed = [];
  try {
    const data = await chrome.storage.local.get([ListenModel.QUEUE_KEY, ListenModel.REMOVED_KEY]);
    queue = data[ListenModel.QUEUE_KEY] || [];
    removed = data[ListenModel.REMOVED_KEY] || [];
  } catch {}
  const known = queue.find((item) => item.source === "file" && item.fileKey === fileKey);
  const knownBook = known && await BookStore.get(known.id).catch(() => null);
  if (knownBook) {
    // A book first opened before covers and pictures were kept gets them now; its place stays.
    if (kind === "epub" && !known.cover) {
      setListenFileBusy(true);
      try {
        const book = await readEpub(new Uint8Array(await file.arrayBuffer()), (pct) => setListenFileStatus(`Adding the cover and pictures… ${pct}%`));
        if (book.images && Object.keys(book.images).length) await BookStore.putImages(known.id, book.images);
        // Pictures and notes are tied to paragraph numbers, so they're only added when the text is the same.
        const same = book.paragraphs.length === knownBook.paragraphs.length;
        await BookStore.put({ ...knownBook, cover: book.cover || knownBook.cover || "",
          ...(same ? { figures: book.figures || [], links: book.links || [], notes: book.notes || [], anchors: book.anchors || {}, noteTexts: book.noteTexts || {} } : {}) });
        if (book.cover) await chrome.runtime.sendMessage({ type: "listenAddBook", book: { id: known.id, fileKey, cover: book.cover, title: known.title, lengths: known.lengths } });
      } catch (error) { console.warn("Sidebar: couldn't add the cover", error); }
      finally { setListenFileBusy(false); }
    }
    // A PDF opened before its file was kept: the same file again turns on the Reader's page view.
    // Its text stays as it is; the page map is fitted onto it (PdfViewModel.remap).
    let noRoom = false;
    if (kind === "pdf" && !(await BookStore.hasPdfFile(known.id).catch(() => true))) {
      setListenFileBusy(true);
      try {
        const made = await readPdf(new Uint8Array(await file.arrayBuffer()), (pct) => setListenFileStatus(`Adding page view… ${pct}%`));
        const spans = PdfViewModel.remap(knownBook.paragraphs || [], { paragraphs: made.paragraphs, spans: made.map.spans });
        noRoom = !(await keepPdf(known.id, file, { ...made.map, spans }));
        if (!noRoom) toast("Page view is on for this PDF");
      } catch (error) { console.warn("Sidebar: couldn't add the page view", error); }
      finally { setListenFileBusy(false); }
    }
    // An EPUB or text file opened before files were kept: keep it now (iPad sync names a book by its file).
    if (kind !== "pdf" && !(await BookStore.original(known.id).catch(() => true))) await BookStore.putOriginal(known.id, file).catch(() => {});
    if (open || noRoom) setListenFileStatus(noRoom ? "There's no room to keep this PDF, so only its text can be shown." : "", noRoom);
    if (open) listenSend({ type: "listenQueue", op: "open", id: known.id });
    return { ok: true, existed: true, title: known.title };
  }
  const binned = ListenModel.binEntryFor(removed, fileKey);
  if (binned && await BookStore.get(binned.id).catch(() => null)) {
    if (open) { setListenFileStatus(""); toast(`Restored: ${binned.item.title}`); }
    listenSend({ type: "listenQueue", op: "restore", id: binned.id, open });
    return { ok: true, restored: true, title: binned.item.title };
  }
  setListenFileBusy(true);
  const progress = (pct) => setListenFileStatus(`${label}${open ? "Opening" : "Adding"} ${file.name}… ${pct}%`);
  progress(0);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const book = kind === "epub" ? await readEpub(bytes, progress) : kind === "pdf" ? await readPdf(bytes, progress) : /\.(md|markdown)$/i.test(file.name) ? BookModel.markdownBook(new TextDecoder().decode(bytes)) : BookModel.textBook(new TextDecoder().decode(bytes));
    if (!book.paragraphs.length && !book.scanned) throw new Error(kind === "pdf" ? "This PDF has no text to read." : "No readable text was found in this file.");
    const id = `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const { toc, skips } = BookModel.markBackMatter(book.toc || [], book.paragraphs.length);
    const record = {
      id, kind, fileKey, title: book.title || BookModel.titleFromFile(file.name), author: book.author || "",
      lang: ListenModel.detectLang(book.paragraphs.slice(0, 40).join(" "), book.lang), paragraphs: book.paragraphs, levels: book.levels || [], toc, skips,
      figures: book.figures || [], links: book.links || [], notes: book.notes || [], anchors: book.anchors || {}, noteTexts: book.noteTexts || {}, cover: book.cover || "",
      ...(book.scanned ? { scanned: true } : {}),
    };
    await BookStore.put(record);
    // A PDF keeps its file and page map (the Reader's "PDF pages" view). A scanned one has nothing
    // else to show, so it can't be added without them.
    if (kind === "pdf" && !(await keepPdf(id, file, book.map)) && book.scanned) {
      await BookStore.remove(id).catch(() => {});
      throw new Error("This PDF has no text to read. It looks like scanned pages (images of text), and there's no room to keep its pages.");
    }
    if (book.images && Object.keys(book.images).length) await BookStore.putImages(id, book.images);
    if (kind !== "pdf") await BookStore.putOriginal(id, file); // the file itself, for iPad sync (a PDF's is kept above)
    const { paragraphs, levels, figures, links, notes, anchors, noteTexts, ...meta } = record;
    const reply = await chrome.runtime.sendMessage({ type: "listenAddBook", book: { ...meta, lengths: paragraphs.map((p) => p.length) } });
    if (!reply || !reply.item) throw new Error((reply && reply.error) || "Couldn't add the book. Reload Sidebar Apps at edge://extensions and try again.");
    if (reply.item.id !== id) await BookStore.remove(id).catch(() => {});
    // A scanned PDF opens as pages only: say why it can't be listened to.
    if (open) {
      setListenFileStatus(book.scanned ? "This PDF has no text to read (scanned pages), so it opens as pages only. Listening and highlights need text." : "");
      toast(`Added: ${reply.item.title}`);
      listenSend({ type: "listenQueue", op: "open", id: reply.item.id });
    }
    // Scanned pages or a broken text layer: its text is recognised in the background (panel/ocr.js).
    if (kind === "pdf" && reply.item.id === id) ocrAfterAdd(id, book, record.lang).then((line) => line && !listenFileBatch && setListenFileStatus(`${listenFileStatus.hidden ? "" : listenFileStatus.textContent + " "}${line}`)).catch(() => {});
    return { ok: true, title: reply.item.title };
  } catch (error) {
    const message = error && error.message ? error.message : "Couldn't open this file.";
    if (open) setListenFileStatus(message, true);
    return { error: message };
  } finally {
    setListenFileBusy(false);
    listenFileInput.value = "";
  }
}

listenFileButton.addEventListener("click", () => listenFileInput.click());
// The picker is cleared straight away, so choosing the same file again (to reopen it) always counts.
// One file opens in the Reader; several are added to My books one after another, and nothing opens.
listenFileInput.addEventListener("change", () => {
  const files = [...(listenFileInput.files || [])];
  listenFileInput.value = "";
  if (files.length === 1) openListenFile(files[0]);
  else if (files.length > 1) addListenFiles(files);
});

async function addListenFiles(files) {
  if (listenFileBatch) return;
  listenFileBatch = true;
  setListenFileBusy(true);
  const added = [], had = [], failed = [];
  try {
    for (const [i, file] of files.entries()) {
      setListenFileStatus(`Adding ${i + 1} of ${files.length}: ${file.name}…`);
      const result = await openListenFile(file, { open: false, label: `${i + 1} of ${files.length} · ` }).catch((error) => ({ error: String(error && error.message || error) }));
      if (result && result.ok) (result.existed ? had : added).push(result.title);
      else failed.push(`${file.name} (${(result && result.error) || "couldn't open"})`);
    }
  } finally {
    listenFileBatch = false;
    setListenFileBusy(false);
  }
  const parts = [];
  if (added.length) parts.push(`Added ${added.length} ${added.length === 1 ? "book" : "books"}`);
  if (had.length) parts.push(`${had.length} already on your shelf`);
  if (failed.length) parts.push(`Couldn't add ${failed.length}: ${failed.join(", ")}`);
  setListenFileStatus(failed.length ? parts.join(" · ") : "", failed.length > 0);
  if (!failed.length) toast(parts.join(" · ") || "Nothing added");
}
