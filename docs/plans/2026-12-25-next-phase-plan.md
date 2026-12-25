# Foxrain next-phase plan

25 December 2026 · Krowsingre Publishing · Base: `main` at `6ef51d5` (desktop 0.7.1)

This plan answers the [0.7.1 assessment](../audits/2026-12-25-foxrain-assessment.md) and the roadmap review that came with the 03E logo. It is meant to be audited before Phases 1 to 3 are built. Each release lists its scope, schema migration, failure recovery, regression tests and completion criteria. Nothing here is built yet, except the logo swap (Phase 4), which goes ahead separately.

## Summary of changes to the reviewed order

| Phase | Reviewed order | This plan |
| --- | --- | --- |
| 0 | none | **New.** Automatic pre-migration snapshot before any Phase 1 schema change. |
| 1 | Accounting accuracy, one release | Split into **1A** (fix wrong totals) and **1B** (mixed-use, transfers, refunds, currency, warnings). |
| 2 | 2A disconnect, 2B backup, 2C sync | Same releases, but **2B before 2A**, and 2C stays a design document until 2B is proven. |
| 3 | Reconciliation, splits, receipts, exports, imports | Same order. |
| 4 | Branding alongside Phase 1 | Agreed. Started now as its own pull request. |

## Checking the review's claims against the code

| Claim | Verdict | Evidence |
| --- | --- | --- |
| Duplicate matching crosses institutions by account name and mask, and excludes the suspect before review | **Confirmed.** This was added in 0.5.1 to catch a bank linked twice. It is too broad. | `markDuplicates` partitions by account name and mask. `ELIGIBLE` requires `duplicate_of IS NULL`. |
| Clearing a category lets a rule put it back on the next sync | **Confirmed.** | `setCategory(null)` clears `category_source`. `applyRules` fills every `category_id IS NULL` row. |
| Rule preview and rule apply use different filters | **Confirmed.** | Preview excludes `duplicate_of IS NOT NULL`. Apply does not. |
| Remove bank deletes local history | **Confirmed.** | `removeBank` deletes splits, receipts, transactions, accounts and the bank row. |
| One sync time can hide a stale bank | **Confirmed.** | `lastSynced` returns `MAX(last_sync_at)` across banks. |
| New transactions default to business | **Confirmed.** | `is_business INTEGER NOT NULL DEFAULT 1`. |
| Refunds may not offset their category | **Partly.** A refund that lands in the same expense category already reduces it, because totals sum signed amounts. The gap is refunds that land in Uncategorized or an income category. That needs a test and a review hint, not a rework. | `profitAndLoss` sums `amount_cents` per category. |
| Transfers and card payments distort income and expenses | **Partly.** Rows in a `transfer` category are already excluded, and auto sort maps Plaid's card payment and account transfer codes. The gap is transfers that stay uncategorized and are never paired with the matching row in another account you own. | `PLAID_CATEGORY_MAP`, `ELIGIBLE`. |
| Copying the Windows database does not make a restorable backup | **Confirmed, and it applies to iPhone too.** The Windows key is protected by DPAPI (`safeStorage`), which only that Windows user account can unlock. The iPhone key is stored with `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, which never leaves the device. | `desktop/src/main/index.ts`, `app/src/db.ts`. |
| No currency tracking | **Confirmed.** Plaid's `iso_currency_code` is not stored. | `PlaidTransaction`, `transactions` table. |

## Phase 0 · Pre-migration snapshot (ships with 1A)

Phase 1 changes how existing rows are classified. One bad migration must not be able to lose your decisions.

- Before any schema version change, copy the encrypted database file to `snapshots/foxrain-<old version>-<timestamp>.db` next to it, under the same key. Keep the last 3.
- Add a `schema_version` row. Migrations run in order, inside one transaction each, and only after the snapshot is written and read back.
- If a migration throws, roll back, keep the old file, and show "Update could not upgrade your books. Nothing was changed." with the snapshot path. Do not open a half-migrated ledger.
- **Tests:** a migration that throws leaves the database byte-identical to the snapshot. The snapshot opens with the same key.
- **Done when:** every later migration in this plan runs through this path.

This is not a backup. It protects against our own bugs on the same machine. Portable backup is 2B.

## Phase 1A · Fix wrong totals (desktop 0.8.0)

### 1. Duplicate matching

- Store Plaid's `institution_id` on `bank_items` and `persistent_account_id` on `accounts` (Plaid sends it for some banks).
- Two rows can be suspected duplicates only if they are on the **same account**. An account is the same if it has the same `account_id`, the same `persistent_account_id`, or the same `institution_id` + account name + mask on two links of that **same institution**. Different institutions are never merged.
- A bank linked twice (the 0.5.0 case) is shown on Banks as "This account is linked twice" with a button to remove one link. The ledger no longer guesses.
- Suspected duplicates **count** in totals but are flagged. Only confirmed duplicates are excluded. Reports and the CSV header show "N unresolved possible duplicates, $X". This reverses the current policy, which excluded suspects until review. The handoff asked for a sign-off on that policy. This plan recommends counting them, because an overstated total that is flagged is safer than an understated one that looks finished.
- **Migration:** fill `institution_id` from Plaid's `/item/get` on the next sync. Until it is known, fall back to same-`account_id` matching only. Re-run duplicate marking. Rows you confirmed or kept stay as decided. A row that was a suspect and no longer matches is simply un-flagged.
- **Tests:** the assessment's two-institution $5 + $5 fixture totals $10. Two identical purchases on one account keep both after Keep both. A confirmed copy is excluded once. Reopen updates the report and the CSV the same way. Totals are checked against the fixture, not against the CSV.

### 2. Manual blank stays blank

- `setCategory(id, null)` from you sets `category_source = 'you'`. Rules and auto sort skip any row whose source is `you`.
- The transaction sheet gets "Let rules and auto sort choose", which sets the source back to null.
- **Migration:** existing blank rows have unknown intent, so they stay automatic (source null). Documented in the release notes.
- **Tests:** the assessment's Cafe scenario: assign, add a rule, clear, sync twice. Stays blank. Pending to posted keeps the manual blank.

### 3. One filter for rule preview and apply

- One SQL condition, `RULE_TARGET`, used by both. It covers suspected duplicates, confirmed duplicates and manual overrides the same way.
- **Tests:** on unchanged data, preview returns the same transaction IDs that apply then changes.

### 4. Per-bank freshness

- Store `last_attempt_at` and `last_success_at` per bank.
- The ledger header says "2 of 3 banks updated · 1 needs attention" with a link to Banks. Same on iPhone.
- A bank not updated in 3 days counts as needing attention.
- **Tests:** partial failure, total failure, never synced, restart, recovery after a failure.

**1A is done when:** all four have permanent tests in `desktop/test/ledger.test.ts`, the assessment's reproduction scenarios pass, and the snapshot path has run on a copy of a real 0.7.1 database.

## Phase 1B · Classification you can trust (desktop 0.9.0)

1. **Account default use.** Each account gets Business, Personal or Ask. Ask puts new rows into Review until you choose. The default for new links is Ask. Existing accounts keep Business, so current reports don't change silently.
2. **Transfer pairing.** Pair an outflow and an inflow of equal amount, within 5 days, between two accounts you own (including card payments). Show them as one transfer, excluded from income and expenses. Unpaired candidates go to Review instead of being guessed.
3. **Refunds.** A money-in row from a merchant you categorized as an expense is suggested into that same expense category, with source `rule`. A refund in an income category gets a Review flag.
4. **Report completeness.** Reports, the Windows header and the CSV header list unresolved items (uncategorized, Ask, unpaired transfers, possible duplicates) and stale banks, with dollar amounts. A period with none of these shows no warning.
5. **Currency.** Store `iso_currency_code`. Foxrain supports USD only for now. Non-USD rows go to Review and are never added into USD totals.

- **Migration:** new columns default to the current behavior. Pairing runs once over history and only proposes, never auto-applies to rows you already categorized.
- **Tests:** card payment between a checking and a card account nets to zero. Refund offsets its expense. Non-USD row is excluded and reported. Ask rows are excluded until chosen.
- **Done when:** a seeded month with a refund, a card payment, a personal purchase on a mixed account and a non-USD row produces the hand-computed P&L.

## Phase 2B · Encrypted backup and verified restore (first in Phase 2)

Done before 2A because 2A changes deletion behavior, and a restorable backup should exist before that.

- **Backup:** a single `.foxrain-backup` file: the ledger exported with SQLite's online backup, then encrypted with a key derived from a backup password you choose (scrypt + AES-256-GCM). The password is never stored. The DPAPI and Keychain keys are never in the file.
- **Restore:** on a clean install, "Restore from backup" asks for the file and password, decrypts into a new database under the new machine's key, checks integrity, and only then replaces the empty ledger.
- **Verification:** after every backup, Foxrain re-opens the file in memory, decrypts it, and compares row counts and a checksum of transactions, categories, rules and decisions. A backup that fails this is deleted and reported.
- **Scope:** Windows first. iPhone backup to Files uses the same format, so a phone backup restores on Windows and back.
- **Failure recovery:** a wrong password changes nothing. An interrupted restore leaves the old ledger in place.
- **Tests:** round trip on a different Windows user profile (a CI runner counts as a different machine). Wrong password. Truncated file. Backup from 0.9.0 restored into a later schema version migrates through Phase 0.
- **Done when:** a backup made on one Windows PC restores on another with identical P&L, rules, notes and review decisions.

## Phase 2A · Disconnect, archive, reconnect

- Banks gets three actions: **Disconnect** (stops syncing, removes the link at Plaid, keeps history, shown as Archived), **Reconnect** (new link, matched to archived accounts by `persistent_account_id` or institution + name + mask, history and decisions kept, no duplicate rows), and **Delete history** (separate, with a typed confirmation, offered only for archived banks).
- If Plaid removal fails, the bank is still archived locally and marked "Not removed at Plaid", with retry.
- **Migration:** none for existing data. Remove is renamed and split.
- **Tests:** reconnect keeps notes and categories and adds no duplicates. Remote removal fails, local archive succeeds. Delete history removes only that bank's rows and re-runs duplicate marking.
- **Done when:** disconnect, reconnect, sync produces the same ledger as never disconnecting.

## Phase 2C · Cross-device sync (design first)

Not built until 2B has been used for real. The first deliverable is a design document that defines identity (transaction ID plus device decision log), conflict rules (your manual decision beats automatic ones, and the latest manual decision wins with the loser kept in history), transport (a file in a folder you choose, such as iCloud Drive or OneDrive, using the 2B format), and what happens offline. Until then both apps keep saying "Books saved on this device".

## Phase 3 · Bookkeeping completeness

Order as reviewed, one release each, with the same template (migration, recovery, tests, done criteria) written before work starts:

1. **Reconciliation.** Enter a statement's ending balance and date per account. Foxrain shows the difference and the unmatched rows. This catches missing and doubled rows independently of duplicate detection.
2. **Splits.** P&L and CSV read splits when present. The editor refuses to save splits that don't sum to the transaction.
3. **Receipts.** Attach, store encrypted, include in backups, export.
4. **Complete exports.** Notes, split lines, account, status, currency. Streamed, with no row limit.
5. **CSV and OFX import.** For banks Plaid can't reach, with duplicate checks against Plaid rows.

## Phase 4 · Branding (started)

The 03E logo replaces the current fox in a separate pull request: Windows app and taskbar icon, installer icon, the menu mark open and folded, iPhone app icon, launch screen, and the About lines. The source file stays at `assets/branding/foxrain-03e.png`. Generated sizes are committed so builds don't depend on an image tool.

## Not in this plan

- Plaid webhooks, budgets and tax filing.
- Multi-currency support beyond excluding non-USD rows.
- Moving the iPhone app to Expo Router. The app has never used it, and this plan doesn't need it.
