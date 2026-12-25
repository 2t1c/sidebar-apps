// Reader: the Bookmarks panel (⇧B, or the bookmark button with its count), beside Highlights and
// built the same way: this item's bookmarks in reading order, each with its chapter, time and date
// (and its name and note, given in the sidebar's All bookmarks). Click one to go there (its sentence
// flashes, nothing plays); ✕ removes it, with Undo. "Bookmark here" is the B key.
// Uses window.ReaderHooks (reader.js) and reads the queue item itself, so it follows every change
// (B here, the sidebar, iPad sync). Loaded after reader.js.
// `var`, so reader.js finds it as window.ReaderBookmarks.
var ReaderBookmarks = (() => {
  const $ = (sel) => document.querySelector(sel);
  const hooks = window.ReaderHooks;
  const panel = $("#reader-bm-panel");
  const toggleBtn = $("#reader-bm-toggle");
  const CLOSE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => {});
  let marks = [];
  let undoTimer = null;

  // The item as reader.js has it (with contents from its copy's headings); bookmarks from the queue.
  function current() { return hooks && hooks.item ? hooks.item() : null; }
  async function load() {
    const data = await chrome.storage.local.get(ListenModel.QUEUE_KEY).catch(() => ({}));
    const fresh = (data[ListenModel.QUEUE_KEY] || []).find((q) => q.id === hooks.itemId);
    setMarks(fresh ? fresh.bookmarks : []);
  }
  function setMarks(list) {
    marks = Array.isArray(list) ? list.filter((m) => m && typeof m.id === "string") : [];
    render();
  }

  function set(open) {
    if (!panel) return;
    panel.hidden = !open; // one side panel at a time: reader.js closes the others
    toggleBtn.setAttribute("aria-expanded", String(open));
    if (open) render();
  }
  const toggle = () => set(panel.hidden);

  function render() {
    $("#reader-bm-count").textContent = marks.length ? String(marks.length) : "";
    $("#reader-bm-empty").hidden = marks.length > 0;
    if (panel.hidden) return;
    const item = current() || { toc: [], bookmarks: marks };
    const rate = 1;
    const views = marks.map((m) => BookmarksModel.view({ ...item, bookmarks: marks }, m, rate)).sort((a, b) => a.index - b.index || a.charIndex - b.charIndex);
    $("#reader-bm-list").replaceChildren(...views.map((m) => {
      const li = document.createElement("li");
      li.className = "reader-hl-item reader-bm-item";
      li.dataset.id = m.id;
      const go = document.createElement("button");
      go.type = "button";
      go.className = "reader-hl-go";
      go.title = "Go to this bookmark";
      const where = document.createElement("span");
      where.className = "reader-hl-where";
      where.textContent = [m.section, ListenModel.formatTime(m.time), BookmarksModel.formatDate(m.createdAt)].filter(Boolean).join(" · ");
      go.append(where);
      if (m.label) { const label = document.createElement("span"); label.className = "reader-bm-label"; label.textContent = m.label; go.append(label); }
      const quote = document.createElement("span");
      quote.className = "reader-hl-quote";
      quote.textContent = m.snippet || "(no text)";
      go.append(quote);
      if (m.note) { const note = document.createElement("span"); note.className = "reader-hl-note"; note.textContent = m.note; go.append(note); }
      go.addEventListener("click", () => { hooks.jump(m.index, m.charIndex); if (innerWidth < 900) set(false); });
      const del = document.createElement("button");
      del.type = "button";
      del.className = "reader-hl-del";
      del.title = "Remove bookmark";
      del.setAttribute("aria-label", "Remove bookmark");
      del.innerHTML = CLOSE;
      del.addEventListener("click", () => remove(m.id));
      li.append(go, del);
      return li;
    }));
  }

  // Removed at once; the panel's Undo (a few seconds) puts the same bookmark back.
  let lastRemoved = null;
  function remove(id) {
    const mark = marks.find((m) => m.id === id);
    if (!mark) return;
    lastRemoved = mark;
    send({ type: "listenQueue", op: "unbookmark", id: hooks.itemId, mark: id });
    setMarks(marks.filter((m) => m.id !== id));
    showUndo();
  }
  function showUndo() {
    let bar = $("#reader-bm-undo");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "reader-bm-undo";
      bar.className = "reader-bm-undo";
      bar.setAttribute("role", "status");
      const text = document.createElement("span");
      text.textContent = "Bookmark removed";
      const undo = document.createElement("button");
      undo.type = "button";
      undo.textContent = "Undo";
      undo.addEventListener("click", () => {
        if (lastRemoved) send({ type: "listenQueue", op: "restoreBookmark", id: hooks.itemId, bookmark: lastRemoved });
        lastRemoved = null;
        bar.hidden = true;
      });
      bar.append(text, undo);
      panel.append(bar);
    }
    bar.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { bar.hidden = true; lastRemoved = null; }, 6000);
  }

  if (panel && hooks) {
    toggleBtn.addEventListener("click", toggle);
    $("#reader-bm-close").addEventListener("click", () => set(false));
    $("#reader-bm-add").addEventListener("click", () => hooks.bookmarkHere());
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[ListenModel.QUEUE_KEY]) return;
      const fresh = (changes[ListenModel.QUEUE_KEY].newValue || []).find((q) => q.id === hooks.itemId);
      const next = fresh ? fresh.bookmarks || [] : [];
      if (JSON.stringify(next) !== JSON.stringify(marks)) setMarks(next);
    });
    load();
  }

  if (window.ReaderHost && ReaderHost.sidePanel) ReaderHost.sidePanel("#reader-bm-panel", () => set(false));
  return { set, toggle, render, marks: () => marks.slice() };
})();
