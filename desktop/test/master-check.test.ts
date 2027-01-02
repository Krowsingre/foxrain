// P4: the Master check around the profiles upgrade (ledger version 7), on the encrypted driver.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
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
const child = (script: string, env: Record<string, string>) => spawnSync(process.execPath, ['--import', 'tsx', join(__dirname, script)], {
  cwd: join(__dirname, '..'), env: { ...process.env, ...env }, encoding: 'utf8',
});
/** The review's faulty step to 7: it changes one counted amount, so only the Master check can catch it. */
const faulty = () => MIGRATIONS.map((m) => m.to !== PROFILES_VERSION ? m : {
  ...m, changesRowsIn: ['transactions'],
  up: (d: InstanceType<typeof Database>) => { m.up(d); d.exec("UPDATE transactions SET amount_cents = amount_cents - 1 WHERE transaction_id = 't1'"); },
});
/** Makes t1 a counted row (confirmed USD, Business) in books at version 3 or later. */
function counted(dir: string) {
  const s = new Database(join(dir, 'foxrain.db'));
  s.pragma(`key='${KEY}'`);
  s.exec("UPDATE transactions SET currency_code = 'USD', currency_state = 'confirmed_usd', use = 'business'");
  s.close();
}
const t1 = (db: InstanceType<typeof Database>) => (db.prepare("SELECT amount_cents AS a FROM transactions WHERE transaction_id = 't1'").get() as { a: number }).a;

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
  // Opens each copy in turn and closes every one but the version-6 copy, so none stays locked on Windows.
  let v6!: InstanceType<typeof Database>;
  for (const f of readdirSync(join(dir, 'snapshots')).filter((f) => f.endsWith('.db'))) {
    const s = new Database(join(dir, 'snapshots', f), { readonly: true });
    s.pragma(`key='${KEY}'`);
    if (!v6 && version(s) === PROFILES_VERSION - 1) v6 = s; else s.close();
  }
  assert.ok(v6, 'a version-6 safety copy exists');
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
  // The step to 7 as the checked open runs it (the flag gets the verified copy), then the crash.
  writeFileSync(join(dir, 'master-check.json'), JSON.stringify({ from: PROFILES_VERSION - 1 }));
  const b = openBooks({ dir, key: KEY, migrations: MIGRATIONS.filter((m) => m.to <= PROFILES_VERSION),
    onVerified: (m) => writeFileSync(join(dir, 'master-check.json'), JSON.stringify({ from: m.from, snapshot: m.snapshot.split(/[\\/]/).pop(), sha256: m.snapshotSha256 })) });
  assert.equal(version(b.db!), PROFILES_VERSION);
  b.db!.close();
  const books = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(books.state, 'ready');
  assert.equal(existsSync(join(dir, 'master-check.json')), false);
  books.db!.close();
});

test('P4: a pending check whose copy is unknown (say, from an older flag) keeps the books read-only', async (t) => {
  const dir = dirOf();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  makeLedger(dir, { version: PROFILES_VERSION });
  writeFileSync(join(dir, 'master-check.json'), JSON.stringify({ from: PROFILES_VERSION - 1 }));
  const books = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(books.state, 'read-only');
  assert.equal(books.message, MESSAGES.unconfirmed);
  books.db?.close();
  assert.ok(existsSync(join(dir, 'master-check.json')));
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

for (const point of ['after-marker', 'after-commit', 'after-verified']) {
  test(`P4 review: an earlier step interrupted at ${point} is finished at 6, then the check still runs`, async (t) => {
    const dir = dirOf();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    makeLedger(dir, { version: 2 });
    const c = child('upgrade-child.ts', { DIR: dir, SET: 'to-6', FOXRAIN_TEST_CRASH_AT: point });
    assert.equal(c.status === 0 && !c.signal, false, `child was not killed at ${point}`);
    assert.ok(existsSync(join(dir, 'foxrain-upgrade.json')), 'the marker is left for the checked open');
    // A faulty step to 7 that takes a category off a row (these rows' currency isn't checked
    // yet, so amounts don't count, but the Uncategorized count does). Only the Master check sees it.
    const bad = MIGRATIONS.map((m) => m.to !== PROFILES_VERSION ? m : {
      ...m, changesRowsIn: ['transactions'],
      up: (d: InstanceType<typeof Database>) => { m.up(d); d.exec("UPDATE transactions SET category_id = NULL WHERE transaction_id = 't1'"); },
    });
    const books = await openBooksChecked({ dir, key: KEY, migrations: bad });
    assert.equal(books.state, 'read-only', point);
    assert.equal(version(books.db!), PROFILES_VERSION - 1);
    assert.equal((books.db!.prepare("SELECT category_id AS c FROM transactions WHERE transaction_id = 't1'").get() as { c: number }).c, 1);
    books.db!.close();
  });
}

test('P4 review: the step to 7 interrupted mid-way is checked before use', async (t) => {
  for (const point of ['after-marker', 'after-commit', 'after-verified']) {
    const dir = dirOf();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    makeLedger(dir, { version: PROFILES_VERSION - 1 });
    const c = child('checked-child.ts', { DIR: dir, FOXRAIN_TEST_CRASH_AT: point });
    assert.equal(c.status === 0 && !c.signal, false, `child was not killed at ${point}`);
    const books = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
    assert.equal(books.state, 'ready', point);
    assert.equal(existsSync(join(dir, 'master-check.json')), false, point);
    books.db!.close();
  }
});

test('P4 review: a damaged check file still means the check runs, and no figures are written to disk', async (t) => {
  const dir = dirOf();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  makeLedger(dir, { version: PROFILES_VERSION - 1 });
  counted(dir);
  writeFileSync(join(dir, 'master-check.json'), '{');
  const seen: string[] = [];
  const books = await openBooksChecked({ dir, key: KEY, migrations: faulty() });
  assert.equal(books.state, 'read-only');
  assert.equal(t1(books.db!), -100000);
  books.db!.close();
  // The flag holds no report data, at any point.
  const d2 = dirOf();
  t.after(() => rmSync(d2, { recursive: true, force: true }));
  makeLedger(d2, { version: PROFILES_VERSION - 1 });
  const c = child('checked-child.ts', { DIR: d2, FOXRAIN_TEST_CRASH_AT: 'after-commit' });
  assert.equal(c.status === 0 && !c.signal, false);
  for (const f of ['master-check.json', 'master-check.json.tmp']) {
    if (existsSync(join(d2, f))) seen.push(readFileSync(join(d2, f), 'utf8'));
  }
  assert.ok(seen.length >= 1, 'the flag is there after the crash');
  for (const text of seen) assert.doesNotMatch(text, /Sales|100000|income|2026/);
});

// ---- Review of 0.13.1 (PR 33 comment): only the exact verified copy is ever used -----------

/** The review's setup: a failed attempt leaves an older v6 copy (t1 -100000), then a newer edit (-125000), then a retry killed after it was verified. */
async function retryAfterOlderCopy(dir: string) {
  makeLedger(dir, { version: PROFILES_VERSION - 1 });
  counted(dir);
  const first = await openBooksChecked({ dir, key: KEY, migrations: faulty() });
  assert.equal(first.state, 'read-only');
  first.db!.close();
  const older = readdirSync(join(dir, 'snapshots')).filter((f) => f.endsWith('.db')).map((f) => join(dir, 'snapshots', f));
  const live = new Database(join(dir, 'foxrain.db'));
  live.pragma(`key='${KEY}'`);
  live.exec("UPDATE transactions SET amount_cents = -125000 WHERE transaction_id = 't1'");
  live.close();
  const c = child('checked-child.ts', { DIR: dir, FOXRAIN_TEST_CRASH_AT: 'after-verified' });
  assert.equal(c.status === 0 && !c.signal, false, 'child was not killed');
  const marker = JSON.parse(readFileSync(join(dir, 'foxrain-upgrade.json'), 'utf8')) as { snapshot: string };
  return { older, current: marker.snapshot };
}
const liveT1 = () => (dir: string) => {
  const s = new Database(join(dir, 'foxrain.db'), { readonly: true });
  s.pragma(`key='${KEY}'`);
  try { return [version(s), t1(s)]; } finally { s.close(); }
};

test("P4 review 2: with this attempt's copy gone, an older copy is never put back", async (t) => {
  const dir = dirOf();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { current } = await retryAfterOlderCopy(dir);
  rmSync(current, { force: true });
  for (let i = 0; i < 2; i++) {
    const books = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
    assert.equal(books.state, 'read-only');
    assert.equal(books.message, MESSAGES.unconfirmed);
    books.db?.close();
    assert.deepEqual(liveT1()(dir), [PROFILES_VERSION, -125000], `open ${i + 1}`);
    assert.ok(existsSync(join(dir, 'master-check.json')), 'the check stays pending');
  }
});

test("P4 review 2: an older copy that sorts last (clock change) is not used; the check passes on this attempt's copy", async (t) => {
  const dir = dirOf();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { older } = await retryAfterOlderCopy(dir);
  for (const f of older) writeFileSync(join(dir, 'snapshots', 'zzzz-' + f.split(/[\\/]/).pop()!), readFileSync(f));
  const books = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(books.state, 'ready');
  books.db!.close();
  assert.deepEqual(liveT1()(dir), [Math.max(...MIGRATIONS.map((m) => m.to)), -125000]);
  assert.equal(existsSync(join(dir, 'master-check.json')), false);
  const again = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
  again.db!.close();
  assert.deepEqual(liveT1()(dir), [Math.max(...MIGRATIONS.map((m) => m.to)), -125000]);
});

test('P4 review 2: a copy changed after it was verified is neither compared nor put back', async (t) => {
  const dir = dirOf();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { current } = await retryAfterOlderCopy(dir);
  const s = new Database(current);
  s.pragma(`key='${KEY}'`);
  s.exec("UPDATE transactions SET amount_cents = -85000 WHERE transaction_id = 't1'");
  s.close();
  for (let i = 0; i < 2; i++) {
    const books = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
    assert.equal(books.state, 'read-only');
    books.db?.close();
    assert.deepEqual(liveT1()(dir), [PROFILES_VERSION, -125000], `open ${i + 1}`);
  }
});

test('P4 review 2: the flag names the verified copy and its digest, and that copy is kept while pending', async (t) => {
  const dir = dirOf();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  makeLedger(dir, { version: PROFILES_VERSION - 1 });
  const c = child('checked-child.ts', { DIR: dir, FOXRAIN_TEST_CRASH_AT: 'after-verified' });
  assert.equal(c.status === 0 && !c.signal, false);
  // Recovery (which deletes the runner's marker) must hand the copy over first.
  const b = openBooks({ dir, key: KEY, migrations: MIGRATIONS.filter((m) => m.to <= PROFILES_VERSION),
    onVerified: (m) => writeFileSync(join(dir, 'master-check.json'), JSON.stringify({ from: m.from, snapshot: m.snapshot.split(/[\\/]/).pop(), sha256: m.snapshotSha256 })) });
  b.db!.close();
  const flag = JSON.parse(readFileSync(join(dir, 'master-check.json'), 'utf8'));
  assert.match(flag.sha256, /^[0-9a-f]{64}$/);
  assert.ok(existsSync(join(dir, 'snapshots', flag.snapshot)));
  const books = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(books.state, 'ready');
  books.db!.close();
  assert.doesNotMatch(readFileSync(join(__dirname, '..', 'src', 'main', 'ledger-startup.ts'), 'utf8'), /baselineSnapshot|reverse\(\)/);
});

test('P4 review 2 (Codex): three copies that sort after this attempt\'s copy do not get it pruned', async (t) => {
  const dir = dirOf();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  makeLedger(dir, { version: 6 });
  counted(dir);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(dir, 'snapshots'), { recursive: true });
  for (const n of ['zzzz-a.db', 'zzzz-b.db', 'zzzz-c.db']) writeFileSync(join(dir, 'snapshots', n), 'older copy');
  const books = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(books.state, 'ready');
  assert.equal(existsSync(join(dir, 'master-check.json')), false);
  books.db!.close();
  const again = await openBooksChecked({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(again.state, 'ready');
  again.db!.close();
});
