// Copied from edge-sidebar/pdf-view-model.js by scripts/sync-shared.mjs. Don't edit here.
// Pure helpers for the Reader's "PDF pages" view: where a place in the book's paragraphs is on the PDF's
// pages and back, the pieces of the text layer a sentence or a highlight covers, fitting a map made again
// from the PDF onto the stored paragraphs, and the page layout (fit, zoom, one page or a two-page
// spread) with the rows near the screen, the only ones drawn. Shared by the Reader and tests.
// The map (BookStore.pdfMap) is made with the paragraphs (BookModel.pdfBook, traced):
// { v, pages, sizes: [[w, h]] (page units), spans: [one flat list per paragraph: at, page, item, char,
//   length, …], outline: [{ title, page, top, level }] }. Pages are numbered from 0; an item is a run of
// the page's text content (pdf.js getTextContent), which is also the text layer's nth span.
// `var`: see listen-model.js.
var PdfViewModel = (() => {
  const W = 5; // numbers per span
  const VERSION = 1;

  // The span of a paragraph holding character c: its offset in the list, or -1 when c is in no span
  // (a space put between runs, or past the end).
  function spanAt(spans, c) {
    let lo = 0, hi = spans.length / W - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, at = spans[mid * W];
      if (c < at) hi = mid - 1;
      else if (c >= at + spans[mid * W + 4]) lo = mid + 1;
      else return mid * W;
    }
    return -1;
  }
  // The first span starting after character c, or -1.
  function spanAfter(spans, c) {
    for (let j = 0; j < spans.length; j += W) if (spans[j] > c) return j;
    return -1;
  }

  // A place in the paragraphs → { page, item, ch, exact } on the PDF, or null when nothing near it is
  // traced. A place between runs goes to the next run; a paragraph with no runs to the nearest one.
  function toPdf(map, index, charIndex = 0) {
    const all = (map && map.spans) || [];
    const at = (spans, j, ch, exact) => ({ page: spans[j + 1], item: spans[j + 2], ch, exact });
    const own = all[index];
    if (own && own.length) {
      const j = spanAt(own, charIndex);
      if (j >= 0) return at(own, j, own[j + 3] + (charIndex - own[j]), true);
      const next = spanAfter(own, charIndex);
      if (next >= 0) return at(own, next, own[next + 3], false);
      const last = own.length - W;
      return at(own, last, own[last + 3] + Math.max(0, own[last + 4] - 1), false);
    }
    for (let d = 1; d < 400; d++) {
      const after = all[index + d], before = all[index - d];
      if (after && after.length) return at(after, 0, after[3], false);
      if (before && before.length) { const last = before.length - W; return at(before, last, before[last + 3] + before[last + 4] - 1, false); }
      if (index + d >= all.length && index - d < 0) break;
    }
    return null;
  }

  // For the way back: each page's runs in item order, { [page]: [[item, ch, length, index, at], …] }.
  function pageIndex(map) {
    const out = {};
    ((map && map.spans) || []).forEach((spans, index) => {
      for (let j = 0; spans && j < spans.length; j += W) (out[spans[j + 1]] ||= []).push([spans[j + 2], spans[j + 3], spans[j + 4], index, spans[j]]);
    });
    for (const list of Object.values(out)) list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return out;
  }
  const before = (e, item, ch) => e[0] < item || (e[0] === item && e[1] + e[2] <= ch);
  // A point on the PDF's text (page, item, character) → { index, charIndex, exact } in the paragraphs.
  // Text that isn't part of them (a running header, a page number) snaps to the next traced text when
  // dir ≥ 0 (or the previous one, dir < 0; for the end of a selection), looking at nearby pages too.
  function fromPdf(idx, page, item, ch = 0, dir = 0) {
    const list = (idx && idx[page]) || [];
    for (const e of list) if (e[0] === item && ch >= e[1] && ch < e[1] + e[2]) return { index: e[3], charIndex: e[4] + (ch - e[1]), exact: true };
    const start = (e) => ({ index: e[3], charIndex: e[4], exact: false });
    const end = (e) => ({ index: e[3], charIndex: e[4] + e[2], exact: false });
    const nextOn = (l) => l.find((e) => !before(e, item, ch));
    const prevOn = (l) => { let found = null; for (const e of l) if (before(e, item, ch)) found = e; return found; };
    const pages = Object.keys(idx || {}).map(Number).sort((a, b) => a - b);
    const forward = () => {
      const here = nextOn(list);
      if (here) return start(here);
      const p = pages.find((n) => n > page);
      return p === undefined ? null : start(idx[p][0]);
    };
    const backward = () => {
      const here = prevOn(list);
      if (here) return end(here);
      const p = pages.filter((n) => n < page).pop();
      return p === undefined ? null : end(idx[p][idx[p].length - 1]);
    };
    return dir < 0 ? backward() || forward() : forward() || backward();
  }

  // The text-layer pieces a range of the paragraphs covers: [{ page, item, from, to }] (characters of
  // the item), for Listen's sentence and word, and for highlights.
  function pieces(map, index, start, endIndex, end) {
    const out = [];
    const all = (map && map.spans) || [];
    const last = Number.isFinite(endIndex) ? endIndex : index;
    for (let i = Math.max(0, index); i <= last && i < all.length; i++) {
      const spans = all[i] || [];
      const s0 = i === index ? start : 0, s1 = i === last ? end : Infinity;
      for (let j = 0; j < spans.length; j += W) {
        const a = Math.max(spans[j], s0), b = Math.min(spans[j] + spans[j + 4], s1);
        if (b <= a) continue;
        const piece = { page: spans[j + 1], item: spans[j + 2], from: spans[j + 3] + (a - spans[j]), to: spans[j + 3] + (b - spans[j]) };
        const prev = out[out.length - 1];
        if (prev && prev.page === piece.page && prev.item === piece.item && prev.to === piece.from) prev.to = piece.to;
        else out.push(piece);
      }
    }
    return out;
  }

  // A map made again from the PDF (for a book read before maps were kept) fitted onto the stored
  // paragraphs: equal paragraphs are paired in order (a few may be missing on either side); a stored
  // paragraph with no partner gets no spans. Returns the spans, one list per stored paragraph.
  function remap(stored, made) {
    const out = [];
    let j = 0;
    for (const text of stored || []) {
      let found = -1;
      for (let k = j; k < Math.min((made.paragraphs || []).length, j + 60); k++) if (made.paragraphs[k] === text) { found = k; break; }
      if (found >= 0) { out.push(made.spans[found] || []); j = found + 1; } else out.push([]);
    }
    return out;
  }
  // How many stored paragraphs found their partner (0–1): a different PDF scores low.
  const coverage = (spans) => (spans.length ? spans.filter((s) => s && s.length).length / spans.length : 0);

  // ── Layout ──
  // Pages stacked in rows of `cols` (2: a two-page spread), scaled alike: "width" fits a row to the
  // width, "page" fits it whole on screen; zoom multiplies that. Rows are centred; a row wider than the
  // window (zoomed in) scrolls sideways. Returns boxes per page and rows with their tops.
  function layout({ sizes, cols = 1, width, height, zoom = 1, fit = "width", gap = 16, pad = 16 }) {
    const list = sizes && sizes.length ? sizes : [[612, 792]];
    const mid = (k) => list.map((s) => s[k]).sort((a, b) => a - b)[Math.floor(list.length / 2)] || 1;
    const bw = mid(0), bh = mid(1);
    const innerW = Math.max(80, width - 2 * pad), innerH = Math.max(80, height - 2 * pad);
    const c = Math.max(1, cols);
    const byWidth = (innerW - gap * (c - 1)) / (c * bw);
    const fitScale = fit === "page" ? Math.min(byWidth, innerH / bh) : byWidth;
    const scale = fitScale * zoom;
    const boxes = [], rows = [];
    let top = pad, widest = 0;
    for (let first = 0; first < list.length; first += c) {
      const pages = [];
      for (let n = first; n < Math.min(list.length, first + c); n++) pages.push(n);
      const ws = pages.map((n) => list[n][0] * scale), hs = pages.map((n) => list[n][1] * scale);
      const rowW = ws.reduce((a, b) => a + b, 0) + gap * (pages.length - 1);
      const rowH = Math.max(...hs);
      let left = Math.max(pad, (width - rowW) / 2);
      pages.forEach((n, k) => { boxes[n] = { left, top: top + (rowH - hs[k]) / 2, width: ws[k], height: hs[k] }; left += ws[k] + gap; });
      rows.push({ top, height: rowH, pages });
      widest = Math.max(widest, rowW);
      top += rowH + gap;
    }
    return { scale, fitScale, cols: c, boxes, rows, width: Math.max(width, widest + 2 * pad), height: top - gap + pad };
  }
  // Rows overlapping (top - margin, top + height + margin): [first, last] (row numbers). A row that
  // only touches the screen (within a pixel: scroll positions are whole pixels) isn't on it.
  function visibleRows(rows, top, height, margin = 0) {
    if (!rows.length) return [0, -1];
    const lo = top - margin, hi = top + height + margin;
    let a = 0, b = rows.length - 1;
    while (a < b) { const m = (a + b) >> 1; if (rows[m].top + rows[m].height <= lo + 1) a = m + 1; else b = m; }
    let last = a;
    while (last + 1 < rows.length && rows[last + 1].top < hi - 1) last++;
    return [a, last];
  }
  // The row at a height in the document (the one starting after it when in a gap).
  function rowAt(rows, y) {
    for (let r = 0; r < rows.length; r++) if (y < rows[r].top + rows[r].height) return r;
    return Math.max(0, rows.length - 1);
  }

  // ── Zoom ──
  const ZOOM_MIN = 0.5, ZOOM_MAX = 4;
  const clampZoom = (z) => Math.round(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number(z) || 1)) * 1000) / 1000;
  // A + or − step: 1.25× (landing on 1, fit, when it passes it).
  function zoomStep(z, dir) {
    const next = dir > 0 ? z * 1.25 : z / 1.25;
    if ((z < 1 && next > 1) || (z > 1 && next < 1)) return 1;
    return clampZoom(next);
  }
  // Keep the point under (viewX, viewY) where it is while a page's box changes size.
  function zoomScroll(oldBox, newBox, viewX, viewY, scrollLeft, scrollTop) {
    const fx = (scrollLeft + viewX - oldBox.left) / oldBox.width, fy = (scrollTop + viewY - oldBox.top) / oldBox.height;
    return { left: Math.max(0, newBox.left + fx * newBox.width - viewX), top: Math.max(0, newBox.top + fy * newBox.height - viewY) };
  }
  // A canvas for a page drawn at cssW × cssH: device pixels, capped so one page never takes more than
  // maxPixels (memory: 4 bytes a pixel).
  function canvasSize(cssW, cssH, dpr = 1, maxPixels = 8e6) {
    const ratio = Math.max(0.1, Math.min(dpr, Math.sqrt(maxPixels / Math.max(1, cssW * cssH))));
    return { width: Math.max(1, Math.floor(cssW * ratio)), height: Math.max(1, Math.floor(cssH * ratio)), ratio };
  }

  // The outline entry a page is in: the last one starting at or before it.
  function outlineAt(outline, page) {
    let found = null;
    for (const e of outline || []) if (e.page <= page && (!found || e.page >= found.page)) found = e;
    return found;
  }
  // Where an outline destination's top (page units, from the bottom) is, as a share of the page from the top.
  const topShare = (top, height) => (Number.isFinite(top) && height > 0 ? Math.max(0, Math.min(1, (height - top) / height)) : 0);

  return { W, VERSION, spanAt, toPdf, pageIndex, fromPdf, pieces, remap, coverage, layout, visibleRows, rowAt, ZOOM_MIN, ZOOM_MAX, clampZoom, zoomStep, zoomScroll, canvasSize, outlineAt, topShare };
})();
if (typeof module !== "undefined") module.exports = PdfViewModel;
