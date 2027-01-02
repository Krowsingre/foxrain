// Backup crypto for the iPhone (2B.0): pure-JS, audited libraries, so it runs in React Native.
// Same algorithms and byte layout as the Windows side (desktop/src/main/backup-crypto.ts);
// a desktop test checks each side opens the other's files.
import { gcm } from '@noble/ciphers/aes.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { gzipSync, gunzipSync } from 'fflate';
import type { BackupCrypto } from '../../shared/backup';

export function makeBackupCrypto(randomBytes: (n: number) => Uint8Array): BackupCrypto {
  return {
    randomBytes,
    sha256: (d) => sha256(d),
    scrypt: (password, salt, p) => scryptAsync(password, salt, { N: p.N, r: p.r, p: p.p, dkLen: p.dkLen }),
    encrypt: (key, nonce, plain, aad) => gcm(key, nonce, aad).encrypt(plain),
    decrypt: (key, nonce, sealed, aad) => gcm(key, nonce, aad).decrypt(sealed),
    gzip: (d) => gzipSync(d, { mtime: 0 }),
    gunzip: (d) => gunzipSync(d),
  };
}
