// Reader: a PDF book's own pages (the "PDF pages" view), drawn with the vendored pdf.js. Each page is a
// canvas, a text layer (pdf.js TextLayer: the page's text, transparent, over the picture, for selection,
// find, Listen's sentence and word, and your highlights) and its links. Only pages near the screen
// exist: canvases for the rows on screen and one either side, text layers a little further, empty space
// for the rest; so a 500-page book scrolls smoothly in bounded memory. Rows are one page, or a two-page
// spread in the Reader's pages layout; fit (width, or the whole spread) times zoom.
// Places in the book's paragraphs and on the pages map both ways through the book's PDF map
// (PdfViewModel). reader.js owns everything else (Listen, highlights, bookmarks, contents) and asks
// this view for ranges, places and turns. A book whose text was recognised (OCR, ocr-runner.js) has
// its own text layer instead of pdf.js's: the recognised lines, laid where they are on the page.
const ReaderPdf = (() => {
  const GAP = 16, PAD = 16;
  const DRAW_MARGIN = 1, TEXT_MARGIN = 3; // rows either side of the screen with a canvas / a text layer

  function create(host) {
    const el = host.el;                      // the scroller
    const doc = document.createElement("div"); // the whole document's size; pages sit in it
    doc.className = "reader-pdf-doc";
    el.replaceChildren(doc);
    let pdf = null, map = null, idx = {}, sizes = [];
    let lay = null, paged = false, zoom = 1;
    const shells = new Map(); // page → { n, el, canvas, drawn, task, text, textLayer, divs, tops, links, page }
    let drawRows = [0, -1], textRows = [0, -1], order = [];
    let pending = null;       // a place to bring into view once its page's text is there
    let quietUntil = 0, quietTimer = null;
    let closed = false;
    const pins = new Set();   // pages kept with their text even off screen (the one being read)

    // ── Opening ──
    async function open(blob, storedMap, at, isPaged) {
      paged = isPaged;
      pdf = await PdfExtract.open(new Uint8Array(await blob.arrayBuffer()), true);
      if (closed) { pdf.destroy(); return false; }
      map = storedMap;
      if (!map || map.v !== PdfViewModel.VERSION || map.pages !== pdf.numPages || !Array.isArray(map.sizes)) {
        map = await host.makeMap(pdf);
        if (!map || closed) return false;
      }
      sizes = map.sizes;
      idx = PdfViewModel.pageIndex(map);
      relayout(null);
      if (at) placeAt(at); else el.scrollTop = 0;
      update();
      return true;
    }
    function close() {
      closed = true;
      clearTimeout(quietTimer);
      for (const s of shells.values()) dropShell(s);
      shells.clear();
      if (pdf) Promise.resolve(pdf.destroy()).catch(() => {});
      pdf = null;
      el.replaceChildren();
    }

    // ── Layout ──
    function geometry() {
      const cols = paged && el.clientWidth >= 900 ? 2 : 1;
      return PdfViewModel.layout({ sizes, cols, width: el.clientWidth, height: el.clientHeight, zoom, fit: paged ? "page" : "width", gap: GAP, pad: PAD });
    }
    // Lay out again (zoom, resize, layout); `anchor` keeps a point where it was ({ page, share } or
    // a zoom anchor { page, viewX, viewY, box }).
    function relayout(anchor = snapshot()) {
      const old = lay;
      lay = geometry();
      doc.style.width = `${lay.width}px`;
      doc.style.height = `${lay.height}px`;
      for (const s of shells.values()) placeShell(s);
      if (anchor && anchor.box && old) {
        const next = PdfViewModel.zoomScroll(anchor.box, lay.boxes[anchor.page], anchor.viewX, anchor.viewY, el.scrollLeft, el.scrollTop);
        el.scrollLeft = next.left; el.scrollTop = next.top;
      } else if (anchor && Number.isFinite(anchor.page)) goPage(anchor.page, anchor.share);
      update();
    }
    function placeShell(s) {
      const box = lay.boxes[s.n];
      Object.assign(s.el.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
      s.el.style.setProperty("--scale-factor", String(lay.scale));
    }
    function setPaged(next) { if (next === paged) return; paged = next; relayout(); }

    // ── Which pages exist ──
    let ticking = false;
    el.addEventListener("scroll", () => {
      if (!ticking) { ticking = true; requestAnimationFrame(() => { ticking = false; if (!closed) { update(); host.onScrolled(); } }); }
    }, { passive: true });
    function update() {
      if (!lay || !pdf) return;
      const [a, b] = PdfViewModel.visibleRows(lay.rows, el.scrollTop, el.clientHeight, 0);
      drawRows = [a - DRAW_MARGIN, b + DRAW_MARGIN];
      textRows = [a - TEXT_MARGIN, b + TEXT_MARGIN];
      const want = new Set(pins);
      for (let r = Math.max(0, textRows[0]); r <= Math.min(lay.rows.length - 1, textRows[1]); r++) for (const n of lay.rows[r].pages) want.add(n);
      for (const [n, s] of shells) if (!want.has(n)) { dropShell(s); shells.delete(n); }
      const mid = el.scrollTop + el.clientHeight / 2;
      order = [...want].sort((x, y) => Math.abs(lay.boxes[x].top + lay.boxes[x].height / 2 - mid) - Math.abs(lay.boxes[y].top + lay.boxes[y].height / 2 - mid));
      for (const n of order) {
        let s = shells.get(n);
        if (!s) { s = makeShell(n); shells.set(n, s); }
        if (!drawn(n) && s.canvas) dropCanvas(s);
      }
      pump();
    }
    const rowOf = (n) => Math.floor(n / lay.cols);
    const drawn = (n) => { const r = rowOf(n); return r >= drawRows[0] && r <= drawRows[1]; };

    function makeShell(n) {
      const page = document.createElement("div");
      page.className = "reader-pdf-page";
      page.dataset.page = String(n);
      page.setAttribute("aria-label", `Page ${n + 1}`);
      const s = { n, el: page, canvas: null, drawn: 0, task: null, text: null, textLayer: null, divs: null, tops: null, links: null, page: null, busy: false };
      placeShell(s);
      doc.append(page);
      return s;
    }
    function dropCanvas(s) {
      if (s.task) { s.task.cancel(); s.task = null; }
      if (s.canvas) { s.canvas.width = s.canvas.height = 0; s.canvas.remove(); s.canvas = null; }
      s.drawn = 0;
    }
    function dropShell(s) {
      dropCanvas(s);
      if (s.rendering) { try { s.rendering.cancel(); } catch {} }
      s.el.remove();
      s.dead = true;
      if (s.page) { try { s.page.cleanup(); } catch {} }
    }

    // ── Drawing, one job at a time: canvases on screen first (nearest the middle), then text ──
    let pumping = false;
    async function pump() {
      if (pumping || !pdf) return;
      pumping = true;
      try {
        for (let job = nextJob(); job && !closed; job = nextJob()) await job().catch((error) => { if (!closed && !/cancel/i.test(String(error && (error.name || error.message)))) console.warn("Reader: page", error); });
      } finally { pumping = false; }
    }
    function nextJob() {
      const quiet = Date.now() >= quietUntil;
      for (const n of order) {
        const s = shells.get(n);
        if (!s || s.busy) continue;
        if (drawn(n) && s.drawn !== lay.scale && (quiet || !s.drawn)) return () => draw(s);
      }
      for (const n of order) {
        const s = shells.get(n);
        if (s && !s.busy && !s.text) return () => buildText(s);
      }
      return null;
    }
    async function pageOf(s) { s.page ||= await pdf.getPage(s.n + 1); return s.page; }
    async function draw(s) {
      s.busy = true;
      try {
        const page = await pageOf(s);
        if (s.dead) return;
        const scale = lay.scale;
        const viewport = page.getViewport({ scale });
        const size = PdfViewModel.canvasSize(viewport.width, viewport.height, devicePixelRatio || 1);
        const canvas = document.createElement("canvas");
        canvas.className = "reader-pdf-canvas";
        canvas.width = size.width; canvas.height = size.height;
        const ctx = canvas.getContext("2d", { alpha: false });
        s.task = page.render({ canvasContext: ctx, viewport, transform: size.ratio === 1 ? null : [size.ratio, 0, 0, size.ratio, 0, 0] });
        await s.task.promise;
        s.task = null;
        if (s.dead || !drawn(s.n)) { canvas.width = canvas.height = 0; return; }
        // The new picture replaces the old one only once it's ready (no flash while zooming).
        if (s.canvas) { s.canvas.width = s.canvas.height = 0; s.canvas.replaceWith(canvas); } else s.el.prepend(canvas);
        s.canvas = canvas;
        s.drawn = scale;
      } finally { s.busy = false; }
    }
    async function buildText(s) {
      s.busy = true;
      try {
        const page = await pageOf(s);
        if (s.dead) return;
        const box = document.createElement("div");
        box.className = "textLayer";
        // A book whose text was recognised (OCR) has its own text layer: the recognised lines, where
        // they are on the page; the PDF's own text (none, or a broken one) isn't used.
        const ocr = map && map.ocr && Array.isArray(map.ocr.lines) ? map.ocr.lines : null;
        if (ocr) ocrLayer(box, ocr[s.n] || [], sizes[s.n] || [612, 792]);
        else {
          const pdfjs = await PdfExtract.lib();
          const content = await page.getTextContent();
          if (s.dead) return;
          const layer = new pdfjs.TextLayer({ textContentSource: content, container: box, viewport: page.getViewport({ scale: lay.scale }) });
          s.rendering = layer; // cancelled if the page goes; only a finished layer is zoomed (s.textLayer)
          await layer.render();
          s.rendering = null;
          if (s.dead) return;
          s.textLayer = layer;
        }
        const end = document.createElement("div");
        end.className = "endOfContent";
        box.append(end);
        // Each span knows its run's number; the runs that are part of the paragraphs, top to bottom,
        // give the place at the top of the screen (their style.top is a share of the page).
        const divs = ocr ? [...box.querySelectorAll(":scope > span")] : s.textLayer.textDivs;
        const tops = [];
        divs.forEach((div, k) => {
          div.dataset.k = String(k);
          const p = PdfViewModel.fromPdf(idx, s.n, k, 0, 1);
          if (p && p.exact) tops.push([parseFloat(div.style.top) / 100 || 0, k]);
        });
        tops.sort((a, b) => a[0] - b[0]);
        s.divs = divs; s.tops = tops;
        s.text = box;
        s.el.append(box);
        s.el.append(await linksOf(page));
        renderMarksIn(s);
        host.onLayer(s.n);
        if (pending && pending.page === s.n) { const p = pending; pending = null; reveal(p.index, p.charIndex, true); }
      } finally { s.busy = false; }
    }

    // The OCR text layer: one transparent span per recognised line ([t, x, y, w, h], shares of the
    // page from its top-left), sized by the page's scale (--scale-factor) and stretched to the line's
    // width, so selection, taps, Listen's marks and highlights land on the printed words.
    const measure = document.createElement("canvas").getContext("2d");
    function ocrLayer(box, lines, size) {
      const [pw, ph] = size;
      for (const [t, x, y, w, h] of lines) {
        const span = document.createElement("span");
        const font = Math.max(1, h * ph * 0.92); // page units
        measure.font = `${font}px sans-serif`;
        const natural = measure.measureText(t).width || 1;
        span.textContent = t;
        span.style.left = `${x * 100}%`;
        span.style.top = `${y * 100}%`;
        span.style.fontSize = `calc(var(--scale-factor) * ${font.toFixed(3)}px)`;
        span.style.fontFamily = "sans-serif";
        span.style.transform = `scaleX(${((w * pw) / natural).toFixed(4)})`;
        box.append(span);
      }
    }

    // The page's links: web links open in a new tab; links inside the PDF go to their page (with Back).
    async function linksOf(page) {
      const layer = document.createElement("div");
      layer.className = "reader-pdf-links";
      const annots = await page.getAnnotations({ intent: "display" }).catch(() => []);
      const vp = page.getViewport({ scale: 1 });
      for (const a of annots) {
        if (a.subtype !== "Link" || !Array.isArray(a.rect)) continue;
        const url = typeof a.url === "string" && /^https?:\/\//i.test(a.url) ? a.url : "";
        if (!url && !a.dest) continue;
        const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
        const link = document.createElement("a");
        link.className = "reader-pdf-link";
        Object.assign(link.style, { left: `${(Math.min(x1, x2) / vp.width) * 100}%`, top: `${(Math.min(y1, y2) / vp.height) * 100}%`, width: `${(Math.abs(x2 - x1) / vp.width) * 100}%`, height: `${(Math.abs(y2 - y1) / vp.height) * 100}%` });
        if (url) { link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.title = url; }
        else {
          link.href = "#";
          link.title = "Go to the linked page";
          link.addEventListener("click", async (event) => {
            event.preventDefault();
            const target = await destination(a.dest);
            if (!target) return;
            host.onFollow(snapshot());
            goPage(target.page, target.share);
          });
        }
        link.addEventListener("click", (event) => event.stopPropagation());
        layer.append(link);
      }
      return layer;
    }
    async function destination(dest) {
      try {
        const d = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
        if (!Array.isArray(d) || !d[0]) return null;
        const page = typeof d[0] === "number" ? d[0] : await pdf.getPageIndex(d[0]);
        const kind = d[1] && d[1].name;
        const top = kind === "XYZ" ? d[3] : kind === "FitH" || kind === "FitBH" ? d[2] : null;
        return { page, share: PdfViewModel.topShare(top, (sizes[page] || [0, 0])[1]) };
      } catch { return null; }
    }

    // ── Places ──
    // The DOM ranges of the text layers for paragraphs [index:start, endIndex:end), on pages that have one.
    function ranges(index, start, endIndex, end) {
      const out = [];
      if (!map) return out;
      for (const p of PdfViewModel.pieces(map, index, start, endIndex, end)) {
        const s = shells.get(p.page);
        const div = s && s.divs && s.divs[p.item];
        const node = div && div.isConnected && div.firstChild;
        if (!node || node.nodeType !== 3) continue;
        const r = document.createRange();
        r.setStart(node, Math.min(p.from, node.length));
        r.setEnd(node, Math.min(p.to, node.length));
        out.push(r);
      }
      return out;
    }
    const boxRect = (n) => {
      const b = lay && lay.boxes[n];
      if (!b) return null;
      const v = el.getBoundingClientRect();
      return new DOMRect(v.left + b.left - el.scrollLeft, v.top + b.top - el.scrollTop, b.width, b.height);
    };
    // Where a place is on screen: its character, or the top of its page while the page has no text yet.
    function rectOf(index, charIndex) {
      const r = ranges(index, charIndex, index, charIndex + 1)[0];
      const rect = r && [...r.getClientRects()].find((x) => x.height);
      if (rect) return rect;
      const at = map && PdfViewModel.toPdf(map, index, charIndex);
      if (!at) return null;
      const s = shells.get(at.page), div = s && s.divs && s.divs[at.item];
      if (div && div.isConnected) { const b = div.getBoundingClientRect(); if (b.height) return b; }
      const page = boxRect(at.page);
      return page ? new DOMRect(page.left, page.top, page.width, 0) : null;
    }
    const pageOfPlace = (index, charIndex) => { const at = map && PdfViewModel.toPdf(map, index, charIndex); return at ? at.page : null; };
    // Bring a place into view (its page first; then exactly, once the page's text is laid out).
    function reveal(index, charIndex, force) {
      const at = map && PdfViewModel.toPdf(map, index, charIndex);
      if (!at || !lay) return;
      const v = el.getBoundingClientRect();
      const s = shells.get(at.page);
      const ready = s && s.divs;
      if (!ready) {
        const box = lay.boxes[at.page];
        if (force || box.top + box.height < el.scrollTop || box.top > el.scrollTop + el.clientHeight) goPage(at.page, 0);
        pending = { page: at.page, index, charIndex };
        update();
        return;
      }
      const r = rectOf(index, charIndex);
      if (!r || !r.height) return;
      const inView = r.top >= v.top + 24 && r.bottom <= v.bottom - host.bottomInset() - 16 && r.left >= v.left && r.right <= v.right;
      if (inView) return;
      // A row that fits on screen (a page or spread at fit) is shown whole, like turning to it;
      // a taller one scrolls the line to a third of the way down.
      const row = lay.rows[rowOf(at.page)];
      if (row.height <= el.clientHeight - host.bottomInset() + 40 && Math.abs(el.scrollLeft) < 2 && lay.width <= el.clientWidth + 1) el.scrollTop = row.top - PAD;
      else el.scrollTop += r.top - (v.top + el.clientHeight * 0.38);
      if (r.left < v.left || r.right > v.right) el.scrollLeft += r.left - (v.left + el.clientWidth * 0.3);
    }
    // The place at the top of the screen: the first line of the paragraphs' text you can see.
    function top() {
      if (!lay || !map) return null;
      const viewTop = el.scrollTop + 4;
      const [a, b] = PdfViewModel.visibleRows(lay.rows, el.scrollTop, el.clientHeight, 0);
      for (let r = a; r <= b; r++) {
        for (const n of lay.rows[r].pages) {
          const box = lay.boxes[n];
          const share = (viewTop - box.top) / box.height;
          if (share >= 1) continue; // above the screen (the row's other page is taller)
          const s = shells.get(n);
          const list = idx[n];
          if (!list || !list.length) continue;
          if (s && s.tops && s.tops.length) {
            const hit = s.tops.find(([t]) => t >= share - 0.004);
            if (hit) { const p = PdfViewModel.fromPdf(idx, n, hit[1], 0, 1); if (p) return { index: p.index, charIndex: p.charIndex }; }
            continue; // the rest of this page's text is above the screen
          }
          const e = share <= 0 ? list[0] : list[Math.min(list.length - 1, Math.floor(share * list.length))];
          return { index: e[3], charIndex: e[4] };
        }
      }
      const after = PdfViewModel.fromPdf(idx, currentPage(), 0, 0, 1);
      return after ? { index: after.index, charIndex: after.charIndex } : null;
    }
    // The page at the top of the screen (the one most of the screen's top line is on).
    function currentPage() {
      if (!lay) return 0;
      const r = PdfViewModel.rowAt(lay.rows, el.scrollTop + Math.min(el.clientHeight * 0.25, 120));
      return lay.rows[r] ? lay.rows[r].pages[0] : 0;
    }
    // The pages of the row at the top of the screen (two in a spread).
    function rowPages() {
      if (!lay) return [0];
      const r = PdfViewModel.rowAt(lay.rows, el.scrollTop + Math.min(el.clientHeight * 0.25, 120));
      return lay.rows[r] ? lay.rows[r].pages : [0];
    }
    function goPage(n, share = 0) {
      if (!lay) return;
      const page = Math.max(0, Math.min(n, sizes.length - 1));
      const box = lay.boxes[page];
      el.scrollTop = Math.max(0, box.top + share * box.height - PAD);
      const extra = box.left + box.width - (el.scrollLeft + el.clientWidth);
      if (box.left < el.scrollLeft || extra > 0) el.scrollLeft = Math.max(0, box.left - PAD);
      update();
    }
    // An outline entry: its page, at its destination's height.
    const goOutline = (entry) => goPage(entry.page, PdfViewModel.topShare(entry.top, (sizes[entry.page] || [0, 0])[1]));
    // Where the screen is, to come back to (Back after a link) or to keep while laying out again.
    function snapshot() {
      if (!lay) return null;
      const n = currentPage(), box = lay.boxes[n];
      return { page: n, share: Math.max(0, (el.scrollTop + PAD - box.top) / box.height) };
    }
    function placeAt(at) {
      const p = map && PdfViewModel.toPdf(map, at.index, at.charIndex || 0);
      if (!p) return;
      goPage(p.page, 0);
      pending = { page: p.page, index: at.index, charIndex: at.charIndex || 0 };
      const s = shells.get(p.page);
      if (s && s.divs) { pending = null; reveal(at.index, at.charIndex || 0, true); }
    }
    // A page turn (keys, the margins): the next row, or a screenful within a row taller than the screen.
    function turn(dir) {
      if (!lay) return;
      const r = PdfViewModel.rowAt(lay.rows, el.scrollTop + PAD + 1);
      const row = lay.rows[r];
      const bottom = el.scrollTop + el.clientHeight;
      if (dir > 0) {
        if (row.top + row.height > bottom + 2) el.scrollTop += el.clientHeight * 0.9;
        else if (lay.rows[r + 1]) el.scrollTop = lay.rows[r + 1].top - PAD;
      } else if (el.scrollTop > row.top - PAD + 2) el.scrollTop = Math.max(row.top - PAD, el.scrollTop - el.clientHeight * 0.9);
      else if (lay.rows[r - 1]) { const prev = lay.rows[r - 1]; el.scrollTop = Math.max(prev.top - PAD, prev.top + prev.height - el.clientHeight + PAD); }
      update();
    }
    // A page kept with its text while it's being read, so Listen's marks stay drawn.
    function pin(page) {
      pins.clear();
      if (Number.isInteger(page)) pins.add(page);
    }

    // ── Zoom ──
    function setZoom(next, viewX = el.clientWidth / 2, viewY = el.clientHeight / 2) {
      const z = PdfViewModel.clampZoom(next);
      if (!lay || z === zoom) return;
      host.beforeZoom();
      const y = el.scrollTop + viewY;
      const r = PdfViewModel.rowAt(lay.rows, y);
      const n = lay.rows[r].pages.find((p) => el.scrollLeft + viewX < lay.boxes[p].left + lay.boxes[p].width) ?? lay.rows[r].pages[0];
      const box = { ...lay.boxes[n] };
      zoom = z;
      // Pictures are stretched at once and drawn sharp again once zooming stops.
      quietUntil = Date.now() + 220;
      clearTimeout(quietTimer);
      quietTimer = setTimeout(() => { quietUntil = 0; for (const s of shells.values()) if (s.textLayer && s.page) s.textLayer.update({ viewport: s.page.getViewport({ scale: lay.scale }) }); pump(); }, 240);
      relayout({ page: n, viewX, viewY, box });
      host.onZoom(zoom);
    }
    // A wheel notch is a big step; a trackpad pinch sends many small ones.
    const zoomBy = (factor, viewX, viewY) => setZoom(zoom * Math.max(0.8, Math.min(1.25, factor)), viewX, viewY);
    const step = (dir) => setZoom(PdfViewModel.zoomStep(zoom, dir));
    // Two fingers on a touch screen: pinch to zoom (the page itself never zooms).
    const touches = new Map();
    let pinch = null;
    el.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "touch") touches.set(event.pointerId, [event.clientX, event.clientY]);
      if (touches.size === 2) { const [p, q] = [...touches.values()]; pinch = { d: Math.hypot(p[0] - q[0], p[1] - q[1]), z: zoom }; }
      if (event.target === el) host.onUserScroll(); // the scroll bar
    });
    el.addEventListener("pointermove", (event) => {
      if (!touches.has(event.pointerId)) return;
      touches.set(event.pointerId, [event.clientX, event.clientY]);
      if (!pinch || touches.size !== 2) return;
      const [p, q] = [...touches.values()];
      const v = el.getBoundingClientRect();
      setZoom(pinch.z * (Math.hypot(p[0] - q[0], p[1] - q[1]) / Math.max(1, pinch.d)), (p[0] + q[0]) / 2 - v.left, (p[1] + q[1]) / 2 - v.top);
    });
    const lift = (event) => { touches.delete(event.pointerId); if (touches.size < 2) pinch = null; };
    el.addEventListener("pointerup", lift);
    el.addEventListener("pointercancel", lift);

    // ── Taps and selections on the text ──
    const spanOf = (node) => { const e = node && (node.nodeType === 3 ? node.parentElement : node); return e && e.closest ? e.closest(".textLayer span[data-k]") : null; };
    const pageOfSpan = (span) => Number(span.closest(".reader-pdf-page").dataset.page);
    // The text under a point: { index, charIndex } in the paragraphs, with its span (null off the text).
    function positionAt(x, y) {
      let pos = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
      if (!pos && document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); pos = r && { offsetNode: r.startContainer, offset: r.startOffset }; }
      const span = pos && spanOf(pos.offsetNode);
      if (!span || !el.contains(span) || pos.offsetNode.nodeType !== 3) return null;
      const b = span.getBoundingClientRect();
      if (x < b.left - 3 || x > b.right + 3 || y < b.top - 3 || y > b.bottom + 3) return null;
      const p = PdfViewModel.fromPdf(idx, pageOfSpan(span), Number(span.dataset.k), Math.min(pos.offset, Math.max(0, span.textContent.length - 1)), 1);
      return p && p.exact ? { index: p.index, charIndex: p.charIndex, span } : null;
    }
    // A selection end in the text layer → a place in the paragraphs (snapping past headers and gaps).
    function endPoint(node, offset, dir) {
      let span = spanOf(node), ch = offset;
      if (!span || node.nodeType !== 3) {
        // The end sits between elements: take the span next to it in that direction.
        const parent = node.nodeType === 3 ? node.parentNode : node;
        const near = dir > 0 ? parent.childNodes[offset] || null : parent.childNodes[offset - 1] || null;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT, { acceptNode: (n) => (n.matches("span[data-k]") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
        span = near && near.matches && near.matches("span[data-k]") ? near : null;
        if (!span && near) { walker.currentNode = near; span = dir > 0 ? walker.nextNode() : walker.previousNode(); }
        if (!span) return null;
        ch = dir > 0 ? 0 : span.textContent.length;
      }
      const page = pageOfSpan(span), k = Number(span.dataset.k);
      if (dir < 0 && ch > 0) {
        const p = PdfViewModel.fromPdf(idx, page, k, ch - 1, -1);
        return p && p.exact ? { index: p.index, charIndex: p.charIndex + 1 } : p;
      }
      return PdfViewModel.fromPdf(idx, page, k, ch, dir);
    }
    function selectionSpot() {
      const sel = getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount || !map) return null;
      const r = sel.getRangeAt(0);
      // Either end can miss the text layer (a drag into a margin, past the last line, off the page): the text under it counts.
      const spans = [...el.querySelectorAll("span[data-k]")].filter((s) => s.firstChild && r.intersectsNode(s));
      if (!spans.length) return null;
      const last = spans[spans.length - 1];
      const a = (el.contains(r.startContainer) && endPoint(r.startContainer, r.startOffset, 1)) || endPoint(spans[0].firstChild, 0, 1);
      const b = (el.contains(r.endContainer) && endPoint(r.endContainer, r.endOffset, -1)) || endPoint(last.firstChild, last.textContent.length, -1);
      if (!a || !b) return null;
      if (b.index < a.index || (b.index === a.index && b.charIndex <= a.charIndex)) return null;
      return { index: a.index, start: a.charIndex, endIndex: b.index, end: b.charIndex };
    }
    el.addEventListener("click", (event) => {
      if (event.target.closest(".reader-pdf-link, .reader-pdf-mark")) return;
      const sel = getSelection();
      if (sel && !sel.isCollapsed) return;
      host.onTap(positionAt(event.clientX, event.clientY), event);
    });

    // ── Bookmarks: a small mark at the line they're on ──
    function renderMarksIn(s) {
      for (const old of s.el.querySelectorAll(".reader-pdf-mark")) old.remove();
      for (const mark of host.bookmarks()) {
        const at = map && PdfViewModel.toPdf(map, mark.index, mark.charIndex || 0);
        if (!at || at.page !== s.n) continue;
        const div = s.divs && s.divs[at.item];
        const button = document.createElement("button");
        button.type = "button";
        button.className = "reader-pdf-mark";
        button.title = `Bookmark: ${mark.snippet || ""}`;
        button.setAttribute("aria-label", "Play from this bookmark");
        button.innerHTML = host.markIcon;
        button.style.top = div ? div.style.top : "2%";
        button.addEventListener("click", (event) => { event.stopPropagation(); host.playFrom(mark.index, mark.charIndex || 0); });
        s.el.append(button);
      }
    }
    function renderMarks() { for (const s of shells.values()) if (s.divs) renderMarksIn(s); }

    function setTone(tone) { el.dataset.tone = tone || ""; }
    // For the tests and the page line: what is alive now.
    function stats() {
      return { pages: sizes.length, shells: shells.size, canvases: doc.querySelectorAll("canvas").length, textLayers: doc.querySelectorAll(".textLayer").length,
        pixels: [...doc.querySelectorAll("canvas")].reduce((n, c) => n + c.width * c.height, 0), zoom, scale: lay ? lay.scale : 0, cols: lay ? lay.cols : 1 };
    }

    return {
      open, close, relayout: () => relayout(), setPaged, ranges, rectOf, reveal, top, currentPage, rowPages, goPage, goOutline, snapshot, restore: (s) => s && goPage(s.page, s.share),
      placeAt, turn, pin, pageOfPlace, step, setZoom, zoomBy, zoom: () => zoom, positionAt, selectionSpot, renderMarks, setTone, stats,
      get pages() { return sizes.length; }, get outline() { return (map && map.outline) || []; }, get traced() { return !!(map && map.spans && map.spans.some((s) => s && s.length)); },
    };
  }

  return { create };
})();
