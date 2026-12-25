// Reader: click a picture (or press Enter on it) to see it large. It fits the window; a click, or + and −,
// zooms to its own size, where dragging, scrolling or the arrow keys move around a big map or chart.
// Esc, ✕ or a click beside the picture closes it; focus goes back to a picture opened by key. Ornaments aren't
// clickable (ReaderPictureModel.worth). A modal <dialog> over the page, so the book behind it is out of
// reach: this file is loaded before reader.js, and while it is open no key gets to the Reader's shortcuts.
// Nothing in the text changes, so the page, your place and Listen stay as they are.
(() => {
  const M = ReaderPictureModel;
  const $ = (s) => document.querySelector(s);
  const textEl = $("#reader-text"), box = $("#reader-picture"), stage = $("#reader-picture-stage"), img = $("#reader-picture-img"), zoomBtn = $("#reader-picture-zoom");
  let from = null;      // the picture opened: { src (its name in the book), el }
  let fitted = 1, scale = 1;
  const isOpen = () => box.open;
  const picOf = (el) => (el && el.closest ? el.closest(".reader-fig.zoomable img") : null);

  // A picture keeps the focus when its page is turned away; from there its keys are the book's again.
  function inSight(pic) {
    const v = $("#reader-pages").getBoundingClientRect();
    return [...pic.getClientRects()].some((r) => r.right > Math.max(0, v.left) && r.left < Math.min(innerWidth, v.right) && r.bottom > 0 && r.top < innerHeight);
  }

  // Once a picture has its size, it becomes a button (unless it is an ornament).
  textEl.addEventListener("load", (event) => {
    const pic = event.target, fig = pic.closest && pic.closest(".reader-fig");
    if (!fig || !M.worth(pic.naturalWidth, pic.naturalHeight)) return;
    fig.classList.add("zoomable");
    pic.tabIndex = 0;
    pic.setAttribute("role", "button");
    pic.setAttribute("aria-haspopup", "dialog");
    pic.setAttribute("aria-label", `Enlarge picture${pic.alt ? `: ${pic.alt}` : ""}`);
  }, true);

  const pad = (size, room) => Math.max(0, (room - size) / 2);
  function setScale(next, x = stage.clientWidth / 2, y = stage.clientHeight / 2) {
    const was = scale, w = img.naturalWidth || 1, h = img.naturalHeight || 1, cw = stage.clientWidth, ch = stage.clientHeight;
    const left = stage.scrollLeft, top = stage.scrollTop;
    scale = M.clamp(next, fitted);
    img.style.width = `${w * scale}px`;
    img.style.height = `${h * scale}px`;
    stage.scrollLeft = M.keep(x, left, was, scale, pad(w * was, cw), pad(w * scale, cw));
    stage.scrollTop = M.keep(y, top, was, scale, pad(h * was, ch), pad(h * scale, ch));
    const big = scale > fitted * 1.01;
    box.classList.toggle("zoomed", big);
    zoomBtn.textContent = big ? "Fit" : "Zoom in";
    zoomBtn.setAttribute("aria-label", big ? "Fit the window" : "Zoom in");
  }
  function refit() {
    const stay = scale > fitted * 1.01;
    fitted = M.fit(img.naturalWidth, img.naturalHeight, stage.clientWidth, stage.clientHeight);
    setScale(stay ? scale : fitted);
  }
  const toggleZoom = (x, y) => setScale(scale > fitted * 1.01 ? fitted : M.zoomed(fitted), x, y);

  function open(pic, key = false) {
    const fig = pic.closest("figure");
    let after = fig.nextElementSibling;
    if (after && !after.dataset.i) after = null;
    from = { src: fig.dataset.fig, el: pic, key };
    if (window.ReaderHost) ReaderHost.hidePopups();
    img.src = pic.src;
    img.alt = pic.alt;
    const text = M.caption(pic.alt, after && after.textContent), cap = $("#reader-picture-caption");
    cap.textContent = text;
    cap.hidden = !text;
    box.setAttribute("aria-label", text ? `Picture: ${text.slice(0, 120)}` : "Picture");
    scale = fitted = 1;
    box.showModal();
    img.decode().catch(() => {}).then(() => { if (isOpen()) refit(); });
    stage.focus({ preventScroll: true });
  }
  function close() {
    if (!isOpen()) return;
    box.close();
    // Opened with a click: the keys belong to the book again (Space is Listen's).
    if (!from.key) { if (picOf(document.activeElement)) document.activeElement.blur(); return; }
    // The same picture, also when its page was laid out again meanwhile.
    const el = from.el.isConnected ? from.el : [...textEl.querySelectorAll(".reader-fig.zoomable")].filter((f) => f.dataset.fig === from.src).map((f) => f.querySelector("img"))[0];
    if (el) el.focus({ preventScroll: true });
  }

  textEl.addEventListener("click", (event) => { const pic = picOf(event.target); if (pic) open(pic, !event.detail); });
  $("#reader-picture-close").addEventListener("click", close);
  zoomBtn.addEventListener("click", () => toggleZoom());
  box.addEventListener("cancel", (event) => { event.preventDefault(); close(); });

  // Drag to move around when zoomed; a click on the picture zooms, a click beside it closes.
  let drag = null, dragged = false;
  stage.addEventListener("pointerdown", (event) => {
    dragged = false;
    if (event.button || event.pointerType === "touch" || !box.classList.contains("zoomed") || event.target !== img) return; // touch scrolls by itself
    drag = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    stage.setPointerCapture(event.pointerId);
  });
  stage.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) dragged = true;
    if (dragged) { stage.scrollLeft = drag.left - dx; stage.scrollTop = drag.top - dy; }
  });
  for (const type of ["pointerup", "pointercancel"]) stage.addEventListener(type, () => { drag = null; });
  box.addEventListener("click", (event) => {
    if (dragged) { dragged = false; return; }
    if (event.target.closest(".reader-picture-bar, #reader-picture-caption")) return;
    const r = img.getBoundingClientRect(), v = stage.getBoundingClientRect();
    const on = event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
    if (on) toggleZoom(event.clientX - v.left, event.clientY - v.top); else close();
  });
  // ⌘ or Ctrl with the wheel, and a trackpad pinch, zoom around the pointer.
  box.addEventListener("wheel", (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const v = stage.getBoundingClientRect();
    setScale(scale * Math.max(0.8, Math.min(1.25, Math.exp(-event.deltaY * 0.01))), event.clientX - v.left, event.clientY - v.top);
  }, { passive: false });
  addEventListener("resize", () => { if (isOpen()) refit(); });

  addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) { if (isOpen()) event.stopImmediatePropagation(); return; }
    const press = event.key === "Enter" || event.key === " ";
    if (!isOpen()) {
      const pic = press && !event.metaKey && !event.ctrlKey && !event.altKey ? picOf(event.target) : null;
      if (pic && inSight(pic)) { event.preventDefault(); event.stopImmediatePropagation(); if (!event.repeat) open(pic, true); }
      return;
    }
    event.stopImmediatePropagation(); // the book behind never hears it
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key === "+" || event.key === "=") setScale(scale * 1.5);
    else if (event.key === "-") setScale(scale / 1.5);
    else if (event.key === "0") setScale(fitted);
    else if (press && event.target === stage) toggleZoom();
    else if (event.key === " " || event.key === "Enter" || event.key === "Tab") return; // a button's own press; Tab stays inside (modal)
    else if (/^Arrow/.test(event.key)) stage.scrollBy({ left: { ArrowLeft: -80, ArrowRight: 80 }[event.key] || 0, top: { ArrowUp: -80, ArrowDown: 80 }[event.key] || 0 });
    else if (event.key === "PageDown" || event.key === "PageUp") stage.scrollBy({ top: (event.key === "PageDown" ? 0.9 : -0.9) * stage.clientHeight });
    else return;
    event.preventDefault();
  }, true);
})();
