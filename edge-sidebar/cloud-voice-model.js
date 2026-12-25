// Pure helpers for Listen's cloud voices (OpenRouter speech, played live): the voice values in the
// menu, how a paragraph is cut into requests, estimated word timings, cache keys, cache eviction and
// what it costs. Used by the worker (listen-player.js), the offscreen page, the panel and tests.
// `var`, like ListenModel: a page can load this file twice without an error.
var CloudVoiceModel = (() => {
  const PREFIX = "openrouter:";              // a cloud voice in Listen's voice settings: "openrouter:<voice id>"
  const CACHE = "listen-cloud-v1";           // Cache Storage: one MP3 per piece of text
  const CACHE_CAP = 300 * 1024 * 1024;       // oldest pieces go once the cache passes 300 MB
  const USAGE_KEY = "listen_cloud_usage_v1"; // { days: { "YYYY-MM-DD": characters fetched } } in storage.local
  const MODELS_KEY = "listen_cloud_models_v1"; // { at, models }: the last speech-model list fetched, for use offline
  const LEAD_CHARS = 160;                    // the first piece after a start is short, so sound starts fast
  const PIECE_CHARS = 600;                   // then sentence groups of about this size
  const PER_MILLION = 15;                    // dollars per million characters when the model's price is unknown
  const CHARS_PER_SECOND = 16.5;             // how fast these voices read at 1× (measured on exports)
  const LM = () => (typeof ListenModel !== "undefined" ? ListenModel : require("./listen-model.js"));

  const isCloud = (name) => typeof name === "string" && name.startsWith(PREFIX) && name.length > PREFIX.length;
  const valueOf = (voice) => PREFIX + voice;
  const voiceOf = (name) => (isCloud(name) ? name.slice(PREFIX.length) : "");

  // The model's voices worth listing for an article: its language first, then English (all of them
  // when the model has neither).
  function menuVoices(voices, lang = "en") {
    const list = (Array.isArray(voices) ? voices : []).filter((v) => typeof v === "string" && v);
    const langOf = (v) => (/^([a-z]{2,3})-[A-Z]{2}-/.exec(v) || [])[1] || "";
    const rank = (v) => (langOf(v) === lang ? 0 : langOf(v) === "en" ? 1 : 2);
    const shown = list.filter((v) => rank(v) < 2);
    return (shown.length ? shown : list).slice().sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }

  // A paragraph's requests from `from` on: { start, end, text } with offsets into the paragraph.
  // The paragraph is always grouped the same way (sentence groups of ~600 characters, cut the way
  // splitChunks cuts), so pieces repeat and the cache hits on a replay. Starting inside a group
  // reads the rest of it first; a fresh start (`first`) splits that off as a short lead piece.
  function piecesFrom(text, from = 0, first = false, sizes = {}) {
    const src = String(text || "");
    const max = sizes.max || PIECE_CHARS, lead = sizes.lead || LEAD_CHARS;
    const groups = LM().splitChunks(src, max).map((c) => ({ start: c.start, end: c.start + c.text.length, text: c.text }));
    const at = groups.findIndex((g) => g.end > from);
    if (at < 0) return [];
    const piece = (a, b) => {
      while (a < b && /\s/.test(src[a])) a++;
      const t = src.slice(a, b).trimEnd();
      return t ? { start: a, end: a + t.length, text: t } : null;
    };
    const g = groups[at];
    const begin = Math.max(g.start, Math.min(from, g.end));
    const out = [];
    if (first && g.end - begin > lead * 1.5) {
      const c = LM().splitChunks(src.slice(begin, g.end), lead)[0];
      const head = c ? piece(begin + c.start, begin + c.start + c.text.length) : null;
      if (head) out.push(head);
      const rest = piece(head ? head.end : begin, g.end);
      if (rest) out.push(rest);
    } else if (begin > g.start) {
      const rest = piece(begin, g.end);
      if (rest) out.push(rest);
    } else out.push(g);
    return out.concat(groups.slice(at + 1));
  }

  // The next `count` pieces to fetch ahead: the rest of this paragraph's, then the next readable
  // paragraphs' (skipped back matter stepped over, like playback does).
  function upcoming({ paragraphs, skips, allow }, index, pieces, k, count = 2) {
    const out = [];
    for (let j = k + 1; j < pieces.length && out.length < count; j++) out.push({ index, piece: pieces[j] });
    let i = index;
    const total = (paragraphs || []).length;
    while (out.length < count) {
      i = LM().nextReadable(skips, i + 1, total, allow);
      if (i >= total) break;
      for (const piece of piecesFrom(paragraphs[i], 0, false)) { if (out.length >= count) break; out.push({ index: i, piece }); }
    }
    return out;
  }

  // Where each word starts, as a fraction of the piece's audio: by word length, with extra weight
  // for the pause after a sentence end or a comma (the same estimate as the Mac app's Speech.swift).
  function wordTimings(text) {
    const src = String(text || "");
    const words = [];
    const re = /\S+/g;
    let m;
    while ((m = re.exec(src))) {
      let weight = m[0].length + 1;
      if (/[.!?…]["'”’)\]]*$/.test(m[0])) weight += 6;
      else if (/[,;:—–]["'”’)\]]*$/.test(m[0])) weight += 3;
      words.push({ start: m.index, length: m[0].length, weight });
    }
    const total = words.reduce((n, w) => n + w.weight, 0) || 1;
    let at = 0;
    return words.map((w) => { const word = { start: w.start, length: w.length, at: at / total }; at += w.weight; return word; });
  }
  // The word being spoken at a fraction of the way through (marks: each word's start fraction).
  function wordAt(marks, fraction) {
    const list = marks || [];
    if (!list.length) return -1;
    let low = 0, high = list.length - 1;
    while (low < high) { const mid = (low + high + 1) >> 1; if (list[mid] <= fraction) low = mid; else high = mid - 1; }
    return low;
  }
  // Where to start in a piece's audio to begin at character `offset` (the word there, or the next).
  function fractionAt(words, offset) {
    const w = (words || []).find((word) => word.start + word.length > offset);
    return w ? w.at : 0;
  }

  // One cache entry per (model, voice, text): a SHA-256, as a URL (Cache Storage keys are requests).
  async function cacheKey(model, voice, text) {
    const bytes = new TextEncoder().encode(JSON.stringify([String(model), String(voice), String(text)]));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return `https://listen-cloud.invalid/v1/${[...hash].map((b) => b.toString(16).padStart(2, "0")).join("")}.mp3`;
  }
  // Which cached pieces to delete, oldest first, so the rest fit in `cap` bytes.
  function evictions(entries, cap = CACHE_CAP) {
    const list = (entries || []).slice().sort((a, b) => (a.at || 0) - (b.at || 0));
    let total = list.reduce((n, e) => n + (e.size || 0), 0);
    const out = [];
    for (const e of list) { if (total <= cap) break; out.push(e.url); total -= e.size || 0; }
    return out;
  }

  // The request: the same as an export's, at speed 1 (the listening speed is applied while playing).
  const speechBody = (model, voice, text) => ({ model, input: text, voice, response_format: "mp3", speed: 1 });

  // ── What it costs: characters actually fetched (cached pieces are free), per local day ──
  function addUsage(usage, chars, now = Date.now()) {
    const days = { ...((usage && usage.days) || {}) };
    const key = LM().dayKey(now);
    days[key] = (days[key] || 0) + Math.max(0, chars || 0);
    const oldest = LM().dayKey(now - 35 * 86400000);
    for (const k of Object.keys(days)) if (k < oldest) delete days[k];
    return { days };
  }
  const charsToday = (usage, now = Date.now()) => ((usage && usage.days) || {})[LM().dayKey(now)] || 0;
  const costOf = (chars, perMillion = PER_MILLION) => (chars * (perMillion || PER_MILLION)) / 1e6;
  // "≈ $0.90/hr": an hour of listening at 1×, to the nearest 5¢.
  function perHour(perMillion = PER_MILLION) {
    const dollars = Math.round(costOf(CHARS_PER_SECOND * 3600, perMillion) * 20) / 20;
    return `≈ $${dollars.toFixed(2)}/hr`;
  }
  // The stats line: "Cloud voice · about $0.04 today".
  function usageText(dollars) {
    if (!(dollars > 0)) return "Cloud voice";
    if (dollars < 0.01) return "Cloud voice · under $0.01 today";
    return `Cloud voice · about $${dollars < 10 ? dollars.toFixed(2) : Math.round(dollars)} today`;
  }

  // The short notice when the cloud voice gives up and the device voice takes over.
  function notice(status) {
    const why = status === 402 ? "OpenRouter credits are used up"
      : status === 401 || status === 403 ? "OpenRouter didn't accept the key"
      : status === 429 ? "OpenRouter is busy right now"
      : status === 0 ? "Couldn't reach OpenRouter"
      : status === -1 ? "Add an OpenRouter key in Audio downloads"
      : "The cloud voice isn't available";
    return `${why} · using the device voice`;
  }

  return { PREFIX, CACHE, CACHE_CAP, USAGE_KEY, MODELS_KEY, LEAD_CHARS, PIECE_CHARS, PER_MILLION, isCloud, valueOf, voiceOf, menuVoices,
    piecesFrom, upcoming, wordTimings, wordAt, fractionAt, cacheKey, evictions, speechBody, addUsage, charsToday, costOf, perHour, usageText, notice };
})();
if (typeof module !== "undefined") module.exports = CloudVoiceModel;
