// Fetch a public web page: readable text, title, image and schema.org JSON-LD.
// The server sits on a home network, so every connection (redirects too) must go to a public address.
import http from "node:http";
import https from "node:https";
import { lookup } from "node:dns";
import { BlockList, isIPv6 } from "node:net";
import { pipeline } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { Parser } from "htmlparser2";
import { UserError } from "./recipe.js";

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_JSONLD = 200_000;
const UA = "Mozilla/5.0 (compatible; nibble/1.0)";
const adapters = [];
export const addAdapter = (name, match, fetchFn) => adapters.push({ name, match, fetch: fetchFn });

export function checkUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new UserError("only public http(s) links can be fetched"); }
  if (!["http:", "https:"].includes(u.protocol) || !u.hostname) throw new UserError("only public http(s) links can be fetched");
  if (u.port && !["80", "443"].includes(u.port)) throw new UserError("only standard ports can be fetched");
  const h = u.hostname.toLowerCase();
  // Refuse obvious private names and IP literals up front; names are checked again when they resolve.
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^[\d.]+$/.test(h) || h.includes(":")) throw new UserError(`${h} is not a public address`);
  return u.toString();
}

const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]]) blocked.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 96], ["64:ff9b::", 96], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]]) blocked.addSubnet(net, bits, "ipv6");
export const isPublic = (address) => !blocked.check(address, isIPv6(address) ? "ipv6" : "ipv4");

function publicLookup(hostname, options, callback) {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || !addresses.every((a) => isPublic(a.address))) return callback(new UserError(`${hostname} is not a public address`));
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}

function once(url, accept, signal) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith("https:") ? https : http;
    client.get(url, { lookup: publicLookup, agent: false, signal,
      headers: { "User-Agent": UA, Accept: accept, "Accept-Language": "en-GB,en;q=0.8", "Accept-Encoding": "gzip, deflate, br" } }, resolve).on("error", reject);
  });
}

/** GET a public URL, following redirects: { url, type, text } with at most MAX_BYTES of body. */
export async function get(url, accept = "text/html,application/xhtml+xml") {
  const signal = AbortSignal.timeout(20000);
  let next = checkUrl(url);
  for (let hop = 0; hop <= 5; hop++) {
    const res = await once(next, accept, signal);
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      res.destroy();
      next = checkUrl(new URL(res.headers.location, next).toString());
      continue;
    }
    if (res.statusCode < 200 || res.statusCode > 299) { res.destroy(); throw new UserError(`HTTP ${res.statusCode}`); }
    const decoder = { gzip: createGunzip, deflate: createInflate, br: createBrotliDecompress }[res.headers["content-encoding"]];
    const stream = decoder ? pipeline(res, decoder(), () => {}) : res;
    const chunks = [];
    let size = 0;
    for await (const chunk of stream) {
      chunks.push(chunk.subarray(0, MAX_BYTES - size));
      size += chunk.length;
      if (size >= MAX_BYTES) break;
    }
    res.destroy();
    return { url: next, type: res.headers["content-type"] ?? "", text: Buffer.concat(chunks).toString("utf8") };
  }
  throw new UserError("that link redirects too many times");
}

export async function getJson(url) { return JSON.parse((await get(url, "application/json")).text); }

const SKIP = new Set(["title", "script", "style", "noscript", "svg", "nav", "footer", "header", "form", "iframe", "aside"]);
const BLOCK = new Set(["p", "li", "br", "div", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "section", "article"]);

export function parsePage(html, url, maxText = 15000) {
  let title = "", ogImage = null, skip = 0, inTitle = false, inLd = false;
  const ld = [];
  const out = [];
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === "title") inTitle = true;
      if (name === "meta" && attrs.property === "og:image") ogImage ||= attrs.content ?? null;
      if (name === "script" && attrs.type === "application/ld+json") { inLd = true; ld.push(""); }
      if (SKIP.has(name)) skip++;
      if (BLOCK.has(name)) out.push("\n");
    },
    ontext(text) {
      if (inTitle && !title.includes("\u0000")) title += text;
      if (inLd) ld[ld.length - 1] += text;
      if (!skip) out.push(text);
    },
    onclosetag(name) {
      // Only the first <title> names the page; inline SVGs have their own.
      if (name === "title" && inTitle) { inTitle = false; title += "\u0000"; }
      if (name === "script") inLd = false;
      if (SKIP.has(name)) skip--;
      if (BLOCK.has(name)) out.push("\n");
    },
  });
  parser.end(html);
  const text = out.join("").replace(/[ \t\r\f\v]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  const jsonld = []; let size = 0;
  for (const blob of ld) {
    let obj; try { obj = JSON.parse(blob.trim()); } catch { continue; }
    size += blob.length; if (size > MAX_JSONLD) break;
    jsonld.push(obj);
  }
  return { url, title: title.split("\u0000")[0].trim(), image: ogImage, jsonld, text: text.slice(0, maxText), text_truncated: text.length > maxText };
}

export async function fetchPage(url, maxText = 15000) {
  checkUrl(url);
  for (const a of adapters) if (a.match(url)) { const out = await a.fetch(url); out.source ??= a.name; return out; }
  const res = await get(url);
  if (!res.type.includes("html") && !res.type.includes("xml")) throw new UserError(`that link is not a web page (${res.type || "unknown type"})`);
  return parsePage(res.text, res.url, maxText);
}
