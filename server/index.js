// Nibble as a bee app: the page at /nibble, its JSON API at /nibble/api/<tool>, and sign-in.
// handle(request) takes and returns web Request/Response objects; server/main.js puts it on a port.
import { readFile } from "node:fs/promises";
import * as R from "./recipe.js";
import { UserError } from "./recipe.js";
import * as llm from "./llm.js";
import * as textparse from "./textparse.js";
import * as webfetch from "./webfetch.js";
import * as gousto from "./gousto.js";
import { NotFound, Forbidden } from "./store.js";
import { TOOLS } from "./tools.js";

webfetch.addAdapter("gousto", gousto.matches, gousto.fetchGousto);
const PUBLIC = new URL("../public/", import.meta.url);
const FILES = { "/login.html": "text/html; charset=utf-8", "/login.js": "text/javascript; charset=utf-8", "/sw.js": "text/javascript; charset=utf-8", "/vendor/pocketbase-0.29.0.umd.js": "text/javascript; charset=utf-8",
  "/manifest.webmanifest": "application/manifest+json", "/icons/icon.svg": "image/svg+xml", "/icons/icon-32.png": "image/png", "/icons/apple-touch-icon.png": "image/png",
  "/icons/icon-192.png": "image/png", "/icons/icon-512.png": "image/png", "/icons/icon-maskable-512.png": "image/png" };
// Base64 length of the largest photo Claude takes (5 MB). The page shrinks photos well below this.
export const MAX_PHOTO = Math.floor(5 * 1024 * 1024 / 3) * 4;
const LEVEL = { viewer: 1, editor: 2, manager: 3 };
const NEED = { read: 1, write: 2, delete: 3 };
const COOKIE = "nibble_session";
// no-cache everywhere: Cloudflare would otherwise keep scripts for hours after a deploy.
const HEADERS = { "X-Frame-Options": "DENY", "Cache-Control": "no-store", "Referrer-Policy": "same-origin" };
const respond = (body, status, type, extra = {}) => new Response(body, { status, headers: { ...HEADERS, ...(type ? { "Content-Type": type } : {}), ...extra } });
const json = (body, status = 200, extra) => respond(JSON.stringify(body), status, "application/json", extra);
const err = (code, message, status, extra = {}) => json({ error: { code, message, ...extra } }, status);
const redirect = (location, status = 302, extra) => respond(null, status, null, { Location: location, ...extra });
const cookie = (value, maxAge) => `${COOKIE}=${value}; Path=/nibble; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
// As long as a PocketBase token lasts (5 days); every visit to the page renews it.
const signedIn = (token) => ({ "Set-Cookie": cookie(token, 5 * 86400) });

function tools(env, store) {
  const imported = (rec, by, why) => ({ ...rec, ...(rec.title ? { title: R.properTitle(rec.title) } : {}), _import: { by, ...(why ? { why } : {}) } });

  const recipe_format_guide = async () => ({ guide: R.FORMAT_GUIDE, categories: R.CATEGORIES, icons: R.ICONS });
  const recipe_list = async ({ category, status, query, tag, limit = 200 } = {}) => {
    const meq = {};
    if (category) meq.category = R.choice(category, R.CATEGORIES, "category");
    if (status) meq.status = R.choice(status, R.STATUSES, "status");
    const tags = tag && String(tag).trim() ? [String(tag).trim().toLowerCase()] : null;
    let rows = (await store.list()).filter((r) => Object.entries(meq).every(([k, v]) => r.metadata[k] === v) && (!tags || tags.every((t) => r.tags.includes(t))));
    if (query && String(query).trim()) rows = rows.filter((r) => R.matches(r, query));
    rows.sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()));
    const results = rows.slice(0, Math.max(1, Math.min(Number(limit), 500))).map(R.summary);
    return { count: results.length, results };
  };
  const recipe_get = async ({ id }) => R.toRecipe(await store.get(String(id)));
  const recipe_save = async ({ recipe }) => {
    if (!recipe || typeof recipe !== "object" || Array.isArray(recipe)) throw new UserError("recipe must be an object");
    const meta = R.toMetadata(recipe);
    const rid = R.str(recipe.id);
    if (rid) { const cur = await store.get(rid); if (!meta.origin) meta.origin = cur.metadata.origin ?? null; }
    const rec = R.beforeWrite({ title: String(recipe.title ?? ""), tags: recipe.tags ?? [], metadata: meta });
    const fields = { title: rec.title, tags: rec.tags, content: rec.content, metadata: rec.metadata };
    const saved = rid ? await store.update(rid, fields) : await store.create(fields);
    return R.toRecipe(saved);
  };
  const recipe_patch = async ({ id, fields }) => {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new UserError("fields must be an object");
    const bad = Object.keys(fields).filter((k) => !R.PATCHABLE.has(k));
    if (bad.length) throw new UserError(`Cannot patch ${bad.sort().join(", ")}; use recipe_save to change the body`);
    return recipe_save({ recipe: { ...(await recipe_get({ id })), ...fields } });
  };
  const recipe_delete = async ({ id }) => store.delete(String(id));
  const recipe_fetch_page = async ({ url }) => {
    let page;
    try { page = await webfetch.fetchPage(url); }
    catch (e) { if (e instanceof UserError) throw e; throw new UserError(`Could not fetch that page: ${e.message}`); }
    const found = R.findRecipe(page.jsonld ?? []);
    const structured = found ? R.structuredFromJsonld(found) : null;
    const { jsonld, ...rest } = page;
    return { ...rest, structured, image: structured?.image || page.image, format_guide: R.FORMAT_GUIDE };
  };
  const recipe_parse_text = async ({ text, source_url = null }) => {
    if (typeof text !== "string" || !text.trim()) throw new UserError("Paste the recipe text first.");
    text = text.slice(0, 40000);
    let why = null;
    if (llm.enabled(env)) {
      try {
        const [rec, model] = await llm.convert(env, "Recipe text", text);
        if (source_url && !rec.source_url) rec.source_url = source_url;
        return imported(rec, model);
      } catch (e) { if (!(e instanceof llm.LlmError)) throw e; why = e.message; }
    }
    return imported(textparse.parseText(text, source_url), "reader", why);
  };
  // Step one of a photo import: the recipe's text, which the page then converts with recipe_parse_text (two calls,
  // so neither runs past the proxy's time limit, and the text read so far survives a failure).
  const recipe_read_photo = async ({ image }) => {
    const m = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof image === "string" ? image : "");
    if (!m) throw new UserError("Choose a photo first.");
    if (!llm.PHOTO_TYPES.includes(m[1])) throw new UserError("That kind of image can't be read. Use a JPEG, PNG or WebP photo.");
    if (m[2].length > MAX_PHOTO) throw new UserError("That photo is too large. Try a smaller one.");
    return { text: await llm.readPhoto(env, { media_type: m[1], data: m[2] }) };
  };
  const fromStructured = (st, page) => ({
    title: st.name || page.title || "Untitled recipe", category: "meals", status: "draft", description: st.description || "",
    servings: R.int((String(st.yield ?? "").match(/\d+/) ?? [null])[0]), total_minutes: st.total_minutes ?? null,
    extra: st.cuisine ? { cuisine: String(st.cuisine) } : {},
    notes: "Imported as written on the source page; ingredients and steps not yet tidied into the family format.",
    components: [{ name: "", ingredients: (st.ingredients ?? []).map((t) => textparse.parseIngredient(String(t))), steps: (st.instructions ?? []).map((x) => ({ text: x.text })) }],
  });
  const recipe_import_page = async ({ url }) => {
    const page = await recipe_fetch_page({ url });
    const st = page.structured;
    const base = { source_url: page.url || url, image_url: page.image };
    let why = null;
    if (llm.enabled(env)) {
      const payload = JSON.stringify({ structured_data: st, page_text: (page.text ?? "").slice(0, st ? 6000 : 15000), url: page.url });
      try {
        const [rec, model] = await llm.convert(env, "Source page (structured_data is exact; use it for ingredients and quantities)", payload);
        const fill = Object.fromEntries(Object.entries(base).filter(([k, v]) => v && !rec[k]));
        return imported({ ...rec, ...fill }, model);
      } catch (e) { if (!(e instanceof llm.LlmError)) throw e; why = e.message; }
    }
    if (!st || !(st.ingredients ?? []).length) throw new UserError("That page has no recipe data Nibble can read. Paste the recipe text instead.");
    return imported({ ...fromStructured(st, page), ...Object.fromEntries(Object.entries(base).filter(([, v]) => v)) }, "page", why);
  };
  return {
    recipe_format_guide: ["read", recipe_format_guide], recipe_list: ["read", recipe_list], recipe_get: ["read", recipe_get],
    recipe_save: ["write", recipe_save], recipe_patch: ["write", recipe_patch], recipe_delete: ["delete", recipe_delete],
    recipe_fetch_page: ["write", recipe_fetch_page], recipe_parse_text: ["write", recipe_parse_text], recipe_read_photo: ["write", recipe_read_photo], recipe_import_page: ["write", recipe_import_page],
  };
}

export function createApp({ pb, env = {}, push = null }) {
  return async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    if (path !== "/nibble" && !path.startsWith("/nibble/")) return err("not_found", "Not found.", 404);
    const sub = path.slice("/nibble".length);
    if (method === "GET" && Object.hasOwn(FILES, sub)) return respond(await readFile(new URL(`.${sub}`, PUBLIC)), 200, FILES[sub], { "Cache-Control": "no-cache" });

    // Tool descriptions only; calling them needs a signed-in member like any other request.
    if (method === "GET" && sub === "/tools") return json({ prefix: "recipe", collections: ["nibble_recipes"], tools: TOOLS });

    // Another site must not be able to use the signed-in cookie. Browsers send Origin on writes.
    const origin = request.headers.get("origin");
    if (method !== "GET" && origin && URL.parse(origin)?.host !== (request.headers.get("host") ?? url.host)) return err("forbidden", "Wrong origin.", 403);
    const isJson = (request.headers.get("content-type") ?? "").startsWith("application/json");
    const readBody = async () => {
      try { const a = await request.json(); return a && typeof a === "object" && !Array.isArray(a) ? a : null; } catch { return null; }
    };

    if (sub === "/session" && method === "POST") {
      const who = await pb.identify(isJson ? (await readBody())?.token : null);
      if (!who) return json({ message: "Not signed in" }, 401);
      if (!who.role) return json({ message: `${who.email} hasn't been given access to Nibble. Ask Sam to add you.` }, 403);
      return json({ ok: true }, 200, signedIn(who.token));
    }
    // Relative, to keep https behind the proxy. ?out stops the login page signing straight back in.
    if (sub === "/logout" && method === "POST") return redirect("/nibble/login.html?out", 303, { "Set-Cookie": cookie("", 0) });

    const token = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w.-]+)`).exec(request.headers.get("cookie") ?? "")?.[1];

    if ((sub === "" || sub === "/") && method === "GET") {
      const who = await pb.identify(token);
      if (!who?.role) return redirect("/nibble/login.html");
      const boot = JSON.stringify({ web: true, user: who.email, role: who.role, canEdit: LEVEL[who.role] >= NEED.write, canDelete: LEVEL[who.role] >= NEED.delete, apiBase: "/nibble/api/" }).replaceAll("<", "\\u003c");
      const page = await readFile(new URL("nibble.html", PUBLIC), "utf8");
      return respond(page.replace("<!--WEB-BOOT-->", () => `<script>window.NIBBLE_APP=${boot};</script>`), 200, "text/html; charset=utf-8", signedIn(who.token));
    }

    // Timer notifications for the page (not a recipe tool, so agents don't see it).
    if (sub === "/push" && method === "POST") {
      const who = await pb.identify(token);
      if (!who?.role) return err("needs_reauth", "Sign in again.", 401);
      if (!isJson) return err("bad_request", "JSON only.", 415);
      if (!push) return err("tool_error", "Notifications aren't set up on this server.", 503);
      const args = await readBody();
      if (args?.action === "key") return json({ publicKey: push.publicKey });
      if (args?.action !== "sync") return err("bad_request", "Unknown action.", 400);
      try { return json(push.sync(who.email, args.subscription, args.timers)); }
      catch (e) {
        if (e instanceof UserError) return err("tool_error", e.message, 400);
        console.error("nibble push error", e?.message);
        return err("tool_error", "Something went wrong.", 502);
      }
    }

    const m = /^\/api\/([a-z_]+)$/.exec(sub);
    if (!m || method !== "POST") return err("not_found", "Not found.", 404);
    const who = await pb.identify(token);
    if (!who?.role) return err("needs_reauth", "Sign in again.", 401);
    if (!isJson) return err("bad_request", "JSON only.", 415);
    const args = await readBody();
    if (!args) return err("bad_request", "Body must be a JSON object.", 400);
    const all = tools(env, pb.recipes(who.token));
    const spec = Object.hasOwn(all, m[1]) ? all[m[1]] : null;
    if (!spec || LEVEL[who.role] < NEED[spec[0]]) return err("tool_error", `Your account can't use ${m[1]} here.`, 403);
    try { return json(await spec[1](args)); }
    catch (e) {
      if (e instanceof NotFound) return err("bad_request", e.message, 404);
      if (e instanceof Forbidden) return err("tool_error", e.message, 403);
      if (e instanceof llm.PhotoError) return err("unreadable", e.message.slice(0, 300), 400, { text: e.text });
      if (e instanceof UserError || e instanceof llm.LlmError) return err("tool_error", e.message.slice(0, 300), 400);
      console.error("nibble error", e?.message);
      return err("tool_error", "Something went wrong.", 502);
    }
  };
}
