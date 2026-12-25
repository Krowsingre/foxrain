# Foxrain next-phase plan (revision 2)

25 December 2026 · Krowsingre Publishing · Base: `main` at `a3c76f5` (desktop 0.7.2)

Revision 2 answers the [plan audit of 25 December 2026](#audit-response) on top of the [0.7.1 assessment](../audits/2026-12-25-foxrain-assessment.md). **Nothing in Phases 0 to 3 is built or released.** A draft of the duplicate change was started and is paused, unmerged, on `claude/project-thread-ii37ys`. It will be redone against this revision.

The audit accepted the phase order: Phase 0 first, Phase 1 split into 1A and 1B, backup (2B) before disconnect (2A), 2C as design only, and Phase 3 needing its own specifications.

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

## Status

| Release | Status |
| --- | --- |
| Phase 0 | Revised here. Not built. |
| 1A, 1B | Revised here. Not built. |
| Duplicate reporting policy | **Needs your explicit approval** (see 1A.2). |
| 2B, 2A | Revised here. Not built. |
| 2C | Design document only. |
| 3.1 to 3.5 | Direction only. Each needs its own specification before work starts. |
| 4 · 03E logo | Released in 0.7.2. Installed app, installer, taskbar and iPhone home screen still to be checked by eye. |

---

## Phase 0 · Safe upgrades

### Scope

Before an update changes stored data, Foxrain takes a consistent, encrypted copy of the ledger, upgrades in one transaction, checks the result, and puts the copy back if anything fails.

### Order of operations at launch

1. Open the database with its key. **Do not run the schema yet.** Today both apps run `SCHEMA` before `prepareLedger` (`desktop/src/main/index.ts` `openDb`, `app/src/db.ts` `getDb`). That moves into the upgrade step, so nothing is written before the copy.
2. Read `PRAGMA user_version`. If it equals `LEDGER_VERSION`, skip to step 7.
3. Take an exclusive lock (`BEGIN EXCLUSIVE`, released before step 4) so no write is in progress, and check free disk space is at least twice the database size.
4. **Snapshot** with `VACUUM INTO '<snapshots>/foxrain-v<old>-<time>.db'`. This reads a consistent view that includes anything still in the WAL, which a plain file copy can miss.
5. **Verify the snapshot:** open it with the same key, run `PRAGMA integrity_check`, and compare row counts and a checksum of transactions, categories, rules and decisions against the live database.
6. **Upgrade** in one `BEGIN EXCLUSIVE` transaction: schema, new columns, data moves, `user_version`. Then run `integrity_check` and the same counts and checksum rules (expected changes are listed per release).
7. Keep the newest 3 snapshots.

### Driver check (done for Windows)

On `better-sqlite3-multiple-ciphers` (Windows), tested 25 December 2026 with a keyed database in WAL mode:

| Method | Result |
| --- | --- |
| `VACUUM INTO` | Works. The copy is encrypted, opens with the same key, refuses to open without it, and includes WAL content. |
| Online backup API (`db.backup`) to a new file | Fails: "incompatible source and target databases". |
| Online backup API to a pre-keyed file | Fails the same way. |

So Windows uses `VACUUM INTO`. **iPhone (expo-sqlite with SQLCipher, WAL mode by default) is not verified.** Before Phase 0 ships on iPhone, a development build must show that either `VACUUM INTO` or SQLCipher's `ATTACH ... KEY` plus `sqlcipher_export` produces an encrypted copy that opens with the same key and includes WAL content. Until that's shown, iPhone upgrades that change stored data are blocked.

### Failure recovery

| Failure | What happens |
| --- | --- |
| Not enough disk space | No snapshot, no upgrade. Foxrain opens read-only on the old version's data and says how much space is needed. |
| Snapshot fails or doesn't verify | Snapshot file deleted. No upgrade. Same read-only message. |
| Upgrade throws | Transaction rolls back. Integrity and checksum are checked against the snapshot. If they don't match, the snapshot is restored (close, replace file, reopen). Foxrain says "Foxrain could not upgrade your books. Nothing was changed." and shows the snapshot's location. |
| App closed or crashes mid-upgrade | SQLite rolls back the open transaction on next open. The next launch starts at step 2 again and finds the old version. |
| Post-upgrade check fails | Restore the snapshot as above. |

### Acceptance

Logical content and integrity, not byte equality: after a failed upgrade, `integrity_check` passes and every row and decision matches the snapshot.

### Tests

Snapshot includes rows committed to the WAL and not yet checkpointed. Snapshot opens with the key and not without it. A migration that throws leaves content identical to the snapshot. A simulated crash between steps 4 and 6 recovers on next open. Low disk space blocks the upgrade. A failing snapshot blocks the upgrade. Restoring a snapshot after a bad post-check gives the original content. Only 3 snapshots are kept.

### Done when

Every later release that changes stored data bumps `LEDGER_VERSION` and passes through this path, on Windows. iPhone follows once its driver check passes.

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

### 1A.2 · Duplicate reporting policy (needs your approval)

The audit showed that counting suspected duplicates in P&L while the list filter still hid them would make P&L say $10 and the CSV $5. Rule 1 prevents that class of bug. The policy itself is your decision. Options:

| Option | Headline totals | Also shown |
| --- | --- | --- |
| **A. Exclude possible duplicates (recommended)** | Income and expenses without possible duplicates | Separately for income and expenses: possible duplicate amount, and the total including them. Report marked Provisional. |
| B. Include possible duplicates | Income and expenses including possible duplicates | The same two extra lines, and Provisional. |
| C. Today's behavior | Excludes them | Only a count. |

**Recommendation: A.** With 1A.1 in place, a row is only a possible duplicate if it repeats another row on the same account (or on an account you said is the same), with the same date, amount, merchant, description and pending state. That is much more likely a copy than a second real purchase. A keeps the headline closest to the truth in the common case, and the three lines the audit asked for make the uncertainty visible either way. The report CSV contains every row, with a Status column, so either total can be rebuilt from it.

Whichever option you choose:

- Income and expenses get separate uncertainty amounts, never only a net figure.
- The report and summary say **Provisional** while any possible duplicate, uncategorized row or Ask row is unresolved in the period.
- Every path in rule 1 uses the chosen policy. A test checks P&L, daily totals, summary metrics, CSV totals, counts and drill-downs on one fixture.

### 1A.3 · Duplicate decisions are kept

- **Scope:** your verdict (copy or both real) is stored separately from the matcher's current grouping. Today `markDuplicates` clears `duplicate_confirmed` when a row stops matching, for example when the bank edits its description. That stops.
  - If a decided row no longer matches, the decision stands and the row gets "This changed since you decided. Check again?" in Review.
  - If the kept copy is removed by the bank, the decision stands and the row is flagged the same way.
- **Data model:** `duplicate_decisions (transaction_id, other_transaction_id, verdict, decided_at, decided_amount_cents, decided_description)`. `duplicate_of` stays as the matcher's current suggestion only.
- **Migration:** every row with `duplicate_confirmed = 1` becomes a `copy` decision. Every row with `not_duplicate = 1` becomes a `both_real` decision. Counted before and after in the Phase 0 check.
- **Tests:** the audit's sequence (import two, confirm the second, change its description, re-run detection): decision kept and flagged for reconsideration. Removing the kept copy keeps the decision. Reopen deletes the decision explicitly.
- **Done when:** no code path other than your action removes a duplicate decision.

### 1A.4 · A manual blank stays blank

- **Scope:** choosing Uncategorized yourself is a decision. Rules and auto sort skip it. "Let rules and auto sort choose" hands it back.
- **Data model:** `category_source = 'you'` with `category_id = NULL`.
- **Code to change:** `setCategory`, `applyRules`, `applyPlaidCategories`, and **`carryOver`**, which today only moves the source when the old category isn't null, so a manual blank is lost when a pending row posts.
- **Migration:** existing blank rows have unknown intent and stay automatic. Release notes say so.
- **Tests:** the assessment's scenario (assign, add rule, clear, sync twice: stays blank). The audit's scenario (manual blank on a pending row, then it posts: source is still `you`). "Let rules choose" lets the rule fill it on the next sync.
- **Done when:** both reproductions are permanent tests and pass.

### 1A.5 · One target for rules and auto sort

- **Scope:** one SQL condition decides which rows rules and auto sort may fill: blank, not a manual blank, not a confirmed copy. Preview and apply share it.
- **Tests:** on unchanged data, preview returns the exact transaction IDs that apply changes, across possible duplicates, confirmed copies and manual blanks. (Assessment finding 3.)
- **Done when:** that test passes.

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

- **Scope:** a transaction's use has three states. **Business** counts. **Personal** is excluded. **Needs a decision** is excluded, listed in Review, and makes the period Provisional. Each account has a default: Business, Personal or Ask. Ask gives new rows "Needs a decision". New links default to Ask.
- **Historical review:** Banks offers "Review past transactions for this account", which moves that account's rows you haven't set yourself to "Needs a decision" for a date range you pick. Optional, previewed with counts and amounts first, undoable.
- **Data model:** `transactions.use` (`business` | `personal` | `undecided`) replaces `is_business`; `transactions.use_source` (`you` | `account`); `accounts.default_use` (`business` | `personal` | `ask`). The state survives sync, backup, restore and export (CSV column Use).
- **Migration:** `is_business = 1` becomes `business`, `0` becomes `personal`. Source is `you` where you changed it, otherwise `account`. Today Foxrain doesn't record whether you or the default set `is_business`, so only rows marked Personal (which only you can set) are known to be yours; Business rows get `account`. Existing accounts get default `business`, so reports don't change on upgrade.
- **Tests:** undecided rows are excluded, listed and flagged; personal rows are excluded and not flagged; changing an account default only changes rows with source `account`; historical review preview matches what it changes; undo restores.
- **Done when:** a mixed-use card can be linked without its personal purchases entering the P&L unreviewed, and old accounts can be reviewed on request.

### 1B.2 · Transfer pairing (suggestions only)

- **Scope:** Foxrain suggests pairs; you confirm.
  - **Candidates:** opposite amounts, equal to the cent, within 5 days, between two different accounts you own.
  - **Supporting evidence (at least one required):** Plaid classifies either side as a transfer or card payment; the description mentions the other account or its last 4 digits; one side is a credit card account and the other a payment to it.
  - **Unique:** a row with more than one candidate is never auto-suggested as paired. It goes to Review as "Possible transfer" with all candidates listed.
  - A row can be in at most one pair.
  - Confirmed pairs move both rows to "Transfer between accounts" with source `transfer`. Rejected pairs are remembered and not suggested again.
  - If the bank changes or removes either row, the pair goes back to Review.
- **Data model:** `transfer_pairs (out_id, in_id, status, decided_at)` with unique constraints on both ids.
- **Migration:** a one-time pass creates suggestions only. Rows you categorized yourself are never changed.
- **Tests:** the audit's example ($500 contractor payment out of checking, $500 client deposit into savings, no supporting evidence): not paired, gross income and gross expenses both still $500. A card payment with Plaid's card payment classification: suggested, and after confirming, gross income and expenses both exclude it. Two equal candidates: Review, not paired. A rejected pair is not suggested again. A modified row unpairs and returns to Review.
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

### 1B.5 · Currency

- **Scope and states:** `confirmed_usd`, `confirmed_foreign` (with code), `unknown`, `backfill_pending`. Only `confirmed_usd` rows count in totals. Unknown and pending rows are excluded, listed in Review, and make the period Provisional. An unknown currency never becomes USD by assumption.
- **Backfill:** Plaid sends `iso_currency_code` (or `unofficial_currency_code`) on every transaction. Foxrain re-downloads each bank's history from the start (the same full re-sync auto sort already uses), fills currency on matching transaction ids, and leaves anything Plaid no longer returns as `unknown`.
- **Data model:** `transactions.currency_code`, `transactions.currency_state`.
- **Migration:** all existing rows become `backfill_pending`. Totals for history therefore become Provisional until the backfill runs, which happens on the first sync after upgrade. Release notes say so.
- **Failure recovery:** a bank whose backfill fails stays `backfill_pending` and retries on the next sync. Its rows stay excluded and listed, never assumed USD.
- **Tests:** backfill sets `confirmed_usd`; a row Plaid no longer returns becomes `unknown`; a foreign row is excluded and listed; a failed backfill keeps rows pending.
- **Done when:** no row counts in a total without a confirmed USD currency.

**1B is done when** a seeded month with a refund, a card payment, a non-transfer equal-amount pair, a personal purchase on an Ask account and a foreign-currency row produces the hand-computed gross income, gross expenses and net profit.

---

## Phase 2B · Encrypted backup and verified restore (first in Phase 2)

- **Scope:** Preferences: "Back up books" and "Restore from backup". You choose where the file goes and a backup password.
- **What's in a backup:** the ledger (all tables, including decisions, archived accounts once 2A exists, transfer and refund decisions, rules, notes) and attachments once 3.3 exists. **Not included:** Plaid access tokens (they live only on the server), the app token, the DPAPI or Keychain database key. After a restore, bank links keep working only if the same server and app token are used. Otherwise banks show as needing reconnect, with history kept.
- **Creating a backup:**
  1. `VACUUM INTO` an encrypted temporary copy (same method as Phase 0), so the copy is consistent.
  2. Read that copy, encrypt it with AES-256-GCM under a key derived from your password (scrypt), and write the `.foxrain-backup` file with a header (format version, app version, ledger version, created time, row counts, SHA-256 of the plaintext).
  3. Verify against **the same temporary copy**: decrypt the new file in memory and compare hash, row counts and decision checksums.
  4. Delete the temporary copy. No unencrypted database is ever written to disk: the temporary copy is encrypted with the device key, and decrypted backup content exists only in memory.
- **Restoring:**
  1. Pick the file and enter the password.
  2. **Preview:** date range, banks and accounts, transaction count, rule count, last change, compared with the current books.
  3. On confirm, snapshot the current books (Phase 0), decrypt into a new database encrypted with this device's key, run integrity and version checks, and upgrade through Phase 0 if older.
  4. Swap files with a rename, so a crash leaves either the old or the new ledger whole, never a mix. A marker file records an unfinished swap, and the next launch finishes or undoes it.
- **Lost password:** there's no recovery. Preferences says so when you set it, and suggests keeping it in a password manager. Your books on the device are unaffected.
- **Tests:** round trip into a clean Windows profile; restore on a **different Windows user account** (DPAPI differs) in CI; wrong password; truncated file; newer-than-app backup refused; crash during swap recovers; no plaintext database files left in temp directories; archived accounts, manual blanks, duplicate decisions, transfer and refund decisions survive.
- **Portability:** Windows-to-iPhone and iPhone-to-Windows restores must pass before Foxrain describes backups as portable. Until then the iPhone feature is off.
- **Done when:** a backup made on one Windows PC restores on another with identical gross income, gross expenses, rules and decisions.

## Phase 2A · Disconnect, archive, reconnect

- **Scope:** Banks gets **Disconnect** (stop syncing, remove the link at Plaid, keep history, shown as Archived), **Reconnect** (new link mapped to archived accounts by `persistent_account_id`, or by your confirmation from a suggested match as in 1A.1, keeping history and decisions without duplicate rows) and **Delete history** (separate, typed confirmation, only for archived banks, snapshot first). Remove as it works today is retired.
- **Data model:**
  - On `bank_items`: `status` (`active` | `disconnected`), `disconnected_at`, `remote_removal` (`not_requested` | `pending` | `done` | `failed`), `remote_error`, `replaced_by_item_id`.
  - `ledger_accounts` (from 1A.1) is the permanent identity. Plaid accounts on a new link attach to an existing ledger account on reconnect.
  - `syncAll` selects only `active` links.
- **Migration:** existing links become `active` with `remote_removal = 'not_requested'`. Each Plaid account already has its `ledger_account` from 1A.1.
- **Failure recovery:** if Plaid removal fails, the link is still disconnected locally, marked failed, with Retry. Delete history runs in one transaction after a snapshot.
- **Tests:** disconnect then reconnect keeps notes, categories and decisions and adds no duplicates; a reconnect with only a name and mask match asks you before attaching; Plaid removal fails but the local disconnect holds; a disconnected link is not synced; delete history removes only that account's rows.
- **Done when:** disconnect, reconnect and sync produce the same ledger as never disconnecting. Only now does the linked-twice comparison from 1A.1 get a "Disconnect this link" action.

## Phase 2C · Cross-device sync (design document only)

The audit rejected using one shared backup file that both devices overwrite. This plan agrees: a backup is a point-in-time state, and sync has to merge independent changes. The deliverable is a design document, for audit, specifying:

- **Identities:** a ledger id, permanent account ids (`ledger_accounts`), device ids, Plaid transaction ids.
- **Change records:** your decisions as immutable, append-only records (who, which device, when, what, previous value). Bank data isn't synced: each device fetches from Plaid itself.
- **Transport:** each device writes its own new change files and never edits another device's files or its own old ones. Readers ignore partial files (checksummed, written to a temporary name and renamed).
- **Delivery:** duplicate delivery is harmless (records have ids), out-of-order delivery is ordered by per-device sequence numbers, and missing sequence numbers are waited for.
- **Conflicts:** concurrent manual decisions on the same field are shown to you, not resolved silently. Manual beats automatic. Every conflict is kept in history.
- **Deletions:** recorded as change records, never by removing files.
- **Reinstall:** a device that comes back rebuilds from a backup (2B) plus change files, under a new device id.
- **Guarantee:** no sync step may replace the ledger wholesale.
- **Tests to specify:** concurrent edits, clock skew, a device offline for a month, partial downloads, duplicate and out-of-order files, reinstall, restore from backup during sync.

The document must address the sync failures seen in The Bound Vigil before it's approved. Until then both apps keep saying "Books saved on this device".

## Phase 3 · Bookkeeping completeness (direction only)

The order stands. Each release gets its own specification, using the template above, audited before work starts. Each specification must cover at least:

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

## Audit response

| # | Finding | Response | Where |
| --- | --- | --- | --- |
| 1 | File-copy snapshot misses WAL; schema runs before `prepareLedger` | **Agree.** Snapshot moved before any schema write, uses `VACUUM INTO` (tested on Windows; the backup API fails with this driver), verified, restored on failure. Acceptance is logical content and integrity. iPhone blocked until its driver is verified. | Phase 0 |
| 2 | Changing `ELIGIBLE` alone makes P&L and CSV disagree | **Agree.** The paused draft also changed the list filter, and its test showed matching totals, but the finding is right that this has to be one policy, not two edits. | Rule 1, 1A.2 |
| 3 | Show totals with and without possible duplicates; separate income and expense uncertainty; Provisional | **Agree with the display.** Recommend the headline excludes possible duplicates (option A). Needs your approval. | 1A.2 |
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

## Not in this plan

- Plaid webhooks, budgets and tax filing.
- Multi-currency totals (non-USD rows are excluded and listed).
- Moving the iPhone app to Expo Router.
