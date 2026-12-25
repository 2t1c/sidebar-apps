// Research mode's meaning search (pure; used by search-worker.js, syntopicon.js and tests). Passages
// are found by what they are about as well as by their words: each paragraph has a meaning vector
// (computed on this Mac by the native helper, Apple's NaturalLanguage framework), the question gets
// one too, and the closest paragraphs are fused with the keyword (BM25) ranking by reciprocal rank.
// Related words widen the keyword side: chosen by a cheap AI model when an OpenRouter key is saved
// (shown as chips you can remove), otherwise taken from the books themselves (words that recur in the
// closest passages). It only finds and ranks passages; it never answers or sums anything up.
//   Vectors: length 1, kept as Int8 with one Float32 scale each (dim + 4 bytes a paragraph), one
//   record per source and model, versioned by the text's fingerprint.
// `var`: see listen-model.js.
var SemanticModel = (() => {
  const VERSION = 1;
  const WORD_BATCH = 600;        // words per message to the helper (its replies stay under 1 MB)
  const RRF_K = 60;
  const SEM_TOP = 120;           // meaning hits taken into the fusion
  const MIN_TOKENS = 5;          // shorter paragraphs (headings, captions, "• • •") aren't meaning hits on their own
  const MAX_TERMS = 10;          // related words at most
  const MAX_WHY = 6;             // words in the "why it's here" line
  const COMMON = 0.1;            // a word in more than this share of the paragraphs doesn't search
  const REL_WEIGHT = { chosen: 0.5, local: 0.35 }; // related words' list in the fusion (× the words' weight)
  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const SI = () => (typeof SearchIndex !== "undefined" ? SearchIndex : require("./search-index.js"));

  // ── Vectors ──
  function normalize(v) {
    let s = 0;
    for (let i = 0; i < v.length; i++) s += v[i] * v[i];
    const out = new Float32Array(v.length);
    if (!(s > 0) || !Number.isFinite(s)) return out;
    const k = 1 / Math.sqrt(s);
    for (let i = 0; i < v.length; i++) out[i] = v[i] * k;
    return out;
  }
  // count vectors of `dim` floats (flat) → { q: Int8Array(count·dim), s: Float32Array(count) }: each
  // vector scaled so its largest part is ±127. An all-zero vector (no meaning) gets scale 0.
  function quantize(flat, dim) {
    const count = Math.floor(flat.length / dim);
    const q = new Int8Array(count * dim), s = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      let max = 0;
      for (let i = 0; i < dim; i++) { const a = Math.abs(flat[k * dim + i]); if (a > max) max = a; }
      if (!(max > 0)) continue;
      const scale = max / 127;
      s[k] = scale;
      for (let i = 0; i < dim; i++) q[k * dim + i] = Math.max(-127, Math.min(127, Math.round(flat[k * dim + i] / scale)));
    }
    return { q, s };
  }
  // A quantized vector back to floats (tests, averaging).
  function dequantize(q, s, k, dim) {
    const out = new Float32Array(dim);
    for (let i = 0; i < dim; i++) out[i] = q[k * dim + i] * s[k];
    return out;
  }
  // The cosine of a unit float vector with stored vector k (its own length is about 1 after rounding,
  // so it's divided out for exactness).
  function cosineAt(vec, q, s, k, dim) {
    if (!s[k]) return 0;
    let dot = 0, nn = 0;
    const o = k * dim;
    for (let i = 0; i < dim; i++) { const x = q[o + i]; dot += vec[i] * x; nn += x * x; }
    return nn ? dot / Math.sqrt(nn) : 0;
  }
  function cosine(a, b) {
    let d = 0, x = 0, y = 0;
    for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
    return x && y ? d / Math.sqrt(x * y) : 0;
  }
  // Base64 of little-endian Float32s (the helper's reply) → Float32Array.
  function fromBase64(b64) {
    const bin = typeof atob === "function" ? atob(b64) : Buffer.from(b64, "base64").toString("binary");
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Float32Array(bytes.buffer, 0, bytes.length >> 2);
  }

  // ── A source's vectors, from its words' vectors ──
  // The meaning model is Apple's word embedding (NLEmbedding.wordEmbedding, through the helper): a
  // paragraph's vector is the average of its words' vectors, each weighted by how rare the word is
  // in the source (idf), then the source's average paragraph is taken away (what every paragraph of
  // this book shares says nothing about any one of them). Measured on a real book it finds far more
  // than the sentence or contextual models (see the semantic-search report).
  // The source's distinct words (lower case, no digits, stopwords and 1–2 letter words left out).
  function vocabulary(paragraphs) {
    const S = SI(), out = new Set();
    for (const p of paragraphs || []) for (const t of S.tokens(p)) { const w = t.word.toLowerCase().replace(/[’']s$/, ""); if (w.length > 2 && !/\d/.test(w)) out.add(w); }
    return [...out];
  }
  // How rare each stem is in a source: idf(stem) from its SearchIndex index.
  const idfOf = (index) => { const N = (index && index.n) || 1; return (s) => { const p = index && index.terms[s]; const df = p ? p.length / 2 : 0; return Math.log(1 + N / (df + 1)); }; };
  // Σ idf(word) · vector(word) over the words of a text, of length 1 (zeros when no word is known).
  // lexicon: Map word → Float32Array (unit); weight(word) → extra weight (default 1).
  function bagVector(text, lexicon, idf, dim, weight = null) {
    const S = SI(), v = new Float32Array(dim);
    let any = false;
    for (const t of S.tokens(text)) {
      const w = t.word.toLowerCase().replace(/[’']s$/, "");
      const u = lexicon.get(w);
      if (!u) continue;
      const k = idf(t.stem) * (weight ? weight(w) : 1);
      for (let i = 0; i < dim; i++) v[i] += k * u[i];
      any = true;
    }
    return any ? normalize(v) : v;
  }
  // Takes `mean` away from a unit vector and makes it unit again (a zero vector stays zero).
  function center(v, mean) {
    let s = 0;
    for (let i = 0; i < v.length; i++) s += v[i] * v[i];
    if (!s) return v;
    const out = new Float32Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = v[i] - mean[i];
    return normalize(out);
  }
  // paragraphs + their source's index + the lexicon → { dim, n, q, s, have, done, mean } (the store).
  function buildStore(paragraphs, index, lexicon, dim) {
    const n = (paragraphs || []).length, idf = idfOf(index);
    const flat = new Float32Array(n * dim), mean = new Float32Array(dim), have = new Uint8Array(n);
    let count = 0;
    for (let d = 0; d < n; d++) {
      const v = bagVector(paragraphs[d], lexicon, idf, dim);
      if (!v.some((x) => x)) continue;
      flat.set(v, d * dim);
      have[d] = 1;
      count++;
      for (let i = 0; i < dim; i++) mean[i] += v[i];
    }
    if (count) for (let i = 0; i < dim; i++) mean[i] /= count;
    for (let d = 0; d < n; d++) if (have[d]) flat.set(center(flat.subarray(d * dim, (d + 1) * dim), mean), d * dim);
    const { q, s } = quantize(flat, dim);
    return { dim, n, q, s, have, done: count, mean };
  }
  // A question's vector for one source (its idf and its average taken away). words: the question's
  // words, weight 1; related: related words, `relWeight` each (they widen the meaning, not replace it).
  function queryVector(question, related, lexicon, index, store, relWeight = 0.5) {
    const idf = idfOf(index), dim = store.dim;
    const rel = new Set((related || []).flatMap((t) => SI().tokens(t).map((x) => x.word.toLowerCase())));
    const own = new Set(SI().tokens(question).map((x) => x.word.toLowerCase()));
    const text = `${question} ${(related || []).join(" ")}`;
    const v = bagVector(text, lexicon, idf, dim, (w) => (own.has(w) ? 1 : rel.has(w) ? relWeight : 1));
    return v.some((x) => x) ? center(v, store.mean) : null;
  }
  // The question's words and related words that need vectors (lower case).
  const wordsOf = (...texts) => [...new Set(texts.flat().flatMap((t) => SI().tokens(t).map((x) => x.word.toLowerCase().replace(/[’']s$/, ""))).filter((w) => w.length > 2 && !/\d/.test(w)))];
  // How close a meaning hit is, in words: "strong" / "related" / "weak" (cosines of centred bag vectors).
  const LEVELS = { strong: 0.42, related: 0.3 };
  const levelOf = (sim) => (!Number.isFinite(sim) ? "" : sim >= LEVELS.strong ? "strong" : sim >= LEVELS.related ? "related" : "weak");

  // ── Searching by meaning ──
  // vecs: [{ vec: Float32Array (unit), weight }]; store; opts { ranges (a scope), lens (tokens per
  // paragraph), top } → [{ index, sim }] best first, short paragraphs left out.
  function nearest(store, vecs, { ranges = null, lens = null, top = SEM_TOP, skip = null } = {}) {
    const S = SI(), scope = S.cleanRanges(ranges), list = (vecs || []).filter((v) => v && v.vec && v.vec.length === store.dim);
    if (!list.length) return [];
    const total = list.reduce((a, v) => a + (v.weight || 1), 0) || 1;
    const out = [];
    for (let d = 0; d < store.n; d++) {
      if (!store.have[d] || !store.s[d] || (scope && !S.inRanges(scope, d)) || (lens && (lens[d] || 0) < MIN_TOKENS) || (skip && skip(d))) continue;
      let sim = 0;
      for (const v of list) sim += (v.weight || 1) * cosineAt(v.vec, store.q, store.s, d, store.dim);
      out.push({ index: d, sim: sim / total });
    }
    out.sort((a, b) => b.sim - a.sim || a.index - b.index);
    return out.slice(0, top);
  }
  // ── What kind of question: how much meaning vs words ──
  // A quoted phrase or a name asks for those words; a sentence asks for an idea.
  // → { kind: "phrase" | "name" | "terms" | "natural", bm, sem }
  const WEIGHTS = { phrase: { bm: 1, sem: 0.25 }, name: { bm: 1, sem: 0.6 }, terms: { bm: 1, sem: 0.8 }, natural: { bm: 0.6, sem: 1 } };
  // isName(word): whether the sources write it with a capital (so "His Upbringing" typed in title case
  // is still an idea, while "Brienne" is a name).
  function weightsFor(raw, { template = false, weights = WEIGHTS, isName = null } = {}) {
    const s = oneLine(raw);
    let kind = "natural";
    if (/["“”«»]/.test(s) || /(^|\s)'[^']+'(\s|$)/.test(s)) kind = "phrase";
    else {
      const words = s.replace(/[?.!,;:]+/g, " ").split(" ").filter(Boolean);
      const names = words.filter((w, i) => /^\p{Lu}[\p{Ll}’']+/u.test(w) && (i > 0 || words.length === 1) && !SI().isStop(w) && (!isName || isName(w)));
      if (names.length && names.length >= words.filter((w) => !SI().isStop(w)).length / 2) kind = "name";
      else if (template) kind = "terms";
    }
    return { kind, ...(weights[kind] || WEIGHTS[kind]) };
  }

  // ── Fusion ──
  // lists: [{ hits: [{ id, index, … }] (best first), weight, name }] → [{ id, index, score, ranks: { name:
  // rank (1-based) } }] best first. Reciprocal rank fusion: Σ weight / (k + rank).
  function fuse(lists, k = RRF_K) {
    const by = new Map();
    for (const l of lists || []) {
      const w = l.weight === undefined ? 1 : l.weight;
      if (!w) continue;
      (l.hits || []).forEach((h, r) => {
        const key = `${h.id}\u0000${h.index}`;
        let e = by.get(key);
        if (!e) { e = { id: h.id, index: h.index, score: 0, ranks: {} }; by.set(key, e); }
        e.score += w / (k + r + 1);
        e.ranks[l.name || "list"] = r + 1;
      });
    }
    return [...by.values()].sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)) || a.index - b.index);
  }

  // ── Passages: a hit with the paragraph before and after it when they belong to it ──
  // d: the hit; n: paragraphs; opts { sims (Float32Array or null), words (d → true when it has the
  // question's words), heading (d → true for a heading), ranges, margin, max (1–3) } → [start, end]
  // (inclusive). A neighbour joins when it is about as close in meaning (within `margin`), or has the
  // question's words; never a heading, never outside the scope.
  function windowOf(d, n, { sims = null, words = null, heading = null, ranges = null, margin = 0.04, max = 3 } = {}) {
    const S = SI(), scope = S.cleanRanges(ranges);
    const ok = (i) => i >= 0 && i < n && (!scope || S.inRanges(scope, i)) && !(heading && heading(i));
    const base = sims && Number.isFinite(sims[d]) ? sims[d] : null;
    const belongs = (i) => ok(i) && ((base !== null && Number.isFinite(sims[i]) && sims[i] >= base - margin) || (words && words(i)));
    let a = d, b = d;
    const cands = [d - 1, d + 1].filter(belongs).sort((x, y) => (sims && Number.isFinite(sims[y]) ? sims[y] : 0) - (sims && Number.isFinite(sims[x]) ? sims[x] : 0));
    for (const i of cands) { if (b - a + 1 >= max) break; if (i < a) a = i; else b = i; }
    return [a, b];
  }
  // Hits with windows, best first → the same with later hits that fall inside an earlier passage of
  // the same source left out (one passage is read once).
  function dedupe(hits) {
    const taken = new Map(); // id → [[a, b]]
    const out = [];
    for (const h of hits) {
      const [a, b] = h.window || [h.index, h.index];
      const list = taken.get(h.id) || [];
      if (list.some(([x, y]) => h.index >= x && h.index <= y)) continue;
      list.push([a, b]);
      taken.set(h.id, list);
      out.push(h);
    }
    return out;
  }

  // ── Related words from the books (no AI) ──
  // The words that recur in the closest passages but are rare in the books overall (a small keyword
  // list for those passages): indexes (SearchIndex), docs: [{ id, index }] the top hits; skip: stems
  // of the question; affinity(stem) → 0..1, how close its paragraphs are to the question in meaning
  // (optional). → [word] (the books' own spelling), at most `limit`.
  function localTerms(indexes, docs, skip = [], limit = 6, { text = null, affinity = null } = {}) {
    const S = SI();
    const byId = new Map((indexes || []).map((x) => [x.id, x]));
    const N = (indexes || []).reduce((a, x) => a + x.n, 0) || 1;
    const df = (s) => (indexes || []).reduce((a, x) => a + (x.terms[s] ? x.terms[s].length / 2 : 0), 0);
    const skipSet = new Set(skip);
    const seen = new Map(); // stem → { docs, form }
    for (const h of docs || []) {
      const t = text ? text(h.id, h.index) : "";
      if (!t) continue;
      const here = new Set();
      for (const tok of S.tokens(t)) {
        if (skipSet.has(tok.stem) || here.has(tok.stem) || /\d/.test(tok.word) || tok.word.length < 4) continue;
        here.add(tok.stem);
        const e = seen.get(tok.stem) || { docs: 0, form: "" };
        e.docs++;
        if (!e.form) { const idx = byId.get(h.id); e.form = (idx && idx.forms && idx.forms[tok.stem]) || tok.word.toLowerCase(); }
        seen.set(tok.stem, e);
      }
    }
    const need = Math.max(2, Math.ceil((docs || []).length / 6));
    const scored = [];
    for (const [s, e] of seen) {
      if (e.docs < need) continue;
      const f = df(s);
      if (!f || f / N > 0.08) continue; // everywhere in the book: not telling
      scored.push({ s, form: e.form, score: e.docs * Math.log(1 + N / f) * (affinity ? affinity(s) : 1) });
    }
    scored.sort((a, b) => b.score - a.score || a.form.localeCompare(b.form));
    if (affinity) while (scored.length && !(scored[scored.length - 1].score > 0)) scored.pop();
    const out = [];
    for (const x of scored) { if (out.length >= limit) break; if (!out.some((w) => S.stem(w) === x.s)) out.push(x.form); }
    return out;
  }

  // ── Related words from an AI model (optional; only words, never an answer) ──
  const MAX_TOKENS = 160;
  function expansionMessages(question, context = "") {
    const system = [
      "You help a researcher search inside their own books. Given a question, list words and short phrases (1–3 words) that passages bearing on it are likely to contain:",
      "synonyms, narrower topics, related concepts, and names of people, places or institutions closely tied to it.",
      `Give at most ${MAX_TERMS}. Never answer the question, never explain, add no sentences.`,
      'Reply with JSON only: {"terms":["…"]}.',
    ].join(" ");
    const user = `Question: ${oneLine(question)}${context ? `\nBooks: ${oneLine(context).slice(0, 300)}` : ""}`;
    return [{ role: "system", content: system }, { role: "user", content: user }];
  }
  function expansionRequest(model, question, context = "") {
    return { model, messages: expansionMessages(question, context), temperature: 0, max_tokens: MAX_TOKENS, usage: { include: true } };
  }
  // The reply → [term]: JSON {terms:[…]} or a plain list (commas, lines, bullets); each 1–3 words, no
  // sentences, nothing already in the question, each once; at most MAX_TERMS.
  function parseTerms(content, question = "") {
    const raw = String(content || "");
    let list = null;
    const a = raw.indexOf("{"), b = raw.lastIndexOf("}");
    try { const data = JSON.parse(a >= 0 && b > a ? raw.slice(a, b + 1) : raw); list = Array.isArray(data) ? data : data && Array.isArray(data.terms) ? data.terms : null; } catch { list = null; }
    if (!list) { const s = raw.indexOf("["), e = raw.lastIndexOf("]"); try { const arr = JSON.parse(s >= 0 && e > s ? raw.slice(s, e + 1) : "null"); if (Array.isArray(arr)) list = arr; } catch {} }
    if (!list) list = raw.replace(/```[a-z]*|```/gi, "").split(/[\n,;]+/);
    const S = SI(), inQuestion = new Set(S.stems(question));
    const out = [];
    for (const it of list) {
      const t = oneLine(typeof it === "string" ? it : "").replace(/^[-*•\d.)\s]+/, "").replace(/^["'“‘]+|["'”’.]+$/g, "").trim();
      if (!t || t.length > 40 || /[.!?:]/.test(t) || t.split(" ").length > 3) continue;
      const st = S.stems(t);
      if (!st.length || st.every((s) => inQuestion.has(s))) continue;
      if (out.some((o) => S.stems(o).join(" ") === st.join(" "))) continue;
      out.push(t);
      if (out.length >= MAX_TERMS) break;
    }
    return out;
  }
  // The cache key for a question's related words (the model and the question, case and spaces ignored).
  function expansionKey(model, question) { return `expand|${model}|${oneLine(question).toLowerCase()}`; }
  // One request with the fetch given (the page's fetch, or a test's stand-in) → { terms, cost }.
  async function expand(fetchFn, key, model, question, context = "") {
    const R = typeof RerankModel !== "undefined" ? RerankModel : require("./rerank-model.js");
    if (!key) throw new Error("No OpenRouter key saved.");
    let res;
    try {
      res = await fetchFn(R.OR_CHAT, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "X-Title": "Sidebar Apps research" }, body: JSON.stringify(expansionRequest(model, question, context)) });
    } catch { throw new Error(R.errorText(0)); }
    if (!res.ok) throw new Error(R.errorText(res.status));
    const data = await res.json().catch(() => null);
    const content = data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : "";
    return { terms: parseTerms(content, question), cost: R.cost(data && data.usage) };
  }
  // About what one expansion costs: a short prompt in, ~60 tokens out.
  function expansionEstimate(question, price) {
    const p = price || { prompt: 0.000001, completion: 0.000005 };
    const chars = expansionMessages(question).reduce((a, m) => a + m.content.length, 0);
    return Math.ceil(chars / 4) * p.prompt + 60 * p.completion;
  }

  // ── Why a passage is here (≤ 6 words) ──
  // matched: the question's or related words found in the passage (as written); semantic: it was a
  // meaning hit. → "matches: childhood, Brienne" · "similar meaning" · "matches: Brienne · similar meaning"
  function explain(matched, semantic) {
    const words = [...new Set((matched || []).map(oneLine).filter(Boolean))];
    if (!words.length) return semantic ? "similar meaning" : "";
    let list = [];
    let used = 1; // "matches:"
    for (const w of words) { const n = w.split(" ").length; if (used + n > (semantic ? MAX_WHY - 2 : MAX_WHY)) break; list.push(w); used += n; }
    if (!list.length) list = [words[0].split(" ").slice(0, MAX_WHY - 1).join(" ")];
    const head = `matches: ${list.join(", ")}`;
    return semantic && used + 2 <= MAX_WHY ? `${head} · similar meaning` : head;
  }

  // ── The whole search: words, related words and meaning, fused, as passages ──
  // indexes: [SearchIndex index]; query: SearchIndex's { groups, hints }; opts {
  //   stores: { id: vector store } (sources without one are searched by words only),
  //   vecsFor(id, terms) → [{ vec, weight }] the question's meaning for that source, with these related
  //   words (queryVector; none: words only) — or vecs: the same for every source,
  //   weights: { bm, sem } (weightsFor), terms: related words to use (AI chips you kept, or your own),
  //   local: true to add related words from the books when `terms` is empty,
  //   text(id, d), sections(id), heading(id, d), skip(id, d) (back matter), ranges: { id: scope }, perSource,
  //   raw: the question as typed (its quoted phrases are searched as phrases) }
  // → { bySource: { id: [hit] }, all: [hit], terms: [the related words used], local: bool }
  //   hit: { id, index, score, window: [a, b], reason (why it is here), matched: [words], semantic: bool, sim, level:
  //   "strong" | "related" | "weak", ranks }. A source with vectors always gets its closest passages,
  //   so there is always something to look at (weak ones say so).
  function hybrid(indexes, query, opts = {}) {
    const S = SI();
    const list = (indexes || []).filter(Boolean);
    const ids = list.map((x) => x.id);
    const stores = opts.stores || {}, ranges = opts.ranges || {}, keep = opts.perSource || 12;
    const w = opts.weights || WEIGHTS.natural;
    const text = opts.text || (() => "");
    const deep = Math.max(60, keep * 5);
    // Back matter (notes, index, bibliography…) is never a passage to read, unless your scope is there.
    const skipped = (id, d) => !ranges[id] && !!opts.skip && opts.skip(id, d);
    const keepHit = (h) => !skipped(h.id, h.index);
    // A quoted phrase is searched as that phrase (its words together), first.
    const quoted = [...String(opts.raw || "").matchAll(/["“”«»]([^"“”«»]+)["“”«»]/g)].map((m) => oneLine(m[1])).filter((t) => S.stems(t).length > 1);
    if (quoted.length) query = { ...query, groups: [...quoted.map((t) => ({ alts: [t], weight: 2 })), ...(query.groups || []).filter((g) => !(g.alts || []).every((a) => quoted.some((t) => S.stems(t).includes(S.stems(a)[0]))))] };
    const words = S.search(list, query, { text: opts.text, sections: opts.sections, ranges, perSource: deep });
    words.all = words.all.filter(keepHit);
    // Meaning: each source's closest paragraphs (every source gets its own, so a short article
    // isn't crowded out by a long book), then one list by similarity.
    const vecsFor = opts.vecsFor || (opts.vecs ? () => opts.vecs : null);
    const meaning = (terms) => {
      const out = [];
      if (!vecsFor) return out;
      for (const x of list) {
        const st = stores[x.id];
        const vecs = st && st.done ? (vecsFor(x.id, terms) || []).filter((v) => v && v.vec) : [];
        if (!vecs.length) continue;
        for (const h of nearest(st, vecs, { ranges: ranges[x.id], lens: x.lens, top: Math.max(36, keep * 3), skip: (d) => skipped(x.id, d) })) out.push({ id: x.id, index: h.index, sim: h.sim });
      }
      return out.sort((a, b) => b.sim - a.sim || a.id.localeCompare(b.id) || a.index - b.index);
    };
    // Related words: yours (or the AI's you kept), else the books' own around the best hits.
    let terms = (opts.terms || []).map(oneLine).filter(Boolean), local = false;
    let sem = meaning(terms);
    if (!terms.length && opts.local) {
      const seed = (sem.length ? sem : words.all).slice(0, 12);
      const skip = (query.groups || []).flatMap((g) => (g.alts || []).flatMap(S.stems));
      // With meaning: a word counts more when the paragraphs that use it are, on the whole, close to
      // the question (topical words), less when it's just frequent near the hits.
      const plain = new Map();
      const simPlain = (id, d) => { if (!plain.has(id)) plain.set(id, vecsFor && stores[id] && stores[id].done ? (vecsFor(id, []) || []).filter((v) => v && v.vec) : []); const st = stores[id], vecs = plain.get(id); return st && vecs.length && st.have[d] && st.s[d] ? cosineAt(vecs[0].vec, st.q, st.s, d, st.dim) : NaN; };
      const affinity = sem.length ? (stem) => {
        let sum = 0, k = 0;
        for (const x of list) { const p = x.terms[stem]; if (!p) continue; const step = Math.max(2, 2 * Math.floor(p.length / 2 / 60)); for (let i = 0; i < p.length; i += step) { const v = simPlain(x.id, p[i]); if (Number.isFinite(v)) { sum += v; k++; } } }
        return k ? Math.max(0, sum / k) : 0;
      } : null;
      terms = localTerms(list, seed, skip, 6, { text, affinity });
      local = terms.length > 0;
      if (local && sem.length) sem = meaning(terms);
    }
    const simOf = new Map(sem.map((h) => [`${h.id}\u0000${h.index}`, h.sim]));
    // A related word that is everywhere in these sources ("Napoleon" in his biography) finds nothing
    // in particular: it stays a chip but doesn't search.
    const N = list.reduce((a, x) => a + x.n, 0) || 1;
    const common = (t) => N >= 50 && S.stems(t).every((st) => list.reduce((a, x) => a + (x.terms[st] ? x.terms[st].length / 2 : 0), 0) / N > COMMON);
    const searching = terms.filter((t) => !common(t));
    const related = searching.length ? S.search(list, { groups: searching.map((t) => ({ alts: [t] })), hints: [] }, { text: opts.text, ranges, perSource: deep }) : { all: [] };
    // Related-word hits count by how many of the words they have (several together say more than one).
    const relHits = related.all.filter(keepHit).sort((a, b) => b.groups - a.groups || b.score - a.score);
    // Passages with a quoted phrase exactly as written lead.
    const exact = quoted.length ? words.all.filter((h) => quoted.some((t) => S.hasPhrase(text(h.id, h.index) || "", S.stems(t)))) : [];
    const fused = fuse([
      { name: "phrase", hits: exact, weight: 3 * w.bm },
      { name: "bm", hits: words.all, weight: w.bm },
      { name: "rel", hits: relHits, weight: w.bm * (local ? REL_WEIGHT.local : REL_WEIGHT.chosen) },
      { name: "sem", hits: sem, weight: sem.length ? w.sem : 0 },
    ]);
    // Passages, the question's words and related words marked, why each is there, how close.
    const marked = { groups: [...(query.groups || []), ...searching.map((t) => ({ alts: [t] }))] };
    const vecCache = new Map();
    const vecsOf = (id) => { if (!vecCache.has(id)) vecCache.set(id, vecsFor && stores[id] && stores[id].done ? (vecsFor(id, terms) || []).filter((v) => v && v.vec) : []); return vecCache.get(id); };
    const simAt = (id, d) => { const st = stores[id], vecs = vecsOf(id); return st && vecs.length && st.have[d] && st.s[d] ? vecs.reduce((a, v) => a + (v.weight || 1) * cosineAt(v.vec, st.q, st.s, d, st.dim), 0) / (vecs.reduce((a, v) => a + (v.weight || 1), 0) || 1) : NaN; };
    const n = new Map(list.map((x) => [x.id, x.n]));
    const withWindows = fused.map((h) => {
      const sims = {};
      for (const i of [h.index - 1, h.index, h.index + 1]) sims[i] = simAt(h.id, i);
      const hasWords = (i) => S.marks(text(h.id, i) || "", marked).length > 0;
      const window = windowOf(h.index, n.get(h.id) || 0, { sims, words: hasWords, heading: (i) => (opts.heading ? opts.heading(h.id, i) : false) || ((list.find((x) => x.id === h.id) || { lens: [] }).lens[i] || 0) < 4, ranges: ranges[h.id] });
      return { ...h, window };
    });
    const bySource = {}, all = [];
    for (const id of ids) bySource[id] = [];
    for (const h of dedupe(withWindows)) {
      if (!bySource[h.id] || bySource[h.id].length >= keep) continue;
      const found = [];
      for (let i = h.window[0]; i <= h.window[1]; i++) {
        const t = text(h.id, i) || "";
        for (const [a, b] of S.marks(t, marked)) found.push(t.slice(a, b));
      }
      const seen = new Set(), matched = [];
      for (const f of found) { const k = S.stem(f); if (!seen.has(k)) { seen.add(k); matched.push(/^\p{Lu}\p{Ll}/u.test(f) && found.some((g) => g === f.toLowerCase()) ? f.toLowerCase() : f); } }
      const semantic = !!h.ranks.sem;
      const sim = simOf.has(`${h.id}\u0000${h.index}`) ? simOf.get(`${h.id}\u0000${h.index}`) : simAt(h.id, h.index);
      // How strong: the question's own words make it a match; otherwise its closeness in meaning.
      // Meaning alone is "weak" (nothing uses the question's or related words), unless it is very close
      // in a source big enough for its similarities to mean much.
      const big = (n.get(h.id) || 0) >= 200;
      const level = h.ranks.bm ? "strong" : h.ranks.rel ? (levelOf(sim) === "strong" ? "strong" : "related") : big && levelOf(sim) === "strong" ? "related" : "weak";
      const hit = { id: h.id, index: h.index, score: h.score, window: h.window, matched, semantic, sim: Number.isFinite(sim) ? Math.round(sim * 1000) / 1000 : null, level, ranks: h.ranks, reason: explain(matched, semantic) };
      bySource[h.id].push(hit);
      all.push(hit);
    }
    return { bySource, all, terms, local };
  }

  return { VERSION, WORD_BATCH, COMMON, REL_WEIGHT, RRF_K, SEM_TOP, MIN_TOKENS, MAX_TERMS, MAX_WHY, WEIGHTS, LEVELS, normalize, quantize, dequantize, cosineAt, cosine, fromBase64,
    vocabulary, idfOf, bagVector, center, buildStore, queryVector, wordsOf, levelOf, nearest, weightsFor, fuse, windowOf, dedupe, localTerms,
    expansionMessages, expansionRequest, parseTerms, expansionKey, expand, expansionEstimate, explain, hybrid };
})();
if (typeof module !== "undefined") module.exports = SemanticModel;
