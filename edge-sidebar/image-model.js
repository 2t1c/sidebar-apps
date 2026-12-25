// Pure geometry for the note image editor: crop ratios, moving and resizing the crop box,
// framing layout (frame, inset, radius, shadow, rotation), backgrounds, and the output format.
// Shared by panel/image-editor.js and tests.
const ImageModel = (() => {
  const MAX_EDGE = 4096;
  const MIN_CROP = 16;
  // Above this many pixels an opaque result is saved as JPEG; smaller ones stay PNG.
  const JPEG_MIN_PIXELS = 2000000;

  const RATIOS = [
    { id: "free", label: "Free", ratio: null },
    { id: "1:1", label: "1:1", ratio: 1 },
    { id: "16:9", label: "16:9", ratio: 16 / 9 },
    { id: "9:16", label: "9:16", ratio: 9 / 16 },
    { id: "4:5", label: "4:5", ratio: 4 / 5 },
    { id: "x-banner", label: "X article banner", hint: "5:2", ratio: 5 / 2 },
    { id: "wide-banner", label: "Wide banner", hint: "1920×368", ratio: 1920 / 368 }
  ];

  const GRADIENTS = [
    { id: "peach", label: "Peach", angle: 135, stops: ["#ffecd2", "#fcb69f"] },
    { id: "sky", label: "Sky", angle: 135, stops: ["#c2e9fb", "#a1c4fd"] },
    { id: "mint", label: "Mint", angle: 135, stops: ["#e0f7ec", "#9bd8c0"] },
    { id: "lavender", label: "Lavender", angle: 135, stops: ["#efe6fb", "#c7b8ea"] },
    { id: "dusk", label: "Dusk", angle: 135, stops: ["#2b5876", "#4e4376"] },
    { id: "night", label: "Night", angle: 135, stops: ["#232526", "#4b4f52"] }
  ];

  // Slider ranges. Frame, inset and radius are percentages of the image; shadow is a strength.
  const LIMITS = {
    frame: { min: 0, max: 25, step: 1 },
    inset: { min: 0, max: 8, step: 0.5 },
    radius: { min: 0, max: 50, step: 1 },
    shadow: { min: 0, max: 100, step: 1 },
    rotation: { min: -15, max: 15, step: 0.5 }
  };

  const DEFAULT_STYLE = { frame: 0, inset: 0, radius: 0, shadow: 0, rotation: 0 };
  const DEFAULT_BACKGROUND = { kind: "solid", color: "#ffffff", gradient: GRADIENTS[0].id };

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function ratioById(id) { return RATIOS.find((r) => r.id === id) || RATIOS[0]; }

  // ── Crop box ─────────────────────────────────────────────────────────────
  // Crops are { x, y, w, h } in image pixels (floats while dragging).

  // The largest box of the ratio inside the image, centred on (cx, cy) as far as it fits.
  function fitCrop(imgW, imgH, ratio, cx = imgW / 2, cy = imgH / 2) {
    if (!ratio) return { x: 0, y: 0, w: imgW, h: imgH };
    let w = imgW;
    let h = w / ratio;
    if (h > imgH) { h = imgH; w = h * ratio; }
    return { x: clamp(cx - w / 2, 0, imgW - w), y: clamp(cy - h / 2, 0, imgH - h), w, h };
  }

  // Switching presets: Free keeps the current box; a ratio refits around the box's centre.
  function applyRatio(crop, ratio, imgW, imgH) {
    if (!ratio) return { ...crop };
    return fitCrop(imgW, imgH, ratio, crop.x + crop.w / 2, crop.y + crop.h / 2);
  }

  function moveCrop(crop, dx, dy, imgW, imgH) {
    return { x: clamp(crop.x + dx, 0, imgW - crop.w), y: clamp(crop.y + dy, 0, imgH - crop.h), w: crop.w, h: crop.h };
  }

  // Drag a corner ("nw", "ne", "sw", "se") to (px, py); the opposite corner stays put.
  // With a ratio the box keeps it; everything stays inside the image.
  function resizeCrop(crop, corner, px, py, ratio, imgW, imgH, min = MIN_CROP) {
    const east = corner.includes("e");
    const south = corner.includes("s");
    const ax = east ? crop.x : crop.x + crop.w;
    const ay = south ? crop.y : crop.y + crop.h;
    const maxW = east ? imgW - ax : ax;
    const maxH = south ? imgH - ay : ay;
    let w = east ? px - ax : ax - px;
    let h = south ? py - ay : ay - py;
    if (ratio) {
      w = Math.max(w, h * ratio, min, min * ratio);
      w = Math.min(w, maxW, maxH * ratio);
      h = w / ratio;
    } else {
      w = clamp(w, Math.min(min, maxW), maxW);
      h = clamp(h, Math.min(min, maxH), maxH);
    }
    return { x: east ? ax : ax - w, y: south ? ay : ay - h, w, h };
  }

  // A quarter turn of the image (dir 1 = clockwise, -1 = counter-clockwise) carries the crop with it.
  // imgW/imgH are the size before the turn.
  function rotateCropQuarter(crop, imgW, imgH, dir) {
    if (dir > 0) return { x: imgH - (crop.y + crop.h), y: crop.x, w: crop.h, h: crop.w };
    return { x: crop.y, y: imgW - (crop.x + crop.w), w: crop.h, h: crop.w };
  }

  // Whole pixels, inside the image, at least 1×1.
  function roundCrop(crop, imgW, imgH) {
    const x = clamp(Math.round(crop.x), 0, imgW - 1);
    const y = clamp(Math.round(crop.y), 0, imgH - 1);
    return { x, y, w: clamp(Math.round(crop.w), 1, imgW - x), h: clamp(Math.round(crop.h), 1, imgH - y) };
  }

  // Scale that keeps the long edge within the cap (never upscales).
  function outputScale(w, h, cap = MAX_EDGE) { return Math.min(1, cap / Math.max(w, h, 1)); }

  function outputSize(w, h, cap = MAX_EDGE) {
    const s = outputScale(w, h, cap);
    return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)), scale: s };
  }

  // ── Framing layout ───────────────────────────────────────────────────────

  function rotatedBounds(w, h, deg) {
    const a = (deg * Math.PI) / 180;
    const c = Math.abs(Math.cos(a));
    const s = Math.abs(Math.sin(a));
    return { w: w * c + h * s, h: w * s + h * c };
  }

  function normalizeStyle(style = {}) {
    const out = {};
    for (const [key, lim] of Object.entries(LIMITS)) {
      const v = Number(style[key]);
      out[key] = Number.isFinite(v) ? clamp(v, lim.min, lim.max) : DEFAULT_STYLE[key];
    }
    return out;
  }

  // Any framing at all? Without it the result is a plain crop and no background is painted.
  function hasFraming(style) {
    const s = normalizeStyle(style);
    return s.frame > 0 || s.inset > 0 || s.radius > 0 || s.shadow > 0 || s.rotation !== 0;
  }

  // Where everything goes on the output canvas, in output pixels (already capped).
  // The card is the image plus its inset band; the frame pads the (rotated) card on every side
  // by a share of its own width and height. A framed result is then widened or heightened to the
  // crop's ratio, so a 5:2 banner stays 5:2 whatever the inset or rotation.
  function layout(cropW, cropH, style, cap = MAX_EDGE) {
    const s = normalizeStyle(style);
    const short = Math.min(cropW, cropH);
    const inset = (s.inset / 100) * short;
    const cardW = cropW + 2 * inset;
    const cardH = cropH + 2 * inset;
    const radius = Math.min((s.radius / 100) * Math.min(cardW, cardH), Math.min(cardW, cardH) / 2);
    const bounds = rotatedBounds(cardW, cardH, s.rotation);
    const padX = (s.frame / 100) * bounds.w;
    const padY = (s.frame / 100) * bounds.h;
    let rawW = bounds.w + 2 * padX;
    let rawH = bounds.h + 2 * padY;
    const ratio = cropW / cropH;
    if (hasFraming(s)) { if (rawW / rawH < ratio) rawW = rawH * ratio; else rawH = rawW / ratio; }
    const { width, height, scale } = outputSize(rawW, rawH, cap);
    const blur = (s.shadow / 100) * 0.06 * Math.max(cardW, cardH) * scale;
    return {
      width, height, scale,
      cx: width / 2, cy: height / 2,
      cardW: cardW * scale, cardH: cardH * scale,
      imageW: cropW * scale, imageH: cropH * scale,
      inset: inset * scale,
      radius: radius * scale,
      innerRadius: Math.max(0, radius - inset) * scale,
      rotation: (s.rotation * Math.PI) / 180,
      shadow: { blur, offsetY: blur * 0.4, alpha: s.shadow > 0 ? 0.12 + 0.28 * (s.shadow / 100) : 0 },
      framed: hasFraming(s)
    };
  }

  // ── Colour and background ────────────────────────────────────────────────

  function normalizeHex(value) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value ?? "").trim());
    if (!m) return null;
    const hex = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
    return "#" + hex.toLowerCase();
  }

  function luminance(hex) {
    const h = normalizeHex(hex);
    if (!h) return 1;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function gradientById(id) { return GRADIENTS.find((g) => g.id === id) || GRADIENTS[0]; }

  // The inset band is a translucent bezel: dark on a light background, light on a dark one.
  function insetTint(background) {
    let lum = 0.2;
    if (background?.kind === "solid") lum = luminance(background.color);
    else if (background?.kind === "gradient") {
      const g = gradientById(background.gradient);
      lum = (luminance(g.stops[0]) + luminance(g.stops[1])) / 2;
    }
    return lum > 0.45 ? "rgba(0, 0, 0, 0.10)" : "rgba(255, 255, 255, 0.24)";
  }

  // Endpoints for a canvas linear gradient that matches CSS linear-gradient(<angle>deg, …).
  function gradientLine(w, h, angleDeg) {
    const a = (angleDeg * Math.PI) / 180;
    const dx = Math.sin(a);
    const dy = -Math.cos(a);
    const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
    return { x0: w / 2 - dx * half, y0: h / 2 - dy * half, x1: w / 2 + dx * half, y1: h / 2 + dy * half };
  }

  function gradientCss(id) {
    const g = gradientById(id);
    return `linear-gradient(${g.angle}deg, ${g.stops[0]}, ${g.stops[1]})`;
  }

  // ── Output format ────────────────────────────────────────────────────────

  // Can the result have see-through pixels? With framing, only a transparent background makes
  // them; without it, only the source's own transparency does.
  function hasTransparency({ style, background, sourceAlpha }) {
    return hasFraming(style) ? background?.kind === "transparent" : !!sourceAlpha;
  }

  function chooseMime({ alpha, width, height }) {
    if (alpha) return "image/png";
    return width * height >= JPEG_MIN_PIXELS ? "image/jpeg" : "image/png";
  }

  return { MAX_EDGE, MIN_CROP, JPEG_MIN_PIXELS, RATIOS, GRADIENTS, LIMITS, DEFAULT_STYLE, DEFAULT_BACKGROUND,
    clamp, ratioById, fitCrop, applyRatio, moveCrop, resizeCrop, rotateCropQuarter, roundCrop, outputScale, outputSize,
    rotatedBounds, normalizeStyle, hasFraming, layout, normalizeHex, luminance, gradientById, insetTint, gradientLine,
    gradientCss, hasTransparency, chooseMime };
})();
if (typeof module !== "undefined") module.exports = ImageModel;
