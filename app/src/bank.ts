// Linking banks and pulling new transactions into the on-device ledger.
import { createPlaidLinkSession, LinkSuccess } from 'react-native-plaid-link-sdk';
import { api } from './api';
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

// The phone owns the sync cursor and only saves it after the new rows are
// committed, so a dropped connection never loses transactions.
export async function syncItem(item_id: string): Promise<number> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ sync_cursor: string | null }>(
    'SELECT sync_cursor FROM bank_items WHERE item_id = ?',
    item_id,
  );
  let cursor = row?.sync_cursor ?? null;
  let changes = 0;

  for (;;) {
    const r = await api.sync(item_id, cursor);
    await db.withExclusiveTransactionAsync(async (tx) => {
      for (const a of r.accounts) {
        await tx.runAsync(
          `INSERT INTO accounts (account_id, item_id, name, type, subtype, mask, current_balance_cents)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id) DO UPDATE SET name = excluded.name,
             current_balance_cents = excluded.current_balance_cents`,
          a.account_id, item_id, a.name, a.type, a.subtype, a.mask,
          a.balances.current == null ? null : toCents(a.balances.current),
        );
      }
      for (const t of [...r.added, ...r.modified]) {
        await tx.runAsync(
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
        await tx.runAsync('DELETE FROM transactions WHERE transaction_id = ?', t.transaction_id);
      }
      await tx.runAsync('UPDATE bank_items SET sync_cursor = ? WHERE item_id = ?', r.next_cursor, item_id);
    });
    changes += r.added.length + r.modified.length + r.removed.length;
    cursor = r.next_cursor;
    if (!r.has_more) break;
  }
  return changes;
}

export async function syncAll(): Promise<number> {
  const db = await getDb();
  const items = await db.getAllAsync<{ item_id: string }>('SELECT item_id FROM bank_items');
  let total = 0;
  for (const { item_id } of items) total += await syncItem(item_id);
  return total;
}
