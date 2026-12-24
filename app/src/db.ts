// On-device ledger. The database file is encrypted with SQLCipher using a
// random key that lives only in the iOS Keychain.
import * as SQLite from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { LedgerDb, SCHEMA, seedCategories } from '../../shared/ledger';

const DB_KEY_NAME = 'foxrain.db.key';

async function getOrCreateDbKey(): Promise<string> {
  const existing = await SecureStore.getItemAsync(DB_KEY_NAME);
  if (existing) return existing;
  const bytes = await Crypto.getRandomBytesAsync(32);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  await SecureStore.setItemAsync(DB_KEY_NAME, hex, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  return hex;
}

// Note: expo-sqlite's withExclusiveTransactionAsync opens a second, unkeyed
// connection that cannot read an SQLCipher file, so transactions run on this
// keyed connection (writes are serialized in shared/ledger.ts).
function wrap(db: SQLite.SQLiteDatabase): LedgerDb {
  return {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, ...params) => {
      await db.runAsync(sql, params);
    },
    get: (sql, ...params) => db.getFirstAsync(sql, params),
    all: (sql, ...params) => db.getAllAsync(sql, params),
    transaction: (fn) => db.withTransactionAsync(fn),
  };
}

let dbPromise: Promise<LedgerDb> | null = null;

export function getDb(): Promise<LedgerDb> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const key = await getOrCreateDbKey();
      const db = await SQLite.openDatabaseAsync('foxrain.db');
      // Must be the first statement on an SQLCipher database.
      await db.execAsync(`PRAGMA key = "x'${key}'";`);
      await db.execAsync(SCHEMA);
      const ledger = wrap(db);
      await seedCategories(ledger);
      return ledger;
    })();
  }
  return dbPromise;
}
