// The startup boundary for the books on Windows. Everything that opens the
// ledger goes through here: the safe upgrade, and nothing else that writes.
// Any unexpected error becomes a clear failure state; the ledger, the marker
// and the snapshots are left exactly as they are.
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { MESSAGES, openLedgerSafely, type Migration } from './safe-upgrade';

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

export { MESSAGES };
