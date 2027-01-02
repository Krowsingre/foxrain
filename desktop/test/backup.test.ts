// Phase 2B.0 · the portable backup format, proven before any interface (next-phase plan 2B.0).
// Real encrypted driver (better-sqlite3-multiple-ciphers). "Another device" is books with a
// different database key: DPAPI and the Keychain only ever protect that key, and the backup
// never contains it. The iPhone side is its own crypto code (noble and fflate) and its own
// schema path (SCHEMA + prepareLedger); expo-sqlite itself isn't run here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import * as B from '../../shared/backup';
import { backupCrypto as node } from '../src/main/backup-crypto';
import { makeBackupCrypto } from '../../app/src/backup-crypto-core';
import { openLedgerSafely } from '../src/main/safe-upgrade';
import { MIGRATIONS } from '../src/main/migrations';

const phone = makeBackupCrypto((n) => new Uint8Array(randomBytes(n)));
// Tests use a cheaper scrypt; the format stores the cost, and one test uses the real one.
const FAST = { N: 2 ** 10, r: 8, p: 1 };
const V = 8;

function wrap(s: Database.Database): L.LedgerDb {
  return {
    exec: async (q) => void s.exec(q),
    run: async (q, ...p) => void s.prepare(q).run(...p),
    get: async <T,>(q: string, ...p: L.SqlValue[]) => (s.prepare(q).get(...p) as T | undefined) ?? null,
    all: async <T,>(q: string, ...p: L.SqlValue[]) => s.prepare(q).all(...p) as T[],
    transaction: async (fn) => {
      s.exec('BEGIN');
      try {
        await fn();
        s.exec('COMMIT');
      } catch (e) {
        s.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

/** Books the iPhone way: its schema, then prepareLedger. */
async function phoneBooks(dir: string, key: string) {
  const s = new Database(join(dir, 'phone.db'));
  s.pragma(`key='${key}'`);
  s.exec(L.SCHEMA);
  const db = wrap(s);
  await L.prepareLedger(db);
  return { s, db };
}

/** Books the Windows way: the safe-upgrade runner's frozen migrations. */
function windowsBooks(dir: string, key: string) {
  const r = openLedgerSafely({ dir, key, migrations: MIGRATIONS });
  assert.equal(r.status, 'ready');
  const s = (r as { db: Database.Database }).db;
  return { s, db: wrap(s) };
}

const acct = (id: string, o: Partial<L.PlaidAccount> = {}): L.PlaidAccount => ({
  account_id: id, name: 'Checking', mask: '1111', type: 'depository', subtype: 'checking', balances: { current: 0, iso_currency_code: 'USD' }, ...o,
});
const tx = (id: string, o: Partial<L.PlaidTransaction> = {}): L.PlaidTransaction => ({
  transaction_id: id, account_id: 'chk', date: '2026-12-10', amount: 10, merchant_name: null, name: id, pending: false, iso_currency_code: 'USD', ...o,
});
const ACCOUNTS = { i1: [acct('chk', { balances: { current: 5000, iso_currency_code: 'USD' } }), acct('sav', { name: 'Savings', mask: '2222', subtype: 'savings', balances: { current: 700, iso_currency_code: 'USD' } })] };
const ROWS = [
  tx('inc', { amount: -1000, name: 'Client payment' }),
  tx('pap', { amount: 25, name: 'Paper Café' }),
  tx('pap2', { amount: 25, name: 'Paper Café' }),
  tx('out', { amount: 500, name: 'Transfer to savings', date: '2026-12-12' }),
  tx('in', { account_id: 'sav', amount: -500, name: 'Transfer from checking', date: '2026-12-12' }),
];
function bank(rows = ROWS, calls: string[] = []) {
  return {
    sync: async (item: string, cursor: string | null) => {
      calls.push(`${item}:${cursor ?? 'none'}`);
      return { item_id: item, next_cursor: `c${calls.length}`, has_more: false, accounts: ACCOUNTS[item as 'i1'] ?? [], added: rows, modified: [], removed: [], transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE' };
    },
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api;
}

/** A ledger with one of most kinds of decision: rule, note, use, duplicate, transfer, manual account, profile. */
async function rich(db: L.LedgerDb) {
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank());
  const cats = await L.categories(db);
  const id = (n: string) => cats.find((c) => c.name === n)!.id;
  await L.setCategory(db, 'inc', id('Sales / revenue'));
  await L.setNote(db, 'inc', 'Invoice 14 — paid');
  await L.addRule(db, 'paper', id('Supplies'));
  await L.setUse(db, 'pap', 'business');
  const dup = await db.get<{ id: string }>('SELECT transaction_id AS id FROM transactions WHERE duplicate_of IS NOT NULL');
  assert.ok(dup, 'the fixture has a possible duplicate');
  await L.decideDuplicate(db, dup.id, 'confirm');
  await L.findTransfers(db);
  const pair = await db.get<{ id: number }>("SELECT id FROM transfer_links WHERE status = 'suggested'");
  assert.ok(pair, 'the fixture has a suggested transfer');
  await L.decideTransfer(db, pair.id, 'confirm');
  await L.addManualAccount(db, { name: 'Cash', kind: 'cash', currency_code: 'USD', opening_balance_cents: 10000, opening_balance_date: '2026-12-01', default_use: 'personal' });
  const p = await L.addProfile(db, 'Business', 'business');
  await L.setProfileAccount(db, p, (await db.get<{ id: number }>("SELECT ledger_account_id AS id FROM accounts WHERE account_id = 'chk'"))!.id, 'business');
  await L.setProfilePref(db, p, 'headline', 'pnl');
}

test('2B.0: the allowlist covers every table and column, on both schema paths, and nothing more', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-backup-'));
  try {
    const shapes: [string, Database.Database][] = [['iPhone', (await phoneBooks(dir, 'k1')).s], ['Windows', windowsBooks(dir, 'k2').s]];
    for (const [label, s] of shapes) {
      assert.equal((s.pragma('user_version', { simple: true }) as number), V, label);
      const tables = (s.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
      assert.deepEqual(tables, Object.keys(B.BACKUP_POLICY[V]).sort(), `${label}: every table has a policy, and every policy a table`);
      for (const t of tables) {
        const cols = (s.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).map((c) => c.name);
        const p = B.BACKUP_POLICY[V][t];
        assert.ok(p.include, t);
        if (p.include) assert.deepEqual([...cols].sort(), [...p.columns].sort(), `${label}: ${t} columns all declared`);
      }
      s.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('2B.0: nothing secret or device-bound is in the ledger to back up', () => {
  const all = Object.values(B.BACKUP_POLICY[V]).flatMap((p) => (p.include ? p.columns : []));
  for (const c of all) assert.doesNotMatch(c, /token|secret|password|access_/i, c);
  assert.deepEqual(B.BACKUP_POLICY[V].bank_items.include && B.BACKUP_POLICY[V].bank_items.exclude, {
    sync_cursor: 'the live cursor: a restored bank starts a fresh full download, matched to the rows it already has',
  });
});

for (const [from, to] of [['Windows', 'iPhone'], ['iPhone', 'Windows'], ['Windows', 'Windows']] as const) {
  test(`2B.0: ${from} to ${to}, with a different device key and only the password`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'foxrain-backup-'));
    const a = mkdtempSync(join(dir, 'a-'));
    const b = mkdtempSync(join(dir, 'b-'));
    try {
      const src = from === 'Windows' ? windowsBooks(a, 'device-one-key') : await phoneBooks(a, 'device-one-key');
      await rich(src.db);
      const before = await B.fingerprint(src.db);
      const pnl = async (db: L.LedgerDb) => { const r = await L.profitAndLoss(db, await L.masterContext(db), '2026-12-01', '2026-12-31', new Date('2026-12-20')); return [r.income_cents, r.expense_cents, r.at_risk, r.provisional_reasons]; };
      const report = await pnl(src.db);
      const sealer = from === 'Windows' ? node : phone;
      const { text, header } = await B.exportStream(src.db, '0.14.0', sealer);
      const file = await B.seal(text, 'correct horse', sealer, FAST);
      src.s.close();

      const dst = to === 'Windows' ? windowsBooks(b, 'device-two-key') : await phoneBooks(b, 'device-two-key');
      const opener = to === 'Windows' ? node : phone;
      const parsed = B.parseStream(await B.unseal(file, 'correct horse', opener), V, opener);
      assert.deepEqual(parsed.header.summary, header.summary);
      await B.restoreInto(dst.db, parsed);
      assert.deepEqual(await B.fingerprint(dst.db), before, 'gross income, gross expenses, rules and decisions identical');
      assert.deepEqual(await pnl(dst.db), report, 'the same report');
      assert.equal((await dst.db.get<{ c: string | null }>('SELECT sync_cursor AS c FROM bank_items'))!.c, null, 'no live cursor after a restore');
      dst.s.close();
      // The new books opened with the other key only: the first key can't read them.
      const wrong = new Database(join(b, to === 'Windows' ? 'foxrain.db' : 'phone.db'));
      wrong.pragma("key='device-one-key'");
      assert.throws(() => wrong.prepare('SELECT COUNT(*) FROM transactions').get());
      wrong.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('2B.0: Windows and iPhone crypto produce files the other opens, at the real cost', async () => {
  const text = 'header\nrow “one”\n';
  assert.equal(await B.unseal(await B.seal(text, 'pässword', node), 'pässword', phone), text);
  assert.equal(await B.unseal(await B.seal(text, 'pässword', phone, FAST), 'pässword', node), text);
  assert.deepEqual(node.sha256(new Uint8Array([1, 2, 3])), phone.sha256(new Uint8Array([1, 2, 3])));
});

test('2B.0: wrong password, altered or cut files, and newer or unknown backups are refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-backup-'));
  try {
    const src = await phoneBooks(dir, 'k');
    await rich(src.db);
    const { text } = await B.exportStream(src.db, '0.14.0', node);
    const file = await B.seal(text, 'pw', node, FAST);
    await assert.rejects(B.unseal(file, 'not it', node), (e: B.BackupError) => e.code === 'wrong_password');
    const altered = file.slice();
    altered[altered.length - 40] ^= 1;
    await assert.rejects(B.unseal(altered, 'pw', node), (e: B.BackupError) => e.code === 'wrong_password');
    await assert.rejects(B.unseal(file.slice(0, file.length - 10), 'pw', node), (e: B.BackupError) => e.code === 'wrong_password');
    await assert.rejects(B.unseal(new TextEncoder().encode('SQLite format 3\0'), 'pw', node), (e: B.BackupError) => e.code === 'not_a_backup');
    // Inside the envelope: a newer ledger, an unknown table, or a changed row.
    const [head, ...rest] = text.split('\n');
    const h = JSON.parse(head);
    const redo = (o: object, body = rest.join('\n')) => `${JSON.stringify(o)}\n${body}`;
    assert.throws(() => B.parseStream(redo({ ...h, ledger_version: V + 1 }), V, node), (e: B.BackupError) => e.code === 'newer');
    assert.throws(() => B.parseStream(redo({ ...h, tables: [...h.tables, { name: 'evil', columns: ['x'], rows: 0, sha256: '' }] }), V, node), /doesn’t know: evil/);
    assert.throws(() => B.parseStream(redo({ ...h, tables: h.tables.map((t: B.BackupTable) => (t.name === 'rules' ? { ...t, columns: [...t.columns, 'sql'] } : t)) }), V, node), /columns don’t match/);
    assert.throws(() => B.parseStream(text.replace('Invoice 14', 'Invoice 15'), V, node), (e: B.BackupError) => e.code === 'damaged');
    src.s.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('2B.0: no unencrypted copy is written anywhere', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-backup-'));
  try {
    const src = await phoneBooks(dir, 'k');
    await rich(src.db);
    const { text } = await B.exportStream(src.db, '0.14.0', node);
    const file = await B.seal(text, 'pw', node, FAST);
    const dst = windowsBooks(join(dir, 'w'), 'k2');
    await B.restoreInto(dst.db, B.parseStream(await B.unseal(file, 'pw', node), V, node));
    src.s.close();
    dst.s.close();
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));
    for (const f of files(dir)) assert.ok(!readFileSync(f).includes('Invoice 14'), `plaintext found in ${f}`);
    assert.ok(!Buffer.from(file).includes('Invoice 14'), 'the backup itself is encrypted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('2B.0: the first sync after a restore is a fresh download that adds no duplicates and keeps decisions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-backup-'));
  try {
    const src = await phoneBooks(dir, 'k');
    await rich(src.db);
    const { text } = await B.exportStream(src.db, '0.14.0', node);
    src.s.close();
    const dst = windowsBooks(join(dir, 'w'), 'k2');
    await B.restoreInto(dst.db, B.parseStream(text, V, node));
    const before = await B.fingerprint(dst.db);
    const calls: string[] = [];
    await L.syncAll(dst.db, bank(ROWS, calls));
    assert.deepEqual(calls, ['i1:none'], 'no cursor carried over: a full download');
    assert.deepEqual(await B.fingerprint(dst.db), before, 'same rows, notes and decisions');
    dst.s.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('2B.0: restore needs books at the backup’s ledger version', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-backup-'));
  try {
    const src = await phoneBooks(dir, 'k');
    const parsed = B.parseStream((await B.exportStream(src.db, '0.14.0', node)).text, V, node);
    src.s.exec('PRAGMA user_version = 6');
    await assert.rejects(B.restoreInto(src.db, parsed), /ledger version/);
    src.s.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('2B.0: restored history coverage is marked restored until a sync made after the restore', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-backup-'));
  try {
    const src = await phoneBooks(dir, 'k');
    await rich(src.db);
    await L.refreshCoverage(src.db);
    const states = (db: Database.Database) => db.prepare("SELECT state, evidence FROM coverage_intervals WHERE superseded_at IS NULL AND source = 'sync' AND state = 'provider_complete'").all() as { state: string; evidence: string }[];
    const before = states(src.s);
    assert.ok(before.length > 0, 'the fixture has verified history');
    const { text } = await B.exportStream(src.db, '0.14.0', node);
    src.s.close();
    const dst = windowsBooks(join(dir, 'w'), 'k2');
    await B.restoreInto(dst.db, B.parseStream(text, V, node));
    const restored = states(dst.s);
    assert.equal(restored.length, before.length, 'the same intervals still count');
    assert.ok(restored.every((r) => JSON.parse(r.evidence).restored === true), 'each is marked restored');
    await L.syncAll(dst.db, bank());
    await L.refreshCoverage(dst.db);
    const after = states(dst.s);
    assert.ok(after.some((r) => !JSON.parse(r.evidence).restored), 'a sync after the restore verifies from then on');
    dst.s.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
