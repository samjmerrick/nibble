// Load recipes exported from another copy, and optionally add members. Safe to run again: recipes are matched by id.
//   PB_URL=http://127.0.0.1:8768 PB_EMAIL=<superuser> PB_PASSWORD=... node scripts/import.js recipes.json [email=role ...]
// The file is a JSON array of { id, title, tags, content, metadata, created_at, updated_at }.
import { readFileSync } from "node:fs";
import { properTitle } from "../server/recipe.js";

const { PB_URL = "http://127.0.0.1:8768", PB_EMAIL, PB_PASSWORD } = process.env;
const [file, ...members] = process.argv.slice(2);
if (!file || !PB_EMAIL || !PB_PASSWORD) throw new Error("Usage: PB_EMAIL=… PB_PASSWORD=… node scripts/import.js recipes.json [email=role ...]");

let token = "";
async function api(path, method = "GET", body) {
  const res = await fetch(`${PB_URL}/api/collections/${path}`, { method, headers: { Authorization: token, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  if (res.status === 404 && method === "GET") return null;
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}
token = (await api("_superusers/auth-with-password", "POST", { identity: PB_EMAIL, password: PB_PASSWORD })).token;

let added = 0, updated = 0;
for (const { id, title, tags, content, metadata, created_at, updated_at } of JSON.parse(readFileSync(file, "utf8"))) {
  const rec = { id, title: properTitle(title), tags, content, metadata, created_at, updated_at };
  if (await api(`nibble_recipes/records/${id}`)) { await api(`nibble_recipes/records/${id}`, "PATCH", rec); updated++; }
  else { await api("nibble_recipes/records", "POST", rec); added++; }
}
for (const pair of members) {
  const [email, role] = pair.toLowerCase().split("=");
  const found = await api(`nibble_members/records?filter=${encodeURIComponent(`email=${JSON.stringify(email)}`)}`);
  if (found.items.length) await api(`nibble_members/records/${found.items[0].id}`, "PATCH", { role });
  else await api("nibble_members/records", "POST", { email, role });
}
console.log(`${added} added, ${updated} updated, ${members.length} members set`);
