// Research projects (syntopical reading, after Adler & Van Doren's How to Read a Book, ch. 20). Pure;
// used by projects-store.js, the research view (syntopicon.js), the Reader, the side panel and tests.
// The tool is administrative: it keeps, finds and links. Everything here records what YOU decided —
// your verdicts, terms, questions, notes, positions and outline. Nothing is ever written for you.
//
// A project: { id, title, question (the driving question), archived, createdAt, updatedAt, noteId,
//   sources:   [{ id (Listen item), title, author, kind: "book"|"article", verdict: ""|"relevant"|"maybe"|"no", note,
//                scope: null (the whole book) | { name, titles: [heading titles], picked: [heading index],
//                         ranges: [[start, end)] paragraphs, inspectId (a saved Inspect scope it came from) } }],
//   panes:     [item id] or null (null: the relevant and maybe sources, best first, up to 3),
//   questions: [{ id, text, raw, template, a, b, status: "open"|"answered", group, tags, context, pinned: [ref],
//                 answer (your own note), cells: { itemId: your one-line note of that author's answer }, found: { itemId: n }, createdAt }],
//   activeQuestion, passages: [{ id, ...ref, tags, topics, questionId, note, createdAt }],
//   terms:     [{ id, term, synonyms: [], authors: { itemId: { phrases: [], pinned: [ref] } } }],
//   issues:    [{ id, title, questionId, kind: "general"|"subordinate", parentId, positions: [{ id, name, authors: [itemId] }] }],
//   outline:   [{ id, text, depth, refs: [ref] }], vocab: [keywords seen in inspection], hints: { stage: true } (dismissed) }
// A ref (a passage): { itemId, index, start, endIndex, end, text } — paragraph offsets as in highlights.
// `var`: see listen-model.js.
var ProjectsModel = (() => {
  const CM = typeof CanvasModel !== "undefined" ? CanvasModel : typeof require === "function" ? require("./canvas-model.js") : null;
  const INBOX = "inbox";
  const NOTEBOOK = "Projects";
  const ACTIVE_KEY = "syntopicon_active_v1";
  const START = "⟪project⟫", END = "⟪/project⟫";
  const START_LINE = `*Research project, kept up to date automatically* ${START}`;
  const END_LINE = `*End of the project. What you write above or below stays.* ${END}`;
  const TAGS = ["claim", "evidence", "definition", "question", "example"];
  const VERDICTS = { relevant: "Relevant", maybe: "Maybe", no: "Not relevant" };
  const MAX_PANES = 6;
  const DEFAULT_PANES = 3; // panes opened for you; you can open up to MAX_PANES
  const MAX_QUOTE = 600;
  // Adler's stages; each can be used at any time (not a wizard). label: plain words; adler: his term
  // (shown small); hint paraphrases the chapter.
  const STAGES = [
    { id: "bibliography", step: "0", title: "Bibliography", label: "Sources", adler: "Bibliography", hint: "Collect the books and saved articles that may bear on your question. For each, read the whole book or only the chapters that matter." },
    { id: "inspection", step: "0b", title: "Inspection", label: "Inspect each source", adler: "Inspectional reading", hint: "Skim each source before reading any of it closely: its keywords and contents. Then judge whether it's relevant to your question." },
    { id: "passages", step: "1", title: "Relevant passages", label: "Passages for your question", adler: "Finding the relevant passages", hint: "You and your question come first, not the books: look for how each book is useful to your question, not for an understanding of the whole book." },
    { id: "terms", step: "2", title: "Terms", label: "Your words for the idea", adler: "Neutral terminology", hint: "Name each idea in your own words, then note the words each author uses for it. Your words widen every search." },
    { id: "questions", step: "3", title: "Questions", label: "Questions", adler: "Framing the questions", hint: "Ask in your own words, so that most authors can be read as answering. Answers are often implicit." },
    { id: "issues", step: "4", title: "Issues", label: "Where authors differ", adler: "Defining the issues", hint: "Where authors answer a question differently, there's an issue: group the authors into the positions you see." },
    { id: "canvas", step: "4b", title: "Canvas", label: "Map", adler: "Canvas", hint: "Put keywords, terms, questions and passages on the map and draw the relations you see. Suggestions only point at passages; every arrow is yours." },
    { id: "analysis", step: "5", title: "Analysis", label: "Your outline", adler: "Analysing the discussion", hint: "Order your questions and issues into an analysis of the discussion. Look at all sides and take no sides; keep referring back to the actual text." },
  ];
  // The stage bar: six steps, each holding one or two of the stages above (the first is its default).
  const GROUPS = [
    { id: "sources", title: "Sources", views: ["bibliography"] },
    { id: "inspect", title: "Inspect", views: ["inspection"] },
    { id: "ask", title: "Ask", views: ["passages"] },
    { id: "collect", title: "Collect", views: ["questions", "terms"] },
    { id: "organize", title: "Organize", views: ["canvas", "issues"] },
    { id: "write", title: "Write", views: ["analysis"] },
  ];
  const groupOf = (stageId) => GROUPS.find((g) => g.views.includes(stageId)) || GROUPS[2];

  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const fold = (t) => oneLine(t).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[đĐ]/g, "d").toLowerCase();
  let seq = 0;
  const newId = (prefix = "x", now = Date.now()) => `${prefix}${now.toString(36)}${(seq++ % 1296).toString(36).padStart(2, "0")}${Math.random().toString(36).slice(2, 6)}`;
  const touch = (p, now) => ({ ...p, updatedAt: now || Date.now() });

  function blank(now = Date.now()) {
    return { id: "", title: "", question: "", archived: false, createdAt: now, updatedAt: now, noteId: null, sources: [], panes: null, questions: [],
      activeQuestion: null, passages: [], terms: [], issues: [], outline: [], vocab: [], hints: {}, canvas: CM ? CM.blank() : null };
  }
  // A stored project with every field there (an older or partial record is filled in).
  function normalize(p) {
    const b = blank(p && p.createdAt);
    const out = { ...b, ...(p || {}) };
    for (const k of ["sources", "questions", "passages", "terms", "issues", "outline", "vocab"]) if (!Array.isArray(out[k])) out[k] = [];
    if (!out.hints || typeof out.hints !== "object") out.hints = {};
    // vocabSeen: how many of vocab's first words were only looked at (before Nov 2026, opening a source's
    // keywords put them all in vocab). A record without it is from then: all its words were looked at,
    // none collected. A new project starts at 0. Collected keywords are the words after the mark.
    out.vocabSeen = Number.isInteger(p && p.vocabSeen) ? Math.max(0, Math.min(p.vocabSeen, out.vocab.length)) : out.vocab.length;
    out.questions = out.questions.map((q) => ({ status: "open", group: "", tags: [], pinned: [], answer: "", cells: {}, found: {}, context: null, ...q }));
    out.terms = out.terms.map((t) => ({ synonyms: [], authors: {}, ...t }));
    out.sources = out.sources.map((x) => ({ ...x, scope: cleanScope(x.scope) }));
    out.issues = out.issues.map((i) => ({ kind: "general", parentId: null, questionId: null, positions: [], ...i }));
    if (CM) out.canvas = CM.normalize(out.canvas);
    return out;
  }
  function create({ title, question = "", sources = [] } = {}, now = Date.now()) {
    return normalize({ ...blank(now), id: newId("p", now), title: oneLine(title) || oneLine(question) || "Untitled project", question: oneLine(question), sources: sources.map(sourceOf) });
  }
  const inbox = (now = Date.now()) => normalize({ ...blank(now), id: INBOX, title: "Inbox" });
  const rename = (p, title, now) => (oneLine(title) ? touch({ ...p, title: oneLine(title) }, now) : p);
  const setQuestion = (p, question, now) => touch({ ...p, question: oneLine(question) }, now);
  const archive = (p, on = true, now) => touch({ ...p, archived: !!on }, now);
  const dismissHint = (p, stage, now) => touch({ ...p, hints: { ...p.hints, [stage]: true } }, now);
  // The canvas is changed with CanvasModel and put back whole.
  const setCanvas = (p, canvas, now) => touch({ ...p, canvas }, now);

  // ── Sources (bibliography, inspection) ──
  function sourceOf(s) {
    return { id: String(s.id), title: oneLine(s.title) || "Untitled", author: oneLine(s.author), kind: s.kind === "article" || (s.source && s.source !== "file") ? "article" : "book",
      verdict: VERDICTS[s.verdict] ? s.verdict : "", note: oneLine(s.note).slice(0, 300), scope: cleanScope(s.scope) };
  }
  // An author's name for lists: the author, or the title when there's none.
  const authorOf = (s) => (s ? s.author || s.title : "");
  const shortTitle = (s) => { const t = s ? s.title : ""; return t.length > 48 ? `${t.slice(0, 46).replace(/\s+\S*$/, "")}…` : t; };
  function addSource(p, s, now) {
    if (p.sources.some((x) => x.id === String(s.id))) return p;
    return touch({ ...p, sources: [...p.sources, sourceOf(s)] }, now);
  }
  function removeSource(p, id, now) {
    return touch({ ...p, sources: p.sources.filter((s) => s.id !== id), panes: p.panes ? p.panes.filter((x) => x !== id) : null }, now);
  }
  // ── A source's scope: the whole book (null), or chosen chapters / sections ──
  function cleanRanges(ranges) {
    const list = (Array.isArray(ranges) ? ranges : []).map((r) => [Math.max(0, Math.floor(Number(r && r[0]) || 0)), Math.floor(Number(r && r[1]) || 0)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
    const out = [];
    for (const r of list) { const last = out[out.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push(r); }
    return out;
  }
  function cleanScope(sc) {
    if (!sc || typeof sc !== "object") return null;
    const ranges = cleanRanges(sc.ranges);
    if (!ranges.length) return null;
    const titles = (Array.isArray(sc.titles) ? sc.titles : []).map(oneLine).filter(Boolean).slice(0, 40);
    return { name: oneLine(sc.name).slice(0, 120) || titles[0] || "Part of the book", titles, picked: (Array.isArray(sc.picked) ? sc.picked : []).map(Number).filter(Number.isFinite), ranges, inspectId: sc.inspectId ? String(sc.inspectId) : null };
  }
  const setScope = (p, id, scope, now) => touch({ ...p, sources: p.sources.map((s) => (s.id !== id ? s : { ...s, scope: cleanScope(scope) })) }, now);
  const widen = (p, id, now) => setScope(p, id, null, now);
  const scopeRanges = (s) => (s && s.scope ? s.scope.ranges : null);
  const inScope = (s, index) => !s || !s.scope || s.scope.ranges.some(([a, b]) => index >= a && index < b);
  // The scopes to search with: { itemId: ranges } (whole-book sources left out).
  const rangesBySource = (p) => Object.fromEntries(p.sources.filter((s) => s.scope).map((s) => [s.id, s.scope.ranges]));
  const WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
  const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  const roman = (t) => { let n = 0; for (let k = 0; k < t.length; k++) { const a = ROMAN[t[k]], b = ROMAN[t[k + 1]] || 0; n += a < b ? -a : a; } return n; };
  // A short name for a scope: "ch. 3–5", "ch. 2, 7", "pt. 1", else the heading's own words ("Ignition +2").
  function scopeLabel(scope) {
    if (!scope) return "Whole book";
    const titles = scope.titles && scope.titles.length ? scope.titles : [scope.name];
    // "Chapter 3", "Part II", "PART ONE: Rise", or a bare number ("1. Corsica": a chapter).
    const nums = titles.map((t) => {
      const m = /^(chapter|chap\.?|ch\.?|part|pt\.?|book)\s+(\d+|[ivxlcdm]+|[a-z]+)\b/i.exec(oneLine(t));
      const n = m && (/^\d+$/.test(m[2]) ? Number(m[2]) : /^[ivxlcdm]+$/i.test(m[2]) ? roman(m[2].toLowerCase()) : WORDS.indexOf(m[2].toLowerCase()) + 1);
      if (m && n > 0) return { kind: /^p/i.test(m[1]) ? "pt." : /^b/i.test(m[1]) ? "bk." : "ch.", n };
      const bare = /^(\d+)[.:)]\s/.exec(oneLine(t));
      return bare ? { kind: "ch.", n: Number(bare[1]) } : null;
    });
    if (nums.every(Boolean) && new Set(nums.map((x) => x.kind)).size === 1) {
      const list = [...new Set(nums.map((x) => x.n))].sort((a, b) => a - b);
      const run = list.every((n, k) => !k || n === list[k - 1] + 1);
      const kind = nums[0].kind;
      if (list.length === 1) return `${kind} ${list[0]}`;
      if (run) return `${kind} ${list[0]}–${list[list.length - 1]}`;
      return list.length <= 3 ? `${kind} ${list.join(", ")}` : `${kind} ${list.slice(0, 2).join(", ")} +${list.length - 2}`;
    }
    const first = titles[0].replace(/^(chapter|part)\s+\S+\s*[:.–—-]\s*/i, "");
    const short = first.length > 22 ? `${first.slice(0, 21).replace(/\s+\S*$/, "")}…` : first;
    return titles.length > 1 ? `${short} +${titles.length - 1}` : short;
  }
  // "Peak · ch. 3–5" (the title alone for the whole book); authorLabel: the author's name the same way.
  const sourceLabel = (s) => (s ? `${shortTitle(s)}${s.scope ? ` · ${scopeLabel(s.scope)}` : ""}` : "");
  const authorLabel = (s) => (s ? `${authorOf(s)}${s.scope ? ` · ${scopeLabel(s.scope)}` : ""}` : "");

  function setVerdict(p, id, verdict, note, now) {
    return touch({ ...p, sources: p.sources.map((s) => (s.id !== id ? s : { ...s, verdict: VERDICTS[verdict] ? verdict : "", ...(note !== undefined ? { note: oneLine(note).slice(0, 300) } : {}) })) }, now);
  }
  // The sources shown as panes: your own choice (up to six), else the relevant and maybe ones (all of
  // them while none is judged yet), up to three. With `ranking` (source ids, best first — the ones
  // with the best passages for your question), the top ones open (after your verdicts: relevant first). "Not relevant" never opens by default.
  function paneSources(p, ranking = null) {
    const ids = new Set(p.sources.map((s) => s.id));
    if (Array.isArray(p.panes) && p.panes.length) return p.panes.filter((id) => ids.has(id)).slice(0, MAX_PANES);
    const judged = p.sources.filter((s) => s.verdict);
    const list = judged.length ? p.sources.filter((s) => s.verdict === "relevant" || s.verdict === "maybe") : p.sources.slice();
    const rank = (s) => { const k = ranking ? ranking.indexOf(s.id) : -1; return k < 0 ? 1e6 : k; };
    // Your verdict first (relevant before maybe), then the best passages, then the list's order.
    return list.map((s, k) => ({ s, k })).sort((a, b) => (a.s.verdict === "relevant" ? 0 : 1) - (b.s.verdict === "relevant" ? 0 : 1) || rank(a.s) - rank(b.s) || a.k - b.k)
      .map((x) => x.s.id).slice(0, DEFAULT_PANES);
  }
  // Sources in the order of their best passage in a result list (hits sorted best first).
  const rankSources = (hits) => [...new Set((hits || []).map((h) => h.itemId || h.id))];
  const setPanes = (p, ids, now) => touch({ ...p, panes: ids ? [...new Set(ids)].slice(0, MAX_PANES) : null }, now);

  // ── Passages ──
  function ref(r) {
    const index = Math.max(0, Number(r.index) || 0);
    return { itemId: String(r.itemId), index, start: Math.max(0, Number(r.start) || 0), endIndex: Number.isFinite(r.endIndex) ? r.endIndex : index, end: Math.max(0, Number(r.end) || 0), text: oneLine(r.text).slice(0, MAX_QUOTE) };
  }
  const refKey = (r) => `${r.itemId}:${r.index}:${r.start}`;
  const sameRef = (a, b) => refKey(a) === refKey(b);

  // ── Questions ──
  // parsed: QuestionTemplates.parse(...); context: where you were when you asked ({ itemId, index, charIndex, text }).
  function addQuestion(p, parsed, context = null, now = Date.now()) {
    const text = oneLine(parsed && parsed.question);
    if (!text) return { project: p, question: null };
    const dupe = p.questions.find((q) => fold(q.text) === fold(text));
    if (dupe) return { project: p, question: dupe, existing: true };
    const q = { id: newId("q", now), text, raw: oneLine(parsed.raw), template: parsed.template || null, a: oneLine(parsed.a), b: oneLine(parsed.b), status: "open", group: "", tags: [],
      context: context && context.itemId ? { itemId: String(context.itemId), index: Number(context.index) || 0, charIndex: Number(context.charIndex) || 0, text: oneLine(context.text).slice(0, MAX_QUOTE) } : null,
      pinned: [], answer: "", cells: {}, found: {}, createdAt: now };
    return { project: touch({ ...p, questions: [...p.questions, q], activeQuestion: p.activeQuestion || q.id }, now), question: q };
  }
  const mapQ = (p, id, fn, now) => touch({ ...p, questions: p.questions.map((q) => (q.id === id ? fn(q) : q)) }, now);
  function editQuestion(p, id, patch = {}, now) {
    return mapQ(p, id, (q) => ({
      ...q,
      ...(patch.text !== undefined && oneLine(patch.text) ? { text: oneLine(patch.text) } : {}),
      ...(patch.status === "open" || patch.status === "answered" ? { status: patch.status } : {}),
      ...(patch.group !== undefined ? { group: oneLine(patch.group).slice(0, 80) } : {}),
      ...(Array.isArray(patch.tags) ? { tags: [...new Set(patch.tags.map(oneLine).filter(Boolean))].slice(0, 12) } : {}),
      ...(patch.answer !== undefined ? { answer: String(patch.answer || "").replace(/\r\n?/g, "\n").slice(0, 8000) } : {}),
    }), now);
  }
  function removeQuestion(p, id, now) {
    return touch({ ...p, questions: p.questions.filter((q) => q.id !== id), activeQuestion: p.activeQuestion === id ? null : p.activeQuestion,
      issues: p.issues.map((i) => (i.questionId === id ? { ...i, questionId: null } : i)), passages: p.passages.map((x) => (x.questionId === id ? { ...x, questionId: null } : x)) }, now);
  }
  // Move a question to position `to` (0-based) in the list.
  function moveQuestion(p, id, to, now) {
    const list = p.questions.slice();
    const from = list.findIndex((q) => q.id === id);
    if (from < 0) return p;
    const [q] = list.splice(from, 1);
    list.splice(Math.max(0, Math.min(to, list.length)), 0, q);
    return touch({ ...p, questions: list }, now);
  }
  // Questions logged but not asked yet (asking records how many passages each source had in `found`),
  // newest first.
  const waiting = (p) => p.questions.filter((q) => !Object.keys(q.found || {}).length).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  // Reworded before it was asked: the new wording is parsed again (its shortcut and terms with it).
  function rewordQuestion(p, id, parsed, now) {
    const text = oneLine(parsed && parsed.question);
    if (!text || p.questions.some((q) => q.id !== id && fold(q.text) === fold(text))) return p;
    return mapQ(p, id, (q) => ({ ...q, text, raw: oneLine(parsed.raw), template: parsed.template || null, a: oneLine(parsed.a), b: oneLine(parsed.b) }), now);
  }
  // What removing a question changes, taken before the removal (for Undo): its place in the list,
  // whether it was the active question, and the passages and issues linked to it.
  function questionLinks(p, id) {
    return { at: p.questions.findIndex((q) => q.id === id), active: p.activeQuestion === id,
      passages: p.passages.filter((x) => x.questionId === id).map((x) => x.id), issues: p.issues.filter((i) => i.questionId === id).map((i) => i.id) };
  }
  // Undo a removal: the question back at its old place; with `links` (questionLinks), its passages
  // and issues linked again (those not linked to another question meanwhile) and active again
  // (unless another question was made active meanwhile).
  function restoreQuestion(p, q, at = p.questions.length, now, links = null) {
    if (!q || p.questions.some((x) => x.id === q.id)) return p;
    const list = p.questions.slice();
    list.splice(Math.max(0, Math.min(at, list.length)), 0, q);
    if (!links) return touch({ ...p, questions: list }, now);
    const pas = new Set(links.passages || []), iss = new Set(links.issues || []);
    return touch({ ...p, questions: list,
      activeQuestion: links.active && !p.activeQuestion ? q.id : p.activeQuestion,
      passages: p.passages.map((x) => (pas.has(x.id) && !x.questionId ? { ...x, questionId: q.id } : x)),
      issues: p.issues.map((i) => (iss.has(i.id) && !i.questionId ? { ...i, questionId: q.id } : i)) }, now);
  }
  const setActiveQuestion = (p, id, now) => touch({ ...p, activeQuestion: p.questions.some((q) => q.id === id) ? id : null }, now);
  const activeQuestion = (p) => p.questions.find((q) => q.id === p.activeQuestion) || null;
  // Pinned evidence: your choice of passages for a question.
  const pin = (p, qid, r, now) => mapQ(p, qid, (q) => (q.pinned.some((x) => sameRef(x, r)) ? q : { ...q, pinned: [...q.pinned, ref(r)] }), now);
  const unpin = (p, qid, r, now) => mapQ(p, qid, (q) => ({ ...q, pinned: q.pinned.filter((x) => !sameRef(x, r)) }), now);
  const isPinned = (q, r) => !!q && q.pinned.some((x) => sameRef(x, r));
  // Your one-line note of what an author answers (empty until you write it).
  const setCell = (p, qid, itemId, note, now) => mapQ(p, qid, (q) => {
    const cells = { ...q.cells };
    const v = oneLine(note).slice(0, 400);
    if (v) cells[itemId] = v; else delete cells[itemId];
    return { ...q, cells };
  }, now);
  // How many passages the last search found in each source (to tell "none found yet" from "none pinned").
  const setFound = (p, qid, counts, now) => mapQ(p, qid, (q) => ({ ...q, found: { ...q.found, ...counts } }), now);
  function filterQuestions(p, f = {}) {
    return p.questions.filter((q) => (!f.status || q.status === f.status)
      && (!f.tag || q.tags.includes(f.tag))
      && (!f.group || q.group === f.group)
      && (!f.source || q.pinned.some((r) => r.itemId === f.source) || (q.context && q.context.itemId === f.source) || q.cells[f.source]));
  }
  const questionTags = (p) => [...new Set(p.questions.flatMap((q) => q.tags))].sort();
  // Questions × authors: each cell is that author's pinned passages and your note.
  // state: "noted" (you wrote a note), "pinned" (passages, no note yet), "found" (passages found, none
  // pinned), "none" (no passage found yet — the author may not address it explicitly).
  function grid(p) {
    const authors = p.sources.filter((s) => s.verdict !== "no");
    return {
      authors,
      rows: p.questions.map((q) => ({
        question: q,
        cells: authors.map((s) => {
          const pinned = q.pinned.filter((r) => r.itemId === s.id);
          const note = q.cells[s.id] || "";
          const found = q.found[s.id] || 0;
          return { source: s, pinned, note, found, state: note ? "noted" : pinned.length ? "pinned" : found ? "found" : "none" };
        }),
      })),
    };
  }

  // ── Tagged passages ──
  // Tags: claim / evidence / definition / question / example; topics: your own words (they make the
  // Syntopicon). The same passage tagged again keeps one entry with the tags together.
  function tagPassage(p, r, { tags = [], topics = [], questionId = null, note } = {}, now = Date.now()) {
    const base = ref(r);
    const cleanTags = [...new Set(tags.filter((t) => TAGS.includes(t)))];
    const cleanTopics = [...new Set(topics.map(oneLine).filter(Boolean))].slice(0, 12);
    const old = p.passages.find((x) => sameRef(x, base));
    const entry = old
      ? { ...old, tags: [...new Set([...old.tags, ...cleanTags])], topics: [...new Set([...old.topics, ...cleanTopics])], questionId: questionId || old.questionId, ...(note !== undefined ? { note: oneLine(note).slice(0, 400) } : {}) }
      : { id: newId("t", now), ...base, tags: cleanTags, topics: cleanTopics, questionId: questionId || null, note: oneLine(note).slice(0, 400), createdAt: now };
    const passages = old ? p.passages.map((x) => (x === old ? entry : x)) : [...p.passages, entry];
    let next = touch({ ...p, passages }, now);
    if (questionId && p.questions.some((q) => q.id === questionId)) next = pin(next, questionId, base, now);
    return { project: next, passage: entry };
  }
  const editPassage = (p, id, patch, now) => touch({ ...p, passages: p.passages.map((x) => (x.id !== id ? x : {
    ...x, ...(Array.isArray(patch.tags) ? { tags: patch.tags.filter((t) => TAGS.includes(t)) } : {}),
    ...(Array.isArray(patch.topics) ? { topics: [...new Set(patch.topics.map(oneLine).filter(Boolean))] } : {}),
    ...(patch.note !== undefined ? { note: oneLine(patch.note).slice(0, 400) } : {}) })) }, now);
  const untag = (p, id, now) => touch({ ...p, passages: p.passages.filter((x) => x.id !== id) }, now);

  // ── Terms (your neutral terminology) ──
  function addTerm(p, term, now = Date.now()) {
    const t = oneLine(term).slice(0, 80);
    if (!t) return { project: p, term: null };
    const old = p.terms.find((x) => fold(x.term) === fold(t));
    if (old) return { project: p, term: old, existing: true };
    const entry = { id: newId("g", now), term: t, synonyms: [], authors: {} };
    return { project: touch({ ...p, terms: [...p.terms, entry] }, now), term: entry };
  }
  const mapT = (p, id, fn, now) => touch({ ...p, terms: p.terms.map((t) => (t.id === id ? fn(t) : t)) }, now);
  const editTerm = (p, id, patch = {}, now) => mapT(p, id, (t) => ({ ...t,
    ...(patch.term !== undefined && oneLine(patch.term) ? { term: oneLine(patch.term).slice(0, 80) } : {}),
    ...(Array.isArray(patch.synonyms) ? { synonyms: [...new Set(patch.synonyms.map(oneLine).filter(Boolean))].slice(0, 20) } : {}) }), now);
  const removeTerm = (p, id, now) => touch({ ...p, terms: p.terms.filter((t) => t.id !== id) }, now);
  const authorEntry = (t, itemId) => t.authors[itemId] || { phrases: [], pinned: [] };
  const setAuthor = (t, itemId, entry) => ({ ...t, authors: { ...t.authors, [itemId]: entry } });
  // An author's own words for the term ("deliberate practice" in Ericsson for your "practice").
  const addPhrase = (p, id, itemId, phrase, now) => mapT(p, id, (t) => {
    const e = authorEntry(t, itemId), v = oneLine(phrase).slice(0, 120);
    return v && !e.phrases.some((x) => fold(x) === fold(v)) ? setAuthor(t, itemId, { ...e, phrases: [...e.phrases, v] }) : t;
  }, now);
  const removePhrase = (p, id, itemId, phrase, now) => mapT(p, id, (t) => { const e = authorEntry(t, itemId); return setAuthor(t, itemId, { ...e, phrases: e.phrases.filter((x) => x !== phrase) }); }, now);
  const pinUsage = (p, id, itemId, r, now) => mapT(p, id, (t) => { const e = authorEntry(t, itemId); return e.pinned.some((x) => sameRef(x, r)) ? t : setAuthor(t, itemId, { ...e, pinned: [...e.pinned, ref({ ...r, itemId })] }); }, now);
  const unpinUsage = (p, id, itemId, r, now) => mapT(p, id, (t) => { const e = authorEntry(t, itemId); return setAuthor(t, itemId, { ...e, pinned: e.pinned.filter((x) => !sameRef(x, r)) }); }, now);
  // The glossary entry a word names (its term or one of its synonyms), or null.
  const termFor = (p, text) => { const f = fold(text); return f ? p.terms.find((t) => fold(t.term) === f || t.synonyms.some((s) => fold(s) === f)) || null : null; };
  // For searching: a term with its synonyms; and each author's own phrases for it.
  function alternatives(p, text) {
    const t = termFor(p, text);
    return t ? [...new Set([oneLine(text), t.term, ...t.synonyms])] : [oneLine(text)];
  }
  function perSource(p, text) {
    const t = termFor(p, text);
    if (!t) return {};
    const out = {};
    for (const [id, e] of Object.entries(t.authors)) if (e.phrases.length) out[id] = e.phrases.slice();
    return out;
  }
  // Words to autocomplete in questions: your terms and synonyms first, then question terms and keywords.
  function vocabulary(p) {
    const out = [];
    for (const t of p.terms) out.push(t.term, ...t.synonyms);
    for (const q of p.questions) out.push(q.a, q.b);
    out.push(...p.vocab);
    return [...new Set(out.map(oneLine).filter(Boolean))];
  }
  const setVocab = (p, words, now) => { const vocab = [...new Set((words || []).map(oneLine).filter(Boolean))].slice(0, 400); return touch({ ...p, vocab, vocabSeen: Math.min(seenOf(p), vocab.length) }, now); };
  // Keywords you collected (in Inspect, or kept with ☆ in the Reader's Inspect): the words in `vocab`
  // after `vocabSeen` (the ones before it were only looked at), newest first.
  // Same word = same letters, case aside; accents count (Vietnamese "học" and "hóc" are two words).
  const sameWord = (a, b) => oneLine(a).normalize("NFC").toLowerCase() === oneLine(b).normalize("NFC").toLowerCase();
  const seenOf = (p) => (Number.isInteger(p.vocabSeen) ? Math.max(0, Math.min(p.vocabSeen, p.vocab.length)) : p.vocab.length);
  const collected = (p) => p.vocab.slice(seenOf(p)).reverse();
  const lookedAt = (p) => p.vocab.slice(0, seenOf(p));
  const isCollected = (p, term) => p.vocab.slice(seenOf(p)).some((v) => sameWord(v, term));
  // Collecting moves a word (a looked-at one too) to the end of vocab; un-collecting removes it.
  function collect(p, term, on = !isCollected(p, term), now) {
    const t = oneLine(term);
    if (!t) return p;
    const seen = seenOf(p);
    const kept = p.vocab.map((v, k) => [v, k]).filter(([v]) => !sameWord(v, t));
    let vocab = kept.map(([v]) => v), vocabSeen = kept.filter(([, k]) => k < seen).length;
    if (on) vocab = [...vocab, t];
    if (vocab.length > 400) { const drop = vocab.length - 400; vocab = vocab.slice(drop); vocabSeen = Math.max(0, vocabSeen - drop); }
    return touch({ ...p, vocab, vocabSeen }, now);
  }

  // ── Issues (positions authors take on a question) ──
  function addIssue(p, { title, questionId = null, kind = "general", parentId = null } = {}, now = Date.now()) {
    const q = p.questions.find((x) => x.id === questionId);
    const t = oneLine(title) || (q ? q.text : "");
    if (!t) return { project: p, issue: null };
    const issue = { id: newId("i", now), title: t.slice(0, 200), questionId: q ? q.id : null, kind: kind === "subordinate" ? "subordinate" : "general",
      parentId: kind === "subordinate" && p.issues.some((i) => i.id === parentId) ? parentId : null, positions: [] };
    return { project: touch({ ...p, issues: [...p.issues, issue] }, now), issue };
  }
  const mapI = (p, id, fn, now) => touch({ ...p, issues: p.issues.map((i) => (i.id === id ? fn(i) : i)) }, now);
  const editIssue = (p, id, patch = {}, now) => mapI(p, id, (i) => {
    const kind = patch.kind === "subordinate" || patch.kind === "general" ? patch.kind : i.kind;
    const parentId = kind === "general" ? null : patch.parentId !== undefined ? (p.issues.some((x) => x.id === patch.parentId && x.id !== id) ? patch.parentId : null) : i.parentId;
    return { ...i, ...(patch.title !== undefined && oneLine(patch.title) ? { title: oneLine(patch.title).slice(0, 200) } : {}),
      ...(patch.questionId !== undefined ? { questionId: p.questions.some((q) => q.id === patch.questionId) ? patch.questionId : null } : {}), kind, parentId };
  }, now);
  const removeIssue = (p, id, now) => touch({ ...p, issues: p.issues.filter((i) => i.id !== id).map((i) => (i.parentId === id ? { ...i, parentId: null, kind: "general" } : i)) }, now);
  function addPosition(p, issueId, name, now = Date.now()) {
    const n = oneLine(name).slice(0, 60);
    if (!n) return p;
    return mapI(p, issueId, (i) => ({ ...i, positions: [...i.positions, { id: newId("o", now), name: n, authors: [] }] }), now);
  }
  const renamePosition = (p, issueId, posId, name, now) => (oneLine(name) ? mapI(p, issueId, (i) => ({ ...i, positions: i.positions.map((o) => (o.id === posId ? { ...o, name: oneLine(name).slice(0, 60) } : o)) }), now) : p);
  const removePosition = (p, issueId, posId, now) => mapI(p, issueId, (i) => ({ ...i, positions: i.positions.filter((o) => o.id !== posId) }), now);
  // An author goes into one position of an issue (or back to "not placed" with posId null).
  const placeAuthor = (p, issueId, itemId, posId, now) => mapI(p, issueId, (i) => ({ ...i, positions: i.positions.map((o) => ({
    ...o, authors: o.id === posId ? [...o.authors.filter((a) => a !== itemId), itemId] : o.authors.filter((a) => a !== itemId) })) }), now);
  const unplaced = (p, issue) => p.sources.filter((s) => s.verdict !== "no" && !issue.positions.some((o) => o.authors.includes(s.id)));
  // General issues, each with its subordinate ones.
  function issueTree(p) {
    const general = p.issues.filter((i) => i.kind !== "subordinate" || !p.issues.some((x) => x.id === i.parentId));
    return general.map((g) => ({ issue: g, children: p.issues.filter((i) => i.kind === "subordinate" && i.parentId === g.id) }));
  }
  // An author card's evidence on an issue: their pinned passages for its question.
  function evidenceFor(p, issue, itemId) {
    const q = p.questions.find((x) => x.id === issue.questionId);
    return q ? q.pinned.filter((r) => r.itemId === itemId) : [];
  }

  // ── Analysis (your outline) ──
  function addLine(p, { text = "", depth = 0, after = null, refs = [] } = {}, now = Date.now()) {
    const line = { id: newId("l", now), text: String(text || "").replace(/\s*\n\s*/g, " ").slice(0, 2000), depth: Math.max(0, Math.min(4, depth | 0)), refs: refs.map(ref) };
    const list = p.outline.slice();
    const at = after ? list.findIndex((l) => l.id === after) : -1;
    list.splice(at >= 0 ? at + 1 : list.length, 0, line);
    return { project: touch({ ...p, outline: list }, now), line };
  }
  const mapL = (p, id, fn, now) => touch({ ...p, outline: p.outline.map((l) => (l.id === id ? fn(l) : l)) }, now);
  const editLine = (p, id, text, now) => mapL(p, id, (l) => ({ ...l, text: String(text || "").replace(/\s*\n\s*/g, " ").slice(0, 2000) }), now);
  const indentLine = (p, id, delta, now) => mapL(p, id, (l) => ({ ...l, depth: Math.max(0, Math.min(4, l.depth + delta)) }), now);
  const removeLine = (p, id, now) => touch({ ...p, outline: p.outline.filter((l) => l.id !== id) }, now);
  function moveLine(p, id, dir, now) {
    const list = p.outline.slice();
    const i = list.findIndex((l) => l.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return p;
    [list[i], list[j]] = [list[j], list[i]];
    return touch({ ...p, outline: list }, now);
  }
  const addRef = (p, id, r, now) => mapL(p, id, (l) => (l.refs.some((x) => sameRef(x, r)) ? l : { ...l, refs: [...l.refs, ref(r)] }), now);
  const removeRef = (p, id, r, now) => mapL(p, id, (l) => ({ ...l, refs: l.refs.filter((x) => !sameRef(x, r)) }), now);
  // Every passage you chose in the project (pinned, tagged, glossary usages), once each, for "add a reference".
  function chosenPassages(p) {
    const out = [], seen = new Set();
    const add = (r, why) => { const k = refKey(r); if (!seen.has(k)) { seen.add(k); out.push({ ...ref(r), why }); } };
    for (const q of p.questions) for (const r of q.pinned) add(r, q.text);
    for (const t of p.terms) for (const e of Object.values(t.authors)) for (const r of e.pinned) add(r, `Term: ${t.term}`);
    for (const x of p.passages) add(x, x.tags.join(", ") || "Tagged");
    return out;
  }

  // ── The Syntopicon: a topic index across all your projects ──
  // Topics are your glossary terms and the topics you gave tagged passages; each lists its passages
  // from every source and project (a passage can sit under several topics).
  function topicIndex(projects) {
    const topics = new Map();
    const at = (name) => { const k = fold(name); if (!topics.has(k)) topics.set(k, { topic: oneLine(name), key: k, entries: [], projects: new Set() }); return topics.get(k); };
    const sourceTitle = (p, id) => { const s = p.sources.find((x) => x.id === id); return s ? s.title : ""; };
    const sourceAuthor = (p, id) => { const s = p.sources.find((x) => x.id === id); return s ? s.author : ""; };
    for (const p of projects || []) {
      if (!p || p.archived) continue;
      for (const t of p.terms || []) {
        const entry = at(t.term);
        entry.projects.add(p.id);
        for (const [itemId, e] of Object.entries(t.authors || {})) {
          for (const r of e.pinned || []) entry.entries.push({ projectId: p.id, projectTitle: p.title, ...r, itemId, source: sourceTitle(p, itemId), author: sourceAuthor(p, itemId), via: "term", phrases: e.phrases || [] });
        }
      }
      for (const x of p.passages || []) {
        for (const topic of x.topics || []) {
          const entry = at(topic);
          entry.projects.add(p.id);
          entry.entries.push({ projectId: p.id, projectTitle: p.title, ...ref(x), source: sourceTitle(p, x.itemId), author: sourceAuthor(p, x.itemId), via: "tag", tags: x.tags });
        }
      }
    }
    return [...topics.values()].map((t) => {
      const seen = new Set();
      const entries = t.entries.filter((e) => { const k = `${e.projectId}|${refKey(e)}`; if (seen.has(k)) return false; seen.add(k); return true; });
      return { topic: t.topic, key: t.key, entries, projects: t.projects.size };
    }).sort((a, b) => a.topic.localeCompare(b.topic, undefined, { sensitivity: "base" }));
  }
  // Topics whose name, or one of whose passages, contains the words searched for.
  function searchTopics(index, q) {
    const f = fold(q);
    if (!f) return index;
    return index.map((t) => (fold(t.topic).includes(f) ? t : { ...t, entries: t.entries.filter((e) => fold(e.text).includes(f) || fold(e.source).includes(f)) }))
      .filter((t) => fold(t.topic).includes(f) || t.entries.length);
  }

  // ── The stage bar's small progress hints, and the first-run path ──
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  // → { sources, inspect, ask, collect, organize, write }: a few words each ("" when nothing yet).
  function progress(p) {
    const n = p.sources.length;
    const scoped = p.sources.filter((s) => s.scope).length;
    const todo = p.sources.filter((s) => !s.verdict).length;
    const pinned = chosenPassages(p).length;
    const cards = p.canvas && Array.isArray(p.canvas.items) ? p.canvas.items.filter((i) => i.kind !== "frame").length : 0;
    const parts = (...xs) => xs.filter(Boolean).join(" · ");
    return {
      sources: n ? parts(plural(n, "source"), scoped ? `${scoped} scoped` : "") : "none yet",
      inspect: !n ? "" : todo ? `${todo} to inspect` : "all judged",
      ask: p.questions.length ? plural(p.questions.length, "question") : "",
      collect: parts(pinned ? `${pinned} pinned` : "", p.terms.length ? plural(p.terms.length, "term") : ""),
      organize: parts(p.issues.length ? plural(p.issues.length, "issue") : "", cards ? plural(cards, "card") : ""),
      write: p.outline.length ? plural(p.outline.length, "line") : "",
    };
  }
  // 1 Name your question → 2 Add sources (whole book or chosen chapters) → 3 Ask.
  // → { steps: [{ n, id, label, detail, done }], current: the first step not done (null: all done) }
  function firstRun(p) {
    const steps = [
      { n: 1, id: "question", label: "Name your question", detail: "What do you want to find out?", done: !!(p.question || p.questions.length) },
      { n: 2, id: "sources", label: "Add sources", detail: "Books or articles: the whole book, or only the chapters that matter", done: p.sources.length > 0 },
      { n: 3, id: "ask", label: "Ask", detail: "Type a question above: the passages to read are marked in every source", done: p.questions.length > 0 },
    ];
    const next = steps.find((x) => !x.done);
    return { steps, current: next ? next.id : null };
  }

  // ── Links and the project's note in Notes ──
  function readerLink(base, r) {
    if (!base || !r || !r.itemId) return "";
    return `${base}?item=${encodeURIComponent(r.itemId)}&p=${r.index}${r.start ? `&c=${r.start}` : ""}`;
  }
  const cut = (t, max = 220) => { const s = oneLine(t); return s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, "")}…` : s; };
  function formatDate(now, locale = "en-US") { try { return new Date(now).toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" }); } catch { return ""; } }
  // The note's automatic block: every stage as it stands, with links back to the passages.
  // opts: { base (reader.html URL), now, locale, maxChars }.
  function noteBlock(p, opts = {}) {
    const base = opts.base || "";
    const max = opts.maxChars || 90000;
    const src = (id) => p.sources.find((s) => s.id === id);
    const quote = (r) => { const link = readerLink(base, r); return `> “${cut(r.text)}”${link ? ` [Open](${link})` : ""}`; };
    const lines = [START_LINE];
    const date = formatDate(opts.now || Date.now(), opts.locale);
    if (p.question) lines.push(`**Driving question:** ${p.question}`);
    lines.push(`${p.sources.length} ${p.sources.length === 1 ? "source" : "sources"} · ${p.questions.length} ${p.questions.length === 1 ? "question" : "questions"}${date ? ` · updated ${date}` : ""}`);
    if (p.sources.length) {
      lines.push("", "## Bibliography and inspection");
      for (const s of p.sources) lines.push(`- ${s.title}${s.author ? ` — ${s.author}` : ""}${s.scope ? ` (${s.scope.name})` : ""}${s.verdict ? ` · ${VERDICTS[s.verdict]}` : " · not inspected yet"}${s.note ? ` · ${s.note}` : ""}`);
    }
    if (p.terms.length) {
      lines.push("", "## Terms");
      for (const t of p.terms) {
        lines.push("", `### ${t.term}`);
        if (t.synonyms.length) lines.push(`Also: ${t.synonyms.join(", ")}`);
        for (const [id, e] of Object.entries(t.authors)) {
          if (!e.phrases.length && !e.pinned.length) continue;
          lines.push(`- ${authorOf(src(id)) || "Unknown source"}: ${e.phrases.length ? e.phrases.map((x) => `“${x}”`).join(", ") : "no phrases noted yet"}`);
          for (const r of e.pinned) lines.push(`  ${quote(r)}`);
        }
      }
    }
    if (p.questions.length) {
      lines.push("", "## Questions");
      p.questions.forEach((q, n) => {
        lines.push("", `### ${n + 1}. ${q.text}${q.status === "answered" ? " (answered by me)" : ""}${q.group ? ` · ${q.group}` : ""}${q.tags.length ? ` · ${q.tags.map((t) => `#${t}`).join(" ")}` : ""}`);
        for (const s of p.sources.filter((x) => x.verdict !== "no")) {
          const pinned = q.pinned.filter((r) => r.itemId === s.id);
          const note = q.cells[s.id];
          if (!pinned.length && !note) { lines.push(`- ${authorOf(s)}: *no passage found yet*`); continue; }
          lines.push(`- ${authorOf(s)}: ${note || "*no note yet*"}`);
          for (const r of pinned) lines.push(`  ${quote(r)}`);
        }
        if (q.answer && q.answer.trim()) { lines.push("", "My notes:"); for (const l of q.answer.trim().split("\n")) lines.push(l); }
      });
    }
    if (p.issues.length) {
      lines.push("", "## Issues");
      for (const { issue, children } of issueTree(p)) {
        for (const i of [issue, ...children]) {
          const q = p.questions.find((x) => x.id === i.questionId);
          lines.push("", `### ${i.kind === "subordinate" ? "↳ " : ""}${i.title}${q && q.text !== i.title ? ` — on “${q.text}”` : ""}`);
          for (const o of i.positions) lines.push(`- ${o.name}: ${o.authors.map((a) => authorOf(src(a))).filter(Boolean).join(", ") || "—"}`);
        }
      }
    }
    if (CM && p.canvas && p.canvas.items.length) {
      lines.push("", "## Canvas", CM.outline(p.canvas, { base }));
    }
    if (p.outline.length) {
      lines.push("", "## Analysis");
      for (const l of p.outline) {
        const refs = l.refs.map((r) => { const link = readerLink(base, r); return link ? `[“${cut(r.text, 60)}”](${link})` : `“${cut(r.text, 60)}”`; });
        lines.push(`${"  ".repeat(l.depth)}- ${oneLine(l.text) || "…"}${refs.length ? ` ${refs.join(" ")}` : ""}`);
      }
    }
    if (p.passages.length) {
      lines.push("", "## Tagged passages");
      for (const x of p.passages) {
        const s = src(x.itemId);
        const link = readerLink(base, x);
        lines.push(`- ${[...x.tags.map((t) => `**${t}**`), ...x.topics.map((t) => `#${t.replace(/\s+/g, "-")}`)].join(" ") || "untagged"} — “${cut(x.text)}” — ${s ? shortTitle(s) : "source"}${link ? ` · [Open](${link})` : ""}${x.note ? ` · ${x.note}` : ""}`);
      }
    }
    let text = lines.join("\n");
    if (text.length > max) text = `${text.slice(0, max).replace(/\n[^\n]*$/, "")}\n\n*(The rest is in the research view: the note has a size limit.)*`;
    return `${text}\n\n${END_LINE}`;
  }
  // Where the automatic block is in a note's lines: { start, end } (inclusive) or null.
  function findBlock(lines) {
    const start = lines.findIndex((l) => l.includes(START));
    if (start < 0) return null;
    const end = lines.findIndex((l, i) => i > start && l.includes(END));
    return end > start ? { start, end } : null;
  }
  // The note with this block in it; anything you wrote outside the block stays as it is. A note
  // whose markers were deleted gets the block added at its end (nothing of yours is overwritten).
  function merge(existing, title, blockText) {
    if (existing === null || existing === undefined) return `# ${oneLine(title) || "Research project"}\n\n${blockText}\n`;
    const text = String(existing).replace(/\r\n?/g, "\n");
    const lines = text.split("\n");
    const at = findBlock(lines);
    if (at) return [...lines.slice(0, at.start), ...blockText.split("\n"), ...lines.slice(at.end + 1)].join("\n");
    return `${text.replace(/\s+$/, "")}${text.trim() ? "\n\n" : ""}${blockText}\n`;
  }

  return { INBOX, NOTEBOOK, ACTIVE_KEY, START, END, TAGS, VERDICTS, MAX_PANES, DEFAULT_PANES, STAGES, GROUPS, groupOf, oneLine, fold, newId, blank, normalize, create, inbox, rename, setQuestion, archive, dismissHint, setCanvas,
    sourceOf, authorOf, shortTitle, addSource, removeSource, setVerdict, paneSources, rankSources, setPanes,
    cleanScope, setScope, widen, scopeRanges, inScope, rangesBySource, scopeLabel, sourceLabel, authorLabel, progress, firstRun,
    ref, refKey, sameRef, addQuestion, editQuestion, removeQuestion, moveQuestion, waiting, rewordQuestion, questionLinks, restoreQuestion, isCollected, collected, lookedAt, collect, setActiveQuestion, activeQuestion, pin, unpin, isPinned, setCell, setFound, filterQuestions, questionTags, grid,
    tagPassage, editPassage, untag, addTerm, editTerm, removeTerm, addPhrase, removePhrase, pinUsage, unpinUsage, termFor, alternatives, perSource, vocabulary, setVocab,
    addIssue, editIssue, removeIssue, addPosition, renamePosition, removePosition, placeAuthor, unplaced, issueTree, evidenceFor,
    addLine, editLine, indentLine, removeLine, moveLine, addRef, removeRef, chosenPassages, topicIndex, searchTopics, readerLink, noteBlock, findBlock, merge };
})();
if (typeof module !== "undefined") module.exports = ProjectsModel;
