// Independent follow-up to PRs 24 and 25. Run from desktop with
// npx --no-install tsx --test test/foxrain-1c-audit.test.ts
// Book, bank and account fixture helpers adapted from phase-1b.test.ts.
import * as L from '../../shared/ledger';
import { KEY, makeLedger, readLedger } from './upgrade-fixtures';
import { parseCents } from '../../shared/format';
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
async function personalPair(db: L.LedgerDb) {
  const opts = { kind: 'cash', default_use: 'personal', opening_balance_date: DEC[0] } as const;
  const a = await L.addManualAccount(db, { ...opts, name: 'Cash', opening_balance_cents: 10000 });
  const b = await L.addManualAccount(db, { ...opts, name: 'Jar', opening_balance_cents: 0 });
  const entry = { account_id: a, transfer_account_id: b, amount_cents: 2000, date: '2026-12-10',
    entry_key: 'move-1', direction: 'out', description: 'Move' } as const;
  return { a, b, entry };
}

test('Control: a normal manual transfer and its retry produce one confirmed pair', async t => {
  const { db, close } = await books();
  t.after(close);
  const { entry } = await personalPair(db);
  const id = await L.addManualEntry(db, entry);
  assert.equal(await L.addManualEntry(db, entry), id);
  assert.equal((await L.transferLinks(db, await master(db), ['confirmed'])).length, 1);
  assert.equal((await L.manualAccounts(db)).reduce((n,a) => n + a.transactions, 0), 2);
});

test('C1: a decimal comma must be parsed correctly or rejected', () => {
  const cents = parseCents('5,00');
  assert.ok(cents == null || cents === 500, '5,00 became ' + cents + ' cents');
});
test('C1: malformed punctuation and unsafe cents cannot become saved amounts', () => {
  assert.deepEqual(['5$2', '5 0', '90071992547409.93'].map(parseCents), [null, null, null]);
});

for (const side of ['out','in'] as const) {
  test('C2: deleting the ' + side + ' leg keeps a reviewable transfer for the survivor', async t => {
    const { db, close } = await books();
    t.after(close);
    const { entry } = await personalPair(db);
    await L.addManualEntry(db, entry);
    const [pair] = await L.transferLinks(db, await master(db), ['confirmed']);
    await L.deleteManualEntry(db, pair[side]!.transaction_id);
    assert.equal((await L.transferLinks(db, await master(db), ['needs_review'])).length, 1);
    assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).transfers, 1);
    assert.equal((await pnl(db)).provisional, true);
  });
}

test('C3: an interrupted save followed by a successful retry must leave one confirmed pair', async t => {
  const { db, close } = await books();
  t.after(close);
  const { entry } = await personalPair(db);
  // Abort the caller just after the first durable commit, before any later step.
  const interrupted: L.LedgerDb = { ...db, transaction: async fn => {
    await db.transaction(fn);
    throw new Error('interrupted after commit');
  } };
  await assert.rejects(L.addManualEntry(interrupted, entry), /interrupted/);
  await L.prepareLedger(db);
  await L.addManualEntry(db, entry);
  assert.equal((await L.transferLinks(db, await master(db), ['confirmed'])).length, 1);
  assert.equal((await L.manualAccounts(db)).reduce((n,a) => n + a.transactions, 0), 2);
});

test('C3: failure during recheck cannot leave unequal amounts confirmed', async t => {
  const { db, close } = await books();
  t.after(close);
  const { entry } = await personalPair(db);
  const id = await L.addManualEntry(db, entry);
  const interrupted: L.LedgerDb = { ...db, all: async <T,>(q: string, ...p: L.SqlValue[]) => {
    if (/FROM transfer_links l/.test(q)) throw new Error('recheck failed');
    return db.all<T>(q, ...p);
  } };
  await assert.rejects(L.updateManualEntry(interrupted, id, { ...entry, amount_cents: 3000 }), /recheck failed/);
  await L.prepareLedger(db);
  const [pair] = await L.transferLinks(db, await master(db), ['confirmed']);
  if (pair) assert.equal(pair.out.amount_cents + pair.in!.amount_cents, 0);
  else assert.equal((await L.reviewCounts(db, await master(db), ...DEC)).transfers, 1);
});

test('C4: remove cannot cascade through a transfer saved after the empty check', async t => {
  const { db, s, close } = await books();
  t.after(close);
  const { entry, a } = await personalPair(db);
  // Pause after the empty count only if it was performed outside a transaction.
  // Inject a competing save before returning that stale result.
  let injected = false;
  const racing: L.LedgerDb = { ...db, get: async <T,>(q: string, ...p: L.SqlValue[]) => {
    const result = await db.get<T>(q, ...p);
    if (!injected && !s.inTransaction && /COUNT.*FROM transactions WHERE account_id/i.test(q)) {
      injected = true;
      // Bound the wait in case a future implementation puts the check under the write lock.
      await Promise.race([L.addManualEntry(db, entry), new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Update this interleaving test for the new lock')), 1500).unref())]);
    }
    return result;
  } };
  await L.removeManualAccount(racing, a).catch(err => {
    if (!/entries first/i.test(String(err))) throw err;
  });
  if (injected) {
    const [pair] = await L.transferLinks(db, await master(db), ['confirmed']);
    assert.ok(pair?.in && pair.out.transaction_id !== pair.in.transaction_id, 'a confirmed transfer lost one leg');
    assert.ok((await L.manualAccounts(db)).some(x => x.account_id === a));
  } else {
    assert.equal((await L.manualAccounts(db)).some(x => x.account_id === a), false);
  }
});

test('C5: the write path must not join a manual account and a bank identity', async t => {
  const { db, close } = await books();
  t.after(close);
  await threeAccounts(db);
  const { a } = await personalPair(db);
  await L.decideAccounts(db, 'chk', a, 'same').catch(() => {});
  const result = await db.get<{ n: number }>('SELECT COUNT(DISTINCT ledger_account_id) AS n FROM accounts WHERE account_id IN (?, ?)', 'chk', a);
  assert.equal(result?.n, 2);
});

for (const which of ['duplicate', 'transfer', 'refund'] as const) {
  test('B1: currency-only bank correction reopens a confirmed ' + which, async t => {
    const { db, close } = await books();
    t.after(close);
    const { i1: accounts } = await threeAccounts(db);
    const out = tx('out', { name: 'Travel', merchant_name: 'Store' });
    const other = which === 'duplicate' ? { ...out, transaction_id: 'other' }
      : which === 'transfer' ? tx('other', { account_id: 'sav', amount: -10, name: 'From Checking 1111' })
      : tx('other', { amount: -10, name: 'Store Refund', merchant_name: 'Store' });
    await L.syncItem(db, bank({ i1: { accounts, added: [out, other] } }), 'i1');
    await L.addRule(db, 'Travel', await catId(db, 'Travel'));
    if (which === 'duplicate') {
      await L.setCategory(db, 'other', await catId(db, 'Travel'));
      await L.decideDuplicate(db, 'other', 'confirm');
    } else if (which === 'transfer') {
      await L.decideTransfer(db, (await L.transferLinks(db, await master(db)))[0].id, 'confirm');
    } else {
      await L.findRefunds(db);
      await L.decideRefund(db, (await L.refundLinks(db, await master(db)))[0].id, 'confirm');
    }
    const table = which === 'duplicate' ? 'duplicate_decisions' : which + '_links';
    const status = async () => (await db.get<{s: string}>(
      'SELECT ' + (which === 'duplicate' ? 'state' : 'status') + ' AS s FROM ' + table))?.s;
    assert.equal(await status(), which === 'duplicate' ? 'active' : 'confirmed');
    const changed = which === 'transfer' ? other : out;
    await L.syncItem(db, bank({ i1: { accounts, modified: [{ ...changed, iso_currency_code: 'EUR' }] } }), 'i1');
    assert.equal((await row(db, changed.transaction_id))?.currency_code, 'EUR');
    const p = await pnl(db);
    const review = await L.reviewCounts(db, await master(db), ...DEC);
    console.log(which, { state: await status(), expense: p.expense_cents, provisional: p.provisional, review });
    assert.equal(await status(), 'needs_review');
  });
}

test('B2: legacy duplicate picker excludes another currency', async t => {
  const { db, close } = await books();
  t.after(close);
  const { i1: accounts } = await threeAccounts(db);
  const usd = tx('u', { name: 'Taxi' });
  await L.syncItem(db, bank({ i1: { accounts, added: [usd, { ...usd, transaction_id: 'e', iso_currency_code: 'EUR' }] } }), 'i1');
  await db.run("INSERT INTO duplicate_decisions (transaction_id, verdict, source) VALUES ('u', 'copy', 'legacy')");
  assert.deepEqual((await L.duplicateCandidates(db, 'u')).map(x => x.transaction_id), []);
});

test('B2: legacy confirmation rechecks the selected currency', async t => {
  const { db, close } = await books();
  t.after(close);
  const { i1: accounts } = await threeAccounts(db);
  const usd = tx('u', { name: 'Taxi' });
  await L.syncItem(db, bank({ i1: { accounts, added: [usd, { ...usd, transaction_id: 'e', iso_currency_code: 'EUR' }] } }), 'i1');
  await db.run("INSERT INTO duplicate_decisions (transaction_id, verdict, source) VALUES ('u', 'copy', 'legacy')");
  await L.confirmLegacyDecision(db, 'u', 'e').catch(() => {});
  assert.equal(await db.get("SELECT 1 FROM duplicate_decisions WHERE transaction_id='u' AND other_transaction_id='e' AND source='you' AND superseded_at IS NULL"), null);
});

test('Control: the shared iPhone preparation path runs twice on a v4 fixture without duplicating data', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-audit-v4-'));
  makeLedger(dir, { version: 4 });
  const before = readLedger(dir);
  const s = new Database(join(dir, 'foxrain.db'));
  let closed = false;
  t.after(() => { if (!closed) s.close(); rmSync(dir, { recursive: true, force: true }); });
  s.pragma(`key='${KEY}'`);
  const db = wrap(s);
  await db.exec(L.SCHEMA);
  await L.prepareLedger(db);
  await L.prepareLedger(db);
  assert.deepEqual(await db.all("SELECT DISTINCT origin FROM transactions"), [{ origin: 'bank' }]);
  assert.deepEqual(await db.all("SELECT DISTINCT source FROM accounts"), [{ source: 'bank' }]);
  s.close();
  closed = true;
  const after = readLedger(dir);
  assert.equal(after.version, 9, 'ledger version 9 since title-case category names (8 since 2A.1 continuity)');
  assert.deepEqual(after.txns, before.txns);
});
