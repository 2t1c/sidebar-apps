// Text recognition (OCR) in the sidebar: a PDF just added that needs it (scanned pages, or a broken text
// layer: OcrModel.needs) is recognised in the background by the worker (ocr-runner.js); its shelf tile
// shows how far it is ("Recognising text · page 120 of 300") with a Cancel button, and a scanned book
// not yet recognised gets a "Recognise text" button. The tiles are drawn by panel/listen.js; this only
// adds to them, whenever they're drawn again or the job's state changes.
// Loaded as a classic script after panel/books.js; files share one global scope.

let ocrStates = {};
let ocrScanned = new Set();

// After a PDF is added (panel/books.js): start recognising it when it needs it. Returns the line for the
// sidebar's status (empty when nothing needs saying).
async function ocrAfterAdd(id, book, lang) {
  const need = OcrModel.needs(book, lang);
  if (!need) return "";
  const reply = await chrome.runtime.sendMessage({ type: "ocr", op: "start", id, kind: need }).catch(() => null);
  if (reply && reply.ok) return need === "broken" ? "This PDF's text layer looks broken, so its text is being recognised again on this Mac." : "Its text is being recognised on this Mac (OCR); listening comes when that's done.";
  if (reply && reply.state && reply.state.status === "nohost") return OcrModel.label(reply.state);
  return "";
}

const ocrTileButton = (cls, label, icon, run) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.title = label;
  b.setAttribute("aria-label", label);
  b.innerHTML = icon;
  b.addEventListener("click", (event) => { event.stopPropagation(); run(); });
  return b;
};
const OCR_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><path d="M8 9h8M8 12h8M8 15h5"/></svg>';
const OCR_STOP = '<svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>';

function ocrStartFromTile(id) {
  chrome.runtime.sendMessage({ type: "ocr", op: "start", id }).then((reply) => {
    if (reply && !reply.ok && reply.error) toast(reply.error.length > 90 ? "Text recognition needs its helper: see the book's tile" : reply.error);
  }).catch(() => {});
}

function decorateOcrTiles() {
  for (const li of document.querySelectorAll("#listen-shelf-list .listen-book[data-id]")) {
    const id = li.dataset.id;
    const state = ocrStates[id] || null;
    li.querySelector(".listen-book-ocr")?.remove();
    li.querySelector(".listen-book-ocr-tool")?.remove();
    const active = OcrModel.active(state);
    const stuck = state && ["failed", "nohost"].includes(state.status);
    const tools = li.querySelector(".listen-book-tools");
    if (active || stuck) {
      const line = document.createElement("span");
      line.className = "listen-book-ocr" + (stuck ? " warn" : "");
      line.textContent = active ? OcrModel.label(state) : state.status === "nohost" ? "Text recognition needs its helper" : "Text recognition stopped";
      line.title = OcrModel.label(state);
      li.querySelector(".listen-book-open")?.append(line);
    }
    if (!tools) continue;
    if (active) tools.append(ocrTileButton("listen-book-ocr-tool", "Cancel text recognition", OCR_STOP, () => chrome.runtime.sendMessage({ type: "ocr", op: "cancel", id }).catch(() => {})));
    else if (stuck || (ocrScanned.has(id) && !(state && state.status === "done"))) tools.append(ocrTileButton("listen-book-ocr-tool", "Recognise text (OCR)", OCR_ICON, () => ocrStartFromTile(id)));
  }
}

async function loadOcrStates() {
  const data = await chrome.storage.local.get([OcrModel.STATE_KEY, ListenModel.QUEUE_KEY]).catch(() => ({}));
  ocrStates = data[OcrModel.STATE_KEY] || {};
  ocrScanned = new Set((data[ListenModel.QUEUE_KEY] || []).filter((q) => q.scanned).map((q) => q.id));
  decorateOcrTiles();
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[OcrModel.STATE_KEY]) ocrStates = changes[OcrModel.STATE_KEY].newValue || {};
  if (changes[ListenModel.QUEUE_KEY]) ocrScanned = new Set((changes[ListenModel.QUEUE_KEY].newValue || []).filter((q) => q.scanned).map((q) => q.id));
  if (changes[OcrModel.STATE_KEY] || changes[ListenModel.QUEUE_KEY]) queueMicrotask(decorateOcrTiles);
});
// The shelf's tiles are drawn again now and then (panel/listen.js): add to the new ones.
new MutationObserver(() => decorateOcrTiles()).observe($("#listen-shelf-list"), { childList: true });
chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === "bookTextReplaced") toast("Text recognised: the book can be read aloud now"); });
loadOcrStates();
