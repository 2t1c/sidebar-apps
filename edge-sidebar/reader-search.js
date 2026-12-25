// Reader: Search in the open book, article or PDF (⌘F / Ctrl+F or /, or the magnifier in the top bar).
// A side panel like Highlights and Bookmarks: type a word or phrase and every match shows as you type,
// in reading order, under its chapter, as a short line with the match in bold (BookSearchModel: case,
// accents and đ folded, the phrase literal). Enter or ↓ goes to the next match, ⇧Enter or ↑ to the
// previous; a click goes to that one. Going there lays out its chapter if needed, turns to its page (or
// scrolls it into view; in PDF pages, goes to its page) and marks it: the current match filled, the
// others underlined, never saved, gone when the search closes. The Reader's Back chip returns to where
// you were when you first jumped. When the panel would cover the match, it folds to its search row.
// Esc or ✕ closes it and leaves you where you are. Nothing is stored. Not in Research panes (they have
// their own search). Uses window.ReaderHost (reader.js) and window.ReaderHooks. Loaded after reader.js.
// `var`, so reader.js and reader-bookmarks.js can find it as window.ReaderSearch.
var ReaderSearch = (() => {
  const $ = (sel) => document.querySelector(sel);
  const M = window.BookSearchModel;
  const host = window.ReaderHost;
  const panel = $("#reader-search-panel");
  const toggleBtn = $("#reader-search-toggle");
  const input = $("#reader-search-input");
  const inPane = new URLSearchParams(location.search).has("pane");
  const off = { set() {}, toggle() {}, isOpen: () => false };
  if (!panel || !toggleBtn || !input || !host || !M) return off;
  if (inPane) { toggleBtn.hidden = true; return off; }

  const list = $("#reader-search-list");
  const summaryEl = $("#reader-search-summary");
  const emptyEl = $("#reader-search-empty");
  const allBtn = $("#reader-search-all");
  const MARKS = 3000;             // matches drawn in the text at most (the ones laid out show)
  let prep = null;                // the book's folded text, made on the first search
  let found = { query: "", total: 0, results: [] };
  let groups = [];
  let cur = -1;                   // the match you're on (an index into found.results)
  let origin = null;              // where you were before the first jump (for Back)
  let timer = null;
  let checkCover = false;         // after a jump: fold the panel if it covers the match

  const isOpen = () => !panel.hidden;
  const item = () => host.item;
  const web = () => { const it = item(); return !!it && it.source !== "file"; };
  const scanned = () => { const b = host.book; return !!(b && b.scanned) && !(host.paragraphs || []).length; };
  const book = () => (web() ? "article" : "book");

  function set(open) {
    if (open === isOpen()) { if (open) { input.focus(); input.select(); } return; }
    panel.hidden = !open; // one side panel at a time: reader.js closes the others
    toggleBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      input.placeholder = `Find in this ${book()}`;
      input.setAttribute("aria-label", input.placeholder);
      run();
      input.focus();
      input.select();
      return;
    }
    const inside = panel.contains(document.activeElement);
    clearTimeout(timer);
    cur = -1; origin = null; checkCover = false;
    panel.classList.remove("compact");
    clearMarks();
    if (inside) toggleBtn.focus({ preventScroll: true });
  }
  const toggle = () => set(!isOpen());

  // ── Finding ──
  function run() {
    clearTimeout(timer);
    if (scanned()) { found = { query: "", total: 0, results: [] }; groups = []; cur = -1; render(); return; }
    const paragraphs = host.paragraphs || [];
    // The paragraphs were replaced (OCR finishing, a book sync): fold the new text, drop marks on old offsets.
    if (paragraphs.length && !M.fresh(prep, paragraphs)) { if (prep) clearMarks(); prep = M.prepare(paragraphs); }
    found = prep ? M.find(prep, input.value) : { query: "", total: 0, results: [] };
    const toc = (item() && item().toc) || [];
    groups = M.group(found.results.slice(0, M.SHOW), toc);
    cur = -1;
    render();
    redraw();
  }
  const sectionCount = () => { const toc = (item() && item().toc) || []; return toc.length ? M.chapters(M.group(found.results, toc)) : 0; };

  function render() {
    const noun = web() ? "section" : "chapter";
    let empty = "";
    if (scanned()) empty = "This PDF has no text yet. Recognise its text (OCR) to search it.";
    else if (!found.query) empty = `Type a word or phrase to find it in this ${book()}.`;
    else if (!found.total) empty = `No matches for “${input.value.trim()}”.`;
    emptyEl.textContent = empty;
    emptyEl.hidden = !empty;
    summaryEl.textContent = M.summary(found.total, sectionCount(), noun, cur);
    summaryEl.hidden = !found.total;
    for (const b of [$("#reader-search-prev"), $("#reader-search-next")]) b.disabled = !found.results.length;
    allBtn.hidden = !panel.classList.contains("compact") || !found.total;
    const pdfPage = (r) => (host.pdfPage ? host.pdfPage(r.index, r.start) : null);
    const paragraphs = host.paragraphs || [];
    let k = 0; // groups hold the first results, in order
    const rows = groups.map((g) => {
      const li = document.createElement("li");
      li.className = "reader-search-group";
      if (g.section) { const h = document.createElement("p"); h.className = "reader-search-chapter"; h.textContent = g.section.title || ""; li.append(h); }
      const ol = document.createElement("ol");
      for (const r of g.items) {
        const row = document.createElement("li");
        row.className = "reader-hl-item reader-search-item";
        row.dataset.k = String(k);
        const go = document.createElement("button");
        go.type = "button";
        go.className = "reader-hl-go";
        const page = pdfPage(r);
        if (page !== null && page !== undefined) { const where = document.createElement("span"); where.className = "reader-hl-where"; where.textContent = `Page ${page + 1}`; go.append(where); }
        const s = M.snippet(paragraphs[r.index], r.start, r.end);
        const quote = document.createElement("span");
        quote.className = "reader-hl-quote";
        const strong = document.createElement("strong");
        strong.textContent = s.match;
        quote.append(s.before, strong, s.after);
        go.append(quote);
        const at = k++;
        go.addEventListener("click", () => jump(at));
        row.append(go);
        ol.append(row);
      }
      li.append(ol);
      return li;
    });
    if (found.total > M.SHOW) {
      const more = document.createElement("li");
      more.className = "reader-hl-empty reader-search-more";
      more.textContent = `Showing the first ${M.SHOW} of ${found.total}. Type more to narrow it down.`;
      rows.push(more);
    }
    list.replaceChildren(...rows);
    markCurrent();
  }
  function markCurrent() {
    for (const row of list.querySelectorAll(".reader-search-item")) {
      const on = Number(row.dataset.k) === cur;
      row.classList.toggle("current", on);
      if (on) row.querySelector("button").setAttribute("aria-current", "true"); else row.querySelector("button").removeAttribute("aria-current");
    }
    const row = list.querySelector(".reader-search-item.current");
    if (row && !panel.classList.contains("compact")) row.scrollIntoView({ block: "nearest" });
    summaryEl.textContent = M.summary(found.total, sectionCount(), web() ? "section" : "chapter", cur);
  }

  // ── Going to a match ──
  function jump(k) {
    const r = found.results[k];
    if (!r) return;
    if (!origin && host.place) origin = host.place();
    cur = k;
    checkCover = true;
    // Under 1100px the contents is an overlay over the text: let the passage show.
    const toc = $("#reader-toc-toggle");
    if (innerWidth < 1100 && toc && toc.getAttribute("aria-expanded") === "true") toc.click();
    host.showMatch(r.index, r.start, origin);
    redraw();
    markCurrent();
  }
  function step(dir) {
    if (!found.results.length) return;
    const at = cur < 0 && host.place ? host.place() : null;
    const from = at ? M.firstFrom(found.results, at.index, at.charIndex) : 0;
    jump(M.step(found.results.length, cur, dir, from));
  }

  // ── Marks in the text: the current match filled, the others underlined ──
  function clearMarks() { if (host.highlights) { CSS.highlights.delete("reader-search"); CSS.highlights.delete("reader-search-current"); } }
  function redraw() {
    if (!host.highlights) return;
    if (!isOpen() || !found.results.length) { clearMarks(); return; }
    const all = new Highlight();
    const n = Math.min(found.results.length, MARKS);
    for (let k = 0; k < n; k++) { if (k === cur) continue; const r = found.results[k]; for (const range of host.rangesOf(r.index, r.start, r.index, r.end)) all.add(range); }
    CSS.highlights.set("reader-search", host.withPriority(all, 4));
    const r = found.results[cur];
    const ranges = r ? host.rangesOf(r.index, r.start, r.index, r.end) : [];
    if (ranges.length) CSS.highlights.set("reader-search-current", host.withPriority(new Highlight(...ranges), 5));
    else CSS.highlights.delete("reader-search-current");
    if (checkCover && ranges.length) {
      checkCover = false;
      // The panel covers the match: fold it to its search row, so the passage shows.
      const box = [...ranges[0].getClientRects()].find((x) => x.height);
      const p = panel.getBoundingClientRect();
      if (box && box.right > p.left && box.left < p.right && box.bottom > p.top && box.top < p.bottom) { panel.classList.add("compact"); allBtn.hidden = false; }
    }
  }
  // Laid out again (a new chapter, a PDF page's text): the marks come back; with new paragraphs, the
  // search runs again on them first.
  host.onRender(() => { if (isOpen() && prep && !M.fresh(prep, host.paragraphs || [])) run(); else redraw(); });

  // ── Controls and keys ──
  toggleBtn.addEventListener("click", toggle);
  $("#reader-search-close").addEventListener("click", () => set(false));
  $("#reader-search-prev").addEventListener("click", () => step(-1));
  $("#reader-search-next").addEventListener("click", () => step(1));
  allBtn.addEventListener("click", () => { panel.classList.remove("compact"); allBtn.hidden = true; markCurrent(); input.focus(); });
  input.addEventListener("input", () => {
    panel.classList.remove("compact");
    clearTimeout(timer);
    timer = setTimeout(run, 150);
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return; // Vietnamese input: Enter ends the word
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); set(false); return; }
    if (event.key === "Enter" || event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (timer) { clearTimeout(timer); timer = null; if (found.query !== M.queryOf(input.value)) run(); }
      step(event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey) ? -1 : 1);
    }
  });
  // ⌘F / Ctrl+F anywhere, and / outside a field, open it (or bring you back to its field); Esc closes it.
  addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const t = event.target;
    const field = /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable;
    const find = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (event.key === "f" || event.key === "F");
    if (find || (event.key === "/" && !field && !event.metaKey && !event.ctrlKey && !event.altKey)) {
      event.preventDefault();
      event.stopPropagation();
      set(true);
      return;
    }
    if (event.key === "Escape" && isOpen() && t !== input && !field) set(false);
  }, true);
  // One side panel at a time (reader.js): another opening closes this one with its own close.
  if (host.sidePanel) host.sidePanel("#reader-search-panel", () => set(false));
  // Text ↔ PDF pages: the results say their page in PDF pages; the marks move to the other view.
  let pdfView = document.body.classList.contains("pdf-view");
  new MutationObserver(() => {
    const now = document.body.classList.contains("pdf-view");
    if (now === pdfView) return;
    pdfView = now;
    if (!isOpen()) return;
    render(); redraw();
    // The pages' map comes in a moment after the view switches: then the results can name their page.
    let tries = 0;
    const again = () => { if (!isOpen() || !pdfView || !found.results.length) return; if (host.pdfPage(found.results[0].index, found.results[0].start) !== null) { render(); redraw(); return; } if (++tries < 20) setTimeout(again, 250); };
    setTimeout(again, 250);
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });

  return { set, toggle, isOpen };
})();
