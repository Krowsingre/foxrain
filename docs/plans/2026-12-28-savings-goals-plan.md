# Foxrain savings goals plan (revision 8)

29 December 2026 · Krowsingre Publishing · Base: `main` at `a3c76f5` (desktop 0.7.2)

**For audit. Nothing here is built.** Revision 8 answers the [fifth audit](#fifth-audit-response-revision-8) (findings 5 and 6). Revision 7 answers the [fourth audit](#fourth-audit-response-revision-7) (findings 2, 3, 5 and part of 7). Revision 6 answers the [third audit](#third-audit-response-revision-6) (R01 to R08 as they apply to goals). Revision 5 fixed the funding check that audit's summary described. Revision 4 answers the [re-audit of revision 3](#re-audit-response-revision-4) (G01 to G06) and lines up with [profiles revision 2](https://github.com/Krowsingre/foxrain/pull/11). The shared foundations that goals used to define are now profiles F1 to F4: transaction classification, account coverage, balance records and categories. Goals only use them. Revision 2's answers to the [first audit](#first-audit-response-revisions-2-and-3) (F01 to F14) still hold, and the table there shows where each one now lives.

## What you asked for

Set a financial goal in Foxrain. From your real income and spending, Foxrain helps you set a reasonable target and offers three plans, from the tightest (most effort, finishes soonest) to the easiest (least effort that still works).

## Decided

- **Goals come after profiles** (29 December 2026). Each goal belongs to one profile, which decides which money it sees.
- **The auditor's answers were approved** (29 December 2026):
  - **Tier percentages:** illustrative defaults you can edit, limited by protected amounts and calculated month by month (G3.1).
  - **Personal categories:** the list in profiles F4, including Taxes and reserves, Education and childcare, Household essentials, and Irregular and annual expenses, with debt principal and interest kept separate.
  - **What a goal counts:** its profile's cash flow. Business profit isn't assumed spendable, and an owner draw is money moved in, not earned income (profiles F1).

No questions are open.

## Release gates

| Release | May start after |
| --- | --- |
| G2 (capacity) and G3 (plans) as calculations | Profiles P1 to P5 released, which includes foundations F1 to F4, plus next-phase Phases 0, 1A and 1B |
| Stored goals (G3.2 to G3.4) and the G4 screens | Also next-phase **2B** (portable backup, with every goal table in its export). Removing a bank is unavailable until **2A**, as profiles P1 already requires |
| Cross-device | Goals stay on one device until 2C. The screens say "Goals are saved on this device" |

## Rules for goals

1. **Your history only, on your device.** Integer-cent arithmetic, with no AI and no outside service. No transaction or goal data in logs.
2. **Whole months first, then statistics.** Every capacity figure is worked out from complete monthly totals for each month, then summarized. Category figures explain a plan and never create money.
3. **Estimated is never shown as saved.** Projected capacity, money set aside and account balances are three different figures, labelled differently everywhere.
4. **Uncertainty is bounded or it blocks.** Every unresolved item gets a lower and an upper bound, and plans use the lower one. Anything that can't be bounded blocks finish dates.
5. **The same money can't be promised twice.** This covers money already saved and future contributions.
6. **Not financial advice.** Arithmetic on your past money, with nothing on investing, debt strategy or tax.
7. **Suggestions, not changes.** A plan never changes a transaction, category or rule.

---

## G0 and G1 · Moved to profiles

- **History coverage:** profiles F2. A month qualifies for a goal only if profiles' shared `monthQualifies` function says so for the funding source's accounts (every day covered on every relevant account). Revision 6's older names `covered` and `no_activity_confirmed` are gone (fourth audit finding 3).
- **Categories, flexibility and protected amounts:** profiles F4.
- **Balances:** profiles F3.
- **Flow types, operating surplus and cash change:** profiles F1, including its conservative treatment of `uncertain` legacy rows.

## G2 · Savings capacity

### Goal profile and funding source (G04)

Each goal has two scopes:

- **Goal profile:** where the savings build up and progress is measured (G3.2), for example Rainy Day.
- **Funding source:** the profile whose spare money pays for the goal. By default it's the goal profile, and you can pick another, for example Personal funding a Rainy Day goal.

Capacity always comes from the **funding source's capacity base** *A(m)* below: operating surplus plus funding streams in, minus funding streams out and other money moved out of the pool. Transfers from the funding source to the goal profile are contributions, never income. So a Rainy Day profile that holds only a savings account still shows its savings, while Personal shows the capacity that pays into it.

If you change a goal's funding source, or the membership of either profile, the chosen plan is flagged "The accounts behind this plan changed", with a Re-plan option. A plan is never rewritten without you.

### Monthly figures (R02)

For each **qualifying month** *m* of the funding source, using the default window of the last 6 complete calendar months (adjustable from 3 to 12):

- **Operating surplus** *O(m)*: earned income plus refunds, minus spending, interest and fees, and debt principal (profiles F1). It's the economic result, so a card purchase counts once, when it's made.
- **Funding streams (fourth audit finding 2).** A **funding stream** is a recurring transfer you designate between two pools, such as an $800 owner draw from Business to Personal. It has a planned monthly amount *S*, and it always has **two linked effects**:
  - **Reserved out** at the source: −*S* in every month, whether or not the receiving side has a chosen goal.
  - **Funding in** at the destination: only the **supported** part of *S* (fifth audit finding 5, below). Revision 7 counted the full *S*, so a source with $100 of surplus could appear to fund an $800 goal.
  - If both ends are in the same pool, or you're looking at Master, the stream is internal and has no effect.
  - Financing (loans, credit advances) can never be a stream.
- **Supported amount (fifth audit finding 5).** A stream is only as real as its source's ability to pay it.
  - For each month *m*, the source's **room before its streams out** is its normalized net *N(m)* worked out without any stream out, in the lower-bound scenario, minus the source's own chosen-goal commitments for that month.
  - The streams out of that source are then served in the order you designated them: each one's **supported** amount is min(*S*, what's left of the room, but not below $0).
  - The destination counts only the supported amount as funding in for that month. The unsupported rest is shown as "Not supported by Business's surplus: $700 a month" and is never counted as monthly income.
  - The source still reserves the full *S*, so its own capacity can go negative and then offers no plans. Its goals are protected whether or not it has any.
  - **Chained streams** (Business → Personal → Rainy Day) are worked out in order along the chain, so a downstream stream can only pass on what was supported upstream. Streams that form a loop can't be designated: "Personal already funds Business, so Business can't fund Personal."
  - **Funded from savings instead:** you can choose to fund an unsupported amount from money already held in a source account. That's a one-off **set-aside commitment** against that account's verified available funds minus its reserved amount (G3.2), for the whole length of the plan. It's checked like any other assignment and shown as "from existing savings", never as monthly surplus.
  - **Audit example:** Business has $100 of surplus a month and an $800 stream to Personal. Supported: $100. Business *A* = $100 − $800 = −$700, so Business offers no plans. Personal counts $100, and an $800 goal is refused unless you fund the other $700 a month from existing savings that cover it.
- **Moved out** *M(m)*: every other transfer from the pool to your own accounts outside it, designated or not. Money that has left the pool can't fund the pool's goals.
- **Own goal contributions** *G(m)*: moved-out transfers that are recorded contributions to goals funded **by this pool**. They're added back, because the pool's commitments already account for them (G3.3). Counting them again would be the double count the audit warned about.
- **Funding capacity base** *A(m) = O(m) + Σ streams in − Σ streams out − M(m) + G(m)*.
  - In history, each month's actual stream transfers are replaced by the planned *S* on **both** sides, so the forecast reflects the arrangement going forward. The actual transfers are shown alongside.
  - **Audit example:** Business earns $1,000 a month and sends an $800 stream to Personal, and neither has other costs. Business *A* = $1,000 − $800 = $200. Personal *A* = $800. Together $1,000, not $1,800.
  - **Third audit's example (R02):** Personal gets $2,000 by stream and spends $1,200: *O* is −$1,200, and *A* is $800.
  - **Invariant:** for pools that don't share accounts, their capacity bases add up to no more than Master's. This is checked on every fixture. It isn't enough on its own (the fifth audit's −$700 + $800 = $100 example passes it), so a second check is added: **no pool's funding in exceeds what its sources support**.
- Revision 6's *D(m)* and *C(m)* are replaced: *C(m)* only deducted when the receiving account already funded a chosen goal, which let both pools promise the same money.
- **Irregular paid** *I(m)* and the **monthly provision** *P* are covered below.
- **Normalized net** *N(m) = A(m) + I(m) − P* (G01).

Designating a stream is your decision (source `you`), with its planned amount. Later transfers between the same pair of accounts are matched to it until you change it. The capacity screen of **both** pools lists each stream, its planned amount and its actual transfers. Changing a stream's amount flags every chosen plan in both pools for a recheck.

### Provision per obligation (G01, R07)

The provision is worked out **per Irregular category**, and within it **per known bill**, then added up. Taking the larger of two totals could miss a bill, so it's not used.

- **Known bills:** each has an amount, a frequency and a next due date, and is entered in Bills, with a link from Categories (Payday amendments). The frequency uses Payday's calendar rule: weeks, months, years or a one-off. Foxrain matches each to its observed payments (same category, amount within 10%, date within 15 days of the expected due date). A matched payment counts toward that bill, never twice.
  - **Provision per known bill:** its amount × 12 ÷ months between payments, ÷ 12. This applies even if the bill hasn't appeared in history yet, which covers upcoming commitments.
- **Observed spending not matched to a known bill**, per category:
  - With 12 or more qualifying months in the last 12, the unmatched total ÷ 12.
  - With fewer, the unmatched total ÷ the number of qualifying months, marked as an estimate, with "Add this bill's yearly amount for a more reliable plan".
- **P** = the sum of all per-bill and per-category provisions.
- **Rounding:** each provision is computed in cents. The remainder over 12 months is given one cent at a time to months in calendar order, so 12 monthly provisions add up exactly to the yearly amount. The plan stores every input.
- **Missing months** are never treated as zero.
- **Audit example (G01):**
  - Twelve months with $500 surplus before irregular bills, and a $400 bill in three of them.
  - Actual nets are $100 three times and $500 nine times, $4,800 a year.
  - *P* = $1,200 ÷ 12 = $100, so every normalized net is $400 and the year still totals $4,800.
- **R07 example:** observed irregular spending is car repairs at $600 over 6 months, plus a newly entered $1,200 annual insurance bill not seen yet. *P* = $100 + $100 = $200, not the larger of $100 and $100.

### Capacity

- **Statistic: 25th percentile by nearest rank.** Sort the values in cents and take the value at rank ⌈0.25 × n⌉, counting from 1, with no interpolation. The method matters. On the audit's double-subtraction example, nearest rank gives $0 and linear interpolation $300, so the plan names it.
- **Capacity** is that statistic applied to the normalized nets *N(m)*, using each month's **lower bound** (below). The median and the actual nets *A(m)* are shown alongside.
- **Rounding:** cents throughout. *P* is rounded down to the cent, and the remainder over 12 months is spread across the first months, so the annual total is exact.

### Bounds by outcome (G06, R06)

Each unresolved transaction has a set of **mutually exclusive outcomes**, and each outcome gives a signed effect on *A(m)*. The transaction contributes the **smallest** effect to the lower net and the **largest** to the upper net, **once**, however many reasons it has.

| Unresolved transaction | Possible outcomes (effect on *A*) |
| --- | --- |
| Spending of $x, use undecided (profiles P2) | In this funding source: −x. Not in it: 0 |
| Income of $x, use undecided | In: +x. Not in: 0 |
| Possible duplicate spending | Real: −x. Copy: 0 |
| Possible duplicate income | Real: +x. Copy: 0 |
| Orphaned duplicate spending | Counted: −x. Excluded: 0 |
| **Orphaned duplicate income** | Counted: +x. Excluded: 0, so the lower bound is 0 |
| Unpaired possible transfer out | Spending: −x. Moved out of the pool: −x. Internal to the pool: 0, **only** if a pool account could be the other end. (Revision 7 said "moved out: 0", which contradicted *M(m)*; fifth audit finding 6.) |
| Unpaired possible transfer in | Income: +x. Internal: 0. **Designated funding: only if you've designated it** |
| Undetermined money out | Spending −x, debt principal −x, transfer 0 |
| Undetermined money in | Earned income +x, **financing 0**, refund +x, transfer 0 |
| Unconfirmed refund suggestion on $x in | Refund: +x. Something else: the outcomes of undetermined money in |
| Possible duplicate that may also be a transfer | Real spending −x, copy 0, transfer 0 |

- **Whole calculation (fourth audit finding 7):** an outcome's effect is measured on the final normalized net *N(m)*, **including** its effect on irregular paid *I*, the provision *P* (which every month shares) and the eligible cuts. For each month, the lower bound uses each transaction's outcome with the smallest effect on that month. That may be more pessimistic than any single real scenario, and that's the point.
  - Example: an unresolved $600 car repair that might be a duplicate. Real: it adds to *I* and raises *P* by $50 a month in every month. Copy: no effect. The lower bound uses Real.
- **Transfers out, no double deductions (finding 6):** a confirmed internal pair is 0. A transfer matched to a designated stream counts only through the stream's −*S*, never again in *M(m)*. A recorded own-goal contribution is −x in *M(m)* and +x in *G(m)*. An unpaired possible transfer out is −x in the lower bound.
- **Each transaction once:** the lower and upper nets are the sum, over unresolved transactions, of their min and max effects. A transaction in two lists (for example, a possible duplicate that's also a possible transfer) is one row with the union of its outcomes.
- **Conservative financing and debt:** an uncertain deposit is never assumed to be income in the lower bound. An uncertain payment is always assumed to be money out.
- **Cuts use the same scenario (R06):** G3.1 cuts are worked out on the lower-bound scenario. They apply only to spending that's counted in that scenario, eligible for reduction (profiles F4), and inside the funding source's membership and filters. Spending outside the funding source is never cut.
- **Plans use the lower bound.** Capacity is shown as a range.
- **Blocking:** there are no finish dates, and Foxrain lists what to review, when any month in the window has any of these:
  - coverage that's unknown or has a gap (profiles F2);
  - an amount in an unknown or non-USD currency;
  - a transaction whose outcomes can't be stated, such as a pending deposit with no final amount.

### One-off adjustments

- You can mark a transaction **one-off**, with a reason. That's your decision, and it's kept through pending-to-posted, sync, backup and export.
- A one-off expense is left out of the normalized nets only if its category isn't Irregular. Irregular costs go in the provision instead.
- One-off income is always left out of capacity.
- Actual and adjusted capacity are shown side by side. Reports and progress always use actual transactions.

### Minimum history

With fewer than 3 qualifying months in the window there are no plans. The screen says how many months qualify, and which accounts or months are missing.

### Export

The capacity CSV lists, for each month:

- the coverage state of each account;
- *A(m)*, *I(m)*, *P* and *N(m)*;
- the lower and upper nets;
- every unresolved item, with its effect on the bounds;
- every one-off, with its reason.

The capacity can be rebuilt from it by hand.

### Tests

- Rotating categories ($1,000 income, $400 fixed, $600 in a different category each month) give $0.
- The audit's irregular-bill example: every normalized net is $400, the year totals $4,800, and capacity is $400.
- Fewer than 12 months, with and without known bills.
- Nearest rank checked against the audit's $0 example.
- Irregular pay, a refund-heavy month, a loan advance, an owner draw, and a transfer to an account outside the funding source.
- Each row of the outcomes table, including an orphaned duplicate income (lower bound 0), a disputed refund, and a possible duplicate that may also be a transfer (counted once).
- The audit's owner-draw example: Personal *A* is $800.
- A designated stream is internal in Master.
- A transfer out to an account that already funds a goal isn't available capacity.
- The R07 provision example gives $200.
- Cents are distributed so that 12 provisions add up exactly.
- A month with zero spending.
- Unknown currency blocks and is never summed.
- Missing coverage blocks.
- Capacity rebuilt from the export equals the computed value.

## G3 · Goals and plans

### G3.1 · The three plans, month by month (G02, G06)

Tiers are **effort levels**:

| Plan | Optional | Needed but flexible |
| --- | --- | --- |
| Tightest | 50% | 10% |
| Middle | 25% | 5% |
| Easiest | 10% | 0% |

These are editable illustrative defaults (decided). Fixed and Irregular categories, unreviewed categories and protected amounts are never cut.

**Each tier is applied to each real month, then summarized (G02):**

- For each qualifying month *m* and category *c*, the **cut** is the tier percentage × max(0, spending in *c* that month − *c*'s protected amount), rounded down to the cent. A category whose spending that month is negative after refunds has no cut.
- **Tier net:** *T(m)* = that month's lower-bound normalized net + that month's cuts.
- **Tier monthly saving:** the nearest-rank 25th percentile of *T(m)*.
- **Only real spending is cut.** In the audit's example (nets $0, $400 and $400; optional spending $0, $200 and $200), Tightest's tier nets are $0, $500 and $500, so its saving is $0.
- **The order always holds:** each tier's percentages are at least the next tier's in every category, so every *T(m)* is at least as large too, and the percentile keeps that order. Tightest ≥ Middle ≥ Easiest is checked by a property test on random fixtures.

**Finish dates (G06):**

- A tier's finish date comes from **its own monthly saving**, not the unadjusted capacity. So a negative capacity that the cuts turn positive gets a finish date.
- A tier that saves nothing or loses money each month has no finish date: "This plan doesn't save money each month". There's never a division by zero.
- The finish month is the first month whose cumulative planned saving covers the remaining amount, counting from the month after you choose the plan.

**Deadline plan (separate):**

- With a target date, Foxrain looks for the smallest equal percentage of optional spending that meets it. If that isn't enough, it adds flexible spending, up to Tightest's limits.
- It's calculated month by month in the same way, labelled as its own plan, and shown only when it differs from all three tiers.
- If even Tightest misses the date, Foxrain says so and shows the monthly amount the date needs.

**Other rules:**

- Tiers that give the same saving are shown once, with a note.
- A target that's already met shows the goal as reached.
- A target date in the past or in the current month is refused.
- **Suggested target:** Middle's saving × 12, rounded down to $50. There's no suggestion if Middle saves nothing.
- **Custom plan:** per-category cuts you choose, still limited by the protected amounts.

### G3.2 · Progress: estimated, set aside, balances (R05)

Every goal has three separate figures.

- **Estimated capacity:** from G2. It's always labelled "estimated" and never counts as saved.
- **Set aside:** the goal's **contributions**. This is the single source of truth for progress.
  - Each contribution has a goal, an amount, a date, a source (`manual`, `transfer`, `adjustment` or `withdrawal`) and a **holding account**. The holding account is an eligible pool account in the goal profile with the All transactions filter, or **Outside Foxrain** for money Foxrain can't see.
  - **A starting amount** is a contribution with a holding account, so it's held to the same limits as everything else.
  - **One transfer funds one goal.** `transfer_link_id` is unique. If the transfer is later changed or removed by the bank, or its pair is undone, the contribution becomes `needs_review`. It's shown as "unverified" and left out of verified progress until you confirm it, change it or remove it.
  - **Relinking:** contributions follow the permanent account identity (profiles P1).
- **Reserved amount (fourth audit finding 5):** for each holding account you can set an amount that **isn't for goals**, such as a bill buffer or money set aside for taxes, with a reason. It's your decision and is dated. It defaults to $0 only after you've seen it once; until then the account shows "Set how much of this account isn't for goals".
- **Held per account:** for each pool account, the sum of contributions held there, across all goals in all profiles, must not exceed the **verified available funds minus the reserved amount**:
  - Plaid's **available** balance, when it's present and fresh (`source_as_of` under 3 days old, profiles F3).
  - If available is null, **your stated available amount**. You enter it, it's dated, and it can't exceed the current balance. The current balance itself is never substituted. It's always shown as "You said $X on <date>", never as verified by your bank. It's **fresh for 30 days**; after that it counts as stale and the goal shows last verified.
  - Otherwise there's no verified amount. New contributions to that account can't be recorded as verified.
- **Verified vs. last verified:** if funds are stale, disputed, or below what's held, the goal shows "Last verified $X on <date>". It doesn't show current verified savings. Below what's held, Foxrain also flags the goals and asks you to record a withdrawal or move contributions. It never reduces them by itself.
- **Outside Foxrain** contributions are always shown as "not verified by Foxrain".
- **No duplicate representations:** an account linked twice counts once, by its permanent identity (profiles P1). Money recorded as Outside Foxrain can't also be held in a linked account: if you later link the account it was in, Foxrain asks you to move those contributions to it.
- **Withdrawals** are negative contributions. Replanning uses the remaining amount: target minus verified set aside.
- **A negative month** doesn't reduce what's set aside. It shows "Behind plan by $X".

### G3.3 · Future money can't be promised twice (G03, R01)

When you **choose** a plan, its monthly saving becomes a **commitment** on its funding source, from the plan's start month to its finish month.

**Funding pools (R01).** In the first release, Foxrain doesn't try to divide shared money between overlapping sources:

- A **funding pool** is an exact funding source: one profile, with its member accounts and filters.
- **Overlap rule:** chosen goals whose funding sources share any account must all use the **same** funding pool. If they don't, the plan can't be chosen. Foxrain says "Car is funded from Personal, which shares Card with Business. Fund both from the same profile, or choose a profile that doesn't share accounts." You can make a profile for the combined pool and fund both goals from it.
- Because overlapping goals share one pool, an allocation always exists exactly when the pool's check passes. Each goal draws only from its own pool.
- **Pool check:** the sum of the chosen plans' commitments in each month must not exceed the pool's capacity. Capacity is worked out with all the pool's chosen plans' cuts at once, using the largest cut in each category, because a dollar can only be cut once.
- **Audit example (R01):**
  - Goals 1 and 2 are funded by {A, B}. Goal 3 is funded by {B, C}.
  - The pools share B, so goal 3 can't be chosen while goals 1 and 2 use {A, B}.
  - Within {A, B}, goals 1 and 2 need $800 against $500, so the second is refused.
- **Later option, not in the first release:** a pool-by-pool allocation check that lets overlapping pools coexist. It's left out because surplus belongs to sets of accounts, not single accounts, so a per-account split would invent figures. Revision 5's "check every group" rule would be the starting point, and it would need its own audit.

**Commitment lifetime (R07):**

- **Ends:** a commitment ends at its plan's finish month. It's released when the goal is reached, paused, archived or deleted.
- **Replanning:** replaces a commitment atomically. The old commitment ends and the new one starts in the same transaction, and the pool check runs on the result.
- **Final contribution:** capped at the remaining amount.
- **Deadlines:** checked against the exact date. A month's planned contribution counts at that month's last day, so a goal due 15 March is met only if the plan is complete by the end of February.

**When the check fails**, Foxrain names the pool and the shortfall. It offers a smaller monthly amount, a later date, or saving the plan as a **forecast**.

**Forecasts** are plans you haven't chosen, labelled "Forecast · not combined with your other goals". They're never added to anything.

**Rechecks:** after a change to history or membership, every pool is checked again. A pool that no longer fits is flagged, and nothing is reallocated without you.

### G3.4 · Stored plans

A chosen plan stores a snapshot that reproduces it exactly:

- The policy version and the percentile method.
- For the goal profile and the funding source: ids, names, member accounts with their filters, and coverage states.
- For every qualifying month: *A(m)*, *I(m)*, *P*, *N(m)*, the bounds and *T(m)*.
- The one-offs and known bills used, the capacity and its range, and the currency (USD).
- For each category: id, label at the time, flexibility, protected amount, monthly spending and cut.
- The tier, monthly saving, finish month, contribution schedule, remaining amount, and the commitments in place when it was chosen.

A partial unique index allows **exactly one chosen plan per active goal**. Replanning supersedes the old plan and keeps it. Progress is measured against the snapshot. Corrected figures appear beside it with a Re-plan option, and the snapshot is never rewritten.

### Data model

- `goals (id, profile_id, funding_profile_id, name, target_cents, target_date, status [active, paused, reached, archived], created_at, reached_at)`
- `goal_plans (id, goal_id, tier, status [forecast, chosen, superseded], superseded_by, snapshot_json, policy_version, computed_at)`, with at most one `chosen` per goal
- `goal_commitments (plan_id, pool_profile_id, monthly_cents, from_month, to_month, status [active, released], released_reason)`
- `goal_contributions (id, goal_id, amount_cents, date, source, holding_account_id NULL = outside Foxrain, transfer_link_id UNIQUE, status [verified, needs_review, unverified], note, created_at)`
- `stated_available (ledger_account_id, amount_cents, stated_at)` (your available amount when the bank gives none; fresh for 30 days)
- `account_reserves (ledger_account_id, amount_cents, reason, set_at, seen)`
- `funding_streams (id, from_pool_profile_id, to_pool_profile_id, from_account_id, to_account_id, planned_monthly_cents, designated_at, status)`, replacing revision 6's `funding_designations`
- `known_bills (id, category_id, amount_cents, every_months, next_due)`, with `known_bill_matches (bill_id, transaction_id)`
- Balances use profiles F3 `account_balances`.

### Failure recovery

- Goal tables are added through a Phase 0 upgrade.
- Choosing a plan (the commitment check and the snapshot write) happens in one transaction.
- **Goals are archived, not deleted (fourth audit finding 5),** while any contribution or stored plan refers to them. Archiving releases their commitments and keeps their records. Only a goal with no contributions and no chosen plan can be deleted.
- Every goal table is in the 2B export.

### Tests

- Tier ordering on random fixtures, including the first audit's example ($400 optional, $100 flexible, $180 needed).
- The re-audit's month-by-month example: Tightest saves $0.
- A negative capacity that the cuts turn positive gets a finish date.
- Zero spending.
- Unknown income and unknown currency block.
- A target that's already met.
- A target date in the past, exactly on the date, and one cent short.
- Two goals on one $500 funding source: the second can't be chosen for $500. As forecasts, both are shown, labelled as not combined.
- **R01:** goal 3 on {B, C} is refused while goals 1 and 2 use {A, B}. Within {A, B}, the second $400 goal is refused. Goals on non-overlapping pools are accepted.
- **R05:** a null available balance with no stated amount allows no verified contribution, and current is never used. A removed transfer makes its contribution `needs_review`. A starting amount counts toward the account limit. Stale funds show as last verified.
- **R07:** replanning replaces the commitment atomically. A reached or archived goal releases its commitment. The final contribution is capped. A 15 March deadline needs the plan complete by end of February.
- **Fourth audit, finding 2 (funding streams):**
  - **Disjoint:** Business $1,000 with an $800 stream to Personal gives Business $200 and Personal $800.
  - **Overlapping:** a stream between two accounts in the same pool has no effect.
  - **Chained:** Business → Personal $800, Personal → Rainy Day $300 gives $200, $500 and $300, adding up to Business's $1,000.
  - **New stream with no history:** its planned amount is applied to every month on both sides.
  - **Invariant:** disjoint pools never add up to more than Master.
- **Fifth audit, finding 5:** Business with $100 surplus and an $800 stream: Personal counts $100, and an $800 Personal goal is refused. With $700 a month of verified existing savings set aside for the plan's length, it's accepted and shown as "from existing savings". A chain where the middle pool can't pay passes on only what it received. A stream loop can't be designated. Two streams out of one source are served in the order designated. The source's protection applies with no goals of its own.
- **Fifth audit, finding 6:** a paired internal transfer gives 0. An unpaired possible transfer out gives −x in the lower bound. A transfer matched to a stream isn't also in *M(m)*. An own-goal contribution nets to 0. No transfer is deducted twice.
  - A contribution transfer to this pool's own goal is not deducted twice.
- **Fourth audit, finding 5:** a reserved amount lowers what can be held. A stated available amount older than 30 days is stale. An account linked twice counts once. A goal with contributions can be archived, not deleted.
- **Fourth audit, finding 7:** an unresolved irregular expense that may be a duplicate uses Real in the lower bound, through *P*.
- **Deferred research, not first-release requirements (fourth audit finding 7):** the next four tests belong to the later option in G3.3. The exact-pool rule replaces them in the first release.
- **Revision 5 group rule (deferred):**
  - Goals 1 and 2 need $400 each from {A, B}, with capacity $500.
  - Goal 3 needs $400 from {B, C}, with capacity of {A, B, C} $1,500 and of {B, C} $1,000 or more.
  - Result: the group {1, 2} fails at $800 against $500, so the second goal is refused, even though $1,200 fits within $1,500.
- **Groups that fit (deferred):** a group that only fits as a whole, where every subgroup also fits, is accepted.
- **Separate goals (deferred):** goals on accounts that don't overlap are checked independently.
- **End of deferred tests.**
- **Shared cuts:** the largest cut per category is used, so a dollar is never cut twice.
- **Size limit (deferred):** an 11th chosen goal in one connected group is refused.
- **Rechecking:** after a history change, a group that no longer fits is flagged and not reallocated.
- One transfer can't fund two goals.
- Assignments over the available balance are refused.
- A stale or undated balance can't back an assignment.
- A null balance stays null.
- A Rainy Day goal funded from Personal uses Personal's capacity, and its transfers count as contributions, not income.
- A change to the funding source or membership flags the plan without changing it.
- A snapshot reproduces its plan after a category rename, a flexibility change and a history correction.
- Only one chosen plan per goal.

### Done when

On every fixture, the tiers, the Deadline plan, finish dates, the suggested target, commitments and progress all match hand computation. No screen shows estimated money as saved, and no money is promised twice.

## G4 · Screens and real entry points

- **Windows:** a Goals page in each profile, with:
  - the list of goals;
  - New goal (name, target, optional date, funding source, starting amount);
  - the three plans side by side, with the cuts for each month available;
  - the Deadline plan when it applies;
  - the estimated, set aside and balance figures;
  - the commitment check;
  - the monthly on-track view.
- **iPhone:** the same page, with one plan per card.
- **Categories page:** known bills for Irregular categories.
- Plain labels throughout.
- **Tests beyond the fixtures:**
  - The Electron IPC path end to end on the encrypted database, including the upgrade that adds goal tables.
  - The iPhone data layer on a development build.
  - A Plaid sandbox item with incomplete history, an unavailable balance, and transactions changed and removed after a plan is chosen.
  - Synthetic fixtures are kept separate from sandbox checks.
  - No real data in test output or logs.
  - The interface does no calculation.

---

## Payday amendments (approved 1 January 2027)

The owner approved the [Payday merger plan](https://github.com/Krowsingre/foxrain/blob/claude/payday-revision/docs/plans/2027-01-01-payday/MERGER.md) and its six decisions on 1 January 2027. This section records what that plan changes here. It approves the plan, not building.

- **Order:** G2 to G4 come after saved paydays and the Payday screens in the Payday plan's §4.
- **Known bills live in Bills:** the month-only interval is replaced by Payday's calendar rule (weeks, months, years and one-offs). Bills are edited in Bills, with a link from Categories. One obligation supplies every view.
- **One provision calculation:** per-obligation provisions and their rounding are worked out once, shared with Payday, using cumulative half-up rounding and the two labelled monthly measures (PAYDAY B: Monthly provision and Planned this month).
- **No double deduction:** G2's matched and unmatched handling stays. Money that Payday has already reserved for a bill is not deducted again from capacity.
- **Shared calendar:** Goals uses Payday's calendar. The horizon is 12 months from review plus the next payday.
- **One reservation ID:** goal contributions and Payday holds share one reservation ID per obligation, so the same money can't fund both.
- **Manual goal amounts from day one:** a goal can be set from the user's own entries at once, labelled "Based on your entries", while the G2 and G3 evidence gates still apply before any figure is shown as based on history.
- **Linked payday contributions:** a saved payday's Savings amount can be linked to a goal as a contribution (G4).
- **Backup:** stored goal tables are covered by 2B before they ship.

## Fifth audit response (revision 8)

Checked against revision 7 (`397e5f2`). I agree with findings 5 and 6, and reproduced both: revision 7 gave Personal $800 of funding from a Business with $100 of surplus, and its bounds table gave 0 to money that *M(m)* counts as −x.

| Finding | Response | Where |
| --- | --- | --- |
| 5. Funding streams the source can't afford | Only the supported part counts at the destination, worked out month by month in designation order and along chains; loops refused; unsupported amounts only through set-aside commitments on verified existing savings; new check that funding in never exceeds support | G2 |
| 6. Uncertain transfers out | Moved out is −x in the lower bound; paired internal 0; stream-matched and own-goal transfers are never deducted twice | G2 bounds |

## Fourth audit response (revision 7)

Checked against revision 6 (`3b09b39`). I agree with findings 2, 5 and the goals part of 7, and I reproduced finding 2 with revision 6's formula: $1,800 of capacity from $1,000 of income. Findings 3, 4 and 6 are in profiles revision 4, and finding 1 in next-phase revision 5. Plans only: embre has said not to code.

| Finding | Checked | Response | Where |
| --- | --- | --- | --- |
| 2. Streams between disjoint pools double-promise | Yes | Funding streams with two linked effects: reserved out at the source, funding in at the destination; all other moved-out money leaves the pool; own goal contributions added back once; disjoint-pools invariant | G2 |
| 3. Old coverage names | Yes | Uses profiles' `monthQualifies` | G0 |
| 5. Reserved funds and goal history | Yes: revision 6 dropped the reserved amount | Reserved amount per holding account; stated amounts labelled and fresh for 30 days; no duplicate representations; goals archived while referenced | G3.2, failure recovery |
| 7. Deferred tests; bounds through the whole calculation | Yes | Revision 5 tests marked deferred; outcomes measured on *N(m)* including *P* and cuts | G2 bounds, tests |

## Third audit response (revision 6)

Checked against revision 4 (`c5b4abb`), revision 5 (`b691817`) and `a3c76f5`. I agree with every finding that applies to goals. R03, R04 and R08 are answered in profiles revision 3, with the profile parts of R02. The Phase 0 and backup safeguards are in the next-phase plan.

| # | Finding | Checked | Response | Where |
| --- | --- | --- | --- | --- |
| R01 | Pooled check approves unfundable goals | Reproduced: $1,200 within $1,500 while goals 1 and 2 need $800 from $500 | Agree. First release: overlapping goals must share one exact funding pool, so an allocation exists exactly when the pool check passes. Per-pool allocation across overlapping pools is a later option. | G3.3 |
| R02 | Owner-draw funding and cash vs. economic measures | Reproduced: −$1,200 operating surplus, $800 actually available | Agree. Capacity base is operating surplus plus designated funding in, minus committed out. Financing can't be designated. Cash change is defined in profiles F1. | G2, profiles F1 |
| R05 | Current balance substituted for available; one source of truth | Yes: revision 4 allowed it | Agree. Contributions are the only truth. Held-per-account limit uses available or your stated amount, never current. Changed transfers go to `needs_review`. Last verified is labelled. | G3.2 |
| R06 | Bounds reversed for orphaned income; double counting | Yes: the orphaned row was spending-only | Agree. Mutually exclusive outcomes with signed effects, each transaction counted once, and cuts in the same scenario. | G2 |
| R07 | Provision by total; commitment lifetime | Agree | Per-bill and per-category provisions, exact cent distribution, commitment end and release, atomic replanning, exact deadlines. | G2, G3.3 |

## Re-audit response (revision 4)

Checked against revision 3 (`bc7a361`), profiles draft 1 and `a3c76f5`. I agree with all six findings.

| # | Finding | Checked | Response | Where |
| --- | --- | --- | --- | --- |
| G01 | Irregular bills subtracted twice | Reproduced. Nearest rank gives $0, linear interpolation $300, so the method is now named | Agree. *N(m) = A(m) + I(m) − P*, with a provision rule for short history and known bills. Nearest rank specified | G2 |
| G02 | Cuts on spending that isn't there | Reproduced the $0/$400/$400 example | Agree. Cuts are applied to each real month, then the percentile is taken. Ordering is still guaranteed | G3.1 |
| G03 | The same future savings promised twice | By design of revision 3 | Agree. Commitments with a combined check across overlapping funding pools, forecasts labelled as not combined, one goal per transfer | G3.2, G3.3 |
| A01 | Pooled check approves goals that can't all be funded (third audit) | Reproduced: $1,200 within $1,500, but goals 1 and 2 need $800 from accounts that provide $500 | Agree. Every group of chosen goals is checked against the accounts it can draw on, without per-account capacities, which would invent figures. The example is a test. | G3.3 |
| G04 | Goal scope vs funding source | Agree | A separate goal profile and funding source. Transfers count as contributions. Changes flag the plan | G2 |
| G05 | Coverage and balance evidence | Agree | Coverage bounds and statement confirmation (profiles F2). Balance freshness from `source_as_of`, available balance, reserved amounts, nulls kept (profiles F3, G3.2) | Profiles F2 and F3, G3.2 |
| G06 | Uncertainty bounds and finish-date edge cases | Agree. Revision 3's "zero capacity means no finish date" contradicted its own formula | Bounds for every unresolved item replace the 5% thresholds. Finish dates come from each tier's own saving | G2, G3.1 |

## First audit response (revisions 2 and 3)

These answers still hold. Where a section has moved, the table shows where it is now.

| # | Finding | Now in |
| --- | --- | --- |
| F01 | Category medians invented money | G2 (whole months) |
| F02 | Dates don't prove history | Profiles F2 |
| F03 | Cash flow isn't P&L | Profiles F1, G2 |
| F04 | Estimated surplus isn't progress | G3.2 |
| F05 | Balances unverified | Profiles F3, G3.2 |
| F06 | Some gaps must block | G2 (bounds and blocking) |
| F07 | Tiers not ordered | G3.1 |
| F08 | Edge-case arithmetic | G2, G3.1 |
| F09 | Personal rows with business categories | Profiles F4 |
| F10 | Flexibility too broad | Profiles F4, G3.1 |
| F11 | One-offs inflate capacity | G2 |
| F12 | Frozen plans incomplete | G3.4 |
| F13 | Release gates | Release gates; profiles P1 (Remove bank) |
| F14 | Real entry points | G4 |

## Not in this plan

- Investment, debt payoff strategy or tax advice.
- Shared goals with other people.
- Notifications. The on-track view appears when you open Foxrain.
