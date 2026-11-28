// PocketBase, always with the signed-in person's own token, so the collection rules decide what they may do.
export class NotFound extends Error {}
export class Forbidden extends Error {}

const RECIPES = "/api/collections/nibble_recipes/records";

export function createPocketBase({ url, fetchImpl = fetch }) {
  const request = (token, path, { method = "GET", body } = {}) => fetchImpl(`${url}${path}`, {
    method, headers: { Authorization: token, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
  });
  const read = async (res) => {
    if (res.ok) return res.status === 204 ? null : res.json();
    if (res.status === 404) throw new NotFound("No such recipe");
    // PocketBase answers a create that the rules refuse with 400 and no field errors.
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403 || (res.status === 400 && !Object.keys(body.data ?? {}).length)) throw new Forbidden("Your account can't do that.");
    throw new Error(`PocketBase said ${res.status}: ${body.message ?? ""} ${JSON.stringify(body.data ?? {})}`);
  };
  const toRecord = ({ id, title, tags, metadata, content, created_at, updated_at }) => ({ id, title, tags: tags ?? [], metadata, content, created_at, updated_at });
  const one = (id) => `${RECIPES}/${encodeURIComponent(id)}`;

  return {
    /** Who a token belongs to and their Nibble role (null if not a member), with a fresh token. Null if not signed in. */
    async identify(token) {
      if (!token) return null;
      const res = await request(token, "/api/collections/users/auth-refresh", { method: "POST" });
      if ([401, 403, 404].includes(res.status)) return null;
      const { token: fresh, record } = await read(res);
      const members = await read(await request(fresh, "/api/collections/nibble_members/records?perPage=1"));
      return { token: fresh, email: record.email, role: record.verified ? members.items[0]?.role ?? null : null };
    },
    recipes(token) {
      return {
        async list() {
          const out = [];
          for (let page = 1; ; page++) {
            const r = await read(await request(token, `${RECIPES}?perPage=500&page=${page}&skipTotal=1`));
            out.push(...r.items.map(toRecord));
            if (r.items.length < 500) return out;
          }
        },
        get: async (id) => toRecord(await read(await request(token, one(id)))),
        create: async (rec) => {
          const now = new Date().toISOString();
          return toRecord(await read(await request(token, RECIPES, { method: "POST", body: { ...rec, created_at: now, updated_at: now } })));
        },
        update: async (id, rec) => toRecord(await read(await request(token, one(id), { method: "PATCH", body: { ...rec, updated_at: new Date().toISOString() } }))),
        delete: async (id) => { await read(await request(token, one(id), { method: "DELETE" })); return { deleted: id }; },
      };
    },
  };
}
