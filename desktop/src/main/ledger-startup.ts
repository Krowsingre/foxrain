// The startup boundary for the books on Windows. Everything that opens the
// ledger goes through here: the safe upgrade, and nothing else that writes.
// Any unexpected error becomes a clear failure state; the ledger, the marker
// and the snapshots are left exactly as they are.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as ledger from '../../../shared/ledger';
import { MESSAGES, openLedgerSafely, readMarker, restoreVerifiedSnapshot, snapshotDigest, type Marker, type Migration } from './safe-upgrade';

export type BooksState = 'ready' | 'read-only' | 'newer' | 'failed';

export type Books = {
  state: BooksState;
  db: InstanceType<typeof Database> | null;
  message: string | null;
};

export function failedMessage(dir: string) {
  return (
    'Foxrain could not open your books. Nothing was deleted. ' +
    `Your books and their safety copies are in ${dir} (foxrain.db and the snapshots folder). ` +
    'Close Foxrain and open it again. If this keeps happening, keep that folder as it is and ask for help.'
  );
}

/** Opens the books. Never throws. Writes nothing beyond the protected upgrade. */
export function openBooks(o: { dir: string; key: string; migrations: Migration[]; onVerified?: (m: Marker) => void; keep?: string[] }): Books {
  try {
    const r = openLedgerSafely({ dir: o.dir, file: 'foxrain.db', key: o.key, migrations: o.migrations, onVerified: o.onVerified, keep: o.keep });
    if (r.status === 'newer') return { state: 'newer', db: null, message: r.message };
    if (r.status === 'read-only') {
      return { state: r.db ? 'read-only' : 'failed', db: r.db, message: r.db ? r.message : `${r.message} ${failedMessage(o.dir)}` };
    }
    return { state: 'ready', db: r.db, message: null };
  } catch {
    return { state: 'failed', db: null, message: failedMessage(join(o.dir)) };
  }
}

/** The ledger version that adds profiles. */
export const PROFILES_VERSION = 7;
const CHECK_FILE = 'master-check.json';

type Sqlite = InstanceType<typeof Database>;
/** The ledger interface over a better-sqlite3 connection (the same as the main process uses). */
export function wrapSqlite(s: Sqlite): ledger.LedgerDb {
  return {
    exec: async (q) => void s.exec(q),
    run: async (q, ...p) => void s.prepare(q).run(...p),
    get: async <T,>(q: string, ...p: ledger.SqlValue[]) => (s.prepare(q).get(...p) as T | undefined) ?? null,
    all: async <T,>(q: string, ...p: ledger.SqlValue[]) => s.prepare(q).all(...p) as T[],
    transaction: async (fn) => {
      s.exec('BEGIN');
      try {
        await fn();
        s.exec('COMMIT');
      } catch (e) {
        s.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

/**
 * The pending-check flag. It holds no figures: only which safety copy the step to version 7
 * verified (its file name and digest), so the check compares with, and if need be puts back,
 * exactly that copy. The baseline figures are worked out from that encrypted copy each time.
 */
type Flag = { from: number; snapshot?: string; sha256?: string };

function readFlag(dir: string): Flag | 'none' | 'damaged' {
  const path = join(dir, CHECK_FILE);
  if (!existsSync(path)) return existsSync(path + '.tmp') ? 'damaged' : 'none';
  try {
    const f = JSON.parse(readFileSync(path, 'utf8')) as Flag;
    if (!f || typeof f !== 'object' || f.from !== PROFILES_VERSION - 1) return 'damaged';
    if ((f.snapshot !== undefined && typeof f.snapshot !== 'string') || (f.sha256 !== undefined && typeof f.sha256 !== 'string')) return 'damaged';
    return f;
  } catch {
    return 'damaged';
  }
}

function writeFlag(dir: string, f: Flag) {
  const path = join(dir, CHECK_FILE);
  const tmp = path + '.tmp';
  writeFileSync(tmp, JSON.stringify(f));
  const fd = openSync(tmp, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
}

function clearFlag(dir: string) {
  rmSync(join(dir, CHECK_FILE), { force: true });
  rmSync(join(dir, CHECK_FILE + '.tmp'), { force: true });
}

const snapshotPath = (dir: string, name: string) => join(dir, 'snapshots', basename(name));

/**
 * Opens the books with the P4 Master check around the profiles upgrade (ledger version 7).
 * Books older than 7 are upgraded in protected steps: to 6, then to 7, then to the latest. When
 * the step to 7 is verified, the runner hands over its snapshot, and its name and digest go in
 * the flag before the runner's marker is deleted. Master must then give the same report figures,
 * to the cent, as the whole ledger in that exact copy. If not, that copy (and only that copy,
 * with the same digest) is put back. If the copy is unknown, missing or changed, nothing is
 * replaced: the books stay read-only and the check stays pending. The flagged copy is never
 * pruned while the check is pending. Never throws.
 */
export async function openBooksChecked(o: { dir: string; key: string; migrations: Migration[] }): Promise<Books> {
  const latest = o.migrations.reduce((v, m) => Math.max(v, m.to), 0);
  if (latest < PROFILES_VERSION) return openBooks(o);
  const flagged = () => { const f = readFlag(o.dir); return f !== 'none' && f !== 'damaged' && f.snapshot ? [snapshotPath(o.dir, f.snapshot)] : []; };
  const upTo = (n: number) => ({ ...o, migrations: o.migrations.filter((m) => m.to <= n), keep: flagged() });
  const pendingReadOnly = (): Books => {
    const db = openReadOnly(o);
    return { state: db ? 'read-only' : 'failed', db, message: db ? MESSAGES.unconfirmed : `${MESSAGES.unconfirmed} ${failedMessage(o.dir)}` };
  };
  const setPending = () => { if (readFlag(o.dir) === 'none') writeFlag(o.dir, { from: PROFILES_VERSION - 1 }); };
  // The step to 7 verified: keep exactly its snapshot, before the runner deletes its marker.
  const onVerified = (m: Marker) => {
    if (m.from === PROFILES_VERSION - 1 && m.to === PROFILES_VERSION && m.snapshotSha256) {
      writeFlag(o.dir, { from: m.from, snapshot: basename(m.snapshot), sha256: m.snapshotSha256 });
    }
  };
  try {
    // 1. An interrupted step: finish or undo it with its own target, never beyond.
    const marker = readMarker(o.dir);
    if (marker === 'damaged') return openBooks({ ...o, keep: flagged() });
    if (marker && marker.to < PROFILES_VERSION) {
      const r = openBooks(upTo(marker.to));
      if (r.state !== 'ready' || !r.db) return r;
      r.db.close();
    } else if (marker && marker.from < PROFILES_VERSION) {
      // The step to 7 itself was interrupted: whatever recovery does, check before use.
      setPending();
    }
    // 2. Books before profiles: up to 6, then flag the check before crossing 7.
    const version = ledgerVersion(o);
    if (version !== null && version < PROFILES_VERSION && readFlag(o.dir) === 'none') {
      const a = openBooks(upTo(PROFILES_VERSION - 1));
      if (a.state !== 'ready' || !a.db) return a;
      a.db.close();
      setPending();
    }
    // 3. The step to 7, then the check against the copy it verified.
    if (readFlag(o.dir) !== 'none') {
      const b = openBooks({ ...upTo(PROFILES_VERSION), onVerified });
      if (b.state !== 'ready' || !b.db) return b;
      const flag = readFlag(o.dir);
      const known = flag !== 'none' && flag !== 'damaged' && flag.snapshot && flag.sha256 ? flag as Required<Flag> : null;
      const path = known ? snapshotPath(o.dir, known.snapshot) : null;
      let same: boolean | null = null; // null: the copy can't be trusted, so nothing is compared or replaced
      if (known && path && existsSync(path) && snapshotDigest(path) === known.sha256) {
        let base: Sqlite | null = null;
        try {
          const now = new Date();
          base = new Database(path, { readonly: true, fileMustExist: true });
          base.pragma(`key='${o.key.replace(/'/g, "''")}'`);
          if ((base.pragma('user_version', { simple: true }) as number) === known.from) {
            const before = await ledger.masterFigures(wrapSqlite(base), ledger.WHOLE_LEDGER, now);
            const db = wrapSqlite(b.db);
            same = (await ledger.masterFigures(db, await ledger.masterContext(db), now)) === before;
          }
        } catch {
          same = false; // The copy is verified but the check can't run: a failed check.
        } finally {
          base?.close();
        }
      }
      b.db.close();
      if (same === null) return pendingReadOnly();
      if (!same) {
        const r = restoreVerifiedSnapshot({ dir: o.dir, file: 'foxrain.db', key: o.key, migrations: upTo(PROFILES_VERSION).migrations, keep: [path!] },
          path!, known!.sha256, known!.from, PROFILES_VERSION, 'Master did not match the whole-ledger reports from before the profiles upgrade');
        if (!r) return pendingReadOnly();
        if (r.status === 'read-only' && r.message === MESSAGES.restored) clearFlag(o.dir);
        if (r.status === 'newer') return { state: 'newer', db: null, message: r.message };
        if (r.status === 'ready') return { state: 'ready', db: r.db, message: null };
        return { state: r.db ? 'read-only' : 'failed', db: r.db, message: r.db ? r.message : `${r.message} ${failedMessage(o.dir)}` };
      }
      clearFlag(o.dir);
    }
  } catch {
    return { state: 'failed', db: null, message: failedMessage(o.dir) };
  }
  return openBooks(o);
}

function openReadOnly(o: { dir: string; key: string }): Sqlite | null {
  try {
    const db = new Database(join(o.dir, 'foxrain.db'), { readonly: true, fileMustExist: true });
    db.pragma(`key='${o.key.replace(/'/g, "''")}'`);
    db.prepare('SELECT 1').get();
    return db;
  } catch {
    return null;
  }
}

/** The books' (or a file's in dir) ledger version, or null when there is none or it can't be read. */
function ledgerVersion(o: { dir: string; key: string }, file = 'foxrain.db'): number | null {
  const f = join(o.dir, file);
  if (!existsSync(f)) return null;
  let ro: Sqlite | null = null;
  try {
    ro = new Database(f, { readonly: true, fileMustExist: true });
    ro.pragma(`key='${o.key.replace(/'/g, "''")}'`);
    return ro.pragma('user_version', { simple: true }) as number;
  } catch {
    return null;
  } finally {
    ro?.close();
  }
}

export { MESSAGES };
