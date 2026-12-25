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
  /** Same value across relinks of one account, for banks that send it. */
  persistent_account_id?: string | null;
};

export type PlaidTransaction = {
  transaction_id: string;
  account_id: string;
  date: string;
  amount: number;
  merchant_name: string | null;
  name: string;
  pending: boolean;
  /** Plaid's own category guess, e.g. { primary: 'TRAVEL', detailed: 'TRAVEL_FLIGHTS' }. */
  personal_finance_category?: { primary: string | null; detailed: string | null } | null;
  /** On a posted transaction: the id it had while pending. */
  pending_transaction_id?: string | null;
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
  institution_id   TEXT,
  sync_cursor      TEXT,
  linked_at        TEXT NOT NULL DEFAULT (datetime('now')),
  last_sync_at     TEXT,
  last_error       TEXT
);

CREATE TABLE IF NOT EXISTS accounts (
  account_id             TEXT PRIMARY KEY,
  item_id                TEXT NOT NULL REFERENCES bank_items(item_id) ON DELETE CASCADE,
  name                   TEXT NOT NULL,
  type                   TEXT,
  subtype                TEXT,
  mask                   TEXT,
  persistent_account_id  TEXT,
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
  note             TEXT,
  plaid_primary    TEXT,
  plaid_detailed   TEXT,
  duplicate_of     TEXT,               -- set when this row repeats another one
  not_duplicate    INTEGER NOT NULL DEFAULT 0,
  duplicate_confirmed INTEGER NOT NULL DEFAULT 0,
  category_source  TEXT                -- 'you', 'rule' or 'plaid'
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
  account_id: string;
  account_name: string;
  account_mask: string | null;
  item_id: string;
  institution_name: string | null;
  category_id: number | null;
  category_source: string | null;
  is_business: number;
  note: string | null;
  duplicate_of: string | null;
  duplicate_confirmed: number;
};

export type TxnSort = 'date' | 'description' | 'category' | 'account' | 'amount';

/** Not a copy you confirmed. Possible duplicates still count until you decide, flagged. */
const COUNTED = '(t.duplicate_of IS NULL OR t.duplicate_confirmed = 0)';
/** Counted in profit and loss: posted, business, not a confirmed copy, in an income or expense category. */
const ELIGIBLE = `t.is_business = 1 AND t.pending = 0 AND ${COUNTED} AND c.kind IN ('income', 'expense')`;
/** Waiting for you in Review. */
const NEEDS_CATEGORY = 't.is_business = 1 AND t.category_id IS NULL AND t.duplicate_of IS NULL';
const POSSIBLE_DUPLICATE = 't.duplicate_of IS NOT NULL AND t.duplicate_confirmed = 0';

export type TxnFilter = {
  search?: string;
  uncategorizedOnly?: boolean;
  /** A category id, or 'none' for uncategorized. */
  category?: number | 'none' | null;
  use?: 'business' | 'personal' | null;
  accountId?: string | null;
  itemId?: string | null;
  /** Only rows counted in profit and loss. */
  reportOnly?: boolean;
  /** Review lists instead of the ledger. */
  review?: 'all' | 'uncategorized' | 'duplicates' | null;
  /** Ledger only: include copies you confirmed (possible duplicates are always shown). */
  showDuplicates?: boolean;
  sort?: TxnSort;
  descending?: boolean;
  from?: string; // YYYY-MM-DD, inclusive
  to?: string; // YYYY-MM-DD, inclusive
  limit?: number;
};

function filterSql(f: TxnFilter) {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (f.search?.trim()) {
    where.push("(COALESCE(t.merchant, '') || ' ' || COALESCE(t.description, '')) LIKE ?");
    params.push(`%${f.search.trim()}%`);
  }
  if (f.uncategorizedOnly || f.category === 'none') where.push('t.category_id IS NULL');
  else if (typeof f.category === 'number') {
    where.push('t.category_id = ?');
    params.push(f.category);
  }
  if (f.use === 'business') where.push('t.is_business = 1');
  if (f.use === 'personal') where.push('t.is_business = 0');
  if (f.accountId) {
    where.push('t.account_id = ?');
    params.push(f.accountId);
  }
  if (f.itemId) {
    where.push('a.item_id = ?');
    params.push(f.itemId);
  }
  if (f.reportOnly) where.push(ELIGIBLE);
  if (f.review === 'uncategorized') where.push(NEEDS_CATEGORY);
  else if (f.review === 'duplicates') where.push(POSSIBLE_DUPLICATE);
  else if (f.review === 'all') where.push(`((${NEEDS_CATEGORY}) OR (${POSSIBLE_DUPLICATE}))`);
  else if (!f.showDuplicates) where.push(COUNTED);
  if (f.from) {
    where.push('t.date >= ?');
    params.push(f.from);
  }
  if (f.to) {
    where.push('t.date <= ?');
    params.push(f.to);
  }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

const TXN_FROM = `FROM transactions t
       JOIN accounts a ON a.account_id = t.account_id
       JOIN bank_items b ON b.item_id = a.item_id
       LEFT JOIN categories c ON c.id = t.category_id`;

export function transactions(db: LedgerDb, f: TxnFilter = {}): Promise<TxnRow[]> {
  const { sql, params } = filterSql(f);
  const dir = (f.descending ?? (f.sort === undefined || f.sort === 'date' || f.sort === 'amount')) ? 'DESC' : 'ASC';
  const order = {
    date: `t.date ${dir}`,
    description: `lower(COALESCE(t.merchant, t.description, '')) ${dir}, t.date DESC`,
    // Uncategorized always last.
    category: `c.name IS NULL, lower(c.name) ${dir}, t.date DESC`,
    account: `lower(a.name) ${dir}, a.mask ${dir}, t.date DESC`,
    amount: `t.amount_cents ${dir === 'DESC' ? 'ASC' : 'DESC'}, t.date DESC`, // amount shown is money in, so flip
  }[f.sort ?? 'date'];
  return db.all<TxnRow>(
    `SELECT t.transaction_id, t.date, t.amount_cents, t.merchant, t.description, t.pending,
            t.account_id, a.name AS account_name, a.mask AS account_mask, a.item_id, b.institution_name,
            t.category_id, t.category_source, t.is_business, t.note, t.duplicate_of, t.duplicate_confirmed
       ${TXN_FROM}
      ${sql}
      ORDER BY ${order}, t.transaction_id LIMIT ?`,
    ...params,
    f.limit ?? 5000,
  );
}

/** How many rows a filter matches, without the display limit. */
export async function transactionCount(db: LedgerDb, f: TxnFilter = {}): Promise<number> {
  const { sql, params } = filterSql(f);
  const r = await db.get<{ n: number }>(`SELECT COUNT(*) AS n ${TXN_FROM} ${sql}`, ...params);
  return r?.n ?? 0;
}

/** Items waiting in Review for a period. */
export async function reviewCounts(db: LedgerDb, from: string, to: string) {
  const r = await db.get<{ uncategorized: number | null; duplicates: number | null }>(
    `SELECT SUM(CASE WHEN ${NEEDS_CATEGORY} THEN 1 ELSE 0 END) AS uncategorized,
            SUM(CASE WHEN ${POSSIBLE_DUPLICATE} THEN 1 ELSE 0 END) AS duplicates
       FROM transactions t WHERE t.date >= ? AND t.date <= ?`,
    from,
    to,
  );
  const uncategorized = r?.uncategorized ?? 0;
  const duplicates = r?.duplicates ?? 0;
  return { uncategorized, duplicates, total: uncategorized + duplicates };
}

/** The row a duplicate repeats, for showing both side by side. */
export async function transactionById(db: LedgerDb, id: string): Promise<TxnRow | null> {
  return db.get<TxnRow>(
      `SELECT t.transaction_id, t.date, t.amount_cents, t.merchant, t.description, t.pending,
              t.account_id, a.name AS account_name, a.mask AS account_mask, a.item_id, b.institution_name,
              t.category_id, t.category_source, t.is_business, t.note, t.duplicate_of, t.duplicate_confirmed
         ${TXN_FROM} WHERE t.transaction_id = ?`,
      id,
    );
}

/** Dates in the ledger, newest first, for the period picker. */
export async function ledgerMonths(db: LedgerDb): Promise<string[]> {
  const rows = await db.all<{ m: string }>("SELECT DISTINCT substr(date, 1, 7) AS m FROM transactions ORDER BY m DESC");
  return rows.map((r) => r.m);
}

/** iPhone list. Shows duplicates until the iPhone app has a "Not a duplicate" control. */
export function recentTransactions(db: LedgerDb, limit = 100): Promise<TxnRow[]> {
  return transactions(db, { limit, showDuplicates: true });
}

/** Plaid amounts are positive for money out; show money in as positive. */
export function formatMoney(cents: number): string {
  const sign = cents < 0 ? '-' : '+';
  const dollars = (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sign}$${dollars}`;
}

// ---- bank linking and sync -------------------------------------------------

export async function saveLinkedItem(db: LedgerDb, item_id: string, institution: string | null, institution_id: string | null = null) {
  await db.run(
    'INSERT OR IGNORE INTO bank_items (item_id, institution_name, institution_id) VALUES (?, ?, ?)',
    item_id, institution, institution_id,
  );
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

/** fromStart re-downloads the bank's whole history (used to fill in Plaid categories for older rows). */
export function syncItem(db: LedgerDb, api: Api, item_id: string, fromStart = false): Promise<number> {
  return serialized(async () => {
    const row = await db.get<{ sync_cursor: string | null }>(
      'SELECT sync_cursor FROM bank_items WHERE item_id = ?',
      item_id,
    );
    const { pages, cursor } = await fetchUpdate(api, item_id, fromStart ? null : row?.sync_cursor ?? null);
    let changes = 0;

    await db.transaction(async () => {
      const upserts = pages.flatMap((r) => [...r.added, ...r.modified]);
      const removed = pages.flatMap((r) => r.removed);
      for (const r of pages) {
        for (const a of r.accounts) {
          await db.run(
            `INSERT INTO accounts (account_id, item_id, name, type, subtype, mask, persistent_account_id, current_balance_cents)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(account_id) DO UPDATE SET name = excluded.name,
               persistent_account_id = COALESCE(excluded.persistent_account_id, accounts.persistent_account_id),
               current_balance_cents = excluded.current_balance_cents`,
            a.account_id, item_id, a.name, a.type, a.subtype, a.mask, a.persistent_account_id ?? null,
            a.balances.current == null ? null : toCents(a.balances.current),
          );
        }
      }
      for (const t of upserts) {
        await db.run(
          `INSERT INTO transactions (transaction_id, account_id, date, amount_cents, merchant, description, pending,
                                     plaid_primary, plaid_detailed)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(transaction_id) DO UPDATE SET date = excluded.date,
             amount_cents = excluded.amount_cents, merchant = excluded.merchant,
             description = excluded.description, pending = excluded.pending,
             plaid_primary = excluded.plaid_primary, plaid_detailed = excluded.plaid_detailed`,
          t.transaction_id, t.account_id, t.date, toCents(t.amount),
          t.merchant_name, t.name, t.pending ? 1 : 0,
          t.personal_finance_category?.primary ?? null, t.personal_finance_category?.detailed ?? null,
        );
      }
      // A pending charge that posts comes back with a new id: carry over what
      // you set on the pending one before Plaid's removal deletes it.
      for (const t of upserts) {
        if (t.pending_transaction_id) await carryOver(db, t.pending_transaction_id, t.transaction_id);
      }
      for (const t of removed) {
        await db.run('DELETE FROM transactions WHERE transaction_id = ?', t.transaction_id);
      }
      changes = upserts.length + removed.length;
      await db.run(
        "UPDATE bank_items SET sync_cursor = ?, last_sync_at = datetime('now'), last_error = NULL WHERE item_id = ?",
        cursor,
        item_id,
      );
      await markDuplicates(db);
      await applyRules(db);
      await applyPlaidCategories(db);
    });
    return changes;
  });
}

/** Moves your category, business/personal choice, note, splits and receipts from one row to another. */
async function carryOver(db: LedgerDb, fromId: string, toId: string) {
  const old = await db.get<{ category_id: number | null; category_source: string | null; is_business: number; note: string | null; not_duplicate: number }>(
    'SELECT category_id, category_source, is_business, note, not_duplicate FROM transactions WHERE transaction_id = ?',
    fromId,
  );
  if (!old || fromId === toId) return;
  await db.run(
    `UPDATE transactions SET
       is_business = ?,
       note = COALESCE(note, ?),
       not_duplicate = MAX(not_duplicate, ?),
       category_id = CASE WHEN ? IS NOT NULL AND (category_id IS NULL OR ? = 'you') THEN ? ELSE category_id END,
       category_source = CASE WHEN ? IS NOT NULL AND (category_id IS NULL OR ? = 'you') THEN ? ELSE category_source END
     WHERE transaction_id = ?`,
    old.is_business, old.note, old.not_duplicate,
    old.category_id, old.category_source, old.category_id,
    old.category_id, old.category_source, old.category_source,
    toId,
  );
  await db.run('UPDATE transaction_splits SET transaction_id = ? WHERE transaction_id = ?', toId, fromId);
  await db.run('UPDATE receipts SET transaction_id = ? WHERE transaction_id = ?', toId, fromId);
}

export type SyncSummary = {
  changes: number;
  failed: { item_id: string; institution_name: string | null; message: string }[];
};

/** Syncs one bank and records the outcome on it (shown on Banks). */
export async function syncBank(db: LedgerDb, api: Api, item_id: string): Promise<number> {
  try {
    return await syncItem(db, api, item_id);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await db.run('UPDATE bank_items SET last_error = ? WHERE item_id = ?', message.slice(0, 300), item_id);
    throw e;
  }
}

/** Syncs every bank. One bank failing doesn't stop the others; each keeps its own cursor. */
export async function syncAll(db: LedgerDb, api: Api): Promise<SyncSummary> {
  const items = await db.all<{ item_id: string; institution_name: string | null }>('SELECT item_id, institution_name FROM bank_items');
  const summary: SyncSummary = { changes: 0, failed: [] };
  for (const { item_id, institution_name } of items) {
    try {
      summary.changes += await syncBank(db, api, item_id);
    } catch (e) {
      summary.failed.push({ item_id, institution_name, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return summary;
}

// ---- categories ----------------------------------------------------------------

export type CategoryKind = 'income' | 'expense' | 'transfer';
export type Category = { id: number; name: string; kind: CategoryKind; tax_line: string | null };

/** Starter chart of accounts, mapped to IRS Schedule C lines where one fits. */
export const DEFAULT_CATEGORIES: Omit<Category, 'id'>[] = [
  { name: 'Sales / revenue', kind: 'income', tax_line: 'Line 1' },
  { name: 'Other income', kind: 'income', tax_line: 'Line 6' },
  { name: 'Advertising', kind: 'expense', tax_line: 'Line 8' },
  { name: 'Car & truck', kind: 'expense', tax_line: 'Line 9' },
  { name: 'Contract labor', kind: 'expense', tax_line: 'Line 11' },
  { name: 'Insurance', kind: 'expense', tax_line: 'Line 15' },
  { name: 'Interest & bank fees', kind: 'expense', tax_line: 'Line 16b' },
  { name: 'Legal & professional', kind: 'expense', tax_line: 'Line 17' },
  { name: 'Office expense', kind: 'expense', tax_line: 'Line 18' },
  { name: 'Rent or lease', kind: 'expense', tax_line: 'Line 20b' },
  { name: 'Repairs & maintenance', kind: 'expense', tax_line: 'Line 21' },
  { name: 'Supplies', kind: 'expense', tax_line: 'Line 22' },
  { name: 'Taxes & licenses', kind: 'expense', tax_line: 'Line 23' },
  { name: 'Travel', kind: 'expense', tax_line: 'Line 24a' },
  { name: 'Meals', kind: 'expense', tax_line: 'Line 24b' },
  { name: 'Utilities', kind: 'expense', tax_line: 'Line 25' },
  { name: 'Wages', kind: 'expense', tax_line: 'Line 26' },
  { name: 'Software & subscriptions', kind: 'expense', tax_line: 'Line 27a' },
  { name: 'Other expense', kind: 'expense', tax_line: 'Line 27a' },
  { name: 'Transfer between accounts', kind: 'transfer', tax_line: null },
  { name: 'Credit card payment', kind: 'transfer', tax_line: null },
];

/** Run after SCHEMA on every open: adds columns that older databases lack, then seeds categories. */
/** Bumped whenever prepareLedger changes stored data. Apps snapshot the file before a bump. */
export const LEDGER_VERSION = 2;

export async function ledgerVersion(db: LedgerDb): Promise<number> {
  return (await db.get<{ user_version: number }>('PRAGMA user_version'))?.user_version ?? 0;
}

/**
 * Brings an older ledger up to date. Runs in one transaction: if any step
 * fails, nothing is changed and the error is thrown to the app.
 */
export async function prepareLedger(db: LedgerDb) {
  await db.transaction(() => migrate(db));
}

async function migrate(db: LedgerDb) {
  const add = async (table: string, column: string, type: string) => {
    const cols = await db.all<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!cols.some((c) => c.name === column)) await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  await add('transactions', 'plaid_primary', 'TEXT');
  await add('transactions', 'plaid_detailed', 'TEXT');
  await add('transactions', 'duplicate_of', 'TEXT');
  await add('transactions', 'not_duplicate', 'INTEGER NOT NULL DEFAULT 0');
  await add('transactions', 'duplicate_confirmed', 'INTEGER NOT NULL DEFAULT 0');
  await add('transactions', 'category_source', 'TEXT');
  await add('bank_items', 'last_sync_at', 'TEXT');
  await add('bank_items', 'last_error', 'TEXT');
  await add('bank_items', 'institution_id', 'TEXT');
  await add('accounts', 'persistent_account_id', 'TEXT');
  await markDuplicates(db);
  await seedCategories(db);
  await db.exec(`PRAGMA user_version = ${LEDGER_VERSION}`);
}

export async function seedCategories(db: LedgerDb) {
  const row = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM categories');
  if (row && row.n > 0) return;
  for (const c of DEFAULT_CATEGORIES) {
    await db.run('INSERT INTO categories (name, kind, tax_line) VALUES (?, ?, ?)', c.name, c.kind, c.tax_line);
  }
}

export function categories(db: LedgerDb): Promise<Category[]> {
  return db.all<Category>(
    "SELECT id, name, kind, tax_line FROM categories ORDER BY CASE kind WHEN 'income' THEN 0 WHEN 'expense' THEN 1 ELSE 2 END, name",
  );
}

export async function addCategory(db: LedgerDb, name: string, kind: CategoryKind) {
  const clean = name.trim();
  if (!clean) throw new Error('Category name is empty.');
  await db.run('INSERT INTO categories (name, kind) VALUES (?, ?)', clean, kind);
}

export async function setCategory(db: LedgerDb, transaction_id: string, category_id: number | null) {
  await db.run(
    'UPDATE transactions SET category_id = ?, category_source = ? WHERE transaction_id = ?',
    category_id,
    category_id == null ? null : 'you',
    transaction_id,
  );
}

/** Business transactions count in reports; personal ones are kept but left out. */
export async function setBusiness(db: LedgerDb, transaction_id: string, isBusiness: boolean) {
  await db.run('UPDATE transactions SET is_business = ? WHERE transaction_id = ?', isBusiness ? 1 : 0, transaction_id);
}

// ---- auto-categorize rules ----------------------------------------------------

// A rule matches when its text appears (case ignored) in the transaction's
// merchant or description. match_field is stored for later use; today both
// fields are always searched. Higher priority wins, then the newest rule.
export async function setNote(db: LedgerDb, transaction_id: string, note: string) {
  await db.run('UPDATE transactions SET note = ? WHERE transaction_id = ?', note.trim() || null, transaction_id);
}

export type Rule = { id: number; match_text: string; category_id: number; category_name: string; priority: number };

export function rules(db: LedgerDb): Promise<Rule[]> {
  return db.all<Rule>(
    `SELECT r.id, r.match_text, r.category_id, c.name AS category_name, r.priority
       FROM rules r JOIN categories c ON c.id = r.category_id
      ORDER BY r.priority DESC, r.id DESC`,
  );
}

/** Adds a rule and applies it to every uncategorized transaction. Returns how many it categorized. */
export async function addRule(db: LedgerDb, match_text: string, category_id: number): Promise<number> {
  const text = match_text.trim();
  if (!text) throw new Error('Rule text is empty.');
  await db.run("INSERT INTO rules (match_field, match_text, category_id) VALUES ('merchant', ?, ?)", text, category_id);
  return applyRules(db);
}

export async function deleteRule(db: LedgerDb, id: number) {
  await db.run('DELETE FROM rules WHERE id = ?', id);
}

/** Categorizes uncategorized transactions from the rules. Never overrides a choice already made. */
export async function applyRules(db: LedgerDb): Promise<number> {
  const match = `SELECT r.category_id FROM rules r
         WHERE instr(lower(COALESCE(transactions.merchant, '') || ' ' || COALESCE(transactions.description, '')),
                     lower(r.match_text)) > 0
         ORDER BY r.priority DESC, r.id DESC LIMIT 1`;
  const before = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions WHERE category_id IS NULL');
  await db.run(
    `UPDATE transactions SET category_id = (${match}), category_source = 'rule'
      WHERE category_id IS NULL AND EXISTS (${match})`,
  );
  const after = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions WHERE category_id IS NULL');
  return (before?.n ?? 0) - (after?.n ?? 0);
}

/** How many uncategorized rows a new rule would fill, before you add it. */
export async function rulePreview(db: LedgerDb, match_text: string): Promise<number> {
  const text = match_text.trim();
  if (!text) return 0;
  const r = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM transactions
      WHERE category_id IS NULL
        AND instr(lower(COALESCE(merchant, '') || ' ' || COALESCE(description, '')), lower(?)) > 0`,
    text,
  );
  return r?.n ?? 0;
}

// ---- duplicates ----------------------------------------------------------------

/**
 * Which account a row belongs to, for duplicate matching. Two links of one
 * account match only with evidence they are the same account:
 *  - the bank's persistent account id, when it sends one;
 *  - else the same institution (Plaid id), account name and last 4 digits;
 *  - links saved before Foxrain stored the institution id fall back to name and
 *    last 4 digits, as before, so they stay flagged rather than silently counted twice.
 * Accounts at two different institutions never match.
 */
const ACCOUNT_IDENTITY = `CASE
    WHEN a.persistent_account_id IS NOT NULL THEN 'p:' || a.persistent_account_id
    WHEN b.institution_id IS NOT NULL THEN 'i:' || b.institution_id || '|' || a.name || '|' || COALESCE(a.mask, '')
    ELSE 'n:' || a.name || '|' || COALESCE(a.mask, '')
  END`;

/**
 * Marks rows that repeat another row on the same account (see ACCOUNT_IDENTITY):
 * same date, amount, merchant, description and pending state. One copy is kept
 * (the one already kept, else the one imported first); the others point at it
 * and wait in Review. They still count in totals, flagged, until you confirm
 * them. Rows you marked "Keep both" are left alone.
 */
export async function markDuplicates(db: LedgerDb): Promise<number> {
  // Rows already kept stay kept, so a category or business/personal choice made
  // on them is never handed to another copy.
  await db.run(
    `WITH ranked AS (
       SELECT t.transaction_id,
              FIRST_VALUE(t.transaction_id) OVER w AS keep,
              ROW_NUMBER() OVER w AS n
         FROM transactions t
         JOIN accounts a ON a.account_id = t.account_id
         JOIN bank_items b ON b.item_id = a.item_id
        WHERE t.not_duplicate = 0
       WINDOW w AS (
         PARTITION BY ${ACCOUNT_IDENTITY}, t.date, t.amount_cents,
                      COALESCE(t.merchant, ''), COALESCE(t.description, ''), t.pending
         ORDER BY t.duplicate_of IS NOT NULL, t.rowid)
     )
     UPDATE transactions
        SET duplicate_of = (SELECT CASE WHEN n > 1 THEN keep END FROM ranked WHERE ranked.transaction_id = transactions.transaction_id)
      WHERE not_duplicate = 0`,
  );
  await db.run('UPDATE transactions SET duplicate_confirmed = 0 WHERE duplicate_of IS NULL AND duplicate_confirmed = 1');
  const r = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions WHERE duplicate_of IS NOT NULL');
  return r?.n ?? 0;
}

/**
 * Your call on a possible duplicate. keep: both are real (it's never flagged
 * again). confirm: it's a copy (it leaves Review and stays out of reports).
 * reopen: back to Review as a possible duplicate.
 */
export async function decideDuplicate(db: LedgerDb, transaction_id: string, decision: 'keep' | 'confirm' | 'reopen') {
  if (decision === 'keep') {
    await db.run('UPDATE transactions SET duplicate_confirmed = 0 WHERE transaction_id = ?', transaction_id);
    return setNotDuplicate(db, transaction_id, true);
  }
  if (decision === 'confirm') {
    await db.run('UPDATE transactions SET duplicate_confirmed = 1 WHERE transaction_id = ? AND duplicate_of IS NOT NULL', transaction_id);
    return;
  }
  await db.run('UPDATE transactions SET not_duplicate = 0, duplicate_confirmed = 0 WHERE transaction_id = ?', transaction_id);
  await markDuplicates(db);
}

/** Copies you confirmed, for Preferences (to restore one). */
export function confirmedDuplicates(db: LedgerDb): Promise<TxnRow[]> {
  return db.all<TxnRow>(
    `SELECT t.transaction_id, t.date, t.amount_cents, t.merchant, t.description, t.pending,
            t.account_id, a.name AS account_name, a.mask AS account_mask, a.item_id, b.institution_name,
            t.category_id, t.category_source, t.is_business, t.note, t.duplicate_of, t.duplicate_confirmed
       ${TXN_FROM} WHERE t.duplicate_confirmed = 1 ORDER BY t.date DESC`,
  );
}

export function duplicateCount(db: LedgerDb): Promise<number> {
  return db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions WHERE duplicate_of IS NOT NULL').then((r) => r?.n ?? 0);
}

/** "Not a duplicate" puts the row back; false lets duplicate detection decide again. */
export async function setNotDuplicate(db: LedgerDb, transaction_id: string, notDuplicate: boolean) {
  await db.run(
    'UPDATE transactions SET not_duplicate = ?, duplicate_of = NULL WHERE transaction_id = ?',
    notDuplicate ? 1 : 0,
    transaction_id,
  );
  if (!notDuplicate) await markDuplicates(db);
}

// ---- auto sort -----------------------------------------------------------------

/**
 * Plaid category -> starter category name, first match wins. Patterns are matched
 * against Plaid's detailed code (e.g. TRAVEL_FLIGHTS), so they work with both of
 * Plaid's category lists. Anything not matched (wages, medical, personal care, loan
 * payments, entertainment, groceries...) is left for you to sort.
 */
export const PLAID_CATEGORY_MAP: [RegExp, string][] = [
  [/CREDIT_CARD_PAYMENT/, 'Credit card payment'],
  [/^TRANSFER_(IN|OUT)_.*(ACCOUNT_TRANSFER|SAVINGS)/, 'Transfer between accounts'],
  [/^INCOME_.*(INTEREST|DIVIDEND)/, 'Other income'],
  [/^BANK_FEES/, 'Interest & bank fees'],
  [/^FOOD_AND_DRINK_.*GROCER/, ''],
  [/^FOOD_AND_DRINK/, 'Meals'],
  [/^TRAVEL/, 'Travel'],
  [/^TRANSPORTATION_.*(TAXI|RIDE|TRANSIT)/, 'Travel'],
  [/^TRANSPORTATION_.*(GAS|FUEL|PARKING|TOLL)/, 'Car & truck'],
  [/^GENERAL_SERVICES_AUTOMOTIVE/, 'Car & truck'],
  [/INSURANCE/, 'Insurance'],
  [/^GENERAL_SERVICES_.*(ACCOUNTING|LEGAL|CONSULTING)/, 'Legal & professional'],
  [/(POSTAGE|SHIPPING|OFFICE_SUPPLIES)/, 'Office expense'],
  [/^GOVERNMENT_AND_NON_PROFIT_.*(TAX|GOVERNMENT)/, 'Taxes & licenses'],
  [/^RENT_AND_UTILITIES_RENT/, 'Rent or lease'],
  [/^RENT_AND_UTILITIES/, 'Utilities'],
  [/^HOME_IMPROVEMENT_.*REPAIR/, 'Repairs & maintenance'],
  [/^HOME_IMPROVEMENT_.*HARDWARE/, 'Supplies'],
  [/^GENERAL_MERCHANDISE_.*(ELECTRONICS|COMPUTER)/, 'Supplies'],
];

/** Category name for a Plaid code, or null to leave it for you. */
export function plaidCategoryName(code: string | null): string | null {
  if (!code) return null;
  for (const [pattern, name] of PLAID_CATEGORY_MAP) if (pattern.test(code)) return name || null;
  return null;
}

/** Fills uncategorized transactions from Plaid's guess. Never overrides a choice already made. */
export async function applyPlaidCategories(db: LedgerDb): Promise<number> {
  const cats = await db.all<{ id: number; name: string; kind: CategoryKind }>('SELECT id, name, kind FROM categories');
  const byName = new Map(cats.map((c) => [c.name, c]));
  const rows = await db.all<{ transaction_id: string; amount_cents: number; plaid_primary: string | null; plaid_detailed: string | null }>(
    `SELECT transaction_id, amount_cents, plaid_primary, plaid_detailed FROM transactions
      WHERE category_id IS NULL AND (plaid_detailed IS NOT NULL OR plaid_primary IS NOT NULL)`,
  );
  let n = 0;
  for (const r of rows) {
    const c = byName.get(plaidCategoryName(r.plaid_detailed ?? r.plaid_primary) ?? '');
    if (!c || (c.kind === 'income' && r.amount_cents >= 0)) continue;
    await db.run("UPDATE transactions SET category_id = ?, category_source = 'plaid' WHERE transaction_id = ? AND category_id IS NULL", c.id, r.transaction_id);
    n++;
  }
  return n;
}

/**
 * The Auto sort button: your rules first, then Plaid's guess. A bank synced before
 * Foxrain kept Plaid's categories is re-downloaded once to get them.
 */
export async function autoSort(db: LedgerDb, api: Api): Promise<number> {
  const before = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions WHERE category_id IS NULL');
  const stale = await db.all<{ item_id: string }>(
    `SELECT a.item_id FROM transactions t JOIN accounts a ON a.account_id = t.account_id
      GROUP BY a.item_id HAVING COUNT(t.plaid_detailed) = 0`,
  );
  for (const { item_id } of stale) await syncItem(db, api, item_id, true);
  await serialized(async () => {
    await applyRules(db);
    await applyPlaidCategories(db);
  });
  const after = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions WHERE category_id IS NULL');
  return (before?.n ?? 0) - (after?.n ?? 0);
}

// ---- reports -------------------------------------------------------------------

export type PnlLine = { category_id: number | null; name: string; total_cents: number; count: number };
export type Pnl = {
  income: PnlLine[];
  expenses: PnlLine[];
  income_cents: number;
  expense_cents: number;
  net_cents: number;
  /** Business transactions not yet categorized (not in the totals above). */
  uncategorized: { count: number; money_in_cents: number; money_out_cents: number };
  /** Other rows in the period left out of the totals, and why. duplicates = copies you confirmed. */
  excluded: { personal: number; pending: number; duplicates: number; transfers: number };
  /** Counted in the totals above but flagged as possible copies, with their net amount out. */
  possible_duplicates: { count: number; money_out_cents: number };
};

/** Profit and loss for business transactions dated from..to (inclusive). Pending ones are left out. */
export async function profitAndLoss(db: LedgerDb, from: string, to: string): Promise<Pnl> {
  const lines = await db.all<{ category_id: number; name: string; kind: CategoryKind; out_cents: number; count: number }>(
    `SELECT c.id AS category_id, c.name, c.kind, SUM(t.amount_cents) AS out_cents, COUNT(*) AS count
       FROM transactions t JOIN categories c ON c.id = t.category_id
      WHERE ${ELIGIBLE} AND t.date >= ? AND t.date <= ?
      GROUP BY c.id ORDER BY c.name`,
    from,
    to,
  );
  // Plaid amounts are positive for money out: income is the negated sum.
  const income = lines.filter((l) => l.kind === 'income').map((l) => ({ category_id: l.category_id, name: l.name, total_cents: -l.out_cents, count: l.count }));
  const expenses = lines.filter((l) => l.kind === 'expense').map((l) => ({ category_id: l.category_id, name: l.name, total_cents: l.out_cents, count: l.count }));
  const u = await db.get<{ count: number; money_in: number | null; money_out: number | null }>(
    `SELECT COUNT(*) AS count,
            SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END) AS money_in,
            SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END) AS money_out
       FROM transactions
      WHERE is_business = 1 AND pending = 0 AND (duplicate_of IS NULL OR duplicate_confirmed = 0) AND category_id IS NULL AND date >= ? AND date <= ?`,
    from,
    to,
  );
  const x = await db.get<{ personal: number | null; pending: number | null; duplicates: number | null; transfers: number | null; possible: number | null; possible_out: number | null }>(
    `SELECT SUM(CASE WHEN ${COUNTED} AND t.is_business = 0 THEN 1 ELSE 0 END) AS personal,
            SUM(CASE WHEN ${COUNTED} AND t.is_business = 1 AND t.pending = 1 THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN t.duplicate_of IS NOT NULL AND t.duplicate_confirmed = 1 THEN 1 ELSE 0 END) AS duplicates,
            SUM(CASE WHEN ${COUNTED} AND t.is_business = 1 AND t.pending = 0 AND c.kind = 'transfer' THEN 1 ELSE 0 END) AS transfers,
            SUM(CASE WHEN ${POSSIBLE_DUPLICATE} AND t.is_business = 1 AND t.pending = 0 AND (c.kind IS NULL OR c.kind IN ('income', 'expense')) THEN 1 ELSE 0 END) AS possible,
            SUM(CASE WHEN ${POSSIBLE_DUPLICATE} AND t.is_business = 1 AND t.pending = 0 AND (c.kind IS NULL OR c.kind IN ('income', 'expense')) THEN t.amount_cents ELSE 0 END) AS possible_out
       FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
      WHERE t.date >= ? AND t.date <= ?`,
    from,
    to,
  );
  const income_cents = income.reduce((a, l) => a + l.total_cents, 0);
  const expense_cents = expenses.reduce((a, l) => a + l.total_cents, 0);
  return {
    income,
    expenses,
    income_cents,
    expense_cents,
    net_cents: income_cents - expense_cents,
    uncategorized: { count: u?.count ?? 0, money_in_cents: u?.money_in ?? 0, money_out_cents: u?.money_out ?? 0 },
    excluded: { personal: x?.personal ?? 0, pending: x?.pending ?? 0, duplicates: x?.duplicates ?? 0, transfers: x?.transfers ?? 0 },
    possible_duplicates: { count: x?.possible ?? 0, money_out_cents: x?.possible_out ?? 0 },
  };
}

export type DayTotals = { date: string; income_cents: number; expense_cents: number };

/** Income and expenses per day (profit and loss rows only), for the summary charts. */
export function dailyTotals(db: LedgerDb, from: string, to: string): Promise<DayTotals[]> {
  return db.all<DayTotals>(
    `SELECT t.date,
            SUM(CASE WHEN c.kind = 'income' THEN -t.amount_cents ELSE 0 END) AS income_cents,
            SUM(CASE WHEN c.kind = 'expense' THEN t.amount_cents ELSE 0 END) AS expense_cents
       FROM transactions t JOIN categories c ON c.id = t.category_id
      WHERE ${ELIGIBLE} AND t.date >= ? AND t.date <= ?
      GROUP BY t.date ORDER BY t.date`,
    from,
    to,
  );
}

/** Quote everything; neutralize spreadsheet formulas in bank-supplied text. */
function csvText(v: string | null) {
  const s = v ?? '';
  return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
}

async function csvOf(db: LedgerDb, f: TxnFilter): Promise<{ csv: string; count: number }> {
  const rows = await transactions(db, { ...f, sort: 'date', descending: false, limit: 1_000_000 });
  const cats = new Map((await categories(db)).map((c) => [c.id, c]));
  const money = (cents: number) => `"${(cents / 100).toFixed(2)}"`;
  const head = ['Date', 'Merchant', 'Description', 'Account', 'Amount', 'Category', 'Tax line', 'Business', 'Pending', 'Status'];
  const body = rows.map((r) => {
    const c = r.category_id == null ? null : cats.get(r.category_id);
    const status = r.duplicate_of ? (r.duplicate_confirmed ? 'Duplicate' : 'Possible duplicate') : r.pending ? 'Pending' : 'Posted';
    const account = r.account_mask ? `${r.account_name} · ${r.account_mask}` : r.account_name;
    return [csvText(r.date), csvText(r.merchant), csvText(r.description), csvText(account), money(-r.amount_cents),
      csvText(c?.name ?? null), csvText(c?.tax_line ?? null), csvText(r.is_business ? 'yes' : 'no'),
      csvText(r.pending ? 'yes' : 'no'), csvText(status)].join(',');
  });
  return { csv: [head.map(csvText).join(','), ...body].join('\r\n') + '\r\n', count: rows.length };
}

/** CSV of exactly the rows in profit and loss for from..to. Totals match the report to the cent. */
export function reportCsv(db: LedgerDb, from: string, to: string) {
  return csvOf(db, { from, to, reportOnly: true });
}

/** CSV of the ledger rows a filter shows (the current list). */
export function filteredCsv(db: LedgerDb, f: TxnFilter) {
  return csvOf(db, f);
}

/** CSV of every transaction dated from..to except duplicates, for an accountant or a spreadsheet. */
export async function transactionsCsv(db: LedgerDb, from: string, to: string): Promise<string> {
  return (await csvOf(db, { from, to })).csv;
}

// ---- linked banks --------------------------------------------------------------

export type BankAccount = { account_id: string; name: string; mask: string | null; type: string | null; subtype: string | null };
export type BankRow = {
  item_id: string;
  institution_name: string | null;
  linked_at: string;
  last_sync_at: string | null;
  last_error: string | null;
  accounts: number;
  transactions: number;
  account_list: BankAccount[];
};

/**
 * Accounts that look like one account linked twice: same name and last 4 digits
 * on two bank links that are the same institution, or where Foxrain doesn't know
 * the institution. Shown on Banks so you can remove the extra link.
 */
export type LinkedTwice = { name: string; mask: string | null; links: { item_id: string; institution_name: string | null }[] };

export async function linkedTwice(db: LedgerDb): Promise<LinkedTwice[]> {
  const rows = await db.all<{ name: string; mask: string | null; item_id: string; institution_name: string | null; institution_id: string | null }>(
    `SELECT a.name, a.mask, b.item_id, b.institution_name, b.institution_id
       FROM accounts a JOIN bank_items b ON b.item_id = a.item_id
      ORDER BY a.name, a.mask, b.linked_at`,
  );
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = `${r.name}|${r.mask ?? ''}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out: LinkedTwice[] = [];
  for (const g of groups.values()) {
    const items = [...new Map(g.map((r) => [r.item_id, r])).values()];
    if (items.length < 2) continue;
    const ids = new Set(items.map((r) => r.institution_id).filter(Boolean));
    if (ids.size > 1) continue; // two different known institutions: different accounts
    out.push({ name: g[0].name, mask: g[0].mask, links: items.map((r) => ({ item_id: r.item_id, institution_name: r.institution_name })) });
  }
  return out;
}

export async function banks(db: LedgerDb): Promise<BankRow[]> {
  const rows = await db.all<Omit<BankRow, 'account_list'>>(
    `SELECT b.item_id, b.institution_name, b.linked_at, b.last_sync_at, b.last_error,
            (SELECT COUNT(*) FROM accounts a WHERE a.item_id = b.item_id) AS accounts,
            (SELECT COUNT(*) FROM transactions t JOIN accounts a ON a.account_id = t.account_id WHERE a.item_id = b.item_id) AS transactions
       FROM bank_items b ORDER BY b.linked_at`,
  );
  const accts = await db.all<BankAccount & { item_id: string }>('SELECT account_id, item_id, name, mask, type, subtype FROM accounts ORDER BY name, mask');
  return rows.map((r) => ({ ...r, account_list: accts.filter((a) => a.item_id === r.item_id) }));
}

/** When any bank last synced on this device (SQLite UTC time), or null. */
export async function lastSynced(db: LedgerDb): Promise<string | null> {
  const r = await db.get<{ t: string | null }>('SELECT MAX(last_sync_at) AS t FROM bank_items');
  return r?.t ?? null;
}

/**
 * Disconnects a bank at Plaid (through the server) and deletes its accounts
 * and transactions here. If the server no longer knows the bank, the local
 * copy is still removed.
 */
export function removeBank(db: LedgerDb, api: Api, item_id: string): Promise<void> {
  return serialized(async () => {
    try {
      await api.removeItem(item_id);
    } catch (e) {
      if (!(e instanceof Error && e.message.includes('unknown item'))) throw e;
    }
    await db.transaction(async () => {
      await db.run(
        `DELETE FROM transaction_splits WHERE transaction_id IN (
           SELECT t.transaction_id FROM transactions t JOIN accounts a ON a.account_id = t.account_id WHERE a.item_id = ?)`,
        item_id,
      );
      await db.run(
        `DELETE FROM receipts WHERE transaction_id IN (
           SELECT t.transaction_id FROM transactions t JOIN accounts a ON a.account_id = t.account_id WHERE a.item_id = ?)`,
        item_id,
      );
      await db.run('DELETE FROM transactions WHERE account_id IN (SELECT account_id FROM accounts WHERE item_id = ?)', item_id);
      await db.run('DELETE FROM accounts WHERE item_id = ?', item_id);
      await db.run('DELETE FROM bank_items WHERE item_id = ?', item_id);
      await markDuplicates(db); // a copy kept by the removed bank hands over to the survivor
    });
  });
}
