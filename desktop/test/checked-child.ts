// Runs the checked open (the profiles upgrade with its Master check) in its own process, so a
// test can kill it at a runner point (FOXRAIN_TEST_CRASH_AT).
import { MIGRATIONS } from '../src/main/migrations';
import { openBooksChecked } from '../src/main/ledger-startup';
import { KEY } from './upgrade-fixtures';

openBooksChecked({ dir: process.env.DIR!, key: KEY, migrations: MIGRATIONS }).then((b) => {
  b.db?.close();
  process.stdout.write(JSON.stringify({ state: b.state }));
});
