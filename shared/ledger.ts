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
  /** Plaid's own category guess, e.g. { primary: 'TRAVEL', detailed: 'TRAVEL_FLIGHTS' }. */
  personal_finance_category?: { primary: string | null; detailed: string | null } | null;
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
  note             TEXT,
  plaid_primary    TEXT,
  plaid_detailed   TEXT,
  duplicate_of     TEXT,               -- set when this row repeats another one
  not_duplicate    INTEGER NOT NULL DEFAULT 0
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
  category_id: number | null;
  is_business: number;
  duplicate_of: string | null;
};

export type TxnSort = 'date' | 'description' | 'category' | 'amount';

export type TxnFilter = {
  search?: string;
  uncategorizedOnly?: boolean;
  /** A category id, or 'none' for uncategorized. */
  category?: number | 'none' | null;
  showDuplicates?: boolean;
  sort?: TxnSort;
  descending?: boolean;
  from?: string; // YYYY-MM-DD, inclusive
  to?: string; // YYYY-MM-DD, inclusive
  limit?: number;
};

export function transactions(db: LedgerDb, f: TxnFilter = {}): Promise<TxnRow[]> {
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
  if (!f.showDuplicates) where.push('t.duplicate_of IS NULL');
  if (f.from) {
    where.push('t.date >= ?');
    params.push(f.from);
  }
  if (f.to) {
    where.push('t.date <= ?');
    params.push(f.to);
  }
  params.push(f.limit ?? 1000);
  const dir = (f.descending ?? f.sort === undefined) ? 'DESC' : 'ASC';
  const order = {
    date: `t.date ${dir}`,
    description: `lower(COALESCE(t.merchant, t.description, '')) ${dir}, t.date DESC`,
    // Uncategorized always last.
    category: `c.name IS NULL, lower(c.name) ${dir}, t.date DESC`,
    amount: `t.amount_cents ${dir === 'DESC' ? 'ASC' : 'DESC'}, t.date DESC`, // amount shown is money in, so flip
  }[f.sort ?? 'date'];
  return db.all<TxnRow>(
    `SELECT t.transaction_id, t.date, t.amount_cents, t.merchant, t.description, t.pending,
            t.category_id, t.is_business, t.duplicate_of, a.name AS account_name
       FROM transactions t JOIN accounts a ON a.account_id = t.account_id
       LEFT JOIN categories c ON c.id = t.category_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY ${order}, t.transaction_id LIMIT ?`,
    ...params,
  );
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
        for (const t of r.removed) {
          await db.run('DELETE FROM transactions WHERE transaction_id = ?', t.transaction_id);
        }
        changes += r.added.length + r.modified.length + r.removed.length;
      }
      await db.run('UPDATE bank_items SET sync_cursor = ? WHERE item_id = ?', cursor, item_id);
      await markDuplicates(db);
      await applyRules(db);
      await applyPlaidCategories(db);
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
export async function prepareLedger(db: LedgerDb) {
  const cols = await db.all<{ name: string }>('PRAGMA table_info(transactions)');
  const have = new Set(cols.map((c) => c.name));
  if (!have.has('plaid_primary')) await db.exec('ALTER TABLE transactions ADD COLUMN plaid_primary TEXT');
  if (!have.has('plaid_detailed')) await db.exec('ALTER TABLE transactions ADD COLUMN plaid_detailed TEXT');
  if (!have.has('duplicate_of')) {
    await db.exec('ALTER TABLE transactions ADD COLUMN duplicate_of TEXT');
    await db.exec('ALTER TABLE transactions ADD COLUMN not_duplicate INTEGER NOT NULL DEFAULT 0');
  }
  await markDuplicates(db);
  await seedCategories(db);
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
  await db.run('UPDATE transactions SET category_id = ? WHERE transaction_id = ?', category_id, transaction_id);
}

/** Business transactions count in reports; personal ones are kept but left out. */
export async function setBusiness(db: LedgerDb, transaction_id: string, isBusiness: boolean) {
  await db.run('UPDATE transactions SET is_business = ? WHERE transaction_id = ?', isBusiness ? 1 : 0, transaction_id);
}

// ---- auto-categorize rules ----------------------------------------------------

// A rule matches when its text appears (case ignored) in the transaction's
// merchant or description. match_field is stored for later use; today both
// fields are always searched. Higher priority wins, then the newest rule.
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
  const before = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions WHERE category_id IS NULL');
  await db.run(
    `UPDATE transactions SET category_id = (
        SELECT r.category_id FROM rules r
         WHERE instr(lower(COALESCE(transactions.merchant, '') || ' ' || COALESCE(transactions.description, '')),
                     lower(r.match_text)) > 0
         ORDER BY r.priority DESC, r.id DESC LIMIT 1)
      WHERE category_id IS NULL`,
  );
  const after = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions WHERE category_id IS NULL');
  return (before?.n ?? 0) - (after?.n ?? 0);
}

// ---- duplicates ----------------------------------------------------------------

/**
 * Marks rows that repeat another row: same bank, same account (by name and last 4
 * digits, so linking a bank twice is caught too), same date, amount, merchant,
 * description and pending state. One copy is kept (the one already kept, else
 * one with a category); the others point at it. Rows you marked "Not a duplicate" are left alone.
 * Duplicates are hidden from the list and left out of reports and CSV.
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
         PARTITION BY COALESCE(b.institution_name, b.item_id), a.name, COALESCE(a.mask, ''), t.date, t.amount_cents,
                      COALESCE(t.merchant, ''), COALESCE(t.description, ''), t.pending
         ORDER BY t.duplicate_of IS NOT NULL, t.category_id IS NULL, t.transaction_id)
     )
     UPDATE transactions
        SET duplicate_of = (SELECT CASE WHEN n > 1 THEN keep END FROM ranked WHERE ranked.transaction_id = transactions.transaction_id)
      WHERE not_duplicate = 0`,
  );
  const r = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions WHERE duplicate_of IS NOT NULL');
  return r?.n ?? 0;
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
    await db.run('UPDATE transactions SET category_id = ? WHERE transaction_id = ? AND category_id IS NULL', c.id, r.transaction_id);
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
};

/** Profit and loss for business transactions dated from..to (inclusive). Pending ones are left out. */
export async function profitAndLoss(db: LedgerDb, from: string, to: string): Promise<Pnl> {
  const lines = await db.all<{ category_id: number; name: string; kind: CategoryKind; out_cents: number; count: number }>(
    `SELECT c.id AS category_id, c.name, c.kind, SUM(t.amount_cents) AS out_cents, COUNT(*) AS count
       FROM transactions t JOIN categories c ON c.id = t.category_id
      WHERE t.is_business = 1 AND t.pending = 0 AND t.duplicate_of IS NULL AND t.date >= ? AND t.date <= ? AND c.kind IN ('income', 'expense')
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
      WHERE is_business = 1 AND pending = 0 AND duplicate_of IS NULL AND category_id IS NULL AND date >= ? AND date <= ?`,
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
  };
}

/** CSV of every transaction dated from..to, for an accountant or a spreadsheet. */
export async function transactionsCsv(db: LedgerDb, from: string, to: string): Promise<string> {
  const rows = await db.all<{
    date: string; merchant: string | null; description: string | null; account: string;
    amount_cents: number; category: string | null; tax_line: string | null; is_business: number; pending: number;
  }>(
    `SELECT t.date, t.merchant, t.description, a.name AS account, t.amount_cents,
            c.name AS category, c.tax_line, t.is_business, t.pending
       FROM transactions t JOIN accounts a ON a.account_id = t.account_id
       LEFT JOIN categories c ON c.id = t.category_id
      WHERE t.date >= ? AND t.date <= ? AND t.duplicate_of IS NULL
      ORDER BY t.date, t.transaction_id`,
    from,
    to,
  );
  // Quote everything; neutralize spreadsheet formulas in bank-supplied text.
  const text = (v: string | null) => {
    const s = v ?? '';
    return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
  };
  const money = (cents: number) => `"${(cents / 100).toFixed(2)}"`;
  const head = ['Date', 'Merchant', 'Description', 'Account', 'Amount', 'Category', 'Tax line', 'Business', 'Pending'];
  const body = rows.map((r) =>
    [text(r.date), text(r.merchant), text(r.description), text(r.account), money(-r.amount_cents), text(r.category),
     text(r.tax_line), text(r.is_business ? 'yes' : 'no'), text(r.pending ? 'yes' : 'no')].join(','),
  );
  return [head.map(text).join(','), ...body].join('\r\n') + '\r\n';
}

// ---- linked banks --------------------------------------------------------------

export type BankRow = { item_id: string; institution_name: string | null; linked_at: string; accounts: number; transactions: number };

export function banks(db: LedgerDb): Promise<BankRow[]> {
  return db.all<BankRow>(
    `SELECT b.item_id, b.institution_name, b.linked_at,
            (SELECT COUNT(*) FROM accounts a WHERE a.item_id = b.item_id) AS accounts,
            (SELECT COUNT(*) FROM transactions t JOIN accounts a ON a.account_id = t.account_id WHERE a.item_id = b.item_id) AS transactions
       FROM bank_items b ORDER BY b.linked_at`,
  );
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
