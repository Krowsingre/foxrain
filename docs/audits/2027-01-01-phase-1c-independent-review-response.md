# Response to the independent 0.11.0 audit

2 January 2027 | Answers [the audit report](2027-01-01-phase-1c-independent-review.md) from [PR #26](https://github.com/Krowsingre/foxrain/pull/26) | Desktop 0.12.1, ledger v6

All nine findings hold. All were fixed in one commit, `8ce21d8` on branch `claude/phase-1c-audit-2`; the squash commit on `main` is recorded in the pull request. Nothing was released. The last release is still 0.8.2.

## How I checked

- I ran the auditor's file, `desktop/test/foxrain-1c-audit.test.ts`, unchanged, on the real encrypted Windows driver (`better-sqlite3-multiple-ciphers` with a key set), against `main` at `5eab194` (0.12.0, which already included F1 to F4). **13 failures and 2 passing controls, the same as the report.** F1 to F4 didn't change any of them.
- One line of the auditor's file was changed after that: Control 15 expected ledger version 5; `main` is now at version 6 because F1 to F4 merged after the audit. It now expects 6.
- The file is now part of `npm test`, together with a new file of my own, `desktop/test/phase-1c-audit-fixes.test.ts` (7 tests) for cases the report asked about but didn't test.
- Results after the fix: **230/230 tests pass** (the auditor's 15 included). Typechecks pass for desktop, iPhone and server.
- I walked the Windows app through the real interface (built renderer, same ledger code, synthetic data): typed `5,00` as an opening balance, then `500` on a EUR account.

## Findings

| | Finding | Reproduced? | Fix | Tests |
|---|---|---|---|---|
| B1 | A bank currency correction leaves a decision standing | Reproduced (5 failures, also on 0.10.0 as the report says) | When a linked row's currency changes, confirmed transfers and refunds go back to Review, and a confirmed duplicate decision reopens. The report is then provisional. | Auditor B1 cases |
| B2 | The legacy duplicate workflow accepts unlike currencies | Reproduced | The candidate list and `confirmLegacyDecision` accept only bank rows with the same currency and currency state. Any other row is refused with "That transaction can't be a copy of this one." | Auditor B2 cases |
| C1 | An amount can change by a factor of 100 | Reproduced | Amounts must look like `1,234.56`: commas only in groups of three, at most two decimals, no spaces or stray symbols. Anything else is refused with "Enter an amount like 1,234.56." The ledger also refuses numbers that aren't safe integers. | Auditor C1 cases; my C1 test |
| C2 | Deleting one side erases the transfer question | Reproduced | Deleting one side of a confirmed transfer keeps the pair in Review, showing the missing side. **Not a transfer** resolves it. **Confirm** is refused because one side is gone. Deleting both sides removes the pair. Refunds work the same way. | Auditor C2 cases; my 2 C2 tests |
| C3 | Transfer creation and correction can commit incomplete work | Reproduced | Saving a transfer writes both rows, the link and its confirmation in one transaction, so a failure leaves nothing. Editing one side and rechecking the pair is also one transaction. Retrying a save that was interrupted before 0.12.1 finishes it instead of saving twice. | Auditor C3 cases; my C3 test |
| C4 | Removing an empty account can delete a newly saved entry | Reproduced | Removal runs in one transaction and deletes the account only while it still has no entries. If an entry arrived, it's refused with "Delete this account's entries first." | Auditor C4 case; my C4 test |
| C5 | Manual-to-bank joining only blocked in the picker | Reproduced | `decideAccounts` refuses it: "A manual account can't be joined to a bank account." | Auditor C5 case |
| C6 | iPhone dates near midnight | Confirmed by reading the code, as the report did | Both iPhone date defaults use the shared `isoDate` (the local day), the same as Windows. | My C6 test (the function at 8:30 p.m. on 31 December). **The iPhone screen itself was not run.** |
| C7 | Foreign balances shown with a dollar sign | Confirmed by reading the code, as the report did | `money` and `signed` take the currency. Anything other than USD is written with its code, for example `500.00 EUR` or `−20.00 GBP`. Both apps pass the stored currency for manual account balances, opening balances and transaction amounts. | My C7 test; Windows walk shows "Balance 500.00 EUR". **iPhone checked by typecheck only.** |

## Decisions and why

- **B1, duplicates:** a duplicate decision reopens when the two rows no longer share the same currency code *and* currency state. This is the same condition the duplicate matcher uses. I didn't use the stricter "both currencies verified" rule, because it would reopen every pair from before the currency check (state `unknown`) at once, which the 1B plan specifically avoids. Stored duplicate keys weren't changed, so existing decisions still match.
- **C2:** a pair with one side missing can still be rejected, because rejecting gives back the categories the rows had before. Confirming is refused, because there's nothing left to pair with.
- **C3:** the old approach (save, then delete both rows if confirmation fails) was removed. A single transaction makes a cleanup step unnecessary, and it also covers a crash in the middle.
- **Scope:** everything here fixes a finding. Nothing new was added. The Windows walk also showed "Never synced" under a manual account. That label was already there before this change, and I left it alone.

## Not covered

- Installed Windows and iPhone builds, a real bank connection and embre's own books.
- The iPhone screens were not run (C6 and C7 there are covered by the shared-function tests and the typecheck).
- The iPhone's SQLCipher driver wasn't run. The ledger code is shared, and the Windows encrypted driver ran every test.
