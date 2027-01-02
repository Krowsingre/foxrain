// Phase 1C · Manual accounts and entries (docs/plans/2026-12-25-next-phase-plan.md, MERGER §4 1C, FIN-09).
// Expected values are worked out by hand from each fixture. Run from desktop/: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { openLedgerSafely } from '../src/main/safe-upgrade';
import { LEDGER_VERSION, MIGRATIONS } from '../src/main/migrations';
import { KEY, makeLedger, readLedger } from './upgrade-fixtures';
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
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-1c-'));
  const s = new Database(join(dir, 'test.db'));
  s.pragma("key='test'");
  s.exec(L.SCHEMA);
  const db = wrap(s);
  await L.prepareLedger(db);
  return { db, s, close: () => (s.close(), rmSync(dir, { recursive: true, force: true })) };
}

const tx = (id: string, o: Partial<L.PlaidTransaction> = {}): L.PlaidTransaction => ({
  transaction_id: id, account_id: 'chk', date: '2026-12-10', amount: 10, merchant_name: null, name: id, pending: false, iso_currency_code: 'USD', ...o,
});
const chk: L.PlaidAccount = { account_id: 'chk', name: 'Checking', mask: '1111', type: 'depository', subtype: 'checking', balances: { current: 0 } };
function bank(pages: { added?: L.PlaidTransaction[]; removed?: string[]; accounts?: L.PlaidAccount[] }[]) {
  const calls: string[] = [];
  let n = 0;
  const api = {
    sync: async (item: string) => {
      calls.push(item);
      const p = pages[Math.min(n++, pages.length - 1)];
      return { item_id: item, next_cursor: `c${n}`, has_more: false, accounts: p.accounts ?? [chk], added: p.added ?? [], modified: [], removed: (p.removed ?? []).map((transaction_id) => ({ transaction_id })) };
    },
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api;
  return { api, calls };
}
const catId = async (db: L.LedgerDb, name: string) => (await L.categories(db)).find((c) => c.name === name)!.id;
const DEC = ['2026-12-01', '2026-12-31'] as const;
const NOW = new Date();
let keyN = 0;
const key = () => `k${++keyN}`;

/** FIN-09: a manual cash account with a $5 business Travel expense, beside a linked account. */
async function fin09(db: L.LedgerDb) {
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  const b = bank([{ added: [tx('b1', { amount: 40, name: 'Office chair' }), tx('b2', { amount: -200, name: 'Client payment' })] }]);
  await L.syncAll(db, b.api);
  await L.setAccountDefaultUse(db, 'chk', 'business');
  for (const id of ['b1', 'b2']) await L.setUse(db, id, 'business');
  await L.setCategory(db, 'b1', await catId(db, 'Office expense'));
  await L.setCategory(db, 'b2', (await L.categories(db)).find((c) => c.kind === 'income')!.id);
  const cash = await L.addManualAccount(db, { name: 'Cash', kind: 'cash', opening_balance_cents: 10000, opening_balance_date: '2026-12-01', default_use: 'business' });
  const e = await L.addManualEntry(db, {
    entry_key: key(), account_id: cash, date: '2026-12-12', amount_cents: 500, direction: 'out', description: 'Taxi',
    category_id: await catId(db, 'Travel'), use: 'business',
  });
  return { cash, e, b };
}

test('1C FIN-09: a $5 manual expense appears exactly once in the list, report, chart, detail and CSV rows', async () => {
  const { db, close } = await books();
  const { cash, e } = await fin09(db);
  const list = await L.transactions(db, await master(db), { from: DEC[0], to: DEC[1] });
  assert.equal(list.filter((r) => r.transaction_id === e).length, 1);
  assert.equal(list.length, 3);
  assert.equal(await L.transactionCount(db, await master(db), { from: DEC[0], to: DEC[1] }), 3);
  const p = await L.profitAndLoss(db, await master(db), DEC[0], DEC[1], NOW);
  assert.equal(p.expense_cents, 4000 + 500);
  assert.equal(p.income_cents, 20000);
  assert.deepEqual(p.expenses.find((l) => l.name === 'Travel'), { category_id: await catId(db, 'Travel'), name: 'Travel', total_cents: 500, count: 1 });
  const day = (await L.dailyTotals(db, await master(db), DEC[0], DEC[1])).find((d) => d.date === '2026-12-12');
  assert.deepEqual(day, { date: '2026-12-12', income_cents: 0, expense_cents: 500 });
  const d = await L.transactionById(db, e);
  assert.equal(d?.account_id, cash);
  assert.equal(d?.amount_cents, 500);
  assert.equal(d?.origin, 'manual');
  assert.equal(d?.currency_state, 'confirmed_usd');
  const rep = await L.reportCsv(db, await master(db), DEC[0], DEC[1], NOW);
  assert.equal(rep.csv.split('\n').filter((l) => l.includes('Taxi')).length, 1);
  const all = await L.transactionsCsv(db, await master(db), DEC[0], DEC[1]);
  assert.equal(all.split('\n').filter((l) => l.includes('Taxi')).length, 1);
  const fcsv = (await L.filteredCsv(db, await master(db), { from: DEC[0], to: DEC[1] })).csv;
  assert.equal(fcsv.split('\n').filter((l) => l.includes('Taxi')).length, 1);
  close();
});

test('1C FIN-09: a bank-only filter leaves the manual entry out; the account filter finds it', async () => {
  const { db, close } = await books();
  const { cash, e } = await fin09(db);
  const banks = await L.banks(db);
  assert.deepEqual(banks.map((b) => b.item_id), ['i1'], 'the local item is never listed as a bank');
  const onlyBank = await L.transactions(db, await master(db), { itemId: 'i1', from: DEC[0], to: DEC[1] });
  assert.equal(onlyBank.some((r) => r.transaction_id === e), false);
  assert.equal(onlyBank.length, 2);
  assert.equal(await L.transactionCount(db, await master(db), { itemId: 'i1', from: DEC[0], to: DEC[1] }), 2);
  const byAccount = await L.transactions(db, await master(db), { accountId: cash });
  assert.deepEqual(byAccount.map((r) => r.transaction_id), [e]);
  assert.ok((await L.allAccounts(db)).some((a) => a.account_id === cash && a.source === 'manual'));
  close();
});

test('1C: a bank refresh never syncs a manual account or changes its ownership', async () => {
  const { db, s, close } = await books();
  const { cash, e } = await fin09(db);
  const before = s.prepare('SELECT * FROM accounts WHERE account_id = ?').get(cash);
  const rowBefore = s.prepare('SELECT * FROM transactions WHERE transaction_id = ?').get(e);
  // The bank even sends an account and a removal that use the manual ids.
  const b = bank([{ accounts: [chk, { ...chk, account_id: cash, name: 'Hijack' }], removed: [e] }]);
  await L.syncAll(db, b.api);
  assert.deepEqual(b.calls, ['i1'], 'only the linked bank is synced; the manual item is never sent');
  assert.deepEqual(s.prepare('SELECT * FROM accounts WHERE account_id = ?').get(cash), before);
  assert.deepEqual(s.prepare('SELECT * FROM transactions WHERE transaction_id = ?').get(e), rowBefore);
  await assert.rejects(L.syncBank(db, b.api, L.MANUAL_ITEM), /never synced/);
  await assert.rejects(L.removeBank(db, b.api, L.MANUAL_ITEM), /isn’t available yet/);
  const f = await L.freshness(db, await master(db), NOW);
  assert.equal(f.total, 1);
  close();
});

test('1C: Auto sort re-download never passes the manual item to sync', async () => {
  const { db, close } = await books();
  await fin09(db);
  const b = bank([{}]);
  const r = await L.autoSort(db, await master(db), b.api);
  assert.equal(r.error ?? null, null);
  assert.equal(b.calls.includes(L.MANUAL_ITEM), false);
  const offline = await L.autoSort(db, await master(db), null);
  assert.equal(offline.error == null || !String(offline.error).includes('manual'), true);
  close();
});

test('1C: identical manual entries are never flagged as duplicates; a repeated save adds nothing', async () => {
  const { db, close } = await books();
  const cash = await L.addManualAccount(db, { name: 'Cash', kind: 'cash', default_use: 'business' });
  const coffee = { account_id: cash, date: '2026-12-05', amount_cents: 300, direction: 'out' as const, description: 'Coffee', use: 'business' as const };
  const k = key();
  const a = await L.addManualEntry(db, { ...coffee, entry_key: k });
  const again = await L.addManualEntry(db, { ...coffee, entry_key: k });
  assert.equal(again, a, 'the same form saved twice is one entry');
  const b = await L.addManualEntry(db, { ...coffee, entry_key: key() });
  assert.notEqual(a, b);
  await L.markDuplicates(db);
  const rows = await L.transactions(db, await master(db), { accountId: cash, showDuplicates: true });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => [r.duplicate_of, r.duplicate_status]), [[null, 'none'], [null, 'none']]);
  assert.equal(await L.duplicateCount(db, await master(db)), 0);
  assert.equal((await L.reviewCounts(db, await master(db), DEC[0], DEC[1])).duplicates, 0);
  assert.equal((await L.profitAndLoss(db, await master(db), DEC[0], DEC[1], NOW)).expense_cents, 0, 'no category yet, so not in the report');
  close();
});

test('1C: an opening balance sets the starting position and never counts as income', async () => {
  const { db, close } = await books();
  const cash = await L.addManualAccount(db, { name: 'Cash', kind: 'cash', opening_balance_cents: 10000, opening_balance_date: '2026-12-01', default_use: 'business' });
  await L.addManualEntry(db, { entry_key: key(), account_id: cash, date: '2026-11-20', amount_cents: 999, direction: 'out', description: 'Before the opening date', use: 'business' });
  await L.addManualEntry(db, { entry_key: key(), account_id: cash, date: '2026-12-02', amount_cents: 2500, direction: 'in', description: 'Sold a desk', use: 'business',
    category_id: (await L.categories(db)).find((c) => c.kind === 'income')!.id });
  await L.addManualEntry(db, { entry_key: key(), account_id: cash, date: '2026-12-03', amount_cents: 500, direction: 'out', description: 'Taxi', use: 'business', category_id: await catId(db, 'Travel') });
  const [a] = await L.manualAccounts(db);
  assert.equal(a.balance_cents, 10000 + 2500 - 500);
  assert.equal(a.transactions, 3);
  const p = await L.profitAndLoss(db, await master(db), '2026-01-01', '2026-12-31', NOW);
  assert.equal(p.income_cents, 2500, 'the $100 opening balance is not income');
  assert.equal(p.expense_cents, 500);
  await assert.rejects(L.addManualAccount(db, { name: 'X', kind: 'cash', opening_balance_cents: 100 }), /needs its date/);
  close();
});

test('1C: an entry takes its account default use; Ask puts it in Review', async () => {
  const { db, close } = await books();
  const cash = await L.addManualAccount(db, { name: 'Wallet', kind: 'cash' });
  const e = await L.addManualEntry(db, { entry_key: key(), account_id: cash, date: '2026-12-04', amount_cents: 700, direction: 'out', description: 'Lunch', category_id: await catId(db, 'Meals') });
  const r = await L.transactionById(db, e);
  assert.equal(r?.use, 'undecided');
  assert.equal(r?.use_source, 'account');
  assert.equal((await L.reviewCounts(db, await master(db), DEC[0], DEC[1])).decision, 1);
  await L.setUse(db, e, 'personal');
  assert.equal((await L.transactionById(db, e))?.use_source, 'you');
  close();
});

test('1C: a transfer between two manual accounts is one confirmed pair, neither income nor spending', async () => {
  const { db, close } = await books();
  const cash = await L.addManualAccount(db, { name: 'Cash', kind: 'cash', opening_balance_cents: 0, opening_balance_date: '2026-12-01', default_use: 'business' });
  const jar = await L.addManualAccount(db, { name: 'Jar', kind: 'cash', opening_balance_cents: 0, opening_balance_date: '2026-12-01', default_use: 'business' });
  const k = key();
  const out = await L.addManualEntry(db, { entry_key: k, account_id: cash, date: '2026-12-06', amount_cents: 4000, direction: 'out', description: 'To the jar', transfer_account_id: jar });
  assert.equal(await L.addManualEntry(db, { entry_key: k, account_id: cash, date: '2026-12-06', amount_cents: 4000, direction: 'out', description: 'To the jar', transfer_account_id: jar }), out);
  const links = await L.transferLinks(db, await master(db), ['confirmed']);
  assert.equal(links.length, 1);
  const bal = Object.fromEntries((await L.manualAccounts(db)).map((a) => [a.name, a.balance_cents]));
  assert.deepEqual(bal, { Cash: -4000, Jar: 4000 });
  const p = await L.profitAndLoss(db, await master(db), DEC[0], DEC[1], NOW);
  assert.equal(p.income_cents, 0);
  assert.equal(p.expense_cents, 0);
  assert.equal((await L.reviewCounts(db, await master(db), DEC[0], DEC[1])).transfers, 0);
  close();
});

test('1C: correcting or deleting an entry works only on entries you added; a linked transfer goes back to Review', async () => {
  const { db, close } = await books();
  const { e } = await fin09(db);
  await L.updateManualEntry(db, e, { date: '2026-12-13', amount_cents: 650, direction: 'out', description: 'Taxi home' });
  const r = await L.transactionById(db, e);
  assert.deepEqual([r?.date, r?.amount_cents, r?.description], ['2026-12-13', 650, 'Taxi home']);
  assert.equal((await L.profitAndLoss(db, await master(db), DEC[0], DEC[1], NOW)).expense_cents, 4000 + 650);
  await assert.rejects(L.updateManualEntry(db, 'b1', { date: '2026-12-13', amount_cents: 1, direction: 'out', description: 'x' }), /Only entries you added/);
  await assert.rejects(L.deleteManualEntry(db, 'b1'), /Only entries you added/);
  await L.deleteManualEntry(db, e);
  assert.equal(await L.transactionById(db, e), null);
  assert.equal((await L.profitAndLoss(db, await master(db), DEC[0], DEC[1], NOW)).expense_cents, 4000);

  const cash = await L.addManualAccount(db, { name: 'Cash2', kind: 'cash', default_use: 'business' });
  const jar = await L.addManualAccount(db, { name: 'Jar', kind: 'cash', default_use: 'business' });
  const t = await L.addManualEntry(db, { entry_key: key(), account_id: cash, date: '2026-12-06', amount_cents: 100, direction: 'out', description: 'Move', transfer_account_id: jar });
  await L.updateManualEntry(db, t, { date: '2026-12-06', amount_cents: 150, direction: 'out', description: 'Move' });
  assert.equal((await L.transferLinks(db, await master(db), ['needs_review'])).length, 1, 'a changed side asks again');
  await assert.rejects(L.removeManualAccount(db, cash), /entries first/);
  close();
});

test('1C: manual accounts are never suggested as the same account as a bank one', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', null, null);
  await L.syncAll(db, bank([{}]).api);
  await L.addManualAccount(db, { name: 'Checking', kind: 'bank' });
  assert.deepEqual(await L.accountSuggestions(db), []);
  close();
});

test('1C upgrade (Windows): version 4 books get the new columns; every row keeps its values and stays a bank one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-1c-up-'));
  makeLedger(dir, { version: 4 });
  const before = readLedger(dir);
  const r = openLedgerSafely({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(r.status, 'ready', JSON.stringify(r));
  if ('db' in r) r.db?.close();
  const after = readLedger(dir);
  assert.equal(after.version, LEDGER_VERSION);
  assert.deepEqual(after.txns, before.txns);
  const s = new Database(join(dir, 'foxrain.db'), { readonly: true });
  s.pragma(`key='${KEY}'`);
  assert.deepEqual(s.prepare("SELECT DISTINCT origin FROM transactions").all(), [{ origin: 'bank' }]);
  assert.deepEqual(s.prepare("SELECT DISTINCT source FROM accounts").all(), [{ source: 'bank' }]);
  assert.equal((s.prepare("SELECT COUNT(*) AS n FROM bank_items WHERE item_id = 'manual'").get() as { n: number }).n, 0);
  s.close();
  rmSync(dir, { recursive: true, force: true });
});

test('1C audit: Review, months and duplicate counts include a manual entry exactly once', async () => {
  const { db, close } = await books();
  const { cash } = await fin09(db);
  const before = await L.reviewCounts(db, await master(db), DEC[0], DEC[1]);
  const e = await L.addManualEntry(db, { entry_key: key(), account_id: cash, date: '2026-11-20', amount_cents: 700, direction: 'out', description: 'Parking', category_id: null, use: 'business' });
  const nov = await L.reviewCounts(db, await master(db), '2026-11-01', '2026-11-30');
  assert.equal(nov.uncategorized, 1, 'an uncategorized manual entry waits in Review');
  assert.equal(nov.total, 1);
  assert.deepEqual(await L.reviewCounts(db, await master(db), DEC[0], DEC[1]), before, 'other months unchanged');
  assert.ok((await L.ledgerMonths(db, await master(db))).includes('2026-11'), 'its month is listed');
  assert.equal(await L.duplicateCount(db, await master(db)), 0);
  const p = await L.profitAndLoss(db, await master(db), '2026-11-01', '2026-11-30', NOW);
  assert.equal(p.uncategorized.count, 1);
  assert.equal((await L.transactions(db, await master(db), { from: '2026-11-01', to: '2026-11-30' })).filter((r) => r.transaction_id === e).length, 1);
  close();
});

test('Codex #25: a transfer between accounts in different currencies is refused and leaves nothing behind', async () => {
  const { db, close } = await books();
  const usd = await L.addManualAccount(db, { name: 'Cash', kind: 'cash', opening_balance_cents: 10000, opening_balance_date: '2026-12-01', default_use: 'business' });
  const eur = await L.addManualAccount(db, { name: 'Euros', kind: 'cash', currency_code: 'EUR', default_use: 'business' });
  const k = key();
  const entry = { entry_key: k, account_id: usd, date: '2026-12-06', amount_cents: 2000, direction: 'out' as const, description: 'Change money', transfer_account_id: eur };
  await assert.rejects(L.addManualEntry(db, entry), /same currency/);
  assert.equal(await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM transactions WHERE origin = 'manual'").then((r) => r?.n), 0);
  assert.equal(await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transfer_links').then((r) => r?.n), 0);
  assert.equal((await L.manualAccounts(db)).find((a) => a.account_id === usd)?.balance_cents, 10000, 'balance unchanged');
  await assert.rejects(L.addManualEntry(db, entry), /same currency/, 'a retry is refused again, not reported as saved');
  close();
});

test('Codex #25: a failed transfer confirmation removes both sides and their link', async () => {
  const { db, close } = await books();
  const a = await L.addManualAccount(db, { name: 'A', kind: 'cash', default_use: 'business' });
  const b = await L.addManualAccount(db, { name: 'B', kind: 'cash', default_use: 'business' });
  // Force the recheck to fail after the rows exist: mark one account's currency as another only at confirm time.
  const racing: L.LedgerDb = { ...db, get: async (q, ...p) => {
    if (/FROM transfer_links/.test(q) && /confirmed/.test(q) === false && /out_id = \? AND in_id = \?/.test(q))
      await db.run("UPDATE transactions SET currency_code = 'EUR', currency_state = 'confirmed_foreign' WHERE account_id = ?", b);
    return db.get(q, ...p);
  } };
  await assert.rejects(L.addManualEntry(racing, { entry_key: key(), account_id: a, date: '2026-12-06', amount_cents: 500, direction: 'out', description: 'Move', transfer_account_id: b }));
  assert.equal(await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM transactions WHERE origin = 'manual'").then((r) => r?.n), 0);
  assert.equal(await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transfer_links').then((r) => r?.n), 0);
  close();
});

test('Codex #25: entry and opening balance dates must be real calendar dates', async () => {
  const { db, close } = await books();
  const cash = await L.addManualAccount(db, { name: 'Cash', kind: 'cash', default_use: 'business' });
  for (const date of ['2027-13-01', '2027-02-30', '2027-00-10', '2026-11-31']) {
    await assert.rejects(L.addManualEntry(db, { entry_key: key(), account_id: cash, date, amount_cents: 100, direction: 'out', description: 'x' }), /real date/, date);
  }
  const ok = await L.addManualEntry(db, { entry_key: key(), account_id: cash, date: '2028-02-29', amount_cents: 100, direction: 'out', description: 'Leap day' });
  await assert.rejects(L.updateManualEntry(db, ok, { date: '2027-13-01', amount_cents: 100, direction: 'out', description: 'x' }), /real date/);
  assert.equal((await L.transactionById(db, ok))?.date, '2028-02-29');
  await assert.rejects(L.addManualAccount(db, { name: 'Bad', kind: 'cash', opening_balance_cents: 100, opening_balance_date: '2027-02-30', default_use: 'business' }), /needs its date/);
  close();
});
