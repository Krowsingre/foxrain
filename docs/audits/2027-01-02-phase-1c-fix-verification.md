# Foxrain 0.12.1 | Independent verification of PR #28

2 January 2027 UTC · Ledger v6 · [Merged code fd53ee0](https://github.com/Krowsingre/foxrain/commit/fd53ee0c7c325b02f79b62ea3d8870eb64114377)

**Keep the fixes. Leave B1, C2 and C7 open for targeted follow-up.** The original money and deletion failures no longer reproduce under their original conditions. The remaining issues concern reconfirmation, what Review shows, and what the user actually authorizes in the preview. The first priority is the currency preview problem below. I would resolve it before relying on the bulk review for mixed-currency accounts.

Scope is the nine findings in [#26](2027-01-01-phase-1c-independent-review.md) and the [written response](2027-01-01-phase-1c-independent-review-response.md) in [#28](https://github.com/Krowsingre/foxrain/pull/28). The comparison starts at #27 (`5eab194`) to isolate #28. This is not a review of the entire profile implementation.

## What passed and what remains

| ID | Result | Evidence |
| --- | --- | --- |
| B1 | Reopening works. Duplicate reconfirmation still needs attention. | Changed either side of a duplicate, transfer or refund from USD to EUR through bank sync. All six cases became provisional and reviewable. Restoring USD and reconfirming worked. With the currencies still different, duplicate confirmation reported success and left the question open. |
| B2 | Pass | The legacy picker and write both reject different currencies. A change between preview and save preserved the prior decision. The explicit no-counterpart option still worked. |
| C1 | Pass | Decimal commas that could multiply an amount, bad grouping, misplaced signs and unsafe cents were rejected. Valid negative and grouped amounts retained their cents. |
| C2 | Ledger passes. Client wording and action remain wrong. | Deleting either side kept one reviewable survivor after preparation. Confirmation was refused and rejection resolved the question. Both screens attribute manual deletion to the bank. |
| C3 | Pass | Original interruption and edit checks passed. A database trigger forced an error during confirmation. Both rows and the link rolled back, then a clean retry created one pair. The existing test for an older interrupted save passed. |
| C4 | Pass | Queued concurrent save and remove in each order. Only the first operation succeeded. A successful save retained both sides. A successful removal left no transfer. |
| C5 | Pass | Both argument orders rejected a manual-to-bank join without writing a decision. |
| C6 | Pass in source and helper tests | Both iPhone defaults now call the local date helper. Date checks passed in New York and Auckland near both ends of the day. No device run. |
| C7 | Partial | A manual EUR account showed 495.00 EUR after spending EUR 5 from EUR 500. Manual opening balances, ledger rows and primary detail amounts pass the code through. Both review previews, linked balances and one iPhone comparison still need attention. |

## Follow-up in priority order

### 1. C7 | Review past transactions adds unlike currencies and accepts stale previews

**Reproduced in the ledger.** Both clients offer this workflow for manual and linked accounts. The selection is one account and period.

- A manual EUR 5 expense returned a group with 500 cents and no currency information. Both clients call `money` without a currency, yielding $5.00.
- One linked account with USD 10 and EUR 20 out, both Business and assigned by the account, returned a single group with 3,000 cents. The client expression yields **$30.00**. No conversion occurred.
- In a separate case I previewed a change from Business to Personal for a $10 entry, synced a correction to EUR 10, then applied the old token. The operation returned one changed row. Its use changed from Business to Personal. It should have required a fresh preview.

The bug affects the figures a person sees while confirming and the validity of that confirmation. I did not observe a mixed-currency profit-and-loss headline or a change to the stored transaction amount.

**Code.** In `shared/ledger.ts`, `useReviewRows` omits currency code and state. `useReviewPreview` groups only by use and source. `useToken` cannot detect a currency-only change. See the review rendering in `desktop/src/renderer/src/App.tsx` around line 1972 and `app/src/screens.tsx` around line 1174.

**Retest.** Keep currencies separate, show the unit for each amount, and keep unverified figures out of dollar totals. Include code and state in the same snapshot used for the displayed groups and the token. A currency correction while the sheet is open must leave use and history untouched until the refreshed preview is accepted. Preserve the existing preview, confirm and undo workflow.

### 2. B1 | Confirm duplicate reports success and creates a second decision while the question stays open

**Reproduced.** Confirm two identical $10 expenses as duplicates. Correct only the keeper to EUR through sync. The USD copy correctly returns to Review and its amount is at risk. The first action offered by `duplicateView` is still **Confirm duplicate**. Choosing it succeeds, adds a second decision record and immediately leaves the decision in `needs_review` again. The success text is “Duplicate excluded” and the count stays at one. The report remains provisional. This is a misleading success and a repeated decision, not a silent removal of the warning.

**Code.** `shared/format.ts` around line 162, `shared/ledger.ts` around line 2063. `decideDuplicate` reuses the old counterpart and supersedes the old decision before `markDuplicates` notices the currency mismatch again. The separate legacy guard from B2 does work.

**Retest.** Validate currency code and state before replacing history. Explain the mismatch instead of showing a success message. Keep the existing ways to resolve the question, including Keep both charges. Confirming a valid pair after the currency is restored must continue to work.

### 3. C7 | Other places still label known foreign amounts as dollars

**Reproduced in the shared formatter.** After a bank fixture supplied current EUR 500 and available EUR 450, `balanceLine` returned “Balance $500.00 · Available $450.00 · EUR” followed by the freshness message. It appends the currency after formatting both figures as dollars. Both clients use this helper.

**Source inspection.** Confirm currency already has `g.code` but formats both amounts without it on desktop and iPhone. The iPhone “Other charge” comparison likewise omits `kept.currency_code`. See `shared/format.ts` around line 274, desktop `App.tsx` around line 1222 and iPhone `screens.tsx` around lines 593 and 1275.

**Retest.** Pass the existing currency through to the formatter. Check both sides of a foreign duplicate, known foreign groups in Confirm currency, and linked current and available balances. USD formatting should remain unchanged.

### 4. C2 | Review blames the bank for a manual deletion

**Ledger reproduced, screens inspected.** Delete either side of a transfer entered between two manual cash accounts. `transferLinks` returns one remaining row, `evidence = entered`, `in = null` and `status = needs_review`. Both clients print “Changed by the bank” and offer **Transfer**, even though the ledger always rejects confirmation when one side is missing. The missing side is omitted rather than explained. Desktop also appends an arrow with no destination.

**Retest.** State that one side is missing, keep the existing **Not a transfer** resolution available, and hide or disable confirmation while a side is missing. For a manual edit with two surviving rows, avoid attributing the change to the bank. See desktop `App.tsx` around line 1058 and iPhone `screens.tsx` around line 450.

## Reproduction and limits

| Run | Result |
| --- | --- |
| #27 with the exact #26 file | 13 original failures plus one obsolete version assertion. The fixture reached ledger v6 and the old control expected v5. |
| #27 with only the version assertion updated | 2 controls passed and 13 failures reproduced. The version expectation is the only difference between the original and adopted files. |
| #28 with the existing local suites except the dedicated safe-upgrade suite | **176/176 passed**. Includes all 15 adopted tests, all seven additional #28 tests and 15 Phase 1C tests. |
| [GitHub Actions for the merge](https://github.com/Krowsingre/foxrain/actions/runs/53222441240) | Both ledger jobs passed, including Windows with the native driver rebuilt. All three typechecks and the Windows installer build passed. The author reports 230/230. I verified the job outcomes, not that count from raw logs. |
| [18 independent additional checks](../../desktop/test/foxrain-0121-recheck.test.ts) | **13 passed, 5 failed**. One failure covers B1 and four cover C7. The C2 screen finding is separate. |

From `desktop/` on the audit branch, with the project dependencies installed, run

```sh
npx --no-install tsx --test test/foxrain-0121-recheck.test.ts
```

The additional tests are opt-in. My local runs used Node 24 with an SQLite compatibility adapter, local import paths, synthetic bank responses and temporary databases. GitHub's successful jobs ran the existing suite, not these additional cases. I did not run installed clients, the iPhone SQLCipher driver, a real bank, or private books. Please reproduce the five assertions on the project driver and check the client wording and currency labels on screen. No application code, migration, default test command or release settings were changed.
