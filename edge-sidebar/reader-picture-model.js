// Enlarging a picture in the Reader, the pure part (reader-picture.js draws it; tests).
var ReaderPictureModel = (() => {
  const oneLine = (s) => String(s || "").replace(/\s+/g, " ").trim();
  // Ornaments, dividers and icons aren't worth enlarging: both sides 120 px, or one of 240 with a real other side.
  const worth = (w, h) => (w >= 120 && h >= 120) || (Math.max(w, h) >= 240 && Math.min(w, h) >= 64);
  // The scale that shows the whole picture in the window (a small one grows, up to twice its size).
  const fit = (w, h, boxW, boxH) => Math.min(2, boxW / Math.max(1, w), boxH / Math.max(1, h));
  // Zoomed in: the picture's own size; when that is no real step from fitting, twice the fitted size.
  const zoomed = (fitted) => (fitted < 0.8 ? 1 : fitted * 2);
  const clamp = (scale, fitted) => Math.max(fitted, Math.min(Math.max(4, fitted * 4), scale));
  // Where to scroll so that the point under the pointer stays there when the scale changes.
  // at: the pointer in the box; scroll: now; pad: the picture's margin in the box before and after.
  const keep = (at, scroll, from, to, padFrom = 0, padTo = 0) => Math.max(0, ((at + scroll - padFrom) / from) * to + padTo - at);
  // The caption: the paragraph after the picture when it reads like one ("Figure 3. …", "Map of …"),
  // else the picture's alt text unless that is only a file name or a word like "image".
  function caption(alt, after) {
    const next = oneLine(after), own = oneLine(alt);
    if (next && next.length <= 400 && /^(fig(ure|\.)?|map|plate|table|chart|diagram|illustration|photo(graph)?|image)\b/i.test(next)) return next;
    return !own || /^(image|picture|photo|img|figure|illustration|cover|unknown|alt)\W*\d*$/i.test(own) || /^\S+\.(jpe?g|png|gif|svg|webp)$/i.test(own) ? "" : own;
  }
  return { worth, fit, zoomed, clamp, keep, caption };
})();
if (typeof module !== "undefined") module.exports = ReaderPictureModel;
