# Audit of 2B.0/2B.1 backup and restore, with 2A.1 matching (desktop 0.14.0, ledger version 8)

2 January 2027 · Claude, for embre and the independent reviewer. Branch `claude/backup-2b`.

Scope, as embre decided on 2 January 2027 ("iPhone with safe upgrades"): **Back Up Books** and **Restore from Backup** on Windows now. The iPhone gets both later, with its Phase 0 safety copies. The 2A.1 matching is shared ledger code, so the iPhone runs ledger version 8 too.

Labels: **Reproduced** means seen in the running app (the built Windows renderer, served with the real shared ledger on encrypted books on disk, and the real Windows restore code). **Measured** means a test or count. **Inferred** means read from the code or the plan, not seen.

## 1. Workflows checked

1. **Back Up Books:** Preferences › Backup › Back Up Books › password twice › Choose Where to Save › checked, then named.
2. **Restore from Backup:** Preferences › Restore from Backup › Choose Backup File › password › Open Backup › comparison › Restore › safety copy › staged books › swap › app reloads on the restored books.
3. **Foxrain stops during a restore:** the next launch finishes the swap or leaves the current books.
4. **First sync after a restore:** rows come back with new ids; matching ones attach to the rows already in the books, and the rest wait in Review › After Restoring.
5. **Deciding a held row:** Yes (one of the nearest rows) or No, It’s New.
6. **Rows the bank doesn't send again:** listed once its history is complete, with Hide This List.
7. **Reports while rows are held:** Provisional, at-risk amounts, Report CSV lines.
8. **Profiles:** held rows appear in the profiles that hold their account.

## 2. Findings

| # | Finding | Label | Evidence |
| --- | --- | --- | --- |
| 1 | Back Up Books with two different passwords says "The passwords don’t match." and saves nothing; with matching passwords it saves and closes. | Reproduced | `backup-2b-walk/bk-2`, `bk-3` |
| 2 | A wrong password says "Wrong password, or the file was changed." and opens nothing. | Reproduced | `bk-4` |
| 3 | The comparison shows Made, Dates, Banks, Accounts, Transactions, Rules and Last change for the backup and these books, then "Your current books are replaced by the backup. Foxrain keeps a safety copy of them first." | Reproduced | `bk-5` |
| 4 | Restore replaced the books: a note added after the backup was gone after the restore, and the app reloaded on the restored books. | Reproduced | walk step 6 |
| 5 | The first sync after the restore sent all 12 rows again with new ids plus one new row: the 12 matched exactly (nothing added twice), the new one waited in After Restoring with the question and No, It’s New. | Reproduced | walk steps 7 to 9, `bk-8` |
| 6 | No, It’s New put the row in the books (in Uncategorized) and emptied the tab. | Reproduced | `bk-9` |
| 7 | **Fixed during the walk:** with the After Restoring tab the Review tab row was wider than the window and pushed the page sideways. The tab row now wraps. | Reproduced, fixed | `bk-8` (after the fix) |
| 8 | Likely matches (changed descriptions, dates moved by 2 days), the Yes buttons, equal-amount groups, a removal reaching the matched row, partial overlap, the not-sent-again list and Hide This List. | Measured; Yes walked | `test/continuity.test.ts`, 10 tests; `bk-8b` |
| 9 | Crashes at 7 points of a restore leave whole books: the current ones before the marker, the restored ones after. A staged file changed after its check is never swapped in. No restore while an upgrade is unfinished. A v7 backup restores and is upgraded. | Measured | `test/restore.test.ts`, 12 tests, real encrypted driver |
| 10 | The allowlist covers every table and column on both schema paths; wrong password, altered or cut files and newer backups are refused; no unencrypted copy is written; a different device key opens the file with only the password; Windows and iPhone crypto open each other's files. | Measured | `test/backup.test.ts` |
| 11 | Provisional line and at-risk amounts while rows are held; Report CSV lines; held rows scoped by profile. | Measured | continuity and profile tests |
| 12 | All tests: 343 pass, 0 fail. Desktop and iPhone typechecks pass. | Measured | `npm test`, `tsc` |

## 3. Differences from the plan (embre chose "Keep all four", 2 January 2027)

1. **Wording.** The plan's question is "New after reconnecting. Is this already in your books?", written for 2A reconnect. After a restore it reads **"New after restoring. Is this already in your books?"**, and the tab is **After Restoring**.
2. **Hide This List.** The plan says rows the bank doesn't send again are "listed for information". The list has a **Hide This List** button so it doesn't stay in Review for good. Hiding changes no figures.
3. **The likely-match threshold.** The plan says "description similarity above a fixed threshold" without a number. Foxrain uses: same normalized merchant, or descriptions at least **0.6** alike (a letter-pair score from 0 to 1).
4. **When the not-sent-again list appears.** The plan doesn't say. Foxrain lists those rows only once the bank reports its history download complete, so a bank still sending history doesn't fill the list with rows that are still coming.

## 4. Checked against earlier decisions

- iPhone later: embre's 2 January decision. Not a conflict.
- Duplicate policy A: held rows are at risk and the report is Provisional, the same way as possible duplicates.
- Plain labels: Back Up Books, Restore from Backup, Choose Where to Save, Open Backup, Restore, No, It’s New, Hide This List.
- No release: 0.14.0 is merged with embre's OK on the differences above, and not released until embre asks.

## 5. Gaps

- **Not run as an installed Windows app,** and not restored under a second Windows user. A different device key stands in for the other user's DPAPI key.
- **No iPhone backup or restore yet** (embre's decision). The plan's Windows-to-iPhone and iPhone-to-Windows proof is covered only at the file level: both apps' crypto code opens the other's files in a Node test. It hasn't been run on a phone.
- **No live bank.** The first sync after a restore was walked with a test bank, not Plaid sandbox. How much a real bank changes descriptions and dates when it sends history again is unknown.
- Backup and restore weren't timed on books the size of embre's real ones.

## 6. Codex review on PR 35

- **Finding (P1):** matching ran on every download after a restore, even before the bank's history was complete. A genuinely new purchase could be matched to a row that was still on its way under its own id, and then that row arriving overwrote the same record: one purchase lost, expenses understated. **Reproduced** with a new test (it fails before the fix).
- **Fix:** held rows are matched only in the download where the bank reports its history complete; until then they wait, uncounted, and can be answered in Review. The test passes after the fix; 344 tests pass.
- **CI:** the ledger test jobs didn't install the iPhone app's packages, which the backup test needs for the iPhone crypto code. The workflow now installs them.
- **Wording (embre, 06:41):** "New after restoring" doesn't stay. The question now uses the plan's exact text: "New after reconnecting. Is this already in your books?". The other three differences stay as embre chose.
- **Capitalization (embre, 06:42):** labels use title case ("Update on Launch"): Back Up Books, Restore from Backup, Choose Where to Save, Backup Password, Confirm Password, Choose Backup File, Open Backup, These Books, Last Change, After Restoring, No, It’s New, Not Sent Again by the Bank, Hide This List. Sentences keep normal capitalization.
- **Walk again after these changes (Reproduced):** one test bank reports its history complete and the other doesn't. The first one's rows matched on their own; the other's 5 rows waited in After Restoring with a Yes button for the matching row, and Yes attached one to the row already in the books (5 became 4, nothing added). Screenshots `bk-8`, `bk-8b`, `bk-9`.
