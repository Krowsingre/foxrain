# Foxrain savings goals plan (revision 2)

29 December 2026 · Krowsingre Publishing · Base: `main` at `a3c76f5` (desktop 0.7.2)

**For audit. Nothing here is built.** Revision 2 answers the [audit of draft 1](#audit-response) (14 findings, F01 to F14). This plan is separate from the [next-phase plan](https://github.com/Krowsingre/foxrain/pull/9) (revision 3, awaiting review) and doesn't change it. It uses that plan's release template, cross-cutting rules and provenance values (`you`, `rule`, `plaid`, `account`, `legacy`).

## What you asked for

Set a financial goal in Foxrain. Using your real income and spending, Foxrain helps you set a reasonable target and offers three plans, from the tightest (most effort, finishes soonest) to the easiest (least effort that's still workable).

## What the code says today

Checked against `a3c76f5`:

| Area | What the code does | Consequence |
| --- | --- | --- |
| Categories | A single business (Schedule C) set. `categories.name` is globally unique. `applyRules` and `applyPlaidCategories` fill any blank row without checking `is_business`, so **personal rows may already carry business categories**. | Personal categories need their own identity, and existing mixed rows need review, not silent reclassification (G1). |
| Totals | The P&L counts business rows only. | Goals need their own report purposes (G2), not personal rows added to the P&L. |
| History coverage | `ledgerMonths` lists months that have any transaction. The server requests 730 days but passes only `next_cursor` and `has_more` back; Plaid's history-complete status is discarded. | Foxrain can't tell a quiet month from missing history (G0). |
| Balances | `accounts.current_balance_cents` only, for every account type, with no time, currency or available balance. Plaid can return cached balances. | Balance-based progress needs verified, eligible, timestamped balances (G3.2). |
| Removing a bank | `removeBank` deletes its accounts and transactions. | Goals can't reference accounts until removal is nondestructive (release gates). |

## Release gates (F13)

| Release | May start only after |
| --- | --- |
| G0, G1, G2 | Next-phase Phases 0, 1A and 1B are **released and their acceptance tests pass** on Windows (and on iPhone for the iPhone version). Not before, and not on today's ledger. |
| G3, G4 (stored goals) | Also **2B** (portable backup, with every goal table in its export) and **2A** (nondestructive disconnect). If G3 is wanted sooner, it must instead block removing any account a goal references and provide a recovery path. The gate is one or the other, decided at G3 review. |
| Cross-device | Goals are **device-local** on Windows and on iPhone until 2C exists. The screens say "Goals are saved on this device". |

## Rules for goals

1. **Your history only, on your device.** Integer-cent arithmetic, no AI, no outside service. No transaction or goal data in diagnostic logs (F14).
2. **Whole months first, then statistics (F01).** Savings capacity comes from complete monthly totals. Category figures explain a plan; they never create money.
3. **Estimated is never shown as saved (F04).** Projected capacity, money set aside, and account balances are three different things, labelled differently everywhere.
4. **Gaps block; uncertainty labels (F06).** Missing coverage, unknown currency or a missing account stops planning. Bounded uncertainty gives a conservative range.
5. **Not financial advice.** Arithmetic on past money, nothing about investing, debt strategy or tax.
6. **Suggestions, not changes.** A plan never changes a transaction, category or rule.
7. **No silent inference of past intent** (next-phase rule 5).

---

## G0 · History coverage (F02)

- **Scope:** Foxrain knows, per account and per month, whether it has the complete history for that month.
  - **Server:** `/sync` passes through Plaid's history status from `/transactions/sync` (`transactions_update_status`: `NOT_READY`, `INITIAL_UPDATE_COMPLETE`, `HISTORICAL_UPDATE_COMPLETE`). Both the Worker source and the paste-ready `server/dashboard/foxrain-worker.js` are updated.
  - **Ledger:** per account, the earliest date covered once history is complete, the time of the last successful sync (next-phase 1A.6), and whether the historical download finished.
  - **A month counts as covered** for an account when the historical download is complete, the month begins on or after the covered start date, and the account had a successful sync after the month ended. A covered month with no transactions is a real zero. An uncovered month is **missing**, never zero.
  - **Selected accounts:** a month qualifies for planning only if every included account covers it.
- **Data model:** `account_coverage (account_id, history_status, covered_from, status_seen_at)`.
- **Migration:** existing accounts start as `unknown`. The next full sync fills the coverage. Until it does, goals show "Waiting for full history from <bank>".
- **Failure recovery:** a sync that fails keeps the last known coverage; a stale account (no success in 3 days) makes the current months uncovered.
- **Tests:** quiet month with complete history counts as $0; a month before `covered_from` is missing; `INITIAL_UPDATE_COMPLETE` only (not historical) gives no planning; one stale account blocks the month for the selection; a Plaid sandbox item tested in both states.
- **Done when:** no month is used for planning without coverage on every included account.

## G1 · Personal categories (F09, F10)

- **Scope:**
  - Business and personal categories are separate, with stable ids. The same name may exist in both scopes. Uniqueness moves from `name` to `(scope, name)`.
  - **Personal set:** Housing, Home utilities, Groceries, Household essentials, Dining out, Transport, Personal insurance, Health, Education and childcare, Subscriptions, Shopping, Entertainment, Personal care, Gifts and giving, Debt payments (principal), Interest and fees, Taxes and reserves, Irregular and annual expenses, Other personal; Personal income. Editable, renamable; a category used by any transaction or plan is **archived**, never deleted.
  - **Compatibility:** a business row only takes a business category, a personal row only a personal one, and transfer categories only fit transfers. Enforced in manual edits, rules (preview and apply, next-phase 1A.5), auto sort, pending-to-posted carry-over, and later imports.
- **Legacy mixed rows:** existing rows marked personal that carry a business category keep it, marked `legacy`. Review lists them under "Personal transactions with business categories" with a suggested personal category; nothing changes without your confirmation.
- **Flexibility (F10):** each personal expense category has
  - a type: **Fixed**, **Needed but flexible**, **Optional**, or **Irregular** (annual or occasional bills, provisioned monthly, see G2), with `flexibility_source` `default` or `you`;
  - a **protected amount** per month that's never suggested for cutting.
  - **Unreviewed defaults are cautious:** until you confirm a category, it's treated as Needed but flexible with its whole baseline protected, so nothing is cut that you haven't looked at. A rule or Plaid code that sorts a transaction says nothing about flexibility.
- **Data model:** `categories.scope`, `categories.archived`, `categories.flexibility`, `categories.flexibility_source`, `categories.protected_cents`, unique `(scope, name)`. Transaction category source gains `legacy` for mixed rows.
- **Migration:** existing categories become `scope = 'business'` with no report change; personal set added; mixed rows marked; verified by counts inside the Phase 0 transaction.
- **Tests:** business P&L identical before and after; auto sort, rules and carry-over never put a personal row in a business category or the reverse; a legacy mixed row keeps its category until confirmed; a referenced category can be archived but not deleted; unreviewed categories produce no cuts.
- **Done when:** every personal row is either in a personal category, uncategorized, or listed for review, and no automatic path crosses scopes.

## G2 · Cash flow and savings capacity (F01, F03, F06, F11)

### Report purposes (F03)

The next-phase plan's single reporting policy gets an explicit **purpose**: `business_pnl` (today's report, unchanged), `personal_cash_flow`, and `combined_cash_flow`. Eligibility (duplicates, pending, currency, use) is shared; what counts as money in and out differs by purpose.

Each transaction is classified into one **flow type**:

| Flow type | Personal cash flow | Notes |
| --- | --- | --- |
| Earned income (wages, personal income) | In | |
| **Owner draw / money from the business** | In | A transfer from a business account to a personal one, or a row you mark. Business revenue itself is **not** personal money. |
| Refund | Reduces the category it refunds (next-phase 1B.3) | |
| Loan proceeds, credit advances | Not income | Shown separately as financing. |
| Debt principal payments | Out, as a **commitment** (Fixed) | |
| Interest and fees | Out | |
| Spending | Out, by category | |
| Internal transfer between included accounts | Ignored | Next-phase 1B.2 pairing. |
| Transfer to or from an **account outside the selection** | Out or in, as "moved outside these accounts" | Shown as its own line; a transfer to a savings account you include as the goal pool is a contribution (G3.2), not spending. |

**Default purpose for goals:** `personal_cash_flow`, with owner draws as income. `combined_cash_flow` (business and personal accounts together, business profit not assumed spendable) is an opt-in view. This is open question 1, still yours to decide.

### Savings capacity (F01)

1. For each **qualifying month** (G0), compute the month's **net** = money in − money out, from whole monthly totals for the chosen purpose and accounts.
2. Add the **irregular provision**: for each Irregular category, its total over the last 12 covered months ÷ 12, subtracted from every month's net (so an annual insurance bill is spread, and a quiet month for it doesn't look like savings).
3. **Capacity** = the **25th percentile** of the monthly nets (nearest-rank on the sorted cents values, no interpolation), and never more than the median. With uneven income this lands on a weaker month by construction.
4. Category baselines (median per category) are shown only as context for cuts. The plan text says "Your usual month" from whole months, never from summed category medians.

The audit's example (income $1,000, fixed $400, $600 spent in a different category each month) gives nets of $0, $0, $0 and capacity $0. It's a permanent test.

### One-off adjustments (F11)

- You can mark a transaction **one-off** with a reason. It's a decision (`source = 'you'`), carried through pending-to-posted, sync, backup and export.
- One-off **expenses** are excluded from the adjusted nets only if their category isn't Irregular (repairs and annual bills belong in the provision instead). One-off **income** is always excluded from capacity (never assumed to repeat).
- The screen shows **actual** and **adjusted** capacity side by side. Reports and goal progress always use actual transactions.

### Minimum history and blocking (F06)

- Fewer than **3 qualifying months** in the window (default the last 6 complete calendar months, 3 to 12): no plans, with the reason.
- **Blocking gaps** (no plan dates): any included account without coverage, unverified or foreign currency amounts in the window, undecided use above 5% of money out, or unpaired possible transfers above 5% of money out. The screen says what to review.
- **Bounded uncertainty** (plans shown, as a range): possible duplicates and orphaned duplicates in USD. Capacity is shown as a range from "if they're real" to "if they're copies"; plans use the lower end.
- Amounts in unknown or other currencies are **never** added to USD figures, including uncertainty.

### Calendar rules (F08)

Months are calendar months in the device's local time zone, using the transaction's date as Plaid gives it (no time). The current month is never used for capacity.

- **Data model:** `transactions.flow_type`, `flow_type_source`; `transactions.one_off`, `one_off_reason`, `one_off_decided_at`; `goal_settings (purpose, months_window, accounts_included)`.
- **Export:** the baseline CSV lists every month with coverage status, money in and out by flow type, irregular provision, net, adjusted net, and every one-off with its reason, so the capacity can be rebuilt by hand.
- **Tests:** rotating categories (audit F01 example) gives $0; irregular pay; an annual bill; a refund-heavy month; loan proceeds not counted as income; owner draw counted; a transfer to an excluded account; a quiet but covered month as $0; a missing month blocks; foreign currency blocks and is never summed; possible duplicates give a range; capacity rebuilt from the export equals the computed value.
- **Done when:** capacity matches hand computation on every fixture to the cent and can be rebuilt from the export.

## G3 · Goals and plans

### G3.1 · The three plans (F07, F08, F10)

Tiers are **effort levels**, always ordered: Tightest ≥ Middle ≥ Easiest in cuts, so Tightest always finishes soonest.

- **Reducible amount** per category = max(0, baseline − protected amount). Fixed and Irregular categories, unreviewed categories and categories with negative net spending have no reducible amount.
- **Default cuts** (editable illustrative defaults, open question 2):

| Plan | Optional | Needed but flexible |
| --- | --- | --- |
| Tightest | 50% of reducible | 10% of reducible |
| Middle | 25% of reducible | 5% of reducible |
| Easiest | 10% of reducible | 0% |

- **Monthly saving** for a tier = capacity + its cuts, in cents, each cut rounded **down** to the cent.
- **Finish month** = the first month in which the remaining target is covered, computed by integer division rounded up, starting the month after the plan is chosen. A tier with monthly saving ≤ 0 has **no finish date** ("This plan doesn't save money each month"), never a number.
- **With a target date:** each tier shows whether it meets it. Separately, Foxrain may show a **Deadline plan**: the smallest equal percentage of optional reducible spending (then flexible, up to the Tightest limits) that meets the date. It's labelled as its own plan, not one of the three, and only shown when it differs from all three. If even Tightest can't meet the date, Foxrain says so and shows the monthly amount the date needs.
- **Fewer distinct plans:** if two tiers produce the same monthly saving (for example no optional spending), they're shown once with a note, not as fake choices.
- **Target already met:** no plans; the goal shows as reached.
- **Invalid dates:** a target date in the past or this month is refused.
- **Suggested target:** Middle's monthly saving × 12, rounded **down** to $50; none if Middle saves nothing.
- **Custom plan:** you can edit any category's cut; protected amounts and fixed categories still can't be cut.

### G3.2 · Progress: estimated, set aside, and balances (F04, F05)

Three separate figures on every goal:

- **Estimated capacity:** from G2. Always labelled "estimated". Never counts as saved.
- **Set aside (actual progress):** money you've assigned to the goal, as **contributions** in a shared **allocation ledger**:
  - A contribution is an entry `(goal, amount, date, source)`. Sources: `manual` (you entered it), `transfer` (a paired transfer into a goal pool account, which you confirm), `adjustment` (a correction you make), `withdrawal` (negative).
  - One pool of money can't be counted twice: the sum of all goals' set-aside amounts drawing on a pool account can't exceed what's been assigned from it, and an assignment can't exceed the account's verified balance.
- **Account balance (pool):** an eligible account you choose as a goal's pool, with the part of its balance assigned to each goal.
  - **Eligible accounts:** depository cash accounts only (checking, savings, money market), with confirmed USD currency. Credit, loan and investment accounts can't be pools.
  - **Balance record:** current and available balance, currency, time observed, and source (`sync` or `balance refresh`). Shown as "Balance as of <time>". A balance older than 3 days is marked stale and doesn't count towards new assignments.
  - **Assignment:** you assign an amount of the balance to each goal (for example $2,000 of $3,500 to "Emergency fund"). Total assigned across goals ≤ the verified balance. If the balance drops below what's assigned, Foxrain flags the goals and asks you to reduce assignments; it doesn't silently reduce progress.
  - **Unavailable balance, reconnect, duplicate link, account disconnected:** progress keeps its last verified value with "balance not available since <time>"; never reset to zero. Assignments follow the permanent account identity (next-phase 1A.1).
- **Starting amount:** an initial contribution, counted once. Replanning uses the **remaining** amount (target − set aside), never the original start.
- **Negative months** don't reduce set-aside money; they show as "Behind plan by $X" against the plan's expected contributions.

### G3.3 · Stored plans (F12)

When you choose a plan, Foxrain stores a **snapshot** that can reproduce it exactly:

- Policy version and purpose; included account ids (permanent ids) and their coverage; the qualifying months and every monthly net; irregular provisions; one-offs used; capacity; currency (USD); uncertainty range.
- Per category: id, label at the time, flexibility, protected amount, baseline, cut percentage, limit.
- Tier, monthly saving, finish month, contribution schedule (expected set-aside by month), the remaining amount at that time.
- **Exactly one chosen plan per active goal**, enforced by a partial unique index. Replanning creates a new snapshot, marks the old one `superseded` with a link to its successor, and keeps it.
- **Progress** is measured against the chosen snapshot's schedule. If history is later corrected, Foxrain shows "Your past months changed since this plan was made" with the corrected figures beside the snapshot's, and offers Re-plan. It never rewrites the snapshot.

### Data model

- `goals (id, name, target_cents, target_date, status, created_at, reached_at)`
- `goal_plans (id, goal_id, tier, status [suggested, chosen, superseded], superseded_by, snapshot_json, policy_version, computed_at)` with one `chosen` per goal
- `goal_contributions (id, goal_id, amount_cents, date, source, pool_account_id, transfer_link_id, note, created_at)`
- `pool_assignments (account_id, goal_id, amount_cents, assigned_at)`
- `account_balances (account_id, current_cents, available_cents, currency_code, observed_at, source)`

### Failure recovery

Goal tables are added through a Phase 0 upgrade. Deleting a goal asks first, keeps its contributions in history, and releases its pool assignments. All goal tables are in the 2B backup export.

### Tests (F08 edge cases included)

- Tier ordering holds on random fixtures (property test: Tightest saving ≥ Middle ≥ Easiest), including the audit's F07 example ($400 optional, $100 flexible, $180 needed): Easiest no longer exceeds Middle; a Deadline plan is shown separately.
- Capacity 0 and negative: no finish dates, no division by zero.
- Target already met; target date in the past; exactly on the date; one cent short.
- Suggested target rounds down.
- Protected amounts, fixed, irregular, unreviewed and negative categories are never cut.
- Two goals on one $500 surplus: neither shows it as saved; two goals on one pool can't be assigned more than the balance.
- Credit account can't be a pool; stale balance doesn't count for new assignments; unavailable balance keeps last value.
- Withdrawal reduces set-aside; replanning uses the remaining amount.
- Snapshot reproduces the plan after a category rename, a flexibility change and a history correction.
- Only one chosen plan per goal.

### Done when

On every fixture, the three plans, any Deadline plan, finish dates, suggested target and progress figures match the hand computation, and no screen shows estimated capacity as saved money.

## G4 · Screens and real entry points (F14)

- **Windows:** a Goals page (list, New goal, three plans side by side with their cuts, Deadline plan when it applies, set-aside and balance figures, monthly on-track view). **iPhone:** the same page, one plan per card. Categories page gets Scope, Flexibility and Protected amount. Plain labels throughout.
- **Tests beyond the shared fixtures:**
  - The Electron IPC path end to end (main-process handlers on the encrypted `better-sqlite3-multiple-ciphers` database, including the Phase 0 upgrade that adds goal tables).
  - The iPhone database path on a development build (expo-sqlite with SQLCipher).
  - A Plaid sandbox item: incomplete initial history (`INITIAL_UPDATE_COMPLETE`), balance unavailable, transactions modified and removed after a plan is chosen.
  - Synthetic fixtures and sandbox checks are kept separate. No real transaction or goal data in test output, logs or crash reports.
  - The interface does no calculation; numbers only come from G2 and G3 functions.

---

## Open questions for you

These are yours to decide. The auditor's recommendation is noted for each.

1. **What a goal counts.** Personal cash flow only, combined, or both? *Auditor recommends:* personal cash flow by default, with money moved from the business counted as income; combined as an opt-in view. Business profit is not assumed spendable. (This revision is written that way, pending your answer.)
2. **Tier percentages.** *Auditor recommends:* keep 50%/10% (Tightest) and 25%/5% (Middle) as editable illustrative defaults, with protected spending and ordered tiers, and the deadline-matching plan calculated separately. This revision adds Easiest at 10%/0% so tiers are always ordered.
3. **Personal category list.** *Auditor recommends:* add Taxes and reserves, Education and childcare, Household essentials, and Irregular and annual expenses, and keep debt principal and interest separate. This revision includes those.

## Audit response

Checked against `a3c76f5`, PR #9 revision 3 and draft 1 (`627df0d`). I agree with all 14 findings.

| # | Finding | Checked | Response | Where |
| --- | --- | --- | --- | --- |
| F01 | Category medians invent money | Arithmetic reproduced: $600 vs $0 | Agree; draft 1's method was wrong. Capacity from whole monthly nets (25th percentile, irregular provision). Audit example is a test. | G2 |
| F02 | Dates don't prove history | Yes: `ledgerMonths` uses distinct dates; the server drops Plaid's history status | Agree. G0 coverage per account and month; missing ≠ zero. | G0 |
| F03 | Cash flow is not P&L | Yes: totals are business-only | Agree. Report purposes and flow types; owner draws; financing and commitments separate. | G2 |
| F04 | Estimated surplus isn't progress | By design of draft 1 | Agree. Allocation ledger, one pool counted once, estimated vs set aside vs balance. | G3.2 |
| F05 | Balances unverified | Yes: only `current_balance_cents`, any account type | Agree. Depository and USD only, timestamped, assignments, no reset on gaps. | G3.2 |
| F06 | Some gaps must block | Agree | Blocking vs bounded; no mixing currencies. | G2 |
| F07 | Tiers not ordered | Reproduced the $400/$100/$180 example | Agree. Effort tiers always ordered; Deadline plan separate. | G3.1 |
| F08 | Edge-case arithmetic | Agree | Integer cents, round down, no finish date at ≤ 0, remaining amount on replan, calendar rules. | G2, G3.1 |
| F09 | Personal rows may already have business categories | Yes: `applyRules` and `applyPlaidCategories` ignore `is_business`; `name` is globally unique | Agree. Scoped ids, legacy mixed rows for review, compatibility everywhere, archive not delete. | G1 |
| F10 | Flexibility too broad | Agree | Protected amounts, cautious unreviewed defaults, Irregular type, no cuts on negative spending. | G1, G3.1 |
| F11 | One-offs inflate capacity | Agree | Irregular provision; one-off income always excluded; actual vs adjusted shown; one-offs are decisions. | G2 |
| F12 | Frozen plans incomplete | Agree | Full snapshot, one chosen plan per goal, supersession kept. | G3.3 |
| F13 | Release gates | Yes: `removeBank` deletes accounts and transactions | Agree. G0–G2 after Phases 0, 1A, 1B ship; G3 after 2B and 2A or an account-removal block. Device-local until 2C. | Release gates |
| F14 | Real entry points | Agree | IPC and iPhone paths, encrypted drivers, Plaid sandbox, no sensitive logs. | G4 |

## Not in this plan

- Investment, debt payoff strategy or tax advice.
- Shared goals with other people.
- Notifications. The on-track view appears when you open Foxrain.
