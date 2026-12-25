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
