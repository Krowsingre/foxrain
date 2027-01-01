# Foxrain next-phase plan (revision 5)

25 December 2026 · Krowsingre Publishing · Base: `main` at `a3c76f5` (desktop 0.7.2)

Revision 5 answers the fourth audit's findings 1 and 6: a restore that can safely repeat after a crash, and backups that keep coverage evidence without resuming old cursors ([fourth audit response](#fourth-audit-response-revision-5)). Revision 4 adds the third audit's final Phase 0 and backup safeguards ([third audit response](#third-audit-response-revision-4)). Revision 3 answers the [re-audit of revision 2](#re-audit-response-revision-3) (12 findings, F01 to F12). Revision 2 answered the [first plan audit](#first-audit-response-revision-2) (14 findings), on top of the [0.7.1 assessment](../audits/2026-12-25-foxrain-assessment.md). **Nothing in Phases 0 to 3 is built or released.** A draft of the duplicate change is paused, unmerged, at `114be2f` on `claude/project-thread-ii37ys`. It stays separate and will be redone against this revision; nothing from it is merged until it meets this specification.

Both audits accepted the phase order: Phase 0 first, Phase 1 split into 1A and 1B, backup (2B) before disconnect (2A), 2C as design only, and Phase 3 needing its own specifications.

## Release template

Every release below states:

- **Scope:** what changes for you.
- **Data model:** columns and tables.
- **Migration:** what happens to an existing ledger, including user decisions.
- **Failure recovery:** what happens when something fails partway.
- **Tests:** permanent regression tests in `desktop/test/`, run in CI. Report tests compute expected totals from the fixture by hand, never from the CSV, and check gross income and gross expenses separately from net profit.
- **Done when:** the check that closes the release.

## Cross-cutting rules

These apply to every release.

1. **One reporting policy.** A single module in `shared/ledger.ts` defines which rows count, and every path uses it: profit and loss, daily totals, the summary metrics, the report CSV, transaction counts, category totals, review counts and report drill-downs. No other code may filter on duplicate, pending, use or currency state for reporting. A test runs every path on one fixture and checks that they agree.
2. **Decisions are records, not side effects.** Anything you decide (category, use, duplicate verdict, transfer pairing, refund link, manual blank) is stored as your decision with its own provenance. Automatic matching can propose and can ask you to reconsider, but never clears a decision.
3. **Provenance values.** `you`, `rule`, `plaid` (auto sort), `refund` (refund suggestion), `transfer` (pairing suggestion), `account` (account default). A suggestion never pretends to be a rule or a manual choice.
4. **Nothing destructive before 2A.** Until nondestructive disconnect exists, no new screen offers removal or deletion as a fix.
5. **No silent inference of past intent.** Where the existing database can't say whether you made a choice, the migrated record is marked `legacy`, kept exactly as it is, and only changes with a preview and your confirmation.
6. **History never becomes inaccessible.** No migration may make past totals unavailable without a recovery workflow and the last reported values kept as labelled reference figures.
7. **A clean report must be a correct report.** Any condition that could make a total wrong (possible or orphaned duplicates, unverified currency, undecided use, unpaired possible transfers, stale banks, unfinished upgrades) marks the report Provisional with its amount at risk. This is the highest priority of every phase.

## Status

| Release | Status |
| --- | --- |
| Phase 0 | Built and released: desktop 0.8.0 (PR #12) and fixes in 0.8.1 (PR #13). iPhone not yet covered. |
| 1A | Built in desktop 0.9.0 (Windows and the shared ledger the iPhone uses). Not released. |
| 1B | Built in desktop 0.10.0 (Windows, iPhone screens and the shared ledger), ledger version 4. Not released. The 1B.5 currency summary is shown on the first open after the upgrade, not before it (embre's choice, 1 January 2027). |
| Duplicate reporting policy | **Approved 25 December 2026: option A** (see 1A.2). The re-audit agreed. |
| R1 · Start without a server | Added 1 January 2027 by the approved Payday plan (see Payday amendments). Windows built and released in desktop 0.8.2. iPhone follows the driver proof. |
| 1C · Manual accounts | Added 1 January 2027 by the approved Payday plan. Built in desktop 0.11.0 (Windows, iPhone screens and the shared ledger), ledger version 5. Not released. |
| 2B | Blocked on a working portable-restore proof (see 2B.0). Not built. 2B.1 now also needs the 2A.1 matching logic (see Payday amendments). |
| 2A | Revised here. Not built. |
| 2C | Research only. Needs its own specification and randomized failure tests before approval. |
| 3.1 to 3.5 | Preliminary. Reassessed after Phase 2; each needs its own specification. |
| 4 · 03E logo | Released in 0.7.2. Installed app, installer, taskbar and iPhone home screen still to be checked by eye. |

---

## Phase 0 · Safe upgrades

### Scope

Before an update changes stored data, Foxrain takes a consistent, encrypted copy of the ledger, upgrades and verifies in one transaction, and restores the copy if anything fails. Nothing else can write to the ledger from the moment the upgrade starts until it has finished or been undone (F01). A crash at any point leaves Foxrain able to tell, on the next launch, whether the upgrade finished and was verified (F02).

### Write gate (F01)

All ledger access on Windows already goes through one connection in Electron's main process, and on iPhone through one connection in the app. Phase 0 makes that a guarantee:

- **One instance:** Windows calls `app.requestSingleInstanceLock()` before opening the ledger. A second launch focuses the first window and exits. (Today there is no such lock.) iPhone runs one instance by design.
- **Gate:** the ledger module holds an `upgrading` flag. While it's set, every IPC handler that writes (sync, categorize, rules, decisions, bank links) refuses with "Foxrain is upgrading your books" and the window shows only the upgrade screen. Sync on launch and update-on-launch wait for the gate.
- **SQLite lock:** the upgrade connection holds `PRAGMA locking_mode = EXCLUSIVE` from step 2 until it closes in step 8.1. Until then even a process outside Foxrain can't write between the snapshot and the migration. `VACUUM INTO` runs under that lock.
- **After step 8.1** only the process-level write gate and the single-instance lock remain. They stop Foxrain's own code and a second Foxrain from writing. They do **not** stop an outside program from opening the file during the reopen, and the plan doesn't claim they do. The read-only verification in step 8.3 is what catches a change made in that window, and it leads to a restore.

### Order of operations at launch

1. Take the single-instance lock. **Read the upgrade marker before opening or creating the ledger.** If a marker exists, go straight to *Recovering an unfinished upgrade*: the ledger file may be missing or mid-restore, and opening it normally could create an empty one. With no marker, open the database with its key. **Do not run the schema.** (Today both apps run `SCHEMA` before `prepareLedger`; that moves into step 7.) If the ledger file is missing and there is no marker, that is a new install only when no snapshots exist either; otherwise Foxrain opens nothing and shows the recovery screen.
2. Set the write gate and `locking_mode = EXCLUSIVE`.
3. (The marker was already checked in step 1, before the ledger was opened.)
4. Read `PRAGMA user_version`.
   - Equal to `LEDGER_VERSION`: release the gate, done.
   - **Newer than this app supports:** don't touch the file. Show "These books were saved by a newer version of Foxrain. Update Foxrain to open them." Offer Check for updates. Nothing else runs.
   - Older: continue.
5. Check free disk space is at least twice the database size. Write the **upgrade marker** (`foxrain-upgrade.json` next to the ledger: from version, to version, snapshot path, started time, stage `snapshot`), flushed to disk.
6. **Snapshot** with `VACUUM INTO`, then `fsync` the snapshot file and its directory. Verify it: open it read-only with the same key, run `PRAGMA integrity_check` and `foreign_key_check`, and compare a row count and checksum for **every ledger table**, listed from `sqlite_schema`, not a chosen few, with the live database. Write those counts and checksums, and the snapshot file's SHA-256, as the **snapshot manifest** inside the marker. From here on the snapshot file is **immutable**: nothing renames, edits or prunes it until the upgrade or its recovery has finished and been verified. Update the marker to stage `migrate`.
7. **Migrate and verify inside one transaction** (`BEGIN IMMEDIATE`, under the exclusive lock): schema, columns, data moves, then every check that can run in SQL: `integrity_check`, `foreign_key_check`, row counts, expected changes per release (for example "every `not_duplicate = 1` row has a `legacy` decision"), decision checksums. Set `user_version` as the last statement. Any failed check rolls back. Commit.
8. **Close and reopen to verify** (the lock sequence):
   1. Run `PRAGMA wal_checkpoint(TRUNCATE)` and **check its result**: it returns `busy`, `log` and `checkpointed`, and anything other than `busy = 0` with `log = checkpointed` is a failure. A failed checkpoint means restore from the snapshot, which is kept. Then close the upgrade connection. This releases the SQLite exclusive lock.
   2. The **process-level write gate** and the single-instance lock stay held throughout. No other Foxrain code can write, and no second Foxrain can start.
   3. Open a **read-only** verification connection with the key. Run `integrity_check` and `foreign_key_check`, the per-table counts and checksums against the expected changes, and the release's own read-path smoke test. Close it.
   4. Update the marker to stage `verified`.
   5. Then open the normal connection.
   - Another process outside Foxrain could open the file between steps 1 and 3. That's outside what Foxrain can prevent. The verification catches any change it made, which leads to a restore.
9. Delete the marker and `fsync` the directory. Release the gate. Only now may old snapshots be pruned: keep the newest 3, and never prune one a marker names.

### Recovering an unfinished upgrade (F02)

On launch, a marker means the last upgrade didn't finish. Normal use waits until this is resolved.

| Marker stage | What it means | What Foxrain does |
| --- | --- | --- |
| `snapshot` | Crashed before or during the snapshot. The live ledger was not changed. | Delete the partial snapshot, delete the marker, start the upgrade again from step 4. |
| `migrate` and `user_version` is still the old version | The transaction never committed. SQLite rolled it back. | Verify the live ledger against the snapshot (counts and checksums). If it matches, delete the marker and start again. If not, restore the snapshot. |
| `migrate` and `user_version` is the new version | Committed but the post-commit checks never ran. | Run step 8's checks now. Pass: continue to step 9. Fail: restore the snapshot. |
| `verified` | Only cleanup was left. | Step 9. |

If the snapshot named in the marker is missing or doesn't verify, Foxrain doesn't guess: it opens read-only and says "Foxrain could not confirm your last upgrade. Your books are read-only until this is fixed," with the paths to the ledger and snapshots.

**Durable markers:** the marker is written to a temporary file, `fsync`ed, renamed over the old marker, and then the directory is `fsync`ed. So the marker is always either the old one or the new one, whole.

**Restoring a snapshot (repeatable, finding 1 of the fourth audit):**

Revision 4 renamed the snapshot itself over the ledger, so a crash right after the rename left no snapshot at the path the marker named, and repeating recovery couldn't work. Revision 5 never moves or changes the snapshot. It restores from a **staged copy**, and each stage is recorded so the same steps can safely run again from any point.

| Stage in marker | Step | If Foxrain stops here, the next launch… |
| --- | --- | --- |
| `restore_staging` | 1. Close every connection. 2. Copy the snapshot to `ledger.restore` (never the snapshot itself), `fsync` it and the directory. 3. Open `ledger.restore` read-only with the key and check it against the snapshot manifest: SHA-256 of the file, `integrity_check`, every table's count and checksum. | Deletes any partial `ledger.restore` and starts this stage again. The live ledger and the snapshot are untouched. |
| `restore_replacing` | 4. Record this stage. 5. Delete the ledger's `-wal` and `-shm` files, so a stale journal can never be replayed onto the restored file. 6. Rename `ledger.restore` over the ledger file, `fsync` the directory. | Looks at the files. If `ledger.restore` still exists, the rename didn't happen: delete any `-wal`/`-shm`, then rename. If it's gone, the rename happened. Either way, continue to the next stage. |
| `restore_verifying` | 7. Record this stage. 8. Open the ledger read-only and check it against the manifest again (`integrity_check`, every table's count and checksum). | Repeats the check. If it fails, goes back to `restore_staging` and copies from the snapshot again. |
| `restore_done` | 9. Record this stage. 10. Delete the marker, `fsync` the directory. | Deletes the marker. |

- At every point one of these exists and verifies: the original ledger, the immutable snapshot, or a restored ledger that matches the manifest. The snapshot is the last thing touched: it is kept after a restore like any other snapshot.
- If the snapshot itself fails its SHA-256 or manifest check during recovery, Foxrain doesn't guess: books open read-only with the message above.
- Every stage change uses the durable marker write.

**Tests (added):** kill the process (real `SIGKILL` / `TerminateProcess`) during the staged copy, after the copy before its check, after the check before the journal delete, between the journal delete and the rename, immediately after the rename, after the post-rename check, and before the marker is deleted. Also: a failed checkpoint result keeps the snapshot and leads to a restore; a missing ledger file with a marker is restored, not recreated empty; running recovery twice in a row gives the same result. In every case the next launch ends with the old verified ledger or the new verified ledger.

### Driver check (done for Windows)

On `better-sqlite3-multiple-ciphers` (Windows), tested 25 December 2026 with a keyed database in WAL mode:

| Method | Result |
| --- | --- |
| `VACUUM INTO` | Works. The copy is encrypted, opens with the same key, refuses to open without it, and includes WAL content. |
| Online backup API (`db.backup`) to a new file | Fails: "incompatible source and target databases". |
| Online backup API to a pre-keyed file | Fails the same way. |
| `locking_mode = EXCLUSIVE` held, then a second connection writes | Refused: "database is locked". Reads are refused too. |
| `VACUUM INTO` while holding that exclusive lock | Works; the copy has every row. |

Windows uses `VACUUM INTO`. **iPhone (expo-sqlite with SQLCipher, WAL by default) is not verified.** Before Phase 0 ships on iPhone, a development build must show that `VACUUM INTO`, or `ATTACH ... KEY` plus `sqlcipher_export`, produces an encrypted copy that opens with the same key and includes WAL content, under `locking_mode = EXCLUSIVE`. Until then, iPhone releases that change stored data are blocked.

### Other failures

| Failure | What happens |
| --- | --- |
| Not enough disk space | No marker, no snapshot, no upgrade. Read-only, with the space needed. |
| Snapshot fails or doesn't verify | Snapshot deleted, marker deleted, no upgrade. Read-only with the reason. |
| A check inside the migration fails | Rolled back. Marker deleted after the live ledger is verified against the snapshot. "Foxrain could not upgrade your books. Nothing was changed." |

### Acceptance

Logical content and integrity, not byte equality: after any failed or interrupted upgrade, `integrity_check` passes and every row and decision matches the snapshot, or the upgrade is complete and verified. Never a third state used as normal.

### Tests

- Snapshot includes WAL rows not yet checkpointed; opens with the key and not without it.
- **Concurrent write (F01):** a second connection tries to write between snapshot verification and migration: it gets `SQLITE_BUSY`, and after a forced restore no committed write is lost. An IPC write during the upgrade is refused. A second app instance can't open the ledger.
- **Forced termination at every stage (F02, real process kill):** the tests run the upgrade in a child process and kill it with `SIGKILL` on Linux CI and `TerminateProcess` on the Windows runner, at each stage. The cases also include a kill during the marker write (temporary file present, rename not done) and a kill between deleting the journal files and the rename during restore. In detail, kill it after marker write, during and after `VACUUM INTO`, after snapshot verification, mid-transaction, after commit before post-checks, after post-checks before marker delete, and during a restore rename. Each next launch ends in either the old verified ledger or the new verified ledger, and normal use is never allowed with an unverified upgrade.
- A newer `user_version` opens nothing and changes nothing.
- Low disk space and a failing snapshot both block the upgrade. Only 3 snapshots are kept.

### Done when

All of the above pass in CI on Windows, and every later release that changes stored data bumps `LEDGER_VERSION` and runs through this path. iPhone follows its driver check.

---

## Phase 1A · Fix wrong totals

### 1A.1 · Account identity

- **Scope:** Foxrain separates an account's permanent identity from the Plaid link it came through.
  - **Same account (automatic):** the same Plaid `account_id`, or the same `persistent_account_id` where Plaid provides it (it doesn't for every bank or account type).
  - **Possibly the same account (suggestion only):** same institution, account name and last 4 digits on two different links. Plaid says masks can repeat even within one connection, so this is never treated as proof.
  - A suggestion shows on Banks as "Card · 0916 may be linked twice" with a **side-by-side comparison** (accounts, date ranges, transaction counts, how many rows match). You choose **Same account** or **Different accounts**. Nothing is removed or merged, and there's no remove button (rule 4).
- **Data model:** `ledger_accounts (id, display_name, created_at)` for permanent identity. `accounts.ledger_account_id` points each Plaid account at one. `account_identity_decisions (plaid_account_a, plaid_account_b, decision, decided_at)`. `bank_items.institution_id` from Plaid Link.
- **Migration:** each existing Plaid account gets its own `ledger_account`. Links saved before this release have no institution id, so they produce suggestions, never automatic matches. Your answer to a suggestion is a decision (rule 2).
- **Failure recovery:** Phase 0.
- **Tests:** two institutions, same name and mask: separate. Same institution, same name and mask: suggestion only, no rows flagged until you choose Same account. Same `persistent_account_id`: same account. "Different accounts" is remembered through later syncs. Two accounts on one link with the same mask: never merged.
- **Done when:** the assessment's two-institution $5 + $5 fixture reports $10 gross expenses, and no account is merged without `account_id`, `persistent_account_id` or your decision.

### 1A.2 · Duplicate reporting policy (approved: option A)

The audit showed that counting suspected duplicates in P&L while the list filter still hid them would make P&L say $10 and the CSV $5. Rule 1 prevents that class of bug. You approved option A on 25 December 2026. Options considered:

| Option | Headline totals | Also shown |
| --- | --- | --- |
| **A. Exclude possible duplicates (approved)** | Income and expenses without possible duplicates | Separately for income and expenses: possible duplicate amount, and the total including them. Report marked Provisional. |
| B. Include possible duplicates | Income and expenses including possible duplicates | The same two extra lines, and Provisional. |
| C. Today's behavior | Excludes them | Only a count. |

**Why A.** With 1A.1 in place, a row is only a possible duplicate if it repeats another row on the same account (or on an account you said is the same), with the same date, amount, merchant, description and pending state. That is much more likely a copy than a second real purchase. A keeps the headline closest to the truth in the common case, and the three lines the audit asked for make the uncertainty visible either way.

Whichever option you choose:

- Income and expenses get separate uncertainty amounts, never only a net figure.
- The report and summary say **Provisional** while any possible duplicate, uncategorized row or Ask row is unresolved in the period.
- Every path in rule 1 uses the chosen policy. A test checks P&L, daily totals, summary metrics, CSV totals, counts and drill-downs on one fixture.

### 1A.2a · Report CSV columns (F10)

The report CSV holds every row in the period, counted or not, with these columns as well as date, account, description, amount and category. They're defined once next to the reporting policy (rule 1), so the CSV and the report can't drift.

| Column | Values |
| --- | --- |
| `report_included` | `yes` / `no`: counts in the headline total. |
| `exclusion_reason` | Empty when included; otherwise one of `possible_duplicate`, `confirmed_duplicate`, `orphaned_duplicate`, `personal`, `undecided_use`, `transfer`, `pending`, `uncategorized` (approved 1 January 2027), `currency_unverified`, `currency_foreign`. |
| `income_contribution` | Exact signed cents added to income (0 when excluded). |
| `expense_contribution` | Exact signed cents added to expenses (0 when excluded; a refund is negative). |
| `currency_code`, `currency_state` | From 1B.5. |
| `classification_source` | Category and use provenance (`you`, `rule`, `plaid`, `refund`, `transfer`, `account`, `legacy`). |
| `duplicate_status` | `none`, `possible`, `confirmed_copy`, `both_real`, `legacy_both_real`, `orphaned`. |
| `review_required` | `yes` / `no`. |
| `at_risk_income`, `at_risk_expense` | The row's amount when it's in the "possible" or "orphaned" lines of the report, else 0. |

A header block at the top repeats the headline income, expenses and net, the totals including possible duplicates, and Provisional `yes`/`no`.

- **Tests:** a test reads only the exported CSV and rebuilds the headline income, expenses, net, the possible-duplicate amounts and the Provisional flag, and they must equal the report computed independently from the fixture. Covers every exclusion reason, a refund, a transfer, an undecided row, a foreign row.
- **Done when:** that test passes for the 1A fixture now and is extended with each later release.

### 1A.3 · Duplicate decisions are kept

- **Scope:** your verdict is stored separately from the matcher's current grouping. Today `markDuplicates` clears `duplicate_confirmed` when a row stops matching, for example when the bank edits its description. That stops.
  - If a decided row no longer matches its counterpart, the decision stands and the row gets "This changed since you decided. Check again?" in Review.
- **Data model:** `duplicate_decisions (id, transaction_id, other_transaction_id NULL, verdict, state, decided_at, decided_amount_cents, decided_description, source)`.
  - `verdict`: `copy` (this row is a copy of `other_transaction_id`) or `both_real`.
  - `state`: `active`, `needs_review` (a side changed), `orphaned` (see 1A.3a).
  - `source`: `you` or `legacy`.
  - `duplicate_of` stays as the matcher's current suggestion only.
- **Legacy decisions (F03):** "Keep both" in 0.5 to 0.7.2 runs `setNotDuplicate`, which sets `not_duplicate = 1` and clears `duplicate_of`, so the counterpart was never kept. The migration doesn't invent one:
  - `not_duplicate = 1` becomes a `both_real` decision with `other_transaction_id = NULL` and `source = 'legacy'`. It means "you said this row is real" and keeps the row counted and out of duplicate matching, exactly as today.
  - `duplicate_confirmed = 1` with `duplicate_of` set becomes a `copy` decision with that counterpart and `source = 'legacy'` (the pair is known).
  - Review shows legacy decisions in a separate, optional list: "Decisions from before 0.9. Confirm each to attach it to a specific pair." Confirming shows the current possible counterparts and turns the decision into a pair decision with `source = 'you'`. Not confirming changes nothing.
- **Migration check:** the number of `not_duplicate = 1` rows equals the number of legacy `both_real` decisions, and the number of `duplicate_confirmed = 1` rows equals the number of legacy `copy` decisions. Checked inside the migration transaction (Phase 0 step 7).
- **Tests:** the re-audit's reproduction (two rows, Keep both, check database state): migrated to a legacy `both_real` with no counterpart, row still counted, never re-flagged. The first audit's sequence (confirm, bank changes description, re-run detection): decision kept, `needs_review`. Confirming a legacy decision attaches it to the chosen pair. Reopen deletes the decision explicitly.
- **Done when:** no code path other than your action removes or rewrites a duplicate decision, and every pre-0.8 decision survives the upgrade with the same report effect.

### 1A.3a · Orphaned duplicates (F04)

- **Problem:** you confirmed B as a copy of A; the bank later removes A. Keeping the decision would make a real $50 expense disappear from the report.
- **Scope:** when the counterpart of an active `copy` decision is removed by the bank (Plaid `removed`, or gone after a full re-sync), the decision moves to `state = 'orphaned'`. It's kept, never deleted.
  - An orphaned copy is still excluded from the headline (your last decision stands), but its amount is shown on the "at risk" lines for income or expenses, the period is Provisional, and Review shows "The transaction you kept was removed by the bank. Count this one instead?" with **Count this one** and **Keep excluded**.
  - Either answer is a new decision with `source = 'you'`; the old one is kept in history.
- **CSV:** `duplicate_status = orphaned`, `exclusion_reason = orphaned_duplicate`, amount in `at_risk_*`.
- **Tests:** the re-audit's table: A $50 counted, B confirmed copy, bank removes A: headline expense $0, at-risk expense $50, Provisional; "Count this one" gives $50 headline and clears Provisional. A pending A that posts under a new id (carry-over) is not treated as removed.
- **Done when:** no confirmed duplicate can hide an amount without that amount being shown as at risk.

### 1A.4 · A manual blank stays blank

- **Scope:** choosing Uncategorized yourself is a decision. Rules and auto sort skip it. "Let rules and auto sort choose" hands it back.
- **Data model:** `category_source = 'you'` with `category_id = NULL`.
- **Code to change:** `setCategory`, `applyRules`, `applyPlaidCategories`, and **`carryOver`**, which today only moves the source when the old category isn't null, so a manual blank is lost when a pending row posts.
- **Migration:** existing blank rows have unknown intent and stay automatic. Release notes say so.
- **Tests:** the assessment's scenario (assign, add rule, clear, sync twice: stays blank). The audit's scenario (manual blank on a pending row, then it posts: source is still `you`). "Let rules choose" lets the rule fill it on the next sync.
- **Done when:** both reproductions are permanent tests and pass.

### 1A.5 · Preview and apply run the same code (F11)

- **Problem:** `addRule` inserts the rule and runs the whole rules engine (`applyRules`, highest priority wins), while `rulePreview` only counts rows that contain the new pattern. With overlapping rules they disagree.
- **Scope:** one function, `planRules(db, { extraRule? })`, returns the list of `{ transaction_id, winning_rule_id, category_id }` that the rules engine would set, using the same eligibility condition (blank, not a manual blank, not a confirmed copy) and the same priority order. Preview calls it with the proposed rule added in memory; apply calls it with the saved rules and writes exactly that list in one transaction. Auto sort uses the same eligibility condition.
- **Preview shows:** how many rows the new rule wins, and how many rows it matches that a higher-priority rule wins instead.
- **Tests:** competing rules with different priorities; two rules matching the same row; a new rule that loses every row to an existing one (preview 0, apply 0); existing uncategorized rows; possible duplicates, confirmed copies and manual blanks. In every case preview's transaction ids, winning rules and categories equal what apply writes.
- **Done when:** that parity test passes and `rulePreview`'s separate query is gone.

### 1A.6 · Per-bank freshness

- **Scope:** "2 of 3 banks updated · 1 needs attention" in the ledger header on Windows and iPhone, linking to Banks. A bank with no successful sync in 3 days needs attention.
- **Data model:** `bank_items.last_attempt_at`, `bank_items.last_success_at`.
- **Migration:** `last_success_at` starts from `last_sync_at`.
- **Tests:** partial failure, total failure, never synced, restart, recovery, 3-day staleness.
- **Done when:** a fresh sync of one bank can't make a stale bank look current.

**1A is done when** every item has permanent tests, every reproduced finding from both audits is a test, rule 1's cross-path test passes, and the upgrade has run on a copy of a real 0.7.x database.

---

## Phase 1B · Classification you can trust

### 1B.1 · Use: Business, Personal, or Needs a decision

- **Scope:** a transaction's use has three states. **Business** counts. **Personal** is excluded. **Needs a decision** is excluded, listed in Review, and makes the period Provisional. Each account has a default: Business, Personal or Ask. **An account default applies only to transactions that arrive after it's set.** New links default to Ask.
- **Historical review:** Banks offers "Review past transactions for this account" for a date range you pick, with two choices: set the rows to Needs a decision, or set them to Business or Personal. It shows counts and amounts per current state and source first, changes nothing until you confirm, and is undoable. Rows with `use_source = 'you'` are listed but left alone unless you tick "include ones I set myself".
- **Data model:** `transactions.use` (`business` | `personal` | `undecided`) replaces `is_business`; `transactions.use_source` (`you` | `account` | `legacy`); `transactions.use_decided_at`; `accounts.default_use` (`business` | `personal` | `ask`). The state survives sync, backup, restore and export (CSV `classification_source`).
- **Migration (F09):** `is_business = 1` becomes `business`, `0` becomes `personal`, both with `use_source = 'legacy'`, because today's database can't tell your choice from the default. Nothing reads `legacy` as `account`, so changing an account default never touches them. Existing accounts get default `business`, so reports don't change on upgrade. Legacy rows change only through the historical review above.
- **Tests:** undecided rows are excluded, listed and flagged; personal rows are excluded and not flagged; changing an account default changes no existing row (legacy, you or account); historical review leaves `you` rows alone unless ticked; its preview lists exactly the rows it changes; undo restores; legacy rows report the same totals before and after upgrade.
- **Done when:** a mixed-use card can be linked without its personal purchases entering the P&L unreviewed, and old accounts can be reviewed on request.

### 1B.2 · Transfer pairing (suggestions only)

- **Scope:** Foxrain suggests pairs; you confirm.
  - **Candidates:** opposite amounts, equal to the cent, within 5 days, between two different accounts you own.
  - **Supporting evidence (at least one required):** Plaid classifies either side as a transfer or card payment; the description mentions the other account or its last 4 digits; one side is a credit card account and the other a payment to it.
  - **Unique:** a row with more than one candidate is never auto-suggested as paired. It goes to Review as "Possible transfer" with all candidates listed.
  - A row can be in at most one **confirmed** pair, on one side only.
  - Confirmed pairs move both rows to "Transfer between accounts" with source `transfer`. Rejected pairs are remembered and not suggested again.
  - If the bank changes or removes either row, the pair goes back to Review.
- **Data model (F08):** `transfer_links (id, out_id, in_id, status, evidence, decided_at, source)` with `status` in `suggested`, `confirmed`, `rejected`, `needs_review`.
  - A row can appear in any number of suggested and rejected links, so A–B rejected and A–C suggested can both exist.
  - Exclusivity applies only to confirmed links: partial unique indexes `ON transfer_links(out_id) WHERE status = 'confirmed'` and `ON transfer_links(in_id) WHERE status = 'confirmed'`, plus a trigger that refuses confirming a link when either row is already in a confirmed link on either side.
  - A rejected pair is unique per `(out_id, in_id)` so it's never suggested again.
- **Migration:** a one-time pass creates suggestions only. Rows you categorized yourself are never changed.
- **Tests:** A matches B and C: reject A–B, A–C is still suggested and can be confirmed; confirming A–C when C is already the out side of another confirmed link is refused; A can't be in two confirmed links. The first audit's example ($500 contractor payment out of checking, $500 client deposit into savings, no supporting evidence): not paired, gross income and gross expenses both still $500. A card payment with Plaid's card payment classification: suggested, and after confirming, gross income and expenses both exclude it. Two equal candidates: Review, not paired. A rejected pair is not suggested again. A modified row unpairs and returns to Review.
- **Done when:** those tests pass, checking gross figures and not only net.

### 1B.3 · Refund suggestions

- **Scope:** money in whose description or Plaid classification indicates a refund, reversal or chargeback, from a merchant with an earlier expense, is **suggested** into that expense's category with source `refund`. You confirm.
  - Partial refunds and several refunds against one purchase are allowed, but the refunds linked to a purchase can't exceed it.
  - A refund in a later period reduces that later period's expense, the usual cash-basis treatment, and the suggestion says so.
  - Refunds against a split purchase (3.2) are split in the same proportions, or sent to Review if the split changed.
  - Merchants that are also a source of income for you (you have income rows from them) never get automatic suggestions, only a Review flag.
- **Data model:** `refund_links (refund_id, purchase_id, amount_cents, status)`.
- **Tests:** $20 purchase and $20 refund net to $0; $20 purchase and two $5 refunds; refund larger than the purchase goes to Review; refund in the next month reduces next month; a merchant you also earn from is not auto-suggested; a refund sitting in an income category is flagged.
- **Done when:** those tests pass and no refund is linked without your confirmation.

### 1B.4 · Report completeness

- **Scope:** Reports, the summary and the CSV header list everything unresolved in the period with separate income and expense amounts: uncategorized, Needs a decision, possible transfers, possible duplicates, unknown currency, stale banks. A clean period shows nothing and isn't Provisional.
- **Tests:** each kind appears with the right amounts; a clean period shows none.
- **Done when:** no total can be shown or exported without its open items next to it.

### 1B.5 · Currency (F07)

- **States:** `confirmed_usd`, `confirmed_foreign` (with code), `unknown` (Plaid no longer returns the row, or never sent a code), `backfill_pending` (not checked yet), `backfill_failed` (the bank's re-sync failed this time; retried), plus `currency_source` (`plaid` or `you`), `currency_confirmed_at`.
- **Counting:** `confirmed_usd` counts. `confirmed_foreign` is excluded and listed. `unknown`, `backfill_pending` and `backfill_failed` are excluded from the headline but shown as **at risk** amounts, and make the period Provisional. An unknown currency never becomes USD by assumption.
- **Before upgrading:** the 1B release notes and the upgrade screen show what's affected: rows and totals by year and bank that will be pending until checked, and whether each bank is still linked.
- **Reference figures:** inside the migration, Foxrain stores the last reported income, expenses and net per month and per year as `report_reference` rows ("as reported by Foxrain 0.7.x on <date>"). While a period has unverified rows, Reports shows its reference figures next to the provisional ones, clearly labelled. So history is never shown as $0 with no explanation.
- **Backfill:** on the first sync after upgrade, Foxrain re-downloads each linked bank's history from the start (the same full re-sync auto sort uses) and sets `confirmed_usd` or `confirmed_foreign` from `iso_currency_code` / `unofficial_currency_code` on matching ids. Rows Plaid doesn't return become `unknown`. A bank whose re-sync fails sets its rows to `backfill_failed`, distinct from `unknown`, and retries next sync.
- **Manual confirmation:** Review has "Confirm currency": pick an account (including archived or unlinked ones) and a date range, see the count and amounts by current state, and confirm them as USD or another currency. Recorded with `currency_source = 'you'` and the time. It's the path for banks that are disconnected or no longer return old history.
- **Data model:** `transactions.currency_code`, `currency_state`, `currency_source`, `currency_confirmed_at`; `report_reference (period, income_cents, expense_cents, net_cents, app_version, captured_at)`.
- **Migration:** existing rows become `backfill_pending`; reference figures captured in the same transaction; checked by counts in Phase 0 step 7.
- **Tests:** backfill sets confirmed states; a row Plaid no longer returns becomes `unknown`; a failed re-sync gives `backfill_failed`, not `unknown`, and recovers next sync; a foreign row is excluded and listed; reference figures equal the 0.7.2 report for the fixture; manual confirmation by account and range changes exactly the previewed rows and records source and time; a bank removed before upgrade can be fully resolved by manual confirmation.
- **Done when:** no row counts in a total without a confirmed USD currency, and every past period shows either verified totals or its reference figures with the amount at risk.

**1B is done when** a seeded month with a refund, a card payment, a non-transfer equal-amount pair, a personal purchase on an Ask account and a foreign-currency row produces the hand-computed gross income, gross expenses and net profit.

---

## Phase 2B · Encrypted backup and verified restore (first in Phase 2)

### 2B.0 · Portable format, proven before any interface (F05)

The re-audit is right: revision 2 wrapped a `VACUUM INTO` copy, which is still encrypted with the originating device's key, so another computer could remove the password layer and still not open it.

Revision 3 makes the backup a **logical export**, not a database file. Revision 5 aligns its allowlist with the profiles plan's coverage evidence (fourth audit, finding 6).

- **Allowlist:** a versioned list in code declares every persistent table and column: **include** or **exclude** (with a reason, for example `snapshot` bookkeeping). Secrets are never in the ledger: Plaid tokens live on the server, and the app token and device key live in the OS store. A test lists every table and column in `sqlite_schema` and fails if one has no declared policy.
- **Coverage evidence vs live cursors:** the profiles plan's `sync_log` and coverage intervals are **evidence** and are **included**: each sync's time, result, cursor value as a historical record, and the intervals they support. What isn't carried over is the **right to resume** from a cursor. The live "next cursor" of each bank link is stored separately (`bank_items.cursor`) and is **excluded**. After a restore every bank link starts with no cursor, so its first sync is a fresh full download.
- **After a restore:** that fresh download is matched to existing rows by Plaid `transaction_id`, then by the 2A.1 continuity rules, so nothing is added twice and notes and decisions stay attached. Restored coverage intervals keep their evidence and state, but are marked `restored`: they still count for months already verified before the backup, and a period only becomes newly verified through a sync made after the restore. A restore can never make old coverage appear newly verified.
- Foxrain reads every **included** table and column through its open connection (inside one read transaction, under the Phase 0 write gate, so it's one consistent state) and writes a versioned stream: a header, then each table's schema version and rows as JSON lines.
- The stream is compressed and encrypted in memory with AES-256-GCM under a key derived from the backup password (scrypt, with the salt and parameters in the header), then written as `.foxrain-backup`.
- **Nothing in the file depends on the device:** no DPAPI or Keychain key, no SQLCipher page encryption. The backup password alone opens it on any device.
- **Restore** decrypts in memory and checks the format and ledger version. It then creates a new database encrypted with the restoring device's own key, using **Foxrain's own schema for that ledger version**. A schema supplied by the backup file is never trusted or executed. Foxrain inserts only the allowlisted tables and columns for that version, and rejects unknown ones with a message. It inserts in one transaction, upgrades through Phase 0 if the backup is older, and verifies counts and checksums against the header.
- No unencrypted database or stream is written to disk at any point.

**Proof required before the interface is built:** a test that exports on Windows under one user profile and restores under a different Windows user (different DPAPI key) with only the password, plus Windows-to-iPhone and iPhone-to-Windows round trips, all with identical gross income, gross expenses, rules and decisions. The interface starts only after these pass.

### 2B.1 · Backup and restore

- **Scope:** Preferences: "Back up books" and "Restore from backup". You choose where the file goes and a backup password.
- **What's in a backup:** every ledger table, including decisions (with legacy ones), archived accounts once 2A exists, transfer and refund links, currency confirmations, reference figures, rules, notes, and attachments once 3.3 exists. **Not included:** Plaid access tokens (they live only on the server), the app token and the device database key. After a restore, bank links keep working only with the same server and app token; otherwise banks show as needing reconnect, with history kept.
- **Creating:** export, encrypt, write to a temporary name, then decrypt it again in memory and compare with the header's row counts and SHA-256 of the stream; rename to the final name only if they match.
- **Restoring:**
  1. Pick the file and enter the password.
  2. **Preview:** date range, banks and accounts, transaction count, rule count, last change, compared with the current books.
  3. On confirm, snapshot the current books (Phase 0), build the new database next to the old one, verify it, then swap by rename. A marker records an unfinished swap, and the next launch finishes or undoes it.
- **Lost password:** no recovery. Preferences says so when you set it and suggests a password manager. The books on the device are unaffected.
- **Tests:** a restored ledger's bank links have no live cursor, and the first sync adds no duplicate rows; coverage intervals and their `sync_log` evidence survive and are marked `restored`; provider changes after the restore (a changed and a removed transaction) apply correctly; reconnecting a bank after a restore adds no duplicates; export and restore under a different Windows user with only the password; Windows-to-iPhone and iPhone-to-Windows; wrong password; truncated or altered file (GCM fails); newer-than-app backup refused; crash during swap recovers; no plaintext files in temp directories; legacy decisions, orphaned duplicates, archived accounts, manual blanks, transfer and refund links, currency confirmations and reference figures survive.
- **Done when:** a backup made on one Windows PC restores on another, and across Windows and iPhone, with identical gross income, gross expenses, rules and decisions.

## Phase 2A · Disconnect, archive, reconnect

- **Scope:** Banks gets **Disconnect** (stop syncing, remove the link at Plaid, keep history, shown as Archived), **Reconnect** (new link mapped to archived accounts by `persistent_account_id`, or by your confirmation from a suggested match as in 1A.1) and **Delete history** (separate, typed confirmation, only for archived banks, snapshot first). Remove as it works today is retired.
- **Data model:**
  - On `bank_items`: `status` (`active` | `disconnected`), `disconnected_at`, `remote_removal` (`not_requested` | `pending` | `done` | `failed`), `remote_error`, `replaced_by_item_id`.
  - `ledger_accounts` (from 1A.1) is the permanent identity.
  - `transaction_matches (old_id, new_id, method, status, decided_at)` for reconnect continuity (below).
  - `syncAll` selects only `active` links.
- **Migration:** existing links become `active` with `remote_removal = 'not_requested'`.

### 2A.1 · Transaction continuity on reconnect (F06)

Matching the account doesn't match its transactions: a new link can return overlapping history with new transaction ids, edited descriptions or moved posting dates. So reconnect imports in an **overlap window** first, never straight into the ledger:

1. New rows dated on or before the archived account's last row (plus 10 days) are held as **incoming**, not counted.
2. Each incoming row is matched to an archived row on the same ledger account:
   - **Exact:** same date, amount and description.
   - **Likely:** same amount, dates within 5 days, and description similarity above a fixed threshold (normalized merchant and description).
   - A match must be one-to-one: if an incoming row has more than one candidate, or a candidate has more than one incoming row (several identical purchases), none are matched automatically. Equal-amount groups are matched only when the counts on both sides are equal and their order by date agrees; otherwise they go to Review.
3. **Matched:** the archived row keeps its id, category, use, note, duplicate, transfer and refund decisions; the new id is recorded in `transaction_matches` so future Plaid updates and removals apply to the archived row. Changed bank fields (description, posting date) update the archived row and, where a decision depended on them, mark it `needs_review` as in 1A.3.
4. **Unmatched incoming rows** inside the window go to Review as "New after reconnecting. Is this already in your books?" with the nearest archived candidates. They don't count until you decide. **Unmatched archived rows** stay counted (they happened) and are listed for information.
5. Rows dated after the window import normally.
6. The period stays Provisional while any incoming row is undecided, with its amount at risk.

- **Failure recovery:** reconnect runs after a snapshot and in one transaction per bank; a failure leaves the archived account as it was and the new link as `active` with nothing imported. If Plaid removal fails on disconnect, the link is still disconnected locally, marked failed, with Retry.
- **Tests:** full overlap with new ids: no duplicates, all notes and decisions kept; changed descriptions; posting dates moved by 2 days; partial overlap (new link returns only 90 days); three identical $4.50 purchases on one day on both sides (matched only if counts agree, else Review); an extra identical purchase on the new side goes to Review; archived rows with manual categories and notes keep them; a Plaid removal of a matched new id removes the archived row through the match; gross income and expenses equal the never-disconnected ledger.
- **Done when:** disconnect, reconnect and sync produce the same report as never disconnecting, or a Provisional report whose at-risk amount is exactly the undecided incoming rows. Only now does the linked-twice comparison from 1A.1 get a "Disconnect this link" action.

## Phase 2C · Cross-device sync (research; own specification required)

The re-audit's concern stands: "missing sequence numbers are waited for" can stall a device forever, and per-device sequence numbers don't show whether edits from two devices were concurrent. 2C is research only. Before any implementation, a separate specification goes to audit, with randomized failure testing (a simulator with many devices, dropped, duplicated, reordered and delayed files, device retirement and reinstall). It must answer every question the re-audit lists. The direction it starts from:

- **Causality:** each change record carries a version vector (or hybrid logical clock plus the set of records it depends on). Two edits are concurrent when neither depends on the other; only then is it a conflict.
- **Independent processing:** records are applied when their own dependencies are present, not in strict per-device order, so one missing file doesn't stop unrelated changes. A record whose dependency is missing waits, and is listed in a "waiting" view with its age.
- **Missing records:** a device publishes a small manifest of the record ids it holds. Any device that has a missing record re-publishes it. After a set time (for example 30 days) a waiting record is shown to you as "A change from <device> never arrived" with Apply anyway (if possible) or Discard.
- **Retired devices:** Preferences lists devices; retiring one records a tombstone. Its records already delivered stay; anything depending on its undelivered records goes to the waiting view.
- **Decisions on missing bank rows:** a decision that references a transaction this device doesn't have yet is kept pending and applied when the row arrives from Plaid, or listed if it never does.
- **Archived transactions after reinstall:** bank data for disconnected accounts can't be refetched from Plaid, so it travels as change records too (or the device starts from a 2B backup plus later records).
- **Guarantees:** no sync step replaces the ledger wholesale; manual beats automatic; concurrent manual edits are shown to you; every conflict is kept in history.

The specification must address the sync failures seen in The Bound Vigil before it's approved. Until then both apps keep saying "Books saved on this device".

## Phase 3 · Bookkeeping completeness (preliminary)

The order stands. Phase 3 is reassessed after Phase 2. Each release gets its own specification, using the template above, audited before work starts. Each specification must cover at least:

| Release | Must cover |
| --- | --- |
| 3.1 Reconciliation | Opening balance, statement period and ending balance, cleared vs uncleared rows, reconciliation history, reopening, and proof that missing and doubled rows are found independently of categorization and duplicate detection. |
| 3.2 Splits | Business/personal per split, rounding to the cent, refunds against split purchases, and preventing the parent from being counted as well as its splits. |
| 3.3 Receipts | Attachment lifecycle, missing files, the same file attached twice, encryption, inclusion in backup and restore. |
| 3.4 Exports | Stable column definitions, streaming without a row limit, totals reconciled against the report, a completeness check. |
| 3.5 CSV/OFX import | Import preview, field mapping, repeat-import detection, undo of a whole import, provenance on every imported row, duplicate checks against Plaid rows using 1A.1. |

## Phase 4 · Branding (released, 0.7.2)

The 03E logo is in the Windows app and taskbar icon, installer, menu (open and folded), iPhone app icon and launch screen, generated from `assets/branding/foxrain-03e.png`. Still to check by eye: the installed app, the installer, the Windows taskbar and the iPhone home screen.

---

## First audit response (revision 2)

| # | Finding | Response | Where |
| --- | --- | --- | --- |
| 1 | File-copy snapshot misses WAL; schema runs before `prepareLedger` | **Agree.** Snapshot moved before any schema write, uses `VACUUM INTO` (tested on Windows; the backup API fails with this driver), verified, restored on failure. Acceptance is logical content and integrity. iPhone blocked until its driver is verified. | Phase 0 |
| 2 | Changing `ELIGIBLE` alone makes P&L and CSV disagree | **Agree.** The paused draft also changed the list filter, and its test showed matching totals, but the finding is right that this has to be one policy, not two edits. | Rule 1, 1A.2 |
| 3 | Show totals with and without possible duplicates; separate income and expense uncertainty; Provisional | **Agree with the display.** You approved option A: the headline excludes possible duplicates. | 1A.2 |
| 4 | Institution + name + mask is not proof of the same account | **Agree.** Now a suggestion that needs your confirmation; permanent account identity added. | 1A.1, 2A |
| 5 | Confirmed decisions disappear when a row changes | **Agree, confirmed in code** (`markDuplicates` clears `duplicate_confirmed`). Decisions moved to their own table. | 1A.3 |
| 6 | Manual blank lost when a pending row posts | **Agree, confirmed in code.** `carryOver` named as code to change, with the audit's test. | 1A.4 |
| 7 | Removal shortcut before backup exists | **Agree.** Comparison screen only until 2A. | Rule 4, 1A.1 |
| 8 | Transfer pairing too aggressive | **Agree.** Evidence required, unique matches only, suggestions only, gross tests. | 1B.2 |
| 9 | Historical currency undefined | **Agree.** Four states and a backfill by full re-sync. Unknown never becomes USD. | 1B.5 |
| 10 | Ask needs a real third state; historical review | **Agree.** `use` has three states; optional historical review. | 1B.1 |
| 11 | Refund safeguards and provenance | **Agree.** Own provenance, partial and multiple refunds, later periods, splits, income merchants. | 1B.3 |
| 12 | Backup acceptance criteria | **Agree.** All nine added. Bank links: tokens aren't in backups, so a restore with a different server needs reconnect. | 2B |
| 13 | Disconnect needs lifecycle storage | **Agree.** Revision 1 said no migration was needed; that was wrong. Lifecycle columns and permanent account identity added. | 2A |
| 14 | Sync must not overwrite a shared backup file | **Agree.** Append-only per-device change records; design document only. | 2C |

## Fourth audit response (revision 5)

Checked against revision 4 (`790a951`). I agree with findings 1 and 6, which apply here. The other findings are in the profiles and goals plans. As embre asked on 29 December, nothing is being built: Phase 0 waits for embre's own go-ahead.

| Finding | Checked | Response | Where |
| --- | --- | --- | --- |
| 1. Restore not repeatable after a crash right after the rename | Yes: revision 4 renamed the snapshot itself, so its path was gone | Snapshot is immutable; restore from a staged copy with recorded stages; the marker is read before the ledger is opened; checkpoint result is checked; kill tests at every restore step | Phase 0 |
| 1. Lock wording said step 9 | Yes | Exclusive lock ends at step 8.1; the write gate covers only Foxrain's own writes after that | Write gate |
| 6. Backup excluded `sync_log` that profiles relies on | Yes | Coverage evidence included; live cursor excluded; restored coverage marked `restored`; fresh full sync matched by transaction ID | 2B.0, 2B.1 |

## Third audit response (revision 4)

Checked against revision 3 plus the alignment section (`2197eea`). I agree with the Phase 0 and backup safeguards.

| Safeguard | Checked | Response | Where |
| --- | --- | --- | --- |
| Exclusive lock held through step 9 contradicts reopening in step 8 | Yes, and the driver test shows the lock refuses other readers | Checkpoint, close, read-only verify connection under the process-level write gate, then reopen | Phase 0 step 8 |
| Durable snapshots and markers; real termination | Agree | `fsync` of files and directory, marker written by temporary-file rename, kill tests with SIGKILL and TerminateProcess in a child process | Phase 0 |
| Restore and stale WAL/SHM | Agree | Journal files deleted before the rename, staged in the marker | Phase 0 restore |
| Verify all tables | Yes: revision 3 named a few tables | Every table from `sqlite_schema`, plus `foreign_key_check` | Phase 0 steps 6 and 8 |
| Backup allowlist, fresh schema on restore | Agree | Versioned include/exclude allowlist, failing test for undeclared tables, restore into Foxrain's own schema | 2B.0 |

The recommendation to authorize Phase 0 development separately is yours to decide. This revision doesn't assume it.

## Re-audit response (revision 3)

Checked against `a3c76f5` and `114be2f`. I agree with all 12 findings; the corrections are above.

| # | Finding | Checked in code | Response | Where |
| --- | --- | --- | --- | --- |
| F01 | Writes between snapshot and migration lost on restore | Yes: no single-instance lock on Windows, and revision 2 released the lock before the snapshot | Agree. Single-instance lock, write gate on every write handler, `locking_mode = EXCLUSIVE` from snapshot to finish; concurrent-write test. | Phase 0 |
| F02 | Crash after commit skips verification | Yes, as revision 2 was written | Agree. Checks inside the transaction, `user_version` last, an on-disk upgrade marker with stages, recovery before use, newer-version refusal, kill tests at every stage. | Phase 0 |
| F03 | Keep both loses the counterpart | Yes: `setNotDuplicate` sets `duplicate_of = NULL` | Agree. Legacy `both_real` decisions with no counterpart; optional confirmation to attach a pair. | 1A.3 |
| F04 | Confirmed copy hides a real expense after the original is removed | Yes, by design of revision 2 | Agree. Orphaned state, at-risk amount, Provisional, Count this one / Keep excluded. | 1A.3a |
| F05 | Backup keeps device-key encryption | Yes: `VACUUM INTO` output is encrypted with the source key (tested) | Agree. Logical export encrypted only with the password; cross-user and cross-device proof before the interface. | 2B.0 |
| F06 | Reconnect doesn't match transactions | n/a (not built) | Agree. Overlap window, one-to-one matching, equal-amount groups, Review for the rest, decisions follow matched rows. | 2A.1 |
| F07 | Currency migration zeroes history | n/a | Agree. At-risk amounts instead of silent exclusion, reference figures, pre-upgrade assessment, manual confirmation by account and range, failed vs unknown. | 1B.5 |
| F08 | Unique constraints contradict suggestions | n/a | Agree. Exclusivity only for confirmed links (partial unique indexes plus a trigger for opposite sides). | 1B.2 |
| F09 | Account defaults overwrite past Business choices | Yes: `is_business` has no source today | Agree. `legacy` source; defaults apply only to new rows; history changes only through a previewed review. | 1B.1 |
| F10 | CSV can't rebuild totals | n/a | Agree. Fixed columns and a test that rebuilds every total from the CSV alone. | 1A.2a |
| F11 | Preview and apply differ with overlapping rules | Yes: `addRule` runs the full engine, `rulePreview` counts one pattern | Agree. One `planRules` function for both, returning ids, winning rules and categories. | 1A.5 |
| F12 | Sync recovery and causality | n/a | Agree. 2C is research; its own specification with causality, missing-record handling, retirement, randomized failure tests. | 2C |

Two notes on the re-audit's test table: "manually cleared category remains blank" fails on the paused draft because that draft didn't include 1A.4 yet; it's specified here and stays a release gate. And the re-audit used Node's SQLite instead of the encrypted driver, so its passes and failures are about ledger logic; the driver-specific behaviour (Phase 0 and 2B) has its own tests above.

## Plans that build on this one

Added 29 December 2026. This section doesn't change any specification above. It records what the [profiles plan](https://github.com/Krowsingre/foxrain/pull/11) and the [savings goals plan](https://github.com/Krowsingre/foxrain/pull/10) need from this one, so those needs are built in from the start.

- **1A.1 (account identity):** merging two accounts, or reversing a merge, runs registered hooks inside the same transaction, so profile memberships, goal pools and allocations move atomically. Each merge decision stores a snapshot that a reversal can restore.
- **1A.6 (freshness):** `last_success_at` per bank is readable by other modules. Profiles F2 uses it to decide coverage.
- **Rule 1 (single reporting policy):** once profiles exist, the policy takes a required profile context. With Master selected, it returns the corrected whole-ledger figures.
- **1B.1, 1B.2 and 1B.3:** profiles rely on the three use states, confirmed transfer pairs and refund links exactly as specified here. Profiles F1 adds a flow type per transaction on top of them.
- **2A (disconnect):** while profiles exist, Remove bank stays unavailable until Disconnect ships. Disconnect keeps profile memberships and shows the account as Archived.
- **2B (backup):** every persistent table, including tables added by later plans (profiles, memberships, preferences, flow types, coverage intervals, the sync log, balances, review items, goals, commitments, contributions), must have a declared policy in the backup allowlist. The test fails if one doesn't.

## Payday amendments (approved 1 January 2027)

The owner approved the [Payday merger plan](https://github.com/Krowsingre/foxrain/blob/claude/payday-revision/docs/plans/2027-01-01-payday/MERGER.md) and its six decisions on 1 January 2027. That plan's §4 sets the order. This section records what it changes here. It approves the plan, not building: each release still needs its own go-ahead, and every gate above still applies.

- **Scope:** paycheck planning (splitting each check into Bills, Savings and Spending, with bill due dates) is now in scope. Category budgets, tax filing, investment advice and automatic bank transfers stay out.
- **Phase 0:** keep desktop 0.8.1's safe upgrades. Start the iPhone encrypted-driver proof and a device development build in parallel now. TestFlight stays a separate later step that needs the owner's Apple account.
- **R1 · Start without a server (new, before 1A):** the Windows app opens its local books with no server set, and asks for the server only when a bank action is used. Local rules and category matching run apart from the optional Plaid re-download, and each outcome is reported separately. No schema change. iPhone follows the driver proof. Done when tested offline, with no token, with a cancelled link and with a failed refresh, and an old install with bank settings keeps everything.
- **First useful milestone (internal testing only):** R1 plus a paycheck estimate that isn't saved. It is not released publicly. The first public Payday saves and resumes.
- **1A additions:**
  - A possible-duplicate deposit stays visible as uncertain and can't fund an allocation.
  - Manual entries are never auto-flagged as duplicates of each other; retries are caught by an idempotency key, and similarities across sources are review candidates.
  - Undoing a confirmed duplicate gives two labelled actions, **Back to Review** and **Keep both charges**, the same on both platforms. Today Windows Restore keeps both and iPhone Restore sends the row back to Review.
- **1C · Manual accounts and entries (new, after 1B):** a local account exists apart from any bank link, added through the safe-upgrade runner. Every read path is checked one by one for parity: the list, count, detail, account and bank filters, Review, charts, both exports, pending replacement, duplicate logic and restore. Today the profit and loss, daily totals, `reviewCounts`, `ledgerMonths` and `duplicateCount` read without the bank join, and `markDuplicates` joins accounts without bank items. The re-download never passes a missing provider ID to sync. Done when a $5 manual expense appears exactly once in the unfiltered list, business report, chart, detail and contributing CSV rows; a bank-only filter excludes it; and a bank refresh never changes a manual account's ownership.
- **1A.1 hooks:** Payday records (reserves, holds, commitments and evidence links) register merge and reversal hooks like profile memberships do.
- **2B.1:** needs the transaction-continuity matching and review logic from 2A.1 first, because restore leaves the live cursor behind and its first download must match returning rows. The Disconnect and archive controls stay in 2A, later.
- **2B allowlist:** also covers every Payday table. Saved paydays don't ship until a portable round trip of their records passes.

## Not in this plan

- Plaid webhooks, category budgets and tax filing. (Paycheck planning is in scope; see Payday amendments.)
- Multi-currency totals (non-USD rows are excluded and listed).
- Moving the iPhone app to Expo Router.
