// Migration sets and fixtures shared by the safe-upgrade tests and their child process.
import Database from 'better-sqlite3-multiple-ciphers';
import { join } from 'node:path';
import type { Migration } from '../src/main/safe-upgrade';
import { MIGRATIONS } from '../src/main/migrations';
import { SCHEMA } from '../../shared/ledger';

export const KEY = 'test-key-0123456789abcdef';

const addColumn: Migration = { to: 2, up: (db) => db.exec('ALTER TABLE transactions ADD COLUMN flow_type TEXT') };

export const SETS: Record<string, Migration[]> = {
  real: MIGRATIONS,
  'v2-good': [...MIGRATIONS, addColumn],
  'v2-bad-check': [...MIGRATIONS, { ...addColumn, check: () => { throw new Error('check failed'); } }],
  'v2-bad-post': [...MIGRATIONS, { ...addColumn, verifyAfterCommit: () => { throw new Error('post-commit check failed'); } }],
  'v2-deletes': [...MIGRATIONS, { to: 2, up: (db) => db.exec("DELETE FROM transactions WHERE transaction_id = 't2'") }],
};

/** Successive versions, for the snapshot-retention test. */
export function chain(n: number): Migration[] {
  const out = [...MIGRATIONS];
  for (let v = 2; v <= n; v++) out.push({ to: v, up: (db) => db.exec(`CREATE TABLE IF NOT EXISTS t${v} (x)`) });
  return out;
}

/** A 0.7.2-style ledger (user_version 0, or 1) with a few rows. */
export function makeLedger(dir: string, opts: { version?: number; wal?: boolean } = {}) {
  const db = new Database(join(dir, 'foxrain.db'));
  db.pragma(`key='${KEY}'`);
  if (opts.wal) db.pragma('journal_mode = WAL');
  db.exec(SCHEMA);
  db.exec(`
    INSERT INTO bank_items (item_id, institution_name) VALUES ('i1', 'Test Bank');
    INSERT INTO accounts (account_id, item_id, name, mask) VALUES ('a1', 'i1', 'Checking', '1234');
    INSERT INTO categories (name, kind) VALUES ('Sales', 'income'), ('Supplies', 'expense');
    INSERT INTO transactions (transaction_id, account_id, date, amount_cents, description, category_id, category_source)
      VALUES ('t1', 'a1', '2026-12-01', -100000, 'Client payment', 1, 'you'),
             ('t2', 'a1', '2026-12-02', 2500, 'Paper', 2, 'rule'),
             ('t3', 'a1', '2026-12-03', 2500, 'Paper', NULL, NULL);
    INSERT INTO rules (match_field, match_text, category_id) VALUES ('description', 'paper', 2);
  `);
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
        .prepare('SELECT transaction_id, amount_cents, description, category_id, category_source FROM transactions ORDER BY 1')
        .all(),
      rules: (db.prepare('SELECT COUNT(*) n FROM rules').get() as { n: number }).n,
      columns: (db.prepare('PRAGMA table_info(transactions)').all() as { name: string }[]).map((c) => c.name),
    };
  } finally {
    db.close();
  }
}
