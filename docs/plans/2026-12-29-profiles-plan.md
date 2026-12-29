# Foxrain profiles plan (draft 1)

29 December 2026 · Krowsingre Publishing · Base: `main` at `a3c76f5` (desktop 0.7.2)

**For audit. Nothing here is built.** This plan is separate from the [next-phase plan](https://github.com/Krowsingre/foxrain/pull/9) (revision 3, awaiting review), which it doesn't change, and comes **before** the [savings goals plan](https://github.com/Krowsingre/foxrain/pull/10). It uses the next-phase plan's release template, cross-cutting rules and provenance values.

## What you asked for

Your request: "multiple profiles under a single user. The user would name the profile. A business profile would be tied to certain bank accounts, a personal one to others, a rainy day profile to others, and there could be overlap. And there could be a master profile."

That's the requirement. The design below also draws on a suggested design you passed on. Each point is marked by its status.

**Decided (you approved, 29 December 2026):**

- One set of transactions, seen through profiles. Profiles are views of one ledger, not separate ledgers or user accounts.
- Profiles are built before savings goals.
- **Master** is built in. It always includes every account, and it can't be edited or deleted.
- Overlap is allowed, so profile totals can't be added together. Only Master gives the true overall figure.

**Design choices for you to confirm (marked ⚑ below):**

- ⚑ Per-account transaction filters (All, Business only, Personal only), so a mixed-use card can be in two profiles with different rows in each (P1, P3).
- ⚑ How unmarked transactions on a shared card are handled (P3).
- ⚑ Each profile has its own dashboard, reports, preferences and savings goals (P4).
- ⚑ Transfers across a profile's edge count as "moved in" and "moved out", not as income or spending (P5).
- ⚑ Personal categories are part of the profiles work (P2).
- Removing an account from a profile doesn't disconnect it from Foxrain. This follows from "views of one ledger", so it isn't marked separately.

## What the code says today

Checked against `a3c76f5`:

| Area | Today | For profiles |
| --- | --- | --- |
| Accounts | `accounts` rows keyed by Plaid `account_id`, each tied to one bank link (`item_id`). No permanent identity. | Profiles must reference the **permanent account identity** from next-phase 1A.1 (`ledger_accounts`), so membership survives reconnects and duplicate links. |
| Business or personal | One flag per transaction, `is_business`, defaulting to business. | Mixed-use cards need next-phase 1B.1's three states (business, personal, needs a decision). |
| Transfers | Recognized only by category (`kind = 'transfer'`). No pairing. | Boundary transfers need next-phase 1B.2's confirmed transfer pairs. |
| Reports | `profitAndLoss`, `dailyTotals`, the report CSV and the summary all read the whole ledger, filtered by period and the business flag. | Every report takes a profile: the next-phase single reporting policy (rule 1) gets a profile parameter. |
| Categories | One business (Schedule C) set. Auto sort and rules ignore `is_business`. | A Personal profile needs personal categories: G1 from the goals plan moves here as P2. |
| Preferences | Kept per device: the menu state in the window's local storage, and update settings in the Windows app. | Per-profile preferences go in the ledger, so they're backed up with it. Device settings stay per device. |
| Remove bank | Deletes accounts and transactions. | Profile membership must survive disconnect (next-phase 2A). |

## Release gates

| Release | May start only after |
| --- | --- |
| P1 to P5 | Next-phase Phases **0, 1A and 1B are released** and their acceptance tests pass. Profiles depend on permanent account identity (1A.1), the single reporting policy (rule 1), the three use states (1B.1) and confirmed transfer pairs (1B.2). |
| Account removal while profiles exist | Before 2A ships, removing a bank that's in any custom profile asks first and lists the profiles. After 2A, disconnecting keeps membership with the account shown as Archived. |
| Savings goals | After P1 to P5 (see the revised goals plan). |
| Cross-device | Profiles live in the ledger, so they're device-local until 2C. Included in the 2B backup export. |

## Rules for profiles

1. **One ledger, many views.** No transaction, category, rule, decision or bank link is ever copied per profile. A profile is account membership plus preferences.
2. **Membership never changes meaning.** Adding or removing an account from a profile never changes a transaction's category, use, note or decision.
3. **Master is complete (decided).** Master contains every account, including archived ones, and can't be edited or deleted. New accounts join it automatically. Each transaction counts in Master once.
4. **Profile totals don't add up (decided).** Overlapping profiles both count a shared account, so no screen adds profile totals together. Only Master is the overall figure.
5. **Every number says which profile it's for.** Every report, export and dashboard header names its profile.
6. **Boundaries are explicit (⚑).** Money crossing a profile's edge is shown as "moved in" or "moved out", never as income or spending.

---

## P1 · Profiles and membership

- **Scope:**
  - **Master** is built in and always exists. Custom profiles can be created, renamed, reordered and deleted. Deleting a profile removes only the profile, its preferences and its own goals, after asking.
  - Each custom profile has a list of **member accounts**, each with a **transaction filter** (⚑):
    - **All transactions:** the default.
    - **Business only:** only rows whose use is Business.
    - **Personal only:** only rows whose use is Personal.
  - When you link a bank, Foxrain asks which profiles each new account belongs to, preselecting none (it's always in Master). You can change this later on the profile's page.
- **Data model:**
  - `profiles (id, name, kind ['master' | 'custom'], sort_order, created_at)`. There is exactly one `master` row, which can't be deleted.
  - `profile_accounts (profile_id, ledger_account_id, use_filter ['all' | 'business' | 'personal'], added_at)`, keyed by `(profile_id, ledger_account_id)`. Master has no rows here and is defined as every account.
- **Migration:** Master is created. No custom profiles are created automatically, so the app opens on Master and shows exactly what it shows today (see P4 on how today's business-only reports map). The change goes through Phase 0.
- **Tests:**
  - Adding and removing a member changes no transaction.
  - An account can be in several profiles.
  - Master always lists every account, including archived ones.
  - Deleting a profile deletes only it.
  - Membership follows the permanent account identity across a reconnect.
- **Done when:** profiles and their memberships can be edited without any change to the ledger's transactions, and Master matches the whole ledger.

## P2 · Personal categories (moved from goals G1) ⚑

Personal categories become part of profiles, because a Personal profile's reports need them. The specification is goals revision 2's G1, unchanged:

- Separate business and personal categories, with stable ids, unique by `(scope, name)`.
- The personal set, including Taxes and reserves, Education and childcare, Household essentials, and Irregular and annual expenses.
- Category and use compatibility is enforced in manual edits, rules, auto sort, carry-over and imports.
- Existing personal rows that carry business categories are kept and listed for your review.
- Referenced categories are archived, never deleted.
- Flexibility and protected amounts are kept for savings goals.

Categories stay **global**: one category list, the same in every profile.

## P3 · Which transactions a profile shows

A transaction appears in a profile when its account is a member, and the membership's filter allows the transaction's use.

### Mixed-use card in both Business and Personal ⚑

Example: the card is in Business with "Business only" and in Personal with "Personal only".

| Transaction's use | Business profile | Personal profile | Master |
| --- | --- | --- | --- |
| Business | Shown and counted | Hidden | Counted once |
| Personal | Hidden | Shown and counted | Counted once |
| **Needs a decision** (not marked yet) | **Shown in Review, not counted** | **Shown in Review, not counted** | **Counted** in cash flow |
| Transfer or card payment | See P5 | See P5 | Internal or boundary, see P5 |

**Unmarked transactions on a shared account.**
- A new transaction on a mixed account takes the account's default use from next-phase 1B.1. For an account in profiles with different filters, Foxrain sets the default to **Ask**.
- An undecided transaction belongs to no filtered profile until you decide. It's listed in the Review of every profile that has the account, with one-tap **Business** and **Personal** buttons. Deciding in one profile's Review clears it everywhere.
- Each such profile shows the undecided amount as **at risk** on its income and expense lines and marks its reports **Provisional** (next-phase rule 7). So a profile's totals never quietly leave out money that might be its own.
- **Master** counts undecided transactions in its cash flow, because the money moved whatever its use. Master's business P&L, like every business P&L, excludes them.
- An account in only one profile, with filter "All transactions", isn't mixed: everything on it shows there. Its use still matters only for the business P&L.

The same rule covers any filter combination. For example, one profile with "All transactions" and another with "Business only": an undecided row shows and counts in the first, and is in Review and at risk in the second.

### Overlap

Two custom profiles can both include the same account with "All transactions". Each profile counts the account's transactions fully, because a profile is a view. Profiles aren't parts of Master that must add up to it. The profile page shows "Also in: Personal, Rainy Day" so overlap is visible. Only Master guarantees each transaction is counted once across everything.

- **Data model:** none beyond P1. The filter is applied by the reporting policy's profile parameter.
- **Tests:**
  - The mixed-card table above, row by row.
  - Deciding an undecided row in Business Review moves it out of Personal Review.
  - The at-risk amounts and Provisional flag appear in both profiles and clear after deciding.
  - Master counts every row once even when the account is in three profiles.
  - Overlap is shown.
- **Done when:** the mixed-card fixture gives hand-computed totals in Business, Personal and Master, and no undecided amount is missing from a profile without being shown as at risk.

## P4 · Reports, dashboard and preferences per profile ⚑

- **Report purposes** (from goals revision 2, G2), each computed **within a profile**:
  - **Business P&L:** business-use rows in the profile.
  - **Cash flow:** all counted rows in the profile, using the flow types (income, owner draw, refund, financing, debt commitment, spending).
  - The profile's preference picks which report is its headline.
- **Single reporting policy:** every path the next-phase plan lists (P&L, daily totals, summary, report CSV, counts, category totals, review counts, drill-downs) takes a `profile_id`. With Master selected they return exactly what they return without profiles. A test checks this.
- **Today's screens on upgrade:** Master with headline "Business P&L" reproduces today's Reports page to the cent. That's the migration check.
- **Per-profile preferences:** headline report, default period, which accounts show on the dashboard, and the profile's colour or icon. Stored in `profile_prefs (profile_id, key, value)`. Device settings (update on launch, menu collapsed) stay per device.
- **Switcher:** at the top of the menu on Windows (also when folded, as an icon with the profile's initial) and on iPhone. It remembers the last profile per device. Every page header and export file name includes the profile name.
- **Exports:** the report CSV adds a `profile` header line and, for boundary rows, `flow_type = moved_in` or `moved_out` (P5).
- **Tests:**
  - Master reproduces 0.7.2 reports to the cent on the existing fixtures.
  - Every reporting path gives the same result for a profile on the same fixture.
  - Preferences are per profile.
  - The switcher state is per device.
  - Exports name their profile.
- **Done when:** switching profiles changes every number on screen consistently, and Master matches the pre-profiles app.

## P5 · Transfers and the profile boundary ⚑

Built on next-phase 1B.2's confirmed transfer pairs. Each confirmed pair has an out side and an in side, each on an account.

| Out account in profile? | In account in profile? | In that profile |
| --- | --- | --- |
| Yes | Yes | **Internal:** ignored (neither income nor spending). |
| Yes | No | **Moved out** of the profile. |
| No | Yes | **Moved in** to the profile. |
| No | No | Not shown. |

- **Master** contains every account, so every confirmed pair is internal there.
- The example: Personal checking to Rainy Day savings, $500. In Personal it's moved out $500, in Rainy Day moved in $500, and in Master internal. A profile with both accounts sees it as internal.
- **Filters and transfers:** a transfer row isn't business or personal, so use filters don't hide it. A transfer on a filtered membership is shown and classified by the table above.
- **Card payments:** paying a card is a transfer (next-phase 1B.2), so the spending is counted once, when the purchase is made on the card. In a profile that has the card but not the paying account, the payment is "paid from outside this profile". For a mixed card, it's shown in both profiles as an informational line, counted in neither.
- **Unpaired possible transfers:** in Review in every profile that has either account. They count as at risk until confirmed or rejected (next-phase rule 7).
- **Moved-in and moved-out lines** are shown separately from income and spending, and are exported as `moved_in` / `moved_out`.
- **Rainy Day balance:** a profile whose memberships are all "All transactions" shows the total balance of its depository accounts, using goals revision 2's verified-balance rules. A profile with a filtered membership doesn't show a combined balance, because one account's balance can't be split by use. It says "Includes a shared account".
- **Tests:**
  - The $500 example in all three profiles.
  - A profile containing both sides sees it as internal.
  - A card payment from personal checking for a mixed card counts no spending in either profile.
  - An unpaired possible transfer is at risk in both profiles.
  - A filtered membership shows no combined balance.
  - Gross income and gross spending are checked separately from net in every profile.
- **Done when:** on the boundary fixture, every profile's income, spending, moved in and moved out match hand computation, and Master's income and spending equal the sum over all accounts minus internal pairs.

---

## How profiles affect the other plans

### Next-phase plan (PR #9, revision 3)

No change to its text is needed before its audit. These are the points where profiles build on it:

- **Rule 1 (single reporting policy):** gains a `profile_id` parameter in P4. With Master it must return what it returns today, so the 1A cross-path test stays valid.
- **1A.1 permanent account identity:** profiles reference `ledger_accounts`, so this is a hard prerequisite.
- **1A.6 per-bank freshness:** shown per profile for the banks in it.
- **1B.1 use states:** the "Needs a decision" state is what makes mixed-card profiles work. P3 relies on "Ask" being a default for an account.
- **1B.2 transfer pairs:** P5 classifies confirmed pairs by the profile boundary.
- **2B backup:** the export must include `profiles`, `profile_accounts` and `profile_prefs`. Add these to 2B's table list when profiles are built.
- **2A disconnect:** keeps profile membership, with the account shown as Archived.

### Savings goals plan (PR #10)

Revised to revision 3 alongside this plan:

- Every goal belongs to one profile.
- The goal's profile answers open question 1, which money a goal counts.
- G1 moves to P2 here.
- Goals come after P1 to P5.

## Open questions for you

First, confirm or change the ⚑ design choices above. Then:


1. **Default use on a shared account.** P3 sets it to Ask, so every new transaction on a card in both Business and Personal waits for your decision. Another option is to default to Business and only list undecided rows. Ask is safer but means more tapping. Which do you want?
2. **Starter profiles.** Should Foxrain offer to create Business and Personal on first launch after upgrading? Or start with Master only, as planned, and let you create your own?

## Not in this plan

- Separate user accounts or shared access for other people.
- Per-profile categories or rules (categories stay global by design).
- Budgets per profile, beyond what savings goals provide.
