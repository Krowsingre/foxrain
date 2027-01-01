# Response to the code audit of R1 and Phase 1A

1 January 2027 · answers the independent review "Foxrain code audit | Windows R1 and Phase 1A" (main at `1b5cd4d`).

I reproduced all eight findings against `1b5cd4d` and agree with all of them. Each fix has a regression test in `desktop/test/audit-1a-fixes.test.ts` that replays the reproduction. I ran that file against the unfixed code: 15 of its 17 tests failed there. The two that passed are baselines: the normal-sync order, and a download that fails before writing anything. With the fixes, the full suite passes (110 tests).

Nothing in the plan changes. These are fixes inside steps that were already approved. 0.9.0 is still not released, and releasing it is embre's call.

## Findings

| # | Finding | Checked | Fix |
|---|---|---|---|
| 1 | Auto sort moves the sync position past a removal | **Reproduced.** The auditor's bank asks for `null`, then `new`, and the $50 stays. | Auto sort now uses `refreshBankCategories`, a read-only download. It writes Plaid's codes onto rows already in the books and does nothing else: no inserts, no deletes, no change to the cursor or freshness. The next normal sync asks from `old` and applies the removal. |
| 2 | A changed duplicate disappears from a new month | **Reproduced.** The date and merchant were never compared. | Each decision keeps a fingerprint of both rows: date, amount, merchant, description and pending state. Any change sends it to Review. While it waits there, the copy's amount is at risk, so the period shows Provisional and a non-zero at-risk figure. Confirming again keeps the original counterpart and never moves to a new match. |
| 3 | The first Windows report keeps stale suggestions | **Reproduced.** The report showed $50 plus $50 at risk, and $100 after an empty sync. | Ledger version 3 leaves a `rebuild_suggestions` note in `ledger_meta`. On the first writable open, `rebuildSuggestions` runs the matcher once, before any report, then clears the note. It changes no decision. If it fails, the note stays, the books still open, and it runs again on the next open. It never runs in read-only mode. |
| 4 | A third link overrides Different accounts | **Reproduced.** Same for B and C merged all three. | Suggestions and `decideAccounts` now check every cross-group Different answer inside the write transaction. A conflicting Same is refused with "Change that answer first." A late `persistent_account_id` never joins groups you said are different. Both orderings are tested, as is a repeat sync. |
| 5 | Local sorting waits for the bank | **Reproduced.** With a stalled bank, the rule result was not saved. | The rules and code matching commit first. The download then runs outside the write queue, with a 60-second limit. If it succeeds, matching runs again. |
| 6 | Negative sorted count | **Reproduced.** "-1 transactions sorted". | The count is now the rows that were blank before this run and are filled after it. The download adds no rows, so it can't make the count negative. |
| 7 | Server setup can get stuck | **Reproduced** for the save (a blank token was accepted). The UI effect is **inferred from code**: Preferences hid setup once something was saved. | `checkSetup` trims both values and refuses a blank or invalid address or token. Configured now means the token can be read and isn't blank. Preferences shows **Change server** next to a saved address. The books never needed the token, so an unreadable token still leaves them open. |
| 8 | Inflated account comparison | **Reproduced.** Two rows on each side showed 4 matches. | Matches are now counted one to one per identical group: the smaller side of each group. |

## What I changed beyond the findings, and why

- **Ledger version 3 was edited, not followed by a new version.** 0.9.0 never shipped, so no one has a version 3 ledger. The edit adds `duplicate_decisions.decided_key` and `decided_other_key` (filled from the rows during the upgrade), and `ledger_meta`. The frozen-migration rule still applies from the first release that ships version 3.
- **The iPhone path** gets the same fingerprints through `LEGACY_COLUMNS` and `upgradeToVersion3`. It already rebuilt suggestions on every open.

## Repair note for 0.8.2 users (finding 1)

In 0.8.2, Auto sort's re-download only ran for a bank that had no Plaid category codes at all: a bank synced before 0.4.0. After it ran once, that bank had codes and it never ran again. An affected bank is one that was linked before 0.4.0 and where Auto sort was then used. After that run, a removal Plaid had queued before the re-download would have been skipped. I haven't added an automatic repair, because Foxrain can't tell a skipped removal from a real row. The fix stops it happening again. A row affected this way can be compared with the bank's own statement, for example when reconciling in Phase 3.1.

## Gaps

- Tested on the real encrypted driver on Linux. The Windows CI job runs the same suite.
- Not tested on the installed Windows app, on a real 0.7.x or 0.8.x ledger, or against Plaid's live `/transactions/sync` with a null cursor. The sandbox behaviour is inferred from Plaid's documentation, where each cursor is independent.
- The iPhone screens were not run.
