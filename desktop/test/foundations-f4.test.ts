// Profiles plan F4 · Personal categories (docs/plans/2026-12-29-profiles-plan.md). Run from desktop/: npm test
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
import { categoryChoices, scopeQuestionText } from '../../shared/format';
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
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-f4-'));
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


async function personalChecking(db: L.LedgerDb, added: L.PlaidTransaction[]) {
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(db, bank({}, ACCOUNTS));
  await L.setAccountDefaultUse(db, 'chk', 'personal');
  await L.syncAll(db, bank({ i1: added }, ACCOUNTS));
}

test('F4: the same name is allowed once per use, and a personal expense category starts as Needed, not reviewed', async () => {
  const { db, close } = await books();
  await L.addCategory(db, 'Coffee', 'expense', 'business');
  await L.addCategory(db, 'Coffee', 'expense', 'personal');
  await assert.rejects(L.addCategory(db, 'Coffee', 'expense', 'personal'));
  const both = (await L.categories(db)).filter((c) => c.name === 'Coffee');
  assert.deepEqual(both.map((c) => [c.scope, c.flexibility, c.flexibility_source]), [['business', null, null], ['personal', 'needed', 'default']]);
  const personal = both.find((c) => c.scope === 'personal')!;
  assert.equal(L.cuttableCents(personal, 5000), 0, 'not reviewed: nothing counts as cuttable');
  await L.setCategoryFlexibility(db, personal.id, 'optional', 1000);
  const reviewed = (await L.categories(db)).find((c) => c.id === personal.id)!;
  assert.equal(L.cuttableCents(reviewed, 5000), 4000, 'spending above the protected amount');
  assert.equal(L.cuttableCents(reviewed, -500), 0, 'never negative spending');
  await L.setCategoryFlexibility(db, personal.id, 'fixed', 0);
  assert.equal(L.cuttableCents((await L.categories(db)).find((c) => c.id === personal.id)!, 5000), 0, 'fixed is never cut');
  close();
});

test('F4: a category in use can be archived but not deleted; archived ones leave pickers, rules and Auto sort', async () => {
  const { db, close } = await books();
  await personalChecking(db, [tx('g1', { name: 'CORNER GROCER', amount: 40 })]);
  const groceries = await catId(db, 'Groceries');
  await L.setCategory(db, 'g1', groceries);
  assert.equal(await L.categoryUse(db, groceries), 1);
  await assert.rejects(L.deleteCategory(db, groceries), /Archive it instead/);
  await L.setCategoryArchived(db, groceries, true);
  assert.equal((await row(db, 'g1')).category_id, groceries, 'history keeps it');
  const cats = await L.categories(db);
  assert.ok(!categoryChoices(cats, 'personal').some((c) => c.id === groceries), 'not offered for new choices');
  assert.ok(categoryChoices(cats, 'personal', groceries).some((c) => c.id === groceries), 'still shown on the row that has it');
  await L.addCategory(db, 'Unused', 'expense', 'personal');
  await L.deleteCategory(db, await catId(db, 'Unused'));
  assert.ok(!(await L.categories(db)).some((c) => c.name === 'Unused'));
  close();
});

test('F4: rules and Auto sort never cross uses, and the rule preview equals what applying writes', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.saveLinkedItem(db, 'i2', 'Card Co', 'ins_card');
  await L.syncAll(db, bank({}, ACCOUNTS));
  await L.setAccountDefaultUse(db, 'chk', 'personal');
  await L.setAccountDefaultUse(db, 'card', 'business');
  await L.syncAll(db, bank({
    i1: [tx('p1', { name: 'ACME LUNCH', amount: 20, ...pfc('FOOD_AND_DRINK', 'FOOD_AND_DRINK_RESTAURANT') })],
    i2: [tx('b1', { account_id: 'card', name: 'ACME LUNCH', amount: 30 })],
  }, ACCOUNTS));
  const meals = await catId(db, 'Meals');
  const preview = await L.rulePreview(db, await master(db), 'acme', meals);
  assert.deepEqual(preview.plan.map((e) => e.transaction_id), ['b1'], 'a business rule only fills the business row');
  await L.addRule(db, 'acme', meals);
  assert.equal((await row(db, 'b1')).category_id, meals);
  assert.equal((await row(db, 'p1')).category_id, null, 'the personal row is left for you');
  await L.autoSort(db, await master(db), null);
  assert.equal((await row(db, 'p1')).category_id, null, 'Auto sort uses business categories only, and never on a personal row');
  await assert.rejects(L.setCategory(db, 'p1', meals), /business category/);
  close();
});

test('F4: a new category carries over from pending to posted within its use', async () => {
  const { db, close } = await books();
  await personalChecking(db, [tx('pend', { name: 'CAFE', amount: 8, pending: true })]);
  const dining = await catId(db, 'Dining Out');
  await L.setCategory(db, 'pend', dining);
  await L.syncAll(db, {
    sync: async (item: string) => ({ item_id: item, next_cursor: 'c2', has_more: false, accounts: ACCOUNTS[item as 'i1'] ?? [],
      added: item === 'i1' ? [tx('post', { name: 'CAFE', amount: 8, pending_transaction_id: 'pend' })] : [], modified: [], removed: [{ transaction_id: 'pend' }] }),
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api);
  const posted = await row(db, 'post');
  assert.deepEqual([posted.category_id, posted.use, posted.scope_question], [dining, 'personal', 0]);
  close();
});

test('F4: a row whose use changes keeps its category, is listed in Review, and gets a suggestion', async () => {
  const { db, close } = await books();
  await personalChecking(db, [tx('m1', { name: 'DINER', amount: 25 })]);
  await L.setUse(db, 'm1', 'business');
  await L.setCategory(db, 'm1', await catId(db, 'Meals'));
  const before = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  await L.setUse(db, 'm1', 'personal');
  const r = await row(db, 'm1');
  assert.deepEqual([r.category_id, r.scope_question], [await catId(db, 'Meals'), 1], 'never cleared on its own');
  assert.equal(scopeQuestionText(r), 'A personal transaction with a business category.');
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).scope, 1);
  assert.equal(L.scopeSuggestion(r, await L.categories(db))?.name, 'Dining Out');
  assert.ok(categoryChoices(await L.categories(db), 'personal', r.category_id).some((c) => c.name === 'Meals'), 'the picker still shows the category it has');
  assert.notDeepEqual(before.expense_cents, (await L.profitAndLoss(db, await master(db), ...DEC, NOW)).expense_cents, 'personal leaves the business P&L');
  await L.setCategory(db, 'm1', await catId(db, 'Dining Out'));
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).scope, 0);
  close();
});

// ---- upgrades ----------------------------------------------------------------------------

const P_AND_L = (p: L.Pnl) => [p.income_cents, p.expense_cents, p.net_cents];

test('F4 upgrade (Windows): ids are kept, the business P&L is identical, a legacy mixed row keeps its category and is listed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-f4-up-'));
  makeLedger(dir, { version: 5 });
  const raw = new Database(join(dir, 'foxrain.db'));
  raw.pragma(`key='${KEY}'`);
  raw.exec(`UPDATE transactions SET use = 'business', use_source = 'account', currency_state = 'confirmed_usd', currency_code = 'USD';
            INSERT INTO transactions (transaction_id, account_id, date, amount_cents, description, category_id, use, use_source, currency_state, currency_code)
              VALUES ('mix', 'a1', '2026-12-06', 1500, 'Paper at home', 2, 'personal', 'you', 'confirmed_usd', 'USD');`);
  const ids = raw.prepare('SELECT id, name FROM categories ORDER BY id').all();
  raw.close();
  // Before: read with the v5 ledger as the P&L would have run.
  const r = openLedgerSafely({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(r.status, 'ready', JSON.stringify(r));
  if ('db' in r) r.db?.close();
  const s = new Database(join(dir, 'foxrain.db'));
  s.pragma(`key='${KEY}'`);
  const db = wrap(s);
  const after = s.prepare("SELECT id, name FROM categories WHERE scope = 'business' ORDER BY id").all();
  assert.deepEqual(after, ids, 'every business category keeps its id');
  // Hand computed, as 0.11 reported it: income t1 $1,000; expenses t2 $25 (t3 is a confirmed copy; mix is personal).
  assert.deepEqual(P_AND_L(await L.profitAndLoss(db, await master(db), ...DEC, NOW)), [100000, 2500, 97500]);
  const mix = await row(db, 'mix');
  assert.deepEqual([mix.category_id, mix.category_source, mix.scope_question], [2, 'legacy', 1]);
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).scope, 1);
  assert.equal((await L.categories(db)).filter((c) => c.scope === 'personal').length, L.PERSONAL_CATEGORIES.length);
  s.close();
  rmSync(dir, { recursive: true, force: true });
});

test('F4 upgrade (iPhone path): the same ledger through SCHEMA and prepareLedger gives the same result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-f4-ios-'));
  makeLedger(dir, { version: 5 });
  const s = new Database(join(dir, 'foxrain.db'));
  s.pragma(`key='${KEY}'`);
  s.exec(`UPDATE transactions SET use = 'business', use_source = 'account', currency_state = 'confirmed_usd', currency_code = 'USD';
          INSERT INTO transactions (transaction_id, account_id, date, amount_cents, description, category_id, use, use_source, currency_state, currency_code)
            VALUES ('mix', 'a1', '2026-12-06', 1500, 'Paper at home', 2, 'personal', 'you', 'confirmed_usd', 'USD');`);
  const ids = s.prepare('SELECT id, name FROM categories ORDER BY id').all();
  const db = wrap(s);
  s.exec(L.SCHEMA);
  await L.prepareLedger(db);
  assert.equal(s.pragma('user_version', { simple: true }), 9);
  assert.deepEqual(s.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(s.prepare("SELECT id, name FROM categories WHERE scope = 'business' ORDER BY id").all(), ids);
  assert.deepEqual(P_AND_L(await L.profitAndLoss(db, await master(db), ...DEC, NOW)), [100000, 2500, 97500]);
  const mix = await row(db, 'mix');
  assert.deepEqual([mix.category_id, mix.category_source, mix.scope_question], [2, 'legacy', 1]);
  await L.addCategory(db, 'Sales', 'income', 'personal');
  await L.prepareLedger(db);
  assert.equal(s.pragma('user_version', { simple: true }), 9, 'opening again changes nothing');
  s.close();
  rmSync(dir, { recursive: true, force: true });
});
