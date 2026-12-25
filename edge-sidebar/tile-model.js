// Pure logic for split screen: one stable window that keeps its tab, one swap window that
// shows whatever you send to it. Shared by tile.js (worker) and tests.
const TileModel = (() => {
  const SESSION_KEY = "tile_session_v1";
  const SETTINGS_KEY = "tile_settings_v1";
  const MIN_WIDTH = 360;
  const DEFAULT_SETTINGS = { ratio: 0.5, stableSide: "left", follow: true };

  const clampRatio = (area, ratio) => {
    const min = Math.min(0.5, MIN_WIDTH / Math.max(1, area.width));
    return Math.min(1 - min, Math.max(min, Number(ratio) || 0.5));
  };

  // Two windows side by side filling the screen's work area. `ratio` is the stable side's share.
  function layout(area, ratio = 0.5, stableSide = "left") {
    const r = clampRatio(area, ratio);
    const stableWidth = Math.round(area.width * r);
    const swapWidth = area.width - stableWidth;
    const box = (left, width) => ({ left, top: area.top, width, height: area.height });
    return stableSide === "right"
      ? { stable: box(area.left + swapWidth, stableWidth), swap: box(area.left, swapWidth) }
      : { stable: box(area.left, stableWidth), swap: box(area.left + stableWidth, swapWidth) };
  }

  // One window was resized or moved: the other takes the rest of the width beside it.
  // Returns the partner's bounds and the new ratio, or null when nothing should change.
  function partnerFor(area, moved, movedRole, stableSide = "left") {
    const movedOnLeft = (movedRole === "stable") === (stableSide === "left");
    const width = Math.max(MIN_WIDTH, Math.min(area.width - MIN_WIDTH, Math.round(moved.width)));
    const partner = movedOnLeft
      ? { left: area.left + width, top: area.top, width: area.width - width, height: area.height }
      : { left: area.left, top: area.top, width: area.width - width, height: area.height };
    const stableWidth = movedRole === "stable" ? width : area.width - width;
    return { partner, ratio: +(stableWidth / area.width).toFixed(4) };
  }

  const sameBounds = (a, b, slack = 4) => ["left", "top", "width", "height"]
    .every((key) => Math.abs((a?.[key] ?? NaN) - (b?.[key] ?? NaN)) <= slack);

  // The work area of the display that holds most of a window.
  function displayFor(displays, bounds) {
    let best = displays.find((d) => d.isPrimary) || displays[0];
    let bestOverlap = -1;
    for (const d of displays) {
      const a = d.workArea;
      const w = Math.max(0, Math.min(bounds.left + bounds.width, a.left + a.width) - Math.max(bounds.left, a.left));
      const h = Math.max(0, Math.min(bounds.top + bounds.height, a.top + a.height) - Math.max(bounds.top, a.top));
      if (w * h > bestOverlap) { bestOverlap = w * h; best = d; }
    }
    return best ? best.workArea : null;
  }

  // Cycling: the next tab of the stable window (skipping the stable tab), counting from where the
  // tab now on the swap side came from. `tabs` are the stable window's tabs in order.
  function cycleTarget(tabs, stableTabId, homeIndex, dir = 1) {
    const candidates = tabs.filter((t) => t.id !== stableTabId);
    if (!candidates.length) return null;
    if (dir > 0) return (candidates.find((t) => t.index >= homeIndex) || candidates[0]).id;
    const before = candidates.filter((t) => t.index < homeIndex);
    return (before.length ? before[before.length - 1] : candidates[candidates.length - 1]).id;
  }

  // Where a tab returning from the swap side goes back in the stable window.
  function returnIndex(homeIndex, tabCount) {
    return Math.max(0, Math.min(Number.isFinite(homeIndex) ? homeIndex : tabCount, tabCount));
  }

  // A tab at `taken` leaves the stable window for the swap side while the tab coming back belongs
  // at `home`. Returns where the returning tab goes and where the leaving tab's place will be.
  // (taken === null: the tab came from another window, so it has no place in the strip.)
  function slots(home, taken, returning = true) {
    if (taken === null) return { returnAt: home, nextHome: null };
    if (!returning) return { returnAt: home, nextHome: taken };
    return taken < home ? { returnAt: home - 1, nextHome: taken } : { returnAt: home, nextHome: taken + 1 };
  }

  return { slots, SESSION_KEY, SETTINGS_KEY, MIN_WIDTH, DEFAULT_SETTINGS, layout, partnerFor, sameBounds, displayFor,
    cycleTarget, returnIndex, clampRatio };
})();
if (typeof module !== "undefined") module.exports = TileModel;
