// Backup crypto for Windows (2B.0): Node's own crypto and zlib. Same algorithms and byte
// layout as the iPhone side (app/src/backup-crypto-core.ts).
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { BackupCrypto } from '../../../shared/backup';

const u8 = (b: Buffer) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

export const backupCrypto: BackupCrypto = {
  randomBytes: (n) => u8(randomBytes(n)),
  sha256: (d) => u8(createHash('sha256').update(d).digest()),
  scrypt: (password, salt, p) =>
    new Promise((resolve, reject) =>
      scrypt(Buffer.from(password, 'utf8'), salt, p.dkLen, { N: p.N, r: p.r, p: p.p, maxmem: 256 * p.N * p.r + 16 * 1024 * 1024 }, (e, k) =>
        e ? reject(e) : resolve(u8(k)))),
  encrypt: (key, nonce, plain, aad) => {
    const c = createCipheriv('aes-256-gcm', key, nonce);
    c.setAAD(aad);
    return u8(Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]));
  },
  decrypt: (key, nonce, sealed, aad) => {
    if (sealed.length < 16) throw new Error('short');
    const d = createDecipheriv('aes-256-gcm', key, nonce);
    d.setAAD(aad);
    d.setAuthTag(sealed.subarray(sealed.length - 16));
    return u8(Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]));
  },
  gzip: (d) => u8(gzipSync(d)),
  gunzip: (d) => u8(gunzipSync(d)),
};
