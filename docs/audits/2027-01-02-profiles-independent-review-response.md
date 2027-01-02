# Response to the independent review of profiles (PR 32)

Reviewed: PR 32 (`docs/audits/2027-01-02-profiles-independent-review.md` and `desktop/test/profiles-independent.test.ts`) against main at 5878610 (desktop 0.13.0, ledger v7). Fixes are in desktop 0.13.1. Nothing is released.

## 1. What I ran

The auditor's five tests, unchanged, on the encrypted Windows driver (better-sqlite3-multiple-ciphers). Result on 0.13.0: the control passed and the other four failed, the same as the review reports. All three findings are **Reproduced**.

## 2. Findings

| # | Finding | Verdict | Fix |
|---|---|---|---|
| 1 | A rule's save isn't bound to its preview | Agree (Reproduced) | `saveRule` |
| 2 | Account-choice risk is labelled as duplicates, and CSV rows don't add up to it | Agree (Reproduced) | `membership_risk` |
| 3 | A transfer pair can show in Review when its in-profile side is outside the period | Agree (Reproduced) | one-row predicate |

### Finding 1: rule save bound to the preview

- `rulePreview` now returns a `token`: the profile id, its membership version, the rule text and category, the row left out (see below), and every row the rule fills with its category.
- New `saveRule(db, ctx, text, category, token, except_id)`. In one write transaction it works out the preview again for the same profile, read fresh from the database. If the token differs, it writes nothing (no rule, no categories) and returns the new preview. If it matches, it adds the rule and fills exactly the previewed rows.
- The rule itself still applies in every profile from then on, as approved ("Rules apply in every profile").
- An empty token (no preview yet) is always refused.
- Both apps save only through `saveRule`. The `rules:add` channel (Windows) and `books.addRule` (iPhone) are gone, so no screen can add a rule without a preview. `addRule` stays in the ledger for tests.
- **Screens:** New rule on both apps, and **Always put … in …** in a transaction's detail on both apps.
  - Save is disabled while a preview is being worked out, and an older preview's answer is dropped.
  - When the matches changed: "The matches changed. Check the new count and save again." with the new count.
  - The shortcut now shows "Also fills N other uncategorized entries", and the outside-profile line when it applies. It leaves out the row being edited (`except_id`), because that row gets its category from the dialog. If its rule is stale, the row's other changes are already saved, and the message says so: "Changes saved. The rule's matches changed, so it was not added. Check the new count and save again."

**Change to the auditor's tests:** tests 2 and 3 called `addRule`, which has no preview. They now call `saveRule` with the preview's token, and also check that nothing was written and that the new preview is returned. The control test now saves through `saveRule` as well. The assertions the auditor wrote are unchanged.

### Finding 2: account-choice risk

- `Pnl.membership_risk` (income, expenses, count): rows on an account whose filter in this profile you haven't chosen since a merge. It is part of `at_risk`, as before, so the headline and the totals including at-risk amounts don't change.
- The Provisional box shows duplicates and account choices on separate lines. The new line reads "Waiting for an account choice: $X income · $Y expenses".
- The CSV summary has "Possible duplicate income/expenses" (duplicates only), "Income/Expenses waiting for an account choice", and "Income/Expenses including at-risk amounts". The last two rows were "... including possible duplicates".
- Each CSV row's `at_risk_income` and `at_risk_expense` now include account-choice rows, so the rows add up to the summary.

### Finding 3: transfers in Review

`transferLinks` now requires one side of the pair to be in the profile and in the period, the same rule as `reviewCounts`. Refund links already tested one row.

## 3. The review's notes on the six differences

embre chose "Keep all six" on 2 January 2027, before this review arrived.

- **Difference 4 (previews guarded by the membership version only):** now fixed by finding 1. The token covers the rows and their categories.
- **Difference 5 (Master's check in tests, not during the upgrade):** I first left it as approved and told embre afterwards. embre said: "yes i want it. you should have asked before deciding to leave it out." It is now built (Windows):
  - `openBooksChecked` in `desktop/src/main/ledger-startup.ts`. Books older than version 7 are upgraded in three protected steps with the same runner: to 6, to 7, then to the latest. Each step has its own snapshot and checks.
  - Between the first two steps, `masterFigures` (shared/ledger.ts) works out the business P&L and cash flow of every month with transactions and of all months together, using the whole ledger with no profile (`WHOLE_LEDGER`). It keeps them, with the time used for freshness, in `master-check.json`, written durably.
  - After the step to 7, the same function runs with the real Master. The two strings must be identical.
  - If they differ, or the check can't run, `restoreLatestSnapshot` (safe-upgrade.ts) puts back the version-6 copy through the runner's staged, resumable restore, and the books open read-only with the usual "put back the copy it made first" notice.
  - The file stays until the check has run, so a crash between the step to 7 and the check runs it on the next open.
  - Tests (`master-check.test.ts`, 4 tests): a 0.8.2-era ledger (version 2) passes, with no file left and Master equal to the version-6 copy; a faulty step to 7 that changes one amount is rolled back to version 6, read-only; a crash before the check runs it on the next open; books already at 7 and new books skip it.
  - **iPhone: not built.** The iPhone has no protected upgrade and no safety copy yet (Phase 0 there waits for its driver check), so it couldn't put anything back. embre chose "Wait for iPhone safe upgrades" (2 January 2027): the iPhone gets the check together with its safety copies.

## 4. Tests

- All eight tests in `profiles-independent.test.ts` and the four in `master-check.test.ts` pass: the auditor's five and three added with the fixes (the shortcut's left-out row, a stale save writing nothing then the new preview saving, and separate risk lines adding up).
- The whole suite passes: 298 tests on the encrypted driver. Typechecks pass for desktop and app.

## 5. Walked in the Windows app

Harness: the built renderer in Chromium with the real ledger behind it.

- New rule "Shop" → Supplies showed "Apply to 1 uncategorized entry". The matching row was then categorized behind the dialog, and Save showed "The matches changed…" with "Apply to 0 uncategorized entries". No rule was added. The second Save added it. Screenshot: `profiles-walk/13-rule-matches-changed.png`. **Reproduced**.
- A transaction's detail, with a new category and **Always put "Shop" in Supplies**, showed "Also fills 0 other uncategorized entries" (the other Shop row was already categorized), and Save closed the dialog. Screenshot: `profiles-walk/14-rule-shortcut-count.png`. **Reproduced**.
- A transaction's detail with a stale rule: Save showed "Changes saved. The rule's matches changed…", and the dialog stayed open. A note typed afterwards and a second Save were both saved, the rule was added, and the dialog closed. Screenshot: `profiles-walk/15-rule-stale-then-edit.png`. **Reproduced**. This checks Codex's finding on PR 33: a later edit was skipped after a stale save. It is fixed on both apps by comparing each field with what was last saved, not with the row as opened.
- No page errors.

## 6. Gaps

- The iPhone screens are typechecked only, not run on a phone.
- No real Windows install, live bank, or embre's own books.

## 7. The follow-up review on PR 33 (at c0becce)

All three findings reproduced or confirmed against the code. All are fixed.

1. **An interrupted earlier step could skip the Master check.** Reproduced: tests 5 to 7 in `master-check.test.ts` fail on c0becce and pass now. `openBooksChecked` now finishes an interrupted step first with the target it had (capped below 7), then works out the version again. A marker from the step to 7 itself sets the check as pending before recovery. A damaged or half-written flag counts as pending.
2. **Report figures were written in clear text.** Confirmed in the code. `master-check.json` now holds only `{"from":6}` and is a flag. The baseline figures are worked out when the check runs, from the encrypted version-6 safety copy that the step to 7 made. If that copy can't be found, the books open read-only ("could not confirm your last upgrade") and the flag stays. A test kills the checked open after the commit and reads the flag and its `.tmp`: no category, amount or date.
3. **Rule token and outside-profile status.** Reproduced with the review's case (test "a match moving out of the profile needs a new confirmation"). The token now holds, for each row, whether it is outside the profile.
   - **Archived category:** the proposed rule no longer fills an archived category, and `saveRule` refuses one with "That category is archived. Pick another one."
   - **iPhone messages:** now shown inside the New rule sheet and the transaction sheet, not as a toast behind them. This is typechecked only, not run on a phone.

Tests: 305 pass on the encrypted driver, with 5 new in `master-check.test.ts` (crash cases in a child process with a real kill) and 2 new in `profiles-independent.test.ts`.

embre has since decided the iPhone question: wait for iPhone safe upgrades.

## 8. Review of the merged 0.13.1 fixes (PR 33 comment, main at 1138b29)

**Finding: Master verification could put back an older copy.** Reproduced. The three new tests in `master-check.test.ts` ("review 2") fail on 1138b29 and pass now. The check and the restore each picked a snapshot by file order, not the one this upgrade verified.

Fix (desktop 0.13.2):
- The runner now hands over its verified marker (`onVerified`) just before deleting it, in all three places it does so: a normal finish and the two recovery paths. The checked open then writes the snapshot's file name and its recorded digest into `master-check.json`. The file still holds no figures.
- The check compares against that copy only, after confirming its digest and version. `restoreVerifiedSnapshot` puts back only that copy, with the same digest. Nothing else is ever chosen by date or version.
- If the copy is unknown, missing or changed, nothing is compared or replaced. The live books are kept, the check stays pending, and the books open read-only ("could not confirm your last upgrade").
- The flagged copy is passed to the runner's pruning as `keep` while the check is pending.

Tests: the review's three cases (current copy removed; an older copy sorting last; current copy changed after it was verified), each reopened twice. Also: the flag names a real copy with a 64-character digest; an unknown copy keeps the books read-only; and the earlier valid mismatch test still puts back the right copy.

**Codex review on PR 34 (at e326ae1).** It found that the handed-over copy could still be pruned. `keep` is worked out before `onVerified` records the copy, and deleting the marker removes the marker's own protection. So if three other copies sort after it (for example, after the clock goes back), cleanup deleted the copy the check needs, and the books stayed read-only on every open. Reproduced with a new test. Fixed in 878382d: `cleanUp` now excludes the handed-over copy from pruning. The test fails before the fix and passes after.

311 tests pass on the encrypted driver.

Gaps: as before, no real Windows install, no live bank and no personal books.
