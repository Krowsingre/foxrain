// Phase 1A · Fix wrong totals (docs/plans/2026-12-25-next-phase-plan.md). Run from desktop/: npm test
// Report tests compute expected totals from the fixture by hand, never from the CSV,
// and check gross income and gross expenses separately from net.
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
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-1a-'));
  const s = new Database(join(dir, 'test.db'));
  s.pragma("key='test'");
  s.exec(L.SCHEMA);
  // Written before 1B: new links count as business here, as they did then (1B tests use their own books).
  s.exec("CREATE TEMP TRIGGER test_business_default AFTER INSERT ON accounts BEGIN UPDATE accounts SET default_use = 'business' WHERE account_id = NEW.account_id; END");
  const db = wrap(s);
  await L.prepareLedger(db);
  return { db, s, close: () => (s.close(), rmSync(dir, { recursive: true, force: true })) };
}

type Acct = L.PlaidAccount;
const acct = (id: string, o: Partial<Acct> = {}): Acct => ({ account_id: id, name: 'Card', mask: '0916', type: 'credit', subtype: null, balances: { current: 0 }, ...o });
const tx = (id: string, o: Partial<L.PlaidTransaction> = {}): L.PlaidTransaction => ({
  transaction_id: id, account_id: 'a1', date: '2026-12-01', amount: 5, merchant_name: 'Cafe', name: 'Cafe', pending: false, iso_currency_code: 'USD', ...o,
});
type Page = { accounts?: Acct[]; added?: L.PlaidTransaction[]; modified?: L.PlaidTransaction[]; removed?: string[]; fail?: boolean };
function api(pages: Record<string, Page>) {
  return {
    sync: async (item: string) => {
      const p = pages[item] ?? {};
      if (p.fail) throw new Error('offline');
      return { item_id: item, next_cursor: 'c', has_more: false, accounts: p.accounts ?? [acct('a1')], added: p.added ?? [], modified: p.modified ?? [], removed: (p.removed ?? []).map((transaction_id) => ({ transaction_id })) };
    },
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api;
}
const catId = async (db: L.LedgerDb, name: string) => (await L.categories(db)).find((c) => c.name === name)!.id;
const DEC = ['2026-12-01', '2026-12-31'] as const;
const NOW = new Date(); // banks synced in these tests are fresh
const pnl = async (db: L.LedgerDb) => L.profitAndLoss(db, await master(db), ...DEC, NOW);
const active = (db: L.LedgerDb, id: string) =>
  db.get<{ verdict: string; state: string; source: string; other_transaction_id: string | null }>(
    'SELECT verdict, state, source, other_transaction_id FROM duplicate_decisions WHERE transaction_id = ? AND superseded_at IS NULL', id);

// ---- 1A.1 account identity -------------------------------------------------------------

test('1A.1 done-when: two institutions, same card name and last 4, $5 each: $10 gross expenses', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.saveLinkedItem(db, 'i2', 'Green Bank', 'ins_green');
  await L.syncAll(db, api({ i1: { added: [tx('b1')] }, i2: { accounts: [acct('g1')], added: [tx('g1t', { account_id: 'g1' })] } }));
  const travel = await catId(db, 'Travel');
  await L.setCategory(db, 'b1', travel);
  await L.setCategory(db, 'g1t', travel);
  const p = await pnl(db);
  assert.equal(p.expense_cents, 1000);
  assert.equal(p.income_cents, 0);
  assert.equal(p.at_risk.expense_cents, 0);
  assert.deepEqual(await L.accountSuggestions(db), [], 'different banks are never suggested');
  close();
});

test('1A.1: the same bank linked twice is a suggestion only; nothing is flagged until you say Same account', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.saveLinkedItem(db, 'i2', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, api({ i1: { added: [tx('x1'), tx('x3', { amount: 9 })] }, i2: { accounts: [acct('a2')], added: [tx('x2', { account_id: 'a2' })] } }));
  const sug = await L.accountSuggestions(db);
  assert.equal(sug.length, 1);
  assert.deepEqual([sug[0].a.account_id, sug[0].b.account_id, sug[0].matching_rows], ['a1', 'a2', 1]);
  assert.deepEqual([sug[0].a.transactions, sug[0].b.transactions], [2, 1]);
  assert.equal(await L.duplicateCount(db, await master(db)), 0);
  await L.decideAccounts(db, 'a2', 'a1', 'same');
  assert.equal(await L.duplicateCount(db, await master(db)), 1);
  assert.deepEqual(await L.accountSuggestions(db), []);
  // Reversing it restores the separate identity.
  await L.decideAccounts(db, 'a1', 'a2', 'different');
  assert.equal(await L.duplicateCount(db, await master(db)), 0);
  assert.deepEqual(await L.accountSuggestions(db), [], 'your answer is remembered');
  close();
});

test('1A.1: "Different accounts" is remembered through later syncs', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank');
  await L.saveLinkedItem(db, 'i2', 'Blue Bank');
  const a = api({ i1: { added: [tx('x1')] }, i2: { accounts: [acct('a2')], added: [tx('x2', { account_id: 'a2' })] } });
  await L.syncAll(db, a);
  await L.decideAccounts(db, 'a1', 'a2', 'different');
  await L.syncAll(db, a);
  await L.syncAll(db, a);
  assert.deepEqual(await L.accountSuggestions(db), []);
  assert.equal(await L.duplicateCount(db, await master(db)), 0);
  close();
});

test('1A.1: the same persistent_account_id is the same account automatically', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.saveLinkedItem(db, 'i2', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, api({
    i1: { accounts: [acct('a1', { persistent_account_id: 'p-1' })], added: [tx('x1')] },
    i2: { accounts: [acct('a2', { persistent_account_id: 'p-1' })], added: [tx('x2', { account_id: 'a2' })] },
  }));
  assert.equal(await L.duplicateCount(db, await master(db)), 1);
  assert.deepEqual(await L.accountSuggestions(db), []);
  close();
});

test('1A.1: two accounts on one link with the same last 4 are never merged or suggested', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, api({ i1: { accounts: [acct('a1'), acct('a2')], added: [tx('x1'), tx('x2', { account_id: 'a2' })] } }));
  assert.deepEqual(await L.accountSuggestions(db), []);
  assert.equal(await L.duplicateCount(db, await master(db)), 0);
  close();
});

test('1A.1: a merge runs the registered hooks inside the same transaction', async () => {
  const { db, s, close } = await books();
  const seen: string[] = [];
  L.onAccountMerge(async (_db, c) => {
    seen.push(`${c.from_ledger_account_id}->${c.to_ledger_account_id}${c.reversed ? ' reversed' : ''}:${s.inTransaction}`);
  });
  await L.saveLinkedItem(db, 'i1', 'Blue Bank');
  await L.saveLinkedItem(db, 'i2', 'Blue Bank');
  await L.syncAll(db, api({ i1: { added: [tx('x1')] }, i2: { accounts: [acct('a2')], added: [tx('x2', { account_id: 'a2' })] } }));
  await L.decideAccounts(db, 'a1', 'a2', 'same');
  await L.decideAccounts(db, 'a1', 'a2', 'different');
  assert.deepEqual(seen, ['2->1:true', '1->2 reversed:true']);
  close();
});

test('1A.1 (Codex): three links to one card; Same account for (a, c) then (b, c) keeps all three together', async () => {
  const { db, close } = await books();
  for (const id of ['i1', 'i2', 'i3']) await L.saveLinkedItem(db, id, 'Blue Bank', 'ins_blue');
  await L.syncAll(db, api({
    i1: { added: [tx('x1')] },
    i2: { accounts: [acct('a2')], added: [tx('x2', { account_id: 'a2' })] },
    i3: { accounts: [acct('a3')], added: [tx('x3', { account_id: 'a3' })] },
  }));
  await L.decideAccounts(db, 'a1', 'a3', 'same');
  await L.decideAccounts(db, 'a2', 'a3', 'same');
  const ids = await db.all<{ id: number }>('SELECT DISTINCT ledger_account_id AS id FROM accounts');
  assert.equal(ids.length, 1);
  assert.equal(await L.duplicateCount(db, await master(db)), 2, 'three identical rows: one kept, two possible duplicates');
  assert.deepEqual(await L.accountSuggestions(db), []);
  // Reversing the second answer moves back exactly what it moved.
  await L.decideAccounts(db, 'a2', 'a3', 'different');
  const by = Object.fromEntries((await db.all<{ account_id: string; id: number }>('SELECT account_id, ledger_account_id AS id FROM accounts')).map((r) => [r.account_id, r.id]));
  assert.notEqual(by.a2, by.a1);
  assert.equal(by.a1, by.a3, 'the first answer still holds');
  assert.equal(await L.duplicateCount(db, await master(db)), 1);
  close();
});

test('1A.1 (Codex): a persistent id that arrives on a later sync joins accounts that already have identities', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.saveLinkedItem(db, 'i2', 'Green Bank', 'ins_green');
  await L.syncAll(db, api({ i1: { added: [tx('x1')] }, i2: { accounts: [acct('a2')], added: [tx('x2', { account_id: 'a2' })] } }));
  assert.equal(await L.duplicateCount(db, await master(db)), 0);
  await L.syncAll(db, api({
    i1: { accounts: [acct('a1', { persistent_account_id: 'p-9' })] },
    i2: { accounts: [acct('a2', { persistent_account_id: 'p-9' })] },
  }));
  assert.equal((await db.all('SELECT DISTINCT ledger_account_id FROM accounts')).length, 1);
  assert.equal(await L.duplicateCount(db, await master(db)), 1);
  close();
});

// ---- 1A.2 and 1A.2a one policy, every path ------------------------------------------------

/**
 * One fixture with every exclusion reason. By hand:
 *   income:  inc 1,000.00 (Sales)                              = 100000
 *   expense: exp 20.00 + refund -5.00 (both Supplies) + risk? = 1500 headline
 *   at risk: dupe 20.00 expense (possible duplicate of exp)    = 2000
 *   excluded: per (personal), pen (pending), xfer (transfer), unc (uncategorized),
 *             cop (confirmed copy of inc2), dupe (possible).
 */
async function policyFixture() {
  const b = await books();
  const { db } = b;
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncItem(db, api({ i1: { added: [
    tx('inc', { amount: -1000, name: 'Client A', merchant_name: 'Client A', date: '2026-12-02' }),
    tx('inc2', { amount: -300, name: 'Client B', merchant_name: 'Client B', date: '2026-12-03' }),
    tx('cop', { amount: -300, name: 'Client B', merchant_name: 'Client B', date: '2026-12-03' }),
    tx('exp', { amount: 20, name: 'Paper', merchant_name: 'Paper', date: '2026-12-04' }),
    tx('dupe', { amount: 20, name: 'Paper', merchant_name: 'Paper', date: '2026-12-04' }),
    tx('ref', { amount: -5, name: 'Paper refund', merchant_name: 'Paper', date: '2026-12-05' }),
    tx('per', { amount: 7, name: 'Gift', merchant_name: 'Gift' }),
    tx('pen', { amount: 3, name: 'Pend', merchant_name: 'Pend', pending: true }),
    tx('xfer', { amount: 50, name: 'To savings', merchant_name: 'Bank' }),
    tx('unc', { amount: 11, name: 'Mystery', merchant_name: 'Mystery' }),
  ] } }), 'i1');
  const sales = await catId(db, 'Sales / Revenue');
  const supplies = await catId(db, 'Supplies');
  for (const id of ['inc', 'inc2', 'cop']) await L.setCategory(db, id, sales);
  for (const id of ['exp', 'dupe', 'ref']) await L.setCategory(db, id, supplies);
  await L.setCategory(db, 'per', await catId(db, 'Meals'));
  await L.setBusiness(db, 'per', false);
  await L.setCategory(db, 'pen', supplies);
  await L.setCategory(db, 'xfer', await catId(db, 'Transfer between Accounts'));
  await L.decideDuplicate(db, 'cop', 'confirm');
  return b;
}
const HAND = { income: 100000 + 30000, expense: 2000 - 500, riskExpense: 2000, riskIncome: 0 };

test('1A.2: every report path agrees with the hand-computed totals', async () => {
  const { db, close } = await policyFixture();
  const p = await pnl(db);
  assert.equal(p.income_cents, HAND.income, 'gross income');
  assert.equal(p.expense_cents, HAND.expense, 'gross expenses (refund is negative)');
  assert.equal(p.net_cents, HAND.income - HAND.expense);
  assert.deepEqual(p.at_risk, { income_cents: 0, expense_cents: HAND.riskExpense, count: 1 });
  assert.deepEqual(p.including_at_risk, { income_cents: HAND.income, expense_cents: HAND.expense + HAND.riskExpense, net_cents: HAND.income - HAND.expense - HAND.riskExpense });
  assert.equal(p.provisional, true);
  assert.deepEqual(p.provisional_reasons, { possible_duplicates: 1, orphaned_duplicates: 0, changed_decisions: 0, uncategorized: 1, stale_banks: 0, needs_decision: 0, possible_transfers: 0, unknown_currency: 0, changed_links: 0, undetermined: 1, membership_conflicts: 0, incoming: 0 });
  // Daily totals
  const days = await L.dailyTotals(db, await master(db), ...DEC);
  assert.equal(days.reduce((a, d) => a + d.income_cents, 0), HAND.income);
  assert.equal(days.reduce((a, d) => a + d.expense_cents, 0), HAND.expense);
  // Counts and drill-downs: each report line opens exactly its rows.
  assert.equal(await L.transactionCount(db, await master(db), { from: DEC[0], to: DEC[1], reportOnly: true }), 4);
  for (const line of [...p.income, ...p.expenses]) {
    const rows = await L.transactions(db, await master(db), { from: DEC[0], to: DEC[1], reportOnly: true, category: line.category_id! });
    assert.equal(rows.length, line.count, line.name);
    const kind = p.income.includes(line) ? -1 : 1;
    assert.equal(rows.reduce((a, r) => a + kind * r.amount_cents, 0), line.total_cents, line.name);
  }
  // Review counts: the uncategorized row, the possible duplicate, the unpaired transfer (F1) and the personal row in a business category (F4).
  assert.deepEqual(await L.reviewCounts(db, await master(db), ...DEC), { uncategorized: 1, duplicates: 1, decision: 0, transfers: 0, refunds: 0, currency: 0, type: 1, scope: 1, incoming: 0, total: 4 });
  close();
});

test('1A.2a: the report CSV alone rebuilds the headline, the at-risk lines and Provisional', async () => {
  const { db, close } = await policyFixture();
  const { csv } = await L.reportCsv(db, await master(db), ...DEC, NOW);
  const lines = csv.trim().split('\r\n');
  const blank = lines.indexOf('');
  const header = Object.fromEntries(lines.slice(0, blank).map((l) => l.slice(1, -1).split('","')));
  const cols = lines[blank + 1].slice(1, -1).split('","');
  const rows = lines.slice(blank + 2).map((l) => Object.fromEntries(l.slice(1, -1).split('","').map((v, i) => [cols[i], v])));
  assert.deepEqual(cols.slice(9), [...L.REPORT_CSV_COLUMNS]);
  const sum = (k: string) => rows.reduce((a, r) => a + Number(r[k]), 0);
  assert.equal(sum('income_contribution'), HAND.income);
  assert.equal(sum('expense_contribution'), HAND.expense);
  assert.equal(sum('at_risk_income'), 0);
  assert.equal(sum('at_risk_expense'), HAND.riskExpense);
  const provisional = rows.some((r) => ['possible', 'orphaned'].includes(r.duplicate_status)) || rows.some((r) => r.review_required === 'yes');
  assert.equal(provisional, true);
  // And the header block says the same.
  assert.equal(Math.round(Number(header['Headline Income']) * 100), HAND.income);
  assert.equal(Math.round(Number(header['Headline Expenses']) * 100), HAND.expense);
  assert.equal(Math.round(Number(header['Headline Net']) * 100), HAND.income - HAND.expense);
  assert.equal(Math.round(Number(header['Possible Duplicate Expenses']) * 100), HAND.riskExpense);
  assert.equal(header.Provisional, 'yes');
  const reason = Object.fromEntries(rows.map((r) => [r.Description, r.exclusion_reason]));
  assert.deepEqual(reason, {
    'Client A': '', 'Client B': reason['Client B'], Paper: reason.Paper, 'Paper refund': '', Gift: 'personal', Pend: 'pending',
    'To savings': 'transfer', Mystery: 'uncategorized',
  });
  assert.deepEqual(rows.filter((r) => r.Description === 'Client B').map((r) => r.exclusion_reason).sort(), ['', 'confirmed_duplicate']);
  assert.deepEqual(rows.filter((r) => r.Description === 'Paper').map((r) => r.exclusion_reason).sort(), ['', 'possible_duplicate']);
  assert.equal(rows.find((r) => r.Description === 'Paper refund')!.expense_contribution, '-500');
  close();
});

test('1A.2: a report with nothing unresolved is not provisional', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank');
  await L.syncItem(db, api({ i1: { added: [tx('a', { amount: -100 })] } }), 'i1');
  await L.setCategory(db, 'a', await catId(db, 'Sales / Revenue'));
  const p = await pnl(db);
  assert.equal(p.provisional, false);
  assert.equal(p.income_cents, 10000);
  close();
});

// ---- 1A.3 decisions are kept ---------------------------------------------------------------

test('1A.3 (first audit): a confirmed copy whose description the bank changes keeps the decision and asks again', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, api({ i1: { added: [tx('a'), tx('b')] } }), 'i1');
  await L.decideDuplicate(db, 'b', 'confirm');
  await L.syncItem(db, api({ i1: { modified: [tx('b', { name: 'Cafe #2' })] } }), 'i1');
  assert.deepEqual(await active(db, 'b'), { verdict: 'copy', state: 'needs_review', source: 'you', other_transaction_id: 'a' });
  const p = await pnl(db);
  assert.equal(p.provisional_reasons.changed_decisions, 1);
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).duplicates, 1, 'Check again? shows in Review');
  close();
});

test('1A.3 (Codex): re-confirming a changed duplicate clears Check again and Provisional', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, api({ i1: { added: [tx('a'), tx('b')] } }), 'i1');
  await L.setCategory(db, 'a', await catId(db, 'Meals'));
  await L.decideDuplicate(db, 'b', 'confirm');
  await L.syncItem(db, api({ i1: { modified: [tx('b', { name: 'Cafe #2' })] } }), 'i1');
  assert.equal((await active(db, 'b'))!.state, 'needs_review');
  await L.decideDuplicate(db, 'b', 'confirm');
  assert.equal((await active(db, 'b'))!.state, 'active');
  await L.syncItem(db, api({ i1: {} }), 'i1');
  assert.equal((await active(db, 'b'))!.state, 'active', 'stays settled through another sync');
  assert.equal((await pnl(db)).provisional_reasons.changed_decisions, 0);
  // A change to the kept side also asks again.
  await L.syncItem(db, api({ i1: { modified: [tx('a', { amount: 6 })] } }), 'i1');
  assert.equal((await active(db, 'b'))!.state, 'needs_review');
  close();
});

test('1A.3 (re-audit F03): a pre-0.9 Keep both becomes a legacy decision with no invented counterpart (Windows upgrade)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-1a-up-'));
  makeLedger(dir, { version: 2 });
  const raw = new Database(join(dir, 'foxrain.db'));
  raw.pragma(`key='${KEY}'`);
  // What 0.7.2's Keep both left behind: not_duplicate = 1 and duplicate_of cleared.
  raw.exec("INSERT INTO transactions (transaction_id, account_id, date, amount_cents, description, not_duplicate, category_id) VALUES ('t4', 'a1', '2026-12-02', 2500, 'Paper', 1, 2)");
  raw.close();
  const r = openLedgerSafely({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(r.status, 'ready');
  const db = wrap((r as { db: Database.Database }).db);
  assert.deepEqual(await active(db, 't4'), { verdict: 'both_real', state: 'active', source: 'legacy', other_transaction_id: null });
  assert.deepEqual(await active(db, 't3'), { verdict: 'copy', state: 'active', source: 'legacy', other_transaction_id: 't2' });
  // As after the 1B currency check (these rows came from Plaid in USD).
  await db.run("UPDATE transactions SET currency_state = 'confirmed_usd', currency_code = 'USD'");
  const before = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  assert.equal(before.expense_cents, 2500 + 2500, 't2 and the kept t4 count; the confirmed copy t3 does not');
  // t4 is never matched again, even though it equals t2 exactly.
  await L.markDuplicates(db);
  assert.equal((await L.transactionById(db, 't4'))!.duplicate_status, 'legacy_both_real');
  assert.equal((await L.profitAndLoss(db, await master(db), ...DEC, NOW)).expense_cents, before.expense_cents);
  // Confirming it attaches it to the pair you pick.
  const candidates = await L.duplicateCandidates(db, 't4');
  assert.deepEqual(candidates.map((c) => c.transaction_id), ['t2']);
  await L.confirmLegacyDecision(db, 't4', 't2');
  assert.deepEqual(await active(db, 't4'), { verdict: 'both_real', state: 'active', source: 'you', other_transaction_id: 't2' });
  assert.equal((await L.legacyDecisions(db, await master(db))).length, 1, 't3 still waits, optional');
  (r as { db: Database.Database }).db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('1A.3: the iPhone upgrade carries the same legacy decisions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-1a-ios-'));
  makeLedger(dir, { version: 0 });
  const raw = new Database(join(dir, 'foxrain.db'));
  raw.pragma(`key='${KEY}'`);
  raw.exec("INSERT INTO transactions (transaction_id, account_id, date, amount_cents, description, not_duplicate) VALUES ('t4', 'a1', '2026-12-02', 2500, 'Paper', 1)");
  raw.exec(L.SCHEMA);
  const db = wrap(raw);
  await L.prepareLedger(db);
  await L.prepareLedger(db);
  assert.deepEqual(await active(db, 't4'), { verdict: 'both_real', state: 'active', source: 'legacy', other_transaction_id: null });
  assert.deepEqual(await active(db, 't3'), { verdict: 'copy', state: 'active', source: 'legacy', other_transaction_id: 't2' }, 'same result as the Windows upgrade');
  assert.equal((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM duplicate_decisions'))!.n, 2, 'runs once');
  raw.close();
  rmSync(dir, { recursive: true, force: true });
});

test('1A.3: Back to Review sets your decision aside; Keep both charges counts both (same actions on both apps)', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, api({ i1: { added: [tx('a'), tx('b')] } }), 'i1');
  await L.setCategory(db, 'a', await catId(db, 'Meals'));
  await L.setCategory(db, 'b', await catId(db, 'Meals'));
  await L.decideDuplicate(db, 'b', 'confirm');
  assert.equal((await pnl(db)).expense_cents, 500);
  await L.decideDuplicate(db, 'b', 'reopen');
  assert.equal(await active(db, 'b'), null);
  assert.equal((await L.transactionById(db, 'b'))!.duplicate_status, 'possible');
  await L.decideDuplicate(db, 'b', 'confirm');
  await L.decideDuplicate(db, 'b', 'keep');
  assert.equal((await pnl(db)).expense_cents, 1000);
  const history = await db.all<{ verdict: string }>("SELECT verdict FROM duplicate_decisions WHERE transaction_id = 'b' ORDER BY id");
  assert.deepEqual(history.map((h) => h.verdict), ['copy', 'both_real'], 'Back to Review deleted its decision; Keep both superseded the next one');
  close();
});

// ---- 1A.3a orphaned duplicates ------------------------------------------------------------

test('1A.3a (re-audit F04): the bank removes the kept $50; the confirmed copy shows $50 at risk until you answer', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, api({ i1: { added: [tx('A', { amount: 50 }), tx('B', { amount: 50 })] } }), 'i1');
  const meals = await catId(db, 'Meals');
  await L.setCategory(db, 'A', meals);
  await L.setCategory(db, 'B', meals);
  await L.decideDuplicate(db, 'B', 'confirm');
  assert.equal((await pnl(db)).expense_cents, 5000);
  await L.syncItem(db, api({ i1: { removed: ['A'] } }), 'i1');
  let p = await pnl(db);
  assert.equal(p.expense_cents, 0);
  assert.equal(p.at_risk.expense_cents, 5000);
  assert.equal(p.provisional, true);
  assert.equal(p.provisional_reasons.orphaned_duplicates, 1);
  assert.equal((await L.transactionById(db, 'B'))!.duplicate_status, 'orphaned');
  await L.decideDuplicate(db, 'B', 'keep'); // Count this one
  p = await pnl(db);
  assert.equal(p.expense_cents, 5000);
  assert.equal(p.provisional, false);
  close();
});

test('1A.3a: Keep excluded is a new decision and takes the amount off the at-risk lines', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, api({ i1: { added: [tx('A', { amount: 50 }), tx('B', { amount: 50 })] } }), 'i1');
  await L.setCategory(db, 'B', await catId(db, 'Meals'));
  await L.decideDuplicate(db, 'B', 'confirm');
  await L.syncItem(db, api({ i1: { removed: ['A'] } }), 'i1');
  await L.decideDuplicate(db, 'B', 'exclude');
  const p = await pnl(db);
  assert.deepEqual([p.expense_cents, p.at_risk.expense_cents, p.provisional], [0, 0, false]);
  close();
});

test('1A.3a: a pending kept row that posts under a new id is not treated as removed', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, api({ i1: { added: [tx('A', { pending: true }), tx('B', { pending: true })] } }), 'i1');
  await L.decideDuplicate(db, 'B', 'confirm');
  await L.syncItem(db, api({ i1: { added: [tx('A2', { pending_transaction_id: 'A' })], removed: ['A'] } }), 'i1');
  const d = await active(db, 'B');
  assert.equal(d!.state === 'orphaned', false);
  assert.equal(d!.other_transaction_id, 'A2');
  close();
});

// ---- 1A.4 a manual blank stays blank ----------------------------------------------------------

test('1A.4 (assessment): assign, add a rule, clear it yourself, sync twice: it stays blank', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  const a = api({ i1: { added: [tx('u', { name: 'Uber', merchant_name: 'Uber' })] } });
  await L.syncItem(db, a, 'i1');
  const travel = await catId(db, 'Travel');
  await L.setCategory(db, 'u', travel);
  await L.addRule(db, 'uber', travel);
  await L.setCategory(db, 'u', null);
  await L.syncItem(db, a, 'i1');
  await L.syncItem(db, a, 'i1');
  await L.autoSort(db, await master(db), null);
  const r = await L.transactionById(db, 'u');
  assert.deepEqual([r!.category_id, r!.category_source], [null, 'you']);
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).uncategorized, 0, 'a blank you chose is not waiting in Review');
  // Let rules and auto sort choose.
  await L.releaseCategory(db, 'u');
  const back = await L.transactionById(db, 'u');
  assert.deepEqual([back!.category_id, back!.category_source], [travel, 'rule']);
  close();
});

test('1A.4 (audit): a blank you chose on a pending row stays yours when it posts', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, api({ i1: { added: [tx('p', { pending: true, name: 'Uber', merchant_name: 'Uber' })] } }), 'i1');
  await L.addRule(db, 'uber', await catId(db, 'Travel'));
  await L.setCategory(db, 'p', null);
  await L.syncItem(db, api({ i1: { added: [tx('posted', { name: 'Uber', merchant_name: 'Uber', pending_transaction_id: 'p' })], removed: ['p'] } }), 'i1');
  const r = await L.transactionById(db, 'posted');
  assert.deepEqual([r!.category_id, r!.category_source], [null, 'you']);
  close();
});

// ---- 1A.5 preview and apply run the same code ----------------------------------------------

test('1A.5: preview lists exactly what apply writes, with competing rules, duplicates and manual blanks', async () => {
  const { db, s, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, api({ i1: { added: [
    tx('u1', { name: 'Uber Eats', merchant_name: 'Uber' }),
    tx('u2', { name: 'Uber trip', merchant_name: 'Uber', amount: 6 }),
    tx('u3', { name: 'Uber trip', merchant_name: 'Uber', amount: 6 }), // possible duplicate of u2
    tx('u4', { name: 'Uber trip', merchant_name: 'Uber', amount: 7 }),
    tx('u5', { name: 'Uber trip', merchant_name: 'Uber', amount: 8 }),
    tx('x', { name: 'Paper', merchant_name: 'Paper' }),
  ] } }), 'i1');
  await L.setCategory(db, 'u4', null); // manual blank
  await L.syncItem(db, api({ i1: { added: [tx('u6', { name: 'Uber trip', merchant_name: 'Uber', amount: 8 })] } }), 'i1');
  await L.decideDuplicate(db, 'u6', 'confirm'); // confirmed copy of u5
  const meals = await catId(db, 'Meals');
  const travel = await catId(db, 'Travel');
  // An existing high-priority rule wins "eats" rows.
  s.prepare("INSERT INTO rules (match_field, match_text, category_id, priority) VALUES ('merchant', 'eats', ?, 5)").run(meals);
  const preview = await L.rulePreview(db, await master(db), 'uber', travel);
  assert.equal(preview.wins, 3, 'u2, u3 and u5; not u4 (yours), u6 (confirmed copy) or u1 (eats wins)');
  assert.equal(preview.lostToOtherRules, 1);
  await L.addRule(db, 'uber', travel);
  const written = await db.all<{ transaction_id: string; category_id: number }>(
    "SELECT transaction_id, category_id FROM transactions WHERE category_source = 'rule' ORDER BY transaction_id");
  assert.deepEqual(written, preview.plan.map((e) => ({ transaction_id: e.transaction_id, category_id: e.category_id ?? travel })).map((e) => ({ ...e, category_id: e.category_id === -1 ? travel : e.category_id })));
  close();
});

test('1A.5: a new rule that loses every row previews 0 and applies 0', async () => {
  const { db, s, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, api({ i1: { added: [tx('u1', { name: 'Uber', merchant_name: 'Uber' })] } }), 'i1');
  s.prepare("INSERT INTO rules (match_field, match_text, category_id, priority) VALUES ('merchant', 'uber', ?, 5)").run(await catId(db, 'Meals'));
  // That rule already filled u1 when it was added? No: inserted directly, so u1 is still blank.
  const p = await L.rulePreview(db, await master(db), 'ube', await catId(db, 'Travel'));
  assert.deepEqual([p.wins, p.lostToOtherRules], [0, 1]);
  const before = await db.all('SELECT transaction_id, category_id FROM transactions');
  await L.addRule(db, 'ube', await catId(db, 'Travel'));
  const after = await db.all<{ category_id: number }>('SELECT category_id FROM transactions');
  assert.notDeepEqual(before, after, 'the existing higher-priority rule fills it');
  assert.equal(after[0].category_id, await catId(db, 'Meals'));
  close();
});

// ---- 1A.6 per-bank freshness -------------------------------------------------------------

test('1A.6: one bank syncing never makes a stale bank look current', async () => {
  const { db, close } = await books();
  for (const id of ['i1', 'i2', 'i3']) await L.saveLinkedItem(db, id, id);
  const none = await L.freshness(db, await master(db));
  assert.deepEqual([none.updated, none.needsAttention.length], [0, 3], 'never synced');
  // Partial failure.
  await L.syncAll(db, api({ i1: {}, i2: { accounts: [acct('b')] }, i3: { fail: true } }));
  let f = await L.freshness(db, await master(db));
  assert.equal(L.freshnessText(f), '2 of 3 Banks Updated · 1 Needs Attention');
  // Three days later, only i1 syncs.
  const later = new Date(Date.now() + 3.5 * 86_400_000);
  await db.run("UPDATE bank_items SET last_success_at = datetime('now', '-4 days') WHERE item_id = 'i2'");
  await L.syncBank(db, api({ i1: {} }), 'i1');
  f = await L.freshness(db, await master(db));
  assert.deepEqual(f.needsAttention.map((b) => b.item_id), ['i2', 'i3']);
  // Total failure, then recovery.
  await L.syncAll(db, api({ i1: { fail: true }, i2: { fail: true }, i3: { fail: true } }));
  assert.equal(L.freshnessText(await L.freshness(db, await master(db), later)), '0 of 3 Banks Updated · 3 Need Attention');
  await L.syncAll(db, api({ i1: {}, i2: { accounts: [acct('b')] }, i3: { accounts: [acct('c')] } }));
  assert.equal(L.freshnessText(await L.freshness(db, await master(db))), '3 of 3 Banks Updated');
  const b = (await L.banks(db)).find((x) => x.item_id === 'i3')!;
  assert.ok(b.last_attempt_at && b.last_success_at);
  close();
});

test('1A.6: the upgrade starts freshness from the last sync', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-1a-fresh-'));
  makeLedger(dir, { version: 2 });
  const raw = new Database(join(dir, 'foxrain.db'));
  raw.pragma(`key='${KEY}'`);
  raw.exec("UPDATE bank_items SET last_sync_at = '2026-12-20 10:00:00'");
  raw.close();
  const r = openLedgerSafely({ dir, key: KEY, migrations: MIGRATIONS });
  const db = (r as { db: Database.Database }).db;
  assert.equal((db.prepare('SELECT last_success_at FROM bank_items').get() as { last_success_at: string }).last_success_at, '2026-12-20 10:00:00');
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---- Payday amendments to 1A ---------------------------------------------------------------

test('Payday 1A: a possible duplicate deposit stays visible in the ledger as uncertain; a possible duplicate charge is hidden', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, api({ i1: { added: [
    tx('pay1', { amount: -1800, name: 'Payroll', merchant_name: 'Payroll' }),
    tx('pay2', { amount: -1800, name: 'Payroll', merchant_name: 'Payroll' }),
    tx('c1'), tx('c2'),
  ] } }), 'i1');
  const rows = await L.transactions(db, await master(db), { from: DEC[0], to: DEC[1] });
  assert.deepEqual(rows.map((r) => [r.transaction_id, r.duplicate_status]).sort(), [['c1', 'none'], ['pay1', 'none'], ['pay2', 'possible']]);
  close();
});
