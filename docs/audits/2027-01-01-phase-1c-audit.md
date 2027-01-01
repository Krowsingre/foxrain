# Phase 1C audit: manual accounts and entries

1 January 2027 · desktop 0.11.0, ledger version 5 · Branch `claude/phase-1c` · Not released.

Spec: MERGER §4 row 1C, §2 items 2 and 3, FIN-09 (`docs/plans/2027-01-01-payday/MERGER.md`), and the 1C line in `docs/plans/2026-12-25-next-phase-plan.md`.

Labels: **Reproduced** = run against the real encrypted driver or in the built Windows screens; **Inferred** = from reading code only.

## 1. Workflows

1. Add a manual account: Banks › Add manual account (name, type, currency, optional opening balance and date, New transactions default), then Add account. The account shows on Banks under Manual accounts, with its balance.
2. Add an entry: Ledger › Add entry (account, Money out or Money in, date, amount, description, category, Use, note), then Add entry. It appears in the ledger, Reports, the chart and the CSVs. With no manual account the dialog offers Add manual account.
3. Transfer between manual accounts: Add entry with Transfer to. Both rows are created and filed as a confirmed transfer.
4. Open an entry: the transaction dialog adds Edit date, amount or description, and Delete entry, for entries you added.
5. Filter: Filters › Account has a Manual accounts group; a bank filter leaves manual rows out.
6. Edit or remove a manual account: Edit, View ledger, and Remove (only with no entries).
7. Bank actions alongside: Sync, Auto sort and the currency download never touch manual accounts.
8. Upgrade: version 4 books gain the new columns through the safe-upgrade runner (Windows); the iPhone runs `upgradeToVersion5` in `prepareLedger`.

## 2. Evidence

**Windows screens, walked.** This was a browser build of the renderer over the real ledger code, seeded with the 1B fixture, with screenshots 1 to 8. No page errors.

| Step | Result |
| --- | --- |
| Add entry with no manual account | "No manual accounts yet." with Add manual account |
| Add Cash, opening $100.00 on 1 Dec 2026, Business | Banks: "Cash · 0 transactions · Balance $100.00 · Opening balance $100.00 on December 1, 2026" |
| Add $5 Taxi, Travel, Business | 1 row in the ledger; expenses went from $700.00 to $705.00 and income didn't change; Reports "Travel 1 transaction $5.00" |
| Open Taxi | "December 12, 2026 · Cash · Added by you", with edit and delete |
| $20 transfer Cash → Savings jar | 2 rows, no category field; income and expenses unchanged |
| Filters | Manual accounts listed after the banks; "All Blue Bank accounts" shows 0 Taxi rows; Cash shows Taxi and the transfer |
| Banks after | Cash balance $75.00 (100 − 5 − 20); Savings jar shows no balance (no opening balance given) |

**Tests, reproduced** on better-sqlite3-multiple-ciphers, `desktop/test/phase-1c.test.ts`, 12 tests:

- FIN-09: a $5 entry appears exactly once in the list, its count, the P&L line, daily totals, detail, the report CSV, the all-transactions CSV and the filtered CSV.
- The bank filter excludes it, and the account filter finds it.
- Sync and Auto sort never pass the manual item to the bank. A bank refresh never changes a manual account.
- Identical entries are never duplicates, and saving the same entry twice adds it once.
- An opening balance is never income.
- The account default applies, and Ask puts the entry in Review.
- A transfer is one confirmed pair.
- Only your entries can be edited or deleted, and a changed transfer side asks again.
- A manual account is never suggested as the same account as a bank one.
- Upgrading from version 4 keeps every row a bank row.
- New for this audit: Review, the months list and the duplicate count each count a manual entry once.

Full suite: 175 of 175. Both typechecks pass.

## 3. Read-path parity (MERGER row 1C, checked one by one)

| Path | Result | Label |
| --- | --- | --- |
| List, count, detail | once | Reproduced |
| Account and bank filters | account finds it, bank excludes it | Reproduced |
| Review (`reviewCounts`) | counted once, in its month | Reproduced |
| Charts (`dailyTotals`), P&L, `ledgerMonths` | once | Reproduced |
| Both exports | one row each | Reproduced |
| Pending replacement | entries are never pending, so `carryOver` never sees one | Inferred |
| Duplicate logic (`markDuplicates`, `duplicateCount`) | ranks bank rows only; count 0 | Reproduced |
| Restore (Confirmed duplicates) | a manual row can't become a confirmed duplicate, so there's nothing to restore | Inferred |
| Re-download with a missing provider ID | the manual item is skipped by `syncAll`, Auto sort and the stale query | Reproduced |

## 4. Checked against earlier decisions

- The 0.10.0 audit fixes (PR 24) apply to manual entries too. A manual transfer is confirmed through the same recheck (same currency, different accounts, both posted). Recategorizing one side reopens it, like a bank pair.
- The duplicate policy (option A) and the 1B currency rules hold: an entry in a non-USD manual account is confirmed foreign and stays out of the dollar totals.
- No new steps were added. Linking a manual account to a bank (MERGER §2.4) and overlapping manual and imported money are later rows, and stay off.

## 4a. Review findings (Codex on PR 25)

Both were reproduced. Three tests fail before the fix and pass after it.

- **A transfer between accounts with different currencies** used to save both rows before the recheck refused it. Both balances changed, and a retry reported success. Now the save is refused before anything is written ("A transfer needs both accounts in the same currency."). If the confirmation fails for any other reason, both sides and their link are removed.
- **Impossible dates** such as 2027-13-01 were accepted. This could crash the date display on iPhone, where dates are typed. Entry dates, edits and opening balance dates must now be real calendar dates.

## 5. Differences from the plan

None found.

## 6. Gaps

- Not run as an installed Windows app or on an iPhone. The iPhone screens typecheck only.
- Not tested with a real bank or the Plaid sandbox.
- Not tested on a copy of embre's real books.
- The browser walk didn't click Delete entry or Remove. The ledger tests cover both.
