// Phase 0 · Safe upgrades (docs/plans/2026-12-25-next-phase-plan.md).
//
// Opens the encrypted ledger, and before any change to stored data:
//   takes an encrypted snapshot with VACUUM INTO, verifies it,
//   migrates and checks inside one transaction,
//   checkpoints, closes, and verifies again on a read-only connection,
// and restores the snapshot if anything fails. A durable marker file
// records each stage, so a crash at any point is finished or undone on the
// next launch before the books can be used.
//
// Pure Node (no Electron), so the tests can run it in a child process and
// kill it at every stage.
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';

type Sqlite = InstanceType<typeof Database>;

export type Migration = {
  /** The user_version this migration brings the ledger to. */
  to: number;
  /** Schema and data changes. Runs inside the upgrade transaction. */
  up: (db: Sqlite) => void;
  /** Tables whose existing rows this migration is allowed to change (default: none). */
  changesRowsIn?: string[];
  /** Tables this migration may fill only if they were empty; otherwise their rows must not change. */
  fillsEmpty?: string[];
  /** Run with foreign keys off (SQLite's table rebuild). The runner's foreign_key_check inside the transaction still has to pass. */
  foreignKeysOff?: boolean;
  /** Extra checks after `up`, inside the transaction. Throw to roll back. */
  check?: (db: Sqlite) => void;
  /** Extra checks on the read-only connection after commit. Throw to restore. */
  verifyAfterCommit?: (db: Sqlite) => void;
};

export type TableManifest = { count: number; columns: string[]; checksum: string };
export type Manifest = Record<string, TableManifest>;

export type Stage =
  | 'snapshot'
  | 'migrate'
  | 'verified'
  | 'restore_staging'
  | 'restore_replacing'
  | 'restore_verifying'
  | 'restore_done';

export type Marker = {
  from: number;
  to: number;
  snapshot: string;
  stage: Stage;
  startedAt: string;
  manifest?: Manifest;
  snapshotSha256?: string;
  restoreAttempts?: number;
  /** Why a restore was started, shown afterwards. */
  reason?: string;
};

type Checkpoint = { busy: number; log: number; checkpointed: number };

function checkpoint(o: Options, db: Sqlite): boolean {
  const cp = o.checkpoint ? o.checkpoint(db) : (db.pragma('wal_checkpoint(TRUNCATE)') as Checkpoint[])[0];
  return !!cp && cp.busy === 0 && cp.log === cp.checkpointed;
}

export type OpenResult =
  | { status: 'ready'; db: Sqlite; upgraded: { from: number; to: number } | null }
  | { status: 'read-only'; db: Sqlite | null; message: string }
  | { status: 'newer'; message: string };

export type Options = {
  dir: string;
  file?: string;
  key: string;
  migrations: Migration[];
  keepSnapshots?: number;
  /**
   * Called with the verified marker just before it is deleted, so a later check (the profiles
   * upgrade's Master check) can keep the exact snapshot and digest this upgrade verified.
   */
  onVerified?: (m: Marker) => void;
  /** Snapshots never pruned, such as one a pending check still needs. */
  keep?: string[];
  /** Test hooks. */
  freeBytes?: () => number;
  /** Replaces the WAL checkpoint, to test a failed one. */
  checkpoint?: (db: Sqlite) => Checkpoint;
  onPoint?: (point: string, ctx: { dir: string; ledger: string; snapshot?: string }) => void;
};

const MARKER = 'foxrain-upgrade.json';
const SNAPSHOT_DIR = 'snapshots';

export const MESSAGES = {
  newer: 'These books were saved by a newer version of Foxrain. Update Foxrain to open them.',
  unconfirmed: 'Foxrain could not confirm your last upgrade. Your books are read-only until this is fixed.',
  failed: 'Foxrain could not upgrade your books. Nothing was changed. Your books are read-only.',
  restored: 'Foxrain could not finish upgrading your books, so it put back the copy it made first. Your books are read-only.',
  space: (needed: number) =>
    `Foxrain needs ${Math.ceil(needed / 1048576)} MB of free disk space to upgrade your books safely. Your books are read-only.`,
  snapshot: 'Foxrain could not make a safety copy of your books, so it did not upgrade them. Your books are read-only.',
  missing: 'Foxrain could not find your books, but it has safety copies of them. Your books are read-only until this is fixed.',
};

/** Crash points for the tests: FOXRAIN_TEST_CRASH_AT=<point> kills the process there. */
function hit(o: Options, point: string, ctx: { dir: string; ledger: string; snapshot?: string }) {
  o.onPoint?.(point, ctx);
  if (process.env.FOXRAIN_TEST_CRASH_AT === point) process.kill(process.pid, 'SIGKILL');
}

// ---- files ---------------------------------------------------------------------

function fsyncFile(path: string) {
  const fd = openSync(path, 'r+');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Directory fsync makes renames durable. Windows can't open a directory this way, and NTFS journals renames. */
function fsyncDir(dir: string) {
  if (process.platform === 'win32') return;
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function removeJournals(ledger: string) {
  for (const ext of ['-wal', '-shm', '-journal']) rmSync(ledger + ext, { force: true });
}

// ---- marker ------------------------------------------------------------------------

export function markerPath(dir: string) {
  return join(dir, MARKER);
}

/** The marker, null if there is none, or 'damaged' if it can't be read. */
export function readMarker(dir: string): Marker | null | 'damaged' {
  const p = markerPath(dir);
  if (!existsSync(p)) return null;
  try {
    const m = JSON.parse(readFileSync(p, 'utf8')) as Marker;
    if (!m || typeof m !== 'object' || typeof m.stage !== 'string' || typeof m.to !== 'number' || typeof m.snapshot !== 'string') {
      return 'damaged';
    }
    return m;
  } catch {
    return 'damaged';
  }
}

/** Temporary file, fsync, rename over the old marker, fsync the directory: always the old marker or the new one, whole. */
function writeMarker(o: Options, m: Marker, ledger: string) {
  const p = markerPath(o.dir);
  const tmp = p + '.tmp';
  const fd = openSync(tmp, 'w');
  try {
    writeSync(fd, JSON.stringify(m));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  hit(o, `marker-tmp:${m.stage}`, { dir: o.dir, ledger, snapshot: m.snapshot });
  renameSync(tmp, p);
  fsyncDir(o.dir);
}

function deleteMarker(o: Options) {
  rmSync(markerPath(o.dir) + '.tmp', { force: true });
  rmSync(markerPath(o.dir), { force: true });
  fsyncDir(o.dir);
}

// ---- database ---------------------------------------------------------------------

function open(path: string, key: string, readonly = false): Sqlite {
  const db = new Database(path, readonly ? { readonly: true, fileMustExist: true } : {});
  db.pragma(`key='${key.replace(/'/g, "''")}'`);
  return db;
}

function userVersion(db: Sqlite): number {
  return db.pragma('user_version', { simple: true }) as number;
}

function tables(db: Sqlite): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as { name: string }[]
  ).map((r) => r.name);
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Row count and a SHA-256 over every row (selected columns, in a fixed order) of one table. */
function tableManifest(db: Sqlite, table: string, columns?: string[]): TableManifest {
  const cols =
    columns ??
    (db.prepare(`PRAGMA table_info(${q(table)})`).all() as { name: string }[]).map((c) => c.name);
  const list = cols.map(q).join(', ');
  const order = cols.map((_c, i) => String(i + 1)).join(', ');
  const hash = createHash('sha256');
  let count = 0;
  for (const row of db.prepare(`SELECT ${list} FROM ${q(table)} ORDER BY ${order}`).raw().iterate() as Iterable<unknown[]>) {
    count++;
    hash.update(
      JSON.stringify(row, (_k, v) =>
        Buffer.isBuffer(v) ? `x'${v.toString('hex')}'` : typeof v === 'bigint' ? v.toString() : v,
      ),
    );
    hash.update('\n');
  }
  return { count, columns: cols, checksum: hash.digest('hex') };
}

export function manifest(db: Sqlite): Manifest {
  const m: Manifest = {};
  for (const t of tables(db)) m[t] = tableManifest(db, t);
  return m;
}

/** integrity_check and foreign_key_check; throws with the first problem. */
function checkIntegrity(db: Sqlite) {
  const ic = db.pragma('integrity_check', { simple: true });
  if (ic !== 'ok') throw new Error(`integrity_check: ${String(ic)}`);
  const fk = db.pragma('foreign_key_check') as unknown[];
  if (fk.length) throw new Error(`foreign_key_check: ${fk.length} problem(s)`);
}

/** Every table in `expected` is present with the same rows. */
export function checkSame(db: Sqlite, expected: Manifest) {
  const live = new Set(tables(db));
  for (const [t, e] of Object.entries(expected)) {
    if (!live.has(t)) throw new Error(`table ${t} is missing`);
    const got = tableManifest(db, t, e.columns);
    if (got.count !== e.count) throw new Error(`table ${t}: ${got.count} rows, expected ${e.count}`);
    if (got.checksum !== e.checksum) throw new Error(`table ${t}: rows differ`);
  }
}

/** After a migration: every earlier table survives, with the same rows unless the migration says it changes them. */
function checkAfterMigration(db: Sqlite, before: Manifest, migrations: Migration[]) {
  const changed = new Set(migrations.flatMap((m) => m.changesRowsIn ?? []));
  const fills = new Set(migrations.flatMap((m) => m.fillsEmpty ?? []));
  const live = new Set(tables(db));
  for (const [t, e] of Object.entries(before)) {
    if (!live.has(t)) throw new Error(`table ${t} is missing after the upgrade`);
    if (changed.has(t)) continue;
    if (fills.has(t) && e.count === 0) continue;
    const got = tableManifest(db, t, e.columns);
    if (got.count !== e.count) throw new Error(`table ${t}: ${got.count} rows after the upgrade, expected ${e.count}`);
    if (got.checksum !== e.checksum) throw new Error(`table ${t}: rows changed by the upgrade`);
  }
}

// ---- snapshots ---------------------------------------------------------------------

function snapshotDir(o: Options) {
  return join(o.dir, SNAPSHOT_DIR);
}

function snapshotFiles(o: Options): string[] {
  const d = snapshotDir(o);
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith('.db'))
    .sort()
    .map((f) => join(d, f));
}

/** Keep the newest few; never remove one a marker names. */
function pruneSnapshots(o: Options, handedOver?: string) {
  const keep = o.keepSnapshots ?? 3;
  const m = readMarker(o.dir);
  const named = m && m !== 'damaged' ? m.snapshot : undefined;
  const all = snapshotFiles(o);
  const kept = new Set([...(o.keep ?? []), ...(handedOver ? [handedOver] : [])].map((k) => basename(k)));
  for (const f of all.slice(0, Math.max(0, all.length - keep))) if (f !== named && !kept.has(basename(f))) rmSync(f, { force: true });
}

// ---- the upgrade -----------------------------------------------------------------------

function latestVersion(migrations: Migration[]) {
  return migrations.reduce((v, m) => Math.max(v, m.to), 0);
}

function pending(migrations: Migration[], from: number) {
  return migrations.filter((m) => m.to > from).sort((a, b) => a.to - b.to);
}

/** Open the ledger, finishing or undoing an interrupted upgrade first, and upgrading it if it's older. */
export function openLedgerSafely(o: Options): OpenResult {
  mkdirSync(o.dir, { recursive: true });
  const ledger = join(o.dir, o.file ?? 'foxrain.db');

  // Step 1: the marker is read before the ledger is opened or created.
  const marker = readMarker(o.dir);
  if (marker === 'damaged') {
    // Don't guess what an unreadable marker meant: change nothing, keep everything.
    return { status: 'read-only', db: existsSync(ledger) ? safeOpenReadOnly(ledger, o.key) : null, message: MESSAGES.unconfirmed };
  }
  if (marker) {
    // An upgrade started by a newer Foxrain is not this version's to finish or undo.
    if (marker.to > latestVersion(o.migrations)) return { status: 'newer', message: MESSAGES.newer };
    const r = recover(o, ledger, marker);
    if (r) return r;
  }

  if (!existsSync(ledger) && snapshotFiles(o).length) {
    return { status: 'read-only', db: null, message: MESSAGES.missing };
  }
  return upgrade(o, ledger);
}

function upgrade(o: Options, ledger: string): OpenResult {
  const db = open(ledger, o.key);
  try {
    return upgradeWith(o, ledger, db);
  } catch (e) {
    // Never leave the exclusive lock held: a failure must not lock the books.
    db.close();
    throw e;
  }
}

function upgradeWith(o: Options, ledger: string, db: Sqlite): OpenResult {
  const latest = latestVersion(o.migrations);
  const ctx = { dir: o.dir, ledger };

  // Step 2: exclusive lock for the whole upgrade connection's life.
  db.pragma('locking_mode = EXCLUSIVE');
  db.exec('BEGIN EXCLUSIVE; COMMIT;');
  hit(o, 'locked', ctx);

  // Step 4
  const from = userVersion(db);
  if (from === latest) {
    db.close();
    return { status: 'ready', db: open(ledger, o.key), upgraded: null };
  }
  if (from > latest) {
    db.close();
    return { status: 'newer', message: MESSAGES.newer };
  }

  // A new, empty ledger has nothing to protect: build it in one transaction.
  if (from === 0 && tables(db).length === 0) {
    try {
      db.transaction(() => {
        for (const m of pending(o.migrations, 0)) {
          m.up(db);
          m.check?.(db);
        }
        checkIntegrity(db);
        db.pragma(`user_version = ${latest}`);
      }).exclusive();
    } finally {
      db.close();
    }
    return { status: 'ready', db: open(ledger, o.key), upgraded: { from, to: latest } };
  }

  // Step 5: space for the snapshot, then the marker.
  const size = statSync(ledger).size + (existsSync(ledger + '-wal') ? statSync(ledger + '-wal').size : 0);
  const free = o.freeBytes ? o.freeBytes() : Number(statfsSync(o.dir).bavail) * Number(statfsSync(o.dir).bsize);
  if (free < size * 2) {
    db.close();
    return { status: 'read-only', db: open(ledger, o.key, true), message: MESSAGES.space(size * 2) };
  }
  mkdirSync(snapshotDir(o), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const snapshot = join(snapshotDir(o), `foxrain-v${from}-${stamp}.db`);
  const marker: Marker = { from, to: latest, snapshot, stage: 'snapshot', startedAt: new Date().toISOString() };
  writeMarker(o, marker, ledger);
  hit(o, 'after-marker', { ...ctx, snapshot });

  // Step 6: snapshot and verify it against the live ledger, every table.
  let before: Manifest;
  try {
    db.exec(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`);
    hit(o, 'after-vacuum', { ...ctx, snapshot });
    fsyncFile(snapshot);
    fsyncDir(dirname(snapshot));
    before = manifest(db);
    const snap = open(snapshot, o.key, true);
    try {
      checkIntegrity(snap);
      checkSame(snap, before);
      if (userVersion(snap) !== from) throw new Error('snapshot has a different version');
    } finally {
      snap.close();
    }
  } catch {
    db.close();
    rmSync(snapshot, { force: true });
    deleteMarker(o);
    return { status: 'read-only', db: open(ledger, o.key, true), message: MESSAGES.snapshot };
  }
  marker.manifest = before;
  marker.snapshotSha256 = sha256File(snapshot);
  marker.stage = 'migrate';
  writeMarker(o, marker, ledger);
  hit(o, 'after-snapshot-verified', { ...ctx, snapshot });

  // Step 7: migrate and check in one transaction; user_version last.
  const steps = pending(o.migrations, from);
  const fkOff = steps.some((m) => m.foreignKeysOff);
  if (fkOff) db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      for (const m of steps) {
        m.up(db);
        m.check?.(db);
      }
      checkIntegrity(db);
      checkAfterMigration(db, before, steps);
      hit(o, 'mid-transaction', { ...ctx, snapshot });
      db.pragma(`user_version = ${latest}`);
    }).exclusive();
  } catch {
    // Rolled back. Confirm the live ledger still matches the snapshot.
    try {
      checkSame(db, before);
      db.close();
      deleteMarker(o);
      return { status: 'read-only', db: open(ledger, o.key, true), message: MESSAGES.failed };
    } catch {
      db.close();
      return restore(o, ledger, { ...marker, reason: 'rollback did not match the snapshot' });
    }
  }
  if (fkOff) db.pragma('foreign_keys = ON');
  hit(o, 'after-commit', { ...ctx, snapshot });

  // Step 8.1: checkpoint (and check it worked), then close: this releases the exclusive lock.
  const checkpointed = checkpoint(o, db);
  db.close();
  if (!checkpointed) return restore(o, ledger, { ...marker, reason: 'checkpoint failed' });
  hit(o, 'after-checkpoint-close', { ...ctx, snapshot });

  // Step 8.3: verify on a read-only connection.
  if (!verifyCommitted(o, ledger, marker, steps)) return restore(o, ledger, { ...marker, reason: 'verification after commit failed' });
  hit(o, 'after-post-check', { ...ctx, snapshot });

  // Step 8.4
  marker.stage = 'verified';
  writeMarker(o, marker, ledger);
  hit(o, 'after-verified', { ...ctx, snapshot });

  // Step 9
  return finish(o, ledger, { from, to: latest }, marker);
}

function verifyCommitted(o: Options, ledger: string, marker: Marker, steps: Migration[]): boolean {
  let ro: Sqlite | null = null;
  try {
    ro = open(ledger, o.key, true);
    if (userVersion(ro) !== marker.to) return false;
    checkIntegrity(ro);
    checkAfterMigration(ro, marker.manifest ?? {}, steps);
    for (const m of steps) m.verifyAfterCommit?.(ro);
    return true;
  } catch {
    return false;
  } finally {
    ro?.close();
  }
}

function finish(o: Options, ledger: string, upgraded: { from: number; to: number }, m: Marker): OpenResult {
  cleanUp(o, m);
  return { status: 'ready', db: open(ledger, o.key), upgraded };
}

// ---- recovery ----------------------------------------------------------------------------

/** The upgrade finished and was verified: clean up. The normal open then checks the version again and runs any later migrations. */
function cleanUp(o: Options, m: Marker) {
  o.onVerified?.({ ...m, stage: 'verified' });
  deleteMarker(o);
  // A copy handed over to onVerified is still needed by the caller, so it is never pruned here.
  pruneSnapshots(o, o.onVerified ? m.snapshot : undefined);
}

/** Returns a result, or null to carry on with a normal open (and upgrade). */
function recover(o: Options, ledger: string, m: Marker): OpenResult | null {
  switch (m.stage) {
    case 'snapshot':
      // The live ledger was not changed. Throw away the partial snapshot and start again.
      rmSync(m.snapshot, { force: true });
      deleteMarker(o);
      return null;

    case 'migrate': {
      if (!existsSync(ledger)) return restore(o, ledger, { ...m, reason: 'ledger missing' });
      const db = open(ledger, o.key);
      let v: number;
      try {
        v = userVersion(db);
        if (v === m.from) {
          // Never committed. Confirm, then start again.
          try {
            checkSame(db, m.manifest ?? {});
          } catch {
            db.close();
            return restore(o, ledger, { ...m, reason: 'ledger did not match the snapshot' });
          }
          db.close();
          deleteMarker(o);
          return null;
        }
        // Committed: make sure the WAL is in the main file before the read-only check.
        const checkpointed = checkpoint(o, db);
        db.close();
        if (!checkpointed) return restore(o, ledger, { ...m, reason: 'checkpoint failed' });
      } catch {
        try {
          db.close();
        } catch {
          // already closed
        }
        return restore(o, ledger, { ...m, reason: 'could not read the ledger' });
      }
      const steps = pending(o.migrations, m.from).filter((s) => s.to <= m.to);
      if (!verifyCommitted(o, ledger, m, steps)) return restore(o, ledger, { ...m, reason: 'verification after commit failed' });
      writeMarker(o, { ...m, stage: 'verified' }, ledger);
      cleanUp(o, m);
      return null;
    }

    case 'verified':
      // Never recreate a missing ledger: put the snapshot back instead.
      if (!existsSync(ledger)) return restore(o, ledger, { ...m, reason: 'ledger missing' });
      cleanUp(o, m);
      return null;

    case 'restore_staging':
    case 'restore_replacing':
    case 'restore_verifying':
    case 'restore_done':
      return restore(o, ledger, m);
  }
}

/**
 * Put the snapshot back. The snapshot itself is never moved or changed: a
 * staged copy is checked against the manifest and renamed over the ledger.
 * Each stage is recorded, so this can run again from any point.
 */
function restore(o: Options, ledger: string, m: Marker): OpenResult {
  try {
    return restoreSteps(o, ledger, m);
  } catch {
    // A failed copy, rename or full disk: the snapshot and the marker stay, nothing is guessed.
    rmSync(ledger + '.restore', { force: true });
    return {
      status: 'read-only',
      db: existsSync(ledger) ? safeOpenReadOnly(ledger, o.key) : null,
      message: MESSAGES.unconfirmed,
    };
  }
}

function restoreSteps(o: Options, ledger: string, m: Marker): OpenResult {
  const staged = ledger + '.restore';
  const ctx = { dir: o.dir, ledger, snapshot: m.snapshot };
  const unconfirmed = (): OpenResult => ({
    status: 'read-only',
    db: existsSync(ledger) ? safeOpenReadOnly(ledger, o.key) : null,
    message: MESSAGES.unconfirmed,
  });

  // Without a verified snapshot there is nothing safe to restore.
  if (!m.manifest || !m.snapshotSha256 || !existsSync(m.snapshot) || sha256File(m.snapshot) !== m.snapshotSha256) {
    return unconfirmed();
  }

  let stage: Stage = m.stage.startsWith('restore_') ? m.stage : 'restore_staging';
  let attempts = m.restoreAttempts ?? 0;
  const record = (s: Stage) => {
    stage = s;
    writeMarker(o, { ...m, stage: s, restoreAttempts: attempts }, ledger);
  };
  if (stage === 'restore_staging') record('restore_staging');

  for (;;) {
    switch (stage) {
      case 'restore_staging': {
        if (attempts >= 3) return unconfirmed();
        attempts++;
        rmSync(staged, { force: true });
        copyDurably(o, m.snapshot, staged, ctx);
        fsyncDir(dirname(staged));
        hit(o, 'restore-after-copy', ctx);
        if (!matchesSnapshot(staged, o.key, m)) {
          rmSync(staged, { force: true });
          record('restore_staging');
          continue;
        }
        hit(o, 'restore-after-check', ctx);
        record('restore_replacing');
        continue;
      }
      case 'restore_replacing': {
        if (existsSync(staged)) {
          removeJournals(ledger);
          hit(o, 'restore-after-journal-delete', ctx);
          renameSync(staged, ledger);
          fsyncDir(dirname(ledger));
        }
        hit(o, 'restore-after-rename', ctx);
        record('restore_verifying');
        continue;
      }
      case 'restore_verifying': {
        if (!existsSync(ledger) || !matchesSnapshot(ledger, o.key, m)) {
          record('restore_staging');
          continue;
        }
        hit(o, 'restore-after-verify', ctx);
        record('restore_done');
        continue;
      }
      case 'restore_done': {
        hit(o, 'restore-before-marker-delete', ctx);
        deleteMarker(o);
        return { status: 'read-only', db: safeOpenReadOnly(ledger, o.key), message: MESSAGES.restored };
      }
      default:
        return unconfirmed();
    }
  }
}

function matchesSnapshot(path: string, key: string, m: Marker): boolean {
  if (sha256File(path) !== m.snapshotSha256) return false;
  let db: Sqlite | null = null;
  try {
    db = open(path, key, true);
    checkIntegrity(db);
    checkSame(db, m.manifest ?? {});
    return userVersion(db) === m.from;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

function safeOpenReadOnly(path: string, key: string): Sqlite | null {
  try {
    return open(path, key, true);
  } catch {
    return null;
  }
}

/** Copy in chunks and fsync. The source is only ever read. */
function copyDurably(o: Options, from: string, to: string, ctx: { dir: string; ledger: string; snapshot?: string }) {
  const src = openSync(from, 'r');
  const dst = openSync(to, 'w');
  try {
    const buf = Buffer.alloc(64 * 1024);
    let first = true;
    for (;;) {
      const n = readSync(src, buf, 0, buf.length, null);
      if (n === 0) break;
      writeSync(dst, buf, 0, n);
      if (first) {
        first = false;
        hit(o, 'restore-during-copy', ctx);
      }
    }
    fsyncSync(dst);
  } finally {
    closeSync(src);
    closeSync(dst);
  }
}

/**
 * Puts back one exact, verified safety copy, when a check that runs after the upgrade (the
 * profiles upgrade's Master check) fails. The copy must still have the digest recorded when the
 * upgrade verified it; nothing else is ever chosen instead. Uses the same staged, resumable
 * restore as a failed upgrade: the marker is written first, so a crash part way through
 * finishes on the next open. The live ledger must be closed. Returns null, changing nothing,
 * when the copy is missing or doesn't match.
 */
export function restoreVerifiedSnapshot(o: Options, snapshot: string, sha256: string, from: number, to: number, reason: string): OpenResult | null {
  const ledger = join(o.dir, o.file ?? 'foxrain.db');
  if (!existsSync(snapshot) || sha256File(snapshot) !== sha256) return null;
  let snap: Sqlite | null = null;
  let m: Manifest;
  try {
    snap = open(snapshot, o.key, true);
    if (userVersion(snap) !== from) return null;
    m = manifest(snap);
  } catch {
    return null;
  } finally {
    snap?.close();
  }
  const marker: Marker = { from, to, snapshot, stage: 'restore_staging', startedAt: new Date().toISOString(), manifest: m, snapshotSha256: sha256, reason };
  writeMarker(o, marker, ledger);
  return restore(o, ledger, marker);
}

/** The digest the runner records for a snapshot, for a check that compares against it later. */
export function snapshotDigest(path: string): string {
  return sha256File(path);
}

export const _test = { snapshotFiles, basename };

// ---- write gate ---------------------------------------------------------------------------

/** Refuses Foxrain's own writes while the books are upgrading, read-only or from a newer version. */
export class WriteGate {
  private reason: string | null = 'Foxrain is upgrading your books.';
  open() {
    this.reason = null;
  }
  close(reason: string) {
    this.reason = reason;
  }
  get blocked(): string | null {
    return this.reason;
  }
  assertWritable() {
    if (this.reason) throw new Error(this.reason);
  }
}
