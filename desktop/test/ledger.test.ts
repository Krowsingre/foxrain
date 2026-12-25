// Ledger regression tests (from the design handoff's findings). Run from desktop/: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from "../../shared/ledger";

function openLedger() {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-'));
  const s = new Database(join(dir, 'test.db'));
  s.pragma("key='test'");
  s.exec(L.SCHEMA);
  const db: L.LedgerDb = {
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
  return { db, close: () => (s.close(), rmSync(dir, { recursive: true, force: true })) };
}

const acct = (id: string, name = 'Card', mask = '0916') => ({ account_id: id, name, mask, type: 'credit', subtype: null, balances: { current: 0 } });
const tx = (id: string, o: Partial<L.PlaidTransaction> = {}): L.PlaidTransaction => ({
  transaction_id: id, account_id: 'a1', date: '2026-12-01', amount: 5, merchant_name: 'Cafe', name: 'Cafe', pending: false, ...o,
});
function fakeApi(pages: Record<string, { accounts?: ReturnType<typeof acct>[]; added?: L.PlaidTransaction[]; removed?: string[]; fail?: boolean }>) {
  return {
    sync: async (item: string) => {
      const p = pages[item] ?? {};
      if (p.fail) throw new Error('offline');
      return { item_id: item, next_cursor: 'c-' + item, has_more: false, accounts: p.accounts ?? [acct('a1')], added: p.added ?? [], modified: [], removed: (p.removed ?? []).map((transaction_id) => ({ transaction_id })) };
    },
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api;
}
const catId = async (db: L.LedgerDb, name: string) => (await L.categories(db)).find((c) => c.name === name)!.id;

test('a pending charge that posts keeps your category, business choice and note', async () => {
  const { db, close } = openLedger();
  await L.prepareLedger(db);
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, fakeApi({ i1: { added: [tx('p', { pending: true })] } }), 'i1');
  await L.setCategory(db, 'p', await catId(db, 'Supplies'));
  await L.setBusiness(db, 'p', false);
  await db.run("UPDATE transactions SET note = 'gift' WHERE transaction_id = 'p'");
  await L.syncItem(db, fakeApi({ i1: { added: [tx('posted', { name: 'Final', pending_transaction_id: 'p' })], removed: ['p'] } }), 'i1');
  const r = await db.get<{ category_id: number; is_business: number; note: string; category_source: string }>("SELECT category_id, is_business, note, category_source FROM transactions WHERE transaction_id = 'posted'");
  assert.deepEqual(r, { category_id: await catId(db, 'Supplies'), is_business: 0, note: 'gift', category_source: 'you' });
  assert.equal((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM transactions WHERE transaction_id = 'p'"))!.n, 0);
  close();
});

test('an existing row stays the kept copy when an identical one arrives', async () => {
  const { db, close } = openLedger();
  await L.prepareLedger(db);
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, fakeApi({ i1: { added: [tx('z')] } }), 'i1');
  await L.setBusiness(db, 'z', false);
  await L.syncItem(db, fakeApi({ i1: { added: [tx('a')] } }), 'i1');
  const rows = await db.all<{ transaction_id: string; duplicate_of: string | null; is_business: number }>('SELECT transaction_id, duplicate_of, is_business FROM transactions ORDER BY transaction_id');
  assert.deepEqual(rows, [{ transaction_id: 'a', duplicate_of: 'z', is_business: 1 }, { transaction_id: 'z', duplicate_of: null, is_business: 0 }]);
  // Review shows the new copy; Keep both survives another sync.
  assert.equal((await L.reviewCounts(db, '2026-12-01', '2026-12-31')).duplicates, 1);
  await L.decideDuplicate(db, 'a', 'keep');
  await L.syncItem(db, fakeApi({ i1: { added: [tx('a'), tx('z')] } }), 'i1');
  assert.equal(await L.duplicateCount(db), 0);
  close();
});

test('confirming a duplicate takes it out of Review and reports; reopening brings it back', async () => {
  const { db, close } = openLedger();
  await L.prepareLedger(db);
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.saveLinkedItem(db, 'i2', 'Green');
  const api = fakeApi({ i1: { added: [tx('x1')] }, i2: { accounts: [acct('a2')], added: [tx('x2', { account_id: 'a2' })] } });
  await L.syncAll(db, api);
  assert.equal((await L.reviewCounts(db, '2026-12-01', '2026-12-31')).duplicates, 1);
  await L.decideDuplicate(db, 'x2', 'confirm');
  assert.equal((await L.reviewCounts(db, '2026-12-01', '2026-12-31')).duplicates, 0);
  assert.equal((await L.confirmedDuplicates(db)).length, 1);
  await L.syncAll(db, api);
  assert.equal((await L.confirmedDuplicates(db)).length, 1, 'decision survives a sync');
  await L.decideDuplicate(db, 'x2', 'reopen');
  assert.equal((await L.reviewCounts(db, '2026-12-01', '2026-12-31')).duplicates, 1);
  await L.decideDuplicate(db, 'x2', 'confirm');
  await L.decideDuplicate(db, 'x2', 'keep');
  assert.equal((await L.confirmedDuplicates(db)).length, 0, 'restoring a confirmed copy clears the confirmation');
  close();
});

test('one bank failing does not stop the others', async () => {
  const { db, close } = openLedger();
  await L.prepareLedger(db);
  await L.saveLinkedItem(db, 'bad', 'Blue');
  await L.saveLinkedItem(db, 'good', 'Green');
  const summary = await L.syncAll(db, fakeApi({ bad: { fail: true }, good: { accounts: [acct('g1')], added: [tx('g', { account_id: 'g1' })] } }));
  assert.equal(summary.changes, 1);
  assert.deepEqual(summary.failed.map((f) => f.item_id), ['bad']);
  const banks = await L.banks(db);
  assert.equal(banks.find((b) => b.item_id === 'bad')!.last_error, 'offline');
  assert.ok(banks.find((b) => b.item_id === 'good')!.last_sync_at);
  close();
});

test('report CSV holds exactly the profit and loss rows and totals match to the cent', async () => {
  const { db, close } = openLedger();
  await L.prepareLedger(db);
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, fakeApi({ i1: { added: [
    tx('inc', { amount: -1234.56, name: 'Client', merchant_name: 'Client' }),
    tx('exp', { amount: 19.99, name: 'Uber', merchant_name: 'Uber' }),
    tx('per', { amount: 7, name: 'Gift', merchant_name: 'Gift' }),
    tx('pen', { amount: 3, name: 'Pend', merchant_name: 'Pend', pending: true }),
    tx('unc', { amount: 11, name: 'Mystery', merchant_name: 'Mystery' }),
  ] } }), 'i1');
  await L.setCategory(db, 'inc', await catId(db, 'Sales / revenue'));
  await L.setCategory(db, 'exp', await catId(db, 'Travel'));
  await L.setCategory(db, 'per', await catId(db, 'Meals'));
  await L.setBusiness(db, 'per', false);
  await L.setCategory(db, 'pen', await catId(db, 'Meals'));
  const pnl = await L.profitAndLoss(db, '2026-12-01', '2026-12-31');
  const { csv, count } = await L.reportCsv(db, '2026-12-01', '2026-12-31');
  assert.equal(count, 2);
  const amounts = csv.trim().split('\r\n').slice(1).map((l) => Math.round(Number(l.split('","')[4]) * 100));
  assert.equal(amounts.reduce((a, b) => a + b, 0), pnl.net_cents);
  assert.equal(pnl.net_cents, 123456 - 1999);
  assert.deepEqual(pnl.excluded, { personal: 1, pending: 1, duplicates: 0, transfers: 0 });
  assert.equal(pnl.uncategorized.count, 1);
  close();
});

test('rules fill blanks only, record where a category came from, and preview first', async () => {
  const { db, close } = openLedger();
  await L.prepareLedger(db);
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, fakeApi({ i1: { added: [tx('u1', { name: 'Uber 1', merchant_name: 'Uber' }), tx('u2', { name: 'Uber 2', merchant_name: 'Uber', amount: 6 })] } }), 'i1');
  await L.setCategory(db, 'u1', await catId(db, 'Meals'));
  assert.equal(await L.rulePreview(db, 'uber'), 1);
  await L.addRule(db, 'uber', await catId(db, 'Travel'));
  const rows = await db.all<{ transaction_id: string; category_source: string }>('SELECT transaction_id, category_source FROM transactions ORDER BY transaction_id');
  assert.deepEqual(rows.map((r) => r.category_source), ['you', 'rule']);
  close();
});

test('an older database upgrades in place', async () => {
  const { db, close } = openLedger();
  for (const c of ['duplicate_confirmed', 'category_source']) await db.exec(`ALTER TABLE transactions DROP COLUMN ${c}`);
  await db.exec('ALTER TABLE bank_items DROP COLUMN last_error');
  await L.prepareLedger(db);
  await L.prepareLedger(db);
  const cols = (await db.all<{ name: string }>('PRAGMA table_info(transactions)')).map((c) => c.name);
  assert.ok(cols.includes('duplicate_confirmed') && cols.includes('category_source'));
  close();
});

test('an unfinished custom range is invalid instead of crashing', async () => {
  const { periodFor } = await import('../../shared/format');
  const p = periodFor('custom', ['', '2026-12-31']);
  assert.equal(p.label, 'Custom range');
  assert.ok(p.from > p.to);
});

// ---- duplicate policy (next-phase plan, Phase 1A item 1) ----

const DEC = ['2026-12-01', '2026-12-31'] as const;
const twoLinks = async (db: L.LedgerDb, inst1: string | null, inst2: string | null, extra: Partial<ReturnType<typeof acct>> = {}) => {
  await L.prepareLedger(db);
  await L.saveLinkedItem(db, 'i1', 'Blue', inst1);
  await L.saveLinkedItem(db, 'i2', 'Green', inst2);
  const api = fakeApi({
    i1: { accounts: [{ ...acct('a1'), ...extra }], added: [tx('t1')] },
    i2: { accounts: [{ ...acct('a2'), ...extra }], added: [tx('t2', { account_id: 'a2' })] },
  });
  await L.syncAll(db, api);
  const supplies = await catId(db, 'Supplies');
  await L.setCategory(db, 't1', supplies);
  await L.setCategory(db, 't2', supplies);
  return api;
};

test('assessment fixture: the same purchase at two different institutions counts twice', async () => {
  const { db, close } = openLedger();
  await twoLinks(db, 'ins_blue', 'ins_green');
  const p = await L.profitAndLoss(db, ...DEC);
  assert.equal(p.expense_cents, 1000, 'hand-computed: $5 + $5');
  assert.equal(p.possible_duplicates.count, 0);
  assert.equal((await L.reviewCounts(db, ...DEC)).duplicates, 0);
  assert.deepEqual(await L.linkedTwice(db), [], 'two known different institutions are different accounts');
  close();
});

test('one account linked twice at the same institution: flagged, counted until confirmed', async () => {
  const { db, close } = openLedger();
  await twoLinks(db, 'ins_blue', 'ins_blue');
  let p = await L.profitAndLoss(db, ...DEC);
  assert.equal(p.expense_cents, 1000, 'possible duplicate still counts');
  assert.deepEqual(p.possible_duplicates, { count: 1, money_out_cents: 500 });
  assert.equal((await L.reportCsv(db, ...DEC)).count, 2, 'CSV has the same rows as the report');
  assert.equal((await L.linkedTwice(db)).length, 1);
  await L.decideDuplicate(db, 't2', 'confirm');
  p = await L.profitAndLoss(db, ...DEC);
  assert.equal(p.expense_cents, 500, 'a confirmed copy is excluded once');
  assert.equal(p.excluded.duplicates, 1);
  assert.equal(p.possible_duplicates.count, 0);
  assert.equal((await L.reportCsv(db, ...DEC)).count, 1);
  await L.decideDuplicate(db, 't2', 'reopen');
  p = await L.profitAndLoss(db, ...DEC);
  assert.equal(p.expense_cents, 1000, 'reopening counts it again');
  assert.equal((await L.reportCsv(db, ...DEC)).count, 2);
  close();
});

test('links saved before institution ids were stored stay flagged, not silently merged or dropped', async () => {
  const { db, close } = openLedger();
  await twoLinks(db, null, null);
  const p = await L.profitAndLoss(db, ...DEC);
  assert.equal(p.expense_cents, 1000);
  assert.equal(p.possible_duplicates.count, 1);
  assert.equal((await L.linkedTwice(db)).length, 1);
  close();
});

test('the bank\'s persistent account id matches relinks even without an institution id', async () => {
  const { db, close } = openLedger();
  await twoLinks(db, 'ins_blue', 'ins_other', { persistent_account_id: 'pers-1' } as never);
  assert.equal((await L.reviewCounts(db, ...DEC)).duplicates, 1);
  close();
});

test('two identical purchases on one account can both be kept', async () => {
  const { db, close } = openLedger();
  await L.prepareLedger(db);
  await L.saveLinkedItem(db, 'i1', 'Blue', 'ins_blue');
  await L.syncAll(db, fakeApi({ i1: { added: [tx('t1'), tx('t2')] } }));
  const supplies = await catId(db, 'Supplies');
  await L.setCategory(db, 't1', supplies);
  await L.setCategory(db, 't2', supplies);
  await L.decideDuplicate(db, 't2', 'keep');
  await L.syncAll(db, fakeApi({ i1: { added: [] } }));
  const p = await L.profitAndLoss(db, ...DEC);
  assert.equal(p.expense_cents, 1000);
  assert.equal(p.possible_duplicates.count, 0);
  close();
});

test('rule preview counts the same rows a rule then fills, possible duplicates included', async () => {
  const { db, close } = openLedger();
  await L.prepareLedger(db);
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncAll(db, fakeApi({ i1: { added: [tx('t1'), tx('t2')] } }));
  const preview = await L.rulePreview(db, 'cafe');
  const filled = await L.addRule(db, 'cafe', await catId(db, 'Supplies'));
  assert.equal(preview, 2);
  assert.equal(filled, preview);
  close();
});

test('the ledger records its version, and an old ledger is upgraded in one step', async () => {
  const { db, close } = openLedger();
  assert.equal(await L.ledgerVersion(db), 0);
  await L.prepareLedger(db);
  assert.equal(await L.ledgerVersion(db), L.LEDGER_VERSION);
  close();
});
