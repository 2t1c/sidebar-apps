# Articles and highlights API

This is for the Edge extension's push and pull of saved web articles and highlights. Node (`server/server.mjs`) and the Cloudflare Worker (`worker/index.mjs`) both run it, from the same handler (`server/lib/handler.mjs`).

## Common rules
- **Base:** `<origin>/r/<READER_SECRET>/`. A wrong or missing secret is a plain `404 Not found`.
- **Header:** every request that isn't `GET` or `HEAD` must send `X-Reader: 1`. Without it the answer is `403 {"error":"Missing X-Reader header."}`.
- **Errors** are JSON: `{ "error": "<message>" }`, with the status codes listed under each endpoint.
- **Ids:**
  - An article's id is the extension's queue id: `^[A-Za-z0-9_-]{4,64}$`, for example `lmf3k2a9xq1`.
  - Book ids (`^b[0-9a-f]{16}$`) are never valid article ids, so the two can't collide.
  - A bad id gets `400`.
- **Rate limits** are per address, per hour:
  - Article `PUT` and `DELETE`: 300 (`articleLimit`).
  - Picture `PUT`: 4000 (`articleImageLimit`).
  - Over the limit gets `429`.
  - On Workers the counts are kept per isolate.
- **Size caps:**
  - A copy's JSON body: 4 MB.
  - One picture: 8 MB.
  - Over either cap gets `413`. A `Content-Length` over the cap is refused before the body is read.

## Articles

### `PUT api/articles/<id>`: upload or replace a copy
- **Body:** JSON, the extension's copy record (`listen-model.js` `articleCopy()`):
  ```json
  { "id": "lmf3k2a9xq1", "source": "web", "rich": true, "url": "https://example.com/post",
    "title": "…", "site": "example.com", "lang": "en", "byline": "…", "published": "2026-10-17",
    "paragraphs": ["…", "…"], "levels": [[0, 1], [5, 2]],
    "links": [[3, 40, 49, "https://example.com/paper"]],
    "figures": [{ "before": 1, "src": "img0", "alt": "…" }], "savedAt": 1761300000000 }
  ```
- **Checked, so the request is refused with `400`:**
  - `paragraphs` must be a non-empty array of strings: at most 20,000, each at most 100,000 characters, and at most 2,000,000 characters in all.
  - `id`, if sent, must equal the id in the address.
  - `savedAt`, if sent, must be a positive number in ms. If it's missing, the server uses its own time.
- **Cleaned, so the bad part is dropped and the rest is kept:**
  - `levels` entries outside the text, or with a level outside 1–6.
  - `links` whose range is outside its paragraph, or whose href isn't absolute `http(s)`.
  - `figures` whose `src` isn't `img<N>`, or is a repeat. At most 60 figures are kept, and `before` is clamped to the paragraph count.
  - `url` that isn't `http(s)` becomes `""`. Strings are cut to length (title 500, site 200, byline 200, alt 300).
- **Idempotent by id, with `savedAt` deciding:**
  - **No article with this id:** it's stored. Answer `201 { "article": <summary>, "status": "created" }`.
  - **Same `savedAt` as the stored copy:** the copy is replaced. Pictures whose key is still a figure of the new copy are kept. Answer `200 { …, "status": "replaced" }`.
  - **Newer `savedAt`:** the copy is replaced and **all its pictures are deleted**, because `img0` may now be a different picture. Send them again. Answer `200 { …, "status": "replaced" }`.
  - **Older `savedAt`:** nothing changes. Answer `200 { "article": <stored summary>, "status": "older" }`.
- **The summary** (also what the lists return):
  ```json
  { "id", "kind": "web", "title", "site", "url", "byline", "published", "lang", "rich", "savedAt",
    "updatedAt", "count", "chars", "words", "lengths": [..], "skips": [], "toc": [{ "title", "index", "level" }],
    "images": ["img0", "img1"] }
  ```
  - `toc` is built from `levels` only when there are 2 or more headings.
  - `images` lists the picture keys the copy expects.

### `PUT api/articles/<id>/images/<key>`: upload one picture
- **Address:** `<key>` is a figure's `src` (`img0`, `img1`, …).
- **Body:** the raw bytes.
- **`Content-Type`** must be `image/…`.
- **The stored type comes from the bytes**, not the header: JPEG, PNG, GIF, WebP, AVIF or SVG. For example, a PNG sent as `image/jpeg` is stored as PNG.
- **Answers:**
  - `201 { "key": "img0", "type": "image/png", "size": 1234 }`.
  - `404`: no such article, or the copy has no figure with that key. **Upload the copy first.**
  - `415`: not declared as `image/…`, or the bytes aren't one of the types above.
  - `400`: the body is empty.
  - `413`: over 8 MB.
- Sending a picture again replaces it, including with another type.

### `GET api/articles`: list articles
- Answer: `200 { "articles": [<summary>, …] }`, newest `savedAt` first.

### `GET api/books`: books, with articles beside them
- Answer: `200 { "books": [<book meta>, …], "articles": [<summary>, …], "limits": { "uploadBytes": n } }`.
- `limits.uploadBytes` is the biggest file `POST api/books` takes here (Node: `MAX_UPLOAD_MB`, default 200 MB; Worker: 95 MB). The extension skips a bigger file up front ("too big").

### `GET api/articles/<id>`: the copy
- Answer: `200`, the cleaned copy as JSON (same shape as uploaded), with `Cache-Control: no-store`.
- `404` if the article isn't there.

### `GET api/articles/<id>/meta`: the summary only
- Answer: `200 { "article": <summary> }`, or `404`.

### `GET|HEAD api/articles/<id>/images/<key>`: one picture
- **Answer:** `200` with the stored type, `ETag`, and `Cache-Control: private, no-cache`. Ranges and `If-None-Match` (`304`) work.
- **A sandboxing CSP** (`default-src 'none'; … sandbox`) is always sent, so an SVG can't run as a page.
- `404` if the picture isn't there.

### `DELETE api/articles/<id>`
- Removes the copy, its summary, all its pictures and its synced state (`state.json[<id>]`: place, bookmarks, highlights).
- Answer: `200 { "ok": true }`, or `404` if it wasn't there.
- There's no tombstone: pushing the article again brings it back.

### Storage keys (the same on disk and in R2)
- `articles/<id>/meta.json`
- `articles/<id>/copy.json`
- `articles/<id>/images/<key>.<jpg|png|gif|webp|avif|svg>`

## Sync: place, bookmarks, highlights

### `POST api/sync`
- **The endpoint is the one books already use.** It's keyed by item id, and an item is a book **or** an article.
- **Request:** `{ "ops": [op, …] }`, at most 5,000 ops and a 5 MB body.
- **Answer:** `200 { "books": { "<itemId>": <state>, … }, "now": <ms> }`. It always holds every item's full merged state, so `{ "ops": [] }` is a pull.
- **An op:** `{ "book": "<itemId>", "field": "<field>", "value": …, "updatedAt": <ms>, "device": "<name>" }`.
- **Fields:**
  - `progress`: `{ index, charIndex }`.
  - `rate`: 0.5–3.
  - `voice`, `cloudVoice`: strings of up to 200 characters.
  - `fontSize`: 12–40.
  - `archived`: `true` or `false` (books only): whether the book is in the Archived fold, here and in the extension. A server or app from before this field drops or ignores it.
  - `bookmark`: `{ id, index, charIndex, snippet }`.
  - `highlight`: see below.
- **Merge rules:**
  - Last write wins **per field, per bookmark id and per highlight id**, by `updatedAt`.
  - On an equal `updatedAt`, the higher `device` string wins (compared as strings), so every copy ends the same.
  - Ops may be replayed in any order and any number of times.
  - An op that isn't valid is dropped silently. The other ops still apply.
  - Several devices or Worker isolates can write at once. `state.json` is written conditionally (ETag `onlyIf`) and retried, so no op is lost; this is tested on the in-memory R2.
- **Highlight op `value`:**
  ```json
  { "id": "h<base36>", "index": 3, "start": 16, "end": 46, "quote": "…", "color": "yellow",
    "note": "", "createdAt": 1761300000000, "updatedAt": 1761300000000,
    "endIndex": 4, "prefix": "…", "suffix": "…", "heading": "…" }
  ```
  - **Offsets:** `index` is the paragraph number in the item's `paragraphs`. `start` is a character offset in that paragraph's text. That's the same text the extension's copy holds, so offsets match on both sides.
  - **One paragraph** (what the iPad makes): no `endIndex`; `end` is in paragraph `index`, exclusive, and `end > start`.
  - **Across paragraphs** (the extension's highlights): `endIndex` is the last paragraph, greater than `index`, and `end` is an offset in *that* paragraph (exclusive; it may be smaller than `start`). `quote` is the text of the paragraphs joined by `"\n"`. The iPad draws it one piece per paragraph (`HighlightModel.parts`).
  - **Optional, for finding it again in a newer copy:** `prefix` and `suffix` (up to 200 characters of the text just before and after, paragraphs joined by `"\n"`; both sides keep 32) and `heading` (the section it was made in, up to 500). The extension re-anchors with them (`HighlightModel.anchor`). The iPad adds `prefix`, `suffix` and `heading` to the ones it makes.
  - **`id`:** `^[A-Za-z0-9_-]{1,64}$`.
  - **`color`:** one of `yellow`, `green`, `blue`, `pink`.
  - **Length limits:** `quote` up to 50,000 characters, `note` up to 10,000, a one-paragraph span (`end - start`) up to 50,000, and up to 20,000 paragraphs crossed.
  - **`updatedAt`:** the op's `updatedAt` is the one used, so send the same value in both places. `createdAt` defaults to it.
  - **A selection across paragraphs** is one highlight per paragraph.
  - **Only known fields are stored.** The optional ones are stored only when set (so the iPad's own highlights keep their old shape). The server adds `item` (the op's `book`) and `device`.
  - **Field names:** the extension calls `quote` `text`, and `item` `itemId`. The one mapping is `edge-sidebar/reader-sync-model.js` (`toWire`, `fromWire`), checked against `SyncModel` in `test/articles.test.mjs`.
  - **To delete:** `value: { "id": "h…", "deleted": true }` with a newer `updatedAt`. It's kept as a tombstone, so an older copy can't bring it back.
- **The state shape** (what `books[<itemId>]` holds):
  ```json
  { "progress": { "value": {…}, "updatedAt", "device" }, "rate": {…},
    "bookmarks": { "<id>": { …, "updatedAt", "device", "deleted?" } },
    "highlights": { "<id>": { "id", "item", "index", "start", "endIndex?", "end", "quote", "color", "note", "prefix?", "suffix?", "heading?", "createdAt", "updatedAt", "device" } | { "id", "item", "deleted": true, "updatedAt", "device" } } }
  ```
  `highlights` is missing until an item has one.
- **Code to reuse:** `app/js/sync-model.js` (`applyOp`, `merge`, `highlights()`) is plain JS with a CommonJS export, so the extension can reuse it.

## The extension's flow (built: `edge-sidebar/reader-sync.js`)
1. For each saved copy, `PUT api/articles/<id>` with its `savedAt`.
2. If the status is `created`, or `replaced` with a newer `savedAt`, `PUT` each picture (`img<N>`) from BookStore's images.
3. When the item is gone for good (`droppedIds`), `DELETE api/articles/<id>`.
4. Highlights, bookmarks and place go as ops in one `POST api/sync`; its answer's `books` is taken into the extension's stores per item (`ReaderSyncModel.pullHighlights`, `pullBookmarks`, `pullProgress`: last write wins, as `SyncModel`).
5. An article in its outbox goes first, then `GET api/articles`: one the iPad deleted is no longer synced (it stays in the extension; saving it again, or "Send all saved articles", sends it again).
6. Highlights deleted in the extension are kept as tombstones (`HighlightStore`, store `deleted`) until their delete op is in the outbox.
7. `GET api/books` (not `api/articles`) gives the articles, the books and the upload limit in one request.

## Books synced with the extension
The extension's shelf books (EPUB, PDF, text) sync too: the book, its highlights and notes, bookmarks and place. Highlights, bookmarks and place are the same `POST api/sync` ops as articles, with `book` = the server's book id.

### Ids
- A book uploaded as a file (`POST api/books?name=…`) is `b` + the first 16 hex characters of the SHA-256 of its bytes. The extension works this out from the file it keeps, so it finds a book that's already there without sending it.
- A book sent as its text (`POST api/books/text`, below) is `b` + the first 16 hex characters of the SHA-256 of `JSON.stringify(paragraphs)`. The same text sent twice is one book.
- The extension keeps the mapping (its `l…` queue id → this id) in `chrome.storage.local` `reader_sync_v1.books`.

### Book meta (new fields)
- `file`: `true` when the original is stored (`POST api/books`), `false` for a book sent as text. Older books have no `file` field; `GET api/books/<id>` answers `hasFile` for every book.
- `textAt`: which text the book has (ms). `PUT api/books/<id>/text` sets it from the body's `textAt`, or to now. Clients compare it: the newer text wins.

### `POST api/books/text`: a book with no file
- Body: the text as `PUT api/books/<id>/text` takes it (`paragraphs`, `levels`, `toc`, `skips`, `figures`, `links`, `notes`, `anchors`, `noteTexts`, `cover`, `title`, `author`, `lang`, `textAt?`), plus `kind` (`epub` | `pdf` | `txt`) and `fileName`.
- Answer: `201 { book, existing: false }`, or `200 { book, existing: true }` when that text is already a book. `400` without paragraphs. Counts against the upload limit per address.

### `PUT api/books/<id>/text`: newest wins
- A body with a `textAt` older than the stored one doesn't replace it: the answer is `200 { book: { …, older: true } }` with the stored meta.

### `PUT api/books/<id>/image?path=<path in the EPUB>`: one picture of a book with no file
- Body: the picture's bytes. The type comes from the path (as for pictures read from a stored EPUB). `201 { ok, path, type }`; `400` for an empty body or a path that isn't a picture's.
- `GET api/books/<id>/image?path=` answers a picture sent this way first, then one read from the stored EPUB. Every book picture is sent with the sandboxing picture headers.

### Markdown
- A `.md` or `.markdown` file is a `txt` book whose name ends so. The server, the app and the extension all read it with `BookModel.markdownBook`, so its paragraphs are the same everywhere.

### Storage keys
- `books/<id>/images/<sha256(path) first 24 hex>`: a picture sent for a book with no file. Removed with the book.

### The extension's flow (`edge-sidebar/reader-sync.js`, decisions in `book-sync-model.js`)
1. Each sync: `GET api/books`. A mapped book that's gone there was deleted on the iPad: it stays in the extension, unmapped, and isn't sent again until "Send all books".
2. Books in the outbox (opened after linking, or "Send all books"): matched first (hash, then title + author + paragraph count, then the only book with that title, author and kind); else uploaded, by file when the extension keeps it (and it fits `limits.uploadBytes`), else as text.
3. Whose text: the server's is unread → the extension's is sent. Different paragraph counts the first time → the newer `textAt` wins, a tie keeps the server's. Later, a newer `textAt` there is taken; a text replaced in the extension (OCR) is sent with its new `textAt`. The side that takes a new text finds its highlights again in it (quote + context) and sends them with newer `updatedAt`, so the other side gets the new offsets.
4. A book with no file here gets its pictures (`PUT …/image`) from the extension.
5. Books here and not in the extension (nor in its Recently removed) are downloaded: text, pictures, file. They join the shelf.
6. A book removed in the extension is deleted here (`DELETE api/books/<id>`) only when it leaves Recently removed.
7. Archive and Unarchive in the extension go as `archived` ops, and come back the same way (`ReaderSyncModel.archivedOp`, `pullArchived`). A book from here keeps its file name in the extension's `fileKey`, so a `.md` sent again is read as Markdown.
8. The iPad app takes a book again when its meta's `textAt` is newer than the copy it has (`Net.bookFresh`).
