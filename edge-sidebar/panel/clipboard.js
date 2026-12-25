// Clipboard view: saved copies, quick notes, notebooks, search and filters.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

// ══ Clipboard & quick notes ═══════════════════════════════════════════════
// Everything you copy — text, links, copied screenshots, images — kept for 24
// hours with where it came from, plus notes you jot yourself (kept until you
// delete them). Stored in IndexedDB via clipdb.js, shared with the background
// worker and the offscreen clipboard watcher.
let clipFilter = "all";
// Cards are kept between renders when their item hasn't changed: a redraw (each new copy, each saved
// note) then doesn't reload every thumbnail, and only a new card fades in (sidepanel.css "Motion system").
const clipCardCache = new Map(); // item id → { sig, node }
let clipRenderSeq = 0;
let clipSearchTimer = null;
let clipNotebooks = [];
let clipNotebookId = "all";
let clipNotebookEditing = null;
let clipNotebookComposing = false;

function clipBookFor(it) {
  return clipNotebooks.find((book) => book.id === it.notebookId) || null;
}

// Notebooks the tools keep up to date by themselves; they stay out of "All" (open their chip, or
// search, to see them) so the everyday list isn't crowded.
const CLIP_AUTO_NOTEBOOKS = new Set(["Bookmarks", "Copywork"]);
const clipHiddenFromAll = (it) => CLIP_AUTO_NOTEBOOKS.has(clipBookFor(it)?.name || "");
// Opening one of their notes (from the Reader, a link, a jump) selects its notebook's chip, so the note
// is in the list you come back to instead of hidden under "All".
async function clipRevealNotebookOf(it) {
  if (!it || !it.notebookId || clipNotebookId !== "all" || clipSearch.value.trim()) return;
  if (!clipBookFor(it)) clipNotebooks = await ClipDB.allNotebooks().catch(() => clipNotebooks);
  if (clipHiddenFromAll(it)) { clipNotebookId = it.notebookId; renderClip(); }
}

function renderNotebookBar(items) {
  const countFor = (id) => items.filter((it) => (id === "all" && !clipHiddenFromAll(it)) ||
    (id === "unfiled" ? !clipBookFor(it) : it.notebookId === id)).length;
  clipNotebookList.replaceChildren();
  const addChip = (id, name) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "clip-notebook-chip" + (clipNotebookId === id ? " on" : "");
    button.setAttribute("aria-pressed", String(clipNotebookId === id));
    button.title = name;
    const label = document.createElement("span");
    label.className = "name";
    label.textContent = name;
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = String(countFor(id));
    button.append(label, count);
    button.addEventListener("click", () => {
      clipNotebookId = id;
      if (id !== "all") {
        clipFilter = "all";
        clipFilterSelect.value = "all";
      }
      clipNotebookActions.hidden = true;
      clipNotebookEditor.hidden = true;
      renderClip();
    });
    clipNotebookList.appendChild(button);
  };
  addChip("all", "All");
  // "Unfiled" only adds something once notebooks hold items.
  if (countFor("unfiled") !== countFor("all") || clipNotebookId === "unfiled") addChip("unfiled", "Unfiled");
  // Your notebooks first; the ones the tools keep (Bookmarks, Copywork) at the end.
  [...clipNotebooks].sort((a, b) => Number(CLIP_AUTO_NOTEBOOKS.has(a.name)) - Number(CLIP_AUTO_NOTEBOOKS.has(b.name))).forEach((book) => addChip(book.id, book.name));
  const selected = clipNotebooks.find((book) => book.id === clipNotebookId);
  clipNotebookManage.hidden = !selected;
  clipNotebookManage.setAttribute("aria-expanded", String(!clipNotebookActions.hidden && !!selected));
  clipFilters.hidden = clipNotebookId !== "all";
  const filterName = clipFilterSelect.selectedOptions[0]?.textContent || "";
  $("#clip-filter-label").textContent = clipFilter === "all" ? "" : filterName;
  clipFilters.classList.toggle("on", clipFilter !== "all");
  noteInput.placeholder = selected ? `Note for ${selected.name}…   ↵ to save` : "Jot a quick note…   ↵ to save";
}

function pageFavicon(pageUrl) {
  try { return chrome.runtime.getURL("/_favicon/?pageUrl=" + encodeURIComponent(pageUrl) + "&size=32"); }
  catch { return ""; }
}

function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return Math.round(s / 60) + "m ago";
  if (s < 86400) return Math.round(s / 3600) + "h ago";
  return Math.round(s / 86400) + "d ago";
}

function fmtBytes(n) {
  if (!n) return "";
  if (n < 1024) return n + " B";
  if (n < 1048576) return Math.round(n / 1024) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}

function clipGroupOf(it, now) {
  if (it.kind === "note") return "Notes";
  if (it.pinned) return "Pinned";
  return now - it.createdAt < 3600e3 ? "Last hour" : "Earlier today";
}

const CLIP_GROUP_ORDER = { "Notes": 0, "Pinned": 1, "Last hour": 2, "Earlier today": 3 };

async function renderClip() {
  const seq = ++clipRenderSeq;
  let items = [], notebooks = [];
  try { [items, notebooks] = await Promise.all([ClipDB.all(), ClipDB.allNotebooks()]); }
  catch { if (!clipView.hidden) toast("Clipboard unavailable — reload Sidebar Apps"); }
  if (seq !== clipRenderSeq) return;
  clipNotebooks = notebooks;
  if (clipNotebookId !== "all" && clipNotebookId !== "unfiled" &&
      !clipNotebooks.some((book) => book.id === clipNotebookId)) clipNotebookId = "unfiled";
  renderNotebookBar(items);
  const present = new Set(items.map((it) => it.id));
  for (const [id, entry] of clipCardCache) if (!present.has(id)) { dropClipCard(entry); clipCardCache.delete(id); }

  const q = clipSearch.value.trim().toLowerCase();
  const now = Date.now();
  const shown = items
    .filter((it) => {
      if (clipNotebookId !== "all") {
        if (clipNotebookId === "unfiled" ? !!clipBookFor(it) : it.notebookId !== clipNotebookId) return false;
      } else if (!q && clipHiddenFromAll(it)) return false;
      if (clipFilter !== "all" && it.kind !== clipFilter) return false;
      if (!q) return true;
      const hay = ((it.kind === "image" ? "" : it.text || "") + " " +
        (it.source ? (it.source.title || "") + " " + (it.source.url || "") : "") + " " +
        (clipBookFor(it)?.name || "")).toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => (CLIP_GROUP_ORDER[clipGroupOf(a, now)] - CLIP_GROUP_ORDER[clipGroupOf(b, now)]) ||
                    (b.createdAt - a.createdAt));

  const desired = [];
  const listed = clipList.querySelector(".clip-card") !== null; // the first fill of the list doesn't animate card by card
  const books = clipNotebooks.map((book) => `${book.id}:${book.name}`).join("|");
  let lastGroup = null;
  for (const it of shown) {
    const g = clipGroupOf(it, now);
    if (g !== lastGroup) {
      const h = [...clipList.children].find((el) => el.classList.contains("clip-group") && el.textContent === g) || document.createElement("li");
      h.className = "clip-group";
      h.textContent = g;
      desired.push(h);
      lastGroup = g;
    }
    const sig = [it.kind, it.text, it.createdAt, it.editedAt, it.pinned, it.notebookId, it.size, it.width, it.height,
      it.source?.url, it.source?.title, clipBookFor(it)?.name, ago(it.editedAt || it.createdAt), books, !!it.copywork, !!it.copyworkSwipe].join("\u0000");
    let entry = clipCardCache.get(it.id);
    if (!entry || entry.sig !== sig) {
      const fresh = !entry && listed;
      if (entry) dropClipCard(entry);
      entry = { sig, node: clipCard(it) };
      clipCardCache.set(it.id, entry);
      if (fresh) { entry.node.classList.add("entering"); entry.node.addEventListener("animationend", () => entry.node.classList.remove("entering"), { once: true }); }
    }
    entry.node.clipItem = it; // a kept card acts on the latest record (open, copy, delete and its Undo)
    desired.push(entry.node);
  }
  // Put the list in order, moving only what has to move (a moved or new card fades in).
  const keep = new Set(desired);
  for (const child of [...clipList.children]) if (!keep.has(child)) child.remove();
  let ref = clipList.firstElementChild;
  for (const node of desired) {
    if (node === ref) { ref = ref.nextElementSibling; continue; }
    clipList.insertBefore(node, ref);
  }
  clipEmpty.hidden = shown.length > 0;
  clipEmpty.classList.toggle("filtered", items.length > 0 || clipNotebookId !== "all");
  clipEmpty.querySelector(".e-filtered").textContent = clipNotebookId !== "all" && !q
    ? "Nothing here yet. Write a note above, or move a saved item into this notebook."
    : "Nothing matches.";
  if (!clipView.hidden) {
    // "All" counts what it lists (the tools' own notebooks are left out, as in the list).
    const listed = items.filter((it) => !clipHiddenFromAll(it));
    const notes = listed.filter((it) => it.kind === "note").length;
    const copies = listed.length - notes;
    const selected = clipNotebooks.find((book) => book.id === clipNotebookId);
    domainEl.textContent = clipNotebookId === "all"
      ? notes + (notes === 1 ? " note" : " notes") + " · " + copies + (copies === 1 ? " copy" : " copies")
      : (selected?.name || "Unfiled") + " · " + shown.length + (shown.length === 1 ? " item" : " items");
  }
}

function dropClipCard(entry) {
  entry.node.remove();
  for (const u of entry.node.clipUrls) URL.revokeObjectURL(u);
  entry.node.clipUrls = [];
}

function clipCard(it) {
  const li = document.createElement("li");
  li.clipUrls = []; // object URLs this card made, revoked when the card is dropped
  li.clipItem = it; // renderClip puts the latest record here; the handlers below read it
  const now = () => li.clipItem;
  li.className = "clip-card k-" + it.kind + (it.pinned ? " pinned" : "");
  li.tabIndex = 0;
  li.title = it.kind === "note" ? "Open note" : "Click to copy";

  if (it.kind === "image") {
    const box = document.createElement("div");
    box.className = "clip-thumb";
    const img = document.createElement("img");
    const u = URL.createObjectURL(it.blob);
    li.clipUrls.push(u);
    img.src = u;
    img.alt = "Copied image";
    box.appendChild(img);
    li.appendChild(box);
  } else if (it.kind === "link") {
    const box = document.createElement("div");
    box.className = "clip-link";
    let host = it.text, path = "";
    try {
      const u = new URL(it.text);
      host = u.hostname.replace(/^www\./, "");
      path = (u.pathname + u.search).replace(/^\/$/, "");
    } catch {}
    const h = document.createElement("span");
    h.className = "host";
    h.textContent = host;
    box.appendChild(h);
    if (path) {
      const p = document.createElement("span");
      p.className = "path";
      p.textContent = path;
      box.appendChild(p);
    }
    li.appendChild(box);
  } else if (it.kind === "note") {
    const summary = NoteMarkdown.summarize(it.text);
    const box = document.createElement("div");
    box.className = "clip-note-preview";
    const firstImage = /!\[[^\]\n]*\]\(note-image:([\w-]+)\)/.exec(it.text || "");
    if (firstImage) {
      const thumbnail = document.createElement("img");
      thumbnail.className = "clip-note-image";
      thumbnail.alt = "Image in note";
      box.appendChild(thumbnail);
      ClipDB.getNoteImage(firstImage[1]).then((saved) => {
        if (!saved?.blob || !thumbnail.isConnected) return;
        const url = URL.createObjectURL(saved.blob);
        li.clipUrls.push(url);
        thumbnail.src = url;
      }).catch(() => {});
    }
    const heading = document.createElement("div");
    heading.className = "clip-note-title";
    heading.textContent = summary.title;
    box.appendChild(heading);
    if (summary.excerpt) {
      const excerpt = document.createElement("div");
      excerpt.className = "clip-note-excerpt";
      excerpt.textContent = summary.excerpt;
      box.appendChild(excerpt);
    }
    if (summary.tasks) {
      const tasks = document.createElement("div");
      tasks.className = "clip-note-tasks";
      tasks.textContent = `${summary.done} of ${summary.tasks} tasks done`;
      box.appendChild(tasks);
    }
    li.appendChild(box);
  } else {
    const t = document.createElement("div");
    t.className = "clip-text";
    t.textContent = it.text;
    li.appendChild(t);
  }

  const meta = document.createElement("div");
  meta.className = "clip-meta";
  if (it.pinned) {
    const star = document.createElement("span");
    star.className = "star";
    star.innerHTML = iconSvg("starFilled", 12);
    meta.appendChild(star);
  }
  const src = document.createElement("span");
  src.className = "src";
  if (it.kind === "note") {
    src.textContent = it.editedAt ? "Note · edited" : "Note";
  } else if (it.source && it.source.url) {
    const fav = document.createElement("img");
    fav.src = pageFavicon(it.source.url);
    fav.alt = "";
    fav.onerror = () => fav.remove();
    meta.appendChild(fav);
    src.textContent = domainOf(it.source.url);
    src.title = it.source.title || it.source.url;
  } else if (it.kind === "image") {
    src.textContent = [it.width && it.height ? it.width + "×" + it.height : "", fmtBytes(it.size)]
      .filter(Boolean).join(" · ") || "Image";
  } else {
    src.textContent = "Copied";
  }
  meta.appendChild(src);
  const filedIn = clipBookFor(it);
  if (filedIn) {
    const book = document.createElement("span");
    book.className = "book";
    book.innerHTML = iconSvg("notebook", 12);
    book.append(filedIn.name);
    meta.appendChild(book);
  }
  const age = document.createElement("span");
  age.className = "age";
  age.textContent = ago(it.editedAt || it.createdAt);
  meta.appendChild(age);
  li.appendChild(meta);

  let notebookRow = null;
  {
    const row = document.createElement("div");
    row.className = "note-notebook-row";
    row.hidden = true;
    notebookRow = row;
    row.addEventListener("click", (event) => event.stopPropagation());
    const label = document.createElement("label");
    label.className = "note-notebook-label";
    label.textContent = "Move to notebook";
    const picker = document.createElement("select");
    picker.className = "note-notebook-picker";
    picker.setAttribute("aria-label", `Move ${it.kind === "note" ? "note" : "saved item"} to notebook`);
    const unfiled = document.createElement("option");
    unfiled.value = "";
    unfiled.textContent = "Unfiled";
    picker.appendChild(unfiled);
    clipNotebooks.forEach((book) => {
      const option = document.createElement("option");
      option.value = book.id;
      option.textContent = book.name;
      picker.appendChild(option);
    });
    picker.value = clipBookFor(it)?.id || "";
    picker.addEventListener("click", (e) => e.stopPropagation());
    picker.addEventListener("keydown", (e) => e.stopPropagation());
    picker.addEventListener("change", async (e) => {
      e.stopPropagation();
      const previous = clipBookFor(it)?.id || null;
      const next = picker.value || null;
      try {
        const moved = await ClipDB.moveItem(it.id, next);
        if (!moved) throw new Error("Notebook unavailable");
        ClipDB.notify();
        renderClip();
        const nextName = clipNotebooks.find((book) => book.id === next)?.name || "Unfiled";
        toast("Moved to " + nextName + (it.kind !== "note" && next ? " · saved beyond 24h" : ""), [{ label: "Undo", run: async () => {
          await ClipDB.moveItem(it.id, previous);
          ClipDB.notify();
          renderClip();
        } }], 6000);
      } catch { toast("Couldn't move item"); renderClip(); }
    });
    label.appendChild(picker);
    row.appendChild(label);
    li.appendChild(row);
  }

  const acts = document.createElement("div");
  acts.className = "clip-actions";
  const mk = (cls, label, glyph, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.title = label;
    b.setAttribute("aria-label", label);
    b.innerHTML = iconSvg(glyph, 14);
    b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
    acts.appendChild(b);
  };
  if (it.kind === "note") {
    mk("edit", "Open note", "edit", () => openNoteEditor(now()));
    mk("copy", "Copy note", "copy", () => copyClip(now()));
  }
  mk("move", "Move to notebook", "notebook", () => {
    notebookRow.hidden = !notebookRow.hidden;
    if (!notebookRow.hidden) notebookRow.querySelector("select").focus();
  });
  const target = it.kind === "link" ? it.text : (it.source && it.source.url) || null;
  if (target) {
    mk("open", it.kind === "link" ? "Peek link" : "Peek the page it came from", "peek", () => {
      closeClip();
      startPeek({ name: domainOf(target), url: target });
    });
  }
  if (it.kind !== "note") {
    mk("pin" + (it.pinned ? " on" : ""), it.pinned ? "Unpin" : "Pin — keep past 24 hours",
       it.pinned ? "starFilled" : "star", async () => {
         // Unpinning starts a fresh 24 hours rather than vanishing at once
         await ClipDB.update(it.id, it.pinned ? { pinned: false, createdAt: Date.now() } : { pinned: true });
         renderClip();
       });
  }
  mk("del", "Remove", "close", () => removeClip(now()));
  // The actions sit in the bottom row (in place of the time while you hover), never over the text.
  meta.appendChild(acts);

  li.addEventListener("click", () => { if (it.kind === "note") openNoteEditor(now()); else copyClip(now()); });
  li.addEventListener("keydown", (e) => {
    if (e.target !== li) return;
    if (e.key === "Enter") { e.preventDefault(); if (it.kind === "note") openNoteEditor(now()); else copyClip(now()); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); removeClip(now()); }
  });
  return li;
}

async function removeClip(it) {
  try { await ClipDB.remove(it.id); } catch {}
  renderClip();
  toast(it.kind === "note" ? "Note deleted" : "Removed", [{
    label: "Undo",
    run: async () => { try { await ClipDB.restore(it); } catch {} renderClip(); }
  }], 6000);
}

async function toPng(blob) {
  const bmp = await createImageBitmap(blob);
  const cv = new OffscreenCanvas(bmp.width, bmp.height);
  cv.getContext("2d").drawImage(bmp, 0, 0);
  if (bmp.close) bmp.close();
  return cv.convertToBlob({ type: "image/png" });
}

async function copyClip(it) {
  let internalCopySignature = null;
  try {
    if (it.kind === "image") {
      const png = it.blob.type === "image/png" ? it.blob : await toPng(it.blob);
      internalCopySignature = await ClipDB.markInternalCopy(png);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    } else if (it.kind === "note" && typeof noteClipboardData === "function") {
      // A note copies as formatted text plus plain text without Markdown symbols.
      const { html, plain } = noteClipboardData(it.text);
      internalCopySignature = await ClipDB.markInternalCopy(plain);
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([plain], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      })]);
    } else {
      internalCopySignature = await ClipDB.markInternalCopy(it.text);
      await navigator.clipboard.writeText(it.text);
    }
    toast(it.kind === "image" ? "Image copied — paste it anywhere" : "Copied — paste it anywhere");
  } catch {
    if (internalCopySignature) await ClipDB.clearInternalCopy(internalCopySignature).catch(() => {});
    toast("Couldn't copy — click inside the sidebar, then try again");
  }
}

// Screenshots and copies from other apps, read when you come back to the panel
// (a fallback in case the background watcher can't read the clipboard).
async function readSystemClipboard() {
  try {
    if (!navigator.clipboard || !navigator.clipboard.read || !document.hasFocus()) return false;
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const img = item.types.find((t) => t.startsWith("image/"));
      let r = null;
      if (img) r = await ClipDB.addImage(await item.getType(img), null, { bump: false });
      else if (item.types.includes("text/plain")) {
        r = await ClipDB.addText(await (await item.getType("text/plain")).text(), null, { bump: false });
      }
      if (r && r.changed) { ClipDB.notify(); return true; }
      return false;
    }
  } catch {}
  return false;
}

async function refreshClipStatus() {
  let d = {};
  try { d = await chrome.storage.local.get(["clip_watch", "clip_watch_status"]); } catch {}
  const on = d.clip_watch !== false;
  const st = d.clip_watch_status;
  clipWatch.checked = on;
  let cls = "ok", label = "Watching clipboard", msg = "Catching everything you copy, including screenshots.";
  if (!on) { cls = "off"; label = "Not watching"; msg = "System clipboard watching is off — press ⌘V here to add something."; }
  else if (st && st.ok === false) { cls = "warn"; label = "⌘V to add copies"; msg = "Can't read the system clipboard automatically — press ⌘V here to add screenshots."; }
  clipStatus.className = `clip-watch ${cls}`;
  clipStatus.title = msg;
  clipStatus.querySelector(".clip-watch-text").textContent = label;
}

async function openClip() {
  if (!clipView.hidden) {
    (noteEditor.hidden ? noteInput : !noteEditorRich.hidden ? noteEditorRich : noteEditorInput).focus();
    return;
  }
  // A previous editor may still be finishing its IndexedDB write after a
  // quick app switch. Let it settle before offering draft recovery.
  await noteEditorSaveTask;
  closeFocus();
  closeCalendar();
  closeListen();
  if (typeof closeWorkspaces === "function") closeWorkspaces();
  if (!manageView.hidden) {
    if (!commitManageEdits()) return;
    manageView.hidden = true;
    manageView.style.display = "none";
    framesEl.hidden = false;
    updateEmptyState();
  }
  setMenuOpen(false);
  hideLoadHelper();
  clipView.hidden = false;
  clipBtn.classList.add("on");
  clipBtn.classList.remove("has-new");
  renderTower();
  updateAccent();
  title.textContent = "Clipboard";
  domainEl.textContent = "";
  noteInput.focus();
  chrome.storage.local.set({ clip_seen_at: Date.now() }).catch(() => {});
  chrome.runtime.sendMessage({ type: "clipEnsure" }).catch(() => {});
  refreshClipStatus();
  try { await ClipDB.prune(); } catch {}
  await readSystemClipboard();
  await renderClip();
  await recoverNoteDraft();
  if (typeof noteReturnAfterApp === "function") await noteReturnAfterApp();
}

function closeClip() {
  if (!clipView || clipView.hidden) return;
  if (!noteEditor.hidden && !noteEditorRich.hidden) syncRichToSource();
  if (typeof noteLeftForApp === "function") noteLeftForApp(); // so coming back reopens the note
  if (!noteEditor.hidden) {
    saveNoteEditor();
    noteEditor.hidden = true;
    noteEditorGeneration++;
    noteImageRenderVersion++;
    for (const url of noteImageObjectUrls) URL.revokeObjectURL(url);
    noteImageObjectUrls.clear();
    closeNoteClipShelf();
    clipView.classList.remove("writing");
  }
  clipView.hidden = true;
  clipBtn.classList.remove("on");
  restoreTitle();
  renderTower();
  updateAccent();
}

clipBtn.addEventListener("click", () => { if (clipView.hidden) openClip(); else closeClip(); });

// Footer ⋯ menu: backups and Clear copies live here, out of the way.
const clipMore = $("#clip-more");
const clipMoreMenu = $("#clip-more-menu");
function setClipMore(open) {
  clipMoreMenu.hidden = !open;
  clipMore.setAttribute("aria-expanded", String(open));
  if (open) { if (typeof renderNotesBackupStatus === "function") renderNotesBackupStatus(); clipMoreMenu.querySelector("button")?.focus(); }
}
clipMore.addEventListener("click", (event) => { event.stopPropagation(); setClipMore(clipMoreMenu.hidden); });
clipMoreMenu.addEventListener("click", (event) => { if (event.target.closest("button")) setClipMore(false); });
document.addEventListener("click", (event) => { if (!clipMoreMenu.hidden && !clipMoreMenu.contains(event.target)) setClipMore(false); });
clipMoreMenu.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.stopPropagation(); setClipMore(false); clipMore.focus(); } });
