// Fixes for the independent 0.11.0 audit (PR 26): extra cases beyond the auditor's file. Run from desktop/: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { money, parseCents, signed, isoDate } from '../../shared/format';

function wrap(s: Database.Database): L.LedgerDb {
  return {
    exec: async (q) => void s.exec(q),
    run: async (q, ...p) => void s.prepare(q).run(...p),
    get: async <T,>(q: string, ...p: L.SqlValue[]) => (s.prepare(q).get(...p) as T | undefined) ?? null,
    all: async <T,>(q: string, ...p: L.SqlValue[]) => s.prepare(q).all(...p) as T[],
    transaction: async (fn) => {
      s.exec('BEGIN');
      try { await fn(); s.exec('COMMIT'); } catch (e) { s.exec('ROLLBACK'); throw e; }
    },
  };
}
async function books() {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-1cfix-'));
  const s = new Database(join(dir, 'test.db'));
  s.pragma("key='test'");
  s.exec(L.SCHEMA);
  const db = wrap(s);
  await L.prepareLedger(db);
  return { db, s, close: () => (s.close(), rmSync(dir, { recursive: true, force: true })) };
}
const DEC = ['2026-12-01', '2026-12-31'] as const;
async function pair(db: L.LedgerDb) {
  const o = { kind: 'cash', default_use: 'personal', opening_balance_date: DEC[0] } as const;
  const a = await L.addManualAccount(db, { ...o, name: 'Cash', opening_balance_cents: 10000 });
  const b = await L.addManualAccount(db, { ...o, name: 'Jar', opening_balance_cents: 0 });
  const entry = { account_id: a, transfer_account_id: b, amount_cents: 2000, date: '2026-12-10', entry_key: 'move-1', direction: 'out', description: 'Move' } as const;
  return { a, b, entry };
}
const balances = async (db: L.LedgerDb) => (await L.manualAccounts(db)).map((x) => [x.name, x.balance_cents]);

test('C2: the survivor of a deleted transfer side waits in Review; Not a transfer resolves it; Confirm is refused', async () => {
  const { db, close } = await books();
  const { entry } = await pair(db);
  await L.addManualEntry(db, entry);
  const [p] = await L.transferLinks(db, await master(db), ['confirmed']);
  await L.deleteManualEntry(db, p.out.transaction_id);
  assert.deepEqual(await balances(db), [['Cash', 10000], ['Jar', 2000]], 'the survivor keeps its amount');
  const [open] = await L.transferLinks(db, await master(db), ['needs_review']);
  assert.equal(open.in, null, 'shown with its missing side');
  assert.equal((await L.profitAndLoss(db, await master(db), ...DEC)).provisional, true);
  await assert.rejects(L.decideTransfer(db, open.id, 'confirm'), /no longer in your books/);
  await L.decideTransfer(db, open.id, 'reject');
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).transfers, 0);
  // Deleting the survivor too removes the pair.
  await L.deleteManualEntry(db, open.out.transaction_id);
  assert.equal(await db.get('SELECT 1 AS x FROM transfer_links'), null);
  close();
});

test('C2: deleting both sides one after the other leaves no transfer behind', async () => {
  const { db, close } = await books();
  const { entry } = await pair(db);
  await L.addManualEntry(db, entry);
  const [p] = await L.transferLinks(db, await master(db), ['confirmed']);
  await L.deleteManualEntry(db, p.in!.transaction_id);
  await L.deleteManualEntry(db, p.out.transaction_id);
  assert.equal(await db.get('SELECT 1 AS x FROM transfer_links'), null);
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).total, 0);
  close();
});

test('C3: a transfer that can’t be confirmed saves nothing; a save interrupted before 0.12.1 is finished by the retry', async () => {
  const { db, close } = await books();
  const { a, entry } = await pair(db);
  const eur = await L.addManualAccount(db, { name: 'Euro', kind: 'cash', currency_code: 'EUR', default_use: 'personal' });
  await assert.rejects(L.addManualEntry(db, { ...entry, transfer_account_id: eur, entry_key: 'x' }), /same currency/);
  assert.equal(await db.get("SELECT 1 AS x FROM transactions WHERE origin = 'manual'"), null);
  // An old half-saved transfer: both rows and a suggested link, no confirmation.
  const id = await L.addManualEntry(db, entry);
  await db.run("UPDATE transfer_links SET status = 'suggested'");
  await db.run("UPDATE transactions SET category_id = NULL, category_source = NULL WHERE origin = 'manual'");
  assert.equal(await L.addManualEntry(db, entry), id);
  assert.equal((await L.transferLinks(db, await master(db), ['confirmed'])).length, 1);
  assert.deepEqual((await balances(db)).sort(), [['Cash', 8000], ['Euro', null], ['Jar', 2000]]);
  void a;
  close();
});

test('C4: removing an account with an entry saved first is refused; once removed, saving to it fails cleanly', async () => {
  const { db, close } = await books();
  const { a, b, entry } = await pair(db);
  await L.addManualEntry(db, entry);
  await assert.rejects(L.removeManualAccount(db, a), /entries first/);
  const c = await L.addManualAccount(db, { name: 'Spare', kind: 'cash', default_use: 'personal' });
  await L.removeManualAccount(db, c);
  await assert.rejects(L.addManualEntry(db, { ...entry, account_id: c, transfer_account_id: b, entry_key: 'y' }), /manual account/);
  assert.equal((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM transactions"))!.n, 2);
  close();
});

test('C1: ordinary amounts still work, and the ledger refuses an unsafe number', async () => {
  assert.deepEqual(['$1,234.56', '1234.5', '-$12.00', '0.07', '12,345,678.90'].map(parseCents), [123456, 123450, -1200, 7, 1234567890]);
  assert.deepEqual(['5,00', '1,23', '5.123', '5 0', '$', '--5', '-$-5', '5e3'].map(parseCents), [null, null, null, null, null, null, null, null]);
  const { db, close } = await books();
  const { entry } = await pair(db);
  await assert.rejects(L.addManualEntry(db, { ...entry, transfer_account_id: undefined, amount_cents: 2 ** 60, entry_key: 'big' }), /more than 0/);
  close();
});

test('C7: an amount in another currency shows its code, never a dollar sign', () => {
  assert.equal(money(50000, 'EUR'), '500.00 EUR');
  assert.equal(money(-1250, 'EUR'), '−12.50 EUR');
  assert.equal(money(1250, 'USD'), '$12.50');
  assert.equal(signed(2000, 'GBP'), '−20.00 GBP');
  assert.equal(signed(-2000, null), '+$20.00');
});

test('C6: the default date is the local calendar day', () => {
  const late = new Date(2026, 11, 31, 20, 30); // 8:30 p.m. local on 31 December
  assert.equal(isoDate(late), '2026-12-31');
});

// 0.12.1 follow-up (PR 29): wording and unchecked currencies.
import { moneyChecked, transferNote, balanceLine } from '../../shared/format';
import { master, accountsCtx } from './profile-ctx';
test('0.12.1 follow-up: a missing transfer side is said plainly, and a manual edit isn’t blamed on the bank', () => {
  const m = { origin: 'manual' }, k = { origin: 'bank' };
  assert.equal(transferNote({ status: 'needs_review', out: m, in: null, ambiguous: false }), 'The other side is no longer in your books. Only this side is left.');
  assert.equal(transferNote({ status: 'needs_review', out: m, in: m, ambiguous: false }), 'Changed Since You Entered It');
  assert.equal(transferNote({ status: 'needs_review', out: k, in: k, ambiguous: false }), 'Changed by the Bank');
  assert.equal(transferNote({ status: 'needs_review', out: m, in: k, ambiguous: false }), 'Changed Since You Confirmed It');
  assert.equal(transferNote({ status: 'suggested', out: k, in: k, ambiguous: false }), '');
});

test('0.12.1 follow-up: two manual entries matched by Foxrain and then edited aren’t blamed on the bank', async () => {
  const { db, close } = await books();
  const o = { kind: 'cash', default_use: 'personal', opening_balance_date: DEC[0] } as const;
  const cash = await L.addManualAccount(db, { ...o, name: 'Cash', opening_balance_cents: 10000 });
  const jar = await L.addManualAccount(db, { ...o, name: 'Jar', opening_balance_cents: 0 });
  const out = await L.addManualEntry(db, { account_id: cash, amount_cents: 2000, date: '2026-12-10', entry_key: 'a', direction: 'out', description: 'Move to Jar' });
  await L.addManualEntry(db, { account_id: jar, amount_cents: 2000, date: '2026-12-10', entry_key: 'b', direction: 'in', description: 'From Cash' });
  const [s] = await L.transferLinks(db, await master(db));
  assert.ok(s, 'Foxrain suggested the pair');
  await L.decideTransfer(db, s.id, 'confirm');
  await L.updateManualEntry(db, out, { amount_cents: 2500, direction: 'out', date: '2026-12-10', description: 'Move to Jar' });
  const [l] = await L.transferLinks(db, await master(db), ['needs_review']);
  assert.equal(l.status, 'needs_review');
  assert.equal(transferNote(l), 'Changed Since You Entered It');
  close();
});
test('0.12.1 follow-up: dollars only for confirmed US dollars', () => {
  assert.equal(moneyChecked(500, 'USD', 'confirmed_usd'), '$5.00');
  assert.equal(moneyChecked(500, 'EUR', 'confirmed_foreign'), '5.00 EUR');
  assert.equal(moneyChecked(500, 'USD', 'unknown'), '5.00 USD (currency not checked)');
  assert.equal(moneyChecked(500, null, 'unknown'), '5.00 (currency not checked)');
  assert.equal(balanceLine({ current_cents: 50000, available_cents: 45000, currency_code: 'USD', observed_at: '', source: 'transactions_sync', source_as_of: null }),
    'Balance $500.00 · Available $450.00 · Bank didn’t say how current this is');
});
