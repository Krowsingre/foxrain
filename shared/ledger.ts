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
  /** Stable across re-links where Plaid provides it (not every bank or account type). */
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
  sync_cursor      TEXT,
  linked_at        TEXT NOT NULL DEFAULT (datetime('now')),
  last_sync_at     TEXT,
  last_error       TEXT,
  institution_id   TEXT,
  last_attempt_at  TEXT,
  last_success_at  TEXT
);

-- An account's permanent identity, apart from the Plaid link it came through (1A.1).
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  display_name       TEXT,
  origin_account_id  TEXT UNIQUE,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS accounts (
  account_id             TEXT PRIMARY KEY,
  item_id                TEXT NOT NULL REFERENCES bank_items(item_id) ON DELETE CASCADE,
  name                   TEXT NOT NULL,
  type                   TEXT,
  subtype                TEXT,
  mask                   TEXT,
  current_balance_cents  INTEGER,
  ledger_account_id      INTEGER REFERENCES ledger_accounts(id),
  persistent_account_id  TEXT
);

-- Your answer to "may be linked twice". plaid_account_a < plaid_account_b.
CREATE TABLE IF NOT EXISTS account_identity_decisions (
  plaid_account_a         TEXT NOT NULL,
  plaid_account_b         TEXT NOT NULL,
  decision                TEXT NOT NULL CHECK (decision IN ('same', 'different')),
  decided_at              TEXT NOT NULL DEFAULT (datetime('now')),
  prev_ledger_account_id  INTEGER,
  -- JSON list of the Plaid accounts moved by a 'same' answer, so a reversal moves exactly those back.
  moved_accounts          TEXT,
  PRIMARY KEY (plaid_account_a, plaid_account_b)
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

-- Your duplicate verdicts, kept apart from the matcher's duplicate_of (1A.3).
-- A new decision supersedes the old one, which stays as history.
CREATE TABLE IF NOT EXISTS duplicate_decisions (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id        TEXT NOT NULL,
  other_transaction_id  TEXT,
  verdict               TEXT NOT NULL CHECK (verdict IN ('copy', 'both_real')),
  state                 TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'needs_review', 'orphaned')),
  decided_at            TEXT,
  decided_amount_cents  INTEGER,
  decided_description   TEXT,
  -- The other row as it was when you decided; a change to either side asks again.
  decided_other_amount_cents  INTEGER,
  decided_other_description   TEXT,
  -- Both rows' date, amount, merchant, description and pending state when you decided.
  decided_key           TEXT,
  decided_other_key     TEXT,
  source                TEXT NOT NULL CHECK (source IN ('you', 'legacy')),
  superseded_at         TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dup_decision_active ON duplicate_decisions(transaction_id) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_dup_decision_other ON duplicate_decisions(other_transaction_id);

-- Work the upgrade leaves for the first writable open, e.g. rebuilding duplicate suggestions.
CREATE TABLE IF NOT EXISTS ledger_meta (
  key    TEXT PRIMARY KEY,
  value  TEXT
);
`;

export const toCents = (amount: number) => Math.round(amount * 100);

export type DuplicateStatus = 'none' | 'possible' | 'confirmed_copy' | 'both_real' | 'legacy_both_real' | 'orphaned';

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
  /** The matcher's current suggestion: the row this one seems to repeat. */
  duplicate_of: string | null;
  /** 1 when your active decision says this row is a copy (counted out). */
  duplicate_confirmed: number;
  duplicate_status: DuplicateStatus;
  /** Your decision's state, when there is one: active, needs_review or orphaned. */
  decision_state: string | null;
  decision_source: string | null;
  /** The other row your decision names; the one to compare against when reconfirming. */
  decision_other: string | null;
};

export type TxnSort = 'date' | 'description' | 'category' | 'account' | 'amount';

// ---- reporting policy (rule 1) ---------------------------------------------------
//
// The one place that says which rows count. Every report path (profit and loss,
// daily totals, summary metrics, report CSV, counts, drill-downs and Review
// counts) builds its query from these fragments over TXN_FROM. No other code
// filters on duplicate, pending or use state for reporting.
//
// Possible duplicates are left out of the headline and shown on separate
// "at risk" lines for income and expenses (option A, approved 25 December 2026).

/** The active duplicate decision for t, if any (alias d). */
const DUP_JOIN = 'LEFT JOIN duplicate_decisions d ON d.transaction_id = t.transaction_id AND d.superseded_at IS NULL';

/** A row's fingerprint for a duplicate decision: what the matcher compares, except the account. */
const KEY_OF = (id: string) =>
  `(SELECT x.date || '|' || x.amount_cents || '|' || COALESCE(x.merchant, '') || '|' || COALESCE(x.description, '') || '|' || x.pending
      FROM transactions x WHERE x.transaction_id = ${id})`;

const DUP_STATUS = `CASE
    WHEN d.verdict = 'both_real' THEN CASE WHEN d.source = 'legacy' THEN 'legacy_both_real' ELSE 'both_real' END
    WHEN d.verdict = 'copy' AND d.state = 'orphaned' THEN 'orphaned'
    WHEN d.verdict = 'copy' THEN 'confirmed_copy'
    WHEN t.duplicate_of IS NOT NULL THEN 'possible'
    ELSE 'none' END`;

/** Counted as a real transaction: no duplicate question, or you said it's real. */
// Every fragment is null-safe (COALESCE), so NOT (...) never meets a NULL.
const REAL = "((COALESCE(d.verdict, '') = '' AND t.duplicate_of IS NULL) OR COALESCE(d.verdict, '') = 'both_real')";
const POSSIBLE = "(COALESCE(d.verdict, '') = '' AND t.duplicate_of IS NOT NULL)";
const ORPHANED = "(COALESCE(d.verdict, '') = 'copy' AND d.state = 'orphaned')";
const CONFIRMED_COPY = "(COALESCE(d.verdict, '') = 'copy' AND d.state <> 'orphaned')";
/** A confirmed copy whose pair the bank has since changed: excluded, but its amount is at risk until you answer again. */
const CHANGED_COPY = "(COALESCE(d.verdict, '') = 'copy' AND d.state = 'needs_review')";
/** A choice of Uncategorized you made yourself (1A.4). */
const MANUAL_BLANK = "(t.category_id IS NULL AND COALESCE(t.category_source, '') = 'you')";

/** Counted in the headline: posted, business, real, in an income or expense category. */
const INCLUDED = `t.is_business = 1 AND t.pending = 0 AND ${REAL} AND c.kind IN ('income', 'expense')`;
/** Would count if a duplicate question went the other way: shown on the at-risk lines. */
const AT_RISK = `t.is_business = 1 AND t.pending = 0 AND ((${POSSIBLE}) OR (${ORPHANED}) OR (${CHANGED_COPY})) AND c.kind IN ('income', 'expense')`;
/** Waiting for a category in Review. A blank you chose yourself isn't waiting. */
const NEEDS_CATEGORY = `t.is_business = 1 AND t.category_id IS NULL AND ${REAL} AND NOT (${MANUAL_BLANK})`;
/** Waiting for a duplicate answer in Review. */
const DUPLICATE_QUESTION = `${POSSIBLE} OR COALESCE(d.state, '') IN ('needs_review', 'orphaned')`;
/** Hidden from the ledger list unless asked for: copies, and possible duplicates of money going out. A possible duplicate deposit stays visible as uncertain. */
const HIDDEN_IN_LEDGER = `NOT (${REAL}) AND NOT ((${POSSIBLE}) AND t.amount_cents < 0)`;

/** Signed cents a row adds to income and to expenses when it counts. A refund is negative. */
const INCOME_OF = "CASE WHEN c.kind = 'income' THEN -t.amount_cents ELSE 0 END";
const EXPENSE_OF = "CASE WHEN c.kind = 'expense' THEN t.amount_cents ELSE 0 END";

const EXCLUSION_REASON = `CASE
    WHEN ${ORPHANED} THEN 'orphaned_duplicate'
    WHEN ${CONFIRMED_COPY} THEN 'confirmed_duplicate'
    WHEN ${POSSIBLE} THEN 'possible_duplicate'
    WHEN t.is_business = 0 THEN 'personal'
    WHEN t.pending = 1 THEN 'pending'
    WHEN c.kind = 'transfer' THEN 'transfer'
    WHEN c.kind IS NULL THEN 'uncategorized'
    ELSE '' END`;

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
  /** Ledger only: include rows marked as duplicates. */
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
  if (f.reportOnly) where.push(INCLUDED);
  if (f.review === 'uncategorized') where.push(NEEDS_CATEGORY);
  else if (f.review === 'duplicates') where.push(`(${DUPLICATE_QUESTION})`);
  else if (f.review === 'all') where.push(`((${NEEDS_CATEGORY}) OR (${DUPLICATE_QUESTION}))`);
  else if (!f.showDuplicates && !f.reportOnly) where.push(`NOT (${HIDDEN_IN_LEDGER})`);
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
       LEFT JOIN categories c ON c.id = t.category_id
       ${DUP_JOIN}`;

const TXN_COLUMNS = `t.transaction_id, t.date, t.amount_cents, t.merchant, t.description, t.pending,
            t.account_id, a.name AS account_name, a.mask AS account_mask, a.item_id, b.institution_name,
            t.category_id, t.category_source, t.is_business, t.note, t.duplicate_of,
            CASE WHEN ${CONFIRMED_COPY} THEN 1 ELSE 0 END AS duplicate_confirmed,
            ${DUP_STATUS} AS duplicate_status, d.state AS decision_state, d.source AS decision_source, d.other_transaction_id AS decision_other`;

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
    `SELECT ${TXN_COLUMNS}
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
            SUM(CASE WHEN ${DUPLICATE_QUESTION} THEN 1 ELSE 0 END) AS duplicates
       ${TXN_FROM} WHERE t.date >= ? AND t.date <= ?`,
    from,
    to,
  );
  const uncategorized = r?.uncategorized ?? 0;
  const duplicates = r?.duplicates ?? 0;
  return { uncategorized, duplicates, total: uncategorized + duplicates };
}

/** The row a duplicate repeats, for showing both side by side. */
export async function transactionById(db: LedgerDb, id: string): Promise<TxnRow | null> {
  return db.get<TxnRow>(`SELECT ${TXN_COLUMNS} ${TXN_FROM} WHERE t.transaction_id = ?`, id);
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
  await db.run('INSERT OR IGNORE INTO bank_items (item_id, institution_name, institution_id) VALUES (?, ?, ?)', item_id, institution, institution_id);
}

/**
 * Gives a Plaid account its permanent ledger account: the same one as another
 * Plaid account with the same persistent_account_id, else a new one (1A.1).
 */
/** Every Plaid account on permanent account `from` moves to `to`; hooks run in the same transaction. Returns who moved. */
async function moveLedgerGroup(db: LedgerDb, from: number, to: number, reversed = false): Promise<string[]> {
  if (from === to) return [];
  const moved = (await db.all<{ account_id: string }>('SELECT account_id FROM accounts WHERE ledger_account_id = ?', from)).map((r) => r.account_id);
  await db.run('UPDATE accounts SET ledger_account_id = ? WHERE ledger_account_id = ?', to, from);
  for (const h of accountMergeHooks) await h(db, { from_ledger_account_id: from, to_ledger_account_id: to, reversed });
  return moved;
}

async function assignLedgerAccount(db: LedgerDb, account_id: string) {
  const row = await db.get<{ ledger_account_id: number | null; persistent_account_id: string | null; name: string }>(
    'SELECT ledger_account_id, persistent_account_id, name FROM accounts WHERE account_id = ?', account_id);
  if (!row) return;
  if (row.ledger_account_id != null) {
    // Plaid may send a persistent id later (or only after an upgrade): join the groups it names.
    if (row.persistent_account_id) {
      const ids = (await db.all<{ id: number }>(
        'SELECT DISTINCT ledger_account_id AS id FROM accounts WHERE persistent_account_id = ? AND ledger_account_id IS NOT NULL ORDER BY 1',
        row.persistent_account_id)).map((r) => r.id);
      // Never over an answer of Different accounts between the groups.
      for (const from of ids.slice(1)) if (!(await differentBetween(db, from, ids[0]))) await moveLedgerGroup(db, from, ids[0]);
    }
    return;
  }
  const same = row.persistent_account_id
    ? await db.get<{ id: number }>(
        'SELECT ledger_account_id AS id FROM accounts WHERE persistent_account_id = ? AND account_id <> ? AND ledger_account_id IS NOT NULL LIMIT 1',
        row.persistent_account_id, account_id)
    : null;
  if (same) {
    await db.run('UPDATE accounts SET ledger_account_id = ? WHERE account_id = ?', same.id, account_id);
    return;
  }
  await db.run('INSERT OR IGNORE INTO ledger_accounts (display_name, origin_account_id) VALUES (?, ?)', row.name, account_id);
  await db.run('UPDATE accounts SET ledger_account_id = (SELECT id FROM ledger_accounts WHERE origin_account_id = ?) WHERE account_id = ?', account_id, account_id);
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
            `INSERT INTO accounts (account_id, item_id, name, type, subtype, mask, current_balance_cents, persistent_account_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(account_id) DO UPDATE SET name = excluded.name,
               current_balance_cents = excluded.current_balance_cents,
               persistent_account_id = COALESCE(excluded.persistent_account_id, accounts.persistent_account_id)`,
            a.account_id, item_id, a.name, a.type, a.subtype, a.mask,
            a.balances.current == null ? null : toCents(a.balances.current),
            a.persistent_account_id ?? null,
          );
          await assignLedgerAccount(db, a.account_id);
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
        // The copy you kept excluded loses the row it repeated: keep your decision,
        // but show its amount as at risk until you answer again (1A.3a).
        await markOrphaned(db, t.transaction_id);
        await db.run('DELETE FROM transactions WHERE transaction_id = ?', t.transaction_id);
      }
      changes = upserts.length + removed.length;
      await db.run(
        `UPDATE bank_items SET sync_cursor = ?, last_sync_at = datetime('now'), last_success_at = datetime('now'),
           last_error = NULL WHERE item_id = ?`,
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

/**
 * Moves your category (including a blank you chose), business/personal choice,
 * note, duplicate decisions, splits and receipts from one row to another.
 */
async function carryOver(db: LedgerDb, fromId: string, toId: string) {
  const old = await db.get<{ category_id: number | null; category_source: string | null; is_business: number; note: string | null }>(
    'SELECT category_id, category_source, is_business, note FROM transactions WHERE transaction_id = ?',
    fromId,
  );
  if (!old || fromId === toId) return;
  // Your choice (source 'you', even a blank) always moves; an automatic one fills only a blank.
  await db.run(
    `UPDATE transactions SET
       is_business = ?,
       note = COALESCE(note, ?),
       category_id = CASE WHEN ? = 'you' THEN ? WHEN ? IS NOT NULL AND category_id IS NULL THEN ? ELSE category_id END,
       category_source = CASE WHEN ? = 'you' THEN 'you' WHEN ? IS NOT NULL AND category_id IS NULL THEN ? ELSE category_source END
     WHERE transaction_id = ?`,
    old.is_business, old.note,
    old.category_source, old.category_id, old.category_id, old.category_id,
    old.category_source, old.category_id, old.category_source,
    toId,
  );
  // A decision follows the row, unless the posted row already has its own.
  await db.run(
    `UPDATE duplicate_decisions SET transaction_id = ? WHERE transaction_id = ?
       AND NOT EXISTS (SELECT 1 FROM duplicate_decisions x WHERE x.transaction_id = ? AND x.superseded_at IS NULL)`,
    toId, fromId, toId,
  );
  await db.run('UPDATE duplicate_decisions SET other_transaction_id = ? WHERE other_transaction_id = ?', toId, fromId);
  await db.run('UPDATE transaction_splits SET transaction_id = ? WHERE transaction_id = ?', toId, fromId);
  await db.run('UPDATE receipts SET transaction_id = ? WHERE transaction_id = ?', toId, fromId);
}

export type SyncSummary = {
  changes: number;
  failed: { item_id: string; institution_name: string | null; message: string }[];
};

/** Syncs one bank and records the outcome on it (shown on Banks). */
export async function syncBank(db: LedgerDb, api: Api, item_id: string): Promise<number> {
  await db.run("UPDATE bank_items SET last_attempt_at = datetime('now') WHERE item_id = ?", item_id);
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

/** Run after SCHEMA on every open (iPhone) or after the safe upgrade (Windows): adds columns older databases lack (a no-op once upgraded), marks duplicates, seeds categories. */
/** Columns that older databases may lack. Windows adds them in ledger version 1 (desktop/src/main/migrations.ts). */
export const LEGACY_COLUMNS: [table: string, column: string, type: string][] = [
  ['transactions', 'plaid_primary', 'TEXT'],
  ['transactions', 'plaid_detailed', 'TEXT'],
  ['transactions', 'duplicate_of', 'TEXT'],
  ['transactions', 'not_duplicate', 'INTEGER NOT NULL DEFAULT 0'],
  ['transactions', 'duplicate_confirmed', 'INTEGER NOT NULL DEFAULT 0'],
  ['transactions', 'category_source', 'TEXT'],
  ['bank_items', 'last_sync_at', 'TEXT'],
  ['bank_items', 'last_error', 'TEXT'],
  // Ledger version 3 (1A). Windows adds these in desktop/src/main/migrations.ts.
  ['bank_items', 'institution_id', 'TEXT'],
  ['bank_items', 'last_attempt_at', 'TEXT'],
  ['bank_items', 'last_success_at', 'TEXT'],
  ['accounts', 'ledger_account_id', 'INTEGER REFERENCES ledger_accounts(id)'],
  ['accounts', 'persistent_account_id', 'TEXT'],
  ['duplicate_decisions', 'decided_key', 'TEXT'],
  ['duplicate_decisions', 'decided_other_key', 'TEXT'],
];

/**
 * iPhone only (Windows runs the frozen migration in desktop/src/main/migrations.ts):
 * the version 3 data changes, once. Each Plaid account gets its own permanent
 * account; bank freshness starts from the last sync; decisions from before 0.9
 * become legacy decisions without inventing a counterpart (1A.3).
 */
async function upgradeToVersion3(db: LedgerDb) {
  const v = await db.get<{ user_version: number }>('PRAGMA user_version');
  if ((v?.user_version ?? 0) >= 3) return;
  await db.transaction(async () => {
    await db.run('INSERT OR IGNORE INTO ledger_accounts (display_name, origin_account_id) SELECT name, account_id FROM accounts WHERE ledger_account_id IS NULL');
    await db.run('UPDATE accounts SET ledger_account_id = (SELECT id FROM ledger_accounts WHERE origin_account_id = accounts.account_id) WHERE ledger_account_id IS NULL');
    await db.run('UPDATE bank_items SET last_success_at = last_sync_at WHERE last_success_at IS NULL');
    await db.run(
      `INSERT INTO duplicate_decisions (transaction_id, other_transaction_id, verdict, state, decided_at, decided_amount_cents, decided_description, source)
       SELECT transaction_id, NULL, 'both_real', 'active', NULL, amount_cents, description, 'legacy'
         FROM transactions t WHERE not_duplicate = 1
          AND NOT EXISTS (SELECT 1 FROM duplicate_decisions d WHERE d.transaction_id = t.transaction_id AND d.superseded_at IS NULL)`);
    await db.run(
      `INSERT INTO duplicate_decisions (transaction_id, other_transaction_id, verdict, state, decided_at, decided_amount_cents, decided_description, source)
       SELECT transaction_id, duplicate_of, 'copy', 'active', NULL, amount_cents, description, 'legacy'
         FROM transactions t WHERE duplicate_confirmed = 1 AND duplicate_of IS NOT NULL AND not_duplicate = 0
          AND NOT EXISTS (SELECT 1 FROM duplicate_decisions d WHERE d.transaction_id = t.transaction_id AND d.superseded_at IS NULL)`);
    await db.run(
      `UPDATE duplicate_decisions SET
         decided_other_amount_cents = (SELECT amount_cents FROM transactions o WHERE o.transaction_id = duplicate_decisions.other_transaction_id),
         decided_other_description = (SELECT description FROM transactions o WHERE o.transaction_id = duplicate_decisions.other_transaction_id)
        WHERE other_transaction_id IS NOT NULL AND decided_other_amount_cents IS NULL`);
    await db.run(`UPDATE duplicate_decisions SET decided_key = ${KEY_OF('duplicate_decisions.transaction_id')},
                    decided_other_key = ${KEY_OF('duplicate_decisions.other_transaction_id')} WHERE decided_key IS NULL`);
    await db.exec('PRAGMA user_version = 3');
  });
}

export async function prepareLedger(db: LedgerDb) {
  for (const [table, column, type] of LEGACY_COLUMNS) {
    const cols = await db.all<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!cols.some((c) => c.name === column)) await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  await upgradeToVersion3(db);
  await markDuplicates(db);
  await db.run("DELETE FROM ledger_meta WHERE key = 'rebuild_suggestions'");
  await seedCategories(db);
}

/**
 * Windows, after a verified upgrade, on the first writable open: rebuilds what the
 * matcher suggests (duplicate_of) so the first report matches the one after a sync.
 * Your decisions are never changed. Runs once; the upgrade sets the flag.
 */
export function rebuildSuggestions(db: LedgerDb): Promise<boolean> {
  return serialized(async () => {
    const f = await db.get<{ value: string }>("SELECT value FROM ledger_meta WHERE key = 'rebuild_suggestions'");
    if (!f) return false;
    await db.transaction(async () => {
      await markDuplicates(db);
      await db.run("DELETE FROM ledger_meta WHERE key = 'rebuild_suggestions'");
    });
    return true;
  });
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

/** Your category choice. Choosing Uncategorized (null) is a decision too: rules and Auto sort leave it blank. */
export async function setCategory(db: LedgerDb, transaction_id: string, category_id: number | null) {
  await db.run(
    "UPDATE transactions SET category_id = ?, category_source = 'you' WHERE transaction_id = ?",
    category_id,
    transaction_id,
  );
}

/** "Let rules and auto sort choose": hands a category back to the rules, which fill it now if one matches. */
export async function releaseCategory(db: LedgerDb, transaction_id: string) {
  await db.transaction(async () => {
    await db.run('UPDATE transactions SET category_id = NULL, category_source = NULL WHERE transaction_id = ?', transaction_id);
    await writeRulePlan(db, await planRules(db));
  });
}

/** Business transactions count in reports; personal ones are kept but left out. */
export async function setBusiness(db: LedgerDb, transaction_id: string, isBusiness: boolean) {
  await db.run('UPDATE transactions SET is_business = ? WHERE transaction_id = ?', isBusiness ? 1 : 0, transaction_id);
}

export async function setNote(db: LedgerDb, transaction_id: string, note: string) {
  await db.run('UPDATE transactions SET note = ? WHERE transaction_id = ?', note.trim() || null, transaction_id);
}

// ---- auto-categorize rules ----------------------------------------------------

// A rule matches when its text appears (case ignored) in the transaction's
// merchant or description. match_field is stored for later use; today both
// fields are always searched. Higher priority wins, then the newest rule.
//
// Preview and apply run the same function, planRules (1A.5).

export type Rule = { id: number; match_text: string; category_id: number; category_name: string; priority: number };

export function rules(db: LedgerDb): Promise<Rule[]> {
  return db.all<Rule>(
    `SELECT r.id, r.match_text, r.category_id, c.name AS category_name, r.priority
       FROM rules r JOIN categories c ON c.id = r.category_id
      ORDER BY r.priority DESC, r.id DESC`,
  );
}

/**
 * Rows the rules and Auto sort may fill: blank, not a blank you chose, and not a
 * copy you confirmed. Over transactions t with DUP_JOIN.
 */
const AUTO_ELIGIBLE = "t.category_id IS NULL AND COALESCE(t.category_source, '') <> 'you' AND COALESCE(d.verdict, '') <> 'copy'";

/** One row the rules engine would fill. winning_rule_id is null for a proposed rule that isn't saved yet. */
export type RulePlanEntry = { transaction_id: string; winning_rule_id: number | null; category_id: number };

/** SQLite's lower() only folds ASCII; match it exactly. */
const asciiLower = (v: string) => v.replace(/[A-Z]/g, (ch) => ch.toLowerCase());

/**
 * What the rules would set, highest priority first, then the newest rule. With
 * extraRule, a proposed rule is added in memory as the newest at priority 0.
 * Returns also the rows the proposed rule matches but another rule wins.
 */
export async function planRules(
  db: LedgerDb,
  opts: { extraRule?: { match_text: string; category_id: number | null } } = {},
): Promise<{ plan: RulePlanEntry[]; extraLost: string[] }> {
  const saved = await db.all<{ id: number; match_text: string; category_id: number; priority: number }>(
    'SELECT id, match_text, category_id, priority FROM rules ORDER BY priority DESC, id DESC');
  type R = { id: number | null; text: string; category_id: number | null; priority: number };
  const list: R[] = saved.map((x) => ({ id: x.id, text: asciiLower(x.match_text), category_id: x.category_id, priority: x.priority }));
  const extraText = opts.extraRule?.match_text.trim();
  if (extraText) {
    const extra: R = { id: null, text: asciiLower(extraText), category_id: opts.extraRule!.category_id, priority: 0 };
    // Newest at its priority: before every saved rule of the same or lower priority.
    const at = list.findIndex((x) => x.priority <= 0);
    list.splice(at < 0 ? list.length : at, 0, extra);
  }
  const rows = await db.all<{ transaction_id: string; text: string }>(
    `SELECT t.transaction_id, COALESCE(t.merchant, '') || ' ' || COALESCE(t.description, '') AS text
       FROM transactions t ${DUP_JOIN} WHERE ${AUTO_ELIGIBLE} ORDER BY t.transaction_id`);
  const plan: RulePlanEntry[] = [];
  const extraLost: string[] = [];
  for (const row of rows) {
    const text = asciiLower(row.text);
    const matches = list.filter((x) => x.text && text.includes(x.text));
    if (!matches.length) continue;
    const win = matches[0];
    if (win.id === null && win.category_id == null) continue;
    if (win.id !== null && matches.some((x) => x.id === null)) extraLost.push(row.transaction_id);
    plan.push({ transaction_id: row.transaction_id, winning_rule_id: win.id, category_id: win.category_id as number });
  }
  return { plan, extraLost };
}

/** Writes exactly what planRules returned. Call inside a transaction. */
async function writeRulePlan(db: LedgerDb, r: { plan: RulePlanEntry[] }): Promise<number> {
  for (const e of r.plan) {
    await db.run(
      "UPDATE transactions SET category_id = ?, category_source = 'rule' WHERE transaction_id = ? AND category_id IS NULL",
      e.category_id, e.transaction_id);
  }
  return r.plan.length;
}

/** Adds a rule and applies the rules to every eligible blank. Returns how many it categorized. */
export async function addRule(db: LedgerDb, match_text: string, category_id: number): Promise<number> {
  const text = match_text.trim();
  if (!text) throw new Error('Rule text is empty.');
  let n = 0;
  await db.transaction(async () => {
    await db.run("INSERT INTO rules (match_field, match_text, category_id) VALUES ('merchant', ?, ?)", text, category_id);
    n = await writeRulePlan(db, await planRules(db));
  });
  return n;
}

export async function deleteRule(db: LedgerDb, id: number) {
  await db.run('DELETE FROM rules WHERE id = ?', id);
}

/** Categorizes eligible blanks from the rules. Never overrides a choice already made. Runs inside the caller's transaction. */
export async function applyRules(db: LedgerDb): Promise<number> {
  return writeRulePlan(db, await planRules(db));
}

export type RulePreview = {
  /** Rows the new rule would fill. */
  wins: number;
  /** Rows it matches that a higher-priority rule fills instead. */
  lostToOtherRules: number;
  /** Exactly what adding it would write (for the parity test). */
  plan: RulePlanEntry[];
};

/** What adding a rule would do, computed by the same engine that applies it. */
export async function rulePreview(db: LedgerDb, match_text: string, category_id: number | null = null): Promise<RulePreview> {
  if (!match_text.trim()) return { wins: 0, lostToOtherRules: 0, plan: [] };
  const r = await planRules(db, { extraRule: { match_text, category_id: category_id ?? -1 } });
  return { wins: r.plan.filter((e) => e.winning_rule_id === null).length, lostToOtherRules: r.extraLost.length, plan: r.plan };
}

// ---- duplicates ----------------------------------------------------------------

/**
 * The matcher. Marks rows that repeat another row on the same account: the same
 * permanent ledger account (1A.1), date, amount, merchant, description and
 * pending state. One copy is kept (a row you confirmed as a copy is never the
 * keeper; then the one already kept; then the one imported first); the others
 * point at it with duplicate_of. Rows you said are real are left out of matching.
 *
 * duplicate_of is only the matcher's suggestion. Your decisions live in
 * duplicate_decisions and are never cleared here: a decided row that no longer
 * matches its counterpart becomes needs_review (1A.3).
 */
export async function markDuplicates(db: LedgerDb): Promise<number> {
  await db.run(
    `WITH ranked AS (
       SELECT t.transaction_id,
              FIRST_VALUE(t.transaction_id) OVER w AS keep,
              ROW_NUMBER() OVER w AS n
         FROM transactions t
         JOIN accounts a ON a.account_id = t.account_id
         ${DUP_JOIN}
        WHERE COALESCE(d.verdict, '') <> 'both_real'
       WINDOW w AS (
         PARTITION BY COALESCE(a.ledger_account_id, -1), CASE WHEN a.ledger_account_id IS NULL THEN a.account_id END,
                      t.date, t.amount_cents, COALESCE(t.merchant, ''), COALESCE(t.description, ''), t.pending
         ORDER BY COALESCE(d.verdict, '') = 'copy', t.duplicate_of IS NOT NULL, t.rowid)
     )
     UPDATE transactions
        SET duplicate_of = (SELECT CASE WHEN n > 1 THEN keep END FROM ranked WHERE ranked.transaction_id = transactions.transaction_id)`,
  );
  // A copy you confirmed whose pair has changed: keep the decision, ask again.
  await db.run(
    `UPDATE duplicate_decisions SET state = 'needs_review'
      WHERE superseded_at IS NULL AND verdict = 'copy' AND state = 'active' AND other_transaction_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM transactions t JOIN transactions o ON o.transaction_id = duplicate_decisions.other_transaction_id
           WHERE t.transaction_id = duplicate_decisions.transaction_id
             AND (t.amount_cents IS NOT duplicate_decisions.decided_amount_cents
                  OR COALESCE(t.description, '') <> COALESCE(duplicate_decisions.decided_description, '')
                  OR o.amount_cents IS NOT duplicate_decisions.decided_other_amount_cents
                  OR COALESCE(o.description, '') <> COALESCE(duplicate_decisions.decided_other_description, '')
                  -- date, merchant and pending too (audit of 1A, finding 2)
                  OR ${KEY_OF('t.transaction_id')} IS NOT COALESCE(duplicate_decisions.decided_key, ${KEY_OF('t.transaction_id')})
                  OR ${KEY_OF('o.transaction_id')} IS NOT COALESCE(duplicate_decisions.decided_other_key, ${KEY_OF('o.transaction_id')})))`,
  );
  const r = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM transactions t ${DUP_JOIN} WHERE ${POSSIBLE}`);
  return r?.n ?? 0;
}

/** The bank removed a row: copies you confirmed against it keep your decision but become orphaned (1A.3a). */
async function markOrphaned(db: LedgerDb, removedId: string) {
  await db.run(
    `UPDATE duplicate_decisions SET state = 'orphaned'
      WHERE superseded_at IS NULL AND verdict = 'copy' AND other_transaction_id = ?`,
    removedId,
  );
}

export type DuplicateAction =
  /** It's a copy: counted out. */
  | 'confirm'
  /** Both are real: counted, and never matched again. Also "Keep both charges" and "Count this one". */
  | 'keep'
  /** Back to Review: your current decision is deleted and the matcher's suggestion shows again. */
  | 'reopen'
  /** Orphaned copy only: keep it excluded. */
  | 'exclude';

/**
 * Your call on a duplicate. Each answer is a new decision with source 'you';
 * the previous one is kept as history (superseded), never edited. Back to Review
 * deletes the current decision explicitly (1A.3).
 */
export function decideDuplicate(db: LedgerDb, transaction_id: string, action: DuplicateAction): Promise<void> {
  return serialized(() => db.transaction(async () => {
    const t = await db.get<{ duplicate_of: string | null; amount_cents: number; description: string | null }>(
      'SELECT duplicate_of, amount_cents, description FROM transactions WHERE transaction_id = ?', transaction_id);
    if (!t) return;
    const prev = await db.get<{ other_transaction_id: string | null }>(
      'SELECT other_transaction_id FROM duplicate_decisions WHERE transaction_id = ? AND superseded_at IS NULL', transaction_id);
    if (action === 'reopen') {
      await db.run('DELETE FROM duplicate_decisions WHERE transaction_id = ? AND superseded_at IS NULL', transaction_id);
    } else {
      await db.run("UPDATE duplicate_decisions SET superseded_at = datetime('now') WHERE transaction_id = ? AND superseded_at IS NULL", transaction_id);
      // A decision keeps the row it was made against while that row exists; it never switches silently to a new suggestion.
      const prevOther = prev?.other_transaction_id
        && (await db.get<{ n: number }>('SELECT 1 AS n FROM transactions WHERE transaction_id = ?', prev.other_transaction_id))
        ? prev.other_transaction_id : null;
      const other = action === 'exclude' ? null : prevOther ?? t.duplicate_of ?? null;
      if (action === 'confirm' && !other) throw new Error('This row isn’t a possible duplicate.');
      await db.run(
        `INSERT INTO duplicate_decisions (transaction_id, other_transaction_id, verdict, state, decided_at, decided_amount_cents, decided_description,
                                          decided_other_amount_cents, decided_other_description, decided_key, decided_other_key, source)
         VALUES (?, ?, ?, 'active', datetime('now'), ?, ?,
                 (SELECT amount_cents FROM transactions WHERE transaction_id = ?), (SELECT description FROM transactions WHERE transaction_id = ?),
                 ${KEY_OF('?')}, ${KEY_OF('?')}, 'you')`,
        transaction_id, other, action === 'keep' ? 'both_real' : 'copy', t.amount_cents, t.description, other, other, transaction_id, other);
    }
    await markDuplicates(db);
  }));
}

/** Copies you confirmed, for Preferences (to undo one). */
export function confirmedDuplicates(db: LedgerDb): Promise<TxnRow[]> {
  return db.all<TxnRow>(`SELECT ${TXN_COLUMNS} ${TXN_FROM} WHERE ${CONFIRMED_COPY} ORDER BY t.date DESC`);
}

/** Rows left out as duplicates: possible, confirmed and orphaned. */
export function duplicateCount(db: LedgerDb): Promise<number> {
  return db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM transactions t ${DUP_JOIN} WHERE NOT ${REAL}`).then((r) => r?.n ?? 0);
}

/** "Not a duplicate" keeps both; false sends it back to Review. */
export async function setNotDuplicate(db: LedgerDb, transaction_id: string, notDuplicate: boolean) {
  await decideDuplicate(db, transaction_id, notDuplicate ? 'keep' : 'reopen');
}

/** Legacy decisions (made before this release), for Review's optional "confirm each" list. */
export function legacyDecisions(db: LedgerDb): Promise<TxnRow[]> {
  return db.all<TxnRow>(`SELECT ${TXN_COLUMNS} ${TXN_FROM} WHERE d.source = 'legacy' ORDER BY t.date DESC`);
}

/** Rows that match this one on the same account today: the possible counterparts for a decision. */
export function duplicateCandidates(db: LedgerDb, transaction_id: string): Promise<TxnRow[]> {
  return db.all<TxnRow>(
    `SELECT ${TXN_COLUMNS} ${TXN_FROM}
       JOIN transactions s ON s.transaction_id = ?
       JOIN accounts sa ON sa.account_id = s.account_id
      WHERE t.transaction_id <> s.transaction_id
        AND COALESCE(a.ledger_account_id, a.account_id) = COALESCE(sa.ledger_account_id, sa.account_id)
        AND t.date = s.date AND t.amount_cents = s.amount_cents AND t.pending = s.pending
        AND COALESCE(t.merchant, '') = COALESCE(s.merchant, '') AND COALESCE(t.description, '') = COALESCE(s.description, '')
      ORDER BY t.rowid`,
    transaction_id,
  );
}

/** Confirms a legacy decision, attaching it to a specific pair (or to none). Same verdict, source 'you'. */
export function confirmLegacyDecision(db: LedgerDb, transaction_id: string, other_transaction_id: string | null): Promise<void> {
  return serialized(() => db.transaction(async () => {
    const d = await db.get<{ verdict: string }>(
      "SELECT verdict FROM duplicate_decisions WHERE transaction_id = ? AND superseded_at IS NULL AND source = 'legacy'", transaction_id);
    const t = await db.get<{ amount_cents: number; description: string | null }>(
      'SELECT amount_cents, description FROM transactions WHERE transaction_id = ?', transaction_id);
    if (!d || !t) return;
    await db.run("UPDATE duplicate_decisions SET superseded_at = datetime('now') WHERE transaction_id = ? AND superseded_at IS NULL", transaction_id);
    await db.run(
      `INSERT INTO duplicate_decisions (transaction_id, other_transaction_id, verdict, state, decided_at, decided_amount_cents, decided_description,
                                        decided_other_amount_cents, decided_other_description, decided_key, decided_other_key, source)
       VALUES (?, ?, ?, 'active', datetime('now'), ?, ?,
               (SELECT amount_cents FROM transactions WHERE transaction_id = ?), (SELECT description FROM transactions WHERE transaction_id = ?),
               ${KEY_OF('?')}, ${KEY_OF('?')}, 'you')`,
      transaction_id, other_transaction_id, d.verdict, t.amount_cents, t.description, other_transaction_id, other_transaction_id,
      transaction_id, other_transaction_id);
    await markDuplicates(db);
  }));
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
    `SELECT t.transaction_id, t.amount_cents, t.plaid_primary, t.plaid_detailed FROM transactions t ${DUP_JOIN}
      WHERE ${AUTO_ELIGIBLE} AND (t.plaid_detailed IS NOT NULL OR t.plaid_primary IS NOT NULL)`,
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
/** What Auto sort did. Local sorting and the bank re-download are reported separately. */
export type AutoSortResult = {
  /** Blank categories filled by your rules and by the bank's categories. */
  sorted: number;
  /**
   * The bank category re-download, needed for banks with no bank categories yet:
   * not-needed, done, no-server (none set up) or failed (see error).
   */
  refresh: 'not-needed' | 'done' | 'no-server' | 'failed';
  error?: string;
};

/** How long Auto sort waits for one bank's category download before giving up on it. */
export const CATEGORY_DOWNLOAD_MS = 60_000;

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });
}

/**
 * Downloads a bank's history only to read its bank categories, and writes them onto
 * rows already in the books. It adds no rows, deletes none, and leaves the sync
 * position and freshness alone, so the next normal sync still applies every change
 * since the last one, removals included (audit of 1A, finding 1). The download runs
 * outside the write queue, so other work isn't held up by the bank.
 */
export async function refreshBankCategories(db: LedgerDb, api: Api, item_id: string, ms = CATEGORY_DOWNLOAD_MS): Promise<number> {
  const { pages } = await withTimeout(fetchUpdate(api, item_id, null), ms, 'The bank took too long to answer');
  let n = 0;
  await serialized(() => db.transaction(async () => {
    for (const t of pages.flatMap((r) => [...r.added, ...r.modified])) {
      const known = await db.get<{ n: number }>('SELECT 1 AS n FROM transactions WHERE transaction_id = ?', t.transaction_id);
      if (!known) continue;
      await db.run('UPDATE transactions SET plaid_primary = ?, plaid_detailed = ? WHERE transaction_id = ?',
        t.personal_finance_category?.primary ?? null, t.personal_finance_category?.detailed ?? null, t.transaction_id);
      n++;
    }
  }));
  return n;
}

/**
 * Fills blank categories. The local rules and category matching run and are saved
 * first, so their results show straight away. Then, for banks with no bank
 * categories yet and a server set (api not null), the categories are downloaded
 * and matching runs again; that step can fail or time out without undoing the
 * local results. sorted counts the rows this run filled, never a difference of totals.
 */
export async function autoSort(db: LedgerDb, api: Api | null): Promise<AutoSortResult> {
  const blank = (await db.all<{ id: string }>('SELECT transaction_id AS id FROM transactions WHERE category_id IS NULL')).map((r) => r.id);
  const local = () => serialized(() => db.transaction(async () => {
    await applyRules(db);
    await applyPlaidCategories(db);
  }));
  await local();
  const stale = await db.all<{ item_id: string }>(
    `SELECT a.item_id FROM transactions t JOIN accounts a ON a.account_id = t.account_id
      GROUP BY a.item_id HAVING COUNT(t.plaid_detailed) = 0`,
  );
  let refresh: AutoSortResult['refresh'] = 'not-needed';
  let error: string | undefined;
  if (stale.length && !api) refresh = 'no-server';
  else if (stale.length && api) {
    refresh = 'done';
    for (const { item_id } of stale) {
      try {
        await refreshBankCategories(db, api, item_id);
      } catch (e) {
        refresh = 'failed';
        error ??= e instanceof Error ? e.message : String(e);
      }
    }
    await local();
  }
  const filled = await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM transactions WHERE category_id IS NOT NULL AND transaction_id IN (SELECT value FROM json_each(?))',
    JSON.stringify(blank));
  return { sorted: filled?.n ?? 0, refresh, ...(error ? { error } : {}) };
}

/** The message both apps show after Auto sort. */
export function autoSortText(r: AutoSortResult): string {
  const sorted = r.sorted ? `${r.sorted} transaction${r.sorted === 1 ? '' : 's'} sorted` : 'Nothing new to sort';
  if (r.refresh === 'no-server') return `${sorted}. Bank categories need a server.`;
  if (r.refresh === 'failed') return `${sorted}. Bank categories couldn’t be downloaded: ${r.error ?? 'unknown error'}.`;
  return sorted;
}

// ---- reports -------------------------------------------------------------------

export type PnlLine = { category_id: number | null; name: string; total_cents: number; count: number };
export type Pnl = {
  income: PnlLine[];
  expenses: PnlLine[];
  /** Headline totals: possible duplicates left out (option A). */
  income_cents: number;
  expense_cents: number;
  net_cents: number;
  /** Possible and orphaned duplicates that would count if real, kept apart for income and expenses. */
  at_risk: { income_cents: number; expense_cents: number; count: number };
  /** The headline plus the at-risk amounts. */
  including_at_risk: { income_cents: number; expense_cents: number; net_cents: number };
  /** True while anything in the period could make the headline wrong. */
  provisional: boolean;
  /** What makes it provisional, as counts. */
  provisional_reasons: { possible_duplicates: number; orphaned_duplicates: number; changed_decisions: number; uncategorized: number; stale_banks: number };
  /** Business transactions not yet categorized (not in the totals above). */
  uncategorized: { count: number; money_in_cents: number; money_out_cents: number };
  /** Other rows in the period left out of the totals, and why. */
  excluded: { personal: number; pending: number; duplicates: number; transfers: number };
};

/** Days without a successful sync after which a bank needs attention (1A.6). */
export const STALE_DAYS = 3;

/** Profit and loss for business transactions dated from..to (inclusive). Pending ones are left out. */
export async function profitAndLoss(db: LedgerDb, from: string, to: string, now: Date = new Date()): Promise<Pnl> {
  const lines = await db.all<{ category_id: number; name: string; kind: CategoryKind; income: number; expense: number; count: number }>(
    `SELECT c.id AS category_id, c.name, c.kind, SUM(${INCOME_OF}) AS income, SUM(${EXPENSE_OF}) AS expense, COUNT(*) AS count
       ${TXN_FROM}
      WHERE ${INCLUDED} AND t.date >= ? AND t.date <= ?
      GROUP BY c.id ORDER BY c.name`,
    from,
    to,
  );
  const income = lines.filter((l) => l.kind === 'income').map((l) => ({ category_id: l.category_id, name: l.name, total_cents: l.income, count: l.count }));
  const expenses = lines.filter((l) => l.kind === 'expense').map((l) => ({ category_id: l.category_id, name: l.name, total_cents: l.expense, count: l.count }));
  const x = await db.get<Record<string, number | null>>(
    `SELECT SUM(CASE WHEN ${AT_RISK} THEN ${INCOME_OF} ELSE 0 END) AS risk_income,
            SUM(CASE WHEN ${AT_RISK} THEN ${EXPENSE_OF} ELSE 0 END) AS risk_expense,
            SUM(CASE WHEN ${AT_RISK} THEN 1 ELSE 0 END) AS risk_count,
            SUM(CASE WHEN ${POSSIBLE} THEN 1 ELSE 0 END) AS possible,
            SUM(CASE WHEN ${ORPHANED} THEN 1 ELSE 0 END) AS orphaned,
            SUM(CASE WHEN COALESCE(d.state, '') = 'needs_review' THEN 1 ELSE 0 END) AS changed,
            SUM(CASE WHEN ${NEEDS_CATEGORY} AND t.pending = 0 THEN 1 ELSE 0 END) AS needs_category,
            SUM(CASE WHEN t.is_business = 1 AND t.pending = 0 AND ${REAL} AND t.category_id IS NULL THEN 1 ELSE 0 END) AS u_count,
            SUM(CASE WHEN t.is_business = 1 AND t.pending = 0 AND ${REAL} AND t.category_id IS NULL AND t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END) AS u_in,
            SUM(CASE WHEN t.is_business = 1 AND t.pending = 0 AND ${REAL} AND t.category_id IS NULL AND t.amount_cents > 0 THEN t.amount_cents ELSE 0 END) AS u_out,
            SUM(CASE WHEN ${REAL} AND t.is_business = 0 THEN 1 ELSE 0 END) AS personal,
            SUM(CASE WHEN ${REAL} AND t.is_business = 1 AND t.pending = 1 THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN NOT ${REAL} THEN 1 ELSE 0 END) AS duplicates,
            SUM(CASE WHEN ${REAL} AND t.is_business = 1 AND t.pending = 0 AND c.kind = 'transfer' THEN 1 ELSE 0 END) AS transfers
       ${TXN_FROM}
      WHERE t.date >= ? AND t.date <= ?`,
    from,
    to,
  );
  const v = (k: string) => x?.[k] ?? 0;
  const stale = (await freshness(db, now)).needsAttention.length;
  const income_cents = income.reduce((a, l) => a + l.total_cents, 0);
  const expense_cents = expenses.reduce((a, l) => a + l.total_cents, 0);
  const reasons = {
    possible_duplicates: v('possible'),
    orphaned_duplicates: v('orphaned'),
    changed_decisions: v('changed'),
    uncategorized: v('needs_category'),
    stale_banks: stale,
  };
  return {
    income,
    expenses,
    income_cents,
    expense_cents,
    net_cents: income_cents - expense_cents,
    at_risk: { income_cents: v('risk_income'), expense_cents: v('risk_expense'), count: v('risk_count') },
    including_at_risk: {
      income_cents: income_cents + v('risk_income'),
      expense_cents: expense_cents + v('risk_expense'),
      net_cents: income_cents + v('risk_income') - expense_cents - v('risk_expense'),
    },
    provisional: Object.values(reasons).some((n) => n > 0),
    provisional_reasons: reasons,
    uncategorized: { count: v('u_count'), money_in_cents: v('u_in'), money_out_cents: v('u_out') },
    excluded: { personal: v('personal'), pending: v('pending'), duplicates: v('duplicates'), transfers: v('transfers') },
  };
}

/** Plain words for why a report is provisional, for both apps. */
export function provisionalText(p: Pnl): string[] {
  const r = p.provisional_reasons;
  const n = (k: number, one: string, many: string) => (k ? [`${k} ${k === 1 ? one : many}`] : []);
  return [
    ...n(r.possible_duplicates, 'possible duplicate', 'possible duplicates'),
    ...n(r.orphaned_duplicates, 'duplicate whose kept copy was removed', 'duplicates whose kept copy was removed'),
    ...n(r.changed_decisions, 'duplicate changed since you decided', 'duplicates changed since you decided'),
    ...n(r.uncategorized, 'uncategorized transaction', 'uncategorized transactions'),
    ...n(r.stale_banks, 'bank needs attention', 'banks need attention'),
  ];
}

export type DayTotals = { date: string; income_cents: number; expense_cents: number };

/** Income and expenses per day (profit and loss rows only), for the summary charts. */
export function dailyTotals(db: LedgerDb, from: string, to: string): Promise<DayTotals[]> {
  return db.all<DayTotals>(
    `SELECT t.date, SUM(${INCOME_OF}) AS income_cents, SUM(${EXPENSE_OF}) AS expense_cents
       ${TXN_FROM}
      WHERE ${INCLUDED} AND t.date >= ? AND t.date <= ?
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
const csvMoney = (cents: number) => `"${(cents / 100).toFixed(2)}"`;
const csvCents = (cents: number) => `"${cents}"`;

async function csvOf(db: LedgerDb, f: TxnFilter): Promise<{ csv: string; count: number }> {
  const rows = await transactions(db, { ...f, sort: 'date', descending: false, limit: 1_000_000 });
  const cats = new Map((await categories(db)).map((c) => [c.id, c]));
  const head = ['Date', 'Merchant', 'Description', 'Account', 'Amount', 'Category', 'Tax line', 'Business', 'Pending', 'Status'];
  const body = rows.map((r) => {
    const c = r.category_id == null ? null : cats.get(r.category_id);
    const status = r.duplicate_status === 'possible' ? 'Possible duplicate'
      : r.duplicate_status === 'confirmed_copy' || r.duplicate_status === 'orphaned' ? 'Duplicate'
      : r.pending ? 'Pending' : 'Posted';
    const account = r.account_mask ? `${r.account_name} · ${r.account_mask}` : r.account_name;
    return [csvText(r.date), csvText(r.merchant), csvText(r.description), csvText(account), csvMoney(-r.amount_cents),
      csvText(c?.name ?? null), csvText(c?.tax_line ?? null), csvText(r.is_business ? 'yes' : 'no'),
      csvText(r.pending ? 'yes' : 'no'), csvText(status)].join(',');
  });
  return { csv: [head.map(csvText).join(','), ...body].join('\r\n') + '\r\n', count: rows.length };
}

/** The report CSV's columns after the basic ones (1A.2a). Defined next to the policy so they can't drift. */
export const REPORT_CSV_COLUMNS = [
  'report_included', 'exclusion_reason', 'income_contribution', 'expense_contribution', 'currency_code', 'currency_state',
  'classification_source', 'duplicate_status', 'review_required', 'at_risk_income', 'at_risk_expense',
] as const;

/**
 * Report CSV for from..to: a header block with the report's totals, then every
 * row in the period, counted or not, with why. Contributions are exact signed
 * cents; summing them rebuilds the report. Currency columns are empty until 1B.5.
 */
export async function reportCsv(db: LedgerDb, from: string, to: string, now: Date = new Date()): Promise<{ csv: string; count: number }> {
  const p = await profitAndLoss(db, from, to, now);
  const rows = await db.all<{
    date: string; merchant: string | null; description: string | null; account_name: string; account_mask: string | null;
    amount_cents: number; category: string | null; tax_line: string | null; is_business: number; pending: number;
    included: number; reason: string; income: number; expense: number; source: string | null; dup: string;
    review: number; risk_income: number; risk_expense: number;
  }>(
    `SELECT t.date, t.merchant, t.description, a.name AS account_name, a.mask AS account_mask, t.amount_cents,
            c.name AS category, c.tax_line, t.is_business, t.pending,
            CASE WHEN ${INCLUDED} THEN 1 ELSE 0 END AS included,
            ${EXCLUSION_REASON} AS reason,
            CASE WHEN ${INCLUDED} THEN ${INCOME_OF} ELSE 0 END AS income,
            CASE WHEN ${INCLUDED} THEN ${EXPENSE_OF} ELSE 0 END AS expense,
            CASE WHEN t.category_id IS NULL AND t.category_source IS NULL THEN NULL ELSE COALESCE(t.category_source, 'legacy') END AS source,
            ${DUP_STATUS} AS dup,
            CASE WHEN (${NEEDS_CATEGORY}) OR (${DUPLICATE_QUESTION}) THEN 1 ELSE 0 END AS review,
            CASE WHEN ${AT_RISK} THEN ${INCOME_OF} ELSE 0 END AS risk_income,
            CASE WHEN ${AT_RISK} THEN ${EXPENSE_OF} ELSE 0 END AS risk_expense
       ${TXN_FROM}
      WHERE t.date >= ? AND t.date <= ?
      ORDER BY t.date, t.transaction_id`,
    from,
    to,
  );
  const block = [
    ['Report', `${from} to ${to}`],
    ['Headline income', csvMoney(p.income_cents)],
    ['Headline expenses', csvMoney(p.expense_cents)],
    ['Headline net', csvMoney(p.net_cents)],
    ['Possible duplicate income', csvMoney(p.at_risk.income_cents)],
    ['Possible duplicate expenses', csvMoney(p.at_risk.expense_cents)],
    ['Income including possible duplicates', csvMoney(p.including_at_risk.income_cents)],
    ['Expenses including possible duplicates', csvMoney(p.including_at_risk.expense_cents)],
    ['Provisional', p.provisional ? 'yes' : 'no'],
  ].map(([k, v]) => `${csvText(k)},${v.startsWith('"') ? v : csvText(v)}`);
  const head = ['Date', 'Merchant', 'Description', 'Account', 'Amount', 'Category', 'Tax line', 'Business', 'Pending', ...REPORT_CSV_COLUMNS];
  const body = rows.map((r) => {
    const account = r.account_mask ? `${r.account_name} · ${r.account_mask}` : r.account_name;
    return [
      csvText(r.date), csvText(r.merchant), csvText(r.description), csvText(account), csvMoney(-r.amount_cents),
      csvText(r.category), csvText(r.tax_line), csvText(r.is_business ? 'yes' : 'no'), csvText(r.pending ? 'yes' : 'no'),
      csvText(r.included ? 'yes' : 'no'), csvText(r.reason), csvCents(r.income), csvCents(r.expense), csvText(''), csvText(''),
      csvText(r.source), csvText(r.dup), csvText(r.review ? 'yes' : 'no'), csvCents(r.risk_income), csvCents(r.risk_expense),
    ].join(',');
  });
  return { csv: [...block, '', head.map(csvText).join(','), ...body].join('\r\n') + '\r\n', count: rows.length };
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
  last_attempt_at: string | null;
  last_success_at: string | null;
  accounts: number;
  transactions: number;
  account_list: BankAccount[];
};

export async function banks(db: LedgerDb): Promise<BankRow[]> {
  const rows = await db.all<Omit<BankRow, 'account_list'>>(
    `SELECT b.item_id, b.institution_name, b.linked_at, b.last_sync_at, b.last_error, b.last_attempt_at, b.last_success_at,
            (SELECT COUNT(*) FROM accounts a WHERE a.item_id = b.item_id) AS accounts,
            (SELECT COUNT(*) FROM transactions t JOIN accounts a ON a.account_id = t.account_id WHERE a.item_id = b.item_id) AS transactions
       FROM bank_items b ORDER BY b.linked_at`,
  );
  const accts = await db.all<BankAccount & { item_id: string }>('SELECT account_id, item_id, name, mask, type, subtype FROM accounts ORDER BY name, mask');
  return rows.map((r) => ({ ...r, account_list: accts.filter((a) => a.item_id === r.item_id) }));
}

/** When any bank last synced on this device (SQLite UTC time), or null. */
export async function lastSynced(db: LedgerDb): Promise<string | null> {
  const r = await db.get<{ t: string | null }>('SELECT MAX(last_success_at) AS t FROM bank_items');
  return r?.t ?? null;
}

// ---- per-bank freshness (1A.6) ---------------------------------------------------

export type Freshness = {
  total: number;
  /** Banks with a successful sync in the last STALE_DAYS days. */
  updated: number;
  needsAttention: { item_id: string; institution_name: string | null; last_success_at: string | null; last_error: string | null }[];
};

/** SQLite's datetime('now') text (UTC, "YYYY-MM-DD HH:MM:SS") as a Date. */
const sqliteTime = (t: string) => new Date(t.replace(' ', 'T') + 'Z');

/** Which banks are current. One bank syncing never makes another look current. */
export async function freshness(db: LedgerDb, now: Date = new Date()): Promise<Freshness> {
  const rows = await db.all<{ item_id: string; institution_name: string | null; last_success_at: string | null; last_error: string | null }>(
    'SELECT item_id, institution_name, last_success_at, last_error FROM bank_items ORDER BY linked_at');
  const limit = now.getTime() - STALE_DAYS * 86_400_000;
  const needsAttention = rows.filter((b) => !b.last_success_at || sqliteTime(b.last_success_at).getTime() < limit);
  return { total: rows.length, updated: rows.length - needsAttention.length, needsAttention };
}

/** "2 of 3 banks updated · 1 needs attention", for the ledger header on both apps. */
export function freshnessText(f: Freshness): string {
  if (!f.total) return 'No banks linked';
  const base = `${f.updated} of ${f.total} bank${f.total === 1 ? '' : 's'} updated`;
  const n = f.needsAttention.length;
  return n ? `${base} · ${n} need${n === 1 ? 's' : ''} attention` : base;
}

// ---- account identity (1A.1) ------------------------------------------------------

export type AccountSide = {
  account_id: string; item_id: string; institution_name: string | null; name: string; mask: string | null;
  first_date: string | null; last_date: string | null; transactions: number;
};
export type AccountSuggestion = { a: AccountSide; b: AccountSide; matching_rows: number };

/**
 * "Card · 0916 may be linked twice": two accounts on different links with the same
 * name and last 4 digits at the same bank (same institution id, or the same bank
 * name where a link has no id). A suggestion only: nothing is merged until you
 * answer. Plaid says masks can repeat, so this is never proof.
 */
export async function accountSuggestions(db: LedgerDb): Promise<AccountSuggestion[]> {
  const pairs = await db.all<{ a: string; b: string }>(
    `SELECT x.account_id AS a, y.account_id AS b
       FROM accounts x JOIN accounts y ON x.account_id < y.account_id
       JOIN bank_items bx ON bx.item_id = x.item_id
       JOIN bank_items by ON by.item_id = y.item_id
      WHERE x.item_id <> y.item_id
        AND x.name = y.name AND COALESCE(x.mask, '') = COALESCE(y.mask, '')
        AND COALESCE(x.ledger_account_id, -1) <> COALESCE(y.ledger_account_id, -2)
        AND CASE WHEN bx.institution_id IS NOT NULL AND by.institution_id IS NOT NULL
                 THEN bx.institution_id = by.institution_id
                 ELSE lower(COALESCE(bx.institution_name, '')) = lower(COALESCE(by.institution_name, '')) END
        AND NOT EXISTS (SELECT 1 FROM account_identity_decisions k WHERE k.plaid_account_a = x.account_id AND k.plaid_account_b = y.account_id)
        AND NOT ${DIFFERENT_BETWEEN('x.ledger_account_id', 'y.ledger_account_id')}
      ORDER BY x.name, x.mask`);
  const side = (id: string) => db.get<AccountSide>(
    `SELECT a.account_id, a.item_id, b.institution_name, a.name, a.mask,
            (SELECT MIN(date) FROM transactions WHERE account_id = a.account_id) AS first_date,
            (SELECT MAX(date) FROM transactions WHERE account_id = a.account_id) AS last_date,
            (SELECT COUNT(*) FROM transactions WHERE account_id = a.account_id) AS transactions
       FROM accounts a JOIN bank_items b ON b.item_id = a.item_id WHERE a.account_id = ?`, id) as Promise<AccountSide>;
  const out: AccountSuggestion[] = [];
  for (const p of pairs) {
    // One-to-one: two identical rows on each side are two matches, not four.
    const m = await db.get<{ n: number | null }>(
      `SELECT SUM(MIN(na, nb)) AS n FROM (
         SELECT SUM(account_id = ?) AS na, SUM(account_id = ?) AS nb FROM transactions WHERE account_id IN (?, ?)
          GROUP BY date, amount_cents, pending, COALESCE(merchant, ''), COALESCE(description, ''))`, p.a, p.b, p.a, p.b);
    out.push({ a: await side(p.a), b: await side(p.b), matching_rows: m?.n ?? 0 });
  }
  return out;
}

/** You said some account in one permanent account is different from some account in the other. */
const DIFFERENT_BETWEEN = (ga: string, gb: string) => `EXISTS (
  SELECT 1 FROM account_identity_decisions k
    JOIN accounts p ON p.account_id = k.plaid_account_a JOIN accounts q ON q.account_id = k.plaid_account_b
   WHERE k.decision = 'different'
     AND ((p.ledger_account_id = ${ga} AND q.ledger_account_id = ${gb}) OR (p.ledger_account_id = ${gb} AND q.ledger_account_id = ${ga})))`;

async function differentBetween(db: LedgerDb, a: number, b: number): Promise<boolean> {
  return !!(await db.get<{ n: number }>(`SELECT 1 AS n WHERE ${DIFFERENT_BETWEEN('?', '?')}`, a, b, b, a));
}

type AccountMergeHook = (db: LedgerDb, change: { from_ledger_account_id: number; to_ledger_account_id: number; reversed: boolean }) => Promise<void>;
const accountMergeHooks: AccountMergeHook[] = [];
/**
 * Later plans (profiles, goals, Payday) register here. Hooks run inside the same
 * transaction as the merge or its reversal, so their records move with it.
 */
export function onAccountMerge(hook: AccountMergeHook) {
  accountMergeHooks.push(hook);
}

/**
 * Your answer to a suggestion. same: b's permanent account becomes a's, so their
 * rows are matched as duplicates; the previous identity is kept for a reversal.
 * different: remembered through later syncs. Changing a same to different reverses it.
 */
export function decideAccounts(db: LedgerDb, accountA: string, accountB: string, decision: 'same' | 'different'): Promise<void> {
  const [a, b] = accountA < accountB ? [accountA, accountB] : [accountB, accountA];
  return serialized(() => db.transaction(async () => {
    const la = await db.get<{ id: number }>('SELECT ledger_account_id AS id FROM accounts WHERE account_id = ?', a);
    const lb = await db.get<{ id: number }>('SELECT ledger_account_id AS id FROM accounts WHERE account_id = ?', b);
    if (!la || !lb) throw new Error('Account not found.');
    const prev = await db.get<{ decision: string; prev_ledger_account_id: number | null; moved_accounts: string | null }>(
      'SELECT decision, prev_ledger_account_id, moved_accounts FROM account_identity_decisions WHERE plaid_account_a = ? AND plaid_account_b = ?', a, b);
    let prevId = prev?.prev_ledger_account_id ?? null;
    let moved: string[] = prev?.moved_accounts ? JSON.parse(prev.moved_accounts) : [];
    if (decision === 'same' && prev?.decision !== 'same') {
      if (la.id !== lb.id && await differentBetween(db, la.id, lb.id)) {
        throw new Error('You said one of these accounts is different from the other. Change that answer first.');
      }
      // b's whole group joins a's, so earlier answers about either group still hold.
      prevId = lb.id;
      moved = await moveLedgerGroup(db, lb.id, la.id);
    }
    if (decision === 'different' && prev?.decision === 'same' && prevId != null && moved.length) {
      // Move exactly the accounts this answer moved back to their own permanent account.
      const now = await db.get<{ id: number }>('SELECT ledger_account_id AS id FROM accounts WHERE account_id = ?', moved[0]);
      await db.run(
        `UPDATE accounts SET ledger_account_id = ? WHERE account_id IN (SELECT value FROM json_each(?))`, prevId, JSON.stringify(moved));
      for (const h of accountMergeHooks) await h(db, { from_ledger_account_id: now?.id ?? la.id, to_ledger_account_id: prevId, reversed: true });
      moved = [];
    }
    await db.run(
      `INSERT INTO account_identity_decisions (plaid_account_a, plaid_account_b, decision, prev_ledger_account_id, moved_accounts)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(plaid_account_a, plaid_account_b) DO UPDATE SET decision = excluded.decision, decided_at = datetime('now'),
         prev_ledger_account_id = excluded.prev_ledger_account_id, moved_accounts = excluded.moved_accounts`,
      a, b, decision, prevId, JSON.stringify(moved));
    await markDuplicates(db);
  }));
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
      const gone = await db.all<{ transaction_id: string }>(
        'SELECT transaction_id FROM transactions WHERE account_id IN (SELECT account_id FROM accounts WHERE item_id = ?)', item_id);
      for (const g of gone) await markOrphaned(db, g.transaction_id);
      await db.run('DELETE FROM transactions WHERE account_id IN (SELECT account_id FROM accounts WHERE item_id = ?)', item_id);
      await db.run('DELETE FROM accounts WHERE item_id = ?', item_id);
      await db.run('DELETE FROM bank_items WHERE item_id = ?', item_id);
      await markDuplicates(db); // a copy kept by the removed bank hands over to the survivor
    });
  });
}
