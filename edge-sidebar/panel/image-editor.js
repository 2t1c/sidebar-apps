// Note image editor: crop to a ratio, then frame, inset, radius, shadow, background and rotation.
// A full-panel layer inside #note-editor. Saving stores an edited copy as a new note image and
// points the note at it (replaceNoteImageReference in notes.js); the original is never deleted.
// Geometry lives in image-model.js.

const imageEditorEl = $("#image-editor");
const imageEditorStage = $("#image-editor-stage");
const imageEditorCanvas = $("#image-editor-canvas");
const imageEditorCropBox = $("#image-editor-crop-box");
const imageEditorSize = $("#image-editor-size");
const imageEditorSave = $("#image-editor-save");
const imageEditorRatios = $("#image-editor-ratios");
const imageEditorHex = $("#image-editor-hex");
const imageEditorColor = $("#image-editor-color");
const imageEditorGradients = $("#image-editor-gradients");
const IMAGE_EDITOR_MAX_BYTES = 25 * 1024 * 1024;

let imageEditorToken = 0;
let imageEditorFrame = 0;
let ie = null; // the open session

function ieFreshState(imageId, bitmap, mime) {
  return {
    imageId, bitmap, mime, quarter: 0, work: null, w: 0, h: 0, sourceAlpha: false,
    crop: null, ratioId: "free", mode: "crop",
    style: { ...ImageModel.DEFAULT_STYLE }, background: { ...ImageModel.DEFAULT_BACKGROUND },
    drag: null, view: { d: 1 }, inerted: [], returnFocus: null, saving: false
  };
}

function ieMakeCanvas(w, h) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  return canvas;
}

// The working image is the source turned by the quarter turns; crops are in its pixels.
function ieBuildWork() {
  const { bitmap, quarter } = ie;
  const turned = quarter % 2 === 1;
  const w = turned ? bitmap.height : bitmap.width;
  const h = turned ? bitmap.width : bitmap.height;
  const work = ieMakeCanvas(w, h);
  const ctx = work.getContext("2d");
  ctx.translate(w / 2, h / 2);
  ctx.rotate((quarter * Math.PI) / 2);
  ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  ie.work = work; ie.w = w; ie.h = h;
}

// Does the source have see-through pixels? Checked once on a small copy.
function ieDetectAlpha() {
  if (/jpe?g/i.test(ie.mime)) return false;
  const s = Math.min(1, 512 / Math.max(ie.w, ie.h));
  const probe = ieMakeCanvas(ie.w * s, ie.h * s);
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(ie.work, 0, 0, probe.width, probe.height);
  const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return true;
  return false;
}

// ── Drawing ─────────────────────────────────────────────────────────────

function iePaintBackground(ctx, w, h) {
  const bg = ie.background;
  if (bg.kind === "transparent") return;
  if (bg.kind === "gradient") {
    const g = ImageModel.gradientById(bg.gradient);
    const line = ImageModel.gradientLine(w, h, g.angle);
    const fill = ctx.createLinearGradient(line.x0, line.y0, line.x1, line.y1);
    fill.addColorStop(0, g.stops[0]);
    fill.addColorStop(1, g.stops[1]);
    ctx.fillStyle = fill;
  } else ctx.fillStyle = bg.color;
  ctx.fillRect(0, 0, w, h);
}

// Draw the finished image. L is the layout in output pixels; k maps output pixels to this canvas.
function ieCompose(ctx, L, k, crop) {
  const canvas = ctx.canvas;
  const cw = L.cardW * k, ch = L.cardH * k, iw = L.imageW * k, ih = L.imageH * k;
  const place = (c) => { c.setTransform(1, 0, 0, 1, 0, 0); c.translate(L.cx * k, L.cy * k); c.rotate(L.rotation); };
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (L.framed) iePaintBackground(ctx, canvas.width, canvas.height);
  if (L.shadow.alpha > 0) {
    // Cast the shadow on its own layer and cut the card out, so it never shows through
    // transparent parts of the image.
    const layer = ieMakeCanvas(canvas.width, canvas.height);
    const s = layer.getContext("2d");
    place(s);
    s.shadowColor = `rgba(0, 0, 0, ${L.shadow.alpha})`;
    s.shadowBlur = L.shadow.blur * k;
    s.shadowOffsetY = L.shadow.offsetY * k;
    s.beginPath();
    s.roundRect(-cw / 2, -ch / 2, cw, ch, L.radius * k);
    s.fillStyle = "#000";
    s.fill();
    s.shadowColor = "transparent";
    s.globalCompositeOperation = "destination-out";
    s.fill();
    ctx.drawImage(layer, 0, 0);
  }
  ctx.save();
  place(ctx);
  if (L.inset > 0) {
    ctx.beginPath();
    ctx.roundRect(-cw / 2, -ch / 2, cw, ch, L.radius * k);
    ctx.roundRect(-iw / 2, -ih / 2, iw, ih, L.innerRadius * k);
    ctx.fillStyle = ImageModel.insetTint(ie.background);
    ctx.fill("evenodd");
  }
  ctx.beginPath();
  ctx.roundRect(-iw / 2, -ih / 2, iw, ih, L.innerRadius * k);
  ctx.clip();
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(ie.work, crop.x, crop.y, crop.w, crop.h, -iw / 2, -ih / 2, iw, ih);
  ctx.restore();
}

function ieOutputLayout() {
  const crop = ImageModel.roundCrop(ie.crop, ie.w, ie.h);
  return { crop, L: ImageModel.layout(crop.w, crop.h, ie.style) };
}

function ieRender() {
  if (!ie) return;
  cancelAnimationFrame(imageEditorFrame);
  imageEditorFrame = requestAnimationFrame(ieDraw);
}

function ieDraw() {
  if (!ie || !ie.work) return;
  const stage = imageEditorStage.getBoundingClientRect();
  const pad = 14;
  const availW = stage.width - 2 * pad, availH = stage.height - 2 * pad;
  const { crop, L } = ieOutputLayout();
  imageEditorSize.textContent = `${L.width} × ${L.height} px`;
  if (availW <= 0 || availH <= 0) return;
  const dpr = window.devicePixelRatio || 1;
  const cropMode = ie.mode === "crop";
  const srcW = cropMode ? ie.w : L.width, srcH = cropMode ? ie.h : L.height;
  const d = Math.min(availW / srcW, availH / srcH);
  const cssW = srcW * d, cssH = srcH * d;
  const left = (stage.width - cssW) / 2, top = (stage.height - cssH) / 2;
  Object.assign(imageEditorCanvas.style, { left: `${left}px`, top: `${top}px`, width: `${cssW}px`, height: `${cssH}px` });
  imageEditorCanvas.width = Math.max(1, Math.round(cssW * dpr));
  imageEditorCanvas.height = Math.max(1, Math.round(cssH * dpr));
  const ctx = imageEditorCanvas.getContext("2d");
  ie.view = { d, left, top };
  if (cropMode) {
    const k = imageEditorCanvas.width / ie.w;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(ie.work, 0, 0, imageEditorCanvas.width, imageEditorCanvas.height);
    ctx.beginPath();
    ctx.rect(0, 0, imageEditorCanvas.width, imageEditorCanvas.height);
    ctx.rect(ie.crop.x * k, ie.crop.y * k, ie.crop.w * k, ie.crop.h * k);
    ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
    ctx.fill("evenodd");
    Object.assign(imageEditorCropBox.style, {
      left: `${left + ie.crop.x * d}px`, top: `${top + ie.crop.y * d}px`,
      width: `${ie.crop.w * d}px`, height: `${ie.crop.h * d}px`
    });
  } else {
    ieCompose(ctx, L, imageEditorCanvas.width / L.width, crop);
  }
  imageEditorCropBox.hidden = !cropMode;
}

// ── Controls ────────────────────────────────────────────────────────────

function ieBuildControls() {
  imageEditorRatios.replaceChildren(...ImageModel.RATIOS.map((r) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "image-editor-chip";
    b.setAttribute("role", "radio");
    b.dataset.ieRatio = r.id;
    b.textContent = r.label;
    if (r.hint) {
      const hint = document.createElement("span");
      hint.textContent = r.hint;
      b.appendChild(hint);
    }
    return b;
  }));
  imageEditorGradients.replaceChildren(...ImageModel.GRADIENTS.map((g) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "image-editor-swatch";
    b.setAttribute("role", "radio");
    b.dataset.ieGradient = g.id;
    b.title = g.label;
    b.setAttribute("aria-label", g.label);
    b.style.background = ImageModel.gradientCss(g.id); // a preview of the content colour
    return b;
  }));
  for (const input of imageEditorEl.querySelectorAll("[data-ie-style]")) {
    const lim = ImageModel.LIMITS[input.dataset.ieStyle];
    input.min = lim.min; input.max = lim.max; input.step = lim.step;
  }
}

function ieFormatStyle(key, value) {
  if (key === "rotation") return `${value < 0 ? "−" : ""}${Math.abs(value)}°`;
  if (key === "shadow") return String(value);
  return `${value}%`;
}

function ieSyncControls() {
  for (const tab of imageEditorEl.querySelectorAll("[data-ie-mode]")) {
    const on = tab.dataset.ieMode === ie.mode;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  $("#image-editor-crop-panel").hidden = ie.mode !== "crop";
  $("#image-editor-style-panel").hidden = ie.mode !== "style";
  for (const chip of imageEditorRatios.children) chip.setAttribute("aria-checked", String(chip.dataset.ieRatio === ie.ratioId));
  for (const input of imageEditorEl.querySelectorAll("[data-ie-style]")) {
    const key = input.dataset.ieStyle;
    input.value = ie.style[key];
    input.nextElementSibling.textContent = ieFormatStyle(key, ie.style[key]);
  }
  for (const b of imageEditorEl.querySelectorAll("[data-ie-bg]")) b.setAttribute("aria-checked", String(b.dataset.ieBg === ie.background.kind));
  $("#image-editor-solid").hidden = ie.background.kind !== "solid";
  imageEditorGradients.hidden = ie.background.kind !== "gradient";
  for (const b of imageEditorGradients.children) b.setAttribute("aria-checked", String(b.dataset.ieGradient === ie.background.gradient));
  imageEditorColor.value = ie.background.color;
  if (document.activeElement !== imageEditorHex) { imageEditorHex.value = ie.background.color; imageEditorHex.removeAttribute("aria-invalid"); }
}

function ieUpdate() { ieSyncControls(); ieRender(); }

function ieSetMode(mode) {
  if (!ie || ie.mode === mode) return;
  ie.mode = mode;
  ie.drag = null;
  ieUpdate();
}

function ieSetRatio(id) {
  const r = ImageModel.ratioById(id);
  ie.ratioId = r.id;
  ie.crop = ImageModel.applyRatio(ie.crop, r.ratio, ie.w, ie.h);
  ieUpdate();
}

// A background only shows around a framed image; picking one with no framing adds a small frame.
function ieSetBackground(patch) {
  Object.assign(ie.background, patch);
  if (!ImageModel.hasFraming(ie.style)) ie.style.frame = 6;
  ieUpdate();
}

function ieApplyHex() {
  const hex = ImageModel.normalizeHex(imageEditorHex.value);
  if (!hex) { imageEditorHex.setAttribute("aria-invalid", "true"); return false; }
  imageEditorHex.value = hex;
  imageEditorHex.removeAttribute("aria-invalid");
  ieSetBackground({ kind: "solid", color: hex });
  return true;
}

function ieTurn(dir) {
  const before = { w: ie.w, h: ie.h };
  const crop = ImageModel.rotateCropQuarter(ie.crop, before.w, before.h, dir);
  ie.quarter = (ie.quarter + (dir > 0 ? 1 : 3)) % 4;
  ieBuildWork();
  const ratio = ImageModel.ratioById(ie.ratioId).ratio;
  ie.crop = ratio ? ImageModel.fitCrop(ie.w, ie.h, ratio, crop.x + crop.w / 2, crop.y + crop.h / 2) : crop;
  ieUpdate();
}

// ── Open, save, close ───────────────────────────────────────────────────

async function openImageEditor(imageId) {
  if (ie || noteEditor.hidden) return;
  const token = ++imageEditorToken;
  const returnFocus = document.activeElement;
  let record = null;
  try { record = await ClipDB.getNoteImage(imageId); } catch {}
  let bitmap = null;
  if (record?.blob) { try { bitmap = await createImageBitmap(record.blob); } catch {} }
  if (!bitmap) { if (token === imageEditorToken) toast("Couldn't open this image"); return; }
  if (token !== imageEditorToken || ie || noteEditor.hidden) { bitmap.close(); return; }
  ie = ieFreshState(imageId, bitmap, record.mime || record.blob.type || "");
  ie.returnFocus = returnFocus;
  ieBuildWork();
  ie.sourceAlpha = ieDetectAlpha();
  ie.crop = ImageModel.fitCrop(ie.w, ie.h, null);
  for (const el of noteEditor.children) if (el !== imageEditorEl && !el.inert) { el.inert = true; ie.inerted.push(el); }
  imageEditorEl.hidden = false;
  imageEditorSave.disabled = false;
  ieUpdate();
  $("#image-editor-tab-crop").focus();
}

function closeImageEditor() {
  if (!ie) return;
  imageEditorToken++;
  cancelAnimationFrame(imageEditorFrame);
  const session = ie;
  ie = null;
  imageEditorEl.hidden = true;
  for (const el of session.inerted) el.inert = false;
  session.bitmap.close?.();
  imageEditorCanvas.width = imageEditorCanvas.height = 1;
  const back = session.returnFocus;
  if (back && back.isConnected && !noteEditor.hidden) back.focus?.();
  else if (!noteEditor.hidden && !noteEditorRich.hidden) noteEditorRich.focus();
}

function ieUnchanged() {
  const c = ImageModel.roundCrop(ie.crop, ie.w, ie.h);
  return ie.quarter === 0 && c.x === 0 && c.y === 0 && c.w === ie.w && c.h === ie.h && !ImageModel.hasFraming(ie.style);
}

const ieToBlob = (canvas, mime, quality) => new Promise((resolve) => canvas.toBlob(resolve, mime, quality));

async function ieSave() {
  if (!ie || ie.saving) return;
  if (ieUnchanged()) { closeImageEditor(); return; }
  const session = ie;
  session.saving = true;
  imageEditorSave.disabled = true;
  try {
    const { crop, L } = ieOutputLayout();
    const canvas = ieMakeCanvas(L.width, L.height);
    ieCompose(canvas.getContext("2d"), L, 1, crop);
    const alpha = ImageModel.hasTransparency({ style: session.style, background: session.background, sourceAlpha: session.sourceAlpha });
    let blob = await ieToBlob(canvas, ImageModel.chooseMime({ alpha, width: L.width, height: L.height }), 0.92);
    if (blob && blob.size > IMAGE_EDITOR_MAX_BYTES) blob = await ieToBlob(canvas, alpha ? "image/webp" : "image/jpeg", 0.9);
    canvas.width = canvas.height = 1;
    if (ie !== session) return;
    const saved = blob ? await ClipDB.addNoteImage(blob).catch(() => null) : null;
    if (ie !== session) { if (saved) await ClipDB.removeNoteImage(saved.id).catch(() => {}); return; }
    if (!saved) { toast("Couldn't save the edited image"); return; }
    const replaced = typeof replaceNoteImageReference === "function" && replaceNoteImageReference(session.imageId, saved.id);
    if (!replaced) {
      await ClipDB.removeNoteImage(saved.id).catch(() => {}); // only the new copy; the original stays
      toast("This image is no longer in the note");
    }
    closeImageEditor();
  } finally {
    session.saving = false;
    imageEditorSave.disabled = false;
  }
}

// ── Events ──────────────────────────────────────────────────────────────

ieBuildControls();

$("#image-editor-cancel").addEventListener("click", closeImageEditor);
imageEditorSave.addEventListener("click", ieSave);

imageEditorEl.addEventListener("click", (event) => {
  if (!ie) return;
  const mode = event.target.closest("[data-ie-mode]");
  if (mode) { ieSetMode(mode.dataset.ieMode); return; }
  const ratio = event.target.closest("[data-ie-ratio]");
  if (ratio) { ieSetRatio(ratio.dataset.ieRatio); return; }
  const quarter = event.target.closest("[data-ie-quarter]");
  if (quarter) { ieTurn(Number(quarter.dataset.ieQuarter)); return; }
  const bg = event.target.closest("[data-ie-bg]");
  if (bg) { ieSetBackground({ kind: bg.dataset.ieBg }); return; }
  const gradient = event.target.closest("[data-ie-gradient]");
  if (gradient) ieSetBackground({ kind: "gradient", gradient: gradient.dataset.ieGradient });
});

imageEditorEl.addEventListener("input", (event) => {
  if (!ie) return;
  const key = event.target.dataset?.ieStyle;
  if (key) {
    ie.style[key] = Number(event.target.value);
    event.target.nextElementSibling.textContent = ieFormatStyle(key, ie.style[key]);
    ieRender();
  } else if (event.target === imageEditorColor) {
    imageEditorHex.value = imageEditorColor.value;
    ieSetBackground({ kind: "solid", color: ImageModel.normalizeHex(imageEditorColor.value) || "#ffffff" });
  } else if (event.target === imageEditorHex) {
    imageEditorHex.toggleAttribute("aria-invalid", !ImageModel.normalizeHex(imageEditorHex.value));
  }
});

imageEditorHex.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  ieApplyHex();
});
imageEditorHex.addEventListener("change", () => {
  if (ie && !ieApplyHex()) { imageEditorHex.value = ie.background.color; imageEditorHex.removeAttribute("aria-invalid"); }
});

// Arrow keys move between the Crop and Style tabs.
$(".image-editor-modes").addEventListener("keydown", (event) => {
  if (!ie || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
  event.preventDefault();
  const next = ie.mode === "crop" ? "style" : "crop";
  ieSetMode(next);
  $(`#image-editor-tab-${next}`).focus();
});

// Dragging the crop box moves it; dragging a corner resizes it.
imageEditorCropBox.addEventListener("pointerdown", (event) => {
  if (!ie || ie.mode !== "crop" || event.button !== 0) return;
  event.preventDefault();
  imageEditorCropBox.focus({ preventScroll: true });
  imageEditorCropBox.setPointerCapture(event.pointerId);
  ie.drag = { id: event.pointerId, corner: event.target.closest("[data-corner]")?.dataset.corner || null,
    x: event.clientX, y: event.clientY, crop: { ...ie.crop } };
});
imageEditorCropBox.addEventListener("pointermove", (event) => {
  const g = ie?.drag;
  if (!g || g.id !== event.pointerId) return;
  const dx = (event.clientX - g.x) / ie.view.d;
  const dy = (event.clientY - g.y) / ie.view.d;
  if (!g.corner) ie.crop = ImageModel.moveCrop(g.crop, dx, dy, ie.w, ie.h);
  else {
    const px = (g.corner.includes("e") ? g.crop.x + g.crop.w : g.crop.x) + dx;
    const py = (g.corner.includes("s") ? g.crop.y + g.crop.h : g.crop.y) + dy;
    ie.crop = ImageModel.resizeCrop(g.crop, g.corner, px, py, ImageModel.ratioById(ie.ratioId).ratio, ie.w, ie.h);
  }
  ieRender();
});
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
  imageEditorCropBox.addEventListener(type, (event) => { if (ie?.drag?.id === event.pointerId) ie.drag = null; });
}
imageEditorCropBox.addEventListener("keydown", (event) => {
  const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (!ie || !step) return;
  event.preventDefault();
  const amount = Math.max(1, Math.max(ie.w, ie.h) * (event.shiftKey ? 0.1 : 0.01));
  ie.crop = ImageModel.moveCrop(ie.crop, step[0] * amount, step[1] * amount, ie.w, ie.h);
  ieRender();
});

// Esc cancels. This runs before the note editor's own keys (Esc closes the note, ⌘Z undoes it).
window.addEventListener("keydown", (event) => {
  if (!ie || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopImmediatePropagation();
    closeImageEditor();
  } else if ((event.metaKey || event.ctrlKey) && /^[zy]$/i.test(event.key) && imageEditorEl.contains(event.target)) {
    event.stopImmediatePropagation();
  }
}, true);

new ResizeObserver(() => ieRender()).observe(imageEditorStage);
// Leaving the note closes the editor without saving.
new MutationObserver(() => { if (noteEditor.hidden) closeImageEditor(); })
  .observe(noteEditor, { attributes: true, attributeFilter: ["hidden"] });
