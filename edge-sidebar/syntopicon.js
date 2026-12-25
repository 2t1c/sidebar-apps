// The research view (syntopicon.html), after Adler & Van Doren's syntopical reading. Administrative
// only: it collects, finds, ranks, quotes, links and records; you do all the thinking.
//   (no query)      your projects, a new one, question shortcuts and AI settings
//   ?project=ID     a project: a stage bar (Sources · Inspect · Ask · Collect · Organize · Write, each
//                   usable any time) and the stage's panel beside Reader panes (reader.html?pane=N, one
//                   source each, three at first, up to six) and, if you like, the canvas in a pane slot;
//                   the question bar, always at the top, finds the passages to look at (local index,
//                   optional AI re-rank). Each source can be scoped to chosen chapters: panes open there
//                   and dim the rest, and every search, keyword and count stays inside the scope.
//   ?book=ID        a book's own canvas (its whole-book or a saved scope's), beside the book
//   ?topics=1       the Syntopicon: topics across all your projects → passages
(() => {
  const M = ProjectsModel, T = QuestionTemplates, CM = CanvasModel, R = RerankModel;
  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(location.search);
  const READER = chrome.runtime.getURL("reader.html");
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; };
  const btn = (cls, text, title, fn) => { const b = el("button", cls, text); b.type = "button"; if (title) b.title = title; if (fn) b.addEventListener("click", fn); return b; };
  const input = (cls, value, placeholder, onChange, { area = false, live = false } = {}) => {
    const n = el(area ? "textarea" : "input", cls);
    if (!area) n.type = "text";
    n.value = value || "";
    if (placeholder) n.placeholder = placeholder;
    n.setAttribute("aria-label", placeholder || cls);
    let t = null;
    n.addEventListener(live ? "input" : "change", () => { clearTimeout(t); t = setTimeout(() => onChange(n.value), live ? 500 : 0); });
    n.addEventListener("keydown", (e) => { if (!area && e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); n.blur(); onChange(n.value); } });
    return n;
  };
  const cut = (t, n) => { const s = M.oneLine(t); return s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : s; };
  let toastTimer = null;
  // toast(text) or toast(text, { label: "Undo", run }): a button in it, and longer on screen.
  function toast(text, action = null) {
    const t = $("#syn-toast");
    t.textContent = text;
    if (action) t.append(btn("syn-toast-action", action.label, "", () => { t.hidden = true; action.run(); }));
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, action ? 6000 : 2600);
  }
  window.toast = toast;

  // ── The search worker ──
  let worker = null;
  function ask(op, msg = {}) {
    if (!worker) {
      worker = new Worker("search-worker.js");
      worker.pending = new Map();
      worker.onmessage = (e) => { const p = worker.pending.get(e.data.rid); if (p) { worker.pending.delete(e.data.rid); e.data.ok ? p.res(e.data.result) : p.rej(new Error(e.data.error)); } };
    }
    const rid = Math.random().toString(36).slice(2);
    return new Promise((res, rej) => { worker.pending.set(rid, { res, rej }); worker.postMessage({ ...msg, rid, op }); });
  }
  // Your library: books, and saved articles with text.
  async function library() {
    const queue = ((await chrome.storage.local.get(ListenModel.QUEUE_KEY).catch(() => ({})))[ListenModel.QUEUE_KEY]) || [];
    return queue.filter((q) => q.source === "file" ? !q.scanned : (q.readLater || ListenModel.isSaved(q) || (q.paragraphs || []).length));
  }
  const sourceSpec = (q) => ({ id: q.id, title: q.title, author: q.source === "file" ? q.author : q.site || "", source: q.source });

  // ── Home: your projects ──
  async function home() {
    document.title = "Research";
    $("#syn-title").textContent = "Research projects";
    $("#syn-home-link").hidden = true;
    const page = $("#syn-page");
    const [projects, lib] = await Promise.all([ProjectsStore.list(), library()]);
    const list = el("ul", "syn-projects");
    for (const p of projects.filter((x) => !x.archived)) list.append(projectRow(p));
    const archived = projects.filter((x) => x.archived);
    const form = newProjectForm(lib);
    const intro = el("p", "syn-lead", "Research one question across several books and articles. The view finds and marks the passages to read; you read, judge and write.");
    const mine = projects.some((x) => !x.archived);
    page.replaceChildren(...(mine ? [el("h2", "syn-h", "Your projects"), list, form] : [intro, form]));
    if (archived.length) { const d = el("details", "syn-archived"); d.append(el("summary", "", `Archived (${archived.length})`)); const ul = el("ul", "syn-projects"); for (const p of archived) ul.append(projectRow(p)); d.append(ul); page.append(d); }
    const settings = settingsEl();
    if (location.hash === "#settings") settings.open = true;
    page.append(settings);
  }
  function projectRow(p) {
    const li = el("li", "syn-project");
    const a = el("a", "syn-project-title", p.title);
    a.href = `syntopicon.html?project=${encodeURIComponent(p.id)}`;
    const same = M.fold(p.question) === M.fold(p.title);
    li.append(a, el("span", "syn-hint", `${p.sources.length} ${p.sources.length === 1 ? "source" : "sources"} · ${p.questions.length} ${p.questions.length === 1 ? "question" : "questions"}${p.question && !same ? ` · ${cut(p.question, 60)}` : ""}`));
    if (p.id !== M.INBOX) {
      li.append(btn("syn-link", "Rename", "", async () => { const t = prompt("Project name", p.title); if (t) { await ProjectsStore.mutate(p.id, (x) => M.rename(x, t)); home(); } }),
        btn("syn-link", p.archived ? "Restore" : "Archive", "", async () => { await ProjectsStore.mutate(p.id, (x) => M.archive(x, !x.archived)); home(); }));
    }
    return li;
  }
  function newProjectForm(lib) {
    const box = el("section", "syn-new");
    box.append(el("h2", "syn-h", "New project"));
    const title = input("syn-input", "", "Project name (e.g. Talent)", () => {});
    const question = input("syn-input", "", "Your question (e.g. Is talent made or born?)", () => {});
    const chosen = new Set();
    const picker = sourcePicker(lib, {
      placeholder: "Filter your books and saved articles", empty: "", chosen,
      row: (q) => {
        const label = el("label", "syn-pick");
        const cb = el("input");
        cb.type = "checkbox";
        cb.value = q.id;
        cb.checked = chosen.has(q.id);
        cb.addEventListener("change", () => { if (cb.checked) chosen.add(q.id); else chosen.delete(q.id); picker.redraw(); });
        label.append(cb, el("span", "syn-pick-title", q.title), el("span", "syn-hint", pickMeta(q)));
        return label;
      },
    });
    const create = btn("syn-primary", "Create project", "", async () => {
      const sources = lib.filter((q) => chosen.has(q.id)).map(sourceSpec);
      const p = M.create({ title: title.value, question: question.value, sources });
      await ProjectsStore.create(p);
      await ProjectsStore.setActive(p.id);
      location.href = `syntopicon.html?project=${encodeURIComponent(p.id)}`;
    });
    create.id = "syn-create";
    const step = (n, text, hint) => { const h = el("h3", "syn-step-h"); h.append(el("span", "syn-step-n", String(n)), document.createTextNode(` ${text}`)); if (hint) h.append(el("span", "syn-hint", ` ${hint}`)); return h; };
    box.append(step(1, "Name your question"), title, question, step(2, "Add sources", "· whole books, or only the chapters that matter (choose them in the project)"), picker.el);
    if (!lib.length) box.append(el("p", "syn-hint", "Your books and saved articles appear here: add some in Listen first."));
    box.append(create, el("p", "syn-hint syn-step-3", "3 Then ask: type your question in the bar at the top of the project."));
    return box;
  }
  // Your library as a compact list to choose from: a search box, then Books and Articles, each with its
  // count, in a box of its own height (the page doesn't grow with the library). row(q) draws one entry.
  const pickMeta = (q) => (q.source === "file" ? q.author || "Book" : q.site || "Article");
  function sourcePicker(items, { placeholder, empty, row, chosen = null }) {
    const box = el("div", "syn-picker");
    const filter = input("syn-input syn-picker-filter", "", placeholder, () => {}, { live: true });
    filter.type = "search";
    const count = el("span", "syn-hint syn-picker-count");
    const picks = el("div", "syn-picks");
    const draw = () => {
      const f = SearchIndex.fold(filter.value);
      const shown = items.filter((q) => !f || SearchIndex.fold(`${q.title} ${q.author || ""} ${q.site || ""}`).includes(f));
      const groups = [["Books", shown.filter((q) => q.source === "file")], ["Articles", shown.filter((q) => q.source !== "file")]].filter(([, l]) => l.length);
      picks.replaceChildren(...groups.flatMap(([name, l]) => [el("p", "syn-picks-group", `${name} · ${l.length}`), ...l.map(row)]));
      if (!shown.length) picks.replaceChildren(el("p", "syn-hint syn-picks-none", items.length ? "Nothing matches." : empty));
      if (chosen) count.textContent = chosen.size ? `${chosen.size} selected` : "";
    };
    filter.addEventListener("input", draw);
    const top = el("div", "syn-picker-top");
    top.append(filter, count);
    box.append(top, picks);
    draw();
    return { el: box, input: filter, redraw: draw };
  }
  // Settings: the question shortcuts (pattern → question), and the AI model.
  function settingsEl() {
    const d = el("details", "syn-settings");
    d.append(el("summary", "", "Question shortcuts and AI"));
    const rows = el("div", "syn-tpl");
    let list = [];
    const draw = () => rows.replaceChildren(...list.map((t, k) => {
      const row = el("div", "syn-tpl-row");
      const pat = input("syn-input mono", t.pattern, "{a} -> {b}", (v) => { list[k].pattern = v; });
      const q = input("syn-input", t.question, "How are {a} and {b} related?", (v) => { list[k].question = v; });
      row.append(pat, q, btn("syn-link", "Remove", "", () => { list.splice(k, 1); draw(); }));
      return row;
    }));
    chrome.storage.local.get([T.KEY, R.SETTINGS_KEY]).then((d0) => { list = T.clean(d0[T.KEY]).map((t) => ({ ...t })); draw(); model.value = (d0[R.SETTINGS_KEY] || {}).model || R.DEFAULT_MODEL; });
    const msg = el("p", "syn-hint");
    const save = btn("syn-btn", "Save shortcuts", "", async () => {
      const bad = list.map((t) => T.check(t)).find(Boolean);
      if (bad) { msg.textContent = bad; return; }
      await chrome.storage.local.set({ [T.KEY]: list });
      msg.textContent = "Saved.";
    });
    const add = btn("syn-link", "Add a shortcut", "", () => { list.push({ pattern: "", question: "", hints: "" }); draw(); });
    const reset = btn("syn-link", "Back to the defaults", "", async () => { await chrome.storage.local.remove(T.KEY); list = T.clean(null).map((t) => ({ ...t })); draw(); });
    const model = input("syn-input mono", "", "OpenRouter model", async (v) => { const cur = (await chrome.storage.local.get(R.SETTINGS_KEY))[R.SETTINGS_KEY] || {}; await chrome.storage.local.set({ [R.SETTINGS_KEY]: { ...cur, model: M.oneLine(v) || R.DEFAULT_MODEL } }); });
    d.append(el("p", "syn-hint", "{a} and {b} are the terms you type. The first two are the core questions: how ideas relate, and why one matters."), rows, el("div", "syn-row"), msg,
      el("p", "syn-hint", "AI re-rank model (uses the OpenRouter key saved in Listen › Audio downloads; it only orders passages):"), model);
    d.querySelector(".syn-row").append(add, reset, save);
    return d;
  }

  // ── The Syntopicon: topics across all your projects ──
  async function topics() {
    document.title = "Syntopicon";
    $("#syn-title").textContent = "Syntopicon";
    $("#syn-topics-link").hidden = true;
    const page = $("#syn-page");
    const index = M.topicIndex(await ProjectsStore.list());
    const search = input("syn-input", "", "Search topics and passages", () => {}, { live: true });
    const listEl = el("div", "syn-topics");
    const draw = () => {
      const shown = M.searchTopics(index, search.value);
      listEl.replaceChildren(...(shown.length ? shown.map((t) => {
        const d = el("details", "syn-topic");
        d.append(el("summary", "", `${t.topic} · ${t.entries.length} ${t.entries.length === 1 ? "passage" : "passages"} · ${t.projects} ${t.projects === 1 ? "project" : "projects"}`));
        for (const e of t.entries) {
          const row = el("div", "syn-entry");
          const a = el("a", "syn-quote", `“${cut(e.text, 260)}”`);
          a.href = M.readerLink(READER, e);
          a.target = "_blank";
          row.append(a, el("span", "syn-hint", `${e.author || e.source || "source"} · ${e.projectTitle}${e.via === "term" ? " · term usage" : e.tags && e.tags.length ? ` · ${e.tags.join(", ")}` : ""}`));
          d.append(row);
        }
        return d;
      }) : [el("p", "syn-hint", "No topics yet. Your glossary terms, and the topics you give tagged passages, appear here.")]));
    };
    search.addEventListener("input", draw);
    draw();
    page.replaceChildren(search, listEl);
  }

  // ── A book's own canvas ──
  async function bookCanvas(itemId) {
    const lib = await library();
    const q = lib.find((x) => x.id === itemId) || { id: itemId, title: "Book" };
    document.title = `Canvas · ${q.title}`;
    $("#syn-title").textContent = q.title;
    $("#syn-main").classList.add("book-mode");
    let rec = (await ProjectsStore.inspection(itemId)) || InspectModel.blank(itemId, { title: q.title, author: q.author });
    if (params.has("scope")) rec = InspectModel.chooseScope(rec, params.get("scope"));
    const page = $("#syn-page");
    const scopeSel = el("select", "syn-select");
    scopeSel.setAttribute("aria-label", "Scope");
    const fill = () => { scopeSel.replaceChildren(...[{ id: "", name: "Whole book" }, ...rec.scopes].map((s) => { const o = el("option", "", s.name); o.value = s.id || ""; return o; })); scopeSel.value = rec.scope || ""; };
    fill();
    const host = el("div", "syn-canvas-host");
    const paneBox = el("div", "syn-book-pane");
    const frame = el("iframe", "syn-frame");
    frame.src = `${READER}?item=${encodeURIComponent(itemId)}&pane=0`;
    paneBox.append(frame);
    const head = el("div", "syn-row");
    head.append(el("span", "syn-hint", "Canvas for"), scopeSel, el("span", "syn-hint", "Pull it into a project from the project's canvas."));
    const wrap = el("div", "syn-book");
    wrap.append(host, paneBox);
    page.replaceChildren(head, wrap);
    let view = null;
    const make = () => {
      view = CanvasView.create(host, {
        load: async () => InspectModel.canvasOf(rec),
        save: async (c) => { rec = await ProjectsStore.mutateInspection(itemId, (r) => InspectModel.setCanvas(InspectModel.chooseScope(r, rec.scope), c), { title: q.title, author: q.author }); },
        sources: () => [{ id: itemId, title: q.title, author: q.author }],
        openRef: (r) => paneCall(frame, (x) => x.jump(r.index, r.start || 0)),
        suggest: (a, b) => suggestFor(a, b, [itemId]),
      });
    };
    make();
    scopeSel.addEventListener("change", async () => { rec = await ProjectsStore.mutateInspection(itemId, (r) => InspectModel.chooseScope(r, scopeSel.value || null)); make(); });
    window.SyntopiconHost = { projectId: () => undefined, reload: () => {}, paneEvent: () => {}, addToCanvas: (spec) => view && view.add(spec), view: () => view };
  }
  const paneCall = (frame, fn) => { try { const w = frame.contentWindow; if (w && w.ReaderResearch) return fn(w.ReaderResearch); } catch {} return null; };
  // Candidate relations between two terms: passages where both occur, from the local index.
  async function suggestFor(a, b, sources, ranges = null) {
    await ask("load", { sources: sources.map((id) => ({ id })) });
    const r = await ask("search", { query: { groups: [{ alts: [a] }, { alts: [b] }], hints: [] }, sources, perSource: 40, ranges });
    const hits = r.all.filter((h) => h.groups >= 2).map((h) => ({ itemId: h.id, index: h.index, text: h.text }));
    return CM.suggest(hits, a, b);
  }

  // ── A project ──
  let project = null, lib = [], panes = [], focused = null, results = null, canvasOn = false, canvasView = null, stage = "passages";
  const paneFrames = new Map(); // pane id → { frame, itemId, cell, pos, scopeBtn, whole }
  const lastView = {};          // stage-bar step → the view last used in it (Collect: questions or terms…)
  const stageInfo = (id) => M.STAGES.find((x) => x.id === id) || M.STAGES[2];
  async function openProject(id) {
    project = await ProjectsStore.get(id);
    if (!project) { $("#syn-page").replaceChildren(el("p", "syn-hint", "This project isn't here any more.")); return; }
    lib = await library();
    await ProjectsStore.setActive(project.id);
    ProjectsStore.scheduleNote(project.id, 300);
    document.title = `${project.title} · Research`;
    $("#syn-page").hidden = true;
    for (const s of ["#syn-stage", "#syn-panes", "#syn-qbar", "#syn-stages", "#syn-more"]) $(s).hidden = false;
    $("#syn-topics-link").hidden = true;
    let saved = null;
    try { saved = localStorage.getItem(`syn-stage:${project.id}`); canvasOn = localStorage.getItem(`syn-canvas:${project.id}`) === "1"; } catch {}
    // First run: Sources until there are some; then Ask (or where you were).
    stage = !project.sources.length ? "bibliography" : saved && M.STAGES.some((s) => s.id === saved) ? saved : "passages";
    lastView[M.groupOf(stage).id] = stage;
    const ai = (await chrome.storage.local.get(R.SETTINGS_KEY))[R.SETTINGS_KEY] || {};
    $("#syn-ai").checked = !!ai.on;
    $("#syn-ai-expand").checked = ai.expand !== false;
    $("#syn-canvas-toggle").setAttribute("aria-pressed", String(canvasOn));
    renderHeader();
    buildPanes();
    renderStage();
    renderQuestionBar();
    setTimeout(() => prepareVectors(), 600); // meaning vectors, in the background
  }
  const sourceIds = (p) => (p ? p.sources.map((s) => s.id).join() : "");
  async function reload() {
    if (!project) return;
    const fresh = await ProjectsStore.get(project.id);
    if (!fresh) return;
    const scopesChanged = JSON.stringify(fresh.sources.map((s) => s.scope)) !== JSON.stringify(project.sources.map((s) => s.scope));
    if (sourceIds(fresh) !== sourceIds(project)) setTimeout(() => prepareVectors(), 0);
    project = fresh;
    renderHeader();
    if (openIds().join() !== [...paneFrames.values()].map((p) => p.itemId).join()) buildPanes();
    else if (scopesChanged) for (const p of paneFrames.values()) applyScope(p, false);
    renderStage();
  }
  async function update(fn) {
    const before = sourceIds(project);
    const next = await ProjectsStore.mutate(project.id, fn);
    if (next) project = next;
    if (sourceIds(project) !== before) setTimeout(() => prepareVectors(), 0); // a source joined: its meaning, in the background
    renderHeader();
    return project;
  }
  function go(id) {
    stage = id;
    lastView[M.groupOf(id).id] = id;
    try { localStorage.setItem(`syn-stage:${project.id}`, stage); } catch {}
    if (id === "canvas" && !canvasOn) setCanvas(true);
    renderHeader();
    renderStage();
    renderQuestionBar(); // the bar logs on Inspect and asks elsewhere
  }
  // The stage bar: Sources · Inspect · Ask · Collect · Organize · Write, each with a tiny progress hint.
  function renderHeader() {
    const t = $("#syn-title");
    t.textContent = project.title;
    t.title = "Click to rename";
    t.onclick = async () => { const v = prompt("Project name", project.title); if (v) { await update((p) => M.rename(p, v)); } };
    const prog = M.progress(project);
    const cur = M.groupOf(stage).id;
    $("#syn-stages").replaceChildren(...M.GROUPS.map((g) => {
      const b = btn("syn-stage-tab", "", g.views.map((v) => `${stageInfo(v).label} (${stageInfo(v).adler})`).join(" · "), () => go(lastView[g.id] || g.views[0]));
      b.append(el("span", "syn-stage-name", g.title));
      if (prog[g.id]) b.append(el("span", "syn-stage-hint", prog[g.id]));
      b.dataset.stage = g.id;
      b.setAttribute("aria-current", String(g.id === cur));
      return b;
    }));
    // "How this works": beside the stage bar, not in it (the bar scrolls sideways when narrow; this
    // stays in view, as a book icon alone under 900px).
    if (!document.getElementById("syn-how-link")) {
      const how = btn("syn-link syn-how-link", "", "How this works: how to do the research, and how this was designed", showHow);
      how.id = "syn-how-link";
      how.setAttribute("aria-label", "How this works");
      const icon = contentsIcon();
      icon.firstChild.setAttribute("d", "M4 5.5c3-1 5.5-.8 8 1 2.5-1.8 5-2 8-1V19c-3-1-5.5-.8-8 1-2.5-1.8-5-2-8-1zM12 6.5V20");
      how.append(icon, el("span", "syn-how-label", "How this works"));
      $("#syn-stages").after(how);
    }
    renderGuide();
  }

  // ── Panes ──
  const sourceOf = (id) => project.sources.find((s) => s.id === id) || lib.map(sourceSpec).find((s) => s.id === id) || { id, title: "Source", author: "" };
  // The sources open as panes: your choice, else the top relevant ones (best passages first once you've asked).
  const openIds = () => M.paneSources(project, results ? M.rankSources(results.hits) : null).slice(0, canvasOn ? 5 : 6);
  function layoutOf(n) {
    const portrait = innerHeight > innerWidth * 0.9;
    if (n <= 1) return [1, 1];
    if (n === 2) return portrait ? [1, 2] : [2, 1];
    if (n === 3) return portrait ? [1, 3] : [3, 1];
    if (n === 4) return [2, 2];
    return portrait ? [2, 3] : [3, 2];
  }
  let colFr = null, rowFr = null;
  // Frames that stay are never moved in the page (moving an iframe reloads it): only their grid
  // places change; new ones are appended, closed ones removed.
  let canvasCellEl = null;
  function buildPanes() {
    const box = $("#syn-panes");
    const ids = openIds();
    for (const [pid, p] of paneFrames) if (!ids.includes(p.itemId)) { p.cell.remove(); paneFrames.delete(pid); }
    for (const n of [...box.children]) if (!n.classList.contains("syn-pane") || (n === canvasCellEl && !canvasOn)) n.remove();
    if (!canvasOn) canvasCellEl = null;
    const slots = [...(canvasOn ? ["canvas"] : []), ...ids];
    const [cols, rows] = layoutOf(slots.length || 1);
    colFr = Array(cols).fill(1);
    rowFr = Array(rows).fill(1);
    applyGrid();
    const cells = slots.map((slot) => {
      if (slot === "canvas") { if (!canvasCellEl) { canvasCellEl = canvasCell(); box.append(canvasCellEl); } return canvasCellEl; }
      let entry = [...paneFrames.values()].find((p) => p.itemId === slot);
      if (!entry) { entry = makePane(slot); box.append(entry.cell); }
      return entry.cell;
    });
    if (!slots.length) box.append(emptyPanes());
    box.append(...gutters(cols, rows));
    cells.forEach((c, k) => { c.style.gridColumn = String(2 * (k % cols) + 1); c.style.gridRow = String(2 * Math.floor(k / cols) + 1); });
    panes = [...paneFrames.values()];
    if (results) applyResults();
  }
  // Nothing to show yet: say exactly what to do next.
  function emptyPanes() {
    const box = el("div", "syn-nopanes");
    if (!project.sources.length) {
      box.append(el("p", "syn-empty-h", "Your sources open here, side by side."), firstRunEl());
    } else {
      box.append(el("p", "syn-hint", "No source is open. Sources you mark Not relevant stay closed."), btn("syn-btn", "Open the sources", "", async () => { await update((p) => M.setPanes(p, null)); buildPanes(); }));
    }
    return box;
  }
  function applyGrid() {
    const box = $("#syn-panes");
    box.style.gridTemplateColumns = colFr.map((f) => `minmax(0, ${f}fr)`).join(" 6px ");
    box.style.gridTemplateRows = rowFr.map((f) => `minmax(0, ${f}fr)`).join(" 6px ");
  }
  // Drag a gutter to resize the columns or rows next to it.
  function gutters(cols, rows) {
    const out = [];
    const drag = (g, axis, k) => g.addEventListener("pointerdown", (e) => {
      g.setPointerCapture(e.pointerId);
      const box = $("#syn-panes").getBoundingClientRect();
      const fr = axis === "col" ? colFr : rowFr;
      const total = fr.reduce((a, b) => a + b, 0);
      const size = (axis === "col" ? box.width : box.height) / total;
      const start = axis === "col" ? e.clientX : e.clientY;
      const a0 = fr[k], b0 = fr[k + 1];
      document.body.classList.add("syn-resizing");
      const move = (ev) => { const d = ((axis === "col" ? ev.clientX : ev.clientY) - start) / size; fr[k] = Math.max(0.2, a0 + d); fr[k + 1] = Math.max(0.2, b0 - d); applyGrid(); };
      const up = () => { g.removeEventListener("pointermove", move); g.removeEventListener("pointerup", up); document.body.classList.remove("syn-resizing"); };
      g.addEventListener("pointermove", move);
      g.addEventListener("pointerup", up);
    });
    for (let k = 0; k < cols - 1; k++) { const g = el("div", "syn-gutter col"); g.style.gridColumn = String(2 * k + 2); g.style.gridRow = `1 / ${2 * rows}`; drag(g, "col", k); out.push(g); }
    for (let k = 0; k < rows - 1; k++) { const g = el("div", "syn-gutter row"); g.style.gridRow = String(2 * k + 2); g.style.gridColumn = `1 / ${2 * cols}`; drag(g, "row", k); out.push(g); }
    return out;
  }
  let paneSeq = 0;
  // A pane's one row: contents · source · chapter · scope · ‹ 2/7 › · ▶ · menu (another source, search
  // it, text size, widen, close, and the embedded Reader's own controls: its top line is hidden).
  const SVG = "http://www.w3.org/2000/svg";
  function contentsIcon() {
    const svg = document.createElementNS(SVG, "svg");
    for (const [k, v] of Object.entries({ width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", "M4 6h16M4 12h16M4 18h10");
    svg.append(path);
    return svg;
  }
  function makePane(itemId) {
    const pid = String(paneSeq++);
    const cell = el("div", "syn-pane");
    cell.dataset.pane = pid;
    cell.dataset.item = itemId;
    const head = el("div", "syn-pane-head");
    const src = sourceOf(itemId);
    const name = el("span", "syn-pane-name", M.shortTitle(src));
    name.title = `${src.title}${src.author ? ` — ${src.author}` : ""}`;
    const contents = btn("syn-pane-contents", "", "Contents (C in the pane)", () => { const st = paneCall(paneFrames.get(pid).frame, (x) => x.toggleContents()); if (st) renderHead(paneFrames.get(pid), st); });
    contents.setAttribute("aria-label", "Contents");
    contents.setAttribute("aria-expanded", "false");
    contents.hidden = true;
    contents.append(contentsIcon());
    const chapter = el("span", "syn-pane-chapter", "");
    const scopeBtn = btn("syn-pane-scope", "", "", () => openPicker(itemId));
    const nav = el("span", "syn-look-nav");
    const prev = btn("syn-link", "‹", "Previous passage to read ([ in the pane)", () => lookMove(pid, -1));
    const pos = el("span", "syn-look-pos", "");
    const next = btn("syn-link", "›", "Next passage to read (] in the pane)", () => lookMove(pid, 1));
    nav.append(prev, pos, next);
    const play = btn("syn-pane-play", "▶", "Listen from the passage shown (or the top of the pane)", () => { paneCall(paneFrames.get(pid).frame, (x) => x.play()); });
    play.setAttribute("aria-label", "Play");
    const menu = el("details", "syn-pane-menu");
    const sum = el("summary", "syn-link", "⋯");
    sum.title = "More for this pane";
    const list = el("div", "syn-menu");
    const readerTools = el("div", "syn-pane-reader");
    const pick = el("select", "syn-select syn-pane-source");
    pick.setAttribute("aria-label", "Show another source in this pane");
    for (const s of project.sources.filter((x) => x.verdict !== "no" || x.id === itemId)) { const o = el("option", "", cut(M.sourceLabel(s), 44)); o.value = s.id; pick.append(o); }
    pick.value = itemId;
    pick.addEventListener("change", async () => {
      const ids = openIds().map((x) => (x === itemId ? pick.value : x));
      await update((p) => M.setPanes(p, ids));
      buildPanes();
    });
    const search = el("input", "syn-pane-search");
    search.type = "search";
    search.placeholder = "Search this source";
    search.setAttribute("aria-label", "Search this source");
    const count = el("span", "syn-hint syn-pane-count");
    search.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229 || e.key !== "Enter") return;
      e.preventDefault();
      const f = paneFrames.get(pid);
      const n = paneCall(f.frame, (x) => (f.lastSearch === search.value ? (x.occNext(), x.state().occ) : (f.lastSearch = search.value, x.find(search.value))));
      const st = paneCall(f.frame, (x) => { if (f.lastSearch === search.value && x.state().occAt < 0) x.occNext(); return x.state(); });
      count.textContent = st && st.occ ? `${st.occAt + 1}/${st.occ}` : n === 0 ? "none" : "";
    });
    const widen = btn("syn-menu-item syn-pane-widen", "Use the whole book", "Widen this source's scope to the whole book (for the whole project)", async () => { menu.open = false; await setScope(itemId, null); });
    const whole = btn("syn-menu-item syn-pane-whole", "Show the whole book", "Undim what's outside the scope (the scope stays)", () => { menu.open = false; toggleWhole(pid); });
    const choose = btn("syn-menu-item", "Choose chapters…", "Narrow this source to chosen chapters", () => { menu.open = false; openPicker(itemId); });
    // Text size (kept per source) and listening speed.
    const sizeRow = el("div", "syn-row syn-pane-size");
    const sizeVal = el("span", "syn-hint", "");
    const size = (d) => { const v = paneCall(paneFrames.get(pid).frame, (x) => x.textSize(x.textSize() + d)); if (v) sizeVal.textContent = `${v}px`; };
    sizeRow.append(el("span", "", "Text"), btn("syn-link syn-size-down", "A−", "Smaller text", () => size(-1)), sizeVal, btn("syn-link syn-size-up", "A+", "Larger text", () => size(1)));
    const speed = btn("syn-menu-item syn-pane-speed", "Speed", "Listening speed (while listening)", () => { if (listen) chrome.runtime.sendMessage({ type: "listenCommand", cmd: "rate", value: ListenModel.nextRate(listen.rate) }).catch(() => {}); });
    const close = btn("syn-menu-item", "Close this pane", "", async () => { await update((p) => M.setPanes(p, openIds().filter((x) => x !== itemId))); buildPanes(); });
    const searchRow = el("div", "syn-row");
    searchRow.append(search, count);
    list.append(pick, searchRow, sizeRow, speed, readerTools, choose, whole, widen, close);
    menu.append(sum, list);
    // The Reader's own controls (highlights, bookmarks, layout, zoom…), as they are when the menu opens.
    const fillReaderTools = () => {
      const tools = paneCall(paneFrames.get(pid).frame, (x) => x.headTools()) || [];
      readerTools.replaceChildren(...tools.map((t, k) => {
        const b = btn("syn-menu-item syn-pane-tool", t.label, "", () => { menu.open = false; paneCall(paneFrames.get(pid).frame, (x) => x.headClick(k)); });
        if (t.count) b.append(el("span", "syn-hint", t.count));
        b.setAttribute("aria-pressed", String(t.on));
        return b;
      }));
    };
    menu.addEventListener("toggle", () => { if (!menu.open) return; fillReaderTools(); const v = paneCall(paneFrames.get(pid).frame, (x) => x.textSize()); sizeVal.textContent = v ? `${v}px` : ""; speed.textContent = listen ? `Speed ${listen.rateLabel || `${listen.rate}×`} · faster` : "Speed (while listening)"; speed.disabled = !listen; });
    head.append(contents, name, chapter, scopeBtn, nav, play, menu);
    const frame = el("iframe", "syn-frame");
    frame.title = src.title;
    frame.src = `${READER}?item=${encodeURIComponent(itemId)}&pane=${pid}`;
    cell.append(head, frame);
    const entry = { pid, itemId, cell, frame, pos, scopeBtn, widen, wholeBtn: whole, play, contents, chapter, whole: false };
    paneFrames.set(pid, entry);
    paneScopeLabel(entry);
    renderPlay(entry);
    return entry;
  }
  // The Reader's contents button and chapter, in the pane's row.
  function renderHead(p, st) {
    p.contents.hidden = !st.contents;
    p.contents.setAttribute("aria-expanded", String(!!st.open));
    p.chapter.textContent = st.chapter || "";
    p.chapter.title = st.chapter || "";
  }
  // The scope chip in a pane's header: "Whole book" or "ch. 3–5" (the rest dimmed); click to choose.
  // ⋯ › Show the whole book undims the rest (the scope stays).
  function paneScopeLabel(p) {
    const s = sourceOf(p.itemId);
    p.widen.hidden = p.wholeBtn.hidden = !s.scope;
    p.scopeBtn.classList.toggle("on", !!s.scope);
    if (!s.scope) { p.scopeBtn.textContent = "Whole book"; p.scopeBtn.title = "The whole book counts · click to choose chapters"; p.scopeBtn.setAttribute("aria-pressed", "false"); return; }
    const label = M.scopeLabel(s.scope);
    p.scopeBtn.textContent = p.whole ? `${label} · whole book shown` : label;
    p.scopeBtn.title = `Only ${s.scope.name} counts here${p.whole ? "" : "; the rest is dimmed"} · click to change`;
    p.scopeBtn.setAttribute("aria-pressed", String(p.whole));
    p.wholeBtn.textContent = p.whole ? `Dim what's outside ${label}` : "Show the whole book";
  }
  // Choose a source's scope: the picker under it in Sources (from a chip, a pane, or a menu).
  function openPicker(itemId) {
    scopePickerFor = itemId;
    go("bibliography");
    const row = document.querySelector(`.syn-source[data-source="${CSS.escape(itemId)}"]`);
    if (row) row.scrollIntoView({ block: "start" });
  }

  // ── Listening: ▶ in each pane (Listen reads one thing at a time, so starting one pauses another);
  // "Play passages" reads the question's ranked passages in order, pane to pane ──
  let listen = null, reel = null;
  function renderPlay(p) {
    const on = !!(listen && listen.playing && listen.id === p.itemId);
    p.play.textContent = on ? "❚❚" : "▶";
    p.play.setAttribute("aria-label", on ? "Pause" : "Play");
    p.play.setAttribute("aria-pressed", String(on));
    p.cell.classList.toggle("listening", !!(listen && listen.id === p.itemId));
  }
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== "listenState") return;
    listen = msg.state || null;
    for (const p of paneFrames.values()) renderPlay(p);
    if (reel) reelStep();
  });
  function playPassages() {
    if (reel) { stopReel(); if (listen && listen.playing) chrome.runtime.sendMessage({ type: "listenCommand", cmd: "toggle" }).catch(() => {}); return; }
    if (!results || !results.hits.length) { toast("Ask a question first: then its passages can be read in order"); return; }
    reel = { k: -1, at: null, started: false };
    reelNext();
  }
  function stopReel() { reel = null; renderReelButtons(); }
  function reelNext() {
    for (;;) {
      reel.k++;
      const h = results.hits[reel.k];
      if (!h) { stopReel(); toast("That was the last passage"); if (listen && listen.playing) chrome.runtime.sendMessage({ type: "listenCommand", cmd: "toggle" }).catch(() => {}); return; }
      const p = [...paneFrames.values()].find((x) => x.itemId === h.itemId);
      if (!p) continue;
      const rank = results.hits.filter((x) => x.itemId === h.itemId).indexOf(h);
      reel.at = { id: h.itemId, index: h.index };
      reel.started = false;
      paneCall(p.frame, (x) => { const r = x.lookGo(rank); if (r) p.pos.textContent = `${r.at + 1}/${r.total}`; x.playFrom(h.index); });
      renderReelButtons();
      return;
    }
  }
  // Listen moved on from the passage (to the next paragraph, or another source): the next passage.
  function reelStep() {
    const here = listen && listen.id === reel.at.id && listen.index === reel.at.index;
    if (here) { reel.started = true; return; }
    if (!reel.started) return;
    if (!listen) { stopReel(); return; }
    reelNext();
  }
  function renderReelButtons() {
    for (const b of document.querySelectorAll(".syn-play-passages")) { b.textContent = reel ? `Stop (passage ${reel.k + 1} of ${results ? results.hits.length : 0})` : "▶ Play passages"; b.setAttribute("aria-pressed", String(!!reel)); }
  }
  function applyScope(p, goThere) {
    p.whole = false;
    paneCall(p.frame, (x) => x.setScope(M.scopeRanges(sourceOf(p.itemId)), { go: goThere }));
    paneScopeLabel(p);
  }
  function toggleWhole(pid) {
    const p = paneFrames.get(pid);
    if (!p) return;
    p.whole = !p.whole;
    paneCall(p.frame, (x) => x.showWhole(p.whole));
    paneScopeLabel(p);
  }
  function lookMove(pid, dir) {
    const p = paneFrames.get(pid);
    const r = paneCall(p.frame, (x) => (dir > 0 ? x.lookNext() : x.lookPrev()));
    if (r) p.pos.textContent = `${r.at + 1}/${r.total}`;
  }
  // The canvas in a pane slot.
  function canvasCell() {
    const cell = el("div", "syn-pane syn-canvas-pane");
    const host = el("div", "syn-canvas-host");
    cell.append(host);
    canvasView = CanvasView.create(host, {
      load: async () => project.canvas,
      save: async (c) => { await update((p) => M.setCanvas(p, c)); if (stage === "canvas") renderStage(); },
      sources: () => project.sources,
      openRef: (r) => showRef(r),
      suggest: (a, b) => suggestFor(a, b, project.sources.filter((s) => s.verdict !== "no").map((s) => s.id), M.rangesBySource(project)),
    });
    return cell;
  }
  function setCanvas(on) {
    canvasOn = on;
    try { localStorage.setItem(`syn-canvas:${project.id}`, on ? "1" : "0"); } catch {}
    $("#syn-canvas-toggle").setAttribute("aria-pressed", String(on));
    if (!on) canvasView = null;
    buildPanes();
  }
  $("#syn-canvas-toggle").addEventListener("click", () => { $("#syn-more").open = false; setCanvas(!canvasOn); });
  // Show a passage: in its pane when it's open, else in a Reader tab.
  function showRef(r) {
    const p = [...paneFrames.values()].find((x) => x.itemId === r.itemId);
    if (p && paneCall(p.frame, (x) => x.jump(r.index, r.start || 0)) !== null) return;
    window.open(M.readerLink(READER, r), "_blank");
  }
  // Panes talk to the view through this.
  window.SyntopiconHost = {
    projectId: () => (project ? project.id : undefined),
    reload,
    paneEvent(pid, ev) {
      if (ev.type === "focus") {
        focused = pid;
        for (const [id, p] of paneFrames) { p.cell.classList.toggle("focused", id === pid); paneCall(p.frame, (x) => x.setFocused(id === pid)); }
      }
      if (ev.type === "ready") { const p = paneFrames.get(pid); if (p) { applyScope(p, !results); renderPlay(p); } if (results) applyResults(pid); }
      if (ev.type === "look") { const p = paneFrames.get(pid); if (p) p.pos.textContent = `${ev.at + 1}/${ev.total}`; }
      if (ev.type === "head") { const p = paneFrames.get(pid); if (p) renderHead(p, ev); }
    },
    paneHead: true, // the panes' Readers leave their top line to the pane's row
    addToCanvas(spec) {
      if (!canvasOn) setCanvas(true);
      setTimeout(() => canvasView && canvasView.add(spec), canvasView ? 0 : 400);
    },
    panes: () => [...paneFrames.values()].map((p) => ({ pid: p.pid, itemId: p.itemId })),
    paneWindow: (pid) => { const p = paneFrames.get(String(pid)); return p ? p.frame.contentWindow : null; },
    canvas: () => canvasView,
    results: () => results,
    listening: () => listen,
    reel: () => (reel ? { k: reel.k, at: reel.at } : null),
  };

  // ── A source's scope: the whole book, chosen chapters, or a saved Inspect scope ──
  async function setScope(itemId, scope) {
    await update((p) => M.setScope(p, itemId, scope));
    for (const p of paneFrames.values()) if (p.itemId === itemId) applyScope(p, true);
    renderStage();
    // Passages found before the change were found in the old scope: find them again.
    const q = results && project.questions.find((x) => x.id === results.questionId);
    if (q) await search(q);
    renderStage();
  }
  const headingsOf = (id, picked, toc) => { const it = lib.find((x) => x.id === id) || {}; return ask("headings", { id, toc: toc || it.toc || [], paragraphs: it.source !== "file" && (it.paragraphs || []).length ? it.paragraphs : undefined, picked }); };
  const textOf = async (id) => { const it = lib.find((x) => x.id === id) || {}; if (it.source !== "file" && (it.paragraphs || []).length) return it.paragraphs; return ((await BookStore.get(id).catch(() => null)) || {}).paragraphs || []; };
  // The picker under a source: Whole book · your saved Inspect scopes · the heading tree (parts →
  // chapters) to tick, Apply · or a stretch of the text from where its pane is. A text without
  // headings is offered in even parts by length instead.
  let scopePickerFor = null;
  async function scopePicker(s, box) {
    box.replaceChildren(el("p", "syn-hint", "Reading the contents…"));
    const [info0, rec] = await Promise.all([headingsOf(s.id).catch(() => null), ProjectsStore.inspection(s.id).catch(() => null)]);
    // (The book's own title, when it's a heading, isn't a chapter to choose.)
    const own = (h) => M.fold(h.title) !== M.fold(s.title) || h.index > 0;
    let info = info0, toc = null;
    if (info && !info.headings.filter(own).length) {
      toc = InspectModel.evenParts(await textOf(s.id));
      if (toc.length) info = await headingsOf(s.id, null, toc).catch(() => null);
    }
    const row = el("div", "syn-chips");
    const whole = btn("syn-chip", "Whole book", "Read the whole book for this project", () => { scopePickerFor = null; setScope(s.id, null); });
    whole.dataset.scope = "whole";
    whole.setAttribute("aria-pressed", String(!s.scope));
    row.append(whole);
    for (const sc of (rec && rec.scopes) || []) {
      const b = btn("syn-chip", sc.name, "A scope you saved in Inspect", async () => {
        const r = await headingsOf(s.id, sc.picked);
        scopePickerFor = null;
        setScope(s.id, { name: sc.name, titles: r.titles, picked: sc.picked, ranges: r.ranges, inspectId: sc.id });
      });
      b.dataset.inspect = sc.id;
      b.setAttribute("aria-pressed", String(!!s.scope && s.scope.inspectId === sc.id));
      row.append(b);
    }
    const parts = [el("p", "syn-hint", "Read for this project:"), row];
    const heads = (info ? info.headings : []).filter(own);
    const act = el("div", "syn-row");
    act.append(btn("syn-link", "Cancel", "", () => { scopePickerFor = null; renderStage(); }));
    if (heads.length) {
      const ticks = el("div", "syn-scope-ticks");
      const picked = new Set((s.scope && !s.scope.inspectId && s.scope.picked) || []);
      let part = null; // the current part's row: its checkbox and its chapters' checkboxes
      for (const h of heads) {
        const line = el("div", `syn-scope-row d${h.depth}`);
        const label = el("label", `syn-scope-pick d${h.depth}`);
        const cb = el("input");
        cb.type = "checkbox";
        cb.value = String(h.index);
        cb.checked = picked.has(h.index);
        label.append(cb, document.createTextNode(` ${h.title}`));
        line.append(label);
        ticks.append(line);
        if (h.depth === 0) {
          part = { cb, line, kids: [] };
          const mine = part;
          cb.addEventListener("change", () => { for (const k of mine.kids) k.checked = cb.checked; });
        } else if (part) {
          part.kids.push(cb);
          if (part.kids.length === 1) {
            const mine = part;
            mine.line.append(btn("syn-link syn-scope-all", "Select all in part", "Tick this part and all its chapters", () => { mine.cb.checked = true; for (const k of mine.kids) k.checked = true; }));
          }
        }
      }
      const use = btn("syn-primary syn-scope-use", "Apply", "Only the ticked parts and chapters count for this source", async () => {
        // A ticked part covers its chapters: they needn't be named again.
        const boxes = [...ticks.querySelectorAll("input")];
        const chosen = [];
        let partOn = false;
        boxes.forEach((x, k) => { const d0 = heads[k].depth === 0; if (d0) partOn = x.checked; if (x.checked && (d0 || !partOn)) chosen.push(Number(x.value)); });
        if (!chosen.length) { toast("Tick a part or a chapter first (or choose Whole book)"); return; }
        const r = await headingsOf(s.id, chosen, toc);
        scopePickerFor = null;
        setScope(s.id, { name: r.name, titles: r.titles, picked: chosen, ranges: r.ranges });
      });
      act.prepend(use);
      parts.push(el("p", "syn-hint", toc ? "No chapters here: choose parts of even length instead." : "Or only some parts and chapters:"), ticks, act);
    } else parts.push(el("p", "syn-hint", "This source has no text to choose from yet."), act);
    // A stretch of the text: from / to where the source's pane is now.
    const p = [...paneFrames.values()].find((x) => x.itemId === s.id);
    if (p) {
      const span = { from: null, to: null };
      const showSpan = el("span", "syn-hint syn-span", "");
      const useSpan = btn("syn-btn syn-span-use", "Use this stretch", "Only this stretch counts", () => {
        const a = Math.min(span.from, span.to), b = Math.max(span.from, span.to) + 1;
        scopePickerFor = null;
        setScope(s.id, { name: `¶ ${a + 1}–${b}`, titles: [], picked: [], ranges: [[a, b]] });
      });
      const draw = () => { showSpan.textContent = span.from === null && span.to === null ? "Scroll its pane, then:" : `¶ ${span.from === null ? "…" : span.from + 1} → ${span.to === null ? "…" : span.to + 1}`; useSpan.disabled = span.from === null || span.to === null; };
      const mark = (which) => () => { const at = paneCall(p.frame, (x) => x.at()); if (at === null || at < 0) { toast("Its pane isn't ready yet"); return; } span[which] = at; draw(); };
      const spanRow = el("div", "syn-row syn-span-row");
      spanRow.append(showSpan, btn("syn-link syn-span-from", "From here", "Start at the first paragraph shown in its pane", mark("from")), btn("syn-link syn-span-to", "To here", "End at the first paragraph shown in its pane", mark("to")), useSpan);
      draw();
      parts.push(el("p", "syn-hint", "Or a stretch, from its pane:"), spanRow);
    }
    box.replaceChildren(...parts);
  }

  // ── The question bar ──
  let tpl = T.clean(null);
  chrome.storage.local.get(T.KEY).then((d) => { tpl = T.clean(d[T.KEY]); if (project) renderGuide(); });
  let pick = -1, items = [];
  function renderQuestionBar() {
    const q = $("#syn-q");
    const value = q.value;
    const parsed = T.parse(value, tpl);
    $("#syn-q-expansion").textContent = parsed ? parsed.question : "";
    // On Inspect, Enter logs the question and you stay; elsewhere it asks. The bar says which.
    const log = logging();
    q.placeholder = log ? "Log a question to ask later — Enter keeps it, e.g. practice -> talent"
      : project && project.question ? `Ask about “${cut(project.question, 70)}” — e.g. practice -> talent` : "Ask a question about your sources, e.g. practice -> talent";
    const act = $("#syn-find");
    act.textContent = log ? "Log" : "Ask";
    act.title = log ? "Keep the question for later and stay here (Enter)" : "Find and mark the passages to read in every source (Enter)";
    act.className = log ? "syn-btn syn-find" : "syn-primary syn-find";
    $("#syn-qbar").classList.toggle("logging", log);
    $("#syn-q-expansion").classList.toggle("templated", !!(parsed && parsed.template));
    items = [];
    const at = T.termAt(value, q.selectionStart ?? value.length);
    // Your collected keywords are offered first, then your terms, earlier questions' terms and the rest.
    for (const term of T.complete(at.text, project ? [...M.collected(project), ...M.vocabulary(project)] : [], 5)) items.push({ kind: "term", label: term, apply: () => value.slice(0, at.start) + term + value.slice(at.end) });
    for (const s of T.suggest(value, tpl, 6)) if (!s.complete) items.push({ kind: "template", label: s.question, detail: s.insert.trim(), apply: () => s.insert });
    pick = -1;
    const list = $("#syn-q-suggest");
    list.replaceChildren(...items.slice(0, 9).map((it, k) => { const li = el("li", `qbox-item ${it.kind}`); li.append(el("span", "qbox-item-label", it.label)); if (it.detail) li.append(el("span", "qbox-item-detail", it.detail)); li.addEventListener("mousedown", (e) => { e.preventDefault(); choose(k); }); return li; }));
    list.hidden = !items.length || document.activeElement !== q;
  }
  function choose(k) { const it = items[k]; if (!it) return; const q = $("#syn-q"); q.value = it.apply(); q.focus(); q.setSelectionRange(q.value.length, q.value.length); renderQuestionBar(); }
  $("#syn-q").addEventListener("input", renderQuestionBar);
  $("#syn-q").addEventListener("focus", renderQuestionBar);
  $("#syn-q").addEventListener("blur", () => setTimeout(() => { $("#syn-q-suggest").hidden = true; }, 120));
  $("#syn-q").addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") { e.preventDefault(); if (pick >= 0) choose(pick); else submitBar(); return; }
    if (e.key === "Tab" && items.length) { e.preventDefault(); choose(pick >= 0 ? pick : 0); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { if (!items.length) return; e.preventDefault(); pick = e.key === "ArrowDown" ? (pick + 1) % items.length : pick <= 0 ? items.length - 1 : pick - 1; [...$("#syn-q-suggest").children].forEach((li, k) => li.setAttribute("aria-selected", String(k === pick))); }
    if (e.key === "Escape") $("#syn-q-suggest").hidden = true;
  });
  $("#syn-find").addEventListener("click", () => submitBar());
  // Where the caret was in the bar, so a keyword chip clicked (which takes the focus) goes in there.
  let barSel = null;
  for (const ev of ["input", "keyup", "click", "select", "blur"]) $("#syn-q").addEventListener(ev, () => { const q = $("#syn-q"); barSel = { start: q.selectionStart, end: q.selectionEnd }; });
  function insertInBar(term) {
    const q = $("#syn-q");
    const s = document.activeElement === q ? { start: q.selectionStart, end: q.selectionEnd } : barSel || { start: q.value.length, end: q.value.length };
    const r = T.insertTerm(q.value, s.start, s.end, term);
    q.value = r.value;
    q.focus();
    q.setSelectionRange(r.caret, r.caret);
    barSel = { start: r.caret, end: r.caret };
    renderQuestionBar();
  }
  function insertShortcut(pattern) {
    const q = $("#syn-q");
    const r = T.insertPattern(q.value, pattern, tpl);
    q.focus();
    // As typing: the bar's own undo (⌘Z) brings back what was there.
    q.select();
    if (!document.execCommand("insertText", false, r.value)) q.value = r.value;
    q.setSelectionRange(r.caret, r.caret);
    renderQuestionBar();
  }
  // Inspect: one quiet line under the bar with the two main shortcuts, and the rest in a fold, all
  // from your own (editable) templates. Clicking one puts it in the bar, the caret where a term goes.
  let guideKey = "", guideMore = false;
  function renderGuide() {
    let box = document.getElementById("syn-q-guide");
    if (!box) { box = el("div", "syn-q-guide"); box.id = "syn-q-guide"; $("#syn-q-expansion").after(box); }
    const key = `${logging()}|${JSON.stringify(tpl)}`;
    box.hidden = !logging();
    if (key === guideKey || box.hidden) return;
    guideKey = key;
    const SHORT = { "How are A and B related?": "how two things relate", "Why is A important, and what does it do?": "why one matters" };
    const shortcut = (f, long) => {
      const b = btn("syn-shortcut", "", `Put “${f.shows}” in the bar: ${f.question}`, () => insertShortcut(f.pattern));
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.dataset.pattern = f.pattern;
      b.append(el("code", "syn-shortcut-pat", long ? f.spellings.join(" · ") : f.shows), el("span", "syn-shortcut-means", long ? f.question : SHORT[f.question] || f.question));
      return b;
    };
    const all = T.forms(tpl);
    const line = el("div", "syn-q-guide-line");
    line.append(...all.filter((f) => f.primary).map((f) => shortcut(f, false)));
    const rest = all.filter((f) => !f.primary);
    const parts = [line];
    if (rest.length) {
      const more = el("details", "syn-fold syn-shortcuts-more");
      more.open = guideMore;
      more.addEventListener("toggle", () => { guideMore = more.open; });
      more.append(el("summary", "", "More shortcuts"));
      const list = el("div", "syn-shortcuts");
      list.append(...rest.map((f) => shortcut(f, true)));
      more.append(list);
      line.append(more);
    }
    box.replaceChildren(...parts);
  }
  const logging = () => !!project && stage === "inspection";
  const submitBar = () => (logging() ? logQuestion() : find());
  // Inspect: the question is kept in the project (where Ask finds it); no search runs and you stay,
  // the bar empty and ready for the next one.
  async function logQuestion() {
    const q = $("#syn-q");
    const parsed = T.parse(q.value, tpl);
    if (!parsed) { toast("Type a question first"); q.focus(); return; }
    let r = null;
    await update((p) => { r = M.addQuestion(p, parsed); return r.project; });
    q.value = "";
    q.focus();
    renderQuestionBar();
    renderTray();
    if (r && r.existing) toast("Already logged");
  }
  // Inspect: what you collected and logged, at the top of the step (always in view while you skim).
  let trayAll = false;
  function renderTray() {
    const tray = document.getElementById("syn-tray");
    if (!tray || !project) return;
    const words = M.collected(project);
    const wait = M.waiting(project);
    const kwHead = el("div", "syn-tray-head");
    kwHead.append(el("h3", "syn-tray-h", "Keywords I collected"), ...(words.length ? [el("span", "syn-tray-n", String(words.length))] : []));
    const chips = el("div", "syn-chips syn-tray-words");
    const shown = trayAll ? words : words.slice(0, 14);
    for (const w of shown) {
      const chip = el("span", "syn-word");
      chip.dataset.term = w;
      const put = btn("syn-word-put", w, "Put it in the question bar, at the caret");
      put.addEventListener("mousedown", (e) => e.preventDefault()); // the bar keeps its caret
      put.addEventListener("click", () => insertInBar(w));
      const x = btn("syn-word-x", "", `Un-collect “${w}”`, () => toggleCollect(w, false));
      x.setAttribute("aria-label", `Un-collect ${w}`);
      x.append(xIcon());
      chip.append(put, x);
      dragSpec(chip, { kind: "keyword", label: w });
      chips.append(chip);
    }
    if (words.length > 14) chips.append(btn("syn-link syn-tray-more", trayAll ? "Fewer" : `All ${words.length}`, "", () => { trayAll = !trayAll; renderTray(); }));
    if (!words.length) chips.append(el("p", "syn-hint", "Click a source's keyword to collect it; click it here to put it in your question."));
    const qHead = el("div", "syn-tray-head");
    qHead.append(el("h3", "syn-tray-h", "Questions logged"), ...(wait.length ? [el("span", "syn-tray-n", String(wait.length))] : []));
    if (wait.length) {
      const all = btn("syn-primary syn-ask-these", `Ask these · ${wait.length}`, "Go to Ask with these questions waiting, the first one you logged ready", async () => {
        await update((p) => M.setActiveQuestion(p, wait[wait.length - 1].id));
        go("passages");
      });
      qHead.append(all);
    }
    const list = el("ol", "syn-logged");
    for (const q of wait) {
      const li = el("li", "syn-logged-q");
      li.dataset.question = q.id;
      const text = input("syn-input syn-logged-text", q.text, "Your question", async (v) => {
        const parsed = T.parse(v, tpl);
        if (!parsed) { text.value = q.text; return; }
        await update((p) => M.rewordQuestion(p, q.id, parsed));
        renderTray();
      });
      text.setAttribute("aria-label", "Edit the question");
      const tools = el("span", "syn-logged-tools");
      tools.append(btn("syn-link syn-logged-ask", "Ask now", "Find its passages now (goes to Ask)", () => find(q.id)),
        btn("syn-link syn-logged-remove", "Remove", "", () => removeLogged(q)));
      li.append(text, tools);
      list.append(li);
    }
    tray.replaceChildren(kwHead, chips, qHead, ...(wait.length ? [list] : [el("p", "syn-hint", "Press Enter in the bar to log each question; ask them all when you're ready.")]));
  }
  async function removeLogged(q) {
    // Undo brings back everything the removal changed: the question, its place, its links, active or not.
    let links = null, gone = q;
    await update((p) => { links = M.questionLinks(p, q.id); gone = p.questions.find((x) => x.id === q.id) || q; return M.removeQuestion(p, q.id); });
    renderTray();
    toast("Question removed", { label: "Undo", run: async () => { await update((p) => M.restoreQuestion(p, gone, links ? links.at : p.questions.length, undefined, links)); renderTray(); } });
  }
  const xIcon = () => { const svg = contentsIcon(); svg.setAttribute("width", 12); svg.setAttribute("height", 12); svg.firstChild.setAttribute("d", "M6 6l12 12M18 6L6 18"); return svg; };
  // Collecting a keyword: one action, the same one un-collects. Every chip of that word follows.
  async function toggleCollect(term, on = !M.isCollected(project, term)) {
    await update((p) => M.collect(p, term, on));
    for (const k of document.querySelectorAll(".syn-keyword[data-term]")) k.querySelector(".syn-keyword-term").setAttribute("aria-pressed", String(M.isCollected(project, k.dataset.term)));
    renderTray();
  }
  $("#syn-play-passages").addEventListener("click", () => { $("#syn-more").open = false; playPassages(); });
  $("#syn-jump").addEventListener("click", () => { $("#syn-more").open = false; for (const p of paneFrames.values()) { const r = paneCall(p.frame, (x) => x.lookGo(0)); if (r) p.pos.textContent = `${r.at + 1}/${r.total}`; } });
  $("#syn-ai-expand").addEventListener("change", async () => { const cur = (await chrome.storage.local.get(R.SETTINGS_KEY))[R.SETTINGS_KEY] || {}; await chrome.storage.local.set({ [R.SETTINGS_KEY]: { ...cur, expand: $("#syn-ai-expand").checked } }); related.clear(); });
  $("#syn-ai").addEventListener("change", async () => { const cur = (await chrome.storage.local.get(R.SETTINGS_KEY))[R.SETTINGS_KEY] || {}; await chrome.storage.local.set({ [R.SETTINGS_KEY]: { ...cur, on: $("#syn-ai").checked } }); });
  // The "?" cheat sheet: the question shortcuts and the few keys worth knowing.
  function renderCheat() {
    const box = $("#syn-cheat");
    const table = el("table", "syn-cheat-table");
    // One row per question form, its spellings together ("a -> b · a → b").
    const forms = new Map();
    for (const t of tpl) { const q = t.question.replace(/\{a\}/g, "A").replace(/\{b\}/g, "B"); if (!forms.has(q)) forms.set(q, []); forms.get(q).push(t.pattern.replace(/\{a\}/g, "a").replace(/\{b\}/g, "b")); }
    for (const [q, pats] of [...forms].slice(0, 10)) { const tr = el("tr"); tr.append(el("td", "mono", pats.slice(0, 2).join(" · ")), el("td", "", q)); table.append(tr); }
    const keys = el("table", "syn-cheat-table");
    for (const [k, v] of [["Enter", "ask: mark the passages in every source"], ["Tab · ↑ ↓", "complete a shortcut or one of your words"], ["[ ]", "previous / next passage, in a pane"], ["Q", "ask about the selection, anywhere"], ["I", "put the selection on the canvas"]]) { const tr = el("tr"); tr.append(el("td", "mono", k), el("td", "", v)); keys.append(tr); }
    const more = el("a", "syn-link", "Edit the shortcuts");
    more.href = "syntopicon.html#settings";
    more.target = "_blank";
    box.replaceChildren(el("p", "syn-cheat-h", "Shortcuts — anything else is kept as you type it"), table, el("p", "syn-cheat-h", "Keys"), keys, more);
  }
  $("#syn-help").addEventListener("click", () => { const box = $("#syn-cheat"); const open = box.hidden; if (open) renderCheat(); box.hidden = !open; $("#syn-help").setAttribute("aria-expanded", String(open)); });
  addEventListener("pointerdown", (e) => {
    if (!$("#syn-cheat").hidden && !e.target.closest("#syn-cheat, #syn-help")) { $("#syn-cheat").hidden = true; $("#syn-help").setAttribute("aria-expanded", "false"); }
    for (const d of document.querySelectorAll("details.syn-more[open], details.syn-pane-menu[open], details.syn-q-menu[open]")) if (!d.contains(e.target)) d.open = false;
  }, true);

  // Ask: the typed question (added to the project's questions), or the active one.
  async function find(questionId = null) {
    let q = questionId ? project.questions.find((x) => x.id === questionId) : null;
    if (!q) {
      const parsed = T.parse($("#syn-q").value, tpl);
      if (parsed) { let added = null; await update((p) => { const r = M.addQuestion(p, parsed); added = r.question; return M.setActiveQuestion(r.project, r.question.id); }); q = added; }
      else q = M.activeQuestion(project);
    } else await update((p) => M.setActiveQuestion(p, q.id));
    if (!q) { toast("Type a question first"); $("#syn-q").focus(); return; }
    $("#syn-q").value = "";
    renderQuestionBar();
    await search(q);
    // (From the bar this is Sources or a later step: on Inspect the bar logs instead. "Ask now" on a
    // question logged in Inspect does come here, and shows its passages in Ask.)
    if (["inspection", "bibliography"].includes(stage)) stage = "passages";
    lastView[M.groupOf(stage).id] = stage;
    renderHeader();
    renderStage();
    renderQuestionBar();
  }
  // The question → the query (its terms with your synonyms and each author's phrases) → passages.
  function queryFor(q) {
    const parsed = q.template && (q.a || q.b) ? { terms: [q.a, q.b].filter(Boolean), hints: (T.clean(tpl).find((t) => t.pattern === q.template) || {}).hints?.split(/\s+/) || [] } : T.parse(q.raw || q.text, tpl) || { terms: [], hints: [] };
    return T.query(parsed, (t) => M.alternatives(project, t), (t) => M.perSource(project, t));
  }
  const loadSpec = (id) => { const it = lib.find((x) => x.id === id) || {}; return { id, toc: it.toc || [], paragraphs: it.source !== "file" && (it.paragraphs || []).length ? it.paragraphs : undefined }; };
  // Asking: the question's words, related words (chips you can remove) and its meaning, fused
  // (SemanticModel, in the worker; meaning needs the Mac helper, else words only), as passages.
  const related = new Map(); // question id → { terms, removed: Set, from: "ai" | "apple" | "books" | "", note }
  let semInfo = null;
  const langOf = (id) => String((lib.find((x) => x.id === id) || {}).lang || "en").slice(0, 2).toLowerCase();
  async function search(q, { ai = $("#syn-ai").checked } = {}) {
    const ids = project.sources.filter((s) => s.verdict !== "no").map((s) => s.id);
    if (!ids.length) { toast("Add sources first"); return; }
    $("#syn-cost").textContent = "Indexing…";
    await ask("load", { sources: ids.map(loadSpec) });
    const query = queryFor(q);
    const raw = q.raw || q.text;
    const ranges = M.rangesBySource(project);
    let r = null, note = "", noteTip = "";
    try {
      semInfo = await SemanticClient.status();
      if (semInfo.ok) { $("#syn-cost").textContent = "Reading the sources' meaning…"; await prepareVectors(ids); }
      let rel = related.get(q.id);
      if (!rel) { rel = await relatedFor(q, ids); related.set(q.id, rel); }
      const kept = rel.terms.filter((t) => !rel.removed.has(t));
      const qwords = semInfo.ok ? await SemanticClient.queryWords([raw, ...kept], langOf(ids[0])).catch(() => null) : null;
      r = await ask("hybrid", { query, raw, template: !!q.template, sources: ids, perSource: 12, ranges, terms: kept, local: rel.from === "", qwords });
      if (rel.from === "" && r.local) { rel.terms = r.terms; rel.from = "books"; }
      note = rel.note || "";
      if (!semInfo.ok) { note = "Words only"; noteTip = semInfo.old ? "Meaning search: update the Mac helper (run install-native-host.sh again)" : `Meaning search needs the helper on this Mac: sh "$HOME/Desktop/AI Agents/edge-sidebar-native/scripts/install-native-host.sh"`; }
    } catch (e) { r = null; }
    // Each source's scope: only its chosen chapters are searched (the index stays whole).
    if (!r) r = await ask("search", { query, sources: ids, perSource: 12, ranges });
    let all = r.all.map((h, k) => ({ ...h, itemId: h.id, cid: `p${k + 1}` }));
    $("#syn-cost").textContent = note;
    $("#syn-cost").title = noteTip;
    if (ai && all.length > 1) all = await rerank(q, all);
    results = { questionId: q.id, question: q.text, query, hits: all, jumped: new Set() };
    renderTerms(q);
    const found = Object.fromEntries(ids.map((id) => [id, (r.bySource[id] || []).length]));
    await update((p) => M.setFound(p, q.id, found));
    // The top relevant sources open as panes (unless you chose the panes yourself).
    if (openIds().join() !== [...paneFrames.values()].map((p) => p.itemId).join()) buildPanes();
    else applyResults();
  }
  // Related words for a question, before searching: the cheap AI model's when you've turned it on
  // and saved an OpenRouter key (cached, cost shown), else Apple's on-device model's (free, this
  // Mac), else none yet (the worker then takes them from your books). Never an answer: words only.
  async function relatedFor(q, ids) {
    const raw = q.raw || q.text;
    const none = { terms: [], removed: new Set(), from: "", note: "" };
    if (SemanticModel.weightsFor(raw).kind === "phrase") return none;
    const context = ids.slice(0, 3).map((id) => sourceOf(id).title).filter(Boolean).join("; ");
    const settings = (await chrome.storage.local.get(R.SETTINGS_KEY))[R.SETTINGS_KEY] || {};
    const key = ((await chrome.storage.local.get(R.OPENROUTER_KEY))[R.OPENROUTER_KEY] || {}).key;
    if (key && settings.expand !== false) {
      const model = settings.model || R.DEFAULT_MODEL;
      const cacheKey = SemanticModel.expansionKey(model, q.text);
      const cached = await ProjectsStore.rerankGet(cacheKey);
      if (cached && Array.isArray(cached.terms)) return { ...none, terms: cached.terms, from: "ai", note: "AI related words (cached, no cost)" };
      $("#syn-cost").textContent = `AI related words… about ${R.costLabel(SemanticModel.expansionEstimate(q.text))}`;
      try {
        const out = await SemanticModel.expand((...a) => fetch(...a), key, model, q.text, context);
        await ProjectsStore.rerankPut({ key: cacheKey, terms: out.terms, cost: out.cost });
        if (out.terms.length) return { ...none, terms: out.terms, from: "ai", note: `AI related words · cost ${R.costLabel(out.cost ?? SemanticModel.expansionEstimate(q.text))}` };
      } catch (e) { none.note = e.message; }
    }
    if (semInfo && semInfo.ok) {
      $("#syn-cost").textContent = "Related words (on this Mac)…";
      const terms = await SemanticClient.related(q.text, context).catch(() => []);
      if (terms.length) return { ...none, terms, from: "apple", note: none.note };
    }
    return none;
  }
  // The related words under the question: each a chip you can remove (the search runs again).
  function renderTerms(q) {
    const box = $("#syn-q-terms");
    if (!box) return;
    const rel = q && related.get(q.id);
    const kept = rel ? rel.terms.filter((t) => !rel.removed.has(t)) : [];
    box.hidden = !kept.length;
    if (!kept.length) { box.replaceChildren(); return; }
    const from = { ai: "AI related words", apple: "related words (on this Mac)", books: "related words from your sources" }[rel.from] || "related words";
    const label = el("span", "syn-hint", `Also searching ${from}:`);
    box.replaceChildren(label, ...kept.map((t) => {
      const chip = btn("syn-chip syn-term-chip", `${t} ×`, `Stop searching for “${t}”`, async () => { rel.removed.add(t); await search(q); renderStage(); });
      chip.dataset.term = t;
      return chip;
    }));
  }
  // Meaning vectors for the project's sources, in the background (once per source and text; shared
  // by every project). Progress shows in the Sources stage.
  const vecState = new Map(); // id → { ready, done, total, error }
  let vecNoHost = false;
  function prepareVectors(ids = project ? project.sources.filter((s) => s.verdict !== "no").map((s) => s.id) : []) {
    if (!ids.length) return Promise.resolve();
    const specs = ids.map((id) => ({ ...loadSpec(id), lang: langOf(id) }));
    return SemanticClient.prepare(specs, ask, (p) => {
      if (p.noHost) vecNoHost = true;
      else if (p.id) vecState.set(p.id, { ...(vecState.get(p.id) || {}), ...p });
      renderVecStatus();
    });
  }
  // "Meaning search: 3 of 4 sources ready · Napoleon 40%" (or why it's words only).
  function vecStatusText() {
    if (!project) return "";
    if (vecNoHost) return "Words only: meaning search needs the helper on this Mac.";
    const ids = project.sources.filter((s) => s.verdict !== "no").map((s) => s.id);
    const ready = ids.filter((id) => (vecState.get(id) || {}).ready).length;
    const busy = ids.map((id) => [id, vecState.get(id)]).find(([, v]) => v && !v.ready && !v.error && v.total);
    if (!vecState.size) return "";
    return `Meaning search: ${ready} of ${ids.length} ${ids.length === 1 ? "source" : "sources"} ready${busy ? ` · ${cut(sourceOf(busy[0]).title, 30)} ${Math.round((100 * busy[1].done) / busy[1].total)}%` : ""}`;
  }
  function renderVecStatus() { for (const n of document.querySelectorAll(".syn-vec-status")) n.textContent = vecStatusText(); }
  const vecStatusEl = () => { const p = el("p", "syn-hint syn-vec-status", vecStatusText()); p.setAttribute("aria-live", "polite"); return p; };
  // Optional AI re-rank of the top candidates (cached; the cost shown before and after).
  async function rerank(q, all) {
    const key = ((await chrome.storage.local.get(R.OPENROUTER_KEY))[R.OPENROUTER_KEY] || {}).key;
    if (!key) { $("#syn-cost").textContent = "AI re-rank needs an OpenRouter key (Listen › Audio downloads)"; return all; }
    const model = ((await chrome.storage.local.get(R.SETTINGS_KEY))[R.SETTINGS_KEY] || {}).model || R.DEFAULT_MODEL;
    const top = all.slice(0, R.MAX_CANDIDATES);
    const cands = top.map((h) => ({ id: h.cid, text: h.snippet || h.text, source: sourceOf(h.itemId).title, itemId: h.itemId, index: h.index, hash: h.hash }));
    const cacheKey = R.cacheKey(model, q.text, cands);
    const cached = await ProjectsStore.rerankGet(cacheKey);
    let ranked;
    if (cached) { ranked = cached.ranked; $("#syn-cost").textContent = "AI order (cached, no cost)"; }
    else {
      const est = R.estimate(q.text, cands);
      $("#syn-cost").textContent = `AI re-rank… about ${R.costLabel(est)}`;
      try {
        const out = await R.run((...a) => fetch(...a), key, model, q.text, cands);
        ranked = out.ranked;
        await ProjectsStore.rerankPut({ key: cacheKey, ranked, cost: out.cost });
        $("#syn-cost").textContent = `AI order · cost ${R.costLabel(out.cost ?? est)}`;
      } catch (e) { $("#syn-cost").textContent = e.message; return all; }
    }
    return [...R.apply(top, ranked), ...all.slice(R.MAX_CANDIDATES)];
  }
  // Each pane marks its own passages, ranked 1..N in the combined order, and (once per question)
  // goes to its best one.
  function applyResults(onlyPid = null) {
    if (!results) return;
    for (const p of paneFrames.values()) {
      if (onlyPid !== null && p.pid !== onlyPid) continue;
      const hits = results.hits.filter((h) => h.itemId === p.itemId);
      const mine = hits.map((h, k) => ({ index: h.index, marks: h.marks, rank: k + 1, start: h.window ? h.window[0] : h.index, end: h.window ? h.window[1] : h.index, extra: h.extra || [] }));
      // Only distant matches (nothing with the question's words, little shared meaning): say so.
      const weak = hits.length > 0 && hits.every((h) => h.level === "weak");
      p.pos.title = weak ? "Nothing here uses the question's words; these passages are only the closest in meaning" : "";
      const n = paneCall(p.frame, (x) => x.setLook(mine));
      if (n === null) { p.pos.textContent = ""; continue; }
      if (n && !results.jumped.has(p.itemId)) {
        results.jumped.add(p.itemId);
        const r = paneCall(p.frame, (x) => x.lookGo(0));
        if (r) { p.pos.textContent = `${r.at + 1}/${r.total}${weak ? " · closest, weak" : ""}`; continue; }
      }
      p.pos.textContent = n ? (weak ? "closest matches — weak" : `${n} to read`) : "none found";
    }
  }

  // ── Stages ──
  // The panel: the step's views (when it has two), the plain title with Adler's term small, his
  // guidance (hideable), and, until you've asked, the three first steps.
  function renderStage() {
    const box = $("#syn-stage");
    const s = stageInfo(stage);
    const g = M.groupOf(s.id);
    const parts = [];
    if (g.views.length > 1) {
      const tabs = el("div", "syn-subtabs");
      tabs.setAttribute("role", "tablist");
      for (const v of g.views) { const b = btn("syn-subtab", stageInfo(v).label, stageInfo(v).adler, () => go(v)); b.dataset.view = v; b.setAttribute("aria-selected", String(v === s.id)); tabs.append(b); }
      parts.push(tabs);
    }
    // The plain title with Adler's term small (under the tabs, the term alone: the tab names the view).
    if (g.views.length > 1) parts.push(el("p", "syn-adler syn-adler-line", s.adler));
    else { const h = el("h2", "syn-h", s.label); h.append(el("span", "syn-adler", s.adler)); parts.push(h); }
    // The first steps, until you've asked (with no sources yet, they're in the panes' place instead).
    // (Not on Inspect: there the bar logs, and what to do is in the shortcut line and the tray.)
    if (M.firstRun(project).current && project.sources.length && s.id !== "inspection") parts.push(firstRunEl());
    else if (!project.hints[s.id] && !hintsHidden().includes(s.id)) {
      const hint = el("p", "syn-guide", s.hint);
      const hide = btn("syn-guide-hide", "×", "Hide this note (in every project)", async () => {
        try { localStorage.setItem(HINTS_KEY, JSON.stringify([...new Set([...hintsHidden(), s.id])])); } catch {}
        await update((p) => M.dismissHint(p, s.id)); renderStage();
      });
      hide.setAttribute("aria-label", "Hide this note");
      hint.append(hide);
      parts.push(hint);
    }
    const body = el("div", "syn-stage-body");
    parts.push(body);
    box.replaceChildren(...parts);
    ({ bibliography: stageBibliography, inspection: stageInspection, passages: stagePassages, terms: stageTerms, questions: stageQuestions, issues: stageIssues, canvas: stageCanvas, analysis: stageAnalysis })[s.id](body);
  }
  // Adler's notes you hid stay hidden in every project.
  const HINTS_KEY = "syn-hints-hidden";
  function hintsHidden() { try { const v = JSON.parse(localStorage.getItem(HINTS_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } }
  // 1 Name your question → 2 Add sources (+ scope) → 3 Ask: what's done, and the one thing to do next.
  function firstRunEl() {
    const fr = M.firstRun(project);
    const ol = el("ol", "syn-firstrun");
    for (const st of fr.steps) {
      const li = el("li", `${st.done ? "done" : ""}${st.id === fr.current ? " current" : ""}`.trim());
      li.dataset.step = st.id;
      li.append(el("span", "syn-step-n", st.done ? "✓" : String(st.n)), el("span", "syn-step-label", st.label));
      if (st.id === fr.current) {
        const more = el("div", "syn-step-more");
        more.append(el("p", "syn-hint", st.detail));
        if (st.id === "question") {
          const qi = input("syn-input", project.question, "Your question, e.g. Is talent made or born?", async (v) => { if (!M.oneLine(v)) return; await update((p) => M.setQuestion(p, v)); renderStage(); buildPanes(); renderQuestionBar(); });
          qi.id = "syn-fr-question";
          more.append(qi);
        }
        if (st.id === "sources") more.append(btn("syn-primary", "Add sources", "", () => { go("bibliography"); setTimeout(() => { const f = $(".syn-add-filter"); if (f) f.focus(); }, 50); }));
        if (st.id === "ask") more.append(btn("syn-primary", "Ask", "Type your question in the bar at the top", () => { const q = $("#syn-q"); if (!q.value && project.question) { q.value = project.question; renderQuestionBar(); } q.focus(); }));
        li.append(more);
      } else if (st.done && st.id === "question" && project.question) li.append(el("span", "syn-hint", ` · ${cut(project.question, 60)}`));
      else if (st.done && st.id === "sources") li.append(el("span", "syn-hint", ` · ${M.progress(project).sources}`));
      ol.append(li);
    }
    return ol;
  }
  const refOf = (h) => ({ itemId: h.itemId || h.id, index: h.index, start: h.marks && h.marks[0] ? h.marks[0][0] : 0, endIndex: h.index, end: h.length || (h.text || "").length, text: h.snippet || h.text || "" });
  const dragSpec = (n, spec) => CanvasView.draggable(n, spec);
  function quoteRow(r, extra = []) {
    const row = el("div", "syn-quote-row");
    const q = btn("syn-quote", `“${cut(r.text, 240)}”`, "Show it in its book", () => showRef(r));
    row.append(q, el("span", "syn-hint", M.authorOf(sourceOf(r.itemId)) || ""), ...extra);
    dragSpec(row, { kind: "passage", label: r.text, ref: r });
    return row;
  }
  // A source's scope as a chip: "Whole book" or "ch. 3–5"; click to choose.
  function scopeChip(s, onClick) {
    const b = btn(`syn-scope-chip${s.scope ? " on" : ""}`, s.scope ? M.scopeLabel(s.scope) : "Whole book", s.scope ? `Only ${s.scope.name} · click to change` : "The whole book counts · click to choose chapters", onClick);
    b.dataset.source = s.id;
    return b;
  }

  // "How this works": how to do the research (a line per step: what you do, what you leave with) and
  // how it was designed. Open for a project with nothing in it yet, folded once it has a source or a
  // question; the stage bar's "How this works" opens it again (this visit only: no setting).
  const HOW = [
    ["sources", "bibliography", "Add the books and articles that may bear on your question, whole or only some chapters.", "You leave with what to read."],
    ["inspect", "inspection", "Skim each source's keywords and contents. Collect the keywords that matter and log every question they raise (Enter keeps it; you stay). Judge each source.", "You leave with keywords, questions and verdicts."],
    ["ask", "passages", "Ask each question: its passages are marked and ranked in every source. Read them; pin the ones that help.", "You leave with evidence per question."],
    ["collect", "questions", "Your questions with their evidence, a questions × authors grid for your notes, and your own words for each idea.", "You leave with one vocabulary across the books."],
    ["organize", "issues", "Where authors answer differently, group them into positions; draw the links you see on the map.", "You leave with the issues."],
    ["write", "analysis", "Order your questions and issues into an outline linked to the passages.", "You leave with your analysis, in your words."],
  ];
  let howOpen = null; // null: open only while the project is empty
  function howEl() {
    const d = el("details", "syn-fold syn-how");
    d.open = howOpen ?? (!project.sources.length && !project.questions.length);
    d.addEventListener("toggle", () => { howOpen = d.open; });
    d.append(el("summary", "", "How this works"));
    const ol = el("ol", "syn-how-steps");
    for (const [gid, view, does, leaves] of HOW) {
      const g = M.GROUPS.find((x) => x.id === gid);
      const b = btn("syn-how-step", "", `Go to ${g.title}`, () => go(view));
      b.dataset.stage = gid;
      b.append(el("span", "syn-how-name", g.title), el("span", "syn-how-does", `${does} `), el("span", "syn-how-leaves", leaves));
      const li = el("li");
      li.append(b);
      ol.append(li);
    }
    d.append(el("p", "syn-how-h", "How to do the research"), ol, el("p", "syn-how-h", "How it was designed"),
      el("p", "syn-how-why", "It follows Mortimer Adler's How to Read a Book: inspectional reading (skim a book before you read it) and syntopical reading (read several books on one question, in your own terms)."),
      el("p", "syn-how-why", "The tool only finds and files: it marks passages and keeps your lists, linked to the text. It never answers or summarises. The thinking and the words stay yours, because doing that work is how what you read stays with you."));
    return d;
  }
  function showHow() {
    howOpen = true;
    if (stage !== "bibliography") go("bibliography"); else renderStage();
    const d = document.querySelector(".syn-how");
    if (d) { d.scrollIntoView({ block: "start" }); d.querySelector("summary").focus(); }
  }

  // Sources: what's in the project, each with its scope; add from your library.
  function stageBibliography(body) {
    body.append(howEl());
    const list = el("div", "syn-sources");
    for (const s of project.sources) {
      const row = el("div", "syn-source");
      row.dataset.source = s.id;
      const head = el("div", "syn-source-head");
      const pickerBox = el("div", "syn-scope-picker");
      const open = scopePickerFor === s.id;
      pickerBox.hidden = !open;
      const toggle = () => { scopePickerFor = scopePickerFor === s.id ? null : s.id; renderStage(); };
      const title = el("span", "syn-source-title", s.title);
      title.title = s.title;
      const remove = btn("syn-link syn-remove", "×", "Remove from the project", async () => { await update((p) => M.removeSource(p, s.id)); buildPanes(); renderStage(); });
      remove.setAttribute("aria-label", `Remove ${s.title}`);
      head.append(title, remove);
      const line = el("div", "syn-source-meta");
      line.append(el("span", "syn-hint", s.author || (s.kind === "article" ? "Article" : "Book")), scopeChip(s, toggle));
      row.append(head, line, pickerBox);
      if (open) scopePicker(s, pickerBox);
      list.append(row);
    }
    // Adding: your library (not yet in the project), searchable, Books and Articles apart.
    const rest = lib.filter((q) => !project.sources.some((s) => s.id === q.id));
    const add = sourcePicker(rest, {
      placeholder: project.sources.length ? "Add another book or article" : "Find a book or article to add",
      empty: lib.length ? "Everything in your library is in the project." : "Your library is empty: add books or save articles in Listen.",
      row: (q) => {
        const b = btn("syn-pick-add", "", "Add to the project (then choose the whole book or some chapters)", async () => {
          await update((p) => M.addSource(p, sourceSpec(q)));
          scopePickerFor = q.id; // straight to its scope
          buildPanes();
          renderStage();
        });
        b.append(el("span", "syn-pick-title", q.title), el("span", "syn-hint", pickMeta(q)));
        return b;
      },
    });
    add.input.classList.add("syn-add-filter");
    // Finding more: which of your items mention something (progressive: folded away).
    const more = el("details", "syn-more-sources");
    more.append(el("summary", "syn-link", "Which of my items mention…"));
    const found = el("div", "syn-found");
    const all = input("syn-input", "", "A word or phrase, e.g. deliberate practice", async (v) => {
      if (!M.oneLine(v)) return;
      found.replaceChildren(el("p", "syn-hint", "Searching…"));
      const r = await ask("searchAll", { query: { groups: T.contentWords(v).map((w) => ({ alts: [w] })), hints: [] }, ids: lib.map((q) => q.id) }).catch(() => []);
      found.replaceChildren(...(r.length ? r.map((x) => {
        const q = lib.find((y) => y.id === x.id);
        const row = el("div", "syn-source");
        row.append(el("span", "syn-source-title", q ? q.title : x.id), el("span", "syn-hint", `${x.hits} passages · “${cut(x.top.snippet, 100)}”`));
        if (!project.sources.some((s) => s.id === x.id) && q) row.append(btn("syn-link", "Add", "", async () => { await update((p) => M.addSource(p, sourceSpec(q))); scopePickerFor = q.id; buildPanes(); renderStage(); }));
        return row;
      }) : [el("p", "syn-hint", "No items mention it.")]));
    });
    more.append(all, found);
    const addHead = el("h3", "syn-h3", project.sources.length ? `Add sources · ${rest.length} in your library` : `Your library · ${rest.length}`);
    body.append(...(project.sources.length ? [list, vecStatusEl()] : []), addHead, add.el, more);
  }

  // Inspect: skim each source (its keywords and contents, in its scope), then judge it.
  async function stageInspection(body) {
    const tray = el("section", "syn-tray");
    tray.id = "syn-tray";
    tray.setAttribute("aria-label", "Keywords I collected and questions logged");
    body.append(tray);
    renderTray();
    const inspections = new Map((await ProjectsStore.inspections()).map((r) => [r.itemId, r]));
    for (const s of project.sources) {
      const card = el("div", `syn-insp v-${s.verdict || "none"}`);
      card.dataset.source = s.id;
      const head = el("div", "syn-source-head");
      head.append(el("span", "syn-source-title", s.title), el("span", "syn-hint", s.author || ""), scopeChip(s, () => openPicker(s.id)));
      card.append(head);
      const verdicts = el("div", "syn-row syn-verdicts");
      for (const [v, label] of Object.entries(M.VERDICTS)) {
        const b = btn("syn-chip", label, "", async () => { await update((p) => M.setVerdict(p, s.id, s.verdict === v ? "" : v)); buildPanes(); renderStage(); });
        b.dataset.verdict = v;
        b.setAttribute("aria-pressed", String(s.verdict === v));
        verdicts.append(b);
      }
      card.append(verdicts, input("syn-input", s.note, "Why? One line, your note", async (v) => { await update((p) => M.setVerdict(p, s.id, s.verdict, v)); }));
      const rec = inspections.get(s.id);
      if (rec && (rec.verdict.kind || rec.verdict.about || rec.verdict.parts)) {
        const v = el("div", "syn-book-verdict");
        for (const q of InspectModel.VERDICT) if (rec.verdict[q.id]) v.append(el("p", "syn-hint", `${q.label} ${rec.verdict[q.id]}`));
        card.append(v);
      }
      const tools = el("div", "syn-row");
      const kw = el("div", "syn-kw");
      tools.append(btn("syn-link", "Keywords", s.scope ? `Distinctive words of ${s.scope.name}, against the rest of the book` : "Distinctive words, phrases and names, against your other books", () => { kwShown.set(s.id, "kw"); loadKw(s.id, kw); }),
        btn("syn-link", "Contents", "The structure, with each part's length", () => { kwShown.set(s.id, "struct"); loadStructure(s.id, kw); }),
        el("a", "syn-link", "Inspect in the Reader"));
      tools.lastChild.href = `${READER}?item=${encodeURIComponent(s.id)}`;
      tools.lastChild.target = "_blank";
      card.append(tools, kw);
      body.append(card);
      // What you had open stays open when the step is drawn again (after a verdict, a reload…).
      if (kwShown.get(s.id) === "kw") loadKw(s.id, kw);
      else if (kwShown.get(s.id) === "struct") loadStructure(s.id, kw);
    }
    if (!project.sources.length) body.append(el("p", "syn-hint", "Add sources first."), btn("syn-btn", "Add sources", "", () => go("bibliography")));
  }
  const kwShown = new Map(); // source id → "kw" | "struct": what its card shows (this visit)
  const inspected = new Map(); // source id + scope → the worker's inspect result
  async function inspectData(id) {
    const it = lib.find((x) => x.id === id) || {};
    const ranges = M.scopeRanges(sourceOf(id));
    const key = `${id}|${JSON.stringify(ranges)}`;
    if (!inspected.has(key)) inspected.set(key, ask("inspect", { id, toc: it.toc || [], others: lib.filter((x) => x.source === "file" && x.id !== id).map((x) => x.id).slice(0, 30), ranges, paragraphs: it.source !== "file" && (it.paragraphs || []).length ? it.paragraphs : undefined }).catch((e) => { inspected.delete(key); throw e; }));
    return inspected.get(key);
  }
  // Show a keyword's places in its source's pane (opening the pane when it isn't open).
  async function showPlaces(id, term) {
    let p = [...paneFrames.values()].find((x) => x.itemId === id);
    if (!p) { await update((pr) => M.setPanes(pr, [...openIds().filter((x) => x !== id), id])); buildPanes(); p = [...paneFrames.values()].find((x) => x.itemId === id); }
    const run = () => paneCall(p.frame, (x) => { const n = x.keyword(term); x.occNext(); return n; });
    if (run() === null) setTimeout(run, 1500);
  }
  // A source's keywords: click one to collect it (again to un-collect); its count shows its places.
  async function loadKw(id, box) {
    if (!box.firstChild) box.replaceChildren(el("p", "syn-hint", "Reading…"));
    const r = await inspectData(id).catch(() => null);
    if (!r) { box.replaceChildren(el("p", "syn-hint", "Couldn't read this source.")); return; }
    const list = [...r.words.slice(0, 18), ...r.phrases.slice(0, 8), ...r.names.slice(0, 6)];
    const chips = el("div", "syn-chips");
    for (const k of list) {
      const chip = el("span", `syn-keyword k-${k.kind}`);
      chip.dataset.term = k.term;
      const term = btn("syn-keyword-term", k.term, `Collect “${k.term}” (click again to un-collect) · ${k.sections.map((x) => `${x.title} (${x.count})`).join(", ")}`, () => toggleCollect(k.term));
      term.setAttribute("aria-pressed", String(M.isCollected(project, k.term)));
      const places = btn("syn-keyword-count", String(k.count), `Show its ${k.count} ${k.count === 1 ? "place" : "places"} in the book`, () => showPlaces(id, k.term));
      places.setAttribute("aria-label", `Show the ${k.count} places of ${k.term}`);
      chip.append(term, places);
      dragSpec(chip, { kind: "keyword", label: k.term });
      chips.append(chip);
    }
    const s = sourceOf(id);
    box.replaceChildren(chips, el("p", "syn-hint", `${r.scoped ? `Distinctive in ${M.scopeLabel(s.scope)}, against the rest of the book.` : r.background ? "Distinctive against your other books." : "Your most frequent words here (add more books for a comparison)."} Click a word to collect it; its number shows where it occurs.`));
  }
  async function loadStructure(id, box) {
    const r = await inspectData(id).catch(() => null);
    if (!r) return;
    const s = sourceOf(id);
    const ul = el("ul", "syn-struct");
    for (const x of r.structure) {
      const li = el("li", `lv${Math.min(3, x.level)}${M.inScope(s, x.index) ? "" : " out"}`);
      li.append(btn("syn-link", x.title, "Show it", () => showRef({ itemId: id, index: x.index, start: 0 })), el("span", "syn-hint", ` ${x.words.toLocaleString()} words`));
      const bar = el("span", "syn-bar");
      bar.style.width = `${Math.max(2, Math.round(x.share * 100))}%`;
      li.append(bar);
      ul.append(li);
    }
    box.replaceChildren(ul);
  }

  // Ask: the question's passages, ranked across the sources (each within its scope).
  function stagePassages(body) {
    const q = M.activeQuestion(project);
    const sel = el("select", "syn-select");
    sel.setAttribute("aria-label", "Question");
    const none = el("option", "", project.questions.length ? "Choose a question" : "No questions yet: type one above");
    none.value = "";
    sel.append(none, ...project.questions.map((x) => { const o = el("option", "", cut(x.text, 80)); o.value = x.id; return o; }));
    sel.value = q ? q.id : "";
    sel.addEventListener("change", () => { if (sel.value) find(sel.value); });
    if (project.questions.length) body.append(sel);
    const shown = !!(results && q && results.questionId === q.id);
    // The questions you logged (in Inspect, or with Q) and haven't asked yet: each asks with one click.
    const wait = M.waiting(project).filter((x) => !q || x.id !== q.id).reverse(); // in the order you logged them
    if (wait.length) {
      const d = el("details", "syn-fold syn-waiting");
      d.open = !shown;
      d.append(el("summary", "", `Waiting to ask · ${wait.length}`));
      const ol = el("ol", "syn-waiting-list");
      for (const x of wait) {
        const li = el("li");
        li.dataset.question = x.id;
        li.append(btn("syn-waiting-q", x.text, "Ask it: mark its passages in every source", () => find(x.id)));
        ol.append(li);
      }
      d.append(ol);
      body.append(d);
    }
    if (!shown) { if (q) body.append(el("p", "syn-hint", Object.keys(q.found || {}).length ? "Find the passages for this question again:" : "Not asked yet:"), btn("syn-primary", "Ask", "", () => find(q.id))); return; }
    const scoped = project.sources.filter((s) => s.scope && s.verdict !== "no");
    const sum = el("div", "syn-row syn-results-head");
    sum.append(el("p", "syn-hint", `${results.hits.length} ${results.hits.length === 1 ? "passage" : "passages"} to read, best first${scoped.length ? ` (${scoped.map((s) => M.sourceLabel(s)).join(", ")}: only the chosen chapters)` : ""}. Pin the ones that help.`),
      btn("syn-btn syn-play-passages", "▶ Play passages", "Listen to these passages in order, pane to pane", playPassages));
    body.append(sum);
    renderReelButtons();
    const list = el("ol", "syn-results");
    results.hits.forEach((h, k) => {
      const r = refOf(h);
      const li = el("li", "syn-result");
      li.dataset.item = h.itemId;
      li.dataset.index = String(h.index);
      const pinned = M.isPinned(q, r);
      const pin = btn(`syn-chip${pinned ? " on" : ""}`, pinned ? "Pinned" : "Pin", "Pin as evidence for this question (your choice)", async () => { await update((p) => (pinned ? M.unpin(p, q.id, r) : M.pin(p, q.id, r))); renderStage(); });
      const tag = btn("syn-link", "Tag", "Tag this passage", () => QuestionBox.tag({ ref: r, project: project.id, questionId: q.id, onDone: reload }));
      // Why it's here ("matches: practice, talent", the words marked in its pane) is the row's tooltip;
      // only a weak match says so in the row. Pin and Tag show on hover or focus (Pinned always shows).
      const weak = h.level === "weak";
      const row = quoteRow(r, [...(weak ? [el("span", "syn-hint syn-weak", "weak match")] : []), pin, tag]);
      if (h.reason) { li.title = `${h.reason}${weak ? " · weak match" : ""}`; row.querySelector(".syn-quote").title = `${li.title} · click to show it in its book`; }
      li.append(el("span", "syn-rank", String(k + 1)), row);
      if (h.why) li.append(el("p", "syn-why", `AI pointer: ${h.why}`));
      list.append(li);
    });
    body.append(list);
  }

  function stageTerms(body) {
    const add = input("syn-input", "", "Add your word for an idea (e.g. practice)", async (v) => { if (!M.oneLine(v)) return; await update((p) => M.addTerm(p, v).project); renderStage(); });
    body.append(add);
    // The keywords you collected first, then (older projects) the ones you only looked at.
    const notTerm = (v) => !M.termFor(project, v);
    const mine = M.collected(project).filter(notTerm), seen = M.lookedAt(project).reverse().filter(notTerm);
    const fromInspection = [...mine, ...seen].slice(0, 30);
    if (fromInspection.length) {
      const chips = el("div", "syn-chips");
      for (const v of fromInspection) { const c = btn("syn-chip", `+ ${v}`, "Make it one of your terms", async () => { await update((p) => M.addTerm(p, v).project); renderStage(); }); dragSpec(c, { kind: "keyword", label: v }); chips.append(c); }
      const fold = el("details", "syn-fold");
      fold.append(el("summary", "", `${fromInspection.length <= mine.length ? "Add from the keywords you collected" : !mine.length ? "Add from the keywords you looked at" : "Add from the keywords you collected, then the ones you looked at"} · ${fromInspection.length}`), chips);
      body.append(fold);
    }
    for (const t of project.terms) {
      const card = el("div", "syn-term");
      card.dataset.term = t.term;
      const head = el("div", "syn-row");
      const name = el("span", "syn-term-name", t.term);
      dragSpec(name, { kind: "term", label: t.term, refId: t.id });
      head.append(name, btn("syn-link", "Remove", "", async () => { await update((p) => M.removeTerm(p, t.id)); renderStage(); }));
      card.append(head, input("syn-input", t.synonyms.join(", "), "Other words for it, separated by commas (searched too)", async (v) => { await update((p) => M.editTerm(p, t.id, { synonyms: v.split(",") })); }));
      for (const s of project.sources.filter((x) => x.verdict !== "no")) {
        const e = t.authors[s.id] || { phrases: [], pinned: [] };
        const row = el("div", "syn-term-author");
        row.dataset.source = s.id;
        row.append(el("p", "syn-hint", M.authorLabel(s)));
        const phrases = el("div", "syn-chips");
        for (const ph of e.phrases) phrases.append(btn("syn-chip on", `“${ph}” ×`, "Remove this phrase", async () => { await update((p) => M.removePhrase(p, t.id, s.id, ph)); renderStage(); }));
        phrases.append(input("syn-input small", "", "The author's own words for it", async (v) => { if (!M.oneLine(v)) return; await update((p) => M.addPhrase(p, t.id, s.id, v)); renderStage(); }));
        row.append(phrases);
        for (const r of e.pinned) row.append(quoteRow(r, [btn("syn-link", "Unpin", "", async () => { await update((p) => M.unpinUsage(p, t.id, s.id, r)); renderStage(); })]));
        const found = el("div", "syn-usages");
        row.append(btn("syn-link", "Find usages", "Passages in this source with the term, its synonyms or the author's phrases", async () => {
          found.replaceChildren(el("p", "syn-hint", "Searching…"));
          await ask("load", { sources: [loadSpec(s.id)] });
          const r = await ask("search", { query: { groups: [{ alts: M.alternatives(project, t.term), perSource: M.perSource(project, t.term) }], hints: [] }, sources: [s.id], perSource: 6, ranges: M.rangesBySource(project) });
          const hits = r.bySource[s.id] || [];
          found.replaceChildren(...(hits.length ? hits.map((h) => quoteRow(refOf(h), [btn("syn-chip", "Pin", "This is how the author uses it", async () => { await update((p) => M.pinUsage(p, t.id, s.id, refOf(h))); renderStage(); })])) : [el("p", "syn-hint", "No passage found yet.")]));
        }), found);
        card.append(row);
      }
      body.append(card);
    }
    if (!project.terms.length) body.append(el("p", "syn-hint", "No words yet. Each one autocompletes in the question bar, and every search also looks for its other words and each author's own phrases."));
  }

  let qFilter = { status: "", source: "", tag: "" }, gridView = false;
  function stageQuestions(body) {
    const filters = el("div", "syn-row syn-qfilters");
    const mk = (key, options) => { const s = el("select", "syn-select small"); s.setAttribute("aria-label", key); for (const [v, l] of options) { const o = el("option", "", l); o.value = v; s.append(o); } s.value = qFilter[key]; s.addEventListener("change", () => { qFilter[key] = s.value; renderStage(); }); return s; };
    const top = el("div", "syn-row");
    top.append(btn("syn-btn", gridView ? "List" : "Questions × authors", gridView ? "Back to the list" : "A grid: each author's pinned passages and your note, per question", () => { gridView = !gridView; renderStage(); }),
      btn("syn-link", "Add a question (Q)", "", () => QuestionBox.open({ project: project.id, onAdded: reload })));
    body.append(top);
    // Filters only once there are enough questions to need them.
    if (project.questions.length > 3 && !gridView) {
      filters.append(mk("status", [["", "All"], ["open", "Open"], ["answered", "Answered by me"]]), mk("source", [["", "Any source"], ...project.sources.map((s) => [s.id, cut(s.title, 30)])]), mk("tag", [["", "Any tag"], ...M.questionTags(project).map((t) => [t, `#${t}`])]));
      body.append(filters);
    }
    if (gridView) { body.append(gridEl()); return; }
    const list = M.filterQuestions(project, qFilter);
    for (const q of list) {
      const card = el("div", `syn-question ${q.status}`);
      card.dataset.question = q.id;
      const head = el("div", "syn-row");
      const text = el("span", "syn-question-text", q.text);
      dragSpec(text, { kind: "question", label: q.text, refId: q.id });
      const idx = project.questions.indexOf(q);
      // One obvious action (Ask: mark its passages); the rest in the question's menu.
      const menu = el("details", "syn-q-menu");
      const sum = el("summary", "syn-link", "⋯");
      sum.title = "Group, tags, order, delete";
      const items = el("div", "syn-menu");
      const meta = el("div", "syn-row");
      meta.append(input("syn-input small", q.group, "Group", async (v) => { await update((p) => M.editQuestion(p, q.id, { group: v })); }), input("syn-input small", q.tags.join(", "), "Tags", async (v) => { await update((p) => M.editQuestion(p, q.id, { tags: v.split(",") })); renderStage(); }));
      items.append(meta,
        btn("syn-menu-item", "Move up", "", async () => { await update((p) => M.moveQuestion(p, q.id, idx - 1)); renderStage(); }),
        btn("syn-menu-item", "Move down", "", async () => { await update((p) => M.moveQuestion(p, q.id, idx + 1)); renderStage(); }),
        btn("syn-menu-item", "Delete the question", "", async () => { if (confirm("Delete this question?")) { await update((p) => M.removeQuestion(p, q.id)); renderStage(); } }));
      menu.append(sum, items);
      const answered = btn(`syn-chip${q.status === "answered" ? " on" : ""}`, q.status === "answered" ? "Answered by me ✓" : "Answered by me", "Mark it answered (your judgment)", async () => { await update((p) => M.editQuestion(p, q.id, { status: q.status === "answered" ? "open" : "answered" })); renderStage(); });
      head.append(text, btn("syn-link", "Ask", "Mark its passages in every source", () => find(q.id)), answered, menu);
      card.append(head);
      if (q.group || q.tags.length) card.append(el("p", "syn-hint", [q.group, ...q.tags.map((t) => `#${t}`)].filter(Boolean).join(" · ")));
      if (q.context && q.context.text) card.append(quoteRow({ ...q.context, start: q.context.charIndex, endIndex: q.context.index, end: 0 }));
      if (q.pinned.length) { card.append(el("p", "syn-hint", `${q.pinned.length} pinned`)); for (const r of q.pinned) card.append(quoteRow(r, [btn("syn-link", "Unpin", "", async () => { await update((p) => M.unpin(p, q.id, r)); renderStage(); })])); }
      card.append(input("syn-area", q.answer, "Your own notes on it (never filled in for you)", async (v) => { await update((p) => M.editQuestion(p, q.id, { answer: v })); }, { area: true, live: true }));
      body.append(card);
    }
    if (!list.length) body.append(el("p", "syn-hint", project.questions.length ? "No questions match." : "No questions yet. Type one in the bar above, or press Q anywhere."));
  }
  function gridEl() {
    const g = M.grid(project);
    const table = el("table", "syn-grid");
    const head = el("tr");
    head.append(el("th", "", "Question"), ...g.authors.map((s) => el("th", "", M.authorLabel(s))));
    table.append(head);
    for (const row of g.rows) {
      const tr = el("tr");
      tr.dataset.question = row.question.id;
      tr.append(el("th", "syn-grid-q", row.question.text));
      for (const cell of row.cells) {
        const td = el("td", `syn-cell ${cell.state}`);
        td.dataset.source = cell.source.id;
        for (const r of cell.pinned) td.append(btn("syn-quote small", `“${cut(r.text, 90)}”`, "Show it", () => showRef(r)));
        if (cell.state === "none") td.append(el("p", "syn-hint", "No passage found yet"));
        if (cell.state === "found") td.append(el("p", "syn-hint", `${cell.found} found, none pinned`));
        td.append(input("syn-input small", cell.note, "Your note of this author's answer", async (v) => { await update((p) => M.setCell(p, row.question.id, cell.source.id, v)); }));
        tr.append(td);
      }
      table.append(tr);
    }
    return table;
  }

  let issueId = null;
  function stageIssues(body) {
    const row = el("div", "syn-row");
    const sel = el("select", "syn-select");
    sel.setAttribute("aria-label", "Issue");
    const tree = M.issueTree(project);
    for (const { issue, children } of tree) for (const i of [issue, ...children]) { const o = el("option", "", `${i.kind === "subordinate" ? "↳ " : ""}${cut(i.title, 70)}`); o.value = i.id; sel.append(o); }
    if (!project.issues.some((i) => i.id === issueId)) issueId = project.issues[0] ? project.issues[0].id : null;
    sel.value = issueId || "";
    sel.addEventListener("change", () => { issueId = sel.value; renderStage(); });
    const qsel = el("select", "syn-select small");
    qsel.setAttribute("aria-label", "From question");
    for (const q of project.questions) { const o = el("option", "", cut(q.text, 50)); o.value = q.id; qsel.append(o); }
    row.append(...(project.issues.length ? [sel] : []), qsel, btn("syn-btn", "New issue from this question", "", async () => { let made = null; await update((p) => { const r = M.addIssue(p, { questionId: qsel.value }); made = r.issue; return r.project; }); if (made) issueId = made.id; renderStage(); }));
    if (!project.questions.length) { body.append(el("p", "syn-hint", "Issues come from your questions: add questions first.")); return; }
    body.append(row);
    const issue = project.issues.find((i) => i.id === issueId);
    if (!issue) return;
    const meta = el("div", "syn-row");
    const kind = el("select", "syn-select small");
    for (const [v, l] of [["general", "General issue"], ["subordinate", "Subordinate issue"]]) { const o = el("option", "", l); o.value = v; kind.append(o); }
    kind.value = issue.kind;
    kind.addEventListener("change", async () => { await update((p) => M.editIssue(p, issue.id, { kind: kind.value, parentId: kind.value === "subordinate" ? (p.issues.find((x) => x.id !== issue.id && x.kind === "general") || {}).id || null : null })); renderStage(); });
    meta.append(input("syn-input", issue.title, "Issue", async (v) => { await update((p) => M.editIssue(p, issue.id, { title: v })); }), kind);
    if (issue.kind === "subordinate") {
      const parent = el("select", "syn-select small");
      parent.setAttribute("aria-label", "Under");
      for (const i of project.issues.filter((x) => x.id !== issue.id && x.kind === "general")) { const o = el("option", "", `Under: ${cut(i.title, 40)}`); o.value = i.id; parent.append(o); }
      parent.value = issue.parentId || "";
      parent.addEventListener("change", async () => { await update((p) => M.editIssue(p, issue.id, { parentId: parent.value })); renderStage(); });
      meta.append(parent);
    }
    meta.append(btn("syn-link", "Delete issue", "", async () => { await update((p) => M.removeIssue(p, issue.id)); issueId = null; renderStage(); }));
    body.append(meta);
    const board = el("div", "syn-board");
    const column = (pos) => {
      const col = el("div", "syn-col");
      col.dataset.position = pos ? pos.id : "";
      const head = el("div", "syn-col-head");
      if (pos) head.append(input("syn-input small", pos.name, "Position", async (v) => { await update((p) => M.renamePosition(p, issue.id, pos.id, v)); }), btn("syn-link", "×", "Remove position", async () => { await update((p) => M.removePosition(p, issue.id, pos.id)); renderStage(); }));
      else head.append(el("span", "syn-hint", "Not placed"));
      col.append(head);
      const authors = pos ? pos.authors.map((a) => project.sources.find((s) => s.id === a)).filter(Boolean) : M.unplaced(project, issue);
      for (const s of authors) {
        const card = el("div", "syn-card");
        card.draggable = true;
        card.dataset.source = s.id;
        card.append(el("p", "syn-card-name", M.authorLabel(s)));
        const ev = M.evidenceFor(project, issue, s.id);
        card.append(el("p", "syn-hint", ev.length ? `${ev.length} pinned` : "No pinned evidence yet"));
        for (const r of ev.slice(0, 3)) card.append(btn("syn-quote small", `“${cut(r.text, 80)}”`, "Show it", () => showRef(r)));
        card.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/x-syn-author", s.id); e.dataTransfer.effectAllowed = "move"; });
        col.append(card);
      }
      col.addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("text/x-syn-author")) { e.preventDefault(); col.classList.add("over"); } });
      col.addEventListener("dragleave", () => col.classList.remove("over"));
      col.addEventListener("drop", async (e) => { const a = e.dataTransfer.getData("text/x-syn-author"); col.classList.remove("over"); if (!a) return; e.preventDefault(); await update((p) => M.placeAuthor(p, issue.id, a, pos ? pos.id : null)); renderStage(); });
      return col;
    };
    board.append(column(null), ...issue.positions.map(column));
    const addCol = el("div", "syn-col add");
    addCol.append(input("syn-input small", "", "New position (e.g. yes / no / qualified)", async (v) => { if (!M.oneLine(v)) return; await update((p) => M.addPosition(p, issue.id, v)); renderStage(); }));
    board.append(addCol);
    body.append(board);
  }

  async function stageCanvas(body) {
    if (!canvasOn) body.append(btn("syn-btn", "Show the canvas in a pane", "", () => setCanvas(true)));
    body.append(el("p", "syn-hint", "Drag anything below onto the canvas. Arrows go from where you start to where you let go; pick a type in the arrow's popover if you like."));
    const group = (title, list) => { if (!list.length) return; const d = el("details", "syn-palette"); d.open = true; d.append(el("summary", "", title)); const chips = el("div", "syn-chips"); for (const [label, spec] of list) { const c = btn("syn-chip", label, "Drag onto the canvas, or click to add", () => SyntopiconHost.addToCanvas(spec)); dragSpec(c, spec); chips.append(c); } d.append(chips); body.append(d); };
    group("Terms", [...project.terms.map((t) => [t.term, { kind: "term", label: t.term, refId: t.id }]), ...project.vocab.filter((v) => !M.termFor(project, v)).slice(0, 20).map((v) => [v, { kind: "keyword", label: v }])]);
    group("Questions", project.questions.map((q) => [cut(q.text, 50), { kind: "question", label: q.text, refId: q.id }]));
    group("Pinned passages", M.chosenPassages(project).map((r) => [`“${cut(r.text, 50)}”`, { kind: "passage", label: r.text, ref: r }]));
    // Frames' facts, to compare chunks yourself.
    const c = CM.normalize(project.canvas);
    const frames = c.items.filter((i) => i.kind === "frame");
    if (frames.length) {
      body.append(el("h3", "syn-h3", "Frames"));
      for (const f of frames) { const x = CM.frameFacts(c, f, project.sources); body.append(el("p", "syn-hint syn-facts", `${f.flag ? "⚑ " : ""}${f.label}: ${x.items} cards · ${x.arrows} arrows · ${x.passages} passages from ${x.sources} sources, ${x.authors} authors`)); }
    }
    // A book's canvas pulled in (its cards keep their links).
    const books = (await ProjectsStore.inspections()).filter((r) => project.sources.some((s) => s.id === r.itemId)).flatMap((r) => InspectModel.canvases(r).map((x) => ({ ...x, itemId: r.itemId, title: r.title })));
    if (books.length) {
      const sel = el("select", "syn-select small");
      sel.setAttribute("aria-label", "Book canvas");
      books.forEach((b, k) => { const o = el("option", "", `${cut(b.title, 30)} · ${b.name}`); o.value = String(k); sel.append(o); });
      const row = el("div", "syn-row");
      row.append(sel, btn("syn-btn", "Pull into this canvas", "Copy its cards and arrows here", () => {
        const b = books[Number(sel.value)];
        if (!canvasOn) setCanvas(true);
        setTimeout(() => { const src = CM.normalize(b.canvas); if (canvasView) canvasView.pasteClip(CM.copy(src, src.items.map((i) => i.id))); }, canvasView ? 0 : 400);
      }));
      body.append(el("h3", "syn-h3", "Book canvases"), row);
    }
  }

  function stageAnalysis(body) {
    const chosen = M.chosenPassages(project);
    for (const l of project.outline) {
      const row = el("div", "syn-line");
      row.dataset.line = l.id;
      row.style.paddingLeft = `${l.depth * 18}px`;
      const tools = el("span", "syn-line-tools");
      row.append(input("syn-input", l.text, "A statement in your analysis", async (v) => { await update((p) => M.editLine(p, l.id, v)); }), tools);
      tools.append(btn("syn-link", "⇤", "Outdent", async () => { await update((p) => M.indentLine(p, l.id, -1)); renderStage(); }),
        btn("syn-link", "⇥", "Indent", async () => { await update((p) => M.indentLine(p, l.id, 1)); renderStage(); }),
        btn("syn-link", "↑", "Up", async () => { await update((p) => M.moveLine(p, l.id, -1)); renderStage(); }),
        btn("syn-link", "↓", "Down", async () => { await update((p) => M.moveLine(p, l.id, 1)); renderStage(); }),
        btn("syn-link", "×", "Delete", async () => { await update((p) => M.removeLine(p, l.id)); renderStage(); }));
      if (chosen.length) {
        const sel = el("select", "syn-select small syn-line-ref");
        sel.setAttribute("aria-label", "Add a passage reference");
        const o0 = el("option", "", "+ passage");
        o0.value = "";
        sel.append(o0, ...chosen.map((r, k) => { const o = el("option", "", `${cut(r.text, 50)} — ${M.authorOf(sourceOf(r.itemId))}`); o.value = String(k); return o; }));
        sel.addEventListener("change", async () => { if (sel.value === "") return; await update((p) => M.addRef(p, l.id, chosen[Number(sel.value)])); renderStage(); });
        tools.append(sel);
      }
      const refs = el("div", "syn-refs");
      for (const r of l.refs) { const ref = el("span", "syn-ref"); ref.append(btn("syn-quote small", `“${cut(r.text, 70)}”`, "Show it in its book", () => showRef(r)), btn("syn-link syn-ref-x", "×", "Remove the reference", async () => { await update((p) => M.removeRef(p, l.id, r)); renderStage(); })); refs.append(ref); }
      if (l.refs.length) row.append(refs);
      body.append(row);
    }
    const add = el("div", "syn-row");
    add.append(btn("syn-btn", "Add a line", "", async () => { await update((p) => M.addLine(p, { text: "" }).project); renderStage(); }),
      btn("syn-link", "Add my questions", "One line per question, in your order", async () => { await update((p) => { let x = p; for (const q of p.questions) x = M.addLine(x, { text: q.text }).project; return x; }); renderStage(); }),
      btn("syn-link", "Add my issues", "", async () => { await update((p) => { let x = p; for (const { issue, children } of M.issueTree(p)) { x = M.addLine(x, { text: issue.title }).project; for (const c of children) x = M.addLine(x, { text: c.title, depth: 1 }).project; } return x; }); renderStage(); }));
    body.append(add);
  }

  // Other pages changed the project (a question added with Q in a Reader tab, the sidebar).
  chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === "projectsChanged" && project && msg.id === project.id) reload(); });
  // Q in the view itself (outside the fields): a question for this project.
  addEventListener("keydown", (e) => {
    if (!project || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229) return;
    const t = e.target;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable || QuestionBox.isOpen() || (t.closest && t.closest(".cv"))) return;
    if (e.key === "q" || e.key === "Q") { e.preventDefault(); QuestionBox.open({ project: project.id, onAdded: reload }); }
  });
  addEventListener("resize", () => { if (project) { const [c0, r0] = layoutOf(paneFrames.size + (canvasOn ? 1 : 0)); if (c0 !== colFr.length || r0 !== rowFr.length) buildPanes(); } });

  if (params.has("project")) openProject(params.get("project"));
  else if (params.has("book")) bookCanvas(params.get("book"));
  else if (params.has("topics")) topics();
  else home();
})();
