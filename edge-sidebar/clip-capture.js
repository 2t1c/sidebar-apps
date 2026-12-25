// Records what you copy on web pages — with the page it came from — for the
// sidebar clipboard. Runs in every frame, including apps inside the sidebar.
(function () {
  if (window.__sidebarClipCapture) return;
  window.__sidebarClipCapture = true;

  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; } };
  let lastText = "", lastAt = 0, pending = null;

  function send(text) {
    text = String(text || "");
    if (!text.trim() || !alive()) return;
    const now = Date.now();
    if (text === lastText && now - lastAt < 1500) return;   // copy event + copy button can both fire
    lastText = text; lastAt = now;
    try {
      chrome.runtime.sendMessage({
        type: "clipCapture",
        text,
        source: { url: location.href, title: document.title }
      }).catch(() => {});
    } catch {}
  }

  function inPasswordField() {
    const a = document.activeElement;
    return !!(a && a.tagName === "INPUT" && String(a.type).toLowerCase() === "password");
  }

  function selectedText() {
    const a = document.activeElement;
    if (a && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && /^(text|search|url|email|tel|)$/i.test(a.type || "")))) {
      try { return a.value.substring(a.selectionStart, a.selectionEnd); } catch {}
    }
    return String(window.getSelection ? window.getSelection() : "");
  }

  // Capture phase: remember the selection in case the page stops the event.
  function early() {
    if (inPasswordField()) { pending = null; return; }
    pending = selectedText();
    setTimeout(() => { if (pending !== null) send(pending); pending = null; }, 0);
  }

  // Bubble phase: runs after the page's own handlers, so if the page put its
  // own text on the clipboard (setData), that is what gets recorded.
  function late(e) {
    if (inPasswordField()) { pending = null; return; }
    let text = "";
    try { text = e.clipboardData ? e.clipboardData.getData("text/plain") : ""; } catch {}
    pending = null;
    send(text || selectedText());
  }

  document.addEventListener("copy", early, true);
  document.addEventListener("cut", early, true);
  window.addEventListener("copy", late);
  window.addEventListener("cut", late);

  // "Copy" buttons that call navigator.clipboard.writeText (see clip-shim.js)
  window.addEventListener("__sidebar_clip", (e) => {
    if (e && typeof e.detail === "string") send(e.detail);
  });
})();
