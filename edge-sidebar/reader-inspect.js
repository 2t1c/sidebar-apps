// Inspect: pre-reading (systematic skimming) for the book or article open in the Reader, in a slim
// side panel (the Inspect button in the top bar). From the top: the scope (whole book, or chosen
// chapters, saved by name, each with its own canvas), then a quick scaffold — main keywords (click:
// their places, with next/previous; ☆ keeps one), titles (the heading tree), visuals (the book's
// pictures, or the PDF's pages with pictures), the blurb (verbatim) and snippets (verbatim lines from
// across the scope, Shuffle for others) — each with "+" to put it on the canvas; then Adler's
// checklist (collapsed), an optional timer, and your verdict (kind, about, parts: your words).
// Everything comes from the stored copy (no network). Saved in ProjectsStore's inspections and
// mirrored to a note in the "Inspection" notebook. Uses window.ReaderHost and ReaderResearch.
(() => {
  const host = window.ReaderHost;
  if (!host || !window.ReaderResearch || ReaderResearch.inPane) return;
  const I = InspectModel;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const btn = (cls, text, title, fn) => { const b = el("button", cls, text); b.type = "button"; if (title) { b.title = title; b.setAttribute("aria-label", title); } if (fn) b.addEventListener("click", fn); return b; };

  // ── The toggle and the panel ──
  const toggle = btn("reader-icon reader-insp-toggle", "", "Inspect (pre-reading)", () => set(panel.hidden));
  toggle.id = "reader-insp-toggle";
  toggle.setAttribute("aria-expanded", "false");
  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({ width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "aria-hidden": "true" })) icon.setAttribute(k, String(v));
  const c1 = document.createElementNS(ns, "circle"); c1.setAttribute("cx", "11"); c1.setAttribute("cy", "11"); c1.setAttribute("r", "6.5");
  const l1 = document.createElementNS(ns, "path"); l1.setAttribute("d", "m16 16 4 4");
  icon.append(c1, l1);
  toggle.append(icon);
  const help = document.querySelector("#reader-help-toggle");
  if (help) help.before(toggle); else document.querySelector(".reader-top").append(toggle);
  const panel = el("aside", "reader-insp");
  panel.id = "reader-insp";
  panel.hidden = true;
  panel.setAttribute("aria-label", "Inspect");
  document.body.append(panel);

  let rec = null, book = null, ranges = null, keywords = null, kwPending = null, round = 0, timer = null, worker = null, figures = [];
  const meta = () => { const it = host.item || {}; return { title: it.title || "", author: it.author || "" }; };
  const save = (fn) => ProjectsStore.mutateInspection(host.itemId, fn, meta()).then((r) => { rec = r; return r; });
  const bookNow = () => { const b = host.book || {}; return { paragraphs: host.paragraphs, levels: b.levels || [], toc: (host.item && host.item.toc) || [], skips: (host.item && host.item.skips) || [], figures: b.figures || [], cover: b.cover || "" }; };

  function set(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("insp-open", open);
    if (open) start();
  }
  async function start() {
    await host.ready;
    book = bookNow();
    rec = (await ProjectsStore.inspection(host.itemId)) || I.blank(host.itemId, meta());
    const scope = I.scopeOf(rec);
    ranges = scope ? I.scopeRanges(book, scope.picked) : null;
    render();
    loadKeywords();
    loadFigures();
  }

  // ── Keywords (in a worker: the Reader stays smooth) ──
  function ask(op, msg) {
    if (!worker) {
      worker = new Worker("search-worker.js");
      worker.pending = new Map();
      worker.onmessage = (e) => { const p = worker.pending.get(e.data.rid); if (p) { worker.pending.delete(e.data.rid); e.data.ok ? p.res(e.data.result) : p.rej(new Error(e.data.error)); } };
    }
    const rid = Math.random().toString(36).slice(2);
    return new Promise((res, rej) => { worker.pending.set(rid, { res, rej }); worker.postMessage({ ...msg, rid, op }); });
  }
  async function loadKeywords() {
    keywords = null;
    renderSection("keywords");
    const mine = kwPending = {};
    const queue = ((await chrome.storage.local.get(ListenModel.QUEUE_KEY).catch(() => ({})))[ListenModel.QUEUE_KEY]) || [];
    const others = queue.filter((q) => q.source === "file" && q.id !== host.itemId).map((q) => q.id).slice(0, 30);
    const web = !(host.item && host.item.source === "file");
    const r = await ask("inspect", { id: host.itemId, toc: book.toc, others, ranges, paragraphs: web ? host.paragraphs : undefined }).catch(() => null);
    if (kwPending !== mine) return;
    keywords = r || { words: [], phrases: [], names: [] };
    renderSection("keywords");
    renderSection("snippets");
  }
  // Pictures: an EPUB's or article's (small ones are decoration); a PDF's pages that show pictures.
  async function loadFigures() {
    figures = [];
    const blobs = await BookStore.images(host.itemId).catch(() => ({}));
    const urls = Object.fromEntries(Object.entries(blobs || {}).map(([k, b]) => [k, URL.createObjectURL(b)]));
    const sizes = {};
    await Promise.all(Object.entries(urls).map(([k, u]) => new Promise((res) => { const img = new Image(); img.onload = () => { sizes[k] = [img.naturalWidth, img.naturalHeight]; res(); }; img.onerror = res; img.src = u; })));
    figures = I.figures(book, sizes).filter((f) => !ranges || I.inRanges(ranges, f.index)).map((f) => ({ ...f, url: urls[f.src] }));
    renderSection("visuals");
    if (host.item && host.item.kind === "pdf" && !figures.length) loadPdfPages();
  }
  async function loadPdfPages() {
    if (!(await BookStore.hasPdfFile(host.itemId).catch(() => false))) return;
    try {
      const pdfjs = await PdfExtract.lib();
      const file = await BookStore.pdfFile(host.itemId);
      const map = await BookStore.pdfMap(host.itemId).catch(() => null);
      const pdf = await PdfExtract.open(new Uint8Array(await file.arrayBuffer()), true);
      const IMG = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageXObjectRepeat].filter((x) => x !== undefined));
      const byPage = [];
      for (let n = 1; n <= Math.min(pdf.numPages, 400); n++) {
        const page = await pdf.getPage(n);
        const ops = await page.getOperatorList();
        // Each picture's size as drawn on the page (the scale in effect), else its pixels.
        const sizes = [], stack = [];
        let sx = 0, sy = 0;
        ops.fnArray.forEach((f, k) => {
          if (f === pdfjs.OPS.save) stack.push([sx, sy]);
          else if (f === pdfjs.OPS.restore) [sx, sy] = stack.pop() || [0, 0];
          else if (f === pdfjs.OPS.transform) { const [a, b, c, d] = ops.argsArray[k]; const nx = Math.hypot(a, b), ny = Math.hypot(c, d); sx = sx ? sx * nx : nx; sy = sy ? sy * ny : ny; }
          else if (IMG.has(f)) { const w = Number(ops.argsArray[k][1]) || 0, h = Number(ops.argsArray[k][2]) || 0; sizes.push(sx && sy ? [sx, sy] : [w, h]); }
        });
        byPage.push(sizes);
        page.cleanup();
      }
      for (const p of I.imagePages(byPage)) {
        const index = I.paragraphOfPage(map, p);
        if (ranges && !I.inRanges(ranges, index)) continue;
        figures.push({ page: p, index, caption: `Page ${p + 1}${I.headingAt(book, index) ? ` · ${I.headingAt(book, index)}` : ""}`, pdf });
      }
      renderSection("visuals");
    } catch (e) { console.warn("Inspect: couldn't read the PDF's pages", e); }
  }
  async function pageThumb(pdf, page, width = 150) {
    const p = await pdf.getPage(page + 1);
    const v = p.getViewport({ scale: 1 });
    const scale = width / v.width;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(v.width * scale);
    canvas.height = Math.round(v.height * scale);
    await p.render({ canvasContext: canvas.getContext("2d"), viewport: p.getViewport({ scale }) }).promise;
    return canvas.toDataURL("image/jpeg", 0.7);
  }
  // A small JPEG of a picture, for its canvas card.
  async function thumbOf(f) {
    if (f.pdf) return pageThumb(f.pdf, f.page, 160).catch(() => "");
    return new Promise((res) => {
      const img = new Image();
      img.onload = () => { const s = Math.min(1, 160 / Math.max(img.naturalWidth, img.naturalHeight)); const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); res(c.toDataURL("image/jpeg", 0.75)); };
      img.onerror = () => res("");
      img.src = f.url;
    });
  }

  // ── Rendering ──
  const sections = {};
  function section(id, title, open = true) {
    const d = el("details", `reader-insp-sec sec-${id}`);
    d.open = open;
    d.append(el("summary", "", title));
    const body = el("div", "reader-insp-body");
    d.append(body);
    sections[id] = body;
    return d;
  }
  function render() {
    const head = el("div", "reader-insp-head");
    head.append(el("h2", "", "Inspect"), btn("reader-insp-canvas", "Canvas", "Open this book's canvas (the chosen scope's)", openCanvas), btn("reader-icon", "×", "Close", () => set(false)));
    panel.replaceChildren(head, scopeEl(), section("keywords", "Main keywords"), section("titles", "Titles"), section("visuals", "Visuals"), section("blurb", "Blurb"), section("snippets", "Snippets"), section("checklist", "Checklist", false), section("verdict", "My verdict"));
    for (const id of Object.keys(sections)) renderSection(id);
  }
  function renderSection(id) {
    const body = sections[id];
    if (!body || panel.hidden) return;
    ({ keywords: renderKeywords, titles: renderTitles, visuals: renderVisuals, blurb: renderBlurb, snippets: renderSnippets, checklist: renderChecklist, verdict: renderVerdict })[id](body);
  }
  const plus = (title, spec) => btn("reader-insp-add", "+", title, async () => ReaderResearch.toCanvas(typeof spec === "function" ? await spec() : spec));

  // Scope: Whole book, a saved scope, or choose chapters.
  function scopeEl() {
    const box = el("div", "reader-insp-scope");
    const select = el("select", "reader-insp-scope-select");
    select.setAttribute("aria-label", "Scope");
    const whole = el("option", "", "Whole book");
    whole.value = "";
    select.append(whole, ...rec.scopes.map((s) => { const o = el("option", "", s.name); o.value = s.id; return o; }));
    const choose = el("option", "", "Choose chapters…");
    choose.value = "__choose";
    select.append(choose);
    select.value = rec.scope || "";
    const picker = el("div", "reader-insp-picker");
    picker.hidden = true;
    select.addEventListener("change", async () => {
      if (select.value === "__choose") { picker.hidden = false; renderPicker(picker); return; }
      await save((r) => I.chooseScope(r, select.value || null));
      applyScope();
    });
    box.append(select, picker);
    return box;
  }
  function renderPicker(picker) {
    const tree = I.headingTree(book);
    const list = el("div", "reader-insp-picks");
    const rows = [];
    const walk = (nodes, depth) => { for (const n of nodes) { if (depth > 1) continue; const label = el("label", `reader-insp-pick d${depth}`); const cb = el("input"); cb.type = "checkbox"; cb.value = String(n.index); label.append(cb, document.createTextNode(` ${n.title}`)); rows.push(cb); list.append(label); walk(n.children, depth + 1); } };
    walk(tree, 0);
    const here = btn("reader-insp-link", "This chapter", "Tick the chapter you're in", () => {
      const at = host.item ? host.item.index || 0 : 0;
      const s = ListenModel.sectionAt(book.toc, at);
      for (const cb of rows) cb.checked = !!s && Number(cb.value) === s.index;
    });
    const ok = btn("reader-insp-ok", "Use these", "Save this scope and use it", async () => {
      const picked = rows.filter((cb) => cb.checked).map((cb) => Number(cb.value));
      await save((r) => I.addScope(r, book, picked).record);
      applyScope();
    });
    const cancel = btn("reader-insp-link", "Cancel", "", () => { picker.hidden = true; render(); });
    picker.replaceChildren(list, el("div", "reader-insp-row"));
    picker.lastChild.append(here, ok, cancel);
  }
  function applyScope() {
    const scope = I.scopeOf(rec);
    ranges = scope ? I.scopeRanges(book, scope.picked) : null;
    round = 0;
    render();
    loadKeywords();
    loadFigures();
  }

  function renderKeywords(body) {
    if (!keywords) { body.replaceChildren(el("p", "reader-insp-hint", "Finding the distinctive words…")); return; }
    const list = [...keywords.words.slice(0, 14), ...keywords.phrases.slice(0, 7), ...keywords.names.slice(0, 4)];
    if (!list.length) { body.replaceChildren(el("p", "reader-insp-hint", "No distinctive words found here.")); return; }
    const occBar = el("div", "reader-insp-occ");
    occBar.hidden = true;
    const chips = el("div", "reader-insp-chips");
    for (const k of list) {
      const chip = el("span", `reader-insp-chip k-${k.kind}${rec.starred.includes(k.term) ? " starred" : ""}`);
      const go = btn("reader-insp-chip-go", k.term, `${k.count}× · ${k.sections.map((s) => s.title).filter(Boolean).slice(0, 2).join(", ") || "throughout"}`, () => {
        const n = ReaderResearch.keyword(k.term);
        occBar.hidden = false;
        const label = el("span", "", `${k.term}: ${n} ${n === 1 ? "place" : "places"}`);
        occBar.replaceChildren(label, btn("reader-insp-link", "‹", "Previous", () => ReaderResearch.occPrev()), btn("reader-insp-link", "›", "Next", () => ReaderResearch.occNext()), btn("reader-insp-link", "Clear", "", () => { ReaderResearch.setOccurrences([]); occBar.hidden = true; }));
        ReaderResearch.occNext();
      });
      go.append(el("span", "reader-insp-count", String(k.count)));
      const star = btn("reader-insp-star", rec.starred.includes(k.term) ? "★" : "☆", "Keep this keyword (it joins the keywords you collected in each project with this source; un-starring leaves them there)", async () => {
        const on = !rec.starred.includes(k.term);
        await save((r) => I.star(r, k.term, on));
        renderSection("keywords");
        // A kept keyword is a collected one in the research projects that read this source. Un-starring
        // here never removes it from a project: that is done in the project's own tray.
        const projects = (await ProjectsStore.list().catch(() => [])).filter((p) => !p.archived && p.sources.some((s) => s.id === host.itemId));
        if (on) { for (const p of projects) if (!ProjectsModel.isCollected(p, k.term)) await ProjectsStore.mutate(p.id, (x) => ProjectsModel.collect(x, k.term, true)).catch(() => {}); return; }
        const kept = projects.filter((p) => ProjectsModel.isCollected(p, k.term)).length;
        if (kept && host.showToast) host.showToast(`Unstarred · still collected in ${kept === 1 ? "1 project" : `${kept} projects`} (remove it there, in Keywords I collected)`);
      });
      chip.append(go, star, plus("Add to canvas", { kind: "keyword", label: k.term }));
      chips.append(chip);
    }
    body.replaceChildren(chips, occBar);
  }
  function renderTitles(body) {
    const tree = I.scopedTree(book, ranges);
    if (!tree.length) { body.replaceChildren(el("p", "reader-insp-hint", "No headings in this text.")); return; }
    const make = (nodes) => {
      const ul = el("ul", "reader-insp-tree");
      for (const n of nodes) {
        const li = el("li");
        const row = el("div", "reader-insp-row");
        row.append(btn("reader-insp-jump", n.title, "Go there", () => host.show(n.index, 0)), plus("Add to canvas", { kind: "title", label: n.title, ref: { itemId: host.itemId, index: n.index, start: 0, end: n.title.length, text: n.title } }));
        if (n.children.length) {
          const d = el("details");
          d.open = n.level <= 1;
          const sum = el("summary");
          sum.append(row);
          d.append(sum, make(n.children));
          li.append(d);
        } else li.append(row);
        ul.append(li);
      }
      return ul;
    };
    body.replaceChildren(make(tree));
  }
  function renderVisuals(body) {
    if (!figures.length) { body.replaceChildren(el("p", "reader-insp-hint", host.item && host.item.kind === "pdf" ? "Looking for pages with pictures…" : "No pictures in this text.")); return; }
    const grid = el("div", "reader-insp-figs");
    const lazy = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        lazy.unobserve(e.target);
        const f = figures[Number(e.target.dataset.k)];
        if (f && f.pdf) pageThumb(f.pdf, f.page).then((u) => { e.target.src = u; }).catch(() => {});
      }
    });
    figures.forEach((f, k) => {
      const card = el("figure", "reader-insp-fig");
      const img = el("img");
      img.alt = f.caption;
      img.dataset.k = String(k);
      img.loading = "lazy";
      if (f.url) img.src = f.url; else lazy.observe(img);
      const open = btn("reader-insp-fig-go", "", f.caption, () => host.show(f.index, 0));
      open.append(img);
      const cap = el("figcaption", "", f.caption);
      card.append(open, cap, plus("Add to canvas", async () => ({ kind: "figure", label: f.caption, src: f.src || `page:${f.page}`, thumb: await thumbOf(f), ref: { itemId: host.itemId, index: f.index, start: 0, end: 0, text: f.caption } })));
      grid.append(card);
    });
    body.replaceChildren(grid);
  }
  let description = null;
  async function renderBlurb(body) {
    if (description === null) {
      description = "";
      if (host.item && host.item.source === "file" && host.item.kind === "epub") description = await epubDescription().catch(() => "");
    }
    const kind = host.item && host.item.source !== "file" ? "article" : host.item && host.item.kind;
    const list = I.blurbs(book, { description, kind });
    if (!list.length) { body.replaceChildren(el("p", "reader-insp-hint", "No blurb in this copy.")); return; }
    body.replaceChildren(...list.map((b) => {
      const box = el("div", "reader-insp-blurb");
      box.append(el("p", "reader-insp-label", b.label));
      const text = el("p", "reader-insp-quote");
      const short = b.text.length > 280;
      text.textContent = short ? `${b.text.slice(0, 278).replace(/\s+\S*$/, "")}…` : b.text;
      box.append(text);
      const row = el("div", "reader-insp-row");
      if (short) row.append(btn("reader-insp-link", "More", "", (e) => { text.textContent = b.text; e.target.remove(); }));
      if (b.index >= 0) row.append(btn("reader-insp-link", "Go there", "", () => host.show(b.index, 0)));
      row.append(plus("Add to canvas", { kind: "passage", label: b.text, ref: { itemId: host.itemId, index: Math.max(0, b.index), start: 0, end: 0, text: b.text } }));
      box.append(row);
      return box;
    }));
  }
  // The EPUB's own description (its OPF), from the stored file.
  async function epubDescription() {
    const blob = await BookStore.original(host.itemId);
    if (!blob) return "";
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const inflate = async (data) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    const entries = BookModel.zipEntries(bytes);
    const read = async (path) => { const e = BookModel.findEntry(entries, path); return e ? new TextDecoder().decode(await BookModel.zipRead(bytes, e, inflate)) : ""; };
    const opfPath = BookModel.parseContainer(await read("META-INF/container.xml"));
    return I.opfDescription(await read(opfPath));
  }
  function renderSnippets(body) {
    const stems = keywords ? [...keywords.words, ...keywords.phrases].slice(0, 30).flatMap((k) => k.stem.split(" ")) : [];
    const list = I.snippets(book, { ranges, keywords: stems, count: 6, round });
    const head = el("div", "reader-insp-row");
    head.append(btn("reader-insp-link", "Shuffle", "Other lines", () => { round++; renderSection("snippets"); }));
    if (!list.length) { body.replaceChildren(el("p", "reader-insp-hint", keywords ? "No lines to show here." : "Waiting for the keywords…")); return; }
    body.replaceChildren(head, ...list.map((s) => {
      const card = el("div", "reader-insp-snip");
      const q = btn("reader-insp-quote-go", `“${s.text}”`, "Go there", () => host.show(s.index, s.start));
      card.append(q);
      const row = el("div", "reader-insp-row");
      row.append(el("span", "reader-insp-label", s.chapter || ""), plus("Add to canvas", { kind: "passage", label: s.text, ref: { itemId: host.itemId, index: s.index, start: s.start, endIndex: s.index, end: s.end, text: s.text } }));
      card.append(row);
      return card;
    }));
  }
  function renderChecklist(body) {
    const steps = I.checklist(book, ranges);
    const t = el("div", "reader-insp-row reader-insp-timer");
    const clock = el("span", "reader-insp-clock", I.formatTime(rec.seconds));
    const run = btn("reader-insp-link", timer ? "Pause" : "Start timer", "", () => {
      if (timer) { clearInterval(timer.id); save((r) => I.addSeconds(r, (Date.now() - timer.at) / 1000)); timer = null; renderSection("checklist"); return; }
      timer = { at: Date.now(), id: setInterval(() => { clock.textContent = I.formatTime(rec.seconds + (Date.now() - timer.at) / 1000); }, 1000) };
      run.textContent = "Pause";
    });
    t.append(clock, run);
    body.replaceChildren(t, ...steps.map((s) => {
      const box = el("div", `reader-insp-step${rec.done[s.id] ? " done" : ""}`);
      const label = el("label", "reader-insp-step-title");
      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = !!rec.done[s.id];
      cb.addEventListener("change", async () => { await save((r) => I.tick(r, s.id, cb.checked)); box.classList.toggle("done", cb.checked); });
      label.append(cb, document.createTextNode(` ${s.title}`));
      box.append(label, el("p", "reader-insp-hint", s.hint));
      if (s.missing) box.append(el("p", "reader-insp-hint", s.missing));
      if (s.id === "contents") {
        const st = KeywordsModel.structure(book.toc, book.paragraphs).filter((x) => !ranges || I.inRanges(ranges, x.index));
        const ul = el("ul", "reader-insp-struct");
        for (const x of st) { const li = el("li", `lv${Math.min(3, x.level)}`); const b = btn("reader-insp-jump", x.title, "Go there", () => host.show(x.index, 0)); const bar = el("span", "reader-insp-bar"); bar.style.width = `${Math.max(2, Math.round(x.share * 100))}%`; li.append(b, el("span", "reader-insp-count", `${x.words.toLocaleString()} words`), bar); ul.append(li); }
        box.append(ul);
      } else if (s.jumps.length) {
        const jumps = el("div", "reader-insp-jumps");
        let at = -1;
        if (s.id === "pivotal") {
          const step = (d) => { at = Math.max(0, Math.min(s.jumps.length - 1, at + d)); host.show(s.jumps[at].index, 0); pos.textContent = `${at + 1} of ${s.jumps.length}: ${s.jumps[at].label}`; };
          const pos = el("span", "reader-insp-label", `${s.jumps.length} places`);
          const row = el("div", "reader-insp-row");
          row.append(btn("reader-insp-link", "‹", "Previous", () => step(-1)), btn("reader-insp-link", "Step through ›", "Next opening or closing paragraph", () => step(1)), pos);
          jumps.append(row);
        }
        for (const j of s.jumps.slice(0, 40)) jumps.append(btn("reader-insp-jump", j.label, "Go there", () => host.show(j.index, 0)));
        box.append(jumps);
      }
      return box;
    }));
  }
  function renderVerdict(body) {
    body.replaceChildren(...I.VERDICT.map((v) => {
      const label = el("label", "reader-insp-verdict");
      label.append(el("span", "", v.label));
      const area = el("textarea");
      area.rows = v.id === "about" ? 2 : 3;
      area.placeholder = v.placeholder;
      area.value = rec.verdict[v.id] || "";
      area.dataset.verdict = v.id;
      let t = null;
      area.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => save((r) => I.setVerdict(r, { [v.id]: area.value })), 500); });
      area.addEventListener("keydown", (e) => e.stopPropagation());
      label.append(area);
      return label;
    }));
  }
  function openCanvas() {
    const url = `${chrome.runtime.getURL("syntopicon.html")}?book=${encodeURIComponent(host.itemId)}${rec && rec.scope ? `&scope=${encodeURIComponent(rec.scope)}` : ""}`;
    window.open(url, "_blank");
  }
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "inspectionChanged" && msg.itemId === host.itemId && !panel.hidden) ProjectsStore.inspection(host.itemId).then((r) => { if (r) { rec = r; } });
  });
  if (host.sidePanel) host.sidePanel("#reader-insp", () => set(false)); // one side panel at a time (reader.js)
  window.ReaderInspect = { open: () => set(true), close: () => set(false), state: () => rec, figures: () => figures, keywords: () => keywords };
})();
