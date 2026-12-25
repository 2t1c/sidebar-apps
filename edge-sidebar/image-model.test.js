const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./image-model.js");

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const inside = (c, w, h) => assert.ok(c.x >= -1e-9 && c.y >= -1e-9 && c.x + c.w <= w + 1e-9 && c.y + c.h <= h + 1e-9, JSON.stringify(c));

test("ratio presets include the X article banner (5:2) and the 1920×368 wide banner", () => {
  const ids = M.RATIOS.map((r) => r.id);
  assert.deepEqual(ids, ["free", "1:1", "16:9", "9:16", "4:5", "x-banner", "wide-banner"]);
  near(M.ratioById("x-banner").ratio, 1500 / 600);
  near(M.ratioById("wide-banner").ratio, 1920 / 368);
  assert.equal(M.ratioById("nope").id, "free");
});

test("fitCrop finds the largest centred box of the ratio", () => {
  assert.deepEqual(M.fitCrop(1600, 1000, null), { x: 0, y: 0, w: 1600, h: 1000 });
  const wide = M.fitCrop(1600, 1000, 16 / 9);
  near(wide.w, 1600); near(wide.h, 900); near(wide.y, 50); near(wide.x, 0);
  const tall = M.fitCrop(1600, 1000, 9 / 16);
  near(tall.h, 1000); near(tall.w, 562.5); near(tall.x, (1600 - 562.5) / 2);
  for (const r of M.RATIOS) {
    const c = M.fitCrop(800, 1200, r.ratio);
    inside(c, 800, 1200);
    if (r.ratio) near(c.w / c.h, r.ratio);
  }
});

test("applyRatio keeps Free's box and refits other ratios around the box centre", () => {
  const crop = { x: 100, y: 100, w: 200, h: 300 };
  assert.deepEqual(M.applyRatio(crop, null, 1000, 1000), crop);
  const sq = M.applyRatio({ x: 0, y: 0, w: 100, h: 100 }, 1, 1000, 500);
  assert.deepEqual(sq, { x: 0, y: 0, w: 500, h: 500 });
  const banner = M.applyRatio({ x: 900, y: 0, w: 100, h: 100 }, 5 / 2, 1000, 1000);
  inside(banner, 1000, 1000); near(banner.w / banner.h, 2.5);
});

test("moveCrop clamps the box inside the image", () => {
  const c = { x: 10, y: 10, w: 100, h: 50 };
  assert.deepEqual(M.moveCrop(c, 30, 5, 400, 300), { x: 40, y: 15, w: 100, h: 50 });
  assert.deepEqual(M.moveCrop(c, -500, 999, 400, 300), { x: 0, y: 250, w: 100, h: 50 });
});

test("resizeCrop keeps the opposite corner and the ratio, inside the image", () => {
  const c = { x: 100, y: 100, w: 200, h: 100 }; // 2:1
  const se = M.resizeCrop(c, "se", 500, 220, 2, 1000, 1000);
  assert.equal(se.x, 100); assert.equal(se.y, 100); near(se.w / se.h, 2); near(se.w, 400);
  const nw = M.resizeCrop(c, "nw", 0, 0, 2, 1000, 1000);
  near(nw.x + nw.w, 300); near(nw.y + nw.h, 200); near(nw.w / nw.h, 2); inside(nw, 1000, 1000);
  const huge = M.resizeCrop(c, "se", 5000, 5000, 2, 1000, 600);
  inside(huge, 1000, 600); near(huge.w / huge.h, 2); near(huge.w, 900);
  const tiny = M.resizeCrop(c, "ne", 90, 500, 2, 1000, 1000);
  assert.ok(tiny.w >= M.MIN_CROP && tiny.h >= M.MIN_CROP); near(tiny.w / tiny.h, 2); near(tiny.y + tiny.h, 200);
});

test("free resize moves each side on its own and never flips", () => {
  const c = { x: 100, y: 100, w: 200, h: 100 };
  assert.deepEqual(M.resizeCrop(c, "sw", 50, 400, null, 1000, 1000), { x: 50, y: 100, w: 250, h: 300 });
  const flipped = M.resizeCrop(c, "se", 0, 0, null, 1000, 1000);
  assert.deepEqual(flipped, { x: 100, y: 100, w: M.MIN_CROP, h: M.MIN_CROP });
  inside(M.resizeCrop(c, "ne", 2000, -50, null, 1000, 1000), 1000, 1000);
});

test("a quarter turn carries the crop with the image", () => {
  const c = { x: 10, y: 20, w: 30, h: 40 }; // in a 100×200 image
  const cw = M.rotateCropQuarter(c, 100, 200, 1); // image becomes 200×100
  assert.deepEqual(cw, { x: 200 - 60, y: 10, w: 40, h: 30 });
  inside(cw, 200, 100);
  assert.deepEqual(M.rotateCropQuarter(cw, 200, 100, -1), c);
});

test("roundCrop gives whole pixels inside the image", () => {
  assert.deepEqual(M.roundCrop({ x: 0.4, y: 9.6, w: 562.5, h: 1000.2 }, 1600, 1000), { x: 0, y: 10, w: 563, h: 990 });
});

test("output keeps source resolution but caps the long edge at 4096", () => {
  assert.deepEqual(M.outputSize(1500, 600), { width: 1500, height: 600, scale: 1 });
  const big = M.outputSize(8000, 2000);
  assert.equal(big.width, 4096); assert.equal(big.height, 1024);
  assert.equal(M.outputSize(100, 9000).height, 4096);
});

test("rotated bounds", () => {
  const b = M.rotatedBounds(100, 50, 90);
  near(b.w, 50); near(b.h, 100);
  const z = M.rotatedBounds(100, 50, 0);
  near(z.w, 100); near(z.h, 50);
  const t = M.rotatedBounds(100, 100, 45);
  near(t.w, 100 * Math.SQRT2); near(t.h, 100 * Math.SQRT2);
});

test("layout with no framing is the crop itself", () => {
  const L = M.layout(1500, 600, M.DEFAULT_STYLE);
  assert.equal(L.width, 1500); assert.equal(L.height, 600);
  assert.equal(L.framed, false); assert.equal(L.shadow.alpha, 0);
  near(L.cardW, 1500); near(L.imageW, 1500); near(L.radius, 0);
});

test("frame pads by a share of each side, so an unrotated crop keeps its ratio", () => {
  const L = M.layout(1000, 400, { frame: 10 });
  assert.equal(L.width, 1200); assert.equal(L.height, 480);
  near(L.width / L.height, 2.5);
  assert.equal(L.framed, true);
});

test("inset adds a band around the image; radius is a share of the short side", () => {
  const L = M.layout(1000, 500, { inset: 4, radius: 10 });
  near(L.inset, 20); near(L.cardW, 1040); near(L.cardH, 540);
  near(L.radius, 54); near(L.innerRadius, 34);
  assert.equal(L.width, 1080); assert.equal(L.height, 540); // widened back to the crop's 2:1
  const pill = M.layout(400, 100, { radius: 50 });
  near(pill.radius, 50);
});

test("rotation grows the canvas to the rotated card, and the cap scales everything", () => {
  const L = M.layout(1000, 1000, { rotation: 15 });
  const b = M.rotatedBounds(1000, 1000, 15);
  assert.equal(L.width, Math.round(b.w)); near(L.rotation, Math.PI / 12);
  const big = M.layout(4000, 2000, { frame: 10, shadow: 50 });
  assert.equal(big.width, 4096); near(big.scale, 4096 / 4800);
  near(big.imageW, 4000 * big.scale);
  assert.ok(big.shadow.blur > 0 && big.shadow.alpha > 0.12);
});

test("a framed result keeps the crop's ratio, even rotated or inset", () => {
  for (const style of [{ inset: 3 }, { rotation: 7, frame: 5 }, { rotation: -15, inset: 8, frame: 20 }, { radius: 20 }]) {
    const L = M.layout(1500, 600, style);
    assert.ok(Math.abs(L.width / L.height - 2.5) < 0.01, JSON.stringify([style, L.width, L.height]));
    assert.ok(L.width >= M.rotatedBounds(L.cardW, L.cardH, style.rotation || 0).w - 1);
    assert.ok(L.height >= M.rotatedBounds(L.cardW, L.cardH, style.rotation || 0).h - 1);
  }
});

test("style values are clamped to the slider ranges", () => {
  assert.deepEqual(M.normalizeStyle({ frame: 99, inset: -3, radius: "12", shadow: NaN, rotation: -40 }),
    { frame: 25, inset: 0, radius: 12, shadow: 0, rotation: -15 });
  assert.equal(M.hasFraming({}), false);
  assert.equal(M.hasFraming({ rotation: -2 }), true);
});

test("hex validation", () => {
  assert.equal(M.normalizeHex("#FFF"), "#ffffff");
  assert.equal(M.normalizeHex("1a2B3c"), "#1a2b3c");
  assert.equal(M.normalizeHex("  #abc  "), "#aabbcc");
  for (const bad of ["", "#ab", "#abcd", "#gggggg", "red", null, undefined, "#1234567"]) assert.equal(M.normalizeHex(bad), null);
});

test("gradients: six presets, CSS and canvas agree on direction", () => {
  assert.equal(M.GRADIENTS.length, 6);
  for (const g of M.GRADIENTS) for (const s of g.stops) assert.equal(M.normalizeHex(s), s);
  assert.equal(M.gradientCss("dusk"), "linear-gradient(135deg, #2b5876, #4e4376)");
  const right = M.gradientLine(200, 100, 90);
  near(right.x0, 0); near(right.x1, 200); near(right.y0, 50); near(right.y1, 50);
  const down = M.gradientLine(200, 100, 180);
  near(down.y0, 0); near(down.y1, 100);
  const diag = M.gradientLine(100, 100, 135);
  near(diag.x0, 0); near(diag.y0, 0); near(diag.x1, 100); near(diag.y1, 100);
});

test("inset tint contrasts with the background", () => {
  assert.match(M.insetTint({ kind: "solid", color: "#ffffff" }), /^rgba\(0, 0, 0/);
  assert.match(M.insetTint({ kind: "solid", color: "#101010" }), /^rgba\(255, 255, 255/);
  assert.match(M.insetTint({ kind: "gradient", gradient: "night" }), /^rgba\(255/);
  assert.match(M.insetTint({ kind: "gradient", gradient: "peach" }), /^rgba\(0/);
});

test("PNG when there is transparency or the result is small; JPEG when opaque and large", () => {
  assert.equal(M.chooseMime({ alpha: true, width: 4096, height: 4096 }), "image/png");
  assert.equal(M.chooseMime({ alpha: false, width: 1500, height: 600 }), "image/png");
  assert.equal(M.chooseMime({ alpha: false, width: 1920, height: 1080 }), "image/jpeg");
  const solid = M.DEFAULT_BACKGROUND;
  assert.equal(M.hasTransparency({ style: {}, background: solid, sourceAlpha: true }), true);
  assert.equal(M.hasTransparency({ style: {}, background: { kind: "transparent" }, sourceAlpha: false }), false);
  assert.equal(M.hasTransparency({ style: { frame: 5 }, background: solid, sourceAlpha: true }), false);
  assert.equal(M.hasTransparency({ style: { radius: 5 }, background: { kind: "transparent" }, sourceAlpha: false }), true);
});
