// Phase 0 · Safe upgrades: tests on the real encrypted driver (better-sqlite3-multiple-ciphers).
// Crash tests run the upgrade in a child process and kill it with a real
// SIGKILL (TerminateProcess on Windows) at every stage, then launch again.
// Run from desktop/: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { MESSAGES, WriteGate, markerPath, openLedgerSafely, readMarker, type Options } from '../src/main/safe-upgrade';
import { KEY, NEXT, SETS, chain, makeLedger, readLedger } from './upgrade-fixtures';
import { LEDGER_VERSION } from '../src/main/migrations';

const here = __dirname;
const tempDir = () => mkdtempSync(join(tmpdir(), 'foxrain-up-'));
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const snapshots = (dir: string) => (existsSync(join(dir, 'snapshots')) ? readdirSync(join(dir, 'snapshots')) : []);

function child(script: string, env: Record<string, string>) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', join(here, script)], {
    cwd: join(here, '..'),
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  return r;
}

function run(dir: string, set: string, extra: Partial<Options> = {}) {
  const r = openLedgerSafely({ dir, key: KEY, migrations: SETS[set], ...extra });
  if ('db' in r) r.db?.close();
  return r;
}

const ORIGINAL = (() => {
  const d = tempDir();
  makeLedger(d, { version: LEDGER_VERSION });
  const l = readLedger(d);
  rmSync(d, { recursive: true, force: true });
  return l.txns;
})();

/** After any interruption: the old verified ledger or the new verified one, never a third state. */
function assertOldOrNew(dir: string) {
  assert.equal(existsSync(markerPath(dir)), false, 'marker left behind');
  const l = readLedger(dir);
  assert.equal(l.integrity, 'ok');
  assert.deepEqual(l.txns, ORIGINAL);
  assert.equal(l.rules, 1);
  if (l.version === NEXT) assert.ok(l.columns.includes('test_next_column'));
  else assert.equal(l.version, LEDGER_VERSION);
  return l.version;
}

// ---- normal paths --------------------------------------------------------------------

test('a 0.7.2 ledger (version 0) upgrades to the current version with every row kept', () => {
  const dir = tempDir();
  makeLedger(dir, { version: 0 });
  const r = run(dir, 'real');
  assert.equal(r.status, 'ready');
  assert.deepEqual(r.status === 'ready' && r.upgraded, { from: 0, to: LEDGER_VERSION });
  const l = readLedger(dir);
  assert.equal(l.version, LEDGER_VERSION);
  assert.equal(l.categories, 2 + 20, 'existing categories are not reseeded; version 6 adds the 20 personal ones');
  assert.deepEqual(l.txns, ORIGINAL);
  assert.equal(snapshots(dir).length, 1);
  assert.equal(existsSync(markerPath(dir)), false);
});

test('an up-to-date ledger opens without a snapshot', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  const r = run(dir, 'real');
  assert.equal(r.status, 'ready');
  assert.equal(r.status === 'ready' && r.upgraded, null);
  assert.equal(snapshots(dir).length, 0);
});

test('a new install builds the ledger in one transaction, no snapshot', () => {
  const dir = tempDir();
  const r = run(dir, 'real');
  assert.equal(r.status, 'ready');
  assert.equal(readLedger(dir).version, LEDGER_VERSION);
  assert.equal(readLedger(dir).categories, 21 + 20, 'starter and personal categories written inside the upgrade');
  assert.equal(snapshots(dir).length, 0);
});

test('the snapshot is encrypted, opens with the key and not without it', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  run(dir, 'v2-good');
  const [snap] = snapshots(dir);
  const path = join(dir, 'snapshots', snap);
  assert.notEqual(readFileSync(path).subarray(0, 15).toString(), 'SQLite format 3');
  const withKey = new Database(path, { readonly: true });
  withKey.pragma(`key='${KEY}'`);
  assert.equal((withKey.prepare('SELECT COUNT(*) n FROM transactions').get() as { n: number }).n, 3);
  withKey.close();
  const noKey = new Database(path, { readonly: true });
  assert.throws(() => noKey.prepare('SELECT COUNT(*) FROM transactions').get());
  noKey.close();
});

test('the snapshot includes rows that were only in the WAL', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION, wal: true });
  const r = child('wal-child.ts', { DIR: dir });
  assert.equal(r.signal ?? (process.platform === 'win32' ? 'SIGKILL' : null), 'SIGKILL');
  assert.ok(existsSync(join(dir, 'foxrain.db-wal')), 'expected a WAL file');
  let inSnapshot = -1;
  run(dir, 'v2-good', {
    onPoint: (p, ctx) => {
      if (p !== 'after-snapshot-verified' || !ctx.snapshot) return;
      const s = new Database(ctx.snapshot, { readonly: true });
      s.pragma(`key='${KEY}'`);
      inSnapshot = (s.prepare("SELECT COUNT(*) n FROM transactions WHERE transaction_id = 'w1'").get() as { n: number }).n;
      s.close();
    },
  });
  assert.equal(inSnapshot, 1);
  assert.equal(readLedger(dir).txns.length, 4);
});

test('a failed check inside the migration rolls back: nothing changed, read-only', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  const before = sha(join(dir, 'foxrain.db'));
  const r = run(dir, 'v2-bad-check');
  assert.equal(r.status, 'read-only');
  assert.equal('message' in r && r.message, MESSAGES.failed);
  assert.equal(sha(join(dir, 'foxrain.db')), before);
  assert.equal(existsSync(markerPath(dir)), false);
});

test('a migration that changes rows it did not declare is rolled back', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  const r = run(dir, 'v2-deletes');
  assert.equal(r.status, 'read-only');
  assert.deepEqual(readLedger(dir).txns, ORIGINAL);
  assert.equal(readLedger(dir).version, LEDGER_VERSION);
});

test('a failed check after commit restores the snapshot', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  const r = run(dir, 'v2-bad-post');
  assert.equal(r.status, 'read-only');
  assert.equal('message' in r && r.message, MESSAGES.restored);
  assert.equal(assertOldOrNew(dir), LEDGER_VERSION);
  assert.equal(snapshots(dir).length, 1, 'the snapshot is kept after a restore');
});

test('running a failing upgrade again gives the same result', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  run(dir, 'v2-bad-post');
  const first = readLedger(dir);
  run(dir, 'v2-bad-post');
  assert.deepEqual(readLedger(dir), first);
});

test('a failed checkpoint keeps the snapshot and restores', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  const r = run(dir, 'v2-good', { checkpoint: () => ({ busy: 1, log: 5, checkpointed: 2 }) });
  assert.equal(r.status, 'read-only');
  assert.equal(assertOldOrNew(dir), LEDGER_VERSION);
  assert.equal(snapshots(dir).length, 1);
});

test('a newer user_version opens nothing and changes nothing', () => {
  const dir = tempDir();
  makeLedger(dir, { version: 99 });
  const before = sha(join(dir, 'foxrain.db'));
  const r = run(dir, 'v2-good');
  assert.equal(r.status, 'newer');
  assert.equal(sha(join(dir, 'foxrain.db')), before);
  assert.equal(snapshots(dir).length, 0);
  assert.equal(existsSync(markerPath(dir)), false);
});

test('low disk space blocks the upgrade: no marker, no snapshot', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  const r = run(dir, 'v2-good', { freeBytes: () => 10 });
  assert.equal(r.status, 'read-only');
  assert.match('message' in r ? r.message : '', /free disk space/);
  assert.equal(existsSync(markerPath(dir)), false);
  assert.equal(snapshots(dir).length, 0);
  assert.equal(readLedger(dir).version, LEDGER_VERSION);
});

test('a snapshot that fails to verify blocks the upgrade and is deleted', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  const r = run(dir, 'v2-good', { onPoint: (p, ctx) => p === 'after-vacuum' && ctx.snapshot && truncateSync(ctx.snapshot, 1024) });
  assert.equal(r.status, 'read-only');
  assert.equal('message' in r && r.message, MESSAGES.snapshot);
  assert.equal(snapshots(dir).length, 0);
  assert.equal(existsSync(markerPath(dir)), false);
  assert.deepEqual(readLedger(dir).txns, ORIGINAL);
});

test('only the newest 3 snapshots are kept', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  for (let v = NEXT; v <= NEXT + 4; v++) {
    const r = openLedgerSafely({ dir, key: KEY, migrations: chain(v) });
    if ('db' in r) r.db?.close();
    assert.equal(r.status, 'ready');
  }
  assert.equal(snapshots(dir).length, 3);
  assert.equal(readLedger(dir).version, NEXT + 4);
});

// ---- concurrent writes (F01) ---------------------------------------------------------------

test('between snapshot and migration a second connection can neither write nor read', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  let write: unknown = null;
  let read: unknown = null;
  const r = run(dir, 'v2-bad-post', {
    onPoint: (p, ctx) => {
      if (p !== 'after-snapshot-verified') return;
      const other = new Database(ctx.ledger, { timeout: 0 });
      other.pragma(`key='${KEY}'`);
      try {
        other.exec("INSERT INTO rules (match_field, match_text, category_id) VALUES ('description', 'sneaky', 1)");
      } catch (e) {
        write = e;
      }
      try {
        other.prepare('SELECT COUNT(*) FROM rules').get();
      } catch (e) {
        read = e;
      }
      other.close();
    },
  });
  assert.match(String(write), /locked|busy/i);
  assert.match(String(read), /locked|busy/i);
  // Forced restore: no committed write is lost, and the refused one never appeared.
  assert.equal(r.status, 'read-only');
  assert.equal(readLedger(dir).rules, 1);
  assert.deepEqual(readLedger(dir).txns, ORIGINAL);
});

test('the write gate refuses writes until it is opened, and again once closed', () => {
  const g = new WriteGate();
  assert.throws(() => g.assertWritable(), /upgrading/);
  g.open();
  g.assertWritable();
  g.close(MESSAGES.restored);
  assert.throws(() => g.assertWritable(), /read-only/);
});

// ---- crashes (F02, fourth audit finding 1) ----------------------------------------------------

const UPGRADE_POINTS = [
  'locked',
  'marker-tmp:snapshot',
  'after-marker',
  'after-vacuum',
  'marker-tmp:migrate',
  'after-snapshot-verified',
  'mid-transaction',
  'after-commit',
  'after-checkpoint-close',
  'after-post-check',
  'marker-tmp:verified',
  'after-verified',
];

for (const point of UPGRADE_POINTS) {
  test(`killed at ${point}: the next launch ends with a verified ledger`, () => {
    const dir = tempDir();
    makeLedger(dir, { version: LEDGER_VERSION });
    const c = child('upgrade-child.ts', { DIR: dir, SET: 'v2-good', FOXRAIN_TEST_CRASH_AT: point });
    assert.equal(c.status === 0 && !c.signal, false, `child was not killed at ${point}: ${c.stdout}${c.stderr}`);
    const r = run(dir, 'v2-good');
    assert.equal(r.status, 'ready', JSON.stringify(r));
    assert.equal(assertOldOrNew(dir), NEXT);
  });
}

const RESTORE_POINTS = [
  'marker-tmp:restore_staging',
  'restore-during-copy',
  'restore-after-copy',
  'restore-after-check',
  'marker-tmp:restore_replacing',
  'restore-after-journal-delete',
  'restore-after-rename',
  'marker-tmp:restore_verifying',
  'restore-after-verify',
  'marker-tmp:restore_done',
  'restore-before-marker-delete',
];

for (const point of RESTORE_POINTS) {
  test(`killed during restore at ${point}: recovery repeats safely`, () => {
    const dir = tempDir();
    makeLedger(dir, { version: LEDGER_VERSION, wal: true });
    const c = child('upgrade-child.ts', { DIR: dir, SET: 'v2-bad-post', FOXRAIN_TEST_CRASH_AT: point });
    assert.equal(c.status === 0 && !c.signal, false, `child was not killed at ${point}: ${c.stdout}${c.stderr}`);
    assert.equal(snapshots(dir).length, 1, 'the snapshot itself must survive');
    const r = run(dir, 'v2-bad-post');
    assert.equal(r.status, 'read-only', JSON.stringify(r));
    assert.equal(assertOldOrNew(dir), LEDGER_VERSION);
    // And once more: same result.
    run(dir, 'v2-bad-post');
    assert.equal(assertOldOrNew(dir), LEDGER_VERSION);
  });
}

test('a marker with a missing ledger restores it, never creates an empty one', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  child('upgrade-child.ts', { DIR: dir, SET: 'v2-good', FOXRAIN_TEST_CRASH_AT: 'after-commit' });
  assert.equal(readMarker(dir)?.stage, 'migrate');
  for (const ext of ['', '-wal', '-shm']) rmSync(join(dir, 'foxrain.db' + ext), { force: true });
  const r = run(dir, 'v2-good');
  assert.equal(r.status, 'read-only');
  assert.equal(assertOldOrNew(dir), LEDGER_VERSION);
});

test('a ledger missing with snapshots and no marker opens nothing', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  run(dir, 'v2-good');
  rmSync(join(dir, 'foxrain.db'));
  const r = run(dir, 'v2-good');
  assert.equal(r.status, 'read-only');
  assert.equal('message' in r && r.message, MESSAGES.missing);
  assert.equal(existsSync(join(dir, 'foxrain.db')), false);
});

test('a damaged snapshot during recovery is not used: read-only, nothing guessed', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  child('upgrade-child.ts', { DIR: dir, SET: 'v2-bad-post', FOXRAIN_TEST_CRASH_AT: 'after-commit' });
  const snap = readMarker(dir)!.snapshot;
  truncateSync(snap, 2048);
  const r = run(dir, 'v2-bad-post');
  assert.equal(r.status, 'read-only');
  assert.equal('message' in r && r.message, MESSAGES.unconfirmed);
  assert.ok(existsSync(markerPath(dir)), 'the marker stays until this is fixed');
});

// ---- review fixes: markers from other versions, missing ledger at cleanup ---------------------

test('a marker left by a newer Foxrain is not touched', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  child('upgrade-child.ts', { DIR: dir, SET: 'v2-good', FOXRAIN_TEST_CRASH_AT: 'after-commit' });
  const before = readFileSync(markerPath(dir), 'utf8');
  const r = run(dir, 'real'); // this app only knows version 1
  assert.equal(r.status, 'newer');
  assert.equal(readFileSync(markerPath(dir), 'utf8'), before);
});

test('recovering an older upgrade goes on to run the later migrations', () => {
  const dir = tempDir();
  makeLedger(dir, { version: 0 });
  child('upgrade-child.ts', { DIR: dir, SET: 'real', FOXRAIN_TEST_CRASH_AT: 'after-verified' });
  assert.equal((readMarker(dir) as { to: number }).to, LEDGER_VERSION);
  const r = run(dir, 'v2-good');
  assert.equal(r.status, 'ready');
  assert.equal(assertOldOrNew(dir), NEXT);
});

test('recovering a committed older upgrade also runs the later migrations', () => {
  const dir = tempDir();
  makeLedger(dir, { version: 0 });
  child('upgrade-child.ts', { DIR: dir, SET: 'real', FOXRAIN_TEST_CRASH_AT: 'after-commit' });
  const r = run(dir, 'v2-good');
  assert.equal(r.status, 'ready');
  assert.equal(assertOldOrNew(dir), NEXT);
});

test('a verified marker with a missing ledger restores the snapshot, never an empty ledger', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  child('upgrade-child.ts', { DIR: dir, SET: 'v2-good', FOXRAIN_TEST_CRASH_AT: 'after-verified' });
  assert.equal(readMarker(dir)?.stage, 'verified');
  for (const ext of ['', '-wal', '-shm']) rmSync(join(dir, 'foxrain.db' + ext), { force: true });
  const r = run(dir, 'v2-good');
  assert.equal(r.status, 'read-only');
  assert.equal(assertOldOrNew(dir), LEDGER_VERSION);
});

// ---- fifth audit: frozen migrations, startup boundary, recovery failures -------------------------

import { mkdirSync, writeFileSync } from 'node:fs';
import { openBooks } from '../src/main/ledger-startup';
import { MIGRATIONS, SCHEMA_V1 } from '../src/main/migrations';
import { SCHEMA } from '../../shared/ledger';
import { SCHEMA_072 } from './upgrade-fixtures';

const txnSha = (dir: string) => {
  const db = new Database(join(dir, 'foxrain.db'), { readonly: true });
  db.pragma(`key='${KEY}'`);
  // The columns 0.7.2 had: later versions add columns but never change these values.
  const cols = ['transaction_id', 'account_id', 'date', 'amount_cents', 'merchant', 'description', 'pending', 'category_id', 'is_business',
    'note', 'plaid_primary', 'plaid_detailed', 'duplicate_of', 'not_duplicate', 'duplicate_confirmed', 'category_source'];
  const rows = db.prepare(`SELECT ${cols.join(', ')} FROM transactions ORDER BY transaction_id`).all();
  db.close();
  return JSON.stringify(rows);
};

test('version 1 is frozen to the real 0.7.2 schema', () => {
  assert.equal(SCHEMA_V1.trim(), SCHEMA_072.replace(/^--[^\n]*\n/, '').trim());
});

test('upgrades from every earlier version, including ones that skip releases, end the same as a fresh install', () => {
  const shape = (dir: string) => {
    const db = new Database(join(dir, 'foxrain.db'), { readonly: true });
    db.pragma(`key='${KEY}'`);
    const out: Record<string, string[]> = {};
    for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY 1").all() as { name: string }[]) {
      out[name] = (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((c) => c.name).sort();
    }
    db.close();
    return out;
  };
  const fresh = tempDir();
  assert.equal(run(fresh, 'real').status, 'ready');
  for (const start of [{ old: true, version: 0 }, { version: 0 }, { version: 1 }]) {
    const dir = tempDir();
    makeLedger(dir, start);
    const r = run(dir, 'real');
    assert.equal(r.status, 'ready', JSON.stringify(start));
    assert.equal(readLedger(dir).version, LEDGER_VERSION);
    assert.deepEqual(shape(dir), shape(fresh), JSON.stringify(start));
    assert.equal(readLedger(dir).txns.length, 3);
  }
  // The shared schema the iPhone app uses still matches what the Windows migrations build.
  const shared = tempDir();
  const db = new Database(join(shared, 'foxrain.db'));
  db.pragma(`key='${KEY}'`);
  db.exec(SCHEMA);
  db.close();
  assert.deepEqual(shape(shared), shape(fresh));
});

test('opening the books changes no existing decisions (startup path)', () => {
  const dir = tempDir();
  makeLedger(dir, { version: 0 });
  const before = txnSha(dir);
  const books = openBooks({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(books.state, 'ready');
  books.db?.close();
  assert.equal(txnSha(dir), before, 'duplicate decisions and categories must be untouched');
  const again = openBooks({ dir, key: KEY, migrations: MIGRATIONS });
  again.db?.close();
  assert.equal(txnSha(dir), before);
});

test('killed during the startup upgrade: the next startup is clean and decisions are kept', () => {
  const dir = tempDir();
  makeLedger(dir, { version: 0 });
  const before = txnSha(dir);
  child('upgrade-child.ts', { DIR: dir, SET: 'real', FOXRAIN_TEST_CRASH_AT: 'mid-transaction' });
  const books = openBooks({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(books.state, 'ready');
  books.db?.close();
  assert.equal(txnSha(dir), before);
  assert.equal(readLedger(dir).version, LEDGER_VERSION);
});

test('a damaged marker changes nothing and opens read-only', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  writeFileSync(markerPath(dir), '{"stage":"migr');
  const before = sha(join(dir, 'foxrain.db'));
  const books = openBooks({ dir, key: KEY, migrations: SETS['v2-good'] });
  assert.equal(books.state, 'read-only');
  assert.equal(books.message, MESSAGES.unconfirmed);
  books.db?.close();
  assert.equal(sha(join(dir, 'foxrain.db')), before);
  assert.ok(existsSync(markerPath(dir)), 'the marker is kept for inspection');
});

test('a failed restore rename keeps the snapshot and the marker, read-only', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  const r = run(dir, 'v2-bad-post', {
    onPoint: (p, ctx) => {
      if (p !== 'restore-after-journal-delete') return;
      rmSync(ctx.ledger, { force: true });
      mkdirSync(join(ctx.ledger, 'blocker'), { recursive: true }); // the rename over a non-empty folder fails
    },
  });
  assert.equal(r.status, 'read-only');
  assert.equal('message' in r && r.message, MESSAGES.unconfirmed);
  assert.equal(snapshots(dir).length, 1);
  assert.ok(existsSync(markerPath(dir)));
  // Once the obstacle is gone, the next launch finishes the restore.
  rmSync(join(dir, 'foxrain.db'), { recursive: true, force: true });
  const again = run(dir, 'v2-bad-post');
  assert.equal(again.status, 'read-only');
  assert.equal(assertOldOrNew(dir), LEDGER_VERSION);
});

test('a full disk during restore keeps the snapshot and the marker, read-only', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  const r = run(dir, 'v2-bad-post', {
    onPoint: (p) => {
      if (p === 'restore-during-copy') throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    },
  });
  assert.equal(r.status, 'read-only');
  assert.equal('message' in r && r.message, MESSAGES.unconfirmed);
  assert.equal(existsSync(join(dir, 'foxrain.db.restore')), false, 'no partial copy left behind');
  assert.equal(snapshots(dir).length, 1);
  assert.ok(existsSync(markerPath(dir)));
  const again = run(dir, 'v2-bad-post');
  assert.equal(again.status, 'read-only');
  assert.equal(assertOldOrNew(dir), LEDGER_VERSION);
});

test('an unexpected error at startup becomes a failure state with instructions, never a throw', () => {
  const dir = tempDir();
  makeLedger(dir, { version: LEDGER_VERSION });
  mkdirSync(join(dir, 'foxrain-upgrade.json.tmp'), { recursive: true }); // marker writes now fail
  const failed = openBooks({ dir, key: KEY, migrations: SETS['v2-good'] });
  assert.equal(failed.state, 'failed');
  assert.match(failed.message ?? '', /Nothing was deleted/);
  assert.match(failed.message ?? '', /snapshots folder/);
  assert.equal(readLedger(dir).version, LEDGER_VERSION);
  assert.deepEqual(readLedger(dir).txns, ORIGINAL);
});
