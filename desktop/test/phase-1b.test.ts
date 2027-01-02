// Phase 1B · Classification you can trust (docs/plans/2026-12-25-next-phase-plan.md).
// Expected totals are computed by hand from each fixture. Gross income and gross
// expenses are checked on their own, never only net. Run from desktop/: npm test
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
/** Fresh books with 1B's real defaults: new links ask. */
async function books() {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-1b-'));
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
type Page = { accounts?: L.PlaidAccount[]; added?: L.PlaidTransaction[]; modified?: L.PlaidTransaction[]; removed?: string[]; fail?: boolean; fresh?: L.PlaidTransaction[] };
/** A bank per item. A download with no cursor returns `fresh` (the full history) when given. */
function bank(pages: Record<string, Page>) {
  return {
    sync: async (item: string, cursor: string | null) => {
      const p = pages[item] ?? {};
      if (p.fail) throw new Error('unknown item');
      if (cursor === null && p.fresh) return { item_id: item, next_cursor: 'fresh', has_more: false, accounts: p.accounts ?? [], added: p.fresh, modified: [], removed: [] };
      return { item_id: item, next_cursor: 'c', has_more: false, accounts: p.accounts ?? [], added: p.added ?? [], modified: p.modified ?? [], removed: (p.removed ?? []).map((transaction_id) => ({ transaction_id })) };
    },
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api;
}
const catId = async (db: L.LedgerDb, name: string) => (await L.categories(db)).find((c) => c.name === name)!.id;
const DEC = ['2026-12-01', '2026-12-31'] as const;
const NOW = new Date();
const pnl = async (db: L.LedgerDb, from: string = DEC[0], to: string = DEC[1]) => L.profitAndLoss(db, await master(db), from, to, NOW);
const row = (db: L.LedgerDb, id: string) => db.get<{ use: string; use_source: string | null; category_id: number | null; category_source: string | null; currency_state: string; currency_code: string | null; currency_source: string | null; currency_confirmed_at: string | null }>(
  'SELECT use, use_source, category_id, category_source, currency_state, currency_code, currency_source, currency_confirmed_at FROM transactions WHERE transaction_id = ?', id);

/** Links checking (Business), savings (Business) and a card (left on Ask, as a new link is). */
async function threeAccounts(db: L.LedgerDb) {
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.saveLinkedItem(db, 'i2', 'Card Co', 'ins_card');
  const accounts = {
    i1: [acct('chk'), acct('sav', { name: 'Savings', mask: '2222', subtype: 'savings' })],
    i2: [acct('card', { name: 'Card', mask: '0916', type: 'credit', subtype: 'credit card' })],
  };
  await L.syncAll(db, bank({ i1: { accounts: accounts.i1 }, i2: { accounts: accounts.i2 } }));
  await L.setAccountDefaultUse(db, 'chk', 'business');
  await L.setAccountDefaultUse(db, 'sav', 'business');
  return accounts;
}

// ---- 1B.1 use ------------------------------------------------------------------------------

test('1B.1: a new link asks; its rows need a decision, are excluded, listed in Review and make the period provisional', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.syncAll(db, bank({ i2: { accounts: accounts.i2, added: [tx('g1', { account_id: 'card', amount: 80 })] } }));
  await L.setCategory(db, 'g1', await catId(db, 'Supplies'));
  assert.equal((await row(db, 'g1'))!.use, 'undecided');
  const p = await pnl(db);
  assert.equal(p.expense_cents, 0);
  assert.equal(p.provisional, true);
  assert.equal(p.provisional_reasons.needs_decision, 1);
  assert.deepEqual(p.open.find((o) => o.kind === 'needs_decision'), { kind: 'needs_decision', count: 1, income_cents: 0, expense_cents: 8000, not_usd: 0 });
  assert.deepEqual((await L.transactions(db, await master(db), { review: 'decision' })).map((r) => r.transaction_id), ['g1']);
  // Personal: excluded and not flagged.
  await L.setUse(db, 'g1', 'personal');
  const q = await pnl(db);
  assert.equal(q.expense_cents, 0);
  assert.equal(q.provisional, false);
  assert.equal(q.excluded.personal, 1);
  // F4: a personal row keeps its business category and is listed for you, never changed.
  assert.deepEqual(await L.reviewCounts(db, await master(db), ...DEC).then((r) => [r.scope, r.total]), [1, 1]);
  // Business: counted.
  await L.setUse(db, 'g1', 'business');
  assert.equal((await pnl(db)).expense_cents, 8000);
  close();
});

test('1B.1: an account default applies only to transactions that arrive after it is set', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  const sync = (added: L.PlaidTransaction[]) => L.syncAll(db, bank({ i2: { accounts: accounts.i2, added } }));
  await sync([tx('r1', { account_id: 'card' })]);
  await sync([tx('r2', { account_id: 'card' }), tx('r3', { account_id: 'card' })]);
  await L.setUse(db, 'r2', 'personal'); // yours
  await db.run("UPDATE transactions SET use_source = 'legacy' WHERE transaction_id = 'r3'"); // as if from before 1B
  const before = await db.all('SELECT transaction_id, use, use_source FROM transactions ORDER BY 1');
  await L.setAccountDefaultUse(db, 'card', 'business');
  assert.deepEqual(await db.all('SELECT transaction_id, use, use_source FROM transactions ORDER BY 1'), before, 'no existing row changes');
  await sync([tx('r4', { account_id: 'card' })]);
  assert.deepEqual(await row(db, 'r4').then((r) => [r!.use, r!.use_source]), ['business', 'account']);
  // A row the bank sends again keeps its use.
  await L.syncAll(db, bank({ i2: { accounts: accounts.i2, modified: [tx('r1', { account_id: 'card', amount: 11 })] } }));
  assert.equal((await row(db, 'r1'))!.use, 'undecided');
  close();
});

test('1B.1: a pending row that posts keeps its use', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.syncAll(db, bank({ i2: { accounts: accounts.i2, added: [tx('p1', { account_id: 'card', pending: true })] } }));
  await L.setUse(db, 'p1', 'personal');
  await L.syncAll(db, bank({ i2: { accounts: accounts.i2, added: [tx('p2', { account_id: 'card', pending_transaction_id: 'p1' })], removed: ['p1'] } }));
  assert.deepEqual(await row(db, 'p2').then((r) => [r!.use, r!.use_source]), ['personal', 'you']);
  close();
});

test('1B.1: historical review: the preview is exact, rows you set are left alone unless ticked, and Undo restores', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.setAccountDefaultUse(db, 'card', 'business');
  await L.syncAll(db, bank({ i2: { accounts: accounts.i2, added: [
    tx('h1', { account_id: 'card', amount: 10 }), tx('h2', { account_id: 'card', amount: -20 }), tx('h3', { account_id: 'card', amount: 30 }),
    tx('h4', { account_id: 'card', amount: 40, date: '2026-11-15' }),
  ] } }));
  await L.setUse(db, 'h3', 'business'); // you set this one yourself
  const req: L.UseReviewRequest = { account_id: 'card', from: '2026-12-01', to: '2026-12-31', target: 'undecided' };
  const before = await db.all('SELECT transaction_id, use, use_source, use_decided_at FROM transactions ORDER BY 1');
  const preview = await L.useReviewPreview(db, req);
  assert.deepEqual(await db.all('SELECT transaction_id, use, use_source, use_decided_at FROM transactions ORDER BY 1'), before, 'preview changes nothing');
  assert.equal(preview.will_change, 2);
  assert.equal(preview.left_alone_mine, 1);
  assert.deepEqual(preview.groups, [
    { use: 'business', source: 'account', currency_code: 'USD', currency_state: 'confirmed_usd', count: 2, money_in_cents: 2000, money_out_cents: 1000, will_change: 2 },
    { use: 'business', source: 'you', currency_code: 'USD', currency_state: 'confirmed_usd', count: 1, money_in_cents: 0, money_out_cents: 3000, will_change: 0 },
  ]);
  const applied = await L.applyUseReview(db, { ...req, token: preview.token });
  assert.equal(applied.changed, preview.will_change);
  assert.deepEqual((await db.all<{ transaction_id: string }>("SELECT transaction_id FROM transactions WHERE use = 'undecided' ORDER BY 1")).map((r) => r.transaction_id), ['h1', 'h2']);
  assert.equal((await row(db, 'h4'))!.use, 'business', 'outside the range');
  // Ticking "include ones I set myself" reaches h3.
  assert.equal((await L.useReviewPreview(db, { ...req, includeMine: true })).will_change, 1);
  // Undo restores exactly what was there, except a row you changed since.
  await L.setUse(db, 'h2', 'personal');
  assert.deepEqual(await L.undoUseReview(db, applied.id), { restored: 1, kept: 1 });
  assert.deepEqual(await row(db, 'h1').then((r) => [r!.use, r!.use_source]), ['business', 'account']);
  assert.equal((await row(db, 'h2'))!.use, 'personal');
  await assert.rejects(L.undoUseReview(db, applied.id));
  close();
});

test('1B.1 done-when: a mixed-use card is linked without its personal purchases entering the P&L unreviewed', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.syncAll(db, bank({ i2: { accounts: accounts.i2, added: [tx('m1', { account_id: 'card', amount: 25, merchant_name: 'Grocer', name: 'Grocer' })] } }));
  await db.run("UPDATE transactions SET category_id = ?, category_source = 'rule' WHERE transaction_id = 'm1'", await catId(db, 'Supplies'));
  assert.equal((await pnl(db)).expense_cents, 0);
  close();
});

// ---- 1B.2 transfers --------------------------------------------------------------------------

const links = (db: L.LedgerDb) => db.all<{ id: number; out_id: string; in_id: string; status: string }>('SELECT id, out_id, in_id, status FROM transfer_links ORDER BY out_id, in_id');

test('1B.2: A matches B and C: both listed as ambiguous; reject A–B and A–C can be confirmed; a row joins one confirmed pair only', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.setAccountDefaultUse(db, 'card', 'business');
  await L.syncAll(db, bank({
    i1: { accounts: accounts.i1, added: [tx('A', { amount: 100, personal_finance_category: { primary: 'TRANSFER_OUT', detailed: 'TRANSFER_OUT_ACCOUNT_TRANSFER' } }),
                                         tx('B', { account_id: 'sav', amount: -100, date: '2026-12-11' })] },
    i2: { accounts: accounts.i2, added: [tx('C', { account_id: 'card', amount: -100, date: '2026-12-12' })] },
  }));
  let l = await links(db);
  assert.deepEqual(l.map((x) => `${x.out_id}-${x.in_id}:${x.status}`), ['A-B:suggested', 'A-C:suggested']);
  const open = await L.transferLinks(db, await master(db));
  assert.ok(open.every((x) => x.ambiguous), 'two candidates: never treated as a pair');
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).transfers, 2, 'counts pairs, as the list shows them');
  const ab = l.find((x) => x.in_id === 'B')!.id;
  const ac = l.find((x) => x.in_id === 'C')!.id;
  await L.decideTransfer(db, ab, 'reject');
  assert.equal((await L.transferLinks(db, await master(db))).find((x) => x.id === ac)!.ambiguous, false);
  await L.decideTransfer(db, ac, 'confirm');
  const t = await catId(db, 'Transfer between Accounts');
  assert.deepEqual(await row(db, 'A').then((r) => [r!.category_id, r!.category_source]), [t, 'transfer']);
  assert.deepEqual(await row(db, 'C').then((r) => [r!.category_id, r!.category_source]), [t, 'transfer']);
  // A can't be in two confirmed pairs (the rejected A–B can't be confirmed now).
  await assert.rejects(L.decideTransfer(db, ab, 'confirm'), /confirmed transfer/);
  // The rejected pair is remembered through later syncs.
  await L.syncAll(db, bank({ i1: { accounts: accounts.i1 }, i2: { accounts: accounts.i2 } }));
  l = await links(db);
  assert.deepEqual(l.map((x) => `${x.out_id}-${x.in_id}:${x.status}`), ['A-B:rejected', 'A-C:confirmed']);
  close();
});

test('1B.2: confirming is refused when the other row is already the out side of a confirmed pair', async () => {
  const { db, close } = await books();
  await db.exec(`
    INSERT INTO transfer_links (out_id, in_id, status) VALUES ('C', 'Z', 'confirmed');
    INSERT INTO transfer_links (out_id, in_id, status) VALUES ('A', 'C', 'suggested');`);
  const id = (await db.get<{ id: number }>("SELECT id FROM transfer_links WHERE out_id = 'A'"))!.id;
  await assert.rejects(db.run("UPDATE transfer_links SET status = 'confirmed' WHERE id = ?", id), /confirmed transfer/);
  await assert.rejects(db.run("INSERT INTO transfer_links (out_id, in_id, status) VALUES ('Z', 'Q', 'confirmed')"), /confirmed transfer/);
  close();
});

test('1B.2: the first audit’s $500 contractor payment and $500 client deposit are not paired', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.syncAll(db, bank({ i1: { accounts: accounts.i1, added: [
    tx('pay', { amount: 500, name: 'Contractor Joe' }), tx('dep', { account_id: 'sav', amount: -500, name: 'Client deposit', date: '2026-12-12' }),
  ] } }));
  await L.setCategory(db, 'pay', await catId(db, 'Contract Labor'));
  await L.setCategory(db, 'dep', await catId(db, 'Sales / Revenue'));
  assert.deepEqual(await links(db), []);
  const p = await pnl(db);
  assert.equal(p.income_cents, 50000);
  assert.equal(p.expense_cents, 50000);
  close();
});

test('1B.2: a card payment is suggested; after confirming, gross income and gross expenses both exclude it', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.setAccountDefaultUse(db, 'card', 'business');
  await L.syncAll(db, bank({
    i1: { accounts: accounts.i1, added: [tx('cp', { amount: 300, name: 'CARD AUTOPAY', personal_finance_category: { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' } })] },
    i2: { accounts: accounts.i2, added: [tx('cr', { account_id: 'card', amount: -300, name: 'PAYMENT THANK YOU', date: '2026-12-11' })] },
  }));
  // Say a rule had put both sides in counted categories.
  await db.run("UPDATE transactions SET category_id = ?, category_source = 'rule' WHERE transaction_id = 'cp'", await catId(db, 'Other Expense'));
  await db.run("UPDATE transactions SET category_id = ?, category_source = 'rule' WHERE transaction_id = 'cr'", await catId(db, 'Other Income'));
  const [l] = await L.transferLinks(db, await master(db));
  assert.deepEqual([l.out.transaction_id, l.in?.transaction_id, l.ambiguous], ['cp', 'cr', false]);
  assert.match(l.evidence ?? '', /bank_says_transfer/);
  assert.match(l.evidence ?? '', /card_payment/);
  const before = await pnl(db);
  assert.deepEqual([before.income_cents, before.expense_cents], [30000, 30000]);
  assert.deepEqual(before.open.find((o) => o.kind === 'possible_transfer'), { kind: 'possible_transfer', count: 2, income_cents: 30000, expense_cents: 30000, not_usd: 0 });
  await L.decideTransfer(db, l.id, 'confirm');
  const after = await pnl(db);
  assert.deepEqual([after.income_cents, after.expense_cents], [0, 0]);
  assert.equal(after.open.length, 0);
  assert.equal(after.provisional, false);
  close();
});

test('1B.2: a bank change to a confirmed pair sends it back to Review and puts the categories back', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.syncAll(db, bank({ i1: { accounts: accounts.i1, added: [
    tx('o1', { amount: 75, name: 'Transfer to Savings 2222' }), tx('i1x', { account_id: 'sav', amount: -75, name: 'Transfer from Checking' }),
  ] } }));
  const [l] = await L.transferLinks(db, await master(db));
  await L.decideTransfer(db, l.id, 'confirm');
  await L.syncAll(db, bank({ i1: { accounts: accounts.i1, modified: [tx('i1x', { account_id: 'sav', amount: -70, name: 'Transfer from Checking' })] } }));
  assert.equal((await links(db))[0].status, 'needs_review');
  assert.deepEqual(await row(db, 'o1').then((r) => [r!.category_id, r!.category_source]), [null, null]);
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).transfers, 1, 'one pair');
  assert.equal((await pnl(db)).provisional_reasons.changed_links, 2);
  // Not a transfer: remembered, not suggested again.
  await L.decideTransfer(db, l.id, 'reject');
  await L.syncAll(db, bank({ i1: { accounts: accounts.i1 } }));
  assert.deepEqual((await links(db)).map((x) => x.status), ['rejected']);
  close();
});

// ---- 1B.3 refunds ------------------------------------------------------------------------------

async function shop(db: L.LedgerDb, rows: L.PlaidTransaction[]) {
  await L.saveLinkedItem(db, 'i1', 'Blue Bank');
  await L.syncAll(db, bank({ i1: { accounts: [acct('chk')] } }));
  await L.setAccountDefaultUse(db, 'chk', 'business');
  const purchases = rows.filter((r) => r.amount > 0);
  await L.syncAll(db, bank({ i1: { accounts: [acct('chk')], added: purchases } }));
  for (const p of purchases) await L.setCategory(db, p.transaction_id, await catId(db, 'Supplies'));
  await L.syncAll(db, bank({ i1: { accounts: [acct('chk')], added: rows.filter((r) => r.amount <= 0) } }));
}
const refunds = (db: L.LedgerDb) => db.all<{ id: number; refund_id: string; purchase_id: string; status: string; reason: string | null }>(
  'SELECT id, refund_id, purchase_id, status, reason FROM refund_links ORDER BY refund_id');
const shopTx = (id: string, amount: number, date = '2026-12-10', name = amount < 0 ? 'SHOP REFUND' : 'Shop') =>
  tx(id, { amount, date, merchant_name: 'Shop', name });

test('1B.3: a $20 purchase and a $20 refund net to $0, and nothing is linked until you confirm', async () => {
  const { db, close } = await books();
  await shop(db, [shopTx('buy', 20), shopTx('ref', -20, '2026-12-15')]);
  const [r] = await refunds(db);
  assert.deepEqual([r.refund_id, r.purchase_id, r.status], ['ref', 'buy', 'suggested']);
  assert.equal((await row(db, 'ref'))!.category_id, null, 'no category before you confirm');
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).refunds, 1);
  await L.decideRefund(db, r.id, 'confirm');
  assert.deepEqual(await row(db, 'ref').then((x) => [x!.category_id, x!.category_source]), [await catId(db, 'Supplies'), 'refund']);
  const p = await pnl(db);
  assert.deepEqual([p.income_cents, p.expense_cents], [0, 0]);
  close();
});

test('1B.3: a $20 purchase and two $5 refunds: $10 of expenses; refunds can’t add up to more than the purchase', async () => {
  const { db, close } = await books();
  await shop(db, [shopTx('buy', 20), shopTx('r1', -5, '2026-12-11'), shopTx('r2', -5, '2026-12-12'), shopTx('r3', -15, '2026-12-13')]);
  const l = await refunds(db);
  assert.deepEqual(l.map((x) => `${x.refund_id}:${x.status}`), ['r1:suggested', 'r2:suggested', 'r3:suggested']);
  await L.decideRefund(db, l[0].id, 'confirm');
  await L.decideRefund(db, l[1].id, 'confirm');
  assert.equal((await pnl(db)).expense_cents, 1000);
  await assert.rejects(L.decideRefund(db, l[2].id, 'confirm'), /more than the purchase/);
  close();
});

test('1B.3: a refund larger than any purchase goes to Review instead of being suggested', async () => {
  const { db, close } = await books();
  await shop(db, [shopTx('buy', 20), shopTx('big', -25, '2026-12-15')]);
  assert.deepEqual((await refunds(db)).map((x) => [x.purchase_id, x.status, x.reason]), [['', 'needs_review', 'too_large']]);
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).refunds, 1);
  close();
});

test('1B.3: a refund in the next month reduces that month’s expenses, and says so', async () => {
  const { db, close } = await books();
  await shop(db, [shopTx('buy', 20, '2026-11-20'), shopTx('ref', -20, '2026-12-05')]);
  const [l] = await L.refundLinks(db, await master(db));
  assert.equal(l.later_month, '2026-12');
  await L.decideRefund(db, l.id, 'confirm');
  assert.equal((await pnl(db, '2026-11-01', '2026-11-30')).expense_cents, 2000);
  assert.equal((await pnl(db)).expense_cents, -2000);
  close();
});

test('1B.3: a merchant you also earn from is flagged, not suggested; a refund sitting in an income category is flagged', async () => {
  const { db, close } = await books();
  await shop(db, [shopTx('buy', 20), tx('earn', { amount: -300, merchant_name: 'Shop', name: 'Shop payout' })]);
  await L.setCategory(db, 'earn', await catId(db, 'Sales / Revenue'));
  await L.syncAll(db, bank({ i1: { accounts: [acct('chk')], added: [shopTx('ref', -20, '2026-12-15')] } }));
  assert.deepEqual((await refunds(db)).map((x) => [x.refund_id, x.status, x.reason]), [['ref', 'needs_review', 'income_merchant']]);
  // No purchase at all, but the refund is in an income category.
  await L.syncAll(db, bank({ i1: { accounts: [acct('chk')], added: [tx('odd', { amount: -9, merchant_name: 'Other', name: 'OTHER REFUND' })] } }));
  await db.run("UPDATE transactions SET category_id = ?, category_source = 'plaid' WHERE transaction_id = 'odd'", await catId(db, 'Other Income'));
  await L.findRefunds(db);
  assert.deepEqual((await refunds(db)).find((x) => x.refund_id === 'odd')!.reason, 'income_category');
  close();
});

// ---- 1B.4 open items ------------------------------------------------------------------------------

test('1B.4: each open kind appears once with its income and expense amounts; a clean period shows none', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.syncAll(db, bank({
    i1: { accounts: accounts.i1, added: [
      tx('u', { amount: 10, name: 'Unsorted' }),
      tx('d1', { amount: 40, name: 'Dup' }), tx('d2', { amount: 40, name: 'Dup' }),
      tx('x', { amount: 50, name: 'No currency', iso_currency_code: null }),
      tx('f', { amount: 60, name: 'Hotel Paris', iso_currency_code: 'EUR' }),
    ] },
    i2: { accounts: accounts.i2, added: [tx('n', { account_id: 'card', amount: -20, name: 'Card credit' })] },
  }));
  const supplies = await catId(db, 'Supplies');
  for (const id of ['d1', 'd2', 'x', 'f']) await L.setCategory(db, id, supplies);
  const p = await pnl(db);
  assert.deepEqual(p.open, [
    { kind: 'uncategorized', count: 1, income_cents: 0, expense_cents: 1000, not_usd: 0 },
    { kind: 'needs_decision', count: 1, income_cents: 2000, expense_cents: 0, not_usd: 0 },
    { kind: 'possible_duplicate', count: 1, income_cents: 0, expense_cents: 4000, not_usd: 0 },
    // Amounts in an unchecked currency are counted, never added as dollars (audit A4).
    { kind: 'unknown_currency', count: 1, income_cents: 0, expense_cents: 0, not_usd: 1 },
  ]);
  assert.equal(p.expense_cents, 4000, 'only d1 counts; the EUR row is excluded and listed');
  assert.equal(p.excluded.foreign_currency, 1);
  const csv = (await L.reportCsv(db, await master(db), ...DEC, NOW)).csv;
  assert.match(csv, /"Open: Uncategorized \(1\) expenses, USD only","10.00"/);
  assert.match(csv, /"Open: Currency Not Checked \(1\) expenses, USD only","0.00"/);
  assert.match(csv, /"Open: Currency Not Checked in another or unchecked currency, not added","1"/);
  assert.match(csv, /"currency_foreign"/);
  assert.match(csv, /"EUR","confirmed_foreign"/);
  const clean = await pnl(db, '2026-10-01', '2026-10-31');
  assert.deepEqual([clean.open, clean.provisional], [[], false]);
  close();
});

// ---- 1B.5 currency --------------------------------------------------------------------------------

/** A 0.9 (ledger version 3) ledger with i1 linked, upgraded through the real Windows migrations. */
function upgraded() {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-1b-up-'));
  makeLedger(dir, { version: 3 });
  const r = openLedgerSafely({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(r.status, 'ready');
  const s = (r as { db: Database.Database }).db;
  return { db: wrap(s), close: () => (s.close(), rmSync(dir, { recursive: true, force: true })) };
}
// The fixture (test/upgrade-fixtures.ts): t1 -$1,000 Sales, t2 $25 Supplies, t3 a confirmed copy of t2.

test('1B.5: the upgrade keeps reference figures equal to the earlier report, and nothing counts until checked', async () => {
  const { db, close } = upgraded();
  const ref = await db.all('SELECT period, income_cents, expense_cents, net_cents FROM report_reference ORDER BY period');
  assert.deepEqual(ref, [
    { period: '2026', income_cents: 100000, expense_cents: 2500, net_cents: 97500 },
    { period: '2026-12', income_cents: 100000, expense_cents: 2500, net_cents: 97500 },
  ]);
  const p = await pnl(db);
  assert.deepEqual([p.income_cents, p.expense_cents], [0, 0], 'an unknown currency never becomes USD');
  assert.deepEqual([p.reference?.income_cents, p.reference?.expense_cents, p.reference?.months], [100000, 2500, ['2026-12']]);
  assert.equal(p.provisional_reasons.unknown_currency, 2);
  assert.deepEqual(await L.currencyAssessment(db), [{ year: '2026', item_id: 'i1', institution_name: 'Test Bank', linked: 1, rows: 3, income_cents: 100000, expense_cents: 2500 }]);
  await L.markAssessmentSeen(db);
  assert.deepEqual(await L.currencyAssessment(db), []);
  // Use came across with source legacy; the existing account counts as Business.
  assert.deepEqual(await db.all("SELECT DISTINCT use, use_source FROM transactions"), [{ use: 'business', use_source: 'legacy' }]);
  close();
});

test('1B.5: the first sync checks currency from Plaid without moving the sync position; unreturned rows become unknown', async () => {
  const { db, close } = upgraded();
  await db.run("UPDATE bank_items SET sync_cursor = 'old' WHERE item_id = 'i1'");
  const api = bank({ i1: { accounts: [acct('a1')], fresh: [
    { transaction_id: 't1', account_id: 'a1', date: '2026-12-01', amount: -1000, merchant_name: null, name: 'Client payment', pending: false, iso_currency_code: 'USD' },
    { transaction_id: 't2', account_id: 'a1', date: '2026-12-02', amount: 25, merchant_name: null, name: 'Paper', pending: false, iso_currency_code: null, unofficial_currency_code: 'CAD' },
  ] } });
  await L.syncBank(db, api, 'i1');
  assert.equal((await row(db, 't1'))!.currency_state, 'confirmed_usd');
  assert.deepEqual(await row(db, 't2').then((r) => [r!.currency_state, r!.currency_code]), ['confirmed_foreign', 'CAD']);
  assert.equal((await row(db, 't3'))!.currency_state, 'unknown');
  assert.equal((await db.get<{ b: string | null }>("SELECT currency_backfill AS b FROM bank_items WHERE item_id = 'i1'"))!.b, null);
  // The normal sync moved it on to 'c'; the full download (which answers 'fresh') didn't touch it.
  assert.equal((await db.get<{ c: string | null }>("SELECT sync_cursor AS c FROM bank_items WHERE item_id = 'i1'"))!.c, 'c');
  const p = await pnl(db);
  assert.deepEqual([p.income_cents, p.expense_cents], [100000, 0]);
  assert.equal(p.excluded.foreign_currency, 1);
  close();
});

test('1B.5: a failed re-download gives backfill_failed, not unknown, and recovers on the next sync', async () => {
  const { db, close } = upgraded();
  await assert.rejects(L.syncBank(db, bank({ i1: { fail: true } }), 'i1'));
  assert.deepEqual(await db.all('SELECT DISTINCT currency_state FROM transactions'), [{ currency_state: 'backfill_failed' }]);
  await L.syncBank(db, bank({ i1: { accounts: [acct('a1')], fresh: [
    { transaction_id: 't1', account_id: 'a1', date: '2026-12-01', amount: -1000, merchant_name: null, name: 'Client payment', pending: false, iso_currency_code: 'USD' },
  ] } }), 'i1');
  assert.equal((await row(db, 't1'))!.currency_state, 'confirmed_usd');
  assert.equal((await row(db, 't2'))!.currency_state, 'unknown');
  close();
});

test('1B.5: Confirm currency changes exactly the previewed rows and records you and the time; a bank that can’t sync is resolved this way', async () => {
  const { db, close } = upgraded();
  await assert.rejects(L.syncBank(db, bank({ i1: { fail: true } }), 'i1'));
  await db.run("UPDATE transactions SET currency_state = 'confirmed_usd', currency_code = 'USD', currency_source = 'plaid' WHERE transaction_id = 't1'");
  const req = { account_id: 'a1', from: '2026-12-01', to: '2026-12-31' };
  const preview = await L.currencyPreview(db, req);
  assert.equal(preview.will_change, 2);
  assert.deepEqual(preview.groups.map((g) => [g.state, g.count, g.will_change]), [['backfill_failed', 2, 2], ['confirmed_usd', 1, 0]]);
  await assert.rejects(L.confirmCurrency(db, { ...req, code: 'dollars', token: preview.token }), /three-letter/);
  assert.equal(await L.confirmCurrency(db, { ...req, code: 'usd', token: preview.token }), preview.will_change);
  const t2 = (await row(db, 't2'))!;
  assert.deepEqual([t2.currency_state, t2.currency_code, t2.currency_source], ['confirmed_usd', 'USD', 'you']);
  assert.ok(t2.currency_confirmed_at);
  assert.equal((await row(db, 't1'))!.currency_source, 'plaid', 'an already confirmed row is left alone');
  const p = await pnl(db);
  assert.deepEqual([p.income_cents, p.expense_cents, p.provisional_reasons.unknown_currency, p.reference], [100000, 2500, 0, null]);
  // A later download never overrides your confirmation.
  await L.syncBank(db, bank({ i1: { accounts: [acct('a1')], fresh: [
    { transaction_id: 't2', account_id: 'a1', date: '2026-12-02', amount: 25, merchant_name: null, name: 'Paper', pending: false, iso_currency_code: 'EUR' },
  ] } }), 'i1');
  assert.equal((await row(db, 't2'))!.currency_source, 'you');
  close();
});

test('1B.5: the iPhone upgrade gives the same use, currency states and reference figures as Windows', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-1b-ios-'));
  makeLedger(dir, { version: 0 });
  const s = new Database(join(dir, 'foxrain.db'));
  s.pragma(`key='${KEY}'`);
  s.exec(L.SCHEMA);
  const db = wrap(s);
  await L.prepareLedger(db);
  const w = upgraded();
  for (const q of ['SELECT transaction_id, use, use_source, currency_state FROM transactions ORDER BY 1',
    'SELECT period, income_cents, expense_cents, net_cents FROM report_reference ORDER BY period',
    'SELECT account_id, default_use FROM accounts ORDER BY 1', 'SELECT item_id, currency_backfill FROM bank_items ORDER BY 1']) {
    assert.deepEqual(await db.all(q), await w.db.all(q), q);
  }
  w.close();
  s.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---- 1B done-when --------------------------------------------------------------------------------

test('1B done-when: a month with a refund, a card payment, an equal-amount non-transfer, a personal purchase on an Ask card and a foreign row', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.syncAll(db, bank({
    i1: { accounts: accounts.i1, added: [
      tx('client', { amount: -1000, name: 'Client payment' }),
      tx('buy', { amount: 200, merchant_name: 'Shop', name: 'Shop' }),
      tx('autopay', { amount: 300, name: 'CARD AUTOPAY', personal_finance_category: { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' } }),
      tx('joe', { amount: 500, name: 'Contractor Joe', date: '2026-12-12' }),
      tx('deposit', { account_id: 'sav', amount: -500, name: 'Client deposit', date: '2026-12-13' }),
      tx('hotel', { amount: 40, name: 'Hotel Paris', iso_currency_code: 'EUR' }),
    ] },
    i2: { accounts: accounts.i2, added: [
      tx('thanks', { account_id: 'card', amount: -300, name: 'PAYMENT THANK YOU', date: '2026-12-11' }),
      tx('grocer', { account_id: 'card', amount: 80, name: 'Grocer' }),
    ] },
  }));
  const cat = async (id: string, name: string) => L.setCategory(db, id, await catId(db, name));
  await cat('client', 'Sales / Revenue');
  await cat('buy', 'Supplies');
  await cat('joe', 'Contract Labor');
  await cat('deposit', 'Sales / Revenue');
  await cat('hotel', 'Travel');
  await cat('grocer', 'Supplies');
  await L.setUse(db, 'grocer', 'personal'); // a personal purchase on the Ask card
  // The refund arrives after the purchase is categorized.
  await L.syncAll(db, bank({ i1: { accounts: accounts.i1, added: [tx('ref', { amount: -50, merchant_name: 'Shop', name: 'SHOP REFUND', date: '2026-12-20' })] }, i2: { accounts: accounts.i2 } }));
  const [refund] = await L.refundLinks(db, await master(db));
  await L.decideRefund(db, refund.id, 'confirm');
  const transfers = await L.transferLinks(db, await master(db));
  assert.deepEqual(transfers.map((t) => `${t.out.transaction_id}-${t.in?.transaction_id}`), ['autopay-thanks'], 'joe and deposit are not paired');
  await L.decideTransfer(db, transfers[0].id, 'confirm');
  // By hand: income = client 1,000 + deposit 500 = 1,500.
  // Expenses = shop 200 − refund 50 + Joe 500 = 650. Not counted: the card payment
  // (a transfer), the personal grocery run, and the EUR hotel.
  const p = await pnl(db);
  assert.equal(p.income_cents, 150000);
  assert.equal(p.expense_cents, 65000);
  assert.equal(p.net_cents, 85000);
  assert.deepEqual([p.open, p.provisional], [[], false]);
  // The card side of the payment is on an Ask card: it's listed as a transfer, not as undecided.
  assert.deepEqual([p.excluded.transfers, p.excluded.undecided, p.excluded.personal, p.excluded.foreign_currency], [2, 0, 1, 1]);
  // The CSV rebuilds the same gross figures from its rows.
  const csv = (await L.reportCsv(db, await master(db), ...DEC, NOW)).csv.split('\r\n');
  const head = csv.findIndex((l) => l.startsWith('"Date"'));
  const cols = csv[head].split(',').map((c) => c.replace(/"/g, ''));
  const rows = csv.slice(head + 1).filter(Boolean).map((l) => l.split('","').map((c) => c.replace(/"/g, '')));
  const sum = (name: string) => rows.reduce((a, r) => a + Number(r[cols.indexOf(name)]), 0);
  assert.equal(sum('income_contribution'), 150000);
  assert.equal(sum('expense_contribution'), 65000);
  close();
});

// ---- Codex review on PR 22 ---------------------------------------------------------------------

test('PR 22 review: confirming a transfer twice keeps the original categories for a later reject', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.syncAll(db, bank({ i1: { accounts: accounts.i1, added: [
    tx('o1', { amount: 75, name: 'Transfer to Savings 2222' }), tx('i1x', { account_id: 'sav', amount: -75, name: 'Transfer from Checking' }),
  ] } }));
  const other = await catId(db, 'Other Expense');
  await db.run("UPDATE transactions SET category_id = ?, category_source = 'rule' WHERE transaction_id = 'o1'", other);
  const [l] = await L.transferLinks(db, await master(db));
  await L.decideTransfer(db, l.id, 'confirm');
  await L.decideTransfer(db, l.id, 'confirm');
  await L.decideTransfer(db, l.id, 'reject');
  assert.deepEqual(await row(db, 'o1').then((r) => [r!.category_id, r!.category_source]), [other, 'rule']);
  close();
});

test('PR 22 review: confirming a refund twice keeps its earlier category for a later reject; a bank change restores no source', async () => {
  const { db, close } = await books();
  await shop(db, [shopTx('buy', 20), shopTx('ref', -20, '2026-12-15')]);
  const [r] = await refunds(db);
  await L.decideRefund(db, r.id, 'confirm');
  await L.decideRefund(db, r.id, 'confirm');
  await L.decideRefund(db, r.id, 'reject');
  assert.deepEqual(await row(db, 'ref').then((x) => [x!.category_id, x!.category_source]), [null, null]);
  // Confirm again, then the bank changes the refund: it goes back blank, not with a source of "none".
  await db.run("UPDATE refund_links SET status = 'suggested' WHERE id = ?", r.id);
  await L.decideRefund(db, r.id, 'confirm');
  await L.syncAll(db, bank({ i1: { accounts: [acct('chk')], modified: [shopTx('ref', -19, '2026-12-15')] } }));
  assert.deepEqual(await row(db, 'ref').then((x) => [x!.category_id, x!.category_source]), [null, null]);
  assert.equal((await refunds(db))[0].status, 'needs_review');
  close();
});

// Profiles release: Remove bank is refused in the backend (profiles P1), so a confirmed pair stays as it is.
// The PR 22 rule (the other side goes back to Review) returns with Disconnect in 2A.
test('PR 22 review, profiles release: Remove bank is refused and a confirmed transfer stays confirmed', async () => {
  const { db, close } = await books();
  const accounts = await threeAccounts(db);
  await L.setAccountDefaultUse(db, 'card', 'business');
  await L.syncAll(db, bank({
    i1: { accounts: accounts.i1, added: [tx('cp', { amount: 300, name: 'CARD AUTOPAY', personal_finance_category: { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' } })] },
    i2: { accounts: accounts.i2, added: [tx('cr', { account_id: 'card', amount: -300, name: 'PAYMENT THANK YOU', date: '2026-12-11' })] },
  }));
  const [l] = await L.transferLinks(db, await master(db));
  await L.decideTransfer(db, l.id, 'confirm');
  const before = await db.get<{ c: number | null; s: string | null }>(
    "SELECT out_prev_category_id AS c, out_prev_category_source AS s FROM transfer_links WHERE id = ?", l.id);
  void before;
  await assert.rejects(L.removeBank(db, bank({}), 'i2'), new RegExp(L.REMOVE_BANK_UNAVAILABLE.slice(0, 20)));
  assert.equal((await row(db, 'cr')) != null, true, 'the card payment is still in the books');
  assert.equal((await row(db, 'cp'))!.category_source, 'transfer');
  assert.equal((await links(db))[0].status, 'confirmed');
  assert.equal((await pnl(db)).provisional_reasons.changed_links, 0);
  close();
});
