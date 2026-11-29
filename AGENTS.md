# Nibble

The family recipe app, served at `/nibble/`. `README.md` explains what it does.

## Commands

Node 22.13 or later.

- `npm ci` — install
- `npm test` — all tests (no network or services needed)
- `PB_URL=<PocketBase URL> npm start` — run on :8000

## Rules

- Recipes live in the platform's PocketBase. Permissions are the collection rules in `pocketbase/migrations/`; the server only ever uses the signed-in person's own token.
- Never edit an applied migration; add a numbered file.
- `server/tools.js` is what agents see over the platform's MCP server; keep it in step with the API in `server/index.js`.
- To work with the recipes themselves (not the code), use that MCP server, and read `nibble_recipe_format_guide` before writing one.
- Fetching a page goes through `server/webfetch.js`, which refuses private addresses. Don't fetch user-supplied URLs any other way.
- `server/push.js` posts only to the browsers' own push services; keep that list strict.
- The app lives under `/nibble/`. `public/vendor/` is third-party code; don't edit it.
- Never commit `.env` or exported recipes.

## Deployment

The Dockerfile is the build. The host's apps platform (outside this repo) builds it as the `nibble` service behind Caddy. It follows `main`, so **merging to `main` deploys** (within about 15 minutes): check with the owner before merging or pushing there.
