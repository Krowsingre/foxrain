# Foxrain merger | Engineering plan and release checks

[Product handoff](README.md) · [Payday workflows and formulas](PAYDAY.md)

**Status.** Proposed changes for audit. No application code or release authorization. Preserve approved features, migration safety and existing review gates. Review the underlying plans linked in the handoff before changing any scope.

## 1. The integration boundary

Keep Foxrain’s existing encrypted local database on each device, Expo/React Native iPhone client, Electron/React Windows client, shared TypeScript and read-only bank connector. Add planning as a consumer of the same accounts, obligations and decisions as the rest of Foxrain. Keep confirmed bookkeeping outcomes separate from predictions. A planner that writes future bills into business profit and loss would break existing reports.

Use pure shared functions for occurrence generation, bill provision, allocations, cash forecasts, goal commitments, eligibility and explanations. Both interfaces render the same typed results. Keep I/O, local storage, notifications, authentication and platform navigation outside the math. Reuse the existing shared reporting policy as 1A and 1B introduce it. Avoid a second set of eligibility filters in the screens.

### Record responsibilities

These are conceptual contracts. Reconcile them with the existing schemas before migrations.

| Record | Owns | Must survive |
|---|---|---|
| Local account and source links | Stable internal ID, type, currency, opening balance with date and provenance. Zero or more provider identities. Manual accounts can exist alone. | A later link, duplicate account merge, reversal, archive and reconnect |
| Ledger entry and evidence | One economic event, amount in cents, direction, date, category, use, flow type, note, origin and related source IDs. A source can be manual, import or bank. | Pending to posted, correction, removal of bank evidence and duplicate review |
| Schedule and occurrence | Source, pay or obligation, regular or irregular, cadence and anchor, expected amount, due date, funding source and version. A dated exception overrides one occurrence. | A date change, a series edit and a partial payment |
| Funding and reserve records | Protected amount, reason, owner, eligible holding account or declared outside funds, currency, recorded changes and effective dates | Account overlap, payment, withdrawal, release or re-planning |
| Payday receipt | Actual deposit IDs, user-approved split, ordinary and extra components, context snapshot, calculation version, idempotency key and any reversal | Repeated taps, relaunch, late bank data and profile membership changes |
| Goals and contributions | Target, holding profile, funding pool, monthly commitments, dated contributions, supporting evidence and review status | Target changes, disputed transfers and history corrections |
| Reconciliation links | Occurrence, entry, applied cents, evidence state and who confirmed it | Partial or grouped payments, refunds, replacement IDs and undo |

Use a single sign conversion at the ledger boundary. Foxrain currently represents outflows as positive and inflows as negative. Render bills, take-home pay and contributions as positive magnitudes with explicit direction. Validate currency before aggregation. A card limit, loan proceeds, unconfirmed transfer or unknown balance must never become spendable income by default.

### Four meanings users must be able to distinguish

| Term | Meaning | Effect |
|---|---|---|
| Expected | A forecast, such as a bill next Thursday | Changes projections only |
| Reserved | Funds earmarked for a purpose | Reduces other commitments that money can support |
| Recorded | The user confirmed an event or allocation | Updates the appropriate record once |
| Verified | Matching evidence supports the specific claim | Adds evidence without posting another amount |

These describe independent properties. A user can record an unverified reserve, and a posted deposit can be verified without being allocated. A matched deposit does not prove a savings transfer took place. Keep event state, reservation, source, freshness and verification distinct. Retain the existing plan’s more detailed labels, including provisional, disputed, stale and last verified.

## 2. Remove setup barriers at the source

1. **Local startup** (release R1 in §4, no schema change). Split local unlock, database readiness and optional bank configuration. Preserve Apple device authentication, Keychain protection, Windows DPAPI, encrypted storage, recovery and read-only failure behavior. Never discard existing books or credentials to enter local mode.
2. **Manual accounting.** Allow cash, bank and card accounts, opening balances, income, purchases, deposits, withdrawals, transfers and corrections. Preserve existing manual choices and ask about ambiguous use. An opening balance affects the starting position without creating income. Avoid creating a ledger transaction for merely dividing a paycheck.
3. **Optional imports.** Local rules and categorization can run with an absent server. Attempt bank backfill only for eligible linked accounts when available. Keep historical bank connections working. Never sync a manual account as if it had a bank token.
4. **Later connection.** On linking a previously manual account, preview account identity, statement coverage, proposed matches and balance differences. Let the user link the sources or keep distinct accounts. Do not add the imported starting balance to the existing one. Preserve the source IDs needed to undo a merge.
5. **Distribution.** Keep self-hosted configuration in advanced settings. An unrelated public user must not receive the owner’s app token or share the owner’s bank identity. Treat hosted connectivity as a separate design requiring distinct user sessions, per-owner bank authorization and isolation tests. Until available, present the real connection requirements before a user commits to that route.
6. **Device scope.** Label saves and bank refreshes as local. Bank updates bring in bank evidence only. Local plans, classifications, rules and receipts remain device-specific until Phase 2C delivers a tested sync model.

## 3. Integrate planning, transactions and savings

### Match a payment once

A scheduled $1,200 insurance bill can generate a usual $100 monthly provision with 12 equal checks. The planning calendar, funding check, goal capacity and payment history reference the same obligation.

1. Create one yearly obligation. In the Goals calculation, use its existing per-bill provision once. In Payday, calculate the dated share and coverage. A goal capacity estimate and a payday reserve are two views of the same cost.
2. Recording a $100 set-aside changes the reserved amount. If the user transfers $100 between their accounts, link the transfer to that reserve. No second expense or second reserve results.
3. On payment, record the actual $1,200 expense once and apply the payment to the occurrence. **Cash** payment from the holding account uses up the associated reserve once. A **card** charge settles the vendor obligation and moves the hold to the card settlement in one step. Only the actual cash settlement of the card uses up that hold. Confirming a vendor payment alone never unlocks the cash. If the user only confirms payment from outside Foxrain, keep the planning confirmation separate until a paying account or source is identified.
4. When the bank entry arrives, propose a match using account, amount, due date, payee, currency and prior decisions. Confirmation attaches evidence to the existing event. Never silently replace a user classification. Similar amounts and dates alone do not establish identity.
5. A bank correction or removal reopens the link for review. Preserve manual decisions and historical receipts. Keep questionable progress out of verified totals until reconciled.

**Duplicates.**
- Two identical real paychecks on one day and account currently collapse into one. This was reproduced: $1,800 of income instead of $3,600.
- Under duplicate policy A, the second deposit must stay visible as uncertain. It doesn't fund an allocation until it's reviewed.
- Manual entries carry their own IDs and are never auto-flagged against each other.

Track applied cents. A $60 payment on a $100 occurrence leaves $40. Two bills may be covered by one payment only through explicit allocations totaling no more than that payment. Preserve the Goals rule that one transfer funds one goal. The planned ledger split feature and payday allocations have distinct purposes.

### Credit cards, refunds and transfers

For a $90 card purchase, count $90 of spending at purchase time. Plan for the statement cash outflow on the payment date. Clearing the card from checking reduces checking cash and the card obligation. The paired transfer creates no additional $90 expense. A purchase already funded from Bills must not also reduce everyday spending. Record interest and fees separately. If only one side is known, show uncertainty and ask for review. Apply linked refunds once and preserve their dates.

In Master, internal transfers cancel. Across a profile boundary use Moved in or Moved out. A business owner draw can support a personal plan only under the confirmed transfer and supported funding rules. Business profit is never assumed to be the owner’s personal paycheck.

### Profiles and available funds

- Retain one complete, built-in Master. Never add profile totals together. Profiles are views of accounts, not copies of money. Preserve the All, Business only and Personal only filters. Membership alone never reclassifies history.
- Preserve the approved use of current membership across all report dates. Preserve the original membership and inputs on each confirmed payday or goal record. After a membership change, explain the difference and require review of affected future plans. Historical receipts remain reproducible.
- Carry profile ID, membership version, account filters and a request generation through lists, forecasts, confirmations, bulk actions, exports and drill-downs. Discard stale responses and repeat previews when inputs change. Keep global categories and rules visibly global.
- Allow profiles to own display settings, income views and targets. Give a shared obligation one responsible funding source and reference it in other relevant views. A single deposit cannot fund two payday receipts because two profiles display it.
- **One reservation ID per hold.** Payday and Goals reference the same holding source and the same reservation. With $1,000 of eligible cash and $600 held for Bills, goal set-asides can't exceed $400 before other holds. Linking previously declared outside funds reconciles against that same $1,000. A payment, the release of its reserve and the updated account balance share one cutoff, so none is applied twice. Stale evidence blocks fresh verification.
- Extend the exact funding pool restriction in Goals G3.3 to payday commitments. When sources overlap, route commitments through one common eligible pool or require disjoint sources. Enforce limits across profiles and holding accounts. Declared outside funds need an identity and reconciliation when subsequently linked.
- Use Profiles F2 and F3 for coverage, source dates, currency and eligibility. Preserve nulls. A user-confirmed bills amount is sufficient for a clearly labeled manual projection. Only verified available funds under the appropriate freshness rules support bank-backed claims. Stale or incomplete data triggers review without blocking unrelated tasks.

### Goal creation on day one

**Immediately available.** Name, target, optional deadline, starting amount, chosen amount or percentage, planned paydays and a simple forecast based on those inputs. For example, $1,200 due after six eligible checks with $300 already assigned requires $150 per check. If no checks remain, display the outstanding amount and ask for a revised deadline or funding source. Show “Based on your entries” and distinguish the arithmetic from affordability.

**History-based recommendations.** Retain G2’s minimum three qualifying months, default six-month window, coverage requirements, lower bounds, nearest-rank 25th percentile, irregular provision and excluded financing. Preserve G3’s three plans, deadline option, adjustable cuts and protected amounts. Show missing evidence and avoid unsupported finish dates. Revise the goals plan’s blanket “no plans” wording so only predictions requiring this history are gated.

**One savings commitment.** A paycheck with $300 assigned to a vacation goal and a monthly target of $500 for that same goal has $200 still to allocate that month. It does not have an $800 commitment. Link contribution IDs to the target and actual funding source. Keep estimated capacity, reserved funds and verified progress distinct. Do not treat all planned savings as verified goal progress.

**Two time scales.** Goals checks monthly affordability. Payday checks whether actual dates and individual checks support that plan. Map commitments to eligible dates, respect already funded installments and test both constraints. If the month fits but one payday fails, offer a timing adjustment, smaller contribution or revised goal date. Require confirmation and update the commitment atomically. Never subtract the entire bills allocation again from a monthly surplus already calculated after expenses.

## 4. Proposed sequence and amendments

This sequence was approved on 1 January 2027. The first useful milestone is internal testing only. The existing plans still control release gates. Prototype the interface and run synthetic arithmetic cases in parallel with early engineering after approval. No live schema changes are needed to test navigation.

| Order | Deliverable | Exit condition |
|---|---|---|
| 0 | Keep desktop 0.8.1's safe upgrades. Start the iPhone encrypted-driver proof and a device development build **now, in parallel**. TestFlight distribution is a separate, later step that needs the owner's Apple account. | Tested interruption and recovery for each affected driver. Unknown versions stay protected. |
| R1 | **Start without a server.** The Windows app opens its local books with no server set, and asks for the server only when a bank action is used. Local rules and category matching run apart from the optional Plaid re-download, and each outcome is reported separately. No schema change. iPhone follows the driver proof. | Tested offline, with no token, with a cancelled link and with a failed refresh. An old install with bank settings keeps everything. |
| R2 | **Shared Payday engine and fixtures.** Pure TypeScript functions, not wired to stored balances. | Every number in PAYDAY and in §5 below passes on Windows and iPhone test runs. |
| R3 | Clickable prototype of the seven screens in the five-tab Foxrain design, with the June sample outside the app, including an unconfigured first launch. Runs alongside R2. | New users find the three amounts and the $985 gap, and know they move money themselves. |
| **First useful milestone** (internal testing only) | R1 plus an **estimate that isn't saved** from R2: take-home pay, cadence, next date and one bill give an estimate, the next due date and any missing information. Existing bill funds are an amount, an explicit $0, or Unknown. The screen says before entry that nothing is saved. Record payday is hidden. | Two minutes from a clean launch to an estimate; three minutes for one check and three bills. No setup wizard, bank, profile choice, goal or history needed. |
| 1A | Account identity, duplicates, totals, reporting and freshness. Also: a possible-duplicate **deposit** stays visible as uncertain and can't fund an allocation. Manual entries are never auto-flagged as duplicates of each other; retries are caught by idempotency key instead, and similarities across sources are review candidates. Undoing a confirmed duplicate gives two labelled actions, **Back to Review** and **Keep both charges**, identical on both platforms. | Provisional totals can be explained. Reports, drill-down and CSV agree to the cent. |
| 1B | Use classification, transfers, refunds and currency | Ambiguous evidence stays visible. Existing decisions survive. |
| 1C | Manual accounts and entries (schema change through the safe-upgrade runner). A local account exists apart from any bank link. **Parity in every read path:** the list, count, detail, account and bank filters, Review, charts, both exports, pending replacement, duplicate logic and restore. Today several paths read transactions without the bank join: the profit and loss, daily totals, `reviewCounts`, `ledgerMonths` and `duplicateCount`. `markDuplicates` joins accounts without bank items. Every read path is checked one by one, rather than assumed. The re-download query never passes a missing provider ID to sync. | The $5 manual expense appears exactly once in the unfiltered list, business report, chart, detail and contributing CSV rows. A bank-only filter excludes cash. A bank refresh never changes a manual account's ownership. |
| F1 to F4 | Shared flow classification, history coverage, balance evidence and categories (including the one protected-amount record, PAYDAY C2) | Manual and bank evidence follow the coverage rules. Current, available and unknown stay distinct. |
| P1 to P5 | Profiles and every profile-aware path together | Master reconciles to the corrected prior reports. Switching and overlapping membership can't leak or multiply funds. |
| 2B.0 proof | Portable restore format proven on another device, in parallel with the rows above | As in the next-phase plan. |
| 2B.1 | Usable backup and restore. **Prerequisite:** the transaction-continuity matching and review logic from next-phase 2A.1. Restore leaves the live cursor behind, so its first download must match returning rows. The Disconnect and archive controls stay in 2A, later. | As in the next-phase plan, including a verified portable round trip of every new Payday table before saved paydays ship. |
| Shared schedules and **saved paydays** | Income, obligations, exceptions, holds, reserves, commitments, evidence links, corrections and receipts. This is the first release that stores Payday records. It needs 1C, F1 to F4 and **P1 to P5 together**, plus 2B.1 with a portable round trip of the new records. This row delivers storage only: recording a payday is turned on when the review and shortfall protections in the Payday row pass. Manual and imported activity for the same money may overlap only once §2.4 passes its test: one manual deposit, then its import, counts once, keeps both source IDs and can be undone. Until then that overlap is turned off. | See the pass conditions below. One obligation supplies every view. |
| Unified interface | Five tabs, profile-aware Home, first-use shortcuts and Windows navigation | A planner and a bookkeeper each finish a first task without setting up the other's features. |
| Payday | Dated forecasts, reviews, history, protected spending and shortfalls, with Planned spending only | Both platforms pass the reference cases. Basic matching and duplicate prevention exist before imported and manual activity mix. |
| G2 to G4 | Historical capacity, goal plans, progress and linked payday contributions. Manual goal amounts ("Based on your entries") work from day one of this release. | No overlap, unsupported funding, double provisions or hidden reductions. Stored goal tables are covered by 2B. |
| 2A | Non-destructive disconnect, archive, reconnect and overlap handling | Keep receipts, profiles and historical evidence. Remove stays unavailable while profiles exist until this is safe. |
| 3.1 to 3.5 | Statement reconciliation, transaction splits, receipts, full exports, CSV and OFX import | Each keeps its own specification and regression gate. |
| 2C | Separately specified cross-device sync | Research first. |

**Pass conditions for saved paydays.** These are two separate tests.

1. **Upgrade:**
   - An old ledger with no Payday data upgrades to profiles.
   - Master matches the corrected reports.
2. **Round trip, after profiles exist:**
   - Record a check and a partial bill payment.
   - Reopen, link the same account, back up, restore on another device, and retry the deposit.
   - Result: one check, one reserve and one payment, each keeping its original context.
   - An invalid restore leaves existing books intact.

An earlier Master-only saved release was considered and not recommended. If the owner chooses it anyway, it needs all of the following before it accepts real records:
- a real, stable plan ID;
- named manual holding sources;
- allocation IDs and a reserve ledger;
- protected amounts;
- a restore policy;
- an idempotent migration to profiles.

### Changes to the companion documents (made 1 January 2027)

- **Next-phase plan.** Amend the budget exclusion explicitly. Introduce 1C, register identity merge and reversal hooks, extend backup coverage, and coordinate iPhone safety. No tax filing, investment advice or automatic bank transfers are introduced.
- **Profiles plan.** Add manual and cash account identity, schedules, protected spending preferences, snapshot rules, shared obligations, Home defaults and funding checks to F1 through P5. Apply profile context to every new path. Adopt a visible profile choice when connecting additional accounts.
- **Goals plan.** Replace the month-only known-bill interval with a calendar rule supporting weeks, months, years and one-offs. Move bill editing to Bills with a link from Categories. Define one calculation for per-obligation provisions and their rounding. Keep G2’s matched/unmatched handling and do not deduct the corresponding cash reservation again. Allow immediate manual targets while preserving G2 and G3 evidence gates.
- **Design handoff and overview.** When approved, update diagrams, screen inventories, labels, shortcut mapping and feature status. Keep implemented, approved and proposed work identifiable. Retain existing accounting functions, branding, local protection and platform-specific conveniences.

### Delivery dependencies and prototype work

Design the shared schedules, allocation records and backup policies together before 2B. The proposed sequence above places their production rollout after verified restore. Preserve the existing plan’s ability to develop the 2B proof in parallel. Require storage coverage for every new table before its release. Later automation may suggest recurring payments and matches, but reconciliation and duplicate protection must already work at the first bank-connected release.

Start with a clickable version of the seven screens using isolated fictional data. Test Home, bill entry, income, payday confirmation and the shortfall path before committing the navigation. Then run the shared calendar and allocation fixtures, exercise two complete cycles in a local beta, and run TestFlight and Windows trials for recovery, large text, reminders and the offline path. Release only when the totals can be explained and no known data loss, double posting or false confirmation remains.

## 5. Validation matrix for the next implementation

These are future checks. The proposed feature does not yet exist. Use shared fixed-date fixtures, then exercise the actual iPhone data layer and Windows IPC on encrypted databases. Include migrations from existing releases. Never use live bank details in fixtures or logs.

| ID | Scenario | Required result |
|---|---|---|
| UX-01 | Clean install offline, canceled linking, old install with bank settings | Local tasks work without a server. Cancel loses no data. Upgrade preserves books, credentials and preferences. |
| UX-02 | Start each shortcut, leave and return | Draft resumes. All tabs remain accessible. The app has no sample mode, because the sample lives in the external prototype. |
| UX-04 | First useful milestone, clean install offline | An estimate appears with no server, bank, profile or history. The screen says it isn't saved. Record payday isn't shown. An Unknown bills balance gives "coverage unknown", not $0. Inputs survive tab changes. Kill and reopen the app: no financial draft, form, planning record or backup entry remains. Timed separately: two minutes to an estimate, three minutes for three bills. |
| UX-05 | Saved-drafts release: leave mid-setup, kill and reopen | The draft comes back. No cash is posted. |
| UX-03 | Large text, screen reader, keyboard, dark mode, private amounts, denied reminders | Main actions remain accessible. No warning depends only on color. Test the timing goals in the handoff. |
| PAY-01 | June standard, empty reserve and $200 protected cases | Match [the reference household](PAYDAY.md#reference-household-for-both-platforms), including $115 closing reserve, $8,255 upcoming total, $985 required top-up and $85 unresolved gap. |
| PAY-02 | $100 over three equal checks | $33.33, $33.34, $33.33. Every confirmed split sums to the deposit, including after edits and rounding. |
| PAY-03 | Jan 31, 2027 monthly versus every 28 days. Weekly from Jan 1, 2027. Leap day. | Feb 28 then Mar 31 versus Feb 28 then Mar 28. 53 weekly checks before Jan 1, 2028. Feb 29 returns in the next leap year. |
| PAY-04 | Same-day bill and deposit, second check delayed, two identical legitimate paychecks. Friday's late part and a separate Saturday paycheck arriving together. | Default to bill first, ask about clearance. One fixed target per funding pool and intended payday group: two groups overall, one charge each. Neither double-credit nor silently discard a disputed deposit. |
| PAY-05 | $2,500 bills target, $300 savings, zero protected floor | $2,600 pay permits $100 savings by approval. $2,400 leaves a $100 gap. Zero or uncertain income avoids division. |
| PAY-06 | Overdue before first pay, missed check, variable bill, change one date, early bill beyond anniversary | Preserve prior obligations, show the first and worst deficits, keep original anchors and catch the next-cycle payment. |
| PAY-07 | Pay $60 of $100, undo, archive, later import and refund | $40 remains until undo. Restore $100 once. Keep open amounts and reapply confirmed evidence only once. |
| PAY-08 | Repeated tap, app killed mid-save, relaunch and retry | One active receipt per deposit. No partial reservation. Retain failed drafts and reverse mistakes by linked correction. |
| FIN-01 | Manual account later linked. Pending becomes posted. Source changes or disappears. | Preserve local identity, opening balance, notes and choices. Resolve disputed evidence without duplicate effects. |
| FIN-02 | Card purchase and settlement, internal transfer, business owner draw | One expense, correct dated cash need and no fictitious income in Master. |
| FIN-03 | Same account in two profiles, A → B → A switch during loading, changed membership during confirmation | One funding pool or blocked conflict. Drop stale results. Re-preview changed inputs. Preserve past receipts. |
| FIN-04 | $1,200 yearly bill, $300 toward $500 goal, weak source funding, protected necessities | Count the obligation once, leave $200 on the same goal, limit support to source capacity and preserve the spending floor. |
| FIN-05 | Zero, two and three qualifying months, stale available balance | User targets and declared forecasts work immediately. Historical suggestions require the threshold and remaining evidence tests. Stale funds cannot verify new progress. |
| FIN-06 | Spending carryover, refund, incomplete tracking, reset allowance | Preserve real cash. No duplicated credit. Hide unsupported remaining amounts. |
| PAY-09 | $100 cleared, second deposit delayed, $120 of bills before the next usable deposit, $50 protected | A $70 gap is shown with savings paused. The floor is kept. Money received can be recorded without confirming the split. |
| PAY-10 | $636 a year, 53 Friday checks in 2027; two one-cent bills over two checks | Monthly provision $53, per check $12, January planned $60, February $48. Annual cents reconcile. One cent on each check. |
| PAY-11 | One-off $1,200 bill right after the first of 12 monthly checks | The $100 share plus a $1,100 advance pays it. The remaining 11 checks collect nothing for it unless a reserve was chosen. |
| PAY-12 | Empty-start June household into year two | $0 at the end of June, $985 at the end of May, $3,485 next June covers June exactly. A delayed June deposit triggers a new timing check. |
| PAY-13 | $400 of monthly groceries protected, $100 covered by a scheduled bill, two equal checks | $300 is protected once across the month, about $150 per check if timing allows. Never $300 per check, never $0. |
| FIN-07 | $800 allowance, $650 of complete activity, carryover declined; then move to a goal | $150 stays unassigned, and moving it needs a confirmation. With incomplete activity it shows as unknown. |
| FIN-08 | $1,000 eligible cash, $600 held for Bills, in two profiles and after a relink | Goal set-asides are capped at $400. One reservation ID everywhere. A bank match adds evidence without reposting. |
| FIN-11 | $1,000 in checking, $600 held for Bills. The bill is paid by credit card, then there's a $100 card refund, then $500 is cleared from checking. Run it with both refund choices, and repeat across overlapping profiles, a relink, a duplicate import and a retry. | The $600 hold moves to the card settlement in one step, so Goals can still take only $400. After the refund, $500 is owed. **Surplus released:** after settlement, $500 is free and nothing is held. **Surplus kept:** after settlement, $500 is in checking, $100 is still reserved and **$400 is free**. One purchase, one refund, no extra expense. |
| DATA-03 | Restore, then a restored $1,800 deposit returns under a new provider ID, posted two days later. Repeat the import. | One counted deposit, with its original receipt, notes and reserve. An ambiguous match is kept out of funding until reviewed. The repeat import creates no second allocation. The manual and imported overlap restriction from 1C onward still holds. |
| FIN-12 | Balance-only user with incomplete activity | Planned spending only. No Remaining spending. |
| PAY-14 | $1,000 paycheck arriving as $600 Friday and $400 Saturday, $100 fixed savings, $20 buffer. At 10%, two five-cent parts. | $880 remainder, with targets charged once for the group. The late part can be retried, reversed and reapplied. 1 cent total at 10%. |
| PAY-15 | $100 restricted to Bills, $20 newly cleared, $80 bill, $50 necessities. Groceries needed Feb 2 with pay on Feb 10. A month with no checks. | Shortages shown separately: $30 on necessities, $20 restricted surplus, never $10 pooled. The Jan 27 check is used, or the Feb 2 shortfall is shown. Earlier funding is carried forward once. |
| PAY-16 | $1.01 and $1.02 over five checks, in both input orders, with a frozen first check | Check totals 41, 40, 41, 40, 41. Bill totals 101 and 102. The same result in either order. Frozen allocations are unchanged. |
| PAY-17 | $1.01, $1.04 and $5.00 with deposits of $333, $1 and $666, in both input orders. 1, 1 and 3 cents over six equal checks. PAY-16 with the first check frozen, then the first bill cut to 100 cents. | Running totals (34, 34, 167), (34, 34, 167), (101, 104, 500): per-check 235, 0 and 470, with no step that can't balance. All bill totals reached. Frozen edit: 40, 41, 40, 40 over the remaining four checks, with the first receipt unchanged. |
| FIN-09 | Manual cash account with a $5 business Travel expense, alongside a linked account | The list, report, chart, detail and CSV each show the $5 exactly once. A bank-only filter excludes it. |
| FIN-10 | Two distinct $1,800 same-day business deposits in the same account and report period, one confirmed as a copy; reset to that state before each undo action, on both platforms | Back to Review: $1,800 included and 1 possible duplicate. Keep both charges: $3,600 included and 0 possible duplicates. The same labels and results on Windows and iPhone. |
| DATA-01 | Backup, interrupted upgrade, invalid restore, disconnect and reconnect | Recover every receipt, decision and contribution. Never restore credentials from portable records. No unreviewed deletion or replay. |
| DATA-02 | Same fixtures on Windows and iPhone, app offline on one device | Identical inputs yield identical cents and dates. Neither client claims changes have reached another device without sync. |

## 6. Decisions (approved 1 January 2027)

The owner approved all six recommendations below, after audit 5. This approves the plan, not building: each row of §4 still needs its own go-ahead to build, and every existing release gate stays in force.

1. **Scope, five tabs and 03E:**
   - Recommended: approve.
   - Keep the Payday hierarchy (dark amount panel, three rows) in 03E's colours.
   - Transactions shows Review's count.
2. **Order:**
   - Recommended: the §4 order, with the first useful milestone (R1 and the estimate that isn't saved) before 1A, and saved paydays after 1C, F1 to F4, P1 to P5 and 2B.1.
   - **Decided:** the estimate that isn't saved is for internal testing only. The first publicly available Payday must save and resume, so a household's bills never have to be typed twice. In §4 the first useful milestone is therefore an internal milestone, and the first public Payday is the saved-paydays row together with the Payday row.
   - Manual goal amounts as in G2 to G4.
   - Self-hosted bank linking is the only route for now.
3. **Protected spending, carryover, partial deposits and catch-ups:**
   - Recommended: protected necessities are checked with bills before savings (PAYDAY C2), and asked once at setup.
   - Carryover is off by default and leaves money unassigned, never erased.
   - A partial deposit goes to the combined dated need.
   - Each catch-up is either an advance or a continuing reserve, and later ones are spread over the checks before the deadline. All are previewed.
4. **Pooled obligations and outside funds:**
   - Recommended: one funding source per obligation, and one reservation ID shared with Goals.
   - Outside funds are a named hold.
   - A manual balance supports Planned spending, never Remaining spending.
5. **Calendar and rounding:**
   - Recommended: Goals uses Payday's calendar.
   - The horizon is 12 months from review plus the next payday.
   - Cumulative half-up rounding, with the two labelled monthly measures (PAYDAY B).
6. **Sample mode:**
   - Recommended: no sample inside the app. The June household stays in the external prototype.

**Requested review output (earlier rounds).** For each conflict, identify the exact plan section or code path, a reproducible example, the effect on users, the proposed correction and a release test. Separate changes to existing decisions from implementation details. Identify any current Foxrain or Payday capability without a destination. Keep the review independent of code changes.

## 7. Revision 2 changes

| Source | Change | Where |
|---|---|---|
| Claude C1 | Tagline removed | README First launch |
| Claude C2, review 2 | Sample mode removed from the app and kept in the prototype | README First launch, UX-02, §6.6 |
| Claude F1, F4, review 2 | R1 start without a server, and local sorting split from the re-download | §2.1, §4 |
| Review 2 A1 | The estimate isn't saved at first; saved paydays come after 1C, F3, F4 and P1; the Master-only saved release isn't recommended | README, §4 |
| Review 2 A2 | 1C read-path parity; the earlier "every report joins bank items" claim corrected | §4 1C, FIN-09 |
| Review 2 A3 | Restore split into two labelled actions on both platforms | README Transactions, §4 1A, FIN-10 |
| Claude F3 | Identical paychecks stay visible as uncertain, and manual entries aren't auto-flagged | §3, §4 1A |
| Review 2 A4, Claude C5 | Protected necessities checked with bills, floor derived from F4, one shared record | PAYDAY C2, PAY-09, PAY-13 |
| Review 2 A5 | Monthly provision vs Planned this month, and tie pennies | PAYDAY B, PAY-10 |
| Review 2 A6 | Advance vs continuing reserve, and year two of the empty start | PAYDAY B, reference household, PAY-11, PAY-12 |
| Review 2 A7, Claude C6 | Unassigned money after carryover, and one reservation ID | PAYDAY 5, §3, FIN-07, FIN-08 |
| Claude M1, review 2 | Tax reserves and planned versus actual defined and moved to the backlog | README |
| Claude M3 | Planned spending only at first | PAYDAY 5 |
| Review 2 F6 | iPhone driver proof and device build in parallel, separate from TestFlight | §4 row 0 |

Not changed: the owner's approved decisions on profiles, duplicate policy A, profiles before goals, and 2B before stored goals.

## 8. Revision 3 changes (audit 3)

| Audit 3 | Change | Where |
|---|---|---|
| 1 | Saved paydays need P1 to P5 together and 2B.1 with a portable round trip. The upgrade and round-trip tests are split. Storage comes before recording. Manual and imported overlap stays off until §2.4 passes. | §4, §6.2 |
| 2 | Inputs in the estimate that isn't saved are memory only. Drafts start with saved paydays. No "safe to spend" claim until bills, starting funds and needs are known. Whether the estimate is public is left to the owner. | README First launch, PAYDAY intro and §1, UX-04, UX-05, §6.2 |
| 3 | Targets charged once per intended payday group. Cumulative percentages. | PAYDAY B, PAY-14 |
| 4 | Restricted Bills money and necessities kept separate. How necessities are dated. Months with no checks. | PAYDAY C2, PAY-15 |
| 5 | The annual check covers ordinary funding plus advances applied. A two-way cents rule replaces the bill-ID tie-break. The link to G2's one-off rules. | PAYDAY B, PAY-16 |
| 6 | A hold moves to card settlement | FIN-11 |
| Corrections | The bank-join sentence corrected (`reviewCounts` and `ledgerMonths`). FIN-10 gets precise fixtures. | §4 1C, FIN-10 |

All six checked against the documents and `shared/ledger.ts`. Every number was recomputed and is correct. No disagreements.

## 9. Revision 4 changes (audit 4)

| Audit 4 | Change | Where |
|---|---|---|
| 1 (blocking) | The greedy cents rule is replaced: future feasibility comes first (a bounded integer flow over the remaining checks), then remainder and ID, with a hard-constraint fallback. Edits are rebased on remaining need. | PAYDAY B, PAY-16 tests |
| 2 | 2A.1 continuity matching becomes a prerequisite of 2B.1. A test for the $1,800 deposit under a new ID. | §4 2B.1, DATA-03 |
| 3 | Card charge vs cash settlement. FIN-11 covers both refund choices ($500 or $400 free). | §3 step 3, FIN-11 |
| Consistency | PAY-04 uses intended payday groups. The balance-check alternative removed (FIN-12). The 1C bank-join claim made specific (`duplicateCount`, `markDuplicates`). | PAY-04, PAYDAY intro, §4 1C |

Checked against the documents and `shared/ledger.ts`. I reproduced the counterexample: revision 3's rule fails at the second check. I ran the new rule on every case above, and it matches the audit's expected values. No disagreements.

