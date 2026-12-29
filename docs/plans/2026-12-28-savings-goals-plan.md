# Foxrain savings goals plan (revision 4)

29 December 2026 · Krowsingre Publishing · Base: `main` at `a3c76f5` (desktop 0.7.2)

**For audit. Nothing here is built.** Revision 4 answers the [re-audit of revision 3](#re-audit-response-revision-4) (G01 to G06) and lines up with [profiles revision 2](https://github.com/Krowsingre/foxrain/pull/11). The shared foundations that goals used to define are now profiles F1 to F4: transaction classification, account coverage, balance records and categories. Goals only use them. Revision 2's answers to the [first audit](#first-audit-response-revisions-2-and-3) (F01 to F14) still hold, and the table there shows where each one now lives.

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

- **History coverage:** profiles F2. A month qualifies for a goal only if every account in the goal's funding source is `covered` or `no_activity_confirmed` for that month.
- **Categories, flexibility and protected amounts:** profiles F4.
- **Balances:** profiles F3.
- **Flow types, operating surplus and net movement:** profiles F1.

## G2 · Savings capacity

### Goal profile and funding source (G04)

Each goal has two scopes:

- **Goal profile:** where the savings build up and progress is measured (G3.2), for example Rainy Day.
- **Funding source:** the profile whose spare money pays for the goal. By default it's the goal profile, and you can pick another, for example Personal funding a Rainy Day goal.

Capacity always comes from the **funding source's operating surplus** (profiles F1). Transfers from the funding source to the goal profile are contributions, never income. So a Rainy Day profile that holds only a savings account still shows its savings, while Personal shows the capacity that pays into it.

If you change a goal's funding source, or the membership of either profile, the chosen plan is flagged "The accounts behind this plan changed", with a Re-plan option. A plan is never rewritten without you.

### Monthly figures

For each **qualifying month** *m* of the funding source (default window: the last 6 complete calendar months, adjustable from 3 to 12):

- **Actual net** *A(m)*: operating surplus, from whole monthly totals.
- **Irregular paid** *I(m)*: spending in Irregular categories that month.
- **Monthly provision** *P*: the expected monthly cost of Irregular categories (below).
- **Normalized net** *N(m) = A(m) + I(m) − P* (G01). The bills actually paid are added back before the provision is subtracted, so each bill is counted once.

### Provision when history is short (G01)

- **12 or more qualifying months in the last 12:** *P* is the irregular total over those months, divided by 12.
- **Fewer than 12:** *P* is the larger of two figures:
  - the irregular total over the qualifying months, divided by their number;
  - your **known bills** (amount and frequency, entered in Categories, for example insurance $1,200 a year), converted to a monthly amount.
- **No missing months as zero.** If fewer than 12 months qualify and an Irregular category with spending has no known bill, the screen says "Add this bill's yearly amount for a more reliable plan". The figure is still used, marked as an estimate.
- **Audit example:** twelve months with $500 surplus before irregular bills, and a $400 bill in three of them. Actual nets are $100 three times and $500 nine times, $4,800 a year. *P* = $1,200 ÷ 12 = $100, so every normalized net is $100 + $400 − $100 = $400 or $500 + $0 − $100 = $400, and the year still totals $4,800. Revision 3 subtracted *P* from the actual nets without adding the bills back, which gave $3,600. The test checks the annual total and that no bill is subtracted twice.

### Capacity

- **Statistic: 25th percentile by nearest rank.** Sort the values in cents and take the value at rank ⌈0.25 × n⌉, counting from 1, with no interpolation. The method matters. On the audit's double-subtraction example, nearest rank gives $0 and linear interpolation $300, so the plan names it.
- **Capacity** is that statistic applied to the normalized nets *N(m)*, using each month's **lower bound** (below). The median and the actual nets *A(m)* are shown alongside.
- **Rounding:** cents throughout. *P* is rounded down to the cent, and the remainder over 12 months is spread across the first months, so the annual total is exact.

### Bounds for everything unresolved (G06)

Each qualifying month gets a lower and an upper net. Every unresolved item in the funding source widens them by its amount:

| Unresolved item | Lower net | Upper net |
| --- | --- | --- |
| Spending at risk (undecided use, profiles P2) | Counted as spending | Not counted |
| Income at risk | Not counted | Counted |
| Possible duplicate spending (next-phase 1A.2) | Counted (both real) | Not counted (a copy) |
| Possible duplicate income | Not counted | Counted |
| Orphaned duplicate (next-phase 1A.3a) | Counted | Not counted |
| Unpaired possible transfer, money out | Counted as spending | Internal |
| Unpaired possible transfer, money in | Internal | Counted as income |
| Undetermined flow type | Money out counted as spending, money in not counted | The opposite |
| Unconfirmed refund suggestion | Not applied | Applied |
| Conflicting evidence (for example, a possible duplicate that's also a possible transfer) | The worse of the two | The better of the two |

- **Plans use the lower bound.** The screen shows capacity as a range from lower to upper.
- **Blocking:** no finish dates, and a list of what to review, when any month in the window has:
  - missing or incomplete coverage (profiles F2);
  - an amount in an unknown or non-USD currency, which can't be bounded in dollars and is never added to USD figures;
  - income that can't be bounded, such as an undetermined pending deposit with no final amount.
- **No percentage thresholds.** Revision 3's 5% rules are gone: they had no defined denominator and failed when spending was zero. The bounds replace them, so a small unresolved amount in a low-surplus month shows up directly in the lower bound.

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
- Each row of the bounds table, including conflicting evidence.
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

### G3.2 · Progress: estimated, set aside, balances

Every goal has three separate figures.

- **Estimated capacity:** from G2. It's always labelled "estimated" and never counts as saved.
- **Set aside (actual progress):** contributions recorded in a shared allocation ledger.
  - A contribution is a goal, an amount, a date and a source. Sources are `manual`, `transfer` (a confirmed transfer into a pool account), `adjustment` and `withdrawal` (negative).
  - **A transfer funds one goal only (G03).** A unique index on `goal_contributions.transfer_link_id` means a transfer that appears in two profiles still can't fund two goals.
- **Pool accounts:** eligible depository accounts with confirmed USD (profiles F3), in the goal profile with the All transactions filter. You assign part of the balance to each goal.
  - **Assignment limit:** the total assigned across **all** goals in all profiles can't exceed the account's **available** balance (or the current balance if available is null), minus any amount you mark as reserved for something else.
  - **Fresh balances only (G05):** an assignment needs a balance whose `source_as_of` is less than 3 days old. An older or undated balance can't back a new assignment.
  - Nulls never become zero. An unavailable balance shows its last verified value and its date.
  - If the balance drops below what's assigned, the goals are flagged and you reduce the assignments yourself.
  - Assignments follow the permanent account identity, including through profile merges (profiles P1).
- **Starting amount:** one initial contribution. Replanning uses the remaining amount: target minus set aside.
- **A negative month** doesn't reduce what's set aside. It shows as "Behind plan by $X".

### G3.3 · Future money can't be promised twice (G03)

When you **choose** a plan, its monthly saving becomes a **commitment** on its funding source. Before a plan can be chosen:

1. Funding sources whose profiles share any account are treated as **one pool**: the union of their accounts (Master if needed), each counted once.
2. Foxrain works out the pool's capacity month by month with **all chosen plans' cuts at once**. In each category it takes the largest cut any chosen plan requires, because a dollar can only be cut once.
3. The sum of the commitments must not exceed that capacity. If it would, the plan can't be chosen as it is. Foxrain shows the shortfall and offers a smaller monthly amount, a later date, or saving the plan as a **forecast**.

A forecast is a plan you haven't chosen. It's labelled "Forecast · not combined with your other goals" and is never added to anything.

Commitments are rechecked whenever history or membership changes. If they no longer fit, the affected goals show "Your goals now need more than this money provides". Nothing is reallocated without you.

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

- `goals (id, profile_id, funding_profile_id, name, target_cents, target_date, status, created_at, reached_at)`
- `goal_plans (id, goal_id, tier, status [forecast, chosen, superseded], superseded_by, snapshot_json, policy_version, computed_at)`, with at most one `chosen` per goal
- `goal_commitments (plan_id, pool_key, monthly_cents, from_month)`
- `goal_contributions (id, goal_id, amount_cents, date, source, pool_account_id, transfer_link_id UNIQUE, note, created_at)`
- `pool_assignments (ledger_account_id, goal_id, amount_cents, assigned_at, balance_source_as_of)`
- `pool_reserved (ledger_account_id, amount_cents, note)`
- `known_bills (category_id, amount_cents, every_months, next_due)`
- Balances use profiles F3 `account_balances`.

### Failure recovery

- Goal tables are added through a Phase 0 upgrade.
- Choosing a plan (the commitment check and the snapshot write) happens in one transaction.
- Deleting a goal asks first, keeps its contributions, and releases its assignments and commitments.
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
- Two goals funded from overlapping profiles are checked as one pool.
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

## Re-audit response (revision 4)

Checked against revision 3 (`bc7a361`), profiles draft 1 and `a3c76f5`. I agree with all six findings.

| # | Finding | Checked | Response | Where |
| --- | --- | --- | --- | --- |
| G01 | Irregular bills subtracted twice | Reproduced. Nearest rank gives $0, linear interpolation $300, so the method is now named | Agree. *N(m) = A(m) + I(m) − P*, with a provision rule for short history and known bills. Nearest rank specified | G2 |
| G02 | Cuts on spending that isn't there | Reproduced the $0/$400/$400 example | Agree. Cuts are applied to each real month, then the percentile is taken. Ordering is still guaranteed | G3.1 |
| G03 | The same future savings promised twice | By design of revision 3 | Agree. Commitments with a combined check across overlapping funding pools, forecasts labelled as not combined, one goal per transfer | G3.2, G3.3 |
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
