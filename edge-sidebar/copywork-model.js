// Pure helpers for Copywork: copying a passage by hand to learn how it's written, the Franklin
// method (hints, rebuild, imitate) and a swipe file. Sentences of a passage (for sentence-by-sentence
// listening), how long a passage may be, the entry's Markdown, the swipe file note, telling pasted
// source text apart from your own, and the journal's numbers (streak, passages, words, time).
// Shared by the Reader, the side panel and tests.
// A session lives on its note in Notes (ClipDB, notebook "Copywork") as note.copywork; its passage is
// anchored like a highlight (HighlightModel), so it is found again in a new copy of the text:
// { v, itemId, kind: "book"|"pdf"|"web", title, author, site, url, heading,
//   index, start, endIndex, end, text, prefix, suffix,          // the passage (text: paragraphs joined by "\n")
//   createdAt, writing, hints: [string per sentence], rebuild, topic, imitate,
//   timeMs, days: ["YYYY-MM-DD"], revealed,
//   frameLines: [{ k, frame, text, at }],                       // "Fill the frame": a sentence per frame (also in the swipe file)
//   spot: { marks: [{ start, end, device }], revealed, skipped } } // "Spot": what you named before the X-ray
// `var`: see listen-model.js.
var CopyworkModel = (() => {
  const NOTEBOOK = "Copywork";
  const SWIPE_TITLE = "Swipe file";
  const MAX_WORDS = 300;        // a longer passage (a whole section) is offered trimmed
  const TRIM_WORDS = 220;       // …to about this many words, at a sentence end
  const TYPING_GAP = 60000;     // typing after a longer pause doesn't count the pause as time spent
  const RATES = [0.5, 0.75, 1, 1.25];

  const WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}'’-]|[.,](?=\d))*/gu;
  const countWords = (text) => (String(text || "").match(WORD) || []).length;

  // ── Sentences ──
  // A sentence ends at . ! ? … (closing quotes and brackets go with it) before a space or the end,
  // except after a common abbreviation (Mr., e.g.), an initial (J. K.) or a number's decimal point;
  // a line break (a new paragraph) always ends one. → [[start, end)] within the text, spaces trimmed.
  const ABBREV = new Set(["mr", "mrs", "ms", "dr", "st", "jr", "sr", "vs", "etc", "e.g", "i.e", "u.s", "u.k", "a.m", "p.m", "no", "fig", "prof", "inc", "ltd", "co", "gen", "sen", "rep", "mt", "approx", "dept", "est", "vol", "ch", "cf"]);
  function sentenceSpans(text) {
    const src = String(text || "");
    const out = [];
    const push = (a, b) => {
      while (a < b && /\s/.test(src[a])) a++;
      while (b > a && /\s/.test(src[b - 1])) b--;
      if (b > a) out.push([a, b]);
    };
    let start = 0;
    const ends = /[.!?…]+["'”’)\]]*(?=\s|$)|\n/g;
    let m;
    while ((m = ends.exec(src))) {
      const stop = m.index + m[0].length;
      if (m[0] !== "\n" && m[0][0] === "." && m[0].length === 1) {
        const word = (/([\p{L}.]+)$/u.exec(src.slice(Math.max(start, m.index - 12), m.index)) || [])[1] || "";
        const next = (/^\s+(\S)/.exec(src.slice(stop)) || [])[1] || "";
        // "Mr. Smith", "J. K. Rowling", "e.g. this": not the end of a sentence.
        if (ABBREV.has(word.toLowerCase()) || /^\p{Lu}$/u.test(word) || (next && /\p{Ll}/u.test(next))) continue;
      }
      push(start, m[0] === "\n" ? m.index : stop);
      start = stop;
    }
    push(start, src.length);
    return out;
  }

  // The passage's sentences as places in the item's paragraphs, from its text and where it starts:
  // [{ k, text, from: { index, charIndex }, to: { index, charIndex } }]. Paragraphs are joined by "\n".
  // A character of the passage text → its place in the item's paragraphs { index, charIndex }.
  function placeAt(cw, off) {
    const before = String((cw && cw.text) || "").slice(0, Math.max(0, off));
    const lines = before.split("\n").length - 1;
    if (!lines) return { index: cw.index, charIndex: (cw.start || 0) + before.length };
    return { index: cw.index + lines, charIndex: before.length - before.lastIndexOf("\n") - 1 };
  }
  function sentences(cw) {
    const text = String((cw && cw.text) || "");
    return sentenceSpans(text).map(([a, b], k) => ({ k, text: text.slice(a, b), start: a, end: b, from: placeAt(cw, a), to: placeAt(cw, b) }));
  }
  // The whole passage as a place: where it starts and ends.
  function bounds(cw) {
    const list = sentences(cw);
    if (!list.length) return { from: { index: cw.index, charIndex: cw.start || 0 }, to: { index: cw.endIndex ?? cw.index, charIndex: cw.end || 0 } };
    return { from: list[0].from, to: list[list.length - 1].to };
  }

  // ── How long a passage may be ──
  // A selection in paragraph offsets ({ index, start, endIndex, end }) of `paragraphs`. More than
  // MAX_WORDS words is "long", with a trimmed version ending at a sentence end near TRIM_WORDS words
  // (or at a word, when one sentence runs on). → { words, long, trimmed, trimmedWords }
  function measure(paragraphs, sel, max = MAX_WORDS, trim = TRIM_WORDS) {
    const text = selText(paragraphs, sel);
    const words = countWords(text);
    if (words <= max) return { words, long: false, trimmed: sel, trimmedWords: words };
    let cut = 0;
    for (const [, b] of sentenceSpans(text)) {
      const n = countWords(text.slice(0, b));
      if (n > max) break;
      cut = b;
      if (n >= trim) break;
    }
    if (!cut || countWords(text.slice(0, cut)) > max) {
      let n = 0;
      for (const m of text.matchAll(WORD)) { if (++n === trim) { cut = m.index + m[0].length; break; } }
    }
    return { words, long: true, trimmed: shorten(paragraphs, sel, cut), trimmedWords: countWords(text.slice(0, cut)) };
  }
  // A selection's text (paragraphs joined by "\n").
  function selText(paragraphs, sel) {
    const out = [];
    for (let i = sel.index; i <= sel.endIndex; i++) {
      const p = String((paragraphs || [])[i] || "");
      out.push(p.slice(i === sel.index ? sel.start : 0, i === sel.endIndex ? sel.end : p.length));
    }
    return out.join("\n");
  }
  // The selection cut to its first `chars` characters.
  function shorten(paragraphs, sel, chars) {
    let left = chars;
    for (let i = sel.index; i <= sel.endIndex; i++) {
      const p = String((paragraphs || [])[i] || "");
      const s = i === sel.index ? sel.start : 0, e = i === sel.endIndex ? sel.end : p.length;
      if (left <= e - s) return { ...sel, endIndex: i, end: s + left };
      left -= e - s + 1;
    }
    return sel;
  }
  // One paragraph as a selection.
  const paragraphSel = (paragraphs, i) => ({ index: i, start: 0, endIndex: i, end: String((paragraphs || [])[i] || "").length });
  // A contents entry's section: from its heading's next paragraph to the next entry (headings and
  // empty paragraphs at the ends left out). levels: [[i, level]] (headings). → a selection or null.
  function sectionSel(paragraphs, toc, levels, index) {
    const n = (paragraphs || []).length;
    const heads = new Set((levels || []).map(([i]) => i));
    const next = (toc || []).map((t) => t.index).filter((i) => i > index).sort((a, b) => a - b)[0] ?? n;
    let a = index, b = Math.min(next, n) - 1;
    while (a <= b && (heads.has(a) || !String(paragraphs[a] || "").trim())) a++;
    while (b >= a && (heads.has(b) || !String(paragraphs[b] || "").trim())) b--;
    return a <= b ? { index: a, start: 0, endIndex: b, end: String(paragraphs[b]).length } : null;
  }

  // ── Pasting the source ──
  // Copywork is typing it yourself, so pasting the passage is turned away (gently). A paste counts as
  // the source when, compared without case, quotes or punctuation, it's a run of the passage at least
  // four words long, or most of a longer paste's five-word runs are in it. A word or two is fine.
  const fold = (t) => String(t || "").toLowerCase().normalize("NFKC").replace(/[‘’ʼ]/g, "'").replace(/[^\p{L}\p{N}']+/gu, " ").trim();
  function pastedSource(pasted, source) {
    const p = fold(pasted), s = fold(source);
    if (!p || !s) return false;
    const words = p.split(" ");
    if (words.length < 4 && p.length < 24) return false;
    if (s.includes(p)) return true;
    if (words.length < 8) return false;
    let hits = 0, runs = 0;
    for (let i = 0; i + 5 <= words.length; i++) { runs++; if (s.includes(words.slice(i, i + 5).join(" "))) hits++; }
    return hits / runs >= 0.5;
  }

  // ── The entry ──
  // Where it came from, on one line: "Author · Chapter" for a book, "site · Heading" for an article.
  function sourceLine(cw) {
    const by = cw.kind === "web" ? cw.site || hostOf(cw.url) : cw.author;
    return [by, cw.heading].map(oneLine).filter(Boolean).join(" · ");
  }
  // A link that opens the Reader at the passage (the side panel opens it through Listen).
  function readerLink(base, cw) {
    const c = cw.start ? `&c=${cw.start}` : "";
    return `${base || "reader.html"}?item=${encodeURIComponent(cw.itemId || "")}&p=${cw.index || 0}${c}`;
  }
  // The link's item and place: { itemId, index, charIndex } or null.
  function parseLink(href) {
    const m = /reader\.html\?([^)\s]+)/.exec(String(href || ""));
    if (!m) return null;
    const q = new URLSearchParams(m[1]);
    const itemId = q.get("item");
    return itemId ? { itemId, index: Number(q.get("p")) || 0, charIndex: Number(q.get("c")) || 0 } : null;
  }

  // The note's text, in Notes' Markdown (searchable, and readable in a backup): the source, the
  // passage as a quote, your copy, then the Franklin steps you've started.
  function entryText(cw, link = "", now = Date.now(), locale = "en-US") {
    const lines = [`# Copywork · ${oneLine(cw.title) || "Untitled"}`, ""];
    const meta = [dateLabel(cw.createdAt || now, locale), sourceLine(cw)].filter(Boolean).join(" · ");
    if (meta) lines.push(meta);
    if (link) lines.push(`[Open the passage in the Reader](${link})`);
    lines.push("");
    for (const part of String(cw.text || "").split("\n").map(oneLine).filter(Boolean)) lines.push(`> ${part}`);
    lines.push("", "## My copy", "", ...block(cw.writing));
    const hints = (cw.hints || []).map(oneLine);
    const filled = (cw.frameLines || []).filter((l) => l && oneLine(l.text));
    if (hints.some(Boolean) || String(cw.rebuild || "").trim() || String(cw.imitate || "").trim() || filled.length) {
      lines.push("", "## Franklin method");
      if (hints.some(Boolean)) { lines.push("", "### Hints"); hints.forEach((h, k) => lines.push(`${k + 1}. ${h || "…"}`)); }
      if (String(cw.rebuild || "").trim()) lines.push("", "### Rebuild", "", ...block(cw.rebuild));
      if (String(cw.imitate || "").trim()) lines.push("", `### Imitate${oneLine(cw.topic) ? ` · ${oneLine(cw.topic)}` : ""}`, "", ...block(cw.imitate));
      if (filled.length) { lines.push("", "### Fill the frame", ""); for (const l of filled) lines.push(`- ${oneLine(l.text)} (${oneLine(l.frame)})`); }
    }
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  }
  const block = (t) => { const s = String(t || "").replace(/\r\n?/g, "\n").trim(); return s ? s.split("\n") : ["…"]; };

  // Words you wrote in the session (your copy, the hints, the rebuild, the imitation and filled frames).
  const wordsWritten = (cw) => countWords([cw.writing, ...(cw.hints || []), cw.rebuild, cw.imitate, ...(cw.frameLines || []).map((l) => l && l.text)].join(" "));
  // Time spent: typing time, with long pauses counted as at most TYPING_GAP.
  const addTime = (timeMs, lastAt, now) => (Number(timeMs) || 0) + (lastAt ? Math.min(TYPING_GAP, Math.max(0, now - lastAt)) : 0);
  // A day you practised, once.
  const markDay = (days, now = Date.now()) => { const d = dayKey(now); return (days || []).includes(d) ? days || [] : [...(days || []), d].slice(-400); };

  // ── For "Imitate": the passage's shape, sentence by sentence ──
  // "1. 14 words · question · opens “What”" — so you can write the same shape about something else.
  function skeleton(text) {
    return sentenceSpans(text).map(([a, b], k) => {
      const s = String(text).slice(a, b);
      const n = countWords(s);
      const kind = /\?["'”’)\]]*$/.test(s) ? "question" : /!["'”’)\]]*$/.test(s) ? "exclamation" : n <= 4 ? "fragment" : n >= 25 ? "long sentence" : "statement";
      const first = (s.match(WORD) || [])[0] || "";
      const commas = (s.match(/[,;:—–]/g) || []).length;
      return `${k + 1}. ${n} ${n === 1 ? "word" : "words"} · ${kind}${commas ? ` · ${commas} ${commas === 1 ? "pause" : "pauses"}` : ""}${first ? ` · opens “${first}”` : ""}`;
    });
  }

  // ── The swipe file: a frame library, one note in the Copywork notebook, grouped by device ──
  // # Swipe file
  // ## Antithesis
  //
  // > It was the best of times, it was the worst of times.
  // Frame: It was the [extreme] of [thing], it was the [opposite extreme] of [thing].
  // Two opposites side by side. · [A Tale of Two Cities · Dickens](reader link) · #antithesis
  // My lines:
  // - It was the cheapest of tools, it was the dearest of habits.
  // The Frame and My lines parts are optional: an entry saved before frames existed is the quote and
  // the meta line only, and reads as it always did. Added under its device's heading (made when
  // missing); your own edits to the note are kept.
  function swipeHeader() { return [`# ${SWIPE_TITLE}`, "", "Phrases, structures and word choices saved from Copywork, by type.", ""].join("\n"); }
  function swipeEntry(e) {
    const quote = String(e.quote || e.frame || "").split("\n").map(oneLine).filter(Boolean).map((l) => `> ${l}`);
    const where = oneLine(e.source) || "Source";
    const meta = [oneLine(e.note), e.link ? `[${where.replace(/[[\]]/g, "")}](${e.link})` : where, `#${tagOf(e.device || e.type)}`].filter(Boolean).join(" · ");
    const frame = oneLine(e.frame);
    const lines = (e.lines || []).map(oneLine).filter(Boolean);
    return [...quote, ...(frame ? [`Frame: ${frame}`] : []), meta, ...(lines.length ? ["My lines:", ...lines.map((l) => `- ${l}`)] : [])].join("\n");
  }
  const tagOf = (type) => String(type || "phrase").replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/[^a-z0-9-]/g, "");
  // The same entry: the same quote from the same place, under the same device.
  // (e may be an entry read back with parseSwipe: it has its tag already.)
  const sameEntry = (x, e) => fold(x.quote) === fold(e.quote || e.frame) && (x.link || "") === (e.link || "") && x.tag === (e.tag || tagOf(e.device || e.type));
  // → { text, added }: not added again when it's already there (a frame saved onto an entry that had
  // none is filled in: { added: false, updated: true }).
  function swipeAdd(text, e, label) {
    let src = String(text || "").trim() ? String(text).replace(/\s+$/, "") + "\n" : swipeHeader();
    const entry = swipeEntry(e);
    const found = scanSwipe(src).find((x) => sameEntry(x, e));
    if (found) {
      if (!oneLine(e.frame) || found.frame) return { text: src, added: false };
      const lines = src.split("\n");
      lines.splice(found.at.meta, 0, `Frame: ${oneLine(e.frame)}`);
      return { text: lines.join("\n"), added: false, updated: true };
    }
    const heading = `## ${oneLine(label) || "Saved"}`;
    const lines = src.split("\n");
    const at = lines.findIndex((l) => l.trim().toLowerCase() === heading.toLowerCase());
    if (at < 0) return { text: `${src.replace(/\n*$/, "")}\n\n${heading}\n\n${entry}\n`, added: true };
    let end = at + 1;
    while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++;
    while (end > at + 1 && !lines[end - 1].trim()) end--;
    lines.splice(end, 0, "", entry);
    return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\n*$/, "\n"), added: true };
  }
  // A sentence you wrote with an entry's frame, under its "My lines" (the entry is added first when
  // it isn't in the file yet). → { text, added }
  function swipeAddLine(text, e, line, label) {
    const mine = oneLine(line);
    if (!mine) return { text: String(text || ""), added: false };
    let src = String(text || "");
    let found = scanSwipe(src).find((x) => sameEntry(x, e));
    if (!found) { src = swipeAdd(src, { ...e, lines: [] }, label).text; found = scanSwipe(src).find((x) => sameEntry(x, e)); }
    if (!found) return { text: src, added: false };
    if (found.lines.some((l) => fold(l) === fold(mine))) return { text: src, added: false };
    const lines = src.split("\n");
    if (found.at.head >= 0) lines.splice(found.at.end + 1, 0, `- ${mine}`);
    else lines.splice(found.at.meta + 1, 0, "My lines:", `- ${mine}`);
    return { text: lines.join("\n").replace(/\n*$/, "\n"), added: true };
  }
  // The entries in a swipe file: [{ heading, quote, note, source, link, tag, frame, lines }].
  function parseSwipe(text) { return scanSwipe(text).map(({ at, ...e }) => e); }
  // …with where each one is in the note's lines: at { meta, head ("My lines:" or -1), end (its last line) }.
  function scanSwipe(text) {
    const out = [];
    let heading = "", quote = [], frame = "", cur = null, inLines = false;
    String(text || "").split("\n").forEach((line, n) => {
      const h = /^##\s+(.+)$/.exec(line);
      if (h) { heading = h[1].trim(); quote = []; frame = ""; cur = null; return; }
      if (/^>\s?/.test(line)) { if (!quote.length) frame = ""; quote.push(line.replace(/^>\s?/, "")); cur = null; return; }
      if (quote.length && /^Frame:\s*\S/i.test(line)) { frame = oneLine(line.replace(/^Frame:\s*/i, "")); return; }
      if (quote.length && line.trim()) {
        const tag = (/#([a-z0-9-]+)\s*$/.exec(line) || [])[1] || "";
        const link = /\[([^\]]*)\]\(([^)]+)\)/.exec(line) || [];
        const rest = line.replace(/\s*·?\s*#[a-z0-9-]+\s*$/, "");
        const parts = rest.split(" · ");
        const note = link[0] ? rest.replace(link[0], "").replace(/\s*·\s*$/, "") : parts.slice(0, -1).join(" · ");
        cur = { heading, quote: quote.join("\n"), note: note.trim(), source: link[0] ? link[1] : parts[parts.length - 1] || "", link: link[2] || "", tag, frame, lines: [], at: { meta: n, head: -1, end: n } };
        out.push(cur);
        quote = []; frame = ""; inLines = false;
        return;
      }
      if (!line.trim()) return;
      if (cur && /^my lines:?\s*$/i.test(line.trim())) { inLines = true; cur.at.head = n; cur.at.end = n; return; }
      if (cur && inLines && /^\s*[-*]\s+\S/.test(line)) { cur.lines.push(oneLine(line.replace(/^\s*[-*]\s+/, ""))); cur.at.end = n; return; }
      quote = []; frame = ""; cur = null; inLines = false;
    });
    return out;
  }

  // ── Frames ──
  // A frame is a sentence with its content replaced by named slots: "Not [expected], but [surprise]."
  // → [{ text, slot }] in order (slot: true for "[expected]", its text the role name).
  function frameParts(frame) {
    const src = String(frame || ""), out = [];
    let last = 0;
    for (const m of src.matchAll(/\[([^[\]\n]{1,40})\]/g)) {
      if (m.index > last) out.push({ text: src.slice(last, m.index), slot: false });
      out.push({ text: m[1].trim(), slot: true });
      last = m.index + m[0].length;
    }
    if (last < src.length) out.push({ text: src.slice(last), slot: false });
    return out;
  }
  // A passage's frame covers a run of sentences: { sentence, to? } (to absent = one sentence); a long
  // sentence may have several frames, each for its own stretch (start, end). → [first, last]
  const frameRun = (f) => { const a = Number(f && f.sentence) || 0; const b = Number.isInteger(f && f.to) && f.to >= a ? f.to : a; return [a, b]; };
  // The frames drawn beneath sentence k: those whose run ends there, in reading order.
  const framesEndingAt = (frames, k) => (frames || []).filter((f) => frameRun(f)[1] === k).sort((x, y) => (x.start || 0) - (y.start || 0));
  // "Sentence 3" or "Sentences 2–3".
  const frameRunLabel = (f) => { const [a, b] = frameRun(f); return a === b ? `Sentence ${a + 1}` : `Sentences ${a + 1}–${b + 1}`; };
  const frameSlots = (frame) => frameParts(frame).filter((p) => p.slot).map((p) => p.text);
  const frameKey = (frame) => fold(String(frame || "").replace(/\[([^[\]\n]{1,40})\]/g, " slot "));

  // The frame for today: the same one all day (memo: { day, key } from earlier today), else one you
  // haven't written a line for, then the one least recently used (used: { key: ms }), turning with the
  // day among equals. entries: parseSwipe's. → the entry, or null with no frames saved.
  function dailyFrame(entries, day, memo = null, used = {}) {
    const frames = [];
    const seen = new Set();
    for (const e of entries || []) { const k = frameKey(e.frame); if (e.frame && frameSlots(e.frame).length && !seen.has(k)) { seen.add(k); frames.push(e); } }
    if (!frames.length) return null;
    if (memo && memo.day === day) { const keep = frames.find((e) => frameKey(e.frame) === memo.key); if (keep) return keep; }
    const turn = (e) => { let h = 0x811c9dc5; for (const c of `${day}|${frameKey(e.frame)}`) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h; };
    const rank = (e) => [(e.lines || []).length ? 1 : 0, Number((used || {})[frameKey(e.frame)]) || 0, turn(e)];
    return frames.map((e) => [rank(e), e]).sort(([a], [b]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])[0][1];
  }

  // A selection in a passage widened to whole words (and trimmed of spaces). → [start, end] or null.
  function snapWords(text, start, end) {
    const src = String(text || "");
    let a = Math.max(0, Math.min(start, end)), b = Math.min(src.length, Math.max(start, end));
    while (a < b && /\s/.test(src[a])) a++;
    while (b > a && /\s/.test(src[b - 1])) b--;
    if (a >= b) return null;
    const inWord = (c) => /[\p{L}\p{N}'’-]/u.test(c || "");
    while (a > 0 && inWord(src[a - 1]) && inWord(src[a])) a--;
    while (b < src.length && inWord(src[b]) && inWord(src[b - 1])) b++;
    return [a, b];
  }

  // ── The journal ──
  // From every session: the streak (days in a row with practice, up to today; still alive when you
  // haven't practised yet today), passages copied (sessions with any writing), words written, time
  // spent, and today's count. sessions: note.copywork records.
  function journal(sessions, now = Date.now()) {
    const days = new Set();
    let passages = 0, words = 0, timeMs = 0, today = 0;
    const todayKey = dayKey(now);
    for (const cw of sessions || []) {
      if (!cw) continue;
      for (const d of cw.days || []) days.add(d);
      if (countWords(cw.writing) > 0) passages++;
      words += wordsWritten(cw);
      timeMs += Number(cw.timeMs) || 0;
      if ((cw.days || []).includes(todayKey)) today++;
    }
    let streak = 0;
    let t = new Date(now);
    if (!days.has(dayKey(t))) t.setDate(t.getDate() - 1);
    while (days.has(dayKey(t))) { streak++; t.setDate(t.getDate() - 1); }
    return { streak, passages, words, timeMs, today, sessions: (sessions || []).filter(Boolean).length };
  }
  // "12 min", "1 h 5 min", "under a minute".
  function timeLabel(ms) {
    const m = Math.round((Number(ms) || 0) / 60000);
    if (m < 1) return "under a minute";
    if (m < 60) return `${m} min`;
    return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
  }
  // The Today tab's evening line: "Copywork 2 passages" (nothing when you didn't practise today).
  function todayLabel(j) { return j && j.today ? `Copywork ${j.today} ${j.today === 1 ? "passage" : "passages"}` : ""; }

  function dayKey(ms) { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
  function dateLabel(ms, locale = "en-US") { try { return new Date(ms).toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" }); } catch { return ""; } }
  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();
  function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } }

  return { NOTEBOOK, SWIPE_TITLE, MAX_WORDS, TRIM_WORDS, TYPING_GAP, RATES, countWords, sentenceSpans, placeAt, sentences, bounds, measure, selText, shorten, paragraphSel, sectionSel,
    pastedSource, sourceLine, readerLink, parseLink, entryText, wordsWritten, addTime, markDay, skeleton, swipeHeader, swipeEntry, swipeAdd, swipeAddLine, parseSwipe, tagOf,
    frameParts, frameSlots, frameKey, frameRun, framesEndingAt, frameRunLabel, dailyFrame, snapWords,
    journal, timeLabel, todayLabel, dayKey };
})();
if (typeof module !== "undefined") module.exports = CopyworkModel;
