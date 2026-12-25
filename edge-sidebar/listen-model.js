// Pure helpers for Listen (text to speech): text cleanup, chunking for the speech engine,
// language and voice choice, and the Listen-later queue. Shared by the worker, the panel and tests.
// `var`, not `const`: pages get this file injected again after an extension update, and a var can be redeclared.
var ListenModel = (() => {
  const QUEUE_KEY = "listen_queue_v1";
  const SETTINGS_KEY = "listen_settings_v1";
  const MAX_CHUNK = 900;          // characters per speech request; long requests can stall online voices
  const MAX_DONE = 30;            // finished items kept for replay
  const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4];
  const MAX_RATE = 4;
  const VI_CHARS = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/gi;
  // Preferred free Edge voices, most natural first.
  const PREFERRED = {
    en: ["Microsoft Ava Online (Natural)", "Microsoft Andrew Online (Natural)", "Microsoft Emma Online (Natural)", "Microsoft Brian Online (Natural)", "Microsoft Jenny Online (Natural)", "Microsoft Aria Online (Natural)"],
    vi: ["Microsoft Hoài My Online (Natural)", "Microsoft HoaiMy Online (Natural)", "Microsoft Nam Minh Online (Natural)", "Microsoft NamMinh Online (Natural)"],
  };

  function clean(text) {
    return String(text || "").replace(/[    ]/g, " ").replace(/[\u00ad\u200b-\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
  }

  // Labels that sit inside articles but are not part of them.
  const BOILERPLATE = /^(advertisement|advert|sponsored( content)?|ad|ads|promoted|subscribe( now)?|share( this( post| article)?)?|continue reading|read more|listen to this article|sign up|log in|skip to (main )?content)$/i;
  function isBoilerplate(text) { return BOILERPLATE.test(clean(text).replace(/[.:·•\-–—]+$/, "")); }

  // Selected text keeps its line breaks; each non-empty line becomes a paragraph.
  function paragraphsFromText(text) {
    return String(text || "").split(/\n+/).map(clean).filter((line) => /[\p{L}\p{N}]/u.test(line));
  }

  // Split a paragraph into speakable pieces at sentence ends, then commas, then spaces.
  // Each piece remembers where it starts so word positions map back to the paragraph.
  function splitChunks(text, max = MAX_CHUNK) {
    const source = String(text || "");
    const chunks = [];
    let start = 0;
    while (start < source.length) {
      while (start < source.length && /\s/.test(source[start])) start++;
      if (start >= source.length) break;
      let end = Math.min(source.length, start + max);
      if (end < source.length) {
        const window = source.slice(start, end);
        const cut = Math.max(lastMatch(window, /[.!?…。]["'”’)\]]?\s/g), 0) || lastMatch(window, /[,;:]\s/g) || window.lastIndexOf(" ");
        if (cut > max * 0.3) end = start + cut + 1;
      }
      chunks.push({ text: source.slice(start, end).trim(), start });
      start = end;
    }
    return chunks;
  }

  function lastMatch(text, pattern) {
    let at = -1, m;
    pattern.lastIndex = 0;
    while ((m = pattern.exec(text))) at = m.index + m[0].length - 1;
    return at;
  }

  // Resume at the start of the sentence that was playing, so a pause never cuts a sentence in half.
  function resumeOffset(text, charIndex) {
    const before = String(text || "").slice(0, Math.max(0, charIndex));
    const at = lastMatch(before, /[.!?…]["'”’)\]]?\s/g);
    return at >= 0 ? at + 1 : 0;
  }

  function detectLang(text, pageLang = "") {
    const sample = String(text || "").slice(0, 4000);
    const letters = (sample.match(/\p{L}/gu) || []).length;
    const vi = (sample.match(VI_CHARS) || []).length;
    if (letters && vi / letters > 0.03) return "vi";
    const lang = String(pageLang || "").toLowerCase().split(/[-_]/)[0];
    return /^[a-z]{2,3}$/.test(lang) ? lang : "en";
  }

  const langOf = (voice) => String(voice.lang || "").toLowerCase().split(/[-_]/)[0];
  const isNatural = (voice) => /Online \(Natural\)/.test(voice.voiceName || "");

  // Saved choice for this language, else a preferred natural voice, else any natural voice,
  // else any voice in the language, else the first voice.
  function pickVoice(voices, lang, saved) {
    const list = Array.isArray(voices) ? voices.filter((v) => v && v.voiceName) : [];
    if (!list.length) return null;
    const inLang = list.filter((v) => langOf(v) === lang);
    if (saved && inLang.some((v) => v.voiceName === saved)) return saved;
    for (const prefix of PREFERRED[lang] || []) {
      const hit = inLang.find((v) => v.voiceName.startsWith(prefix) && /en-US|vi-VN/i.test(v.lang || "")) || inLang.find((v) => v.voiceName.startsWith(prefix));
      if (hit) return hit.voiceName;
    }
    const natural = inLang.find(isNatural);
    if (natural) return natural.voiceName;
    if (inLang.length) return inLang[0].voiceName;
    return pickVoice(list, "en", null) || list[0].voiceName;
  }

  // Voices worth showing: the text's language first (natural ones on top), then English.
  function voiceOptions(voices, lang) {
    const list = (voices || []).filter((v) => v && v.voiceName);
    const rank = (v) => (langOf(v) === lang ? 0 : langOf(v) === "en" ? 2 : 4) + (isNatural(v) ? 0 : 1);
    return list.filter((v) => rank(v) < 4).sort((a, b) => rank(a) - rank(b) || a.voiceName.localeCompare(b.voiceName));
  }

  function voiceLabel(name) {
    return String(name || "").replace(/^Microsoft\s+/, "").replace(/\s+Online \(Natural\)/, "").replace(/\s+-\s+/, " · ");
  }

  // Minutes left from a paragraph on, by characters (the same estimate as every other time here).
  // Sums lengths only: a 2-million-character book must not be joined into one string every second.
  function minutesLeft(paragraphs, index, rate = 1, charIndex = 0) {
    const list = paragraphs || [];
    let chars = 0;
    for (let i = Math.max(0, index); i < list.length; i++) chars += String(list[i] || "").length + 1;
    return Math.max(0, Math.ceil(secondsFor(Math.max(0, chars - Math.max(0, charIndex || 0)), rate) / 60));
  }

  // Time is estimated from characters: natural voices speak about 15 characters a second at 1×.
  const CHARS_PER_SECOND = 15;
  const totalChars = (paragraphs) => (paragraphs || []).reduce((n, p) => n + p.length + 1, 0);
  function offsetOf(paragraphs, index, charIndex = 0) {
    let n = 0;
    for (let i = 0; i < index && i < paragraphs.length; i++) n += paragraphs[i].length + 1;
    return n + Math.max(0, charIndex);
  }
  // Where a character offset falls: which paragraph, and how far into it.
  function locate(paragraphs, offset) {
    let left = Math.max(0, offset);
    for (let i = 0; i < paragraphs.length; i++) {
      if (left <= paragraphs[i].length) return { index: i, charIndex: left };
      left -= paragraphs[i].length + 1;
    }
    const last = Math.max(0, paragraphs.length - 1);
    return { index: last, charIndex: Math.max(0, (paragraphs[last] || "").length - 1) };
  }
  const secondsFor = (chars, rate = 1) => chars / (CHARS_PER_SECOND * (rate || 1));
  const charsFor = (seconds, rate = 1) => Math.round(seconds * CHARS_PER_SECOND * (rate || 1));
  function formatTime(seconds) {
    const s = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
  }

  // The sentence around a character, for the reading highlight: [start, end) within the paragraph.
  function sentenceBounds(text, at) {
    const src = String(text || "");
    const ends = /[.!?…]+["'”’)\]]*(?=\s|$)/g;
    let start = 0, m;
    while ((m = ends.exec(src))) {
      const stop = m.index + m[0].length;
      if (stop > at) {
        while (start < stop && /\s/.test(src[start])) start++;
        return [start, stop];
      }
      start = stop;
    }
    while (start < src.length && /\s/.test(src[start])) start++;
    return [start, src.length];
  }
  // Map a paragraph onto the page's text. `page` is the element's text with all whitespace and
  // invisible characters already removed, lower-cased. Whitespace is ignored on both sides (line
  // breaks, <br> and collapsed spaces differ), and text only one side has (hidden labels, markers)
  // is skipped. Returns, for each paragraph offset, the page character it lands on (or -1).
  const INVISIBLE = /[\s­​-‍﻿]/;
  function alignText(paragraph, page) {
    const src = String(paragraph || ""), dom = String(page || "");
    const chars = [], at = [];
    for (let i = 0; i < src.length; i++) if (!INVISIBLE.test(src[i])) { chars.push(src[i].toLowerCase()); at.push(i); }
    const want = chars.join("");
    const out = new Array(src.length).fill(-1);
    let j = dom.indexOf(want.slice(0, 30));
    if (j < 0) j = dom.indexOf(want.slice(0, 12));
    if (j < 0 || !want) return null;
    let i = 0, hits = 0;
    while (i < chars.length && j < dom.length) {
      if (chars[i] === dom[j]) { out[at[i]] = j; i++; j++; hits++; continue; }
      const ahead = dom.indexOf(want.slice(i, i + 6), j);   // the page has extra text here
      if (ahead >= 0 && ahead - j <= 300) { j = ahead; continue; }
      i++;                                                  // the paragraph has text the page doesn't
    }
    return hits >= Math.min(chars.length, 8) * 0.6 ? out : null;
  }
  // [start, end) of the page characters covering paragraph offsets [from, to), skipping unmapped ones.
  function alignedSpan(map, from, to) {
    if (!map) return null;
    let a = Math.max(0, from), b = Math.min(map.length, to) - 1;
    while (a <= b && map[a] < 0) a++;
    while (b >= a && map[b] < 0) b--;
    return a <= b && map[b] >= map[a] ? [map[a], map[b] + 1] : null;
  }

  // Where the voice probably is when it sends no word events: characters per second since the last
  // known position, moved back to the start of that word and kept inside the chunk being spoken.
  function estimateWord(text, from, ms, rate = 1, limit) {
    const src = String(text || "");
    const end = Math.min(src.length, limit ?? src.length);
    let at = Math.min(end, from + Math.floor((Math.max(0, ms) / 1000) * CHARS_PER_SECOND * (rate || 1)));
    while (at > from && !/\s/.test(src[at - 1])) at--;
    return Math.max(from, at);
  }
  // The word being spoken: the engine's length when it gives one, otherwise up to the next space.
  function wordBounds(text, at, length) {
    const src = String(text || "");
    const from = Math.max(0, Math.min(at, src.length));
    if (length > 0) return [from, Math.min(src.length, from + length)];
    const m = /^\S+/.exec(src.slice(from));
    return [from, from + (m ? m[0].length : 0)];
  }

  // How fast a voice really goes. A cloud voice is an MP3 played faster with its pitch kept (to 4×);
  // device voices: Chromium maps rates up to 4× onto the Mac engine's range, but Edge's
  // "Online (Natural)" voices are Azure neural voices, whose speaking rate stops at 2× (Azure SSML
  // prosody: "within 0.5 to 2 times"). Asked for more, they get their maximum, and the label says so.
  const NATURAL_MAX_RATE = 2;
  const clampRate = (rate) => Math.max(0.5, Math.min(MAX_RATE, Number(rate) || 1));
  const voiceMaxRate = (voiceName, cloud = false) => (!cloud && /Online \(Natural\)/i.test(String(voiceName || "")) ? NATURAL_MAX_RATE : MAX_RATE);
  const effectiveRate = (rate, voiceName, cloud = false) => Math.min(clampRate(rate), voiceMaxRate(voiceName, cloud));
  function rateLabel(rate, voiceName, cloud = false) {
    const chosen = clampRate(rate), real = effectiveRate(rate, voiceName, cloud);
    return real < chosen ? `${chosen}× (voice max ${real}×)` : `${chosen}×`;
  }

  function nextRate(rate) {
    const at = RATES.findIndex((r) => Math.abs(r - rate) < 0.01);
    return RATES[(at + 1) % RATES.length];
  }

  // The same article reached through tracking links or anchors is one queue item.
  function normalizeUrl(url) {
    try {
      const u = new URL(url);
      u.hash = "";
      for (const key of [...u.searchParams.keys()]) if (/^(utm_|ref$|ref_src$|s$|t$|fbclid$|gclid$)/i.test(key)) u.searchParams.delete(key);
      return u.toString();
    } catch { return String(url || ""); }
  }

  function newId(now = Date.now()) { return `l${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`; }

  // Add or refresh an article. Progress on an unchanged article is kept; a changed article restarts.
  // Bookmarks are always kept: they hold their own snippet, so they stay useful if the page changed.
  function upsert(queue, article, now = Date.now()) {
    const items = Array.isArray(queue) ? queue.slice() : [];
    const key = normalizeUrl(article.url);
    const at = items.findIndex((item) => item.source !== "file" && normalizeUrl(item.url) === key);
    const old = at >= 0 ? items[at] : null;
    const sameText = !!old && Array.isArray(old.paragraphs) && old.paragraphs.length === article.paragraphs.length && old.paragraphs[0] === article.paragraphs[0];
    const keep = sameText && old.status !== "done";
    const item = {
      id: old ? old.id : newId(now),
      url: article.url, title: article.title || article.url, site: article.site || "", lang: article.lang || "en",
      paragraphs: article.paragraphs,
      toc: Array.isArray(article.toc) ? article.toc : [],
      index: keep ? old.index : 0,
      charIndex: keep ? old.charIndex || 0 : 0,
      ...(keep && old.placeAt ? { placeAt: old.placeAt } : {}), ...(keep && old.placeFig ? { placeFig: old.placeFig } : {}),
      bookmarks: old && Array.isArray(old.bookmarks) ? old.bookmarks : [],
      ...(old && old.rate ? { rate: old.rate } : {}), ...(old && old.voice ? { voice: old.voice } : {}), // its own speed and voice
      // When it was saved (see savedAt) and how many highlights it has (see prune) stay with it.
      ...(article.readLater || (old && old.readLater) ? { readLater: article.readLater || old.readLater } : {}),
      ...(old && old.highlights ? { highlights: old.highlights } : {}),
      status: "next",
      addedAt: old ? old.addedAt : now,
      updatedAt: now,
    };
    if (at >= 0) items.splice(at, 1);
    items.push(item);
    return { queue: items, item };
  }

  // Books and PDFs keep their text in IndexedDB; the queue only holds what lists and times need:
  // paragraph lengths, the contents and the bookmarks. The same file opened again keeps its place.
  function addBook(queue, book, now = Date.now()) {
    const items = Array.isArray(queue) ? queue.slice() : [];
    const old = items.find((item) => item.source === "file" && book.fileKey && item.fileKey === book.fileKey);
    if (old) {
      // Opened before pictures were kept: the same file opened again brings its cover, place untouched.
      if (!old.cover && book.cover) {
        const item = { ...old, cover: book.cover, updatedAt: now };
        return { queue: items.map((q) => (q === old ? item : q)), item, existing: true, changed: true };
      }
      return { queue: items, item: old, existing: true };
    }
    const item = {
      id: book.id || newId(now), source: "file", kind: book.kind || "epub", fileKey: book.fileKey || "", url: "",
      title: book.title || "Untitled", author: book.author || "", site: book.author || String(book.kind || "").toUpperCase(),
      lang: book.lang || "en", lengths: Array.isArray(book.lengths) ? book.lengths : (book.paragraphs || []).map((p) => p.length), toc: book.toc || [],
      skips: Array.isArray(book.skips) ? book.skips : [],
      cover: book.cover || "",
      ...(book.scanned ? { scanned: true } : {}), // a PDF of page images: no text, read in the Reader's page view
      index: 0, charIndex: 0, bookmarks: [], status: "next", addedAt: now, updatedAt: now,
    };
    items.push(item);
    return { queue: items, item, existing: false };
  }

  // Paragraph lengths for timing, whether the item carries its text (web pages) or not (books).
  function lengthsOf(item) {
    if (!item) return [];
    if (Array.isArray(item.paragraphs)) return item.paragraphs.map((p) => p.length);
    return Array.isArray(item.lengths) ? item.lengths : [];
  }
  // Skipped paragraphs (a book's notes, index…) have weight 0: they take no time.
  function offsetIn(lengths, index, charIndex = 0) {
    let n = 0;
    for (let i = 0; i < index && i < lengths.length; i++) n += lengths[i] ? lengths[i] + 1 : 0;
    return n + (lengths[index] === 0 ? 0 : Math.max(0, charIndex || 0));
  }
  const weightTotal = (weights) => weights.reduce((n, len) => n + (len ? len + 1 : 0), 0);

  // Books skip their back matter (notes, index, bibliography…) unless you play it yourself.
  // skips: [[start, end), …] paragraph ranges.
  const skipAt = (skips, index) => (skips || []).find(([a, b]) => index >= a && index < b) || null;
  function weightsOf(item) {
    const lengths = lengthsOf(item);
    if (!item || !Array.isArray(item.skips) || !item.skips.length) return lengths;
    return lengths.map((len, i) => (skipAt(item.skips, i) ? 0 : len));
  }
  // The next paragraph to read at or after `index`, stepping over skipped ranges except `allow`.
  function nextReadable(skips, index, total, allow = null) {
    let at = index;
    for (let hit; at < total && (hit = skipAt(skips, at)) && !(allow && hit[0] === allow[0] && hit[1] === allow[1]);) at = hit[1];
    return at;
  }
  // Like locate(), on weights: a character offset → paragraph and character, never in a skipped one.
  function locateIn(weights, offset) {
    let left = Math.max(0, offset), last = 0;
    for (let i = 0; i < weights.length; i++) {
      if (!weights[i]) continue;
      last = i;
      if (left <= weights[i]) return { index: i, charIndex: left };
      left -= weights[i] + 1;
    }
    return { index: last, charIndex: Math.max(0, (weights[last] || 1) - 1) };
  }
  // How far through an item is, for "Continue listening": percent done and time left at this speed.
  function progress(item, rate = 1) {
    const lengths = weightsOf(item);
    const total = weightTotal(lengths);
    const done = item && item.status === "done" ? 0 : offsetIn(lengths, item ? item.index || 0 : 0, item ? item.charIndex || 0 : 0);
    return {
      pct: total ? Math.min(100, Math.floor((done / total) * 100)) : 0,
      elapsed: secondsFor(done, rate), duration: secondsFor(total, rate), left: secondsFor(Math.max(0, total - done), rate),
      started: done > 0,
    };
  }
  function formatLeft(seconds) {
    const min = Math.max(0, Math.round(seconds / 60));
    if (min < 1) return "under a minute";
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)} h ${min % 60} min`;
  }

  // Contents with the time each section starts; ticks are where sections start on the seek bar.
  function tocTimes(lengths, toc, rate = 1) {
    return (toc || []).filter((t) => t && t.index < lengths.length).map((t) => ({ ...t, at: t.skip ? null : secondsFor(offsetIn(lengths, t.index), rate) }));
  }
  function tocTicks(lengths, toc, max = 80) {
    const total = weightTotal(lengths);
    if (!total) return [];
    let list = (toc || []).filter((t) => t && !t.skip && t.index > 0 && t.index < lengths.length);
    if (list.length > max) list = list.filter((t) => (t.level || 1) <= 1);
    if (list.length > max) list = list.filter((_, i) => i % Math.ceil(list.length / max) === 0);
    return [...new Set(list.map((t) => offsetIn(lengths, t.index) / total))].filter((f) => f > 0.002 && f < 0.998);
  }
  // The section a paragraph belongs to: the last contents entry at or before it.
  function sectionAt(toc, index) {
    let hit = null;
    for (const t of toc || []) if (t.index <= index && (!hit || t.index >= hit.index)) hit = t;
    return hit;
  }
  // The section at a point of the seek bar (0…1 of the reading time), for the bar's hover label.
  function sectionAtFraction(weights, toc, fraction) {
    const total = weightTotal(weights || []);
    if (!total || !Array.isArray(toc) || !toc.length) return null;
    const at = locateIn(weights, Math.max(0, Math.min(1, fraction)) * total);
    return sectionAt(toc.filter((t) => t && !t.skip), at.index);
  }
  // What "Continue where you left off" offers when nothing is loaded: the started, unfinished item
  // (book or article) used most recently.
  function resumeCandidate(queue) {
    let best = null;
    for (const item of queue || []) {
      if (!item || item.status === "done" || item.archivedAt || !progress(item).started) continue;
      if (!best || (item.updatedAt || 0) > (best.updatedAt || 0)) best = item;
    }
    return best;
  }

  // Previous / next section from where the voice is. Back goes to the start of the current section,
  // or to the one before when you're within its first few seconds (like a music player's ⏮).
  function sectionTarget(toc, lengths, index, charIndex, dir, rate = 1) {
    const list = (toc || []).filter((t) => t && !t.skip && t.index < lengths.length).sort((a, b) => a.index - b.index);
    if (!list.length) return null;
    if (dir > 0) { const next = list.find((t) => t.index > index); return next ? next.index : null; }
    const here = sectionAt(list, index);
    if (!here) return 0;
    const into = offsetIn(lengths, index, charIndex) - offsetIn(lengths, here.index);
    if (into > charsFor(3, rate)) return here.index;
    const before = list.filter((t) => t.index < here.index);
    return before.length ? before[before.length - 1].index : 0;
  }

  // A bookmark holds the start of the sentence being read, so playing it never starts mid-sentence.
  function makeBookmark(paragraphs, index, charIndex, now = Date.now()) {
    const text = String((paragraphs || [])[index] || "");
    const [start, end] = sentenceBounds(text, Math.max(0, charIndex || 0));
    let snippet = text.slice(start, end).trim();
    if (snippet.length > 220) snippet = snippet.slice(0, 220).replace(/\s+\S*$/, "") + "…";
    const lengths = (paragraphs || []).map((p) => p.length);
    return { id: `b${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, index, charIndex: start, snippet,
      at: Math.round(secondsFor(offsetIn(lengths, index, start), 1)), createdAt: now };
  }
  // Bookmarks stay in reading order; one already on the same sentence isn't added twice.
  function addBookmark(queue, id, mark, now = Date.now()) {
    return (queue || []).map((item) => {
      if (item.id !== id) return item;
      const marks = Array.isArray(item.bookmarks) ? item.bookmarks : [];
      if (marks.some((b) => b.index === mark.index && b.charIndex === mark.charIndex)) return item;
      const bookmarks = [...marks, mark].sort((a, b) => a.index - b.index || a.charIndex - b.charIndex);
      return { ...item, bookmarks, updatedAt: now };
    });
  }
  function removeBookmark(queue, id, markId, now = Date.now()) {
    return (queue || []).map((item) => (item.id === id ? { ...item, bookmarks: (item.bookmarks || []).filter((b) => b.id !== markId), updatedAt: now } : item));
  }

  // A link that opens the page scrolled to this sentence in any Chromium browser (a text fragment).
  // The first words are enough to find it; "-", "," and "&" are escaped because they mean something there.
  function textFragmentUrl(url, sentence, words = 8) {
    const base = String(url || "").split("#")[0];
    const start = clean(sentence).replace(/…$/, "").split(" ").filter(Boolean).slice(0, words).join(" ").replace(/[.,;:!?)"'”’]+$/, "");
    if (!base || !start) return base;
    const enc = (s) => encodeURIComponent(s).replace(/-/g, "%2D").replace(/,/g, "%2C").replace(/&/g, "%26");
    return `${base}#:~:text=${enc(start)}`;
  }

  // placeAt: when the place (index, charIndex) last moved. A change that moves it is stamped here, unless
  // it brings its own time (iPad sync, text recognition). placeFig belongs to one place only (see place).
  function update(queue, id, patch, now = Date.now()) {
    return (queue || []).map((item) => {
      if (item.id !== id) return item;
      const next = { ...item, ...patch, updatedAt: now };
      if ((next.index || 0) === (item.index || 0) && (next.charIndex || 0) === (item.charIndex || 0)) return next;
      if (!("placeAt" in patch)) next.placeAt = now;
      if (!("placeFig" in patch)) delete next.placeFig;
      return next;
    });
  }

  // The place reached by reading silently in the Reader: { index, charIndex, at (when), fig (the picture
  // filling the page, if no text does), count (paragraphs in the text being read) }. → the new queue, or
  // null when there's nothing to change: the item is gone, the place is the same, a newer one is saved
  // (another window, the iPad), or the text was replaced since. A finished item stays finished, and
  // `touch` false keeps its spot in the lists (recently used first).
  function place(queue, id, spot, { touch = true } = {}) {
    const item = (queue || []).find((q) => q.id === id);
    if (!item || !spot || !Number.isInteger(spot.index) || spot.index < 0) return null;
    const have = Array.isArray(item.paragraphs) && item.paragraphs.length ? item.paragraphs : item.lengths;
    if (Array.isArray(have) && have.length && spot.count && have.length !== spot.count) return null;
    const index = Array.isArray(have) && have.length ? Math.min(spot.index, have.length - 1) : spot.index;
    const charIndex = Math.max(0, Math.floor(Number(spot.charIndex) || 0));
    const at = Number(spot.at) || 0;
    if (at < (item.placeAt || 0) && item.placeAt <= Date.now()) return null; // (one in the future: this clock was ahead once)
    if (item.status === "done" && at <= (item.readAt || 0) && item.readAt <= Date.now()) return null; // read before it was finished
    if ((item.index || 0) === index && (item.charIndex || 0) === charIndex && (item.placeFig || "") === (spot.fig || "")) return null;
    const { placeFig: _old, ...rest } = item;
    const next = { ...rest, index, charIndex, placeAt: at, ...(spot.fig ? { placeFig: spot.fig } : {}) };
    // Reading starts it, so it leaves Saved: readLater keeps that it came from there (marked read at its end).
    if (!item.readLater && isSaved(item)) next.readLater = savedAt(item) || at;
    if (touch && item.status !== "done") next.updatedAt = Math.max(at, item.updatedAt || 0);
    return queue.map((q) => (q === item ? next : q));
  }

  // Where to open an item: its place. One finished before places were kept may still hold the character
  // it was stopped at: that's no place, it opens at the top.
  const placeOf = (item) => (item.status === "done" && !item.placeAt ? { index: 0, charIndex: 0 } : { index: item.index || 0, charIndex: item.charIndex || 0 });

  function remove(queue, id) { return (queue || []).filter((item) => item.id !== id); }

  // Everything not finished: Continue listening and Saved together (the panel splits them).
  function upNext(queue) { return (queue || []).filter((item) => item.status !== "done"); }

  function finished(queue) {
    return (queue || []).filter((item) => item.status === "done").sort((a, b) => b.updatedAt - a.updatedAt);
  }

  // Keep every unfinished item and the most recent finished ones. A finished web article drops its
  // text here (its copy in IndexedDB keeps it, see articleCopy) and keeps only paragraph lengths for
  // its time, so thirty finished articles don't fill the browser's storage.
  function prune(queue) {
    // Finished articles are trimmed to the most recent ones; books are a library and are never
    // dropped on their own (only when you remove one). An article with highlights is never dropped
    // either: its highlights and copy would go with it. Nor is one with bookmarks (All bookmarks lists them).
    const keep = new Set(finished(queue).filter((item) => item.source !== "file").slice(0, MAX_DONE).map((item) => item.id));
    return (queue || []).filter((item) => item.status !== "done" || item.source === "file" || keep.has(item.id) || item.highlights > 0 || (Array.isArray(item.bookmarks) && item.bookmarks.length > 0)).map((item) => {
      if (item.status !== "done" || item.source === "file" || !Array.isArray(item.paragraphs)) return item;
      const { paragraphs, ...rest } = item;
      return { ...rest, lengths: paragraphs.map((p) => String(p || "").length) };
    });
  }

  // ── My books: the shelf, and safe remove ──
  // Books (source "file") sit on their own shelf, most recently used first, finished ones too, until
  // they are dragged into an order of your own (`order`: ids, left to right; a book not in it yet comes
  // first); the article lists (Continue listening, Saved, Finished) show everything else.
  const SHELF_ORDER_KEY = "listen_shelf_order_v1";
  function shelf(queue, order) {
    const books = (queue || []).filter((item) => item.source === "file" && !item.archivedAt).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (!Array.isArray(order) || !order.length) return books;
    const at = new Map(order.map((id, i) => [id, i]));
    return [...books.filter((b) => !at.has(b.id)), ...books.filter((b) => at.has(b.id)).sort((a, b) => at.get(a.id) - at.get(b.id))];
  }
  // The shelf's ids with one book moved in front of another (beforeId null: to the end).
  function moveOnShelf(ids, id, beforeId) {
    if (id === beforeId || !ids.includes(id)) return ids.slice();
    const rest = ids.filter((x) => x !== id);
    const at = beforeId === null ? -1 : rest.indexOf(beforeId);
    rest.splice(at < 0 ? rest.length : at, 0, id);
    return rest;
  }
  // Sorting My books: "mine" is the shelf as shelf() returns it (your drag order, or recent use until
  // there is one); the others sort a copy. Ties keep that order (Array sort is stable). Missing titles
  // and authors go last; titles compare like a person reads them (accents and Vietnamese letters through
  // Intl.Collator, numbers as numbers).
  const SHELF_SORTS = ["mine", "recent", "title", "author", "progress", "added"];
  const SHELF_SORT_LABELS = { mine: "My order", recent: "Recently read", title: "Title", author: "Author", progress: "Progress", added: "Date added" };
  const shelfSortOf = (value) => (SHELF_SORTS.includes(value) ? value : "mine");
  function sortShelf(books, sort, locale) {
    const list = (books || []).slice();
    const by = shelfSortOf(sort);
    if (by === "mine") return list;
    const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
    const text = (a, b) => { const x = String(a || "").trim(), y = String(b || "").trim(); return !x || !y ? (!x) - (!y) : collator.compare(x, y); };
    const num = (v) => Number(v) || 0;
    const rank = (item) => (item.status === "done" ? -1 : progress(item).pct); // Finished last
    const compare = {
      recent: (a, b) => num(b.updatedAt) - num(a.updatedAt),
      title: (a, b) => text(a.title, b.title),
      author: (a, b) => text(a.author, b.author) || text(a.title, b.title),
      progress: (a, b) => rank(b) - rank(a),
      added: (a, b) => num(b.addedAt) - num(a.addedAt),
    }[by];
    return list.sort(compare);
  }
  // A shelf drag saves only the tiles you see: archived books keep their old place in the order, so
  // Unarchive puts one back where it stood (or at the end when it never had one).
  function keepHidden(ids, oldOrder) {
    const out = (ids || []).slice();
    const seen = new Set(out);
    (Array.isArray(oldOrder) ? oldOrder : []).forEach((id, i) => { if (!seen.has(id)) { seen.add(id); out.splice(Math.min(i, out.length), 0, id); } });
    return out;
  }
  const articles = (queue) => (queue || []).filter((item) => item.source !== "file");
  // One short line under a cover: "Finished", "34% · 5 h 2 min left", or the length when not started.
  function shelfMeta(item, rate = 1) {
    if (item && item.status === "done") return "Finished";
    const p = progress(item, rate);
    return p.started ? `${p.pct}% · ${formatLeft(p.left)} left` : formatLeft(p.duration);
  }
  // A cover drawn from the title when the book has none: the same book always gets the same tone.
  function coverTone(title, tones = 6) {
    let h = 0;
    for (const ch of String(title || "")) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return h % tones;
  }

  // Removing a book moves it to "Recently removed" for 30 days instead of deleting it: the whole queue
  // item (place, bookmarks, speed, voice) goes into the list as it was, with where it stood in the
  // queue; its text and pictures stay in IndexedDB. removed: [{ id, item, at, removedAt }], newest first.
  const REMOVED_KEY = "listen_removed_v1";
  const REMOVED_DAYS = 30;
  const DAY_MS = 86400000;
  function removeToBin(queue, removed, id, now = Date.now()) {
    const items = Array.isArray(queue) ? queue : [];
    const at = items.findIndex((item) => item.id === id);
    if (at < 0 || items[at].source !== "file") return null;
    const entry = { id, item: items[at], at, removedAt: now };
    return { queue: items.filter((item) => item.id !== id), removed: [entry, ...(removed || []).filter((r) => r.id !== id)], entry };
  }
  // Back exactly as it was, at its old place in the queue. A copy of the same file that is on the
  // shelf again wins (the removed one is dropped).
  function restoreFromBin(queue, removed, id) {
    const entry = (removed || []).find((r) => r.id === id);
    if (!entry || !entry.item) return null;
    const rest = (removed || []).filter((r) => r.id !== id);
    const items = (queue || []).filter((item) => item.id !== id);
    const twin = entry.item.fileKey ? items.find((item) => item.source === "file" && item.fileKey === entry.item.fileKey) : null;
    if (twin) return { queue: items, removed: rest, item: twin, duplicate: true };
    items.splice(Math.max(0, Math.min(Number.isFinite(entry.at) ? entry.at : items.length, items.length)), 0, entry.item);
    return { queue: items, removed: rest, item: entry.item, duplicate: false };
  }
  // Entries older than 30 days go for good (keep / expired).
  function purgeBin(removed, now = Date.now(), days = REMOVED_DAYS) {
    const keep = [], expired = [];
    for (const r of removed || []) (r && now - (r.removedAt || 0) < days * DAY_MS ? keep : expired).push(r);
    return { keep, expired };
  }
  const binEntryFor = (removed, fileKey) => (fileKey ? (removed || []).find((r) => r.item && r.item.fileKey === fileKey) || null : null);
  // Whole days until an entry is deleted (at least 1 while it's still there).
  const binDaysLeft = (entry, now = Date.now(), days = REMOVED_DAYS) => Math.max(1, Math.ceil((days * DAY_MS - (now - ((entry && entry.removedAt) || 0))) / DAY_MS));

  // ── Archived books: off the shelf, nothing deleted ──
  // An archived book keeps its whole queue item (place, bookmarks, stats, iPad sync) and only gains
  // `archivedAt`; the shelf, the Resume card and Today's reading plan leave it out. Reading or listening
  // to it doesn't unarchive it. updatedAt isn't touched, so Unarchive puts it back where it stood.
  const isArchived = (item) => !!(item && item.archivedAt);
  function archived(queue) {
    return (queue || []).filter((item) => item && item.source === "file" && item.archivedAt).sort((a, b) => b.archivedAt - a.archivedAt);
  }
  // null when there's nothing to change (not a book, not there, already archived / not archived).
  function archive(queue, id, now = Date.now()) {
    const items = Array.isArray(queue) ? queue : [];
    if (!items.some((item) => item.id === id && item.source === "file" && !item.archivedAt)) return null;
    return items.map((item) => (item.id === id ? { ...item, archivedAt: now } : item));
  }
  function unarchive(queue, id) {
    const items = Array.isArray(queue) ? queue : [];
    if (!items.some((item) => item.id === id && item.archivedAt)) return null;
    return items.map((item) => { if (item.id !== id) return item; const { archivedAt: _a, ...rest } = item; return rest; });
  }
  // The Archived list's line: "Finished", or how far you got.
  const archivedMeta = (item) => (item && item.status === "done" ? "Finished" : `${progress(item).pct}%`);
  // Books on the shelf that have just been finished (status turned "done" since `before`, an id → status map).
  function newlyFinished(before, queue) {
    if (!before) return [];
    return (queue || []).filter((item) => item.source === "file" && !item.archivedAt && item.status === "done" && before.has(item.id) && before.get(item.id) !== "done");
  }

  // ── Per-item memory: each article or book keeps its own speed and voice ──
  // The item's own choice wins; otherwise the global speed and this language's voice.
  function itemPrefs(item, prefs, lang) {
    const p = prefs || {};
    const rate = Number(item && item.rate) || Number(p.rate) || 1;
    const voice = (item && item.voice) || (p.voices && p.voices[lang]) || null;
    return { rate, voice };
  }

  // ── Sleep timer ──
  // Choices: minutes, or "chapter" (stop where this chapter ends). A timed one only counts down while
  // playing: { kind: "time", left: ms, since: when the clock last started, or null while paused }.
  const SLEEP_CHOICES = [0, 10, 15, 30, 45, 60, "chapter"];
  function sleepTimer(choice, playing = false, now = Date.now()) {
    if (choice === "chapter") return { kind: "chapter" };
    const min = Number(choice);
    return min > 0 ? { kind: "time", left: min * 60000, since: playing ? now : null } : null;
  }
  function sleepLeft(timer, now = Date.now()) {
    if (!timer || timer.kind !== "time") return null;
    return Math.max(0, timer.left - (timer.since ? now - timer.since : 0));
  }
  // Start or stop the clock when playback starts or pauses.
  function sleepRun(timer, playing, now = Date.now()) {
    if (!timer || timer.kind !== "time") return timer;
    if (playing && !timer.since) return { ...timer, since: now };
    if (!playing && timer.since) return { ...timer, left: sleepLeft(timer, now), since: null };
    return timer;
  }
  // The chapter you're in ends at the next contents entry at its level or above: a sub-heading
  // doesn't end a chapter, and a book with Parts above its chapters still ends at the next chapter.
  function chapterEnd(toc, index, total) {
    const list = (toc || []).filter((t) => t && Number.isFinite(t.index));
    if (!list.length) return total;
    const here = sectionAt(list, index);
    const level = here ? here.level || 1 : Math.min(...list.map((t) => t.level || 1));
    const next = list.filter((t) => (t.level || 1) <= level && t.index > index).sort((a, b) => a.index - b.index)[0];
    return next ? Math.min(next.index, total) : total;
  }
  // Seconds left in this chapter (null without contents), on weights so skipped parts take no time.
  function chapterLeft(weights, toc, index, charIndex, rate = 1) {
    if (!toc || toc.length < 2) return null;
    const end = chapterEnd(toc, index, weights.length);
    return secondsFor(Math.max(0, offsetIn(weights, end) - offsetIn(weights, index, charIndex)), rate);
  }

  // ── Listening stats: actual speaking time per local day ──
  const STATS_KEY = "listen_stats_v1";
  const pad2 = (n) => String(n).padStart(2, "0");
  function dayKey(t) { const d = new Date(t); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
  // Add the time spoken between two moments, split at midnight; days older than five weeks go.
  function addListened(stats, from, to) {
    const days = { ...((stats && stats.days) || {}) };
    let t = from;
    while (t < to) {
      const d = new Date(t);
      const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
      const end = Math.min(to, midnight);
      days[dayKey(t)] = (days[dayKey(t)] || 0) + (end - t);
      t = end;
    }
    const oldest = dayKey(to - 35 * 86400000);
    for (const key of Object.keys(days)) if (key < oldest) delete days[key];
    return { days };
  }
  // Seconds listened today and this week (the week starts on Monday).
  function listened(stats, now = Date.now()) {
    const days = (stats && stats.days) || {};
    const d = new Date(now);
    const back = (d.getDay() + 6) % 7; // days since Monday
    let week = 0;
    // Day by day through the calendar (not +24 h steps, which drift on daylight-saving days).
    for (let i = back; i >= 0; i--) week += days[dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i).getTime())] || 0;
    return { today: (days[dayKey(now)] || 0) / 1000, week: week / 1000 };
  }

  // ── Reader shortcuts ──
  // ←/→ turn pages (pages layout), ⇧←/⇧→ ±15 s, ⌥←/⌥→ previous/next chapter, Space play/pause,
  // B bookmark, ⇧B bookmarks, C contents, H highlights, ? help, Esc closes popovers. ⌘/Ctrl combinations stay the browser's.
  function readerShortcut(e, paged = true) {
    if (!e || e.metaKey || e.ctrlKey) return null;
    const key = e.key;
    if (key === "ArrowLeft" || key === "ArrowRight") {
      const dir = key === "ArrowRight" ? 1 : -1;
      if (e.altKey) return dir > 0 ? "nextChapter" : "prevChapter";
      if (e.shiftKey) return dir > 0 ? "forward" : "back";
      return paged ? (dir > 0 ? "nextPage" : "prevPage") : null;
    }
    if (e.altKey) return null;
    if (key === "PageDown" && paged) return "nextPage";
    if (key === "PageUp" && paged) return "prevPage";
    if (key === " ") return "toggle";
    if ((key === "B" || key === "b") && e.shiftKey) return "bookmarks"; // the Bookmarks panel
    if (key === "b" || key === "B") return "bookmark";
    if (key === "c" || key === "C") return "contents";
    if (key === "h" || key === "H") return "highlights";
    if (key === "?") return "help";
    if (key === "Escape") return "close";
    return null;
  }

  // ── Saved copies of web articles (for the Reader) ──
  // Every saved article keeps a copy in IndexedDB (BookStore, keyed by its queue id), so it can be read
  // in the Reader after the page changed or went away: { id, source: "web", rich, url, title, site, lang,
  // byline, published, paragraphs, levels: [[i, level]], links: [[i, start, end, href]],
  // figures: [{ before, src, alt }], savedAt }, with its pictures in BookStore's images (key [id, src]).
  // The same shape as a book's record, so the Reader lays both out the same way.
  const COPY_IMAGES = 40;            // pictures kept per article
  const COPY_IMAGE_BYTES = 8000000;  // a bigger picture is left out
  // A link the Reader may open: absolute http(s) only (never javascript:, data:, the extension…).
  function webHref(href, base) {
    try {
      const u = new URL(String(href || "").trim(), base || undefined);
      return /^https?:$/.test(u.protocol) ? u.href : "";
    } catch { return ""; }
  }
  // A paragraph's links as [start, end, href]: each link's text is found in the paragraph, in order.
  // A link whose text isn't there (an image link, text that was cleaned away) is left out.
  function linkSpans(text, anchors) {
    const src = String(text || "");
    const out = [];
    let from = 0;
    for (const a of anchors || []) {
      const label = clean(a && a.text);
      const href = webHref(a && a.href);
      if (!label || !href) continue;
      const at = src.indexOf(label, from);
      if (at < 0) continue;
      out.push([at, at + label.length, href]);
      from = at + label.length;
    }
    return out;
  }
  // Pictures worth keeping: web or data images, not icons or tracking pixels (declared under 48 px), each once.
  function pickImages(images, max = COPY_IMAGES) {
    const seen = new Set();
    const out = [];
    for (const img of images || []) {
      const src = String((img && img.src) || "");
      if (!/^https?:\/\//i.test(src) && !/^data:image\//i.test(src)) continue;
      if (seen.has(src)) continue;
      const w = Number(img.width) || 0, h = Number(img.height) || 0;
      if ((w && w < 48) || (h && h < 48)) continue;
      seen.add(src);
      out.push({ src, alt: clean(img.alt).slice(0, 300), before: Math.max(0, Number(img.before) || 0) });
      if (out.length >= max) break;
    }
    return out;
  }
  // Where a picture goes once some paragraphs were dropped (boilerplate): `kept` lists the original
  // paragraph numbers that stayed, in order; the picture goes before the first kept one at or after `before`.
  function keptBefore(kept, before) {
    let n = 0;
    for (const i of kept || []) if (i < before) n++;
    return n;
  }
  const levelsOf = (toc) => (toc || []).filter((t) => t && Number.isFinite(t.index) && t.level).map((t) => [t.index, t.level]);
  // The copy of a freshly read article, and the pictures to fetch for it ({ path, url }).
  // article: what listen-page.js's extract() returns (links: per paragraph [{ text, href }], images).
  function articleCopy(id, article, now = Date.now()) {
    const paragraphs = (article && article.paragraphs) || [];
    const links = [];
    paragraphs.forEach((text, i) => { for (const [s, e, href] of linkSpans(text, (article.links || [])[i])) links.push([i, s, e, href]); });
    const images = pickImages(article && article.images).map((img) => ({ ...img, before: Math.min(img.before, paragraphs.length) }));
    const figures = images.map((img, k) => ({ before: img.before, src: `img${k}`, alt: img.alt }));
    return {
      copy: { id, source: "web", rich: true, url: article.url || "", title: article.title || article.url || "", site: article.site || "", lang: article.lang || "en",
        byline: clean(article.byline).slice(0, 200), published: String(article.published || ""), paragraphs, levels: levelsOf(article.toc), links, figures, savedAt: now },
      fetches: images.map((img, k) => ({ path: `img${k}`, url: img.src })),
    };
  }
  // A plain copy from the text a queue item still carries (no pictures or links).
  function copyFromItem(item, now = Date.now()) {
    return { id: item.id, source: "web", rich: false, url: item.url || "", title: item.title || item.url || "", site: item.site || "", lang: item.lang || "en",
      byline: "", published: "", paragraphs: Array.isArray(item.paragraphs) ? item.paragraphs : [], levels: levelsOf(item.toc), links: [], figures: [], savedAt: now };
  }
  // Already stored with its pictures and links: reading the same text again needs no new copy.
  function sameCopy(copy, article) {
    const a = (copy && copy.paragraphs) || [], b = (article && article.paragraphs) || [];
    return !!(copy && copy.rich && a.length && a.length === b.length && a[0] === b[0] && a[a.length - 1] === b[b.length - 1]);
  }
  // Where "Open in Reader" gets an article's text: its stored copy, else the text the queue item still
  // has, else its page again (read in a background tab), else nothing to show.
  function copySource(item, copy) {
    if (copy && Array.isArray(copy.paragraphs) && copy.paragraphs.length) return "copy";
    if (item && Array.isArray(item.paragraphs) && item.paragraphs.length) return "queue";
    if (item && /^https?:/i.test(item.url || "")) return "page";
    return "none";
  }
  // An item's text for playback and Save as audio: what the queue item carries, else its stored copy.
  function textOf(item, copy) {
    if (item && Array.isArray(item.paragraphs) && item.paragraphs.length) return item.paragraphs;
    return copy && Array.isArray(copy.paragraphs) ? copy.paragraphs : [];
  }
  // Contents from a copy's headings, for an item saved without them.
  function tocFromLevels(paragraphs, levels) {
    return (levels || []).filter(([i, level]) => level && (paragraphs || [])[i]).map(([i, level]) => {
      const t = paragraphs[i];
      return { title: t.length > 90 ? t.slice(0, 90).replace(/\s+\S*$/, "") + "…" : t, index: i, level };
    });
  }
  // "October 17, 2026" from an ISO date or date-time ("" when it can't be read). A bare date is a day, not a moment.
  function formatDate(value, locale = "en-US") {
    const s = String(value || "").trim();
    if (!s) return "";
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return "";
    const opts = { year: "numeric", month: "long", day: "numeric", ...(/^\d{4}-\d{2}-\d{2}$/.test(s) ? { timeZone: "UTC" } : {}) };
    try { return d.toLocaleDateString(locale, opts); } catch { return ""; }
  }
  // The line under an article's title in the Reader: "example.com · October 17, 2026".
  const articleMeta = (copy) => [copy && copy.site, formatDate(copy && copy.published)].filter(Boolean).join(" · ");
  // Items whose stored text (a book, or an article's copy) goes for good after a queue change: in the
  // queue before, in neither the queue nor Recently removed (`alsoKeep`) after.
  function droppedIds(before, after, alsoKeep = []) {
    const keep = new Set([...(after || []).map((q) => q.id), ...alsoKeep]);
    return [...new Set((before || []).map((q) => q && q.id).filter((id) => id && !keep.has(id)))];
  }

  // ── Saved (one list: what used to be Up next and Read later) ──
  // Save keeps an article with its full copy (for the Reader, offline too) and never plays it.
  // Saved = every web article not started and not finished, newest saved first. The saved time is
  // `readLater` (the field keeps its old name so stored queues and the iPad sync stay as they are);
  // an article saved before the merge with "Save for later" has none and counts from addedAt.
  // Started (read or listened to) it moves to Continue listening; marked read (the end of it in the
  // Reader, or Mark as read) it is finished, like an article listened to the end: readAt is when.
  const savedAt = (item) => (item && (item.readLater || item.addedAt || item.updatedAt)) || 0;
  const isSaved = (item, currentId = null) => !!(item && item.source !== "file" && item.status !== "done" && item.id !== currentId && !progress(item).started);
  const savedList = (queue, currentId = null) => (queue || []).filter((item) => isSaved(item, currentId)).sort((a, b) => savedAt(b) - savedAt(a));
  function markRead(queue, id, now = Date.now()) {
    return (queue || []).map((item) => (item.id === id ? { ...item, status: "done", index: 0, charIndex: 0, readAt: now, updatedAt: now } : item));
  }
  // Reading time at about 230 words (1300 characters) a minute; listening time is progress().duration.
  const READ_CHARS_PER_MINUTE = 1300;
  const readingMinutes = (lengths) => Math.max(1, Math.ceil((lengths || []).reduce((n, len) => n + (len || 0) + 1, 0) / READ_CHARS_PER_MINUTE));
  // "Saved today", "Saved yesterday", "Saved Oct 22", "Saved Oct 22, 2025".
  function savedLabel(at, now = Date.now(), locale = "en-US") {
    if (!at) return "";
    const day = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
    const days = Math.round((day(now) - day(at)) / DAY_MS);
    if (days <= 0) return "Saved today";
    if (days === 1) return "Saved yesterday";
    const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
    try { return `Saved ${new Date(at).toLocaleDateString(locale, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) })}`; } catch { return "Saved"; }
  }
  // One line under a saved title: "example.com · 6 min read · 8 min listen · Saved today".
  function savedMeta(item, rate = 1, now = Date.now()) {
    const lengths = lengthsOf(item);
    return [item.site, `${readingMinutes(lengths)} min read`, `${formatLeft(progress(item, rate).duration).replace(/^under a minute$/, "1 min")} listen`, savedLabel(savedAt(item), now)].filter(Boolean).join(" · ");
  }

  // What a request asks the worker to do with a tab. Every way to save ("save", and the older
  // "later" = Save for later and "read" = Read later) is the one Save; anything unknown reads the page.
  const tabMode = (mode) => (mode === "save" || mode === "later" || mode === "read" ? "save" : mode === "selection" || mode === "here" ? mode : "page");
  // Saved articles without an offline copy yet (saved before every save kept one, or the copy
  // failed): the ids whose copy can be made from the text the queue item still holds.
  const missingCopies = (queue, copyIds) => { const have = new Set(copyIds || []); return savedList(queue).filter((item) => !have.has(item.id) && Array.isArray(item.paragraphs) && item.paragraphs.length).map((item) => item.id); };

  // The saved article after `id`, in the Saved list's order (newest saved first); else the top one.
  // Playback doesn't use it to move on by itself: a finished article stops, and the next one waits
  // until you press Listen on it.
  function nextAfter(queue, id) {
    const list = savedList(queue);
    const at = list.findIndex((item) => item.id === id);
    return list.find((item, i) => i > at && item.id !== id) || list.find((item) => item.id !== id) || null;
  }

  return { QUEUE_KEY, SETTINGS_KEY, RATES, MAX_RATE, NATURAL_MAX_RATE, clampRate, voiceMaxRate, effectiveRate, rateLabel, clean, isBoilerplate, paragraphsFromText, splitChunks, resumeOffset, detectLang, pickVoice,
    voiceOptions, voiceLabel, minutesLeft, nextRate, sentenceBounds, wordBounds, totalChars, offsetOf, locate, secondsFor, charsFor, formatTime, normalizeUrl, upsert, update, place, placeOf, remove, upNext, finished, prune, nextAfter,
    alignText, alignedSpan, estimateWord, sectionTarget, addBook, lengthsOf, weightsOf, weightTotal, skipAt, nextReadable, locateIn, offsetIn, progress, formatLeft, tocTimes, tocTicks, sectionAt, sectionAtFraction, resumeCandidate, makeBookmark, addBookmark, removeBookmark, textFragmentUrl,
    shelf, SHELF_ORDER_KEY, moveOnShelf, articles, shelfMeta, coverTone, REMOVED_KEY, REMOVED_DAYS, removeToBin, restoreFromBin, purgeBin, binEntryFor, binDaysLeft,
    keepHidden, SHELF_SORTS, SHELF_SORT_LABELS, shelfSortOf, sortShelf, isArchived, archived, archive, unarchive, archivedMeta, newlyFinished,
    itemPrefs, SLEEP_CHOICES, sleepTimer, sleepLeft, sleepRun, chapterEnd, chapterLeft, STATS_KEY, dayKey, addListened, listened, readerShortcut,
    COPY_IMAGES, COPY_IMAGE_BYTES, webHref, linkSpans, pickImages, keptBefore, articleCopy, copyFromItem, sameCopy, copySource, textOf, tocFromLevels, formatDate, articleMeta, droppedIds,
    savedAt, isSaved, savedList, tabMode, missingCopies, markRead, READ_CHARS_PER_MINUTE, readingMinutes, savedLabel, savedMeta,
    // The names from before Read later and Up next became one Saved list.
    isReadLater: isSaved, readLaterList: savedList, readLaterMeta: savedMeta };
})();
if (typeof module !== "undefined") module.exports = ListenModel;
