// Pure helpers for note backups: what goes in a backup, checking a backup file before restoring
// it, the readable Markdown copy, and file names. Used by clipdb.js, panel/backup.js and tests.
const NotesBackupModel = (() => {
  const VERSION = 1;
  const STATE_KEY = "notes_backup_v1";      // { at, notes } of the last backup, in storage.local
  const FOLDER = "Sidebar Notes";
  const AUTO_EVERY_MS = 20 * 60 * 60 * 1000; // about once a day
  const MAX_TEXT = 100000;
  const ID = /^[a-zA-Z0-9-]{8,100}$/;

  // Notes always; Clipboard copies only when you kept them (pinned or filed in a notebook).
  const worthKeeping = (item) => item && (item.kind === "note" || item.pinned || item.notebookId);

  const day = (date) => new Date(date).toISOString().slice(0, 10);
  const files = (date = Date.now()) => ({
    latest: `${FOLDER}/notes-backup-latest.json`,
    dated: `${FOLDER}/history/notes-backup-${day(date)}.json`,
    markdown: `${FOLDER}/All notes.md`,
  });

  const due = (state, now = Date.now()) => !state || !state.at || now - state.at >= AUTO_EVERY_MS;

  // Every note as readable Markdown, grouped by notebook, newest first.
  function markdown(items, notebooks, exportedAt = Date.now()) {
    const names = new Map((notebooks || []).map((book) => [book.id, book.name]));
    const notes = (items || []).filter((item) => item.kind === "note" && String(item.text || "").trim());
    const groups = new Map();
    for (const note of notes) {
      const name = names.get(note.notebookId) || "Unfiled";
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(note);
    }
    const out = [`# Sidebar notes`, ``, `Backed up ${new Date(exportedAt).toLocaleString()} · ${notes.length} ${notes.length === 1 ? "note" : "notes"}`, ``];
    for (const [name, list] of [...groups].sort((a, b) => (a[0] === "Unfiled") - (b[0] === "Unfiled") || a[0].localeCompare(b[0]))) {
      out.push(`## ${name}`, ``);
      for (const note of list.sort((a, b) => (b.editedAt || b.createdAt) - (a.editedAt || a.createdAt))) {
        out.push(`### ${new Date(note.createdAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}`, ``);
        out.push(String(note.text).replace(/!\[([^\]\n]*)\]\(note-image:[\w-]+\)/g, "[image: $1]"), ``, `---`, ``);
      }
    }
    return out.join("\n");
  }

  // A backup file is read as data: anything unexpected is dropped, never trusted.
  function validate(payload) {
    if (!payload || typeof payload !== "object" || payload.app !== "sidebar-notes" || payload.version !== VERSION) {
      return { ok: false, error: "This isn't a Sidebar notes backup file." };
    }
    const str = (v, max) => typeof v === "string" && v.length <= max;
    const time = (v) => (Number.isFinite(v) && v > 0 ? v : Date.now());
    const notebooks = (Array.isArray(payload.notebooks) ? payload.notebooks : [])
      .filter((b) => b && ID.test(b.id) && str(b.name, 60) && b.name.trim())
      .map((b) => ({ id: b.id, name: b.name.trim(), createdAt: time(b.createdAt) }));
    const items = (Array.isArray(payload.items) ? payload.items : [])
      .filter((it) => it && ID.test(it.id) && ["note", "text", "image"].includes(it.kind))
      .filter((it) => (it.kind === "image" ? str(it.data, 40e6) && /^data:image\/(png|jpeg|webp|gif|avif);base64,/.test(it.data) : str(it.text, MAX_TEXT)))
      .map((it) => ({
        id: it.id, kind: it.kind, text: it.kind === "image" ? undefined : it.text, data: it.kind === "image" ? it.data : undefined,
        notebookId: it.notebookId && ID.test(it.notebookId) ? it.notebookId : null, pinned: Boolean(it.pinned),
        createdAt: time(it.createdAt), editedAt: Number.isFinite(it.editedAt) ? it.editedAt : undefined,
        source: it.source && str(it.source.url, 2000) ? { url: it.source.url, title: str(it.source.title, 300) ? it.source.title : "" } : null,
      }));
    const images = (Array.isArray(payload.images) ? payload.images : [])
      .filter((im) => im && ID.test(im.id) && str(im.data, 40e6) && /^data:image\/(png|jpeg|webp|gif|avif);base64,/.test(im.data))
      .map((im) => ({ id: im.id, data: im.data, createdAt: time(im.createdAt) }));
    return { ok: true, notebooks, items, images, exportedAt: time(payload.exportedAt) };
  }

  function summary(result) {
    const parts = [];
    if (result.notes) parts.push(`${result.notes} ${result.notes === 1 ? "note" : "notes"}`);
    if (result.copies) parts.push(`${result.copies} saved ${result.copies === 1 ? "copy" : "copies"}`);
    if (result.notebooks) parts.push(`${result.notebooks} ${result.notebooks === 1 ? "notebook" : "notebooks"}`);
    const added = parts.length ? `Restored ${parts.join(", ")}.` : "Nothing new to restore.";
    return result.skipped ? `${added} ${result.skipped} already here, kept as they are.` : added;
  }

  return { VERSION, STATE_KEY, FOLDER, AUTO_EVERY_MS, worthKeeping, files, due, markdown, validate, summary };
})();
if (typeof module !== "undefined") module.exports = NotesBackupModel;
