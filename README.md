# Sidebar Apps

A side panel for Microsoft Edge (and Chrome): your web apps, notes, a clipboard history, a daily plan with a focus timer, and a reader that reads books and articles aloud.

| Folder | What it is | Needed? |
|---|---|---|
| `edge-sidebar/` | The extension | Yes |
| `edge-sidebar-native/` | Mac helper: text recognition for scanned PDFs, and meaning search | Optional |
| `reader-ipad/` | Web app that syncs your books to an iPad or phone, on your own server | Optional |

## Screens

Every screen follows your light or dark setting. The notes, tasks and reading shown are sample data.

| Today | Focus timer | Week | Listen |
|:---:|:---:|:---:|:---:|
| <img src="docs/screens/today-light.png" width="210" alt="Today"> | <img src="docs/screens/focus-light.png" width="210" alt="Focus timer"> | <img src="docs/screens/week-light.png" width="210" alt="Week"> | <img src="docs/screens/listen-light.png" width="210" alt="Listen"> |

| Player | Reading stats | Clipboard & notes | Note editor |
|:---:|:---:|:---:|:---:|
| <img src="docs/screens/playing-light.png" width="210" alt="Player"> | <img src="docs/screens/reading-light.png" width="210" alt="Reading stats"> | <img src="docs/screens/clipboard-light.png" width="210" alt="Clipboard & notes"> | <img src="docs/screens/note-light.png" width="210" alt="Note editor"> |

| Journal | Search (⌘K) | All apps | Manage apps |
|:---:|:---:|:---:|:---:|
| <img src="docs/screens/journal-light.png" width="210" alt="Journal"> | <img src="docs/screens/search-light.png" width="210" alt="Search (⌘K)"> | <img src="docs/screens/apps-light.png" width="210" alt="All apps"> | <img src="docs/screens/settings-light.png" width="210" alt="Manage apps"> |

<details><summary><b>The same screens in dark</b></summary>

| Today | Focus timer | Week | Listen |
|:---:|:---:|:---:|:---:|
| <img src="docs/screens/today-dark.png" width="210" alt="Today"> | <img src="docs/screens/focus-dark.png" width="210" alt="Focus timer"> | <img src="docs/screens/week-dark.png" width="210" alt="Week"> | <img src="docs/screens/listen-dark.png" width="210" alt="Listen"> |

| Player | Reading stats | Clipboard & notes | Note editor |
|:---:|:---:|:---:|:---:|
| <img src="docs/screens/playing-dark.png" width="210" alt="Player"> | <img src="docs/screens/reading-dark.png" width="210" alt="Reading stats"> | <img src="docs/screens/clipboard-dark.png" width="210" alt="Clipboard & notes"> | <img src="docs/screens/note-dark.png" width="210" alt="Note editor"> |

| Journal | Search (⌘K) | All apps | Manage apps |
|:---:|:---:|:---:|:---:|
| <img src="docs/screens/journal-dark.png" width="210" alt="Journal"> | <img src="docs/screens/search-dark.png" width="210" alt="Search (⌘K)"> | <img src="docs/screens/apps-dark.png" width="210" alt="All apps"> | <img src="docs/screens/settings-dark.png" width="210" alt="Manage apps"> |

</details>

### Reader and research (full window)

| Reader | Reader: highlights |
|:---:|:---:|
| <img src="docs/screens/reader.png" width="430" alt="Reader"> | <img src="docs/screens/reader-highlights.png" width="430" alt="Reader: highlights"> |

| Reader, dark | Research: map |
|:---:|:---:|
| <img src="docs/screens/reader-dark.png" width="430" alt="Reader, dark"> | <img src="docs/screens/research-map.png" width="430" alt="Research: map"> |

| Research: questions | Research: outline, dark |
|:---:|:---:|
| <img src="docs/screens/research-ask.png" width="430" alt="Research: questions"> | <img src="docs/screens/research-outline.png" width="430" alt="Research: outline, dark"> |

## Install the extension

1. Download this repo (**Code › Download ZIP**, then unzip) and put the folder somewhere it can stay.
2. Open `edge://extensions` (or `chrome://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `edge-sidebar` folder.
4. Pin the extension, then click its icon to open the panel. A one-minute introduction shows you around the first time; you can see it again from the gear.

**Don't move or rename the folder afterwards.** The browser ties your notes and books to the folder's location, so a moved folder starts empty.

**To update,** replace the files inside the same folder and press Reload at `edge://extensions`.

It asks for access to all sites because it shows a strip of icons on every page, records what you copy into its clipboard history, and reads articles aloud. Your notes and books are stored in your browser. Some features use the internet: cloud voices and AI help send text to OpenRouter once you add your own key, and iPad sync sends books to your own server.

Everything it does is described in [edge-sidebar/README.md](edge-sidebar/README.md).

## Optional: the Mac helper

Needs a Mac with Xcode or its Command Line Tools. It builds from source on your Mac.

```bash
sh edge-sidebar-native/scripts/install-native-host.sh
```

Add `--chrome` for Google Chrome. Run it again if you move the folder.

## Optional: iPad and phone reader

See [reader-ipad/README.md](reader-ipad/README.md). You run your own server with your own secret link and, if you want cloud voices, your own OpenRouter key.

## Tests

```bash
cd edge-sidebar && node --test
```

Third-party code (Readability, PDF.js, lamejs, the Spectral font) is in `edge-sidebar/vendor/`, each with its own licence.

## Licence

[MIT](LICENSE). The third-party code listed above keeps its own licences.
