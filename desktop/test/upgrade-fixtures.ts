// Migration sets and fixtures shared by the safe-upgrade tests and their child process.
import Database from 'better-sqlite3-multiple-ciphers';
import { join } from 'node:path';
import type { Migration } from '../src/main/safe-upgrade';
import { MIGRATIONS, LEDGER_VERSION } from '../src/main/migrations';

/** The version a test migration brings the ledger to: one past the real ones. */
export const NEXT = LEDGER_VERSION + 1;
import { readFileSync } from 'node:fs';

/** Frozen copy of the 0.7.2 schema, independent of shared/ledger.ts and of the migrations. */
export const SCHEMA_072 = readFileSync(join(__dirname, 'fixtures', 'schema-0.7.2.sql'), 'utf8').replace(/\r\n/g, '\n'); // Windows checkouts may add CR

/** A pre-0.4.0 ledger: the 0.7.2 schema without the columns added later. */
export const SCHEMA_OLD = SCHEMA_072
  .replace(/\n  plaid_primary[^\n]*|\n  plaid_detailed[^\n]*|\n  duplicate_of[^\n]*|\n  not_duplicate[^\n]*|\n  duplicate_confirmed[^\n]*|\n  category_source[^\n]*/g, '')
  .replace(/,\n  last_sync_at[^\n]*\n  last_error[^\n]*/, '')
  .replace(/,(\s*\n\);)/g, '$1');

export const KEY = 'test-key-0123456789abcdef';

const addColumn: Migration = { to: NEXT, up: (db) => db.exec('ALTER TABLE transactions ADD COLUMN test_next_column TEXT') };

export const SETS: Record<string, Migration[]> = {
  real: MIGRATIONS,
  'v2-good': [...MIGRATIONS, addColumn],
  'v2-bad-check': [...MIGRATIONS, { ...addColumn, check: () => { throw new Error('check failed'); } }],
  'v2-bad-post': [...MIGRATIONS, { ...addColumn, verifyAfterCommit: () => { throw new Error('post-commit check failed'); } }],
  'to-6': MIGRATIONS.filter((m) => m.to <= 6),
  'v2-deletes': [...MIGRATIONS, { to: NEXT, up: (db) => db.exec("DELETE FROM transactions WHERE transaction_id = 't2'") }],
};

/** Successive versions, for the snapshot-retention test. */
export function chain(n: number): Migration[] {
  const out = [...MIGRATIONS];
  for (let v = NEXT; v <= n; v++) out.push({ to: v, up: (db) => db.exec(`CREATE TABLE IF NOT EXISTS t${v} (x)`) });
  return out;
}

/** A 0.7.2-style ledger (user_version 0, or 1) with a few rows. */
export function makeLedger(dir: string, opts: { version?: number; wal?: boolean; old?: boolean } = {}) {
  const db = new Database(join(dir, 'foxrain.db'));
  db.pragma(`key='${KEY}'`);
  if (opts.wal) db.pragma('journal_mode = WAL');
  db.exec(opts.old ? SCHEMA_OLD : SCHEMA_072);
  db.exec(`
    INSERT INTO bank_items (item_id, institution_name) VALUES ('i1', 'Test Bank');
    INSERT INTO accounts (account_id, item_id, name, mask) VALUES ('a1', 'i1', 'Checking', '1234');
    INSERT INTO categories (name, kind) VALUES ('Sales', 'income'), ('Supplies', 'expense');
    INSERT INTO transactions (transaction_id, account_id, date, amount_cents, description, category_id)
      VALUES ('t1', 'a1', '2026-12-01', -100000, 'Client payment', 1),
             ('t2', 'a1', '2026-12-02', 2500, 'Paper', 2),
             ('t3', 'a1', '2026-12-03', 2500, 'Paper', NULL);
    INSERT INTO rules (match_field, match_text, category_id) VALUES ('description', 'paper', 2);
  `);
  if (!opts.old) {
    // Existing user decisions, which nothing on open may change.
    db.exec(`
      UPDATE transactions SET category_source = 'you' WHERE transaction_id = 't1';
      UPDATE transactions SET category_source = 'rule' WHERE transaction_id = 't2';
      UPDATE transactions SET duplicate_of = 't2', duplicate_confirmed = 1 WHERE transaction_id = 't3';
    `);
  }
  // A ledger at version N has had the real migrations up to N.
  for (const m of MIGRATIONS) {
    if (m.to > (opts.version ?? 0)) continue;
    if (m.foreignKeysOff) db.pragma('foreign_keys = OFF');
    m.up(db);
    if (m.foreignKeysOff) db.pragma('foreign_keys = ON');
  }
  db.pragma(`user_version = ${opts.version ?? 0}`);
  db.close();
}

export function readLedger(dir: string) {
  const db = new Database(join(dir, 'foxrain.db'), { readonly: true, fileMustExist: true });
  db.pragma(`key='${KEY}'`);
  try {
    return {
      version: db.pragma('user_version', { simple: true }) as number,
      integrity: db.pragma('integrity_check', { simple: true }) as string,
      txns: db
        .prepare('SELECT transaction_id, amount_cents, description, category_id FROM transactions ORDER BY 1')
        .all(),
      rules: (db.prepare('SELECT COUNT(*) n FROM rules').get() as { n: number }).n,
      categories: (db.prepare('SELECT COUNT(*) n FROM categories').get() as { n: number }).n,
      columns: (db.prepare('PRAGMA table_info(transactions)').all() as { name: string }[]).map((c) => c.name),
    };
  } finally {
    db.close();
  }
}
