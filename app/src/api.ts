// Talks to the Foxrain server. The server holds the Plaid keys; the app only
// ever sees short-lived link tokens and transaction data.
import * as SecureStore from 'expo-secure-store';
import { SERVER_URL } from './config';

const APP_TOKEN_KEY = 'foxrain.server.token';

export async function getAppToken(): Promise<string | null> {
  return SecureStore.getItemAsync(APP_TOKEN_KEY);
}

export async function setAppToken(token: string): Promise<void> {
  await SecureStore.setItemAsync(APP_TOKEN_KEY, token.trim(), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const token = await getAppToken();
  if (!token) throw new Error('Server token not set. Add it in Settings.');
  const res = await fetch(`${SERVER_URL}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) throw new Error(`Server error ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

export type PlaidAccount = {
  account_id: string;
  name: string;
  mask: string | null;
  type: string;
  subtype: string | null;
  balances: { current: number | null };
};

export type PlaidTransaction = {
  transaction_id: string;
  account_id: string;
  date: string;
  amount: number;
  merchant_name: string | null;
  name: string;
  pending: boolean;
};

export type SyncResult = {
  item_id: string;
  next_cursor: string;
  has_more: boolean;
  accounts: PlaidAccount[];
  added: PlaidTransaction[];
  modified: PlaidTransaction[];
  removed: { transaction_id: string }[];
};

export const api = {
  createLinkToken: () => call<{ link_token: string }>('/link-token'),
  exchange: (public_token: string, institution_name: string | null) =>
    call<{ item_id: string }>('/exchange', { public_token, institution_name }),
  sync: (item_id: string, cursor: string | null) =>
    call<SyncResult>('/sync', { item_id, cursor }),
  removeItem: (item_id: string) => call<{ ok: true }>('/remove', { item_id }),
};
