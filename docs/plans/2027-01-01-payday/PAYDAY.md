# Payday | What it does and how it works

[Start here](README.md) · [Seven original mockups](Payday_iPhone_Development_Plan.pdf) · [Merger plan](MERGER.md)

## The idea in one minute

Payday answers **“What can I spend from this paycheck after allowing for my obligations and savings?”** Someone who can afford their bills over a year can still run out of money in a particular week. Rent, a vehicle payment and utilities might all fall together. An annual insurance bill may arrive before enough paychecks have passed to cover it.

Enter each bill once, including its amount, frequency and next due date. Tell Foxrain when take-home pay arrives and how much to save. On payday, confirm the actual check and see three amounts. The user can set money aside in one account, use separate accounts or make transfers independently. Foxrain records the decision. It does not instruct a bank to move money.

| Amount | Meaning |
|---|---|
| **Bills** | This check’s contribution toward upcoming expenses, including annual costs, plus any chosen buffer and approved catch-up. It differs from the running balance already reserved. |
| **Savings** | An agreed amount for future needs. It can be a fixed sum, a percentage of actual take-home pay or a sum of goal allocations. The same commitment can appear in several views and is funded once. |
| **Spending** | The remainder of this check after Bills and Savings. It includes everyday necessities unless already covered by a bill. A protected minimum is a floor inside Spending. |

Daily purchase tracking is optional. A plan based only on pay and bills can give a paycheck allowance. But it makes no claim that the money is safe to spend until the bill list, the starting bill funds (an amount, an explicit $0, or Unknown) and protected needs are all known. Unknown stays distinct from $0. With one bill entered, the result is an estimate of the costs entered so far, and is labelled that way. A manual balance alone never establishes Remaining spending (MERGER §6.4). Reporting how much remains today requires enough recorded activity for the period (§5). A manual balance without that activity never establishes Remaining spending.

## Where it came from

The reference video presents Payday Pots as a Google Sheets template. The following observations capture the behavior that inspired the proposed iPhone app.

| Video time | Observation |
|---|---|
| 03:11 to 03:42 | A cluster of bills causes a timing problem. Looking backward at purchases alone fails to explain the next shortage. |
| 03:45 to 04:14 | Record monthly, quarterly and annual expenses, including events like Christmas. Start from today with whatever is already set aside. |
| 04:52 to 05:13 | The sheet groups income and bills by frequency. It shows weekly, every two weeks, every four weeks, monthly, quarterly and yearly entries. It includes a savings amount and optional bills buffer. |
| 05:17 to 05:29 | A payday view shows the three allocations and major upcoming payments over the next three months. It warns about the first year of saving for a large bill. |
| 05:37 to 06:05 and 07:27 to 07:52 | A portion of a future insurance payment comes from each check. The spending amount belongs to the current pay period. |

The narration, spreadsheet frames and worked examples use different figures. The visible sheet shows $3,626.67 income, $2,624.58 bills, $300 savings and $702.08 spending. The displayed allocations fall one cent short. With those first three inputs Foxrain gives $702.09 to spending. The original sheet’s hidden precision and formulas are unknown. The algorithm below is a proposed implementation.

## Walkthrough

### 1. Start with a paycheck

Ask for take-home pay, frequency and next payday. Preview the next three dates in the household time zone. Support weekly, every two weeks, every four weeks, twice monthly and monthly. Allow multiple income sources, irregular or one-off deposits and date overrides. Show expected and actual amounts separately. A future estimate cannot be spent or recorded as received automatically.

One pay source and one bill are enough for a first estimate. Unfinished setup is kept only once saved paydays exist (README First launch). Before that, it lives in memory only. Before a coverage claim, ask the user to review the bills list and enter existing bill funds, including an explicit zero. In a manual plan with saved paydays, create an internal planning record under Master without requiring a bank or a second profile. The estimate that isn't saved creates no record. A planning record alone adds no cash to the ledger.

### 2. Add bills once

Capture name, amount, repeat rule and next due date. Add optional category, paying account, buffer, estimated amount, end date, notes and reminder in context. Support the six video frequencies and one-off obligations. Include holidays, insurance, registration, subscriptions, utility estimates and recurring grocery allowances. Avoid including groceries both as a recurring bill and in the protected spending floor.

Show an approximate share as the user types. For example, $1,100 yearly is about $91.67 per monthly check with 12 equal checks. Also check the first actual due date. The size of the usual contribution does not establish that the next payment is funded.

### 3. See what is coming

- **Upcoming** lists unpaid amounts by local due date. Show the next few items on Home, with a link to the full list, calendar, count, total and largest upcoming item. The three-month window starts today and excludes the corresponding date three calendar months later. Clamp that end date to the last valid day. Show overdue balances separately and include them in the funding check.
- **By frequency** groups recurring definitions for fast editing. A bill detail explains its next due date, estimated share, coverage, history and related transactions. A pooled balance cannot be independently assigned in full to every bill.
- **Actions** include Paid, Partly paid, Change date, Skip once, Edit this payment, Edit this and future payments and Archive. Preserve the original occurrence identity through overrides. Show how a change affects the next split before saving. Retain settled history and outstanding amounts on archive.
- **Actual amount differs.** Ask whether the new amount applies once or changes the estimate going forward. Apply credits, refunds and reversals to their linked event. Recalculate future needs without modifying closed records.

### 4. Review the payday

1. Settle the previous period’s checklist. Offer **All paid as planned** for explicit confirmation, or individual exceptions. Leave unpaid amounts open. Ask the user to confirm the bills balance and the date it represents. Apply a correction as the difference only.
2. Ask **How much arrived?** Prefill expected income. Allow an amount change, delayed check, skip or partial receipt. Track each deposit separately even when several are shown for one date.
3. Show Bills, Savings and Spending with **Why these amounts?** and **Adjust split**. Include upcoming bills, protected amounts and the effect of any one-time changes. When the plan falls short, lead with the first affected date and size of the gap.
4. Let the user move money independently. **Record payday** saves allocations, references and confirmation together. A clear note says “No money moves in Foxrain.” If the actual transfer is entered separately, link it to this allocation.
5. Show the saved split, next payday and **View record**. Reopening or retrying must return the same receipt. Corrections reverse and replace the affected record with a reason and timestamp. Keep later decisions intact and flag dependent plans for review.

### 5. Between checks

The first release shows **Planned spending** only. Remaining spending waits until the conditions below can be met. Completing 1A and 1B isn't enough on its own.

Show **Planned spending** when based on a split alone. Show **Remaining spending** only for an identified period and funding scope with sufficient recorded activity. Compute it from recorded allowance, explicitly carried funds, eligible purchases and linked refunds. Keep transfers and separately funded bill payments out of that deduction. Show overspending as a gap. If the evidence is incomplete, label the figure as an estimate or ask for review. Always keep actual bank balances distinct.

At period end offer carryover, assignment to savings, or starting a new allowance. Carryover is off by default. Turning it off resets the next allowance shown. It doesn't erase the money or make it available twice. Example: an $800 allowance with $650 of complete eligible activity leaves $150 **unassigned**. Moving it to a goal needs a confirmation. With incomplete activity the remainder is **unknown**, not $150. Preserve any unassigned cash and any shortfall. Resetting the display must never erase money or create a transfer. New savings assignments follow the same confirmation and funding checks as other contributions.

## Proposed calculation contract

Use shared TypeScript functions on iPhone and Windows. Store money in integer minor units. Begin with USD. Use checked integer or exact rational intermediates and explicit rounding. Percentage targets round once to cents. Use local calendar dates rather than elapsed hours. Keep immutable IDs, inputs, dates, scope and calculation version on receipts.

### A. Generate schedules

- Add 7, 14 or 28 days for week rules. Four weeks can produce 13 occurrences where a monthly schedule has 12. Count the real dates, including years with an extra payday.
- Monthly, quarterly and annual repeats clamp to the last valid day and then return to the original anchor. Preserve Feb 29 for leap years. Preview both twice-monthly dates and reject accidental collisions within the same rule.
- A weekend or holiday adjustment moves one occurrence unless the user changes the series. Use the source rule ID and original date to identify it. Distinct deposits on the same day remain distinct.
- Check bills before the first payday against available starting reserves. Keep any unpaid remainder as an immediate need. Do not include it a second time in a later annual total.

### B. Compute ordinary contributions

Use the original 12-month cycle anchored on the first planned payday, inclusive of its start and exclusive of the next anniversary. Keep that anchor stable. Use a separate rolling lookahead for deadlines so changing the date on Home cannot rewrite the split.

Let B be the cycle’s bill costs, P the expected take-home total, and p the expected amount of one check. Ordinary share = B × p ÷ P. With equal checks this approximates B divided by the actual check count. Allocate cents using cumulative rounding.

```text
previous = 0
for each deposit in stable date and ID order
    cumulativePay += expectedPay
    cumulativeBills = roundHalfUp(B * cumulativePay / P)
    ordinaryShare = cumulativeBills - previous
    previous = cumulativeBills
```

**Two monthly measures, one obligation.** The same obligation and calendar feed both, under different labels:
- **Monthly provision** is the Goals normalisation: annual cost ÷ 12, with the goals plan's remainder policy. It's used for historical capacity.
- **Planned this month** is the sum of that month's dated check shares, from the algorithm above. It's used for paydays.

They reconcile over the cycle to the cent, but not month by month. Never subtract both from capacity. Example: $636 a year with 53 equal Friday checks in 2027 gives a $53 monthly provision and $12 per check. January (five checks) plans $60, and February (four checks) plans $48.

**Cents across bills and checks.** A tie-break by bill ID alone isn't enough.
- Example: $1.01 and $1.02 across five equal checks.
  - Rounding the total cumulatively gives check totals of **41, 40, 41, 40, 41** cents.
  - Rounding each bill cumulatively and adding gives **40, 41, 41, 41, 40**.
  - The first check has no tie, so a tie-break can't reconcile the two.
- **Rule (revision 4).** This replaces revision 3's greedy rule, which audit 4 showed can reach a check with no valid allocation.
  - The **cumulative target** through each check comes from the cumulative rounding of all bills together. The check's own contribution is that target minus the previous one, and it can be zero, as in PAY-17's second check.
  - **Hard constraints:**
    - each bill's running total never decreases;
    - it never exceeds the bill;
    - the bills' running totals add up to the cumulative target through that check, so their increments add up to that check's contribution;
    - at the last check, each bill ends at its amount.
  - **Band:** prefer keeping each bill's running total within its exact share rounded down or up.
  - **Future feasibility comes first.** A choice is allowed only if the rest of the schedule can still meet the hard constraints and the band. This is checked over the remaining checks, for example as a bounded integer flow.
  - **Then preferences:** among the allowed choices, bills get the extra cent by largest fractional remainder, then stable bill ID.
  - If no choice keeps the band everywhere, the hard constraints alone decide.
    - Deviation is measured as the largest absolute gap, in cents, between any bill's running total and its exact share, summed over this and later checks.
    - The smallest deviation wins. Ties go to the fewest bills outside the band, then stable bill ID.
    - The hard constraints can always be met.
    - This branch gets its own test, built by forcing it in a fixture, because no natural case has needed it so far.
  - Confirmed allocations are frozen. An edit is rebased on each bill's remaining need over the remaining checks. A confirmed cent is never silently taken back.
- **Audit 4 counterexample:** bills A, B, C of $1.01, $1.04 and $5.00, with deposits of $333, $1 and $666.
  - Revision 3's rule gives 34, 35, 166 at the first check, and the second check then can't balance.
  - This rule gives running totals (34, 34, 167), then (34, 34, 167), then (101, 104, 500).
  - Per-check totals: 235, 0 and 470.
- **Tests:**
  - the counterexample, in both input orders;
  - $1.01 / $1.02 over five equal checks: check totals 41, 40, 41, 40, 41 in either order;
  - 1, 1 and 3 cents over six equal checks, with IDs A, B, C;
  - two one-cent bills over two checks;
  - a one-cent bill over three checks;
  - **frozen edit:** freeze PAY-16's first check (20 and 21 cents), then cut the first bill from 101 to 100 cents. The remaining 80 and 81 cents spread over four equal checks as 40, 41, 40, 40, and the first receipt is unchanged.
- This rule was checked with a script. It reproduces the audit's valid sequence and the frozen-edit totals. It found an allocation in all 4,004 small schedules the audit used (three bills of 1 to 12 cents, 2 to 12 equal checks). That's evidence, not proof, so the fallback stays.

**What the annual check covers.** The rule that the cycle's shares equal its bill cost covers **ordinary funding plus advances applied to that obligation, each once**. It excludes continuing reserves and buffers.
- A confirmed advance is credited to its obligation immediately, even before the bill is paid.
- Example: a one-off $1,200 bill funded by $100 ordinary plus a $1,100 advance reconciles to $1,200, with nothing collected later.
- The advance is shown as its own line, so "$1,200 funded, nothing more to collect" can be explained.
- Goals G2's normalization includes only the costs that G2's one-off rules keep. A cost that G2 excludes isn't forced to match a historical provision.

Initialize cumulativePay to zero. If P is zero or unknown, ask for income and show obligations without dividing. On a missed check, revised bill or adjusted split, freeze confirmed entries. Reprice the remaining ordinary bill need over the remaining expected deposits. Keep top-ups and buffers distinct from ordinary shares. Every catch-up is one of two kinds, chosen and shown before confirming:
- An **advance** for a named obligation is credited once against that obligation's remaining need. Later ordinary shares for it stop when it's paid.
- A **continuing reserve** is kept only for later obligations or a target the user chose.

Example: a one-off $1,200 bill is due right after the first of 12 monthly checks. It's paid by the usual $100 plus a $1,100 advance. The 11 remaining checks then collect nothing for it, unless the user keeps a reserve on purpose. Preserve surplus as a reserve, show its effect, and require confirmation before releasing it. If revised ordinary need is negative, schedule zero additional ordinary funding and surface the excess for review.

Group same-day checks for display.

**Intended payday group.** Charge a fixed savings target and fixed buffer once per funding pool and **intended payday group**, not per arrival date. Each expected paycheck occurrence keeps its ID. Its parts keep their own actual clearance times.
- Example: a $1,000 Friday paycheck arrives as $600 on Friday and $400 on Saturday. With $100 fixed savings and a $20 buffer, the remainder is **$880**. Charging both dates would leave $760.
- The late part can be retried, reversed and reapplied without charging again.
- A genuinely separate Saturday payday gets its own group.
- Percentage targets round the cumulative amount and post the difference. At 10%, two five-cent parts owe one cent in total, not two.

For partial arrivals, deduct amounts already recorded for that group and recompute only the outstanding portion. Never assume that the second check cleared. Flag a shortfall if it is delayed.

### C. Test dated coverage

1. Start with the amount already reserved as of the user’s balance check. Include each confirmed event after that instant once. Replace forecasts with actuals as evidence arrives.
2. Simulate scheduled contributions and payments in date order. Check a bill before a same-day deposit unless earlier availability is confirmed. A later deposit cannot cure a prior missed deadline retroactively.
3. Run at least 12 months forward from the review and through the first subsequent payday. Include the next occurrence of each known annual obligation and any known later deadline requiring funding now. The three-month panel is a display window only.
4. Report the first negative date, the gap on that date and the deepest cumulative deficit before the next available paycheck. Use that deepest deficit as the immediate top-up need. For a later gap, offer installments across eligible checks before the deadline. Simulate again after each change. Never sum multiple cumulative deficits for the same missing money.
5. A one-time top-up builds or restores a reserve. Show its projected year-end balance. Do not quietly charge it again at rollover. Carry forward actual funds, outstanding obligations and existing commitments.
6. Test each check separately. A positive annual average cannot justify an unaffordable individual payday. Reject double commitments across sources and retain any uncovered deficit.

### C2. Protected necessities in dated coverage

Check dated bills and protected necessities **together**, before any discretionary savings. They're one need for the interval up to the next usable deposit:

- Need = bills due before the next usable deposit + protected necessities for that interval.
- Example: a $100 deposit clears and the second is delayed. Bills due before the next usable deposit total $120, and protected living costs for that interval are $50. The need is $170, so the gap shown is **$70**, even with savings paused. Reserving the whole $100 for bills would show only $20 missing and hide the other $50.
- Never spend an uncleared paycheck. The user can record money actually received without confirming a split that can't balance.

**Where the floor comes from.** Profiles F4 stores protected amounts per category per month.
- Convert them into a dated schedule.
- Take away what a scheduled bill already covers. For example, $400 of monthly groceries with $100 covered by a scheduled bill leaves $300 to protect, once across the month.
- Spread the $300 over that month's eligible checks, earlier needs first. Two equal checks could protect $150 each if timing allows.
- Never add $300 to each check, and never drop the whole category because one bill exists.

**Keep restricted money separate.** Bills money and protected necessities live in different places: necessities sit inside Spending. So one combined gap can't decide a Bills top-up.
- Example: $100 is already restricted to Bills, $20 has just cleared, an $80 bill is due and $50 of necessities are needed.
  - Bills is covered, with $20 of restricted surplus.
  - Necessities are short by **$30**.
  - Pooling everything would report only $10.
- Show each shortage separately. Offer to release restricted surplus only if that's allowed, and only when the user confirms.
- Never turn a necessities shortage into an extra Bills charge.

**Dating necessities.** When only a monthly floor is known, it's spread evenly by day across the month, unless the user dates a need.
- Example: $100 of groceries needed on February 2 with the next payday on February 10. It's funded from the January 27 check if eligible. Otherwise the February 2 shortfall is shown.
- A month with no checks is funded from amounts set aside earlier, carried forward exactly once.

There is one protected-amount record, shared with Goals. Goals sees it per category per month, and Payday sees it per check.

### D. Close the split

```text
Bills = ordinary share + selected buffer + approved catch-up
Savings = approved contributions funded by this check, each counted once
Spending = actual take-home pay - Bills - Savings
```

Protect everyday necessities and previously committed amounts. A percentage, flat target and named goal must declare whether a goal is inside the savings target or additional. Default to showing it inside and ask before increasing the total. If a check cannot cover the plan, show the shortfall and alternatives. Allow checking the opening balance, correcting dates, using genuinely uncommitted funds or explicitly amending savings or goals. Never silently lower protected spending, mark an unfunded bill paid, or display a negative amount as available. Save unresolved pay received separately from confirming a balanced split.

## Reference household for both platforms

Illustrative monthly pay of $3,600 on the first, $300 desired savings and no extra buffer. Start June 1, 2027.

| Bill | Schedule | Annual cost |
|---|---|---:|
| Rent | $1,500 on the 2nd monthly | $18,000 |
| Truck | $425 on the 3rd monthly | $5,100 |
| Electricity | $160 on the 5th monthly | $1,920 |
| Childcare | $300 on the 15th monthly | $3,600 |
| Car insurance | $1,100 on June 10 yearly | $1,100 |
| Registration | $280 on October 12 yearly | $280 |
| Total | 12 equal checks | $30,000 |

**With $1,100 already reserved.** Bills receive $2,500, Savings $300 and Spending $800. June costs $3,485 and ends with $115 reserved. July and August cost $2,385 each. June through August contains 13 payments totaling $8,255.

**With $0 already reserved.** After the first three bills, $415 remains. Insurance produces a $685 shortfall June 10. Childcare increases it to $985 June 15. Only when the protected spending floor is explicitly zero and the user approves, the original mockup’s one-time split of $3,485 / $115 / $0 works. Restore the normal target in July.

**With $200 protected for necessities and $0 reserved.** Even with savings reduced to zero by agreement, only $3,400 can go to Bills. Show a remaining $85 gap. Preserve the $200 and offer a review. The original shortfall mockup needs this additional branch.

**Year two of the empty-start case:**
- June ends at $0 after the $985 catch-up.
- July to May add 11 × $115, less October's $280, which leaves $985 at the end of May.
- Next June's $2,500 brings the total to $3,485, which covers June exactly.
- The $985 alone can't pay the $1,100 premium. A delayed June deposit needs a fresh timing check.

## How to adapt the seven reference screens

| Original PDF | Integrated location |
|---|---|
| Page 1, Payday | Personal Home. Keep the prominent amount, split, next bill, History and primary action. |
| Page 3, Plan | Home → Edit payday plan. Reuse the same income, savings, buffer, balance and preference records as their other entry points. |
| Page 3, Add bill | Bills → Add bill. Keep the four main inputs and live explanation. |
| Page 4, Review payday | Home → Review payday. Add same-day deposit status and any missing funds. |
| Page 4, Recorded | Home → View record. Maintain a receipt and correction history. |
| Page 5, Bills | Bills → Upcoming / By frequency. Retain the three-month total and add calendar access. |
| Page 5, Shortfall | Home and Bills share one warning and preview. Apply the protected spending check above. |

The PDF preserves the standalone concept. The unified proposal replaces its separate app, three-tab navigation, persistence stack and single-plan assumptions. The mockups are visual references, not evidence of a working build.
