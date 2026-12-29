// Ledger versions for Windows. Every release that changes stored data adds a
// migration here and runs through the Phase 0 upgrade (./safe-upgrade.ts).
import type { Migration } from './safe-upgrade';
import { LEGACY_COLUMNS, SCHEMA } from '../../../shared/ledger';

export const MIGRATIONS: Migration[] = [
  {
    // Version 1: the 0.7.2 ledger, made explicit. Older databases get the
    // tables and columns that 0.7.2 added on open; no existing rows change.
    to: 1,
    up: (db) => {
      db.exec(SCHEMA);
      for (const [table, column, type] of LEGACY_COLUMNS) {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
        if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      }
    },
  },
];

export const LEDGER_VERSION = MIGRATIONS.reduce((v, m) => Math.max(v, m.to), 0);
