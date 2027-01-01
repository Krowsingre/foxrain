# Foxrain 0.10.0 | Independent code audit

1 January 2027 · [Main at db15db8](https://github.com/Krowsingre/foxrain/commit/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b) · Compared with [1b5cd4d](https://github.com/Krowsingre/foxrain/commit/1b5cd4d30937d3ad2ba56ec47d18ee2e69622703)

**Hold desktop 0.10.0.** The fixes for the eight earlier reproductions are present. Phase 1B introduced combinations of changes that can produce a clean-looking report with incorrect amounts. Fix the six issues below before distributing this build. The tests used fictional data. There is no evidence here that anyone's actual books have been changed.

## Included changes and verification

| Pull request | GitHub status | Result |
| --- | --- | --- |
| [#21, R1 and 1A fixes](https://github.com/Krowsingre/foxrain/pull/21) | Merged Jan 1 at 3:55 p.m. Eastern | All 17 regression cases passed on the latest main branch. |
| [#22, Phase 1B](https://github.com/Krowsingre/foxrain/pull/22) | Merged Jan 1 at 4:32 p.m. Eastern | Adds account defaults, historical review, transfers, refunds, currency verification and ledger version 4. The [plan](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/docs/plans/2026-12-25-next-phase-plan.md#L36-L40) lists it as unreleased. |

I ran the repository’s ledger, start-without-server, phase-1a, audit-1a-fixes and phase-1b tests. **81 passed**. In the accompanying independent suite **one control passed and ten safeguards failed**. Each failure below is an assertion about behavior. The two additional observations have separate manual reproduction steps.

**Method.** Node 24.24.0 with the merged TypeScript ledger, synthetic bank responses and a temporary SQLite compatibility adapter. For local execution I redirected database and module imports, using Node SQLite instead of the native encrypted driver. The attached test file uses the repository’s normal imports. I inspected both clients and the migration code. I did not run the installed Electron client, iPhone, real bank sync, the full native safe-upgrade suite, or a real user ledger. This run does not verify the original developer's full test count.

## Six release-blocking findings

### A1. A late Auto sort download overwrites newer currency evidence

**One failing test.** Begin with a $95 Supplies expense. Pause the history request from Auto sort. Complete a newer incremental sync that corrects the same transaction to EUR 100. Expenses correctly fall to $0. Allow the older response to finish. Foxrain keeps the newer amount of 100 and restores the older USD code. Expenses become **$100 with no provisional warning**.

[applyHistory](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L1487-L1524) updates the currency of known rows by ID. The newer [incremental sync](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L724-L744) does not protect those rows from an older response. The earlier fix for the bank sync position still works. This is a separate ordering defect.

**Required change.** Keep category refresh limited to category evidence. Give currency backfill its own eligibility and change checks. A response may fill still-unverified rows only if their relevant data has not changed since the request started. Preserve user decisions. Test slow downloads in both completion orders, including later amount and currency changes, and verify the report, CSV and next sync position.

### A2. Transfer confirmation can hide a difference or leave one side counted

**Two failing tests.** Confirm a $75 transfer. The bank changes the deposit to $70. Review correctly reopens the pair, but pressing Transfer again accepts $75 against $70. The report now shows $0 income, $0 expenses, no open items and no provisional warning. The **$5 discrepancy disappears**. In a separate run, recategorizing one side of a confirmed $75 transfer as Supplies left the pair confirmed while the report counted $75 of expenses.

[decideTransfer](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L2204-L2241) rechecks that both rows exist. It does not reapply the pairing conditions. [Category edits](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L1089-L1108) remove open suggestions while leaving confirmed pairs intact. The confirmation action remains available on [Windows](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/desktop/src/renderer/src/App.tsx#L968-L981) and [iPhone](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/app/src/screens.tsx#L408-L417).

**Required change.** At commit, check both current rows for opposite amounts, compatible verified currency, permanent account identities, posting status, duplicate status, evidence and date window. Keep invalid pairs in Review. Handle a difference explicitly, including any fee. Category edits must either require unpairing first or atomically reopen the pair and restore the unaffected side. Preserve subsequent manual choices.

### A3. A refund can be confirmed after becoming a charge or while already in a transfer

**Two failing tests.** Create a $20 purchase and a matching $20 refund suggestion. Change the credit into a new $20 debit before confirming. Foxrain accepts a **negative $20 refund link**. In a second fixture the same credit qualified as a possible refund and a possible transfer. Confirming the transfer left the refund action available. I confirmed both links on the same credit.

[Link rechecks](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L2255-L2275) cover some changes to confirmed links. [Suggestion creation](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L2294-L2329) skips refunds that already have links. [Refund confirmation](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L2362-L2384) enforces an upper bound without requiring a positive refund amount or checking competing transfers.

**Required change.** Revalidate direction, currency, merchant, date, purchase eligibility, remaining amount and current classifications before saving. An already paired transfer must not be reclassified through a stale refund action. Invalidate conflicting suggestions across both link types and guard both confirmation orders. Keep several legitimate partial refunds possible. Also test a merchant correction with the original amount unchanged.

### A4. Different currencies are combined in matching and report warnings

**Two failing tests.** With the same account, date, description and quantity, enter EUR 200 first and USD 200 second. The dollar transaction becomes a suspected duplicate of the euro transaction. The foreign transaction is excluded, so the headline shows **$0 instead of $200**. In a second fixture, EUR 200 and USD 20 appeared as **$220 of open uncategorized expenses** in both the report and CSV.

Other probes confirmed that USD 75 could be paired as a transfer with EUR 75 and a USD 20 refund could be linked against a EUR 20 purchase. Neither example involved an exchange rate.

**Required change.** Use compatible currency evidence in [duplicate matching](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L1253-L1285), [transfer selection](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L2139-L2157) and [refund matching](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L2312-L2321), including rechecks after currency confirmation. Split verified foreign and unknown amounts from USD before aggregating [open items](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L432-L442) or [uncategorized amounts](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L1639-L1649). Show counts or separately labelled totals by currency. Test reversed input order, subsequent currency verification and disagreement between manual and later provider evidence.

### A5. Confirmation can change transactions that were absent from the preview

**Two failing tests.** Preview one $35 transaction. Before confirmation, sync a second $2,000 transaction in the same range. In one run the historical review marked both Personal. In another, Confirm currency marked both USD. Each preview showed **one** change, each write applied **two**.

[Historical review](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L2035-L2073) and [currency confirmation](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L2403-L2429) repeat a date-range query on save. The clients pass the range without an immutable list or preview version. See the [Windows currency dialog](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/desktop/src/renderer/src/App.tsx#L1043-L1059) and [iPhone currency dialog](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/app/src/screens.tsx#L471-L485).

**Required change.** Bind the preview to account, range, choices, exact transaction IDs and versions of the relevant values. Compare inside the write transaction and require a fresh preview on drift. Discard late preview responses in both clients. Test a row replacement with the same count and amount, a subsequent manual decision and a range change while a response is pending.

### A6. Undo loses the transaction when it posts under a new bank ID

**One failing test.** Bulk-change a pending Business transaction to Personal. Post it under a new ID and remove the pending ID. The Personal choice follows the transaction. Undo reports zero restored and one kept, even though the user made no later edit. The posted transaction stays Personal. In an additional probe a manual USD confirmation also vanished when the posting supplied no currency.

[carryOver](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L780-L814) moves several relationships but leaves the historical review keyed to the old ID. [Undo](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L2088-L2108) interprets the missing row as a later change.

**Required change.** Preserve stable transaction identity or migrate review references during replacement. Carry forward explicit currency decisions or surface conflicts for review. Guard Undo with a durable edit version. Verify unchanged replacements restore once and genuine subsequent edits remain intact.

## Additional checks

- **Review period mismatch.** With a November transfer pair and no December activity, December’s transfer count was zero while the transfer list returned November’s pair. [Counts](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L570-L586) use a date range. [Windows](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/desktop/src/renderer/src/App.tsx#L949-L956) and [iPhone](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/app/src/screens.tsx#L395-L401) request global lists. Refund lists follow the same pattern. Use one period definition, show the other side as context when it falls outside the period, and distinguish transactions from pairs in counts.
- **Partial-period history.** After a synthetic upgrade, December 1–5 included $1,000 income and $25 expenses awaiting currency verification. The headline was $0, open amounts were visible, and the prior reference was missing. [referenceFigures](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/ledger.ts#L2439-L2451) includes only whole months. A longer custom range can receive just the included months without the [shared label](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/shared/format.ts#L219-L224) naming them. Show exact period coverage or explain the limitation. Keep full-month reference tests.

## Earlier audit and release criteria

The previous cases now pass for bank removals after Auto sort, changed duplicates, first writable report, conflicting account merges, local sorting during a stalled download, negative sort counts, setup validation and account match counts. I also checked the readable-token guard and Change server path in source. Existing skipped removals in older books are not automatically repaired, as the [repository response](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/docs/audits/2027-01-01-r1-1a-code-audit-response.md#L27-L35) acknowledges. A new sync should not be treated as proof that earlier gaps were repaired.

The repository also records two [product decisions](https://github.com/Krowsingre/foxrain/blob/db15db8edd22f5fabe8de26a896f9a40ffeb6d8b/docs/audits/2027-01-01-phase-1b-audit.md#L43-L49). I support skipping Business or Personal for a valid confirmed transfer once A2 and A3 are enforced. I support “Before the currency check” with explicit dates for any partial reference. Neither recommendation grants release approval.

**Retest.** Place `foxrain-1b-audit.test.ts` in `desktop/test/`. From `desktop/` run `npx --no-install tsx --test test/foxrain-1b-audit.test.ts` with the project dependencies installed. The package lists tests explicitly, so add this file to the test command for ongoing coverage. Update the A5 calls to pass the original preview identifier once that contract exists. Run the full native suite, the existing real-ledger upgrade check on a protected copy, and the installed-client flows before release. Keep application code and real books unchanged during verification of the baseline.
