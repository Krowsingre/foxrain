// Independent checks of the PR 31 profile audit. Helpers adapted from profiles.test.ts.
// Run in desktop with npx --no-install tsx --test test/profiles-independent.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { provisionalLines } from '../../shared/format';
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
const MOVE = (o: Partial<L.PlaidTransaction> = {}) => tx('T-out', { amount: 500, ...pfc('TRANSFER_OUT', 'TRANSFER_OUT_ACCOUNT_TRANSFER'), ...o });
const ARRIVE = (o: Partial<L.PlaidTransaction> = {}) => tx('T-in', { account_id: 'sav', amount: -500, date: '2026-12-11', ...pfc('TRANSFER_IN', 'TRANSFER_IN_ACCOUNT_TRANSFER'), ...o });
test('Control: a global rule can categorize an explicitly previewed outside match', async t => {
  const {db,personal,close} = await mixed();
  t.after(close);
  const category = await catId(db,'Supplies');
  await L.syncItem(db,bank({i1:[tx('ride',{name:'Town Cab'})]},ACCOUNTS),'i1');
  const preview = await L.rulePreview(db,await ctxOf(db,personal),'Town Cab',category);
  assert.deepEqual([preview.wins,preview.outsideProfile],[1,1]);
  assert.deepEqual(await L.saveRule(db,await ctxOf(db,personal),'Town Cab',category,preview.token),{saved:true,changed:1});
  assert.equal((await L.transactionById(db,'ride'))?.category_id,category);
});

test('P3: an intervening sync must not expand a confirmed rule beyond the preview', async t => {
  const {db,business,close} = await mixed();
  t.after(close);
  const category = await catId(db,'Supplies');
  const sync = (id: string, amount: number) => L.syncItem(db, bank({i1:[tx(id,{name:'Town Cab',amount})]},ACCOUNTS),'i1');
  await sync('ride1',10);
  const context = await ctxOf(db,business);
  const preview = await L.rulePreview(db,context,'Town Cab',category);
  assert.equal(preview.wins,1);
  await sync('ride2',20);
  assert.equal((await ctxOf(db,business)).version,context.version);
  // Changed from the audit's addRule call: the screens now save through saveRule with the preview's token.
  const changed = await L.saveRule(db,context,'Town Cab',category,preview.token);
  assert.equal(changed.saved,false);
  assert.equal(!changed.saved && changed.preview.wins,2,'The new preview shows both rows');
  const later = await L.transactionById(db,'ride2');
  console.log({preview:preview.wins,changed,later:later?.category_source});
  assert.equal(later?.category_id,null,'The unpreviewed second row was changed');
});

test('P3: a membership change between preview and Save must invalidate confirmation', async t => {
  const {db,business,close} = await mixed();
  t.after(close);
  const category = await catId(db,'Supplies');
  await L.syncItem(db,bank({i1:[tx('ride',{name:'Town Cab'})]},ACCOUNTS),'i1');
  const ctx = await ctxOf(db,business);
  const preview = await L.rulePreview(db,ctx,'Town Cab',category);
  assert.deepEqual([preview.wins,preview.outsideProfile],[1,0]);
  await L.setProfileAccount(db,business,await lid(db,'chk'),null);
  const now = await ctxOf(db,business);
  assert.notEqual(ctx.version,now.version);
  assert.equal((await L.rulePreview(db,now,'Town Cab',category)).outsideProfile,1);
  // Changed from the audit's addRule call, as above.
  const changed = await L.saveRule(db,ctx,'Town Cab',category,preview.token);
  console.log({before:ctx.version,after:now.version,changed});
  assert.equal(changed.saved,false);
  assert.equal((await L.rules(db)).length,0,'No rule was added');
  assert.equal((await L.transactionById(db,'ride'))?.category_id,null);
});

test('P2: a membership conflict is not a duplicate and each CSV risk amount reconciles', async t => {
  const {db,p,close} = await twoCopies();
  t.after(close);
  await L.setUse(db,'a1','business');
  await L.setCategory(db,'a1',await catId(db,'Supplies'));
  await L.setUse(db,'b1','personal');
  await L.setCategory(db,'b1',await personalExpense(db));
  await L.setProfileAccount(db,p,await lid(db,'A'),'business');
  await L.setProfileAccount(db,p,await lid(db,'B'),'personal');
  await L.decideAccounts(db,'A','B','same');
  const ctx = await ctxOf(db,p);
  const pnl = await L.profitAndLoss(db,ctx,...DEC,NOW);
  assert.equal(pnl.at_risk.expense_cents,2500);
  const {csv} = await L.reportCsv(db,ctx,...DEC,NOW);
  const lines = csv.split(/\r?\n/);
  const risk = lines.filter(x=>x.startsWith('"2026-12-10"')).reduce((n,x)=>n+Number(x.split(',').at(-1)!.replaceAll('"','')),0);
  const labels = provisionalLines(pnl);
  console.log({risk,labels,rows:lines.filter(x=>/duplicate expenses|2026-12-10/i.test(x))});
  assert.deepEqual([risk,labels.some(x=>/duplicate/i.test(x))],[2500,false]);
});

test('P3/P5: a transfer needs one leg matching both profile and period', async t => {
  const {db,close} = await books();
  t.after(close);
  await L.saveLinkedItem(db,'i1','Blue Bank','ins_blue');
  await L.syncAll(db,bank({i1:[MOVE({date:'2026-12-31'}),ARRIVE({date:'2027-01-02'})]},ACCOUNTS));
  const sav = await L.addProfile(db,'Savings');
  await L.setProfileAccount(db,sav,await lid(db,'sav'),'all');
  const ctx = await ctxOf(db,sav);
  const check = async (from:string,to:string) => [
    (await L.reviewCounts(db,ctx,from,to)).transfers,
    (await L.transferLinks(db,ctx,undefined,{from,to})).length
  ];
  const dec = await check(...DEC);
  const jan = await check('2027-01-01','2027-01-31');
  console.log({dec,jan});
  assert.deepEqual(jan,[1,1]);
  assert.deepEqual(dec,[0,0]);
});

// ---- Added with the fixes (PR 32 response) ----------------------------------------------

test('P3: the transaction dialog shortcut leaves out the row being edited and writes only the preview', async t => {
  const {db,business,close} = await mixed();
  t.after(close);
  const category = await catId(db,'Supplies');
  await L.syncItem(db,bank({i1:[tx('ride1',{name:'Town Cab'}),tx('ride2',{name:'Town Cab'})]},ACCOUNTS),'i1');
  const ctx = await ctxOf(db,business);
  const preview = await L.rulePreview(db,ctx,'Town Cab',category,'ride1');
  assert.equal(preview.wins,1);
  // The dialog saves the row's own category first, then the rule.
  await L.setCategory(db,'ride1',category);
  assert.deepEqual(await L.saveRule(db,ctx,'Town Cab',category,preview.token,'ride1'),{saved:true,changed:1});
  assert.equal((await L.transactionById(db,'ride2'))?.category_source,'rule');
  assert.equal((await L.transactionById(db,'ride1'))?.category_source,'you');
});

test('P3: a stale rule save writes nothing, and the new preview saves', async t => {
  const {db,business,close} = await mixed();
  t.after(close);
  const category = await catId(db,'Supplies');
  await L.syncItem(db,bank({i1:[tx('ride1',{name:'Town Cab'})]},ACCOUNTS),'i1');
  const ctx = await ctxOf(db,business);
  const first = await L.rulePreview(db,ctx,'Town Cab',category);
  await L.setCategory(db,'ride1',await catId(db,'Travel'));
  const before = await snapshot(db);
  const r = await L.saveRule(db,ctx,'Town Cab',category,first.token);
  assert.equal(r.saved,false);
  assert.equal(await snapshot(db),before);
  assert.equal((await L.rules(db)).length,0);
  assert.ok(!r.saved && r.preview.wins === 0);
  assert.deepEqual(await L.saveRule(db,ctx,'Town Cab',category,!r.saved ? r.preview.token : ''),{saved:true,changed:0});
  assert.equal((await L.rules(db)).length,1);
  // An empty token (no preview yet) is never accepted.
  assert.equal((await L.saveRule(db,ctx,'Town Cab',category,'')).saved,false);
});

test('P2: duplicate and account-choice risk get separate lines and add up to at_risk', async t => {
  const {db,p,close} = await twoCopies();
  t.after(close);
  await L.setUse(db,'a1','business');
  await L.setCategory(db,'a1',await catId(db,'Supplies'));
  await L.setProfileAccount(db,p,await lid(db,'A'),'business');
  await L.setProfileAccount(db,p,await lid(db,'B'),'personal');
  await L.decideAccounts(db,'A','B','same');
  const pnl = await L.profitAndLoss(db,await ctxOf(db,p),...DEC,NOW);
  assert.deepEqual(pnl.membership_risk,{income_cents:0,expense_cents:2500,count:1});
  assert.deepEqual(provisionalLines(pnl),['Waiting for an account choice: $0.00 income · $25.00 expenses']);
  const {csv} = await L.reportCsv(db,await ctxOf(db,p),...DEC,NOW);
  assert.match(csv,/"Possible duplicate expenses","0\.00"/);
  assert.match(csv,/"Expenses waiting for an account choice","25\.00"/);
});

// ---- Added with the PR 33 review ---------------------------------------------------------

test('P3 (PR 33 review): a match moving out of the profile needs a new confirmation', async t => {
  const {db,business,close} = await mixed();
  t.after(close);
  const personalCat = await personalExpense(db);
  await L.syncItem(db,bank({i2:[tx('cab',{account_id:'card',name:'Town Cab'})]},ACCOUNTS),'i2');
  await L.setUse(db,'cab','undecided');
  const ctx = await ctxOf(db,business);
  const preview = await L.rulePreview(db,ctx,'Town Cab',personalCat);
  assert.deepEqual([preview.wins,preview.outsideProfile],[1,0]);
  await L.setUse(db,'cab','personal');
  const now = await L.rulePreview(db,await ctxOf(db,business),'Town Cab',personalCat);
  assert.deepEqual([now.wins,now.outsideProfile],[1,1]);
  const r = await L.saveRule(db,ctx,'Town Cab',personalCat,preview.token);
  assert.equal(r.saved,false);
  assert.equal((await L.transactionById(db,'cab'))?.category_id,null);
  // Confirmed again with the new count, the global rule is saved as approved.
  assert.deepEqual(await L.saveRule(db,ctx,'Town Cab',personalCat,now.token),{saved:true,changed:1});
});

test('P3 (PR 33 review): an archived category is never assigned by a new rule', async t => {
  const {db,business,close} = await mixed();
  t.after(close);
  const supplies = await catId(db,'Supplies');
  await L.syncItem(db,bank({i1:[tx('ride',{name:'Town Cab'})]},ACCOUNTS),'i1');
  const ctx = await ctxOf(db,business);
  const preview = await L.rulePreview(db,ctx,'Town Cab',supplies);
  assert.equal(preview.wins,1);
  await L.setCategoryArchived(db,supplies,true);
  await assert.rejects(L.saveRule(db,ctx,'Town Cab',supplies,preview.token),/archived/);
  assert.equal((await L.transactionById(db,'ride'))?.category_id,null);
  assert.equal((await L.rulePreview(db,ctx,'Town Cab',supplies)).wins,0);
  assert.equal((await L.rules(db)).length,0);
});
