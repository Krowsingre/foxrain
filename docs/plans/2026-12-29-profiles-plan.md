# Foxrain profiles plan (revision 5)

29 December 2026 · Krowsingre Publishing · Base: `main` at `a3c76f5` (desktop 0.7.2)

**Build status (1 January 2027): foundations F1 to F4 are built in desktop 0.12.0 (not released); see [the F1 to F4 audit](../audits/2027-01-01-profiles-foundations-audit.md). P1 to P5 are not built.** Revision 5 answers the [fifth audit](#fifth-audit-response-revision-5) (finding 4). Revision 4 answers the [fourth audit](#fourth-audit-response-revision-4) (findings 3, 4, 6 and part of 7). Revision 3 answers the [third audit](#third-audit-response-revision-3) (R02, R03, R04 and R08 as they apply to profiles). Revision 2 answers the [re-audit of draft 1](#audit-response-revision-2) (P01 to P08). It also takes over the shared foundations that the [savings goals plan](https://github.com/Krowsingre/foxrain/pull/10) used to define, so neither plan waits on the other (P07). It depends on the [next-phase plan](https://github.com/Krowsingre/foxrain/pull/9). The small alignment made there is listed [below](#changes-to-the-next-phase-plan).

## What you asked for

Your request: "multiple profiles under a single user. The user would name the profile. A business profile would be tied to certain bank accounts, a personal one to others, a rainy day profile to others, and there could be overlap. And there could be a master profile."

**Decided (you approved, 29 December 2026):**

- One set of transactions, seen through profiles. Profiles are views of one ledger, not separate ledgers or user accounts.
- Profiles are built before savings goals.
- **Master** is built in. It always includes every account, and it can't be edited or deleted.
- Overlap is allowed, so profile totals can't be added together. Only Master gives the true overall figure.
- **The auditor's answers to the design questions** (approved 29 December 2026):
  1. **Per-account filters:** All transactions is the default. Business only and Personal only are available for mixed-use accounts.
  2. **Unmarked transactions on a shared account:** shown in Review, with totals marked Provisional. Ask is the *recommended* default for such an account, but Foxrain never changes a saved default without your decision.
  3. **Per profile:** each profile has its own dashboard, reports, preferences and goals. Device settings and financial records stay global.
  4. **Boundary transfers:** money crossing a profile's edge counts as Moved in or Moved out, using one shared classification (F1).
  5. **Personal categories:** part of this plan, with the full specification (F4).
  6. **Starter profiles:** start with Master only. Business and Personal are optional templates when you create a profile.

## What the code says today

Checked against `a3c76f5`:

| Area | Today | For profiles |
| --- | --- | --- |
| Accounts | Keyed by Plaid `account_id`, each tied to one bank link. No permanent identity. | Profiles reference next-phase 1A.1's `ledger_accounts`. |
| Business or personal | One `is_business` flag, defaulting to business. | Needs next-phase 1B.1's three states. |
| Transfers | Only a category kind (`transfer`). No pairing. | Needs next-phase 1B.2's confirmed pairs, plus F1 here. |
| Queries | `filterSql` builds each list, count, review and report query from a `TxnFilter` (search, category, use, account, bank, period). About 30 separate IPC handlers (`ledger:*`, `report:*`, `export:csv`) have no account-set concept. | A switcher alone won't make them agree. Every path needs a required profile context (P3). |
| Remove bank | `removeBank` deletes the link, accounts, transactions, splits and receipts. | Must not be available while profiles exist, until next-phase 2A (P01). |
| Preferences | Device-level: menu state in the window's local storage, update settings in the Windows app. | Profile preferences go in the ledger. Device settings stay per device. |

## Release order (P07)

There's no circular dependency: everything profiles need is defined here, and goals only use it.

| Release | Contents | May start after |
| --- | --- | --- |
| **F1 to F4** (foundations) | Transaction classification (F1), account coverage (F2), balance records (F3), categories (F4). No profile interface. | Next-phase Phases **0, 1A and 1B released** and passing. |
| **P1 to P5** (profiles) | Profiles, what each shows, profile context in every path, reports, boundary transfers. Shipped together: profile reporting isn't switched on until **every** path in P3 takes the profile context. | F1 to F4 released. |
| Remove bank | Unavailable in the profiles release (see P01). Returns as Disconnect in next-phase 2A. | Next-phase 2A and 2B. |
| Savings goals | Goals plan G2 onward. | P1 to P5 released. |
| Cross-device | Profiles live in the ledger, so they're device-local until 2C. Included in 2B's export. | — |

## Rules for profiles

1. **One ledger, many views.** No transaction, category, rule, decision or bank link is copied per profile. A profile is account membership plus preferences.
2. **Membership is never a financial decision (P02).** Adding, removing or filtering an account in a profile never changes a transaction's category, use, flow type, note or decision, and never changes an account's default.
3. **No profile action deletes financial data (P01).** Removing an account from a profile changes membership only. Deleting a profile never deletes transactions, allocations, contributions or plans.
4. **Master is complete (decided).** Master holds every account, including archived ones, counted once by permanent account identity. It isn't the sum of other profiles, and it can't be edited or deleted.
5. **Profile totals don't add up (decided).** No screen adds profile totals together.
6. **One classification, many effects (P04).** A transaction's financial type is decided once in the ledger (F1). Each report works out its effect from that type and the profile boundary.
7. **Visible is not counted (P05).** A transaction can be shown, for example in Review, without being counted as confirmed income or spending.
8. **Every request carries its profile (P08).** Every list, count, report, review, drill-down, export and dashboard call names the profile it's for.

---

## F1 · Transaction classification (P04, P05)

Moved here from goals G2 so profiles and goals share one definition.

- **Flow type**, one per transaction, decided once:
  - `earned_income`: wages, sales and other income from outside your accounts.
  - `refund`: reduces the expense it refunds (next-phase 1B.3).
  - `spending`.
  - `interest_fees`.
  - `debt_principal`: a loan payment's principal.
  - `financing_in`: loan proceeds, credit advances.
  - `transfer`: one side of a confirmed pair between your own accounts (next-phase 1B.2), including card payments.
  - `owner_draw`: a transfer from a business account to a personal one, which you mark as a draw.
  - `undetermined`: not known yet.
- **Source:** `you`, `rule`, `plaid`, `pairing` or `legacy`. Plaid's codes and pairing only *suggest* a type. A suggested `transfer` stays `undetermined` until the pair is confirmed.
- **Effects by report purpose.** These are computed, not stored per profile:

| Flow type | Business P&L | Cash flow (any profile) | Master cash flow |
| --- | --- | --- | --- |
| earned_income | Income if business use | Earned income | Earned income |
| refund | Reduces its expense category | Reduces spending | Reduces spending |
| spending, interest_fees | Expense if business use | Spending | Spending |
| debt_principal | Not an expense | Commitment (money out) | Commitment |
| financing_in | Not income | Financing in (separate line) | Financing in |
| transfer | Excluded | Internal, Moved in or Moved out by boundary (P5) | Internal |
| owner_draw | Excluded (not a business expense) | Moved out of the business side, Moved in to the personal side | Internal |
| undetermined | Not counted, at risk | Not counted, at risk | Not counted, at risk |

- **Two cash-flow figures:**
  - **Operating surplus:** earned income plus refunds, minus spending, interest and fees, and debt principal.
  - **Cash change (R02):** the actual change in money held in the profile's **depository** accounts: every posted row on those accounts, including card payments made from them, transfers in and out, and financing received. It reconciles with those accounts' balance changes over the period. Differences, such as pending rows or bank-side adjustments, are shown as their own line. Card accounts are excluded, because a card balance is money owed, not cash.
  - A card purchase is spending in operating surplus when it's made. Its later payment reduces the paying account's **cash change**. They're two different measures, never two expenses.
  - Goals use their own capacity base (goals G2: operating surplus plus designated funding, minus committed out). Neither figure is called your total financial position.
  - Revision 2's "net movement" is replaced by cash change, because it didn't reconcile with any account.
- **Card payments** are `transfer`, so a card purchase counts once, when it's made.
- **Data model:** `transactions.flow_type`, `flow_type_source`, `flow_type_decided_at`.
- **Migration (conservative, fourth audit finding 4):** today's ledger has categories and where they came from, but no checked flow type. So the migration keeps every old P&L result and claims nothing more.
  - Rows in a transfer category that are part of a confirmed pair become `transfer` with `legacy` source. The rest become `undetermined`, with a Review prompt.
  - Rows in income and expense categories get `earned_income` and `spending` with source **`legacy`**, plus a **confidence**: `consistent` when Plaid's stored code agrees with that type, and `uncertain` when Plaid's code points elsewhere (loan, transfer in or out, loan payment, credit card payment, cash advance) or no Plaid code was saved (rows from before 0.4.0).
  - **Business P&L is unchanged** for every legacy row, so 0.7.2's figures (after next-phase 1A's corrections) stay as they were.
  - **Cash flow and goals treat `uncertain` legacy rows conservatively:** uncertain income counts as $0 in the lower bound (it might be a loan advance), and uncertain spending counts in full as money out but is **never** eligible for a suggested cut (it might be debt principal or a fixed commitment). Reports show these rows as "type not confirmed" with their total.
  - Each uncertain row gets a "Confirm type" Review reason. Confirming sets source `you`. Nothing is reclassified without you.
  - Nothing else is inferred. Counts are checked in Phase 0.
- **Data model (added):** `transactions.flow_type_confidence` (`consistent` | `uncertain` | null for non-legacy rows).
- **Tests:**
  - A $500 transfer with both ends in one profile, and the same transfer across two profiles.
  - A transfer whose two sides fall in different months.
  - An owner draw in Business, Personal and Master.
  - A card payment doesn't double-count the purchase.
  - A loan advance isn't earned income anywhere.
  - **Legacy loan advance:** a pre-migration row in an income category with Plaid code for a loan. P&L is unchanged, it gets a "Confirm type" reason, and the goals lower bound counts it as $0.
  - **Legacy debt principal:** a pre-migration loan payment in an expense category. P&L is unchanged, cash flow counts it as money out, and it's never offered as a cut.
  - A legacy row with no saved Plaid code is `uncertain`.
  - An undetermined row is at risk, never counted.
  - A refund in another month.
  - Gross income and gross spending are checked separately from net in every case.
- **Done when:** every report and profile works out its figures from these flow types, and the cross-purpose fixture matches hand computation.

## F2 · Account coverage (moved from goals G0, with G05 and R04)

- **Server:** `/sync` passes through Plaid's `transactions_update_status` (`NOT_READY`, `INITIAL_UPDATE_COMPLETE`, `HISTORICAL_UPDATE_COMPLETE`) in both the Worker source and the paste-ready `server/dashboard/foxrain-worker.js`. Today both drop it.
- **Coverage is stored as intervals with evidence (R04)**, not as one start date. Each account's timeline is split into intervals, each with a state and the evidence behind it:

| State | Meaning | Evidence | Counts for planning |
| --- | --- | --- | --- |
| `provider_limited` | Before the window Plaid was asked for (730 days before the first link) | Request window | No |
| `unknown_start` | Between the window start and the earliest transaction received. Could be a new account or missing history. | Earliest received date | No, unless confirmed |
| `opened` | Before the account's opening date, which you confirm or the bank provides | Your confirmation | Real zero |
| `provider_complete` | Covered by a sync after Plaid reported `HISTORICAL_UPDATE_COMPLETE`, with no recorded failure | Plaid status and sync log | Yes, labelled "according to your bank" |
| `gap` | A sync failed or the bank was stale during this time | Sync log | No |
| `gap_closed` | A later successful sync continued from the last good cursor, so Plaid sent every change since the gap. The gap is closed. | Cursor continuity in the sync log | Yes |
| `confirmed` | You checked a statement for this period: money in, money out and balances all match (with or without activity) | The statement figures, the date and a fingerprint of the matched rows | Yes, until the rows change |
| `invalidated` | A confirmed period whose rows later changed | The old confirmation and what changed | No, until checked again |

  - The earliest transaction received is **not** evidence of continuous history after it. Continuity comes from Plaid's completion status plus an unbroken cursor sequence in Foxrain's sync log.
  - A gap closes only through cursor continuity or your confirmation. A later sync that **restarted** the cursor (after a reconnect) leaves the gap open until the reconnect overlap (next-phase 2A.1) is resolved.
  - **Unknown blocks:** any month with `unknown_start`, `gap` or `provider_limited` in a selected account blocks finish dates in goals and marks reports for that month as having incomplete history.
  - **Statement confirmation (fourth audit finding 3, fifth audit finding 4):** viewing a statement isn't enough, and matching balances isn't either: an $800 deposit and an $800 payment that are both missing still leave the balance unchanged. For any interval that isn't `provider_complete`, Review offers "Check against my statement for <account>, <dates>". You enter four figures from the statement: opening balance, closing balance, **total money in** and **total money out** (and, if the statement shows it, the number of transactions).
    - Foxrain adds up its posted rows for that account and period. It records `confirmed` only when the money in and the money out **each** match to the cent, the balances agree with them, and the count matches when you gave one.
    - If they don't match, it shows each difference, and you add missing transactions by hand (marked `manual`) or fix wrong ones until they do.
    - **Evidence kept:** the four figures, the count, the date you confirmed, and a fingerprint of the rows that matched (each row's id, date and amount).
    - **Invalidation:** if any row in that account and period is later added, removed, changed in amount or date, or replaced (for example pending to posted with a new id), the fingerprint no longer matches. The confirmation becomes `invalidated`, the interval goes back to its earlier state (so it blocks again), and Review asks you to check it again. It's never silently kept.
    - Next-phase Phase 3.1 reconciliation will replace this with the full statement workflow, matching row by row.

### One month-qualification function (fourth audit finding 3)

Goals revision 6 still used older names (`covered`, `no_activity_confirmed`). From revision 4 of this plan there is **one** shared function, used by reports and goals alike: `monthQualifies(accounts, month)`. It returns `qualifies`, or `blocked` with the reasons and the days involved.

| Coverage of a day | Result for that day |
| --- | --- |
| `provider_complete`, `gap_closed`, `confirmed` | Covered |
| `opened` (a day before the account existed) | Covered, as a real zero |
| `provider_limited`, `unknown_start`, `gap`, `invalidated` | Blocked |
| Plaid status `NOT_READY` or only `INITIAL_UPDATE_COMPLETE` | Blocked (treated as `unknown_start`) |
| Restored from backup (next-phase 2B) | Same result as its stored state before the backup; it is never upgraded by the restore |
| No interval at all for that day | Blocked |

- A month qualifies only if **every day** of it is covered on **every** relevant account. One blocked day on one account blocks the month.
- "Relevant accounts" are the profile's or funding pool's **current** members (see *Membership and history* in P1).
- Tests: each row of the table; a month split between `provider_complete` and `gap`; a month where one of two accounts is `unknown_start`; an account opened mid-month; the initial download not yet complete; a restored interval.
- **Sync log:** `sync_log (item_id, started_at, finished_at, result, cursor_before, cursor_after, history_status)`. Gaps are worked out from it and are never edited by hand.
- **Backups (fourth audit finding 6):** `sync_log` and `coverage_intervals` are evidence and are included in portable backups (next-phase 2B.0). The live cursor used to resume syncing is stored separately and isn't. After a restore, each bank link starts a fresh full sync, and restored intervals keep their state but are marked restored: they can't become newly verified except through a sync made after the restore.
- **Data model:** `coverage_intervals (ledger_account_id, from_date, to_date, state, evidence, source, recorded_at)`. Intervals are never deleted, only superseded, so the evidence trail is kept.
- **Tests:**
  - A quiet month inside `provider_complete` counts as $0.
  - Months in `unknown_start` block.
  - A failed sync creates a gap, and a later sync from the same cursor closes it.
  - A cursor restart leaves the gap open.
  - A statement confirmation turns an interval to `confirmed`.
  - `INITIAL_UPDATE_COMPLETE` alone doesn't give `provider_complete`.
  - Plaid sandbox items in each state.
- **Done when:** every account-month has a state backed by recorded evidence, and nothing unknown counts for planning.

## F3 · Balance records (moved from goals G3.2, with G05)

- **Record** for each balance received:
  - `current` and `available`. Either may be null.
  - Currency.
  - `observed_at`: when Foxrain received it.
  - `source`: `transactions_sync` or `balance_get`.
  - `source_as_of`: Plaid's `last_updated_datetime` when given, otherwise null.
- **Freshness** is judged on `source_as_of`. If that's null, the screen says "Bank didn't say how current this is", and the balance is never treated as fresh for allocating money.
- **Nulls stay null.** A missing balance is never shown or summed as $0, and an old value is never silently substituted. The screen shows the last known value with its date.
- **Eligible for savings:** depository accounts (checking, savings, money market) with confirmed USD. Credit, loan and investment balances are shown as what they are, never as savings.
- **Data model:** `account_balances (ledger_account_id, current_cents, available_cents, currency_code, observed_at, source, source_as_of)`.
- **Tests:**
  - A null available balance stays null.
  - An old `source_as_of` isn't fresh.
  - A credit balance never counts as savings.
  - A reconnect keeps balance history through the permanent account identity.
- **Done when:** no balance is used without its age and source.

## F4 · Categories (full specification, moved from goals G1)

- **Scope:**
  - Business and personal categories are separate, with stable ids. The same name may exist in both scopes, so uniqueness moves from `name` (globally unique today) to `(scope, name)`.
  - **Personal set:** Housing, Home utilities, Groceries, Household essentials, Dining out, Transport, Personal insurance, Health, Education and childcare, Subscriptions, Shopping, Entertainment, Personal care, Gifts and giving, Debt payments (principal), Interest and fees, Taxes and reserves, Irregular and annual expenses, Other personal; Personal income.
  - Categories can be edited and renamed. A category used by any transaction or plan is **archived**, never deleted. Categories are **global**, the same in every profile.
  - **Compatibility:** a business row only takes a business category, a personal row only a personal one, and transfer categories only fit transfers. This is enforced in manual edits, rules (preview and apply, next-phase 1A.5), auto sort, pending-to-posted carry-over and later imports. Today `applyRules` and `applyPlaidCategories` ignore `is_business`.
- **Legacy mixed rows:** existing personal rows with a business category keep it, marked `legacy`. Review lists them under "Personal transactions with business categories" with a suggested personal category. Nothing changes without your confirmation.
- **Flexibility** (used by goals), per personal expense category:
  - A type: **Fixed**, **Needed but flexible**, **Optional** or **Irregular** (annual or occasional bills), with `flexibility_source` `default` or `you`.
  - A **protected amount** per month that's never suggested for cutting.
  - **Unreviewed defaults are cautious:** until you confirm a category, it's treated as Needed but flexible with its whole baseline protected.
  - A rule or Plaid code that sorts a transaction says nothing about flexibility.
- **Data model:**
  - On `categories`: `scope`, `archived`, `flexibility`, `flexibility_source` and `protected_cents`, unique on `(scope, name)`.
  - The transaction category source gains `legacy`.
- **Migration:** existing categories become `scope = 'business'` with no report change. The personal set is added and mixed rows are marked. Counts are checked inside the Phase 0 transaction.
- **Tests:**
  - The business P&L is identical before and after.
  - Auto sort, rules and carry-over never cross scopes.
  - A legacy mixed row keeps its category until you confirm.
  - A referenced category can be archived but not deleted.
  - Unreviewed categories produce no cuts.
- **Done when:** every personal row is in a personal category, uncategorized, or listed for review, and no automatic path crosses scopes.

---

## P1 · Profiles and membership (P01, P02, P06)

- **Profiles:**
  - **Master** is built in.
  - Custom profiles can be created, empty or from the Business or Personal template. They can be renamed, reordered and **archived**. Archiving hides a profile from the switcher and keeps everything.
  - **Deleting (R08):** only a profile with **no goals at all**, including archived ones, can be deleted. A profile with any goal history can only be archived, so every goal keeps a valid profile. Foreign keys enforce this. Deleting removes only memberships and preferences.
- **Membership:**
  - Each custom profile has member accounts, each with a filter: All transactions (default), Business only or Personal only.
  - Removing an account from a profile changes membership only.
- **Linking a bank:** Foxrain asks which profiles each new account joins, with none preselected. The account is always in Master.
- **Defaults are never changed by membership (P02):**
  - If an account sits in profiles with different filters and its default use isn't Ask, the profile page shows "This account is in Business only and Personal only. Set new transactions to Ask?" with **Set to Ask** and **Keep**. Nothing changes until you choose.
  - Membership never changes past transactions.
- **Account identity changes (P06, R03).** When next-phase 1A.1 confirms that two accounts are the same, or reverses that, profiles follow in the same transaction.
  - **Records keep their source identity.** Every transaction, balance record, coverage interval and contribution keeps the Plaid account it came from (`source_account_id`), next to the permanent identity it now belongs to. A merge changes the permanent identity, not the source.
  - **Merge:**
    - Memberships, goal pools and contributions move to the surviving identity.
    - The same filter in the same profile becomes one membership.
    - **Conflicting filters** in one profile, such as Business only on one copy and Personal only on the other, become a **provisional** membership. The account's rows are at risk in that profile, not counted, until you choose. Foxrain doesn't adopt the union, and it doesn't widen the membership. The profile shows "Choose how this account belongs here".
    - **Balances:** one balance per source account is kept. The permanent identity shows the newest by `source_as_of` and never adds them together.
  - **Reversal (split):** Foxrain shows a **preview** before anything changes.
    - Transactions, balances and coverage go back to their source accounts automatically.
    - Decisions made after the merge (categories, use, notes) stay on the transactions they were made on.
    - Memberships go back to the pre-merge snapshot. For any membership you added or changed after the merge, you choose which of the split accounts it applies to.
    - Contributions held in the merged account after the merge are listed, and you assign each to one of the split accounts. Totals can't exceed each account's verified available funds (goals G3.2), and nothing is duplicated.
    - Nothing is applied until you confirm the preview.
- **Membership and history (fifth audit finding 4):**
  - Reports, review and coverage use a profile's **current** members and filters for **all** dates. Adding an account to a profile shows its whole history in that profile, and a new profile can analyse its accounts' existing history at once. Months are still judged by `monthQualifies`, so incomplete months block and never count as zero.
  - Membership changes are still recorded in `profile_account_history`, but only so you can see what changed and when, and so stored goal plans can be reproduced: a plan keeps the membership it was made with (goals G3.4), and a membership change flags it for a recheck.
  - Decided (you approved, 1 January 2027): current membership for all dates. The alternative, counting each transaction by the membership on its own date, would make a new profile empty of history, so it isn't used.
- **Remove bank in the profiles release (P01):**
  - Remove is **unavailable for the whole profiles release**: "Remove bank isn't available yet. It will come back as Disconnect, which keeps your history." It's blocked in the **backend**: `removeBank` and the `bank:remove` handler refuse in every case, including when only Master exists and when every custom profile is archived. Revision 3 refused only "while any custom profile exists", which left it open with Master alone (fourth audit finding 7). Hiding the button isn't the protection.
  - It returns as Disconnect when next-phase 2A and 2B ship.
  - Archived accounts stay in Master and in their profiles, shown as Archived.
- **Data model:**
  - `profiles (id, name, kind ['master' | 'custom'], status ['active' | 'archived'], template, sort_order, created_at)`
  - `profile_accounts (profile_id, ledger_account_id, use_filter, added_at, conflict_with)`
  - `profile_account_history (profile_id, ledger_account_id, use_filter, from_at, to_at)`: a record of membership changes, kept for audit and for stored plans
  - `identity_merge_snapshots (merge_decision_id, memberships_json, created_at)`
  - `source_account_id` on transactions, balances, coverage intervals and contributions
- **Migration:** Master is created, with no custom profiles, through Phase 0.
- **Tests:**
  - Membership changes alter no transaction and no default.
  - Mixed filters prompt for Ask and change nothing until you answer.
  - Deleting a profile with any goal, active or archived, is refused. Archiving is offered instead.
  - Archiving keeps everything.
  - Removing a member keeps its transactions in Master.
  - Merge with the same filters.
  - Merge with conflicting filters: provisional, rows at risk, not widened, no doubled balance.
  - Reversal after edits and contributions made between the merge and the reversal: the preview lists them, and nothing is lost or duplicated.
  - Reversal restores memberships.
  - A reconnect keeps membership.
  - Remove bank is refused by `removeBank` and by the IPC handler, not just hidden, with Master only, with custom profiles, and with all custom profiles archived.
- **Done when:** no profile action can delete or reclassify financial data.

## P2 · What a profile shows and counts (P05)

Four separate questions decide what a transaction does in a profile:

- **Visible:** its account is a member and the filter allows its use. A row that needs a decision is also visible in the Review of every profile whose filter might include it.
- **Eligible:** it passes the next-phase reporting policy (not a confirmed copy, posted, confirmed currency and so on).
- **Classified:** its use is known (needed for filtered memberships) and its flow type isn't `undetermined`.
- **Counted:** visible, eligible and classified.

A row that's eligible and visible (or possibly visible) but not classified is **at risk**. It shows as separate **income at risk** and **spending at risk** amounts, and the report is marked Provisional.

**A mixed card in Business (Business only) and Personal (Personal only):**

| Row | Business | Personal | Master |
| --- | --- | --- | --- |
| Use Business, flow type known | Counted | Hidden | Counted |
| Use Personal, flow type known | Hidden | Counted | Counted |
| Use undecided, flow type known (for example `spending`) | Review, spending at risk | Review, spending at risk | **Counted**: the money moved and its type is known |
| Flow type `undetermined` (for example an unclassified deposit) | Review, at risk if it might be Business | Review, at risk if it might be Personal | **At risk**, not counted. An undecided loan advance never becomes income. |
| `transfer` (confirmed) | P5 | P5 | Internal |

- **Review by reason (R08):** each row can have several review reasons, for example undecided use and a possible duplicate. Each reason is resolved on its own. Resolving one removes only that reason from every Review list. The row leaves Review only when no reasons are left. Data model: `review_items (transaction_id, reason, status, resolved_at)`.
- A profile with no accounts, or no rows in the period, says "No transactions in this profile for this period". It doesn't show zeros as results.
- **Shared-account balances:** a profile shows a combined balance only if every member uses All transactions and has an eligible balance (F3). Otherwise it says "Includes a shared account. No combined balance." The same rule applies to dashboard tiles, overview totals and goal pools.
- **Overlap:** two profiles can each count the same account in full. Each profile page shows "Also in: …".
- **Tests:**
  - The table above, row by row.
  - Overlapping All, Business-only and Personal-only filters.
  - An unclassified transfer and an unclassified refund.
  - An empty profile.
  - Resolving one reason leaves the row's other reasons in Review.
  - Income and spending at risk are kept separate.
  - No combined balance with a filtered member.
- **Done when:** on the mixed fixture, every profile's counted and at-risk figures match hand computation, and nothing uncertain is counted as confirmed.

## P3 · One profile context everywhere (P08)

- **Shared code:** every reporting and query function in `shared/ledger.ts` takes a required `ProfileContext`: `{ profile_id, memberships snapshot (accounts and filters) }`.
  - `filterSql` adds the account set and filters from it. The parameter is required, so a call without it won't compile.
  - Global functions (categories, rules, editing one transaction) don't take it, and their screens say so: "Rules apply in every profile".
- **Windows:** every `ledger:*`, `report:*` and `export:csv` IPC call carries `profile_id`. The main process resolves the memberships snapshot when a request starts and uses it until the request ends.
- **Stale results (R08):**
  - Each request carries a **generation number** and the profile's **membership version**. The generation goes up on every switch and every reload. The membership version goes up on every membership or filter change.
  - The window discards a response whose generation isn't the latest, so a switch from A to B and back to A also drops A's old results. It also discards a response whose membership version is out of date.
- **Bulk actions** (Auto sort, applying a rule, Review decisions) act only on the transaction ids shown and confirmed. A rule preview says how many matches are outside the current profile.
  - Each preview carries the membership version and a hash of its ids. If either has changed when you confirm, Foxrain shows the new preview instead of applying the old one.
- **Exports** record `profile_id`, the profile name and the membership snapshot in their header. The file name includes the profile name.
- **iPhone:** the same context passes through the app's data layer, including refresh-on-focus.
- **Tests:**
  - A coverage test lists every exported query or report function and every IPC handler, and fails if one lacks the context.
  - Switching A to B to A mid-load shows only the latest A results.
  - A membership change between preview and confirm forces a new preview.
  - A bulk action changes only the selected ids.
  - Export headers carry the snapshot.
  - These checks run through the Electron IPC path and the iPhone data layer.
- **Done when:** the coverage test passes and no screen can show another profile's figures.

## P4 · Reports, dashboard and preferences (P03)

- **Reports per profile:**
  - **Business P&L:** business-use rows in the profile.
  - **Cash flow:** operating surplus and cash change (F1).
  - A profile preference picks which one is the headline.
- **Master:**
  - Master's **Business P&L** is a report inside Master. It's the corrected whole-ledger business P&L after next-phase 1A and 1B, not the 0.7.2 figures.
  - **Migration check:** just before the profiles upgrade, Foxrain computes the corrected whole-ledger reports. Afterwards, Master must equal them to the cent.
  - Master's dashboard shows combined cash flow, with separate tiles for income, spending, balances (eligible accounts only, F3) and coverage. Business profit is never presented as your overall position.
- **Preferences:** headline report, default period, dashboard tiles, and colour or icon, stored per profile in `profile_prefs (profile_id, key, value)`. Device settings stay per device.
- **Switcher:**
  - Windows: at the top of the menu. When the menu is folded, it's an icon with the profile's initial.
  - iPhone: the same switcher.
  - It remembers the last profile on each device.
- **Tests:**
  - Master equals the corrected pre-profiles reports.
  - Every path agrees for a profile on one fixture.
  - Preferences are per profile.
  - The switcher remembers the profile per device.
- **Done when:** switching changes every figure consistently, and Master matches the corrected whole ledger.

## P5 · Transfers and the profile boundary (P04)

For a confirmed `transfer` pair (F1):

| Out account in profile? | In account in profile? | In that profile |
| --- | --- | --- |
| Yes | Yes | Internal, not counted |
| Yes | No | Moved out |
| No | Yes | Moved in |
| No | No | Not shown |

- **Master:** every pair is internal.
- **Filters:** transfers aren't business or personal, so filters don't hide them.
- **Owner draw:** Moved out in Business, Moved in in Personal, internal in Master. It's never earned income.
- **Card payment from an account outside the profile:** shown as "Paid from outside this profile", and not counted.
- **A pair split across a month end:** each side counts in its own month in each profile, and cash change over the two months reconciles with the balances.
- **Unpaired possible transfers:** `undetermined`, at risk in every profile that has either account (P2).
- **Tests:**
  - $500 from Personal to Rainy Day, checked in Personal, Rainy Day and Master.
  - Both ends in one profile.
  - An owner draw in all three.
  - A card payment from outside the profile.
  - A transfer across a month end.
  - An unpaired possible transfer.
  - Gross figures checked separately from net.
- **Done when:** on the boundary fixture, every profile's moved in, moved out, income and spending match hand computation.

---

## Payday amendments (approved 1 January 2027)

The owner approved the [Payday merger plan](https://github.com/Krowsingre/foxrain/blob/claude/payday-revision/docs/plans/2027-01-01-payday/MERGER.md) and its six decisions on 1 January 2027. This section records what that plan adds here. It approves the plan, not building.

- **Order:** profiles come after the next-phase plan's new 1C (manual accounts). Saved paydays need F1 to F4 and P1 to P5 **together**, plus backup 2B.1. No saved Payday release comes before profiles.
- **Manual and cash accounts:** F1 to P5 treat an account from 1C like a linked one: stable internal ID, type, currency, and an opening balance with date and provenance. Coverage (F2) and balance evidence (F3) follow the same rules for manual and bank evidence. Current, available and unknown stay distinct.
- **One protected-amount record (F4):** protected spending for necessities is one record that Payday and Goals both read (PAYDAY C2). It is asked once at setup. Payday checks it together with dated bills before savings.
- **Shared obligations:** each bill or obligation has one funding source and one reservation ID, shared with Goals, so the same money is never promised twice. Outside funds are a named hold. A manual balance supports Planned spending, never Remaining spending.
- **Schedules and snapshots:** income and obligation schedules belong to a profile's funding scope. A saved payday keeps a snapshot of the inputs it used, under the same rules as stored goal plans.
- **Home:** each profile's Home shows its own paycheck plan by default.
- **Funding checks:** switching profiles or overlapping membership can't leak or multiply funds. Master reconciles to the corrected prior reports.
- **Profile context:** every new Payday path (Home, Bills, paydays, holds and exports) takes the required profile context from P3.
- **Connecting accounts:** when another account is connected, the profile it joins is chosen visibly, not assumed.

## Changes to the next-phase plan

Made in [PR #9](https://github.com/Krowsingre/foxrain/pull/9), in a new section, "Plans that build on this one". Revision 3's specifications aren't changed. The section records:

- **1A.1:** account identity merges and reversals run caller hooks inside the same transaction, so profiles (P1) and goals can remap atomically. Each merge decision stores a snapshot for reversal.
- **1A.6:** per-bank freshness exposes `last_success_at` per item for F2.
- **2A:** from the profiles release on, Remove bank stays unavailable in every case until Disconnect ships. Disconnect keeps profile memberships and shows the account as Archived.
- **2B:** every persistent table has a declared backup policy in a versioned allowlist (include, with its columns, or exclude, with a reason). Profiles, memberships, preferences, flow types, coverage intervals, the sync log, balances, review items and every goal table are included. A test fails if a table has no declared policy.
- **Rule 1:** the single reporting policy takes a required profile context once profiles exist. With Master, it returns the corrected whole-ledger figures.

## Fifth audit response (revision 5)

Checked against revision 4 (`f4a5fb7`). I agree with finding 4 and reproduced its example: a $1,000 to $1,000 statement with a missing $800 deposit and $800 payment passed revision 4's balance check.

| Finding | Response | Where |
| --- | --- | --- |
| 4. Balances alone don't prove complete history | Money in and money out must each match, plus count when given; matched rows are fingerprinted; any later change invalidates the confirmation | F2 |
| 4. Membership over time undefined | Current membership for all dates, so new profiles see existing history; changes recorded for audit and stored plans (design choice to confirm) | P1, F2 |

## Fourth audit response (revision 4)

Checked against revision 3 (`758d297`) and `a3c76f5`. I agree with findings 3, 4, 6 and the profiles part of 7. Findings 2 and 5, and the rest of 7, are in goals revision 7. Finding 1 is in next-phase revision 5. Plans only: embre has said not to code.

| Finding | Checked | Response | Where |
| --- | --- | --- | --- |
| 3. Coverage names differ between plans | Yes: goals G0 still said `covered` and `no_activity_confirmed` | One `monthQualifies` function with every state mapped; statement confirmation now requires the balances to match | F2 |
| 4. Legacy migration too confident | Yes: today's ledger has no checked flow type; revision 3 mapped every income row to earned income | `legacy` source with `consistent`/`uncertain` confidence; P&L unchanged; uncertain income is $0 in the lower bound and uncertain spending is never cut; Confirm type review | F1 |
| 6. Backup and coverage evidence disagree | Yes | Evidence included, live cursor excluded, restored intervals can't become newly verified | F2, next-phase 2B.0 |
| 7. Remove bank with Master only | Yes: revision 3 refused only while a custom profile existed | Refused in every case for the whole profiles release | P1 |

## Third audit response (revision 3)

Checked against revision 2 (`5737b64`) and `a3c76f5`. I agree with the findings that apply to profiles. R01, R05, R06 and R07, and the goal parts of R02, are answered in goals revision 6.

| # | Finding | Checked | Response | Where |
| --- | --- | --- | --- | --- |
| R02 | Cash vs. economic measures | Yes: "net movement" mixed card payments, financing and transfers and didn't reconcile | Agree. Cash change is defined on depository accounts and reconciles with their balance changes. Operating surplus stays economic. | F1 |
| R03 | Conflicting filters widened; reversal unsafe | Yes: revision 2 counted rows matching either filter | Agree. Conflicts are provisional and their rows at risk. Records keep their source account. Reversal uses a preview that keeps post-merge edits and assigns contributions. | P1 |
| R04 | Coverage inferred too confidently | Agree | Coverage intervals with evidence. Gaps close only through cursor continuity or your confirmation. Unknown blocks. | F2 |
| R08 | Deletion references, review reasons, async staleness, backend block | Yes: revision 2 filtered responses by profile id only | Agree. Profiles with any goal history are only archived. Review reasons are resolved one at a time. Generation numbers and membership versions are checked. Bulk previews are reconfirmed. `removeBank` is refused in the backend. | P1, P2, P3 |

## Audit response (revision 2)

Checked against `a3c76f5`, PR #9 revision 3 and draft 1 (`579e857`). I agree with all eight findings.

| # | Finding | Checked | Response | Where |
| --- | --- | --- | --- | --- |
| P01 | Profile deletion and bank removal lose data | Yes: `removeBank` deletes accounts, transactions, splits and receipts. Draft 1 deleted a profile's goals. | Agree. Profiles are archived. Deletion is refused while a profile has active goals, and goals keep their records. Remove bank is unavailable until 2A. | P1, rule 3 |
| P02 | Membership changed account defaults | By design of draft 1 | Agree. Ask is suggested with a prompt, never set automatically. | P1, rule 2 |
| P03 | Master shouldn't reproduce 0.7.2 | Agree | Master equals the corrected whole-ledger figures captured just before the upgrade. Business P&L is one report inside Master. | P4 |
| P04 | The two plans treated transfers differently | Yes: G2 counted an owner draw as income, while P5 called it Moved in | Agree. One flow type per transaction, with effects worked out per purpose. An owner draw is Moved in, never earned income. | F1, P5 |
| P05 | Mixed scope and uncertain types | Agree | Visible, eligible, classified and counted are separate. An undetermined row is never counted, even in Master. The balance rule applies to every total. | P2 |
| P06 | Identity merges and memberships | Agree | Remapped atomically through 1A.1 hooks. Conflicts are kept, never widened, with a snapshot for reversal. | P1 |
| P07 | Circular dependencies; G1 left incomplete | Yes: P4 and P5 relied on G2 and G3, and P2 pointed to a section that goals revision 3 removed | Agree. Foundations F1 to F4 are defined here, the full category specification is restored, and profiles ship as a whole. | Release order, F1 to F4 |
| P08 | Profile context in every path | Yes: `filterSql` and about 30 IPC handlers have no account-set concept | Agree. A required `ProfileContext` type, a profile id on every IPC call, stale results discarded, bulk actions on explicit ids, and a coverage test. | P3 |

## Not in this plan

- Separate user accounts or shared access for other people.
- Per-profile categories or rules. Categories stay global by design.
