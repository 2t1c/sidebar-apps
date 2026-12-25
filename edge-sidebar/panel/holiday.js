// The holiday layer (holiday.css, holiday-model.js): a string of lights along the top of the panel,
// light snow behind Today, the days until Christmas under Today's date, and the switch for them in
// Manage apps. Decoration only: nothing here takes a click, a focus stop or any room from a control.
// Loaded before panel/boot.js; panel files share one global scope.
{
  const M = HolidayModel;
  const toggle = document.getElementById("holiday-toggle");
  const read = () => { try { return localStorage.getItem(M.KEY); } catch { return null; } };
  const svg = (name, attrs = {}, ...children) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    el.append(...children);
    return el;
  };
  const decoration = (className) => {
    const el = document.createElement("div");
    el.className = className;
    el.setAttribute("aria-hidden", "true");
    return el;
  };

  // A strip that repeats one tile across any width.
  function strip(id, className, ...shapes) {
    return svg("svg", { class: className, width: "100%", height: "20", focusable: "false" },
      svg("defs", {}, svg("pattern", { id, width: M.TILE, height: 20, patternUnits: "userSpaceOnUse" }, ...shapes)),
      svg("rect", { width: "100%", height: "20", fill: `url(#${id})` }));
  }
  // The wire and the unlit glass stay still; the lit bulbs sit on top in five layers that breathe
  // out of step (opacity only), so the number of moving parts doesn't grow with the panel.
  function buildLights() {
    const bulbs = M.bulbs();
    const at = (b) => `translate(${b.x} ${b.y.toFixed(2)}) rotate(${b.tilt})`;
    const glass = "M0 .8C1.6 .8 2.3 1.9 2.3 2.9 2.3 4.1 1.1 4.9 0 5.4-1.1 4.9-2.3 4.1-2.3 2.9-2.3 1.9-1.6 .8 0 .8Z";
    let wire = `M0 ${M.wireY(0)}`;
    for (let x = 0; x < M.TILE; x += M.SWAG) wire += `Q${x + M.SWAG / 2} ${2 * M.wireY(M.SWAG / 2) - M.wireY(0)} ${x + M.SWAG} ${M.wireY(0)}`;
    const still = [svg("path", { d: wire, class: "holiday-wire" }),
      ...bulbs.flatMap((b) => [svg("path", { d: glass, transform: at(b), class: `holiday-bulb c${b.colour}` }), svg("rect", { x: -1.1, y: -.6, width: 2.2, height: 2, rx: .5, transform: at(b), class: "holiday-cap" })])];
    const lit = Array.from({ length: M.PHASES }, (_, phase) => strip(`holiday-lit-${phase}`, `holiday-lit p${phase}`,
      ...bulbs.filter((b) => b.phase === phase).map((b) => svg("g", { transform: at(b), class: `c${b.colour}` },
        svg("circle", { cy: 3, r: 11, fill: `url(#holiday-glow-${b.colour})` }),
        svg("path", { d: glass }), svg("ellipse", { cx: -.5, cy: 2.6, rx: .6, ry: .9, class: "holiday-glint" })))));
    const glows = svg("svg", { width: 0, height: 0 }, ...Array.from({ length: M.COLOURS }, (_, c) => svg("radialGradient", { id: `holiday-glow-${c}`, class: `c${c}` },
      ...[[0, .5], [.3, .26], [.65, .07], [1, 0]].map(([offset, opacity]) => svg("stop", { offset, "stop-color": "currentColor", "stop-opacity": opacity })))));
    const el = decoration("holiday-lights");
    el.append(glows, strip("holiday-string", "holiday-string", ...still), ...lit);
    return el;
  }

  function buildSnow() {
    const el = decoration("holiday-snow");
    for (const f of M.FLAKES) {
      const flake = document.createElement("i");
      if (f.crystal) {
        flake.className = "crystal";
        const arm = "M8 8V1.2M8 3.9 6 2.4M8 3.9l2-1.5";
        flake.append(svg("svg", { viewBox: "0 0 16 16" }, ...[0, 60, 120, 180, 240, 300].map((turn) => svg("path", { d: arm, transform: `rotate(${turn} 8 8)` }))));
      }
      flake.style.cssText = `left:${f.x}%;top:${f.y};width:${f.size}px;height:${f.size}px;--drift:${f.drift}px;animation-duration:${f.fall}s;animation-delay:${f.wait}s`;
      el.append(flake);
    }
    return el;
  }

  // A holly sprig drawn for 16 px: two leaves and three berries.
  const holly = () => svg("svg", { class: "holiday-holly", viewBox: "0 0 20 16", width: 20, height: 16, "aria-hidden": "true" },
    svg("path", { class: "leaf", d: "M9.6 9.4C8.6 8 8.7 6.7 9 5.6 7.6 6 6.7 5.5 6 4.4 5.3 5.2 4.2 5.2 2.8 4.5 3 5.6 2.3 6.5 .8 7.2 2 7.8 2.3 8.8 2 10 3.2 9.6 4.1 10 4.7 11.2 5.6 10.3 6.6 10.3 7.5 11 7.9 10 8.6 9.5 9.6 9.4Z" }),
    svg("path", { class: "leaf", d: "M10.4 9.4C11.4 8 11.3 6.7 11 5.6 12.4 6 13.3 5.5 14 4.4 14.7 5.2 15.8 5.2 17.2 4.5 17 5.6 17.7 6.5 19.2 7.2 18 7.8 17.7 8.8 18 10 16.8 9.6 15.9 10 15.3 11.2 14.4 10.3 13.4 10.3 12.5 11 12.1 10 11.4 9.5 10.4 9.4Z" }),
    svg("path", { class: "vein", d: "M8.8 9 3.2 7.3M11.2 9l5.6-1.7" }),
    svg("circle", { class: "berry", cx: 8.3, cy: 10.8, r: 1.9 }), svg("circle", { class: "berry", cx: 11.8, cy: 10.9, r: 1.9 }), svg("circle", { class: "berry", cx: 10, cy: 13.5, r: 1.9 }));

  const countdown = document.createElement("p");
  countdown.id = "today-holiday";
  const words = document.createElement("span");
  countdown.append(holly(), words);

  // One run of the lights or of the snow. It starts and ends at rest (bulbs lit, flakes in place), so
  // nothing jumps when it stops; leaving early only happens out of sight.
  const runs = { lights: { last: null, timer: 0 }, snow: { last: null, timer: 0 } };
  function rest(name, el) { clearTimeout(runs[name].timer); el?.classList.remove("playing"); }
  function play(name, el) {
    const now = Date.now();
    if (!el || document.hidden || !M.mayPlay(runs[name].last, now)) return;
    runs[name].last = now;
    el.classList.add("playing");
    runs[name].timer = setTimeout(rest, M.PLAY_MS + 500, name, el);
  }
  function playAll() { play("lights", lights); if (!focusView.hidden) play("snow", snow); }

  let lights = null, snow = null;
  function apply() {
    const now = new Date();
    const on = M.isOn(read()), show = on && M.inSeason(now);
    toggle.checked = on;
    if (show && !lights) {
      document.getElementById("topbar").after(lights = buildLights());
      focusView.prepend(snow = buildSnow());
      playAll();
    } else if (!show && lights) {
      rest("lights", lights); rest("snow", snow);
      lights.remove(); snow.remove();
      lights = snow = null;
    }
    const line = show ? M.countdown(now) : "";
    if (words.textContent !== line) words.textContent = line;
    if (line && !countdown.isConnected) todayHead.append(countdown);
    else if (!line) countdown.remove();
  }

  toggle.addEventListener("change", () => {
    try { toggle.checked ? localStorage.removeItem(M.KEY) : localStorage.setItem(M.KEY, "off"); } catch {}
    apply();
  });
  // Another sidebar window changed the switch; the day changed; the panel came back after a sleep.
  window.addEventListener("storage", (event) => { if (event.key === M.KEY || event.key === null) apply(); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { rest("lights", lights); rest("snow", snow); } else { apply(); playAll(); }
  });
  new MutationObserver(() => { if (focusView.hidden) rest("snow", snow); else playAll(); }).observe(focusView, { attributeFilter: ["hidden"] });
  setInterval(apply, 60000);
  apply();
}
