# Foxrain | Design handoff and engineering audit

Reviewed Krowsingre/foxrain main at 8cf1367bf534da36c7a880c4df6a07c55ad83fca. Approved UI concept. Developer: Krowsingre Publishing. The review targets desktop 0.5.0. The branch also includes the subsequent 0.5.1 bank matching change. Re-run ledger regressions before modifying the app. Preserve the native React Native/Expo iPhone app and Electron Windows renderer. Use Foxrain.html as a visual and interaction reference. Do not ship its synthetic data, browser-only state, test shortcuts or simulated sync.

## Product
A private, read-only bank feed and bookkeeping workspace. Main jobs are reviewing bank activity, separating business from personal purchases, categorizing transactions and preparing a period report. Each device currently keeps independent books. Say “Bank feed updated on this device” and show a separate status for each bank. Never suggest a phone edit has reached Windows without an actual ledger sync protocol.

## Visual contract
Foxrain-Desktop.png and Foxrain-Report.png are 1440 × 960. Foxrain-iPhone.png and Foxrain-Review.png show 393 × 852 content viewports. The last image shows the duplicate workflow. The HTML contains the original vector fox, navigation icon paths, CSS and computed charts, with no external dependencies.

Use #fffefa canvas, #f6f5ef rail, #242824 text, #696c65 muted text, #e8e7e0 hairlines, #ae471f accent and #167056 positive amounts. Georgia display headlines, Segoe UI on Windows and system text on iOS. Use tabular numerals. Keep signed amounts visible without color. Respect accessibility text sizes and reduced motion.

Windows uses a 226px sidebar, 37px top inset, 41px title, three summary metrics, 67px ledger rows and right aligned currency. Keep the header and filters available while scrolling. Keyboard support includes tab navigation, Enter to open, Escape to dismiss and focus restoration. Use full merchant names in details. iPhone uses 19pt side margins, 30pt headings, a full-width profit row with two supporting metrics below, compact merchant rows and a safe-area-aware five destination tab bar. Use native sheets, 44pt minimum targets, VoiceOver labels and Dynamic Type. Search lives in Filters on narrow layouts.

## Interactions and production requirements
- Ledger opens to transactions for the selected period. Metrics represent posted classified business results for the period, independently of the list filters. Mark profit provisional and show excluded totals while review is outstanding. Sparklines show the running amounts. The prototype uses a 24-day sample series. Production must derive the interval from the period and label it accessibly.
- Review contains uncategorized business rows and possible duplicates. Show both source records, dates, accounts and classification differences. Retain both records. Support Keep both, Confirm duplicate and undo. Carry decisions through reimport. The prototype follows the current exclusion policy until reviewed. Require explicit sign-off on that policy before shipping.
- Reports drill into the matching rows. Offer separate report-only and filtered-ledger CSV with counts, date range and exclusion summary. Output must reconcile to cents. Preserve existing export escaping.
- Rules fill blank categories. Preview affected rows and preserve manual choices. Banks shows per-bank status, retry, last success and account filtering. Keep real Link, disconnect, preferences, updates, authentication, category creation, date ranges and auto-sort available in production. These are not all represented in the prototype.
- Provide loading, empty, unavailable, partial sync, invalid date range and storage failure states. Preserve user edits while refreshing. No automatic sharing of personal data or live credentials in fixtures.

## Code findings and acceptance tests
The included fox-test.mjs is a standalone Node 24 SQLite reproduction harness. For a local run copy shared/ledger.ts to fox-ledger.mts beside the harness and run node fox-test.mjs. Uses an in-memory ledger and mock bank responses only. The harness prints observations for the reviewed version. Convert these into permanent regression assertions before releasing fixes.

1. shared/ledger.ts 290-305. Pending p becomes posted with a new ID. Observed category null and business 1 after personal classification. Match pending_transaction_id across all pages before deleting anything. Preserve manual category, business flag, note, split and receipt links. Retest missing matches and changed amounts.
2. shared/ledger.ts 449-469. The ranking ties existing and new rows when neither has duplicate_of. In the harness a new ID a displaced the existing personal z. Persist canonical identity, preserve explicit user decisions and surface ambiguous same-day matches. Test two real identical purchases and a relink.
3. shared/ledger.ts 318-322. First bank exception prevented a second attempt. Isolate failures, preserve successful cursors and show per-bank results. Test partial success, retry and no double count.
4. shared/ledger.ts 576-635 and desktop/src/renderer/src/App.tsx 454-515. P&L and CSV use different predicates. Add report-only export using the same eligibility query. Distinguish full ledger CSV.
5. shared/ledger.ts 217-219 and desktop/src/renderer/src/App.tsx 278-304. Phone requests 100 including suspected duplicates. Desktop requests 2,000 and hides suspected duplicates by default. Add stable pagination, total counts, equivalent review actions and explicit scope.
6. shared/ledger.ts 656 onward. Disconnecting removes local transactions, receipts and splits. Separate stopping future imports from explicit local deletion, with a preview of affected records and an archive option.
7. shared/ledger.ts 113, 426-437, 526 onward. New rows default to business and auto-categorized rows can enter reports without review. Record provenance and allow a review policy for mixed-use accounts. Test personal purchases, refunds and transfers.

## Verification scope
Static review of shared ledger, Windows main and renderer, iPhone entry and banking code, Worker endpoints, project descriptions and package scripts. Executed a synthetic SQLite harness, rendered both viewport layouts and smoke-tested prototype calculations and export payload generation. No live bank, real desktop database, device authentication, deployed Worker or packaged native build was exercised.
