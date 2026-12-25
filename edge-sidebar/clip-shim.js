// Runs in the page's own world so copy buttons that use the async Clipboard
// API (X's "Copy link", ChatGPT's copy button…) are noticed. It only announces
// the text the page itself is writing; clip-capture.js picks it up.
(function () {
  try {
    const cb = navigator.clipboard;
    if (!cb || cb.__sidebarWrapped) return;
    const fire = (t) => {
      try { window.dispatchEvent(new CustomEvent("__sidebar_clip", { detail: String(t) })); } catch {}
    };
    if (typeof cb.writeText === "function") {
      const orig = cb.writeText;
      cb.writeText = function (text) { fire(text); return orig.apply(this, arguments); };
    }
    if (typeof cb.write === "function") {
      const origWrite = cb.write;
      cb.write = function (items) {
        try {
          for (const it of items || []) {
            if (it && it.types && it.types.includes("text/plain")) {
              it.getType("text/plain").then((b) => b.text()).then(fire).catch(() => {});
            }
          }
        } catch {}
        return origWrite.apply(this, arguments);
      };
    }
    Object.defineProperty(cb, "__sidebarWrapped", { value: true });
  } catch {}
})();
