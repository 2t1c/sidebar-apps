// Research mode's two small dialogs, shared by the Reader, the research view and the side panel:
//   QuestionBox.open({ prefill, context })  "Add a question" (the Q key, the "?" in the selection
//     popover, Listen's "Add question"): one line, prefilled with the selection as {a}; the full
//     question shows as you type (shortcut templates), with the templates and your terms to pick
//     with ↑↓ and Tab. Enter adds it to the active project (the Inbox when there's none), with
//     where you were (context: { itemId, index, charIndex, text }).
//   QuestionBox.tag({ ref, source })  "Add to project": tags (claim, evidence, definition, question,
//     example), your own topics, and optionally the question it's evidence for.
// Needs ProjectsModel, ProjectsStore and QuestionTemplates. Built with DOM calls only.
// `var`, so pages find it as window.QuestionBox.
var QuestionBox = (() => {
  const M = ProjectsModel;
  const T = QuestionTemplates;
  let box = null, tagEl = null, state = null;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const composing = (e) => e.isComposing || e.keyCode === 229;

  async function templates() {
    const saved = (await chrome.storage.local.get(T.KEY).catch(() => ({})))[T.KEY];
    return T.clean(saved);
  }
  async function projectsList() {
    const list = (await ProjectsStore.list().catch(() => [])).filter((p) => !p.archived);
    if (!list.some((p) => p.id === M.INBOX)) list.push(M.inbox());
    return list;
  }
  function fillSelect(select, list, chosen) {
    select.replaceChildren(...list.map((p) => { const o = el("option", "", p.title); o.value = p.id; return o; }));
    select.value = list.some((p) => p.id === chosen) ? chosen : M.INBOX;
  }

  // ── Add a question ──
  function build() {
    box = el("div", "qbox");
    box.hidden = true;
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", "Add a question");
    const head = el("div", "qbox-head");
    const label = el("label", "qbox-to", "Question for ");
    const select = el("select", "qbox-project");
    select.setAttribute("aria-label", "Project");
    label.append(select);
    const close = el("button", "qbox-close", "Esc");
    close.type = "button";
    close.title = "Close";
    head.append(label, close);
    const input = el("input", "qbox-input");
    input.type = "text";
    input.placeholder = "practice -> talent · focus ! · habit ?def · or any question";
    input.setAttribute("aria-label", "Question");
    input.autocomplete = "off";
    input.spellcheck = false;
    const expansion = el("p", "qbox-expansion");
    expansion.setAttribute("aria-live", "polite");
    const list = el("ul", "qbox-suggest");
    list.setAttribute("role", "listbox");
    const ctx = el("p", "qbox-context");
    const foot = el("div", "qbox-foot");
    const hint = el("span", "qbox-hint", "Enter adds · Tab completes · ↑↓ choose");
    const add = el("button", "qbox-add", "Add question");
    add.type = "button";
    foot.append(hint, add);
    box.append(head, input, expansion, list, ctx, foot);
    document.body.append(box);
    close.addEventListener("click", hide);
    add.addEventListener("click", submit);
    input.addEventListener("input", render);
    input.addEventListener("keydown", (e) => {
      if (composing(e)) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); hide(); return; }
      if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (state.pick >= 0) choose(state.pick); else submit(); return; }
      if (e.key === "Tab" && state.items.length) { e.preventDefault(); choose(state.pick >= 0 ? state.pick : 0); return; }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!state.items.length) return;
        e.preventDefault();
        const n = state.items.length;
        state.pick = e.key === "ArrowDown" ? (state.pick + 1) % n : state.pick <= 0 ? n - 1 : state.pick - 1;
        paintPick();
      }
      e.stopPropagation(); // the Reader's own keys (B, C, H, Space…) stay out of the box
    });
    input.addEventListener("keyup", (e) => e.stopPropagation());
    box.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); hide(); } });
    document.addEventListener("mousedown", (e) => { if (!box.hidden && !box.contains(e.target)) hide(); }, true);
  }
  const $in = () => box.querySelector(".qbox-input");

  // What's typed → the full question, and the suggestions under it: the shortcut templates that
  // fit, then terms from your project (glossary, earlier questions, keywords) for the part being typed.
  function render() {
    const value = $in().value;
    const parsed = T.parse(value, state.templates);
    box.querySelector(".qbox-expansion").textContent = parsed ? parsed.question : "";
    box.querySelector(".qbox-expansion").classList.toggle("templated", !!(parsed && parsed.template));
    const items = [];
    const at = T.termAt(value, $in().selectionStart ?? value.length);
    for (const term of T.complete(at.text, state.vocab, 5)) items.push({ kind: "term", label: term, apply: () => value.slice(0, at.start) + term + value.slice(at.end) });
    for (const s of T.suggest(value, state.templates, 6)) if (!s.complete) items.push({ kind: "template", label: s.question, detail: s.insert.trim(), apply: () => s.insert });
    state.items = items.slice(0, 9);
    state.pick = -1;
    const list = box.querySelector(".qbox-suggest");
    list.replaceChildren(...state.items.map((it, i) => {
      const li = el("li", `qbox-item ${it.kind}`);
      li.setAttribute("role", "option");
      li.append(el("span", "qbox-item-label", it.label));
      if (it.detail) li.append(el("span", "qbox-item-detail", it.detail));
      li.addEventListener("mousedown", (e) => { e.preventDefault(); choose(i); });
      return li;
    }));
    list.hidden = !state.items.length;
    box.querySelector(".qbox-add").disabled = !parsed;
  }
  function paintPick() {
    [...box.querySelectorAll(".qbox-item")].forEach((li, i) => li.setAttribute("aria-selected", String(i === state.pick)));
  }
  function choose(i) {
    const it = state.items[i];
    if (!it) return;
    const next = it.apply();
    $in().value = next;
    $in().setSelectionRange(next.length, next.length);
    render();
    $in().focus();
  }
  async function vocabFor(id) {
    const p = await ProjectsStore.get(id).catch(() => null);
    return p ? M.vocabulary(p) : [];
  }

  // opts: { prefill, context, project, onAdded(question, project) }
  async function open(opts = {}) {
    if (!box) build();
    if (tagEl) tagEl.hidden = true;
    const [tpl, list, active] = await Promise.all([templates(), projectsList(), opts.project ? Promise.resolve(opts.project) : ProjectsStore.activeId()]);
    state = { templates: tpl, vocab: await vocabFor(active), items: [], pick: -1, context: opts.context || null, onAdded: opts.onAdded || null };
    const select = box.querySelector(".qbox-project");
    fillSelect(select, list, active);
    select.onchange = async () => { state.vocab = await vocabFor(select.value); render(); };
    const prefill = M.oneLine(opts.prefill).slice(0, 120);
    $in().value = prefill ? `${prefill} ` : "";
    const c = state.context;
    box.querySelector(".qbox-context").textContent = c && c.text ? `From: “${c.text.length > 140 ? `${c.text.slice(0, 138)}…` : c.text}”` : "";
    box.querySelector(".qbox-context").hidden = !(c && c.text);
    box.hidden = false;
    render();
    $in().focus();
    $in().setSelectionRange($in().value.length, $in().value.length);
  }
  function hide() { if (box) box.hidden = true; }
  async function submit() {
    const parsed = T.parse($in().value, state.templates);
    if (!parsed) return;
    const id = box.querySelector(".qbox-project").value || M.INBOX;
    let added = null;
    const p = await ProjectsStore.mutate(id, (x) => { const r = M.addQuestion(x, parsed, state.context); added = r.question; return r.project; });
    hide();
    toast(added ? `Question added to ${p ? p.title : "the project"}` : "Couldn't add the question");
    if (added && state.onAdded) state.onAdded(added, p);
  }

  // ── Add to project (tags) ──
  function buildTag() {
    tagEl = el("div", "qbox qtag");
    tagEl.hidden = true;
    tagEl.setAttribute("role", "dialog");
    tagEl.setAttribute("aria-label", "Add to project");
    const head = el("div", "qbox-head");
    const label = el("label", "qbox-to", "Add to ");
    const select = el("select", "qbox-project");
    select.setAttribute("aria-label", "Project");
    label.append(select);
    const close = el("button", "qbox-close", "Esc");
    close.type = "button";
    head.append(label, close);
    const quote = el("p", "qtag-quote");
    const chips = el("div", "qtag-tags");
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", "Tags");
    for (const t of M.TAGS) {
      const b = el("button", "qtag-tag", t);
      b.type = "button";
      b.dataset.tag = t;
      b.setAttribute("aria-pressed", "false");
      b.addEventListener("click", () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")));
      chips.append(b);
    }
    const topics = el("input", "qbox-input qtag-topics");
    topics.placeholder = "Topics, separated by commas (optional)";
    topics.setAttribute("aria-label", "Topics");
    const qlabel = el("label", "qtag-q", "Evidence for ");
    const qselect = el("select", "qtag-question");
    qselect.setAttribute("aria-label", "Question");
    qlabel.append(qselect);
    const foot = el("div", "qbox-foot");
    const save = el("button", "qbox-add", "Add to project");
    save.type = "button";
    foot.append(el("span", "qbox-hint", "Tags and topics are yours: they file the passage, nothing more."), save);
    tagEl.append(head, quote, chips, topics, qlabel, foot);
    document.body.append(tagEl);
    close.addEventListener("click", () => { tagEl.hidden = true; });
    tagEl.addEventListener("keydown", (e) => {
      if (composing(e)) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); tagEl.hidden = true; return; }
      if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); save.click(); }
      e.stopPropagation();
    });
    select.addEventListener("change", () => fillQuestions(select.value));
    save.addEventListener("click", saveTag);
    document.addEventListener("mousedown", (e) => { if (!tagEl.hidden && !tagEl.contains(e.target)) tagEl.hidden = true; }, true);
  }
  let tagRef = null, tagDone = null;
  async function fillQuestions(id, chosen = "") {
    const p = await ProjectsStore.get(id).catch(() => null);
    const qs = p ? p.questions : [];
    const sel = tagEl.querySelector(".qtag-question");
    const none = el("option", "", "No question");
    none.value = "";
    sel.replaceChildren(none, ...qs.map((q) => { const o = el("option", "", q.text); o.value = q.id; return o; }));
    sel.value = qs.some((q) => q.id === chosen) ? chosen : p && p.activeQuestion && !chosen ? p.activeQuestion : "";
    tagEl.querySelector(".qtag-q").hidden = !qs.length;
  }
  // opts: { ref: { itemId, index, start, endIndex, end, text }, source: { id, title, author, kind }, project, questionId, onDone }
  async function tag(opts = {}) {
    if (!opts.ref || !opts.ref.text) return;
    if (!tagEl) buildTag();
    if (box) box.hidden = true;
    tagRef = opts;
    tagDone = opts.onDone || null;
    const [list, active] = await Promise.all([projectsList(), opts.project ? Promise.resolve(opts.project) : ProjectsStore.activeId()]);
    fillSelect(tagEl.querySelector(".qbox-project"), list, active);
    await fillQuestions(tagEl.querySelector(".qbox-project").value, opts.questionId || "");
    const t = opts.ref.text;
    tagEl.querySelector(".qtag-quote").textContent = `“${t.length > 220 ? `${t.slice(0, 218)}…` : t}”`;
    for (const b of tagEl.querySelectorAll(".qtag-tag")) b.setAttribute("aria-pressed", "false");
    tagEl.querySelector(".qtag-topics").value = "";
    tagEl.hidden = false;
    tagEl.querySelector(".qtag-tag").focus();
  }
  async function saveTag() {
    const opts = tagRef;
    if (!opts) return;
    const id = tagEl.querySelector(".qbox-project").value || M.INBOX;
    const tags = [...tagEl.querySelectorAll('.qtag-tag[aria-pressed="true"]')].map((b) => b.dataset.tag);
    const topics = tagEl.querySelector(".qtag-topics").value.split(",").map((s) => s.trim()).filter(Boolean);
    const questionId = tagEl.querySelector(".qtag-question").value || null;
    let passage = null;
    const p = await ProjectsStore.mutate(id, (x) => {
      let next = opts.source ? M.addSource(x, opts.source) : x;
      const r = M.tagPassage(next, opts.ref, { tags, topics, questionId });
      passage = r.passage;
      return r.project;
    });
    tagEl.hidden = true;
    toast(passage ? `Added to ${p ? p.title : "the project"}` : "Couldn't add it");
    if (passage && tagDone) tagDone(passage, p);
  }

  // The page's own toast when it has one (the Reader's, the panel's), else a small one here.
  let toastEl = null, toastTimer = null;
  function toast(text) {
    if (window.ReaderHost && window.ReaderHost.showToast) { window.ReaderHost.showToast(text); return; }
    if (typeof window.toast === "function") { window.toast(text); return; }
    if (!toastEl) { toastEl = el("p", "qbox-toast"); toastEl.setAttribute("role", "status"); document.body.append(toastEl); }
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2400);
  }
  const isOpen = () => !!((box && !box.hidden) || (tagEl && !tagEl.hidden));

  return { open, hide, tag, isOpen, toast };
})();
