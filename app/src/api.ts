// Talks to the Foxrain server. The server holds the Plaid keys; the app only
// ever sees short-lived link tokens and transaction data.
import * as SecureStore from 'expo-secure-store';
import { createApi } from '../../shared/ledger';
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

export const api = createApi(SERVER_URL, getAppToken, 'ios');
