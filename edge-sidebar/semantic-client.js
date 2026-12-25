// Research mode's meaning search, page side (syntopicon.html): talks to the native helper
// (com.sidebarapps.ocr, edge-sidebar-native/ocr-host: Apple's NaturalLanguage word vectors and, on
// macOS 26, Apple's on-device model for related words) and feeds the search worker. Pages can reach
// a native host; the worker can't, so the words go page → helper → page → worker.
//   SemanticClient.status()                          → { ok, words, related, noHost, old } (cached)
//   SemanticClient.prepare(specs, ask, onProgress)   computes the missing sources' vectors in the
//                                                    background, one source at a time (specs: [{ id,
//                                                    lang, paragraphs?, toc }]); a later call joins
//                                                    the queue; onProgress({ id, done, total, ready })
//   SemanticClient.queryWords(texts, lang)           → { words, data, dim, missing } for the worker
//   SemanticClient.related(question, context)        → [terms] from Apple's on-device model (or [])
// Nothing leaves this Mac here. (The optional AI related words go to OpenRouter from syntopicon.js.)
// `var`: see listen-model.js.
var SemanticClient = (() => {
  const HOST = "com.sidebarapps.ocr";
  const SM = SemanticModel;
  let conn = null, info = null;

  // One connection, one request at a time (the helper answers in order).
  function open() {
    if (conn && !conn.gone) return conn;
    const port = chrome.runtime.connectNative(HOST);
    const c = { port, gone: null, waiting: [], chain: Promise.resolve() };
    port.onMessage.addListener((m) => { const w = c.waiting.shift(); if (w) { clearTimeout(w.timer); w.resolve(m); } });
    port.onDisconnect.addListener(() => {
      const message = (chrome.runtime.lastError && chrome.runtime.lastError.message) || "The helper stopped.";
      c.gone = new Error(message);
      c.gone.noHost = /not found|forbidden|not allowed|specified native messaging host/i.test(message);
      for (const w of c.waiting.splice(0)) { clearTimeout(w.timer); w.reject(c.gone); }
      if (conn === c) conn = null;
    });
    conn = c;
    return c;
  }
  function call(message, ms = 30000) {
    const c = open();
    const run = c.chain.then(() => new Promise((resolve, reject) => {
      if (c.gone) { reject(c.gone); return; }
      const w = { resolve, reject, timer: setTimeout(() => { c.waiting.splice(c.waiting.indexOf(w), 1); reject(new Error("The helper didn't answer.")); }, ms) };
      c.waiting.push(w);
      try { c.port.postMessage(message); } catch (e) { c.waiting.splice(c.waiting.indexOf(w), 1); clearTimeout(w.timer); reject(e); }
    }));
    c.chain = run.catch(() => {});
    return run;
  }

  // Is the helper there, and new enough to give word vectors?
  async function status(force = false) {
    if (info && !force) return info;
    try {
      const pong = await call({ op: "ping" }, 8000);
      info = { ok: !!(pong && pong.op === "pong" && pong.embed), words: !!(pong && pong.embed), related: false, old: !!(pong && pong.op === "pong" && !pong.embed), version: pong && pong.version };
      if (info.ok) {
        const probe = await call({ op: "words", words: ["test"], lang: "en" }, 8000).catch(() => null);
        info.ok = !!(probe && probe.op === "wordVectors");
        info.words = info.ok;
      }
    } catch (e) { info = { ok: false, noHost: !!e.noHost, error: e.message }; }
    return info;
  }

  // Word vectors for a list of words → { words, data: Float32Array, dim, missing: [k] }.
  async function vectorsFor(words, lang, onPart) {
    const list = [...new Set(words)];
    let dim = 0, model = "";
    const parts = [], missing = [];
    for (let i = 0; i < list.length; i += SM.WORD_BATCH) {
      const part = list.slice(i, i + SM.WORD_BATCH);
      const m = await call({ op: "words", words: part, lang: lang || "en", id: i });
      if (!m || m.op !== "wordVectors") throw new Error((m && m.error) || "The helper couldn't give word meanings.");
      dim = m.dim; model = m.model;
      parts.push(SM.fromBase64(m.data));
      for (const k of m.missing || []) missing.push(i + k);
      if (onPart) onPart(Math.min(list.length, i + part.length), list.length);
    }
    const data = new Float32Array(list.length * dim);
    let at = 0;
    for (const p of parts) { data.set(p, at); at += p.length; }
    return { words: list, data, dim, model, missing };
  }
  const queryWords = (texts, lang) => vectorsFor(SM.wordsOf(...texts), lang);

  // ── Background: every source's paragraph vectors ──
  const queue = [], listeners = new Set();
  let running = false;
  function prepare(specs, ask, onProgress) {
    if (onProgress) listeners.add(onProgress);
    for (const s of specs || []) if (!queue.some((q) => q.spec.id === s.id)) queue.push({ spec: s, ask });
    if (!running) pump();
    return new Promise((resolve) => { const check = () => (!running && !queue.length ? resolve() : setTimeout(check, 200)); check(); });
  }
  const tell = (p) => { for (const f of listeners) { try { f(p); } catch {} } };
  async function pump() {
    running = true;
    try {
      const st = await status();
      if (!st.ok) { queue.length = 0; tell({ noHost: true, old: !!st.old }); return; }
      while (queue.length) {
        const { spec, ask } = queue.shift();
        try {
          const plan = await ask("vecPlan", { id: spec.id, lang: spec.lang || "en", paragraphs: spec.paragraphs, toc: spec.toc });
          if (plan.ready) { tell({ id: spec.id, ready: true }); continue; }
          tell({ id: spec.id, done: 0, total: plan.n });
          const v = await vectorsFor(plan.words, spec.lang, (done, total) => tell({ id: spec.id, done: Math.round((done / total) * plan.n), total: plan.n }));
          const built = await ask("vecBuild", { id: spec.id, lang: spec.lang || "en", model: v.model, dim: v.dim, words: v.words, data: v.data, missing: v.missing });
          tell({ id: spec.id, ready: true, n: built.n, bytes: built.bytes, ms: built.ms });
        } catch (e) { tell({ id: spec.id, error: e.message }); if (e.noHost) { info = null; queue.length = 0; } }
      }
    } finally { running = false; }
  }

  // Related words from Apple's on-device model (macOS 26 with Apple Intelligence), cleaned.
  const relatedCache = new Map();
  async function related(question, context = "") {
    const key = `${question}|${context}`.toLowerCase();
    if (relatedCache.has(key)) return relatedCache.get(key);
    let m = await call({ op: "related", question, context }, 30000).catch(() => null);
    // The on-device model's guardrails can turn a request down because of a source's title (e.g. one
    // about suicide): ask again with the question alone.
    if (context && !(m && m.available)) m = await call({ op: "related", question, context: "" }, 30000).catch(() => null);
    const terms = m && m.available ? SM.parseTerms(m.text, question) : [];
    if (m) relatedCache.set(key, terms);
    return terms;
  }

  return { HOST, status, prepare, queryWords, related, call };
})();
