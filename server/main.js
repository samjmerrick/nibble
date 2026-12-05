// Runs Nibble.
//   PB_URL        the platform's PocketBase (default http://pocketbase:8090)
//   PORT          default 8000
//   DATA_DIR      a folder that survives restarts; needed for timer notifications
//   NIBBLE_AI=off, CLAUDE_BIN, CLAUDE_MODEL, LLM_TIMEOUT   Claude CLI settings for imports (see llm.js)
import { createServer } from "node:http";
import { createApp } from "./index.js";
import { createPocketBase } from "./store.js";
import { createPush } from "./push.js";

const { PB_URL = "http://pocketbase:8090", PORT = "8000" } = process.env;
let push = null;
if (process.env.DATA_DIR) {
  // A bad folder must not take the recipes down with it.
  try { push = createPush({ dir: process.env.DATA_DIR }); push.start(); }
  catch (e) { console.error("Timer notifications are off:", e.message); }
}
const handle = createApp({ pb: createPocketBase({ url: PB_URL }), env: process.env, push });

const server = createServer(async (req, res) => {
  try {
    if (req.url === "/healthz") return res.writeHead(200).end("ok");
    const chunks = [];
    let size = 0;
    // Photos for import are bigger than anything else sent here.
    const limit = req.url === "/nibble/api/recipe_read_photo" ? 8_000_000 : 1_000_000;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) return res.writeHead(413).end();
      chunks.push(chunk);
    }
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks);
    const out = await handle(new Request(`http://localhost${req.url}`, { method: req.method, headers: req.headers, body }));
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
    res.end('{"error":{"code":"upstream_error","message":"Something went wrong"}}');
  }
});
server.listen(Number(PORT), () => console.log(`Nibble on :${PORT}`));
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => process.exit(0));
