// Ledger versions for Windows. Every release that changes stored data adds a
// migration here and runs through the Phase 0 upgrade (./safe-upgrade.ts).
//
// Migrations are FROZEN: each one carries its own copy of the schema, columns
// and rows it writes, as they were when it shipped. Never edit a shipped
// migration or point it at shared constants that can change; add a new one.
import { createHash } from 'node:crypto';
import type { Migration } from './safe-upgrade';

/** The ledger schema exactly as desktop 0.7.2 shipped it (shared/ledger.ts at a3c76f5). */
export const SCHEMA_V1 = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS bank_items (
  item_id          TEXT PRIMARY KEY,
  institution_name TEXT,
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

/** Tables added in version 3 (1A), exactly as they shipped. */
const SCHEMA_V3_ADDITIONS = `
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  display_name       TEXT,
  origin_account_id  TEXT UNIQUE,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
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
  decided_key           TEXT,
  decided_other_key     TEXT,
  source                TEXT NOT NULL CHECK (source IN ('you', 'legacy')),
  superseded_at         TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dup_decision_active ON duplicate_decisions(transaction_id) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_dup_decision_other ON duplicate_decisions(other_transaction_id);

CREATE TABLE IF NOT EXISTS ledger_meta (
  key    TEXT PRIMARY KEY,
  value  TEXT
);
`;

/** Columns that databases from before 0.7.2 may lack, as 0.7.2 added them on open. */
const COLUMNS_V1: [table: string, column: string, type: string][] = [
  ['transactions', 'plaid_primary', 'TEXT'],
  ['transactions', 'plaid_detailed', 'TEXT'],
  ['transactions', 'duplicate_of', 'TEXT'],
  ['transactions', 'not_duplicate', 'INTEGER NOT NULL DEFAULT 0'],
  ['transactions', 'duplicate_confirmed', 'INTEGER NOT NULL DEFAULT 0'],
  ['transactions', 'category_source', 'TEXT'],
  ['bank_items', 'last_sync_at', 'TEXT'],
  ['bank_items', 'last_error', 'TEXT'],
];

/** The starter categories as 0.7.2 seeded them. */
const STARTER_CATEGORIES_V2: { name: string; kind: string; tax_line: string | null }[] = [] = [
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

/** Version 4 (1B) tables, frozen as shipped. */
const SCHEMA_V4_TABLES = `
-- 1B.1: a historical review of one account's use, kept so it can be undone.
CREATE TABLE IF NOT EXISTS use_reviews (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id    TEXT NOT NULL,
  date_from     TEXT NOT NULL,
  date_to       TEXT NOT NULL,
  target        TEXT NOT NULL CHECK (target IN ('business', 'personal', 'undecided')),
  include_mine  INTEGER NOT NULL DEFAULT 0,
  rows_changed  INTEGER NOT NULL DEFAULT 0,
  applied_at    TEXT NOT NULL DEFAULT (datetime('now')),
  undone_at     TEXT
);
CREATE TABLE IF NOT EXISTS use_review_rows (
  review_id       INTEGER NOT NULL REFERENCES use_reviews(id) ON DELETE CASCADE,
  transaction_id  TEXT NOT NULL,
  old_use         TEXT NOT NULL,
  old_source      TEXT,
  old_decided_at  TEXT,
  PRIMARY KEY (review_id, transaction_id)
);

-- 1B.2: transfer pairs. Suggestions and rejections can overlap; only confirmed pairs are exclusive.
CREATE TABLE IF NOT EXISTS transfer_links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  out_id      TEXT NOT NULL,
  in_id       TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('suggested', 'confirmed', 'rejected', 'needs_review')),
  evidence    TEXT,
  decided_at  TEXT,
  source      TEXT,
  -- Both rows as they were when confirmed, and their categories before, for a change or an undo.
  out_amount_cents INTEGER, in_amount_cents INTEGER, out_date TEXT, in_date TEXT,
  out_prev_category_id INTEGER, out_prev_category_source TEXT,
  in_prev_category_id INTEGER, in_prev_category_source TEXT,
  UNIQUE (out_id, in_id)
);
CREATE INDEX IF NOT EXISTS idx_transfer_in ON transfer_links(in_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_out_confirmed ON transfer_links(out_id) WHERE status = 'confirmed';
CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_in_confirmed ON transfer_links(in_id) WHERE status = 'confirmed';
CREATE TRIGGER IF NOT EXISTS transfer_confirm_once_insert BEFORE INSERT ON transfer_links WHEN NEW.status = 'confirmed'
BEGIN
  SELECT RAISE(ABORT, 'already in a confirmed transfer') WHERE EXISTS (
    SELECT 1 FROM transfer_links x WHERE x.status = 'confirmed'
       AND (x.out_id IN (NEW.out_id, NEW.in_id) OR x.in_id IN (NEW.out_id, NEW.in_id)));
END;
CREATE TRIGGER IF NOT EXISTS transfer_confirm_once_update BEFORE UPDATE OF status ON transfer_links WHEN NEW.status = 'confirmed'
BEGIN
  SELECT RAISE(ABORT, 'already in a confirmed transfer') WHERE EXISTS (
    SELECT 1 FROM transfer_links x WHERE x.status = 'confirmed' AND x.id <> NEW.id
       AND (x.out_id IN (NEW.out_id, NEW.in_id) OR x.in_id IN (NEW.out_id, NEW.in_id)));
END;

-- 1B.3: refunds linked to the purchase they return. Confirmed links never exceed the purchase.
CREATE TABLE IF NOT EXISTS refund_links (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  refund_id      TEXT NOT NULL,
  purchase_id    TEXT NOT NULL,      -- '' for a flag with no purchase to suggest
  amount_cents   INTEGER NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('suggested', 'confirmed', 'rejected', 'needs_review')),
  -- Why a flag needs you: too_large, income_merchant, income_category, changed.
  reason         TEXT,
  decided_at     TEXT,
  prev_category_id INTEGER,
  prev_category_source TEXT,
  purchase_amount_cents INTEGER,
  UNIQUE (refund_id, purchase_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_refund_confirmed ON refund_links(refund_id) WHERE status = 'confirmed';

-- 1B.5: what Foxrain reported before the currency check, per month (YYYY-MM) and year (YYYY).
CREATE TABLE IF NOT EXISTS report_reference (
  period         TEXT PRIMARY KEY,
  income_cents   INTEGER NOT NULL,
  expense_cents  INTEGER NOT NULL,
  net_cents      INTEGER NOT NULL,
  app_version    TEXT NOT NULL,
  captured_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
-- 1B.5: rows and totals waiting for the currency check, by year and bank, captured in the upgrade.
CREATE TABLE IF NOT EXISTS currency_assessment (
  year              TEXT NOT NULL,
  item_id           TEXT NOT NULL,
  institution_name  TEXT,
  linked            INTEGER NOT NULL,
  rows              INTEGER NOT NULL,
  income_cents      INTEGER NOT NULL,
  expense_cents     INTEGER NOT NULL,
  captured_at       TEXT NOT NULL DEFAULT (datetime('now')),
  seen_at           TEXT,
  PRIMARY KEY (year, item_id)
);
CREATE INDEX IF NOT EXISTS idx_txn_amount ON transactions(amount_cents);
`;

/** 1B.5: what the 1A policy reported, per month and year, as reference figures. Frozen. */
const REFERENCE_V4 = `
INSERT OR IGNORE INTO report_reference (period, income_cents, expense_cents, net_cents, app_version)
SELECT p, SUM(inc), SUM(exp), SUM(inc) - SUM(exp), '0.9.0 or earlier' FROM (
  SELECT substr(t.date, 1, 7) AS p, CASE WHEN c.kind = 'income' THEN -t.amount_cents ELSE 0 END AS inc,
         CASE WHEN c.kind = 'expense' THEN t.amount_cents ELSE 0 END AS exp
    FROM transactions t JOIN categories c ON c.id = t.category_id
    LEFT JOIN duplicate_decisions d ON d.transaction_id = t.transaction_id AND d.superseded_at IS NULL
   WHERE t.is_business = 1 AND t.pending = 0 AND c.kind IN ('income', 'expense')
     AND ((COALESCE(d.verdict, '') = '' AND t.duplicate_of IS NULL) OR COALESCE(d.verdict, '') = 'both_real')
  UNION ALL
  SELECT substr(t.date, 1, 4), CASE WHEN c.kind = 'income' THEN -t.amount_cents ELSE 0 END,
         CASE WHEN c.kind = 'expense' THEN t.amount_cents ELSE 0 END
    FROM transactions t JOIN categories c ON c.id = t.category_id
    LEFT JOIN duplicate_decisions d ON d.transaction_id = t.transaction_id AND d.superseded_at IS NULL
   WHERE t.is_business = 1 AND t.pending = 0 AND c.kind IN ('income', 'expense')
     AND ((COALESCE(d.verdict, '') = '' AND t.duplicate_of IS NULL) OR COALESCE(d.verdict, '') = 'both_real')
) GROUP BY p`;

/** 1B.5: the currency check summary by year and bank. Frozen. */
const ASSESSMENT_V4 = `
INSERT OR IGNORE INTO currency_assessment (year, item_id, institution_name, linked, rows, income_cents, expense_cents)
SELECT substr(t.date, 1, 4), b.item_id, b.institution_name,
       CASE WHEN COALESCE(b.last_error, '') LIKE '%unknown item%' THEN 0 ELSE 1 END, COUNT(*),
       SUM(CASE WHEN c.kind = 'income' AND t.is_business = 1 AND t.pending = 0 THEN -t.amount_cents ELSE 0 END),
       SUM(CASE WHEN c.kind = 'expense' AND t.is_business = 1 AND t.pending = 0 THEN t.amount_cents ELSE 0 END)
  FROM transactions t JOIN accounts a ON a.account_id = t.account_id JOIN bank_items b ON b.item_id = a.item_id
  LEFT JOIN categories c ON c.id = t.category_id
 GROUP BY substr(t.date, 1, 4), b.item_id`;

/** 1B.2: the one-time pass that creates transfer suggestions only. Frozen. */
const TRANSFER_SUGGEST_V4 = `
INSERT OR IGNORE INTO transfer_links (out_id, in_id, status, evidence, source)
SELECT o.transaction_id, i.transaction_id, 'suggested', ev, 'foxrain' FROM (
  SELECT o.transaction_id AS oid, i.transaction_id AS iid, TRIM(
    CASE WHEN o.plaid_primary IN ('TRANSFER_OUT', 'TRANSFER_IN') OR i.plaid_primary IN ('TRANSFER_OUT', 'TRANSFER_IN')
           OR COALESCE(o.plaid_detailed, '') LIKE '%CREDIT_CARD_PAYMENT%' OR COALESCE(i.plaid_detailed, '') LIKE '%CREDIT_CARD_PAYMENT%'
         THEN 'bank_says_transfer ' ELSE '' END ||
    CASE WHEN (length(COALESCE(ia.mask, '')) >= 4 AND (COALESCE(o.description, '') || ' ' || COALESCE(o.merchant, '')) LIKE '%' || ia.mask || '%')
           OR (length(COALESCE(oa.mask, '')) >= 4 AND (COALESCE(i.description, '') || ' ' || COALESCE(i.merchant, '')) LIKE '%' || oa.mask || '%')
           OR (length(ia.name) >= 4 AND COALESCE(o.description, '') LIKE '%' || ia.name || '%')
           OR (length(oa.name) >= 4 AND COALESCE(i.description, '') LIKE '%' || oa.name || '%')
         THEN 'mentions_account ' ELSE '' END ||
    CASE WHEN COALESCE(ia.type, '') = 'credit' AND COALESCE(oa.type, '') <> 'credit'
           AND (upper(COALESCE(i.description, '') || ' ' || COALESCE(o.description, '')) LIKE '%PAYMENT%'
             OR upper(COALESCE(i.description, '') || ' ' || COALESCE(o.description, '')) LIKE '%AUTOPAY%'
             OR upper(COALESCE(i.description, '') || ' ' || COALESCE(o.description, '')) LIKE '%PYMT%')
         THEN 'card_payment' ELSE '' END) AS ev
    FROM transactions o
    JOIN accounts oa ON oa.account_id = o.account_id
    JOIN transactions i ON i.amount_cents = -o.amount_cents AND i.account_id <> o.account_id
    JOIN accounts ia ON ia.account_id = i.account_id
    LEFT JOIN duplicate_decisions od ON od.transaction_id = o.transaction_id AND od.superseded_at IS NULL
    LEFT JOIN duplicate_decisions idd ON idd.transaction_id = i.transaction_id AND idd.superseded_at IS NULL
   WHERE o.amount_cents > 0 AND o.pending = 0 AND i.pending = 0
     AND abs(julianday(o.date) - julianday(i.date)) <= 5
     AND COALESCE(oa.ledger_account_id, -1) <> COALESCE(ia.ledger_account_id, -2)
     AND ((COALESCE(od.verdict, '') = '' AND o.duplicate_of IS NULL) OR COALESCE(od.verdict, '') = 'both_real') AND ((COALESCE(idd.verdict, '') = '' AND i.duplicate_of IS NULL) OR COALESCE(idd.verdict, '') = 'both_real')
     AND COALESCE(o.category_source, '') <> 'you' AND COALESCE(i.category_source, '') <> 'you'
     AND NOT EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed'
                      AND (k.out_id IN (o.transaction_id, i.transaction_id) OR k.in_id IN (o.transaction_id, i.transaction_id)))
) x JOIN transactions o ON o.transaction_id = x.oid JOIN transactions i ON i.transaction_id = x.iid
WHERE x.ev <> ''`;

export const MIGRATIONS: Migration[] = [
  {
    // Version 1 (shipped in 0.8.0): the 0.7.2 ledger, made explicit. Older
    // databases get the tables and columns that 0.7.2 added on open; no rows change.
    to: 1,
    up: (db) => {
      db.exec(SCHEMA_V1);
      for (const [table, column, type] of COLUMNS_V1) {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
        if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      }
    },
  },
  {
    // Version 2 (0.8.1): the starter categories are written here, inside the
    // protected upgrade, instead of on every open. Only an empty categories
    // table is filled; any existing categories are left exactly as they are.
    to: 2,
    fillsEmpty: ['categories'],
    up: (db) => {
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM categories').get() as { n: number };
      if (n > 0) return;
      const insert = db.prepare('INSERT INTO categories (name, kind, tax_line) VALUES (?, ?, ?)');
      for (const c of STARTER_CATEGORIES_V2) insert.run(c.name, c.kind, c.tax_line);
    },
    check: (db) => {
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM categories').get() as { n: number };
      if (n === 0) throw new Error('no categories after version 2');
    },
  },
  {
    // Version 3 (1A): account identity, kept duplicate decisions, per-bank freshness.
    // New tables and columns only; no existing value changes. duplicate_of, the
    // matcher's suggestion, is rebuilt by account identity right after the verified
    // upgrade (rebuildSuggestions), so the first report already uses it.
    // Edited before release (audit of 1A, findings 2 and 3): 0.9.0 never shipped.
    to: 3,
    up: (db) => {
      db.exec(SCHEMA_V3_ADDITIONS);
      const addColumn = (table: string, column: string, type: string) => {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
        if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      };
      addColumn('bank_items', 'institution_id', 'TEXT');
      addColumn('bank_items', 'last_attempt_at', 'TEXT');
      addColumn('bank_items', 'last_success_at', 'TEXT');
      addColumn('accounts', 'ledger_account_id', 'INTEGER REFERENCES ledger_accounts(id)');
      addColumn('accounts', 'persistent_account_id', 'TEXT');

      db.exec(`
        INSERT OR IGNORE INTO ledger_accounts (display_name, origin_account_id) SELECT name, account_id FROM accounts;
        UPDATE accounts SET ledger_account_id = (SELECT id FROM ledger_accounts WHERE origin_account_id = accounts.account_id);
        UPDATE bank_items SET last_success_at = last_sync_at;
        INSERT INTO duplicate_decisions (transaction_id, other_transaction_id, verdict, state, decided_at, decided_amount_cents, decided_description, source)
          SELECT transaction_id, NULL, 'both_real', 'active', NULL, amount_cents, description, 'legacy'
            FROM transactions WHERE not_duplicate = 1;
        INSERT INTO duplicate_decisions (transaction_id, other_transaction_id, verdict, state, decided_at, decided_amount_cents, decided_description, source)
          SELECT transaction_id, duplicate_of, 'copy', 'active', NULL, amount_cents, description, 'legacy'
            FROM transactions WHERE duplicate_confirmed = 1 AND duplicate_of IS NOT NULL AND not_duplicate = 0;
        UPDATE duplicate_decisions SET
          decided_other_amount_cents = (SELECT amount_cents FROM transactions o WHERE o.transaction_id = duplicate_decisions.other_transaction_id),
          decided_other_description = (SELECT description FROM transactions o WHERE o.transaction_id = duplicate_decisions.other_transaction_id)
         WHERE other_transaction_id IS NOT NULL;
        UPDATE duplicate_decisions SET
          decided_key = (SELECT x.date || '|' || x.amount_cents || '|' || COALESCE(x.merchant, '') || '|' || COALESCE(x.description, '') || '|' || x.pending
                           FROM transactions x WHERE x.transaction_id = duplicate_decisions.transaction_id),
          decided_other_key = (SELECT x.date || '|' || x.amount_cents || '|' || COALESCE(x.merchant, '') || '|' || COALESCE(x.description, '') || '|' || x.pending
                           FROM transactions x WHERE x.transaction_id = duplicate_decisions.other_transaction_id);
        -- The matcher's suggestions are rebuilt on the first writable open, before the first report.
        INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('rebuild_suggestions', '1');
      `);

      // Every decision from before 0.9 is carried over (counted before duplicate_of is recomputed).
      const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      if (n("SELECT COUNT(*) AS n FROM duplicate_decisions WHERE source = 'legacy' AND verdict = 'both_real'")
          !== n('SELECT COUNT(*) AS n FROM transactions WHERE not_duplicate = 1')) throw new Error('a Keep both decision was not carried over');
      if (n("SELECT COUNT(*) AS n FROM duplicate_decisions WHERE source = 'legacy' AND verdict = 'copy'")
          !== n('SELECT COUNT(*) AS n FROM transactions WHERE duplicate_confirmed = 1 AND duplicate_of IS NOT NULL AND not_duplicate = 0'))
        throw new Error('a confirmed duplicate was not carried over');

    },
    check: (db) => {
      const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      if (n('SELECT COUNT(*) AS n FROM accounts WHERE ledger_account_id IS NULL') > 0) throw new Error('an account has no permanent identity');
      if (n("SELECT COUNT(*) AS n FROM duplicate_decisions WHERE superseded_at IS NOT NULL") > 0) throw new Error('an upgrade decision was superseded');
    },
  },
  {
    // Version 4 (1B): use with three states, account defaults, transfer and refund
    // links, currency states, and what was reported before the currency check.
    // New columns and tables only; no existing value changes.
    to: 4,
    up: (db) => {
      const addColumn = (table: string, column: string, type: string) => {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
        if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      };
      addColumn('accounts', 'default_use', "TEXT NOT NULL DEFAULT 'ask' CHECK (default_use IN ('business', 'personal', 'ask'))");
      addColumn('bank_items', 'currency_backfill', 'TEXT');
      addColumn('transactions', 'use', "TEXT NOT NULL DEFAULT 'business' CHECK (use IN ('business', 'personal', 'undecided'))");
      addColumn('transactions', 'use_source', 'TEXT');
      addColumn('transactions', 'use_decided_at', 'TEXT');
      addColumn('transactions', 'currency_code', 'TEXT');
      addColumn('transactions', 'currency_state',
        "TEXT NOT NULL DEFAULT 'backfill_pending' CHECK (currency_state IN ('confirmed_usd', 'confirmed_foreign', 'unknown', 'backfill_pending', 'backfill_failed'))");
      addColumn('transactions', 'currency_source', 'TEXT');
      addColumn('transactions', 'currency_confirmed_at', 'TEXT');
      db.exec(SCHEMA_V4_TABLES);
      // Reference figures and the summary are captured before anything else in this version.
      db.exec(REFERENCE_V4);
      db.exec(ASSESSMENT_V4);
      db.exec(`
        UPDATE transactions SET use = CASE WHEN is_business = 1 THEN 'business' ELSE 'personal' END, use_source = 'legacy';
        UPDATE accounts SET default_use = 'business';
        UPDATE bank_items SET currency_backfill = 'pending';
      `);
      db.exec(TRANSFER_SUGGEST_V4);
      // Refund suggestions and the matcher run on the first writable open (rebuildSuggestions).
      db.exec("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('rebuild_suggestions', '1')");
    },
    check: (db) => {
      const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      if (n("SELECT COUNT(*) AS n FROM transactions WHERE use_source IS NOT 'legacy' OR (use = 'business') <> (is_business = 1)") > 0)
        throw new Error('a transaction did not keep its business or personal choice');
      if (n("SELECT COUNT(*) AS n FROM transactions WHERE currency_state <> 'backfill_pending'") > 0) throw new Error('a currency was assumed');
      if (n("SELECT COUNT(*) AS n FROM accounts WHERE default_use <> 'business'") > 0) throw new Error('an existing account would change its reports');
      if (n("SELECT COUNT(*) AS n FROM transfer_links WHERE status <> 'suggested'") > 0) throw new Error('the upgrade decided a transfer');
      if (n('SELECT COUNT(*) AS n FROM refund_links') > 0) throw new Error('the upgrade decided a refund');
      const rows = n('SELECT COUNT(*) AS n FROM transactions');
      if (n('SELECT COALESCE(SUM(rows), 0) AS n FROM currency_assessment') !== rows) throw new Error('the currency summary misses rows');
    },
  },
  {
    // Version 5 (1C): accounts and entries you keep by hand. Manual accounts belong to
    // the local item 'manual' (no token, never synced), written when the first one is
    // added. New columns and an index only; every existing row stays as it was.
    to: 5,
    up: (db) => {
      const addColumn = (table: string, column: string, type: string) => {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
        if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      };
      addColumn('accounts', 'source', "TEXT NOT NULL DEFAULT 'bank' CHECK (source IN ('bank', 'manual'))");
      addColumn('accounts', 'kind', 'TEXT');
      addColumn('accounts', 'currency_code', 'TEXT');
      addColumn('accounts', 'opening_balance_cents', 'INTEGER');
      addColumn('accounts', 'opening_balance_date', 'TEXT');
      addColumn('accounts', 'opening_balance_source', 'TEXT');
      addColumn('accounts', 'created_at', 'TEXT');
      addColumn('transactions', 'origin', "TEXT NOT NULL DEFAULT 'bank' CHECK (origin IN ('bank', 'manual'))");
      addColumn('transactions', 'entry_key', 'TEXT');
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_txn_entry_key ON transactions(entry_key) WHERE entry_key IS NOT NULL;
      `);
    },
    check: (db) => {
      const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      if (n("SELECT COUNT(*) AS n FROM accounts WHERE source <> 'bank'") > 0) throw new Error('an existing account changed');
      if (n("SELECT COUNT(*) AS n FROM transactions WHERE origin <> 'bank' OR entry_key IS NOT NULL") > 0) throw new Error('an existing row changed');
    },
  },
  {
    // Version 6 (F1 to F4, profiles plan): flow types, coverage evidence, balance records
    // and business or personal categories. Every P&L result is kept. Categories are
    // rebuilt once to move uniqueness from name to (scope, name); their ids don't change.
    // Rows that change: personal rows with a business category are marked 'legacy'
    // (category_source only), and the personal category set is added.
    to: 6,
    changesRowsIn: ['categories', 'transactions'],
    foreignKeysOff: true,
    up: (db) => {
      const addColumn = (table: string, column: string, type: string) => {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
        if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      };
      V6_BEFORE.categories = rowsHash(db, 'SELECT id, name, kind, tax_line FROM categories ORDER BY id');
      V6_BEFORE.transactions = rowsHash(db, `SELECT ${V6_TXN_KEPT} FROM transactions ORDER BY transaction_id`);
      V6_BEFORE.legacy = (db.prepare(`SELECT COUNT(*) AS n FROM transactions WHERE use = 'personal'
        AND category_id IN (SELECT id FROM categories WHERE kind IN ('income', 'expense'))`).get() as { n: number }).n;
      addColumn('transactions', 'flow_type', "TEXT CHECK (flow_type IN ('earned_income', 'refund', 'spending', 'interest_fees', 'debt_principal', 'financing_in', 'transfer', 'owner_draw', 'undetermined'))");
      addColumn('transactions', 'flow_type_source', 'TEXT');
      addColumn('transactions', 'flow_type_decided_at', 'TEXT');
      addColumn('transactions', 'flow_type_confidence', "TEXT CHECK (flow_type_confidence IN ('consistent', 'uncertain'))");
      // SQLite's table rebuild: this migration runs with foreign keys off (foreignKeysOff), and the
      // runner's foreign_key_check inside the same transaction proves every reference still holds.
      db.exec(`
        CREATE TABLE categories_v6 (
          id                  INTEGER PRIMARY KEY AUTOINCREMENT,
          name                TEXT NOT NULL,
          kind                TEXT NOT NULL CHECK (kind IN ('income', 'expense', 'transfer')),
          tax_line            TEXT,
          scope               TEXT NOT NULL DEFAULT 'business' CHECK (scope IN ('business', 'personal')),
          archived            INTEGER NOT NULL DEFAULT 0,
          flexibility         TEXT CHECK (flexibility IN ('fixed', 'needed', 'optional', 'irregular')),
          flexibility_source  TEXT CHECK (flexibility_source IN ('default', 'you')),
          protected_cents     INTEGER
        );
        INSERT INTO categories_v6 (id, name, kind, tax_line) SELECT id, name, kind, tax_line FROM categories;
        DROP TABLE categories;
        ALTER TABLE categories_v6 RENAME TO categories;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_category_scope_name ON categories(scope, name);

        CREATE TABLE IF NOT EXISTS sync_log (
          id              INTEGER PRIMARY KEY AUTOINCREMENT,
          item_id         TEXT NOT NULL,
          started_at      TEXT NOT NULL,
          finished_at     TEXT,
          result          TEXT NOT NULL CHECK (result IN ('ok', 'error')),
          cursor_before   TEXT,
          cursor_after    TEXT,
          history_status  TEXT,
          error           TEXT
        );
        CREATE TABLE IF NOT EXISTS coverage_intervals (
          id                 INTEGER PRIMARY KEY AUTOINCREMENT,
          ledger_account_id  INTEGER NOT NULL,
          from_date          TEXT NOT NULL,
          to_date            TEXT NOT NULL,
          state              TEXT NOT NULL CHECK (state IN ('provider_limited', 'unknown_start', 'opened', 'provider_complete',
                                                            'gap', 'gap_closed', 'confirmed', 'invalidated')),
          evidence           TEXT,
          source             TEXT NOT NULL CHECK (source IN ('sync', 'you', 'statement')),
          recorded_at        TEXT NOT NULL DEFAULT (datetime('now')),
          superseded_at      TEXT
        );
        CREATE TABLE IF NOT EXISTS account_balances (
          id                 INTEGER PRIMARY KEY AUTOINCREMENT,
          ledger_account_id  INTEGER,
          account_id         TEXT NOT NULL,
          current_cents      INTEGER,
          available_cents    INTEGER,
          currency_code      TEXT,
          observed_at        TEXT NOT NULL,
          source             TEXT NOT NULL CHECK (source IN ('transactions_sync', 'balance_get')),
          source_as_of       TEXT
        );
      `);
      const add = db.prepare("INSERT INTO categories (name, kind, scope, flexibility, flexibility_source) VALUES (?, ?, 'personal', ?, ?)");
      for (const [name, kind] of PERSONAL_V6) add.run(name, kind, kind === 'expense' ? 'needed' : null, kind === 'expense' ? 'default' : null);
      const uncertain = `((plaid_primary IS NULL AND origin = 'bank') OR plaid_primary IN ('TRANSFER_IN', 'TRANSFER_OUT', 'LOAN_PAYMENTS')
        OR COALESCE(plaid_detailed, '') LIKE '%CASH_ADVANCE%' OR COALESCE(plaid_detailed, '') LIKE '%LOAN%' OR COALESCE(plaid_detailed, '') LIKE '%CREDIT_CARD_PAYMENT%')`;
      db.exec(`
        UPDATE transactions SET flow_type = 'transfer', flow_type_source = 'legacy'
          WHERE category_id IN (SELECT id FROM categories WHERE kind = 'transfer')
            AND EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed' AND transactions.transaction_id IN (k.out_id, k.in_id));
        UPDATE transactions SET flow_type = CASE (SELECT kind FROM categories c WHERE c.id = transactions.category_id) WHEN 'income' THEN 'earned_income' ELSE 'spending' END,
            flow_type_source = 'legacy', flow_type_confidence = CASE WHEN ${uncertain} THEN 'uncertain' ELSE 'consistent' END
          WHERE category_id IN (SELECT id FROM categories WHERE kind IN ('income', 'expense'));
        UPDATE transactions SET category_source = 'legacy'
          WHERE use = 'personal' AND category_id IN (SELECT id FROM categories WHERE scope = 'business' AND kind IN ('income', 'expense'));
      `);
    },
    check: (db) => {
      const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      if (rowsHash(db, "SELECT id, name, kind, tax_line FROM categories WHERE scope = 'business' ORDER BY id") !== V6_BEFORE.categories)
        throw new Error('a category changed');
      if (n("SELECT COUNT(*) AS n FROM categories WHERE scope = 'personal'") !== PERSONAL_V6.length) throw new Error('the personal categories are incomplete');
      if (rowsHash(db, `SELECT ${V6_TXN_KEPT} FROM transactions ORDER BY transaction_id`) !== V6_BEFORE.transactions)
        throw new Error('a transaction changed beyond its category source');
      if (n("SELECT COUNT(*) AS n FROM transactions WHERE category_source = 'legacy'") !== V6_BEFORE.legacy) throw new Error('legacy categories were miscounted');
      if (n(`SELECT COUNT(*) AS n FROM transactions WHERE category_id IN (SELECT id FROM categories WHERE kind IN ('income', 'expense'))
               AND (flow_type_source IS NOT 'legacy' OR flow_type_confidence IS NULL)`) > 0) throw new Error('a categorized row has no legacy flow type');
      if (n("SELECT COUNT(*) AS n FROM transactions WHERE flow_type_source = 'you'") > 0) throw new Error('the upgrade decided a flow type');
      if (n('SELECT COUNT(*) AS n FROM coverage_intervals') + n('SELECT COUNT(*) AS n FROM sync_log') + n('SELECT COUNT(*) AS n FROM account_balances') > 0)
        throw new Error('the upgrade invented evidence');
    },
  },
  {
    // Version 7 (profiles P1 to P5): new tables only, plus the built-in Master profile.
    // No existing row changes, so Master's reports equal the whole ledger's to the cent.
    to: 7,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS profiles (
          id                  INTEGER PRIMARY KEY AUTOINCREMENT,
          name                TEXT NOT NULL,
          kind                TEXT NOT NULL CHECK (kind IN ('master', 'custom')),
          status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
          template            TEXT CHECK (template IN ('business', 'personal')),
          sort_order          INTEGER NOT NULL DEFAULT 0,
          membership_version  INTEGER NOT NULL DEFAULT 0,
          created_at          TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_one_master ON profiles(kind) WHERE kind = 'master';
        CREATE TABLE IF NOT EXISTS profile_accounts (
          profile_id         INTEGER NOT NULL REFERENCES profiles(id),
          ledger_account_id  INTEGER NOT NULL REFERENCES ledger_accounts(id),
          use_filter         TEXT NOT NULL DEFAULT 'all' CHECK (use_filter IN ('all', 'business', 'personal')),
          added_at           TEXT NOT NULL DEFAULT (datetime('now')),
          conflict_with      TEXT,
          PRIMARY KEY (profile_id, ledger_account_id)
        );
        CREATE TABLE IF NOT EXISTS profile_account_history (
          id                 INTEGER PRIMARY KEY AUTOINCREMENT,
          profile_id         INTEGER NOT NULL,
          ledger_account_id  INTEGER NOT NULL,
          use_filter         TEXT,
          from_at            TEXT NOT NULL DEFAULT (datetime('now')),
          to_at              TEXT
        );
        CREATE TABLE IF NOT EXISTS identity_merge_snapshots (
          id                 INTEGER PRIMARY KEY AUTOINCREMENT,
          from_ledger_id     INTEGER NOT NULL,
          to_ledger_id       INTEGER NOT NULL,
          memberships_json   TEXT NOT NULL,
          created_at         TEXT NOT NULL DEFAULT (datetime('now')),
          reversed_at        TEXT
        );
        CREATE TABLE IF NOT EXISTS profile_prefs (
          profile_id  INTEGER NOT NULL REFERENCES profiles(id),
          key         TEXT NOT NULL,
          value       TEXT,
          PRIMARY KEY (profile_id, key)
        );
        INSERT INTO profiles (name, kind, sort_order) SELECT 'Master', 'master', 0 WHERE NOT EXISTS (SELECT 1 FROM profiles WHERE kind = 'master');
      `);
    },
    check: (db) => {
      const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      if (n("SELECT COUNT(*) AS n FROM profiles WHERE kind = 'master'") !== 1) throw new Error('Master profile missing');
      if (n("SELECT COUNT(*) AS n FROM profiles WHERE kind = 'custom'") + n('SELECT COUNT(*) AS n FROM profile_accounts') > 0)
        throw new Error('the upgrade invented a profile');
    },
  },
  {
    // Version 8 (2A.1 transaction continuity): new tables only. No existing row changes.
    to: 8,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS continuity_windows (
          account_id  TEXT PRIMARY KEY,
          until_date  TEXT NOT NULL,
          reason      TEXT NOT NULL CHECK (reason IN ('restore', 'reconnect')),
          opened_at   TEXT NOT NULL DEFAULT (datetime('now')),
          closed_at   TEXT,
          hidden_at   TEXT
        );
        CREATE TABLE IF NOT EXISTS continuity_seen (
          transaction_id  TEXT PRIMARY KEY
        );
        CREATE TABLE IF NOT EXISTS incoming_transactions (
          transaction_id  TEXT PRIMARY KEY,
          account_id      TEXT NOT NULL,
          date            TEXT NOT NULL,
          amount_cents    INTEGER NOT NULL,
          merchant        TEXT,
          description     TEXT,
          pending         INTEGER NOT NULL DEFAULT 0,
          currency_code   TEXT,
          row_json        TEXT NOT NULL,
          received_at     TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS transaction_matches (
          new_id      TEXT PRIMARY KEY,
          old_id      TEXT NOT NULL,
          method      TEXT NOT NULL CHECK (method IN ('exact', 'likely', 'you')),
          status      TEXT NOT NULL DEFAULT 'matched' CHECK (status IN ('matched')),
          decided_at  TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_matches_old ON transaction_matches(old_id);
      `);
    },
    check: (db) => {
      const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      if (n('SELECT (SELECT COUNT(*) FROM continuity_windows) + (SELECT COUNT(*) FROM incoming_transactions) + (SELECT COUNT(*) FROM transaction_matches) AS n') > 0)
        throw new Error('the upgrade invented continuity rows');
    },
  },
  {
    // Version 9 (desktop 0.14.0): starter category names in title case. A category you renamed keeps its name. Frozen copy.
    to: 9,
    changesRowsIn: ['categories'],
    up: (db) => {
      const rename = db.prepare(`UPDATE categories SET name = ? WHERE name = ?
        AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.scope IS categories.scope AND c.name = ?)`);
      for (const [from, to] of CATEGORY_NAMES_V9_FROZEN) rename.run(to, from, to);
    },
    check: (db) => {
      const left = db.prepare('SELECT COUNT(*) AS n FROM categories c WHERE c.name = ? AND NOT EXISTS (SELECT 1 FROM categories d WHERE d.scope IS c.scope AND d.name = ?)');
      for (const [from, to] of CATEGORY_NAMES_V9_FROZEN) if ((left.get(from, to) as { n: number }).n) throw new Error(`category ${from} was not renamed`);
    },
  },
];

/** The renames ledger version 9 makes (frozen copy of CATEGORY_NAMES_V9 in shared/ledger.ts). */
const CATEGORY_NAMES_V9_FROZEN: [string, string][] = [
      ['Sales / revenue', 'Sales / Revenue'],
      ['Other income', 'Other Income'],
      ['Car & truck', 'Car & Truck'],
      ['Contract labor', 'Contract Labor'],
      ['Interest & bank fees', 'Interest & Bank Fees'],
      ['Legal & professional', 'Legal & Professional'],
      ['Office expense', 'Office Expense'],
      ['Rent or lease', 'Rent or Lease'],
      ['Repairs & maintenance', 'Repairs & Maintenance'],
      ['Taxes & licenses', 'Taxes & Licenses'],
      ['Software & subscriptions', 'Software & Subscriptions'],
      ['Other expense', 'Other Expense'],
      ['Transfer between accounts', 'Transfer between Accounts'],
      ['Credit card payment', 'Credit Card Payment'],
      ['Home utilities', 'Home Utilities'],
      ['Household essentials', 'Household Essentials'],
      ['Dining out', 'Dining Out'],
      ['Personal insurance', 'Personal Insurance'],
      ['Education and childcare', 'Education and Childcare'],
      ['Personal care', 'Personal Care'],
      ['Gifts and giving', 'Gifts and Giving'],
      ['Debt payments (principal)', 'Debt Payments (Principal)'],
      ['Interest and fees', 'Interest and Fees'],
      ['Taxes and reserves', 'Taxes and Reserves'],
      ['Irregular and annual expenses', 'Irregular and Annual Expenses'],
      ['Other personal', 'Other Personal'],
      ['Personal income', 'Personal Income'],
];

/** The personal categories ledger version 6 adds (frozen copy of PERSONAL_CATEGORIES in shared/ledger.ts). */
const PERSONAL_V6: [string, 'income' | 'expense'][] = [
  ['Housing', 'expense'], ['Home utilities', 'expense'], ['Groceries', 'expense'], ['Household essentials', 'expense'],
  ['Dining out', 'expense'], ['Transport', 'expense'], ['Personal insurance', 'expense'], ['Health', 'expense'],
  ['Education and childcare', 'expense'], ['Subscriptions', 'expense'], ['Shopping', 'expense'], ['Entertainment', 'expense'],
  ['Personal care', 'expense'], ['Gifts and giving', 'expense'], ['Debt payments (principal)', 'expense'], ['Interest and fees', 'expense'],
  ['Taxes and reserves', 'expense'], ['Irregular and annual expenses', 'expense'], ['Other personal', 'expense'], ['Personal income', 'income'],
];

/** Every transaction column version 6 must leave alone (all of version 5's except category_source). */
const V6_TXN_KEPT = `transaction_id, account_id, date, amount_cents, merchant, description, pending, category_id, is_business, note,
  plaid_primary, plaid_detailed, duplicate_of, not_duplicate, duplicate_confirmed, use, use_source, use_decided_at,
  currency_code, currency_state, currency_source, currency_confirmed_at, origin, entry_key`;
const V6_BEFORE: { categories?: string; transactions?: string; legacy?: number } = {};

function rowsHash(db: import('better-sqlite3-multiple-ciphers').Database, sql: string): string {
  const h = createHash('sha256');
  for (const row of db.prepare(sql).raw().iterate() as Iterable<unknown[]>) h.update(JSON.stringify(row) + '\n');
  return h.digest('hex');
}

export const LEDGER_VERSION = MIGRATIONS.reduce((v, m) => Math.max(v, m.to), 0);
