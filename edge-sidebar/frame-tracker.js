// Runs inside every sub-frame so the side panel can remember where you were
// inside an embedded app (a specific draft, video, or document) and return you
// there after the panel is closed and reopened.
//
// The panel's document is destroyed when it closes, taking its iframes with it,
// so live state can't survive — but the URL can.
//
// It never volunteers anything: it answers only a ping from our own panel, and
// only when the asker's origin is this extension.
(function () {
  if (window.top === window.self) return; // sub-frames only

  window.addEventListener("message", (e) => {
    const d = e.data;
    if (!d || d.__sidebarApps !== "ping") return;
    if (typeof e.origin !== "string" || !e.origin.startsWith("chrome-extension://")) return;
    try {
      e.source.postMessage(
        { __sidebarApps: "url", key: d.key, href: location.href },
        e.origin
      );
    } catch {}
  });
})();
