// Inspection (pre-reading) for research mode: what a source is about, for your own skimming, with
// no summaries. Pure; used by search-worker.js and tests.
//   keywords: distinctive words (how much more often this source uses them than your other books,
//     Dunning's log-likelihood), key phrases (two- and three-word runs that recur), and names
//     (capitalised runs), each with its count and the chapters it clusters in;
//   structure: the contents with each chapter's length in words.
// `var`: see listen-model.js.
var KeywordsModel = (() => {
  const SI = typeof SearchIndex !== "undefined" ? SearchIndex : require("./search-index.js");

  // The section (contents entry) each paragraph is in: toc sorted by index → [{ index, title, level }].
  function sectionsOf(toc, n) {
    const list = (toc || []).filter((t) => t && Number.isFinite(t.index) && t.index >= 0 && t.index < Math.max(1, n)).slice().sort((a, b) => a.index - b.index);
    return list.length ? list : [{ index: 0, title: "Whole text", level: 1 }];
  }
  function sectionAt(sections, d) {
    let lo = 0, hi = sections.length - 1, at = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (sections[mid].index <= d) { at = mid; lo = mid + 1; } else hi = mid - 1; }
    return at;
  }
  // Where a set of paragraphs clusters: the sections with the most of them, [{ title, index, count }].
  function clusters(docs, sections, top = 3) {
    const counts = new Map();
    for (const d of docs) { const s = sectionAt(sections, d); counts.set(s, (counts.get(s) || 0) + 1); }
    return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, top).map(([s, count]) => ({ title: sections[s].title, index: sections[s].index, count }));
  }

  // Dunning's G² for a word seen a times in n words here, and b times in m words elsewhere.
  function g2(a, n, b, m) {
    const e1 = n * (a + b) / (n + m), e2 = m * (a + b) / (n + m);
    const t = (x, e) => (x > 0 ? x * Math.log(x / e) : 0);
    return 2 * (t(a, e1) + t(b, e2));
  }

  // background: { total, counts: { stem: tf } } from your other sources (or null).
  function background(indexes, exceptId) {
    const counts = Object.create(null);
    let total = 0;
    for (const x of indexes || []) {
      if (!x || x.id === exceptId) continue;
      total += x.total || 0;
      for (const s in x.terms) { const p = x.terms[s]; let tf = 0; for (let i = 1; i < p.length; i += 2) tf += p[i]; counts[s] = (counts[s] || 0) + tf; }
    }
    return total ? { total, counts } : null;
  }

  // Distinctive single words: [{ term, stem, kind: "word", count, score, docs }].
  function words(index, bg, limit = 40) {
    const out = [];
    const n = index.total || 1;
    for (const s in index.terms) {
      if (s.length < 3 || /^\d+$/.test(s)) continue;
      const p = index.terms[s];
      let tf = 0;
      for (let i = 1; i < p.length; i += 2) tf += p[i];
      if (tf < 3) continue;
      let score;
      if (bg) {
        const b = bg.counts[s] || 0;
        if (tf / n <= b / bg.total) continue; // not used more here than elsewhere
        score = g2(tf, n, b, bg.total);
      } else {
        // No other sources yet: frequent words spread over many paragraphs.
        score = tf * Math.log(1 + index.n / (p.length / 2)) * Math.log(1 + p.length / 2);
      }
      out.push({ stem: s, tf, score, p });
    }
    out.sort((a, b) => b.score - a.score || a.stem.localeCompare(b.stem));
    return out.slice(0, limit).map((w) => {
      const docs = [];
      for (let i = 0; i < w.p.length; i += 2) docs.push(w.p[i]);
      return { term: index.forms[w.stem] || w.stem, stem: w.stem, kind: "word", count: w.tf, score: w.score, docs };
    });
  }

  // Key phrases: runs of 2–3 content words with nothing else between them, seen 3 times or more
  // (twice in a short text). A pair that only ever appears inside a longer phrase is left out.
  function phrases(paragraphs, limit = 25) {
    const grams = new Map();
    const add = (key, form, d) => {
      let g = grams.get(key);
      if (!g) grams.set(key, (g = { key, forms: new Map(), count: 0, docs: new Set() }));
      g.count++;
      g.docs.add(d);
      g.forms.set(form, (g.forms.get(form) || 0) + 1);
    };
    (paragraphs || []).forEach((text, d) => {
      const all = SI.tokens(text, true);
      let run = [];
      const flush = () => {
        for (let i = 0; i < run.length; i++) {
          for (const len of [2, 3]) {
            if (i + len > run.length) continue;
            const part = run.slice(i, i + len);
            if (part.some((t) => t.stem.length < 3 || /^\d+$/.test(t.stem))) continue;
            add(part.map((t) => t.stem).join(" "), text.slice(part[0].start, part[len - 1].end).replace(/\s+/g, " "), d);
          }
        }
        run = [];
      };
      for (let i = 0; i < all.length; i++) {
        const t = all[i];
        const gap = run.length ? text.slice(run[run.length - 1].end, t.start) : " ";
        if (SI.isStop(t.word) || !/^[\s-]+$/.test(gap)) { flush(); if (SI.isStop(t.word)) continue; }
        run.push(t);
      }
      flush();
    });
    const min = (paragraphs || []).length < 60 ? 2 : 3;
    const list = [...grams.values()].filter((g) => g.count >= min);
    const tri = list.filter((g) => g.key.split(" ").length === 3);
    const kept = list.filter((g) => g.key.split(" ").length === 3 || !tri.some((t) => t.key.includes(g.key) && t.count >= g.count * 0.7));
    return kept.map((g) => {
      let form = "", best = -1;
      for (const [f, c] of g.forms) { const score = c + (f === f.toLowerCase() ? 0.5 : 0); if (score > best) { best = score; form = f; } }
      const len = g.key.split(" ").length;
      return { term: form.toLowerCase() === form || /[A-Z].*[A-Z]/.test(form) ? form : form.toLowerCase(), stem: g.key, kind: "phrase", count: g.count, score: g.count * (1 + Math.log(g.count)) * (len === 3 ? 1.3 : 1), docs: [...g.docs] };
    }).sort((a, b) => b.score - a.score || a.term.localeCompare(b.term)).slice(0, limit);
  }

  // Names: runs of capitalised words ("Anders Ericsson", "Berlin Academy of Music"), seen 3 times
  // or more. A lone capitalised word only counts where it isn't the first word of a sentence, and
  // not when it's a common word written in lower case elsewhere.
  function names(paragraphs, limit = 25) {
    const found = new Map(), lower = new Set();
    const RUN = /\b[\p{Lu}][\p{L}'’-]+(?:\s+(?:(?:of|de|van|von|the|da|di|le|la)\s+)?[\p{Lu}][\p{L}'’-]+){0,3}/gu;
    (paragraphs || []).forEach((text, d) => {
      const s = String(text || "");
      for (const m of s.matchAll(/\b[\p{Ll}][\p{L}'’-]+/gu)) lower.add(m[0]);
      for (const m of s.matchAll(RUN)) {
        let name = m[0].replace(/['’]s$/, "");
        const before = s.slice(Math.max(0, m.index - 3), m.index);
        const starts = m.index === 0 || /[.!?:"“”]\s*$/.test(before);
        const parts = name.split(/\s+/);
        if (starts && SI.isStop(parts[0])) { parts.shift(); name = parts.join(" "); }
        if (!name || SI.isStop(name) || name.length < 3) continue;
        const single = parts.length === 1;
        const entry = found.get(name) || { name, count: 0, mid: 0, docs: new Set() };
        entry.count++;
        if (!starts) entry.mid++;
        entry.docs.add(d);
        entry.single = single;
        found.set(name, entry);
      }
    });
    const min = (paragraphs || []).length < 60 ? 2 : 3;
    return [...found.values()]
      .filter((e) => e.count >= min && (!e.single || (e.mid > 0 && !lower.has(e.name.toLowerCase()))))
      .map((e) => ({ term: e.name, stem: SI.stems(e.name).join(" "), kind: "name", count: e.count, score: e.count * (e.single ? 1 : 1.4), docs: [...e.docs] }))
      .sort((a, b) => b.score - a.score || a.term.localeCompare(b.term)).slice(0, limit);
  }

  // The keyword list for a source: words, phrases and names, each with where it clusters.
  // source: { paragraphs, toc }; index: SearchIndex.build of it; bg: background(...) or null.
  function inspect(source, index, bg, opts = {}) {
    const sections = sectionsOf(source.toc, (source.paragraphs || []).length);
    const withPlaces = (list) => list.map(({ docs, ...k }) => ({ ...k, paragraphs: docs.length, sections: clusters(docs, sections) }));
    return {
      words: withPlaces(words(index, bg, opts.words || 40)),
      phrases: withPlaces(phrases(source.paragraphs, opts.phrases || 25)),
      names: withPlaces(names(source.paragraphs, opts.names || 25)),
      background: !!bg,
    };
  }

  // ── A scope (some chapters): its keywords against the rest of the same book ──
  // The paragraphs inside the ranges, and the rest; each keeps every place (the others left empty).
  function splitScope(paragraphs, ranges) {
    const r = SI.cleanRanges(ranges);
    const list = paragraphs || [];
    return { part: list.map((p, i) => (SI.inRanges(r, i) ? p : "")), rest: list.map((p, i) => (SI.inRanges(r, i) ? "" : p)) };
  }
  // source: { id, paragraphs, toc }; fallback: a background to use when the scope is the whole text.
  function inspectScope(source, ranges, fallback = null, opts = {}) {
    const { part, rest } = splitScope(source.paragraphs, ranges);
    const index = SI.build({ id: `${source.id || "x"}#scope`, paragraphs: part });
    const bg = background([SI.build({ id: `${source.id || "x"}#rest`, paragraphs: rest })]) || fallback;
    return { ...inspect({ paragraphs: part, toc: source.toc }, index, bg, opts), scoped: true };
  }

  // The contents with each part's length: [{ title, level, index, words, share }] (share of the whole, 0–1).
  function structure(toc, paragraphs) {
    const n = (paragraphs || []).length;
    const counts = (paragraphs || []).map((p) => (String(p || "").match(/\S+/g) || []).length);
    const total = counts.reduce((a, b) => a + b, 0) || 1;
    const list = (toc || []).filter((t) => t && Number.isFinite(t.index) && t.index >= 0 && t.index < n).slice().sort((a, b) => a.index - b.index);
    if (!list.length) return [{ title: "Whole text", level: 1, index: 0, words: total, share: 1 }];
    // A part runs to the next entry at its level or above (a chapter includes its sections).
    return list.map((t, k) => {
      const level = t.level || 1;
      const next = list.slice(k + 1).find((x) => (x.level || 1) <= level);
      const end = next ? next.index : n;
      let words = 0;
      for (let i = t.index; i < end; i++) words += counts[i];
      return { title: String(t.title || "").trim() || "Untitled", level, index: t.index, words, share: words / total };
    });
  }

  return { sectionsOf, sectionAt, clusters, g2, background, words, phrases, names, inspect, splitScope, inspectScope, structure };
})();
if (typeof module !== "undefined") module.exports = KeywordsModel;
