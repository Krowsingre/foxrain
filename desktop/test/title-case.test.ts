// Ledger version 9: starter category names in title case (embre, 2 January 2027).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3-multiple-ciphers';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as L from '../../shared/ledger';
import { categoryColor, categoryGroup } from '../../shared/format';
import { openLedgerSafely } from '../src/main/safe-upgrade';
import { MIGRATIONS } from '../src/main/migrations';
import { wrapSqlite } from '../src/main/ledger-startup';

const names = (s: Database.Database) => (s.prepare('SELECT name FROM categories ORDER BY id').all() as { name: string }[]).map((r) => r.name);
const OLD = L.CATEGORY_NAMES_V9.map(([from]) => from);

/** Windows books at version 8 with old starter names, one you renamed, and one you made under a new starter name. */
function booksAt8(dir: string) {
  const r = openLedgerSafely({ dir, key: 'k', migrations: MIGRATIONS.filter((m) => m.to <= 8) });
  assert.equal(r.status, 'ready');
  const s = (r as { db: Database.Database }).db;
  s.prepare("UPDATE categories SET name = 'My fuel' WHERE name = 'Car & truck'").run();
  s.prepare("INSERT INTO categories (name, kind, scope) VALUES ('Office Expense', 'expense', 'business')").run();
  const office = (s.prepare("SELECT id FROM categories WHERE name = 'Office expense'").get() as { id: number }).id;
  s.close();
  return office;
}

test('v9 (Windows): starter names become title case; a category you renamed, and a clash with one of yours, are left alone', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-tc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const office = booksAt8(dir);
  const r = openLedgerSafely({ dir, key: 'k', migrations: MIGRATIONS });
  assert.equal(r.status, 'ready');
  const s = (r as { db: Database.Database }).db;
  assert.equal(s.pragma('user_version', { simple: true }), 9);
  const now = names(s);
  assert.ok(now.includes('Sales / Revenue') && now.includes('Transfer between Accounts') && now.includes('Debt Payments (Principal)'));
  assert.ok(now.includes('My fuel'), 'your own name is kept');
  assert.ok(!now.includes('Car & Truck'), 'a renamed starter isn’t brought back');
  // Your own "Office Expense" already had the new name, so the starter keeps its old one rather than clash.
  assert.equal((s.prepare('SELECT name FROM categories WHERE id = ?').get(office) as { name: string }).name, 'Office expense');
  assert.deepEqual(OLD.filter((n) => now.includes(n)), ['Office expense']);
  s.close();
});

test('v9 (iPhone): prepareLedger gives the same names, and running it again changes nothing', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-tc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const s = new Database(join(dir, 'phone.db'));
  s.exec(L.SCHEMA);
  const db = wrapSqlite(s);
  await L.prepareLedger(db);
  const first = names(s);
  assert.deepEqual(OLD.filter((n) => first.includes(n)), [], 'new books get the new names');
  await L.prepareLedger(db);
  assert.deepEqual(names(s), first);
  assert.equal(s.pragma('user_version', { simple: true }), 9);
  s.close();
});

test('v9: until the rename, the transfer category, auto sort, suggestions and colors still find the old names', async () => {
  assert.equal(L.starterName('Transfer between accounts'), 'Transfer between Accounts');
  assert.equal(L.starterName('My fuel'), 'My fuel');
  assert.equal(categoryColor({ name: 'Sales / revenue', kind: 'income' }), categoryColor({ name: 'Sales / Revenue', kind: 'income' }));
  assert.equal(categoryGroup({ scope: 'personal', kind: 'expense' }), 'Personal Expenses');
  const cats = [
    { id: 1, name: 'Car & truck', kind: 'expense', scope: 'business', archived: 0 },
    { id: 2, name: 'Transport', kind: 'expense', scope: 'personal', archived: 0 },
  ] as unknown as L.Category[];
  assert.equal(L.scopeSuggestion({ use: 'personal', category_id: 1 }, cats)?.id, 2);
});
