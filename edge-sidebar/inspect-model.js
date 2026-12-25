// Inspectional reading of one book or article (systematic skimming, after Adler & Van Doren's How to
// Read a Book, ch. 4). Pure; used by the Reader's Inspect panel (reader-inspect.js), the research
// view and tests. The checklist only takes you to the places to skim; you do the scoping and write
// your own verdict. No summaries.
// A book's inspection record (ProjectsStore "inspections", keyPath itemId):
//   { itemId, title, author, done: { step: true }, starred: [terms], verdict: { kind, about, parts },
//     seconds (time spent, from the optional timer), canvas (CanvasModel board), noteId, updatedAt }
// `var`: see listen-model.js.
var InspectModel = (() => {
  const NOTEBOOK = "Inspection";
  const START = "⟪inspection⟫", END = "⟪/inspection⟫";
  const START_LINE = `*Inspection, kept up to date automatically* ${START}`;
  const END_LINE = `*End of the inspection. What you write above or below stays.* ${END}`;
  const STEPS = [
    { id: "title", title: "Title page and preface", hint: "Read them quickly; note the subtitle and anything about the book's scope, aim or angle." },
    { id: "contents", title: "Contents", hint: "Study the contents as a road map of the book's structure." },
    { id: "index", title: "Index", hint: "Estimate the range of topics; look up a few terms that seem crucial." },
    { id: "blurb", title: "Publisher's blurb", hint: "The jacket or back matter often states the book's main points." },
    { id: "pivotal", title: "Pivotal chapters: opening and closing paragraphs", hint: "Read the summary statements at the start and end of the chapters that seem pivotal." },
    { id: "dip", title: "Dip in here and there", hint: "A paragraph or two, sometimes a few pages in sequence, never more." },
    { id: "end", title: "The last two or three pages", hint: "Authors often sum up their argument at the very end." },
  ];
  const VERDICT = [
    { id: "kind", label: "What kind of book is it?", placeholder: "e.g. practical or theoretical; history, science, philosophy…" },
    { id: "about", label: "What is it about as a whole?", placeholder: "One sentence, in your words." },
    { id: "parts", label: "What are its major parts?", placeholder: "The big parts and how they hang together." },
  ];
  const FRONT = /^(preface|foreword|introduction|prologue|author'?s note|a note|note to the reader|to the reader)\b/i;
  const INDEX = /^(index|general index|subject index|index of)\b/i;
  const BLURB = /^(about the (author|book|authors)|praise|back cover|blurb|reviews|also by|more praise|what (people|readers) are saying)/i;
  const OTHER = /^(contents|table of contents|copyright|dedication|acknowledg|notes?|endnotes|bibliography|references|further reading|appendix|glossary|cover|title page)\b/i;
  const words = (s) => (String(s || "").match(/\S+/g) || []).length;
  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();

  // A text paragraph (not a heading, not a stray line) at or after / before i, within [lo, hi).
  function firstText(paragraphs, levels, lo, hi) { for (let i = lo; i < hi; i++) if (!levels.has(i) && words(paragraphs[i]) >= 8) return i; return -1; }
  function lastText(paragraphs, levels, lo, hi) { for (let i = hi - 1; i >= lo; i--) if (!levels.has(i) && words(paragraphs[i]) >= 8) return i; return -1; }

  // The main text's range: before the back matter Listen skips (notes, index…), after nothing.
  function mainEnd(book) {
    const n = (book.paragraphs || []).length;
    const skips = (book.skips || []).filter((s) => Array.isArray(s) && s[0] > n * 0.5).map((s) => s[0]);
    return skips.length ? Math.min(...skips) : n;
  }
  // The chapters: top-level contents entries that aren't front or back matter, with their ranges.
  function chapters(book) {
    const n = (book.paragraphs || []).length;
    const toc = (book.toc || []).filter((t) => Number.isFinite(t.index) && t.index >= 0 && t.index < n).slice().sort((a, b) => a.index - b.index);
    const top = Math.min(...toc.map((t) => t.level || 1), 9);
    const tops = toc.filter((t) => (t.level || 1) === top);
    return tops.map((t, k) => ({ title: oneLine(t.title), index: t.index, end: k + 1 < tops.length ? tops[k + 1].index : mainEnd(book) }))
      .filter((c) => c.end > c.index && !FRONT.test(c.title) && !INDEX.test(c.title) && !BLURB.test(c.title) && !OTHER.test(c.title) && c.index < mainEnd(book));
  }

  // The checklist with its jumps: [{ id, title, hint, jumps: [{ label, index }], missing? }].
  // book: { paragraphs, levels: [[i, level]], toc, skips }.
  function checklist(book, ranges = null) {
    const paragraphs = book.paragraphs || [];
    const n = paragraphs.length;
    const levels = new Map(book.levels || []);
    const toc = (book.toc || []).filter((t) => Number.isFinite(t.index) && t.index >= 0 && t.index < n);
    const find = (re) => toc.filter((t) => re.test(oneLine(t.title)));
    const end = mainEnd(book);
    const chs = chapters(book).filter((c) => !ranges || ranges.some(([a, b]) => c.index < b && c.end > a));
    const out = STEPS.map((s) => ({ ...s, jumps: [] }));
    const step = (id) => out.find((s) => s.id === id);
    step("title").jumps.push({ label: "Title page", index: 0 }, ...find(FRONT).map((t) => ({ label: oneLine(t.title), index: t.index })));
    step("contents").jumps.push(...chs.map((c) => ({ label: c.title, index: c.index })));
    if (!chs.length && toc.length) step("contents").jumps.push(...toc.map((t) => ({ label: oneLine(t.title), index: t.index })));
    const index = find(INDEX);
    step("index").jumps.push(...index.map((t) => ({ label: oneLine(t.title), index: t.index })));
    if (!index.length) step("index").missing = "This copy has no index in its text.";
    const blurb = find(BLURB);
    step("blurb").jumps.push(...blurb.map((t) => ({ label: oneLine(t.title), index: t.index })));
    if (!blurb.length) step("blurb").missing = "No blurb in this copy (it's usually on the jacket).";
    // Each chapter's opening and closing paragraphs, in reading order, to step through.
    for (const c of chs) {
      const a = firstText(paragraphs, levels, c.index, c.end), b = lastText(paragraphs, levels, c.index, c.end);
      if (a >= 0) step("pivotal").jumps.push({ label: `${c.title}: opening`, index: a, chapter: c.title, at: "first" });
      if (b >= 0 && b !== a) step("pivotal").jumps.push({ label: `${c.title}: closing`, index: b, chapter: c.title, at: "last" });
    }
    if (!chs.length) {
      const a = firstText(paragraphs, levels, 0, end), b = lastText(paragraphs, levels, 0, end);
      if (a >= 0) step("pivotal").jumps.push({ label: "Opening", index: a, at: "first" });
      if (b >= 0 && b !== a) step("pivotal").jumps.push({ label: "Closing", index: b, at: "last" });
    }
    // A few places spread through the main text.
    const scoped = ranges && !isWhole(book, ranges);
    const start = scoped ? ranges[0][0] : chs.length ? chs[0].index : 0;
    const stop = scoped ? Math.min(end, ranges[ranges.length - 1][1]) : end;
    for (const f of [0.2, 0.4, 0.6, 0.8]) {
      const i = firstText(paragraphs, levels, Math.floor(start + (stop - start) * f), stop);
      if (i >= 0 && !step("dip").jumps.some((j) => j.index === i)) step("dip").jumps.push({ label: `About ${Math.round(f * 100)}% in`, index: i });
    }
    // The last two or three pages: about 900 words before the end of the main text.
    let w = 0, i = stop - 1;
    while (i > start && w < 900) { w += words(paragraphs[i]); i--; }
    const last = firstText(paragraphs, levels, Math.max(start, i), stop);
    if (last >= 0) step("end").jumps.push({ label: "The last pages", index: last });
    return out;
  }

  // ── The scaffold: titles and visuals ──
  // The heading tree: every heading (the text's own levels, else the contents) nested by level:
  // [{ title, index, level, children: [...] }].
  // A heading set as two lines in the text ("PART ONE" / "Rise", "1" / "Corsica": a bare number or
  // label, then its name, at the same level) is one heading ("PART ONE: Rise", "1. Corsica").
  const LABEL = /^((part|book|chapter|section|ch\.?)\s+)?(\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\.?$/i;
  function headingTree(book) {
    const paragraphs = book.paragraphs || [];
    let flat = [];
    for (const [i, l] of [...(book.levels || [])].sort((a, b) => a[0] - b[0])) {
      if (!l || !paragraphs[i] || !oneLine(paragraphs[i])) continue;
      const t = oneLine(paragraphs[i]), prev = flat[flat.length - 1];
      if (prev && prev.level === l && prev.last === i - 1 && prev.joined < 2 && LABEL.test(prev.title)) { prev.title = `${prev.title}${/^\d+$/.test(prev.title) ? "." : /[:.]$/.test(prev.title) ? "" : ":"} ${t}`.slice(0, 140); prev.last = i; prev.joined++; continue; }
      flat.push({ title: t.slice(0, 140), index: i, level: l, last: i, joined: 1 });
    }
    flat = flat.map(({ last, joined, ...h }) => { void last; void joined; return h; });
    const toc = (book.toc || []).filter((t) => Number.isFinite(t.index) && t.index < paragraphs.length).map((t) => ({ title: oneLine(t.title).slice(0, 140), index: t.index, level: t.level || 1 }));
    if (toc.length > flat.length) flat = toc;
    flat.sort((a, b) => a.index - b.index || a.level - b.level);
    const root = { level: 0, children: [] };
    const stack = [root];
    for (const h of flat) {
      const node = { ...h, children: [] };
      while (stack.length > 1 && stack[stack.length - 1].level >= h.level) stack.pop();
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    }
    return root.children;
  }
  // The heading a paragraph is under (for captions): the nearest heading at or before it.
  function headingAt(book, index) {
    const levels = (book.levels || []).filter(([i, l]) => l && i <= index).sort((a, b) => b[0] - a[0]);
    if (levels.length) return oneLine((book.paragraphs || [])[levels[0][0]]).slice(0, 120);
    const toc = (book.toc || []).filter((t) => t.index <= index).sort((a, b) => b.index - a.index);
    return toc.length ? oneLine(toc[0].title).slice(0, 120) : "";
  }
  // The book's pictures (an EPUB's, an article's), each with a caption: its alt text, else the
  // heading it's under. Pictures smaller than minSize (when their size is known: sizes[src] = [w, h])
  // are decoration and left out. → [{ src, index, caption }]
  function figures(book, sizes = {}, minSize = 120) {
    const n = (book.paragraphs || []).length;
    return (book.figures || []).filter((f) => f && f.src && f.src !== book.cover).filter((f) => { const s = sizes[f.src]; return !s || (s[0] >= minSize && s[1] >= minSize) || Math.max(s[0], s[1]) >= minSize * 2; })
      .map((f) => { const index = Math.max(0, Math.min(n - 1, Number(f.before) || 0)); return { src: f.src, index, caption: oneLine(f.alt) || headingAt(book, index) || "Picture" }; });
  }
  // A PDF's pages that show pictures: from each page's images ([[w, h]] in pixels, read with pdf.js),
  // pages with one at least minSize on its shorter side. → [page] (from 0)
  const imagePages = (imagesByPage, minSize = 120) => (imagesByPage || []).map((list, page) => ((list || []).some(([w, h]) => Math.min(w, h) >= minSize) ? page : -1)).filter((p) => p >= 0);
  // The first paragraph on a PDF page (from the book's page map), or the nearest before it.
  function paragraphOfPage(map, page) {
    let best = -1, bestPage = -1;
    ((map && map.spans) || []).forEach((spans, index) => {
      for (let j = 0; spans && j < spans.length; j += 5) {
        const p = spans[j + 1];
        if (p === page) { if (best < 0 || bestPage !== page || index < best) { best = index; bestPage = page; } return; }
        if (p < page && p > bestPage) { best = index; bestPage = p; }
      }
    });
    return Math.max(0, best);
  }

  // ── Scope: a few chapters instead of the whole book ──
  // The ranges [start, end) of the chosen headings (each runs to the next heading at its level or above),
  // merged. No headings chosen: the whole text.
  function scopeRanges(book, picked) {
    const n = (book.paragraphs || []).length;
    if (!picked || !picked.length) return [[0, n]];
    const flat = [];
    const walk = (nodes) => { for (const x of nodes) { flat.push(x); walk(x.children); } };
    walk(headingTree(book));
    const out = [];
    for (const idx of picked) {
      const k = flat.findIndex((h) => h.index === idx);
      if (k < 0) continue;
      const h = flat[k];
      const next = flat.slice(k + 1).find((x) => x.level <= h.level);
      out.push([h.index, next ? next.index : n]);
    }
    out.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const r of out) { const last = merged[merged.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([...r]); }
    return merged.length ? merged : [[0, n]];
  }
  // A text without headings (a long saved article) in about n parts of even length, each named by
  // its place and first words: [{ index, title: "Part 3 · ¶ 120–179 · “first words…”", level: 1 }].
  function evenParts(paragraphs, n = 10) {
    const len = (paragraphs || []).map((p) => String(p || "").length);
    const total = len.reduce((a, b) => a + b, 0);
    if (len.length < 2 || !total) return [];
    const parts = [];
    let start = 0, acc = 0;
    for (let i = 0; i < len.length; i++) {
      acc += len[i];
      if (acc >= (total * (parts.length + 1)) / n && i + 1 < len.length && parts.length < n - 1) { parts.push([start, i + 1]); start = i + 1; }
    }
    parts.push([start, len.length]);
    return parts.map(([a, b], k) => {
      const words = oneLine(paragraphs[a]).split(" ").slice(0, 5).join(" ");
      return { index: a, title: `Part ${k + 1} · ¶ ${a + 1}–${b} · “${words}…”`, level: 1 };
    });
  }
  const inRanges = (ranges, i) => !ranges || ranges.some(([a, b]) => i >= a && i < b);
  const isWhole = (book, ranges) => !ranges || (ranges.length === 1 && ranges[0][0] === 0 && ranges[0][1] >= (book.paragraphs || []).length);
  // A scope's name from its headings: "Chapter 1", "Chapter 1 – Chapter 3", or "3 sections".
  function scopeName(book, picked) {
    if (!picked || !picked.length) return "Whole book";
    const flat = [];
    const walk = (nodes) => { for (const x of nodes) { flat.push(x); walk(x.children); } };
    walk(headingTree(book));
    const names = picked.map((i) => (flat.find((h) => h.index === i) || {}).title).filter(Boolean);
    if (names.length === 1) return names[0].slice(0, 60);
    if (names.length === 2) return `${names[0].slice(0, 28)} – ${names[1].slice(0, 28)}`;
    return `${names[0].slice(0, 28)} + ${names.length - 1} more`;
  }
  // A heading tree cut to a scope: nodes whose range meets it.
  function scopedTree(book, ranges) {
    if (isWhole(book, ranges)) return headingTree(book);
    const n = (book.paragraphs || []).length;
    const flat = [];
    const walk = (nodes) => { for (const x of nodes) { flat.push(x); walk(x.children); } };
    const tree = headingTree(book);
    walk(tree);
    const endOf = (h) => { const k = flat.indexOf(h); const next = flat.slice(k + 1).find((x) => x.level <= h.level); return next ? next.index : n; };
    const meets = (h) => ranges.some(([a, b]) => h.index < b && endOf(h) > a);
    const cutTree = (nodes) => nodes.filter(meets).map((x) => ({ ...x, children: cutTree(x.children) }));
    return cutTree(tree);
  }

  // ── Blurb: the book's own words about itself, verbatim ──
  // The EPUB's <dc:description>, as text.
  function opfDescription(xml) {
    const m = /<(?:dc:)?description\b[^>]*>([\s\S]*?)<\/(?:dc:)?description>/i.exec(String(xml || ""));
    if (!m) return "";
    let t = m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
    for (let k = 0; k < 2; k++) t = t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (x, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, "&");
    return oneLine(t.replace(/<\/?(p|br|div|li|h\d)\b[^>]*>/gi, " ").replace(/<[^>]+>/g, "")).replace(/\s+([,.;:!?])/g, "$1");
  }
  // The blurbs found: the description (when given), "About the book"/praise/back-cover sections, a
  // PDF's last text (its back cover, often), an article's opening paragraph (its lede).
  // → [{ source, label, text, index }] (text verbatim; index: where it is, or -1).
  function blurbs(book, { description = "", kind = "" } = {}) {
    const paragraphs = book.paragraphs || [];
    const levels = new Map(book.levels || []);
    const out = [];
    if (oneLine(description)) out.push({ source: "description", label: "Publisher's description", text: oneLine(description), index: -1 });
    const toc = (book.toc || []).filter((t) => Number.isFinite(t.index) && t.index < paragraphs.length).sort((a, b) => a.index - b.index);
    toc.forEach((t, k) => {
      if (!BLURB.test(oneLine(t.title)) && !/^(about this book|the book|back cover|jacket)/i.test(oneLine(t.title))) return;
      const end = k + 1 < toc.length ? toc[k + 1].index : paragraphs.length;
      const parts = [];
      for (let i = t.index; i < end && parts.length < 3; i++) if (!levels.has(i) && words(paragraphs[i]) >= 6) parts.push(oneLine(paragraphs[i]));
      if (parts.length) out.push({ source: "section", label: oneLine(t.title), text: parts.join(" "), index: t.index });
    });
    if (kind === "pdf") {
      const last = lastText(paragraphs, levels, Math.floor(paragraphs.length * 0.9), paragraphs.length);
      if (last >= 0) out.push({ source: "back", label: "Last page", text: oneLine(paragraphs[last]), index: last });
    }
    if (kind === "article") {
      const lede = firstText(paragraphs, levels, 0, Math.min(paragraphs.length, 8));
      if (lede >= 0) out.push({ source: "lede", label: "Opening", text: oneLine(paragraphs[lede]), index: lede });
    }
    return out;
  }

  // ── Snippets: short verbatim lines from across the scope, to spark curiosity ──
  // Per chapter, its sentences scored by how many of the scope's keywords they hold (stems), a
  // question the author asks, a claim with a number; 60–260 characters. One per chapter, in turn;
  // `round` 1, 2… gives each chapter's next-best line (Shuffle). keywords: [stem].
  // → [{ text, index, start, end, chapter }]
  function snippets(book, { ranges = null, keywords = [], count = 6, round = 0 } = {}) {
    const SI = typeof SearchIndex !== "undefined" ? SearchIndex : require("./search-index.js");
    const paragraphs = book.paragraphs || [];
    const levels = new Map(book.levels || []);
    const want = new Set(keywords);
    let chs = chapters(book).filter((c) => !ranges || ranges.some(([a, b]) => c.index < b && c.end > a));
    if (!chs.length) chs = (ranges || [[0, paragraphs.length]]).map(([a, b]) => ({ title: "", index: a, end: b }));
    const perChapter = chs.map((c) => {
      const cands = [];
      for (let i = c.index; i < c.end; i++) {
        if (levels.has(i) || !inRanges(ranges, i)) continue;
        const text = String(paragraphs[i] || "");
        for (const m of text.matchAll(/[^.!?]+[.!?]+["”’)]*/g)) {
          const sent = m[0].trim();
          if (sent.length < 60 || sent.length > 260) continue;
          const toks = SI.tokens(sent);
          const hits = new Set(toks.filter((t) => want.has(t.stem)).map((t) => t.stem)).size;
          let score = hits * 2 + (toks.length ? hits / toks.length : 0) * 4;
          if (/\?["”’)]*$/.test(sent)) score += 1.5;
          if (/\d/.test(sent) && /\b(percent|%|times|most|never|always|every|only|more than|less than)\b/i.test(sent)) score += 1.5;
          if (score <= 0) continue;
          const start = m.index + (m[0].length - m[0].trimStart().length);
          cands.push({ text: sent, index: i, start, end: start + sent.length, chapter: c.title, score });
        }
      }
      return cands.sort((a, b) => b.score - a.score || a.index - b.index || a.start - b.start);
    });
    const out = [];
    for (let k = 0; out.length < count && k < 50; k++) {
      let added = false;
      for (const list of perChapter) {
        const pick = list[round + k];
        if (pick && out.length < count) { out.push(pick); added = true; }
      }
      if (!added) break;
    }
    return out.map(({ score, ...x }) => { void score; return x; });
  }

  // ── The record ──
  // scopes: [{ id, name, picked: [heading index], canvas }]; scope: the one chosen (null: whole book, whose canvas is `canvas`).
  const blank = (itemId, meta = {}) => ({ itemId: String(itemId), title: oneLine(meta.title), author: oneLine(meta.author), done: {}, starred: [], verdict: { kind: "", about: "", parts: "" }, seconds: 0, canvas: null, scopes: [], scope: null, noteId: null, updatedAt: Date.now() });
  function normalize(r, itemId) {
    const out = { ...blank(itemId || (r && r.itemId)), ...(r || {}) };
    out.done = out.done && typeof out.done === "object" ? out.done : {};
    out.starred = Array.isArray(out.starred) ? out.starred : [];
    out.verdict = { kind: "", about: "", parts: "", ...(out.verdict || {}) };
    out.scopes = Array.isArray(out.scopes) ? out.scopes : [];
    if (!out.scopes.some((x) => x.id === out.scope)) out.scope = null;
    return out;
  }
  const touch = (r) => ({ ...r, updatedAt: Date.now() });
  const tick = (r, stepId, on = true) => touch({ ...r, done: on ? { ...r.done, [stepId]: true } : Object.fromEntries(Object.entries(r.done).filter(([k]) => k !== stepId)) });
  const star = (r, term, on = true) => touch({ ...r, starred: on ? [...new Set([...r.starred, oneLine(term)])].filter(Boolean) : r.starred.filter((t) => t !== oneLine(term)) });
  const setVerdict = (r, patch) => touch({ ...r, verdict: { ...r.verdict, ...Object.fromEntries(Object.entries(patch || {}).filter(([k]) => VERDICT.some((v) => v.id === k)).map(([k, v]) => [k, String(v || "").slice(0, 2000)])) } });
  const addSeconds = (r, s) => touch({ ...r, seconds: Math.max(0, Math.round((r.seconds || 0) + (Number(s) || 0))) });
  // Save a scope (the same headings again: the one already there) and choose it. → { record, scope }
  function addScope(r, book, picked) {
    const sorted = [...new Set(picked || [])].sort((a, b) => a - b);
    if (!sorted.length) return { record: touch({ ...r, scope: null }), scope: null };
    const same = r.scopes.find((x) => x.picked.join(",") === sorted.join(","));
    if (same) return { record: touch({ ...r, scope: same.id }), scope: same };
    const scope = { id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, name: scopeName(book, sorted), picked: sorted, canvas: null };
    return { record: touch({ ...r, scopes: [...r.scopes, scope], scope: scope.id }), scope };
  }
  const chooseScope = (r, id) => touch({ ...r, scope: r.scopes.some((x) => x.id === id) ? id : null });
  const removeScope = (r, id) => touch({ ...r, scopes: r.scopes.filter((x) => x.id !== id), scope: r.scope === id ? null : r.scope });
  const scopeOf = (r) => r.scopes.find((x) => x.id === r.scope) || null;
  // The canvas of the chosen scope (or the whole book's), and setting it.
  const canvasOf = (r, scopeId = r.scope) => { const s = r.scopes.find((x) => x.id === scopeId); return s ? s.canvas : r.canvas; };
  const setCanvas = (r, canvas, scopeId = r.scope) => touch(r.scopes.some((x) => x.id === scopeId) ? { ...r, scopes: r.scopes.map((x) => (x.id === scopeId ? { ...x, canvas } : x)) } : { ...r, canvas });
  // Every canvas of a book (whole book first), for pulling into a project: [{ id, name, canvas }].
  const canvases = (r) => [{ id: null, name: "Whole book", canvas: r.canvas }, ...r.scopes.map((x) => ({ id: x.id, name: x.name, canvas: x.canvas }))].filter((x) => x.canvas && x.canvas.items && x.canvas.items.length);
  const progress = (r) => STEPS.filter((s) => r.done[s.id]).length;
  const formatTime = (s) => { const m = Math.floor((s || 0) / 60), sec = Math.floor((s || 0) % 60); return `${m}:${String(sec).padStart(2, "0")}`; };

  // ── The note in Notes (notebook "Inspection") ──
  // canvasOutline: CanvasModel.outline of the book's canvas (or "").
  function noteBlock(r, opts = {}) {
    const lines = [START_LINE];
    lines.push(`Checklist: ${progress(r)} of ${STEPS.length} done${r.seconds >= 60 ? ` · ${Math.round(r.seconds / 60)} min` : ""}`);
    for (const s of STEPS) lines.push(`- [${r.done[s.id] ? "x" : " "}] ${s.title}`);
    if (r.starred.length) lines.push("", `**Keywords:** ${r.starred.join(", ")}`);
    const v = r.verdict;
    if (v.kind || v.about || v.parts) {
      lines.push("", "## My verdict");
      for (const q of VERDICT) if (oneLine(v[q.id])) { lines.push(`**${q.label}**`); for (const l of String(v[q.id]).trim().split("\n")) lines.push(l); lines.push(""); }
      if (lines[lines.length - 1] === "") lines.pop();
    }
    for (const [name, outline] of opts.canvases || (opts.canvasOutline ? [["Canvas", opts.canvasOutline]] : [])) lines.push("", `## ${name === "Whole book" ? "Canvas" : `Canvas: ${name}`}`, outline);
    if (opts.readerLink) lines.push("", `[Open in Reader](${opts.readerLink})`);
    lines.push("", END_LINE);
    return lines.join("\n");
  }
  function findBlock(lines) {
    const start = lines.findIndex((l) => l.includes(START));
    if (start < 0) return null;
    const end = lines.findIndex((l, i) => i > start && l.includes(END));
    return end > start ? { start, end } : null;
  }
  function merge(existing, title, blockText) {
    if (existing === null || existing === undefined) return `# ${oneLine(title) || "Untitled"} — inspection\n\n${blockText}\n`;
    const text = String(existing).replace(/\r\n?/g, "\n");
    const lines = text.split("\n");
    const at = findBlock(lines);
    if (at) return [...lines.slice(0, at.start), ...blockText.split("\n"), ...lines.slice(at.end + 1)].join("\n");
    return `${text.replace(/\s+$/, "")}${text.trim() ? "\n\n" : ""}${blockText}\n`;
  }

  return { NOTEBOOK, START, END, STEPS, VERDICT, evenParts, scopeRanges, inRanges, isWhole, scopeName, scopedTree, opfDescription, blurbs, snippets, addScope, chooseScope, removeScope, scopeOf, canvasOf, setCanvas, canvases, headingTree, headingAt, figures, imagePages, paragraphOfPage, chapters, mainEnd, checklist, blank, normalize, tick, star, setVerdict, addSeconds, progress, formatTime, noteBlock, findBlock, merge };
})();
if (typeof module !== "undefined") module.exports = InspectModel;
