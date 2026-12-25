// Save Listen articles as MP3 files, rendered by a cloud voice: OpenRouter's speech API (any of its
// voice models) or Azure AI Speech. The user's keys live in storage.local only; requests go
// straight to that service. Loaded as a classic script in the order listed in sidepanel.html;
// files share one global scope.

const audioExports = new Map(); // article id → { done, total }
const audioStatus = $("#listen-audio-status");
const audioSetup = $("#listen-audio-setup");
const audioNote = $("#listen-audio-note");
const azureKeyInput = $("#listen-azure-key");
const azureRegionInput = $("#listen-azure-region");
const orKeyInput = $("#listen-or-key");
const orModelSelect = $("#listen-or-model");
const orVoiceSelect = $("#listen-or-voice");
let orModels = [];

const stored = async (key) => { try { return (await chrome.storage.local.get(key))[key] || null; } catch { return null; } };
const loadAzure = () => stored(AudioExportModel.AZURE_KEY);
const loadOpenRouter = () => stored(AudioExportModel.OPENROUTER_KEY);

// The service in use: the one picked in Audio downloads, else whichever has a key (OpenRouter first).
async function audioProvider() {
  const [picked, openrouter, azure] = await Promise.all([stored(AudioExportModel.PROVIDER_KEY), loadOpenRouter(), loadAzure()]);
  if (picked === "azure" && azure?.key) return { provider: "azure", azure };
  if (picked === "openrouter" && openrouter?.key) return { provider: "openrouter", openrouter };
  if (openrouter?.key) return { provider: "openrouter", openrouter };
  if (azure?.key) return { provider: "azure", azure };
  return { provider: picked === "azure" ? "azure" : "openrouter" };
}

function setAudioStatus(text, isError = false) {
  audioStatus.textContent = text;
  audioStatus.hidden = !text;
  audioStatus.classList.toggle("listen-error", isError);
}

// ── Setup ──────────────────────────────────────────────────────────────────
function showProvider(provider) {
  for (const button of document.querySelectorAll("[data-audio-provider]")) {
    button.setAttribute("aria-checked", String(button.dataset.audioProvider === provider));
  }
  $("#listen-or-fields").hidden = provider !== "openrouter";
  $("#listen-azure-fields").hidden = provider !== "azure";
}
for (const button of document.querySelectorAll("[data-audio-provider]")) {
  button.addEventListener("click", async () => {
    await chrome.storage.local.set({ [AudioExportModel.PROVIDER_KEY]: button.dataset.audioProvider });
    audioNote.textContent = "";
    renderAudioSetup();
  });
}

async function loadOrModels() {
  if (orModels.length) return orModels;
  try { orModels = AudioExportModel.speechModels((await (await fetch(AudioExportModel.OR_MODELS)).json()).data); } catch { orModels = []; }
  return orModels;
}

function fillOrVoices(modelId, chosen) {
  const model = orModels.find((m) => m.id === modelId);
  const voices = model ? model.voices : [chosen].filter(Boolean);
  orVoiceSelect.replaceChildren(...voices.map((voice) => new Option(AudioExportModel.orVoiceLabel(voice), voice)));
  orVoiceSelect.value = voices.includes(chosen) ? chosen : voices[0] || "";
}

async function renderAudioSetup() {
  const { provider } = await audioProvider();
  const picked = (await stored(AudioExportModel.PROVIDER_KEY)) || provider;
  showProvider(picked);
  const [azure, openrouter] = await Promise.all([loadAzure(), loadOpenRouter()]);
  azureKeyInput.value = "";
  azureKeyInput.placeholder = azure?.key ? `Saved · ends in ${azure.key.slice(-4)}` : "Paste your Speech key";
  azureRegionInput.value = azure?.region || "";
  $("#listen-azure-remove").hidden = !azure?.key;
  orKeyInput.value = "";
  orKeyInput.placeholder = openrouter?.key ? `Saved · ends in ${openrouter.key.slice(-4)}` : "Paste your OpenRouter key (sk-or-…)";
  $("#listen-or-remove").hidden = !openrouter?.key;
  const models = await loadOrModels();
  const modelId = openrouter?.model || AudioExportModel.OR_DEFAULT.model;
  const list = models.length ? models : [{ id: modelId, name: modelId, voices: [], perMillion: null }];
  orModelSelect.replaceChildren(...list.map((m) => new Option(m.perMillion ? `${m.name} · $${m.perMillion}/M chars` : m.name, m.id)));
  orModelSelect.value = list.some((m) => m.id === modelId) ? modelId : list[0].id;
  fillOrVoices(orModelSelect.value, openrouter?.voice || AudioExportModel.OR_DEFAULT.voice);
}
audioSetup.addEventListener("toggle", () => { if (audioSetup.open) renderAudioSetup(); });

// A saved key keeps its model and voice in step with the menus.
async function saveOrChoice() {
  const saved = await loadOpenRouter();
  if (saved?.key) await chrome.storage.local.set({ [AudioExportModel.OPENROUTER_KEY]: { ...saved, model: orModelSelect.value, voice: orVoiceSelect.value } });
}
orModelSelect.addEventListener("change", () => { fillOrVoices(orModelSelect.value, ""); saveOrChoice(); });
orVoiceSelect.addEventListener("change", saveOrChoice);

// How fast saved audio is spoken (the voice itself speaks faster, no chipmunk effect). 1.3× unless changed.
const EXPORT_RATE_KEY = "listen_export_rate_v1";
const EXPORT_RATES = [1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2];
let exportRate = 1.3;
const exportRateSelect = document.createElement("select");
exportRateSelect.id = "listen-export-rate";
// The speech service takes 0.5–2×, so saved MP3s stop at 2× (listening goes to 4×).
exportRateSelect.title = "Saved MP3s go up to 2× (the speech service's limit). Listening goes to 4×.";
exportRateSelect.append(...EXPORT_RATES.map((r) => new Option(`${r}×`, String(r))));
const exportRateLabel = document.createElement("label");
exportRateLabel.append("Speed ", exportRateSelect);
orVoiceSelect.closest("label").after(exportRateLabel);
chrome.storage.local.get(EXPORT_RATE_KEY).then((d) => {
  const saved = Number(d[EXPORT_RATE_KEY]);
  if (EXPORT_RATES.includes(saved)) exportRate = saved;
  exportRateSelect.value = String(exportRate);
}).catch(() => { exportRateSelect.value = String(exportRate); });
exportRateSelect.addEventListener("change", () => {
  exportRate = Number(exportRateSelect.value) || 1.3;
  chrome.storage.local.set({ [EXPORT_RATE_KEY]: exportRate }).catch(() => {});
});

// Hear a voice before choosing it (one short sentence, a fraction of a cent).
const orPreview = Object.assign(document.createElement("button"), { type: "button", className: "listen-audio-remove", textContent: "Preview voice" });
orPreview.title = "Play a short sample of this voice";
$("#listen-or-save").before(orPreview);
let previewAudio = null;
orPreview.addEventListener("click", async () => {
  const key = orKeyInput.value.trim() || (await stored(AudioExportModel.OPENROUTER_KEY))?.key;
  if (!key) { audioNote.textContent = "Add your OpenRouter key first."; orKeyInput.focus(); return; }
  previewAudio?.pause();
  orPreview.disabled = true;
  orPreview.textContent = "Loading…";
  try {
    const buffer = await speechRequest(() => fetch(AudioExportModel.OR_SPEECH, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: orModelSelect.value, voice: orVoiceSelect.value, response_format: "mp3", speed: exportRate,
        input: "It was the best of times, it was the worst of times. Here is how this voice sounds reading a book." }),
    }), AudioExportModel.orErrorMessage);
    const url = URL.createObjectURL(new Blob([buffer], { type: "audio/mpeg" }));
    previewAudio = new Audio(url);
    previewAudio.addEventListener("ended", () => URL.revokeObjectURL(url));
    await previewAudio.play();
  } catch (error) {
    audioNote.textContent = error?.message || "Couldn't play a sample.";
  } finally {
    orPreview.disabled = false;
    orPreview.textContent = "Preview voice";
  }
});

// Each key is checked with its service before it's saved, so mistakes show up right away.
$("#listen-or-save").addEventListener("click", async () => {
  const saved = await loadOpenRouter();
  const key = orKeyInput.value.trim() || saved?.key || "";
  if (!key) { audioNote.textContent = "Paste a key from openrouter.ai › Keys."; return; }
  audioNote.textContent = "Checking with OpenRouter…";
  let status = 0;
  try { status = (await fetch(AudioExportModel.OR_KEY_INFO, { headers: { Authorization: `Bearer ${key}` } })).status; } catch {}
  if (status !== 200) { audioNote.textContent = AudioExportModel.orErrorMessage(status); return; }
  await chrome.storage.local.set({
    [AudioExportModel.OPENROUTER_KEY]: { key, model: orModelSelect.value, voice: orVoiceSelect.value },
    [AudioExportModel.PROVIDER_KEY]: "openrouter",
  });
  audioNote.textContent = "Connected. Use ⬇ on any article to save it as audio.";
  renderAudioSetup();
});
$("#listen-or-remove").addEventListener("click", async () => {
  await chrome.storage.local.remove(AudioExportModel.OPENROUTER_KEY);
  audioNote.textContent = "Key removed from this browser.";
  renderAudioSetup();
});

$("#listen-azure-save").addEventListener("click", async () => {
  const saved = await loadAzure();
  const key = azureKeyInput.value.trim() || saved?.key || "";
  const region = azureRegionInput.value.trim().toLowerCase();
  if (!key) { audioNote.textContent = "Paste the key from your Azure Speech resource (Keys and Endpoint)."; return; }
  if (!AudioExportModel.validRegion(region)) { audioNote.textContent = "Enter the region shown next to the key, for example eastus."; return; }
  audioNote.textContent = "Checking with Azure…";
  let status = 0;
  try { status = (await fetch(AudioExportModel.voicesEndpoint(region), { headers: { "Ocp-Apim-Subscription-Key": key } })).status; } catch {}
  if (status !== 200) { audioNote.textContent = AudioExportModel.errorMessage(status); return; }
  await chrome.storage.local.set({ [AudioExportModel.AZURE_KEY]: { key, region }, [AudioExportModel.PROVIDER_KEY]: "azure" });
  audioNote.textContent = "Connected. Use ⬇ on any article to save it as audio.";
  renderAudioSetup();
});
$("#listen-azure-remove").addEventListener("click", async () => {
  await chrome.storage.local.remove(AudioExportModel.AZURE_KEY);
  audioNote.textContent = "Key removed from this browser.";
  renderAudioSetup();
});

// ── Rendering speech ───────────────────────────────────────────────────────
async function azureVoiceFor(item) {
  let voiceName = "";
  if (listenState && listenState.id === item.id && listenState.voiceName) voiceName = listenState.voiceName;
  else voiceName = ((await stored(ListenModel.SETTINGS_KEY))?.voices || {})[item.lang] || "";
  let voiceLang = "";
  try { voiceLang = (await chrome.tts.getVoices()).find((v) => v.voiceName === voiceName)?.lang || ""; } catch {}
  return AudioExportModel.azureVoice(voiceName, voiceLang, item.lang);
}

// One request with retries on rate limits and server errors.
async function speechRequest(send, messageFor) {
  for (let attempt = 0; ; attempt++) {
    let response = null;
    try { response = await send(); } catch {}
    const status = response ? response.status : 0;
    if (response?.ok) return response.arrayBuffer();
    if (!AudioExportModel.retryable(status) || attempt >= 3) {
      let detail = "";
      try { detail = (await response.json())?.error?.message || ""; } catch {}
      throw new Error(messageFor(status, detail));
    }
    const wait = Number(response?.headers.get("Retry-After")) * 1000 || 1000 * 2 ** attempt;
    await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 15000)));
  }
}

async function speechPlan(item, setup) {
  if (setup.provider === "openrouter") {
    const { key, model, voice } = setup.openrouter;
    const models = await loadOrModels();
    const voices = models.find((m) => m.id === model)?.voices || [];
    const spoken = AudioExportModel.voiceForLang(voices, voice, item.lang);
    return {
      groups: AudioExportModel.textBatches(item.paragraphs),
      render: (text) => speechRequest(() => fetch(AudioExportModel.OR_SPEECH, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, input: text, voice: spoken, response_format: "mp3", speed: exportRate }),
      }), AudioExportModel.orErrorMessage),
    };
  }
  const azure = setup.azure;
  if (!AudioExportModel.validRegion(azure.region)) throw new Error(AudioExportModel.errorMessage(404));
  const rate = exportRate;
  const voice = await azureVoiceFor(item);
  return {
    groups: AudioExportModel.batches(item.paragraphs),
    render: (batch) => speechRequest(() => fetch(AudioExportModel.endpoint(azure.region), {
      method: "POST",
      headers: { "Ocp-Apim-Subscription-Key": azure.key, "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": AudioExportModel.OUTPUT_FORMAT },
      body: AudioExportModel.ssml(batch, voice, rate),
    }), (status) => AudioExportModel.errorMessage(status)),
  };
}

// Speech arrives as 160 kb/s MP3. Each piece is re-encoded to mono 24 kHz 48 kb/s (about a fifth of
// the size, no audible difference for one voice) in a worker, so a whole book stays small.
const COMPACT_MP3 = { sampleRate: 24000, kbps: 48 };
let mp3Worker = null;
const mp3Jobs = new Map();
let mp3Seq = 0;
let mp3Idle = null;
let mp3Fallbacks = 0;   // pieces kept at full size because re-encoding failed (shown when saving ends)
// The encoder thread is let go half a minute after the last piece, so it doesn't sit in memory.
function idleMp3Worker() {
  clearTimeout(mp3Idle);
  mp3Idle = setTimeout(() => { mp3Worker?.terminate(); mp3Worker = null; }, 30000);
}
async function compactMp3(buffer) {
  try {
    const decoded = await new OfflineAudioContext(1, 1, COMPACT_MP3.sampleRate).decodeAudioData(buffer.slice(0));
    let samples = decoded.getChannelData(0);
    if (decoded.numberOfChannels > 1) {
      const mixed = new Float32Array(decoded.length);
      for (let c = 0; c < decoded.numberOfChannels; c++) {
        const data = decoded.getChannelData(c);
        for (let i = 0; i < data.length; i++) mixed[i] += data[i] / decoded.numberOfChannels;
      }
      samples = mixed;
    }
    if (!mp3Worker) {
      mp3Worker = new Worker(chrome.runtime.getURL("mp3-encoder-worker.js"));
      mp3Worker.onmessage = (event) => { const job = mp3Jobs.get(event.data.id); mp3Jobs.delete(event.data.id); job?.(event.data); };
    }
    const id = ++mp3Seq;
    const copy = new Float32Array(samples);
    const result = await new Promise((resolve) => {
      mp3Jobs.set(id, resolve);
      mp3Worker.postMessage({ id, samples: copy, sampleRate: decoded.sampleRate, kbps: COMPACT_MP3.kbps }, [copy.buffer]);
    });
    idleMp3Worker();
    if (result.mp3 && result.mp3.byteLength) return result.mp3.buffer;
    throw new Error(result.error || "empty result");
  } catch (error) {
    // Keep the original (bigger) piece rather than lose it, and say so when the file is saved.
    mp3Fallbacks++;
    console.warn("Sidebar audio: kept a piece uncompressed:", error?.message || error);
    return buffer;
  }
}

// What a download will cost, how long and how big, from the text, the voice's price and the speed.
const exportEstimates = new Map();   // id → text, for the buttons
async function estimateExport(item) {
  const setup = await audioProvider();
  const paragraphs = typeof listenItemParagraphs === "function" ? await listenItemParagraphs(item) : item.paragraphs || [];
  const chars = paragraphs.reduce((n, p) => n + p.length + 2, 0);
  let perMillion = null;
  if (setup.provider === "openrouter" && setup.openrouter) perMillion = (await loadOrModels()).find((m) => m.id === setup.openrouter.model)?.perMillion ?? null;
  else if (setup.azure) perMillion = 16; // Azure neural voices, standard price
  const estimate = AudioExportModel.estimate(chars, perMillion, exportRate);
  exportEstimates.set(item.id, AudioExportModel.describeEstimate(estimate));
  return estimate;
}
const exportConfirm = new Map();     // id → time the "press again" offer runs out

// Save as audio. A book (anything with chapters) opens a chooser: the chapter playing, chosen
// chapters, or the whole book, each with its price first; every chapter becomes its own MP3.
// An article is one file, with a two-step confirm when it costs 50¢ or more.
async function exportListenAudio(id, anchor = null) {
  if (audioExports.has(id)) return;
  const setup = await audioProvider();
  if (!setup.openrouter && !setup.azure) {
    if (listenView.hidden) await openListen();
    showListenTab("more", { remember: false });
    audioSetup.open = true;
    audioNote.textContent = "Add an OpenRouter key (or an Azure Speech key) to save articles as audio.";
    audioSetup.scrollIntoView({ block: "nearest" });
    (setup.provider === "azure" ? azureKeyInput : orKeyInput).focus();
    return;
  }
  const queue = (await stored(ListenModel.QUEUE_KEY)) || [];
  const saved = queue.find((entry) => entry.id === id);
  if (!saved) { setAudioStatus("This article isn't saved anymore.", true); return; }
  // Every paragraph (books keep theirs in IndexedDB), so chapter ranges line up with the contents.
  // A finished article's text is in its saved copy (the queue item keeps only lengths).
  const record = saved.source === "file" || !(saved.paragraphs || []).length ? await BookStore.get(saved.id).catch(() => null) : null;
  const all = saved.source === "file" ? (record?.paragraphs || []) : ListenModel.textOf(saved, record);
  const chapters = AudioExportModel.chapterRanges(saved.toc, all.length, saved.skips, all.map((p) => p.length));
  if (chapters.length >= 2) { openExportChooser(saved, all, chapters, anchor); return; }

  const item = typeof listenItemParagraphs === "function" ? { ...saved, paragraphs: await listenItemParagraphs(saved) } : saved;
  const estimate = await estimateExport(item);
  const described = AudioExportModel.describeEstimate(estimate);
  if ((estimate.cost ?? 0) >= 0.5 && !(exportConfirm.get(id) > Date.now())) {
    exportConfirm.set(id, Date.now() + 15000);
    setAudioStatus(`“${item.title}” as audio: about ${described}. Press Save again within 15 s to start.`);
    renderListenDownload();
    renderListenQueue();
    setTimeout(() => { renderListenQueue(); }, 15100);
    return;
  }
  exportConfirm.delete(id);
  await saveAudioFiles(id, [{ label: item.title, paragraphs: item.paragraphs, filename: AudioExportModel.fileName(item.title) }], setup, item, described);
}

// Renders one or more files in turn (a book's chapters one after another).
async function saveAudioFiles(id, jobs, setup, item, described) {
  const progress = { done: 0, total: 1 };
  audioExports.set(id, progress);
  mp3Fallbacks = 0;
  let current = 0;
  const report = () => {
    const pct = Math.round((progress.done / progress.total) * 100);
    const which = jobs.length > 1 ? ` · file ${current + 1} of ${jobs.length}` : "";
    setAudioStatus(`Saving “${item.title}” as audio${which} · ${pct}% · about ${described}`);
    renderListenQueue();
    renderListenDownload();
  };
  try {
    const plans = [];
    for (const job of jobs) plans.push(await speechPlan({ ...item, paragraphs: job.paragraphs }, setup));
    progress.total = plans.reduce((n, plan) => n + plan.groups.length, 0);
    if (!progress.total) throw new Error("There's no text to save.");
    report();
    for (current = 0; current < jobs.length; current++) {
      const plan = plans[current];
      if (!plan.groups.length) continue;
      // Three requests at a time; the parts are joined in order (MP3 frames concatenate cleanly).
      const parts = new Array(plan.groups.length);
      let next = 0;
      const worker = async () => {
        while (next < plan.groups.length) {
          const i = next++;
          parts[i] = await compactMp3(await plan.render(plan.groups[i]));
          progress.done++;
          report();
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      await saveBlob(new Blob(parts, { type: "audio/mpeg" }), jobs[current].filename);
    }
    const larger = mp3Fallbacks ? ` ${mp3Fallbacks} piece${mp3Fallbacks === 1 ? "" : "s"} couldn't be compressed, so the file${jobs.length > 1 ? "s are" : " is"} a little bigger than estimated.` : "";
    setAudioStatus((jobs.length > 1 ? `Saved ${jobs.length} chapters of “${item.title}” to Downloads.` : `Saved “${jobs[0].label}” to Downloads.`) + larger);
  } catch (error) {
    setAudioStatus(error?.message || "Couldn't save the audio.", true);
  } finally {
    audioExports.delete(id);
    renderListenQueue();
    renderListenDownload();
  }
}

async function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(url), 120000);
  if (chrome.downloads?.download) {
    await chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false });
  } else {
    // The download permission arrives only when the extension itself is reloaded; until then,
    // save it the ordinary way (straight into Downloads).
    const link = Object.assign(document.createElement("a"), { href: url, download: filename });
    document.body.append(link);
    link.click();
    link.remove();
  }
}

// The chooser: the chapter playing, chosen chapters, or everything — prices shown before anything starts.
let exportChooser = null;
function closeExportChooser() { exportChooser?.remove(); exportChooser = null; }
document.addEventListener("pointerdown", (event) => { if (exportChooser && !exportChooser.contains(event.target) && !event.target.closest?.("#listen-download, .listen-item-open")) closeExportChooser(); }, true);
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && exportChooser) { event.stopPropagation(); closeExportChooser(); } }, true);

async function openExportChooser(item, all, chapters, anchor) {
  closeExportChooser();
  const setup = await audioProvider();
  let perMillion = null;
  if (setup.provider === "openrouter" && setup.openrouter) perMillion = (await loadOrModels()).find((m) => m.id === setup.openrouter.model)?.perMillion ?? null;
  else if (setup.azure) perMillion = 16;
  const skipped = (i) => (item.skips || []).some(([a, b]) => i >= a && i < b);
  const textOf = (c) => all.slice(c.start, c.end).filter((_, k) => !skipped(c.start + k));
  const priceOf = (list) => AudioExportModel.estimate(list.reduce((n, c) => n + textOf(c).reduce((m, p) => m + p.length + 2, 0), 0), perMillion, exportRate);
  const playing = listenState?.id === item.id ? ListenModel.sectionAt(chapters.map((c) => ({ ...c, index: c.start })), listenState.index ?? 0) : null;
  const current = playing ? chapters.find((c) => c.start === playing.index) : chapters.find((c) => c.start <= (item.index || 0) && (item.index || 0) < c.end);
  const label = (c) => (/^\d+$/.test(c.title) ? `Chapter ${c.title}` : c.title);

  const box = document.createElement("div");
  box.className = "export-chooser";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "Save as audio");
  box.innerHTML = `<div class="export-chooser-head"><strong>Save as audio</strong><span>One MP3 per chapter, into Downloads</span></div>`;
  const run = (list) => {
    closeExportChooser();
    const jobs = list.map((c) => ({ label: label(c), paragraphs: textOf(c), filename: AudioExportModel.chapterFileName(item.title, c.number, c.title, chapters.length) }));
    saveAudioFiles(item.id, jobs, setup, item, AudioExportModel.describeEstimate(priceOf(list)));
  };
  const option = (title, list) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "export-chooser-option";
    button.innerHTML = `<span></span><small></small>`;
    button.firstChild.textContent = title;
    button.lastChild.textContent = AudioExportModel.describeEstimate(priceOf(list));
    button.addEventListener("click", () => run(list));
    return button;
  };
  if (current) box.append(option(`This chapter · ${label(current)}`, [current]));
  const at = current ? chapters.indexOf(current) : -1;
  if (at >= 0 && at + 3 <= chapters.length) box.append(option(`This chapter and the next two`, chapters.slice(at, at + 3)));
  // Pick chapters: a list with ticks and a running total.
  const pick = document.createElement("details");
  pick.className = "export-chooser-pick";
  pick.innerHTML = `<summary>Pick chapters…</summary><div class="export-chooser-list"></div><button type="button" class="export-chooser-go" disabled>Save 0 chapters</button>`;
  const listEl = pick.querySelector(".export-chooser-list");
  const go = pick.querySelector(".export-chooser-go");
  const chosen = new Set();
  const refresh = () => {
    const list = chapters.filter((c) => chosen.has(c.number));
    go.disabled = !list.length;
    go.textContent = list.length ? `Save ${list.length} chapter${list.length === 1 ? "" : "s"} · ${AudioExportModel.describeEstimate(priceOf(list))}` : "Save 0 chapters";
  };
  for (const c of chapters) {
    const row = document.createElement("label");
    row.className = "export-chooser-row";
    const box2 = Object.assign(document.createElement("input"), { type: "checkbox" });
    box2.addEventListener("change", () => { box2.checked ? chosen.add(c.number) : chosen.delete(c.number); refresh(); });
    const name = document.createElement("span");
    name.textContent = label(c);
    const meta = document.createElement("small");
    meta.textContent = AudioExportModel.describeEstimate(priceOf([c]));
    row.append(box2, name, meta);
    listEl.append(row);
  }
  go.addEventListener("click", () => run(chapters.filter((c) => chosen.has(c.number))));
  box.append(pick, option("Whole book", chapters));
  // Placed after the whole list, not inside it, so a list refresh can't sweep it away.
  const row = anchor?.closest?.(".listen-item, .listen-now, li");
  const host = row?.closest?.("ul, ol") || row || $("#listen-download").parentElement;
  host.after(box);
  exportChooser = box;
  box.querySelector("button")?.focus({ preventScroll: true });
  box.scrollIntoView({ block: "nearest" });
}

// The now-playing card's button saves the article that's playing (when it's a saved article).
async function renderListenDownload() {
  const button = $("#listen-download");
  const id = listenState?.id;
  button.hidden = !id;
  if (!id) return;
  const running = audioExports.get(id);
  button.disabled = Boolean(running);
  const confirming = exportConfirm.get(id) > Date.now();
  const estimate = exportEstimates.get(id);
  button.lastChild.textContent = running ? ` Saving ${Math.round((running.done / running.total) * 100)}%` : confirming ? ` Confirm · ${estimate}` : " Save as audio";
  button.classList.toggle("busy", Boolean(running || confirming)); // an icon until it has something to say
  button.title = estimate ? `Save as audio (MP3) · about ${estimate}` : "Save as audio (MP3)";
  // Work the price out in the background so it's on the button's tooltip before you press it.
  if (!estimate && !running) {
    const item = ((await stored(ListenModel.QUEUE_KEY)) || []).find((entry) => entry.id === id);
    if (item) estimateExport(item).then(() => { if (listenState?.id === id) button.title = `Save as audio (MP3) · about ${exportEstimates.get(id)}`; }).catch(() => {});
  }
  if (confirming) setTimeout(() => { if (!(exportConfirm.get(id) > Date.now())) renderListenDownload(); }, 15100);
}
$("#listen-download").addEventListener("click", (event) => { if (listenState?.id) exportListenAudio(listenState.id, event.currentTarget); });

function audioDownloadButton(item) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "listen-item-remove listen-item-open";
  const running = audioExports.get(item.id);
  if (running) {
    button.textContent = `${Math.round((running.done / running.total) * 100)}%`;
    button.classList.add("listen-item-progress");
    button.disabled = true;
  } else {
    button.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>`;
  }
  if (!running && exportConfirm.get(item.id) > Date.now()) {
    button.textContent = "Confirm";
    button.classList.add("listen-item-progress");
  }
  const priced = () => exportEstimates.get(item.id) ? `Save as audio (MP3) · about ${exportEstimates.get(item.id)}` : "Save as audio (MP3)";
  button.title = priced();
  // The price shows on hover, worked out the first time you point at it.
  button.addEventListener("mouseenter", () => { if (!exportEstimates.get(item.id)) estimateExport(item).then(() => { button.title = priced(); }).catch(() => {}); }, { once: true });
  button.setAttribute("aria-label", `Save ${item.title} as audio`);
  button.addEventListener("click", (event) => exportListenAudio(item.id, event.currentTarget));
  return button;
}
