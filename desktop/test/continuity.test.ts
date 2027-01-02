// 2A.1 · transaction continuity, as 2B.1 uses it: after a restore, the first full download is
// matched to the rows already in the books before anything is added (next-phase plan 2A.1 and
// 2B.1). Real encrypted driver, Windows books (frozen migrations).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import * as B from '../../shared/backup';
import { provisionalLines } from '../../shared/format';
import { backupCrypto as node } from '../src/main/backup-crypto';
import { openLedgerSafely } from '../src/main/safe-upgrade';
import { MIGRATIONS, LEDGER_VERSION } from '../src/main/migrations';

const DEC: [string, string] = ['2026-12-01', '2026-12-31'];
const NOW = new Date('2027-01-02T12:00:00Z');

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

function books(dir: string, key: string) {
  const r = openLedgerSafely({ dir, key, migrations: MIGRATIONS });
  assert.equal(r.status, 'ready');
  const s = (r as { db: Database.Database }).db;
  return { s, db: wrap(s) };
}

const acct = (id: string): L.PlaidAccount => ({
  account_id: id, name: id === 'chk' ? 'Checking' : 'Card', mask: id === 'chk' ? '1111' : '9999',
  type: id === 'chk' ? 'depository' : 'credit', subtype: id === 'chk' ? 'checking' : 'credit card', balances: { current: 0, iso_currency_code: 'USD' },
});
const tx = (id: string, o: Partial<L.PlaidTransaction> = {}): L.PlaidTransaction => ({
  transaction_id: id, account_id: 'chk', date: '2026-12-10', amount: 10, merchant_name: null, name: id, pending: false, iso_currency_code: 'USD', ...o,
});

/** A bank whose next download is `step`: rows added, or added, modified and removed ids. */
type Step = L.PlaidTransaction[] | { added?: L.PlaidTransaction[]; modified?: L.PlaidTransaction[]; removed?: string[] };
function bank(step: Step, status = 'HISTORICAL_UPDATE_COMPLETE') {
  const s = Array.isArray(step) ? { added: step } : step;
  return {
    sync: async (item: string) => ({
      item_id: item, next_cursor: 'c', has_more: false, accounts: [acct('chk'), acct('card')],
      added: s.added ?? [], modified: s.modified ?? [], removed: (s.removed ?? []).map((transaction_id) => ({ transaction_id })),
      transactions_update_status: status,
    }),
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api;
}

// What the books hold before the backup: ids a1.. on checking, with a note, a category and a use.
const BEFORE = [
  tx('a-pay', { amount: -1500, name: 'Client payment', date: '2026-12-03' }),
  tx('a-paper', { amount: 25, name: 'PAPER CAFE #12', merchant_name: 'Paper Cafe', date: '2026-12-05' }),
  tx('a-fuel', { amount: 60, name: 'Shell Oil 5521', date: '2026-12-08' }),
  tx('a-rent', { amount: 900, name: 'Rent December', date: '2026-12-01' }),
  tx('a-c1', { amount: 4.5, name: 'Corner Coffee', date: '2026-12-12' }),
  tx('a-c2', { amount: 4.5, name: 'Corner Coffee', date: '2026-12-12' }),
  tx('a-c3', { amount: 4.5, name: 'Corner Coffee', date: '2026-12-12' }),
];
// The same purchases as the bank sends them again: new ids (as after a relink), some fields changed.
const AGAIN = [
  tx('b-pay', { amount: -1500, name: 'Client payment', date: '2026-12-03' }),
  tx('b-paper', { amount: 25, name: 'Paper Cafe 12', merchant_name: 'Paper Cafe', date: '2026-12-05' }),
  tx('b-fuel', { amount: 60, name: 'SHELL OIL 5521', date: '2026-12-10' }),
  tx('b-rent', { amount: 900, name: 'Rent December', date: '2026-12-01' }),
  tx('b-c1', { amount: 4.5, name: 'Corner Coffee', date: '2026-12-12' }),
  tx('b-c2', { amount: 4.5, name: 'Corner Coffee', date: '2026-12-12' }),
  tx('b-c3', { amount: 4.5, name: 'Corner Coffee', date: '2026-12-12' }),
];

/** Books with BEFORE and some of your decisions, backed up and restored into new books (different key). */
async function restored(dir: string) {
  const src = books(join(dir, 'a'), 'k1');
  await L.saveLinkedItem(src.db, 'i1', 'Blue Bank', 'ins_blue');
  await L.syncAll(src.db, bank(BEFORE));
  const cats = await L.categories(src.db);
  const id = (n: string) => cats.find((c) => c.name === n)!.id;
  await L.setUse(src.db, 'a-pay', 'business');
  await L.setCategory(src.db, 'a-pay', id('Sales / revenue'));
  await L.setNote(src.db, 'a-pay', 'Invoice 14');
  await L.setUse(src.db, 'a-fuel', 'business');
  await L.setCategory(src.db, 'a-fuel', id('Car & truck'));
  const { text } = await B.exportStream(src.db, '0.14.0', node);
  const before = await totals(src.db);
  src.s.close();
  const dst = books(join(dir, 'b'), 'k2');
  await B.restoreInto(dst.db, B.parseStream(text, LEDGER_VERSION, node));
  return { ...dst, before };
}

async function totals(db: L.LedgerDb) {
  const p = await L.profitAndLoss(db, await L.masterContext(db), ...DEC, NOW);
  const rows = await db.all<{ n: number; gin: number; gout: number }>(
    "SELECT COUNT(*) AS n, SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END) AS gin, SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END) AS gout FROM transactions");
  return { income: p.income_cents, expenses: p.expense_cents, ...rows[0] };
}
const row = (s: Database.Database, id: string) => s.prepare('SELECT * FROM transactions WHERE transaction_id = ?').get(id) as Record<string, unknown> | undefined;
const count = (s: Database.Database, sql: string) => (s.prepare(sql).get() as { n: number }).n;

test('2A.1: full overlap with new ids after a restore adds nothing twice and keeps notes and decisions', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-cont-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await restored(dir);
  await L.syncAll(r.db, bank(AGAIN));
  assert.deepEqual(await totals(r.db), r.before, 'same rows, same gross and report totals');
  assert.equal(count(r.s, 'SELECT COUNT(*) AS n FROM incoming_transactions'), 0, 'everything matched');
  assert.equal(row(r.s, 'a-pay')!.note, 'Invoice 14');
  assert.equal(row(r.s, 'a-pay')!.category_source, 'you');
  // Three identical coffees on each side: counts agree, so they're matched in order.
  assert.equal(count(r.s, "SELECT COUNT(*) AS n FROM transaction_matches WHERE new_id LIKE 'b-c%'"), 3);
  // Later updates to a matched id apply to the row in the books.
  await L.syncAll(r.db, bank({ modified: [tx('b-pay', { amount: -1500, name: 'Client payment ACME', date: '2026-12-03' })] }));
  assert.equal(row(r.s, 'a-pay')!.description, 'Client payment ACME');
  assert.equal(row(r.s, 'b-pay'), undefined);
  r.s.close();
});

test('2A.1: changed descriptions and dates moved by 2 days are likely matches; the bank fields update the row', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-cont-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await restored(dir);
  await L.syncAll(r.db, bank(AGAIN));
  const m = r.s.prepare('SELECT new_id, old_id, method FROM transaction_matches ORDER BY new_id').all() as { new_id: string; old_id: string; method: string }[];
  assert.deepEqual(m.find((x) => x.new_id === 'b-paper'), { new_id: 'b-paper', old_id: 'a-paper', method: 'likely' });
  assert.deepEqual(m.find((x) => x.new_id === 'b-fuel'), { new_id: 'b-fuel', old_id: 'a-fuel', method: 'likely' });
  assert.equal(m.find((x) => x.new_id === 'b-pay')!.method, 'exact');
  assert.equal(row(r.s, 'a-fuel')!.date, '2026-12-10', 'the moved posting date is taken from the bank');
  assert.equal(row(r.s, 'a-fuel')!.category_source, 'you', 'your category stays');
  r.s.close();
});

test('2A.1: an extra identical purchase on the new side sends that group to Review, uncounted and at risk', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-cont-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await restored(dir);
  await L.syncAll(r.db, bank([...AGAIN, tx('b-c4', { amount: 4.5, name: 'Corner Coffee', date: '2026-12-12' })]));
  const held = (await L.incomingRows(r.db, await L.masterContext(r.db))).map((i) => i.transaction_id).sort();
  assert.deepEqual(held, ['b-c1', 'b-c2', 'b-c3', 'b-c4'], 'counts differ (4 against 3), so none of the group is matched');
  const p = await L.profitAndLoss(r.db, await L.masterContext(r.db), ...DEC, NOW);
  assert.equal(p.provisional, true);
  assert.equal(p.provisional_reasons.incoming, 4);
  assert.deepEqual(p.incoming_risk, { income_cents: 0, expense_cents: 1800, count: 4 }, 'exactly the held rows');
  assert.equal(p.expense_cents, r.before.expenses, 'the rows already in the books still count; the held ones don’t');
  assert.ok(provisionalLines(p).includes('Sent again after restoring, not decided: $0.00 income · $18.00 expenses'));
  // The nearest candidates are offered: same account and amount.
  const c4 = (await L.incomingRows(r.db, await L.masterContext(r.db))).find((i) => i.transaction_id === 'b-c4')!;
  assert.deepEqual(c4.candidates.map((c) => c.transaction_id).sort(), ['a-c1', 'a-c2', 'a-c3']);
  // You answer three as the ones already there and one as new.
  await L.decideIncoming(r.db, 'b-c1', { kind: 'same', transaction_id: 'a-c1' });
  await L.decideIncoming(r.db, 'b-c2', { kind: 'same', transaction_id: 'a-c2' });
  await L.decideIncoming(r.db, 'b-c3', { kind: 'same', transaction_id: 'a-c3' });
  await L.decideIncoming(r.db, 'b-c4', { kind: 'new' });
  const after = await L.profitAndLoss(r.db, await L.masterContext(r.db), ...DEC, NOW);
  assert.equal(after.provisional_reasons.incoming, 0);
  assert.equal(count(r.s, "SELECT COUNT(*) AS n FROM transactions WHERE description = 'Corner Coffee'"), 4, 'the extra one is in the books');
  await assert.rejects(L.decideIncoming(r.db, 'b-c4', { kind: 'new' }), /already decided/);
  r.s.close();
});

test('2A.1: partial overlap: rows the bank doesn’t send again stay counted and are listed once its history is complete', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-cont-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await restored(dir);
  // The new download only goes back to 5 December.
  await L.syncAll(r.db, bank(AGAIN.filter((x) => x.date >= '2026-12-05')));
  const gone = (await L.notReturned(r.db, await L.masterContext(r.db))).map((x) => x.transaction_id).sort();
  assert.deepEqual(gone, ['a-pay', 'a-rent']);
  assert.deepEqual(await totals(r.db), r.before, 'they still count: they happened');
  await L.hideNotReturned(r.db);
  assert.deepEqual(await L.notReturned(r.db, await L.masterContext(r.db)), []);
  r.s.close();
});

test('2A.1: while the bank’s history isn’t complete the list of rows not sent again stays empty', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-cont-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await restored(dir);
  await L.syncAll(r.db, bank(AGAIN.filter((x) => x.date >= '2026-12-05'), 'INITIAL_UPDATE_COMPLETE'));
  assert.deepEqual(await L.notReturned(r.db, await L.masterContext(r.db)), []);
  // The rest arrives later and is still matched; then the list shows nothing missing.
  await L.syncAll(r.db, bank(AGAIN.filter((x) => x.date < '2026-12-05')));
  assert.equal(count(r.s, 'SELECT COUNT(*) AS n FROM incoming_transactions'), 0);
  assert.equal(count(r.s, 'SELECT COUNT(*) AS n FROM transaction_matches'), 7);
  assert.deepEqual(await L.notReturned(r.db, await L.masterContext(r.db)), []);
  assert.deepEqual(await totals(r.db), r.before);
  r.s.close();
});

test('2A.1: a removal of a matched id removes the row it was matched to', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-cont-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await restored(dir);
  await L.syncAll(r.db, bank(AGAIN));
  assert.ok(row(r.s, 'a-fuel'));
  await L.syncAll(r.db, bank({ removed: ['b-fuel'] }));
  assert.equal(row(r.s, 'a-fuel'), undefined, 'the bank cancelled it');
  assert.equal(count(r.s, "SELECT COUNT(*) AS n FROM transaction_matches WHERE new_id = 'b-fuel'"), 0);
  r.s.close();
});

test('2A.1: rows dated after the window import as usual; rows with the same ids need no matching', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-cont-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await restored(dir);
  // Same ids as before (same bank link), plus a new purchase after the window (last row 12 Dec + 10 days).
  await L.syncAll(r.db, bank([...BEFORE, tx('a-late', { amount: 75, name: 'Office chair', date: '2026-12-28' })]));
  assert.equal(count(r.s, 'SELECT COUNT(*) AS n FROM incoming_transactions'), 0);
  assert.equal(count(r.s, 'SELECT COUNT(*) AS n FROM transaction_matches'), 0, 'same ids match by id');
  assert.ok(row(r.s, 'a-late'));
  assert.deepEqual(await L.notReturned(r.db, await L.masterContext(r.db)), [], 'every row was sent again');
  r.s.close();
});

test('2A.1: an unmatched new row inside the window waits in Review; a backup keeps it waiting', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-cont-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await restored(dir);
  await L.syncAll(r.db, bank([...AGAIN, tx('b-new', { amount: 12, name: 'Hardware store', date: '2026-12-09' })]));
  assert.deepEqual((await L.incomingRows(r.db, await L.masterContext(r.db))).map((i) => i.transaction_id), ['b-new']);
  assert.equal(row(r.s, 'b-new'), undefined, 'not in the books until you decide');
  const csv = (await L.reportCsv(r.db, await L.masterContext(r.db), ...DEC, NOW)).csv;
  assert.match(csv, /"Expenses sent again after restoring, not decided","12.00"/);
  assert.match(csv, /"Hardware store".*"sent_again_after_restore"/);
  // Backed up and restored again, it's still waiting.
  const { text } = await B.exportStream(r.db, '0.14.0', node);
  r.s.close();
  const c = books(join(dir, 'c'), 'k3');
  await B.restoreInto(c.db, B.parseStream(text, LEDGER_VERSION, node));
  assert.deepEqual((await L.incomingRows(c.db, await L.masterContext(c.db))).map((i) => i.transaction_id), ['b-new']);
  await L.decideIncoming(c.db, 'b-new', { kind: 'new' });
  assert.ok(row(c.s, 'b-new'));
  c.s.close();
});

test('2A.1: matching is one-to-one: two near matches for one row are left for you', () => {
  const at = (id: string, date: string, description: string) => ({ transaction_id: id, ledger_account_id: 1, account_id: 'chk', date, amount_cents: 500, merchant: null, description });
  const pairs = L.pairUp([at('n1', '2026-12-10', 'Deli 44')], [at('o1', '2026-12-09', 'Deli 44'), at('o2', '2026-12-11', 'Deli 44')], L.likelyMatch);
  assert.deepEqual(pairs, []);
  const one = L.pairUp([at('n1', '2026-12-10', 'Deli 44')], [at('o1', '2026-12-09', 'Deli 44')], L.likelyMatch);
  assert.deepEqual(one.map(([i, a]) => [i.transaction_id, a.transaction_id]), [['n1', 'o1']]);
  // Different amounts or more than 5 days apart never match.
  assert.equal(L.likelyMatch(at('n', '2026-12-10', 'Deli'), { ...at('o', '2026-12-10', 'Deli'), amount_cents: 501 }), false);
  assert.equal(L.likelyMatch(at('n', '2026-12-10', 'Deli'), at('o', '2026-12-16', 'Deli')), false);
  assert.ok(L.descriptionSimilarity({ merchant: null, description: 'SHELL OIL 5521' }, { merchant: null, description: 'Shell Oil 5521' }) === 1);
  assert.ok(L.descriptionSimilarity({ merchant: null, description: 'Netflix' }, { merchant: null, description: 'Spotify' }) < 0.6);
});

test('2A.1 (Codex, PR 35): a new purchase like one still on its way is never matched to it before the history is complete', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-cont-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await restored(dir);
  // First download after the restore, history not complete: a genuinely new $25 Paper Cafe purchase on Dec 7.
  await L.syncAll(r.db, bank([tx('n-paper', { amount: 25, name: 'PAPER CAFE #12', merchant_name: 'Paper Cafe', date: '2026-12-07' })], 'INITIAL_UPDATE_COMPLETE'));
  assert.equal(count(r.s, 'SELECT COUNT(*) AS n FROM transaction_matches'), 0, 'nothing matched yet');
  assert.equal(count(r.s, "SELECT COUNT(*) AS n FROM incoming_transactions WHERE transaction_id = 'n-paper'"), 1, 'held, not counted');
  // The rest of the history arrives, with the original Dec 5 purchase under its own id.
  await L.syncAll(r.db, bank([tx('a-paper', { amount: 25, name: 'PAPER CAFE #12', merchant_name: 'Paper Cafe', date: '2026-12-05' })]));
  assert.equal(count(r.s, 'SELECT COUNT(*) AS n FROM transaction_matches'), 0, 'the new purchase took nothing’s place');
  assert.equal(count(r.s, "SELECT COUNT(*) AS n FROM incoming_transactions WHERE transaction_id = 'n-paper'"), 1, 'it waits in Review');
  assert.ok(row(r.s, 'a-paper'), 'the original is still in the books');
  r.s.close();
});
