// The rail shows as many pinned apps as fit. Everything else remains in the
// searchable app drawer, in the same saved order.
const RailModel = (() => {
  function partition(entries, capacity) {
    const builtIns = entries.filter((entry) => typeof entry === "string").length;
    let websiteSlots = Math.max(0, Math.floor(capacity) - builtIns);
    const visible = [];
    const overflow = [];
    const library = [];
    for (const entry of entries) {
      if (typeof entry === "string") visible.push(entry);
      else if (entry.inRail === false) library.push(entry);
      else if (websiteSlots > 0) { visible.push(entry); websiteSlots--; }
      else overflow.push(entry);
    }
    return { visible, overflow, library };
  }

  // Reordering a subset must not move apps that are currently in the drawer.
  function reorderVisible(entries, visibleOrder, identity) {
    const visibleIds = new Set(visibleOrder.map(identity));
    let nextVisible = 0;
    return entries.map((entry) => visibleIds.has(identity(entry)) ? visibleOrder[nextVisible++] : entry);
  }

  return { partition, reorderVisible };
})();

if (typeof module !== "undefined") module.exports = RailModel;
