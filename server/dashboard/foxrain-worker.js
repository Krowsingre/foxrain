// Foxrain bank-link server, ready to paste into the Cloudflare dashboard
// (Workers & Pages > foxrain-server > Edit code). Built from src/index.ts;
// rebuild with: npx wrangler deploy --dry-run --outdir dist, then copy dist/index.js.
// Contains no secrets: those are set as encrypted variables in the dashboard.

var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/index.ts
var OAUTH_PATH = "/plaid-oauth";
var PLAID_HOSTS = {
  sandbox: "https://sandbox.plaid.com",
  production: "https://production.plaid.com"
};
var index_default = {
  async fetch(req, env) {
    if (req.method === "GET") return publicGet(req, env);
    if (req.method !== "POST") return json({ error: "not found" }, 404);
    if (!await authorized(req, env)) return json({ error: "unauthorized" }, 401);
    await ensureSchema(env);
    const path = new URL(req.url).pathname;
    try {
      const body = await req.json().catch(() => ({}));
      switch (path) {
        case "/link-token":
          return json(await linkToken(env, new URL(req.url).origin, optStr(body.platform)));
        case "/exchange":
          return json(await exchange(env, str(body.public_token), optStr(body.institution_name)));
        case "/sync":
          return json(await sync(env, str(body.item_id), optStr(body.cursor)));
        case "/remove":
          return json(await removeItem(env, str(body.item_id)));
        default:
          return json({ error: "not found" }, 404);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : "error";
      console.error(path, message);
      return json({ error: message }, e instanceof BadRequest ? 400 : 502);
    }
  }
};
function publicGet(req, env) {
  const path = new URL(req.url).pathname;
  if (path === "/.well-known/apple-app-site-association" && env.APPLE_APP_ID) {
    return json({ applinks: { details: [{ appIDs: [env.APPLE_APP_ID], components: [{ "/": OAUTH_PATH }] }] } });
  }
  if (path === OAUTH_PATH) {
    return new Response("Return to the Foxrain app to finish linking your bank.", {
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }
  return json({ error: "not found" }, 404);
}
__name(publicGet, "publicGet");
async function linkToken(env, origin, platform) {
  const useRedirect = !!env.APPLE_APP_ID && platform !== "desktop";
  const r = await plaid(env, "/link/token/create", {
    ...useRedirect ? { redirect_uri: `${origin}${OAUTH_PATH}` } : {},
    client_name: "Foxrain",
    user: { client_user_id: "foxrain-owner" },
    products: ["transactions"],
    transactions: { days_requested: 730 },
    country_codes: ["US"],
    language: "en"
  });
  return { link_token: r.link_token };
}
__name(linkToken, "linkToken");
async function exchange(env, publicToken, institution) {
  const r = await plaid(env, "/item/public_token/exchange", {
    public_token: publicToken
  });
  const enc = await encrypt(env, r.access_token);
  await env.DB.prepare(
    `INSERT INTO items (item_id, institution_name, enc_access_token) VALUES (?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET enc_access_token = excluded.enc_access_token`
  ).bind(r.item_id, institution, enc).run();
  return { item_id: r.item_id };
}
__name(exchange, "exchange");
async function sync(env, itemId, cursor) {
  const accessToken = await accessTokenFor(env, itemId);
  const r = await plaid(env, "/transactions/sync", {
    access_token: accessToken,
    ...cursor ? { cursor } : {},
    count: 500
  });
  return {
    item_id: itemId,
    accounts: r.accounts,
    added: r.added,
    modified: r.modified,
    removed: r.removed,
    next_cursor: r.next_cursor,
    has_more: r.has_more,
    // F2: how much history Plaid has (NOT_READY, INITIAL_UPDATE_COMPLETE, HISTORICAL_UPDATE_COMPLETE).
    transactions_update_status: r.transactions_update_status ?? null
  };
}
__name(sync, "sync");
async function removeItem(env, itemId) {
  const accessToken = await accessTokenFor(env, itemId);
  await plaid(env, "/item/remove", { access_token: accessToken });
  await env.DB.prepare("DELETE FROM items WHERE item_id = ?").bind(itemId).run();
  return { ok: true };
}
__name(removeItem, "removeItem");
var schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS items (item_id TEXT PRIMARY KEY, institution_name TEXT, enc_access_token TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))"
  );
  schemaReady = true;
}
__name(ensureSchema, "ensureSchema");
var BadRequest = class extends Error {
  static {
    __name(this, "BadRequest");
  }
};
var str = /* @__PURE__ */ __name((v) => {
  if (typeof v !== "string" || !v) throw new BadRequest("missing field");
  return v;
}, "str");
var optStr = /* @__PURE__ */ __name((v) => typeof v === "string" && v ? v : null, "optStr");
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}
__name(json, "json");
async function authorized(req, env) {
  const header = req.headers.get("Authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!given || !env.APP_TOKEN) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(env.APP_TOKEN))
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
__name(authorized, "authorized");
async function plaid(env, path, body) {
  const res = await fetch(`${PLAID_HOSTS[env.PLAID_ENV === "production" ? "production" : "sandbox"]}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: env.PLAID_CLIENT_ID, secret: env.PLAID_SECRET, ...body })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Plaid ${path}: ${data.error_code ?? res.status}`);
  return data;
}
__name(plaid, "plaid");
async function accessTokenFor(env, itemId) {
  const row = await env.DB.prepare("SELECT enc_access_token FROM items WHERE item_id = ?").bind(itemId).first();
  if (!row) throw new BadRequest("unknown item");
  return decrypt(env, row.enc_access_token);
}
__name(accessTokenFor, "accessTokenFor");
async function key(env) {
  const raw = Uint8Array.from(atob(env.TOKEN_KEY), (ch) => ch.charCodeAt(0));
  if (raw.length !== 32) throw new Error("TOKEN_KEY must be 32 bytes, base64-encoded");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
__name(key, "key");
async function encrypt(env, plain) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(env), new TextEncoder().encode(plain))
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return btoa(String.fromCharCode(...out));
}
__name(encrypt, "encrypt");
async function decrypt(env, stored) {
  const bytes = Uint8Array.from(atob(stored), (ch) => ch.charCodeAt(0));
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(0, 12) },
    await key(env),
    bytes.slice(12)
  );
  return new TextDecoder().decode(pt);
}
__name(decrypt, "decrypt");
export {
  index_default as default
};
