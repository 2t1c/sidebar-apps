// Research projects in the sidebar: the "Research projects" list in the Listen view (open the
// research view, or one project), "Add question" while listening (the sentence being read is the
// question's context), Q anywhere in the panel (outside fields) for the question box, and ⌘K items.
// Loaded as a classic script in the order listed in sidepanel.html; files share one global scope.

const projectsList = $("#listen-projects-list");
const RESEARCH_URL = () => chrome.runtime.getURL("syntopicon.html");

function openResearch(query = "") {
  chrome.tabs.create({ url: `${RESEARCH_URL()}${query}` }).catch(() => {});
}

// The list folds away, folded until first opened (remembered, like My books).
let projectsOpen = (() => { try { return localStorage.getItem("sidebar-projects-open") === "1"; } catch { return false; } })();
function applyProjectsOpen() {
  $("#listen-projects").classList.toggle("collapsed", !projectsOpen);
  $("#listen-projects-toggle").setAttribute("aria-expanded", String(projectsOpen));
}
$("#listen-projects-toggle").addEventListener("click", () => {
  projectsOpen = !projectsOpen;
  try { localStorage.setItem("sidebar-projects-open", projectsOpen ? "1" : "0"); } catch {}
  applyProjectsOpen();
});
applyProjectsOpen();

let projectsCache = [];
async function renderProjects() {
  if (typeof ProjectsStore === "undefined" || !projectsList) return;
  projectsCache = (await ProjectsStore.list().catch(() => [])).filter((p) => !p.archived);
  const rows = projectsCache.filter((p) => p.id !== ProjectsModel.INBOX || p.questions.length || p.passages.length).slice(0, 8);
  projectsList.replaceChildren(...rows.map((p) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "listen-project";
    const name = document.createElement("span");
    name.className = "listen-project-title";
    name.textContent = p.title;
    const meta = document.createElement("span");
    meta.className = "listen-project-meta";
    meta.textContent = `${p.sources.length} ${p.sources.length === 1 ? "source" : "sources"} · ${p.questions.length} ${p.questions.length === 1 ? "question" : "questions"}`;
    b.append(name, meta);
    b.addEventListener("click", () => openResearch(`?project=${encodeURIComponent(p.id)}`));
    li.append(b);
    return li;
  }));
  $("#listen-projects-count").textContent = rows.length ? String(rows.length) : "";
  $("#listen-projects").classList.toggle("empty", !rows.length);
}

// The sentence Listen is reading, as a question's context.
function listenContext() {
  const s = listenState;
  if (!s || !s.id || !s.paragraph) return null;
  const [a, b] = ListenModel.sentenceBounds(s.paragraph, s.charIndex || 0);
  return { itemId: s.id, index: s.index || 0, charIndex: a, text: s.paragraph.slice(a, b).trim() };
}
function askQuestion() {
  if (typeof QuestionBox === "undefined") return;
  QuestionBox.open({ context: listenContext(), onAdded: () => renderProjects() });
}

$("#listen-projects-open").addEventListener("click", () => openResearch());
$("#listen-ask").addEventListener("click", askQuestion);
// Q in the panel, outside fields and editors (Vietnamese composition left alone).
document.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.keyCode === 229) return;
  const t = event.target;
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable || (typeof QuestionBox !== "undefined" && QuestionBox.isOpen())) return;
  if (event.key !== "q" && event.key !== "Q") return;
  event.preventDefault();
  askQuestion();
});
chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === "projectsChanged") renderProjects(); return false; });
// The list is drawn when Listen opens.
new MutationObserver(() => { if (!listenView.hidden) renderProjects(); }).observe(listenView, { attributes: true, attributeFilter: ["hidden"] });

// ⌘K: the research view, each project, and a new question.
function projectSwitcherItems() {
  const items = [{ kind: "Tool", title: "Research projects", hint: "Syntopical reading: questions, passages, canvas", glyph: "action", run: () => openResearch() },
    { kind: "Action", title: "Add a research question", hint: "Q", glyph: "action", run: () => askQuestion() },
    { kind: "Action", title: "Syntopicon: topics across projects", glyph: "action", run: () => openResearch("?topics=1") }];
  for (const p of projectsCache) items.push({ kind: "Project", title: p.title, hint: `${p.questions.length} questions`, glyph: "action", searchOnly: true, run: () => openResearch(`?project=${encodeURIComponent(p.id)}`) });
  return items;
}
renderProjects();
