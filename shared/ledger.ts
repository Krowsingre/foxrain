// Code shared by the iPhone app (app/) and the Windows app (desktop/).
// No package imports here: each app plugs in its own database and secret
// storage through the small interfaces below.

// ---- server API -----------------------------------------------------------

export type PlaidAccount = {
  account_id: string;
  name: string;
  mask: string | null;
  type: string;
  subtype: string | null;
  balances: { current: number | null };
};

export type PlaidTransaction = {
  transaction_id: string;
  account_id: string;
  date: string;
  amount: number;
  merchant_name: string | null;
  name: string;
  pending: boolean;
};

export type SyncResult = {
  item_id: string;
  next_cursor: string;
  has_more: boolean;
  accounts: PlaidAccount[];
  added: PlaidTransaction[];
  modified: PlaidTransaction[];
  removed: { transaction_id: string }[];
};

export type Platform = 'ios' | 'desktop';

export function createApi(serverUrl: string, getToken: () => Promise<string | null>, platform: Platform) {
  async function call<T>(path: string, body?: unknown): Promise<T> {
    const token = await getToken();
    if (!token) throw new Error('Server token not set.');
    const res = await fetch(`${serverUrl}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    if (!res.ok) throw new Error(`Server error ${res.status}: ${await res.text()}`);
    return (await res.json()) as T;
  }
  return {
    createLinkToken: () => call<{ link_token: string }>('/link-token', { platform }),
    exchange: (public_token: string, institution_name: string | null) =>
      call<{ item_id: string }>('/exchange', { public_token, institution_name }),
    sync: (item_id: string, cursor: string | null) => call<SyncResult>('/sync', { item_id, cursor }),
    removeItem: (item_id: string) => call<{ ok: true }>('/remove', { item_id }),
  };
}

export type Api = ReturnType<typeof createApi>;

// ---- database -------------------------------------------------------------

/** Minimal async SQLite surface both apps implement on an encrypted db. */
export interface LedgerDb {
  exec(sql: string): Promise<void>;
  run(sql: string, ...params: SqlValue[]): Promise<void>;
  get<T>(sql: string, ...params: SqlValue[]): Promise<T | null>;
  all<T>(sql: string, ...params: SqlValue[]): Promise<T[]>;
  /** Runs fn inside BEGIN/COMMIT on the same (keyed) connection. */
  transaction(fn: () => Promise<void>): Promise<void>;
}

export type SqlValue = string | number | null;

export const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS bank_items (
  item_id          TEXT PRIMARY KEY,
  institution_name TEXT,
  sync_cursor      TEXT,
  linked_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS accounts (
  account_id             TEXT PRIMARY KEY,
  item_id                TEXT NOT NULL REFERENCES bank_items(item_id) ON DELETE CASCADE,
  name                   TEXT NOT NULL,
  type                   TEXT,
  subtype                TEXT,
  mask                   TEXT,
  current_balance_cents  INTEGER
);

CREATE TABLE IF NOT EXISTS categories (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  name      TEXT NOT NULL UNIQUE,
  kind      TEXT NOT NULL CHECK (kind IN ('income', 'expense', 'transfer')),
  tax_line  TEXT
);

CREATE TABLE IF NOT EXISTS transactions (
  transaction_id   TEXT PRIMARY KEY,
  account_id       TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  date             TEXT NOT NULL,
  amount_cents     INTEGER NOT NULL,   -- positive = money out (Plaid convention)
  merchant         TEXT,
  description      TEXT,
  pending          INTEGER NOT NULL DEFAULT 0,
  category_id      INTEGER REFERENCES categories(id),
  is_business      INTEGER NOT NULL DEFAULT 1,
  note             TEXT
);
CREATE INDEX IF NOT EXISTS idx_txn_date ON transactions(date);

CREATE TABLE IF NOT EXISTS transaction_splits (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id  TEXT NOT NULL REFERENCES transactions(transaction_id) ON DELETE CASCADE,
  category_id     INTEGER NOT NULL REFERENCES categories(id),
  amount_cents    INTEGER NOT NULL,
  note            TEXT
);

CREATE TABLE IF NOT EXISTS rules (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  match_field  TEXT NOT NULL CHECK (match_field IN ('merchant', 'description')),
  match_text   TEXT NOT NULL,
  category_id  INTEGER NOT NULL REFERENCES categories(id),
  priority     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS receipts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id  TEXT NOT NULL REFERENCES transactions(transaction_id) ON DELETE CASCADE,
  file_uri        TEXT NOT NULL,
  added_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

export const toCents = (amount: number) => Math.round(amount * 100);

export type TxnRow = {
  transaction_id: string;
  date: string;
  amount_cents: number;
  merchant: string | null;
  description: string | null;
  pending: number;
  account_name: string;
};

export function recentTransactions(db: LedgerDb, limit = 100): Promise<TxnRow[]> {
  return db.all<TxnRow>(
    `SELECT t.transaction_id, t.date, t.amount_cents, t.merchant, t.description, t.pending,
            a.name AS account_name
       FROM transactions t JOIN accounts a ON a.account_id = t.account_id
      ORDER BY t.date DESC LIMIT ?`,
    limit,
  );
}

/** Plaid amounts are positive for money out; show money in as positive. */
export function formatMoney(cents: number): string {
  const sign = cents < 0 ? '-' : '+';
  const dollars = (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sign}$${dollars}`;
}

// ---- bank linking and sync -------------------------------------------------

export async function saveLinkedItem(db: LedgerDb, item_id: string, institution: string | null) {
  await db.run('INSERT OR IGNORE INTO bank_items (item_id, institution_name) VALUES (?, ?)', item_id, institution);
}

// The app owns the sync cursor. All pages of an update are fetched first and
// then applied with the final cursor in one transaction, so a dropped
// connection or a mid-pagination change never loses or skips transactions.
const MUTATION = 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION';
const MAX_RESTARTS = 3;

async function fetchUpdate(api: Api, item_id: string, startCursor: string | null) {
  for (let attempt = 0; ; attempt++) {
    const pages: SyncResult[] = [];
    let cursor = startCursor;
    try {
      for (;;) {
        const r = await api.sync(item_id, cursor);
        pages.push(r);
        cursor = r.next_cursor;
        if (!r.has_more) return { pages, cursor };
      }
    } catch (e) {
      // Plaid requires restarting the whole loop from the original cursor.
      if (attempt < MAX_RESTARTS && e instanceof Error && e.message.includes(MUTATION)) continue;
      throw e;
    }
  }
}

let writeLock: Promise<unknown> = Promise.resolve();
/** Serializes ledger writes so two syncs never interleave transactions. */
export function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeLock.then(fn, fn);
  writeLock = run.catch(() => undefined);
  return run;
}

export function syncItem(db: LedgerDb, api: Api, item_id: string): Promise<number> {
  return serialized(async () => {
    const row = await db.get<{ sync_cursor: string | null }>(
      'SELECT sync_cursor FROM bank_items WHERE item_id = ?',
      item_id,
    );
    const { pages, cursor } = await fetchUpdate(api, item_id, row?.sync_cursor ?? null);
    let changes = 0;

    await db.transaction(async () => {
      for (const r of pages) {
        for (const a of r.accounts) {
          await db.run(
            `INSERT INTO accounts (account_id, item_id, name, type, subtype, mask, current_balance_cents)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(account_id) DO UPDATE SET name = excluded.name,
               current_balance_cents = excluded.current_balance_cents`,
            a.account_id, item_id, a.name, a.type, a.subtype, a.mask,
            a.balances.current == null ? null : toCents(a.balances.current),
          );
        }
        for (const t of [...r.added, ...r.modified]) {
          await db.run(
            `INSERT INTO transactions (transaction_id, account_id, date, amount_cents, merchant, description, pending)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(transaction_id) DO UPDATE SET date = excluded.date,
               amount_cents = excluded.amount_cents, merchant = excluded.merchant,
               description = excluded.description, pending = excluded.pending`,
            t.transaction_id, t.account_id, t.date, toCents(t.amount),
            t.merchant_name, t.name, t.pending ? 1 : 0,
          );
        }
        for (const t of r.removed) {
          await db.run('DELETE FROM transactions WHERE transaction_id = ?', t.transaction_id);
        }
        changes += r.added.length + r.modified.length + r.removed.length;
      }
      await db.run('UPDATE bank_items SET sync_cursor = ? WHERE item_id = ?', cursor, item_id);
    });
    return changes;
  });
}

export async function syncAll(db: LedgerDb, api: Api): Promise<number> {
  const items = await db.all<{ item_id: string }>('SELECT item_id FROM bank_items');
  let total = 0;
  for (const { item_id } of items) total += await syncItem(db, api, item_id);
  return total;
}
