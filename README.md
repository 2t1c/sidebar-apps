# Sidebar Apps

A side panel for Microsoft Edge (and Chrome): your web apps, notes, a clipboard history, a daily plan with a focus timer, and a reader that reads books and articles aloud.

![Today and Listen, light and dark](docs/preview.png)

| Folder | What it is | Needed? |
|---|---|---|
| `edge-sidebar/` | The extension | Yes |
| `edge-sidebar-native/` | Mac helper: text recognition for scanned PDFs, and meaning search | Optional |
| `reader-ipad/` | Web app that syncs your books to an iPad or phone, on your own server | Optional |

## Install the extension

1. Download this repo (**Code › Download ZIP**, then unzip) and put the folder somewhere it can stay.
2. Open `edge://extensions` (or `chrome://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `edge-sidebar` folder.
4. Pin the extension, then click its icon to open the panel.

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
