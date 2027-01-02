// Regression tests for the code audit of R1 and Phase 1A (1 January 2027,
// docs/audits/2027-01-01-r1-1a-code-audit-response.md). One block per finding,
// each replaying the auditor's reproduction. Run from desktop/: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { openLedgerSafely } from '../src/main/safe-upgrade';
import { MIGRATIONS } from '../src/main/migrations';
import { checkSetup } from '../src/main/server-settings';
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
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-fix-'));
  const s = new Database(join(dir, 'test.db'));
  s.pragma("key='test'");
  s.exec(L.SCHEMA);
  // Written before 1B: new links count as business here, as they did then.
  s.exec("CREATE TEMP TRIGGER test_business_default AFTER INSERT ON accounts BEGIN UPDATE accounts SET default_use = 'business' WHERE account_id = NEW.account_id; END");
  const db = wrap(s);
  await L.prepareLedger(db);
  return { db, close: () => (s.close(), rmSync(dir, { recursive: true, force: true })) };
}

const acct = (id: string, o: Partial<L.PlaidAccount> = {}): L.PlaidAccount => ({ account_id: id, name: 'Card', mask: '0916', type: 'credit', subtype: null, balances: { current: 0 }, ...o });
const tx = (id: string, o: Partial<L.PlaidTransaction> = {}): L.PlaidTransaction => ({
  transaction_id: id, account_id: 'a1', date: '2026-12-01', amount: 50, merchant_name: 'Shop', name: 'Shop', pending: false, iso_currency_code: 'USD', ...o,
});
const page = (o: Partial<L.SyncResult> & { next_cursor: string }): L.SyncResult =>
  ({ item_id: 'i1', has_more: false, accounts: [acct('a1')], added: [], modified: [], removed: [], ...o });
const catId = async (db: L.LedgerDb, name: string) => (await L.categories(db)).find((c) => c.name === name)!.id;
const DEC = ['2026-12-01', '2026-12-31'] as const;
const NOW = new Date();
const cursorOf = async (db: L.LedgerDb) => (await db.get<{ c: string }>("SELECT sync_cursor AS c FROM bank_items WHERE item_id = 'i1'"))!.c;

/**
 * The auditor's bank: since "old" it reports the $50 charge as removed; a fresh
 * download (no cursor) has no current transactions; nothing changes after "new".
 */
function removingBank(o: { failFresh?: boolean; partial?: boolean } = {}) {
  const asked: (string | null)[] = [];
  const a = {
    sync: async (_item: string, cursor: string | null) => {
      asked.push(cursor);
      if (cursor === null) {
        if (o.failFresh) throw new Error('offline');
        return page({ next_cursor: 'new' });
      }
      if (cursor === 'page2') throw new Error('connection reset');
      if (cursor === 'old') return page({ next_cursor: 'new', removed: [{ transaction_id: 't1' }] });
      return page({ next_cursor: cursor });
    },
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api;
  if (o.partial) {
    a.sync = async (_item: string, cursor: string | null) => {
      asked.push(cursor);
      if (cursor === null) return page({ next_cursor: 'page2', has_more: true });
      if (cursor === 'page2') throw new Error('connection reset');
      if (cursor === 'old') return page({ next_cursor: 'new', removed: [{ transaction_id: 't1' }] });
      return page({ next_cursor: cursor });
    };
  }
  return { api: a, asked };
}

async function fiftyDollarCharge() {
  const b = await books();
  await L.saveLinkedItem(b.db, 'i1', 'Blue');
  const first = { sync: async () => page({ next_cursor: 'old', added: [tx('t1')] }), removeItem: async () => ({ ok: true }) } as unknown as L.Api;
  await L.syncItem(b.db, first, 'i1');
  await L.setCategory(b.db, 't1', await catId(b.db, 'Supplies'));
  // Auto sort only refreshes banks with no bank categories, which this one has none of.
  return b;
}

// ---- finding 1: Auto sort and an unprocessed removal ------------------------------------------

test('finding 1: normal sync removes the cancelled $50 charge', async () => {
  const { db, close } = await fiftyDollarCharge();
  const { api } = removingBank();
  await L.syncBank(db, api, 'i1');
  assert.equal((await L.profitAndLoss(db, await master(db), ...DEC, NOW)).expense_cents, 0);
  close();
});

test('finding 1: Auto sort first, then sync, also removes it; Auto sort leaves the sync position alone', async () => {
  const { db, close } = await fiftyDollarCharge();
  const { api, asked } = removingBank();
  await L.autoSort(db, await master(db), api);
  assert.equal(await cursorOf(db), 'old', 'Auto sort must not move the sync position');
  assert.equal((await L.profitAndLoss(db, await master(db), ...DEC, NOW)).expense_cents, 5000, 'Auto sort deletes nothing on its own');
  await L.autoSort(db, await master(db), api); // a retry changes nothing either
  assert.equal(await cursorOf(db), 'old');
  await L.syncBank(db, api, 'i1');
  assert.deepEqual(asked, [null, null, 'old']);
  assert.equal((await L.profitAndLoss(db, await master(db), ...DEC, NOW)).expense_cents, 0);
  close();
});

test('finding 1: a failed or partial category download changes nothing; the next sync still removes the charge', async () => {
  for (const o of [{ failFresh: true }, { partial: true }]) {
    const { db, close } = await fiftyDollarCharge();
    const { api } = removingBank(o);
    const r = await L.autoSort(db, await master(db), api);
    assert.equal(r.refresh, 'failed', JSON.stringify(o));
    assert.equal(await cursorOf(db), 'old');
    await L.syncBank(db, api, 'i1');
    assert.equal((await L.profitAndLoss(db, await master(db), ...DEC, NOW)).expense_cents, 0, JSON.stringify(o));
    close();
  }
});

test('finding 1: the category download only fills bank categories on rows already in the books', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, { sync: async () => page({ next_cursor: 'old', added: [tx('t1')] }), removeItem: async () => ({}) } as unknown as L.Api, 'i1');
  const fresh = {
    sync: async () => page({
      next_cursor: 'new',
      added: [tx('t1', { personal_finance_category: { primary: 'TRAVEL', detailed: 'TRAVEL_FLIGHTS' } }), tx('t9', { amount: 7 })],
    }),
    removeItem: async () => ({}),
  } as unknown as L.Api;
  assert.equal(await L.refreshBankCategories(db, fresh, 'i1'), 1);
  assert.equal((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions'))!.n, 1, 'no rows added');
  assert.equal((await L.transactionById(db, 't1')) && (await db.get<{ d: string }>("SELECT plaid_detailed AS d FROM transactions WHERE transaction_id = 't1'"))!.d, 'TRAVEL_FLIGHTS');
  assert.equal(await cursorOf(db), 'old');
  close();
});

test('finding 1: removal of a kept row whose copy you confirmed: the copy enters orphan review once, amount at risk', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, { sync: async () => page({ next_cursor: 'old', added: [tx('k1'), tx('k2')] }), removeItem: async () => ({}) } as unknown as L.Api, 'i1');
  await L.setCategory(db, 'k1', await catId(db, 'Supplies'));
  await L.setCategory(db, 'k2', await catId(db, 'Supplies'));
  await L.decideDuplicate(db, 'k2', 'confirm');
  const bank = {
    sync: async (_i: string, c: string | null) => c === null ? page({ next_cursor: 'new' })
      : c === 'old' ? page({ next_cursor: 'new', removed: [{ transaction_id: 'k1' }] }) : page({ next_cursor: c }),
    removeItem: async () => ({}),
  } as unknown as L.Api;
  await L.autoSort(db, await master(db), bank);
  await L.syncBank(db, bank, 'i1');
  await L.syncBank(db, bank, 'i1');
  const p = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  assert.equal(p.expense_cents, 0);
  assert.equal(p.at_risk.expense_cents, 5000);
  assert.equal(p.provisional_reasons.orphaned_duplicates, 1);
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).duplicates, 1);
  close();
});

// ---- finding 5 and 6: local sorting first, and an honest count --------------------------------

test('finding 5: local rules are saved while the bank download is still pending', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, { sync: async () => page({ next_cursor: 'old', added: [tx('t1', { name: 'Paper Co', merchant_name: 'Paper Co' })] }), removeItem: async () => ({}) } as unknown as L.Api, 'i1');
  await L.addRule(db, 'paper', await catId(db, 'Supplies'));
  await db.run("UPDATE transactions SET category_id = NULL, category_source = NULL");
  let release!: () => void;
  const stalled = {
    sync: () => new Promise<L.SyncResult>((resolve) => { release = () => resolve(page({ next_cursor: 'new' })); }),
    removeItem: async () => ({}),
  } as unknown as L.Api;
  const run = L.autoSort(db, await master(db), stalled);
  for (let i = 0; i < 50 && !release; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(release, 'the download started');
  const row = await db.get<{ c: number | null }>("SELECT category_id AS c FROM transactions WHERE transaction_id = 't1'");
  assert.equal(row!.c, await catId(db, 'Supplies'), 'the rule result is visible while the bank is still answering');
  release();
  assert.equal((await run).sorted, 1);
  close();
});

test('finding 5: a download that never answers is given up on; local results stay', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, { sync: async () => page({ next_cursor: 'old', added: [tx('t1')] }), removeItem: async () => ({}) } as unknown as L.Api, 'i1');
  const never = { sync: () => new Promise<L.SyncResult>(() => undefined), removeItem: async () => ({}) } as unknown as L.Api;
  await assert.rejects(L.refreshBankCategories(db, never, 'i1', 30), /took too long/);
  close();
});

test('finding 6: one rule fill is one sorted, however many rows the bank has', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue');
  await L.syncItem(db, { sync: async () => page({ next_cursor: 'old', added: [tx('t1', { name: 'Paper Co', merchant_name: 'Paper Co' })] }), removeItem: async () => ({}) } as unknown as L.Api, 'i1');
  await L.addRule(db, 'paper', await catId(db, 'Supplies'));
  await db.run('UPDATE transactions SET category_id = NULL, category_source = NULL');
  const twoNew = { sync: async () => page({ next_cursor: 'new', added: [tx('u1', { amount: 3, name: 'Zed' }), tx('u2', { amount: 4, name: 'Zed' })] }), removeItem: async () => ({}) } as unknown as L.Api;
  const r = await L.autoSort(db, await master(db), twoNew);
  assert.equal(r.sorted, 1);
  assert.equal(L.autoSortText(r), '1 transaction sorted');
  close();
});

// ---- finding 2: a changed duplicate never disappears silently --------------------------------

async function confirmedPair() {
  const b = await books();
  await L.saveLinkedItem(b.db, 'i1', 'Blue');
  await L.syncItem(b.db, { sync: async () => page({ next_cursor: 'c', added: [tx('A'), tx('B')] }), removeItem: async () => ({}) } as unknown as L.Api, 'i1');
  const supplies = await catId(b.db, 'Supplies');
  await L.setCategory(b.db, 'A', supplies);
  await L.setCategory(b.db, 'B', supplies);
  await L.decideDuplicate(b.db, 'B', 'confirm');
  const modify = (o: Partial<L.PlaidTransaction>) => L.syncItem(b.db,
    { sync: async () => page({ next_cursor: 'c', modified: [tx('B', o)] }), removeItem: async () => ({}) } as unknown as L.Api, 'i1');
  return { ...b, modify };
}
const decision = (db: L.LedgerDb, id: string) =>
  db.get<{ state: string; other: string | null }>('SELECT state, other_transaction_id AS other FROM duplicate_decisions WHERE transaction_id = ? AND superseded_at IS NULL', id);

test('finding 2: the copy moved to January goes to Review, with $50 at risk and January provisional', async () => {
  const { db, close, modify } = await confirmedPair();
  await modify({ date: '2027-01-01' });
  assert.equal((await decision(db, 'B'))!.state, 'needs_review');
  const jan = await L.profitAndLoss(db, await master(db), '2027-01-01', '2027-01-31', NOW);
  assert.equal(jan.expense_cents, 0);
  assert.equal(jan.at_risk.expense_cents, 5000);
  assert.equal(jan.provisional, true);
  assert.equal((await L.reviewCounts(db, await master(db), '2027-01-01', '2027-01-31')).duplicates, 1);
  close();
});

test('finding 2: each matcher field on its own sends the decision back to Review', async () => {
  for (const o of [{ date: '2026-12-02' }, { merchant_name: 'Shop 2' }, { name: 'Shop changed' }, { amount: 51 }, { pending: true }]) {
    const { db, close, modify } = await confirmedPair();
    await modify(o);
    assert.equal((await decision(db, 'B'))!.state, 'needs_review', JSON.stringify(o));
    close();
  }
});

test('finding 2: confirming again keeps the original counterpart and stays decided', async () => {
  const { db, close, modify } = await confirmedPair();
  await modify({ date: '2027-01-01' });
  // A new row now looks like B's twin; the decision must not move to it.
  await L.syncItem(db, { sync: async () => page({ next_cursor: 'c', added: [tx('C', { date: '2027-01-01' })] }), removeItem: async () => ({}) } as unknown as L.Api, 'i1');
  // The comparison both apps show is against the row the decision names (Codex review on PR 21).
  const b = (await L.transactionById(db, 'B'))!;
  assert.equal(b.decision_other, 'A');
  await L.decideDuplicate(db, 'B', 'confirm');
  assert.deepEqual(await decision(db, 'B'), { state: 'active', other: 'A' });
  await L.markDuplicates(db);
  assert.deepEqual(await decision(db, 'B'), { state: 'active', other: 'A' }, 'no loop back to Review');
  close();
});

// ---- finding 3: the first Windows report after the upgrade -----------------------------------

/** The money in a report (bank freshness changes with the sync itself). */
const money = (p: L.Pnl) => ({ income: p.income, expenses: p.expenses, at_risk: p.at_risk, including: p.including_at_risk, uncategorized: p.uncategorized, excluded: p.excluded });

test('finding 3: after the Windows upgrade the first report already matches the one after an empty sync', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-fix-up-'));
  makeLedger(dir, { version: 2 });
  const raw = new Database(join(dir, 'foxrain.db'));
  raw.pragma(`key='${KEY}'`);
  // Two banks, same card name and last 4, a distinct $50 on each; the old matcher flagged one.
  raw.exec(`
    DELETE FROM transactions;
    INSERT INTO bank_items (item_id, institution_name) VALUES ('i2', 'Green');
    INSERT INTO accounts (account_id, item_id, name, mask) VALUES ('g1', 'i2', 'Checking', '1234');
    INSERT INTO transactions (transaction_id, account_id, date, amount_cents, description, category_id, duplicate_of)
      VALUES ('x1', 'a1', '2026-12-05', 5000, 'Paper', 2, NULL), ('x2', 'g1', '2026-12-05', 5000, 'Paper', 2, 'x1');
  `);
  raw.close();
  const r = openLedgerSafely({ dir, key: KEY, migrations: MIGRATIONS });
  assert.equal(r.status, 'ready');
  const s = (r as { db: Database.Database }).db;
  const db = wrap(s);
  assert.equal(await L.rebuildSuggestions(db), true, 'the upgrade leaves the rebuild for the first writable open');
  // As after the 1B currency check (these rows came from Plaid in USD).
  await db.run("UPDATE transactions SET currency_state = 'confirmed_usd', currency_code = 'USD'");
  const first = await L.profitAndLoss(db, await master(db), ...DEC, NOW);
  assert.deepEqual([first.expense_cents, first.at_risk.expense_cents], [10000, 0]);
  const csv = await L.reportCsv(db, await master(db), ...DEC, NOW);
  const days = await L.dailyTotals(db, await master(db), ...DEC);
  // An empty sync changes nothing.
  await L.syncItem(db, { sync: async () => page({ next_cursor: 'c', accounts: [acct('a1', { name: 'Checking', mask: '1234' })] }), removeItem: async () => ({}) } as unknown as L.Api, 'i1');
  assert.deepEqual(money(await L.profitAndLoss(db, await master(db), ...DEC, NOW)), money(first));
  assert.deepEqual(await L.dailyTotals(db, await master(db), ...DEC), days);
  const rows = (c: string) => c.split('\r\n').filter((l) => !l.startsWith('"Open: Banks'));
  assert.deepEqual(rows((await L.reportCsv(db, await master(db), ...DEC, NOW)).csv), rows(csv.csv));
  assert.equal(await L.transactionCount(db, await master(db), { ...{ from: DEC[0], to: DEC[1] }, reportOnly: true }), 2);
  assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).duplicates, 0);
  assert.equal(await L.rebuildSuggestions(db), false, 'runs once');
  s.close();
  // A cold restart keeps the same answer.
  const again = openLedgerSafely({ dir, key: KEY, migrations: MIGRATIONS });
  const db2 = wrap((again as { db: Database.Database }).db);
  assert.equal(await L.rebuildSuggestions(db2), false);
  assert.deepEqual(money(await L.profitAndLoss(db2, await master(db2), ...DEC, NOW)), money(first));
  (again as { db: Database.Database }).db.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---- finding 4: a third link never overrides Different accounts ------------------------------

async function threeLinks() {
  const b = await books();
  for (const i of ['i1', 'i2', 'i3']) await L.saveLinkedItem(b.db, i, 'Blue Bank', 'ins_blue');
  const a = {
    sync: async (item: string) => page({ item_id: item, next_cursor: 'c', accounts: [acct(item === 'i1' ? 'A' : item === 'i2' ? 'B' : 'C')] }),
    removeItem: async () => ({}),
  } as unknown as L.Api;
  await L.syncAll(b.db, a);
  return b;
}
const group = async (db: L.LedgerDb, id: string) => (await db.get<{ g: number }>('SELECT ledger_account_id AS g FROM accounts WHERE account_id = ?', id))!.g;
const pairs = async (db: L.LedgerDb) => (await L.accountSuggestions(db)).map((s) => `${s.a.account_id}-${s.b.account_id}`);

test('finding 4: A≠B then A=C: B–C is not offered, and Same for B and C is refused', async () => {
  const { db, close } = await threeLinks();
  await L.decideAccounts(db, 'A', 'B', 'different');
  await L.decideAccounts(db, 'A', 'C', 'same');
  assert.deepEqual(await pairs(db), []);
  await assert.rejects(L.decideAccounts(db, 'B', 'C', 'same'), /different/);
  assert.notEqual(await group(db, 'B'), await group(db, 'A'));
  close();
});

test('finding 4: A=C then A≠B: B–C is not offered either', async () => {
  const { db, close } = await threeLinks();
  await L.decideAccounts(db, 'A', 'C', 'same');
  await L.decideAccounts(db, 'A', 'B', 'different');
  assert.deepEqual(await pairs(db), []);
  await assert.rejects(L.decideAccounts(db, 'C', 'B', 'same'), /different/);
  close();
});

test('finding 4: a persistent id that arrives later never joins accounts you said are different', async () => {
  const { db, close } = await threeLinks();
  await L.decideAccounts(db, 'A', 'B', 'different');
  const withPid = {
    sync: async (item: string) => page({ item_id: item, next_cursor: 'c',
      accounts: [acct(item === 'i1' ? 'A' : item === 'i2' ? 'B' : 'C', { persistent_account_id: 'P' })] }),
    removeItem: async () => ({}),
  } as unknown as L.Api;
  await L.syncAll(db, withPid);
  await L.syncAll(db, withPid);
  assert.notEqual(await group(db, 'A'), await group(db, 'B'));
  close();
});

// ---- finding 7: server setup can't get stuck --------------------------------------------------

test('finding 7: setup refuses a blank token or address and trims what it saves', () => {
  assert.throws(() => checkSetup('https://x.workers.dev', '   '), /app token/);
  assert.throws(() => checkSetup('  ', 'tok'), /server address/);
  assert.throws(() => checkSetup('not a url', 'tok'), /https/);
  assert.throws(() => checkSetup('http://x.example', 'tok'), /https/);
  assert.deepEqual(checkSetup('  https://x.workers.dev/path ', '  tok  '), { origin: 'https://x.workers.dev', token: 'tok' });
});

// ---- finding 8: one-to-one comparison counts ----------------------------------------------------

test('finding 8: two identical rows on each side are two matches, not four', async () => {
  const { db, close } = await books();
  await L.saveLinkedItem(db, 'i1', 'Blue Bank', 'ins_blue');
  await L.saveLinkedItem(db, 'i2', 'Blue Bank', 'ins_blue');
  const a = {
    sync: async (item: string) => item === 'i1'
      ? page({ next_cursor: 'c', accounts: [acct('A')], added: [tx('a1x', { account_id: 'A' }), tx('a2x', { account_id: 'A' })] })
      : page({ item_id: 'i2', next_cursor: 'c', accounts: [acct('B')], added: [tx('b1x', { account_id: 'B' }), tx('b2x', { account_id: 'B' }), tx('b3x', { account_id: 'B', amount: 9 })] }),
    removeItem: async () => ({}),
  } as unknown as L.Api;
  await L.syncAll(db, a);
  const [s] = await L.accountSuggestions(db);
  assert.equal(s.matching_rows, 2);
  close();
});
