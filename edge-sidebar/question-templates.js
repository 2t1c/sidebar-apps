// Question shortcuts for research mode (pure; used by the question bar, the Q box and tests).
// You type a short form and see the full question at once, e.g. "practice -> talent" →
// "How are practice and talent connected?". The full question is what's stored and shown; the
// terms (a, b) and the template's hint words are the search query. Templates are editable
// (pattern → question with {a}/{b}), kept in storage.local[KEY] as [{ pattern, question, hints }].
// The tool only rewrites what you typed into a question; it never answers it.
// `var`: see listen-model.js.
var QuestionTemplates = (() => {
  const KEY = "syntopicon_templates_v1";
  // The first two are the core of restricted inquiry (how ideas relate, and why one matters); they
  // are offered first. The rest are there when you need them.
  const DEFAULTS = [
    { pattern: "{a} -> {b}", question: "How are {a} and {b} related?", hints: "connect related relationship link between depends", primary: true },
    { pattern: "{a} !", question: "Why is {a} important, and what does it do?", hints: "important matters essential crucial function role purpose", primary: true },
    { pattern: "{a} → {b}", question: "How are {a} and {b} related?", hints: "connect related relationship link between depends" },
    { pattern: "{a} [importance]", question: "Why is {a} important, and what does it do?", hints: "important matters essential crucial function role purpose" },
    { pattern: "{a} vs {b}", question: "What is the difference between {a} and {b}?", hints: "difference distinct contrast unlike whereas" },
    { pattern: "{a} <> {b}", question: "What is the difference between {a} and {b}?", hints: "difference distinct contrast unlike whereas" },
    { pattern: "{a} ?def", question: "How does each author define {a}?", hints: "define definition means meaning called term concept" },
    { pattern: "{a} [cause]", question: "What causes {a}?", hints: "cause because reason leads produces origin why" },
    { pattern: "{a} [effect]", question: "What does {a} lead to?", hints: "effect result consequence leads outcome impact" },
    { pattern: "{a} [example]", question: "What are examples of {a}?", hints: "example instance case such illustrates" },
    { pattern: "{a} [evidence]", question: "What evidence is there about {a}?", hints: "evidence study research data experiment found shows" },
    { pattern: "{a} [how]", question: "How does {a} work?", hints: "how works process mechanism steps method" },
    { pattern: "{a} [when]", question: "When does {a} happen?", hints: "when time age years stage period" },
    { pattern: "{a} [who]", question: "Who is involved in {a}?", hints: "who people person figure" },
  ];

  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const oneLine = (s) => String(s || "").replace(/\s+/g, " ").trim();
  // A pattern's parts: [{ slot: "a" }, { text: " -> " }, { slot: "b" }].
  function parts(pattern) {
    const out = [];
    const re = /\{([ab])\}/g;
    let pos = 0;
    for (let m; (m = re.exec(pattern));) {
      if (m.index > pos) out.push({ text: pattern.slice(pos, m.index) });
      out.push({ slot: m[1] });
      pos = m.index + m[0].length;
    }
    if (pos < pattern.length) out.push({ text: pattern.slice(pos) });
    return out;
  }
  // A template is usable when its pattern has {a}, no slot twice, something besides slots, and
  // the question uses only slots the pattern has. → an error message, or "".
  function check(t) {
    const p = oneLine(t && t.pattern), q = oneLine(t && t.question);
    if (!p || !q) return "Needs a pattern and a question.";
    const ps = parts(p);
    const slots = ps.filter((x) => x.slot).map((x) => x.slot);
    if (!slots.includes("a")) return "The pattern needs {a}.";
    if (new Set(slots).size !== slots.length) return "Each of {a} and {b} can appear once.";
    if (!ps.some((x) => x.text && x.text.trim())) return "The pattern needs a symbol or word besides {a}/{b}.";
    for (const s of ["a", "b"]) if (q.includes(`{${s}}`) && !slots.includes(s)) return `The question uses {${s}}, which the pattern doesn't have.`;
    return "";
  }
  // The pattern as a regular expression: spaces in it are optional, slots take any text.
  function compile(pattern) {
    const ps = parts(oneLine(pattern));
    const slots = [];
    const src = ps.map((x) => {
      if (x.slot) { slots.push(x.slot); return "(.+?)"; }
      const lit = x.text.trim();
      return lit ? `\\s*${escape(lit).replace(/\s+/g, "\\s*")}\\s*` : "\\s+";
    }).join("");
    return { re: new RegExp(`^\\s*${src}\\s*$`, "iu"), slots };
  }
  function clean(list) {
    const src = Array.isArray(list) && list.length ? list : DEFAULTS;
    return src.map((t) => ({ pattern: oneLine(t.pattern), question: oneLine(t.question), hints: oneLine(t.hints), primary: !!t.primary })).filter((t) => !check(t));
  }
  const fill = (question, a, b) => question.replace(/\{a\}/g, a || "…").replace(/\{b\}/g, b || "…");

  // What you typed → { question, a, b, template (its pattern) | null, terms: [a, b?], hints: [words] }.
  // Without a matching template the text is the question itself (with "?" added) and its content
  // words are the terms. Empty input gives null.
  function parse(input, templates = DEFAULTS) {
    const raw = oneLine(input);
    if (!raw) return null;
    for (const t of clean(templates)) {
      const { re, slots } = compile(t.pattern);
      const m = re.exec(raw);
      if (!m) continue;
      const got = {};
      slots.forEach((s, i) => { got[s] = oneLine(m[i + 1]); });
      if (slots.some((s) => !got[s])) continue;
      return { question: fill(t.question, got.a, got.b), a: got.a, b: got.b || "", template: t.pattern, raw, terms: [got.a, got.b].filter(Boolean), hints: t.hints ? t.hints.split(/\s+/) : [] };
    }
    const question = /[?.!]$/.test(raw) ? raw : `${raw}?`;
    return { question, a: "", b: "", template: null, raw, terms: contentWords(raw), hints: [] };
  }
  // The words of a plain question that carry its meaning (question words and stopwords left out).
  const QUESTION_WORDS = new Set(["what", "why", "how", "when", "where", "who", "which", "whom", "whose", "does", "do", "did", "is", "are", "was", "were", "can", "could", "should", "would", "each", "author", "authors", "think", "say", "says"]);
  function contentWords(text) {
    const SI = typeof SearchIndex !== "undefined" ? SearchIndex : require("./search-index.js");
    const out = [];
    for (const t of SI.tokens(text)) if (!QUESTION_WORDS.has(t.word.toLowerCase()) && !out.some((w) => SI.stem(w) === t.stem)) out.push(t.word.toLowerCase());
    return out.slice(0, 8);
  }

  // The search query for a parsed question. expand(term) → its alternatives (the term, the glossary's
  // synonyms) and perSource(term) → { sourceId: [that author's own phrases] } come from the project.
  function query(parsed, expand = (t) => [t], perSource = () => ({})) {
    if (!parsed) return { groups: [], hints: [] };
    return { groups: parsed.terms.map((t) => ({ alts: [...new Set(expand(t))], perSource: perSource(t) })), hints: parsed.hints };
  }

  // As you type: the templates that fit what's there so far, with their full questions.
  // "practice" → every template with {a} = practice; "practice -" → the ones whose symbol starts
  // with "-"; "practice -> tal" → the connect question with b = "tal…". → [{ pattern, question, complete, insert }]
  // insert: the text that completes the shortcut (put in the box with Tab).
  function suggest(input, templates = DEFAULTS, limit = 8) {
    const raw = String(input || "").replace(/^\s+/, "");
    if (!raw.trim()) return [];
    const out = [];
    const full = parse(raw, templates);
    if (full && full.template) out.push({ pattern: full.template, question: full.question, complete: true, insert: raw });
    for (const t of clean(templates)) {
      if (out.some((o) => o.pattern === t.pattern)) continue;
      const ps = parts(t.pattern);
      if (!ps[0] || ps[0].slot !== "a") continue;
      const lit = ps[1] && ps[1].text ? ps[1].text.trim() : "";
      if (!lit) continue;
      // Where the typed text could have reached in the symbol: "practice", "practice -", "practice ->".
      let a = null, typed = "";
      for (let k = Math.min(lit.length, raw.length); k >= 0; k--) {
        const tail = lit.slice(0, k);
        const rx = new RegExp(`^(.+?)\\s*${escape(tail)}$`, "iu");
        const m = k ? rx.exec(raw.trimEnd()) : null;
        if (m && oneLine(m[1])) { a = oneLine(m[1]); typed = tail; break; }
      }
      if (a === null) {
        // Nothing of the symbol yet: a lone term (no other template's symbol in it).
        if (!/^[\p{L}\p{N}\s'’-]*[\p{L}\p{N}]$/u.test(raw.trim()) || raw.trim().split(/\s+/).length > 4) continue;
        a = oneLine(raw);
      }
      const hasB = ps.some((x) => x.slot === "b");
      const insert = `${a} ${lit}${hasB ? " " : ""}`;
      const question = fill(t.question, a, "");
      if (out.some((o) => o.question === question)) continue; // "->" and "→" ask the same
      out.push({ pattern: t.pattern, question, complete: false, insert, typed, primary: t.primary });
      if (out.length >= limit) break;
    }
    return out.slice(0, limit);
  }

  // The term being typed (for autocompleting a and b): the text after the last symbol, or all of it.
  // → { start, end, text } in the input.
  function termAt(input, caret = String(input || "").length) {
    const s = String(input || "").slice(0, caret);
    const m = /(?:->|→|<>|\bvs\b|^)\s*([^<>→!?[\]]*)$/iu.exec(s);
    const text = m ? m[1] : "";
    const start = caret - text.length;
    return { start, end: caret, text: text.trim() ? text : "" };
  }
  // Terms from the vocabulary that start with what's typed (case and accents ignored), best first:
  // words that begin with it before words that only contain it.
  function complete(fragment, vocab, limit = 6) {
    const SI = typeof SearchIndex !== "undefined" ? SearchIndex : require("./search-index.js");
    const f = SI.fold(fragment).trim();
    if (f.length < 2) return [];
    const seen = new Set(), starts = [], inside = [];
    for (const v of vocab || []) {
      const term = oneLine(v);
      const k = SI.fold(term);
      if (!term || seen.has(k) || k === f) continue;
      seen.add(k);
      if (k.startsWith(f)) starts.push(term);
      else if (k.includes(` ${f}`)) inside.push(term);
    }
    return [...starts, ...inside].slice(0, limit);
  }

  // A word put into the question at the caret (a keyword chip clicked): a space before it when the
  // text before doesn't end in one, the selection (if any) replaced. → { value, caret } (caret after it).
  function insertTerm(value, start, end = start, term) {
    const v = String(value || "");
    const a = Math.max(0, Math.min(start ?? v.length, v.length)), b = Math.max(a, Math.min(end ?? a, v.length));
    const t = oneLine(term);
    const before = v.slice(0, a);
    const lead = before && !/\s$/.test(before) ? " " : "";
    return { value: `${before}${lead}${t}${v.slice(b)}`, caret: a + lead.length + t.length };
  }
  // The shortcut forms to show where you type: one per question (its spellings together), the primary
  // ones (how two things relate, why one matters) first. → [{ shows: "a -> b", spellings, question
  // ("How are A and B related?"), pattern, primary }]
  function forms(templates = DEFAULTS) {
    const out = [];
    const list = clean(templates);
    const primary = list.some((t) => t.primary) ? (t) => t.primary : (t, k) => k < 2;
    list.forEach((t, k) => {
      const question = t.question.replace(/\{a\}/g, "A").replace(/\{b\}/g, "B");
      const shows = t.pattern.replace(/\{a\}/g, "a").replace(/\{b\}/g, "b");
      const f = out.find((x) => x.question === question);
      if (f) { f.spellings.push(shows); if (primary(t, k)) f.primary = true; return; }
      out.push({ shows, spellings: [shows], question, pattern: t.pattern, primary: !!primary(t, k) });
    });
    return [...out.filter((f) => f.primary), ...out.filter((f) => !f.primary)];
  }
  // A shortcut clicked: its pattern goes in the bar, the caret where the first missing term goes.
  // What's typed already (a word, no shortcut yet) becomes {a}; anything else typed (a question, a
  // shortcut) is kept, the pattern after it. Nothing typed is ever thrown away.
  function insertPattern(value, pattern, templates = DEFAULTS) {
    const typed = oneLine(value);
    const a = typed && !(parse(typed, templates) || {}).template && !/[?.!]$/.test(typed) ? typed : "";
    let text = "", caret = -1;
    for (const x of parts(oneLine(pattern))) {
      if (x.slot === "a" && a) text += a;
      else if (x.slot) { if (caret < 0) caret = text.length; }
      else text += x.text;
    }
    const lead = typed && !a ? (/^\s/.test(text) ? typed : `${typed} `) : "";
    return { value: lead + text, caret: lead.length + (caret < 0 ? text.length : caret) };
  }

  return { KEY, DEFAULTS, parts, check, compile, clean, parse, contentWords, query, suggest, termAt, complete, insertTerm, forms, insertPattern };
})();
if (typeof module !== "undefined") module.exports = QuestionTemplates;
