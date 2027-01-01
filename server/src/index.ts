// Foxrain bank-link server (Cloudflare Worker).
//
// Holds the Plaid keys and the encrypted Plaid access tokens, and relays
// transactions to the phone. It stores no transactions, balances or ledger
// data: the phone pulls changes with its own cursor and keeps the books.

export interface Env {
  DB: D1Database;
  PLAID_ENV?: 'sandbox' | 'production'; // defaults to sandbox
  PLAID_CLIENT_ID: string; // secret
  PLAID_SECRET: string; // secret
  APP_TOKEN: string; // secret: long random string, also pasted into the app
  TOKEN_KEY: string; // secret: base64 of 32 random bytes, encrypts access tokens
  // OAuth banks (Chase, Wells Fargo, ...) on iOS need a universal-link redirect.
  APPLE_APP_ID?: string; // var: "<Apple Team ID>.com.krowsingre.foxrain"
}

const OAUTH_PATH = '/plaid-oauth';

const PLAID_HOSTS = {
  sandbox: 'https://sandbox.plaid.com',
  production: 'https://production.plaid.com',
} as const;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === 'GET') return publicGet(req, env);
    if (req.method !== 'POST') return json({ error: 'not found' }, 404);
    if (!(await authorized(req, env))) return json({ error: 'unauthorized' }, 401);
    await ensureSchema(env);

    const path = new URL(req.url).pathname;
    try {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      switch (path) {
        case '/link-token':
          return json(await linkToken(env, new URL(req.url).origin, optStr(body.platform)));
        case '/exchange':
          return json(await exchange(env, str(body.public_token), optStr(body.institution_name)));
        case '/sync':
          return json(await sync(env, str(body.item_id), optStr(body.cursor)));
        case '/remove':
          return json(await removeItem(env, str(body.item_id)));
        default:
          return json({ error: 'not found' }, 404);
      }
    } catch (e) {
      // Never echo Plaid responses or tokens back; log only the message.
      const message = e instanceof Error ? e.message : 'error';
      console.error(path, message);
      return json({ error: message }, e instanceof BadRequest ? 400 : 502);
    }
  },
};

// ---- routes ---------------------------------------------------------------

// Unauthenticated GETs needed for Plaid OAuth on iOS: Apple fetches the
// app-site-association file to tie this domain to the app, and the bank
// sends the user back to OAUTH_PATH, which iOS opens in Foxrain.
function publicGet(req: Request, env: Env): Response {
  const path = new URL(req.url).pathname;
  if (path === '/.well-known/apple-app-site-association' && env.APPLE_APP_ID) {
    return json({ applinks: { details: [{ appIDs: [env.APPLE_APP_ID], components: [{ '/': OAUTH_PATH }] }] } });
  }
  if (path === OAUTH_PATH) {
    return new Response('Return to the Foxrain app to finish linking your bank.', {
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  return json({ error: 'not found' }, 404);
}

async function linkToken(env: Env, origin: string, platform: string | null) {
  // Only iOS uses the universal-link redirect; the Windows app uses Plaid's
  // web Link, which handles bank (OAuth) logins in a pop-up window.
  const useRedirect = !!env.APPLE_APP_ID && platform !== 'desktop';
  const r = await plaid<{ link_token: string }>(env, '/link/token/create', {
    ...(useRedirect ? { redirect_uri: `${origin}${OAUTH_PATH}` } : {}),
    client_name: 'Foxrain',
    user: { client_user_id: 'foxrain-owner' },
    products: ['transactions'],
    transactions: { days_requested: 730 },
    country_codes: ['US'],
    language: 'en',
  });
  return { link_token: r.link_token };
}

async function exchange(env: Env, publicToken: string, institution: string | null) {
  const r = await plaid<{ access_token: string; item_id: string }>(env, '/item/public_token/exchange', {
    public_token: publicToken,
  });
  const enc = await encrypt(env, r.access_token);
  await env.DB.prepare(
    `INSERT INTO items (item_id, institution_name, enc_access_token) VALUES (?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET enc_access_token = excluded.enc_access_token`,
  )
    .bind(r.item_id, institution, enc)
    .run();
  return { item_id: r.item_id };
}

type SyncResponse = {
  accounts: unknown[];
  added: unknown[];
  modified: unknown[];
  removed: unknown[];
  next_cursor: string;
  has_more: boolean;
  transactions_update_status?: string;
};

async function sync(env: Env, itemId: string, cursor: string | null) {
  const accessToken = await accessTokenFor(env, itemId);
  const r = await plaid<SyncResponse>(env, '/transactions/sync', {
    access_token: accessToken,
    ...(cursor ? { cursor } : {}),
    count: 500,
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
    transactions_update_status: r.transactions_update_status ?? null,
  };
}

async function removeItem(env: Env, itemId: string) {
  const accessToken = await accessTokenFor(env, itemId);
  await plaid(env, '/item/remove', { access_token: accessToken });
  await env.DB.prepare('DELETE FROM items WHERE item_id = ?').bind(itemId).run();
  return { ok: true };
}

// ---- helpers --------------------------------------------------------------

// Creates the one table on first use, so setup needs no separate database step.
// Kept in step with schema.sql.
let schemaReady = false;
async function ensureSchema(env: Env) {
  if (schemaReady) return;
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS items (item_id TEXT PRIMARY KEY, institution_name TEXT, enc_access_token TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
  );
  schemaReady = true;
}

class BadRequest extends Error {}

const str = (v: unknown): string => {
  if (typeof v !== 'string' || !v) throw new BadRequest('missing field');
  return v;
};
const optStr = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function authorized(req: Request, env: Env): Promise<boolean> {
  const header = req.headers.get('Authorization') ?? '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!given || !env.APP_TOKEN) return false;
  // Constant-time compare via hashing both sides.
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(env.APP_TOKEN)),
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function plaid<T = unknown>(env: Env, path: string, body: object): Promise<T> {
  const res = await fetch(`${PLAID_HOSTS[env.PLAID_ENV === 'production' ? 'production' : 'sandbox']}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: env.PLAID_CLIENT_ID, secret: env.PLAID_SECRET, ...body }),
  });
  const data = (await res.json()) as T & { error_code?: string; error_message?: string };
  if (!res.ok) throw new Error(`Plaid ${path}: ${data.error_code ?? res.status}`);
  return data;
}

async function accessTokenFor(env: Env, itemId: string): Promise<string> {
  const row = await env.DB.prepare('SELECT enc_access_token FROM items WHERE item_id = ?')
    .bind(itemId)
    .first<{ enc_access_token: string }>();
  if (!row) throw new BadRequest('unknown item');
  return decrypt(env, row.enc_access_token);
}

// AES-256-GCM; stored as base64(iv || ciphertext).
async function key(env: Env): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(env.TOKEN_KEY), (ch) => ch.charCodeAt(0));
  if (raw.length !== 32) throw new Error('TOKEN_KEY must be 32 bytes, base64-encoded');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encrypt(env: Env, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(env), new TextEncoder().encode(plain)),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return btoa(String.fromCharCode(...out));
}

async function decrypt(env: Env, stored: string): Promise<string> {
  const bytes = Uint8Array.from(atob(stored), (ch) => ch.charCodeAt(0));
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(0, 12) },
    await key(env),
    bytes.slice(12),
  );
  return new TextDecoder().decode(pt);
}
