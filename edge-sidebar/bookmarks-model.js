// Pure helpers for bookmarks across Listen (books and saved articles): the "All bookmarks" list in
// the sidebar (grouped by item, searchable), the Reader's Bookmarks panel, and the note per item that
// the worker keeps in Notes (notebook "Bookmarks", bookmarks-notes.js). Shared by the side panel, the
// Reader, the worker and tests.
// A bookmark lives on its queue item (item.bookmarks, made by ListenModel.makeBookmark):
//   { id, index, charIndex, snippet, at, createdAt }   plus, once you edit it: label, note, updatedAt.
// iPad sync sends only id, index, charIndex and snippet, so the extra fields never change its shape.
// The note an item gets has one block written here, between two marker lines; anything you write
// outside that block is never touched.
// `var`: see listen-model.js.
var BookmarksModel = (() => {
  const L = typeof ListenModel !== "undefined" ? ListenModel : typeof require === "function" ? require("./listen-model.js") : null;
  const NOTEBOOK = "Bookmarks";
  const MAP_KEY = "listen_bookmark_notes_v1";   // { itemId: { noteId, sig, at } }: the note each item has
  const START = "⟪bookmarks⟫", END = "⟪/bookmarks⟫";
  const START_LINE = `*Bookmarks, kept up to date automatically* ${START}`;
  const END_LINE = `*End of the bookmarks. What you write above or below stays.* ${END}`;
  const MAX_LABEL = 120, MAX_NOTE = 2000;

  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();
  // Lower case, no accents: "Café" finds "cafe".
  const fold = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase();
  function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } }
  const isWeb = (item) => !!item && item.source !== "file";

  function formatDate(ms, locale = "en-US") {
    if (!Number.isFinite(ms) || ms <= 0) return "";
    try { return new Date(ms).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" }); } catch { return ""; }
  }

  // One bookmark as lists show it: its chapter or heading, where it is (time at this speed and how far
  // through), and its own label and note.
  function view(item, mark, rate = 1, weights = null) {
    const w = weights || (L ? L.weightsOf(item) : []);
    const total = L ? L.weightTotal(w) : 0;
    const off = L ? L.offsetIn(w, mark.index, mark.charIndex || 0) : 0;
    const here = L ? L.sectionAt(item.toc || [], mark.index) : null;
    return {
      id: mark.id, index: mark.index, charIndex: mark.charIndex || 0, snippet: String(mark.snippet || ""),
      label: oneLine(mark.label), note: String(mark.note || ""), createdAt: Number(mark.createdAt) || 0,
      section: here ? oneLine(here.title) : "",
      time: L ? L.secondsFor(off, rate) : 0,
      pct: total ? Math.min(100, Math.floor((off / total) * 100)) : 0,
    };
  }

  // Every item with bookmarks, the one bookmarked most recently first; its bookmarks newest first.
  // → [{ id, title, site, source, kind, cover, url, count, latest, marks: [view] }]
  function groups(queue, rate = 1) {
    const out = [];
    for (const item of queue || []) {
      const marks = Array.isArray(item && item.bookmarks) ? item.bookmarks.filter((m) => m && typeof m.id === "string") : [];
      if (!marks.length) continue;
      const weights = L ? L.weightsOf(item) : [];
      const views = marks.map((m) => view(item, m, rate, weights)).sort((a, b) => b.createdAt - a.createdAt || a.index - b.index || a.charIndex - b.charIndex);
      out.push({
        id: item.id, title: oneLine(item.title) || "Untitled", site: oneLine(item.site) || (isWeb(item) ? hostOf(item.url) : ""),
        source: item.source === "file" ? "file" : "web", kind: item.kind || "", cover: item.cover || "", url: isWeb(item) ? item.url || "" : "",
        count: views.length, latest: views[0].createdAt, marks: views,
      });
    }
    return out.sort((a, b) => b.latest - a.latest || a.title.localeCompare(b.title));
  }

  // Bookmarks whose snippet, label, note, chapter, or item title/site hold every word of the query.
  function search(list, query) {
    const words = fold(query).split(/\s+/).filter(Boolean);
    if (!words.length) return list || [];
    const out = [];
    for (const g of list || []) {
      const marks = g.marks.filter((m) => {
        const hay = fold([m.snippet, m.label, m.note, m.section, g.title, g.site].join(" "));
        return words.every((w) => hay.includes(w));
      });
      if (marks.length) out.push({ ...g, marks, count: marks.length });
    }
    return out;
  }
  const total = (list) => (list || []).reduce((n, g) => n + g.marks.length, 0);

  // Rename a bookmark, or give it a note. An empty label or note is taken off.
  function editMark(queue, itemId, markId, patch, now = Date.now()) {
    return (queue || []).map((item) => {
      if (item.id !== itemId || !Array.isArray(item.bookmarks)) return item;
      let changed = false;
      const bookmarks = item.bookmarks.map((m) => {
        if (m.id !== markId) return m;
        const next = { ...m };
        if (patch && "label" in patch) { const v = oneLine(patch.label).slice(0, MAX_LABEL); if (v) next.label = v; else delete next.label; }
        if (patch && "note" in patch) { const v = String(patch.note || "").replace(/\r\n?/g, "\n").trim().slice(0, MAX_NOTE); if (v) next.note = v; else delete next.note; }
        if ((next.label || "") === (m.label || "") && (next.note || "") === (m.note || "")) return m;
        changed = true;
        return { ...next, updatedAt: now };
      });
      return changed ? { ...item, bookmarks, updatedAt: now } : item;
    });
  }

  // The Reader at a bookmark: reader.html?item=ID&p=INDEX&c=CHAR (base: chrome.runtime.getURL("reader.html")).
  function readerLink(base, itemId, mark) {
    if (!base) return "";
    return `${base}?item=${encodeURIComponent(itemId)}&p=${Math.max(0, mark.index | 0)}${mark.charIndex ? `&c=${mark.charIndex | 0}` : ""}`;
  }

  // ── The note in Notes ──
  const noteTitle = (title) => `${oneLine(title) || "Untitled"} — bookmarks`;

  // What a note is written from. item: the queue item; base: the Reader's URL; highlights: the title of
  // the item's note in the Highlights notebook ("" when there's none).
  function sourceOf(item, base = "", highlights = "") {
    const web = isWeb(item);
    return {
      itemId: item.id, title: oneLine(item.title) || "Untitled", web,
      url: web && /^https?:\/\//i.test(item.url || "") ? item.url : "",
      site: oneLine(item.site) || (web ? hostOf(item.url) : ""),
      author: web ? "" : oneLine(item.author), base, highlights: oneLine(highlights),
      marks: (item.bookmarks || []).filter((m) => m && typeof m.id === "string").map((m) => view(item, m, 1)),
    };
  }
  // Changes when anything the note shows changes (not the "updated" date).
  const signature = (src) => JSON.stringify([src.title, src.url, src.site, src.author, src.highlights, src.base,
    src.marks.map((m) => [m.id, m.index, m.charIndex, m.snippet, m.label, m.note, m.createdAt, m.section])]);

  // The automatic block: where it's from, then each bookmark in reading order (its quote, label and
  // note, then chapter · time · date · links). opts: { now, locale, removedAt }.
  function block(src, opts = {}) {
    const now = opts.now || Date.now(), locale = opts.locale || "en-US";
    const lines = [START_LINE];
    if (src.url) lines.push(`[${src.site || hostOf(src.url) || src.url}](${src.url})`);
    else if (src.author) lines.push(src.author);
    const marks = (src.marks || []).slice().sort((a, b) => a.index - b.index || a.charIndex - b.charIndex);
    const date = formatDate(now, locale);
    lines.push(`${marks.length ? `${marks.length} ${marks.length === 1 ? "bookmark" : "bookmarks"}` : "No bookmarks left"}${date ? ` · updated ${date}` : ""}`);
    if (src.highlights) lines.push(`Highlights: “${src.highlights}” in the Highlights notebook`);
    if (opts.removedAt) lines.push(`*Removed from Listen on ${formatDate(opts.removedAt, locale)}. The links below no longer open.*`);
    for (const m of marks) {
      lines.push("");
      const quote = oneLine(m.snippet);
      if (quote) lines.push(`> ${quote}`);
      if (m.label || m.note) {
        lines.push("");
        const note = String(m.note || "").split("\n").map((l) => l.trim()).filter(Boolean);
        if (m.label) lines.push(`**${m.label}**${note.length ? ` — ${note[0]}` : ""}`);
        for (const l of m.label ? note.slice(1) : note) lines.push(l);
      }
      const meta = [m.section, L ? L.formatTime(m.time) : "", formatDate(m.createdAt, locale)].filter(Boolean);
      if (!opts.removedAt) {
        const link = readerLink(src.base, src.itemId, m);
        if (link) meta.push(`[Open in Reader](${link})`);
        if (src.url && L && L.textFragmentUrl) meta.push(`[Original page](${L.textFragmentUrl(src.url, m.snippet)})`);
      }
      lines.push("", meta.join(" · "));
    }
    lines.push("", END_LINE);
    return lines.join("\n");
  }

  // Where the automatic block is in a note's lines: { start, end } (inclusive) or null.
  function findBlock(lines) {
    const start = lines.findIndex((l) => l.includes(START));
    if (start < 0) return null;
    const end = lines.findIndex((l, i) => i > start && l.includes(END));
    return end > start ? { start, end } : null;
  }

  // The note with this block in it. A new note gets a title; an existing one keeps everything outside
  // the block as it is. A note whose markers were deleted or broken gets the block added at its end
  // (nothing you wrote is ever overwritten).
  function merge(existing, title, blockText) {
    if (existing === null || existing === undefined) return `# ${noteTitle(title)}\n\n${blockText}\n`;
    const text = String(existing).replace(/\r\n?/g, "\n");
    const lines = text.split("\n");
    const at = findBlock(lines);
    if (at) return [...lines.slice(0, at.start), ...blockText.split("\n"), ...lines.slice(at.end + 1)].join("\n");
    return `${text.replace(/\s+$/, "")}${text.trim() ? "\n\n" : ""}${blockText}\n`;
  }

  // Whether you wrote anything in the note: text outside the block, besides its title.
  function hasUserText(existing) {
    const lines = String(existing || "").replace(/\r\n?/g, "\n").split("\n");
    const at = findBlock(lines);
    const outside = at ? [...lines.slice(0, at.start), ...lines.slice(at.end + 1)] : lines;
    const first = outside.findIndex((l) => l.trim());
    if (first >= 0 && /^#\s.*— bookmarks\s*$/.test(outside[first])) outside.splice(first, 1);
    return outside.some((l) => l.trim());
  }

  // The item was deleted for good: its note stays (it's yours), saying so, with the Reader links taken
  // out of the block (they'd open nothing). Text outside the block is untouched.
  function markRemoved(existing, removedAt = Date.now(), locale = "en-US") {
    const text = String(existing || "").replace(/\r\n?/g, "\n");
    const line = `*Removed from Listen on ${formatDate(removedAt, locale)}. The links below no longer open.*`;
    const lines = text.split("\n");
    const at = findBlock(lines);
    if (!at) return /Removed from Listen on /.test(text) ? text : `${text.replace(/\s+$/, "")}\n\n${line}\n`;
    const inside = lines.slice(at.start + 1, at.end);
    if (inside.some((l) => /^\*Removed from Listen on /.test(l))) return text;
    const cleaned = inside.map((l) => l.replace(/ · \[Open in Reader\]\([^)\s]*\)/g, ""));
    const head = cleaned.findIndex((l) => /^(\d+ bookmarks?|No bookmarks left)\b/.test(l));
    cleaned.splice(head >= 0 ? head + 1 : 0, 0, line);
    return [...lines.slice(0, at.start + 1), ...cleaned, ...lines.slice(at.end)].join("\n");
  }

  return { NOTEBOOK, MAP_KEY, START, END, MAX_LABEL, MAX_NOTE, fold, formatDate, view, groups, search, total, editMark, readerLink,
    noteTitle, sourceOf, signature, block, findBlock, merge, hasUserText, markRemoved };
})();
if (typeof module !== "undefined") module.exports = BookmarksModel;
