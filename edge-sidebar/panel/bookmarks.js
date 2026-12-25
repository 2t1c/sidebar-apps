// Listen view: All bookmarks, the one bookmarks list. Every bookmark of every book and article
// (BookmarksModel.groups), grouped by item (cover or site, title), newest first, with a search box. The
// item in the player comes first, marked "(playing)". Clicking one opens the Reader at that passage (nothing plays); its tools play from
// there, copy a link, rename it or give it a note, and remove it (with Undo). It is the
// Bookmarks tab of Listen, and is rebuilt only when the queue, the search or the playing item changes.
// Also: ⌘/Ctrl-click on a link in a note (the Bookmarks notebook's "Open in Reader") opens it.
// Loaded after panel/listen.js (uses listenView, listenSend, listenCoverUrl, iconSvg, toast).

const bmSection = $("#listen-allmarks");
const bmSearch = $("#listen-allmarks-search");
let bmQueue = [];
let bmKey = "";
let bmEditing = null;   // the bookmark being renamed: { itemId, markId }; the list waits until it's saved
let bmPending = false;

async function loadAllBookmarks() {
  try { bmQueue = (await chrome.storage.local.get(ListenModel.QUEUE_KEY))[ListenModel.QUEUE_KEY] || []; } catch { bmQueue = []; }
  renderAllBookmarks();
}

// The item in the player (playing or paused), when it has bookmarks.
const bmPlayingId = () => (listenCurrentItem && !$("#listen-player").hidden ? listenCurrentItem.id : null);

function renderAllBookmarks() {
  if (listenView.hidden) return;
  const all = BookmarksModel.groups(bmQueue, 1);
  const count = BookmarksModel.total(all);
  bmSection.hidden = !count;
  $("#listen-allmarks-count").textContent = count ? String(count) : "";
  const playing = all.find((g) => g.id === bmPlayingId()) || null;
  $("#listen-bookmarks-empty").hidden = count > 0;
  $("#listen-allmarks-body").hidden = !count;
  if (!count) { bmKey = ""; return; }
  if (bmEditing) { bmPending = true; return; }
  const ordered = playing ? [playing, ...all.filter((g) => g !== playing)] : all;
  const shown = BookmarksModel.search(ordered, bmSearch.value);
  const key = JSON.stringify([playing && playing.id, bmSearch.value, shown.map((g) => [g.id, g.title, g.site, g.cover, g.marks.map((m) => [m.id, m.label, m.note, m.snippet, m.section])])]);
  $("#listen-allmarks-none").hidden = shown.length > 0;
  if (key === bmKey) return;
  bmKey = key;
  $("#listen-allmarks-list").replaceChildren(...shown.map((g) => bookmarkGroup(g, !!playing && g.id === playing.id)));
}

function bookmarkGroup(g, isPlaying = false) {
  const li = document.createElement("li");
  li.className = "listen-bm-group" + (isPlaying ? " playing" : "");
  li.dataset.id = g.id;
  const head = document.createElement("div");
  head.className = "listen-bm-head";
  const item = bmQueue.find((q) => q.id === g.id);
  if (g.source === "file" && g.cover && item) {
    const cover = document.createElement("img");
    cover.className = "listen-bm-cover";
    cover.alt = "";
    const ready = listenCoverNow(item);
    if (ready) cover.src = ready;
    else listenCoverUrl(item).then((url) => { if (url) cover.src = url; else cover.replaceWith(bookmarkBadge(g)); });
    head.append(cover);
  } else head.append(bookmarkBadge(g));
  const name = document.createElement("span");
  name.className = "listen-bm-title";
  // The title is cut with "…"; "(playing)" after it always shows.
  const titleText = document.createElement("span");
  titleText.className = "listen-bm-title-text";
  titleText.textContent = g.title;
  name.append(titleText);
  if (isPlaying) { const tag = document.createElement("span"); tag.className = "listen-bm-playing"; tag.textContent = " (playing)"; name.append(tag); }
  const meta = document.createElement("span");
  meta.className = "listen-bm-site";
  meta.textContent = [g.site, `${g.count} ${g.count === 1 ? "bookmark" : "bookmarks"}`].filter(Boolean).join(" · ");
  const text = document.createElement("span");
  text.className = "listen-bm-name";
  text.append(name, meta);
  head.append(text);
  const list = document.createElement("ol");
  list.className = "listen-mark-list listen-bm-list";
  list.append(...g.marks.map((m) => bookmarkRow(g, m)));
  li.append(head, list);
  return li;
}
// No cover: an article shows its site's icon; a book a small drawn cover in its own tone.
function bookmarkBadge(g) {
  if (g.source !== "file") {
    const site = listenSiteIcon(g.url, 16);
    site.classList.add("listen-bm-badge", "listen-bm-site-icon");
    site.setAttribute("aria-hidden", "true");
    return site;
  }
  const badge = document.createElement("span");
  badge.className = `listen-bm-badge listen-bm-book tone-${ListenModel.coverTone(g.title)}`;
  badge.innerHTML = iconSvg("book", 12);
  badge.setAttribute("aria-hidden", "true");
  return badge;
}

function bookmarkRow(g, m) {
  const li = document.createElement("li");
  li.className = "listen-mark listen-bm";
  li.dataset.mark = m.id;
  const open = document.createElement("button");
  open.type = "button";
  open.className = "listen-mark-main listen-bm-main";
  open.title = "Open in Reader at this passage";
  if (m.label) {
    const label = document.createElement("span");
    label.className = "listen-bm-label";
    label.textContent = m.label;
    open.append(label);
  }
  const quote = document.createElement("span");
  quote.className = "listen-mark-text listen-bm-snippet";
  quote.textContent = m.snippet || "(no text)";
  open.append(quote);
  if (m.note) {
    const note = document.createElement("span");
    note.className = "listen-bm-note";
    note.textContent = m.note;
    open.append(note);
  }
  const meta = document.createElement("span");
  meta.className = "listen-bm-meta";
  meta.textContent = [m.section, ListenModel.formatTime(m.time), g.source === "file" ? `${m.pct}%` : "", BookmarksModel.formatDate(m.createdAt)].filter(Boolean).join(" · ");
  open.append(meta);
  open.addEventListener("click", () => listenSend({ type: "listenQueue", op: "reader", id: g.id, index: m.index, charIndex: m.charIndex }));
  const tool = (icon, label, run) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "listen-mark-tool";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = icon === "play" ? LISTEN_ICONS.play.replace(/"18"/g, '"15"') : iconSvg(icon, 15);
    button.addEventListener("click", run);
    return button;
  };
  const tools = document.createElement("span");
  tools.className = "listen-mark-tools";
  tools.append(
    tool("play", "Play from here", () => listenSend({ type: "listenQueue", op: "playAt", id: g.id, index: m.index, charIndex: m.charIndex })),
    tool("link", "Copy link", () => copyBookmarkLink(g, m)),
    tool("edit", "Rename or add a note", () => editBookmark(li, g, m)),
    tool("close", "Remove bookmark", () => removeBookmark(g, m)));
  li.append(open, tools);
  return li;
}

// A link to the passage: the Reader's for books, a text fragment of the page for articles.
async function copyBookmarkLink(g, m) {
  const link = g.source === "file" || !g.url
    ? `${chrome.runtime.getURL("reader.html")}?item=${encodeURIComponent(g.id)}&p=${m.index}&c=${m.charIndex}`
    : ListenModel.textFragmentUrl(g.url, m.snippet);
  try { await navigator.clipboard.writeText(link); toast("Link copied"); } catch { toast("Couldn't copy the link"); }
}

function removeBookmark(g, m) {
  const item = bmQueue.find((q) => q.id === g.id);
  const kept = item && (item.bookmarks || []).find((b) => b.id === m.id);
  listenSend({ type: "listenQueue", op: "unbookmark", id: g.id, mark: m.id });
  toast("Bookmark removed", kept ? [{ label: "Undo", run: () => listenSend({ type: "listenQueue", op: "restoreBookmark", id: g.id, bookmark: kept }) }] : [], 6000);
}

// Rename / note: a small form in place of the row. Enter (or ⌘/Ctrl+Enter in the note) saves, Esc cancels.
function editBookmark(li, g, m) {
  bmEditing = { itemId: g.id, markId: m.id };
  const form = document.createElement("form");
  form.className = "listen-bm-edit";
  const label = document.createElement("input");
  label.type = "text";
  label.maxLength = BookmarksModel.MAX_LABEL;
  label.placeholder = "Name (optional)";
  label.setAttribute("aria-label", "Bookmark name");
  label.value = m.label;
  const note = document.createElement("textarea");
  note.rows = 2;
  note.maxLength = BookmarksModel.MAX_NOTE;
  note.placeholder = "Note (optional)";
  note.setAttribute("aria-label", "Bookmark note");
  note.value = m.note;
  const actions = document.createElement("div");
  actions.className = "listen-bm-edit-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  const save = document.createElement("button");
  save.type = "submit";
  save.className = "primary";
  save.textContent = "Save";
  actions.append(cancel, save);
  form.append(label, note, actions);
  const done = () => { bmEditing = null; bmKey = ""; if (bmPending) bmPending = false; renderAllBookmarks(); };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    listenSend({ type: "listenQueue", op: "editBookmark", id: g.id, mark: m.id, label: label.value, note: note.value });
    done();
  });
  cancel.addEventListener("click", done);
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); done(); }
    if (event.key === "Enter" && event.target === note && (event.metaKey || event.ctrlKey)) { event.preventDefault(); form.requestSubmit(); }
    if (event.key === " ") event.stopPropagation(); // Space types; it doesn't play or pause
  });
  li.replaceChildren(form);
  label.focus();
}

bmSearch.addEventListener("input", () => renderAllBookmarks());
bmSearch.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && bmSearch.value) { event.preventDefault(); event.stopPropagation(); bmSearch.value = ""; renderAllBookmarks(); }
  if (event.key === " ") event.stopPropagation();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[ListenModel.QUEUE_KEY]) return;
  bmQueue = changes[ListenModel.QUEUE_KEY].newValue || [];
  renderAllBookmarks();
});
// Shown again whenever the Listen view opens.
new MutationObserver(() => { if (!listenView.hidden) loadAllBookmarks(); }).observe(listenView, { attributes: true, attributeFilter: ["hidden"] });
loadAllBookmarks();

// ⌘/Ctrl-click on a link in a note: the Reader's links ("Open in Reader" in the Bookmarks notebook) open
// through Listen, so an article without its copy yet is fetched first; web links open in a new tab.
document.addEventListener("click", (event) => {
  if (!(event.metaKey || event.ctrlKey) || !event.target.closest) return;
  const link = event.target.closest(".note-rich-link");
  // The editor keeps a link's address on the label (data-url); older rows had it in a hidden marker.
  const marker = link && link.nextSibling;
  const url = link?.dataset.url || (marker && /^\]\((\S+)\)$/.exec(marker.textContent || "") || [])[1];
  if (!url) return;
  const reader = chrome.runtime.getURL("reader.html");
  if (url.startsWith(`${reader}?`)) {
    event.preventDefault(); event.stopPropagation();
    const p = new URL(url).searchParams;
    listenSend({ type: "listenQueue", op: "reader", id: p.get("item") || "", index: Number(p.get("p")) || 0, charIndex: Number(p.get("c")) || 0 });
  } else if (/^https?:\/\//i.test(url)) {
    event.preventDefault(); event.stopPropagation();
    chrome.tabs.create({ url }).catch(() => {});
  }
}, true);
