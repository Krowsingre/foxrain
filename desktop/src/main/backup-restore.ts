// 2B.1 · Back up books and Restore from backup, on Windows.
//
// Backing up: export, seal under the backup password, write to a temporary name, then open it
// again in memory and compare it with what was exported; only then rename it to the chosen name.
//
// Restoring: the current books get a safety copy first (Phase 0's VACUUM INTO). The backup is
// built into new books next to the old ones, encrypted with this device's own key, using
// Foxrain's own schema for the backup's ledger version, then upgraded and verified. A marker
// records the swap; the next launch finishes or undoes it if Foxrain stops part way.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as ledger from '../../../shared/ledger';
import * as B from '../../../shared/backup';
import { backupCrypto } from './backup-crypto';
import { MIGRATIONS, LEDGER_VERSION } from './migrations';
import { openLedgerSafely, readMarker } from './safe-upgrade';
import { wrapSqlite } from './ledger-startup';

type Sqlite = InstanceType<typeof Database>;
type Parsed = ReturnType<typeof B.parseStream>;

export const RESTORE_MARKER = 'restore.json';
const STAGING = 'restore-staging';
const REPLACED = 'foxrain.replaced.db';
const GROWS = new Set(['ledger_meta', 'coverage_intervals']);

export const RESTORE_MESSAGES = {
  upgrading: 'Foxrain is finishing an upgrade of your books. Close Foxrain and open it again, then restore.',
  verify: 'The restored books didn’t pass their checks. Your current books weren’t changed.',
  snapshot: 'Foxrain couldn’t make a safety copy of your current books, so nothing was restored.',
  check: 'The backup file didn’t match what was written. Nothing was saved. Try again.',
} as const;

const sha256 = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const sha256File = (p: string) => sha256(readFileSync(p));

function fsyncPath(p: string) {
  const fd = openSync(p, 'r+');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeDurable(p: string, data: string | Uint8Array) {
  const fd = openSync(p, 'w');
  try {
    writeSync(fd, typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// ---- backing up --------------------------------------------------------------------------

/** Writes a backup of the books to `path`, checked before it takes that name. */
export async function writeBackup(db: ledger.LedgerDb, path: string, password: string, appVersion: string,
  kdf: { N: number; r: number; p: number } = B.KDF): Promise<{ transactions: number }> {
  if (!password) throw new Error('Enter a backup password.');
  const { header, text } = await ledger.serialized(() => B.exportStream(db, appVersion, backupCrypto));
  const sealed = await B.seal(text, password, backupCrypto, kdf);
  const tmp = `${path}.partial`;
  try {
    writeDurable(tmp, sealed);
    // Read it back and open it again, in memory: the same stream, and every table's count and hash.
    const again = await B.unseal(new Uint8Array(readFileSync(tmp)), password, backupCrypto);
    const parsed = B.parseStream(again, LEDGER_VERSION, backupCrypto);
    if (sha256(again) !== sha256(text) || JSON.stringify(parsed.header) !== JSON.stringify(header)) throw new Error(RESTORE_MESSAGES.check);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return { transactions: header.summary.transactions };
}

// ---- restoring ---------------------------------------------------------------------------

/** Opens a backup file with its password. Nothing is written anywhere. */
export async function openBackup(bytes: Uint8Array, password: string): Promise<Parsed> {
  return B.parseStream(await B.unseal(bytes, password, backupCrypto), LEDGER_VERSION, backupCrypto);
}

export type RestorePreview = {
  backup: B.BackupSummary & { created_at: string; app_version: string };
  current: B.BackupSummary;
};

export async function restorePreview(parsed: Parsed, db: ledger.LedgerDb): Promise<RestorePreview> {
  return { backup: { ...parsed.header.summary, created_at: parsed.header.created_at, app_version: parsed.header.app_version }, current: await B.summarize(db) };
}

type Marker = { stage: 'swap'; staged: string; sha256: string; snapshot: string; startedAt: string };

function readRestoreMarker(dir: string): Marker | null | 'damaged' {
  const p = join(dir, RESTORE_MARKER);
  if (!existsSync(p)) return null;
  try {
    const m = JSON.parse(readFileSync(p, 'utf8')) as Marker;
    return m.stage === 'swap' && typeof m.staged === 'string' && typeof m.sha256 === 'string' ? m : 'damaged';
  } catch {
    return 'damaged';
  }
}

/** Test hook: throw at a named point to act like Foxrain stopping there. */
export type Hit = (point: string) => void;

/**
 * Takes the safety copy of the current books (still open, writes held) and builds the restored
 * books next to them. Returns the marker to swap with. The current books aren't changed.
 */
export async function stageRestore(o: { dir: string; key: string; live: Sqlite; parsed: Parsed; hit?: Hit }): Promise<Marker> {
  if (readMarker(o.dir)) throw new Error(RESTORE_MESSAGES.upgrading);
  // 1. Safety copy of the current books (Phase 0's way: VACUUM INTO, then checked).
  const version = o.live.pragma('user_version', { simple: true }) as number;
  const snapDir = join(o.dir, 'snapshots');
  mkdirSync(snapDir, { recursive: true });
  const snapshot = join(snapDir, `foxrain-v${version}-${new Date().toISOString().replace(/[:.]/g, '-')}-before-restore.db`);
  try {
    o.live.exec(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`);
    fsyncPath(snapshot);
    const s = new Database(snapshot, { readonly: true, fileMustExist: true });
    try {
      s.pragma(`key='${o.key.replace(/'/g, "''")}'`);
      if (s.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('integrity');
    } finally {
      s.close();
    }
  } catch {
    rmSync(snapshot, { force: true });
    throw new Error(RESTORE_MESSAGES.snapshot);
  }
  o.hit?.('after-snapshot');
  // 2. New books with Foxrain's own schema for the backup's version, filled, then upgraded.
  const staging = join(o.dir, STAGING);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    const v = o.parsed.header.ledger_version;
    const a = openLedgerSafely({ dir: staging, key: o.key, migrations: MIGRATIONS.filter((m) => m.to <= v) });
    if (a.status !== 'ready') throw new Error(a.status);
    try {
      await B.restoreInto(wrapSqlite(a.db), o.parsed);
    } finally {
      a.db.close();
    }
    o.hit?.('after-fill');
    const b = openLedgerSafely({ dir: staging, key: o.key, migrations: MIGRATIONS });
    if (b.status !== 'ready') throw new Error(b.status);
    try {
      // 3. Verify: integrity, the latest version, and every table the backup holds with its row count.
      if (b.db.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('integrity');
      if ((b.db.pragma('user_version', { simple: true }) as number) !== LEDGER_VERSION) throw new Error('version');
      for (const t of o.parsed.header.tables) {
        const n = (b.db.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get() as { n: number }).n;
        // The restore adds its own notes to ledger_meta, and marks restored coverage (a new
        // interval replaces each old one, which is kept as superseded), so those two only grow.
        if (GROWS.has(t.name) ? n < t.rows : n !== t.rows) throw new Error(`${t.name} count`);
      }
      b.db.pragma('wal_checkpoint(TRUNCATE)');
    } finally {
      b.db.close();
    }
  } catch (e) {
    if (process.env.FOXRAIN_DEBUG) console.error('stage failed', e);
    rmSync(staging, { recursive: true, force: true });
    throw new Error(RESTORE_MESSAGES.verify);
  }
  const staged = join(staging, 'foxrain.db');
  rmSync(`${staged}-wal`, { force: true });
  rmSync(`${staged}-shm`, { force: true });
  fsyncPath(staged);
  const m: Marker = { stage: 'swap', staged, sha256: sha256File(staged), snapshot, startedAt: new Date().toISOString() };
  o.hit?.('before-marker');
  writeDurable(join(o.dir, `${RESTORE_MARKER}.tmp`), JSON.stringify(m));
  renameSync(join(o.dir, `${RESTORE_MARKER}.tmp`), join(o.dir, RESTORE_MARKER));
  o.hit?.('after-marker');
  return m;
}

function cleanUp(dir: string) {
  rmSync(join(dir, REPLACED), { force: true });
  rmSync(join(dir, STAGING), { recursive: true, force: true });
  // A pending Master check (P4) was about the books that were just replaced.
  rmSync(join(dir, 'master-check.json'), { force: true });
  rmSync(join(dir, `${RESTORE_MARKER}.tmp`), { force: true });
  rmSync(join(dir, RESTORE_MARKER), { force: true });
}

/** Puts the old books back where they were and forgets the staged ones. */
function undo(dir: string) {
  const live = join(dir, 'foxrain.db');
  if (!existsSync(live) && existsSync(join(dir, REPLACED))) renameSync(join(dir, REPLACED), live);
  rmSync(join(dir, STAGING), { recursive: true, force: true });
  rmSync(join(dir, `${RESTORE_MARKER}.tmp`), { force: true });
  rmSync(join(dir, RESTORE_MARKER), { force: true });
}

/**
 * The swap, with the current books closed: the old books step aside, the restored ones take their
 * name. Every step can be repeated, so the next launch can finish it from wherever it stopped.
 */
export function finishSwap(dir: string, m: Marker, hit?: Hit): 'restored' | 'undone' {
  const live = join(dir, 'foxrain.db');
  const replaced = join(dir, REPLACED);
  if (existsSync(m.staged)) {
    if (sha256File(m.staged) !== m.sha256) {
      undo(dir);
      return 'undone';
    }
    // Journal files belong to the old books: never let them replay onto the restored ones.
    rmSync(`${live}-wal`, { force: true });
    rmSync(`${live}-shm`, { force: true });
    hit?.('before-step-aside');
    if (existsSync(live)) {
      rmSync(replaced, { force: true });
      renameSync(live, replaced);
    }
    hit?.('after-step-aside');
    renameSync(m.staged, live);
    hit?.('after-rename');
  } else if (!existsSync(live)) {
    // Staged books gone and no books in place: the old ones go back.
    undo(dir);
    return 'undone';
  }
  if (sha256File(live) !== m.sha256) {
    // Something other than the restored books is in place: leave them, put nothing over them.
    rmSync(join(dir, STAGING), { recursive: true, force: true });
    rmSync(join(dir, RESTORE_MARKER), { force: true });
    return 'undone';
  }
  cleanUp(dir);
  return 'restored';
}

/** At launch, before the books open: finishes or undoes a swap that didn't complete. */
export function recoverRestore(dir: string): 'none' | 'restored' | 'undone' {
  const m = readRestoreMarker(dir);
  if (!m) {
    // No marker: anything staged is left over from a restore that never reached the swap.
    rmSync(join(dir, STAGING), { recursive: true, force: true });
    return 'none';
  }
  if (m === 'damaged') {
    undo(dir);
    return 'undone';
  }
  return finishSwap(dir, m);
}

