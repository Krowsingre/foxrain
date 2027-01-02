// P4: the Master check around the profiles upgrade (ledger version 7), on the encrypted driver.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { MIGRATIONS } from '../src/main/migrations';
import { MESSAGES } from '../src/main/safe-upgrade';
import { openBooks, openBooksChecked, PROFILES_VERSION, wrapSqlite } from '../src/main/ledger-startup';
import { KEY, makeLedger } from './upgrade-fixtures';

const version = (db: InstanceType<typeof Database>) => db.pragma('user_version', { simple: true }) as number;
const dirOf = () => mkdtempSync(join(tmpdir(), 'foxrain-mcheck-'));

test('P4: upgrading 0.8.2-era books runs the Master check, which passes and leaves no check file', async (t) => {
  const dir = dirOf();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  makeLedger(dir, { version: 2 });
  const books = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(books.state, 'ready');
  assert.equal(version(books.db!), Math.max(...MIGRATIONS.map((m) => m.to)));
  assert.equal(existsSync(join(dir, 'master-check.json')), false);
  // The step to 6 and the step to 7 each made their own safety copy.
  assert.ok(readdirSync(join(dir, 'snapshots')).filter((f) => f.endsWith('.db')).length >= 2);
  // Master's figures now equal the whole-ledger figures of the version-6 safety copy.
  const db = wrapSqlite(books.db!);
  const now = new Date('2027-01-02T00:00:00Z');
  const after = await L.masterFigures(db, await L.masterContext(db), now);
  books.db!.close();
  const v6 = readdirSync(join(dir, 'snapshots')).filter((f) => f.endsWith('.db')).map((f) => join(dir, 'snapshots', f))
    .map((f) => { const s = new Database(f, { readonly: true }); s.pragma(`key='${KEY}'`); return s; })
    .find((s) => version(s) === PROFILES_VERSION - 1 || (s.close(), false))!;
  assert.equal(await L.masterFigures(wrapSqlite(v6), L.WHOLE_LEDGER, now), after);
  assert.match(after, /"2026-12-01","2026-12-31"/);
  v6.close();
});

test('P4: if Master differs after the upgrade, the version-6 copy is put back and the books are read-only', async (t) => {
  const dir = dirOf();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  makeLedger(dir, { version: 6 });
  // Rows that count, so a changed amount shows in the reports.
  const s = new Database(join(dir, 'foxrain.db'));
  s.pragma(`key='${KEY}'`);
  s.exec("UPDATE transactions SET currency_code = 'USD', currency_state = 'confirmed_usd', use = 'business'");
  s.close();
  // A faulty profiles step that also changes a figure (allowed past the row check on purpose).
  const bad = MIGRATIONS.map((m) => m.to !== PROFILES_VERSION ? m : {
    ...m, changesRowsIn: ['transactions'],
    up: (d: InstanceType<typeof Database>) => { m.up(d); d.exec("UPDATE transactions SET amount_cents = amount_cents - 1 WHERE transaction_id = 't1'"); },
  });
  const books = await openBooksChecked({ dir, key: KEY, migrations: bad });
  assert.equal(books.state, 'read-only');
  assert.equal(books.message, MESSAGES.restored);
  assert.equal(version(books.db!), PROFILES_VERSION - 1);
  assert.equal((books.db!.prepare("SELECT amount_cents AS a FROM transactions WHERE transaction_id = 't1'").get() as { a: number }).a, -100000);
  books.db!.close();
  assert.equal(existsSync(join(dir, 'master-check.json')), false);
});

test('P4: a crash after the step to 7 but before the check runs the check on the next open', async (t) => {
  const dir = dirOf();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  makeLedger(dir, { version: 6 });
  // Work out the figures as the checked open would, then upgrade without checking (the crash).
  const a = openBooks({ dir, key: KEY, migrations: MIGRATIONS.filter((m) => m.to <= PROFILES_VERSION - 1) });
  const now = new Date().toISOString();
  const figures = await L.masterFigures(wrapSqlite(a.db!), L.WHOLE_LEDGER, new Date(now));
  a.db!.close();
  writeFileSync(join(dir, 'master-check.json'), JSON.stringify({ from: PROFILES_VERSION - 1, now, figures }));
  const b = openBooks({ dir, key: KEY, migrations: MIGRATIONS.filter((m) => m.to <= PROFILES_VERSION) });
  assert.equal(version(b.db!), PROFILES_VERSION);
  b.db!.close();
  const books = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(books.state, 'ready');
  assert.equal(existsSync(join(dir, 'master-check.json')), false);
  books.db!.close();
});

test('P4: books already past the profiles upgrade, and new books, skip the check', async (t) => {
  const dir = dirOf();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  makeLedger(dir, { version: PROFILES_VERSION });
  const books = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(books.state, 'ready');
  books.db!.close();
  const fresh = dirOf();
  t.after(() => rmSync(fresh, { recursive: true, force: true }));
  const n = await openBooksChecked({ dir: fresh, key: KEY, migrations: MIGRATIONS });
  assert.equal(n.state, 'ready');
  n.db!.close();
  assert.equal(existsSync(join(fresh, 'master-check.json')), false);
});
