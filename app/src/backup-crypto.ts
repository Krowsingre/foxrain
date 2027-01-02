import { getRandomBytes } from 'expo-crypto';
import { makeBackupCrypto } from './backup-crypto-core';

export const backupCrypto = makeBackupCrypto((n) => getRandomBytes(n));
