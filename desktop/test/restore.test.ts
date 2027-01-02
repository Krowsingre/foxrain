// 2B.1 · Back up books and Restore from backup on Windows: the checked write, the safety copy,
// the staged restore and the swap that the next launch finishes or undoes. Real encrypted driver.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import * as B from '../../shared/backup';
import { openLedgerSafely, markerPath } from '../src/main/safe-upgrade';
import { MIGRATIONS, LEDGER_VERSION } from '../src/main/migrations';
import { wrapSqlite } from '../src/main/ledger-startup';
import { finishSwap, openBackup, recoverRestore, restorePreview, stageRestore, writeBackup, RESTORE_MARKER, RESTORE_MESSAGES } from '../src/main/backup-restore';

const FAST = { N: 2 ** 10, r: 8, p: 1 };

function books(dir: string, key: string) {
  const r = openLedgerSafely({ dir, key, migrations: MIGRATIONS });
  assert.equal(r.status, 'ready');
  const s = (r as { db: Database.Database }).db;
  return { s, db: wrapSqlite(s) };
}

const acct = (id: string): L.PlaidAccount => ({ account_id: id, name: 'Checking', mask: '1111', type: 'depository', subtype: 'checking', balances: { current: 0, iso_currency_code: 'USD' } });
const tx = (id: string, o: Partial<L.PlaidTransaction> = {}): L.PlaidTransaction => ({
  transaction_id: id, account_id: 'chk', date: '2026-12-10', amount: 10, merchant_name: null, name: id, pending: false, iso_currency_code: 'USD', ...o,
});
const bank = (rows: L.PlaidTransaction[]) => ({
  sync: async (item: string) => ({ item_id: item, next_cursor: 'cur-1', has_more: false, accounts: [acct('chk')], added: rows, modified: [], removed: [], transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE' }),
  removeItem: async () => ({ ok: true }),
}) as unknown as L.Api;

/** Books with a few rows and a note, in `dir`, under `key`. */
async function filled(dir: string, key: string, note: string, rows: L.PlaidTransaction[]) {
  const b = books(dir, key);
  await L.saveLinkedItem(b.db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(b.db, bank(rows));
  await L.setNote(b.db, rows[0].transaction_id, note);
  return b;
}
const notes = (s: Database.Database) => (s.prepare("SELECT note FROM transactions WHERE note IS NOT NULL ORDER BY note").all() as { note: string }[]).map((r) => r.note);

/** A backup of other books (their own key) as a file, and its parsed contents. */
async function backupFile(root: string) {
  const other = await filled(join(root, 'other'), 'key-other', 'From the backup', [tx('b1', { amount: -200, name: 'Backup payment' }), tx('b2', { amount: 30 })]);
  const file = join(root, 'Foxrain backup.foxrain-backup');
  await writeBackup(other.db, file, 'correct horse', '0.14.0', FAST);
  other.s.close();
  return { file, parsed: await openBackup(new Uint8Array(readFileSync(file)), 'correct horse') };
}

test('2B.1: a backup is written under a temporary name, checked, then renamed; only its password opens it', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'foxrain-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { file, parsed } = await backupFile(root);
  assert.ok(existsSync(file));
  assert.ok(!readdirSync(root).some((f) => f.endsWith('.partial')), 'no temporary file left');
  assert.equal(parsed.header.ledger_version, LEDGER_VERSION);
  await assert.rejects(openBackup(new Uint8Array(readFileSync(file)), 'wrong'), (e: Error) => e.message === B.BACKUP_MESSAGES.wrong_password);
  const cut = readFileSync(file).subarray(0, statSync(file).size - 20);
  await assert.rejects(openBackup(new Uint8Array(cut), 'correct horse'), B.BackupError);
  const x = await filled(join(root, 'x'), 'k', 'n', [tx('x1')]);
  await assert.rejects(writeBackup(x.db, join(root, 'y.foxrain-backup'), '', '0.14.0', FAST), /password/);
  x.s.close();
});

test('2B.1: restoring replaces the books with the backup, after a safety copy; the restored banks have no live cursor', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'foxrain-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { parsed } = await backupFile(root);
  const dir = join(root, 'live');
  const live = await filled(dir, 'key-live', 'Current books', [tx('l1', { amount: 45, name: 'Current purchase' })]);
  writeFileSync(join(dir, 'master-check.json'), JSON.stringify({ from: 6 }));
  const preview = await restorePreview(parsed, live.db);
  assert.equal(preview.backup.transactions, 2);
  assert.equal(preview.current.transactions, 1);
  assert.deepEqual(preview.backup.banks, ['Blue Bank']);
  assert.ok(preview.current.last_change);
  const m = await stageRestore({ dir, key: 'key-live', live: live.s, parsed });
  assert.deepEqual(notes(live.s), ['Current books'], 'staging doesn’t touch the current books');
  live.s.close();
  assert.equal(finishSwap(dir, m), 'restored');
  const after = books(dir, 'key-live');
  assert.deepEqual(notes(after.s), ['From the backup']);
  assert.equal((after.s.prepare("SELECT sync_cursor FROM bank_items WHERE item_id = 'i1'").get() as { sync_cursor: string | null }).sync_cursor, null);
  assert.equal(after.s.pragma('user_version', { simple: true }), LEDGER_VERSION);
  assert.ok(!existsSync(join(dir, RESTORE_MARKER)) && !existsSync(join(dir, 'restore-staging')) && !existsSync(join(dir, 'foxrain.replaced.db')));
  assert.ok(!existsSync(join(dir, 'master-check.json')), 'a pending Master check was about the replaced books');
  // The safety copy of the books that were replaced opens with this device's key and has their note.
  const copy = readdirSync(join(dir, 'snapshots')).find((f) => f.endsWith('-before-restore.db'))!;
  const s = new Database(join(dir, 'snapshots', copy), { readonly: true });
  s.pragma("key='key-live'");
  assert.deepEqual(notes(s), ['Current books']);
  s.close();
  // The first sync is a full download that adds nothing twice.
  await L.syncAll(after.db, bank([tx('b1', { amount: -200, name: 'Backup payment' }), tx('b2', { amount: 30 })]));
  assert.equal((after.s.prepare('SELECT COUNT(*) AS n FROM transactions').get() as { n: number }).n, 2);
  after.s.close();
  // Nothing readable is left on disk: every file is encrypted.
  const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));
  for (const f of files(root)) assert.ok(!readFileSync(f).includes('From the backup'), `${f} holds no plain text`);
});

const STAGE_POINTS = ['after-snapshot', 'after-fill', 'before-marker'];
const SWAP_POINTS = ['after-marker', 'before-step-aside', 'after-step-aside', 'after-rename'];
for (const point of [...STAGE_POINTS, ...SWAP_POINTS]) {
  test(`2B.1: Foxrain stopping at ${point} leaves whole books: ${STAGE_POINTS.includes(point) ? 'the current ones' : 'the restored ones'} after the next launch`, async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'foxrain-restore-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const { parsed } = await backupFile(root);
    const dir = join(root, 'live');
    const live = await filled(dir, 'key-live', 'Current books', [tx('l1')]);
    const stop = (p: string) => { if (p === point) throw new Error(`stopped at ${p}`); };
    let m: Awaited<ReturnType<typeof stageRestore>> | null = null;
    try {
      m = await stageRestore({ dir, key: 'key-live', live: live.s, parsed, hit: stop });
    } catch (e) {
      assert.match(String(e), /stopped|didn’t pass/);
    }
    live.s.close();
    if (m) assert.throws(() => finishSwap(dir, m!, stop), /stopped/);
    // The next launch.
    recoverRestore(dir);
    const after = books(dir, 'key-live');
    assert.deepEqual(notes(after.s), STAGE_POINTS.includes(point) ? ['Current books'] : ['From the backup']);
    assert.equal(after.s.pragma('integrity_check', { simple: true }), 'ok');
    after.s.close();
    assert.ok(!existsSync(join(dir, RESTORE_MARKER)) && !existsSync(join(dir, 'restore-staging')));
    // And a second launch changes nothing.
    assert.equal(recoverRestore(dir), 'none');
  });
}

test('2B.1: restored books changed after they were checked are never swapped in', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'foxrain-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { parsed } = await backupFile(root);
  const dir = join(root, 'live');
  const live = await filled(dir, 'key-live', 'Current books', [tx('l1')]);
  const m = await stageRestore({ dir, key: 'key-live', live: live.s, parsed });
  live.s.close();
  writeFileSync(m.staged, Buffer.concat([readFileSync(m.staged), Buffer.from('x')]));
  assert.equal(recoverRestore(dir), 'undone');
  const after = books(dir, 'key-live');
  assert.deepEqual(notes(after.s), ['Current books']);
  after.s.close();
});

test('2B.1: no restore while an upgrade of the books is unfinished', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'foxrain-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { parsed } = await backupFile(root);
  const dir = join(root, 'live');
  const live = await filled(dir, 'key-live', 'Current books', [tx('l1')]);
  writeFileSync(markerPath(dir), JSON.stringify({ from: 7, to: 8, snapshot: 'x', stage: 'snapshot', startedAt: '' }));
  await assert.rejects(stageRestore({ dir, key: 'key-live', live: live.s, parsed }), (e: Error) => e.message === RESTORE_MESSAGES.upgrading);
  live.s.close();
  rmSync(markerPath(dir));
});

test('2B.1: a backup from ledger version 7 restores and is upgraded to the latest', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'foxrain-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r7 = openLedgerSafely({ dir: join(root, 'v7'), key: 'k7', migrations: MIGRATIONS.filter((m) => m.to <= 7) });
  assert.equal(r7.status, 'ready');
  const v7 = (r7 as { db: Database.Database }).db;
  await L.saveLinkedItem(wrapSqlite(v7), 'i1', 'Blue Bank', null);
  v7.prepare("INSERT INTO accounts (account_id, item_id, name) VALUES ('chk', 'i1', 'Checking')").run();
  v7.prepare("INSERT INTO transactions (transaction_id, account_id, date, amount_cents, description, note) VALUES ('o1', 'chk', '2026-12-02', 500, 'Old', 'Seven')").run();
  const { text } = await B.exportStream(wrapSqlite(v7), '0.13.2', (await import('../src/main/backup-crypto')).backupCrypto);
  v7.close();
  const parsed = B.parseStream(text, LEDGER_VERSION, (await import('../src/main/backup-crypto')).backupCrypto);
  assert.equal(parsed.header.ledger_version, 7);
  const dir = join(root, 'live');
  const live = await filled(dir, 'key-live', 'Current books', [tx('l1')]);
  const m = await stageRestore({ dir, key: 'key-live', live: live.s, parsed });
  live.s.close();
  finishSwap(dir, m);
  const after = books(dir, 'key-live');
  assert.equal(after.s.pragma('user_version', { simple: true }), LEDGER_VERSION);
  assert.deepEqual(notes(after.s), ['Seven']);
  after.s.close();
});
