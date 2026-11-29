// Timer notifications (Web Push). The page sends each device's pending timers; Nibble pushes one when it ends,
// so the phone can be locked. Kept in DATA_DIR so that restarts and deploys don't lose them.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { generateRequestDetails, generateVAPIDKeys } from "web-push";
import { UserError } from "./recipe.js";

// A subscription's address comes from the browser, and Nibble posts to it: only the browsers' push services.
const SERVICES = /^(web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
const MAX_TIMERS = 40, MAX_DEVICES = 10, MAX_AHEAD = 14 * 86400_000, STALE = 3600_000, TRIES = 3;
const KEY = /^[A-Za-z0-9_-]{10,200}={0,2}$/;

function checkSubscription(s) {
  const url = URL.parse(String(s?.endpoint ?? ""));
  if (!url || url.protocol !== "https:" || url.port || url.username || !SERVICES.test(url.hostname) || url.href.length > 1000) throw new UserError("This browser's notification service isn't supported.");
  if (!KEY.test(s.keys?.p256dh ?? "") || !KEY.test(s.keys?.auth ?? "")) throw new UserError("That notification subscription is incomplete.");
  return { endpoint: url.href, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}

export function createPush({ dir, subject = "https://apps.samjmerrick.com/nibble/", fetchImpl = fetch, now = Date.now }) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "push.json");
  let data;
  try { data = JSON.parse(readFileSync(file, "utf8")); }
  catch (e) { if (e.code !== "ENOENT") throw e; data = { vapid: generateVAPIDKeys(), devices: {} }; }
  const save = () => { writeFileSync(`${file}.tmp`, JSON.stringify(data), { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
  save();

  /** Replace one device's pending timers with this list. An empty list forgets the device. */
  function sync(email, subscription, timers) {
    const sub = checkSubscription(subscription);
    if (!Array.isArray(timers) || timers.length > MAX_TIMERS) throw new UserError("Too many timers.");
    const wanted = timers.map((t) => ({ id: String(t?.id ?? "").slice(0, 60), title: String(t?.title ?? "").slice(0, 100), body: String(t?.body ?? "").slice(0, 200), at: Number(t?.at) }))
      .filter((t) => t.id && t.title && t.at > now() && t.at < now() + MAX_AHEAD);
    delete data.devices[sub.endpoint];
    if (wanted.length) {
      const mine = Object.keys(data.devices).filter((k) => data.devices[k].email === email);
      for (const k of mine.slice(0, Math.max(0, mine.length - MAX_DEVICES + 1))) delete data.devices[k];
      data.devices[sub.endpoint] = { email, sub, timers: wanted };
    }
    save();
    return { scheduled: wanted.length };
  }

  async function send(sub, timer) {
    const { endpoint, headers, body, method } = generateRequestDetails(sub, JSON.stringify({ id: timer.id, title: timer.title, body: timer.body }),
      { vapidDetails: { subject, ...data.vapid }, TTL: 3600, urgency: "high" });
    delete headers["Content-Length"];
    return (await fetchImpl(endpoint, { method, headers, body, redirect: "error", signal: AbortSignal.timeout(10_000) })).status;
  }

  /** Send everything that is due. A timer leaves the list before it is sent, so it can't ring twice. */
  async function tick() {
    const due = [];
    for (const [endpoint, device] of Object.entries(data.devices)) {
      const ready = device.timers.filter((t) => t.at <= now());
      if (!ready.length) continue;
      device.timers = device.timers.filter((t) => t.at > now());
      if (!device.timers.length) delete data.devices[endpoint];
      // Long overdue (Nibble was down): too late to be worth ringing.
      for (const t of ready) if (now() - t.at < STALE) due.push([device, t]);
    }
    if (!due.length) return;
    save();
    await Promise.all(due.map(async ([device, timer]) => {
      let status = 0;
      try { status = await send(device.sub, timer); } catch (e) { console.error("push failed", e?.message); }
      if (status >= 200 && status < 300) return;
      if (status === 404 || status === 410) { delete data.devices[device.sub.endpoint]; return save(); }
      console.error("push not delivered", status);
      const tries = (timer.tries ?? 0) + 1;
      if (tries >= TRIES) return;
      const again = data.devices[device.sub.endpoint] ??= { ...device, timers: [] };
      again.timers.push({ ...timer, tries, at: now() + 15_000 });
      save();
    }));
  }

  return { publicKey: data.vapid.publicKey, sync, tick, start: () => setInterval(() => tick().catch((e) => console.error("push", e?.message)), 1000).unref() };
}
