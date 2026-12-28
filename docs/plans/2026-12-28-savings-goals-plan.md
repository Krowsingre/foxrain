# Foxrain savings goals plan (draft 1)

28 December 2026 · Krowsingre Publishing · Base: `main` at `a3c76f5` (desktop 0.7.2)

**For audit. Nothing here is built.** This plan is separate from the [next-phase plan](https://github.com/Krowsingre/foxrain/pull/9) (revision 3, awaiting review) and does not change it. It uses that plan's release template, cross-cutting rules and provenance values.

## What you asked for

Set a financial goal in Foxrain. Using your real income and spending, Foxrain helps you set a reasonable target and offers three plans, from the tightest (cut hardest, finish soonest) to the easiest (smallest cuts that still get there).

## What the code says today, and what that changes

Earlier outline checked against `a3c76f5`:

| Outline assumption | What the code does | Consequence |
| --- | --- | --- |
| Foxrain knows your spending by category, such as rent, groceries and dining | The categories are a **business** (Schedule C) set: Supplies, Meals, Rent or lease, Utilities and so on. Personal transactions are kept but have no categories of their own, and auto sort deliberately leaves groceries, medical, entertainment and similar uncategorized. | A savings goal is about your own money, which is mostly **personal** spending. Foxrain needs personal categories before it can suggest personal cuts (G1). |
| Income and expense totals are ready to use | Totals come from the P&L, which counts **business rows only** (`is_business = 1`). | The goal needs its own view of cash flow covering both business and personal rows (G2), built on the next-phase plan's single reporting policy. |
| Spending can be split into fixed, flexible and optional | Nothing records this. Plaid's own category codes are stored for each transaction (`plaid_primary`, `plaid_detailed`) and can give a first guess. | A per-category **flexibility** setting (G1), guessed from Plaid codes, confirmed by you. |
| Account balances give a starting point | `accounts.current_balance_cents` is stored at each sync. | A goal can start from a chosen account's balance, or from zero. |
| Clean totals | Duplicates, transfers, refunds and currency are what PR 9's Phases 0, 1A and 1B fix. | Goals are built **after 1A and 1B**. Before that, every number below would be unreliable. |

## Dependencies

- **Phase 0** (safe upgrades): goals add tables.
- **Phase 1A** (correct totals) and **1B** (use, transfers, refunds, currency): a goal plan built on doubled rows, unpaired transfers or unverified currency would be confidently wrong.
- Goals do **not** need 2A, 2B or 2C. Once 2B exists, goals are included in backups.

## Cross-cutting rules for goals

1. **Plans come from your history only.** Plain arithmetic on your own data, on your device. No AI and no outside service.
2. **Never a clean-looking plan from dirty data.** If the months used contain anything that would make a report Provisional (next-phase rule 7), the goal screen says so, shows the amount at risk, and labels every plan "Based on provisional totals".
3. **Not financial advice.** The screen states plainly that the plans are arithmetic on past spending. It recommends nothing about investing, debt or taxes.
4. **Suggestions, not changes.** A plan never changes a transaction, category or rule.

---

## G1 · Personal categories and flexibility

- **Scope:**
  - A personal category set beside the business set: Housing, Utilities (home), Groceries, Dining out, Transport, Insurance (personal), Health, Subscriptions, Shopping, Entertainment, Personal care, Gifts and giving, Debt payments, Other personal, plus Personal income. You can add, rename and remove categories.
  - Each expense category gets a **flexibility**: **Fixed** (rent, loan payments, insurance), **Needed but flexible** (groceries, fuel, utilities) or **Optional** (dining out, entertainment, subscriptions, shopping).
  - Auto sort fills personal rows from Plaid's codes into the personal set, using the same provenance and the same "never overrides your choice" rule as business auto sort.
- **Data model:** `categories.scope` (`business` | `personal`); `categories.flexibility` (`fixed` | `flexible` | `optional` | NULL for income and transfers); `categories.flexibility_source` (`default` | `you`).
- **Migration:** existing categories become `scope = 'business'`, with no change to any report. Personal categories are added. Existing personal rows stay uncategorized until the next auto sort. They're only filled where empty and not a manual blank (1A.4).
- **Failure recovery:** Phase 0.
- **Tests:**
  - Business P&L totals are identical before and after (business categories and `is_business` untouched).
  - A personal row is never put in a business category by auto sort, and the reverse.
  - Changing a category's flexibility changes no transactions.
  - Manual blanks stay blank.
- **Done when:** a month of personal transactions can be sorted into personal categories, each with a flexibility you've confirmed or accepted.

## G2 · Cash-flow baseline

- **Scope:** a monthly view of money in and money out across **all** your accounts, business and personal, using the next-phase plan's single reporting policy (rule 1). It's the base for every goal number.
  - **Money in:** income rows from both scopes. Transfers between your own accounts and card payments are excluded (1B.2).
  - **Money out:** expense rows from both scopes, grouped by flexibility.
  - **Months used:** the last 6 complete months by default (3 to 12, your choice). The current month is never used.
  - **Baseline figure** for each category: the **median** of the chosen months, not the average, so one unusual month (a vacation, a repair) doesn't distort it. The screen shows both.
  - **Uneven income:** money in uses the **lower of** the median and the 25th-percentile month, and says which, so a plan isn't built on your best months.
  - **One-offs:** you can mark a transaction "one-off" to leave it out of the baseline only. It still counts in reports.
- **Minimum history:** fewer than 3 complete months of transactions on the accounts you include means no plans. Instead: "Foxrain needs at least 3 full months of history to suggest a plan. You have N."
- **Data model:** `transactions.baseline_exclude` (0/1, source `you`); `goal_settings (months_used, accounts_included)`.
- **Tests:**
  - A hand-computed fixture of 6 months with a vacation spike, uneven income, an internal transfer, a card payment and a refund (1B.3) produces the exact medians, percentiles and monthly net.
  - The baseline excludes transfers and card payments.
  - A Provisional month is flagged.
  - Fewer than 3 months gives no plans.
- **Done when:** the baseline matches the hand-computed fixture to the cent and can be exported (CSV columns month, category, scope, flexibility, amount, in_baseline).

## G3 · Goals and the three plans

### What a goal is

- **Name**, **target amount**, optional **target date**, and a **starting amount**: zero, a number you type, or a chosen account's current balance.
- **Progress** is tracked one of two ways, chosen when you create the goal:
  - **Account balance:** a savings account you link (from `current_balance_cents`), or
  - **Monthly surplus:** money in minus money out each month after the goal started.

### How the three plans are built

Let *S* be your current monthly surplus from the baseline (money in minus money out). Each plan names cuts by category, adds them up to a monthly saving *M*, and gives a finish date. The cuts are fixed rules, not guesses:

| Plan | Optional categories | Needed but flexible | Fixed |
| --- | --- | --- | --- |
| **Tightest** | Cut 50% | Cut 10% | Not cut |
| **Middle** | Cut 25% | Cut 5% | Not cut |
| **Easiest** | The **smallest equal percentage** across optional categories that reaches the target by your date, capped at 50% | Only if optional cuts alone aren't enough, the smallest percentage up to 10% | Not cut |

- **Monthly saving:** *M = S + total cuts*. If *S* is negative, the cuts must first cover the shortfall, and the plan says so.
- **Finish date:** (target − starting amount) ÷ *M*, rounded up to whole months.
- **With a target date:** each plan shows whether it reaches the date. If even Tightest doesn't, Foxrain says so and shows the earliest date Tightest reaches and the monthly amount the date would need. Easiest isn't offered. Foxrain never proposes cutting fixed costs.
- **Without a target date:** Easiest uses the Middle cuts halved, and all three show their finish dates.
- **Reasonable target help:** when you create a goal, Foxrain suggests a target from the Middle plan over 12 months (*12 × M* for Middle, rounded to $50). You can take it or type your own.
- **Every number is visible:** each plan lists every category it cuts, with "you spend $X a month, the plan has $Y". The percentages are shown and you can edit them per category, creating a **Custom** plan beside the three.

### Choosing and following a plan

- You pick one plan (or Custom). Foxrain stores the plan's per-category monthly limits at that moment, so later changes to history don't move the goalposts.
- **Each month:** "On track" or "Behind by $X", per goal, and per category against the chosen plan's limit.
- **Re-plan** recomputes from the latest baseline and keeps the old plan in history.

### Data model

- `goals (id, name, target_cents, target_date, start_cents, start_date, progress_mode, progress_account_id, status, created_at)`
- `goal_plans (id, goal_id, tier, monthly_saving_cents, finish_month, chosen, computed_at, baseline_months, provisional)`
- `goal_plan_lines (plan_id, category_id, baseline_cents, limit_cents, cut_pct)`

### Failure recovery

Goals are added in one Phase 0 upgrade. Deleting a goal asks first and removes only the goal and its plans.

### Tests

- The Tightest and Middle cuts on the G2 fixture match hand-computed values. Easiest finds the smallest percentage that meets the date (edge cases: exactly on the date, one cent short).
- A negative surplus. A target Tightest can't reach by the date. No target date.
- Fixed categories are never cut.
- The chosen plan's limits are frozen after history changes.
- Progress works by account balance and by surplus.
- A provisional baseline labels every plan.
- Changing percentages makes a Custom plan and leaves the three plans unchanged.

### Done when

On the fixture, all three plans, their finish dates and the suggested target match the hand computation exactly. The goal screen never shows a plan from provisional data without the label.

## G4 · Screens

- **Windows:** a **Goals** page in the menu with a list of goals, a New goal form (name, target, optional date, starting amount, progress mode), the three plans side by side with their cuts, and the monthly on-track view. Plain labels throughout.
- **iPhone:** the same page, with one plan per card.
- **Categories page:** a Flexibility column and a Business / Personal switch.
- **Tests:** the screens are checked against screenshots, and the numbers come only from G2 and G3 functions. There is no calculation in the interface.

## Open questions for you

1. **What a goal counts.** This plan counts **all** money in and out, business and personal, because saving comes from your total cash flow. Another option is personal only, with your business's net profit counted as one income line. Which do you want?
2. **Tier percentages.** 50% and 10% for Tightest, and 25% and 5% for Middle, are starting values. Should they be different, or editable in Preferences?
3. **Personal category list.** Is the G1 list right for you, or should some categories be added or removed?

## Not in this plan

- Investment, debt payoff or tax advice.
- Shared goals with other people.
- Notifications. The on-track view appears when you open Foxrain.
