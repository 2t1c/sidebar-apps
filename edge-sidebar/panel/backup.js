// Note backups: plain files in Downloads › Sidebar Notes that outlive this browser's storage, and
// restoring from them. Runs about once a day while the sidebar is open, and on request.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

const notesBackupStatus = $("#notes-backup-status");
const notesRestoreFile = $("#notes-restore-file");
let notesBackupRunning = null;

async function notesBackupState() {
  try { return (await chrome.storage.local.get(NotesBackupModel.STATE_KEY))[NotesBackupModel.STATE_KEY] || null; } catch { return null; }
}

async function renderNotesBackupStatus() {
  const state = await notesBackupState();
  if (!state?.at) { notesBackupStatus.textContent = "Not backed up yet"; return; }
  const when = new Date(state.at);
  const today = new Date().toDateString() === when.toDateString();
  notesBackupStatus.textContent = `Backed up ${today ? when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : when.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
  notesBackupStatus.title = `Downloads › ${NotesBackupModel.FOLDER} · ${state.notes} notes`;
}

// Writes one file quietly: no download bubble when the browser allows hiding it, and the entry is
// cleared from the downloads list once the file is on disk (the file itself stays).
async function writeBackupFile(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  try {
    const id = await chrome.downloads.download({ url, filename, conflictAction: "overwrite", saveAs: false });
    await new Promise((resolve) => {
      const done = (delta) => {
        if (delta.id !== id || !delta.state || delta.state.current === "in_progress") return;
        chrome.downloads.onChanged.removeListener(done);
        resolve();
      };
      chrome.downloads.onChanged.addListener(done);
      setTimeout(() => { chrome.downloads.onChanged.removeListener(done); resolve(); }, 30000);
    });
    chrome.downloads.erase({ id }).catch(() => {});
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}

async function backupNotes({ quiet = false } = {}) {
  if (notesBackupRunning) return notesBackupRunning;
  // The download permission arrives only when the extension itself is reloaded.
  if (!chrome.downloads?.download) {
    notesBackupStatus.textContent = "Reload Sidebar Apps to turn on backups";
    notesBackupStatus.title = "Open edge://extensions and click Reload on Sidebar Apps";
    if (!quiet) toast("Backups need one reload: edge://extensions → Reload on Sidebar Apps");
    return false;
  }
  notesBackupRunning = (async () => {
    if (!quiet) notesBackupStatus.textContent = "Backing up…";
    const payload = await ClipDB.exportBackup();
    const notes = payload.items.filter((item) => item.kind === "note").length;
    if (!notes && quiet) return false;
    const files = NotesBackupModel.files(payload.exportedAt);
    const json = JSON.stringify(payload);
    let hid = false;
    try { if (chrome.downloads.setUiOptions) { await chrome.downloads.setUiOptions({ enabled: false }); hid = true; } } catch {}
    try {
      await writeBackupFile(files.latest, json, "application/json");
      await writeBackupFile(files.dated, json, "application/json");
      await writeBackupFile(files.markdown, NotesBackupModel.markdown(payload.items, payload.notebooks, payload.exportedAt), "text/markdown");
    } finally {
      if (hid) chrome.downloads.setUiOptions({ enabled: true }).catch(() => {});
    }
    await chrome.storage.local.set({ [NotesBackupModel.STATE_KEY]: { at: payload.exportedAt, notes } });
    return true;
  })();
  try {
    await notesBackupRunning;
    if (!quiet) toast(`Notes backed up to Downloads › ${NotesBackupModel.FOLDER}`);
  } catch (error) {
    console.warn("note backup failed:", error);
    if (!quiet) toast("Couldn't back up notes");
  } finally {
    notesBackupRunning = null;
    renderNotesBackupStatus();
  }
}

async function restoreNotesFromFile(file) {
  if (!file) return;
  let payload;
  try { payload = JSON.parse(await file.text()); } catch { toast("That file isn't a notes backup"); return; }
  try {
    const result = await ClipDB.importBackup(payload);
    ClipDB.notify();
    renderClip();
    toast(NotesBackupModel.summary(result));
  } catch (error) {
    toast(error?.message || "Couldn't restore that backup");
  }
}

$("#notes-backup").addEventListener("click", () => backupNotes());
$("#notes-restore").addEventListener("click", () => notesRestoreFile.click());
notesRestoreFile.addEventListener("change", () => { restoreNotesFromFile(notesRestoreFile.files[0]); notesRestoreFile.value = ""; });

// About once a day, a few seconds after the sidebar opens.
setTimeout(async () => {
  if (!chrome.downloads?.download) { backupNotes({ quiet: true }); return; }
  renderNotesBackupStatus();
  if (NotesBackupModel.due(await notesBackupState())) backupNotes({ quiet: true });
}, 4000);
