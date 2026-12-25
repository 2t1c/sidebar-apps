// The library (covers, progress, continue reading, adding books), the saved web articles under
// "Articles", and "Saved on this iPad".
const Library = (() => {
  const $ = (sel) => document.querySelector(sel);
  let metas = [], articleMetas = [];
  let urls = [];
  let busy = false;

  function status(text) { $("#lib-status").textContent = text || ""; }
  function message(text) { $("#lib-message").textContent = text || ""; $("#lib-message").hidden = !text; }
  const pctOf = (meta) => {
    const p = SyncModel.value(Net.state(meta.id), "progress", null);
    if (!p || !meta.lengths) return null;
    return ListenModel.progress({ lengths: meta.lengths, skips: meta.skips || [], index: p.index, charIndex: p.charIndex, status: "next" });
  };

  async function coverUrl(meta) {
    if (!meta.cover) return "";
    const blob = await BookStore.image(meta.id, meta.cover).catch(() => null);
    if (blob) { const u = URL.createObjectURL(blob); urls.push(u); return u; }
    return Net.online ? `api/books/${meta.id}/image?path=${encodeURIComponent(meta.cover)}` : "";
  }

  async function card(meta, local) {
    const li = document.createElement("li");
    li.className = "book";
    li.dataset.id = meta.id;
    const open = document.createElement("button");
    open.type = "button";
    open.className = "book-open";
    const cover = document.createElement("div");
    cover.className = "book-cover";
    const src = await coverUrl(meta);
    if (src) { const img = document.createElement("img"); img.src = src; img.alt = ""; img.loading = "lazy"; cover.append(img); }
    else { const t = document.createElement("span"); t.textContent = meta.title; cover.append(t); }
    const title = document.createElement("span");
    title.className = "book-title";
    title.textContent = meta.title;
    const by = document.createElement("span");
    by.className = "book-author";
    by.textContent = meta.author || "";
    const line = document.createElement("small");
    line.className = "book-line";
    const p = pctOf(meta);
    line.textContent = [p && p.started ? `${p.pct}%` : "", local ? `On ${Device.here}` : "Not downloaded"].filter(Boolean).join(" · ");
    if (p && p.started) { const bar = document.createElement("span"); bar.className = "book-progress"; bar.style.setProperty("--pct", `${p.pct}%`); cover.append(bar); }
    open.append(cover, title, by, line);
    open.addEventListener("click", () => openBook(meta, li));
    const more = document.createElement("button");
    more.type = "button";
    more.className = "book-more";
    more.setAttribute("aria-label", `Options for ${meta.title}`);
    more.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>';
    more.addEventListener("click", async () => {
      const pick = await bookOptions(meta);
      if (pick === "archive") { Net.change(meta.id, "archived", !isArchived(meta)); toast(isArchived(meta) ? "Archived" : "Back in your books"); render(); }
      if (pick === "delete" && await confirmBox(`Delete “${meta.title}” from your library? It goes from the server, every device's list and its saved audio. Your place and bookmarks go too.`, "Delete")) {
        try { await Net.removeFromServer(meta.id); await BookStore.remove(meta.id).catch(() => {}); await SavedAudio.removeBook(meta.id); render(); }
        catch (error) { toast(Net.unreachable(error) ? "Connect to the internet to delete books." : error.message); }
      }
    });
    li.append(open, more);
    return li;
  }

  // ── Archived books: off the library's grid into the Archived fold, here and in the extension
  // ("archived" syncs like the place: the newest change wins). Nothing is deleted. ──
  const isArchived = (meta) => SyncModel.value(Net.state(meta.id), "archived", false) === true;
  // The ⋯ button's box → "archive" | "delete" | "".
  function bookOptions(meta) {
    const box = $("#book-options");
    $("#book-options-title").textContent = meta.title;
    $("#book-options-archive").textContent = isArchived(meta) ? "Unarchive" : "Archive";
    box.hidden = false;
    return new Promise((resolve) => {
      for (const [id, value] of [["archive", "archive"], ["delete", "delete"], ["cancel", ""]]) $(`#book-options-${id}`).onclick = () => { box.hidden = true; resolve(value); };
    });
  }

  // ── Articles: one row each (site, title, read and listen time, whether it's on this iPad) ──
  async function articleRow(meta) {
    const li = document.createElement("li");
    li.className = "article";
    li.dataset.id = meta.id;
    const record = await Net.local(meta.id);
    const keys = record ? Object.keys(await BookStore.images(meta.id).catch(() => ({}))) : [];
    const ready = !!record && ArticleModel.offlineReady(meta, keys);
    const open = document.createElement("button");
    open.type = "button";
    open.className = "article-open";
    const site = document.createElement("small");
    site.className = "article-site";
    site.textContent = ArticleModel.metaLine(meta) || meta.site || "";
    const title = document.createElement("span");
    title.className = "article-title";
    title.textContent = meta.title;
    const line = document.createElement("small");
    line.className = "book-line";
    const p = pctOf(meta);
    const listen = Math.max(60, ListenModel.secondsFor(meta.chars || 0, 1));
    line.textContent = [`${ArticleModel.readMinutes(meta.words)} min read`, `${ListenModel.formatLeft(listen)} listen`, p && p.started ? `${p.pct}%` : "", ready ? `On ${Device.here}` : record ? `On ${Device.here}, some pictures missing` : "Not downloaded"].filter(Boolean).join(" · ");
    open.append(site, title, line);
    if (p && p.started) { const bar = document.createElement("span"); bar.className = "book-progress"; bar.style.setProperty("--pct", `${p.pct}%`); open.append(bar); }
    open.addEventListener("click", () => openBook(meta, li));
    const more = document.createElement("button");
    more.type = "button";
    more.className = "book-more";
    more.setAttribute("aria-label", `Options for ${meta.title}`);
    more.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>';
    more.addEventListener("click", async () => {
      if (await confirmBox(`Delete “${meta.title}” from your library? It goes from the server and every device, with its place, bookmarks and highlights.`, "Delete")) {
        try { await Net.removeArticle(meta.id); await BookStore.remove(meta.id).catch(() => {}); render(); }
        catch (error) { toast(Net.unreachable(error) ? "Connect to the internet to delete articles." : error.message); }
      }
    });
    li.append(open, more);
    return li;
  }

  const routeOf = (meta) => (meta.kind === "web" ? `#/article/${meta.id}` : `#/book/${meta.id}`);
  async function openBook(meta, li) {
    if (busy) return;
    const web = meta.kind === "web";
    const have = web ? await Net.local(meta.id) : null;
    // An article is fetched again when the extension sent a newer copy, a book when its text is newer
    // there (if there's a connection).
    const needed = web ? !have || (Net.online && !(await Net.articleFresh(meta))) : !(await Net.local(meta.id)) || (Net.online && !(await Net.bookFresh(meta)));
    if (needed) {
      if (!Net.online) { toast(`Connect to the internet to download this ${web ? "article" : "book"}.`); return; }
      busy = true;
      li.classList.add("loading");
      const line = li.querySelector(".book-line");
      try { await Net.download(meta, (text) => { line.textContent = text; }); }
      catch (error) { toast(Net.unreachable(error) ? `Connect to the internet to download this ${web ? "article" : "book"}.` : error.message); busy = false; li.classList.remove("loading"); return; }
      busy = false;
      li.classList.remove("loading");
    }
    location.hash = routeOf(meta);
  }

  async function render() {
    for (const u of urls) URL.revokeObjectURL(u);
    urls = [];
    let result;
    try { result = await Net.books(); } catch (error) { message(error.message); result = { books: Net.cachedBooks(), offline: false }; }
    metas = result.books;
    articleMetas = result.articles || [];
    status(result.offline ? "Offline" : "");
    $("#lib-add").hidden = result.offline;
    const localIds = new Set(await BookStore.ids().catch(() => []));
    // Offline, only books and articles on this device can be opened.
    const shown = result.offline ? metas.filter((m) => localIds.has(m.id)) : metas;
    const shownArticles = result.offline ? articleMetas.filter((m) => localIds.has(m.id)) : articleMetas;
    $("#lib-empty").hidden = shown.length > 0 || shownArticles.length > 0;
    const archived = shown.filter(isArchived).sort((a, b) => Net.state(b.id).archived.updatedAt - Net.state(a.id).archived.updatedAt);
    const books = shown.filter((m) => !isArchived(m));
    const cards = (list) => Promise.all(list.map((m) => card(m, localIds.has(m.id))));
    $("#lib-grid").replaceChildren(...(await cards(books)));
    $("#lib-archived-grid").replaceChildren(...(await cards(archived)));
    $("#lib-archived").hidden = !archived.length;
    $("#lib-archived-head").textContent = `Archived · ${archived.length}`;
    $("#lib-books-head").hidden = !books.length || !shownArticles.length;
    $("#lib-articles-wrap").hidden = !shownArticles.length;
    $("#lib-articles").replaceChildren(...(await Promise.all(shownArticles.map((m) => articleRow(m)))));
    // Continue reading: the book or article you moved in most recently, on any device.
    const recent = [...books, ...shownArticles].map((m) => ({ m, at: (Net.state(m.id).progress || {}).updatedAt || 0 })).filter((x) => x.at).sort((a, b) => b.at - a.at)[0];
    const box = $("#lib-continue");
    box.hidden = !recent;
    if (recent) {
      const p = pctOf(recent.m);
      const chapter = ListenModel.sectionAt(recent.m.toc || [], SyncModel.value(Net.state(recent.m.id), "progress", { index: 0 }).index);
      box.replaceChildren();
      const label = document.createElement("span");
      label.className = "continue-label";
      label.textContent = "Continue reading";
      const title = document.createElement("strong");
      title.textContent = recent.m.title;
      const where = document.createElement("small");
      where.textContent = [chapter && chapter.title, p && `${p.pct}%`, p && `${ListenModel.formatLeft(p.left)} left`].filter(Boolean).join(" · ");
      const go = document.createElement("button");
      go.type = "button";
      go.className = "pill-btn accent";
      go.textContent = "Continue";
      go.addEventListener("click", () => openBook(recent.m, $(`#lib-grid [data-id="${recent.m.id}"], #lib-articles [data-id="${recent.m.id}"]`) || document.createElement("li")));
      const text = document.createElement("div");
      text.append(label, title, where);
      box.append(text, go);
    }
  }

  // Adding books: upload, read here, keep here. One book opens; several are added one after another,
  // then one line says how it went (naming the ones that couldn't be added), and nothing opens.
  $("#lib-add").addEventListener("click", () => $("#lib-file").click());
  $("#lib-file").addEventListener("change", async () => {
    const files = [...($("#lib-file").files || [])];
    $("#lib-file").value = "";
    if (!files.length || busy) return;
    if (files.length > 1) { addBooks(files); return; }
    const file = files[0];
    busy = true;
    message("");
    try {
      const { meta, existing } = await Net.upload(file, (text) => status(text));
      status("");
      toast(existing ? `Already in your library: ${meta.title}` : `Added: ${meta.title}`);
      busy = false;
      await render();
      location.hash = `#/book/${meta.id}`;
    } catch (error) {
      status("");
      message(Net.unreachable(error) ? "Connect to the internet to add books." : error.message);
    } finally { busy = false; }
  });

  async function addBooks(files) {
    busy = true;
    $("#lib-add").disabled = true;
    message("");
    const added = [], had = [], failed = [];
    for (const [i, file] of files.entries()) {
      const at = `${i + 1} of ${files.length}`;
      status(`Adding ${at}: ${file.name}`);
      try {
        const { meta, existing } = await Net.upload(file, (text) => status(`${at} · ${text}`));
        (existing ? had : added).push(meta.title);
      } catch (error) { failed.push(`${file.name} (${Net.unreachable(error) ? "no connection" : String(error.message || "couldn't open").replace(/\.$/, "")})`); }
    }
    busy = false;
    $("#lib-add").disabled = false;
    status("");
    const parts = [];
    if (added.length) parts.push(`Added ${added.length} ${added.length === 1 ? "book" : "books"}`);
    if (had.length) parts.push(`${had.length} already in your library`);
    if (failed.length) parts.push(`Couldn't add ${failed.length}: ${failed.join(", ")}`);
    await render();
    if (failed.length) message(parts.join(" · ")); else toast(parts.join(" · "));
  }

  // ── Saved on this iPad ──
  async function renderSaved() {
    const ids = await BookStore.ids().catch(() => []);
    const known = new Map([...Net.cachedBooks(), ...Net.cachedArticles(), ...metas, ...articleMetas].map((m) => [m.id, m]));
    const rows = [];
    let total = 0;
    for (const bookId of ids) {
      const record = await BookStore.get(bookId).catch(() => null);
      if (!record) continue;
      const imgs = await BookStore.images(bookId).catch(() => ({}));
      const textBytes = (record.paragraphs || []).reduce((n, p) => n + p.length, 0);
      const imageBytes = Object.values(imgs).reduce((n, b) => n + (b.size || 0), 0);
      const audio = SavedAudio.forBook(bookId);
      const audioBytes = audio.reduce((n, e) => n + e.bytes, 0);
      total += textBytes + imageBytes + audioBytes;
      const title = `${(known.get(bookId) || record).title || "Untitled"}${record.kind === "web" ? " (article)" : ""}`;
      const li = document.createElement("li");
      const head = document.createElement("div");
      head.className = "saved-head";
      const name = document.createElement("strong");
      name.textContent = title;
      const size = document.createElement("small");
      size.textContent = `Text and pictures · ${formatBytes(textBytes + imageBytes)}`;
      const del = document.createElement("button");
      del.type = "button";
      del.className = "pill-btn";
      del.textContent = `Remove from ${Device.here}`;
      del.addEventListener("click", async () => {
        if (!(await confirmBox(`Remove “${title}” from ${Device.here}? It stays in your library and can be downloaded again.`, "Remove"))) return;
        await BookStore.remove(bookId); await SavedAudio.removeBook(bookId); renderSaved();
      });
      head.append(name, size, del);
      li.append(head);
      if (audio.length) {
        const list = document.createElement("ul");
        list.className = "saved-audio";
        for (const e of audio) {
          const row = document.createElement("li");
          const t = document.createElement("span");
          t.textContent = `${e.title} · ${formatBytes(e.bytes)}`;
          const x = document.createElement("button");
          x.type = "button";
          x.className = "pill-btn";
          x.textContent = "Remove";
          x.addEventListener("click", async () => { await SavedAudio.remove(e); renderSaved(); });
          row.append(t, x);
          list.append(row);
        }
        li.append(list);
      }
      rows.push(li);
    }
    $("#saved-list").replaceChildren(...rows);
    let line = rows.length ? `${rows.length} ${rows.length === 1 ? "book" : "books"} · ${formatBytes(total)}` : `Nothing saved on ${Device.here} yet. Books and articles you open are saved automatically.`;
    if (navigator.storage && navigator.storage.estimate) {
      try { const e = await navigator.storage.estimate(); if (e.quota) line += ` · ${formatBytes(e.quota - e.usage)} free for the app`; } catch {}
    }
    $("#saved-total").textContent = line;
  }
  $("#lib-saved").addEventListener("click", () => { location.hash = "#/saved"; });
  $("#saved-back").addEventListener("click", () => { location.hash = "#/"; });

  const all = () => [...metas, ...articleMetas, ...Net.cachedBooks(), ...Net.cachedArticles()];
  return { render, renderSaved, meta: (bookId) => all().find((m) => m.id === bookId) || null };
})();
