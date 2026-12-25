// Time left at your own pace, the chapter line, and the pacer's sums, for the Reader (reader-pace.js).
// Pure; tested in reader-pace-model.test.js.
// - Your reading pace comes from reading_stats_v1 (reader-reading.js): the characters of the paragraphs
//   you moved through, over the active time you spent on them. This book's pace once there are three
//   minutes of it, else every book's, else the usual 1,300 characters a minute (ListenModel).
// - Listen counts time as characters ÷ (15 a second × rate), so a reading pace is handed to it as a rate.
// `var`: see listen-model.js.
var ReaderPaceModel = (() => {
  const LISTEN_CPM = 900;        // ListenModel.CHARS_PER_SECOND × 60: Listen's speed at 1×
  const DEFAULT_CPM = 1300;      // ListenModel.READ_CHARS_PER_MINUTE
  const MIN_MS = 180000;         // three minutes of reading before a pace counts
  const CPM_MIN = 300, CPM_MAX = 4000; // anything outside is skimming or a page left open
  const WPM = { min: 100, max: 800, step: 25, def: 250 };

  // The characters of paragraphs a..b (skipped ones weigh 0).
  function rangeChars(weights, a, b) {
    let n = 0;
    for (let i = Math.max(0, a); i <= b && i < weights.length; i++) n += weights[i] ? weights[i] + 1 : 0;
    return n;
  }
  // { ms, chars } read in one item over every day kept.
  function readIn(stats, id, weights) {
    let ms = 0, chars = 0;
    for (const day of Object.values((stats && stats.days) || {})) {
      const it = day && day.items && day.items[id];
      if (!it || !(it.ms > 0)) continue;
      ms += it.ms;
      for (const [a, b] of it.p || []) chars += rangeChars(weights, a, b);
    }
    return { ms, chars };
  }
  const usable = (r) => r.ms >= MIN_MS && r.chars > 0;
  const clamp = (cpm) => Math.max(CPM_MIN, Math.min(CPM_MAX, cpm));
  // Characters a minute: this item first, then all items (weightsById: { id: weights }), else null.
  function readingPace(stats, weightsById, itemId) {
    const own = weightsById[itemId] ? readIn(stats, itemId, weightsById[itemId]) : { ms: 0, chars: 0 };
    if (usable(own)) return clamp((own.chars / own.ms) * 60000);
    let ms = 0, chars = 0;
    for (const [id, w] of Object.entries(weightsById || {})) { const r = readIn(stats, id, w); if (r.chars > 0) { ms += r.ms; chars += r.chars; } }
    return usable({ ms, chars }) ? clamp((chars / ms) * 60000) : null;
  }
  const rateFor = (cpm) => (cpm > 0 ? cpm / LISTEN_CPM : DEFAULT_CPM / LISTEN_CPM);

  // Characters a word (with its space), from a sample of the text; about 6 in English.
  function charsPerWord(paragraphs, sample = 200) {
    let chars = 0, words = 0;
    for (const p of (paragraphs || []).slice(0, sample)) { const t = String(p || ""); chars += t.length + 1; words += (t.match(/[^\s ]+/g) || []).length; }
    return words >= 50 ? chars / words : 6;
  }
  const wordsPerMinute = (cpm, cpw = 6) => Math.round(cpm / (cpw || 6));

  // The chapter you're in, [start, end) paragraphs, as ListenModel.chapterEnd counts it (the whole text without contents).
  function chapterSpan(toc, index, total) {
    const list = (toc || []).filter((t) => t && Number.isFinite(t.index)).sort((a, b) => a.index - b.index);
    if (list.length < 2) return [0, total];
    const here = list.filter((t) => t.index <= index).pop();
    const level = here ? here.level || 1 : Math.min(...list.map((t) => t.level || 1));
    const next = list.find((t) => (t.level || 1) <= level && t.index > index);
    return [here ? here.index : 0, next ? Math.min(next.index, total) : total];
  }
  // How far through the chapter a place is, 0..1.
  function chapterFraction(weights, toc, index, charIndex) {
    const [a, b] = chapterSpan(toc, index, weights.length);
    const off = (i, c = 0) => { let n = 0; for (let k = 0; k < i && k < weights.length; k++) n += weights[k] ? weights[k] + 1 : 0; return n + (weights[i] ? Math.max(0, c) : 0); };
    const start = off(a), end = off(b), at = off(index, charIndex);
    return end > start ? Math.max(0, Math.min(1, (at - start) / (end - start))) : 0;
  }

  // ── The pacer ──
  const stepWpm = (wpm, dir) => Math.max(WPM.min, Math.min(WPM.max, Math.round((Number(wpm) || WPM.def) / WPM.step) * WPM.step + dir * WPM.step));
  const validWpm = (v) => { const n = Number(v); return n >= WPM.min && n <= WPM.max ? Math.round(n) : WPM.def; };
  // Time on a zone of `words` words.
  const zoneMs = (words, wpm) => Math.max(120, (Math.max(1, words) * 60000) / validWpm(wpm));
  const before = (a, b) => a.index < b.index || (a.index === b.index && a.start < b.charIndex);
  // zones: [{ index, start, end }] in reading order. The zone starting at a place (-1: none).
  const indexAt = (zones, at) => (at ? zones.findIndex((z) => z.index === at.index && z.start === at.charIndex) : -1);
  // The first zone that starts at or after a place (-1: none).
  const firstFrom = (zones, at) => zones.findIndex((z) => !before(z, at));
  // The first zone starting after a zone ends.
  const firstAfter = (zones, z) => zones.findIndex((x) => x.index > z.index || (x.index === z.index && x.start >= z.end));

  return { LISTEN_CPM, DEFAULT_CPM, MIN_MS, WPM, rangeChars, readIn, readingPace, rateFor, charsPerWord, wordsPerMinute, chapterSpan, chapterFraction, stepWpm, validWpm, zoneMs, indexAt, firstFrom, firstAfter };
})();
if (typeof module !== "undefined") module.exports = ReaderPaceModel;
