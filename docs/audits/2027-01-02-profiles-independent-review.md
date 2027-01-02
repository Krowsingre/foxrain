# Foxrain 0.13.0 | Independent response review

2 January 2027 UTC · [PR #30](https://github.com/Krowsingre/foxrain/pull/30) merged at `bce1828` · [PR #31](https://github.com/Krowsingre/foxrain/pull/31) merged at `58786105b100b2a8e6c2fde364171c39768a723c`

**Close both remaining PR #30 items. Keep three issues open on #31.** The most important issue is that saving a rule can categorize transactions the user never saw in the preview. The fixes below fit the [existing profiles plan](../plans/2026-12-29-profiles-plan.md). No additional feature or redesign is proposed.

## PR #30 response verified on the current code

The [response addendum](2027-01-02-phase-1c-fix-verification-response.md) addresses both points from the [previous review](https://github.com/Krowsingre/foxrain/pull/30#pullrequestreview-6587110955).

- **C7, currency group keys.** The desktop and iPhone lists both use the same four fields, including currency code and state. I repeated the USD 10 and EUR 20 example. The labels and projected keys were distinct. A state-only change invalidated the old preview, left history empty, and allowed a fresh apply and undo.
- **C2, transfer wording.** I entered two manual rows separately, confirmed the suggested pair, then edited the $20 debit to $25. The match still had evidence `mentions_account`, but the helper now returned “Changed since you entered it”. I also verified explicit transfers, either side deleted, the missing-side note and rejection. Both clients use the shared helper and suppress confirmation when a side is missing.

The Windows tests that were pending at the last review passed. The [merge workflow](https://github.com/Krowsingre/foxrain/actions/runs/53227211462) also succeeded.

## PR #31 findings

### 1. High | A stale rule preview can change additional transactions

[Profiles audit §5 item 4](2027-01-02-profiles-audit.md) says a membership change invalidates the rule preview. That is true of the context checker in isolation. The actual rule save never supplies the context or preview for that check.

- **Sync between preview and save.** A proposed Town Cab rule preview showed one $10 match. Sync added a $20 match without changing profile membership. Saving the rule categorized both rows, including the second one the user never confirmed.
- **Membership change.** A second fixture showed one inside match and zero outside. Removing checking changed the membership version from 2 to 3. A fresh preview showed the match was now outside. The original save path still accepted the request and changed it.
- **Control.** An outside match explicitly disclosed in a current preview was categorized successfully. Global rules are intended to work this way.

**Cause.** In `shared/ledger.ts`, `rulePreview` computes a plan with a profile, but `addRule` takes only text and category and recomputes the whole plan. The desktop `rules:add` handler and iPhone `books.addRule` omit the profile and preview. Both forms can also save while a newer preview is pending. The existing membership test exercises the request gate using Auto sort, not the rule save.

**Correction and acceptance.** Keep the saved rule global. Bind the immediate bulk change to the displayed preview, including profile ID, membership version, inputs and affected IDs with their proposed categories. Recheck inside the write transaction. If stale, write nothing and show the new preview. Disable save while the matching preview is pending and discard outdated responses. Exercise the real save path on both clients, including the transaction dialog's rule shortcut. Verify the unchanged case still works.

### 2. Medium | A membership conflict looks like a duplicate and the CSV does not reconcile

I merged two account identities whose profile filters conflicted. There was a $25 business expense, a $35 personal debit and no duplicates. The new P&L calculation correctly excluded the $25 from the headline and showed $25 at risk. The shared display helper nevertheless called it “Possible duplicate expenses”. The CSV showed $25 in that same summary category, while the transaction marked `profile_membership` and every other row had zero in `at_risk_expense`.

**Cause.** The aggregate in `profitAndLoss` now includes membership conflicts. The row contributions in `reportCsv` still use only the earlier duplicate predicate. Both the CSV summary and `shared/format.ts` function `provisionalLines` still describe the whole risk total as duplicates.

**Correction and acceptance.** Use consistent risk contributions for the P&L and CSV rows. Distinguish membership conflicts from possible duplicates in both summaries. Assert that the sum of row risk cents equals the summary, including when both reasons occur in the same period. Keep the headline unchanged until the conflict is resolved.

### 3. Medium | Transfer Review can show a pair when the selected profile has no side in that month

I used a suggested $500 transfer out of checking on December 31 and into savings on January 2. The custom profile contained only savings.

| Savings profile | Transfer count | Listed pairs | Expected |
| --- | ---: | ---: | ---: |
| December | 0 | 1 | 0 |
| January | 1 | 1 | 1 |

**Cause.** `reviewCounts` requires one row to satisfy both the profile and date conditions. `transferLinks` uses separate existence checks, so the checking side can supply the date while savings supplies membership.

**Correction and acceptance.** Use one qualifying row for both predicates, then show the other side as context. Repeat with the checking-only profile, both accounts and Master. Keep confirmed movement and cash totals unchanged. This finding concerns the Review list.

## Assessment of the six disclosed differences

These are recommendations for the owner. PR #31 is already merged. The written report still describes the six decisions as pending. Merge status alone does not establish approval.

| Item | Recommendation |
| --- | --- |
| 1. Computed review reasons | Accept for current open questions. Resolving one reason leaves the others. The approach does not provide the planned history of when each reason was resolved. |
| 2. Existing source account ID | Accept. The existing account ID preserves the originating account while permanent group membership changes. |
| 3. Goal deletion guard deferred | Accept for the current phase with no goals. Keep the guard and foreign keys in the planned goals work before a goal can reference a profile. |
| 4. Guarding previews with membership version alone | Do not accept. Finding 1 shows the save can bypass even that check. |
| 5. Master reconciliation only in tests | Keep the planned upgrade check. The v7 migration verifies Master and membership table contents. The upgrade test compares raw counts and the sum of transactions. A separate post-upgrade fixture checks known figures. Neither compares actual pre- and post-upgrade reports on the user's books. |
| 6. Templates only prefill name and headline | Accept. Membership remains an explicit choice. |

I independently ran the previous v6 ledger and the current v7 migration on one synthetic database containing business, personal, manual, foreign-currency and pending entries. Both sides reported $1,000 income, $40 expenses and $943 cash change. Daily totals matched. This is a passing sample, with no observed migration loss.

## Verification and handoff

- **232/232** current repository checks passed locally outside the dedicated safe-upgrade suite. This includes the existing profiles tests and the four cases addressed in the PR #31 review. I also ran four focused PR #30 follow-up checks and the separate v6-to-v7 comparison.
- **One control passed and four checks failed** in the [new independent file](../../desktop/test/profiles-independent.test.ts). The first finding has two reproductions. The file is deliberately outside the default test command.
- My runs used Node 24 with a SQLite compatibility adapter, adapted module and fixture paths, temporary books and synthetic bank responses. I inspected the client source and did not run installed apps, native encryption, live banks or personal books. The tests reproduce ledger behavior, not an observed UI session.

From `desktop/` on the audit branch with project dependencies installed, run

```sh
npx --no-install tsx --test test/profiles-independent.test.ts
```

Please verify on the native driver and record the results against the three findings. When adding a preview parameter, adapt the tests to submit the captured preview through the real save path. The tests should check refusal without writes, then successful application after a fresh preview. This review changes no application code, migration or release configuration.
