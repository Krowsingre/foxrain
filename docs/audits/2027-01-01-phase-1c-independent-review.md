# Foxrain 0.11.0 independent code audit

1 January 2027 | [PR #25](https://github.com/Krowsingre/foxrain/pull/25) | Ledger v5

**Recommendation: hold public release.** Both #24 and #25 have merged. All 16 files changed in #25 match between the tested head `3b6262c` and the merge on main `20f2f58`. The earlier six regression cases pass. Additional tests found failures that can change recorded amounts, lose a transfer side, or leave a misleading report with no warning.

## What I checked

I read the [response to #23](2027-01-01-phase-1b-independent-review-response.md), the [Phase 1C report](2027-01-01-phase-1c-audit.md), [the behavior documented for users](../FOXRAIN.md), and [MERGER §2 and §4, including FIN-09](../plans/2027-01-01-payday/MERGER.md). I used the report's list of untested workflows to choose additional checks.

| Version | Independent run | Outcome |
| --- | --- | --- |
| #24 on main, `3c80606` | Existing ledger, startup, 1A and 1B tests, including the original audit regressions and the additional fixes | 106/106 passed |
| #25, `3b6262c` | Same suites plus all 15 Phase 1C tests | 121/121 passed |
| #25, new [independent tests](../../desktop/test/foxrain-1c-audit.test.ts) | Two controls and 13 assertions covering seven findings | 2 controls passed, 13 failures reproduced |
| #24, new B1 and B2 tests alone | Identical bank scenarios with the earlier ledger | Same five failures. These predate manual entry. |

**Limits.** I ran TypeScript under Node 24 with a compatibility adapter for SQLite, synthetic bank responses and temporary databases. The adapter substitutes the database driver and local import paths. I did not independently run the native encrypted driver, the full safe-upgrade suite, typechecks, installed Windows or iPhone builds, a bank connection or personal books. The 175/175 figure is from the author’s report. The two new controls check repeat saves and the shared iPhone preparation logic with a v4 fixture opened twice. The latter is a database check only.

**What passed.** The specific A1 through A6 cases in #23 now pass, including the additional currency preview race, period counts and reference labels. FIN-09's $5 expense is counted once and excluded by a bank-only filter. Mixed-currency manual transfers leave no rows when rejected. The forced confirmation error cleans up both rows. Invalid dates are refused. These results support the documented fixes within those cases. They do not establish that a later currency correction will reopen an existing decision or that cleanup will run after an interruption.

## Findings on the merged code

### B1. High | A bank correction can invalidate a decision without reopening it

Reproduced on both #24 and #25. In three separate ledgers I confirmed a valid pair, then changed only one currency from USD to EUR through `syncItem`. Each report returned `provisional = false` and Review total 0.

| Confirmed decision | Bank change | Observed result |
| --- | --- | --- |
| Duplicate, two $10 expenses | Keeper becomes EUR | USD copy remains excluded, decision active, $0 expenses |
| Transfer, $10 each way | Receiving side becomes EUR | USD outflow remains filed as a transfer, $0 expenses |
| Refund, $10 purchase and $10 credit | Purchase becomes EUR | USD credit still reduces expenses, leaving **negative $10 expenses** |

In `shared/ledger.ts`, inspect `KEY_OF`, `markDuplicates`, `recheckLinks` and the sync and currency refresh paths. New matches and confirmations have currency checks. Existing confirmed pairs use narrower checks. Revalidate current eligibility after changes to either row, including currency-only changes. Keep the user's decision history, restore prior categories where appropriate, and flag invalid pairs in Review and the affected report. A duplicate still awaiting a decision must remain visible as at risk. Reconfirmation must check current eligibility too. Repeat with the opposite side changed and with the original currency restored.

### C1. High | An amount can silently change by a factor of 100

`shared/format.ts`, `parseCents`, removes commas, spaces and dollar signs anywhere. Both clients call it for opening balances, additions and edits. I observed `5,00` becoming 50,000 cents ($500.00), `5$2` becoming $52, and `5 0` becoming $50. Large amounts also lose cent precision. The ledger checks integer status without checking safe integer range.

Parse a complete supported currency format. Accept decimal commas only when unambiguous under the chosen locale, otherwise refuse them with a clear example. Validate grouping and safe cents at the input and write boundaries. Keep `$1,234.56`, ordinary decimal amounts and negative opening balances working. Test paste and the iPhone decimal keyboard.

### C2. High | Deleting one side erases the transfer question

The report identifies Delete as untested in the browser. The existing test in `phase-1c.test.ts` deletes a standalone expense and **edits** a transfer. It never deletes one leg. The documented behavior in `FOXRAIN.md` is to return the pair to Review.

I moved $20 from Cash ($100) to Jar ($0) with Personal defaults. Deleting the outgoing row left $100 and $20. Deleting the incoming row in a fresh run left $80 and $0. Both returned zero transfer questions and zero total Review items. In `deleteManualEntry`, `recheckLinks` changes the link to `needs_review`, then the cleanup removes that same link.

Keep the review record while one side survives. Show the missing side and allow resolution without confirming a one-sided transfer. Clean up once both sides are gone. Check the Review count, period warning, surviving balance and a fresh open for both directions. Do not silently delete a second entry without an explicit user choice.

### C3. High | Transfer creation and correction can commit incomplete work

Two fault-injection tests in `shared/ledger.ts` distinguish interruption from the handled confirmation error already fixed in #25.

- In `addManualEntry`, stop after the first durable transaction. Run preparation and retry the same key. It returns success with two uncategorized rows and a **suggested** link. The early return sees the key before checking completion.
- In `updateManualEntry`, change $20 to $30 and fail the first link recheck. After preparation the $30 and $20 sides are still **confirmed** together with Review total 0.

Put the rows, link and confirmation inside one transaction using a confirmation helper that can run inside the caller's transaction. Make edits and link revalidation atomic as well. Ensure retries and startup can safely resolve previously incomplete saves. Test after every durable boundary and after a recheck error. I injected failures in the ledger adapter, without killing an actual app process.

### C4. High impact, conditional | Removing an empty account can delete a newly saved entry

In `removeManualAccount` the empty check, account lookup and unconditional deletion are separate awaits outside the serialized transaction. I injected a completed transfer after the empty count and before deletion. The foreign-key cascade removed the new outgoing row with its account. The receiving row survived with a confirmed link to a missing row.

This is a deterministic interleaving at the database API, with no measured frequency in the UI. Make the source and emptiness conditions part of the delete statement inside a serialized transaction, and check whether deletion succeeded. Test both operation orders. If the save won, removal must fail. If removal won, saving must fail cleanly.

### B2. Medium | The legacy duplicate workflow still accepts unlike currencies

On both versions, seed a legacy copy decision and a USD/EUR pair with otherwise identical account, date, amount, description and posting state. `duplicateCandidates` offers the EUR row for the USD copy. `confirmLegacyDecision` accepts it and creates an active user decision. The ordinary automatic matcher already separates the two. Apply the same currency and source eligibility in the picker and again when writing. Preserve the explicit no-counterpart choice.

### C5. Medium | The manual-to-bank identity restriction only holds in the picker

I called `decideAccounts(db, 'chk', cash, 'same')` with a bank account and a new manual one. Both acquired the same permanent ledger ID. The UI filters out manual suggestions and I found no normal screen path to this call. The write function is exposed through both app bridges. Until MERGER §2.4 is implemented, reject manual participants in bank identity decisions before moving accounts or recording history. This does not require implementing the later linking workflow.

## Two more client issues

- **C6. iPhone dates near midnight.** In `app/src/screens.tsx`, the opening date and entry date default to the UTC date from `toISOString()`. Desktop uses the local `isoDate`. At 8:30 p.m. in New York on December 31, 2026 the expressions produced January 1, 2027 and December 31, 2026 respectively. A valid date can land in the wrong reporting year. Use the local calendar date for both defaults. This was an expression-level test with `TZ=America/New_York`.
- **C7. Foreign balances shown with a dollar sign.** Both manual account lists use `money` for opening and current balances. It always writes a dollar sign, even on an account labeled EUR. The transaction detail amount uses `signed`, which calls the same formatter. Render the stored currency on individual amounts without implying conversion. Verify a EUR opening balance, entry and resulting balance. This was a source inspection. The USD-only report exclusion is separate and still works.

## Handoff

From `desktop/` on this audit branch, with the project dependencies installed, run

```sh
npx --no-install tsx --test test/foxrain-1c-audit.test.ts
```

The independent file is outside the default test command. The 13 failures are intentional regression checks grouped under B1, B2 and C1 through C5. Please reproduce on the encrypted driver, identify the first fixing commit for each item, add the cases to the regular suite after fixing them, and record any differences. Verify C6 and C7 on both clients. Retain the original #23 and #25 tests. No application code, migration, default test command or release setting was changed by this audit.
