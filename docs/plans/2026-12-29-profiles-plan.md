# Foxrain profiles plan (revision 2)

29 December 2026 · Krowsingre Publishing · Base: `main` at `a3c76f5` (desktop 0.7.2)

**For audit. Nothing here is built.** Revision 2 answers the [re-audit of draft 1](#audit-response) (P01 to P08). It also takes over the shared foundations that the [savings goals plan](https://github.com/Krowsingre/foxrain/pull/10) used to define, so neither plan waits on the other (P07). It depends on the [next-phase plan](https://github.com/Krowsingre/foxrain/pull/9). The small alignment made there is listed [below](#changes-to-the-next-phase-plan).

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
  - **Net movement:** operating surplus plus moved in, minus moved out, plus financing in.
  - Goals use operating surplus for capacity and net movement for funding (goals G4). Neither figure is called your total financial position.
- **Card payments** are `transfer`, so a card purchase counts once, when it's made.
- **Data model:** `transactions.flow_type`, `flow_type_source`, `flow_type_decided_at`.
- **Migration:**
  - Rows in a transfer category that are part of a confirmed pair become `transfer` with `legacy` source. The rest become `undetermined`, with a Review prompt.
  - Income and expense categories map to `earned_income` and `spending`, with `legacy` source.
  - Nothing else is inferred. Counts are checked in Phase 0.
- **Tests:**
  - A $500 transfer with both ends in one profile, and the same transfer across two profiles.
  - A transfer whose two sides fall in different months.
  - An owner draw in Business, Personal and Master.
  - A card payment doesn't double-count the purchase.
  - A loan advance isn't earned income anywhere.
  - An undetermined row is at risk, never counted.
  - A refund in another month.
  - Gross income and gross spending are checked separately from net in every case.
- **Done when:** every report and profile works out its figures from these flow types, and the cross-purpose fixture matches hand computation.

## F2 · Account coverage (moved from goals G0, with G05)

- **Server:** `/sync` passes through Plaid's `transactions_update_status` (`NOT_READY`, `INITIAL_UPDATE_COMPLETE` or `HISTORICAL_UPDATE_COMPLETE`), in both the Worker source and the paste-ready `server/dashboard/foxrain-worker.js`. Today both drop it.
- **Coverage bounds per account.** A completed historical download doesn't prove the earliest complete date by itself, so Foxrain records the evidence:
  - `history_status` and when it was seen.
  - `provider_limit_from`: the start of the window requested, 730 days before the first link. That's the most Plaid will return.
  - `earliest_seen`: the earliest transaction date received.
  - `covered_from`: once history is complete, the later of `provider_limit_from` and `earliest_seen`. Before `earliest_seen`, Foxrain can't tell a new account from missing history, so those months stay **unavailable**, not zero.
  - `confirmed_from`: an optional earlier date you confirm from a statement ("I've checked: no activity before this"), with when you confirmed it.
- **Month states per account:**
  - `covered`: complete, and can be zero.
  - `no_activity_confirmed`.
  - `gap`: a sync failure or a stale account during the month.
  - `unavailable`: before coverage.
  - `incomplete`: history not finished.
- **Freshness:** the last successful sync per bank (next-phase 1A.6). A month is `covered` only if a successful sync happened after it ended.
- **Data model:** `account_coverage (ledger_account_id, history_status, status_seen_at, provider_limit_from, earliest_seen, covered_from, confirmed_from, confirmed_at)`.
- **Tests:**
  - A quiet covered month is $0.
  - A month before `covered_from` is unavailable.
  - `INITIAL_UPDATE_COMPLETE` alone gives `incomplete`.
  - A sync failure inside a month gives `gap`.
  - A statement confirmation is recorded and widens coverage.
  - Plaid sandbox items in each state.
- **Done when:** every account month has one recorded, evidenced state.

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
  - **Deleting** a profile is allowed only when it has no active goals. Foxrain asks you to archive those goals or move each to another profile first. Deleting removes only the profile's memberships and preferences. Its goals' plans, contributions and allocations stay with the archived goals (P01).
- **Membership:**
  - Each custom profile has member accounts, each with a filter: All transactions (default), Business only or Personal only.
  - Removing an account from a profile changes membership only.
- **Linking a bank:** Foxrain asks which profiles each new account joins, with none preselected. The account is always in Master.
- **Defaults are never changed by membership (P02):**
  - If an account sits in profiles with different filters and its default use isn't Ask, the profile page shows "This account is in Business only and Personal only. Set new transactions to Ask?" with **Set to Ask** and **Keep**. Nothing changes until you choose.
  - Membership never changes past transactions.
- **Account identity changes (P06).** When next-phase 1A.1 confirms two accounts are the same, or reverses that, profiles follow in the same transaction:
  - **Merge:**
    - Memberships, goal pools, allocations and coverage move to the surviving identity.
    - The same filter in the same profile becomes one membership.
    - **Conflicting filters in one profile** (Business only on one copy, Personal only on the other) are kept as a **conflict** and never widened. Each row counts once if it matches either filter. The profile shows "Choose how this account belongs here" until you resolve it.
    - Balances aren't added together. The surviving identity has one balance, the latest by `source_as_of`.
  - **Reversal:** the pre-merge memberships, saved with the merge decision, are restored.
- **Remove bank in the profiles release (P01):**
  - Remove is **unavailable** while profiles exist: "Remove bank isn't available yet. It will come back as Disconnect, which keeps your history."
  - It returns as Disconnect when next-phase 2A and 2B ship.
  - Archived accounts stay in Master and in their profiles, shown as Archived.
- **Data model:**
  - `profiles (id, name, kind ['master' | 'custom'], status ['active' | 'archived'], template, sort_order, created_at)`
  - `profile_accounts (profile_id, ledger_account_id, use_filter, added_at, conflict_with)`
  - `identity_merge_snapshots (merge_decision_id, memberships_json)`
- **Migration:** Master is created, with no custom profiles, through Phase 0.
- **Tests:**
  - Membership changes alter no transaction and no default.
  - Mixed filters prompt for Ask and change nothing until you answer.
  - Deleting a profile with active goals is refused.
  - Archiving keeps everything.
  - Removing a member keeps its transactions in Master.
  - Merge with the same filters.
  - Merge with conflicting filters: not widened, no doubled balance.
  - Reversal restores memberships.
  - A reconnect keeps membership.
  - Remove bank is unavailable.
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

- Deciding a row anywhere removes it from every Review list.
- A profile with no accounts, or no rows in the period, says "No transactions in this profile for this period". It doesn't show zeros as results.
- **Shared-account balances:** a profile shows a combined balance only if every member uses All transactions and has an eligible balance (F3). Otherwise it says "Includes a shared account. No combined balance." The same rule applies to dashboard tiles, overview totals and goal pools.
- **Overlap:** two profiles can each count the same account in full. Each profile page shows "Also in: …".
- **Tests:**
  - The table above, row by row.
  - Overlapping All, Business-only and Personal-only filters.
  - An unclassified transfer and an unclassified refund.
  - An empty profile.
  - Deciding a row clears every Review list.
  - Income and spending at risk are kept separate.
  - No combined balance with a filtered member.
- **Done when:** on the mixed fixture, every profile's counted and at-risk figures match hand computation, and nothing uncertain is counted as confirmed.

## P3 · One profile context everywhere (P08)

- **Shared code:** every reporting and query function in `shared/ledger.ts` takes a required `ProfileContext`: `{ profile_id, memberships snapshot (accounts and filters) }`.
  - `filterSql` adds the account set and filters from it. The parameter is required, so a call without it won't compile.
  - Global functions (categories, rules, editing one transaction) don't take it, and their screens say so: "Rules apply in every profile".
- **Windows:** every `ledger:*`, `report:*` and `export:csv` IPC call carries `profile_id`. The main process resolves the memberships snapshot when a request starts and uses it until the request ends.
- **Stale results:** each request carries a request id and profile id. The window discards a response whose profile isn't the current one, and switching profiles cancels list loads already in progress.
- **Bulk actions** (Auto sort, applying a rule, Review decisions) act only on the transaction ids shown and confirmed. A rule preview says how many matches are outside the current profile.
- **Exports** record `profile_id`, the profile name and the membership snapshot in their header. The file name includes the profile name.
- **iPhone:** the same context passes through the app's data layer, including refresh-on-focus.
- **Tests:**
  - A coverage test lists every exported query or report function and every IPC handler, and fails if one lacks the context.
  - Switching profiles mid-load shows only the new profile.
  - A bulk action changes only the selected ids.
  - Export headers carry the snapshot.
  - These checks run through the Electron IPC path and the iPhone data layer.
- **Done when:** the coverage test passes and no screen can show another profile's figures.

## P4 · Reports, dashboard and preferences (P03)

- **Reports per profile:**
  - **Business P&L:** business-use rows in the profile.
  - **Cash flow:** operating surplus and net movement (F1).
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
- **A pair split across a month end:** each side counts in its own month in each profile, and net movement over the two months adds up.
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

## Changes to the next-phase plan

Made in [PR #9](https://github.com/Krowsingre/foxrain/pull/9), in a new section, "Plans that build on this one". Revision 3's specifications aren't changed. The section records:

- **1A.1:** account identity merges and reversals run caller hooks inside the same transaction, so profiles (P1) and goals can remap atomically. Each merge decision stores a snapshot for reversal.
- **1A.6:** per-bank freshness exposes `last_success_at` per item for F2.
- **2A:** while profiles exist, Remove bank stays unavailable until Disconnect ships. Disconnect keeps profile memberships and shows the account as Archived.
- **2B:** the export covers every ledger table by schema, including profiles, memberships, preferences, flow types, coverage, balances, goals, contributions and allocations. The round-trip test fails if any table is left out.
- **Rule 1:** the single reporting policy takes a required profile context once profiles exist. With Master, it returns the corrected whole-ledger figures.

## Audit response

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
