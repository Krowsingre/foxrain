// The startup boundary for the books on Windows. Everything that opens the
// ledger goes through here: the safe upgrade, and nothing else that writes.
// Any unexpected error becomes a clear failure state; the ledger, the marker
// and the snapshots are left exactly as they are.
import { closeSync, existsSync, fsyncSync, openSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as ledger from '../../../shared/ledger';
import { MESSAGES, openLedgerSafely, readMarker, restoreLatestSnapshot, type Migration } from './safe-upgrade';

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
export function openBooks(o: { dir: string; key: string; migrations: Migration[] }): Books {
  try {
    const r = openLedgerSafely({ dir: o.dir, file: 'foxrain.db', key: o.key, migrations: o.migrations });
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
 * The pending-check flag. It holds no figures: the baseline is worked out again from the
 * encrypted version-6 safety copy each time the check runs. Damaged counts as pending.
 */
function checkPending(dir: string): boolean {
  return existsSync(join(dir, CHECK_FILE)) || existsSync(join(dir, CHECK_FILE + '.tmp'));
}

function setCheckPending(dir: string) {
  const path = join(dir, CHECK_FILE);
  const tmp = path + '.tmp';
  writeFileSync(tmp, JSON.stringify({ from: PROFILES_VERSION - 1 }));
  const fd = openSync(tmp, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
}

function clearCheckPending(dir: string) {
  rmSync(join(dir, CHECK_FILE), { force: true });
  rmSync(join(dir, CHECK_FILE + '.tmp'), { force: true });
}

/** The newest safety copy at version 6: the one the step to version 7 made. */
function baselineSnapshot(o: { dir: string; key: string }): string | null {
  const dir = join(o.dir, 'snapshots');
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith('.db')).sort().reverse();
  for (const f of files) {
    if (ledgerVersion({ dir, key: o.key }, f) === PROFILES_VERSION - 1) return join(dir, f);
  }
  return null;
}

/**
 * Opens the books with the P4 Master check around the profiles upgrade (ledger version 7).
 * Books older than 7 are upgraded in protected steps: to 6, then to 7, then to the latest. After
 * the step to 7, Master must give the same report figures, to the cent, as the whole ledger in
 * the version-6 safety copy that step made. If it doesn't, or the check can't run, that copy is
 * put back (or, with no copy, the books stay read-only). An interrupted earlier step is finished
 * first with its own target, so it can't carry the books past 7 unchecked. A pending flag file,
 * with no figures in it, makes a crash before the check run it on the next open. Never throws.
 */
export async function openBooksChecked(o: { dir: string; key: string; migrations: Migration[] }): Promise<Books> {
  const latest = o.migrations.reduce((v, m) => Math.max(v, m.to), 0);
  if (latest < PROFILES_VERSION) return openBooks(o);
  const upTo = (n: number) => ({ ...o, migrations: o.migrations.filter((m) => m.to <= n) });
  const readOnly = (db: Sqlite | null, message: string): Books =>
    ({ state: db ? 'read-only' : 'failed', db, message: db ? message : `${message} ${failedMessage(o.dir)}` });
  try {
    // 1. An interrupted step: finish or undo it with its own target, never beyond.
    const marker = readMarker(o.dir);
    if (marker === 'damaged') return openBooks(o);
    if (marker && marker.to < PROFILES_VERSION) {
      const r = openBooks(upTo(marker.to));
      if (r.state !== 'ready' || !r.db) return r;
      r.db.close();
    } else if (marker && marker.from < PROFILES_VERSION) {
      // The step to 7 itself was interrupted: whatever recovery does, check before use.
      setCheckPending(o.dir);
    }
    // 2. Books before profiles: up to 6, then flag the check before crossing 7.
    const version = ledgerVersion(o);
    if (version !== null && version < PROFILES_VERSION && !checkPending(o.dir)) {
      const a = openBooks(upTo(PROFILES_VERSION - 1));
      if (a.state !== 'ready' || !a.db) return a;
      a.db.close();
      setCheckPending(o.dir);
    }
    // 3. The step to 7, then the check.
    if (checkPending(o.dir)) {
      const b = openBooks(upTo(PROFILES_VERSION));
      if (b.state !== 'ready' || !b.db) return b;
      const snapshot = baselineSnapshot(o);
      let same = false;
      if (snapshot) {
        let base: Sqlite | null = null;
        try {
          const now = new Date();
          base = new Database(snapshot, { readonly: true, fileMustExist: true });
          base.pragma(`key='${o.key.replace(/'/g, "''")}'`);
          const before = await ledger.masterFigures(wrapSqlite(base), ledger.WHOLE_LEDGER, now);
          const db = wrapSqlite(b.db);
          same = (await ledger.masterFigures(db, await ledger.masterContext(db), now)) === before;
        } catch {
          same = false; // A check that can't run is a failed check.
        } finally {
          base?.close();
        }
      }
      b.db.close();
      if (!snapshot) {
        // Nothing to compare with or put back: keep the flag, allow no writes.
        return readOnly(openReadOnly(o), MESSAGES.unconfirmed);
      }
      if (!same) {
        const r = restoreLatestSnapshot({ dir: o.dir, file: 'foxrain.db', key: o.key, migrations: upTo(PROFILES_VERSION).migrations },
          PROFILES_VERSION - 1, PROFILES_VERSION, 'Master did not match the whole-ledger reports from before the profiles upgrade');
        if (r.status === 'read-only' && r.message === MESSAGES.restored) clearCheckPending(o.dir);
        if (r.status === 'newer') return { state: 'newer', db: null, message: r.message };
        if (r.status === 'ready') return { state: 'ready', db: r.db, message: null };
        return readOnly(r.db, r.message);
      }
      clearCheckPending(o.dir);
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
