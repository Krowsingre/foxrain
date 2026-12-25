# Foxrain next-phase plan

25 December 2026 · Krowsingre Publishing · Base: `main` after desktop 0.7.2

This plan answers the [0.7.1 assessment](../audits/2026-12-25-foxrain-assessment.md) and the roadmap review that came with the 03E logo. It covers every remaining phase so it can be audited before Phases 1 to 3 are built.

Each release uses the same template:

- **Scope:** what changes for you.
- **Data model:** columns and tables added or changed.
- **Migration:** what happens to an existing ledger on first launch.
- **Failure recovery:** what happens when something goes wrong partway.
- **Tests:** permanent regression tests (in `desktop/test/`), run in CI on every pull request.
- **Done when:** the check that closes the release.

## Status

| Release | Status |
| --- | --- |
| Phase 0 · pre-update snapshot | **Built in 0.7.3** (Windows). iPhone: migration runs in one transaction; file snapshot waits for 2B. |
| 1A.1 · duplicate matching and policy | **Built in 0.7.3**, approved by embre on 25 Dec 2026 ("do what the plan suggests regarding duplicates"). |
| 1A.2 to 1A.4 | Waiting for audit. |
| 1B, 2B, 2A, 2C, 3.1 to 3.5 | Waiting for audit. |
| 4 · 03E logo | **Released in 0.7.2.** |

## Summary of changes to the reviewed order

| Phase | Reviewed order | This plan |
| --- | --- | --- |
| 0 | none | **New.** Snapshot the database file before any update changes stored data. |
| 1 | Accounting accuracy, one release | Split into **1A** (fix wrong totals) and **1B** (mixed-use, transfers, refunds, currency, warnings). |
| 2 | 2A disconnect, 2B backup, 2C sync | Same releases, but **2B before 2A**, and 2C starts as a design document. |
| 3 | Reconciliation, splits, receipts, exports, imports | Same order. |
| 4 | Branding alongside Phase 1 | Agreed. Released. |

## Checking the review's claims against the code

| Claim | Verdict | Evidence |
| --- | --- | --- |
| Duplicate matching crosses institutions by account name and mask, and excludes the suspect before review | **Confirmed.** Added in 0.5.1 to catch a bank linked twice. Too broad. Fixed in 0.7.3. | `markDuplicates`, `ELIGIBLE` |
| Clearing a category lets a rule put it back on the next sync | **Confirmed.** | `setCategory(null)` clears `category_source`; `applyRules` fills every blank row. |
| Rule preview and rule apply use different filters | **Confirmed.** Fixed in 0.7.3, since it concerned duplicates. | `rulePreview`, `applyRules` |
| Remove bank deletes local history | **Confirmed.** | `removeBank` |
| One sync time can hide a stale bank | **Confirmed.** | `lastSynced` returns `MAX(last_sync_at)`. |
| New transactions default to business | **Confirmed.** | `is_business INTEGER NOT NULL DEFAULT 1` |
| Refunds may not offset their category | **Partly.** A refund in the same expense category already reduces it, because totals sum signed amounts. The gap is refunds that land in Uncategorized or an income category. | `profitAndLoss` |
| Transfers and card payments distort income and expenses | **Partly.** Rows in a `transfer` category are already excluded, and auto sort maps Plaid's card payment and account transfer codes. The gap is transfers that stay uncategorized and are never paired. | `PLAID_CATEGORY_MAP`, `ELIGIBLE` |
| Copying the Windows database is not a restorable backup | **Confirmed, and it applies to iPhone too.** Windows protects the key with DPAPI (`safeStorage`). iPhone stores it with `WHEN_UNLOCKED_THIS_DEVICE_ONLY`. | `desktop/src/main/index.ts`, `app/src/db.ts` |
| No currency tracking | **Confirmed.** | `PlaidTransaction`, `transactions` |
| Splits are in the schema but P&L uses the parent category | **True but not a live bug.** No screen creates splits yet. Must be fixed before the split editor ships (3.2). | `transaction_splits`, `profitAndLoss` |

---

## Phase 0 · Pre-update snapshot (built, 0.7.3)

- **Scope:** before an update changes stored data, Windows copies the encrypted database file to `%APPDATA%\Foxrain\snapshots\foxrain-v<old>-<time>.db` and keeps the newest 3. If the upgrade fails, Foxrain says "Foxrain could not upgrade your books. Nothing was changed." and gives the copy's path.
- **Data model:** the ledger version lives in SQLite's `user_version` (`LEDGER_VERSION`, now 2).
- **Migration:** all upgrade steps run in one transaction (`prepareLedger`). A failure rolls everything back.
- **Failure recovery:** the copy is checked for size before the upgrade starts. If the copy fails, the upgrade doesn't run.
- **Tests:** the copy opens with the same key and not with another; only 3 copies are kept; the version is recorded after an upgrade.
- **Done when:** every later release that changes stored data bumps `LEDGER_VERSION`, so it goes through this path. This is not a backup: the copy only opens on the same Windows account. Portable backup is 2B.

## Phase 1A · Fix wrong totals

### 1A.1 · Duplicate matching and policy (built, 0.7.3)

- **Scope:**
  - Two rows can be possible duplicates only on the **same account**. Same account means the same Plaid `account_id`, the same `persistent_account_id` (sent by some banks), or the same institution + account name + last 4 digits on two links of that same institution. Accounts at two different institutions never match.
  - Possible duplicates **count** in totals and the report CSV, flagged. Only copies you confirm are excluded.
  - Reports say "Includes N possible duplicates ($X out). Review them."
  - Banks shows "Card · 0916 is on 2 bank links (Blue, Green). If it's the same account linked twice, remove the extra link."
- **Data model:** `bank_items.institution_id` (saved from Plaid Link when you link a bank), `accounts.persistent_account_id` (saved from sync).
- **Migration:** links saved before 0.7.3 have no institution id. For those, matching by name and last 4 digits continues, so a bank linked twice stays flagged instead of being silently counted twice. Your confirmed and kept decisions are not changed. Because possible duplicates now count, a period with unreviewed copies shows a higher total, with the warning, until you review them.
- **Failure recovery:** runs inside the Phase 0 upgrade.
- **Tests:** the assessment's two-institution $5 + $5 fixture totals $10, checked against the fixture and not the CSV. Same institution twice: flagged, $10 with a $5 warning, $5 after confirm, $10 after reopen, CSV row count matches each time. Legacy links stay flagged. Persistent account id matches. Two identical purchases on one account can both be kept through a sync. Rule preview matches what the rule fills.
- **Done when:** the tests above pass in CI (they do in this pull request).

### 1A.2 · A manual blank stays blank

- **Scope:** choosing Uncategorized yourself is a decision. Rules and auto sort leave that row alone. The transaction sheet gets "Let rules and auto sort choose", which hands it back.
- **Data model:** `category_source = 'you'` with `category_id = NULL`.
- **Migration:** existing blank rows have unknown intent, so they stay automatic. Release notes say so.
- **Failure recovery:** runs inside the Phase 0 upgrade.
- **Tests:** the assessment's scenario: assign, add a rule, clear, sync twice, still blank. Pending to posted keeps the manual blank. "Let rules choose" lets the rule fill it on the next sync.
- **Done when:** the assessment's finding 2 reproduction is a permanent test and passes.

### 1A.3 · Per-bank freshness

- **Scope:** the ledger header says "2 of 3 banks updated · 1 needs attention" with a link to Banks. A bank with no successful sync in 3 days needs attention. The same line is on iPhone.
- **Data model:** `bank_items.last_attempt_at`, `bank_items.last_success_at` (replaces the meaning of `last_sync_at`).
- **Migration:** `last_success_at` starts from `last_sync_at`.
- **Failure recovery:** a failed sync records the attempt and the error, and leaves the cursor and data untouched (already true).
- **Tests:** partial failure, total failure, never synced, restart after failure, recovery on the next good sync, 3-day staleness.
- **Done when:** a fresh sync of one bank can no longer make a stale bank look current.

### 1A.4 · Rules and auto sort share one target

- **Scope:** one SQL condition decides which rows rules and auto sort may fill: blank, not a manual blank (1A.2), not a confirmed copy.
- **Migration:** none.
- **Tests:** on unchanged data, preview returns the exact transaction IDs that apply then changes, across possible duplicates, confirmed copies and manual blanks.
- **Done when:** that test passes.

**1A is done when** all four items have permanent tests, the assessment's reproduction scenarios pass, and the upgrade has run on a copy of a real 0.7.x database.

## Phase 1B · Classification you can trust

### 1B.1 · Account default use

- **Scope:** each account is Business, Personal or Ask. Ask sends new rows to Review until you choose. New links default to Ask. Existing accounts keep Business, so reports don't change silently.
- **Data model:** `accounts.default_use` (`business` | `personal` | `ask`), `transactions.use_source` (`account` | `you`).
- **Migration:** existing accounts get `business`; existing rows get `use_source = 'you'` where you changed them, else `account`.
- **Failure recovery:** Phase 0 upgrade.
- **Tests:** Ask rows are excluded from totals and listed in Review. Changing an account's default changes only rows you haven't set yourself.
- **Done when:** a mixed-use card can be linked without its personal purchases entering the P&L unreviewed.

### 1B.2 · Transfer pairing

- **Scope:** an outflow and an inflow of equal amount within 5 days between two accounts you own (including card payments) are proposed as one transfer. Accepting puts both in "Transfer between accounts". Unpaired candidates go to Review. Nothing you categorized yourself is changed.
- **Data model:** `transactions.transfer_pair` (the other row's id).
- **Migration:** a one-time pass over history creates proposals only.
- **Failure recovery:** pairing is a proposal list; declining a pair remembers it so it isn't proposed again.
- **Tests:** checking-to-card payment nets to zero; two equal payments on one day pair one-to-one; a declined pair is not proposed again; a removed bank unpairs its rows.
- **Done when:** a month with a card payment shows the same expenses whether or not the card is linked.

### 1B.3 · Refunds

- **Scope:** money in from a merchant you've categorized as an expense is proposed into that same expense category. A refund sitting in an income category gets a Review flag.
- **Data model:** none new (uses `category_source = 'rule'`).
- **Tests:** a $20 purchase and $20 refund in Supplies net to $0; a refund in Other income is flagged.
- **Done when:** those tests pass.

### 1B.4 · Report completeness

- **Scope:** Reports, the Windows header and the CSV's first line list everything unresolved in the period with amounts: uncategorized, Ask, unpaired transfers, possible duplicates, stale banks. A clean period shows nothing.
- **Tests:** each kind of unresolved item appears with the right amount; a clean period shows none.
- **Done when:** no total can be shown or exported without its open items next to it.

### 1B.5 · Currency

- **Scope:** Foxrain supports USD only for now. Non-USD rows go to Review and are never added into USD totals.
- **Data model:** `transactions.currency` from Plaid's `iso_currency_code`.
- **Migration:** existing rows are USD (Plaid is US-only in this setup).
- **Tests:** a non-USD row is excluded and listed.
- **Done when:** that test passes.

**1B is done when** a seeded month with a refund, a card payment, a personal purchase on a mixed account and a non-USD row produces the hand-computed P&L.

## Phase 2B · Encrypted backup and verified restore (first in Phase 2)

Done before 2A because 2A changes deletion behavior, and a restorable backup should exist first.

- **Scope:** Preferences gets "Back up books" and "Restore from backup". You choose where the file goes and a backup password.
- **File format:** `.foxrain-backup`: a header (format version, app version, ledger version, created time, row counts, SHA-256 of the plaintext), then the ledger exported with SQLite's online backup, encrypted with AES-256-GCM using a key derived from your password with scrypt. The DPAPI and Keychain keys are never in the file. The password is never stored.
- **Verification:** after writing, Foxrain decrypts the file in memory, opens it, and compares row counts and a checksum of transactions, categories, rules and decisions. A failed check deletes the file and says so.
- **Restore:** on any computer: pick the file, enter the password, Foxrain decrypts into a new database under that machine's key, runs integrity and version checks, upgrades it through Phase 0 if it's older, and only then swaps it in. The current ledger is snapshotted first.
- **iPhone:** same format, saved to Files. A phone backup restores on Windows and back.
- **Failure recovery:** a wrong password, truncated file or newer-than-app backup changes nothing and says why.
- **Tests:** round trip into a clean profile (a CI runner counts as another machine); wrong password; truncated file; backup from an older ledger version upgrades on restore; restore keeps P&L, rules, notes and review decisions identical.
- **Done when:** a backup made on one Windows PC restores on another with an identical P&L and identical review decisions.

## Phase 2A · Disconnect, archive, reconnect

- **Scope:** Banks gets **Disconnect** (stops syncing, removes the link at Plaid, keeps history, shown as Archived), **Reconnect** (a new link matched to archived accounts, history and decisions kept, no duplicate rows) and **Delete history** (separate, typed confirmation, only for archived banks). Remove as it works today goes away.
- **Data model:** `bank_items.status` (`active` | `archived`), `bank_items.plaid_removed` (0/1), `accounts.archived_from` for matching on reconnect.
- **Migration:** existing banks become `active`.
- **Failure recovery:** if Plaid removal fails, the bank is still archived locally and marked "Not removed at Plaid" with Retry. Delete history runs in one transaction and snapshots first.
- **Tests:** disconnect then reconnect keeps notes, categories and decisions and adds no duplicates; Plaid removal fails but local archive succeeds; delete history removes only that bank's rows and re-runs duplicate marking.
- **Done when:** disconnect, reconnect and sync produce the same ledger as never disconnecting.

## Phase 2C · Cross-device sync

Not built until 2B has been used for real. Its first deliverable is a design document for audit, covering:

- **Identity:** transactions keep Plaid's ids. Your decisions (category, use, note, duplicate choice, rules) become a log of changes, each with a device id and time.
- **Transport:** a file in a folder you choose (iCloud Drive, OneDrive), using the 2B format and password. No new server.
- **Conflicts:** a manual decision beats an automatic one. Between two manual decisions, the later one wins and the other is kept in history and shown once.
- **Bank data:** each device keeps syncing Plaid itself; only your decisions travel.
- **Offline:** changes queue and merge on the next sync.
- **Tests to specify:** concurrent edits, clock skew, one device offline for a month, restore from backup in the middle of syncing.

Until then both apps keep saying "Books saved on this device".

## Phase 3 · Bookkeeping completeness

### 3.1 · Account reconciliation

- **Scope:** for each account, enter a statement's ending date and balance. Foxrain shows the difference against its own running total, lists unmatched rows, and marks the period reconciled when the difference is $0. Rows in a reconciled period can't be edited in ways that change the balance without reopening it.
- **Data model:** `reconciliations (account_id, statement_date, statement_balance_cents, reconciled_at)`; `transactions.reconciled_id`.
- **Migration:** none.
- **Failure recovery:** reopening a reconciliation is always allowed and logged.
- **Tests:** a missing row shows a difference equal to it; a doubled row shows a difference equal to it; a confirmed duplicate does not.
- **Done when:** a seeded month with one missing and one doubled row is caught by reconciliation alone.

### 3.2 · Splits

- **Scope:** split one transaction across categories (and business/personal). P&L, CSV and reconciliation read splits when present.
- **Data model:** existing `transaction_splits`, plus `is_business` per split.
- **Migration:** none (no splits exist yet).
- **Failure recovery:** the editor refuses to save splits that don't sum to the transaction. If the bank changes the amount later, the transaction goes to Review with its splits kept.
- **Tests:** a $100 purchase split $60 Supplies / $40 Meals reports exactly that; pending to posted keeps splits; an amount change flags the row.
- **Done when:** split totals reconcile to the cent in P&L and CSV.

### 3.3 · Receipts

- **Scope:** attach photos or PDFs to a transaction (camera on iPhone, file on Windows). Stored encrypted with the ledger key, included in 2B backups, exportable as a folder with a CSV index.
- **Data model:** existing `receipts`, plus size, hash and content type; files in an encrypted folder next to the ledger.
- **Migration:** none.
- **Failure recovery:** a receipt whose file is missing is shown as missing, never silently dropped.
- **Tests:** attach, back up, restore elsewhere, open; pending to posted keeps receipts; delete history removes them.
- **Done when:** a receipt survives a backup and restore on another computer.

### 3.4 · Complete exports

- **Scope:** CSV with notes, split lines, account, status, currency and reconciliation state, plus the 1B.4 open-items line. Written in a stream, with no row limit.
- **Tests:** a 200,000-row export completes and its totals match the P&L.
- **Done when:** the export contains everything needed to rebuild the report.

### 3.5 · CSV and OFX import

- **Scope:** import statements for banks Plaid can't reach, into an account you create. Rows are checked against Plaid rows with the 1A.1 matching rules before they're added.
- **Data model:** `accounts.source` (`plaid` | `import`), `transactions.import_batch`.
- **Failure recovery:** an import is one batch and can be undone as a whole.
- **Tests:** re-importing the same file adds nothing; an import overlapping a Plaid account flags possible duplicates; undo removes only that batch.
- **Done when:** a bank statement can be imported, reconciled (3.1) and undone.

## Phase 4 · Branding (released, 0.7.2)

The 03E logo is on the Windows app and taskbar icon, the installer, the menu (open and folded), the iPhone app icon and the launch screen. The source file is `assets/branding/foxrain-03e.png`. The generated sizes are committed.

## Not in this plan

- Plaid webhooks, budgets and tax filing.
- Multi-currency support beyond excluding non-USD rows.
- Moving the iPhone app to Expo Router. The app has never used it, and this plan doesn't need it.
