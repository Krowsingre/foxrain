# Foxrain with Payday | Product and development handoff

1 January 2027 · Krowsingre Publishing · Proposal revision 4 · **Plan approved 1 January 2027, not yet approved to build**

> **Revision 2** applies [Claude's audit](https://github.com/Krowsingre/foxrain/blob/claude/payday-merger-audit/docs/audits/2027-01-01-payday-merger-audit.md) and [review 2](../../audits/2027-01-01-payday-merger-response.md), findings A1 to A7. **Revision 3** applies audit 3 and **revision 4** applies audit 4 (both reviews on PR #17). The changes are listed in [MERGER §7 to §9](MERGER.md#7-revision-2-changes). The owner approved the plan and its six decisions on 1 January 2027 ([MERGER §6](MERGER.md#6-decisions-approved-1-january-2027)). The paycheck estimate that isn't saved is internal only; the first public Payday saves and resumes. Nothing here is approved to build yet.

> **Review 2** · [Independent audit of the revised sequence](../../audits/2027-01-01-payday-merger-response.md) evaluates [Claude’s recommendations](https://github.com/Krowsingre/foxrain/blob/5cbbece9e99e30c75c5db8d57f578c83fc5970ac/docs/audits/2027-01-01-payday-merger-audit.md) against this proposal. Read both before revising the release order or calculation rules.

## Start here

The owner likes Payday’s iPhone design and wants a first-time Foxrain user to get a useful result just as quickly. Preserve both products’ capabilities. A person should be able to plan a paycheck without learning bookkeeping, keep books without setting up paychecks, or do both without entering the same information twice.

**Recommendation.** Deliver one Foxrain app on iPhone and Windows. Make the Payday experience the basis of the personal Home screen. Keep Foxrain’s name, approved 03E logo and accounting tools. Use the same records for planning, bookkeeping and goals. The earlier idea of a Planning / Accounting / Goals mode switch is superseded by this proposal.

### Reading order for the next reviewer

1. Read this file for the product direction, current constraints, navigation and first use.
2. Read [Payday in full](PAYDAY.md) for the original concept, workflows, screen states, calculations and worked cases. No access to the original conversation or video is needed.
3. Open the [original illustrated iPhone plan](Payday_iPhone_Development_Plan.pdf). Pages 1 and 3 to 5 contain seven screen mockups. Page 9 gives the visual system. The examples are fictional.
4. Read the [merger and validation plan](MERGER.md) for the shared data model, delivery order, changes to existing plans, open decisions and acceptance criteria.
5. Check the sources below against the current branch tips. Return an audit identifying conflicts, missing cases and proposed amendments by file and section. Preserve decisions already made by the owner. Flag any change that needs approval.

The owner approved this plan on 1 January 2027: the five tabs, the new phases, the numerical defaults and the policies below are decided. That approval grants no implementation, merge or release approval. Existing approved decisions and release gates still apply, as amended in the companion plans.

## Baseline and authority

| Source | What it establishes |
|---|---|
| [Foxrain overview](../../FOXRAIN.md) at [802e42f](https://github.com/Krowsingre/foxrain/commit/802e42faf5b4473ebe213518d270c93e834953f5) | Current behavior and release status. Windows 0.8.1 ships, iPhone 0.2.0 exists in source and has no TestFlight distribution at this baseline. |
| [Next-phase plan, revision 5](../2026-12-25-next-phase-plan.md) | Desktop Phase 0 is released. Sections 1A, 1B, 2B, 2A, 2C and 3 remain future work. Its explicit exclusion of budgets requires a scope amendment for Payday. |
| [Profiles, revision 5](https://github.com/Krowsingre/foxrain/blob/c114a0e22ba49c1e805375ca711fd0597d1f02db/docs/plans/2026-12-29-profiles-plan.md) · [draft #11](https://github.com/Krowsingre/foxrain/pull/11) | F1 to F4 and P1 to P5. One ledger, overlapping account views, Master, coverage, balances, categories, transfers and profile context. |
| [Savings goals, revision 8](https://github.com/Krowsingre/foxrain/blob/c0efc04ca0367f1a149da43fab4ad24af304b3c5/docs/plans/2026-12-28-savings-goals-plan.md) · [draft #10](https://github.com/Krowsingre/foxrain/pull/10) | G2 to G4. Historical capacity, known bills, protected spending, funding sources, commitments and progress. |
| [Approved Foxrain design handoff](https://github.com/Krowsingre/foxrain/blob/0aaff93b119a0e0ee110ae3bdbccf813759fd24c/design/approved/Foxrain-Handoff.md) | Existing interaction, brand and platform references. Retain current 03E assets where the older concept differs. |

The two draft plans live on separate branches. Their detailed rules take precedence over summaries of them here. Recheck them before implementation. Nothing in this package claims the drafts have shipped.

## What stands in the way

| Current constraint | Required change and consequence |
|---|---|
| [iPhone startup](../../../app/App.tsx#L28-L87) waits for a server token after device authentication. [Windows startup](../../../desktop/src/renderer/src/App.tsx#L23-L65) requires a URL and token. | Keep local protection. Open the encrypted local experience independently of bank setup. Only bank actions should ask for connectivity. |
| [Accounts and transactions](../../../shared/ledger.ts#L79-L131) require a bank item, and new transactions default to business. | Give manual cash, checking, savings and card accounts independent identities. Classify use explicitly. Never create a fake Plaid item to make an account work. |
| [Windows Auto sort](../../../desktop/src/main/index.ts#L142-L180) constructs an API client. [Shared Auto sort](../../../shared/ledger.ts#L751-L767) may fetch missing bank data. | Separate local rules and category matching from optional bank backfill. Offline use still works when a bank is unavailable. |
| [Current sync](../../../shared/ledger.ts#L366-L409) stores current balances and replaces or removes bank rows. [Remove bank](../../../shared/ledger.ts#L918-L942) deletes local history. | Require source date, coverage, available balance and stable identity before bank-backed claims. Preserve confirmed records through changes. Respect the removal restrictions in Profiles P1. |
| [Duplicate matching](../../../shared/ledger.ts#L628-L650) can hide a second identical payroll entry. [Business report eligibility](../../../shared/ledger.ts#L174-L179) excludes personal transactions. | Surface uncertain deposits in Review and bound or withhold the affected result. Business profit cannot serve as household income. |
| Goals require qualifying history. Payday starts with user estimates. | Allow manual targets and arithmetic immediately. Gate history-based recommendations and verification separately. |
| The standalone PDF proposes SwiftUI and SwiftData. Foxrain uses Expo/React Native and Electron. | Keep Foxrain’s stacks and a shared TypeScript engine. Reproduce the visual and interaction design on both platforms. |
| [The bank server](../../../server/src/index.ts#L74-L101) assumes one owner. Each device has its own books. | Keep owner-configured linking available. A public hosted service needs separate authentication, per-user authorization and bank-link isolation. Bank imports do not synchronize devices. |

### Three product limits

Automatic tracking depends on entered or imported evidence. History-based recommendations require sufficient history. Simultaneous phone and Windows editing requires an actual synchronization protocol. Explain these limits where relevant, and let unrelated work continue.

## First launch

After local device protection, show **Welcome to Foxrain** and “What would you like to do first?” with no tagline (the owner's rule: plain labels, no flavour text). Present a short list with no prerequisite questionnaire.

| Starting action | First useful result |
|---|---|
| Plan my next paycheck | Take-home pay, next date, cadence and one bill produce an immediate estimate. Existing bill funds: an amount, an explicit $0, or Unknown (the estimate then says coverage is unknown). Until saved paydays ship (MERGER §4), this is an **estimate that isn't saved**: the screen says so before any entry, and Record payday isn't shown. |
| Track my transactions | Name an account, choose its type and enter an opening balance or mark it unknown. Record the first transaction immediately. |
| Set a savings goal | Enter a name, amount, optional date and starting amount. Show what the target requires using declared inputs. |
| Connect my bank | Explain the optional provider, then start the available connection flow. A canceled or failed link returns to a working local app. |

The June sample household stays in the external clickable prototype only. The approved design handoff bars shipping the prototype's fictional data, so the app has no sample mode unless the owner decides otherwise.

These are shortcuts. All other tasks remain available. Create Master automatically with no extra profiles. With one profile, avoid an unnecessary selection step. Do not require registration, bank setup, server secrets, a business decision, prior history, custom rules, a budget, a goal, daily logging, notification permission or cloud setup. Drafts: in the estimate that isn't saved, inputs stay in memory while you move between tabs. Closing the app leaves nothing behind: no draft, form, planning record or backup entry. Saved drafts start with saved paydays (MERGER §4), and even then a draft posts no cash. Only shortcuts that have been delivered are offered. Existing users retain their records and preferences and can skip first-run guidance.

### Offline feature contract

Once delivered, manual users can maintain accounts, opening balances, cash, transactions, transfers, schedules, income, paychecks, goals, categories, rules, profile views, reconciliation, reports, exports and local backup/restore offline. Preserve desktop updates, iPhone lock and sharing, bank sync and retry for users who use them. The absence of a bank should affect only features that actually consume bank data.

## One navigation system

| iPhone tab | Primary content | Where existing capabilities go |
|---|---|---|
| **Home** | Profile overview, next meaningful action, upcoming bills, warnings | Review payday, payday history, Income and schedules, spending allowance, recent activity, links to unresolved items |
| **Transactions** | Ledger, period, search, account and use filters, sorting, notes and detail. The tab shows Review's count. | Review with count, duplicate decisions and undo, confirmed duplicates (also linked from Settings), Auto sort, Rules and Categories, filtered exports where supported. Future splits and receipts in detail. Undoing a confirmed duplicate offers two labelled actions on both platforms: **Back to Review** and **Keep both charges** (today Windows does the second and iPhone the first under the same name Restore). |
| **Bills** | Upcoming, By frequency, calendar, paid history and overdue items | Expense schedules, next due, annual costs, estimates, manual payments, matching, buffer and coverage |
| **Goals** | Target, deadline, starting funds, progress, contributions and savings preferences | Funding source, three suggested plans when eligible, protected amounts, commitments and re-planning |
| **Reports** | Business profit and loss and personal cash flow. Later: planned versus actual (see below). | Drill-down, omissions, provisional status, reconciliation differences and report CSV |

**Header.** Show the current profile name with the switcher. A visible account control opens Accounts for balances, manual accounts, bank links, sync, errors, retries and statement reconciliation. Settings holds preferences, privacy, update controls, optional server configuration, reminders, backup, restore and eventual device synchronization. Keep existing deep links working. Prioritize labeled actions and accessible menus on compact displays.

**Windows.** Use the same hierarchy in a collapsible sidebar. Keep direct shortcuts for Ledger, Review, Rules, Accounts/Banks, reports and exports, existing keyboard behavior, dense tables and drill-downs. The wider display can show a schedule beside a forecast and the three goal plans side by side. Both clients consume identical calculations.

## Home adapts to the selected profile

| Personal | Business | Master |
|---|---|---|
| Planned or remaining spending | Net profit for the period | Combined cash flow |
| Next payday and allocation | Revenue and expenses | Eligible account balances |
| Upcoming bills and coverage | Obligations, and later tax reserves (see below) | Upcoming obligations counted once |
| Savings progress | Transactions awaiting review | Savings progress and coverage |
| Recent transactions | Recent transactions | Financial activity |

Personal and Business are optional templates. Household, Vacation or Emergency Fund are examples of names a user might choose. A household profile belongs to one user. Shared access by other people remains separate scope. With Master alone, show the task the user started with. A user can choose a landing tab and reorder relevant Home information per profile. Keep important funding gaps visible.

**Personal Home example.** Show $800 planned spending, $2,500 for bills, $300 savings and July 1 as the next payday after the June 1 check. The first upcoming payments are rent $1,500 on June 2, truck $425 on June 3 and electricity $160 on June 5. Show **Review payday** before confirmation, then **View record**. Show remaining spending only when activity supports it. Do not repeat the $800 as if it were still available after untracked purchases.

**Backlog, not in the first releases:**
- **Tax reserves:** a hold you choose by hand, using the same reserve record as Bills and Goals. Foxrain calculates no tax.
- **Planned versus actual:** compares a frozen plan version, period and profile with matched events. It lists unmatched items and later corrections. A later plan edit never erases a past difference.

## Design and usability

Preserve the dark amount panel, restrained green primary action, light neutral backgrounds, tabular amounts, three easy-to-scan rows, generous space and plain language. Resolve the final brand palette against the approved Foxrain logo and existing warm neutrals. Retain the PDF’s layout and visual hierarchy while replacing its three-tab bar with the unified five tabs. The original Plan form distributes across Home → Income, Bills, Goals and Settings. Keep an **Edit payday plan** shortcut that brings these fields together without duplicating their values.

Use system fonts, Dynamic Type, 44 × 44 pt minimum iPhone targets, scalable layouts, dark mode, VoiceOver, keyboard navigation, reduced motion and readable contrast. Never use color alone. Offer private amounts, generic reminders and a covered app-switcher preview. Prefer one prominent action, small previews with See all, and explanations on tap. Expose advanced features in context without removing direct access.

### Proposed usability targets

| Task | Time |
|---|---|
| Create a manual account | 30 seconds |
| Record a transaction | 15 seconds |
| Create a goal | 45 seconds |
| Reach a first payday estimate | 2 minutes |
| Review a routine payday | 30 seconds |

Test at least five first-time users. Aim for four to finish one paycheck and three bills within three minutes unaided. All five should know whether money actually moved. Repeat with a manual-only user, an existing bookkeeper and a user linking an account later. These are targets, not measured results.
