// Listen → iPad sync: paste the iPad Reader's link, test it, and see when it last synced. The worker
// (reader-sync.js) does the syncing. The link stays in this browser and is never shown again (only
// its host). Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

const syncLinkInput = $("#listen-sync-link");
const syncNote = $("#listen-sync-note");
let syncStatus = null;

function renderSync() {
  const s = syncStatus || { linked: false };
  const line = $("#listen-sync-line");
  line.textContent = ` · ${ReaderSyncModel.statusText(s)}`;
  line.classList.toggle("listen-error", !!(s.linked && s.error && !s.syncing));
  $("#listen-sync-setup").hidden = !!s.linked;
  $("#listen-sync-linked").hidden = !s.linked;
  $("#listen-sync-host").textContent = s.host || "";
  const books = s.linked ? BookSyncModel.booksLine(s.books) : "";
  $("#listen-sync-books").textContent = books ? ` · ${books}` : "";
  $("#listen-sync-test").hidden = !syncLinkInput.value.trim();
  renderShelfSync();
}
// Each shelf tile's "On iPad ✓" / "Syncing to iPad…" / "Too big for the iPad" line (BookSyncModel.badge).
function ipadBookBadge(id) { return syncStatus && syncStatus.linked && syncStatus.books ? BookSyncModel.badge(syncStatus.books[id]) : ""; }
function renderShelfSync() {
  for (const tile of document.querySelectorAll("#listen-shelf-list .listen-book[data-id]")) {
    const text = ipadBookBadge(tile.dataset.id);
    let line = tile.querySelector(".listen-book-sync");
    if (!text) { if (line) line.remove(); continue; }
    if (!line) { line = document.createElement("span"); line.className = "listen-book-sync"; tile.querySelector(".listen-book-open").append(line); }
    if (line.textContent !== text) line.textContent = text;
    line.classList.toggle("on", syncStatus.books[tile.dataset.id] === "on");
    line.classList.toggle("warn", ["too big", "failed"].includes(syncStatus.books[tile.dataset.id]));
  }
}
const syncAsk = (msg) => chrome.runtime.sendMessage({ type: "readerSync", ...msg }).catch(() => null);
function syncReply(reply, fallback = "") {
  if (reply && reply.status) { syncStatus = reply.status; }
  syncNote.textContent = reply ? (reply.ok ? reply.text || fallback : reply.error || "") : "iPad sync isn't available. Reload the extension.";
  renderSync();
}
// The panel opened: show the state, and pull if the last sync is a while ago.
async function refreshSync(pull = false) {
  const reply = await syncAsk({ op: "status", pull });
  if (reply && reply.status) { syncStatus = reply.status; renderSync(); }
}

async function saveSyncLink() {
  const link = syncLinkInput.value.trim();
  if (!link) { syncNote.textContent = "Paste the Reader link first."; return; }
  syncNote.textContent = "Checking the link…";
  const reply = await syncAsk({ op: "setLink", link });
  if (reply && reply.ok) syncLinkInput.value = "";
  syncReply(reply);
}
$("#listen-sync-save").addEventListener("click", saveSyncLink);
syncLinkInput.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  saveSyncLink();
});
syncLinkInput.addEventListener("input", renderSync);
$("#listen-sync-test").addEventListener("click", async () => { syncNote.textContent = "Testing…"; syncReply(await syncAsk({ op: "test", link: syncLinkInput.value.trim() })); });
$("#listen-sync-test2").addEventListener("click", async () => { syncNote.textContent = "Testing…"; syncReply(await syncAsk({ op: "test" })); });
$("#listen-sync-now").addEventListener("click", async () => { syncNote.textContent = ""; syncReply(await syncAsk({ op: "syncNow" })); });
$("#listen-sync-all").addEventListener("click", async () => {
  const reply = await syncAsk({ op: "sendAll" });
  if (reply && reply.ok) reply.text = reply.count ? `Sending ${reply.count} saved ${reply.count === 1 ? "article" : "articles"} to the iPad…` : "Every saved article is already on the iPad.";
  syncReply(reply);
});
$("#listen-sync-all-books").addEventListener("click", async () => {
  const reply = await syncAsk({ op: "sendAllBooks" });
  if (reply && reply.ok) reply.text = reply.count ? `Sending ${reply.count} ${reply.count === 1 ? "book" : "books"} to the iPad…` : "Every book on the shelf is already on the iPad.";
  syncReply(reply);
});
$("#listen-sync-unlink").addEventListener("click", async () => syncReply(await syncAsk({ op: "unlink" }), "Unlinked. Nothing more is sent to the iPad."));

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "readerSyncStatus" && msg.status) { syncStatus = msg.status; renderSync(); }
});
setInterval(() => { if (syncStatus && syncStatus.linked && !document.hidden) renderSync(); }, 30000); // "2 min ago" keeps up
renderSync();
refreshSync(true);
