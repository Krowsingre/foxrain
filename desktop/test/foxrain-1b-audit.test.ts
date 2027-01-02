// Foxrain 0.10.0, reviewed at db15db8. Place in desktop/test/.
// In the repository: the A5 and A6 calls pass the preview token the A5 fix requires, and an A5 control was added.
// From desktop: npx --no-install tsx --test test/foxrain-1b-audit.test.ts
// Assertions describe desired safeguards. Red tests reproduce the current defects.
// Synthetic data only. Each test owns one in-memory database.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { master, accountsCtx } from './profile-ctx';

const range = { account_id: 'a', from: '2026-12-01', to: '2026-12-31' };
type T = L.PlaidTransaction;
function entry(id: string, amount: number, more: Partial<T> = {}): T {
  return { transaction_id: id, account_id: 'a', amount, iso_currency_code: 'USD',
    merchant_name: null, name: id, date: '2026-12-08', pending: false, ...more };
}
async function setup(t: TestContext) {
  const s = new Database(':memory:');
  t.after(() => { s.close(); });
  const db: L.LedgerDb = {
    exec: async sql => { s.exec(sql); },
    run: async (sql, ...params) => { s.prepare(sql).run(...params); },
    get: async <R,>(sql: string, ...params: L.SqlValue[]) => (s.prepare(sql).get(...params) as R | undefined) ?? null,
    all: async <R,>(sql: string, ...params: L.SqlValue[]) => s.prepare(sql).all(...params) as R[],
    transaction: async fn => {
      s.exec('BEGIN');
      try { await fn(); s.exec('COMMIT'); }
      catch (e) { s.exec('ROLLBACK'); throw e; }
    },
  };
  s.exec(L.SCHEMA);
  await L.prepareLedger(db);
  await L.saveLinkedItem(db, 'test', 'Test bank');
  const accounts = ['a','b'].map((account_id, i) => ({
    account_id, name: i ? 'Savings' : 'Checking', mask: i ? '2222' : '1111',
    type: 'depository', subtype: null, balances: { current: 0 },
  }));
  function page(added: T[] = [], modified: T[] = [], removed: string[] = []) {
    return { item_id: 'test', accounts, added, modified, removed: removed.map(transaction_id => ({ transaction_id })),
      next_cursor: 'next', has_more: false };
  }
  const sync = (added: T[] = [], modified: T[] = [], removed: string[] = []) =>
    L.syncItem(db, { sync: async () => page(added, modified, removed) } as unknown as L.Api, 'test');
  await sync();
  for (const account of accounts) await L.setAccountDefaultUse(db, account.account_id, 'business');
  const cats = await L.categories(db);
  const supplies = cats.find(x => x.name === 'Supplies')!.id;
  const totals = async () => L.profitAndLoss(db, await master(db), range.from, range.to);
  const read = (id: string) => L.transactionById(db,id);
  return {db, page, sync, supplies, totals, read};
}

test('Control: a valid equal transfer can be confirmed', async t => {
  const {db,sync} = await setup(t);
  await sync([entry('o',75,{name:'To Savings 2222'}),entry('i',-75,{account_id:'b'})]);
  const [pair] = await L.transferLinks(db, await master(db));
  await L.decideTransfer(db,pair.id,'confirm');
  assert.equal((await L.transferLinks(db, await master(db), ['confirmed'])).length,1);
});

test('A1: an older Auto sort response cannot restore USD after a newer bank correction', async t => {
  const {db,page,sync,supplies,totals} = await setup(t);
  const original = entry('x',95);
  await sync([original]);
  await L.setCategory(db,'x',supplies);
  let resume!: () => void;
  let started!: () => void;
  const paused = new Promise<void>(resolve => { resume=resolve; });
  const began = new Promise<void>(resolve => { started=resolve; });
  const job = L.autoSort(db, await master(db), {sync:async()=>{ started(); await paused; return page([original]); }} as unknown as L.Api);
  await began;
  try { await sync([],[entry('x',100,{iso_currency_code:'EUR'})]); }
  finally { resume(); await job; }
  assert.equal((await totals()).expense_cents,0);
  assert.equal((await L.transactionById(db,'x'))?.currency_code,'EUR');
});

test('A2: a changed amount cannot be reconfirmed as a balanced transfer', async t => {
  const {db,sync} = await setup(t);
  const incoming = entry('i',-75,{account_id:'b'});
  await sync([entry('o',75,{name:'To Savings 2222'}),incoming]);
  const [pair] = await L.transferLinks(db, await master(db));
  await L.decideTransfer(db,pair.id,'confirm');
  await sync([],[{...incoming,amount:-70}]);
  assert.equal((await L.transferLinks(db, await master(db)))[0]?.status,'needs_review');
  await assert.rejects(L.decideTransfer(db,pair.id,'confirm'));
});

test('A2: editing one category cannot leave a confirmed one-sided transfer', async t => {
  const {db,sync,supplies,totals} = await setup(t);
  await sync([entry('o',75,{name:'To Savings 2222'}),entry('i',-75,{account_id:'b'})]);
  const [pair] = await L.transferLinks(db, await master(db));
  await L.decideTransfer(db,pair.id,'confirm');
  try { await L.setCategory(db,'o',supplies); } catch { /* refusing a direct edit is also safe */ }
  const confirmed = (await L.transferLinks(db, await master(db), ['confirmed'])).length;
  assert.ok(!confirmed || (await totals()).expense_cents===0);
});

test('A3: a pending refund suggestion cannot turn a debit into a negative refund', async t => {
  const {db,sync,supplies} = await setup(t);
  await sync([entry('buy',20,{merchant_name:'Market'})]);
  await L.setCategory(db,'buy',supplies);
  const credit=entry('credit',-20,{merchant_name:'Market',name:'Refund'});
  await sync([credit]);
  const [link] = await L.refundLinks(db, await master(db));
  await sync([],[{...credit,amount:20,name:'Purchase'}]);
  await assert.rejects(L.decideRefund(db,link.id,'confirm'));
});

test('A3: a credit cannot settle a transfer and be classified as a refund too', async t => {
  const {db,sync,supplies} = await setup(t);
  await sync([entry('buy',20,{merchant_name:'Market'})]);
  await L.setCategory(db,'buy',supplies);
  await sync([entry('credit',-20,{merchant_name:'Market',name:'Refund Savings 2222'}),
    entry('o',20,{name:'Transfer to checking',account_id:'b'})]);
  const [pair] = await L.transferLinks(db, await master(db));
  const [refund] = await L.refundLinks(db, await master(db));
  if (!pair || !refund) return;
  await L.decideTransfer(db,pair.id,'confirm');
  assert.equal((await L.refundLinks(db, await master(db))).length,0);
  await assert.rejects(L.decideRefund(db,refund.id,'confirm'));
});

test('A4: a foreign expense cannot suppress an otherwise identical USD expense', async t => {
  const {db,sync,supplies,totals} = await setup(t);
  await sync([entry('euro',200,{name:'Shop',iso_currency_code:'EUR'}),entry('dollar',200,{name:'Shop'})]);
  for(const id of ['euro','dollar']) await L.setCategory(db,id,supplies);
  assert.equal((await totals()).expense_cents,20000);
});

test('A4: EUR 200 and USD 20 cannot be added as USD 220 of uncategorized expenses', async t => {
  const {sync,totals} = await setup(t);
  await sync([entry('euro',200,{iso_currency_code:'EUR'}),entry('dollar',20)]);
  const open=(await totals()).open.find(x=>x.kind==='uncategorized');
  assert.equal(open?.expense_cents,2000);
});

for (const op of ['use','currency'] as const) {
  test('A5: '+op+' confirmation must not change a new row after preview', async t => {
    const {db,sync,read} = await setup(t);
    const request={...range,target:'personal' as const,includeMine:false};
    await sync([entry('first',35,{iso_currency_code:null})]);
    const preview=op==='use'?await L.useReviewPreview(db,request):await L.currencyPreview(db,range);
    assert.equal(preview.will_change,1);
    await sync([entry('later',2000,{iso_currency_code:null})]);
    // The original preview's token (the contract added in response to A5).
    const token=preview.token;
    await assert.rejects(op==='use' ? L.applyUseReview(db,{...request,token}) : L.confirmCurrency(db,{...range,code:'USD',token}),
      new RegExp(L.PREVIEW_CHANGED.slice(0,20)));
    const after=await read('later');
    assert.equal(op==='use'?after?.use:after?.currency_state,op==='use'?'business':'unknown');
  });
}

for (const op of ['use','currency'] as const) {
  test('A5 control: '+op+' confirmation with an unchanged preview applies exactly the previewed rows', async t => {
    const {db,sync,read} = await setup(t);
    const request={...range,target:'personal' as const,includeMine:false};
    await sync([entry('first',35,{iso_currency_code:null})]);
    const preview=op==='use'?await L.useReviewPreview(db,request):await L.currencyPreview(db,range);
    if(op==='use') assert.equal((await L.applyUseReview(db,{...request,token:preview.token})).changed,1);
    else assert.equal(await L.confirmCurrency(db,{...range,code:'USD',token:preview.token}),1);
    const after=await read('first');
    assert.equal(op==='use'?after?.use:after?.currency_state,op==='use'?'personal':'confirmed_usd');
  });
}

test('A6: Undo follows a reviewed pending row when the bank issues the posted ID', async t => {
  const {db,sync,read} = await setup(t);
  await sync([entry('p',10,{pending:true})]);
  const req={...range,target:'personal' as const};
  const review=await L.applyUseReview(db,{...req,token:(await L.useReviewPreview(db,req)).token});
  await sync([entry('posted',10,{pending_transaction_id:'p'})],[],['p']);
  await L.undoUseReview(db,review.id);
  assert.equal((await read('posted'))?.use,'business');
});
