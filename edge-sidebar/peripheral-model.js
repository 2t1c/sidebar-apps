// Peripheral reading in the Reader: each line is split into 2 or 3 equal zones; the word nearest each
// zone's middle is the place to rest your eyes (a fixation), and the words around it are taken in from
// the side. Pure geometry here (words with their boxes in, lines and zones out); reader-peripheral.js
// measures the page and draws the marks.
const PeripheralModel = (() => {
  const SPOTS = [0, 2, 3];
  // The words of a text, with their offsets: [{ start, end }].
  function words(text) {
    const out = [];
    for (const m of String(text || "").matchAll(/[^\s ]+/g)) out.push({ start: m.index, end: m.index + m[0].length });
    return out;
  }
  // Words with boxes ({ left, right, top, bottom }) → lines: words whose boxes share a row, in order.
  // A word split over two lines (a hyphen break) has its first box; boxes with no width are skipped.
  function lines(boxed) {
    const out = [];
    for (const w of boxed) {
      if (!w.box || !(w.box.right > w.box.left)) continue;
      const mid = (w.box.top + w.box.bottom) / 2;
      const line = out[out.length - 1];
      if (line && mid > line.top && mid < line.bottom && w.box.left >= line.right - 1) {
        line.words.push(w); line.right = Math.max(line.right, w.box.right);
      } else out.push({ top: w.box.top, bottom: w.box.bottom, left: w.box.left, right: w.box.right, words: [w] });
    }
    return out;
  }
  // A line → its zones: { anchor, words } per zone. Each word goes to the zone its middle falls in;
  // the anchor is the zone's word nearest the zone's middle. Short lines (fewer words than zones)
  // get one zone per word.
  function zones(line, n) {
    const ws = line.words;
    if (!ws.length || !n) return [];
    const k = Math.min(n, ws.length);
    const width = Math.max(1, line.right - line.left), step = width / k;
    const out = Array.from({ length: k }, (_, z) => ({ center: line.left + step * (z + 0.5), words: [], anchor: null }));
    for (const w of ws) {
      const mid = (w.box.left + w.box.right) / 2;
      out[Math.max(0, Math.min(k - 1, Math.floor((mid - line.left) / step)))].words.push(w);
    }
    for (const z of out) {
      let best = null, bestD = Infinity;
      for (const w of z.words) { const d = Math.abs((w.box.left + w.box.right) / 2 - z.center); if (d < bestD) { bestD = d; best = w; } }
      z.anchor = best;
    }
    return out.filter((z) => z.words.length).map(({ anchor, words: w }) => ({ anchor, words: w }));
  }
  // The zone holding a character offset: zones are [{ words: [{ start, end }] }] in reading order.
  function zoneAt(zs, charIndex) {
    for (let i = zs.length - 1; i >= 0; i--) if (zs[i].words.length && zs[i].words[0].start <= charIndex) return i;
    return zs.length ? 0 : -1;
  }
  const next = (n) => SPOTS[(SPOTS.indexOf(Number(n) || 0) + 1) % SPOTS.length];
  const label = (n) => (Number(n) ? `Peripheral reading: ${n} spots a line` : "Peripheral reading: off");
  return { SPOTS, words, lines, zones, zoneAt, next, label };
})();
if (typeof module !== "undefined") module.exports = PeripheralModel;
