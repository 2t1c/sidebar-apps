// Pure helpers for "Download for offline": a book's chapters fetched ahead with the cloud voice, so
// Listen can play them with no internet. Which pieces to fetch (the same ones playback asks for),
// what it costs and weighs, what the shelf says, which audio a removal may delete. Used by the worker
// (offline-audio.js), the panel (panel/offline-audio.js) and tests. `var`, like CloudVoiceModel.
var OfflineAudioModel = (() => {
  const KEY = "listen_offline_v1";       // storage.local: { books: { id: record }, job }
  const CACHE = "listen-offline-v1";     // Cache Storage: downloaded pieces (same keys as listen-cloud-v1), never trimmed
  const BYTES_PER_SECOND = 20000;        // pieces are kept as received (~160 kb/s)
  const CONCURRENCY = 3;
  const NOT_DOWNLOADED = "Not downloaded — reading with the Mac voice";
  const CV = () => (typeof CloudVoiceModel !== "undefined" ? CloudVoiceModel : require("./cloud-voice-model.js"));
  const AE = () => (typeof AudioExportModel !== "undefined" ? AudioExportModel : require("./audio-export-model.js"));
  const LM = () => (typeof ListenModel !== "undefined" ? ListenModel : require("./listen-model.js"));

  // A book's list of piece URLs lives beside its audio, in the same cache.
  const manifestUrl = (id) => `https://listen-offline.invalid/v1/book/${encodeURIComponent(String(id))}.json`;

  // { books: { id: { voice, model, spoken, ranges: [[start, end]], bytes, pieces, at } }, job: null | { … } }
  function normalize(state) {
    const s = state && typeof state === "object" ? state : {};
    const books = {};
    for (const [id, r] of Object.entries(s.books && typeof s.books === "object" ? s.books : {})) {
      if (r && typeof r.voice === "string") books[id] = { ...r, ranges: mergeRanges(r.ranges) };
    }
    return { books, job: s.job && typeof s.job === "object" && s.job.id ? s.job : null };
  }

  // [[0, 5], [3, 9], [12, 14]] → [[0, 9], [12, 14]]: sorted, touching ranges joined.
  function mergeRanges(list) {
    const ranges = (Array.isArray(list) ? list : []).filter((r) => Array.isArray(r) && Number.isInteger(r[0]) && Number.isInteger(r[1]) && r[1] > r[0])
      .map((r) => [r[0], r[1]]).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const r of ranges) {
      const last = out[out.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push(r);
    }
    return out;
  }
  const inRanges = (ranges, i) => ranges.some(([a, b]) => i >= a && i < b);

  // Every piece playback will ask for in these paragraph ranges: each readable paragraph's sentence
  // groups from its start (CloudVoiceModel.piecesFrom(text, 0, false)). Playback finds the group
  // holding any spot (a resume mid-paragraph, a seek, a skip), so nothing else is needed.
  function pieces(paragraphs, ranges, skips = []) {
    const out = [];
    const list = paragraphs || [];
    for (const [a, b] of mergeRanges(ranges)) {
      for (let i = Math.max(0, a); i < Math.min(b, list.length); i++) {
        if (LM().skipAt(skips, i)) continue;
        for (const p of CV().piecesFrom(list[i], 0, false)) out.push({ index: i, start: p.start, end: p.end, text: p.text });
      }
    }
    return out;
  }
  // Characters to fetch in these ranges, from paragraph lengths (a book's queue item keeps them).
  function rangeChars(lengths, ranges, skips = [], except = []) {
    const done = mergeRanges(except);
    let n = 0;
    for (const [a, b] of mergeRanges(ranges)) {
      for (let i = a; i < Math.min(b, (lengths || []).length); i++) if (!LM().skipAt(skips, i) && !inRanges(done, i)) n += lengths[i] || 0;
    }
    return n;
  }

  // The chapters a book offers (the Save-as-audio ranges), or the whole book as one.
  function chapters(item) {
    const lengths = Array.isArray(item && item.lengths) ? item.lengths : [];
    const list = AE().chapterRanges(item && item.toc, lengths.length, item && item.skips, lengths);
    return list.length ? list : (lengths.length ? [{ title: "Whole book", start: 0, end: lengths.length, number: 1 }] : []);
  }
  // From the chapter holding the place to the end.
  function fromHere(list, index = 0) {
    const at = list.findIndex((c) => index >= c.start && index < c.end);
    return at < 0 ? list.slice() : list.slice(at);
  }
  // Chapters wholly inside the downloaded ranges.
  const covered = (ranges, list) => list.filter((c) => mergeRanges(ranges).some(([a, b]) => c.start >= a && c.end <= b)).map((c) => c.number);
  // "all chapters", "ch. 4", "ch. 3–8", "ch. 1, 4", "5 of 12 ch."
  function chaptersLabel(numbers, total) {
    const n = [...new Set(numbers || [])].sort((a, b) => a - b);
    if (!n.length) return "";
    if (total > 1 && n.length === total) return "all chapters";
    if (total <= 1) return "";
    if (n.length === 1) return `ch. ${n[0]}`;
    if (n[n.length - 1] - n[0] === n.length - 1) return `ch. ${n[0]}–${n[n.length - 1]}`;
    if (n.length <= 3) return `ch. ${n.join(", ")}`;
    return `${n.length} of ${total} ch.`;
  }
  // "openrouter:en-US-Harper:MAI-Voice-2.1-Flash" → "Harper".
  const voiceName = (value) => AE().orVoiceLabel(CV().isCloud(value) ? CV().voiceOf(value) : String(value || "")).split(" · ")[0];
  // The shelf's mark: "Offline · Harper · ch. 1–3" (the voice it plays offline with).
  // A download that stopped before finishing a chapter keeps its pieces: "Partly downloaded · Harper".
  function markText(record, list) {
    if (!record) return "";
    const numbers = covered(record.ranges, list);
    if (!numbers.length) return `Partly downloaded · ${voiceName(record.voice)}`;
    return ["Offline", voiceName(record.voice), chaptersLabel(numbers, list.length)].filter(Boolean).join(" · ");
  }
  const pct = (job) => (job && job.total > 0 ? Math.min(100, Math.floor((job.done / job.total) * 100)) : 0);
  function jobText(job) {
    if (!job) return "";
    if (job.status === "running") return `Downloading… ${pct(job)}%`;
    if (job.status === "failed") return `Download stopped · ${pct(job)}%`;
    return `Download paused · ${pct(job)}%`;
  }

  // The voice a download uses: the book's own cloud voice, else the default cloud voice for its
  // language, else the one picked in Audio downloads.
  function downloadVoice(item, settings, setup) {
    const own = LM().itemPrefs(item, settings, item && item.lang).voice;
    if (CV().isCloud(own)) return own;
    return CV().valueOf((setup && setup.voice) || AE().OR_DEFAULT.voice);
  }

  // What a download costs, how long it plays and how much space it takes (pieces at 1×, as received).
  const estimate = (chars, perMillion) => AE().estimate(chars, perMillion || CV().PER_MILLION, 1, BYTES_PER_SECOND);
  const describe = (chars, perMillion) => AE().describeEstimate(estimate(chars, perMillion));
  function sizeText(bytes) {
    const b = Math.max(0, Number(bytes) || 0);
    if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
    if (b < 1e6) return b ? "under 1 MB" : "0 MB";
    return `${Math.round(b / 1e6)} MB`;
  }
  const totalBytes = (state) => Object.values((state && state.books) || {}).reduce((n, r) => n + (Number(r.bytes) || 0), 0);

  // Which of a book's pieces a removal may delete: those no other downloaded book lists.
  function orphans(urls, others) {
    const kept = new Set((others || []).flat());
    return [...new Set(urls || [])].filter((u) => !kept.has(u));
  }
  // Ranges of a job whose pieces are all in (done: piece index → true).
  function finishedRanges(list, done) {
    const open = new Set();
    list.forEach((p, k) => { if (!done[k]) open.add(p.index); });
    const out = [];
    for (const p of list) if (!open.has(p.index)) out.push([p.index, p.index + 1]);
    return mergeRanges(out);
  }
  // A job's ranges whose readable paragraphs were all fetched, kept as the chapter ranges they came from.
  function doneRanges(ranges, paragraphRanges, skips = []) {
    const got = mergeRanges(paragraphRanges);
    return (Array.isArray(ranges) ? ranges : []).filter((r) => Array.isArray(r) && r[1] > r[0]).filter(([a, b]) => {
      for (let i = a; i < b; i++) if (!LM().skipAt(skips, i) && !inRanges(got, i)) return false;
      return true;
    });
  }
  // Can the cloud voice take over again with this cached piece at `at`? Only if the piece reaches past
  // it: a piece ending at or before it (the first half of a long sentence, found by backing up to the
  // sentence start) would replay up to the missing piece and fall back again, forever.
  const reaches = (piece, at) => !!piece && piece.end > (Number(at) || 0);
  // Wait before retry `attempt` (0-based), honouring Retry-After (seconds), at most 15 s.
  const retryWait = (attempt, retryAfter) => Math.min((Number(retryAfter) > 0 ? Number(retryAfter) * 1000 : 1000 * 2 ** attempt), 15000);

  return { KEY, CACHE, BYTES_PER_SECOND, CONCURRENCY, NOT_DOWNLOADED, manifestUrl, normalize, mergeRanges, pieces, rangeChars, chapters, fromHere,
    covered, chaptersLabel, voiceName, markText, pct, jobText, downloadVoice, estimate, describe, sizeText, totalBytes, orphans, finishedRanges, doneRanges, reaches, retryWait };
})();
if (typeof module !== "undefined") module.exports = OfflineAudioModel;
