// Phase 0: the pre-update copy opens with the same key and only the newest 3 are kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { snapshotDatabase } from '../src/main/snapshot';

test('snapshot copies the encrypted file, opens with the same key, keeps the newest 3', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxrain-snap-'));
  const dbPath = join(dir, 'foxrain.db');
  const s = new Database(dbPath);
  s.pragma("key='k'");
  s.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('kept')");
  let last = '';
  for (let i = 0; i < 5; i++) {
    last = snapshotDatabase(dbPath, join(dir, 'snapshots'), 1);
    await new Promise((r) => setTimeout(r, 5));
  }
  s.close();
  assert.equal(readdirSync(join(dir, 'snapshots')).filter((f) => f.endsWith('.db')).length, 3);
  const c = new Database(last);
  c.pragma("key='k'");
  assert.deepEqual(c.prepare('SELECT v FROM t').all(), [{ v: 'kept' }]);
  c.close();
  const wrong = new Database(last);
  wrong.pragma("key='other'");
  assert.throws(() => wrong.prepare('SELECT v FROM t').all());
  wrong.close();
  rmSync(dir, { recursive: true, force: true });
});
