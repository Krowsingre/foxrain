// Phase 0 of docs/plans/2026-12-25-next-phase-plan.md: before an update changes
// stored data, copy the encrypted database file as it is. The copy uses the same
// key, so it opens on this Windows account. It is not a backup to another computer.
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

/** Copies dbPath into dir as foxrain-v<from>-<timestamp>.db, keeps the newest `keep`, returns the copy's path. */
export function snapshotDatabase(dbPath: string, dir: string, fromVersion: number, keep = 3): string {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = join(dir, `foxrain-v${fromVersion}-${stamp}.db`);
  copyFileSync(dbPath, dest);
  if (statSync(dest).size !== statSync(dbPath).size) {
    rmSync(dest, { force: true });
    throw new Error('Could not copy your books before updating them.');
  }
  for (const extra of ['-wal', '-shm']) if (existsSync(dbPath + extra)) copyFileSync(dbPath + extra, dest + extra);
  const old = readdirSync(dir)
    .filter((f) => /^foxrain-v\d+-.*\.db$/.test(f))
    .sort()
    .reverse()
    .slice(keep);
  for (const f of old) for (const extra of ['', '-wal', '-shm']) rmSync(join(dir, f + extra), { force: true });
  return dest;
}

export const snapshotName = (p: string) => basename(p);
