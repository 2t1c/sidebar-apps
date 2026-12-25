# Reader for iPad and phone

The sidebar's Reader as a web app for iPad and phones (two-page spread, pictures, notes, contents, bookmarks, narration with the word lit up), with a small server that keeps your library, your place and your bookmarks in sync and makes chapter audio for offline listening.

It runs on this Mac. Putting it on Cloudflare is prepared and tested locally (see [Going live on Cloudflare](#going-live-on-cloudflare)) but not done.

## What's here

| Path | What it is |
|---|---|
| `server/` | The service: plain `node:http`, no dependencies. `server.mjs` starts it, `app.mjs` adapts it to Node, and `lib/` holds the request handler, the library, the cloud audio and the safeguards |
| `worker/`, `wrangler.toml` | The same service as a Cloudflare Worker on R2 |
| `app/` | The web app: `index.html`, `css/app.css`, `js/` (reader, narrator, library, sync, saved audio), a service worker (`sw.js`), the manifest and icons |
| `app/shared/` | **Copied from the extension** by `npm run sync`: `book-model.js`, `listen-model.js`, `book-store.js`, `audio-export-model.js`, the EPUB/PDF reading part of `panel/books.js` (as `book-parse.js`), Spectral and pdf.js. Edit those files in `edge-sidebar/`, then run `npm run sync`. Don't edit the copies |
| `app/js/sync-model.js` | What syncs and how two copies merge. The server and the app share it |
| `test/` | Server and sync tests, the extension's model tests (copied, run against the copies), and the end-to-end tests (`test/e2e/`) |
| `scripts/` | `sync-shared.mjs` (the copy step above) and `make-icons.mjs` (draws the app icons) |

## Run it on this Mac

You need Node 22 or newer.

```bash
cd reader-ipad
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"   # paste the result into .env as READER_SECRET
npm start
```

It prints the address, for example `http://localhost:8790/r/<secret>/`. Open that in a browser. Every other address gets a plain "Not found".

Cloud audio is off until you add `OPENROUTER_API_KEY` to `.env`. Apple's voices and everything else work without it.

## Try it on the iPad or phone (same Wi-Fi)

1. Run `npm start` on the Mac. It also prints a "Same Wi-Fi" address, such as `http://192.168.1.20:8790/r/<secret>/`.
2. Open that address in Safari on the iPad. If it doesn't load, allow incoming connections for `node` when macOS asks, or check System Settings › Network › Firewall.
3. Use **Share › Add to Home Screen** to open it full screen, like an app. On Android it's Chrome's ⋮ › Add to Home screen.

Over plain `http` on Wi-Fi, iPadOS treats the page as "not secure". Reading, narration, sync and uploads all work. Two things don't:
- **Offline use.** Safari only runs the service worker on `https`.
- **Saving chapter audio on the iPad.** Cache Storage also needs `https`.

To test those before deploying, serve the app over HTTPS on your network:

```bash
brew install mkcert && mkcert -install            # creates a local certificate authority on the Mac
mkdir -p certs && mkcert -cert-file certs/cert.pem -key-file certs/key.pem <your Mac's IP> localhost
# add TLS_CERT=./certs/cert.pem and TLS_KEY=./certs/key.pem to .env, then npm start
```

The iPad also has to trust that certificate authority. AirDrop `$(mkcert -CAROOT)/rootCA.pem` to it, install the profile, then turn it on under Settings › General › About › Certificate Trust Settings. After deploying, Railway's own `https` address makes this step unnecessary.

**Best voice:** on the iPad, go to Settings › Accessibility › Spoken Content › Voices › English and download **Ava (Premium)**. The Reader picks Premium and Enhanced voices first. You can also choose a voice under **Aa**.

## Using it

- **Library:** shows covers and progress, a Continue reading card, and **Add a book** (EPUB, PDF, TXT or Markdown; pick several at once to add them all, with one line at the end that names any that couldn't be added). A new book is read on the device that adds it. The text goes to the server, so other devices only download the text and pictures. A file that can't be read isn't kept.
  - A book's **⋯** offers **Archive** / **Unarchive** (it moves to the Archived fold, here and in the extension) and **Delete**.
- **Reader:** on an iPad, landscape shows two pages and portrait shows one. A phone always shows one, with a two-row player in portrait and a thin one in landscape.
  - Swipe, or tap near the left or right edge, to turn the page.
  - Tap a paragraph for **Play from here**.
  - Tap a note number to see the note.
  - Links inside the book jump to their target, with **Back** to return.
  - The **bookmark** button marks the page. Your bookmarks are listed in the contents drawer.
  - **Aa** sets text size, theme (light, sepia, dark or auto) and voice.
- **Narration:** uses the iPad's voices with the word highlighted, and follows the text as it reads. Turning the page yourself shows **Back to reading**. The player has ±15 s, previous and next chapter, speed and a sleep timer (15 to 60 min, or end of chapter). Safari usually stops these voices when the screen locks.
- **Listen offline** (headphones button): every chapter shows its cost, length and size, plus what has been spent today.
  - **Download for offline** asks before spending anything. The server makes the MP3 once, then the iPad saves it.
  - Saved chapters play with the screen locked and work with the lock screen, Control Centre and AirPods (play/pause, ±15 s, chapter skip).
  - When a chapter has saved audio, Play uses it. You can turn this off under **Aa**.
- **Saved on this iPad:** lists the books and chapters stored on the iPad, with their sizes, and lets you remove them. iPadOS may clear this storage if the app goes unused for weeks. Anything cleared can be downloaded again.
- **Sync:** your exact place (paragraph and character), bookmarks, speed and voices.
  - Changes made offline wait in a queue and are sent once you're back online.
  - Where two changes conflict, the newer one wins (each field and each bookmark on its own).
  - If you move ahead on another device while a book is open, the Reader offers **Go there**.

## Safeguards (no sign-in)

There is no password. Instead:

- **Secret link.** The app and its API live only under `/r/<READER_SECRET>/`, where the secret is 32+ random characters.
  - Every other path is a plain 404.
  - Pages are sent with `noindex` (a header and a meta tag), and `robots.txt` disallows everything.
  - `Referrer-Policy: no-referrer` keeps the link from leaking when you follow a link in a book.
  - Anyone who has the full link can use the app, so treat the link like a password. To change it, change `READER_SECRET`, then add the new address to the Home Screen again.
- **Spending caps on cloud audio.**
  - `AUDIO_DAILY_CAP_USD` (default $5) and `AUDIO_REQUEST_CAP_USD` (per chapter, default $2) are checked against the price estimate **before** OpenRouter is called.
  - If the price can't be fetched, nothing is made.
  - Chapters and live pieces asked for at the same moment are counted together. A live piece is counted before it's paid for, so a piece that got no answer stays counted.
  - As a second limit, set a credit limit on the OpenRouter key itself.
  - Every chapter made is logged in `DATA_DIR/spend.json`, and the app shows "Spent today: $x of $5".
  - The day starts at midnight in the server's `TZ`.
- **Rate limits.** Uploads (30 an hour) and audio requests (40 an hour) are limited per address.
- **The OpenRouter key stays on the server.** The iPad only ever receives MP3 files.
- **Changes need an `X-Reader: 1` header**, so a page on another site can't send them.

## Tests

```bash
npm test               # server (Node and Worker), sync and article models, the extension's models
npm run e2e            # the real Napoleon EPUB at iPad sizes with touch (EPUB=/path/to/it.epub if it isn't in Downloads; ~400 MB free)
npm run e2e:articles   # saved articles and highlights
npm run e2e:phone      # 390×844 and 844×390 with a notch's insets, plus 360, 430 and 780 wide and an iPad check (-- --worker: on the Worker)
npm run e2e:worker     # the Worker under a purely local wrangler dev, with a 56 MB book
```

- **Nothing is spent and nothing goes out.** Each test uses its own throwaway secret, temp data and a fake OpenRouter. The Worker tests run `wrangler dev --local` from a temp config, so `.dev.vars` and any wrangler login are never read.
- **`npm run e2e`** covers reading, narration, the cloud voice, offline audio, sync between two profiles, and offline use.
- **`npm run e2e:phone`** checks every panel for things off the screen, under the notch or home bar, or under 44 px. `SHOTS=<dir>` keeps screenshots.
- **`npm run e2e:worker`** covers the secret path, files, uploads by hash, text, pictures, ranges, sync, articles, audio in rounds, the cron, R2's conditional writes, and a Node data folder copied over key for key.
- **With the extension:** `edge-sidebar-dev/listen-e2e/ipad-sync-e2e.mjs` and `webapp-sync-e2e.mjs` (the extension in headless Edge, this server, and the app at phone size).

## Going live on Cloudflare

Run these from this folder, in order. **You** does the steps that need your account or a secret. `--no-install` makes `npx` use the wrangler that's already here.

| # | Command | What it does | Who |
|---|---|---|---|
| 1 | `npm test && npm run e2e:worker` | Last local check | anyone |
| 2 | `npx --no-install wrangler login` | Opens Cloudflare in the browser and signs this Mac in | **You** |
| 3 | (Cloudflare dashboard) R2 › enable it; Workers › Plans | R2 has to be switched on once and may ask for a card. Choose Workers Paid if you want it (see Costs) | **You** |
| 4 | `npx --no-install wrangler r2 bucket create reader-ipad` | Makes the private bucket the Worker uses | You, or Claude after your yes |
| 5 | `npx --no-install wrangler secret put READER_SECRET` | Make a long random value (`node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`; it prints to the terminal, so clear the window after). **Save it in your password manager first**: Cloudflare never shows it again and step 9 needs it. Then paste it. It's the link's password. It offers to create the Worker `reader-ipad`: answer yes | **You** |
| 6 | `npx --no-install wrangler secret put OPENROUTER_API_KEY` | Paste the key, for cloud voices. Without it everything else works | **You** |
| 6a | **Sync everything, then stop the Mac's server.** With the server running and up to date (see Updating): open the app online on every iPad and phone and keep it open until its changes are sent (about a minute). In Edge › Listen › iPad sync, press **Sync now** until nothing is "waiting". Then stop the server (Ctrl-C) | From here until step 10, **change nothing** on any device: no reading, highlights, bookmarks, archiving or deleting. Changes left on an iPad or phone stay with the old address and never reach the new one | **You** |
| 7 | `npm run migrate:r2` then `npm run migrate:r2 -- --go` | Lists, then copies the server's data folder (`DATA_DIR`, else `data/`: books, places, bookmarks, highlights, audio) into the bucket, one file at a time. It copies, so nothing here is removed. If the bucket already has a library (`state.json`), it stops: `--overwrite` replaces what's there, so don't use it once the new address is in use. Skip this step to start empty and let Edge send its books. Add `--skip-speech` to leave the live-voice cache behind | You, or Claude after your yes |
| 8 | `npx --no-install wrangler deploy` | Puts the Worker and the app online. It prints the address, `https://reader-ipad.<you>.workers.dev` (the first time it may ask you to pick `<you>`) | You, or Claude after your yes |
| 9 | Open `https://reader-ipad.<you>.workers.dev/r/<READER_SECRET>/` on the iPad and the phone; Share › Add to Home Screen | Installs it. A wrong secret must show "Not found" | **You** |
| 10 | Edge › Listen › iPad sync › **Unlink**, paste that link, **Save**, then **Send all books** and **Send all saved articles** | Connects the extension. Books already there are matched, not sent twice. Saved articles only sync once they're sent here. Changes Edge hadn't sent go to the new address, for the books and articles it has. Then everyone can read again | **You** |

- **To undo:** `npx --no-install wrangler delete` takes the Worker offline; the bucket stays. The Mac's server and its data aren't changed by any step. To go back, unlink in Edge and paste the old link.
- **Going back** has the same rule: sync everything with the new address first, then Unlink and paste the old link. What was changed at the new address stays there.
- **After step 10** use one server only. Two servers don't sync with each other.
- **A book deleted in Edge, not sent yet** isn't deleted at the new address if it's back on Edge's shelf or in its Recently removed by then. Delete it again if you still want it gone.
- **Old home-screen icon:** it points at the old address. Remove it; books are downloaded again once at the new address.

**Logs.** Cloudflare's logs for the Worker are off (`[observability] enabled = false` in `wrangler.toml`): a log line can carry the request's address, and the address holds the secret, the only credential. To see errors while debugging, set `enabled = true` under `[observability]` and `[observability.logs]`, deploy, and set both back and deploy again after. Leave `invocation_logs = false` and traces off as they are. If you ever run `wrangler tail`, it prints addresses in your terminal.

**Updating.** Update and restart the server **before** reloading the extension. An older server drops changes it doesn't know (such as "archived"), and Edge doesn't send them again by itself. If that happened, Unlink and link again in Edge.

**A book whose text differs** between Edge and the server: the newer text wins. Edge then finds its highlights, bookmarks and place again by their words. A bookmark whose words aren't in the new text keeps its paragraph number; a place whose paragraph is gone goes to the nearest one before it that's still there.

**Costs** (from memory of Cloudflare's plans, as in `logs/cloudflare-port-report.md`; nothing on this Mac can confirm them, so check the pricing pages before choosing):
- **Workers Free:** $0, but about 10 ms of CPU per request. Hashing a 55 MB upload, saving a 2.5 MB text and unpacking pictures will likely go over it.
- **Workers Paid:** $5 a month, with far more CPU per request and 10 million requests. Recommended.
- **R2:** about 10 GB, 1 million writes and 10 million reads a month free. The minute-by-minute cron makes about 43,000 small reads a month.
- **Uploads:** Cloudflare's own body limit is 100 MB on Free and Pro, so the Worker takes up to 95 MB.
- **Cloud voices** cost what they do now, under the same daily cap.

**What a local test can't show:** the real CPU limit, R2 over the network, the real cron schedule (only its handler was run), two Worker instances in different places, iOS Safari and Android, and the workers.dev address itself.

**Napoleon's pictures.** Its EPUB isn't in `data/`, only its text, so the server has no pictures to give.
- **Linking Edge fixes it.** Edge matches the book by title, author and length, sees there's no file, and sends the pictures it holds. Pasting a new address makes it do this again by itself. Tested with a small book, not with Napoleon.
- **If pictures are still missing** (Edge no longer has them, or had already sent them to this address): open the EPUB in Edge again, delete the book in the web app, then Send all books. Edge sends the whole file (about 55 MB, under the limit). The highlights, bookmarks and place that are in Edge go back with it, so sync Edge once *before* deleting.
- **Don't add the EPUB from the iPad** while the text-only copy is there: it would be a second book.

## Deploying to Railway (the other way; not needed with Cloudflare)

1. Create a new Railway project (separate from n8n) from this folder. The `Dockerfile` is ready, and `node server/server.mjs` is the start command.
2. Add a **volume** mounted at `/data`. Books, places, bookmarks, audio and the spending log live there.
3. Set these variables:
   - `READER_SECRET`: a new random value. Don't reuse the local one.
   - `OPENROUTER_API_KEY`
   - `AUDIO_DAILY_CAP_USD` and `AUDIO_REQUEST_CAP_USD`
   - `TZ=Asia/Saigon`
   - `TRUST_PROXY=1`
   - `DATA_DIR=/data` and `PORT` (the Dockerfile sets both)
4. Open `https://<app>.up.railway.app/r/<secret>/` on the iPad and Add to Home Screen. A custom domain is optional.

## Costs

- **Railway:** one small always-on service (a little RAM, almost no CPU when idle) plus a volume.
  - Expect a few dollars a month. The Hobby plan is $5/month, which includes $5 of usage, so this may fit inside it next to anything else on that plan.
  - Storage is cheap: about $0.15/GB-month on Railway's current pricing. A book like Napoleon is about 55 MB on the server, and each saved chapter of audio is about 5–20 MB.
  - Check these figures against your plan.
- **Cloud narration** (MAI Voice through OpenRouter): about $5 per million characters, or roughly $0.90 an hour of audio. You only pay for chapters you choose to make, each one is made once, and the caps above limit it. Napoleon in full would be about $10. Apple's voices are free.
