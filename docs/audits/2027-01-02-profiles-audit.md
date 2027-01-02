# Profiles P1 to P5 audit

2 January 2027 · desktop 0.13.0, ledger version 7 · Branch `claude/profiles-p1-p5` · Not released.

Spec: P1 to P5 in `docs/plans/2026-12-29-profiles-plan.md`, with its Payday amendments, and MERGER §4 (`docs/plans/2027-01-01-payday/MERGER.md`).

Labels: **Reproduced** = run against the real encrypted driver, or in the built Windows screens; **Measured** = a figure read from a run; **Inferred** = from reading code only.

## 1. Workflows

1. Upgrade: version 6 books gain the profile tables and the built-in Master through the safe-upgrade runner (Windows); the iPhone runs `upgradeToVersion7` in `prepareLedger`.
2. Create a profile: Profiles › Add profile (name, optional Business or Personal template) › Save. It opens with no accounts.
3. Choose accounts: tick an account, pick its filter (All transactions, Business only, Personal only). "Also in" names other profiles.
4. Shared card: an account Business only in one profile and Personal only in another, with a default that isn't Ask, gets Set to Ask or Keep on the Profiles page.
5. Switch profile: the menu at the top of the left menu; every page reloads for the new profile. Folded menu shows the initial in the profile's colour.
6. Ledger, Review and Reports in a profile: rows, counts, tiles, Business P&L and Cash flow for that profile only.
7. Preferences per profile: headline report, default period, tiles, colour.
8. Rules: the rule preview counts matches outside the profile; the screen says "Rules apply in every profile". Auto sort acts only inside the profile.
9. Link a bank: if custom profiles exist, a dialog asks which ones each new account joins (none ticked).
10. Same account found twice, then Different accounts: memberships merge (provisional if filters conflict); undoing shows a preview first.
11. Remove bank: refused, in the window and in the main-process handler and the ledger.
12. Export CSV: header lines carry the profile, its accounts and membership version; the file name has the profile name.
13. Archive, restore and delete a profile; reorder with ↑ and ↓.

## 2. Evidence

**Windows screens, walked.** A browser build of the renderer over the real ledger code and encrypted driver, seeded with three accounts (Checking, Savings, a card with a Business row and an undecided row). Screenshots are in [`profiles-walk/`](profiles-walk/). No page errors.

| Step | Result |
| --- | --- |
| Open (Master) | Switcher shows 1 profile. Tiles: Operating surplus $645.00 (Provisional), Earned income $1,500.00, Spending $855.00, Balance $2,450.75, History "Incomplete December 2026" |
| Add profile, Business template | Name filled in as "Business"; opens with 0 accounts |
| Business: Checking + Card (Business only) | Switcher: Master, Business, Personal (after the next step) |
| Personal: Savings + Card (Personal only) | Card row shows "Also in: Business" and the filter Personal only |
| Business ledger | 9 rows, no Personal-only card rows. Tiles: Business net profit $240.00, income $1,000.00, expenses $760.00 |
| Business cash flow | Earned income +$1,000.00, Spending −$760.00, Operating surplus +$240.00, Cash change +$50.00, income at risk $350.00, spending at risk $315.00, Balance "Includes a shared account. No combined balance." |
| Switch to Personal on Reports | Stays on Cash flow; Earned income +$500.00, Spending −$80.00, Operating surplus +$420.00 |
| Rule "Shop" in Personal | "1 of them is outside this profile · Rules apply in every profile · Apply to 1 uncategorized entry" |
| Remove Blue Bank | "Remove bank isn’t available yet. It will come back as Disconnect, which keeps your history." Close only |
| Personal headline set to Business P&L | Tiles switch to Business net profit / income / expenses |
| Fold the menu | Shows "P" |
| Master CSV | `"Profile","Master"`, `"Profile id","1"`, `"Profile accounts","every account"`, `"Membership version","0"` |
| Delete Personal | "Removes the profile, its account list and its preferences. Transactions and accounts stay in Master." Switcher then: Master, Business |

**Tests, reproduced** on better-sqlite3-multiple-ciphers: `desktop/test/profiles.test.ts`, 35 tests, covering every test the plan lists for P1 to P5 (names in the file, one per plan bullet), plus the walk fixes below. Full suite 286 of 286 pass; desktop, iPhone and server typecheck.

## 3. Findings from the walk (fixed in this branch)

1. **Reproduced.** Cash flow showed money in with a minus and spending with a plus (Earned income −$1,000.00, Operating surplus −$240.00 against a Business net profit of $240.00). The screens used the bank-amount sign helper on figures that are already "money in is positive". Fixed with `flowSigned` in `shared/format.ts`, on both apps.
2. **Reproduced.** With the period All time, "History incomplete" listed every month back to January 1900 (13,200 months). That line was merged with F2, and the new History tile would have done the same. Both now show runs: "History incomplete: before March 2025, May 2026 to July 2026", and the tile shows a count past two runs.
3. **Reproduced.** The profile preferences were laid out as label, select, label on one line. Each is now a row.

## 3a. Review findings (Codex on PR 31)

All four were reproduced by a failing test first, then fixed (`desktop/test/profiles.test.ts`, "review:" tests).

1. **Cash change on a filtered account.** It summed only the profile's use, so a Business only checking account left out its personal withdrawals. Cash change now follows the balance rule in P2: a profile with a Business only, Personal only or provisional member shows "Includes a shared account" instead of a partial figure. Master and All-only profiles are unchanged. (Codex suggested counting every movement on the account instead; that would put the other use's money into the profile, so the plan's balance rule was used.)
2. **Conflicted merges missing from the P&L's at-risk figures.** A business row left out by a provisional membership was in the Provisional reasons but not in the amounts. It's now in income or expenses at risk, and in the totals including them.
3. **A removal after a merge came back when the merge was undone.** Removals are now recorded in the membership history, so the preview treats them as a change made after the merge and leaves them alone.
4. **Whole-ledger reference figures in custom profiles.** The "Before the currency check" totals were taken across every account, so only Master shows them now.

The walk's Business cash flow (+$50.00 cash change) now reads "Includes a shared account", because its card is Business only.

## 4. Checked against earlier decisions

- One ledger seen through profiles; Master built in, every account, not editable or deletable; totals never added (embre, 29 December). Reproduced: Master has no Rename, Archive or Delete; a profile's figures are its own.
- Filters All / Business only / Personal only; unmarked rows wait in Review with totals provisional; Ask recommended, a saved default never changed (approved 29 December). Reproduced in tests P1 and P2.
- Start with Master only; Business and Personal are templates (approved). Reproduced by the upgrade test.
- Current membership for all dates (decided 1 January). Inferred from code, reproduced in P2 tests: no per-date membership filter.
- Remove bank refused in every case (plan P1). Reproduced in the walk and in the test with Master only, custom profiles, and all archived.
- Scope: nothing added beyond P1 to P5.

## 5. Differences from the plan (embre chose "Keep all six", 2 January 2027)

1. **Review reasons aren't a stored table.** The plan's data model has `review_items (transaction_id, reason, status, resolved_at)`. Reasons are worked out from each row every time instead, so a reason can't be left behind after its cause is gone. Each reason is still resolved on its own, and the row stays in Review while any is left (test "resolving one review reason").
2. **No new `source_account_id` column.** Transactions, balances and coverage already keep the bank account they came from (`account_id`); the permanent identity is `ledger_account_id`. A merge changes only the latter.
3. **Delete isn't blocked by goals yet.** The plan allows deleting only a profile with no goals, enforced by foreign keys. Goals don't exist yet, so every custom profile can be deleted now; the check and the keys come with goals (G3). Deleting still removes only memberships and preferences.
4. **Previews are guarded by the membership version only.** The plan also asks for a hash of the preview's row ids. A stale Auto sort or rule preview is refused when the profile's membership changed; a change to the rows themselves (say, a sync) isn't detected by a hash. **Superseded by the PR 32 fixes (desktop 0.13.1):** a rule is now saved only with its preview's token, which holds the profile, its membership version and every row it fills with its category, so a change to the rows is detected too. See `2027-01-02-profiles-independent-review-response.md`.
5. **Master's check is in the tests, not the upgrade.** The upgrade adds only new tables and Master, and its check refuses any invented profile or membership. The plan's "compute the reports before, compare after" is done by the P4 tests on fixtures rather than on your books during the upgrade. **Changed by embre (2 January 2027, after the PR 32 review): "yes i want it."** In desktop 0.13.1 the Windows upgrade runs the check on your books; see the PR 32 response, section 3.
6. **Templates only fill in the name and the headline report.** The plan doesn't say what a template does; neither picks accounts.

Also disclosed, no decision needed:

- PR 22's rule "removing one side of a confirmed pair sends the other back to Review" no longer applies, because Remove is refused. It returns with Disconnect.
- The independent auditor's test `foxrain-1c-audit.test.ts` expected ledger version 6; it now expects 7 (one line).
- The History wording from F2 changed (finding 2).

## 6. Gaps

- **Not walked:** the join dialog after linking (Plaid Link doesn't run in the harness) and the Different accounts preview (needs two linked copies of one account). Both are covered by tests only.
- **iPhone:** typechecked and covered by the data-layer test; not run on a phone.
- **Not on embre's machine or data:** no real Windows install or upgrade of the real 0.8.2 books; no live bank.
- **Performance** wasn't measured at real data size.
