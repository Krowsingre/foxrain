// Ledger versions for Windows. Every release that changes stored data adds a
// migration here and runs through the Phase 0 upgrade (./safe-upgrade.ts).
//
// Migrations are FROZEN: each one carries its own copy of the schema, columns
// and rows it writes, as they were when it shipped. Never edit a shipped
// migration or point it at shared constants that can change; add a new one.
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
];

export const LEDGER_VERSION = MIGRATIONS.reduce((v, m) => Math.max(v, m.to), 0);
