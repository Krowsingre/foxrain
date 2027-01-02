// Profiles plan F1 · Transaction classification (docs/plans/2026-12-29-profiles-plan.md).
// Expected figures are worked out by hand from each fixture. Gross income and gross
// spending are checked on their own, never only net. Run from desktop/: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { openLedgerSafely } from '../src/main/safe-upgrade';
import { MIGRATIONS } from '../src/main/migrations';
import { KEY, makeLedger } from './upgrade-fixtures';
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
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-f1-'));
  const s = new Database(join(dir, 'test.db'));
  s.pragma("key='test'");
  s.exec(L.SCHEMA);
  const db = wrap(s);
  await L.prepareLedger(db);
  return { db, s, close: () => (s.close(), rmSync(dir, { recursive: true, force: true })) };
}

const acct = (id: string, o: Partial<L.PlaidAccount> = {}): L.PlaidAccount => ({ account_id: id, name: 'Checking', mask: '1111', type: 'depository', subtype: 'checking', balances: { current: 0 }, ...o });
const tx = (id: string, o: Partial<L.PlaidTransaction> = {}): L.PlaidTransaction => ({
  transaction_id: id, account_id: 'chk', date: '2026-12-10', amount: 10, merchant_name: null, name: id, pending: false, iso_currency_code: 'USD', ...o,
});
const pfc = (primary: string, detailed: string) => ({ personal_finance_category: { primary, detailed } });
function bank(added: Record<string, L.PlaidTransaction[]>, accounts: Record<string, L.PlaidAccount[]>) {
  return {
    sync: async (item: string) => ({ item_id: item, next_cursor: 'c', has_more: false, accounts: accounts[item] ?? [], added: added[item] ?? [], modified: [], removed: [] }),
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api;
}
const ACCOUNTS = {
  i1: [acct('chk'), acct('sav', { name: 'Savings', mask: '2222', subtype: 'savings' })],
  i2: [acct('card', { name: 'Card', mask: '0916', type: 'credit', subtype: 'credit card' })],
};
const NOW = new Date();
const DEC = ['2026-12-01', '2026-12-31'] as const;
const catId = async (db: L.LedgerDb, name: string) => (await L.categories(db)).find((c) => c.name === name)!.id;
const row = async (db: L.LedgerDb, id: string) => (await L.transactions(db, await master(db), { from: '2000-01-01', to: '2100-01-01', showDuplicates: true })).find((r) => r.transaction_id === id)!;

/** Checking, savings (both Business) and a card (Business), with these rows synced. */
async function withRows(db: L.LedgerDb, added: Record<string, L.PlaidTransaction[]>) {
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.saveLinkedItem(db, 'i2', 'Card Co', 'ins_card');
  await L.syncAll(db, bank({}, ACCOUNTS));
  for (const a of ['chk', 'sav', 'card']) await L.setAccountDefaultUse(db, a, 'business');
  await L.syncAll(db, bank(added, ACCOUNTS));
}
/** Confirms the one suggested pair between these two rows. */
async function pair(db: L.LedgerDb, out_id: string, in_id: string) {
  const l = (await L.transferLinks(db, await master(db))).find((x) => x.out.transaction_id === out_id && x.in?.transaction_id === in_id);
  assert.ok(l, `a suggested pair ${out_id}–${in_id}`);
  await L.decideTransfer(db, l.id, 'confirm');
}

const MOVE = (o: Partial<L.PlaidTransaction> = {}) => tx('T-out', { amount: 500, ...pfc('TRANSFER_OUT', 'TRANSFER_OUT_ACCOUNT_TRANSFER'), ...o });
const ARRIVE = (o: Partial<L.PlaidTransaction> = {}) => tx('T-in', { account_id: 'sav', amount: -500, date: '2026-12-11', ...pfc('TRANSFER_IN', 'TRANSFER_IN_ACCOUNT_TRANSFER'), ...o });

test('F1: a $500 transfer is internal with both ends in the set, Moved out and Moved in across it, and never income or spending', async () => {
  const { db, close } = await books();
  await withRows(db, { i1: [MOVE(), ARRIVE(), tx('Sale', { amount: -1000 })] });
  await L.setCategory(db, 'Sale', await catId(db, 'Sales / Revenue'));
  await pair(db, 'T-out', 'T-in');
  assert.equal((await row(db, 'T-out')).flow_type, 'transfer');
  assert.equal((await row(db, 'T-out')).flow_type_source, 'pairing');
  const both = await L.cashFlow(db, await accountsCtx(db, ['chk', 'sav']), ...DEC);
  assert.equal(both.moved_in_cents, 0);
  assert.equal(both.moved_out_cents, 0);
  assert.equal(both.earned_income_cents, 100000);
  assert.equal(both.spending_cents, 0);
  assert.equal(both.operating_surplus_cents, 100000);
  assert.equal(both.cash_change_cents, 100000, 'the $500 left checking and arrived in savings');
  const chk = await L.cashFlow(db, await accountsCtx(db, ['chk']), ...DEC);
  assert.deepEqual([chk.moved_out_cents, chk.moved_in_cents, chk.earned_income_cents, chk.spending_cents], [50000, 0, 100000, 0]);
  assert.equal(chk.cash_change_cents, 50000);
  const sav = await L.cashFlow(db, await accountsCtx(db, ['sav']), ...DEC);
  assert.deepEqual([sav.moved_in_cents, sav.moved_out_cents, sav.earned_income_cents, sav.spending_cents], [50000, 0, 0, 0]);
  const p = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  assert.deepEqual([p.income_cents, p.expense_cents], [100000, 0]);
  assert.equal(p.provisional_reasons.undetermined, 0, 'a confirmed pair is known');
  close();
});

test('F1: a transfer whose two sides fall in different months moves out in one month and in in the next', async () => {
  const { db, close } = await books();
  await withRows(db, { i1: [MOVE({ date: '2026-12-30' }), ARRIVE({ date: '2027-01-02' })] });
  await pair(db, 'T-out', 'T-in');
  const decChk = await L.cashFlow(db, await accountsCtx(db, ['chk']), ...DEC);
  const janSav = await L.cashFlow(db, await accountsCtx(db, ['sav']), '2027-01-01', '2027-01-31');
  assert.equal(decChk.moved_out_cents, 50000);
  assert.equal(janSav.moved_in_cents, 50000);
  const decAll = await L.cashFlow(db, await master(db), ...DEC);
  const janAll = await L.cashFlow(db, await master(db), '2027-01-01', '2027-01-31');
  assert.deepEqual([decAll.moved_out_cents, janAll.moved_in_cents], [0, 0], 'internal for all accounts, in both months');
  assert.deepEqual([decAll.earned_income_cents, decAll.spending_cents, janAll.earned_income_cents, janAll.spending_cents], [0, 0, 0, 0]);
  close();
});

test('F1: an owner draw is left out of the P&L, moves out of the business side and in to the personal side, and is internal for all accounts', async () => {
  const { db, close } = await books();
  await withRows(db, { i1: [MOVE(), ARRIVE()] });
  await pair(db, 'T-out', 'T-in');
  await L.setFlowType(db, 'T-out', 'owner_draw');
  await L.setFlowType(db, 'T-in', 'owner_draw');
  assert.equal((await row(db, 'T-out')).flow_type, 'owner_draw');
  assert.equal((await row(db, 'T-out')).flow_type_source, 'you');
  const business = await L.cashFlow(db, await accountsCtx(db, ['chk']), ...DEC);
  const personal = await L.cashFlow(db, await accountsCtx(db, ['sav']), ...DEC);
  const all = await L.cashFlow(db, await master(db), ...DEC);
  assert.deepEqual([business.moved_out_cents, business.spending_cents, business.earned_income_cents], [50000, 0, 0]);
  assert.deepEqual([personal.moved_in_cents, personal.earned_income_cents], [50000, 0], 'a draw is never earned income');
  assert.deepEqual([all.moved_in_cents, all.moved_out_cents], [0, 0]);
  const p = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  assert.deepEqual([p.income_cents, p.expense_cents], [0, 0]);
  // A draw has to be a transfer.
  await withRows(db, { i1: [tx('Lunch', { amount: 20 })] });
  await L.setCategory(db, 'Lunch', await catId(db, 'Meals'));
  await assert.rejects(L.setFlowType(db, 'Lunch', 'owner_draw'), /has to be a transfer/);
  await assert.rejects(L.setFlowType(db, 'Lunch', 'earned_income'), /money coming in/);
  close();
});

test('F1: a card payment doesn’t count the purchase twice', async () => {
  const { db, close } = await books();
  await withRows(db, {
    i1: [tx('Pay', { amount: 80, date: '2026-12-20', ...pfc('LOAN_PAYMENTS', 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT') })],
    i2: [tx('Paper', { account_id: 'card', amount: 80, date: '2026-12-05' }), tx('Paid', { account_id: 'card', amount: -80, date: '2026-12-21', ...pfc('TRANSFER_IN', 'TRANSFER_IN_ACCOUNT_TRANSFER') })],
  });
  await L.setCategory(db, 'Paper', await catId(db, 'Supplies'));
  await pair(db, 'Pay', 'Paid');
  const all = await L.cashFlow(db, await master(db), ...DEC);
  assert.equal(all.spending_cents, 8000, 'the purchase, once');
  assert.equal(all.operating_surplus_cents, -8000);
  assert.equal(all.cash_change_cents, -8000, 'checking paid the card: the card itself holds no cash');
  assert.deepEqual([all.moved_in_cents, all.moved_out_cents], [0, 0]);
  const p = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  assert.deepEqual([p.income_cents, p.expense_cents], [0, 8000]);
  close();
});

test('F1: a loan advance isn’t earned income anywhere once its type is set', async () => {
  const { db, close } = await books();
  await withRows(db, { i1: [tx('Loan', { amount: -500, ...pfc('TRANSFER_IN', 'TRANSFER_IN_CASH_ADVANCES_AND_LOANS') })] });
  await L.setCategory(db, 'Loan', await catId(db, 'Other Income'));
  let r = await row(db, 'Loan');
  assert.deepEqual([r.flow_type, r.flow_type_source, r.type_question], ['earned_income', 'rule', 1], 'Plaid only suggests: the type waits for you');
  let cf = await L.cashFlow(db, await master(db), ...DEC);
  assert.deepEqual([cf.earned_income_cents, cf.operating_surplus_lower_cents], [50000, 0], 'uncertain income counts as $0 in the lower figure');
  await L.setFlowType(db, 'Loan', 'financing_in');
  r = await row(db, 'Loan');
  assert.deepEqual([r.flow_type, r.flow_type_source, r.type_question], ['financing_in', 'you', 0]);
  const p = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  assert.deepEqual([p.income_cents, p.expense_cents], [0, 0]);
  cf = await L.cashFlow(db, await master(db), ...DEC);
  assert.deepEqual([cf.earned_income_cents, cf.financing_in_cents, cf.operating_surplus_cents, cf.cash_change_cents], [0, 50000, 0, 50000]);
  close();
});

test('F1: an undetermined row is at risk, never counted, and asks in Review', async () => {
  const { db, close } = await books();
  await withRows(db, { i1: [tx('Move', { amount: 300, ...pfc('TRANSFER_OUT', 'TRANSFER_OUT_ACCOUNT_TRANSFER') })] });
  let r = await row(db, 'Move');
  assert.equal(r.category_kind, 'transfer', 'Plaid put it in a transfer category');
  assert.deepEqual([r.flow_type, r.type_question], ['undetermined', 1]);
  const p = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  assert.deepEqual([p.income_cents, p.expense_cents], [0, 0]);
  assert.equal(p.provisional_reasons.undetermined, 1);
  assert.deepEqual(p.open.find((o) => o.kind === 'undetermined'), { kind: 'undetermined', count: 1, income_cents: 0, expense_cents: 30000, not_usd: 0 });
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).type, 1);
  const cf = await L.cashFlow(db, await master(db), ...DEC);
  assert.deepEqual([cf.spending_cents, cf.moved_out_cents, cf.at_risk.money_out_cents, cf.at_risk.count], [0, 0, 30000, 1]);
  await L.setFlowType(db, 'Move', 'transfer');
  r = await row(db, 'Move');
  assert.deepEqual([r.flow_type, r.type_question], ['transfer', 0]);
  assert.equal((await L.cashFlow(db, await master(db), ...DEC)).moved_out_cents, 30000, 'a transfer you name with no pair left the accounts');
  close();
});

test('F1: a refund in another month reduces spending in its own month, and is never income', async () => {
  const { db, close } = await books();
  await withRows(db, { i1: [tx('Chair', { amount: 120, date: '2026-11-20', merchant_name: 'Desk Co' }), tx('Back', { amount: -120, date: '2026-12-03', merchant_name: 'Desk Co', name: 'DESK CO REFUND' })] });
  await L.setCategory(db, 'Chair', await catId(db, 'Supplies'));
  await L.findRefunds(db);
  const link = (await L.refundLinks(db, await master(db)))[0];
  assert.ok(link, 'a suggested refund');
  await L.decideRefund(db, link.id, 'confirm');
  assert.equal((await row(db, 'Back')).flow_type, 'refund');
  const dec = await L.cashFlow(db, await master(db), ...DEC);
  assert.deepEqual([dec.earned_income_cents, dec.refunds_cents, dec.spending_cents, dec.operating_surplus_cents], [0, 12000, 0, 12000]);
  const nov = await L.cashFlow(db, await master(db), '2026-11-01', '2026-11-30');
  assert.deepEqual([nov.spending_cents, nov.refunds_cents], [12000, 0]);
  const p = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  assert.equal(p.income_cents, 0, 'a refund isn’t income');
  close();
});

test('F1: a new category releases a type from before F1; yours stays unless the kind changes', async () => {
  const { db, close } = await books();
  await withRows(db, { i1: [tx('Pay', { amount: -200 })] });
  await L.setCategory(db, 'Pay', await catId(db, 'Sales / Revenue'));
  await db.run("UPDATE transactions SET flow_type = 'earned_income', flow_type_source = 'legacy', flow_type_confidence = 'uncertain' WHERE transaction_id = 'Pay'");
  assert.equal((await row(db, 'Pay')).type_question, 1);
  await L.setCategory(db, 'Pay', await catId(db, 'Other Income'));
  let r = await row(db, 'Pay');
  assert.deepEqual([r.flow_type, r.flow_type_source, r.type_question], ['earned_income', 'rule', 0]);
  await L.setFlowType(db, 'Pay', 'financing_in');
  await L.setCategory(db, 'Pay', await catId(db, 'Sales / Revenue'));
  assert.equal((await row(db, 'Pay')).flow_type, 'financing_in', 'same kind: your type stays');
  await L.setCategory(db, 'Pay', await catId(db, 'Transfer between Accounts'));
  r = await row(db, 'Pay');
  assert.deepEqual([r.flow_type, r.flow_type_source], ['undetermined', null], 'new kind: handed back');
  close();
});

// ---- migration (Windows frozen copy; the iPhone upgrade shares FOUNDATIONS_V6_SQL) -----------

test('F1 upgrade: legacy rows keep every P&L figure; a loan advance and loan principal get "Confirm Type"; a row with no Plaid code is uncertain', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-f1-up-'));
  makeLedger(dir, { version: 5 });
  const raw = new Database(join(dir, 'foxrain.db'));
  raw.pragma(`key='${KEY}'`);
  raw.exec(`
    UPDATE transactions SET use = 'business', use_source = 'account', currency_state = 'confirmed_usd', currency_code = 'USD';
    UPDATE transactions SET plaid_primary = 'GENERAL_MERCHANDISE', plaid_detailed = 'GENERAL_MERCHANDISE_OFFICE_SUPPLIES' WHERE transaction_id = 't2';
    INSERT INTO transactions (transaction_id, account_id, date, amount_cents, description, category_id, use, use_source, currency_state, currency_code, plaid_primary, plaid_detailed)
      VALUES ('adv', 'a1', '2026-12-04', -50000, 'Advance', 1, 'business', 'account', 'confirmed_usd', 'USD', 'TRANSFER_IN', 'TRANSFER_IN_CASH_ADVANCES_AND_LOANS'),
             ('loan', 'a1', '2026-12-05', 30000, 'Loan payment', 2, 'business', 'account', 'confirmed_usd', 'USD', 'LOAN_PAYMENTS', 'LOAN_PAYMENTS_OTHER_PAYMENT');
  `);
  raw.close();
  const r = openLedgerSafely({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(r.status, 'ready', JSON.stringify(r));
  if ('db' in r) r.db?.close();
  const s = new Database(join(dir, 'foxrain.db'));
  s.pragma(`key='${KEY}'`);
  const db = wrap(s);
  const got = (id: string) => s.prepare('SELECT flow_type, flow_type_source, flow_type_confidence FROM transactions WHERE transaction_id = ?').get(id);
  assert.deepEqual(got('t1'), { flow_type: 'earned_income', flow_type_source: 'legacy', flow_type_confidence: 'uncertain' }, 'no Plaid code saved');
  assert.deepEqual(got('t2'), { flow_type: 'spending', flow_type_source: 'legacy', flow_type_confidence: 'consistent' });
  assert.deepEqual(got('adv'), { flow_type: 'earned_income', flow_type_source: 'legacy', flow_type_confidence: 'uncertain' });
  assert.deepEqual(got('loan'), { flow_type: 'spending', flow_type_source: 'legacy', flow_type_confidence: 'uncertain' });
  const p = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  // Hand computed, as before the upgrade: income t1 $1,000 + adv $500; expenses t2 $25 + loan $300 (t3 is a confirmed copy).
  assert.deepEqual([p.income_cents, p.expense_cents, p.net_cents], [150000, 32500, 117500], 'P&L unchanged');
  assert.deepEqual(p.type_unconfirmed, { count: 3, income_cents: 150000, expense_cents: 30000 });
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).type, 3);
  const cf = await L.cashFlow(db, await master(db), ...DEC);
  assert.deepEqual([cf.earned_income_cents, cf.spending_cents], [150000, 32500], 'counted in full as money out');
  assert.equal(cf.operating_surplus_lower_cents, -32500, 'uncertain income is $0 in the lower figure');
  assert.deepEqual(cf.type_unconfirmed, { count: 3, income_cents: 150000, expense_cents: 30000 }, 'uncertain spending is listed apart, never a cut');
  await L.setFlowType(db, 'loan', 'debt_principal');
  const after = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  assert.deepEqual([after.income_cents, after.expense_cents], [150000, 2500], 'once you confirm principal, it leaves the P&L');
  const cf2 = await L.cashFlow(db, await master(db), ...DEC);
  assert.deepEqual([cf2.spending_cents, cf2.debt_principal_cents, cf2.operating_surplus_cents], [2500, 30000, 117500]);
  s.close();
  rmSync(dir, { recursive: true, force: true });
});

test('F1 upgrade: a manual entry from 1C is yours, not uncertain', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-f1-up-'));
  makeLedger(dir, { version: 5 });
  const raw = new Database(join(dir, 'foxrain.db'));
  raw.pragma(`key='${KEY}'`);
  raw.exec(`INSERT INTO transactions (transaction_id, account_id, date, amount_cents, description, category_id, origin)
              VALUES ('m1', 'a1', '2026-12-07', 900, 'Taxi', 2, 'manual')`);
  raw.close();
  const r = openLedgerSafely({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(r.status, 'ready', JSON.stringify(r));
  if ('db' in r) r.db?.close();
  const s = new Database(join(dir, 'foxrain.db'), { readonly: true });
  s.pragma(`key='${KEY}'`);
  assert.deepEqual(s.prepare("SELECT flow_type_confidence AS c FROM transactions WHERE transaction_id = 'm1'").get(), { c: 'consistent' });
  s.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---- Codex review on PR 27 ----------------------------------------------------------------

test('PR 27 review: a type you set on a pending row follows it to the posted row', async () => {
  const { db, close } = await books();
  await withRows(db, { i1: [tx('pend', { amount: -500, pending: true, name: 'DEPOSIT' })] });
  await L.setCategory(db, 'pend', await catId(db, 'Other Income'));
  await L.setFlowType(db, 'pend', 'financing_in');
  await L.syncAll(db, {
    sync: async (item: string) => ({ item_id: item, next_cursor: 'c2', has_more: false, accounts: ACCOUNTS[item as 'i1'] ?? [],
      added: item === 'i1' ? [tx('post', { amount: -500, name: 'DEPOSIT', pending_transaction_id: 'pend' })] : [], modified: [], removed: item === 'i1' ? [{ transaction_id: 'pend' }] : [] }),
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api);
  const r = await row(db, 'post');
  assert.deepEqual([r.flow_type, r.flow_type_source], ['financing_in', 'you']);
  assert.equal((await L.profitAndLoss(db, await master(db), ...DEC, NOW)).income_cents, 0, 'the loan is never income');
  close();
});

test('PR 27 review: a counted type has to agree with the category, so the P&L and cash flow agree', async () => {
  const { db, close } = await books();
  await withRows(db, { i1: [tx('cr', { amount: -500 }), tx('ex', { amount: -200 })] });
  await L.setCategory(db, 'cr', await catId(db, 'Other Income'));
  await L.setCategory(db, 'ex', await catId(db, 'Supplies'));
  await assert.rejects(L.setFlowType(db, 'cr', 'refund'), /expense category/);
  await assert.rejects(L.setFlowType(db, 'ex', 'earned_income'), /income category/);
  await L.setFlowType(db, 'cr', 'financing_in');
  const p = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  const cf = await L.cashFlow(db, await master(db), ...DEC);
  assert.deepEqual([p.income_cents, cf.earned_income_cents, cf.financing_in_cents], [0, 0, 50000]);
  close();
});

test('PR 27 review: a category a transfer may restore counts as used; the transfer category keeps its name', async () => {
  const { db, close } = await books();
  await L.addCategory(db, 'Moves', 'expense', 'business');
  const moves = await catId(db, 'Moves');
  await L.addRule(db, 'T-out', moves);
  await withRows(db, { i1: [MOVE(), ARRIVE()] });
  assert.equal((await row(db, 'T-out')).category_id, moves, 'sorted by the rule');
  await pair(db, 'T-out', 'T-in');
  assert.notEqual((await row(db, 'T-out')).category_id, moves, 'filed as a transfer');
  assert.ok((await L.categoryUse(db, moves)) > 0);
  await assert.rejects(L.deleteCategory(db, moves), /Archive it instead/);
  const transfer = await catId(db, 'Transfer between Accounts');
  await assert.rejects(L.renameCategory(db, transfer, 'Moves between accounts'), /transfers/);
  await assert.rejects(L.setCategoryArchived(db, transfer, true), /transfers/);
  close();
});
