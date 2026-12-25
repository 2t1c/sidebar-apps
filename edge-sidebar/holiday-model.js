// The holiday layer's dates and layout (pure; tested in holiday-model.test.js). Everything goes by
// the local calendar: the lights, the snow and the countdown show from 1 December to 6 January and
// then go by themselves. The winter colours don't depend on any of this.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HolidayModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const KEY = "sidebar-holiday"; // localStorage, like the theme: "off", or nothing (on)
  const PITCH = 28;   // px between bulbs
  const SWAG = 84;    // px between the points the wire hangs from (three bulbs each)
  const COLOURS = 5;
  const PHASES = 5;   // one animated layer per phase, whatever the panel's width
  const TILE = PITCH * 15;

  const isOn = (stored) => stored !== "off";

  function inSeason(date) {
    const month = date.getMonth(), day = date.getDate();
    return month === 11 || (month === 0 && day <= 6);
  }

  const shows = (stored, date) => isOn(stored) && inSeason(date);

  // The line under Today's date. From the 26th there is nothing left to count.
  function countdown(date) {
    if (date.getMonth() !== 11) return "";
    const left = 25 - date.getDate();
    if (left < 0) return "";
    if (left === 0) return "Merry Christmas";
    if (left === 1) return "Tomorrow is Christmas";
    return `${left} days until Christmas`;
  }

  // The wire's height at x: a shallow curve between hanging points.
  const wireY = (x) => { const t = (((x % SWAG) + SWAG) % SWAG) / SWAG; return 0.5 + 4 * t * (1 - t) * 1.5; };

  // One tile of bulbs, repeated across the panel. Neighbours differ in colour and in phase.
  function bulbs() {
    return Array.from({ length: TILE / PITCH }, (_, i) => {
      const x = PITCH / 2 + i * PITCH;
      return { x, y: wireY(x), colour: i % COLOURS, phase: (i * 2 + 2 * Math.floor(i / COLOURS)) % PHASES, tilt: [-9, 4, 11, -5, 7][(i * 3) % 5] };
    });
  }

  // Lights and snow move for a short while when the panel is shown or Today opens, then rest:
  // a moving layer redraws the panel on every screen refresh, all day, if it never stops.
  const PLAY_MS = 25000;      // every holiday animation ends within this
  const REPLAY_MS = 120000;   // and can't start again sooner than this after its last start
  const mayPlay = (last, now) => last === null || now < last || now - last >= REPLAY_MS;

  // Few, small, mostly crystals. x (% of the view) and y are where a flake rests: the empty band under
  // the Day/Week switch, the side gutters, and the gap between a row's words and its icons.
  // size and drift in px, fall and wait in s. Fixed numbers, so every open looks composed.
  const FLAKES = [
    { x: 82, y: "66px", size: 11, drift: 10, fall: 23, wait: 0, crystal: true },
    { x: 65, y: "86px", size: 8, drift: -8, fall: 21, wait: 1.6, crystal: true },
    { x: 97, y: "27%", size: 8, drift: -5, fall: 24, wait: 0.8, crystal: true },
    { x: 0.6, y: "41%", size: 9, drift: 5, fall: 22, wait: 2.4, crystal: true },
    { x: 71, y: "63%", size: 10, drift: 9, fall: 24.5, wait: 0.3, crystal: true },
    { x: 97, y: "58%", size: 8, drift: -6, fall: 21.5, wait: 3, crystal: true },
    { x: 74, y: "79%", size: 8, drift: -9, fall: 22.5, wait: 1.2, crystal: true },
    { x: 0.6, y: "77%", size: 9, drift: 5, fall: 24, wait: 0, crystal: true },
    { x: 69, y: "94%", size: 11, drift: 8, fall: 23.5, wait: 1, crystal: true },
    { x: 34, y: "88%", size: 5, drift: -8, fall: 21, wait: 2 },
    { x: 50, y: "70%", size: 5, drift: 9, fall: 22, wait: 3 },
    { x: 90, y: "91%", size: 5, drift: -7, fall: 23, wait: 0.5 },
  ];

  return { KEY, PITCH, SWAG, TILE, COLOURS, PHASES, FLAKES, PLAY_MS, REPLAY_MS, mayPlay, isOn, inSeason, shows, countdown, wireY, bulbs };
});
