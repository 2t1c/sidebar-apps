// Research mode's search, off the page's main thread (a Web Worker started by syntopicon.js), so six
// Reader panes stay smooth while books are indexed. It reads each source's text from BookStore
// (or takes it from the page, for an article whose text is only in its queue item), keeps one
// SearchIndex per source, and caches it in IndexedDB ("sidebar-search-index") by the text's
// fingerprint: a source is indexed once, again only when its text changes (OCR, a new copy).
// Messages { rid, op, ... } → { rid, ok, result } or { rid, ok: false, error }:
//   load { sources: [{ id, toc, paragraphs? }] }      → [{ id, n, built, ms }]
//   search { query, sources?, perSource?, ranges? }   → { bySource, all } with snippets and marks
//                                                       (ranges: { id: [[start, end)] }: a source's scope)
//   inspect { id, toc, others: [ids] }                → keywords and structure (KeywordsModel)
//   occurrences { id, term, ranges? }                 → [{ index, start, end }]
//   headings { id, toc, paragraphs?, picked? }        → { n, headings: [{ index, title, level }], ranges?, name?, titles? }
//                                                       (for choosing a scope: the book's heading tree; with
//                                                       picked headings, their paragraph ranges)
//   searchAll { query, ids }                          → [{ id, hits, top: { index, snippet } }] (bibliography)
//   keep { ids }                                      → drops the rest from memory
// Meaning search (SemanticModel; the word vectors come from the native helper, through the page):
//   vecStatus { ids }                                 → [{ id, ready, n, bytes }]
//   vecPlan { id, lang }                              → { ready } or { words: [the source's distinct words] }
//   vecBuild { id, lang, model, dim, words, data, missing } → { n, bytes, ms } (the paragraph vectors,
//                                                       built and kept in IndexedDB "vectors")
//   hybrid { query, raw, template, sources, perSource, ranges, terms, local, qwords: { words, data, dim } }
//                                                     → { bySource, all, terms, local, meaning: [ids] }
importScripts("book-store.js", "search-index.js", "keywords-model.js", "inspect-model.js", "semantic-model.js");

const DB_NAME = "sidebar-search-index";
const loaded = new Map(); // id → { paragraphs, toc, index, sections }
let opening = null;
function db() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const conn = req.result;
      if (!conn.objectStoreNames.contains("indexes")) conn.createObjectStore("indexes", { keyPath: "id" });
      if (!conn.objectStoreNames.contains("counts")) conn.createObjectStore("counts", { keyPath: "id" });
      // v2: paragraph meaning vectors, one record per source { id, v, model, lang, hash, dim, n, q, s, have, mean }.
      if (!conn.objectStoreNames.contains("vectors")) conn.createObjectStore("vectors", { keyPath: "id" });
    };
    req.onsuccess = () => { const conn = req.result; conn.onversionchange = () => { conn.close(); opening = null; }; resolve(conn); };
    req.onerror = () => { opening = null; reject(req.error); };
  });
  return opening;
}
async function idb(store, mode, work) {
  const conn = await db();
  return new Promise((resolve, reject) => {
    const tx = conn.transaction(store, mode);
    const req = work(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function textOf(id, given) {
  if (Array.isArray(given) && given.length) return given;
  const book = await BookStore.get(id).catch(() => null);
  return book && Array.isArray(book.paragraphs) ? book.paragraphs : [];
}
const sectionsOf = (toc) => (toc || []).filter((t) => t && Number.isFinite(t.index)).map((t) => ({ index: t.index, title: String(t.title || "") })).sort((a, b) => a.index - b.index);

// Totals per stem, small enough to keep for every item (the background for keywords).
function countsOf(index) {
  const counts = {};
  for (const s in index.terms) { const p = index.terms[s]; let tf = 0; for (let i = 1; i < p.length; i += 2) tf += p[i]; counts[s] = tf; }
  return { id: index.id, hash: index.hash, total: index.total, counts };
}

async function load(src) {
  const t0 = Date.now();
  const paragraphs = await textOf(src.id, src.paragraphs);
  const hash = SearchIndex.hash(paragraphs);
  const have = loaded.get(src.id);
  if (have && have.index.hash === hash) { have.toc = src.toc || have.toc; have.sections = sectionsOf(have.toc); return { id: src.id, n: paragraphs.length, built: false, ms: 0 }; }
  let index = null, built = false;
  const cached = await idb("indexes", "readonly", (s) => s.get(src.id)).catch(() => null);
  if (cached && cached.index && cached.index.hash === hash && cached.index.v === SearchIndex.VERSION) index = cached.index;
  if (!index) {
    index = SearchIndex.build({ id: src.id, paragraphs, hash });
    built = true;
    await idb("indexes", "readwrite", (s) => s.put({ id: src.id, index })).catch(() => {});
    await idb("counts", "readwrite", (s) => s.put(countsOf(index))).catch(() => {});
  }
  // A book's back matter (notes, index, bibliography: BookModel.markBackMatter), left out of meaning search.
  const skips = Array.isArray(src.skips) ? src.skips : Array.isArray(src.paragraphs) && src.paragraphs.length ? [] : (((await BookStore.get(src.id).catch(() => null)) || {}).skips || []);
  loaded.set(src.id, { paragraphs, toc: src.toc || [], sections: sectionsOf(src.toc), index, skips: SearchIndex.cleanRanges(skips) });
  return { id: src.id, n: paragraphs.length, built, ms: Date.now() - t0 };
}

function enrich(hit, query) {
  const src = loaded.get(hit.id);
  const text = src ? src.paragraphs[hit.index] || "" : "";
  const marks = SearchIndex.marks(text, query);
  return { ...hit, text: text.length > 1200 ? text.slice(0, 1200) : text, length: text.length, snippet: SearchIndex.snippet(text, marks, 260), marks, hash: src ? src.index.hash : "" };
}
function search({ query, sources, perSource, ranges }) {
  const ids = sources || [...loaded.keys()];
  const indexes = ids.map((id) => loaded.get(id)).filter(Boolean).map((x) => x.index);
  const r = SearchIndex.search(indexes, query, {
    perSource: perSource || 12,
    ranges: ranges || null,
    text: (id, d) => (loaded.get(id) ? loaded.get(id).paragraphs[d] : ""),
    sections: (id) => (loaded.get(id) ? loaded.get(id).sections : []),
  });
  const bySource = {};
  for (const [id, hits] of Object.entries(r.bySource)) bySource[id] = hits.map((h) => enrich(h, query));
  const all = Object.values(bySource).flat().sort((a, b) => b.score - a.score || a.id.localeCompare(b.id) || a.index - b.index);
  return { bySource, all };
}

// The background for keywords: totals of your other items (cached per item; built when missing).
async function backgroundFor(id, others) {
  const list = [];
  for (const other of others || []) {
    if (other === id) continue;
    let c = await idb("counts", "readonly", (s) => s.get(other)).catch(() => null);
    if (!c) {
      const paragraphs = await textOf(other);
      if (!paragraphs.length) continue;
      const index = SearchIndex.build({ id: other, paragraphs });
      c = countsOf(index);
      await idb("counts", "readwrite", (s) => s.put(c)).catch(() => {});
    }
    list.push(c);
  }
  if (!list.length) return null;
  const counts = Object.create(null);
  let total = 0;
  for (const c of list) { total += c.total || 0; for (const s in c.counts) counts[s] = (counts[s] || 0) + c.counts[s]; }
  return total ? { total, counts } : null;
}
// ranges: a scope ([[start, end)] paragraphs): its keywords are the ones distinctive against the
// rest of the same book (paragraphs outside it are left empty, so places stay the same).
async function inspect({ id, toc, others, ranges, paragraphs }) {
  if (!loaded.has(id)) await load({ id, toc, paragraphs });
  const src = loaded.get(id);
  const t = toc || src.toc;
  const whole = !ranges || (ranges.length === 1 && ranges[0][0] <= 0 && ranges[0][1] >= src.paragraphs.length);
  if (whole) {
    const bg = await backgroundFor(id, others);
    return { ...KeywordsModel.inspect({ paragraphs: src.paragraphs, toc: t }, src.index, bg), structure: KeywordsModel.structure(t, src.paragraphs) };
  }
  let r = KeywordsModel.inspectScope({ id, paragraphs: src.paragraphs, toc: t }, ranges, null);
  if (!r.background) { const bg = await backgroundFor(id, others); if (bg) r = KeywordsModel.inspectScope({ id, paragraphs: src.paragraphs, toc: t }, ranges, bg); }
  return { ...r, structure: KeywordsModel.structure(t, src.paragraphs) };
}

// A book's headings (depth 0–1 of its heading tree, from its levels or contents) to choose a scope
// from; with `picked` (heading indexes), the scope's ranges, its name and its headings' titles.
async function headings({ id, toc, paragraphs, picked }) {
  const book = (await BookStore.get(id).catch(() => null)) || {};
  const text = Array.isArray(paragraphs) && paragraphs.length ? paragraphs : book.paragraphs || [];
  const b = { paragraphs: text, levels: book.levels || [], toc: toc && toc.length ? toc : book.toc || [] };
  const out = [];
  const walk = (nodes, depth) => { for (const n of nodes) { if (depth > 1) continue; out.push({ index: n.index, title: n.title, level: n.level, depth }); walk(n.children, depth + 1); } };
  walk(InspectModel.headingTree(b), 0);
  const r = { n: text.length, headings: out };
  if (Array.isArray(picked) && picked.length) {
    const sorted = [...new Set(picked.map(Number))].sort((a, c) => a - c);
    r.ranges = InspectModel.scopeRanges(b, sorted);
    r.name = InspectModel.scopeName(b, sorted);
    r.titles = sorted.map((i) => (out.find((h) => h.index === i) || {}).title).filter(Boolean);
  }
  return r;
}

// Bibliography: which of all your items mention the query, and where most.
async function searchAll({ query, ids }) {
  const out = [];
  for (const id of ids || []) {
    if (!loaded.has(id)) { const paragraphs = await textOf(id); if (!paragraphs.length) continue; await load({ id, paragraphs }); }
    const r = search({ query, sources: [id], perSource: 200 });
    const hits = r.bySource[id] || [];
    if (hits.length) out.push({ id, hits: hits.length, top: { index: hits[0].index, snippet: hits[0].snippet } });
  }
  return out.sort((a, b) => b.hits - a.hits);
}

// ── Meaning vectors ──
const vectors = new Map(); // id → store record (in memory once read)
const current = (rec, src, lang) => rec && rec.v === SemanticModel.VERSION && rec.hash === src.index.hash && (!lang || rec.lang === lang);
async function vectorsOf(id) {
  const src = loaded.get(id);
  if (!src) return null;
  let rec = vectors.get(id);
  if (!rec) { rec = await idb("vectors", "readonly", (s) => s.get(id)).catch(() => null); if (rec) vectors.set(id, rec); }
  return current(rec, src) ? rec : null;
}
async function vecStatus({ ids }) {
  const out = [];
  for (const id of ids || []) { const rec = await vectorsOf(id); out.push({ id, ready: !!rec, n: rec ? rec.n : 0, bytes: rec ? rec.bytes : 0 }); }
  return out;
}
async function vecPlan({ id, lang, paragraphs, toc }) {
  if (!loaded.has(id)) await load({ id, toc, paragraphs });
  const src = loaded.get(id);
  const rec = await vectorsOf(id);
  if (rec && rec.lang === lang) return { ready: true, n: rec.n };
  return { ready: false, n: src.paragraphs.length, words: SemanticModel.vocabulary(src.paragraphs) };
}
async function vecBuild({ id, lang, model, dim, words, data, missing }) {
  const t0 = Date.now();
  const src = loaded.get(id);
  if (!src) throw new Error("source not loaded");
  const lexicon = new Map(), skip = new Set(missing || []);
  (words || []).forEach((w, k) => { if (!skip.has(k)) lexicon.set(w, data.subarray(k * dim, (k + 1) * dim)); });
  const st = SemanticModel.buildStore(src.paragraphs, src.index, lexicon, dim);
  const bytes = st.q.byteLength + st.s.byteLength + st.have.byteLength + st.mean.byteLength;
  const rec = { id, v: SemanticModel.VERSION, model, lang, hash: src.index.hash, at: Date.now(), bytes, ...st };
  await idb("vectors", "readwrite", (s) => s.put(rec)).catch(() => {});
  vectors.set(id, rec);
  return { n: st.n, done: st.done, bytes, ms: Date.now() - t0 };
}
// The question's word vectors (from the page) → a lexicon for queryVector.
function lexiconOf(qwords) {
  const lex = new Map();
  if (!qwords || !qwords.data) return lex;
  const skip = new Set(qwords.missing || []);
  (qwords.words || []).forEach((w, k) => { if (!skip.has(k)) lex.set(w, qwords.data.subarray(k * qwords.dim, (k + 1) * qwords.dim)); });
  return lex;
}
async function hybrid({ query, raw, template, sources, perSource, ranges, terms, local, qwords }) {
  const ids = (sources || [...loaded.keys()]).filter((id) => loaded.has(id));
  const indexes = ids.map((id) => loaded.get(id).index);
  const stores = {};
  for (const id of ids) { const rec = await vectorsOf(id); if (rec) stores[id] = rec; }
  const lex = lexiconOf(qwords);
  const vecsFor = lex.size ? (id, t) => { const st = stores[id]; const v = st && SemanticModel.queryVector(raw || "", t, lex, loaded.get(id).index, st); return v ? [{ vec: v }] : []; } : null;
  const levelsOf = (id) => { const src = loaded.get(id); if (!src.headingSet) src.headingSet = new Set((src.sections || []).map((x) => x.index)); return src.headingSet; };
  const r = SemanticModel.hybrid(indexes, query, {
    stores, vecsFor, terms, local, perSource: perSource || 12, ranges: ranges || {},
    raw,
    weights: SemanticModel.weightsFor(raw || "", { template: !!template, isName: (w) => indexes.some((x) => /^\p{Lu}/u.test((x.forms && x.forms[SearchIndex.stem(w)]) || "")) }),
    text: (id, d) => (loaded.get(id) ? loaded.get(id).paragraphs[d] : ""),
    sections: (id) => (loaded.get(id) ? loaded.get(id).sections : []),
    heading: (id, d) => levelsOf(id).has(d),
    skip: (id, d) => { const sk = loaded.get(id) && loaded.get(id).skips; return !!sk && SearchIndex.inRanges(sk, d); },
  });
  const marked = { groups: [...(query.groups || []), ...(r.terms || []).map((t) => ({ alts: [t] }))] };
  const bySource = {};
  for (const [id, hits] of Object.entries(r.bySource)) bySource[id] = hits.map((h) => {
    const e = enrich(h, marked);
    // The passage's other paragraphs, with their marks (for the list and the pane).
    const extra = [];
    for (let i = h.window[0]; i <= h.window[1]; i++) if (i !== h.index) { const t = loaded.get(id).paragraphs[i] || ""; for (const [a, b] of SearchIndex.marks(t, marked)) extra.push([i, a, b]); }
    return { ...e, extra, context: h.window[0] < h.index ? (loaded.get(id).paragraphs[h.window[0]] || "").slice(0, 400) : "", after: h.window[1] > h.index ? (loaded.get(id).paragraphs[h.window[1]] || "").slice(0, 400) : "" };
  });
  const all = Object.values(bySource).flat().sort((a, b) => b.score - a.score || a.id.localeCompare(b.id) || a.index - b.index);
  return { bySource, all, terms: r.terms, local: r.local, meaning: Object.keys(stores) };
}

const ops = {
  vecStatus, vecPlan, vecBuild, hybrid,
  load: async ({ sources }) => { const out = []; for (const s of sources || []) out.push(await load(s)); return out; },
  search: async (msg) => search(msg),
  inspect,
  occurrences: async ({ id, term, ranges }) => (loaded.has(id) ? SearchIndex.occurrences(loaded.get(id).paragraphs, term, 2000, ranges) : []),
  headings,
  searchAll,
  keep: async ({ ids }) => { for (const id of [...loaded.keys()]) if (!(ids || []).includes(id)) loaded.delete(id); return loaded.size; },
};
self.onmessage = async (event) => {
  const msg = event.data || {};
  try { self.postMessage({ rid: msg.rid, ok: true, result: await ops[msg.op](msg) }); }
  catch (error) { self.postMessage({ rid: msg.rid, ok: false, error: String((error && error.message) || error) }); }
};
