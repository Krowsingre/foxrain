// Profiles P1 to P5 (docs/plans/2026-12-29-profiles-plan.md). Expected figures are worked out
// by hand from each fixture, never read back from the code under test. Run from desktop/: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { profileGate } from '../../shared/profile-gate';
import { flowSigned, incompleteRuns, historyTileText } from '../../shared/format';
import { openLedgerSafely } from '../src/main/safe-upgrade';
import { MIGRATIONS } from '../src/main/migrations';
import { KEY, makeLedger } from './upgrade-fixtures';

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
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-profiles-'));
  const s = new Database(join(dir, 'test.db'));
  s.pragma("key='test'");
  s.exec(L.SCHEMA);
  const db = wrap(s);
  await L.prepareLedger(db);
  return { db, s, close: () => (s.close(), rmSync(dir, { recursive: true, force: true })) };
}

const acct = (id: string, o: Partial<L.PlaidAccount> = {}): L.PlaidAccount => ({
  account_id: id, name: 'Checking', mask: '1111', type: 'depository', subtype: 'checking', balances: { current: 0, iso_currency_code: 'USD' }, ...o,
});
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
  i1: [acct('chk', { balances: { current: 5000, iso_currency_code: 'USD' } }), acct('sav', { name: 'Savings', mask: '2222', subtype: 'savings', balances: { current: 700, iso_currency_code: 'USD' } })],
  i2: [acct('card', { name: 'Card', mask: '0916', type: 'credit', subtype: 'credit card', balances: { current: 120, iso_currency_code: 'USD' } })],
};
const DEC = ['2026-12-01', '2026-12-31'] as const;
const ALL = { from: '2000-01-01', to: '2100-01-01', showDuplicates: true };
const NOW = new Date();
const catId = async (db: L.LedgerDb, name: string) => (await L.categories(db)).find((c) => c.name === name)!.id;
const personalExpense = async (db: L.LedgerDb) => (await L.categories(db)).find((c) => c.kind === 'expense' && c.scope === 'personal')!.id;
const lid = async (db: L.LedgerDb, account_id: string) => (await db.get<{ id: number }>('SELECT ledger_account_id AS id FROM accounts WHERE account_id = ?', account_id))!.id;
const ctxOf = (db: L.LedgerDb, id: number) => L.profileContext(db, id);
const snapshot = async (db: L.LedgerDb) => JSON.stringify({
  t: await db.all('SELECT * FROM transactions ORDER BY transaction_id'),
  a: await db.all('SELECT account_id, default_use, ledger_account_id FROM accounts ORDER BY account_id'),
});

/**
 * The mixed fixture. Checking (Business default): $1,000 income and a $20 business purchase.
 * Card (mixed): $30 business, $40 personal, $15 undecided (category known, so its type is known).
 * Savings (Personal default): nothing. Business = checking (All) + card (Business only);
 * Personal = savings (All) + card (Personal only).
 */
async function mixed() {
  const b = await books();
  const { db } = b;
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.saveLinkedItem(db, 'i2', 'Card Co', 'ins_card');
  await L.syncAll(db, bank({}, ACCOUNTS));
  await L.setAccountDefaultUse(db, 'chk', 'business');
  await L.setAccountDefaultUse(db, 'sav', 'personal');
  await L.syncAll(db, bank({
    i1: [tx('inc', { amount: -1000 }), tx('bexp', { amount: 20 })],
    i2: [tx('cb', { account_id: 'card', amount: 30 }), tx('cp', { account_id: 'card', amount: 40 }), tx('cu', { account_id: 'card', amount: 15 })],
  }, ACCOUNTS));
  const supplies = await catId(db, 'Supplies');
  await L.setCategory(db, 'inc', await catId(db, 'Sales / revenue'));
  await L.setCategory(db, 'bexp', supplies);
  await L.setUse(db, 'cb', 'business');
  await L.setCategory(db, 'cb', supplies);
  await L.setUse(db, 'cp', 'personal');
  await L.setCategory(db, 'cp', await personalExpense(db));
  await L.setCategory(db, 'cu', supplies);
  await L.setUse(db, 'cu', 'undecided');
  const business = await L.addProfile(db, 'Business', 'business');
  const personal = await L.addProfile(db, 'Personal', 'personal');
  await L.setProfileAccount(db, business, await lid(db, 'chk'), 'all');
  await L.setProfileAccount(db, business, await lid(db, 'card'), 'business');
  await L.setProfileAccount(db, personal, await lid(db, 'sav'), 'all');
  await L.setProfileAccount(db, personal, await lid(db, 'card'), 'personal');
  return { ...b, business, personal };
}

// ---- P1 ----------------------------------------------------------------------------------

test('P1: upgrade makes Master, with no custom profiles, and Master has every account', async () => {
  const { db, close } = await books();
  const list = await L.profiles(db);
  assert.deepEqual(list.map((p) => [p.name, p.kind]), [['Master', 'master']]);
  await assert.rejects(L.renameProfile(db, list[0].id, 'All'), /Master/);
  await assert.rejects(L.deleteProfile(db, list[0].id), /Master/);
  await assert.rejects(L.setProfileAccount(db, list[0].id, 1, 'all'), /Master/);
  close();
});

test('P1: membership changes alter no transaction and no default', async () => {
  const { db, business, personal, close } = await mixed();
  const before = await snapshot(db);
  await L.setProfileAccount(db, business, await lid(db, 'sav'), 'personal');
  await L.setProfileAccount(db, business, await lid(db, 'sav'), null);
  await L.setProfileAccount(db, personal, await lid(db, 'card'), 'all');
  await L.setProfileAccount(db, personal, await lid(db, 'card'), 'personal');
  await L.setProfileArchived(db, personal, true);
  await L.setProfileArchived(db, personal, false);
  assert.equal(await snapshot(db), before);
  close();
});

test('P1: mixed filters prompt for Ask, and nothing changes until you answer', async () => {
  const { db, close } = await mixed();
  await L.setAccountDefaultUse(db, 'card', 'business');
  const before = await snapshot(db);
  const asks = await L.askPrompts(db);
  assert.deepEqual(asks.map((a) => [a.account_id, a.filters]), [['card', ['Business only', 'Personal only']]]);
  assert.equal(await snapshot(db), before, 'showing the prompt changes nothing');
  await L.answerAskPrompt(db, asks[0].ledger_account_id, 'keep');
  assert.deepEqual(await L.askPrompts(db), [], 'Keep is remembered');
  assert.equal(await snapshot(db), before);
  close();
});

test('P1: Set to Ask changes only the default for new transactions', async () => {
  const { db, close } = await mixed();
  await L.setAccountDefaultUse(db, 'card', 'business');
  const t = await db.all('SELECT transaction_id, use FROM transactions ORDER BY 1');
  const [a] = await L.askPrompts(db);
  await L.answerAskPrompt(db, a.ledger_account_id, 'ask');
  assert.equal((await db.get<{ u: string }>("SELECT default_use AS u FROM accounts WHERE account_id = 'card'"))!.u, 'ask');
  assert.deepEqual(await db.all('SELECT transaction_id, use FROM transactions ORDER BY 1'), t);
  close();
});

test('P1: deleting a profile removes only its memberships and preferences; archiving keeps everything', async () => {
  const { db, business, personal, close } = await mixed();
  const before = await snapshot(db);
  const masterCount = await L.transactionCount(db, await L.masterContext(db), ALL);
  await L.setProfilePref(db, personal, 'headline', 'pnl');
  await L.setProfileArchived(db, business, true);
  assert.equal((await L.profiles(db)).find((p) => p.id === business)!.status, 'archived');
  assert.equal((await L.profileAccounts(db, business)).filter((a) => a.member).length, 2, 'archived keeps its accounts');
  await L.deleteProfile(db, personal);
  assert.equal((await L.profiles(db)).some((p) => p.id === personal), false);
  assert.equal((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM profile_accounts WHERE profile_id = ?', personal))!.n, 0);
  assert.equal((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM profile_prefs WHERE profile_id = ?', personal))!.n, 0);
  assert.equal(await snapshot(db), before);
  assert.equal(await L.transactionCount(db, await L.masterContext(db), ALL), masterCount);
  close();
});

test('P1: removing a member keeps its transactions in Master', async () => {
  const { db, business, close } = await mixed();
  const m = await L.transactionCount(db, await L.masterContext(db), ALL);
  assert.equal(await L.transactionCount(db, await ctxOf(db, business), ALL), 3, 'inc, bexp and cb');
  await L.setProfileAccount(db, business, await lid(db, 'chk'), null);
  assert.equal(await L.transactionCount(db, await ctxOf(db, business), ALL), 1, 'only cb');
  assert.equal(await L.transactionCount(db, await L.masterContext(db), ALL), m);
  close();
});

test('P1: Remove bank is refused in the backend with Master only, with custom profiles, and with all archived', async () => {
  const b = await books();
  await L.saveLinkedItem(b.db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(b.db, bank({ i1: [tx('x')] }, ACCOUNTS));
  const api = bank({}, ACCOUNTS);
  await assert.rejects(L.removeBank(b.db, api, 'i1'), { message: L.REMOVE_BANK_UNAVAILABLE });
  const p = await L.addProfile(b.db, 'Side');
  await assert.rejects(L.removeBank(b.db, api, 'i1'), { message: L.REMOVE_BANK_UNAVAILABLE });
  await L.setProfileArchived(b.db, p, true);
  await assert.rejects(L.removeBank(b.db, api, 'i1'), { message: L.REMOVE_BANK_UNAVAILABLE });
  assert.equal((await b.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions'))!.n, 1);
  b.close();
  // The IPC handler refuses too, whatever the caller sends.
  const main = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8');
  const handler = main.slice(main.indexOf("ipcMain.handle('bank:remove'"), main.indexOf("ipcMain.handle('bank:remove'") + 300);
  assert.match(handler, /REMOVE_BANK_UNAVAILABLE|removeBank/);
  assert.doesNotMatch(handler, /DELETE FROM/);
});

test('P1: a reconnect (the same link synced again) keeps membership', async () => {
  const { db, business, close } = await mixed();
  const before = await db.all('SELECT * FROM profile_accounts ORDER BY 1, 2');
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank({}, ACCOUNTS));
  assert.deepEqual(await db.all('SELECT * FROM profile_accounts ORDER BY 1, 2'), before);
  assert.equal((await ctxOf(db, business)).members.length, 2);
  close();
});

/** Two links of one bank, each with an account the app suggests are the same. */
async function twoCopies() {
  const b = await books();
  await L.saveLinkedItem(b.db, 'i1', 'Blue Bank', 'ins_blue');
  await L.saveLinkedItem(b.db, 'i3', 'Blue Bank', 'ins_blue');
  const accounts = { i1: [acct('A', { balances: { current: 100, iso_currency_code: 'USD' } })], i3: [acct('B', { balances: { current: 100, iso_currency_code: 'USD' } })] };
  await L.syncAll(b.db, bank({ i1: [tx('a1', { account_id: 'A', amount: 25 })], i3: [tx('b1', { account_id: 'B', amount: 35 })] }, accounts));
  const p = await L.addProfile(b.db, 'Business');
  return { ...b, p };
}

test('P1: merge with the same filter becomes one membership, and the balance is not doubled', async () => {
  const { db, p, close } = await twoCopies();
  await L.setProfileAccount(db, p, await lid(db, 'A'), 'all');
  await L.setProfileAccount(db, p, await lid(db, 'B'), 'all');
  await L.decideAccounts(db, 'A', 'B', 'same');
  const ctx = await ctxOf(db, p);
  assert.equal(ctx.members.length, 1);
  assert.equal(ctx.members[0].provisional, false);
  assert.equal((await L.profileBalance(db, ctx)).cents, 10000, 'one balance, $100, never $200');
  assert.equal((await L.cashFlow(db, ctx, '2026-12-01', '2026-12-31')).spending_cents, 0, 'uncategorized rows are not spending');
  assert.equal(await L.transactionCount(db, ctx, ALL), 2);
  close();
});

test('P1: merge with conflicting filters is provisional: rows at risk, not counted, not widened', async () => {
  const { db, s, p, close } = await twoCopies();
  const supplies = await catId(db, 'Supplies');
  for (const id of ['a1', 'b1']) await L.setCategory(db, id, supplies);
  s.prepare("UPDATE transactions SET use = 'business' WHERE transaction_id = 'a1'").run();
  s.prepare("UPDATE transactions SET use = 'personal' WHERE transaction_id = 'b1'").run();
  await L.setProfileAccount(db, p, await lid(db, 'A'), 'business');
  await L.setProfileAccount(db, p, await lid(db, 'B'), 'personal');
  await L.decideAccounts(db, 'A', 'B', 'same');
  const ctx = await ctxOf(db, p);
  assert.deepEqual(ctx.members.map((m) => m.provisional), [true]);
  assert.deepEqual((await L.profileAccounts(db, p)).find((a) => a.member)!.conflict_with.sort(), ['business', 'personal']);
  const cf = await L.cashFlow(db, ctx, ...DEC);
  assert.equal(cf.spending_cents, 0, 'nothing counted until you choose');
  assert.deepEqual([cf.at_risk.count, cf.at_risk.money_out_cents], [2, 6000]);
  const pnl = await L.profitAndLoss(db, ctx, ...DEC, NOW);
  assert.equal(pnl.expense_cents, 0);
  assert.equal(pnl.provisional_reasons.membership_conflicts, 2, 'both rows on the account');
  // Codex on PR 31: the business row left out by the conflict is at risk in the P&L too, not lost.
  assert.deepEqual([pnl.at_risk.count, pnl.at_risk.expense_cents, pnl.including_at_risk.expense_cents], [1, 2500, 2500]);
  assert.equal((await L.profileBalance(db, ctx)).reason, 'shared_account');
  // Choosing resolves it.
  await L.setProfileAccount(db, p, await lid(db, 'A'), 'business');
  const after = await L.cashFlow(db, await ctxOf(db, p), ...DEC);
  assert.equal(after.spending_cents, 2500, 'only the business row');
  close();
});

test('P1: reversal shows a preview, restores memberships, and asks about ones added after the merge', async () => {
  const { db, p, close } = await twoCopies();
  await L.setProfileAccount(db, p, await lid(db, 'A'), 'all');
  const before = await snapshot(db);
  await L.decideAccounts(db, 'A', 'B', 'same');
  const later = await L.addProfile(db, 'Later');
  await L.setProfileAccount(db, later, await lid(db, 'A'), 'business');
  await L.setNote(db, 'b1', 'made after the merge');
  const preview = await L.accountSplitPreview(db, 'A', 'B');
  assert.deepEqual(preview.restored.map((r) => r.profile), ['Business']);
  assert.deepEqual(preview.choose.map((c) => [c.profile, c.use_filter]), [['Later', 'business']]);
  assert.equal(await db.get('SELECT 1 AS x FROM identity_merge_snapshots WHERE reversed_at IS NOT NULL'), null, 'a preview changes nothing');
  await assert.rejects(L.decideAccounts(db, 'A', 'B', 'different'), /preview/i);
  await L.decideAccounts(db, 'A', 'B', 'different', { [later]: 'split' });
  assert.deepEqual((await ctxOf(db, p)).members.map((m) => m.ledger_account_id), [await lid(db, 'A')]);
  assert.deepEqual((await ctxOf(db, later)).members.map((m) => [m.ledger_account_id, m.use_filter]), [[await lid(db, 'B'), 'business']]);
  assert.equal((await db.get<{ n: string }>("SELECT note AS n FROM transactions WHERE transaction_id = 'b1'"))!.n, 'made after the merge', 'later edits stay on their rows');
  assert.equal(JSON.parse(await snapshot(db)).t.length, JSON.parse(before).t.length, 'nothing lost or duplicated');
  close();
});

// ---- P2 ----------------------------------------------------------------------------------

test('P2: the mixed card, row by row, in Business, Personal and Master', async () => {
  const { db, business, personal, close } = await mixed();
  const b = await ctxOf(db, business);
  const p = await ctxOf(db, personal);
  const m = await L.masterContext(db);
  const ids = async (ctx: L.ProfileContext) => (await L.transactions(db, ctx, ALL)).map((r) => r.transaction_id).sort();
  assert.deepEqual(await ids(b), ['bexp', 'cb', 'inc'], 'undecided cu is not listed as Business');
  assert.deepEqual(await ids(p), ['cp']);
  assert.deepEqual(await ids(m), ['bexp', 'cb', 'cp', 'cu', 'inc']);
  // Counted and at risk, by hand.
  const cb = await L.cashFlow(db, b, ...DEC);
  assert.deepEqual([cb.earned_income_cents, cb.spending_cents, cb.at_risk.count, cb.at_risk.money_in_cents, cb.at_risk.money_out_cents], [100000, 5000, 1, 0, 1500]);
  const cp = await L.cashFlow(db, p, ...DEC);
  assert.deepEqual([cp.earned_income_cents, cp.spending_cents, cp.at_risk.count, cp.at_risk.money_out_cents], [0, 4000, 1, 1500]);
  const cm = await L.cashFlow(db, m, ...DEC);
  assert.deepEqual([cm.earned_income_cents, cm.spending_cents, cm.at_risk.count], [100000, 10500, 0], 'Master counts cu: the money moved and its type is known');
  // Review lists cu in both filtered profiles.
  const review = async (ctx: L.ProfileContext) => (await L.transactions(db, ctx, { ...ALL, review: 'all' })).map((r) => r.transaction_id);
  assert.ok((await review(b)).includes('cu'));
  assert.ok((await review(p)).includes('cu'));
  close();
});

test('P2: an undetermined deposit is at risk everywhere, never income', async () => {
  const { db, business, close } = await mixed();
  await L.syncAll(db, bank({ i1: [tx('dep', { amount: -250 })] }, ACCOUNTS));
  const cb = await L.cashFlow(db, await ctxOf(db, business), ...DEC);
  assert.equal(cb.earned_income_cents, 100000);
  assert.equal(cb.at_risk.money_in_cents, 25000);
  const cm = await L.cashFlow(db, await L.masterContext(db), ...DEC);
  assert.equal(cm.earned_income_cents, 100000);
  assert.equal(cm.at_risk.money_in_cents, 25000, 'income and spending at risk are kept apart');
  assert.equal(cm.at_risk.money_out_cents, 0);
  close();
});

test('P2: overlapping All, Business-only and Personal-only filters each count the card in full for their use', async () => {
  const { db, business, personal, close } = await mixed();
  const all = await L.addProfile(db, 'Card all');
  await L.setProfileAccount(db, all, await lid(db, 'card'), 'all');
  const sum = async (id: number) => (await L.cashFlow(db, await ctxOf(db, id), ...DEC)).spending_cents;
  assert.equal(await sum(all), 8500, '30 + 40 + 15');
  assert.equal(await sum(business), 5000);
  assert.equal(await sum(personal), 4000);
  assert.deepEqual((await L.profileAccounts(db, all)).find((a) => a.member)!.also_in.sort(), ['Business', 'Personal']);
  close();
});

test('P2: an empty profile shows nothing, and no combined balance with a filtered member', async () => {
  const { db, business, close } = await mixed();
  const empty = await L.addProfile(db, 'Empty');
  const e = await ctxOf(db, empty);
  assert.equal(await L.transactionCount(db, e, ALL), 0);
  const cf = await L.cashFlow(db, e, ...DEC);
  assert.deepEqual([cf.earned_income_cents, cf.spending_cents, cf.at_risk.count, cf.cash_change_cents], [0, 0, 0, 0]);
  assert.equal((await L.profileBalance(db, e)).reason, 'empty');
  assert.deepEqual(await L.profileBalance(db, await ctxOf(db, business)), { cents: null, reason: 'shared_account' });
  const sav = await L.addProfile(db, 'Savings');
  await L.setProfileAccount(db, sav, await lid(db, 'sav'), 'all');
  assert.deepEqual(await L.profileBalance(db, await ctxOf(db, sav)), { cents: 70000, reason: 'ok' });
  const withCard = await L.addProfile(db, 'Savings and card');
  await L.setProfileAccount(db, withCard, await lid(db, 'sav'), 'all');
  await L.setProfileAccount(db, withCard, await lid(db, 'card'), 'all');
  assert.equal((await L.profileBalance(db, await ctxOf(db, withCard))).reason, 'no_eligible_balance', 'a card balance is money owed');
  assert.deepEqual(await L.profileBalance(db, await L.masterContext(db)), { cents: 570000, reason: 'ok' }, 'Master: checking and savings, not the card');
  close();
});

// ---- P3 ----------------------------------------------------------------------------------

test('P3: every query and report function that reads transactions takes the profile context', () => {
  const src = readFileSync(join(__dirname, '../../shared/ledger.ts'), 'utf8');
  const fns = [...src.matchAll(/export (?:async )?function (\w+)\(([^)]*)\)[^{]*\{/g)];
  // A body ends at the next top-level declaration.
  const bodies = fns.map((m) => {
    const rest = src.slice(m.index! + 1);
    const end = rest.search(/\n(?:export |function |async function |const |let |type |\/\*\*|\/\/ ----)/);
    return { name: m[1], params: m[2], body: src.slice(m.index!, m.index! + 1 + (end < 0 ? rest.length : end)) };
  });
  const scoped = bodies.filter((f) => /profileScope\(|profileAccountIds\(/.test(f.body));
  assert.ok(scoped.length >= 15, `found ${scoped.length}`);
  for (const f of scoped) assert.match(f.params, /ctx: ProfileContext/, `${f.name} reads a profile's rows but takes no context`);
  // Functions named in the plan as reporting or query paths.
  for (const name of ['transactions', 'transactionCount', 'reviewCounts', 'ledgerMonths', 'profitAndLoss', 'dailyTotals', 'cashFlow', 'reportCsv', 'filteredCsv',
    'transferLinks', 'refundLinks', 'rulePreview', 'autoSort', 'freshness', 'incompleteMonths', 'confirmedDuplicates', 'duplicateCount', 'legacyDecisions', 'profileBalance']) {
    const f = bodies.find((x) => x.name === name);
    assert.ok(f, name);
    assert.match(f.params, /ctx: ProfileContext/, name);
  }
});

test('P3: every ledger, report and export IPC handler carries the profile, except the global ones', () => {
  const src = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8');
  // Global: one transaction, categories, rules and account settings apply in every profile (P3).
  const GLOBAL = new Set(['ledger:status', 'ledger:decideIncoming', 'ledger:hideNotReturned', 'ledger:transaction', 'ledger:decideDuplicate', 'ledger:duplicateCandidates', 'ledger:confirmLegacyDecision',
    'ledger:releaseCategory', 'ledger:setNote', 'ledger:categories', 'ledger:addCategory', 'ledger:renameCategory', 'ledger:setCategoryArchived',
    'ledger:deleteCategory', 'ledger:categoryUse', 'ledger:setCategoryFlexibility', 'ledger:setCategory', 'ledger:setNotDuplicate', 'ledger:setBusiness',
    'ledger:setUse', 'ledger:historyItems', 'ledger:checkStatement', 'ledger:setFlowType', 'ledger:decideTransfer', 'ledger:decideRefund',
    'ledger:allAccounts', 'ledger:currencyPreview', 'ledger:confirmCurrency', 'ledger:currencyAssessment', 'ledger:markAssessmentSeen']);
  const handlers = [...src.matchAll(/ipcMain\.handle\('((?:ledger|report|export):\w+)',\s*([^\n]*)/g)];
  assert.ok(handlers.length > 30);
  for (const [, channel, rest] of handlers) {
    if (GLOBAL.has(channel)) continue;
    assert.match(rest, /^scoped\(|ref: ProfileRef/, `${channel} lacks the profile context`);
  }
  const preload = readFileSync(join(__dirname, '../src/preload/index.ts'), 'utf8');
  for (const [, channel] of handlers) {
    if (GLOBAL.has(channel)) continue;
    assert.match(preload, new RegExp(`scoped<[^>]*>\\('${channel}'|scoped\\('${channel}'|gate\\.scoped[^\\n]*'${channel}'`), `the window sends ${channel} without the profile`);
  }
});

test('P3: switching A to B to A mid-load shows only the latest A results', async () => {
  const pending: { channel: string; ref: { profile_id: number }; resolve: (v: unknown) => void }[] = [];
  const gate = profileGate((channel, ref) => new Promise((resolve) => pending.push({ channel, ref: ref as { profile_id: number }, resolve })));
  const seen: string[] = [];
  gate.set({ profile_id: 1, version: 0 });
  gate.scoped<string>('ledger:transactions').then((v) => seen.push(v));
  gate.set({ profile_id: 2, version: 0 });
  gate.scoped<string>('ledger:transactions').then((v) => seen.push(v));
  gate.set({ profile_id: 1, version: 0 });
  gate.scoped<string>('ledger:transactions').then((v) => seen.push(v));
  pending[2].resolve('A new');
  pending[1].resolve('B');
  pending[0].resolve('A old');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, ['A new']);
  assert.deepEqual(pending.map((p) => p.ref.profile_id), [1, 2, 1]);
});

test('P3: a membership change between preview and confirm forces a new preview', async () => {
  const { db, business, close } = await mixed();
  const ref = { profile_id: business, version: (await ctxOf(db, business)).version };
  await L.contextForRequest(db, ref);
  await L.setProfileAccount(db, business, await lid(db, 'sav'), 'all');
  await assert.rejects(L.contextForRequest(db, ref), /PROFILE_CHANGED/);
  // The window hears it and reloads instead of applying the old preview.
  let reloads = 0;
  const gate = profileGate(async (_c, r) => L.contextForRequest(db, r as typeof ref));
  gate.onChanged(() => reloads++);
  gate.set(ref);
  let applied = false;
  gate.scoped('ledger:autoSort').then(() => (applied = true));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(applied, false);
  assert.equal(reloads, 1);
  close();
});

test('P3: Auto sort and a rule preview act only inside the profile', async () => {
  const { db, s, business, personal, close } = await mixed();
  s.prepare("UPDATE transactions SET category_id = NULL, category_source = NULL WHERE transaction_id IN ('bexp', 'cp')").run();
  const before = await db.get<{ c: number | null }>("SELECT category_id AS c FROM transactions WHERE transaction_id = 'cp'");
  const pv = await L.rulePreview(db, await ctxOf(db, personal), 'bexp', await catId(db, 'Supplies'));
  assert.equal(pv.wins, 1);
  assert.equal(pv.outsideProfile, 1, 'bexp is in Business, not Personal');
  assert.equal((await L.rulePreview(db, await ctxOf(db, business), 'bexp', await catId(db, 'Supplies'))).outsideProfile, 0);
  await L.autoSort(db, await ctxOf(db, personal), null);
  assert.equal((await db.get<{ c: number | null }>("SELECT category_id AS c FROM transactions WHERE transaction_id = 'bexp'"))!.c, null, 'Auto sort in Personal never touches a Business row');
  assert.deepEqual(await db.get("SELECT category_id AS c FROM transactions WHERE transaction_id = 'cp'"), before);
  close();
});

test('P3: export headers carry the profile and its membership snapshot', async () => {
  const { db, business, close } = await mixed();
  const ctx = await ctxOf(db, business);
  for (const csv of [(await L.reportCsv(db, ctx, ...DEC, NOW)).csv, (await L.filteredCsv(db, ctx, ALL)).csv]) {
    const head = csv.split('\r\n').slice(0, 4).join('\n');
    assert.match(head, /"Profile","Business"/);
    assert.match(head, new RegExp(`"Profile id","${business}"`));
    assert.match(head, new RegExp(`"Profile accounts","${await lid(db, 'chk')}:all ${await lid(db, 'card')}:business"`));
    assert.match(head, new RegExp(`"Membership version","${ctx.version}"`));
  }
  close();
});

// ---- P4 ----------------------------------------------------------------------------------

test('P4: Master equals the corrected whole-ledger reports from before the profiles upgrade', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-p4-'));
  makeLedger(dir, { version: 6 });
  const s = new Database(join(dir, 'foxrain.db'));
  s.pragma(`key='${KEY}'`);
  const db = wrap(s);
  // Before: the v6 ledger's own whole-ledger query, worked out here without profiles.
  const sums = () => s.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS total FROM transactions`).get();
  const before = sums();
  s.close();
  const r = openLedgerSafely({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(r.status, 'ready');
  if ('db' in r) r.db?.close();
  const after = new Database(join(dir, 'foxrain.db'));
  after.pragma(`key='${KEY}'`);
  assert.deepEqual(after.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS total FROM transactions`).get(), before);
  assert.deepEqual(after.prepare("SELECT name, kind FROM profiles").all(), [{ name: 'Master', kind: 'master' }]);
  after.close();
  void db;
  rmSync(dir, { recursive: true, force: true });
});

test('P4: Master gives the same P&L and lists as the ledger did before profiles, on the mixed fixture', async () => {
  const { db, s, close } = await mixed();
  const m = await L.masterContext(db);
  const pnl = await L.profitAndLoss(db, m, ...DEC, NOW);
  // Business rows: +1,000 income; 20 + 30 expenses. cp is personal; cu is undecided.
  assert.deepEqual([pnl.income_cents, pnl.expense_cents, pnl.net_cents], [100000, 5000, 95000]);
  const rows = s.prepare('SELECT COUNT(*) AS n FROM transactions').get() as { n: number };
  assert.equal(await L.transactionCount(db, m, ALL), rows.n);
  // Every report path agrees for one profile.
  const b = await ctxOf(db, (await L.profiles(db)).find((p) => p.name === 'Business')!.id);
  const bp = await L.profitAndLoss(db, b, ...DEC, NOW);
  const days = await L.dailyTotals(db, b, ...DEC);
  assert.equal(days.reduce((a, d) => a + d.income_cents - d.expense_cents, 0), bp.net_cents);
  const csv = (await L.reportCsv(db, b, ...DEC, NOW)).csv.split('\r\n');
  const col = csv[csv.indexOf('') + 1].slice(1, -1).split('","');
  const table = csv.slice(csv.indexOf('') + 2).filter(Boolean).map((l) => l.slice(1, -1).split('","'));
  const inc = table.reduce((a, c) => a + Number(c[col.indexOf('income_contribution')] || 0), 0); // exact signed cents (1A.2a)
  assert.equal(inc, bp.income_cents);
  close();
});

test('P4: preferences are per profile', async () => {
  const { db, business, personal, close } = await mixed();
  await L.setProfilePref(db, business, 'headline', 'pnl');
  await L.setProfilePref(db, business, 'tiles', 'net,income');
  await L.setProfilePref(db, personal, 'period', 'this-year');
  assert.deepEqual(await L.profilePrefs(db, business), { headline: 'pnl', tiles: 'net,income' });
  assert.deepEqual(await L.profilePrefs(db, personal), { period: 'this-year' });
  assert.deepEqual(await L.profilePrefs(db, await L.masterProfileId(db)), {});
  await assert.rejects(L.setProfilePref(db, business, 'nope' as 'headline', 'x'), /Unknown/);
  close();
});

// ---- P5 ----------------------------------------------------------------------------------

const MOVE = (o: Partial<L.PlaidTransaction> = {}) => tx('T-out', { amount: 500, ...pfc('TRANSFER_OUT', 'TRANSFER_OUT_ACCOUNT_TRANSFER'), ...o });
const ARRIVE = (o: Partial<L.PlaidTransaction> = {}) => tx('T-in', { account_id: 'sav', amount: -500, date: '2026-12-11', ...pfc('TRANSFER_IN', 'TRANSFER_IN_ACCOUNT_TRANSFER'), ...o });
async function pair(db: L.LedgerDb, out_id: string, in_id: string) {
  const l = (await L.transferLinks(db, await L.masterContext(db))).find((x) => x.out.transaction_id === out_id && x.in?.transaction_id === in_id);
  assert.ok(l, `a suggested pair ${out_id}–${in_id}`);
  await L.decideTransfer(db, l.id, 'confirm');
}

test('P5: $500 from Personal to Rainy Day: out in Personal, in in Rainy Day, internal in Master and in a profile with both', async () => {
  const b = await books();
  const { db } = b;
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank({ i1: [MOVE(), ARRIVE()] }, ACCOUNTS));
  await pair(db, 'T-out', 'T-in');
  const personal = await L.addProfile(db, 'Personal');
  const rainy = await L.addProfile(db, 'Rainy Day');
  const both = await L.addProfile(db, 'Both');
  await L.setProfileAccount(db, personal, await lid(db, 'chk'), 'personal');
  await L.setProfileAccount(db, rainy, await lid(db, 'sav'), 'all');
  await L.setProfileAccount(db, both, await lid(db, 'chk'), 'all');
  await L.setProfileAccount(db, both, await lid(db, 'sav'), 'all');
  const flow = async (id: number | null) => L.cashFlow(db, id == null ? await L.masterContext(db) : await ctxOf(db, id), ...DEC);
  const p = await flow(personal);
  assert.deepEqual([p.moved_out_cents, p.moved_in_cents, p.spending_cents, p.earned_income_cents], [50000, 0, 0, 0], 'a filter never hides a transfer');
  const r = await flow(rainy);
  assert.deepEqual([r.moved_out_cents, r.moved_in_cents, r.spending_cents, r.earned_income_cents, r.cash_change_cents], [0, 50000, 0, 0, 50000]);
  for (const f of [await flow(null), await flow(both)]) {
    assert.deepEqual([f.moved_out_cents, f.moved_in_cents, f.spending_cents, f.earned_income_cents, f.cash_change_cents], [0, 0, 0, 0, 0]);
  }
  b.close();
});

test('P5: an owner draw is Moved out in Business, Moved in in Personal, internal in Master, never earned income', async () => {
  const b = await books();
  const { db } = b;
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank({ i1: [MOVE({ amount: 800 }), ARRIVE({ amount: -800 })] }, ACCOUNTS));
  await pair(db, 'T-out', 'T-in');
  await L.setFlowType(db, 'T-out', 'owner_draw');
  await L.setFlowType(db, 'T-in', 'owner_draw');
  const business = await L.addProfile(db, 'Business');
  const personal = await L.addProfile(db, 'Personal');
  await L.setProfileAccount(db, business, await lid(db, 'chk'), 'business');
  await L.setProfileAccount(db, personal, await lid(db, 'sav'), 'personal');
  const bf = await L.cashFlow(db, await ctxOf(db, business), ...DEC);
  const pf = await L.cashFlow(db, await ctxOf(db, personal), ...DEC);
  const mf = await L.cashFlow(db, await L.masterContext(db), ...DEC);
  assert.deepEqual([bf.moved_out_cents, bf.earned_income_cents, bf.spending_cents], [80000, 0, 0]);
  assert.deepEqual([pf.moved_in_cents, pf.earned_income_cents], [80000, 0]);
  assert.deepEqual([mf.moved_in_cents, mf.moved_out_cents, mf.earned_income_cents], [0, 0, 0]);
  b.close();
});

test('P5: a card payment from outside the profile is Paid from outside this profile, and not counted', async () => {
  const b = await books();
  const { db } = b;
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.saveLinkedItem(db, 'i2', 'Card Co', 'ins_card');
  await L.syncAll(db, bank({
    i1: [tx('pay', { amount: 120, ...pfc('LOAN_PAYMENTS', 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT') })],
    i2: [tx('thanks', { account_id: 'card', amount: -120, date: '2026-12-11', name: 'PAYMENT THANK YOU' })],
  }, ACCOUNTS));
  await pair(db, 'pay', 'thanks');
  const cardOnly = await L.addProfile(db, 'Card');
  await L.setProfileAccount(db, cardOnly, await lid(db, 'card'), 'all');
  const f = await L.cashFlow(db, await ctxOf(db, cardOnly), ...DEC);
  assert.deepEqual([f.paid_from_outside_cents, f.moved_in_cents, f.earned_income_cents, f.spending_cents, f.cash_change_cents], [12000, 0, 0, 0, 0]);
  b.close();
});

test('P5: a transfer across a month end counts each side in its own month, and cash change reconciles', async () => {
  const b = await books();
  const { db } = b;
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank({ i1: [MOVE({ date: '2026-12-31' }), ARRIVE({ date: '2027-01-02' })] }, ACCOUNTS));
  await pair(db, 'T-out', 'T-in');
  const chk = await L.addProfile(db, 'Checking');
  const sav = await L.addProfile(db, 'Savings');
  await L.setProfileAccount(db, chk, await lid(db, 'chk'), 'all');
  await L.setProfileAccount(db, sav, await lid(db, 'sav'), 'all');
  const JAN = ['2027-01-01', '2027-01-31'] as const;
  const c12 = await L.cashFlow(db, await ctxOf(db, chk), ...DEC);
  const s01 = await L.cashFlow(db, await ctxOf(db, sav), ...JAN);
  assert.deepEqual([c12.moved_out_cents, c12.cash_change_cents], [50000, -50000]);
  assert.deepEqual([s01.moved_in_cents, s01.cash_change_cents], [50000, 50000]);
  assert.equal((await L.cashFlow(db, await ctxOf(db, sav), ...DEC)).moved_in_cents, 0);
  const both = await L.cashFlow(db, await L.masterContext(db), '2026-12-01', '2027-01-31');
  assert.equal(both.cash_change_cents, 0, 'over the two months the money never left');
  b.close();
});

test('P5: an unpaired possible transfer is at risk in every profile with its account', async () => {
  const b = await books();
  const { db } = b;
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank({ i1: [MOVE({ amount: 300 })] }, ACCOUNTS));
  const one = await L.addProfile(db, 'One');
  const two = await L.addProfile(db, 'Two');
  await L.setProfileAccount(db, one, await lid(db, 'chk'), 'all');
  await L.setProfileAccount(db, two, await lid(db, 'chk'), 'business');
  for (const ctx of [await ctxOf(db, one), await ctxOf(db, two), await L.masterContext(db)]) {
    const f = await L.cashFlow(db, ctx, ...DEC);
    assert.deepEqual([f.at_risk.count, f.at_risk.money_out_cents, f.spending_cents, f.moved_out_cents], [1, 30000, 0, 0], ctx.name);
  }
  b.close();
});

test('P2: resolving one review reason leaves the row’s other reasons in Review', async () => {
  const { db, business, close } = await mixed();
  // A second $15 charge the same day: a possible copy of cu, which also needs Business or Personal.
  await L.syncAll(db, bank({ i2: [tx('cu', { account_id: 'card', amount: 15 }), tx('cu2', { account_id: 'card', amount: 15, name: 'cu' })] }, ACCOUNTS));
  const m = await L.masterContext(db);
  const inReview = async (ctx: L.ProfileContext, review: L.TxnFilter['review']) => (await L.transactions(db, ctx, { ...ALL, review })).map((r) => r.transaction_id);
  const dupsBefore = await inReview(m, 'duplicates');
  assert.ok(dupsBefore.includes('cu2') || dupsBefore.includes('cu'), 'a possible copy is in Review');
  assert.ok((await inReview(m, 'decision')).includes('cu'));
  await L.setUse(db, 'cu', 'business');
  assert.equal((await inReview(m, 'decision')).includes('cu'), false, 'the use question is resolved');
  assert.deepEqual(await inReview(m, 'duplicates'), dupsBefore, 'the copy question is still open');
  assert.deepEqual(await inReview(await ctxOf(db, business), 'duplicates'), dupsBefore.filter((id) => id === 'cu' || id === 'cu2'));
  close();
});

test('P3: the iPhone data layer sends every query and report through the profile gate', () => {
  const src = readFileSync(join(__dirname, '../../app/src/bank.ts'), 'utf8');
  const books = src.slice(src.indexOf('export const books = {'));
  for (const name of ['autoSort', 'freshness', 'transactions', 'count', 'months', 'reviewCounts', 'legacyDecisions', 'confirmedDuplicates',
    'rulePreview', 'pnl', 'daily', 'cashFlow', 'reportCsv', 'transferLinks', 'refundLinks', 'profileBalance']) {
    assert.match(books, new RegExp(`\\n  ${name}: \\([^)]*\\) => scoped<[^\\n]*>\\('${name}'`), `books.${name} skips the profile gate`);
    assert.match(src, new RegExp(`\\n  ${name}: \\(db, ctx`), `SCOPED.${name} doesn't take the context`);
  }
  assert.match(src, /contextForRequest\(db, ref as ProfileRef\)/);
});

test('walk: cash flow shows money in as +, and long history gaps as runs', () => {
  assert.equal(flowSigned(100000), '+$1,000.00');
  assert.equal(flowSigned(-76000), '−$760.00');
  const all: string[] = [];
  for (let y = 1900; y <= 2024; y++) for (let m = 1; m <= 12; m++) all.push(`${y}-${String(m).padStart(2, '0')}`);
  const months = [...all, '2025-01', '2025-02', '2026-05', '2026-06', '2026-07', '2026-12'];
  assert.deepEqual(incompleteRuns(months), ['before March 2025', 'May 2026 to July 2026', 'December 2026']);
  assert.equal(historyTileText({ incomplete_months: ['2026-12'] } as never), 'Incomplete December 2026');
  assert.equal(historyTileText({ incomplete_months: months } as never), `Incomplete: ${months.length} months`);
  assert.equal(historyTileText({ incomplete_months: [] } as never), 'Complete');
});

// ---- Codex review of PR 31 ---------------------------------------------------------------

test('review: a profile with a filtered account has no cash change of its own, like its balance', async () => {
  const { db, business, close } = await mixed();
  const cf = await L.cashFlow(db, await ctxOf(db, business), ...DEC);
  assert.equal(cf.cash_change_cents, null, 'the card is Business only: no cash of its own');
  const solo = await L.addProfile(db, 'Checking only');
  await L.setProfileAccount(db, solo, await lid(db, 'chk'), 'all');
  assert.equal((await L.cashFlow(db, await ctxOf(db, solo), ...DEC)).cash_change_cents, 98000, '+$1,000 in, $20 out');
  await L.setProfileAccount(db, solo, await lid(db, 'chk'), 'business');
  assert.equal((await L.cashFlow(db, await ctxOf(db, solo), ...DEC)).cash_change_cents, null, 'Business only on checking: no partial figure');
  const m = await L.cashFlow(db, await L.profileContext(db, (await L.profiles(db)).find((p) => p.kind === 'master')!.id), ...DEC);
  assert.equal(m.cash_change_cents, 98000, 'Master: every depository movement');
  close();
});

test('review: removing an account after a merge stays removed when the merge is undone', async () => {
  const { db, p, close } = await twoCopies();
  await L.setProfileAccount(db, p, await lid(db, 'A'), 'all');
  await L.decideAccounts(db, 'A', 'B', 'same');
  await L.setProfileAccount(db, p, await lid(db, 'A'), null);
  const preview = await L.accountSplitPreview(db, 'A', 'B');
  assert.deepEqual([preview.restored.length, preview.choose.length], [0, 0], 'the removal is a change made after the merge');
  await L.decideAccounts(db, 'A', 'B', 'different');
  assert.deepEqual((await ctxOf(db, p)).members, [], 'the profile stays empty');
  close();
});

test('review: whole-ledger reference figures appear only in Master', async () => {
  const { db, s, business, close } = await mixed();
  s.prepare("UPDATE transactions SET currency_state = 'unknown' WHERE transaction_id = 'inc'").run();
  s.prepare("INSERT INTO report_reference (period, income_cents, expense_cents, net_cents, app_version) VALUES ('2026-12', 500000, 1000, 499000, '0.8.2')").run();
  const master = (await L.profiles(db)).find((p) => p.kind === 'master')!.id;
  assert.equal((await L.profitAndLoss(db, await L.profileContext(db, master), ...DEC, NOW)).reference?.income_cents, 500000);
  assert.equal((await L.profitAndLoss(db, await ctxOf(db, business), ...DEC, NOW)).reference, null, 'taken across every account, so not this profile');
  close();
});
