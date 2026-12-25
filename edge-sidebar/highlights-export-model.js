// Pure helpers for the highlights folder (Downloads › Sidebar Highlights): one plain Markdown file per
// book or article that has highlights or annotated bookmarks, written for an AI writing assistant to
// read and quote from. The worker side (highlights-folder.js) decides when to write; this file decides
// what goes in a file and what it is called. Shared by the worker and tests.
// Nothing is invented or summarised: every line comes from a stored highlight, note or bookmark.
var HighlightsExportModel = (() => {
  const FOLDER = "Sidebar Highlights";
  const STATE_KEY = "highlights_folder_v1";       // { files: { itemId: { name, hash, at } }, fullAt } in storage.local
  const DIRTY_KEY = "highlights_folder_dirty_v1"; // [itemId] waiting to be written, in storage.session
  const DELAY_MIN = 0.5;                          // write about 30 s after the last change
  const DAILY_MIN = 24 * 60;
  const MAX_NAME_BYTES = 180;                     // a file name's part before ".md" (macOS allows 255 bytes)

  const oneLine = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const day = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : "");
  function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } }
  const isWeb = (item) => !!item && item.source !== "file";
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  // The chapter or heading an index is in: the item's contents, else what the highlight stored.
  function sectionOf(toc, index, fallback = "") {
    let hit = null;
    for (const t of toc || []) if (t && Number.isFinite(t.index) && t.index <= index && (!hit || t.index >= hit.index)) hit = t;
    return oneLine(hit ? hit.title : fallback);
  }

  // Bookmarks worth a place in the file: the ones you gave a label or a note.
  const annotated = (marks) => (Array.isArray(marks) ? marks : []).filter((m) => m && (oneLine(m.label) || String(m.note || "").trim()));

  // Who wrote it (books) or where it's from (articles); "" when nothing is known.
  function byline(item) {
    if (!item) return "";
    if (isWeb(item)) return oneLine(item.author) || oneLine(item.site) || hostOf(item.url);
    return oneLine(item.author);
  }

  // A file name that every system accepts: no path or reserved characters, no control characters, no
  // leading dots, and short enough in bytes (Vietnamese letters take 2–3 bytes each). Same text, same name.
  // Control characters, zero-width and direction marks, line separators, BOM.
  const INVISIBLE = new RegExp("[" + [[0, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff, 0xfeff]]
    .map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join("") + "]", "g");
  function safeName(text, maxBytes = MAX_NAME_BYTES) {
    let s = String(text || "").normalize("NFC")
      .replace(INVISIBLE, "")
      .replace(/[\\/:*?"<>|~]/g, " ")
      .replace(/\s+/g, " ").trim()
      .replace(/^[.\s-]+/, "").replace(/[.\s]+$/, "");
    const enc = new TextEncoder();
    if (enc.encode(s).length > maxBytes) {
      const chars = [...s];
      while (chars.length && enc.encode(chars.join("") + "…").length > maxBytes) chars.pop();
      s = chars.join("").replace(/[\s.,;—–-]+$/, "") + "…";
    }
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = `${s} (book)`;
    return s || "Untitled";
  }

  // "<Title> — <Author>.md"; taken: names (lower case) other items already use, so two books with the
  // same title and author still get a file each.
  function fileName(item, taken = new Set()) {
    const title = oneLine(item && item.title) || "Untitled";
    const by = byline(item);
    // A long title is cut, not the author: "<cut title>… — <Author>".
    const tail = by && by.toLocaleLowerCase() !== title.toLocaleLowerCase() ? ` — ${safeName(by, 60)}` : "";
    const base = safeName(title, MAX_NAME_BYTES - new TextEncoder().encode(tail).length) + tail;
    let name = `${base}.md`;
    for (let n = 2; taken.has(name.toLocaleLowerCase()) || name.toLocaleLowerCase() === "readme.md"; n++) name = `${safeName(base, MAX_NAME_BYTES - 8)} ${n}.md`;
    return name;
  }
  const path = (name) => `${FOLDER}/${name}`;

  // Highlights and annotated bookmarks of one item, in reading order, each with its chapter.
  function entries(item, highlights) {
    const toc = (item && item.toc) || [];
    const out = [];
    for (const h of highlights || []) {
      if (!h || !String(h.text || "").trim()) continue;
      out.push({ kind: "highlight", index: Number(h.index) || 0, at: Number(h.start) || 0, made: Number(h.createdAt) || 0,
        section: sectionOf(toc, Number(h.index) || 0, h.heading), h });
    }
    for (const m of annotated(item && item.bookmarks)) {
      out.push({ kind: "bookmark", index: Number(m.index) || 0, at: Number(m.charIndex) || 0, made: Number(m.createdAt) || 0,
        section: sectionOf(toc, Number(m.index) || 0), m });
    }
    return out.sort((a, b) => a.index - b.index || a.at - b.at || a.made - b.made || (a.kind === "bookmark") - (b.kind === "bookmark"));
  }

  const quote = (text) => String(text || "").replace(/\r\n?/g, "\n").split(/\n+/).map(oneLine).filter(Boolean).map((p) => `> ${p}`).join("\n>\n");
  const noteLines = (text) => {
    const t = String(text || "").replace(/\r\n?/g, "\n").trim();
    return t ? `Note: ${t}` : "";
  };

  // The whole file for one item, or null when it has nothing to list (no file is made for it).
  // item: its Listen queue item; highlights: its HighlightStore records.
  function markdown(item, highlights) {
    const list = entries(item, highlights);
    if (!list.length) return null;
    const title = oneLine(item.title) || "Untitled";
    const web = isWeb(item);
    const url = web && /^https?:\/\//i.test(item.url || "") ? item.url : "";
    const nHl = list.filter((e) => e.kind === "highlight").length;
    const nNotes = list.filter((e) => e.kind === "highlight" && String(e.h.note || "").trim()).length;
    const nBm = list.length - nHl;
    let latest = 0;
    for (const e of list) {
      const r = e.h || e.m;
      latest = Math.max(latest, Number(r.updatedAt) || 0, Number(r.createdAt) || 0, Number(r.at) || 0);
    }
    const counts = [nHl ? plural(nHl, "highlight", "highlights") : "", nNotes ? plural(nNotes, "note", "notes") : "", nBm ? plural(nBm, "bookmark", "bookmarks") : ""].filter(Boolean).join(", ");
    const head = [`# ${title}`, ""];
    if (oneLine(item.author)) head.push(`- Author: ${oneLine(item.author)}`);
    if (web) {
      const site = oneLine(item.site) || hostOf(url);
      head.push(`- Source: ${["Web article", site, url].filter(Boolean).join(" · ")}`);
    } else {
      head.push(`- Source: Book (${String(item.kind || "file").toUpperCase()})`);
    }
    if (latest) head.push(`- Last updated: ${day(latest)}`);
    head.push(`- ${counts}`);
    const out = head;
    let section = null;
    for (const e of list) {
      if (e.section !== section) {
        section = e.section;
        if (section) out.push("", `## ${section}`);
      }
      out.push("");
      if (e.kind === "highlight") {
        out.push(quote(e.h.text));
        const note = noteLines(e.h.note);
        if (note) out.push("", note);
        out.push("", [e.section, `${e.h.color || "yellow"} highlight`, day(Number(e.h.createdAt))].filter(Boolean).join(" · "));
      } else {
        const label = oneLine(e.m.label);
        out.push(label ? `Bookmark: ${label}` : "Bookmark");
        if (oneLine(e.m.snippet)) out.push("", quote(e.m.snippet));
        const note = noteLines(e.m.note);
        if (note) out.push("", note);
        out.push("", [e.section, "bookmark", day(Number(e.m.createdAt) || Number(e.m.at))].filter(Boolean).join(" · "));
      }
    }
    return out.join("\n") + "\n";
  }

  // What's left in a file whose highlights were all deleted while the item is still in Listen: its
  // header and one plain line, so nothing you deleted is quoted any more.
  function emptyMarkdown(item) {
    return `# ${oneLine(item && item.title) || "Untitled"}\n\nNo highlights or annotated bookmarks left.\n`;
  }

  const README = [
    "# Sidebar Highlights",
    "",
    "Each Markdown file here holds the highlights from one book or web article, written by the Sidebar Apps browser extension and kept up to date automatically. A file starts with the title, author or source, the date of the latest change and the counts. Then, by chapter in reading order (## headings), each highlight is a > quote of the exact text, followed by \"Note:\" with the reader's own note when there is one, and a line giving the chapter, the highlight colour and the date it was made.",
    "",
    "Lines starting with \"Bookmark\" are places the reader bookmarked and labelled or annotated; the > quote under one is the text at that place. Everything in these files is the reader's own selection or note, copied word for word, with no summaries added. Quote it as it stands and credit the title and author from the file's header.",
    "",
  ].join("\n");

  // A short fingerprint of a file's text: write only when it changed.
  function hash(text) {
    let h = 0x811c9dc5;
    const s = String(text || "");
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36) + ":" + s.length;
  }

  // Items whose bookmarks (or highlight count) differ between two copies of the Listen queue.
  function changedItems(before, after) {
    const sig = (item) => JSON.stringify([annotated(item.bookmarks).map((m) => [m.id, m.index, m.charIndex, m.label, m.note, m.snippet]), item.highlights || 0, item.title || ""]);
    const old = new Map((Array.isArray(before) ? before : []).filter((i) => i && i.id).map((i) => [i.id, sig(i)]));
    const out = [];
    for (const item of Array.isArray(after) ? after : []) {
      if (!item || !item.id) continue;
      const s = sig(item);
      if (old.has(item.id) ? old.get(item.id) !== s : annotated(item.bookmarks).length || item.highlights) out.push(item.id);
    }
    return out;
  }

  // UTF-8 text as a data: URL (the worker has no Blob URLs).
  function dataUrl(text, type = "text/markdown") {
    const bytes = new TextEncoder().encode(String(text || ""));
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return `data:${type};charset=utf-8;base64,${btoa(bin)}`;
  }

  return { FOLDER, STATE_KEY, DIRTY_KEY, DELAY_MIN, DAILY_MIN, MAX_NAME_BYTES, README, safeName, fileName, path, byline, entries, markdown, emptyMarkdown, hash, changedItems, dataUrl, annotated };
})();
if (typeof module !== "undefined") module.exports = HighlightsExportModel;
