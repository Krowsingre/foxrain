// Linking banks and pulling new transactions into the on-device ledger.
import { createPlaidLinkSession, LinkSuccess } from 'react-native-plaid-link-sdk';
import { api, SyncResult } from './api';
import { getDb, toCents } from './db';

export async function linkBank(): Promise<void> {
  const { link_token } = await api.createLinkToken();
  const success = await new Promise<LinkSuccess | null>((resolve, reject) => {
    createPlaidLinkSession({
      token: link_token,
      onEvent: () => {},
      onSuccess: (s) => resolve(s),
      onExit: (e) => (e.error ? reject(new Error(e.error.displayMessage ?? 'Bank link failed')) : resolve(null)),
    })
      .then((session) => session.open())
      .catch(reject);
  });
  if (!success) return; // user closed the bank login

  const institution = success.metadata.institution?.name ?? null;
  const { item_id } = await api.exchange(success.publicToken, institution);
  const db = await getDb();
  await db.runAsync(
    'INSERT OR IGNORE INTO bank_items (item_id, institution_name) VALUES (?, ?)',
    item_id,
    institution,
  );
  await syncItem(item_id);
}

// The phone owns the sync cursor. All pages of an update are fetched first
// and then applied with the final cursor in one transaction, so a dropped
// connection or a mid-pagination change never loses or skips transactions.
const MUTATION = 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION';
const MAX_RESTARTS = 3;

async function fetchUpdate(item_id: string, startCursor: string | null) {
  for (let attempt = 0; ; attempt++) {
    const pages: SyncResult[] = [];
    let cursor = startCursor;
    try {
      for (;;) {
        const r = await api.sync(item_id, cursor);
        pages.push(r);
        cursor = r.next_cursor;
        if (!r.has_more) return { pages, cursor };
      }
    } catch (e) {
      // Plaid requires restarting the whole loop from the original cursor.
      if (attempt < MAX_RESTARTS && e instanceof Error && e.message.includes(MUTATION)) continue;
      throw e;
    }
  }
}

// Serializes writes: expo-sqlite's exclusive transactions open a second,
// unkeyed connection, which cannot read the SQLCipher database, so we use
// the keyed connection with our own lock instead.
let writeLock: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeLock.then(fn, fn);
  writeLock = run.catch(() => undefined);
  return run;
}

export function syncItem(item_id: string): Promise<number> {
  return serialized(async () => {
    const db = await getDb();
    const row = await db.getFirstAsync<{ sync_cursor: string | null }>(
      'SELECT sync_cursor FROM bank_items WHERE item_id = ?',
      item_id,
    );
    const { pages, cursor } = await fetchUpdate(item_id, row?.sync_cursor ?? null);
    let changes = 0;

    await db.withTransactionAsync(async () => {
      for (const r of pages) {
        for (const a of r.accounts) {
          await db.runAsync(
            `INSERT INTO accounts (account_id, item_id, name, type, subtype, mask, current_balance_cents)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(account_id) DO UPDATE SET name = excluded.name,
               current_balance_cents = excluded.current_balance_cents`,
            a.account_id, item_id, a.name, a.type, a.subtype, a.mask,
            a.balances.current == null ? null : toCents(a.balances.current),
          );
        }
        for (const t of [...r.added, ...r.modified]) {
          await db.runAsync(
            `INSERT INTO transactions (transaction_id, account_id, date, amount_cents, merchant, description, pending)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(transaction_id) DO UPDATE SET date = excluded.date,
               amount_cents = excluded.amount_cents, merchant = excluded.merchant,
               description = excluded.description, pending = excluded.pending`,
            t.transaction_id, t.account_id, t.date, toCents(t.amount),
            t.merchant_name, t.name, t.pending ? 1 : 0,
          );
        }
        for (const t of r.removed) {
          await db.runAsync('DELETE FROM transactions WHERE transaction_id = ?', t.transaction_id);
        }
        changes += r.added.length + r.modified.length + r.removed.length;
      }
      await db.runAsync('UPDATE bank_items SET sync_cursor = ? WHERE item_id = ?', cursor, item_id);
    });
    return changes;
  });
}

export async function syncAll(): Promise<number> {
  const db = await getDb();
  const items = await db.getAllAsync<{ item_id: string }>('SELECT item_id FROM bank_items');
  let total = 0;
  for (const { item_id } of items) total += await syncItem(item_id);
  return total;
}
