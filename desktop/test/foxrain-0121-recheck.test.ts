// Independent verification for PR #28. Helpers from foxrain-1c-audit.test.ts.
// From desktop: npx --no-install tsx --test test/foxrain-0121-recheck.test.ts
import * as L from '../../shared/ledger';
import { balanceLine, duplicateView, isoDate, money, parseCents } from '../../shared/format';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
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
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-audit-'));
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
async function personalPair(db: L.LedgerDb) {
  const opts = { kind: 'cash', default_use: 'personal', opening_balance_date: DEC[0] } as const;
  const a = await L.addManualAccount(db, { ...opts, name: 'Cash', opening_balance_cents: 10000 });
  const b = await L.addManualAccount(db, { ...opts, name: 'Jar', opening_balance_cents: 0 });
  const entry = { account_id: a, transfer_account_id: b, amount_cents: 2000, date: '2026-12-10',
    entry_key: 'move-1', direction: 'out', description: 'Move' } as const;
  return { a, b, entry };
}


type Pair = 'duplicate' | 'transfer' | 'refund';
async function confirmed(db: L.LedgerDb, kind: Pair) {
  const { i1: accounts } = await threeAccounts(db);
  const out = tx('out', { name: 'Travel', merchant_name: 'Store' });
  const other = kind === 'duplicate' ? { ...out, transaction_id: 'other' }
    : kind === 'transfer' ? tx('other', { account_id: 'sav', amount: -10, name: 'From Checking 1111' })
    : tx('other', { amount: -10, name: 'Store Refund', merchant_name: 'Store' });
  const sync = (page: Page) => L.syncItem(db, bank({ i1: { accounts, ...page } }), 'i1');
  await sync({added:[out, other]});
  await L.addRule(db, 'Travel', await catId(db, 'Travel'));
  if (kind === 'duplicate') {
    await L.setCategory(db, 'other', await catId(db, 'Travel'));
    await L.decideDuplicate(db, 'other', 'confirm');
  } else if (kind === 'transfer') {
    await L.decideTransfer(db, (await L.transferLinks(db, await master(db)))[0].id, 'confirm');
  } else {
    await L.findRefunds(db);
    await L.decideRefund(db, (await L.refundLinks(db, await master(db)))[0].id, 'confirm');
  }
  return {out,other,sync};
}
for (const kind of ['duplicate','transfer','refund'] as const) {
  for (const side of ['out','other'] as const) {
    test('B1: ' + kind + ' correction on ' + side + ' and restoration to USD', async t => {
      const {db,close} = await books();
      t.after(close);
      const pair = await confirmed(db, kind);
      const original = pair[side];
      await pair.sync({ modified: [{ ...original, iso_currency_code:'EUR' }] });
      const counts = await L.reviewCounts(db, await master(db), ...DEC);
      assert.equal(counts[kind === 'duplicate' ? 'duplicates' : kind === 'refund' ? 'refunds' : 'transfers'],1);
      const report = await pnl(db);
      assert.equal(report.provisional,true);
      assert.ok(report.expense_cents >= 0);
      if (kind === 'duplicate' && side === 'out') assert.equal(report.at_risk.expense_cents,1000);
      if (kind === 'transfer') await assert.rejects(L.decideTransfer(db,(await L.transferLinks(db, await master(db)))[0].id,'confirm'));
      if (kind === 'refund') await assert.rejects(L.decideRefund(db,(await L.refundLinks(db, await master(db)))[0].id,'confirm'));
      await pair.sync({ modified:[original] });
      if (kind === 'duplicate') await L.decideDuplicate(db,'other','confirm');
      if (kind === 'transfer') await L.decideTransfer(db,(await L.transferLinks(db, await master(db)))[0].id,'confirm');
      if (kind === 'refund') await L.decideRefund(db,(await L.refundLinks(db, await master(db)))[0].id,'confirm');
      assert.equal((await pnl(db)).expense_cents,kind === 'duplicate' ? 1000 : 0);
      assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).total,0);
    });
  }
}

test('B1: no false success when confirming a reopened USD/EUR duplicate', async t => {
  const {db,close} = await books();
  t.after(close);
  const {out,sync} = await confirmed(db,'duplicate');
  await sync({modified:[{...out,iso_currency_code:'EUR'}]});
  const row = (await L.transactionById(db,'other'))!;
  assert.equal(row.decision_state,'needs_review');
  const action = duplicateView(row)?.actions.find(x => x.action==='confirm');
  if (!action) return;
  const history = () => db.all("SELECT id, state, superseded_at FROM duplicate_decisions WHERE transaction_id='other'");
  const prior = await history();
  let succeeded = false;
  try { await L.decideDuplicate(db,'other',action.action); succeeded=true; } catch {}
  const after = await history();
  const next = (await L.transactionById(db,'other'))!;
  console.log('B1 duplicate retry', {succeeded, feedback:action.done, state:next.decision_state,
    decisions:[prior.length,after.length], open:(await L.reviewCounts(db, await master(db), ...DEC)).duplicates});
  assert.ok(!succeeded || next.decision_state !== 'needs_review', 'success returned with the same unresolved pair');
  if (!succeeded) assert.deepEqual(after,prior);
});

test('B2: a legacy selection changed after preview is refused without superseding history', async t => {
  const {db,close} = await books();
  t.after(close);
  const {i1: accounts} = await threeAccounts(db);
  const a = tx('a',{name:'Taxi'}), b = tx('b',{name:'Taxi'});
  const sync = (page: Page) => L.syncItem(db,bank({i1:{accounts,...page}}),'i1');
  await sync({added:[a,b]});
  await db.run("INSERT INTO duplicate_decisions (transaction_id, verdict, source) VALUES ('b','copy','legacy')");
  assert.equal((await L.duplicateCandidates(db,'b'))[0].transaction_id,'a');
  await sync({modified:[{...a,iso_currency_code:'EUR'}]});
  await assert.rejects(L.confirmLegacyDecision(db,'b','a'));
  assert.ok(await db.get("SELECT 1 FROM duplicate_decisions WHERE source='legacy' AND superseded_at IS NULL"));
  await L.confirmLegacyDecision(db,'b',null);
  assert.ok(await db.get("SELECT 1 FROM duplicate_decisions WHERE source='you' AND other_transaction_id IS NULL AND superseded_at IS NULL"));
});

test('C1: malformed grouping refused, exact cents retained', () => {
  for (const v of ['1,,000','1,00.00','1 2','1,2,3','1.000,50','1.1.1','-12-']) assert.equal(parseCents(v),null);
  assert.deepEqual(['0.01','-0.01','1,000.05','-$1,234.56'].map(parseCents),[1,-1,100005,-123456]);
});
test('C2: either manual deletion retains exactly one survivor across preparation', async t => {
  for (const side of ['out','in'] as const) {
    const {db,close} = await books();
    t.after(close);
    const {entry} = await personalPair(db);
    await L.addManualEntry(db,entry);
    const [pair] = await L.transferLinks(db, await master(db), ['confirmed']);
    await L.deleteManualEntry(db,pair[side]!.transaction_id);
    await L.prepareLedger(db);
    const [link] = await L.transferLinks(db, await master(db));
    assert.equal(link.evidence,'entered');
    assert.equal(link.in,null);
    assert.equal(link.out.amount_cents,side === 'out' ? -2000 : 2000);
    await assert.rejects(L.decideTransfer(db,link.id,'confirm'));
    await L.decideTransfer(db,link.id,'reject');
    assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).transfers,0);
  }
});
test('C3: a database error during confirmation rolls back all rows and allows a clean retry', async t => {
  const {db,close} = await books();
  t.after(close);
  const {entry} = await personalPair(db);
  await db.exec("CREATE TRIGGER stop_confirm BEFORE UPDATE OF status ON transfer_links WHEN NEW.status='confirmed' BEGIN SELECT RAISE(ABORT,'fault at confirm'); END");
  await assert.rejects(L.addManualEntry(db,entry), /fault at confirm/);
  assert.equal(await db.get('SELECT 1 FROM transfer_links'),null);
  assert.equal(await db.get('SELECT 1 FROM transactions'),null);
  await db.exec('DROP TRIGGER stop_confirm');
  await L.addManualEntry(db,entry);
  assert.equal((await L.transferLinks(db, await master(db), ['confirmed'])).length,1);
});
test('C4: concurrent save and remove in each queue order', async t => {
  for (const saveFirst of [true,false]) {
    const {db,close} = await books();
    t.after(close);
    const {a,entry} = await personalPair(db);
    const save = () => L.addManualEntry(db,entry);
    const remove = () => L.removeManualAccount(db,a);
    const results = await Promise.allSettled(saveFirst ? [save(),remove()] : [remove(),save()]);
    assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
    assert.equal((await L.manualAccounts(db)).reduce((n,x)=>n+x.transactions,0),saveFirst?2:0);
    assert.equal((await L.transferLinks(db, await master(db), ['confirmed'])).length,saveFirst?1:0);
  }
});
test('C5: identity guard works in both argument orders without writing a decision', async t => {
  const {db,close} = await books();
  t.after(close);
  await threeAccounts(db);
  const {a} = await personalPair(db);
  await assert.rejects(L.decideAccounts(db,a,'chk','same'));
  await assert.rejects(L.decideAccounts(db,'chk',a,'same'));
  assert.equal(await db.get('SELECT 1 FROM account_identity_decisions'),null);
});
test('C6: local date at both ends of the day', () => {
  for (const d of [new Date(2026,11,31,0,1),new Date(2026,11,31,23,59)]) assert.equal(isoDate(d),'2026-12-31');
});
test('C7: manual EUR opening balance and transaction preview retain their currency', async t => {
  const {db,close} = await books();
  t.after(close);
  const account_id = await L.addManualAccount(db,{ name:'Cash',kind:'cash',currency_code:'EUR',opening_balance_cents:50000,opening_balance_date:DEC[0],default_use:'personal' });
  await L.addManualEntry(db,{account_id,entry_key:'taxi',direction:'out',amount_cents:500,date:DEC[0],description:'Taxi'});
  const [a] = await L.manualAccounts(db);
  assert.equal(money(a.balance_cents!,a.currency_code),'495.00 EUR');
  const preview = await L.useReviewPreview(db,{account_id,from:DEC[0],to:DEC[1],target:'business'});
  assert.equal(preview.will_change,1);
  console.log('EUR manual review',preview.groups);
  // A count-only preview that omits amounts is also safe.
  if (preview.groups.some(g => g.money_out_cents > 0)) {
    assert.ok(JSON.stringify(preview.groups).includes('EUR'), 'no EUR marker in the preview groups used by both apps');
  }
});
test('C7: mixed currencies stay separate in Review past transactions', async t => {
  const {db,close} = await books();
  t.after(close);
  const {i1:accounts} = await threeAccounts(db);
  const usd=tx('usd',{amount:10}), eur=tx('eur',{amount:20,iso_currency_code:'EUR'});
  const sync = (page:Page) => L.syncItem(db,bank({i1:{accounts,...page}}),'i1');
  await sync({added:[usd,eur]});
  const req = {account_id:'chk',from:DEC[0],to:DEC[1],target:'personal'} as const;
  const p = await L.useReviewPreview(db,req);
  console.log('USD and EUR preview',p.groups);
  assert.ok(!p.groups.some(g=>g.money_out_cents===3000),'USD 10 and EUR 20 added together');
});
test('C7: currency-only changes invalidate the amounts shown in a use review', async t => {
  const {db,close} = await books();
  t.after(close);
  const {i1:accounts} = await threeAccounts(db);
  const usd=tx('usd',{amount:10});
  const sync = (page:Page) => L.syncItem(db,bank({i1:{accounts,...page}}),'i1');
  await sync({added:[usd]});
  const req = {account_id:'chk',from:DEC[0],to:DEC[1],target:'personal'} as const;
  const p = await L.useReviewPreview(db,req);
  await sync({modified:[{...usd,iso_currency_code:'EUR'}]});
  assert.equal((await L.transactionById(db,'usd'))!.currency_code,'EUR');
  const before = (await L.transactionById(db,'usd'))!.use;
  const receipt = await L.applyUseReview(db,{...req,token:p.token}).catch(() => null);
  const after = (await L.transactionById(db,'usd'))!.use;
  console.log('Currency changed while preview open', {before,after,changed:receipt?.changed});
  assert.equal(after,before,'A stale money preview changed the transaction');
  assert.ok(!receipt || receipt.changed === 0);
});
test('C7: bank balances and available amounts never label EUR with a dollar sign', async t => {
  const {db,close} = await books();
  t.after(close);
  await threeAccounts(db);
  const a = acct('chk',{balances:{current:500,available:450,iso_currency_code:'EUR'}});
  await L.syncItem(db,bank({i1:{accounts:[a]}}),'i1');
  const b = await L.latestBalance(db,'chk');
  assert.equal(b?.currency_code,'EUR');
  const label=balanceLine(b)!;
  console.log('balance line',label);
  assert.ok(label.includes('EUR') && !label.includes('$'));
});
