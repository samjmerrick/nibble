# Nibble

The family recipe app: one place for the family's recipes, with a cook mode (timers, scaling, step-by-step), a freezable filter, draft/live
status, editing by hand, Gousto, web-page and pasted-text import.
Formerly "Moominmamma's Kitchen" / "Family Recipe Box".

Nibble is a docker app on the author's own server (the "bee" apps platform: Caddy plus a shared PocketBase), served at
`/nibble/`. Sign-in is Google, through PocketBase.

| Piece | Where |
|---|---|
| Page, sign-in and JSON API at `/nibble/api/<tool>` | `server/index.js` |
| PocketBase calls, with the signed-in person's token | `server/store.js` |
| Recipe format, schema, guide | `server/recipe.js`, `server/guide.js` |
| Gousto cookbook adapter and safe page fetching | `server/gousto.js`, `server/webfetch.js` |
| Pasted recipe text to a draft (no AI) | `server/textparse.js` |
| AI conversion of imports to the family format | `server/llm.js` |
| The web app (single HTML file) | `public/nibble.html` |
| Timer notifications (Web Push) and the service worker that shows them | `server/push.js`, `public/sw.js` |
| Collections and access rules | `pocketbase/migrations/` |
| Load exported recipes, add members | `scripts/import.js` |

## Who can use it

Add a person in PocketBase's admin UI (`/_/`), collection `nibble_members`: their email and `viewer` (read), `editor`
(also add and change) or `manager` (also delete). They then sign in with that Google account.

## Titles

Saved titles are put in proper case ("Chicken and Leek Pie with Mash"), whether they come from the page, an import or an
agent: `properTitle` in `server/recipe.js`.

## Timers

Running timers show in a bar on every screen. Long waits get one too. For a locked phone there are two options:

- **Notifications**: "Notify me on this device" in the timers panel. On an iPhone, Nibble must first be added to the Home
  Screen. The server needs `DATA_DIR`, a folder that survives restarts (it holds the push keys and pending timers).
- **Apple's Clock** (iPhone and iPad): make a shortcut named `Nibble Timer` whose one action is "Start Timer", with
  "Shortcut Input" as the duration in seconds. "Ring on my iPhone" runs it. Nibble can't stop a timer started this way.

## API

The page calls `POST /nibble/api/<tool>` with a JSON body; each call checks the person's role. Tools:
`recipe_format_guide`, `recipe_list`, `recipe_get` (viewer), `recipe_save`, `recipe_patch`, `recipe_fetch_page`,
`recipe_parse_text`, `recipe_import_page` (editor), `recipe_delete` (manager).

Agents use the same tools through the platform's MCP server (`/mcp`), which reads them from `/nibble/tools`
(`server/tools.js`) and acts as the signed-in person.

## Imports and AI

"From a link" and "Paste text" are converted into the family format (shop-searchable ingredient names, one task per step, timers, grams) by a language
model when `LLM_API_KEY` is set: any OpenAI-compatible endpoint (`LLM_BASE_URL`, `LLM_MODEL`, `LLM_TIMEOUT`;
OpenRouter's free models by default). The answer is checked before it is shown. With no key, or when the model fails,
Nibble falls back to its own reader (pasted text) or the page's recipe data (links), keeping the steps as written; the
review screen says which was used.

## Developing

`npm ci`, `npm test`. Settings are environment variables: `PB_URL` (default `http://pocketbase:8090`), `PORT` (8000),
`DATA_DIR` (timer notifications are off without it) and the `LLM_*` ones above. It expects to be behind HTTPS (the cookie is `Secure`) with the path left as `/nibble/...`.
