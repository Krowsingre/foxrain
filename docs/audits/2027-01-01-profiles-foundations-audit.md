# Profiles foundations audit: F1 to F4

1 January 2027 · desktop 0.12.0, ledger version 6 · Branch `claude/profiles-foundations` · Not released.

Spec: F1 to F4 in `docs/plans/2026-12-29-profiles-plan.md`, with the Payday amendments in the same file and MERGER §4 (`docs/plans/2027-01-01-payday/MERGER.md`).

Labels: **Reproduced** = run against the real encrypted driver (better-sqlite3-multiple-ciphers) or in the built Windows screens; **Inferred** = from reading code only.

## 1. Workflows

1. **Upgrade:** version 5 books open through the safe-upgrade runner (Windows) or `prepareLedger` (iPhone). Categories are rebuilt with their ids kept, the personal set is added, and each existing row gets a money type and confidence. No profit and loss figure changes.
2. **Type (F1):** open a transaction › Type shows the worked-out type and where it came from, with a Confirm link when it isn't confirmed. Choose another type, or "Let Foxrain work it out", then Save changes. Review › Type lists rows whose type isn't confirmed or isn't known.
3. **History (F2):** each sync records its cursors and Plaid's history status. Review › History lists the intervals that block a month. **Check against my statement** takes the dates, opening and closing balances, money in, money out and an optional count, then either confirms the interval or lists each difference.
4. **Balances (F3):** each sync keeps each account's balance. Banks shows "Balance · Available · as of", or "Bank didn't say how current this is".
5. **Categories (F4):** Rules › Categories is grouped by use and kind. Click a category to Rename, Archive or Restore, Delete when it's unused, and for personal expenses set Flexibility and Protected each month. New category asks Business or Personal.
6. **Business/personal fit (F4):** pickers offer only categories that fit the row's use. Rules, the rule preview, Auto sort, manual entries and carry-over respect the same rule. Changing a row's use keeps its category. If the category no longer fits, the row is listed in Review › Category use with a suggested category ("Use Household essentials").
7. **Reports:** "Type not confirmed" and "History incomplete" lines appear under the Provisional box.

## 2. Evidence

**Windows screens, walked** (browser build of the renderer over the real ledger code; seeded with the 1B fixture plus balances, a Plaid history status, and a personal row with a business category; screenshots 1 to 11; no page errors):

| Step | Result |
| --- | --- |
| Review tabs | "All 5 · Uncategorized 1 · … · Type 1 · Category use 1 · History 4" |
| Type tab › CARD AUTOPAY | Type "Not known (worked out)". Options fit money out only: Spending, Interest and fees, Loan principal, Transfer between your accounts, Owner draw |
| Category use › Grocer (personal, Supplies) | "A personal transaction with a business category." and "Use Household essentials". One click and Save took the count to 0 |
| History | Card: "Before the first transaction received · Jan 1, 2025 to Dec 10, 2026" and "Bank history download not finished · Dec 11, 2026 to Jan 1, 2027". Blue Bank Checking and Savings: before their first rows |
| Statement check, wrong figures | "Money in: statement $1,000.00, Foxrain $0.00" and "Money out: statement $1.00, Foxrain $0.00"; nothing recorded |
| Banks | "Balance $2,450.75 · Available $2,300.00 · as of Dec 30"; a figure the bank didn't date shows "Bank didn't say how current this is" |
| Rules › Dining out › Optional, $20 | Line reads "Optional · $20.00 protected" |
| Rules › Supplies (used 2 times) | No Delete; Archive turned it into "Supplies (archived)" |
| New category Pets, Personal | Listed under Personal expenses, "Not reviewed" |
| Reports | "Type not known (1): $0.00 in · $300.00 out" under Provisional; profit and loss figures unchanged |

**Found by the walk and fixed here (Reproduced before and after):**

- The picker on a personal row showed "Uncategorized" when the row had a business category, because that category didn't fit. The category already set is now always listed. Test added.
- History labelled both "before the first row" and "bank download not finished" as "Before the first transaction received". The dates had no years. Each now has its own label, and the dates show years. Test added.
- Statement differences showed "$1000.00". They now show "$1,000.00". Test added.
- History left out the interval before the bank's history window. F2 says every uncovered interval gets "Check against my statement", so it's listed now as "Before the bank's history window · Up to <date>".

**Tests, reproduced** (`desktop/test/foundations-f1` to `-f4`, 33 tests with the review ones in §4a):

- **F1:**
  - a $500 transfer inside and across an account set;
  - a transfer across two months;
  - an owner draw on the business side, the personal side and all accounts;
  - a card payment counted once;
  - a loan advance;
  - an undetermined row (at risk, never counted);
  - a refund in another month;
  - the legacy upgrade: P&L unchanged, the loan advance and principal get "Confirm type", and a row with no Plaid code is uncertain;
  - a 1C manual entry.
  - Gross income and gross spending are checked separately from net.
- **F2:**
  - the sync log;
  - a gap closed by cursor continuity;
  - a restart leaving the gap open;
  - INITIAL_UPDATE_COMPLETE or NOT_READY alone never counts;
  - one of two accounts blocking a month;
  - the statement check: $800 in and $800 out both missing are caught by money in and money out, and a later change invalidates it;
  - a manual account opened mid-month;
  - intervals superseded, never deleted;
  - History labels.
- **F3:**
  - a null stays null and is never shown as $0;
  - fresh only by the bank's own time;
  - a credit or foreign balance is never savings;
  - a reconnect keeps balance history.
- **F4:**
  - the same name is allowed once per use;
  - an unreviewed category gives no cuts;
  - archive but not delete when used;
  - rules (preview equals apply) and Auto sort never cross uses;
  - carry-over within a use;
  - a changed use keeps the category and gets listed and suggested;
  - the Windows upgrade and the iPhone upgrade path each keep ids and the business P&L ($1,000 / $25 / $975), and keep the legacy mixed row's category and list it.

Full suite: 208 of 208. The desktop, app and server typechecks pass.

## 3. Interpretations (within the plan; listed so they can be checked)

- **Types:**
  - Plaid's codes never set a type. A row where they disagree with the category is only marked "type not confirmed" (F1: "Plaid's codes only suggest").
  - A row in a transfer category with no confirmed pair has type not known. It's at risk, the report is provisional, and it's listed in Review's Type tab. This changed two earlier 1A/1B test expectations: Review totals now include these rows.
- **History:**
  - The History tab isn't counted in Review's total, because a history interval isn't a transaction to sort.
  - Coverage follows the account's first-linked Plaid account. After a reconnect, a restarted cursor leaves the gap open, as F2 says, until 2A.1.
  - Days after the last sync are not yet covered. The current month therefore reads "History incomplete" until the month is over and synced.
- **Balances:** "Fresh" means within 24 hours of the bank's own time. Nothing uses freshness yet.
- **Categories:**
  - A row that still needs Business or Personal takes any category.
  - Transfer categories fit both uses, since a row in one is a transfer (not known until paired).
  - A business row with a personal category stays in profit and loss, so the P&L is unchanged, and it's listed.
  - There is no Plaid map for personal categories. Auto sort fills business rows only, as before.
  - A category is deletable only when no transaction, rule or split uses it.
  - Carry-over needed no change, because the use moves with the category.
- The Worker must be redeployed from `server/dashboard/foxrain-worker.js` to pass Plaid's history status on. Until it is, every bank account shows "Bank history download not finished", which is correct but blocks every month.

## 4. Differences from the plan (embre chose "Keep both", 2 January 2027)

1. **Review tab name.** F4 names the list "Personal transactions with business categories". The tab is called **Category use**, and it also lists business rows with personal categories (the same problem the other way round). Each row says which: "A personal transaction with a business category." or "A business transaction with a personal category."
2. **Manual entries from before the upgrade.** F1 says a row with no saved Plaid code is `uncertain`, and gives "rows from before 0.4.0" as the example. Manual entries (1C) have no Plaid code either, but you typed them, so they're upgraded as `consistent` and are not asked again.

## 4a. Review findings (Codex on PR 27)

All four were reproduced: each new test fails before the fix and passes after it (`foundations-f1.test.ts`, "PR 27 review").

- **Pending to posted lost a type you set.** `carryOver` now moves your type with the row, so a loan marked on a pending deposit isn't counted as income once it posts.
- **A type could disagree with its category.** The P&L takes a counted row's effect from its category's kind. Earned income now needs an income category, and Refund, Spending, and Interest and fees need an expense category; otherwise the type is refused with that reason. Changing the category later releases your type if the kind changes (as before).
- **Deleting a category a transfer could restore.** Confirming a transfer saves each side's earlier category. Those saved references, and the one a confirmed refund saves, now count as uses, so such a category can only be archived.
- **Renaming "Transfer between accounts"** broke confirming transfers, which find it by name. That one category can't be renamed or archived now ("Foxrain uses this category for transfers, so it can't be renamed or archived."). Renaming a starter business category still works. Auto sort then no longer fills that category, because Plaid's codes map to the starter names (Inferred).

## 5. Checked against earlier decisions

- Duplicate policy A, the 1B currency rules and the 1B/1C audit fixes still hold. Every earlier test passes unchanged, apart from the two Review counts noted in §3.
- Profiles P1 to P5, the profile switcher and Remove bank's block are not in this step and weren't built. No new steps were added.
- Nothing is released. 0.9.0 to 0.12.0 stay unreleased until embre says.

## 6. Gaps

- Not run as an installed Windows app or on an iPhone. The iPhone screens typecheck only.
- The Plaid sandbox items in each history state (an F2 test item) weren't run: this environment can't reach Plaid. The states are covered with recorded sync logs instead.
- Restored intervals (F2) can't be tested until 2B exists.
- The `balance_get` balance source has no server endpoint yet. Only `transactions_sync` is recorded.
- Not tested on a copy of embre's real books.
