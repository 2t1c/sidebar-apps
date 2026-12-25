// Bookmarks kept in Notes by themselves (worker side; imported by background.js after listen-player.js).
// Every item with bookmarks has one note in the notebook "Bookmarks" ("<title> — bookmarks"). Whenever
// the queue changes (a bookmark added with B or the bar, edited, removed, or pulled from the iPad),
// the notes are brought up to date a moment later:
//   • the note's automatic block (BookmarksModel.block, between its two marker lines) is rewritten in
//     place through ClipDB.update; anything outside the block is the user's and never touched;
//   • a note the user deleted is made again the next time that item's bookmarks change;
//   • no bookmarks left: the note goes if it holds nothing of the user's, else it says "No bookmarks left";
//   • an item in Recently removed keeps its note as it is; one deleted for good (or an article removed)
//     keeps its note, marked "Removed from Listen on …" with its Reader links taken out.
// Which note belongs to which item: chrome.storage.local[BookmarksModel.MAP_KEY] = { itemId: { noteId, sig, at } }.
// A note sent from Highlights (HighlightStore.sendToNotes) is named in the block ("Highlights: …").
const BookmarkNotes = (() => {
  const M = BookmarksModel;
  const DELAY = 1200;
  let timer = null;
  let chain = Promise.resolve();

  function schedule(delay = DELAY) {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; sync().catch((e) => console.warn("Bookmarks: couldn't update Notes", e)); }, delay);
  }
  // One pass at a time, on fresh reads.
  function sync() {
    const run = chain.then(() => syncNow());
    chain = run.catch(() => {});
    return run;
  }

  async function notebookId() {
    const wanted = M.NOTEBOOK.toLocaleLowerCase();
    const find = async () => (await ClipDB.allNotebooks()).find((n) => n.name.toLocaleLowerCase() === wanted) || null;
    const book = (await find()) || (await ClipDB.createNotebook(M.NOTEBOOK)) || (await find()); // made meanwhile elsewhere
    return book ? book.id : null;
  }

  async function syncNow(now = Date.now()) {
    const d = await chrome.storage.local.get([ListenModel.QUEUE_KEY, ListenModel.REMOVED_KEY, M.MAP_KEY]);
    const queue = Array.isArray(d[ListenModel.QUEUE_KEY]) ? d[ListenModel.QUEUE_KEY] : [];
    const removed = Array.isArray(d[ListenModel.REMOVED_KEY]) ? d[ListenModel.REMOVED_KEY] : [];
    const map = { ...(d[M.MAP_KEY] || {}) };
    const base = chrome.runtime.getURL("reader.html");
    let notes = null;
    const noteOf = async (id) => {
      if (!id) return null;
      if (!notes) notes = new Map((await ClipDB.all()).filter((n) => n.kind === "note").map((n) => [n.id, n]));
      return notes.get(id) || null;
    };
    let changed = 0;
    for (const item of queue) {
      const entry = map[item.id];
      const marks = Array.isArray(item.bookmarks) ? item.bookmarks : [];
      if (!marks.length && !entry) continue;
      let highlights = "";
      if (typeof HighlightStore !== "undefined") {
        const sent = await HighlightStore.exportOf(item.id).catch(() => null);
        if (sent && (await noteOf(sent.noteId))) highlights = item.title || "Untitled";
      }
      const src = M.sourceOf(item, base, highlights);
      const sig = M.signature(src);
      if (entry && entry.sig === sig) continue;
      const block = M.block(src, { now });
      let note = entry ? await noteOf(entry.noteId) : null;
      if (!marks.length) {
        // Nothing left to list: a note that's all ours goes; one you wrote in stays.
        if (note && M.hasUserText(note.text)) { await ClipDB.update(note.id, { text: M.merge(note.text, item.title, block), editedAt: now }); map[item.id] = { noteId: note.id, sig, at: now }; }
        else { if (note) await ClipDB.remove(note.id); delete map[item.id]; }
        changed++;
        continue;
      }
      if (note) {
        const text = M.merge(note.text, item.title, block);
        if (text !== note.text) await ClipDB.update(note.id, { text, editedAt: now });
      } else {
        const added = await ClipDB.addNote(M.merge(null, item.title, block), await notebookId());
        note = added && added.item;
        if (!note) continue;
        if (src.url) await ClipDB.update(note.id, { source: { url: src.url, title: src.title } });
      }
      map[item.id] = { noteId: note.id, sig, at: now };
      changed++;
    }
    // Gone for good (neither in the queue nor in Recently removed): the note stays, marked removed.
    const here = new Set([...queue.map((q) => q.id), ...removed.map((r) => r.id)]);
    for (const [id, entry] of Object.entries(map)) {
      if (here.has(id)) continue;
      const note = await noteOf(entry.noteId);
      if (note) await ClipDB.update(note.id, { text: M.markRemoved(note.text, now), editedAt: now });
      delete map[id];
      changed++;
    }
    if (!changed) return 0;
    await chrome.storage.local.set({ [M.MAP_KEY]: map });
    ClipDB.notify();
    return changed;
  }

  // The queue or Recently removed changed (any page, the worker itself, iPad sync): update soon.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes[ListenModel.QUEUE_KEY] || changes[ListenModel.REMOVED_KEY])) schedule();
  });
  // A note changed elsewhere (a Highlights note sent, a note deleted): the "Highlights:" line may change.
  chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === "clipChanged") schedule(); return false; });
  schedule(4000); // on start: bookmarks made before this existed get their notes

  return { schedule, sync, syncNow: (now) => chain.then(() => syncNow(now)) };
})();
