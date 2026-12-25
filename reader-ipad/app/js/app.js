// Starts the app: the offline worker, then the view for the address (#/, #/book/<id>,
// #/article/<id>, #/saved).
(() => {
  const views = { library: document.getElementById("library-view"), saved: document.getElementById("saved-view") };
  // Service workers need a secure page (https, or localhost). Over plain http on Wi-Fi the app still
  // works, just not offline.
  if ("serviceWorker" in navigator && isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});

  for (const el of document.querySelectorAll("[data-device]")) el.textContent = Device.here;
  for (const el of document.querySelectorAll("[data-system]")) el.textContent = Device.system;

  async function route() {
    const hash = location.hash || "#/";
    const book = /^#\/book\/(b[0-9a-f]{16})$/.exec(hash) || /^#\/article\/([A-Za-z0-9_-]{4,64})$/.exec(hash);
    if (book) {
      views.library.hidden = views.saved.hidden = true;
      const meta = Library.meta(book[1]) || (await BookStore.get(book[1]).catch(() => null)) || { id: book[1], title: "Book" };
      if (Reader.id !== book[1]) await Reader.open(book[1], { id: meta.id, title: meta.title, author: meta.author || "" }, () => { location.hash = "#/"; });
      return;
    }
    Reader.close();
    document.title = "Reader";
    views.saved.hidden = hash !== "#/saved";
    views.library.hidden = hash === "#/saved";
    if (hash === "#/saved") Library.renderSaved(); else Library.render();
  }
  addEventListener("hashchange", route);
  Net.on((what) => { if (what === "synced" && !document.getElementById("library-view").hidden) Library.render(); });
  SavedAudio.check().catch(() => {});
  Net.flush();
  route();
})();
