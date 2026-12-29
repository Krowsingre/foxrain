// Leaves committed rows only in the WAL: writes them, then kills itself before any checkpoint.
import Database from 'better-sqlite3-multiple-ciphers';
import { join } from 'node:path';
import { KEY } from './upgrade-fixtures';

const db = new Database(join(process.env.DIR!, 'foxrain.db'));
db.pragma(`key='${KEY}'`);
db.pragma('wal_autocheckpoint = 0');
db.exec("INSERT INTO transactions (transaction_id, account_id, date, amount_cents, description) VALUES ('w1', 'a1', '2026-12-04', 700, 'Only in WAL')");
process.kill(process.pid, 'SIGKILL');
