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
];

export const LEDGER_VERSION = MIGRATIONS.reduce((v, m) => Math.max(v, m.to), 0);
