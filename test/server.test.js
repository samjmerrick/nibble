// Routes and role checks with a stand-in for PocketBase, and the page reader and address guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/index.js";
import { checkUrl, isPublic, parsePage } from "../server/webfetch.js";

const rows = new Map();
const store = {
  list: async () => [...rows.values()],
  get: async (id) => rows.get(id),
  create: async (rec) => { const r = { ...rec, id: "abc123abc123abc", created_at: "t", updated_at: "t" }; rows.set(r.id, r); return r; },
  update: async (id, rec) => { const r = { ...rows.get(id), ...rec }; rows.set(id, r); return r; },
  delete: async (id) => { rows.delete(id); return { deleted: id }; },
};
const pb = { identify: async (token) => token ? { token, email: `${token}@example.com`, role: token === "stranger" ? null : token } : null, recipes: () => store };
const app = createApp({ pb, env: { NIBBLE_AI: "off" } });
const send = (path, { as, body, method = body ? "POST" : "GET", headers = {} } = {}) => app(new Request(`http://localhost${path}`, {
  method, headers: { ...(as ? { cookie: `nibble_session=${as}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body && JSON.stringify(body) }));
const api = (as, tool, body = {}) => send(`/nibble/api/${tool}`, { as, body });
const recipe = { title: "Toast", category: "meals", components: [{ ingredients: ["Bread"], steps: ["Toast the bread."] }] };

test("roles decide what each person can do", async () => {
  assert.equal((await api(undefined, "recipe_list")).status, 401);
  assert.equal((await api("stranger", "recipe_list")).status, 401);
  assert.equal((await api("viewer", "recipe_save", { recipe })).status, 403);
  const saved = await (await api("editor", "recipe_save", { recipe })).json();
  assert.equal((await (await api("viewer", "recipe_list", { query: "brea toas" })).json()).count, 1);
  assert.equal((await api("editor", "recipe_delete", { id: saved.id })).status, 403);
  assert.equal((await api("manager", "recipe_delete", { id: saved.id })).status, 200);
});

test("page, sign-out and origin check", async () => {
  assert.equal((await send("/nibble/")).headers.get("location"), "/nibble/login.html");
  assert.match(await (await send("/nibble", { as: "viewer" })).text(), /"canEdit":false/);
  assert.equal((await send("/nibble/login.html")).status, 200);
  assert.match((await send("/nibble/logout", { method: "POST" })).headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await send("/nibble/api/recipe_list", { as: "manager", body: {}, headers: { origin: "https://evil.example" } })).status, 403);
});

test("every icon the pages and manifest name is served without signing in", async () => {
  const named = new Set(["/nibble/manifest.webmanifest"]);
  for (const path of ["/nibble/login.html", "/nibble"]) {
    const html = await (await send(path, { as: "viewer" })).text();
    for (const [, href] of html.matchAll(/(?:href|src)="(\/nibble\/(?:icons\/|manifest)[^"]*)"/g)) named.add(href);
  }
  for (const { src } of (await (await send("/nibble/manifest.webmanifest")).json()).icons) named.add(src);
  assert.equal(named.size, 7);
  for (const path of named) assert.equal((await send(path)).status, 200, path);
});

test("only public addresses are fetched", () => {
  for (const a of ["127.0.0.1", "10.0.0.1", "172.19.0.1", "192.168.0.2", "169.254.169.254", "::1", "::ffff:10.0.0.1", "fd00::1"]) assert.equal(isPublic(a), false, a);
  assert.equal(isPublic("8.8.8.8"), true);
  for (const u of ["file:///etc/passwd", "http://localhost/", "http://127.1/", "http://[::1]/", "http://example.com:8090/"]) assert.throws(() => checkUrl(u), u);
});

test("page reader finds the title, image, recipe data and text", () => {
  const p = parsePage(`<title>Pan &amp; cake</title><meta property="og:image" content="https://x/y.jpg"><nav>Menu</nav>
    <script type="application/ld+json">{"@type":"Recipe","name":"A &amp; B"}</script><svg><title>icon</title></svg><p>Mix.</p><p>Fry.</p>`, "https://x/");
  assert.deepEqual([p.title, p.image, p.text, p.jsonld[0].name], ["Pan & cake", "https://x/y.jpg", "Mix.\nFry.", "A &amp; B"]);
});

test("every tool offered over MCP exists in the API", async () => {
  const { tools } = await (await send("/nibble/tools")).json();
  for (const { name } of tools) assert.notEqual((await api("manager", name, {})).status, 403, name);
});

const pasted = "Toast\nServes 1\nIngredients\n1 slice bread\nMethod\nToast the bread.";

test("pasted text imports with Nibble's own reader when AI is off", async () => {
  const off = createApp({ pb, env: { NIBBLE_AI: "off" } });
  const r = await (await off(new Request("http://localhost/nibble/api/recipe_parse_text", {
    method: "POST", headers: { cookie: "nibble_session=editor", "content-type": "application/json" }, body: JSON.stringify({ text: pasted }) }))).json();
  assert.deepEqual([r.title, r._import], ["Toast", { by: "reader" }]);
});

test("imports use Claude, and fall back when it fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fakeclaude-"));
  const bin = join(dir, "claude");
  const answer = JSON.stringify({ title: "Model toast", category: "meals", components: [{ name: "", ingredients: ["Bread"], steps: ["Toast it."] }] });
  const script = (body) => writeFileSync(bin, `#!/bin/sh\ncat >/dev/null\n${body}\n`, { mode: 0o755 });
  const parse = async (env) => (await createApp({ pb, env: { CLAUDE_BIN: bin, ...env } })(new Request("http://localhost/nibble/api/recipe_parse_text", {
    method: "POST", headers: { cookie: "nibble_session=editor", "content-type": "application/json" }, body: JSON.stringify({ text: pasted }) }))).json();
  try {
    script(`echo '${JSON.stringify({ is_error: false, result: answer })}'`);
    assert.deepEqual((await parse())._import, { by: "claude" });
    script(`echo '{"is_error":true,"result":"Not logged in · Please run /login"}'; exit 1`);
    assert.deepEqual((await parse())._import, { by: "reader", why: "Claude isn't signed in on the server." });
    script(`echo '{"is_error":true,"result":"Claude AI usage limit reached"}'; exit 1`);
    assert.deepEqual((await parse())._import, { by: "reader", why: "Claude's usage limit has been reached for now." });
    script("sleep 5");
    assert.match((await parse({ LLM_TIMEOUT: "0.2" }))._import.why, /took longer/);
    assert.deepEqual((await parse({ CLAUDE_BIN: join(dir, "missing") }))._import, { by: "reader", why: "Claude isn't installed on the server." });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("freezable is true, false or unset, and can be patched", async () => {
  const saved = await (await api("editor", "recipe_save", { recipe })).json();
  assert.equal(saved.freezable, null);
  assert.equal((await (await api("editor", "recipe_patch", { id: saved.id, fields: { freezable: true } })).json()).freezable, true);
  assert.equal((await (await api("viewer", "recipe_list")).json()).results[0].freezable, true);
  assert.equal((await (await api("editor", "recipe_patch", { id: saved.id, fields: { freezable: false } })).json()).freezable, false);
  assert.equal((await api("editor", "recipe_patch", { id: saved.id, fields: { freezable: "sometimes" } })).status, 400);
});

test("photo imports: Claude reads the text, and an unreadable photo keeps what was read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fakeclaude-"));
  const bin = join(dir, "claude"), input = join(dir, "input"), argv = join(dir, "argv");
  const reply = (o) => writeFileSync(bin, `#!/bin/sh\necho "$@" >'${argv}'\ncat >'${input}'\necho '{"type":"system"}'\nprintf '%s\\n' '${JSON.stringify({ type: "result", is_error: false, result: JSON.stringify(o) })}'\n`, { mode: 0o755 });
  const image = "data:image/jpeg;base64," + Buffer.from("not really a jpeg").toString("base64");
  const read = async (as, body, env = {}) => {
    const res = await createApp({ pb, env: { CLAUDE_BIN: bin, ...env } })(new Request("http://localhost/nibble/api/recipe_read_photo", {
      method: "POST", headers: { cookie: `nibble_session=${as}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
    return [res.status, await res.json()];
  };
  try {
    reply({ readable: true, reason: "", text: pasted });
    assert.equal((await read("viewer", { image }))[0], 403);
    assert.deepEqual(await read("editor", { image }), [200, { text: pasted }]);
    const sent = JSON.parse(readFileSync(input, "utf8"));
    assert.deepEqual(sent.message.content[0], { type: "image", source: { type: "base64", media_type: "image/jpeg", data: image.split(",")[1] } });
    assert.match(sent.message.content[1].text, /right way up/);
    assert.match(readFileSync(argv, "utf8"), /--input-format stream-json/);

    reply({ readable: false, reason: "The photo is too blurry to read the quantities.", text: "Toast\nMethod\nToast the bread." });
    assert.deepEqual(await read("editor", { image }), [400, { error: { code: "unreadable", message: "The photo is too blurry to read the quantities.", text: "Toast\nMethod\nToast the bread." } }]);
    assert.deepEqual((await read("editor", { image }, { NIBBLE_AI: "off" }))[1].error, { code: "unreadable", message: "Reading photos needs Claude, which is switched off here.", text: "" });
    assert.equal((await read("editor", { image }, { CLAUDE_BIN: join(dir, "missing") }))[1].error.message, "Claude isn't installed on the server.");
    assert.equal((await read("editor", { image: "data:image/gif;base64,R0lG" }))[1].error.code, "tool_error");
    assert.equal((await read("editor", { image: "https://example.com/a.jpg" }))[1].error.code, "tool_error");
    assert.equal((await read("editor", { image: "data:image/jpeg;base64," + "A".repeat(7_000_000) }))[1].error.message, "That photo is too large. Try a smaller one.");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
