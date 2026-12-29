// Runs one safe upgrade in its own process, so a test can kill it
// (FOXRAIN_TEST_CRASH_AT) with a real SIGKILL / TerminateProcess.
import { openLedgerSafely } from '../src/main/safe-upgrade';
import { KEY, SETS } from './upgrade-fixtures';

const r = openLedgerSafely({ dir: process.env.DIR!, key: KEY, migrations: SETS[process.env.SET ?? 'v2-good'] });
if ('db' in r) r.db?.close();
process.stdout.write(JSON.stringify({ status: r.status, message: 'message' in r ? r.message : null }));
