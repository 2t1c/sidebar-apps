# Sidebar Apps

Persistent right-side panel of embedded web apps for Microsoft Edge / Chrome. Replacement for the Edge sidebar app tower being retired in Edge 149.

## Install

1. Open `edge://extensions` (or `chrome://extensions`).
2. Toggle **Developer mode** on.
3. Click **Load unpacked** → select the `edge-sidebar/` folder.
4. Pin the extension to the toolbar. Click its icon to open the side panel.

## Opening / closing the panel

The browser requires a real user gesture to open the side panel. The toolbar icon,
keyboard shortcuts, and page ribbon forward that gesture to the extension.

- **Toolbar icon** — click it to open the panel. Most reliable way.
- **Keyboard shortcuts** (customize at `edge://extensions/shortcuts`):
  - Open: **Option+<** (Mac) / **Ctrl+Shift+,** (Windows/Linux)
  - Close: **Option+>** (Mac) / **Ctrl+Shift+.** (Windows/Linux)
- **⊟** in the panel topbar also closes the column.

## Page ribbon (always visible)

A thin app strip is injected on the right edge of every http/https page. Click an icon →
the side panel opens with that app (or switches to it if already open). Close the panel —
the ribbon stays; one click reopens it. **−** at the top hides the ribbon on that site
(remembered per-origin); the **⏵** edge handle brings it back.
**Clipboard & quick notes**, **Focus & daily ritual**, and **Task calendar** also appear in the ribbon. Hover an item and click **⋯**
to edit it or stage its removal in Manage apps.

## Introduction

The first time the panel opens after installing, a card at the bottom walks through the main parts in
six short steps: your websites, Clipboard and notes, Today, Listen, search, and three habits worth
having. Each step opens the real view above the card, so you can try things as you go. **✕** or Esc
closes it for good; if you close the panel halfway, it carries on at the same step. To see it again:
⚙ → **Show the introduction**, or type "introduction" in the quick switcher (⌘K). Updating an existing
install never starts it.

## Inside the panel

- Click an icon in the right-edge tower to load that app.
- The **▦ All apps** button opens a searchable app drawer. The rail keeps its built-in
  tools and as many pinned websites as fit; extra apps appear in the drawer with a count
  on the button. You can open, pin, or edit an app there. Previously saved apps remain
  pinned unless you move them to the library.
- Hover an icon and click **⋯** to edit it, move it to the library, or stage its removal.
  The icon itself still opens the app with one click. The action button also appears on
  touch screens and can be reached with Tab.
- **− / % / +** in the topbar: per-app zoom (40%–200%, remembered). Click the % to reset.
- **u0 / u1 …** appears for Google apps: switches which signed-in Google account the app
  uses, cycling u0–u3. Google's own account menu can't work inside a frame (it navigates to
  `accounts.google.com`, which refuses to be embedded and escapes to a tab), so this rewrites
  the URL's `/u/N/` segment instead — the officially supported way to target an account.
  Each account keeps its own live frame, so switching back is instant. The choice is
  remembered per app.
- **⬓** toggles split view: current app stays on top, tower clicks fill the bottom pane.
  The bottom app's icon shows an accent dot. Toggle ⬓ off to go back to single view.
- **↑ / ↓** (panel focused) or **Alt+Shift+↓ / ↑** (anywhere) step to the next / previous app.
- **⚙** opens Manage apps: select a compact row to edit its name, URL, or opening mode;
  use **Keep in rail** to pin or unpin it; drag **⠿** or use **Move up/down** to reorder;
  remove with **Undo** until you leave the view.
  Use **Add app**, **Add current tab**, or **Reset to defaults** there.
- The rail indicator glides to the active app, tinted by the app's icon.
- The bottom of Manage apps shows the installed version, so you can tell which build is loaded.
- **Appearance** (⚙ → bottom of Manage apps): **Auto** follows your Mac's light/dark
  setting; **Light** or **Dark** pins one. The page ribbon follows the same choice. It
  persists across sidebar windows on this browser.

Your app list — names, URLs, modes, and per-app zoom — and the positions of Clipboard &
quick notes, Focus, and Task calendar are stored in `storage.sync`, so they
follow your browser profile to any machine where you're signed in and this extension is
installed. Session state (which app is open, split pairing, where each app was) stays local to each
machine.
- **⟳** reloads the current app. **↗** opens it in a new tab. **⊟** closes the column.

## Listen (text to speech)

Turn any article into audio with Edge's free natural voices. No account or API key needed.

- **Listen to a page:** click the **headphones** at the bottom of the page ribbon. It finds the
  article (X posts and threads, X Articles, Substack, news and blogs) and skips menus, ads,
  comments and "related" links. While something is playing, the headphones open the sidebar's
  Listen controls instead.
- **Listen to a selection:** select text, right-click → **Listen to selection**.
- **Listen from here:** right-click any paragraph (or a selection) → **Listen from here** reads the
  page from that paragraph on.
- **Save:** **Save** in the sidebar's Listen view, right-click a page (or the toolbar icon) →
  **Save page**, ⌘K → **Save this tab**, or the **Save this page** shortcut (assign a key at
  `edge://extensions/shortcuts`). It stores the article with its full offline copy (text, links,
  pictures) before it says "Saved", never starts playing, and an article saved again moves back to
  the top. Saved articles are listed under **Saved**, newest first, with **Read** (opens it in the
  Reader, offline too) and **Listen**; ✓ marks it read (it goes to Finished), ✕ removes it.
- **While it reads:** the sentence being read is highlighted on the page, the word being spoken
  is marked inside it, and the page follows along. (If a voice sends no word timing, the word is
  estimated from the speed.)
- **Reading elsewhere:** scroll the page yourself or switch tabs and Listen stops following, so you
  can read on your own. A **Back to reading** pill appears on the page, and **Back to reading** (the
  target icon) in the sidebar's bar and Listen view; either one returns to the passage and follows
  again. Skips, the seek bar, Contents and bookmarks always take you to the passage.
  A small player at the bottom of the page has play/pause, back/forward 15 seconds, speed and
  stop, with elapsed / total time. It hides while the sidebar is open.
- **In the sidebar:** a now-playing bar under the Focus strip stays visible in every view
  (play/pause, ±15 s, time). The **Listen** view (headphones in the rail footer) adds a progress
  bar you can click or drag (with a notch where each section starts), previous/next section (or
  paragraph, for articles without headings), speed and voice. Space plays/pauses there.
- **Contents:** the article's headings (h1–h3) or the book's chapters, each with the time it
  starts. Tap one to play from there.
- **Bookmarks:** the bookmark in the now-playing bar saves the sentence being read. Bookmarks for
  the article playing are listed in the Listen view with their time; tap one to play from it.
  On hover: **Open passage** (the page, scrolled to that sentence and marked), **Copy link** (a
  link that opens the page at that sentence in any Chromium browser; for books, a Reader link) and
  remove.
- **Open the original page:** click the article title (it opens at the passage being read), or ↗
  on any saved article. It switches to the tab if it's open, or opens it, and the highlighting
  follows.
- **Picks up where you stopped, to the sentence:** articles you've started are under
  **Continue listening** with % done and time left, and a **Resume** button. Listening to a page
  you started before resumes at the sentence where you stopped; **Start from the beginning**
  (sidebar, and briefly on the page) goes back to the top. Open a saved page again and the sentence
  where you left off is marked, with **Resume** beside it. Articles you haven't started are under
  **Saved**. When one finishes, playback stops; press Listen on the next one when you're ready.
  Finished articles are kept under **Finished** (the latest 30) so you can replay them. (A finished
  article keeps only its length; **Listen again** reads it from its page, opening it if needed.)
- **Sleep timer:** **Sleep** under the player (or the moon in the Reader's bar): 10, 15, 30, 45 or
  60 minutes, or **End of chapter**. Minutes count only while playing; the time left shows quietly
  beside it. When time is up the voice finishes its sentence, then pauses there with your place
  saved (the browser's voices can't fade out, so it stops at a sentence end instead).
- **Media keys, AirPods, Control Center:** while Listen has something loaded, the keyboard's
  ▶︎⏸ / ⏭ / ⏮ keys, AirPods taps and macOS Now Playing control it (title, chapter and the book's
  cover show there). ⏭ (AirPods double tap) goes forward 15 s; ⏮ goes back 15 s, and two quick
  presses go to the start of the section; scrubbing in Now Playing seeks. Nothing extra is audible.
- **Each item remembers its speed and voice:** change them while a book or article plays and it
  keeps them next time; something new starts with the last speed and voice you used.
- **Listening time:** a quiet line under the player shows time left in this chapter and how long
  you've listened today and this week (actual speaking time; hidden until there's a minute).
- **Ebooks and PDFs:** **Open ebook or PDF…** in the Listen view takes an `.epub`, `.pdf` or `.txt`
  file. The text stays in this browser (IndexedDB), with its chapters, pictures and notes. A book's
  notes, index, bibliography, acknowledgements and similar back matter are skipped while
  listening (and in its time and audio exports); they stay in the Contents, dimmed, and you can
  still play them. Only PDFs with real text work; a scanned PDF says it has no text to read.
- **The layout:** the book or article you're in comes first, with **Continue**. Below it, tabs show one
  part of your library at a time: **Books**, **Articles** (Continue listening, Saved, Finished),
  **Bookmarks**, and **⋯** (research projects, audio downloads, iPad sync). **Listen to this tab** and
  **Save** stay at the bottom. A finished book has an **Archive** link under it.
- **Books:** your ebooks and PDFs, as covers (two columns in a very narrow panel), most recently used first, each with % read and
  time left, or **Finished**. A book without a cover gets a plain drawn one with its title. Click a
  cover to open the Reader where you left off; hover or Tab to a book for its play button (Resume)
  and ✕. A book
  first opened before covers were kept shows a drawn cover: open its file again (Open ebook or
  PDF…) to add the real cover and pictures; your place and bookmarks stay. The last tile is **Open ebook or PDF…**. Books don't appear again under Continue
  listening, Saved or Finished; finished books stay on the shelf.
- **Reading plan:** the calendar button on a book (bottom left of its cover, or ⋯ › **Reading plan…**
  in the Reader) picks a finish date: 1 week, 2 weeks, 1 month or any date, with "About 24 min a day"
  worked out from your own reading pace. Today then shows the book with "12 of 24 min today", a thin
  bar and "finish by Dec 3"; the number is fixed for the day, so reading doesn't shrink it. Tap the
  row to read; **Add to calendar** puts a block "Read · <title>" at the next free time today.
- **Removing a book is safe:** ✕ moves it to **Recently removed** under the shelf, and a toast
  offers **Undo** for 8 seconds (it comes back exactly as it was: place, bookmarks, speed and
  voice). Recently removed lists each book with **Restore** and **Delete now**; books there are
  deleted for good after 30 days. Opening the same file again brings it back from Recently removed
  instead of adding it twice.
- **Reader:** books open in a Reader tab with the book's typography (Spectral). By default it shows
  pages: a two-page spread (one page in a narrow window). Turn pages with ←/→, by clicking the left
  or right edge, or by swiping; it shows page x of y and % read, and the header shows time left in
  the chapter and the book and your listening time today and this week. The
  icon at the top right switches to one long scroll. The Reader shows the cover and pictures, a
  note's text in a popover (with **Go to note** and **Back** when the note is in the text), and
  opens web links in a new tab. Click any paragraph → **Play from here**. While Listen reads the
  book, the Reader highlights the sentence and word and turns the pages; turning pages yourself
  stops that until **Back to reading**. Bookmarks show at the start of their paragraph.
  **Keys** (the **?** at the top lists them): Space play/pause, ←/→ turn the page, ⇧←/⇧→ back or
  forward 15 s, ⌥←/⌥→ previous/next chapter, B bookmark (the sentence being read, or the top of
  the page when nothing plays), C contents, Esc closes popovers. Keys are left alone while you type.
- **Voices:** Edge's "Online (Natural)" voices. English uses Ava by default, and Vietnamese text
  switches to a Vietnamese voice (Hoài My) automatically. Your speed and your voice choice per
  language are remembered, and each article or book also keeps its own.
- **⌘K** has **Listen to this tab**, **Save this tab**, pause/resume, and your
  saved articles. You can also assign keys to **Listen to the current page** and **Pause or
  resume listening** at `edge://extensions/shortcuts`.
- **Not supported:** browser pages (`edge://`), the web store, PDFs in the built-in viewer (open the
  file with **Open ebook or PDF…** instead), and text inside images. It reads what you can see, so a paywalled post works if you're logged in.
- **Save as audio (MP3):** ⬇ on any saved article, or **Save as audio** under the player, renders
  it with a cloud voice and saves the MP3 straight into Downloads. Set it up once in **Audio
  downloads** at the bottom of the Listen view:
  - **OpenRouter** (default): paste a key from openrouter.ai › Keys, pick a voice model and voice
    (default: Microsoft MAI-Voice-2.1-Flash, Harper; about $15 per million characters, so roughly
    $0.09 for a 6,000-character article). Vietnamese articles switch to the same speaker's
    Vietnamese voice when the model has one.
  - **Azure**: an Azure Speech key and region (Edge's own voices, Ava included, in the same voice).
  - **Speed** (default 1.3×): the voice itself speaks faster, so it sounds natural; a book gets
    shorter and smaller at the same price. **Preview voice** plays one sentence with the chosen
    voice and speed.
  - **Price first:** the button's tooltip shows "about $ · length · MB"; anything over 50¢ asks
    for a second press.
  - **Books save by chapter:** for anything with chapters, Save as audio opens a chooser: this
    chapter, this chapter and the next two, pick chapters (with a running total), or the whole
    book. Each chapter is its own MP3 ("Napoleon – 05 – Title.mp3"); back matter (notes, index)
    is never included.
  - **Small files:** every piece is re-encoded to mono 24 kHz 48 kb/s (about a fifth of what the
    voice service sends, ~22 MB an hour) in a worker (`mp3-encoder-worker.js`, lamejs 1.2.1, LGPL).
  Each key is checked with its service before it's saved, stays in this browser only, and is
  sent only to that service.

## Quick switcher (⌘K)

Press **⌘K** (Ctrl+K on Windows) in the panel, or click the search icon in the rail footer.
Type to jump to any app (including ones kept in All apps), Clipboard, Focus, Task calendar,
a note, or an open task, or to run an action: start or pause Focus, write a new note, plan a
task, tidy tabs, manage apps, or collapse to the ribbon. Matching ignores case and accents,
so "tieng viet" finds "Tiếng Việt". ↑/↓ choose, Enter opens, Esc closes. When an embedded app
has keyboard focus, click the search icon, or assign a key to **Open the quick switcher** at
`edge://extensions/shortcuts`.

## Clipboard & quick notes (movable item in the rail)

Drag this built-in item among your apps in Manage apps or the rail. Its notes and copied
items remain stored locally and are never removed by reordering.

- Everything you copy in the browser (text, links, copied screenshots/images) is kept for
  **24 hours**, then pruned automatically. Stored locally in IndexedDB; never synced.
- **Quick notes:** type in the top box and press **Enter** (Shift+Enter = new line). Notes
  never expire. Click **Write** for a spacious full-height editor, or click any existing note
  to open it. The small quick-capture box remains available for fleeting thoughts. Search and
  the **All types** menu share one row; choose Notes, Text, Links, or Images to narrow the list.
- **Full notes:** **Write** is the clean, directly editable page: headings, emphasis, lists,
  quotes, and checkboxes appear formatted as you write. Choose **More → Markdown source** when
  you want to edit the source directly (**More → Formatted view** returns); the Link action
  opens it so you can fill in the URL. Heading, Bold, and Task stay in the toolbar; **More**
  holds lists, quote, italic, link, and the two views. The note's notebook sits beside its
  date at the top.
  **Insert** holds Image and Saved clip. The toolbar adds formatting at your cursor. Image
  accepts a file or a pasted/dropped screenshot; Saved clip brings saved text in as plain text
  or a quote and saved images into the note. Note images are stored locally with the note, so
  deleting the original Clipboard copy does not remove them. Text and notebook changes autosave
  locally; **⌘S** saves immediately. If the sidebar closes mid-write,
  the draft reopens when you return. A note can be emptied without deleting it; use ✕ to remove.
- **Writing:** the page uses Spectral (a Substack-style serif) at 18 px. The sun/moon button
  switches the writing page between light and dark paper.
  - **Undo / redo:** **⌘Z** and **⇧⌘Z** (or ⌘Y) step back through typing, formatting, pastes
    and "/" changes, a word at a time, in both views.
  - **"/" menu:** type **/** at the start of a line or after a space to turn the line into a
    heading, checklist, list, quote or divider, or to insert an image or saved clip. Keep typing
    to filter, ↑↓ to choose, Enter or Tab to apply, Esc to keep the "/" as text.
  - **Smart paste:** text copied from web pages, Google Docs, Notion or Substack keeps its
    headings, lists, quotes, bold, italic, links and code. Paste a link over selected words to
    link them. Plain text pastes as is.
  - **Focus mode:** the corners button hides the rail, topbar and listen bar (the Focus strip
    stays); the toolbar fades until you hover it. Esc leaves. **More → Typewriter scrolling**
    keeps the line you're writing near the middle in focus mode.
  - **Edit images:** hover an image in a note and click **Edit**. **Crop** has Free, 1:1, 16:9,
    9:16, 4:5, **X article banner** (5:2) and **Wide banner** (1920×368); drag the box or its
    corners. **Style** adds a frame, inset, rounded corners, shadow, rotation and a solid,
    gradient or transparent background. Save keeps the original, so ⌘Z brings it back.
  - **Bold, italic and blocks are on/off toggles,** like Google Docs: select text and press
    **Bold** (⌘B) or **Italic** (⌘I) to add it, press again to take it off. With no selection
    they apply to the word at the cursor. The toolbar lights up for what the selection already
    has. **H2**, lists, **Task** and **Quote** work the same way on the line (pressing H2 on a
    heading turns it back into text), and they work inside headings too.
  - **No symbols:** you never see `**` or `*` while writing. Notes saved with stray markers are
    tidied when you open them. Copying (⌘C, cut, or **Copy note**) gives formatted text for Docs,
    Notion or mail and plain text without symbols for X.
  - **Typing `[]` and a space** at the start of a line makes a checkbox (`[x]` makes a ticked one).
  - **Text size:** ⌘+ / ⌘− / ⌘0 while writing, pinch on the trackpad, or **More → Text size**
    (75%–200%, remembered). Headings, checkboxes and tables scale with the text; the bottom bar
    shows the size when it isn't 100%.
  - **Arrows:** `->`, `-->` or `—>` become →, `=>` becomes ⇒, `<->` becomes ↔ and `<-` + space
    becomes ←. ⌘Z right after brings back what you typed.
  - **Enter after bold or italic** closes it on that line and keeps the format on the new line,
    like Google Docs.
  - **Tables:** "/" menu → **Table**, or **Insert → Table** (3 columns). Tab / ⇧Tab move between
    cells (Tab past the last cell adds a row), Enter adds a row, Enter on an empty last row leaves
    the table. Backspace never deletes a cell's border. The first row is the header. Copying a
    table pastes as a real table in Docs, and as tab-separated columns in Sheets. Tables are stored
    as Markdown tables, and pasting a table from a web page keeps it as one.
  - **Counts:** words, characters and reading time at the bottom; select text to count just
    that (useful for X's limits). Quotes and apostrophes curl as you type (not in code);
    ⌘Z right after brings back the straight one. The header shows **Saved ✓** once it's stored.
- **Notebooks:** use **+ New** to create a research notebook, then select it before writing.
  Older items stay in **Unfiled**. Hover any saved note, copy, link, or image and click **▤**
  to move it to a notebook; filed items show their notebook name. Filing a copy pins it so research you organized does not expire after 24 hours.
  Rename or delete the selected notebook with **⋯**; deleting one moves its items to Unfiled
  and offers Undo. **All** keeps everything together. Notebooks stay local to this browser.
- Click a saved copy to copy it back without moving it to the top. Clicking a note opens its
  editor; use its **Copy note** action to put its text on the clipboard. ☆ pins a copy so it
  doesn't expire. ✕ deletes (with Undo).
  ◐ peeks a link (or the page it came from) in the sidebar.
- **⌘V** inside the view captures whatever is on your clipboard (e.g. a screenshot taken with
  ⌘⇧⌃4). Dragging an image file onto the view also works. Right-click any image on a page →
  **Save image to Sidebar clipboard**.
- **Watching clipboard** (the switch in the footer) also catches things copied in other apps. The
  switch is green when it works and amber when the browser blocks it (the fallbacks above still
  work). **Clear copies**, **Back up notes now** and **Restore notes** are in the footer's **⋯** menu,
  which also shows when the last backup ran. Hover a card to see its actions (they replace the
  time in the card's bottom row). The type filter is the small icon inside the search field.
- Skipped on purpose: password fields and strings that look like API keys/tokens.
- Assign a key to **Open Clipboard & quick notes** at `edge://extensions/shortcuts`.
- **Backups:** your notes live in this browser's storage. To keep a copy outside it, the
  sidebar writes a backup about once a day while it's open (and when you choose **Back up notes
  now** in the footer's ⋯ menu, or run it from ⌘K) into Downloads › Sidebar Notes:
  - `notes-backup-latest.json` (everything: notes, notebooks, pinned or filed copies, note images),
  - `history/notes-backup-YYYY-MM-DD.json` (one per day),
  - `All notes.md` (every note as readable Markdown).
  The ⋯ menu shows when the last backup ran. **Restore notes from a backup…** (or the same in ⌘K)
  adds back whatever a backup file has and this browser doesn't; nothing already here is changed.
  Note: don't move or rename the `edge-sidebar` folder; Edge ties the extension's storage to its
  location. If you do, restore from the latest backup.

## Today (the timer icon in the rail)

Today puts the Focus timer and today's calendar in one place:
- **The date and one line**: how many tasks are left, how much is planned, how long you've focused.
- **Good morning** (once a day, when there's something to decide): tasks left over from earlier
  days, each with **Today** / **Inbox**, plus how many tasks last night's plan set up. **Ready**
  puts it away for the day; leftovers after that sit in the inbox under **Carried over**.
- **Now / Next**: the block happening now (or the next one) with **Focus on this**, which starts
  a round on that task; with nothing planned it says so and offers **Start focus**. The timer
  card only appears while a round or break is under way, in the Now card's place.
- **Add to today…**: (always at the bottom of the view) type "Write thread 2pm 45m" (or just a title for any time today; end with
  "later" to put it in the inbox instead).
- **Today's calendar**: a timeline of the hours around now and around what's planned, with a now
  line and the current block outlined. Every block shows its start and end time. Click a free
  time to get a title box there: type a new task and press Enter (30 minutes unless the text
  says otherwise), or pick one of the tasks waiting for a time from the list under it (arrow
  keys work too). Drag a block to move it; click it to edit. Free stretches
  and the part of today that has gone by fold into slim rows ("06:00–13:00 · 3 tasks · 1 not done");
  click one to open it. **Show the whole day** shows all 24 hours until you leave the calendar.
- Under the calendar, the only task list on Today: **Any time today** (today, no set time),
  **Inbox** (no date), then **Later**. Drag any of them onto the calendar to plan it at that time.
- **Wrap up the day** (from 4pm, or ⌘K any time): opens today's reflection in the **Journal**
  notebook: **Done today** filled in with what you finished and your focus time, **How did today
  go?** with the cursor waiting, and **Tomorrow**. Each checkbox under Tomorrow becomes a task for
  tomorrow (times work: "Call Sam 9am 30m"); edit the line and the task follows, tick it and
  it's done, delete it and the task goes (unless you changed it elsewhere). Reopening refreshes
  Done today and keeps what you wrote.
- **Start the day**: the daily checklist.
- **Week** opens the full calendar for planning ahead (drag, resize, other days); **← Today** in its
  top-left comes back, and the Today button stays lit while it's open.
- The **Focus strip** at the top names your task: "Focus · Write newsletter", or when idle
  "Now · …" / "Next 15:00 · …".

Each task has a **Scratchpad** in its editor (click a block, then **Edit details**, or the
pencil on a task) for details, bullets and checkboxes for its subtasks. Type "- " for a bullet or
"[] " for a checkbox, or use the two buttons; Enter starts the next one. It saves as you type, and
the task shows how far you are ("2/5 subtasks").

Typing is the one way to add tasks now (here and in the calendar's Type to plan); the pencil on
a task opens the full editor to change it. ⌘K → Plan a task jumps to the typing box.

## Focus & daily ritual (movable item in the rail)

- A compact Focus strip below the sidebar title stays visible while you use any app, Manage,
  Clipboard, or Focus. Its clock appears while a round or break is under way, and today's
  focused time and completed rounds appear once you have some. Click anywhere on it to open Focus.
- Click the clock icon to start, pause, or resume a Flowmodoro focus round. The clock
  counts up with no fixed deadline. An optional gentle check-in appears inside Focus
  after 25, 45, or 60 minutes of actual work (or choose Off in **Timer settings**). Continue your flow or
  finish the round without a browser notification. **Finish round** records actual
  working time and suggests a break of about one fifth of that round; adjust it by
  one-minute steps if needed. Start, pause, or skip the break, then begin another round.
  The timer recovers from
  stored timestamps when the panel or browser reopens; a background tab is not required.
- The Focus
  page begins with the timer, daily ritual, and task list. Open the Distraction blocker,
  Last 14 days, and Where focus went sections when you need them; their open or closed
  state is remembered on this device. The 14-day chart shows hours by local
  calendar day, including the current round. A round spanning midnight is split across
  both days.
- **Start the day** is a recurring daily checklist. Add, edit, remove, and check off your
  steps; checkmarks reset with the next local day. An amber dot on Focus's icon reminds
  you when today's checklist is incomplete. It does not create browser popups.
- **Tasks** is a separate to-do list for work you can finish. Add a task with an optional
  date, time block, estimated minutes, and mental effort from 1 to 5 in half-point steps.
  Check a task off to record its completion day; reopen it if needed. Completed tasks stay
  in the Task calendar's history instead of disappearing at the end of the day. Choose one
  under **Working on** before a Focus round. Its actual time counts active Focus intervals
  to the second, including paused and running work shown provisionally. The chosen task
  stays attached throughout that round, even if another sidebar window changes its selection; finished rounds
  remain linked to the task after a reload. Open **Edit task** to review or unlink those
  rounds, or attach a past unassigned round. Older whole-minute credits are retained
  separately so the upgrade does not erase them.
- Focus history, checklist data, and tasks stay local to this browser. Reordering the icons
  does not change them. Run `node --test *.test.js` for the timer, blocker, and task tests.
- **Where focus went** shows the top five active Edge tab domains from the last 14 days,
  with today's time alongside each. It observes the foreground website while a focus
  round runs; it does not measure typing or interaction. Only hostnames and time totals
  are stored locally, with no page paths or titles. Tracking pauses after about five minutes
  of Mac inactivity. Turn **Track active tab** off at any
  time; existing totals remain visible and no new site time is collected while off.
- **Distraction blocker:** add a domain, paste a page URL, or choose **+ Current tab**.
  The list is separate from site-time tracking. Listed domains and their subdomains are
  blocked only while a Focus round runs. Pausing, finishing, or turning the blocker off
  releases them. Use × to remove a site. A blocked page that was already open is covered
  without discarding its state. If a sidebar app may have failed to load while blocked, the
  existing dismissible **Not loading?** helper offers a retry after you return to it.
  The list stays local to this browser. Blocked sites do not add
  to **Where focus went** time totals.

## Task calendar (movable item in the rail)

**Fast planning:** type into **Type to plan** at the top, e.g. "Call Leanne tomorrow 3pm 30m",
"Gym 6-7pm", "Deep work next mon 9-11am", or in Vietnamese "Gọi mẹ mai 8h tối", "Viết bài thứ 5
9h sáng 1 tiếng". A preview shows the day and time before you press Enter; without a day it goes
on the day you're looking at. Click a time on the day grid and just type a title + Enter (add
"45m" to set its length); **More options…** opens the full editor. **Day / Agenda** switches
between the hourly day and a list of the next 7 days; click a day's heading to open it.

Task calendar is a built-in local planner, separate from any Google Calendar app you have
saved. Its week strip and hourly day timeline show the same tasks you create in Focus.
The week strip stays visible as you scroll through the day. Swipe the strip sideways to
see every date in a narrow sidebar. The page has one vertical scroll area, and the
**How to plan on the calendar** control explains the drag and keyboard shortcuts.
Time blocks occupy their real place in the day, including overlapping blocks; **Jump to
now** locates the current time. Select an open spot on the hourly timeline to choose a
15-minute time slot. The small panel above it lets you set a length, create a new task
with that date and time prefilled, or place an existing task that has no time block with
one click. Nothing is saved until you pick one of those actions. The **Schedule** button
beside an undated or date-only task opens the same panel at a sensible default time;
you can adjust the length before placing it. Keyboard users can focus the timeline and
press Enter or Space to choose a visible time. You can also drag open timeline space to
select a start and duration in 15-minute increments. This only fills the panel; choose
New task or an existing task to save it. Drag the small grip at the bottom of a time block
to resize it in 15-minute steps, or focus the grip and use arrow keys. The proposed
length appears before release; a tiny incidental movement does not save. On touch, tap
the timeline and set the length in the panel, or drag the grip to resize. Escape or
clicking outside dismisses the panel. Use **Plan a task** to add a dated task without
selecting a slot first. Blocks shorter than 45 minutes show just the title; hover for the time.
Drag a scheduled block by its title to move it in 15-minute steps, or drop it on a day
in the week strip to change its date without changing its length. Drag a task from the
**Ready to plan** tray or an untimed task row onto the timeline to give it a time; its
estimate becomes the initial block length (or 60 minutes if it has none). Dropping an
untimed task on a week day gives it a date without setting a time. The tray keeps inbox
tasks beside the timeline so you can place them without scrolling from the bottom
drawer. A translucent target shows the proposed time or day; release to save, or press
Escape to cancel. On a focused scheduled block, Up/Down move it by 15 minutes and
Left/Right move it one day. On an untimed row, Enter opens Schedule and Left/Right move
its date; the task editor also has date and time fields. Checkboxes, estimates, effort,
and Focus history stay with the task when it moves.
Undated tasks sit in the collapsible **Unscheduled** inbox, and **Completion history**
groups finished tasks by day for review or reopening. Task data stays on this browser in
`storage.local`; moving the icon does not move or delete the tasks.

## Workspaces (rail footer, or ⌘K)

A workspace is a saved set of tabs for one project (e.g. a client, a course).

- **Save this window as a workspace** names it after the window's main site (rename any time). From
  then on the window is linked: opening, closing or moving tabs keeps the workspace up to date.
- **Switch:** click another workspace to swap this window's tabs for its tabs (pinned tabs and tab
  groups come back too; tabs load as you open them). If the window wasn't saved, Undo brings its
  tabs back for a few seconds. A workspace already open in another window just comes to the front.
- **⋯ on a workspace:** open it in a new window, update it with this window's tabs, rename, change
  its colour, or delete it (with Undo). The current one offers "Stop saving this window".
- **⌘K:** type a workspace's name to switch, or "Save window as workspace".
- Workspaces are stored in this browser. Windows forget their link after the browser restarts; the
  workspaces themselves stay.

## Split screen (⌘K)

Two real browser windows side by side: a **stable** one that keeps showing the tab you started
from, and a **swap** one whose tab you change constantly.

- **Start:** ⌘K → **Split screen: keep this tab stable**. The tab to its right appears on the
  other half of the screen. Or type a tab's name in ⌘K and pick it to split with that tab.
- **Change the swap side:** just click any tab in the stable window's tab bar. It moves to the
  swap side, and the tab that was there goes back to its place in the tab bar, while your stable
  tab stays on screen. Links that open new tabs from the stable page land on the swap side too.
  Also: ⌘K → **Split: next / previous tab**, type a tab's name in ⌘K, or right-click a link →
  **Open link on the swap side**.
- **Resize:** drag the edge of either window; the other one fills the rest of the screen.
- **More (⌘K):** **Split: make the swap tab stable** (the two tabs trade places), **Split: switch
  sides**, **Split: stop sending clicked tabs to the swap side** (then clicking tabs works
  normally), **End split screen** (all tabs return to one window).
- Assign keys to **Split screen: start / end**, **next tab** and **previous tab** at
  `edge://extensions/shortcuts`.

## A short rail

The rail keeps only what you use: **All apps** (the grid icon) → **Keep top 4** keeps Typefully
plus your most-opened apps on the rail and moves the rest into All apps (one click away; Undo
puts them back). All apps also shows how often you've opened each app, has the ★ / ＋ to pin or
unpin any app, and a **+** to add a new one. The footer has four buttons: ⌘K, Listen,
Workspaces and Manage (⚙). Tidy tabs is in ⌘K.

## Tidy tabs (⌘K → Tidy tabs)

One click groups the loose tabs in the current window by site (colored, named tab groups),
sorts the singles, and offers **Undo** and **Close N duplicates** in a toast. Pinned tabs and
tabs already in a group are never touched.

## App modes (set per-app in ⚙)

- **Keep running** (for Brain.fm, music, calls): the app lives in one pinned tab, so it keeps
  playing when the sidebar closes. Clicking it in the rail, the ribbon or ⌘K brings that tab
  forward instead of opening a second copy. Play/pause it from anywhere with Edge's media
  controls (the ♪ button in the toolbar). Set it in ⚙ → the app → **Open as → Keep running**.

- **Embed** — loads in the sidebar iframe. Best for most apps (Typefully, YouTube, ChatGPT, Instagram).
- **Tab** — clicking the icon opens a new browser tab. Use for apps that refuse to embed at any cost (Messenger, Gmail).

The extension removes frame-blocking response headers for subframes (`rules.json`), but
some sites still reject or fail inside an embedded view. Private Notion workspaces may
be among them. If yours does not load, choose **Tab** in Manage apps or use **Open in new
tab** from the panel's top menu. Your saved Notion app remains in the list.

## Reset if state gets weird

Open ⚙ → **Reset to defaults** to restore the original app list. Reset applies immediately
after confirmation.
