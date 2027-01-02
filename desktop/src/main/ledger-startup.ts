// The startup boundary for the books on Windows. Everything that opens the
// ledger goes through here: the safe upgrade, and nothing else that writes.
// Any unexpected error becomes a clear failure state; the ledger, the marker
// and the snapshots are left exactly as they are.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as ledger from '../../../shared/ledger';
import { MESSAGES, markerPath, openLedgerSafely, restoreLatestSnapshot, type Migration } from './safe-upgrade';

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
type MasterCheck = { from: number; now: string; figures: string };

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

function writeDurable(path: string, text: string) {
  const tmp = path + '.tmp';
  writeFileSync(tmp, text);
  const fd = openSync(tmp, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
}

function readCheck(dir: string): MasterCheck | null {
  try {
    return JSON.parse(readFileSync(join(dir, CHECK_FILE), 'utf8')) as MasterCheck;
  } catch {
    return null;
  }
}

/**
 * Opens the books with the P4 Master check around the profiles upgrade (ledger version 7).
 * Books older than 7 are upgraded in three protected steps: to 6; then, with every report
 * figure of the whole ledger worked out and kept in a file, to 7, after which Master must give
 * the same figures to the cent; then on to the latest. If Master differs, the safety copy made
 * by the step to 7 is put back and the books open read-only. The file stays until the check has
 * run, so a crash in between runs it on the next open. Never throws.
 */
export async function openBooksChecked(o: { dir: string; key: string; migrations: Migration[] }): Promise<Books> {
  const latest = o.migrations.reduce((v, m) => Math.max(v, m.to), 0);
  if (latest < PROFILES_VERSION) return openBooks(o);
  const upTo = (n: number) => ({ ...o, migrations: o.migrations.filter((m) => m.to <= n) });
  const checkFile = join(o.dir, CHECK_FILE);
  try {
    const version = ledgerVersion(o);
    let check = readCheck(o.dir);
    const due = version !== null && version < PROFILES_VERSION && !existsSync(markerPath(o.dir));
    if (due || check) {
      if (!check) {
        const a = openBooks(upTo(PROFILES_VERSION - 1));
        if (a.state !== 'ready' || !a.db) return a;
        try {
          const now = new Date().toISOString();
          const figures = await ledger.masterFigures(wrapSqlite(a.db), ledger.WHOLE_LEDGER, new Date(now));
          check = { from: PROFILES_VERSION - 1, now, figures };
          writeDurable(checkFile, JSON.stringify(check));
        } finally {
          a.db.close();
        }
      }
      const b = openBooks(upTo(PROFILES_VERSION));
      if (b.state !== 'ready' || !b.db) return b;
      if ((b.db.pragma('user_version', { simple: true }) as number) !== PROFILES_VERSION) {
        rmSync(checkFile, { force: true });
        b.db.close();
      } else {
        let same = false;
        try {
          const db = wrapSqlite(b.db);
          same = (await ledger.masterFigures(db, await ledger.masterContext(db), new Date(check.now))) === check.figures;
        } catch {
          same = false; // A check that can't run is a failed check.
        }
        b.db.close();
        if (!same) {
          const r = restoreLatestSnapshot({ dir: o.dir, file: 'foxrain.db', key: o.key, migrations: upTo(PROFILES_VERSION).migrations },
            check.from, PROFILES_VERSION, 'Master did not match the whole-ledger reports from before the profiles upgrade');
          if (r.status === 'read-only' && r.message === MESSAGES.restored) rmSync(checkFile, { force: true });
          if (r.status === 'newer') return { state: 'newer', db: null, message: r.message };
          if (r.status === 'ready') return { state: 'ready', db: r.db, message: null };
          return { state: r.db ? 'read-only' : 'failed', db: r.db, message: r.db ? r.message : `${r.message} ${failedMessage(o.dir)}` };
        }
        rmSync(checkFile, { force: true });
      }
    }
  } catch {
    return { state: 'failed', db: null, message: failedMessage(o.dir) };
  }
  return openBooks(o);
}

/** The books' ledger version, or null when there are no books yet or they can't be read. */
function ledgerVersion(o: { dir: string; key: string }): number | null {
  const f = join(o.dir, 'foxrain.db');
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
