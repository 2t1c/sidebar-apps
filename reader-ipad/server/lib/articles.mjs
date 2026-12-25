// Saved web articles (from the Edge sidebar), in the store next to the books:
//   articles/<id>/meta.json            the summary the library lists (ArticleModel.summary)
//   articles/<id>/copy.json            the copy the Reader shows (checked by ArticleModel.clean)
//   articles/<id>/images/<key>.<ext>   its pictures, one per figure ("img0.jpg"…); the extension
//                                      names the type, so no metadata store is needed
// An article's id is the extension's queue id. Sending a copy again is safe: the same or a newer
// copy (by savedAt) replaces it, an older one is ignored. A newer copy drops the old pictures (the
// same key may now be a different picture); they're sent again after it.
// No Node built-ins here: the Worker uses this file too.
import { ArticleModel } from "./shared.mjs";

export function createArticles({ store }) {
  const dir = (id) => `articles/${id}/`;
  const metaKey = (id) => `${dir(id)}meta.json`;
  const copyKey = (id) => `${dir(id)}copy.json`;
  const imagePrefix = (id) => `${dir(id)}images/`;

  const meta = async (id) => (ArticleModel.validId(id) ? store.readJson(metaKey(id), null) : null);
  async function list() {
    const ids = (await store.keys("articles/")).map((k) => /^articles\/([A-Za-z0-9_-]{4,64})\/meta\.json$/.exec(k)).filter(Boolean).map((m) => m[1]);
    return (await Promise.all(ids.map(meta))).filter(Boolean).sort((a, b) => b.savedAt - a.savedAt);
  }

  // → { article, status: "created" | "replaced" | "older" }
  async function put(id, input) {
    if (!ArticleModel.validId(id)) throw Object.assign(new Error("That isn't an article id."), { status: 400 });
    const checked = ArticleModel.clean(input, id);
    if (!checked.ok) throw Object.assign(new Error(checked.error), { status: 400 });
    const { copy } = checked;
    const known = await meta(id);
    if (known && copy.savedAt < known.savedAt) return { article: known, status: "older" };
    if (known) {
      // Pictures that can't belong to this copy go: all of them for a newer copy, else those it no longer has.
      const keep = copy.savedAt === known.savedAt ? new Set(copy.figures.map((f) => f.src)) : new Set();
      const old = await store.keys(imagePrefix(id));
      await store.remove(old.filter((k) => !keep.has(k.slice(imagePrefix(id).length).replace(/\.[a-z]+$/, ""))));
    }
    // The copy first, its summary last: the list never shows an article without its text.
    await store.writeJson(copyKey(id), copy);
    const summary = ArticleModel.summary(copy);
    await store.writeJson(metaKey(id), summary);
    return { article: summary, status: known ? "replaced" : "created" };
  }

  // A picture: only one the copy has a figure for; stored under its type's extension.
  async function putImage(id, key, type, bytes) {
    const m = await meta(id);
    if (!m) throw Object.assign(new Error("That article isn't in the library."), { status: 404 });
    if (!ArticleModel.validImageKey(key) || !(m.images || []).includes(key)) throw Object.assign(new Error("The article has no picture by that name."), { status: 404 });
    const ext = ArticleModel.IMAGE_TYPES[type];
    if (!ext) throw Object.assign(new Error("Send a JPEG, PNG, GIF, WebP, AVIF or SVG picture."), { status: 415 });
    const stale = (await store.keys(`${imagePrefix(id)}${key}.`)).filter((k) => k !== `${imagePrefix(id)}${key}.${ext}`);
    await store.put(`${imagePrefix(id)}${key}.${ext}`, bytes);
    if (stale.length) await store.remove(stale);
    return { key, type, size: bytes.length };
  }
  // The stored key and type of a picture, or null.
  async function imageKey(id, key) {
    if (!ArticleModel.validId(id) || !ArticleModel.validImageKey(key)) return null;
    const found = (await store.keys(`${imagePrefix(id)}${key}.`))[0];
    if (!found) return null;
    const type = ArticleModel.TYPE_OF_EXT[found.split(".").pop()];
    return type ? { key: found, type } : null;
  }

  async function remove(id) {
    if (!(await meta(id))) return false;
    await store.removePrefix(dir(id));
    await store.update("state.json", (state) => { if (!(id in state)) return false; delete state[id]; }, {});
    return true;
  }

  return { list, meta, put, putImage, imageKey, remove, copyKey };
}
