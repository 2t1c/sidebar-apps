// Applies the saved theme before the page paints. Auto follows the system (dark → autumn).
(() => {
  const KEY = "reader-theme";
  const media = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    let pref = "auto";
    try { pref = localStorage.getItem(KEY) || "auto"; } catch {}
    document.documentElement.dataset.themePref = pref;
    document.documentElement.dataset.theme = pref === "auto" ? (media.matches ? "autumn" : "parchment") : pref;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#17110f";
  };
  apply();
  media.addEventListener("change", apply);
  window.ReaderTheme = { KEY, apply, set(pref) { try { localStorage.setItem(KEY, pref); } catch {} apply(); } };
})();
