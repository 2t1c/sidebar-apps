// Reader: ⋯ › Archive (or Unarchive) for the book that's open. Books only, not web articles, and not in
// Research panes. Archiving takes the book off My books into Archived; you can keep reading here.
(() => {
  const host = window.ReaderHost;
  if (!host || !host.itemId || new URLSearchParams(location.search).has("pane")) return;
  const row = document.createElement("button");
  row.type = "button";
  row.id = "reader-archive-toggle";
  row.className = "reader-icon reader-more-item";
  row.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="4.5" rx="1"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/></svg>';
  row.hidden = true;
  let archived = false;
  const label = () => row.setAttribute("aria-label", archived ? "Unarchive" : "Archive");
  const help = document.querySelector("#reader-help-toggle");
  if (help) help.before(row);
  row.addEventListener("click", () => {
    const op = archived ? "unarchive" : "archive";
    chrome.runtime.sendMessage({ type: "listenQueue", op, id: host.itemId }).catch(() => {});
    host.showToast(archived ? "Back on My books" : "Archived");
  });
  Promise.resolve(host.ready).then(() => {
    if (!host.item || host.item.source !== "file") return;
    archived = !!host.item.archivedAt;
    label();
    row.hidden = false;
  }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[ListenModel.QUEUE_KEY] || row.hidden) return;
    const item = (changes[ListenModel.QUEUE_KEY].newValue || []).find((q) => q.id === host.itemId);
    if (item && !!item.archivedAt !== archived) { archived = !!item.archivedAt; label(); }
  });
})();
