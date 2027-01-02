// Profiles plan F3 · Balance records (docs/plans/2026-12-29-profiles-plan.md). Run from desktop/: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { balanceLine } from '../../shared/format';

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
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-f3-'));
  const s = new Database(join(dir, 'test.db'));
  s.pragma("key='test'");
  s.exec(L.SCHEMA);
  const db = wrap(s);
  await L.prepareLedger(db);
  return { db, close: () => (s.close(), rmSync(dir, { recursive: true, force: true })) };
}
const acct = (id: string, balances: L.PlaidAccount['balances'], o: Partial<L.PlaidAccount> = {}): L.PlaidAccount =>
  ({ account_id: id, name: 'Checking', mask: '1111', type: 'depository', subtype: 'checking', balances, ...o });
function bank(accounts: Record<string, L.PlaidAccount[]>) {
  return {
    sync: async (item: string) => ({ item_id: item, next_cursor: 'c', has_more: false, accounts: accounts[item] ?? [], added: [], modified: [], removed: [] }),
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api;
}

test('F3: each balance received is kept with its source; a missing available balance stays null, never $0', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank({ i1: [acct('chk', { current: 1200.5, available: null, iso_currency_code: 'USD', last_updated_datetime: '2026-12-30T10:00:00Z' })] }));
  const b = await L.latestBalance(db, 'chk');
  assert.deepEqual({ ...b, observed_at: 'x' }, { current_cents: 120050, available_cents: null, currency_code: 'USD', observed_at: 'x', source: 'transactions_sync', source_as_of: '2026-12-30T10:00:00Z' });
  assert.equal(balanceLine(b), 'Balance $1,200.50 · as of Dec 30');
  // The next sync without a current balance doesn't reuse the old one.
  await L.syncAll(db, bank({ i1: [acct('chk', { current: null, available: null, iso_currency_code: 'USD' })] }));
  const next = await L.latestBalance(db, 'chk');
  assert.deepEqual([next!.current_cents, next!.available_cents, next!.source_as_of], [null, null, null]);
  assert.equal(balanceLine(next), 'Balance not given · Bank didn’t say how current this is');
  assert.equal((await L.banks(db))[0].account_list[0].balance?.current_cents, null, 'Banks shows the last record as received');
  close();
});

test('F3: fresh only by the bank’s own time: old or missing source_as_of isn’t fresh', () => {
  const now = new Date('2026-12-31T12:00:00Z');
  const rec = (source_as_of: string | null): L.BalanceRecord => ({ current_cents: 100, available_cents: 100, currency_code: 'USD', observed_at: now.toISOString(), source: 'transactions_sync', source_as_of });
  assert.equal(L.balanceFresh(rec('2026-12-31T06:00:00Z'), now), true);
  assert.equal(L.balanceFresh(rec('2026-12-29T06:00:00Z'), now), false, 'two days old, though received just now');
  assert.equal(L.balanceFresh(rec(null), now), false, 'the bank didn’t say');
  assert.equal(L.balanceFresh(null, now), false);
});

test('F3: a credit balance never counts as savings; a foreign-currency one doesn’t either', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank({ i1: [
    acct('chk', { current: 100, iso_currency_code: 'USD' }),
    acct('card', { current: 500, iso_currency_code: 'USD' }, { name: 'Card', mask: '0916', type: 'credit', subtype: 'credit card' }),
    acct('eur', { current: 100, iso_currency_code: 'EUR' }, { name: 'Euro', mask: '3333' }),
    acct('loan', { current: 9000, iso_currency_code: 'USD' }, { name: 'Loan', mask: '4444', type: 'loan', subtype: 'student' }),
  ] }));
  assert.deepEqual(await Promise.all(['chk', 'card', 'eur', 'loan'].map((a) => L.savingsEligible(db, a))), [true, false, false, false]);
  close();
});

test('F3: a reconnect keeps balance history through the permanent account', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank({ i1: [acct('old', { current: 100, iso_currency_code: 'USD' }, { persistent_account_id: 'p1' })] }));
  await L.saveLinkedItem(db, 'i2', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank({ i1: [acct('old', { current: 100, iso_currency_code: 'USD' }, { persistent_account_id: 'p1' })],
    i2: [acct('new', { current: 250, iso_currency_code: 'USD' }, { persistent_account_id: 'p1' })] }));
  const ids = await db.all<{ account_id: string; ledger_account_id: number }>('SELECT account_id, ledger_account_id FROM accounts ORDER BY account_id');
  assert.equal(ids[0].ledger_account_id, ids[1].ledger_account_id, 'one permanent account');
  const h = await L.balanceHistory(db, ids[0].ledger_account_id);
  assert.deepEqual(h.map((r) => [r.account_id, r.current_cents]), [['new', 25000], ['old', 10000], ['old', 10000]]);
  close();
});
