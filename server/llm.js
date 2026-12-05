// Convert a recipe into the family format with the Claude command line tool (`claude -p`), which uses the owner's Claude subscription; no model API key.
// Environment variables: NIBBLE_AI=off (use only the plain reader), CLAUDE_BIN, CLAUDE_MODEL, LLM_TIMEOUT (seconds).
import { spawn } from "node:child_process";
import * as R from "./recipe.js";

export class LlmError extends Error {}
export const enabled = (env) => (env.NIBBLE_AI ?? "").trim().toLowerCase() !== "off";

const prompt = (label, payload) =>
  "You are converting a recipe into our family's standard recipe format.\n\n" + R.FORMAT_GUIDE +
  "\nICONS (pick one for extra.icon): " + R.ICONS.join(", ") + "\n\n" +
  'Reply with ONLY one JSON object in the recipe_save shape (no id, status "draft"), with no text before or after it. Choose "category" from meals, baking, bread, ice-cream. Keep every quantity from the source; convert measures to grams as the format says, keeping the original in note. Write UK English.\n\n' +
  `${label}:\n${payload}`;

export function extractJson(text) {
  text = text.trim().replace(/^```(?:json)?\s*|\s*```\s*$/gm, "");
  const start = text.indexOf("{");
  if (start < 0) throw new LlmError("Claude's answer had no recipe in it.");
  // find the matching closing brace of the first object
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try { const o = JSON.parse(text.slice(start, i + 1)); if (o && typeof o === "object" && !Array.isArray(o)) return o; } catch { /* fall through */ }
      break;
    }
  }
  throw new LlmError("Claude's answer wasn't valid JSON.");
}

function claudeError(text) {
  const t = text.toLowerCase();
  if (/not logged in|log ?in|authenticat|unauthori[sz]ed|oauth|credential|401/.test(t)) return "Claude isn't signed in on the server.";
  if (/limit|usage|quota|rate|429|overloaded|529/.test(t)) return "Claude's usage limit has been reached for now.";
  return "Claude couldn't answer.";
}

// A string prompt goes in as plain text; a list of content blocks (text and images) goes in as one stream-json message.
async function complete(env, content) {
  const timeout = Number(env.LLM_TIMEOUT ?? 90);
  const bin = (env.CLAUDE_BIN ?? "claude").trim() || "claude";
  const blocks = Array.isArray(content);
  const args = ["-p", "--output-format", blocks ? "stream-json" : "json", "--no-session-persistence", "--tools", "", "--disable-slash-commands", "--strict-mcp-config"];
  if (blocks) args.push("--input-format", "stream-json", "--verbose");
  const text = blocks ? JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n" : content;
  if (env.CLAUDE_MODEL?.trim()) args.push("--model", env.CLAUDE_MODEL.trim());
  const [code, out, err, failed] = await new Promise((resolve) => {
    let out = "", err = "", done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    let child;
    try { child = spawn(bin, args, { env, stdio: ["pipe", "pipe", "pipe"] }); } catch { return resolve([null, "", "", "spawn"]); }
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish([null, out, err, "timeout"]); }, timeout * 1000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", () => finish([null, out, err, "spawn"]));
    child.on("close", (c) => finish([c, out, err, null]));
    child.stdin.on("error", () => {});
    child.stdin.end(text);
  });
  if (failed === "timeout") throw new LlmError(`Claude took longer than ${timeout} seconds.`);
  if (failed === "spawn") throw new LlmError("Claude isn't installed on the server.");
  let d = null;
  if (blocks) {
    // stream-json: one event per line; the answer is the last "result" event.
    for (const line of out.split("\n").reverse()) {
      try { const e = JSON.parse(line); if (e?.type === "result") { d = e; break; } } catch { /* not an event */ }
    }
  } else { try { d = JSON.parse(out); } catch { d = null; } }
  if (code !== 0 || !d || d.is_error) throw new LlmError(claudeError(`${d?.result ?? ""} ${err} ${out}`.slice(0, 2000)));
  if (typeof d.result !== "string") throw new LlmError("Claude sent an unexpected answer.");
  return [d.result, "claude"];
}

export async function convert(env, label, payload) {
  if (!enabled(env)) throw new LlmError("AI imports are switched off.");
  const [answer, model] = await complete(env, prompt(label, payload));
  const rec = extractJson(answer);
  rec.status = "draft"; delete rec.id;
  if (typeof rec.freezable !== "boolean") delete rec.freezable;
  try { R.normalise(rec); } catch (e) { if (e instanceof R.UserError) throw new LlmError(`Claude's recipe wasn't usable: ${e.message}`); throw e; }
  if (!(rec.components ?? []).some((c) => c && typeof c === "object" && ((c.steps ?? []).length || (c.ingredients ?? []).length))) throw new LlmError("Claude's recipe had no ingredients or steps.");
  return [rec, model];
}

// Reading a photo: the error keeps whatever text Claude did manage to read, so the page can offer it for pasting.
export class PhotoError extends LlmError {
  constructor(message, text = "") { super(message); this.text = text; }
}
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

const photoPrompt =
  "The image is a photo of a page from a cookbook, taken on a phone. It may be turned sideways or upside down, or at an angle: read it the right way up.\n" +
  "Transcribe the recipe on it exactly as printed: the title, servings and times, every ingredient with its quantity and measure, and every step of the method in order. " +
  "Keep the headings (Ingredients, Method, and sub-headings such as \"For the sauce\"), one ingredient per line and one step per line. Leave out page numbers, other recipes and anything that is not part of this recipe. Do not add, convert or guess anything.\n" +
  'Reply with ONLY one JSON object: {"readable": true or false, "reason": "", "text": "the recipe text"}. ' +
  'Set readable to false, and say why in reason in one short plain sentence (for example "The photo is too blurry to read the quantities." or "There is no recipe on this page."), when there is no recipe in the photo or you cannot read its ingredients and steps; still put any text you could read in text.';

// The recipe's text from a photo. image is { data (base64), media_type }.
export async function readPhoto(env, { data, media_type }) {
  if (!enabled(env)) throw new PhotoError("Reading photos needs Claude, which is switched off here.");
  let answer;
  try { [answer] = await complete(env, [{ type: "image", source: { type: "base64", media_type, data } }, { type: "text", text: photoPrompt }]); }
  catch (e) { if (e instanceof LlmError && !(e instanceof PhotoError)) throw new PhotoError(e.message); throw e; }
  let o;
  try { o = extractJson(answer); } catch { throw new PhotoError("Claude's reading of the photo wasn't usable.", answer.trim().slice(0, 40000)); }
  const text = typeof o.text === "string" ? o.text.trim().slice(0, 40000) : "";
  if (o.readable === false || !text) throw new PhotoError(String(o.reason ?? "").trim() || "Claude couldn't read a recipe in that photo.", text);
  return text;
}
