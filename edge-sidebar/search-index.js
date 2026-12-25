// Research mode's full-text index (pure; used by search-worker.js, the Reader's panes and tests).
// One index per source (a book or a saved article), over its paragraphs: words folded (case,
// accents), stopwords dropped, stemmed (Porter), and kept as postings { stem: [doc, tf, doc, tf, …] }
// with each paragraph's length. Searching is BM25 across the sources together (one IDF for all of
// them), with a boost for the exact phrase of a multi-word term, for paragraphs that match every
// part of a two-part question ("practice -> talent"), and for a match in the section's heading.
// It only finds and ranks passages; it never says anything about them.
// `var`: see listen-model.js.
var SearchIndex = (() => {
  const VERSION = 1;
  const K1 = 1.2, B = 0.75;
  const STOP = new Set(("a about above after again against all am an and any are aren't as at be because been before being below between both but by " +
    "can can't cannot could couldn't did didn't do does doesn't doing don't down during each few for from further had hadn't has hasn't have haven't " +
    "having he he'd he'll he's her here here's hers herself him himself his how how's i i'd i'll i'm i've if in into is isn't it it's its itself " +
    "let's me more most mustn't my myself no nor not of off on once only or other ought our ours ourselves out over own same shan't she she'd " +
    "she'll she's should shouldn't so some such than that that's the their theirs them themselves then there there's these they they'd they'll " +
    "they're they've this those through to too under until up very was wasn't we we'd we'll we're we've were weren't what what's when when's " +
    "where where's which while who who's whom why why's will with won't would wouldn't you you'd you'll you're you've your yours yourself " +
    "yourselves also may might must shall upon yet one ones us still even much many well just like see said say says").split(" "));
  const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;
  const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[đĐ]/g, "d").toLowerCase();

  // ── Porter stemmer (M. F. Porter, 1980), with a small cache ──
  const cache = new Map();
  const isCons = (w, i) => {
    const c = w[i];
    if ("aeiou".includes(c)) return false;
    if (c === "y") return i === 0 ? true : !isCons(w, i - 1);
    return true;
  };
  // m: the number of vowel-consonant sequences in w[0..j].
  function measure(w, j) {
    let n = 0, i = 0;
    while (i <= j && isCons(w, i)) i++;
    while (i <= j) {
      while (i <= j && !isCons(w, i)) i++;
      if (i > j) break;
      n++;
      while (i <= j && isCons(w, i)) i++;
    }
    return n;
  }
  const hasVowel = (w, j) => { for (let i = 0; i <= j; i++) if (!isCons(w, i)) return true; return false; };
  const doubleC = (w, j) => j >= 1 && w[j] === w[j - 1] && isCons(w, j);
  const cvc = (w, j) => j >= 2 && isCons(w, j) && !isCons(w, j - 1) && isCons(w, j - 2) && !"wxy".includes(w[j]);
  // Replace suffix s by r when the stem before it has measure > m.
  function swap(w, s, r, m) {
    if (!w.endsWith(s)) return null;
    const stem = w.slice(0, w.length - s.length);
    return measure(stem, stem.length - 1) > m ? stem + r : w;
  }
  const STEP2 = [["ational", "ate"], ["tional", "tion"], ["enci", "ence"], ["anci", "ance"], ["izer", "ize"], ["bli", "ble"], ["alli", "al"], ["entli", "ent"],
    ["eli", "e"], ["ousli", "ous"], ["ization", "ize"], ["ation", "ate"], ["ator", "ate"], ["alism", "al"], ["iveness", "ive"], ["fulness", "ful"],
    ["ousness", "ous"], ["aliti", "al"], ["iviti", "ive"], ["biliti", "ble"], ["logi", "log"]];
  const STEP3 = [["icate", "ic"], ["ative", ""], ["alize", "al"], ["iciti", "ic"], ["ical", "ic"], ["ful", ""], ["ness", ""]];
  const STEP4 = ["al", "ance", "ence", "er", "ic", "able", "ible", "ant", "ement", "ment", "ent", "ion", "ou", "ism", "ate", "iti", "ous", "ive", "ize"];
  function porter(word) {
    let w = word;
    if (w.length <= 2) return w;
    // 1a
    if (w.endsWith("sses")) w = w.slice(0, -2);
    else if (w.endsWith("ies")) w = w.slice(0, -2);
    else if (w.endsWith("ss")) { /* keep */ }
    else if (w.endsWith("s")) w = w.slice(0, -1);
    // 1b
    let extra = false;
    if (w.endsWith("eed")) { if (measure(w, w.length - 4) > 0) w = w.slice(0, -1); }
    else if (w.endsWith("ed") && hasVowel(w, w.length - 3)) { w = w.slice(0, -2); extra = true; }
    else if (w.endsWith("ing") && hasVowel(w, w.length - 4)) { w = w.slice(0, -3); extra = true; }
    if (extra) {
      if (/(at|bl|iz)$/.test(w)) w += "e";
      else if (doubleC(w, w.length - 1) && !/[lsz]$/.test(w)) w = w.slice(0, -1);
      else if (measure(w, w.length - 1) === 1 && cvc(w, w.length - 1)) w += "e";
    }
    // 1c
    if (w.endsWith("y") && hasVowel(w, w.length - 2)) w = w.slice(0, -1) + "i";
    // 2, 3
    for (const [s, r] of STEP2) if (w.endsWith(s)) { w = swap(w, s, r, 0); break; }
    for (const [s, r] of STEP3) if (w.endsWith(s)) { w = swap(w, s, r, 0); break; }
    // 4
    for (const s of STEP4) {
      if (!w.endsWith(s)) continue;
      const stem = w.slice(0, w.length - s.length);
      if (measure(stem, stem.length - 1) > 1 && (s !== "ion" || /[st]$/.test(stem))) w = stem;
      break;
    }
    // 5
    if (w.endsWith("e")) {
      const stem = w.slice(0, -1), m = measure(stem, stem.length - 1);
      if (m > 1 || (m === 1 && !cvc(stem, stem.length - 1))) w = stem;
    }
    if (w.endsWith("ll") && measure(w, w.length - 1) > 1) w = w.slice(0, -1);
    return w;
  }
  // A folded word's stem ("practising" → "practis", "connected" → "connect"). Not English-only
  // words (digits, non-Latin letters) are kept as they are.
  function stem(word) {
    const w = fold(word).replace(/['’]s$/, "").replace(/['’]/g, "");
    let s = cache.get(w);
    if (s !== undefined) return s;
    s = /^[a-z]+$/.test(w) ? porter(w) : w;
    if (cache.size > 60000) cache.clear();
    cache.set(w, s);
    return s;
  }
  const isStop = (word) => STOP.has(fold(word).replace(/’/g, "'"));

  // The words of a text with their places: [{ stem, start, end, word }] (stopwords left out
  // unless keepStop). Positions are in the text as given.
  function tokens(text, keepStop = false) {
    const out = [];
    const s = String(text || "");
    WORD.lastIndex = 0;
    for (let m; (m = WORD.exec(s));) {
      const word = m[0];
      if (!keepStop && (isStop(word) || (word.length < 2 && !/\d/.test(word)))) continue;
      out.push({ stem: stem(word), start: m.index, end: m.index + word.length, word });
    }
    return out;
  }
  // The stems of a term or question ("deliberate practice" → ["deliber", "practic"]).
  const stems = (text) => tokens(text).map((t) => t.stem);

  // A quick fingerprint of a text (FNV-1a over the paragraphs and their count).
  function hash(paragraphs) {
    let h = 0x811c9dc5;
    const list = paragraphs || [];
    for (const p of list) {
      const s = String(p || "");
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
      h ^= 10; h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `${list.length}:${h.toString(16)}`;
  }

  // ── Building ──
  // source: { id, paragraphs }. → { v, id, hash, n, lens, avg, terms, forms, total } (plain data, so
  // it can be kept in IndexedDB). forms: the most common written form of each stem (for lists).
  function build(source) {
    const paragraphs = source.paragraphs || [];
    const terms = Object.create(null), formCounts = Object.create(null);
    const lens = new Array(paragraphs.length);
    let total = 0;
    for (let d = 0; d < paragraphs.length; d++) {
      const toks = tokens(paragraphs[d]);
      lens[d] = toks.length;
      total += toks.length;
      const tf = new Map();
      for (const t of toks) {
        tf.set(t.stem, (tf.get(t.stem) || 0) + 1);
        const f = formCounts[t.stem] || (formCounts[t.stem] = Object.create(null));
        const key = t.word.toLowerCase() === t.word ? t.word : /^[A-Z][a-z]/.test(t.word) ? t.word : t.word.toLowerCase();
        f[key] = (f[key] || 0) + 1;
      }
      for (const [s, n] of tf) (terms[s] || (terms[s] = [])).push(d, n);
    }
    const forms = Object.create(null);
    for (const s in formCounts) {
      let best = "", bestN = -1;
      for (const [f, n] of Object.entries(formCounts[s])) {
        // Lower case wins a tie ("Practice" at sentence starts, "practice" elsewhere).
        const score = n + (f === f.toLowerCase() ? 0.5 : 0);
        if (score > bestN) { best = f; bestN = score; }
      }
      // A word written in lower case at least a third of the time is shown in lower case.
      const lower = best.toLowerCase();
      forms[s] = best !== lower && (formCounts[s][lower] || 0) * 3 >= Object.values(formCounts[s]).reduce((a, b) => a + b, 0) ? lower : best;
    }
    return { v: VERSION, id: source.id, hash: source.hash || hash(paragraphs), n: paragraphs.length, lens, avg: paragraphs.length ? total / paragraphs.length : 0, total, terms, forms };
  }
  // How often a stem occurs in a source, and in how many paragraphs.
  function countOf(index, s) {
    const p = index.terms[s];
    if (!p) return { tf: 0, df: 0 };
    let tf = 0;
    for (let i = 1; i < p.length; i += 2) tf += p[i];
    return { tf, df: p.length / 2 };
  }

  // ── Scopes: paragraph ranges [[start, end)] (sorted, merged), e.g. a project source's chapters ──
  // Ranges as given, tidied: whole numbers, start < end, sorted, overlaps merged; null when none.
  function cleanRanges(ranges) {
    const list = (Array.isArray(ranges) ? ranges : []).map((r) => [Math.max(0, Math.floor(Number(r && r[0]) || 0)), Math.floor(Number(r && r[1]) || 0)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
    const out = [];
    for (const r of list) { const last = out[out.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push(r); }
    return out.length ? out : null;
  }
  // Whether paragraph d is in the ranges (binary search; no ranges: everything is in).
  function inRanges(ranges, d) {
    if (!ranges) return true;
    let lo = 0, hi = ranges.length - 1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; const [a, b] = ranges[mid]; if (d < a) hi = mid - 1; else if (d >= b) lo = mid + 1; else return true; }
    return false;
  }
  // How many paragraphs the ranges hold (of n).
  const rangesSize = (ranges, n) => (ranges ? ranges.reduce((a, [s, e]) => a + Math.max(0, Math.min(e, n) - Math.min(s, n)), 0) : n);

  // ── Searching ──
  // query: { groups: [{ alts: ["practice", "deliberate practice"], perSource: { id: ["10,000 hours"] }, weight }], hints: ["connect"] }
  //   groups: the things asked about (one per {a}/{b}, or per content word of a plain question);
  //   a group matches a paragraph through any of its alternatives (the best one counts).
  //   hints: words the question's form suggests ("define", "because"…), weighted lightly.
  // indexes: [index]; opts: { text(id, doc) → paragraph text (for phrases), sections(id) → [{ index, title }]
  //   sorted (for heading context), perSource: results kept per source (default 12), sources: ids to search,
  //   ranges: { id: [[start, end)] } — a source's scope: only its paragraphs there are scored (the index
  //   stays whole; nothing is re-indexed) }
  // → { bySource: { id: [hit] }, all: [hit] }; hit: { id, index, score, groups: matched group count }.
  function search(indexes, query, opts = {}) {
    const list = (indexes || []).filter((x) => x && (!opts.sources || opts.sources.includes(x.id)));
    const scopes = new Map(list.map((x) => [x.id, cleanRanges(opts.ranges && opts.ranges[x.id])]));
    const N = list.reduce((a, x) => a + x.n, 0) || 1;
    const dfAll = new Map();
    const df = (s) => { if (!dfAll.has(s)) dfAll.set(s, list.reduce((a, x) => a + (x.terms[s] ? x.terms[s].length / 2 : 0), 0)); return dfAll.get(s); };
    const idf = (s) => { const n = df(s); return n ? Math.log(1 + (N - n + 0.5) / (n + 0.5)) : 0; };
    const groups = (query && query.groups || []).filter((g) => g && ((g.alts || []).some((a) => stems(a).length) || Object.keys(g.perSource || {}).length));
    const hints = [...new Set((query && query.hints || []).flatMap(stems))];
    const keep = opts.perSource || 12;
    const bySource = {}, all = [];
    for (const index of list) {
      const avg = index.avg || 1;
      const bm = (s, d, tf) => { const len = index.lens[d] || 0; return idf(s) * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * len / avg)); };
      const scope = scopes.get(index.id);
      const termScores = (s) => { const out = new Map(); const p = index.terms[s]; if (p) for (let i = 0; i < p.length; i += 2) if (!scope || inRanges(scope, p[i])) out.set(p[i], bm(s, p[i], p[i + 1])); return out; };
      const docScore = new Map(), docGroups = new Map();
      const sections = opts.sections ? opts.sections(index.id) || [] : [];
      groups.forEach((g) => {
        const alts = [...(g.alts || []), ...((g.perSource || {})[index.id] || [])].map((a) => ({ text: a, st: stems(a) })).filter((a) => a.st.length);
        const best = new Map();
        for (const alt of alts) {
          // A multi-word term: every word must be there; the exact phrase counts double.
          const per = alt.st.map(termScores);
          const [first, ...rest] = per;
          for (const [d, v] of first) {
            if (!rest.every((m) => m.has(d))) continue;
            let score = v + rest.reduce((a, m) => a + m.get(d), 0);
            if (alt.st.length > 1 && opts.text) {
              const t = opts.text(index.id, d);
              if (t && hasPhrase(t, alt.st)) score *= 2;
              else score *= 0.6;
            }
            if (!best.has(d) || best.get(d) < score) best.set(d, score);
          }
          // Heading context: the term in the section's title lifts its paragraphs a little.
          if (sections.length) {
            sections.forEach((sct, k) => {
              const head = stems(sct.title);
              if (!alt.st.every((s) => head.includes(s))) return;
              const end = (sections[k + 1] || { index: Infinity }).index;
              const lift = 0.25 * alt.st.reduce((a, s) => a + idf(s), 0);
              for (const [d, v] of best) if (d >= sct.index && d < end) best.set(d, v + lift);
            });
          }
        }
        const w = g.weight || 1;
        for (const [d, v] of best) {
          docScore.set(d, (docScore.get(d) || 0) + v * w);
          docGroups.set(d, (docGroups.get(d) || 0) + 1);
        }
      });
      if (hints.length) {
        for (const s of hints) {
          const m = termScores(s);
          for (const [d, v] of m) if (docScore.has(d)) docScore.set(d, docScore.get(d) + 0.3 * v);
        }
      }
      const hits = [];
      for (const [d, v] of docScore) {
        let score = v;
        const matched = docGroups.get(d) || 0;
        if (groups.length > 1) score *= matched >= groups.length ? 1 + 0.6 * (groups.length - 1) : 1;
        const len = index.lens[d] || 0;
        if (len < 6) score *= (len + 1) / 8; // a heading or a one-liner: rarely the passage to read
        hits.push({ id: index.id, index: d, score, groups: matched });
      }
      hits.sort((a, b) => b.score - a.score || a.index - b.index);
      bySource[index.id] = hits.slice(0, keep);
      all.push(...bySource[index.id]);
    }
    all.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id) || a.index - b.index);
    return { bySource, all };
  }
  // Whether the stems occur next to each other (stopwords between them are allowed: "practice of medicine").
  function hasPhrase(text, st) {
    const toks = tokens(text, true);
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].stem !== st[0]) continue;
      let k = 1, j = i + 1, gap = 0;
      while (k < st.length && j < toks.length && gap <= 2) {
        if (toks[j].stem === st[k]) { k++; gap = 0; } else if (isStop(toks[j].word)) gap++; else break;
        j++;
      }
      if (k === st.length) return true;
    }
    return false;
  }

  // Where words of a query occur in a paragraph: [[start, end]] sorted (for marking them).
  function marks(text, query) {
    const want = new Set();
    for (const g of (query && query.groups) || []) for (const a of [...(g.alts || []), ...Object.values(g.perSource || {}).flat()]) for (const s of stems(a)) want.add(s);
    const out = [];
    for (const t of tokens(text)) if (want.has(t.stem)) out.push([t.start, t.end]);
    return out;
  }
  // Every place a term (one word or a phrase) occurs in these paragraphs: [{ index, start, end }]
  // (only within `ranges` when given: a scope).
  function occurrences(paragraphs, term, limit = 2000, ranges = null) {
    const st = stems(term);
    const out = [];
    if (!st.length) return out;
    const scope = cleanRanges(ranges);
    for (let d = 0; d < (paragraphs || []).length && out.length < limit; d++) {
      const text = paragraphs[d];
      if (!text || (scope && !inRanges(scope, d))) continue;
      const toks = tokens(text, true);
      for (let i = 0; i < toks.length; i++) {
        if (toks[i].stem !== st[0] || isStop(toks[i].word) && st.length === 1 && !isStop(term)) continue;
        let k = 1, j = i + 1, gap = 0, end = toks[i].end;
        while (k < st.length && j < toks.length && gap <= 2) {
          if (toks[j].stem === st[k]) { k++; gap = 0; end = toks[j].end; } else if (isStop(toks[j].word)) gap++; else break;
          j++;
        }
        if (k === st.length) { out.push({ index: d, start: toks[i].start, end }); i = j - 1; }
      }
    }
    return out;
  }

  // A short quote around the first match: the paragraph cut to about `max` characters at word edges.
  function snippet(text, spans, max = 240) {
    const s = String(text || "").replace(/\s+/g, " ");
    if (s.length <= max) return s;
    const at = spans && spans.length ? spans[0][0] : 0;
    let a = Math.max(0, at - Math.floor(max / 3));
    let b = Math.min(s.length, a + max);
    a = Math.max(0, b - max);
    if (a > 0) { const sp = s.indexOf(" ", a); if (sp > 0 && sp < at) a = sp + 1; }
    if (b < s.length) { const sp = s.lastIndexOf(" ", b); if (sp > at) b = sp; }
    return `${a > 0 ? "…" : ""}${s.slice(a, b)}${b < s.length ? "…" : ""}`;
  }

  return { VERSION, STOP, fold, stem, porter, isStop, tokens, stems, hash, build, countOf, cleanRanges, inRanges, rangesSize, search, hasPhrase, marks, occurrences, snippet };
})();
if (typeof module !== "undefined") module.exports = SearchIndex;
