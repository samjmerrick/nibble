// Timer notifications: who may be pushed to, when, and surviving a restart.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createECDH, randomBytes } from "node:crypto";
import { createPush } from "../server/push.js";
import { createApp } from "../server/index.js";

const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
const sub = (endpoint = "https://web.push.apple.com/abc") => ({ endpoint, keys: { p256dh: ecdh.getPublicKey("base64url"), auth: randomBytes(16).toString("base64url") } });
const setup = (t, status = 201) => {
  const dir = mkdtempSync(join(tmpdir(), "nibble-push-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sent = [], clock = { at: 1_000_000_000 };
  const make = () => createPush({ dir, now: () => clock.at, fetchImpl: async (url, opts) => { sent.push({ url, opts }); return { status: typeof status === "function" ? status() : status }; } });
  return { sent, clock, make };
};
const timer = (clock, secs, id = "a") => ({ id, title: "Rice is done", body: "Dal", at: clock.at + secs * 1000 });

test("a timer is pushed once, when it ends, even across a restart", async (t) => {
  const { sent, clock, make } = setup(t);
  const first = make();
  first.sync("a@example.com", sub(), [timer(clock, 60)]);
  await first.tick();
  assert.equal(sent.length, 0);
  const after = make();
  assert.equal(after.publicKey, first.publicKey);
  clock.at += 61_000;
  await after.tick(); await after.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "https://web.push.apple.com/abc");
  assert.match(sent[0].opts.headers.Authorization, /^vapid /);
  assert.equal(sent[0].opts.redirect, "error");
});

test("a new list replaces the old one, and long-overdue timers are dropped", async (t) => {
  const { sent, clock, make } = setup(t);
  const push = make();
  push.sync("a@example.com", sub(), [timer(clock, 60)]);
  push.sync("a@example.com", sub(), []);
  clock.at += 61_000; await push.tick();
  push.sync("a@example.com", sub(), [timer(clock, 60)]);
  clock.at += 2 * 3600_000; await push.tick();
  assert.equal(sent.length, 0);
});

test("a failed send is retried, then given up", async (t) => {
  const { sent, clock, make } = setup(t, 500);
  const push = make();
  push.sync("a@example.com", sub(), [timer(clock, 1)]);
  for (let i = 0; i < 6; i++) { clock.at += 20_000; await push.tick(); }
  assert.equal(sent.length, 3);
});

test("only the browsers' push services are posted to", (t) => {
  const { clock, make } = setup(t);
  const push = make();
  for (const url of ["http://web.push.apple.com/a", "https://pocketbase:8090/a", "https://127.0.0.1/a", "https://web.push.apple.com.evil.example/a", "https://web.push.apple.com:8090/a"])
    assert.throws(() => push.sync("a@example.com", sub(url), [timer(clock, 60)]), url);
  for (const url of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x"]) assert.equal(push.sync("a@example.com", sub(url), [timer(clock, 60)]).scheduled, 1);
});

test("only members can ask for notifications; the worker is served", async (t) => {
  const { clock, make } = setup(t);
  const pb = { identify: async (token) => token ? { token, email: "a@example.com", role: token === "stranger" ? null : "viewer" } : null };
  const app = createApp({ pb, push: make() });
  const post = (who, body) => app(new Request("http://localhost/nibble/push", { method: "POST", headers: { "content-type": "application/json", ...(who ? { cookie: `nibble_session=${who}` } : {}) }, body: JSON.stringify(body) }));
  assert.equal((await post(undefined, { action: "key" })).status, 401);
  assert.equal((await post("stranger", { action: "key" })).status, 401);
  assert.ok((await (await post("member", { action: "key" })).json()).publicKey);
  assert.deepEqual(await (await post("member", { action: "sync", subscription: sub(), timers: [timer(clock, 60)] })).json(), { scheduled: 1 });
  assert.equal((await post("member", { action: "sync", subscription: sub("https://evil.example/x"), timers: [] })).status, 400);
  assert.equal((await createApp({ pb })(new Request("http://localhost/nibble/sw.js"))).status, 200);
});
