// Reader: the Words panel (⋯ › Words, or W). Every word you look up with the dictionary (double-click
// a word) is kept with its sentence, the book and the place, and a short meaning (reader-words-model.js
// has the stored shape, storage.local "reader_words_v1"). The panel lists this book's words in reading
// order, or every book's, newest first. Click one to go to its place (another book opens in a new tab);
// ✕ removes it, with Undo. A side panel like Bookmarks (one at a time, makes room on wide windows).
// Loaded after reader.js; uses ReaderHost and ReaderHooks.
(() => {
  const host = window.ReaderHost, hooks = window.ReaderHooks, M = ReaderWordsModel;
  if (!host || !host.itemId || new URLSearchParams(location.search).has("pane")) return;
  const $ = (s) => document.querySelector(s);
  const CLOSE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const ICON_WORDS = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4.5h11a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3z"/><path d="M5 16.5a3 3 0 0 1 3-3h11"/><path d="M9 8.5h6"/></svg>';
  let words = [];
  let scope = "book";   // "book" or "all"
  let lastRemoved = null, undoTimer = null;

  // ── Keeping a word you looked up ──
  async function write(change) {
    const run = async () => {
      const d = await chrome.storage.local.get(M.KEY).catch(() => ({}));
      const next = change(M.clean(d[M.KEY]));
      await chrome.storage.local.set({ [M.KEY]: next });
      words = next;
      render();
    };
    try { await (navigator.locks ? navigator.locks.request("reader-words", run) : run()); }
    catch { host.showToast("Couldn't save the word — storage is full"); }
  }
  host.onLookUp((found) => {
    const spot = host.popSpot && host.popSpot();
    const item = host.item;
    if (!spot || !item) return;
    const here = ListenModel.sectionAt(item.toc || [], spot.index);
    const entry = M.make(found, { itemId: host.itemId, title: item.title || "", section: here ? here.title : "", index: spot.index, charIndex: spot.start, paragraph: host.paragraphs[spot.index] }, Date.now(), ListenModel.sentenceBounds);
    if (entry) write((list) => M.add(list, entry));
  });

  // ── The panel ──
  const panel = document.createElement("aside");
  panel.id = "reader-words-panel";
  panel.className = "reader-hl-panel reader-words-panel";
  panel.setAttribute("aria-label", "Words");
  panel.hidden = true;
  panel.innerHTML = `<div class="reader-hl-head"><h2>Words</h2>
      <div class="reader-view reader-words-scope" role="group" aria-label="Show"><button type="button" data-scope="book" aria-pressed="true">This book</button><button type="button" data-scope="all" aria-pressed="false">All books</button></div>
      <button type="button" id="reader-words-close" class="reader-icon" title="Close" aria-label="Close words">${CLOSE.replace(/14/g, "16")}</button></div>
    <p id="reader-words-empty" class="reader-hl-empty"></p>
    <ol id="reader-words-list" class="reader-words-list"></ol>`;
  const bm = $("#reader-bm-panel");
  if (bm) bm.after(panel); else document.body.append(panel);
  const list = panel.querySelector("#reader-words-list"), empty = panel.querySelector("#reader-words-empty");

  // The ⋯ menu row, after the pacer (or Peripheral reading).
  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.id = "reader-words-toggle";
  toggleBtn.className = "reader-icon reader-more-item";
  toggleBtn.title = "Words you looked up";
  toggleBtn.setAttribute("aria-label", "Words (W)");
  toggleBtn.setAttribute("aria-expanded", "false");
  toggleBtn.setAttribute("aria-controls", "reader-words-panel");
  toggleBtn.innerHTML = ICON_WORDS;
  const anchor = $("#reader-pacer-toggle") || $("#reader-focus-line") || $("#reader-peripheral");
  if (anchor) anchor.after(toggleBtn);

  let focusBack = null;
  function set(open) {
    if (open && panel.hidden) focusBack = document.activeElement;
    panel.hidden = !open; // one side panel at a time: reader.js closes the others
    toggleBtn.setAttribute("aria-expanded", String(open));
    if (open) render();
  }
  const toggle = () => set(panel.hidden);
  toggleBtn.addEventListener("click", toggle);
  panel.querySelector("#reader-words-close").addEventListener("click", () => { set(false); $("#reader-more-toggle").focus(); });
  for (const b of panel.querySelectorAll("[data-scope]")) b.addEventListener("click", () => { scope = b.dataset.scope; render(); });

  function render() {
    for (const b of panel.querySelectorAll("[data-scope]")) b.setAttribute("aria-pressed", String(b.dataset.scope === scope));
    if (panel.hidden) return;
    const shown = M.view(words, scope === "book" ? host.itemId : null);
    empty.hidden = shown.length > 0;
    empty.textContent = scope === "book" && words.length ? "No words from this book yet. Double-click a word to look it up." : "No words yet. Double-click a word to look it up; it's kept here.";
    list.replaceChildren(...shown.map((w) => {
      const li = document.createElement("li");
      li.className = "reader-hl-item reader-words-item";
      li.dataset.id = w.id;
      const go = document.createElement("button");
      go.type = "button";
      go.className = "reader-hl-go";
      go.title = w.itemId === host.itemId ? "Go to this place" : `Open ${w.title || "the book"} at this place`;
      const head = document.createElement("span");
      head.className = "reader-words-head";
      const word = document.createElement("span");
      word.className = "reader-words-word";
      word.textContent = w.word;
      head.append(word);
      if (w.part) { const part = document.createElement("span"); part.className = "reader-words-part"; part.textContent = w.part; head.append(part); }
      go.append(head);
      if (w.meaning) { const m = document.createElement("span"); m.className = "reader-words-meaning"; m.textContent = w.meaning; go.append(m); }
      if (w.sentence) {
        const q = document.createElement("span");
        q.className = "reader-words-sentence";
        // The word stands out in its sentence.
        const at = w.sentence.toLowerCase().search(new RegExp(`\\b${w.word.slice(0, Math.max(3, w.word.length - 2)).replace(/[^\p{L}'-]/gu, "")}`, "u"));
        if (at >= 0) { const end = at + (/^[\p{L}'’-]+/u.exec(w.sentence.slice(at)) || [""])[0].length; const s = document.createElement("strong"); s.textContent = w.sentence.slice(at, end); q.append(w.sentence.slice(0, at), s, w.sentence.slice(end)); }
        else q.textContent = w.sentence;
        go.append(q);
      }
      const where = document.createElement("span");
      where.className = "reader-hl-where";
      where.textContent = [scope === "all" ? w.title : "", w.section, M.formatDate(w.at)].filter(Boolean).join(" · ");
      go.append(where);
      go.addEventListener("click", () => goTo(w));
      const del = document.createElement("button");
      del.type = "button";
      del.className = "reader-hl-del";
      del.title = "Remove word";
      del.setAttribute("aria-label", `Remove ${w.word}`);
      del.innerHTML = CLOSE;
      del.addEventListener("click", () => remove(w.id));
      li.append(go, del);
      return li;
    }));
  }
  function goTo(w) {
    if (w.itemId === host.itemId) { hooks.jump(w.index, w.charIndex); if (innerWidth < 900) set(false); return; }
    window.open(`reader.html?item=${encodeURIComponent(w.itemId)}&p=${w.index}&c=${w.charIndex}`, "_blank");
  }
  function remove(id) {
    const w = words.find((x) => x.id === id);
    if (!w) return;
    lastRemoved = w;
    write((all) => M.remove(all, id));
    showUndo();
  }
  function showUndo() {
    let bar = panel.querySelector(".reader-bm-undo");
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "reader-bm-undo";
      bar.setAttribute("role", "status");
      const text = document.createElement("span");
      text.textContent = "Word removed";
      const undo = document.createElement("button");
      undo.type = "button";
      undo.textContent = "Undo";
      undo.addEventListener("click", () => { const w = lastRemoved; lastRemoved = null; bar.hidden = true; if (w) write((all) => M.restore(all, w)); });
      bar.append(text, undo);
      panel.append(bar);
    }
    bar.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { bar.hidden = true; lastRemoved = null; }, 6000);
  }

  // W opens or closes it (Esc closes it with the other panels, in reader.js). Typing and composing are left alone.
  addEventListener("keydown", (event) => {
    const t = event.target;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable || event.isComposing || event.keyCode === 229) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "w" || event.key === "W") { event.preventDefault(); toggle(); }
  }, true);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[M.KEY]) return;
    words = M.clean(changes[M.KEY].newValue);
    render();
  });
  chrome.storage.local.get(M.KEY).then((d) => { words = M.clean(d[M.KEY]); render(); }).catch(() => {});
  host.sidePanel("#reader-words-panel", () => set(false));
  window.ReaderWords = { set, toggle, words: () => words.slice(), scope: () => scope };
})();
