// Profiles plan F2 · Account coverage (docs/plans/2026-12-29-profiles-plan.md).
// The sync log is the evidence. Most tests write it directly with chosen dates, because a
// real sync is stamped with today's clock. Run from desktop/: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { historyItemText } from '../../shared/format';
import { master, accountsCtx } from './profile-ctx';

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
async function books() {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-f2-'));
  const s = new Database(join(dir, 'test.db'));
  s.pragma("key='test'");
  s.exec(L.SCHEMA);
  const db = wrap(s);
  await L.prepareLedger(db);
  return { db, s, close: () => (s.close(), rmSync(dir, { recursive: true, force: true })) };
}
const acct = (id: string, o: Partial<L.PlaidAccount> = {}): L.PlaidAccount => ({ account_id: id, name: 'Checking', mask: '1111', type: 'depository', subtype: 'checking', balances: { current: 0 }, ...o });
const tx = (id: string, o: Partial<L.PlaidTransaction> = {}): L.PlaidTransaction => ({
  transaction_id: id, account_id: 'chk', date: '2026-10-10', amount: 10, merchant_name: null, name: id, pending: false, iso_currency_code: 'USD', ...o,
});
function bank(p: { added?: L.PlaidTransaction[]; status?: string | null; fail?: boolean }) {
  return {
    sync: async (item: string) => {
      if (p.fail) throw new Error('ITEM_LOGIN_REQUIRED');
      return { item_id: item, next_cursor: 'c', has_more: false, accounts: [acct('chk'), acct('sav', { name: 'Savings', mask: '2222', subtype: 'savings' })],
        added: p.added ?? [], modified: [], removed: [], transactions_update_status: p.status ?? null };
    },
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api;
}
const NOW = new Date('2026-12-31T12:00:00Z');
const ledgerId = async (db: L.LedgerDb, account_id: string) => (await db.get<{ id: number }>('SELECT ledger_account_id AS id FROM accounts WHERE account_id = ?', account_id))!.id;
type Log = [result: 'ok' | 'error', day: string, before: string | null, after: string | null, status?: string | null];
async function evidence(db: L.LedgerDb, logs: Log[]) {
  await db.run('DELETE FROM sync_log');
  for (const [result, day, before, after, status] of logs) {
    await db.run("INSERT INTO sync_log (item_id, started_at, finished_at, result, cursor_before, cursor_after, history_status) VALUES ('i1', ?, ?, ?, ?, ?, ?)",
      `${day} 08:00:00`, `${day} 08:00:05`, result, before, after, status !== undefined ? status : result === 'ok' ? 'HISTORICAL_UPDATE_COMPLETE' : null);
  }
  await L.refreshCoverage(db, NOW);
}
const intervals = (db: L.LedgerDb, id: number) => db.all<{ from_date: string; to_date: string; state: string }>(
  "SELECT from_date, to_date, state FROM coverage_intervals WHERE ledger_account_id = ? AND superseded_at IS NULL AND source <> 'statement' ORDER BY from_date", id);
const q = async (db: L.LedgerDb, ids: number[], m: string) => (await L.monthQualifies(db, ids, m)).status;

/** Checking linked 1 June 2026 with rows from 5 March; savings' first row is 10 October. */
async function linked() {
  const b = await books();
  await L.saveLinkedItem(b.db, 'i1', 'Blue Bank', 'ins_blue');
  await b.db.run("UPDATE bank_items SET linked_at = '2026-06-01 09:00:00' WHERE item_id = 'i1'");
  await L.syncAll(b.db, bank({ added: [tx('first', { date: '2026-03-05' }), tx('sep', { date: '2026-09-12', amount: 40 }), tx('dep', { date: '2026-09-20', amount: -800 }),
    tx('s1', { account_id: 'sav', date: '2026-10-10', amount: -50 })] }));
  return { ...b, chk: await ledgerId(b.db, 'chk'), sav: await ledgerId(b.db, 'sav') };
}
const STEADY: Log[] = [
  ['ok', '2026-06-01', null, 'c1', 'INITIAL_UPDATE_COMPLETE'],
  ['ok', '2026-06-02', 'c1', 'c2'],
  ['ok', '2026-09-09', 'c2', 'c3'],
];

test('F2: a sync logs its cursors and Plaid’s history status; a failed one logs an error from the same cursor', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank({ status: 'HISTORICAL_UPDATE_COMPLETE' }));
  await L.syncAll(db, bank({ fail: true }));
  const logs = await db.all<{ result: string; cursor_before: string | null; cursor_after: string | null; history_status: string | null; error: string | null }>(
    'SELECT result, cursor_before, cursor_after, history_status, error FROM sync_log ORDER BY id');
  assert.deepEqual(logs, [
    { result: 'ok', cursor_before: null, cursor_after: 'c', history_status: 'HISTORICAL_UPDATE_COMPLETE', error: null },
    { result: 'error', cursor_before: 'c', cursor_after: null, history_status: null, error: 'ITEM_LOGIN_REQUIRED' },
  ]);
  close();
});

test('F2: a failed sync makes a gap, and the next sync from the same cursor closes it; quiet months inside count', async () => {
  const { db, chk, close } = await linked();
  await evidence(db, [...STEADY, ['error', '2026-09-10', 'c3', null], ['ok', '2026-09-15', 'c3', 'c4'], ['ok', '2026-12-30', 'c4', 'c5']]);
  assert.deepEqual(await intervals(db, chk), [
    { from_date: '1900-01-01', to_date: '2024-05-31', state: 'provider_limited' },
    { from_date: '2024-06-01', to_date: '2026-03-04', state: 'unknown_start' },
    { from_date: '2026-03-05', to_date: '2026-09-09', state: 'provider_complete' },
    { from_date: '2026-09-10', to_date: '2026-09-15', state: 'gap_closed' },
    { from_date: '2026-09-16', to_date: '2026-12-30', state: 'provider_complete' },
    { from_date: '2026-12-31', to_date: '2026-12-31', state: 'gap' },
  ]);
  assert.equal(await q(db, [chk], '2026-09'), 'qualifies', 'the closed gap counts');
  assert.equal(await q(db, [chk], '2026-11'), 'qualifies', 'a month with no transactions counts as $0');
  assert.equal(await q(db, [chk], '2026-03'), 'blocked', '1 to 4 March are before the first transaction');
  assert.equal(await q(db, [chk], '2025-06'), 'blocked', 'unknown_start');
  assert.equal(await q(db, [chk], '2024-01'), 'blocked', 'provider_limited');
  assert.equal(await q(db, [chk], '2026-12'), 'blocked', 'the 31st isn’t synced yet');
  const dec = await L.monthQualifies(db, [chk], '2026-12');
  assert.deepEqual(dec, { status: 'blocked', reasons: [{ ledger_account_id: chk, state: 'gap', from: '2026-12-31', to: '2026-12-31' }] });
  assert.equal(await q(db, [chk], '2027-01'), 'blocked', 'no interval at all');
  close();
});

test('F2: a cursor restart leaves the gap open; a month split between complete and gap is blocked', async () => {
  const { db, chk, close } = await linked();
  await evidence(db, [...STEADY, ['error', '2026-09-10', 'c3', null], ['ok', '2026-09-15', null, 'r1'], ['ok', '2026-12-30', 'r1', 'r2']]);
  const gap = (await intervals(db, chk)).find((i) => i.from_date === '2026-09-10');
  assert.deepEqual(gap, { from_date: '2026-09-10', to_date: '2026-09-15', state: 'gap' });
  const sep = await L.monthQualifies(db, [chk], '2026-09');
  assert.deepEqual(sep, { status: 'blocked', reasons: [{ ledger_account_id: chk, state: 'gap', from: '2026-09-10', to: '2026-09-15' }] });
  assert.equal(await q(db, [chk], '2026-10'), 'qualifies');
  close();
});

test('F2: INITIAL_UPDATE_COMPLETE alone, or NOT_READY, never gives provider_complete', async () => {
  const { db, chk, close } = await linked();
  for (const status of ['INITIAL_UPDATE_COMPLETE', 'NOT_READY', null]) {
    await evidence(db, [['ok', '2026-06-01', null, 'c1', status], ['ok', '2026-12-30', 'c1', 'c2', status]]);
    const i = await intervals(db, chk);
    assert.deepEqual(i.at(-1), { from_date: '2026-03-05', to_date: '2026-12-31', state: 'unknown_start' }, String(status));
    assert.equal(await q(db, [chk], '2026-10'), 'blocked');
  }
  close();
});

test('F2: one of two accounts before its first transaction blocks the month for both', async () => {
  const { db, chk, sav, close } = await linked();
  await evidence(db, [...STEADY, ['ok', '2026-12-30', 'c3', 'c4']]);
  assert.equal(await q(db, [chk], '2026-09'), 'qualifies');
  assert.equal(await q(db, [chk, sav], '2026-09'), 'blocked');
  assert.equal(await q(db, [chk, sav], '2026-11'), 'qualifies');
  close();
});

test('F2: a statement check needs money in and money out to match, not just balances; a later change invalidates it', async () => {
  const { db, chk, close } = await linked();
  await evidence(db, [...STEADY, ['error', '2026-09-10', 'c3', null], ['ok', '2026-09-15', null, 'r1'], ['ok', '2026-12-30', 'r1', 'r2']]);
  assert.deepEqual((await L.historyItems(db)).filter((h) => h.ledger_account_id === chk).map((h) => [h.state, h.from_date, h.to_date]),
    [['provider_limited', null, '2024-05-31'], ['unknown_start', '2024-06-01', '2026-03-04'], ['gap', '2026-09-10', '2026-09-15'], ['gap', '2026-12-31', '2026-12-31']]);
  // Foxrain has $40 out on the 12th. The statement also lists an $800 deposit and an $800 payment Foxrain lacks:
  // the balances still agree, so only the money in and out catch it.
  const st = { ledger_account_id: chk, from: '2026-09-10', to: '2026-09-15', opening_cents: 100000, closing_cents: 96000 };
  const wrong = await L.checkStatement(db, { ...st, money_in_cents: 80000, money_out_cents: 84000 }, NOW);
  assert.equal(wrong.matched, false);
  if (!wrong.matched) assert.deepEqual(wrong.differences, ['Money in: statement $800.00, Foxrain $0.00', 'Money out: statement $840.00, Foxrain $40.00']);
  const badCount = await L.checkStatement(db, { ...st, money_in_cents: 0, money_out_cents: 4000, count: 2 }, NOW);
  assert.equal(badCount.matched, false);
  const off = await L.checkStatement(db, { ...st, closing_cents: 95000, money_in_cents: 0, money_out_cents: 4000 }, NOW);
  assert.equal(off.matched, false, 'balances must agree with money in less money out');
  assert.equal(await q(db, [chk], '2026-09'), 'blocked');
  assert.deepEqual(await L.checkStatement(db, { ...st, money_in_cents: 0, money_out_cents: 4000, count: 1 }, NOW), { matched: true });
  assert.equal(await q(db, [chk], '2026-09'), 'qualifies', 'confirmed');
  assert.deepEqual((await L.historyItems(db)).filter((h) => h.ledger_account_id === chk && h.from_date === '2026-09-10'), [], 'no longer asked');
  // The bank changes the $40 to $45: the check no longer holds, even before it's recorded.
  await db.run("UPDATE transactions SET amount_cents = 4500 WHERE transaction_id = 'sep'");
  assert.equal(await q(db, [chk], '2026-09'), 'blocked', 'never silently kept');
  await L.refreshCoverage(db, NOW);
  const inv = (await L.historyItems(db)).filter((h) => h.ledger_account_id === chk && h.from_date === '2026-09-10').map((h) => h.state).sort();
  assert.deepEqual(inv, ['gap', 'invalidated'], 'asked again');
  assert.deepEqual(await L.checkStatement(db, { ...st, closing_cents: 95500, money_in_cents: 0, money_out_cents: 4500 }, NOW), { matched: true });
  assert.ok(!(await L.historyItems(db)).some((h) => h.ledger_account_id === chk && h.from_date === '2026-09-10'), 'the new check answers it');
  assert.equal(await q(db, [chk], '2026-09'), 'qualifies');
  close();
});

test('F2: a manual account opened mid-month is a real zero before, and blocks after until you check a statement', async () => {
  const { db, close } = await books();
  const cash = await L.addManualAccount(db, { name: 'Cash', kind: 'cash', opening_balance_cents: 5000, opening_balance_date: '2026-11-15', default_use: 'business' });
  await L.addManualEntry(db, { entry_key: 'k1', account_id: cash, date: '2026-11-20', amount_cents: 700, direction: 'out', description: 'Parking', category_id: null, use: 'business' });
  await L.refreshCoverage(db, NOW);
  const id = await ledgerId(db, cash);
  assert.deepEqual(await intervals(db, id), [
    { from_date: '1900-01-01', to_date: '2026-11-14', state: 'opened' },
    { from_date: '2026-11-15', to_date: '2026-12-31', state: 'unknown_start' },
  ]);
  assert.equal(await q(db, [id], '2026-10'), 'qualifies', 'before it opened');
  assert.equal(await q(db, [id], '2026-11'), 'blocked');
  assert.deepEqual(await L.checkStatement(db, { ledger_account_id: id, from: '2026-11-15', to: '2026-11-30', opening_cents: 5000, closing_cents: 4300, money_in_cents: 0, money_out_cents: 700 }, NOW), { matched: true });
  assert.equal(await q(db, [id], '2026-11'), 'qualifies');
  close();
});

test('F2: intervals are superseded, never deleted; the report names months with incomplete history', async () => {
  const { db, chk, close } = await linked();
  await evidence(db, STEADY);
  const first = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM coverage_intervals');
  await evidence(db, [...STEADY, ['ok', '2026-12-30', 'c3', 'c4']]);
  const all = await db.get<{ n: number; live: number }>('SELECT COUNT(*) AS n, SUM(superseded_at IS NULL) AS live FROM coverage_intervals');
  assert.ok(all!.n > first!.n && all!.live < all!.n, 'old set kept, superseded');
  await L.refreshCoverage(db, NOW);
  assert.equal((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM coverage_intervals'))!.n, all!.n, 'no change, nothing new');
  const p = await L.profitAndLoss(db, await master(db), '2026-09-01', '2026-12-31', NOW);
  // Savings' first row is 10 October, so September and October are incomplete; December's 31st isn't synced.
  assert.deepEqual(p.incomplete_months, ['2026-09', '2026-10', '2026-12']);
  void chk;
  close();
});

test('F2: History says why an interval is unknown, with years, and a statement check shows amounts as money', async () => {
  const { db, chk, close } = await linked();
  await evidence(db, [['ok', '2026-06-01', null, 'c1', 'INITIAL_UPDATE_COMPLETE'], ['ok', '2026-12-31', 'c1', 'c2', 'INITIAL_UPDATE_COMPLETE']]);
  const items = (await L.historyItems(db)).filter((h) => h.ledger_account_id === chk);
  assert.deepEqual(items.map(historyItemText), [
    'Before the bank’s history window · Up to May 31, 2024',
    'Before the first transaction received · Jun 1, 2024 to Mar 4, 2026',
    'Bank history download not finished · Mar 5, 2026 to Dec 31, 2026',
  ]);
  const r = await L.checkStatement(db, { ledger_account_id: chk, from: '2026-09-01', to: '2026-09-30', opening_cents: 0, closing_cents: 0, money_in_cents: 123456, money_out_cents: 4000 }, NOW);
  assert.ok(!r.matched);
  if (!r.matched) assert.equal(r.differences[0], 'Money in: statement $1,234.56, Foxrain $800.00');
  close();
});
