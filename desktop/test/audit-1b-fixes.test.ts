// Fixes for the independent 0.10.0 audit (docs/audits/2027-01-01-phase-1b-independent-review.md).
// The auditor's own cases are in foxrain-1b-audit.test.ts; these cover the probes and orders it also asked for.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { openLines, referenceLine } from '../../shared/format';
import { master, accountsCtx } from './profile-ctx';

const range = { account_id: 'a', from: '2026-12-01', to: '2026-12-31' };
type T = L.PlaidTransaction;
const entry = (id: string, amount: number, more: Partial<T> = {}): T => ({ transaction_id: id, account_id: 'a', amount, iso_currency_code: 'USD',
  merchant_name: null, name: id, date: '2026-12-08', pending: false, ...more });
async function setup(t: TestContext) {
  const s = new Database(':memory:');
  t.after(() => { s.close(); });
  const db: L.LedgerDb = {
    exec: async (q) => { s.exec(q); },
    run: async (q, ...p) => { s.prepare(q).run(...p); },
    get: async <R,>(q: string, ...p: L.SqlValue[]) => (s.prepare(q).get(...p) as R | undefined) ?? null,
    all: async <R,>(q: string, ...p: L.SqlValue[]) => s.prepare(q).all(...p) as R[],
    transaction: async (fn) => { s.exec('BEGIN'); try { await fn(); s.exec('COMMIT'); } catch (e) { s.exec('ROLLBACK'); throw e; } },
  };
  s.exec(L.SCHEMA);
  await L.prepareLedger(db);
  await L.saveLinkedItem(db, 'test', 'Test bank');
  const accounts = ['a', 'b'].map((account_id, i) => ({ account_id, name: i ? 'Savings' : 'Checking', mask: i ? '2222' : '1111', type: 'depository', subtype: null, balances: { current: 0 } }));
  const page = (added: T[] = [], modified: T[] = [], removed: string[] = []) =>
    ({ item_id: 'test', accounts, added, modified, removed: removed.map((transaction_id) => ({ transaction_id })), next_cursor: 'next', has_more: false });
  const sync = (added: T[] = [], modified: T[] = [], removed: string[] = []) =>
    L.syncItem(db, { sync: async () => page(added, modified, removed) } as unknown as L.Api, 'test');
  await sync();
  for (const a of accounts) await L.setAccountDefaultUse(db, a.account_id, 'business');
  const cat = async (name: string) => (await L.categories(db)).find((c) => c.name === name)!.id;
  const totals = async (from = range.from, to = range.to) => L.profitAndLoss(db, await master(db), from, to);
  return { db, s, page, sync, cat, totals };
}

test('A1, other order: a history download that finishes before a newer sync leaves the newer sync in charge', async (t) => {
  const { db, page, sync, cat, totals } = await setup(t);
  const x = entry('x', 95);
  await sync([x]);
  await L.setCategory(db, 'x', await cat('Supplies'));
  await L.autoSort(db, await master(db), { sync: async () => page([x]) } as unknown as L.Api);
  await sync([], [entry('x', 100, { iso_currency_code: 'EUR' })]);
  assert.equal((await L.transactionById(db, 'x'))?.currency_code, 'EUR');
  assert.equal((await totals()).expense_cents, 0);
  assert.equal(await db.get<{ c: string }>("SELECT sync_cursor AS c FROM bank_items WHERE item_id = 'test'").then((r) => r?.c), 'next');
});

test('A2: recategorizing one side of a confirmed transfer reopens it and puts the other side back', async (t) => {
  const { db, sync, cat, totals } = await setup(t);
  await sync([entry('o', 75, { name: 'To Savings 2222' }), entry('i', -75, { account_id: 'b' })]);
  const [pair] = await L.transferLinks(db, await master(db));
  await L.decideTransfer(db, pair.id, 'confirm');
  await L.setCategory(db, 'o', await cat('Supplies'));
  assert.equal((await L.transferLinks(db, await master(db), ['confirmed'])).length, 0);
  assert.deepEqual((await L.transferLinks(db, await master(db), ['needs_review'])).map((l) => l.id), [pair.id]);
  const i = await L.transactionById(db, 'i');
  assert.equal(i?.category_source, null, 'the untouched side is back to what it was');
  assert.equal((await totals()).expense_cents, 7500);
  assert.equal((await totals()).provisional, true);
});

test('A4 probes: USD 75 and EUR 75 are never a transfer; a USD refund never links to a EUR purchase', async (t) => {
  const { db, sync, cat } = await setup(t);
  await sync([entry('o', 75, { name: 'To Savings 2222' }), entry('i', -75, { account_id: 'b', iso_currency_code: 'EUR' })]);
  assert.deepEqual(await L.transferLinks(db, await master(db)), []);
  await sync([entry('buy', 20, { merchant_name: 'Market', iso_currency_code: 'EUR', date: '2026-12-02' })]);
  await L.setCategory(db, 'buy', await cat('Supplies'));
  await sync([entry('back', -20, { merchant_name: 'Market', name: 'Refund' })]);
  assert.equal((await L.refundLinks(db, await master(db))).filter((l) => l.purchase).length, 0);
});

test('A4: a currency confirmed later makes a pair possible, matching runs again', async (t) => {
  const { db, sync } = await setup(t);
  await sync([entry('o', 75, { name: 'To Savings 2222', iso_currency_code: null }), entry('i', -75, { account_id: 'b' })]);
  assert.deepEqual(await L.transferLinks(db, await master(db)), []);
  const req = { account_id: 'a', from: range.from, to: range.to };
  const p = await L.currencyPreview(db, req);
  await L.confirmCurrency(db, { ...req, code: 'USD', token: p.token });
  assert.equal((await L.transferLinks(db, await master(db))).length, 1);
});

test('A4: open lines add dollars only and count the rest', async (t) => {
  const { sync, totals } = await setup(t);
  await sync([entry('euro', 200, { iso_currency_code: 'EUR' }), entry('dollar', 20), entry('none', 7, { iso_currency_code: null })]);
  const p = await totals();
  const u = p.open.find((o) => o.kind === 'uncategorized')!;
  assert.deepEqual([u.count, u.expense_cents, u.not_usd], [2, 2000, 1]);
  assert.equal(p.uncategorized.money_out_cents, 2000);
  assert.ok(openLines(p).some((l) => l.includes('1 in another or unchecked currency, not added')));
});

test('A3: a merchant correction with the same amount drops the refund suggestion', async (t) => {
  const { db, sync, cat } = await setup(t);
  await sync([entry('buy', 20, { merchant_name: 'Market', date: '2026-12-02' })]);
  await L.setCategory(db, 'buy', await cat('Supplies'));
  const credit = entry('credit', -20, { merchant_name: 'Market', name: 'Refund' });
  await sync([credit]);
  const [link] = await L.refundLinks(db, await master(db));
  assert.ok(link?.purchase);
  await sync([], [{ ...credit, merchant_name: 'Cafe' }]);
  await assert.rejects(L.decideRefund(db, link.id, 'confirm'));
  assert.equal((await L.refundLinks(db, await master(db))).filter((l) => l.purchase?.transaction_id === 'buy').length, 0);
});

test('A3: two partial refunds of one purchase both confirm', async (t) => {
  const { db, sync, cat } = await setup(t);
  await sync([entry('buy', 50, { merchant_name: 'Market', date: '2026-12-02' })]);
  await L.setCategory(db, 'buy', await cat('Supplies'));
  await sync([entry('r1', -20, { merchant_name: 'Market', name: 'Refund 1' })]);
  await L.decideRefund(db, (await L.refundLinks(db, await master(db)))[0].id, 'confirm');
  await sync([entry('r2', -30, { merchant_name: 'Market', name: 'Refund 2', date: '2026-12-09' })]);
  await L.decideRefund(db, (await L.refundLinks(db, await master(db)))[0].id, 'confirm');
  assert.equal((await L.refundLinks(db, await master(db), ['confirmed'])).length, 2);
});

test('A6 probe: a currency you confirmed follows the row when it posts with no currency; a conflicting bank currency asks again', async (t) => {
  const { db, sync } = await setup(t);
  await sync([entry('p1', 10, { pending: true, iso_currency_code: null }), entry('p2', 10, { pending: true, iso_currency_code: null, name: 'other' })]);
  const req = { account_id: 'a', from: range.from, to: range.to };
  await L.confirmCurrency(db, { ...req, code: 'USD', token: (await L.currencyPreview(db, req)).token });
  await sync([entry('q1', 10, { pending_transaction_id: 'p1', iso_currency_code: null }),
    entry('q2', 10, { pending_transaction_id: 'p2', iso_currency_code: 'EUR', name: 'other' })], [], ['p1', 'p2']);
  const q1 = await L.transactionById(db, 'q1');
  assert.deepEqual([q1?.currency_state, q1?.currency_code], ['confirmed_usd', 'USD']);
  assert.equal((await L.transactionById(db, 'q2'))?.currency_state, 'unknown');
});

test('A6: Undo still leaves alone a posted row you changed after the review', async (t) => {
  const { db, sync } = await setup(t);
  await sync([entry('p', 10, { pending: true })]);
  const req = { ...range, target: 'personal' as const };
  const review = await L.applyUseReview(db, { ...req, token: (await L.useReviewPreview(db, req)).token });
  await sync([entry('posted', 10, { pending_transaction_id: 'p' })], [], ['p']);
  await L.setUse(db, 'posted', 'undecided');
  assert.deepEqual(await L.undoUseReview(db, review.id), { restored: 0, kept: 1 });
  assert.equal((await L.transactionById(db, 'posted'))?.use, 'undecided');
});

test('Review period: a November pair is not listed in December, matching the count', async (t) => {
  const { db, sync } = await setup(t);
  await sync([entry('o', 75, { name: 'To Savings 2222', date: '2026-11-10' }), entry('i', -75, { account_id: 'b', date: '2026-11-11' })]);
  assert.equal((await L.reviewCounts(db, await master(db), range.from, range.to)).transfers, 0);
  assert.deepEqual(await L.transferLinks(db, await master(db), undefined, { from: range.from, to: range.to }), []);
  assert.equal((await L.transferLinks(db, await master(db), undefined, { from: '2026-11-01', to: '2026-11-30' })).length, 1);
});

test('Reference line names the months it covers (embre, 1 January 2027)', () => {
  const base = { income_cents: 100000, expense_cents: 2500, net_cents: 97500, app_version: '0.8.2', captured_at: '2027-01-01T20:00:00Z' };
  const one = referenceLine({ reference: { ...base, months: ['2026-12'] } } as never);
  assert.equal(one, 'Before the currency check (saved 2027-01-01), December 2026: $1,000.00 income · $25.00 expenses · $975.00 net');
  const two = referenceLine({ reference: { ...base, months: ['2026-11', '2026-12'] } } as never);
  assert.match(two!, /^Before the currency check \(saved 2027-01-01\), November 2026 to December 2026: /);
  assert.equal(referenceLine({ reference: null } as never), null);
});

test('Codex #24: a sync landing while the currency preview is read cannot widen what Confirm changes', async (t) => {
  const { db, sync } = await setup(t);
  await sync([entry('one', 10, { iso_currency_code: null })]);
  const req = { account_id: 'a', from: range.from, to: range.to };
  let inject = true;
  const racing: L.LedgerDb = { ...db, all: async (q, ...p) => {
    const out = await db.all(q, ...p);
    if (inject) { inject = false; await sync([entry('two', 30, { iso_currency_code: null })]); }
    return out as never;
  } };
  const preview = await L.currencyPreview(racing, req);
  assert.equal(preview.will_change, 1, 'the preview shows the one row it read');
  await assert.rejects(L.confirmCurrency(db, { ...req, code: 'USD', token: preview.token }), { message: L.PREVIEW_CHANGED });
  assert.equal((await L.transactionById(db, 'one'))?.currency_state, 'unknown', 'nothing changed');
});
