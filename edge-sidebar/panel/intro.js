// The introduction: a card under the view that walks a new user through the panel. Each step opens the
// real view above it, which stays usable. Steps, copy and state rules are in intro-model.js.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

const introEl = $("#intro");
const introTitle = $("#intro-title");
const introBody = $("#intro-body");
const introCount = $("#intro-count");
const introBack = $("#intro-back");
const introNext = $("#intro-next");
const introShortcuts = $("#intro-shortcuts");
let introFirstRun = false; // set by load() (boot.js), before it saves the default app list
let introStep = -1;
let introOpenKey = "";

function introRich(tag, text) {
  const el = document.createElement(tag);
  for (const part of IntroModel.parts(text, { mac: /Mac/.test(navigator.platform), open: introOpenKey })) {
    if (part.bold) { const b = document.createElement("strong"); b.textContent = part.text; el.append(b); }
    else el.append(part.text);
  }
  return el;
}

function introPoint(id) {
  document.querySelector(".intro-point")?.classList.remove("intro-point");
  if (id) document.getElementById(id)?.classList.add("intro-point");
}

async function introShowView(view) {
  if (view === "app") { const i = apps.findIndex((app) => app.mode === "embed"); if (apps[activeIndex]) open(activeIndex); else if (i >= 0) open(i); }
  else if (view === "clip") await openClip();
  else if (view === "today") await openFocus();
  else if (view === "listen") openListen();
}

async function renderIntro(index, { navigate = true, focus = true } = {}) {
  const step = IntroModel.STEPS[index];
  introStep = index;
  introTitle.textContent = step.title;
  introBody.replaceChildren();
  if (step.list) {
    const list = document.createElement("ul");
    list.append(...step.list.map((line) => introRich("li", line)));
    introBody.append(list);
  }
  if (step.text) introBody.append(introRich("p", step.text));
  introBody.scrollTop = 0;
  introCount.textContent = index ? `${index} of ${IntroModel.last}` : "";
  introBack.hidden = index === 0;
  introShortcuts.hidden = !step.shortcuts;
  introNext.textContent = index === 0 ? "Show me around" : index === IntroModel.last ? "Done" : "Next";
  introEl.hidden = false;
  introPoint(step.point);
  chrome.storage.local.set({ [IntroModel.KEY]: { state: "open", step: index } }).catch(() => {});
  if (navigate) await introShowView(step.view);
  // The view takes the focus as it opens; Next keeps it, so Enter goes on through the steps.
  if (focus && introStep === index && !introEl.hidden) introNext.focus();
}

function hideIntro() {
  introEl.hidden = true;
  introStep = -1;
  introPoint(null);
}

function endIntro() {
  hideIntro();
  chrome.storage.local.set({ [IntroModel.KEY]: { state: "done" } }).catch(() => {});
}

function startIntro() { return renderIntro(0, { navigate: false }); }

// After load(): a first run starts it, a half-finished one carries on. It leaves the view alone when the
// panel was opened for something (a ribbon click on Notes, say).
async function bootIntro() {
  const data = await chrome.storage.local.get(IntroModel.KEY);
  const index = IntroModel.resume(data[IntroModel.KEY], introFirstRun);
  if (index < 0) return;
  const busy = [clipView, focusView, calendarView, listenView, manageView].some((view) => !view.hidden);
  await renderIntro(index, { navigate: !busy, focus: false });
}

introNext.addEventListener("click", () => { if (introStep >= IntroModel.last) endIntro(); else renderIntro(introStep + 1); });
introBack.addEventListener("click", () => { if (introStep > 0) renderIntro(introStep - 1); });
$("#intro-close").addEventListener("click", endIntro);
introShortcuts.addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));
introEl.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); endIntro(); } });
$("#intro-replay").addEventListener("click", startIntro);

// Finished in another window's panel: it goes here too.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[IntroModel.KEY]?.newValue?.state === "done" && !introEl.hidden) hideIntro();
});

// The key that opens the panel, as this browser has it (it can be changed or missing).
chrome.commands?.getAll?.().then((commands) => { introOpenKey = commands.find((c) => c.name === "open-panel")?.shortcut || ""; }).catch(() => {});
