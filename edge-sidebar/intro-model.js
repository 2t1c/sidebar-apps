// The introduction's steps and state (pure; tested in intro-model.test.js). panel/intro.js draws it.
// State in storage.local: intro_v1 = { state: "open" | "done", step }.
const IntroModel = (() => {
  const KEY = "intro_v1";
  // view: what the panel shows behind the step. point: the rail button that gets a ring.
  // **bold** marks the names of real buttons.
  const STEPS = [
    { id: "welcome", title: "Welcome to Sidebar Apps", text: "A one-minute look at the parts worth knowing. Each step opens the real thing, so you can try it as you go." },
    { id: "apps", view: "app", point: "settings-btn", title: "Your websites, beside any page",
      text: "Click an icon on the right to open that site here. To add one, right-click any page and choose **Add this page to Sidebar Apps**. The gear removes or reorders them." },
    { id: "clipboard", view: "clip", point: "clip-btn", title: "What you copy is kept",
      text: "Copies stay for 24 hours, notes until you delete them. **Write** starts a longer note. Copied passwords can land here too, so delete those, or switch off **Watching clipboard** above." },
    { id: "today", view: "today", point: "focus-btn", title: "Plan the day in one line",
      text: "In the box above, type a task with a time, like “Write report 2pm 45m”. It goes on the calendar. When its time comes, **Focus on this** starts a timer." },
    { id: "listen", view: "listen", point: "listen-btn", title: "Read or listen, and keep your place",
      text: "**Listen to this tab** reads the page aloud. **Save** keeps an article for later. **Open ebook or PDF** adds a book, which you can read or listen to." },
    { id: "search", view: "", point: "switcher-btn", title: "Jump to anything",
      text: "Click the magnifier, or press {mod}K while you’re in the sidebar, to find an app, a note or a task.", shortcuts: true },
    { id: "habits", view: "today", title: "Getting the most from it",
      list: ["Start the day in Today: write down what matters, then give it a time.", "Save articles instead of keeping their tabs open.", "Open the sidebar from any page with its icon{open}."],
      text: "To see this again, click the gear, then **Show the introduction**." },
  ];
  const last = STEPS.length - 1;
  const clamp = (n) => Math.min(last, Math.max(0, Number.isInteger(n) ? n : 0));
  // What to show when the panel opens: a step number, or -1 for nothing. Someone who already had an
  // app list before this panel opened isn't new, so an update never starts it by itself.
  function resume(saved, firstRun) {
    if (saved && saved.state === "open") return clamp(saved.step);
    return !saved && firstRun ? 0 : -1;
  }
  // Text → [{ text, bold }], so the panel never sets HTML.
  function parts(text, { mac = true, open = "" } = {}) {
    return String(text).replace("{mod}", mac ? "⌘" : "Ctrl+").replace("{open}", open ? ` or ${open}` : "")
      .split("**").map((t, i) => ({ text: t, bold: i % 2 === 1 })).filter((p) => p.text);
  }
  return { KEY, STEPS, last, clamp, resume, parts };
})();
if (typeof module !== "undefined") module.exports = IntroModel;
