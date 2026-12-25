// Pure helpers for text recognition (OCR) of PDF books, done on this Mac by Apple's Vision framework
// through the "Sidebar Apps OCR" native helper (edge-sidebar-native/ocr-host; ocr-runner.js talks to it).
//   • needs(): does a PDF need it? No text layer at all (scanned pages), or a broken one: text that an
//     old OCR left with spaces inside words ("e nvis ioning", "you r ba by") and misread letters.
//   • pageLines(): the helper's lines for a page, in reading order, as stored (one record per page).
//   • build(): the book again from those lines: running heads and page numbers dropped, paragraphs from
//     indentation and gaps, hyphenated words joined, headings by size (BookModel.pdfBook does the
//     paragraph work, traced) and the PDF's outline for contents. Its map points at the OCR lines, which
//     the Reader's page view lays over the pages as its text layer (reader-pdf.js).
//   • remap(): a place in the old text → the same place in the new one (bookmarks, highlights, progress),
//     matched on the letters alone, so a broken text's places land on the recognised text.
// Lines: [t, x, y, w, h], x/y/w/h a share of the page (0–1) from its top-left corner.
// Shared by the panel, the worker, the Reader and tests. `var`: see listen-model.js.
var OcrModel = (() => {
  const HOST = "com.sidebarapps.ocr";
  const INSTALL = 'sh "$HOME/Desktop/AI Agents/edge-sidebar-native/scripts/install-native-host.sh"';
  const STATE_KEY = "listen_ocr_v1"; // chrome.storage.local: { [itemId]: job state } (see runner)
  const VERSION = 1;

  // ── Does this text need recognising? ──
  // Short words that are real words (any of these alone is fine). Others of one or two letters, in
  // numbers, are what a broken text layer looks like: "wou ld", "budd ies", "e nvis ioning".
  const SHORT = {
    en: "a i am an as at be by do go he hi if in is it me my no of oh ok on or so to up us we ye ah eh ha mr ms dr st vs ex ad ox pi tv uk us id re",
    fr: "a à y au aux de du en et il la le les un une ce je me te se sa ma ta ne ni on ou où si tu va vu eu lu pu dû su",
    de: "da du er es ja so um im in am an ab zu wo ob ei je",
    es: "a y o e u al da de di el en es ha he la le lo me mi ni no os se si su te ti tu un va ya yo",
    it: "a e è o i al da di ed fa ha il in la le lo ma me mi ne ni no se si su te ti tu un va",
    pt: "a e é o à ao as às da de do em eu há la lá me na no os se si só te tu um vá",
    nl: "al as af de en er ik in je me na nu of om op te ze zo",
  };
  const shortSet = (lang) => {
    const l = String(lang || "en").slice(0, 2).toLowerCase();
    return new Set(`${SHORT.en} ${SHORT[l] || Object.values(SHORT).join(" ")}`.split(" "));
  };
  const LETTERS = /^\p{L}+$/u;
  // Signals over the words of some text: { words, fragments, odd, score }.
  //   fragments: lowercase one- or two-letter pieces that aren't words ("ld", "ies"→ no; "e", "ba" yes).
  //   odd: words with letters mixed with digits or inner punctuation ("1(.", "ag.l;rtssion"), or a
  //        capital after small letters inside a word ("tOr", "nc..eds").
  function textSignals(text, lang = "en") {
    const short = shortSet(lang);
    const words = String(text || "").split(/\s+/).filter((w) => /\p{L}/u.test(w));
    let fragments = 0, odd = 0;
    for (const raw of words) {
      const w = raw.replace(/^[("'“‘\[]+|[)"'”’\].,;:!?…]+$/gu, "");
      if (!w || /[/@#]|www\.|^\$/i.test(w)) continue; // links, handles, tags, prices
      if (LETTERS.test(w) && w.length <= 2 && w === w.toLowerCase() && !short.has(w)) fragments++;
      // Brackets, braces, bars, backslashes or semicolons inside a word: "fi};htin}", "{Q", "\'7aitzki".
      else if (/\p{L}[(){}[\]|\\;^~"]|[(){}[\]|\\;^~"]\p{L}/u.test(w)) odd++;
      // A capital stuck between small letters in a short word ("tOr", "nOt"), or ending a word ("procesK").
      else if ((w.length <= 4 && /\p{Ll}\p{Lu}/u.test(w)) || /^\p{Ll}{3,}\p{Lu}$/u.test(w)) odd++;
    }
    const n = Math.max(1, words.length);
    const score = (fragments + odd) / n;
    return { words: words.length, fragments: fragments / n, odd: odd / n, score };
  }
  // Broken when, over enough words, more than about one in twenty-five looks like a piece of a word.
  // Clean books sit well under 1.5% (they have a few "e.g." and initials); a broken layer above 5%.
  const BROKEN = 0.04;
  // book: { paragraphs, scanned } (from PdfExtract.read). → "scanned" | "broken" | "" (text is fine).
  function needs(book, lang = "en") {
    if (!book) return "";
    if (book.scanned) return "scanned";
    const paras = book.paragraphs || [];
    // A spread sample: up to 60 paragraphs from across the book, skipping the very first ones (title pages).
    const pick = [];
    const from = Math.min(Math.floor(paras.length * 0.05), 20);
    const step = Math.max(1, Math.floor((paras.length - from) / 60));
    for (let i = from; i < paras.length && pick.length < 60; i += step) pick.push(paras[i]);
    const s = textSignals(pick.join(" "), lang);
    return s.words >= 150 && s.score > BROKEN ? "broken" : "";
  }

  // ── The helper's lines → stored page ──
  // Reading order: top to bottom; lines on the same height (within half a line) left to right.
  function pageLines(lines) {
    const list = (lines || []).map((l) => (Array.isArray(l) ? l : [l.t, l.x, l.y, l.w, l.h]))
      .map(([t, x, y, w, h]) => [String(t || "").replace(/\s+/g, " ").trim(), +x || 0, +y || 0, +w || 0, +h || 0])
      .filter((l) => l[0] && l[3] > 0 && l[4] > 0);
    list.sort((a, b) => (Math.abs(a[2] - b[2]) < Math.min(a[4], b[4]) * 0.5 ? a[1] - b[1] : a[2] - b[2]));
    return list.map((l) => [l[0], round(l[1]), round(l[2]), round(l[3]), round(l[4])]);
  }
  const round = (v) => Math.round(v * 1e5) / 1e5;

  // ── The book from its recognised pages ──
  const median = (values) => { const v = values.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : 0; };
  const PAGE_NUMBER = /^(page\s*)?(\d{1,4}|[ivxlcdm]{1,7})$/i;
  // The lines of a page that are part of the reading text: [k, line] (k: the line's number on the page,
  // which is also its span in the text layer). Running heads (a short line alone at the top, set apart
  // from the text by a gap), page numbers, and stray marks are left out.
  function readingLines(lines) {
    const all = (lines || []).map((l, k) => [k, l]);
    if (!all.length) return [];
    const heights = all.map(([, l]) => l[4]);
    const body = median(heights) || 0.015;
    const gaps = [];
    for (let i = 1; i < all.length; i++) { const d = all[i][1][2] - all[i - 1][1][2]; if (d > 0 && d < body * 4) gaps.push(d); }
    const spacing = median(gaps) || body * 1.4;
    const isNumber = (t) => PAGE_NUMBER.test(t.replace(/[\s.·–—-]+/g, "")) || /^[-–—]?\s*\d{1,4}\s*[-–—]?$/.test(t);
    const out = all.filter(([, l]) => /[\p{L}\p{N}]/u.test(l[0]) && !(l[0].length <= 2 && !/^\p{L}\p{L}?$/u.test(l[0]) && !/^\d+$/.test(l[0])));
    // Top: a short first line in the top band, well apart from the next one (or a number).
    const top = out[0];
    if (top && top[1][2] < 0.12) {
      const next = out[1];
      const apart = !next || next[1][2] - top[1][2] > spacing * 1.6;
      if (isNumber(top[1][0]) || (apart && top[1][0].length < 70 && top[1][4] < body * 1.6)) out.shift();
    }
    // Bottom: a page number (or a short footer) in the bottom band.
    const last = out[out.length - 1];
    if (last && last[1][2] + last[1][4] > 0.88) {
      const prev = out[out.length - 2];
      const apart = !prev || last[1][2] - prev[1][2] > spacing * 1.6;
      if (isNumber(last[1][0]) || (apart && last[1][0].length < 40)) out.pop();
    }
    // A number alone at the top after the head ("12" over the text) goes too.
    if (out[0] && out[0][1][2] < 0.12 && isNumber(out[0][1][0])) out.shift();
    return out;
  }

  // pages: [{ lines }] per page (index = page number; a missing page has no lines); sizes: [[w, h]] page
  // units (the PDF map's); outline: the map's [{ title, page, top, level }].
  // → { paragraphs, levels, toc, chars, spans } like BookModel.pdfBook (traced against the OCR lines).
  function build(pages, sizes, outline = []) {
    const BM = typeof BookModel !== "undefined" ? BookModel : require("./book-model.js");
    const list = [];
    const count = Math.max((pages || []).length, (sizes || []).length);
    for (let n = 0; n < count; n++) {
      const [w, h] = (sizes && sizes[n]) || [612, 792];
      const lines = (pages[n] && pages[n].lines) || [];
      // pdf.js-like runs in page units (y up from the bottom, at the baseline-ish bottom of the box).
      const items = readingLines(lines).map(([k, l]) => ({ str: l[0], x: l[1] * w, y: (1 - l[2] - l[4]) * h, w: l[3] * w, h: l[4] * h * 0.78, k }));
      list.push({ lines: BM.pdfLines(items, n), width: w, height: h });
    }
    return BM.pdfBook(list, outline);
  }

  // ── Places in the old text → the new text ──
  // Both texts squeezed to their letters and digits, lowercased, with where each came from; a place is
  // found again by the letters around it (the first ones after it, else the ones before), searched near
  // where it should be, then anywhere; failing that, at the same share of the book.
  function squeeze(paragraphs) {
    const chars = [], at = [];
    (paragraphs || []).forEach((p, i) => {
      const text = String(p || "");
      for (let c = 0; c < text.length; c++) {
        const ch = text[c];
        if (/[\p{L}\p{N}]/u.test(ch)) { chars.push(ch.toLowerCase()); at.push([i, c]); }
      }
    });
    return { text: chars.join(""), at };
  }
  function mapper(oldParas, newParas) {
    const a = squeeze(oldParas), b = squeeze(newParas);
    const firstOld = []; // paragraph → first squeezed position at or after it
    let k = 0;
    for (let i = 0; i <= (oldParas || []).length; i++) { while (k < a.at.length && a.at[k][0] < i) k++; firstOld[i] = k; }
    const near = (needle, guess) => {
      if (!needle) return -1;
      const span = Math.max(4000, Math.floor(b.text.length * 0.08));
      const lo = Math.max(0, guess - span);
      let best = -1;
      for (let s = b.text.indexOf(needle, lo); s >= 0 && s <= guess + span; s = b.text.indexOf(needle, s + 1)) {
        if (best < 0 || Math.abs(s - guess) < Math.abs(best - guess)) best = s;
        if (s > guess) break;
      }
      return best >= 0 ? best : b.text.indexOf(needle);
    };
    // Squeezed position in the old text → in the new one (or -1).
    function pos(p) {
      const guess = Math.round((p / Math.max(1, a.text.length)) * b.text.length);
      for (const len of [24, 14, 8]) {
        const after = a.text.slice(p, p + len);
        if (after.length >= Math.min(len, 6)) { const s = near(after, guess); if (s >= 0) return s; }
        const before = a.text.slice(Math.max(0, p - len), p);
        if (before.length >= Math.min(len, 6)) { const s = near(before, guess - before.length); if (s >= 0) return s + before.length; }
      }
      return -1;
    }
    const place = (s, share) => {
      if (s >= 0 && s < b.at.length) return { index: b.at[s][0], charIndex: b.at[s][1], found: true };
      if (s >= b.at.length && b.at.length) { const [i, c] = b.at[b.at.length - 1]; return { index: i, charIndex: c + 1, found: true }; }
      const i = Math.min(Math.max(0, (newParas || []).length - 1), Math.floor(share * (newParas || []).length));
      return { index: i, charIndex: 0, found: false };
    };
    // A place { index, charIndex } in the old paragraphs → { index, charIndex, found } in the new ones.
    function at(index, charIndex = 0) {
      const text = String((oldParas || [])[index] || "");
      let p = firstOld[Math.max(0, Math.min(index, firstOld.length - 1))] || 0;
      for (let c = 0; c < Math.min(charIndex, text.length); c++) if (/[\p{L}\p{N}]/u.test(text[c])) p++;
      const share = (oldParas || []).length ? index / oldParas.length : 0;
      return place(pos(p), share);
    }
    // A range (a highlight) → { index, start, endIndex, end } or null when its letters can't be found.
    function range(h) {
      const from = at(h.index, h.start);
      const endIdx = Number.isFinite(h.endIndex) ? h.endIndex : h.index;
      // The end: the place just after its last letter.
      const text = String((oldParas || [])[endIdx] || "");
      let e = h.end;
      while (e > 0 && !/[\p{L}\p{N}]/u.test(text[e - 1])) e--;
      const to = e > 0 ? at(endIdx, e - 1) : at(endIdx, 0);
      if (!from.found || !to.found) return null;
      const toEnd = { index: to.index, end: to.charIndex + 1 };
      if (toEnd.index < from.index || (toEnd.index === from.index && toEnd.end <= from.charIndex)) return null;
      return { index: from.index, start: from.charIndex, endIndex: toEnd.index, end: toEnd.end };
    }
    return { at, range };
  }

  // The worker's job state, as the panel and the Reader show it.
  // state: { status: "queued"|"running"|"building"|"done"|"failed"|"cancelled"|"nohost", done, total, kind, error }
  function label(state) {
    if (!state) return "";
    const { status, done = 0, total = 0 } = state;
    if (status === "queued") return "Text recognition waiting…";
    if (status === "running") return total ? `Recognising text · page ${Math.min(done + 1, total)} of ${total}` : "Recognising text…";
    if (status === "building") return "Recognising text · putting the book together…";
    if (status === "failed") return `Text recognition stopped: ${state.error || "something went wrong"}`;
    if (status === "nohost") return `Text recognition (OCR) needs its helper on this Mac. Install it once in Terminal: ${INSTALL}`;
    if (status === "cancelled") return "Text recognition cancelled";
    if (status === "done") return "Text recognised";
    return "";
  }
  const active = (state) => !!state && ["queued", "running", "building"].includes(state.status);

  return { HOST, INSTALL, STATE_KEY, VERSION, BROKEN, textSignals, needs, pageLines, readingLines, build, squeeze, mapper, label, active };
})();
if (typeof module !== "undefined") module.exports = OcrModel;
