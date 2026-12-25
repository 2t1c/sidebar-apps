// Apply the theme before styles paint. With no saved choice the panel follows
// the system appearance (Auto); Light and Dark pin a theme.
(() => {
  const key = "sidebar-theme-pref";
  const media = matchMedia("(prefers-color-scheme: dark)");
  const read = () => { try { return localStorage.getItem(key); } catch { return null; } };
  const pinned = (pref) => pref === "autumn" || pref === "parchment";
  const apply = () => {
    const pref = read();
    document.documentElement.dataset.themePref = pinned(pref) ? pref : "system";
    document.documentElement.dataset.theme = pinned(pref) ? pref : media.matches ? "autumn" : "parchment";
  };
  // The old rail toggle stored a theme under this key; the new default is Auto.
  try { localStorage.removeItem("sidebar-apps-theme"); } catch {}
  apply();
  media.addEventListener("change", apply);
  window.addEventListener("focus", apply); // catch up if the system changed while hidden
  window.addEventListener("storage", (event) => { if (event.key === key || event.key === null) apply(); });
  window.SidebarTheme = { key, apply };
})();
