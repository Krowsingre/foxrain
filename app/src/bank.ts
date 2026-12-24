// Linking banks (native Plaid Link) and syncing into the on-device ledger.
import { createPlaidLinkSession, LinkSuccess } from 'react-native-plaid-link-sdk';
import * as ledger from '../../shared/ledger';
import { api } from './api';
import { getDb } from './db';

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
  await ledger.saveLinkedItem(db, item_id, institution);
  await ledger.syncItem(db, api, item_id);
}

export async function syncAll(): Promise<number> {
  return ledger.syncAll(await getDb(), api);
}

export async function recentTransactions() {
  return ledger.recentTransactions(await getDb());
}
