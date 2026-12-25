// The Reader on a phone, in headless Chrome with touch and a phone's notch and home-bar insets:
// 390×844 and 844×390 (and 360 and 430 wide, and iPad sizes, for the layout). Small generated books, a
// throwaway secret and store, a fake OpenRouter; silent. Run: npm run e2e:phone
// (-- --worker: the same against a purely local `wrangler dev`; SHOTS=<dir> keeps screenshots.)
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { sleep, pick, newSecret, fakeOpenRouter, startNode, startWorker, makeEpub, para, startBrowser, checker, LAYOUT, layoutOk } from "./helpers.mjs";
const BookModel = createRequire(import.meta.url)("../../app/shared/book-model.js");

const onWorker = process.argv.includes("--worker");
const tmp = mkdtempSync(join(tmpdir(), "reader-phone-"));
const shots = process.env.SHOTS || "";
if (shots) mkdirSync(shots, { recursive: true });
const secret = newSecret(), port = pick(24210, 180);
const BASE = `http://127.0.0.1:${port}/r/${secret}/`;
const c = checker();
const or = await fakeOpenRouter();
const start = () => (onWorker ? startWorker({ secret, port, inspectorPort: pick(24720, 60), dir: mkdtempSync(join(tmp, "w-")), openrouter: or.base }) : startNode({ secret, port, dataDir: join(tmp, "data"), openrouter: or.base }));
let server = await start(), browser = null;

const NOTCH = { portrait: { top: 59, bottom: 34, left: 0, right: 0 }, landscape: { top: 0, bottom: 21, left: 59, right: 59 } };
// Nothing to tap or read under the notch or the home bar; a list that scrolls must clear the home bar at its end.
const INSET_CHECK = (i) => `(() => { const bad = []; const w = innerWidth, h = innerHeight;
  const scrollers = [...document.querySelectorAll(".sheet, .sheet *, .drawer, .drawer *")].filter((e) => e.checkVisibility() && e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY));
  for (const s of scrollers) { s.dataset.was = s.scrollTop; s.scrollTop = s.scrollHeight; }
  const inList = (el) => scrollers.some((s) => s.contains(el));
  for (const el of document.querySelectorAll("button, select, summary, textarea, #r-text [data-i]")) { if (!el.checkVisibility() || el.classList.contains("turn") || getComputedStyle(el).visibility === "hidden") continue;
    for (const r of el.matches("[data-i]") ? el.getClientRects() : [el.getBoundingClientRect()]) { if (!r.width || r.right < 0 || r.left > w || r.bottom < 0 || r.top > h) continue;
      if (document.getElementById("reader-view").hidden) { if (r.left < ${i.left} - 0.5 || r.right > w - ${i.right} + 0.5) bad.push(el.id || el.className); continue; }
      if ((!inList(el) && r.top < ${i.top} - 0.5) || r.bottom > h - ${i.bottom} + 0.5 || r.left < ${i.left} - 0.5 || r.right > w - ${i.right} + 0.5) bad.push((el.id || el.className || el.dataset.i) + " " + [r.left, r.top, r.right, r.bottom].map(Math.round)); } }
  for (const s of scrollers) { s.scrollTop = s.dataset.was; delete s.dataset.was; }
  return bad.slice(0, 6); })()`;
const PARA = (nth = 0) => `(() => { const v = document.getElementById("r-pages").getBoundingClientRect(); const out = [];
  for (const p of document.querySelectorAll("#r-text p[data-i]")) { const r = [...p.getClientRects()].find((x) => x.height > 20 && x.left >= v.left - 2 && x.right <= v.right + 2 && x.top >= v.top - 2 && x.top < v.bottom - 40); if (r) out.push({ i: Number(p.dataset.i), x: r.left + r.width / 2, y: r.top + 10 }); }
  return out[${nth}] || out[0] || null; })()`;
const theme = (t) => `document.querySelector('[data-theme-pick="${t}"]').click()`;

try {
  browser = await startBrowser(pick(24450, 90));
  const P = await browser.page("phone", 390, 844, shots);
  const insets = async (i) => P.s("Emulation.setSafeAreaInsetsOverride", { insets: i }).then(() => true, () => false);
  const hasInsets = await insets(NOTCH.portrait);
  console.log(`  (notch insets ${hasInsets ? "emulated" : "not supported by this Chrome"})`);
  const portrait = async (w = 390, h = 844) => { await P.size(w, h); await insets(NOTCH.portrait); await sleep(700); };
  const landscape = async (w = 844, h = 390) => { await P.size(w, h); await insets(NOTCH.landscape); await sleep(700); };
  const layout = async (label, size = "portrait") => {
    const l = await P.ev(LAYOUT), b = hasInsets ? await P.ev(INSET_CHECK(NOTCH[size])) : [];
    c.check(`layout: ${label}`, layoutOk(l) && !b.length, { ...l, insets: b });
  };

  // ── Books to add ──
  const epub = makeEpub(join(tmp, "A phone book.epub"), { title: "A phone book with quite a long title for a small screen", author: "Test Author", chapters: 5, paras: 14, pictures: 2 });
  const md = "# Notes on reading\n\nSome **bold** words and a [link](https://example.com).\n\n## Second part\n\n- a point\n- another point\n\n> A quote.\n";
  writeFileSync(join(tmp, "Notes.md"), md);
  writeFileSync(join(tmp, "Plain.txt"), Array.from({ length: 8 }, (_, i) => para(i + 40, 3)).join("\n\n"));
  writeFileSync(join(tmp, "Broken.epub"), "this is not a zip");

  // ── Library, empty; installable ──
  await P.go(BASE);
  await P.until(`!document.getElementById("library-view").hidden && !document.getElementById("lib-empty").hidden`, 15000, "the empty library");
  c.check("the library opens and calls this device a phone", (await P.ev(`document.getElementById("lib-saved").textContent`)).trim() === "Saved on this phone");
  await P.until(`navigator.serviceWorker.ready.then((r) => !!r.active)`, 15000, "the service worker");
  const inst = await P.ev(`(async () => { const m = await (await fetch("manifest.webmanifest")).json(); const size = (src) => new Promise((r) => { const i = new Image(); i.onload = () => r(i.naturalWidth + "x" + i.naturalHeight); i.onerror = () => r("missing"); i.src = src; });
    return { display: m.display, start: m.start_url, scope: m.scope, name: m.short_name || m.name, bg: m.background_color, icons: await Promise.all(m.icons.map(async (i) => [i.sizes, i.purpose || "any", await size(i.src)])), apple: await size(document.querySelector('link[rel="apple-touch-icon"]').getAttribute("href")), capable: document.querySelector('meta[name="apple-mobile-web-app-capable"]').content, cover: /viewport-fit=cover/.test(document.querySelector('meta[name="viewport"]').content) }; })()`);
  c.check("installable: standalone manifest inside the secret path, 192 and 512 icons and a maskable one at their real sizes, an Apple touch icon and iOS meta tags", inst.display === "standalone" && inst.start === "./" && inst.scope === "./" && inst.icons.every(([s, , r]) => s === r) && inst.icons.some(([s]) => s === "192x192") && inst.icons.some(([s]) => s === "512x512") && inst.icons.some(([, p]) => p === "maskable") && inst.apple === "180x180" && inst.capable === "yes" && inst.cover, inst);
  const errs = await P.s("Page.getInstallabilityErrors").catch(() => null);
  c.check("Chrome finds nothing that stops it being installed", !!errs && errs.installabilityErrors.every((e) => e.errorId === "in-incognito"), errs);
  await layout("empty library, 390×844");

  // ── Add a book: one opens; several are added in turn ──
  await P.files("#lib-file", [epub]);
  await P.until(`/^#\\/book\\//.test(location.hash) && document.querySelectorAll("#r-text [data-i]").length > 5`, 30000, "the book opening");
  const d0 = await P.debug();
  c.check("one picked file opens, as one page at a time", d0.cols === 1 && d0.spread === 0, d0);
  await layout("reader with cover, 390×844");
  const fs = await P.ev(`parseFloat(getComputedStyle(document.getElementById("r-text")).fontSize)`);
  c.check("a phone starts with 18 px text", fs === 18, fs);
  await P.tapEl("#r-library");
  await P.until(`!document.getElementById("library-view").hidden && document.querySelectorAll("#lib-grid .book").length === 1`, 10000, "library");
  await P.files("#lib-file", [join(tmp, "Notes.md"), join(tmp, "Broken.epub"), join(tmp, "Plain.txt")]);
  await P.until(`document.querySelectorAll("#lib-grid .book").length === 3 && !document.getElementById("lib-message").hidden`, 30000, "three books").catch(async (e) => { throw new Error(`${e.message} ${await P.ev(`JSON.stringify([document.getElementById("lib-message").textContent, document.getElementById("lib-status").textContent, document.getElementById("toast").textContent, location.hash, document.querySelectorAll("#lib-grid .book").length])`)}`); });
  const sum = await P.ev(`({ text: document.getElementById("lib-message").textContent, hash: location.hash, status: document.getElementById("lib-status").textContent, off: document.getElementById("lib-add").disabled })`);
  c.check("several are added in turn, with one summary that names the one that failed, and nothing opens", /^Added 2 books · Couldn't add 1: Broken\.epub \(/.test(sum.text) && !/book\//.test(sum.hash) && !sum.status && !sum.off, sum);
  await layout("library with three books, 390×844");
  await P.files("#lib-file", [join(tmp, "Notes.md"), epub]);
  await P.until(`/2 already in your library/.test(document.getElementById("toast").textContent)`, 20000, "already there");
  c.check("files that are already there are counted, not added again", (await P.ev(`document.querySelectorAll("#lib-grid .book").length`)) === 3);
  if (shots) { await P.ev(theme("parchment")); await sleep(2600); await P.shot("phone-portrait-library-light"); await P.ev(theme("autumn")); await sleep(300); await P.shot("phone-portrait-library-dark"); }

  // ── Markdown ──
  await P.ev(`[...document.querySelectorAll("#lib-grid .book")].find((b) => /Notes/.test(b.textContent)).querySelector(".book-open").click()`);
  await P.until(`/Notes/.test(document.getElementById("r-book").textContent) && document.querySelectorAll("#r-text [data-i]").length > 1`, 10000, "the notes").catch(async (e) => { throw new Error(`${e.message} ${await P.ev(`JSON.stringify([document.getElementById("r-book").textContent, location.hash, document.querySelectorAll("#r-text [data-i]").length, document.getElementById("r-message").textContent, document.getElementById("toast").textContent, [...document.querySelectorAll("#lib-grid .book")].map((b) => b.textContent)])`)}`); });
  const mdRead = await P.ev(`(async () => { const r = await BookStore.get(Reader.id); return { paragraphs: r.paragraphs, title: r.title, headings: [...document.querySelectorAll("#r-text h1, #r-text h2, #r-text h3, #r-text [role=heading]")].length }; })()`);
  const want = BookModel.markdownBook(md);
  c.check("a .md file reads as Markdown: the same paragraphs the extension makes, no # or ** left", JSON.stringify(mdRead.paragraphs) === JSON.stringify(want.paragraphs) && !/[#*]{2}|^#/.test(mdRead.paragraphs.join("\n")), mdRead);
  await layout("Markdown book, 390×844");
  await P.tapEl("#r-library");
  await P.until(`!document.getElementById("library-view").hidden`);

  // ── Reading: swipe, edges, contents, bookmark, note ──
  await P.ev(`[...document.querySelectorAll("#lib-grid .book")].find((b) => /A phone book/.test(b.textContent)).querySelector(".book-open").click()`);
  await P.until(`/phone book/.test(document.getElementById("r-book").textContent) && Reader.debug().seg`, 10000, "the book again");
  await sleep(400);
  const s0 = await P.debug();
  await P.swipe(330, 60, 420);
  const s1 = await P.debug();
  await P.tap(382, 420);
  const s2 = await P.debug();
  await P.tap(8, 420);
  const s3 = await P.debug();
  c.check("swipe and edge taps turn one page", s1.spread === s0.spread + 1 && s2.spread === s1.spread + 1 && s3.spread === s1.spread, [s0.spread, s1.spread, s2.spread, s3.spread]);
  await layout("text page, 390×844");
  await P.tapEl("#r-toc-toggle");
  await sleep(350);
  await layout("contents drawer, 390×844");
  if (shots) { await P.ev(theme("parchment")); await sleep(200); await P.shot("phone-portrait-contents-light"); await P.ev(theme("autumn")); await sleep(200); await P.shot("phone-portrait-contents-dark"); }
  await P.ev(`(() => { const b = [...document.querySelectorAll("#r-toc-list .toc-item")][0]; b.dataset.pick = "1"; return b.textContent; })()`);
  await P.tapEl(`#r-toc-list [data-pick="1"]`);
  await sleep(400);
  c.check("Contents goes to a chapter and closes", (await P.ev(`document.getElementById("r-toc").hidden`)) && /Chapter 1/.test((await P.debug()).chapter), await P.debug());
  // The note marker: turn until it's on the page.
  let marker = null;
  for (let i = 0; i < 6 && !marker; i++) {
    marker = await P.ev(`(() => { const v = document.getElementById("r-pages").getBoundingClientRect(); const b = [...document.querySelectorAll("#r-text [data-note]")].find((x) => { const r = x.getBoundingClientRect(); return r.left > v.left && r.right < v.right; }); if (!b) return null; b.dataset.pick = "n"; return true; })()`);
    if (!marker) await P.swipe(330, 60, 420);
  }
  if (marker) {
    await P.tapEl(`#r-text [data-pick="n"]`);
    await sleep(200);
    c.check("a footnote opens in a popover that fits", await P.ev(`!document.getElementById("r-note").hidden && /short note/.test(document.getElementById("r-note-text").textContent)`));
    await layout("footnote popover, 390×844");
    await P.tapEl("#r-note-close");
  } else c.check("a footnote opens in a popover that fits", false, "no marker found");
  await P.tapEl("#r-mark");
  await sleep(300);
  c.check("bookmark", (await P.debug()).marks === 1);

  // ── Play from here, highlight, note with the keyboard up ──
  const at = await P.ev(PARA(1));
  await P.tap(at.x, at.y);
  await sleep(250);
  c.check("tapping a paragraph offers Play from here", await P.ev(`!document.getElementById("r-play-here").hidden`));
  await layout("Play from here, 390×844");
  await P.ev(`(() => { const p = document.querySelector('#r-text [data-i="${at.i}"]'); const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); const n = w.nextNode(); const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, Math.min(24, n.length)); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
  await P.until(`!document.getElementById("r-hl-bar").hidden`, 4000, "the highlight bar");
  await layout("highlight bar, 390×844");
  if (shots) await P.shot("phone-portrait-highlight-dark");
  await P.tapEl(`#r-hl-bar [data-hl-color="green"]`);
  await sleep(300);
  c.check("highlight", (await P.debug()).highlights === 1);
  await P.ev(`getSelection().removeAllRanges()`);
  const hlAt = await P.ev(`(() => { const p = document.querySelector('#r-text [data-i="${at.i}"]'); const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); const n = w.nextNode(); const r = document.createRange(); r.setStart(n, 2); r.setEnd(n, 6); const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  await P.tap(hlAt.x, hlAt.y);
  await sleep(250);
  c.check("tapping a highlight opens its box", await P.ev(`!document.getElementById("r-hl-pop").hidden`));
  await layout("highlight box, 390×844");
  await P.tapEl("#r-hl-pop-edit");
  await sleep(300);
  // A keyboard: the visual viewport is shorter than the page (iOS and Android with resizes-visual).
  await P.ev(`(() => { const vv = window.visualViewport; Object.defineProperty(vv, "height", { configurable: true, get: () => 420 }); Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => 0 }); vv.dispatchEvent(new Event("resize")); })()`);
  await sleep(250);
  const kb = await P.ev(`(() => { const r = document.getElementById("r-hl-note").getBoundingClientRect(), t = document.getElementById("r-hl-note-text").getBoundingClientRect(), b = document.getElementById("r-hl-note-save").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, text: t.bottom, save: b.bottom, font: parseFloat(getComputedStyle(document.getElementById("r-hl-note-text")).fontSize) }; })()`);
  c.check("with the keyboard up (420 px left) the note box, its text and Save are all above it, and the text is 16 px or more (iOS doesn't zoom)", kb.top >= 0 && kb.text <= 420 && kb.save <= 420 && kb.font >= 16, kb);
  if (shots) await P.shot("phone-portrait-note-dark");
  await P.ev(`(() => { delete visualViewport.height; delete visualViewport.offsetTop; visualViewport.dispatchEvent(new Event("resize")); })()`);
  await P.ev(`document.getElementById("r-hl-note-text").value = "A note from the phone"`);
  await P.tapEl("#r-hl-note-save");
  await sleep(400);

  // ── Aa, Listen offline, player ──
  await P.tapEl("#r-settings");
  await sleep(300);
  await layout("Aa panel, 390×844");
  c.check("every select is 16 px or more (iOS doesn't zoom)", await P.ev(`[...document.querySelectorAll("select, textarea, input[type=text]")].every((e) => parseFloat(getComputedStyle(e).fontSize) >= 16)`));
  if (shots) { await P.ev(theme("parchment")); await sleep(200); await P.shot("phone-portrait-aa-light"); await P.ev(theme("autumn")); await sleep(200); await P.shot("phone-portrait-aa-dark"); }
  await P.tapEl("#r-font-up");
  await P.tap(195, 100);
  await sleep(300);
  await P.tapEl("#r-audio");
  await P.until(`document.querySelectorAll("#r-chapters li").length >= 4`, 10000, "the chapters");
  await layout("Listen offline, 390×844");
  if (shots) { await P.ev(theme("parchment")); await sleep(200); await P.shot("phone-portrait-offline-light"); await P.ev(theme("autumn")); await sleep(200); await P.shot("phone-portrait-offline-dark"); }
  await P.ev(`document.querySelector("#r-chapters li button").click()`);
  await sleep(400);
  if (await P.ev(`!document.getElementById("confirm").hidden`)) { await layout("cost confirmation, 390×844"); await P.tapEl("#confirm-yes"); }
  await P.until(`/Remove|Saved|Play/.test(document.querySelector("#r-chapters li").textContent)`, 25000, "a chapter made and saved");
  c.check("a chapter of audio is made and saved on the phone (fake OpenRouter)", (await P.ev(`SavedAudio.forBook(Reader.id).length`)) === 1);
  await layout("Listen offline with a saved chapter, 390×844");
  await P.tapEl("#r-audio-close");
  await sleep(300);
  await P.tapEl("#r-play");
  await P.until(`document.getElementById("r-play").getAttribute("aria-label") === "Pause"`, 8000, "playing");
  await sleep(500);
  await layout("playing, 390×844");
  for (let i = 0; i < 3; i++) await P.tapEl("#r-rate");
  await P.tapEl("#r-sleep");
  await sleep(200);
  await layout("playing at another speed with a sleep timer, 390×844");
  if (shots) { await P.ev(theme("parchment")); await sleep(250); await P.shot("phone-portrait-reader-light"); await P.ev(theme("autumn")); await sleep(250); await P.shot("phone-portrait-reader-dark"); }

  // ── Landscape, and narrower and wider phones ──
  await landscape();
  const dl = await P.debug();
  c.check("turning the phone keeps the place and stays one page", dl.cols === 1 && dl.visible[1] >= (dl.current.index ?? 0) - 1, dl);
  await layout("reader, 844×390", "landscape");
  if (shots) { await P.ev(theme("parchment")); await sleep(250); await P.shot("phone-landscape-reader-light"); await P.ev(theme("autumn")); await sleep(250); await P.shot("phone-landscape-reader-dark"); }
  await P.tapEl("#r-play");
  await P.tapEl("#r-settings"); await sleep(300); await layout("Aa panel, 844×390", "landscape");
  if (shots) { await P.ev(theme("parchment")); await sleep(200); await P.shot("phone-landscape-aa-light"); await P.ev(theme("autumn")); }
  await P.tap(90, 80); await sleep(300);
  await P.tapEl("#r-toc-toggle"); await sleep(350); await layout("contents drawer, 844×390", "landscape");
  await P.tapEl("#r-tab-hls"); await sleep(200);
  c.check("the highlight and its note are listed", await P.ev(`/A note from the phone/.test(document.getElementById("r-hl-list").textContent)`));
  await layout("highlights drawer, 844×390", "landscape");
  if (shots) await P.shot("phone-landscape-highlights-dark");
  await P.tap(760, 200); await sleep(350);
  await P.tapEl("#r-audio"); await P.until(`document.querySelectorAll("#r-chapters li").length >= 4`, 8000, "chapters"); await layout("Listen offline, 844×390", "landscape");
  await P.tapEl("#r-audio-close"); await sleep(250);
  for (const [w, h] of [[360, 780], [430, 932]]) {
    await portrait(w, h);
    await layout(`reader, ${w}×${h}`);
    await P.tapEl("#r-settings"); await sleep(250); await layout(`Aa panel, ${w}×${h}`); await P.tap(w / 2, 100); await sleep(250);
    await P.tapEl("#r-toc-toggle"); await sleep(350); await layout(`contents drawer, ${w}×${h}`); await P.ev(`document.getElementById("r-scrim").click()`); await sleep(300);
    await P.tapEl("#r-audio"); await sleep(600); await layout(`Listen offline, ${w}×${h}`); await P.tapEl("#r-audio-close"); await sleep(250);
  }
  await landscape(780, 360);
  await layout("reader, 780×360", "landscape");
  await portrait();
  await P.tapEl("#r-library");
  await P.until(`!document.getElementById("library-view").hidden && !document.getElementById("lib-continue").hidden`, 10000, "the library");
  for (const [w, h] of [[360, 780], [430, 932], [390, 844]]) { await portrait(w, h); await layout(`library with Continue, ${w}×${h}`); }

  // ── Archive ──
  await P.ev(`[...document.querySelectorAll("#lib-grid .book")].find((b) => /Plain/.test(b.textContent)).querySelector(".book-more").click()`);
  await sleep(250);
  await layout("a book's options, 390×844");
  if (shots) await P.shot("phone-portrait-options-dark");
  await P.tapEl("#book-options-archive");
  await P.until(`!document.getElementById("lib-archived").hidden && document.querySelectorAll("#lib-archived-grid .book").length === 1 && document.querySelectorAll("#lib-grid .book").length === 2`, 8000, "archived");
  c.check("Archive moves the book to the Archived fold, closed", await P.ev(`!document.getElementById("lib-archived").open && document.getElementById("lib-archived-head").textContent === "Archived · 1"`));
  await P.tapEl("#lib-archived-head");
  await sleep(300);
  await layout("Archived fold open, 390×844");
  if (shots) { await P.ev(theme("parchment")); await sleep(2600); await P.shot("phone-portrait-archived-light"); await P.ev(theme("autumn")); }
  await P.ev(`document.querySelector("#lib-archived-grid .book-more").click()`);
  await sleep(200);
  c.check("there the box says Unarchive", (await P.ev(`document.getElementById("book-options-archive").textContent`)) === "Unarchive");
  await P.tapEl("#book-options-archive");
  await P.until(`document.getElementById("lib-archived").hidden && document.querySelectorAll("#lib-grid .book").length === 3`, 8000, "unarchived");
  await sleep(1500);
  const st = await P.ev(`fetch("api/sync", { method: "POST", headers: { "X-Reader": "1", "Content-Type": "application/json" }, body: '{"ops":[]}' }).then((r) => r.json())`);
  c.check("the server has it as not archived", Object.values(st.books).some((b) => b.archived && b.archived.value === false), st);

  // ── Saved on this phone ──
  await P.tapEl("#lib-saved");
  await P.until(`!document.getElementById("saved-view").hidden && document.querySelectorAll("#saved-list > li").length === 3`, 8000, "saved");
  await layout("Saved on this phone, 390×844");
  if (shots) await P.shot("phone-portrait-saved-dark");
  await landscape();
  await layout("Saved on this phone, 844×390", "landscape");
  await P.tapEl("#saved-back");
  await P.until(`!document.getElementById("library-view").hidden`);
  await sleep(400);
  await layout("library, 844×390", "landscape");
  if (shots) { await P.ev(theme("parchment")); await sleep(250); await P.shot("phone-landscape-library-light"); await P.ev(theme("autumn")); await sleep(250); await P.shot("phone-landscape-library-dark"); }
  await portrait();

  // ── Offline: the server is gone, the app still opens ──
  await server.stop();
  server = null;
  await P.s("Page.reload");
  await P.until(`document.getElementById("lib-status").textContent === "Offline" && document.querySelectorAll("#lib-grid .book").length === 3`, 20000, "the offline library");
  await P.ev(`[...document.querySelectorAll("#lib-grid .book")].find((b) => /A phone book/.test(b.textContent)).querySelector(".book-open").click()`);
  await P.until(`document.querySelectorAll("#r-text [data-i]").length > 5`, 10000, "the offline book");
  c.check("with the server gone, a reload opens the library and the book from the phone, with its highlight", (await P.debug()).highlights === 1);
  await layout("reader offline, 390×844");

  // ── iPad sizes: two pages in landscape, 20 px text, nothing of the phone layout ──
  await P.ev(`localStorage.clear()`);
  await insets({ top: 0, bottom: 0, left: 0, right: 0 });
  await P.size(1180, 820);
  await P.s("Page.reload");
  await P.until(`document.querySelectorAll("#r-text [data-i]").length > 5 || document.querySelectorAll("#lib-grid .book").length`, 15000, "iPad");
  if (await P.ev(`!document.getElementById("library-view").hidden`)) { await P.ev(`document.querySelector("#lib-grid .book-open").click()`); await P.until(`document.querySelectorAll("#r-text [data-i]").length > 1`, 8000, "a book"); }
  await sleep(500);
  const ip = await P.ev(`({ cols: Reader.debug().cols, font: parseFloat(getComputedStyle(document.getElementById("r-text")).fontSize), here: Device.here, bar: document.getElementById("r-bar").getBoundingClientRect().height })`);
  c.check("at 1180×820 it's still two pages at 20 px, called an iPad", ip.cols === 2 && ip.font === 20 && ip.here === "this iPad", ip);
  if (shots) { await P.ev(theme("parchment")); await sleep(250); await P.shot("ipad-landscape-reader-light"); await P.ev(theme("autumn")); await sleep(250); await P.shot("ipad-landscape-reader-dark"); await P.size(820, 1180); await sleep(600); await P.shot("ipad-portrait-reader-dark"); await P.ev(theme("parchment")); await sleep(250); await P.shot("ipad-portrait-reader-light"); }
  c.check("no page errors", browser.errors.length === 0, browser.errors);
} catch (error) { c.failed++; console.log(`✘ ${error.message}`); }
finally {
  if (browser) await browser.close();
  if (server) await server.stop();
  or.close();
  rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${c.passed} passed, ${c.failed} failed (${onWorker ? "local wrangler dev" : "local Node server"}, headless Chrome)`);
  process.exit(c.failed ? 1 : 0);
}
