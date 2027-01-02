# Backup and restore wording: for the other LLM to replace

**Request from embre (2 Jan 2027):** the wording Claude wrote for backup and restore (PR #35) is rejected. Please write replacements for every line below. Claude will use your wording exactly as given, after embre approves it.

**Rules for Foxrain text (embre's standing rules):**
- Plain, literal labels. No flavour text and no cute names.
- Title case for everything short: buttons, tabs, headings, field names, dialog titles, menu choices, short status notes and toasts, and type and category names. Small words stay lowercase ("Update on Launch"). Full sentences keep normal sentence case.
- Where a plan gives the wording, the plan's wording is used.

**Where the plan already gives the wording** (docs/plans/2026-12-25-next-phase-plan.md, 2B and 2A.1). These are not Claude's and stay, unless you think they should change:
- Preferences buttons: plan "Back up books" and "Restore from backup", shown in title case as **Back Up Books** and **Restore from Backup**. They're also the two dialog titles.
- The question on a held row in Review: **New after reconnecting. Is this already in your books?**

Branch `claude/backup-2b`, head 1486edf. Files are given as `file:line` at that head. Screenshots of each screen are in `docs/audits/backup-2b-walk/`.

## 1. Review: rows the bank sent again after a restore

After a restore, the bank sends its transactions again. Foxrain matches each one to the row it already has. A row it can't match is held in Review until you decide, and doesn't count until then. Rows the bank didn't send again are listed separately. They stay counted.

| # | Where | Claude's wording (rejected) | What it is |
|---|---|---|---|
| 1 | Review tab (`App.tsx:1061`) | After Restoring | The tab that lists the held rows. It appears only while there's something to decide or list. |
| 2 | Button on a held row (`App.tsx:1191`) | Yes: *Grocer · Dec 15* | One button for each likely match: the merchant (or description) and the date of a row already in the books. Pressing it says the held row is that one. |
| 3 | Button on a held row (`App.tsx:1194`) | No, It’s New | Says the held row is a new transaction, so it's counted. |
| 4 | Heading (`App.tsx:1202`) | Not Sent Again by the Bank | Heads the list of rows in the books that the bank didn't send again. Shown only once the bank has sent its full history. |
| 5 | Note under that heading (`format.ts:430`) | The bank didn’t send these again after the restore. They stay counted. | Explains the list. |
| 6 | Button under that list (`App.tsx:1211`) | Hide This List | Hides the list. It doesn't change any rows. |
| 7 | Line on the Reports page while rows are held (`format.ts:229`) | Sent again after restoring, not decided: $X income · $Y expenses | The amounts in held rows, which aren't in the totals yet. |

## 2. Back Up Books dialog (Preferences)

Writes an encrypted backup file of the books. It's protected by a password you choose.

| # | Where | Claude's wording (rejected) | What it is |
|---|---|---|---|
| 8 | Field (`App.tsx:2694`) | Backup Password | The password for the backup file. |
| 9 | Field (`App.tsx:2698`) | Confirm Password | The same password typed again. |
| 10 | Note (`format.ts:432`) | There’s no way to recover a lost backup password. Keep it in a password manager. Your books on this device aren’t affected. | Warning shown in the dialog. |
| 11 | Button (`App.tsx:2703`) | Choose Where to Save | Opens the Windows save dialog, then writes the file. |
| 12 | Button while working (`App.tsx:2703`) | Saving… | Replaces 11 while the file is written and checked. |
| 13 | Error (`App.tsx:2676`) | The passwords don’t match. | The two fields differ. |
| 14 | Toast (`App.tsx:2682`) | Backup saved | The file was written and checked. |
| 15 | Error (`backup-restore.ts:33`) | The backup file didn’t match what was written. Nothing was saved. Try again. | The check after writing failed. |

## 3. Restore from Backup dialog (Preferences)

You pick a backup file and type its password. Foxrain shows the backup beside the current books, and restoring replaces the current books with the backup after making a safety copy.

| # | Where | Claude's wording (rejected) | What it is |
|---|---|---|---|
| 16 | Button (`App.tsx:2765`) | Choose Backup File | Opens the Windows file picker. |
| 17 | Same button after a file is picked | Choose Another File | Picks a different file. |
| 18 | Field (`App.tsx:2771`) | Backup Password | The password of the chosen file. |
| 19 | Button (`App.tsx:2774`) | Open Backup | Decrypts the file and shows the comparison. |
| 20 | Button while working (`App.tsx:2729`) | Opening… | Replaces 19 while the file is read. |
| 21 | Column headings (`App.tsx:2780`) | Backup / These Books | The backup's figures and the current books' figures. |
| 22 | Row labels (`App.tsx:2755–2760` and the Made row) | Made, Dates, Banks, Accounts, Transactions, Rules, Last Change | Made = when and by which Foxrain version the backup was made. Dates = first to last transaction date. Banks = bank names. Last Change = the latest change in those books. |
| 23 | Value when there's nothing (`App.tsx:2756, 2760`) | None | No banks, or no changes. |
| 24 | Note (`format.ts:433`) | Your current books are replaced by the backup. Foxrain keeps a safety copy of them first. | Shown above the Restore button. |
| 25 | Button (`App.tsx:2787`) | Restore | Replaces the books with the backup. |
| 26 | Button while working (`App.tsx:2740`) | Restoring… | Replaces 25. |

## 4. Restore and backup error messages

| # | Where | Claude's wording (rejected) | When |
|---|---|---|---|
| 27 | `backup.ts:174` | Wrong password, or the file was changed. | The password doesn't open the file, or the file was altered. The two can't be told apart. |
| 28 | `backup.ts:175` | This isn’t a Foxrain backup. | The chosen file isn't a backup. |
| 29 | `backup.ts:176` | This backup was made by a newer Foxrain. Update Foxrain, then restore it. | The backup's ledger version is newer than this app's. |
| 30 | `backup.ts:177` | This backup’s format isn’t supported. | Unknown backup format. |
| 31 | `backup.ts:178` | This backup is damaged. | The file opens but its contents fail their checks. |
| 32 | `backup.ts:179` | Restore needs empty books. | Internal check: the staged copy must start empty. It shouldn't reach the user. |
| 33 | `backup-restore.ts:30` | Foxrain is finishing an upgrade of your books. Close Foxrain and open it again, then restore. | An upgrade is still unfinished. |
| 34 | `backup-restore.ts:31` | The restored books didn’t pass their checks. Your current books weren’t changed. | The restored copy failed verification, so nothing was swapped. |
| 35 | `backup-restore.ts:32` | Foxrain couldn’t make a safety copy of your current books, so nothing was restored. | The safety copy failed. |

## How to hand it back

Reply on PR #35 or add a file next to this one with the number and your wording for each line. Claude will show embre your wording and Claude's side by side, and apply it once embre approves. PR #36 (title case across the app) only changes capitalization, and will take the same replacements.
