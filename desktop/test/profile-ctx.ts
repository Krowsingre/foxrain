// Test helper: the profile context every scoped ledger call takes (profiles P3).
import * as ledger from '../../shared/ledger';
import type { LedgerDb } from '../../shared/ledger';

/** Master: every account. */
export const master = (db: LedgerDb) => ledger.masterContext(db);

/** A custom profile holding exactly these Plaid accounts (All transactions), for cash-flow sets. */
export async function accountsCtx(db: LedgerDb, accountIds?: string[]) {
  if (!accountIds) return ledger.masterContext(db);
  const name = `Set ${accountIds.join(' ')}`.slice(0, 60);
  const have = (await ledger.profiles(db)).find((p) => p.name === name);
  const id = have?.id ?? await ledger.addProfile(db, name);
  if (!have) {
    const rows = await db.all<{ ledger_account_id: number }>(
      `SELECT DISTINCT ledger_account_id FROM accounts WHERE account_id IN (${accountIds.map(() => '?').join(', ')}) AND ledger_account_id IS NOT NULL`, ...accountIds);
    for (const r of rows) await ledger.setProfileAccount(db, id, r.ledger_account_id, 'all');
  }
  return ledger.profileContext(db, id);
}
