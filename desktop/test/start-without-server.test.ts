// Start without a server (next-phase plan, Payday amendments, R1). Run from desktop/: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as L from '../../shared/ledger';
import { readSettings, serverConfigured } from '../src/main/server-settings';
import { master, accountsCtx } from './profile-ctx';

function openLedger() {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-'));
  const s = new Database(join(dir, 'test.db'));
  s.pragma("key='test'");
  s.exec(L.SCHEMA);
  // Written before 1B: new links count as business here, as they did then (1B tests use their own books).
  s.exec("CREATE TEMP TRIGGER test_business_default AFTER INSERT ON accounts BEGIN UPDATE accounts SET default_use = 'business' WHERE account_id = NEW.account_id; END");
  const db: L.LedgerDb = {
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
  return { db, close: () => (s.close(), rmSync(dir, { recursive: true, force: true })) };
}

const acct = { account_id: 'a1', name: 'Card', mask: '0916', type: 'credit', subtype: null, balances: { current: 0 } };
const tx = (id: string, o: Partial<L.PlaidTransaction> = {}): L.PlaidTransaction => ({
  transaction_id: id, account_id: 'a1', date: '2026-12-01', amount: 5, merchant_name: 'Cafe', name: 'Cafe', pending: false, iso_currency_code: 'USD', ...o,
});
function api(added: L.PlaidTransaction[], fail = false) {
  let calls = 0;
  const a = {
    sync: async (item: string) => {
      calls++;
      if (fail) throw new Error('offline');
      return { item_id: item, next_cursor: 'c', has_more: false, accounts: [acct], added, modified: [], removed: [] };
    },
    removeItem: async () => ({ ok: true }),
  } as unknown as L.Api;
  return { api: a, calls: () => calls };
}

/** Books with one linked bank whose rows have no bank categories yet, and a rule for "Cafe". */
async function staleBooks() {
  const l = openLedger();
  await L.prepareLedger(l.db);
  await L.saveLinkedItem(l.db, 'i1', 'Blue');
  await L.syncItem(l.db, api([tx('t1'), tx('t2', { merchant_name: 'Hardware', name: 'Hardware' })]).api, 'i1');
  const supplies = (await L.categories(l.db)).find((c) => c.name === 'Supplies')!.id;
  await L.addRule(l.db, 'Cafe', supplies);
  await l.db.run("UPDATE transactions SET category_id = NULL, category_source = NULL");
  return l;
}

test('with no server, Auto sort still runs your rules and says the bank step needs a server', async () => {
  const { db, close } = await staleBooks();
  const r = await L.autoSort(db, await master(db), null);
  assert.deepEqual(r, { sorted: 1, refresh: 'no-server' });
  assert.equal(L.autoSortText(r), '1 transaction sorted. Bank categories need a server.');
  close();
});

test('offline, a failed re-download is reported and the local sorting still happens', async () => {
  const { db, close } = await staleBooks();
  const r = await L.autoSort(db, await master(db), api([], true).api);
  assert.deepEqual(r, { sorted: 1, refresh: 'failed', error: 'offline' });
  assert.equal(L.autoSortText(r), '1 transaction sorted. Bank categories couldn’t be downloaded: offline.');
  close();
});

test('with a server, the re-download runs and is reported as done', async () => {
  const { db, close } = await staleBooks();
  const a = api([tx('t1', { personal_finance_category: { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_COFFEE' } } as Partial<L.PlaidTransaction>)]);
  const r = await L.autoSort(db, await master(db), a.api);
  assert.equal(a.calls(), 1);
  assert.equal(r.refresh, 'done');
  close();
});

test('no re-download is tried when every bank already has bank categories', async () => {
  const l = openLedger();
  await L.prepareLedger(l.db);
  const r = await L.autoSort(l.db, await master(l.db), null);
  assert.deepEqual(r, { sorted: 0, refresh: 'not-needed' });
  assert.equal(L.autoSortText(r), 'Nothing new to sort');
  l.close();
});

test('the server counts as set up only with both an address and an app token', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-settings-'));
  try {
    assert.equal(serverConfigured(dir), false, 'a new install has no server');
    writeFileSync(join(dir, 'app-token'), 'x');
    assert.equal(serverConfigured(dir), false, 'a token without an address');
    rmSync(join(dir, 'app-token'));
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ serverUrl: 'https://example.workers.dev' }));
    assert.equal(serverConfigured(dir), false, 'an address without a token');
    writeFileSync(join(dir, 'app-token'), 'x');
    assert.equal(serverConfigured(dir), true, 'an old install keeps its server');
    assert.deepEqual(readSettings(dir), { serverUrl: 'https://example.workers.dev' });
    writeFileSync(join(dir, 'settings.json'), '{ damaged');
    assert.equal(serverConfigured(dir), false, 'a damaged settings file is treated as not set up');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
