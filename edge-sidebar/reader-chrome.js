// Quieter chrome (round 6). While you read, the top bar's controls and the player bar fade away after
// 3 s with no pointer movement or keys. They come back when the pointer moves near or over them, on any
// key that isn't a reading key (arrows, Page Up/Down, Home, End, Space), when focus goes into them, or
// when a menu, side panel or popover opens. They never hide while one of those is open, while the pacer
// runs, while the pointer rests on them or while keyboard focus is inside them. The chapter line on the top bar's
// edge stays. Opacity and visibility only (reader.css "Quieter chrome"), so the page never moves.
// ⋯ › "Hide controls while reading", on by default: localStorage "sidebar-reader-hide-chrome" ("1" / "0").
(() => {
  const KEY = "sidebar-reader-hide-chrome";
  const IDLE = 3000;
  const NEAR = 32; // px around a bar that counts as "near"
  const $ = (s) => document.querySelector(s);
  const top = $(".reader-top");
  const bar = $("#reader-bar");
  if (!top || !bar) return;
  // What holds the chrome on screen: the side panels and contents, every floating layer, dialogs and menus.
  const HOLD = ["#reader-hl-panel", "#reader-bm-panel", "#reader-search-panel", "#reader-insp", "#reader-xray", "#reader-words-panel",
    ".reader-floating", "[role=dialog]", "[role=menu]"].join(", ");
  const READING_KEYS = /^(Arrow(Left|Right|Up|Down)|Page(Up|Down)|Home|End| |Shift|Alt|Control|Meta|CapsLock)$/;
  const body = document.body;
  let on = (() => { try { return localStorage.getItem(KEY) !== "0"; } catch { return true; } })();
  let idle = 0, watch = 0;
  let pointer = null; // the last pointer position { x, y }

  const quiet = () => body.classList.contains("chrome-quiet");
  const shown = (el) => (el.checkVisibility ? el.checkVisibility() : el.getClientRects().length > 0);
  const inChrome = (el) => !!el && (top.contains(el) || bar.contains(el));
  function near(p) {
    if (!p) return false;
    if (p.y <= top.getBoundingClientRect().bottom + NEAR) return true;
    if (bar.hidden) return false;
    const r = bar.getBoundingClientRect();
    return p.y >= r.top - NEAR && p.x >= r.left - NEAR && p.x <= r.right + NEAR;
  }
  function held() {
    if (body.classList.contains("pane") || body.classList.contains("pacing")) return true;
    // Focus from the keyboard (a button you clicked keeps focus too, but that shouldn't pin the bars).
    const a = document.activeElement;
    if (inChrome(a) && a.matches(":focus-visible")) return true;
    for (const el of document.querySelectorAll(HOLD)) if (shown(el)) return true;
    // Contents is a column beside the text on wide windows (≥1100px), a drawer over it on narrow ones.
    const toc = $("#reader-toc");
    return !!toc && innerWidth < 1100 && shown(toc);
  }
  function arm() {
    clearTimeout(idle);
    if (on) idle = setTimeout(hide, IDLE);
  }
  function hide() {
    if (!on) return;
    if (held() || near(pointer)) { arm(); return; }
    body.classList.add("chrome-quiet");
    // While hidden, anything that opens (a popover over a selection, a panel from the keyboard) brings it back.
    clearInterval(watch);
    watch = setInterval(() => { if (held()) show(); }, 300);
  }
  function show() {
    clearInterval(watch);
    watch = 0;
    body.classList.remove("chrome-quiet");
    arm();
  }

  addEventListener("pointermove", (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    if (!quiet()) arm();
    else if (near(pointer)) show();
  }, { passive: true, capture: true });
  addEventListener("pointerdown", (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    if (quiet() && near(pointer)) show();
  }, { passive: true, capture: true });
  addEventListener("keydown", (event) => {
    if (READING_KEYS.test(event.key)) return; // reading goes on in the quiet
    if (quiet()) show(); else arm();
  }, true);
  addEventListener("focusin", (event) => { if (inChrome(event.target)) show(); }, true);

  // ⋯ › Hide controls while reading (before the shortcuts row).
  const row = document.createElement("button");
  row.type = "button";
  row.id = "reader-chrome-toggle";
  row.className = "reader-icon reader-more-item";
  row.title = "Fade the top bar and the player away while you read; move the pointer to the top or bottom to bring them back";
  row.setAttribute("aria-label", "Hide controls while reading");
  row.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16" opacity=".4"/><path d="M4 19h16" opacity=".4"/><path d="M7 10h10M7 14h7"/></svg>';
  const help = $("#reader-help-toggle");
  if (help) help.before(row); else { const menu = $("#reader-more-menu"); if (menu) menu.append(row); }
  function apply() {
    row.setAttribute("aria-pressed", String(on));
    body.classList.toggle("chrome-auto", on);
    if (on) arm(); else show();
  }
  row.addEventListener("click", () => {
    on = !on;
    try { localStorage.setItem(KEY, on ? "1" : "0"); } catch {}
    apply();
  });
  // Another Reader tab changed it.
  addEventListener("storage", (event) => {
    if (event.key !== KEY) return;
    on = event.newValue !== "0";
    apply();
  });
  apply();
  window.ReaderChrome = { get on() { return on; }, quiet, show, hide };
})();
