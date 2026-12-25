# Foxrain 0.7.1 assessment

25 December 2026 · Krowsingre Publishing · [Source reviewed](https://github.com/Krowsingre/foxrain/tree/933afa92db51ed4d4e91f8bd575b6b617b7b4058)

**Fix report accuracy first.** Two legitimate purchases at different banks contributed only one purchase to profit and loss in a controlled test. The report and CSV can agree with each other while both omit the same transaction.

**Branding.** A logo change is imminent. Keep the current logo in place until the replacement is approved.

## Reproduced findings

### 1. Critical · Possible duplicates can understate expenses

[Duplicate detection](../../shared/ledger.ts#L624-L647) groups transactions by account name and mask, date, amount, merchant, description and pending status. The grouping crosses institutions. [Report eligibility](../../shared/ledger.ts#L177) excludes the suspected copy before review.

In a fresh database, link two different institutions with separate account IDs. Name both accounts Card and give each the mask 0916. Import a posted $5 Cafe purchase dated December 1, 2026 into each account with distinct transaction IDs. Categorize both as Supplies.

| Result | Expected | Observed |
| --- | ---: | ---: |
| Business expenses | $10.00 | $5.00 |

Use reliable account identity when matching records. Require evidence of a relink before treating accounts on different connections as the same account. Keep suspected and confirmed duplicates distinct. Show the unresolved count and dollar impact wherever totals are presented or exported. Document which rows are included.

**Acceptance checks**  
Both independent purchases count. Two identical legitimate purchases on one account can be retained. A confirmed copy is excluded once. Reopening a decision updates the report and export consistently. Verify totals against the original fixture independently of the CSV.

### 2. High · Sync can undo a manual category clearing

[Category editing](../../shared/ledger.ts#L541-L548) clears both category and source when the user selects Uncategorized. [Rules](../../shared/ledger.ts#L587-L600) then treat the row like any other unassigned transaction.

Assign Supplies to a Cafe purchase, add a matching rule, manually clear the category and sync with no new transactions. The category returns to Supplies. In the test, reported expenses changed from $0 to $5 without another purchase.

Preserve an explicit manual choice even when the category is empty. Provide a separate way to resume automatic sorting. Test rule matching, Plaid suggestions, repeated sync and pending-to-posted conversion. Existing blank categories have ambiguous intent, so document migration behavior.

### 3. Medium · Rule preview understates the number of changes

[Rule preview and application](../../shared/ledger.ts#L575-L612) use different filters. Import two identical uncategorized purchases so one becomes a possible duplicate. Preview a Cafe rule and then add it. Preview counted one row. Adding the rule changed two.

Use one eligibility condition for both operations. Verify that preview and execution target the same transaction IDs on unchanged data, including suspected duplicates, confirmed duplicates and manual overrides.

## Findings from source review

### 4. High · Disconnecting a bank also deletes local history

[Remove bank](../../shared/ledger.ts#L914-L938) disconnects the remote item and deletes its local transactions, notes, splits, receipt records and accounts. The interface warns about deletion. There is no history-preserving disconnect. Most remote failures also prevent local removal.

Separate disconnect, reconnect, archive and permanent deletion. Default to preserving history. Make the scope of remote and local actions explicit. Test that a reconnect preserves notes and category decisions without duplicating historical rows. Verify recovery if remote removal succeeds and local cleanup fails.

### 5. High · A recent sync time can mask a stale bank

[Last synced](../../shared/ledger.ts#L904-L907) returns the latest success across all banks. [Windows](../../desktop/src/renderer/src/App.tsx#L495) displays that time beside All accounts. [iPhone](../../app/src/screens.tsx#L193-L196) also uses a single timestamp. Per-bank errors are recorded, but a successful bank can make the overall view look current.

Keep the last attempt and last success for each bank. Show a persistent summary such as “2 of 3 banks updated · 1 needs attention” with a link to the affected bank. Cover partial failure, total failure, never-synced accounts, restart and recovery.

## Other gaps and limitations

| Priority | Area | Recommended action |
| --- | --- | --- |
| High | Independent ledgers | Windows and iPhone maintain separate books. Label device scope clearly. Define conflict handling before implementing cross-device sync. |
| High | Recovery | Add encrypted backup and restore. Verify restoration into a clean installation, including categories, notes, rules and review decisions. |
| High | Splits | The schema includes splits, but [profit and loss](../../shared/ledger.ts#L781-L812) aggregates the parent category. Reconcile split totals before exposing split editing. |
| Medium | Automatic classification | Reassess machine-assigned categories when bank data changes while preserving manual decisions. |
| Medium | Receipts | Complete capture, storage, recovery and export before describing receipts as supported. |
| Medium | CSV | [Export](../../shared/ledger.ts#L847-L862) omits notes and requests at most one million rows. Offer notes in a complete export and stream large exports or warn about truncation. |
| Medium | Currency | The shared model uses cents without explicit currency tracking. Enforce a supported currency or separate totals by currency. |
| Medium | iPhone setup | [Expo configuration](../../app/app.json) declares 0.2.0 and a placeholder associated domain. Verify the intended mobile version and production domain before distribution. |

## What to preserve

Keep the shared ledger, integer monetary amounts, encrypted local storage, read-only bank integration, atomic cursor updates, independent per-bank failure handling and pending-to-posted metadata transfer. Retain the review workflow, report reconciliation tests and collapsible Windows navigation.

## Verification and limits

All eight [existing regression cases](../../desktop/test/ledger.test.ts) passed with an adapted Node SQLite in-memory harness. They cover pending-to-posted metadata, duplicate retention and review, independent bank failures, CSV reconciliation, rule precedence, schema migration and incomplete date ranges. Additional diagnostic scenarios reproduced findings 1 through 3. Add these scenarios to the permanent test suite before closing the findings.

The harness used synthetic records and a substitute database adapter. This review did not exercise the installed Windows client, a physical iPhone, live Plaid connections or the production encrypted database. No customer records were used. The recommendations describe proposed work.

## Suggested delivery order

1. Correct report eligibility, manual overrides, rule previews and sync status. Add regression tests.
2. Preserve history during disconnection, implement verified backup and restore, then define cross-device reconciliation.
3. Complete splits, receipts, exports, account reconciliation and CSV or OFX imports.
4. Apply approved branding consistently across the apps and installers.
