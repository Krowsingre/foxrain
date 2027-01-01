# Foxrain and Payday | Independent response to the revised sequence

1 January 2027 · Review 2 · Documentation only

**Verdict. Keep the unified product. Proceed with design and isolated calculation work when authorized. Revise the saved Payday release before implementation.** A person with no bank connection needs to reach a real estimate on first use. They should never need to understand a server, an accounting profile or a migration to do it.

## What was reviewed

[PR #15 at d555a0e](https://github.com/Krowsingre/foxrain/tree/d555a0e063e7875add5fe9226b9a658acebc52be/docs/plans/2027-01-01-payday) still contains the original [handoff](../plans/2027-01-01-payday/README.md), [Payday specification](../plans/2027-01-01-payday/PAYDAY.md), [merger plan](../plans/2027-01-01-payday/MERGER.md) and [screen reference](../plans/2027-01-01-payday/Payday_iPhone_Development_Plan.pdf). The latest revision I found is the proposed order and decision set in [Claude’s audit, sections 6 and 7](https://github.com/Krowsingre/foxrain/blob/5cbbece9e99e30c75c5db8d57f578c83fc5970ac/docs/audits/2027-01-01-payday-merger-audit.md#L182-L218). That branch adds the audit only. Neither the earlier proposal nor this response constitutes approval to change code or prior decisions.

Checked against [main at 802e42f](https://github.com/Krowsingre/foxrain/tree/802e42faf5b4473ebe213518d270c93e834953f5), [next-phase revision 5](../plans/2026-12-25-next-phase-plan.md), [Profiles revision 5](https://github.com/Krowsingre/foxrain/blob/c114a0e22ba49c1e805375ca711fd0597d1f02db/docs/plans/2026-12-29-profiles-plan.md), [Goals revision 8](https://github.com/Krowsingre/foxrain/blob/c0efc04ca0367f1a149da43fab4ad24af304b3c5/docs/plans/2026-12-28-savings-goals-plan.md) and the [approved design handoff](https://github.com/Krowsingre/foxrain/blob/0aaff93b119a0e0ee110ae3bdbccf813759fd24c/design/approved/Foxrain-Handoff.md).

## Recommended release decisions

| Proposal | Assessment | Change to make |
|---|---|---|
| R1 · Local startup | Accept as a prerequisite | Preserve local unlock, encrypted storage and recovery. Split local sorting from remote refresh. An empty ledger alone gives a new user little to do. |
| R2 · Shared engine | Start early | Exercise date, rounding, protected spending and source identity cases below before connecting production balances. |
| R3 · Prototype | Run alongside R2 | Test the seven reference screens inside the five-tab Foxrain design, including an unconfigured first launch. Use isolated synthetic data outside the shipped books. |
| R4 · Stored Payday on Master before 1C and 2B | **Revise** | Separate a first-use estimate from a durable financial record. Move persistent receipts behind the prerequisites in A1. |
| 1A, 1B, 1C | Retain | Keep duplicate policy A, classification and manual account identity. Put manual reporting parity under 1C. |
| F1–F4, P1–P5, G2–G4 | Preserve gates | Master stays built in. Profiles precede Goals. Keep 2B before stored goals. Use the same obligation and commitment identities throughout. |
| iPhone | Begin feasibility work early | Run the encrypted driver proof and device prototype in parallel with Windows work. The Windows release train need not finish before iPhone testing begins. |

**First useful milestone.** Combine R1 with an offline, session-only preview from R2. Ask for take-home pay, cadence, next date and one bill. Show an estimate, the next due date and any missing information. A balance of zero requires an explicit choice. An unknown reserve permits an estimate with coverage unknown. Explain that the preview is temporary before data entry. Hide unavailable actions, especially Record payday, until saving is supported. An internal preview is sufficient if a temporary public experience would undermine trust.

Measure time from a clean launch to that result separately from the engineering release count. Aim for two minutes to an initial estimate, three minutes for one check plus three bills and 30 seconds for a routine review. No setup wizard, bank, profile choice, goal or history requirement. Let bookkeepers go straight to Transactions. Keep the estimate route accessible on iPhone and Windows.

## Release blockers and required tests

### A1. R4 depends on records that arrive later

**High · Release dependency.** R4 promises receipts, manual income and bills before 1C supplies manual account identity, F3 supplies balance evidence, F4 supplies protected categories and P1 supplies actual membership. A constant named Master cannot identify which cash supports a reservation. C6 already requires a holding account or named outside funds. Phase 0 snapshots cover upgrades. They do not recover a lost device.

**Amend MERGER §4.** Keep the early preview separate. For durable records, prefer 1A → 1B → 1C → F1–F4 → P1–P5, with 2B proof in parallel. Release saved schedules, reserves, overrides and receipts once their migration, portable restore and identity tests pass. This is my proposed safety gate for Payday. The existing Goals gate explicitly applies to stored goals. It does not by itself prohibit earlier Payday storage.

If an earlier Master-only release is chosen, specify a real stable plan ID, named manual holding sources, allocation IDs, reserve ledger, protected amounts, restore policy and an idempotent migration to profiles before accepting live records. Keep unlinked forecasts out of verified funds. Keep bank-supported planning off until matching exists. If the source could be removed, block destruction or detach its evidence safely. Preserve the existing backend removal prohibition during the profile release.

**Pass condition.** Record one check and a partial bill payment. Reopen, upgrade to profiles, link the same account, restore and retry the deposit. The check, reserve and payment each occur once. Original receipts retain their context. Master agrees with the corrected ledger. A failed restore leaves existing books intact.

### A2. Manual entries can split the report from its evidence

**High · Reproduced in a deliberately modified test schema.** Claude F2 is right about the account constraint. Its claim that every report joins bank items is too broad. The [list and count](../../shared/ledger.ts#L241-L274), detail and CSV use the bank join. [Profit and loss](../../shared/ledger.ts#L785-L825) and [daily totals](../../shared/ledger.ts#L832-L869) aggregate another way.

I changed only account item-ID nullability in a disposable database, created a cash account with no bank and entered a posted business Travel expense of $5. The report and daily chart each showed $5. The report drill-down, transaction count and report CSV each returned zero rows. The transaction detail returned null. This is a demonstration of an incomplete migration, not a claim that production already permits bankless accounts.

**Amend 1C.** Model the local account independently of provider membership. Review transaction types, list/detail, account selectors, bank filters, Review, charts, both exports, pending replacements, duplicate logic and restore. The [backfill query](../../shared/ledger.ts#L754-L767) must never pass a missing provider ID to sync. Preserve manual choices when an account is connected later.

**Pass condition.** Use mixed manual and linked accounts. The $5 is visible in the unfiltered list, business report, chart, detail and contributing CSV rows exactly once. A linked-bank-only filter excludes cash. Non-business activity stays available without entering business profit. A bank refresh never changes manual account ownership.

### A3. Restore currently means two different things

**High · Code inspection plus ledger reproduction.** [iPhone Preferences](../../app/src/screens.tsx#L646-L652) calls reopen. [Windows Preferences](../../desktop/src/renderer/src/App.tsx#L1174-L1184) calls keep. The [ledger](../../shared/ledger.ts#L658-L669) deliberately implements two distinct effects. Giving both one Restore label can change what income users believe is available.

For two separate same-day $1,800 test deposits, I deliberately assigned both to business income to exercise the current report. After confirming the duplicate, I ran each action from the same starting state.

| Action | Included business income | Possible duplicates |
|---|---:|---:|
| Reopen for review | $1,800 | 1 |
| Keep both | $3,600 | 0 |

**Amend M2 and 1A.** Make both actions explicit on both platforms. Place confirmed duplicates in Transactions → Review with a Settings shortcut. Retain the review count and period selectors. Respect option A for unresolved items. A second possible deposit stays visible as uncertain and cannot automatically fund another allocation. Manual entry IDs distinguish legitimate repeated purchases. Detect retries by idempotency key, and treat cross-source similarities as review candidates.

**Pass condition.** Run both actions through phone and desktop UI paths, verify identical labeled outcomes and refresh affected plans. A corrected transaction must not silently rewrite a confirmed receipt.

### A4. Bills-first can consume protected necessities

**High · Counterexample to revised decision 3.** A $100 deposit clears. A second deposit is delayed. Bills due before the next usable deposit need $120 and the protected daily-living amount for that interval is $50. Even with savings paused, the combined need is $170. Reserving the entire $100 for bills shows only $20 missing and conceals the other $50.

**Amend PAYDAY §§B–D.** Evaluate dated bill obligations and protected necessities together before discretionary savings. Display the $70 gap. Preserve the floor, explain any unresolved obligations and let the user record actual money received without confirming an impossible split. Treat existing commitments as commitments until amended explicitly. Never spend an uncleared paycheck.

Profiles F4 stores a monthly amount. Convert that amount into a dated coverage schedule before deriving the per-check floor. For $400 monthly groceries with $100 already covered by a scheduled bill, protect the residual $300 once across that month. Two equal eligible checks could protect $150 each if timing permits. Expenses needed earlier take precedence over even distribution. Never add $300 to each check or suppress the whole category because one bill exists.

**Pass condition.** A deposit split into two arrivals, a late check crossing midnight and a canceled receipt all retain the obligation’s identity. A fixed buffer or savings target is assessed once per intended payday group. Separate legitimate deposits remain distinct. Recompute percentages cumulatively and post only the difference. A delayed second part cannot create an extra fixed target.

### A5. Monthly provision and payday cash are different calculations

**High · Internal conflict.** Claude C3 uses annual cost divided by 12. Decision 5 defines the monthly amount as the sum of that month’s checks. Both are useful and can differ. A $636 annual obligation and 53 equal Friday paychecks in 2027 give $53 per normalized month and $12 per check. January has five checks ($60) and February four ($48).

**Amend Goals G2 and PAYDAY §B.** Use one obligation and calendar. Retain the existing Goals monthly normalization and remainder policy for historical capacity until explicitly amended. Use cumulative half-up allocation for the actual dated paycheck schedule. Label the views “Monthly provision” and “Planned this month.” Reconcile annual cents for the same obligation and cycle. Do not require monthly equality or subtract both from capacity. Keep exceptional transfers and temporary buffers out of recurring normalized costs.

**Pass condition.** Verify $636 under both views, the January and February values above, and $33.33 / $33.34 / $33.33 for $100 across three checks. If allocating by bill as well as by check, distribute tie pennies deterministically. Two one-cent bills split across two checks must total one cent per check, even though independently rounding both first halves up would put two cents on the first check.

### A6. Distinguish a permanent buffer from accelerating one payment

**High · Calculation gap in the original plan.** PAYDAY §B freezes ordinary contributions and tracks catch-ups separately. §C carries reserves forward. Without an explicit distinction, an early one-time bill can keep collecting after it has been paid.

**Example.** One nonrecurring $1,200 bill is due immediately after the first of 12 equal monthly checks. The usual $100 plus $1,100 catch-up pays it in full. Continuing the remaining 11 ordinary contributions would retain another $1,100 for an obligation that has ended. If a minimum reserve is intended, record it separately with user consent.

**Amend the forecast.** A catch-up either advances funding for a named obligation or establishes a deliberate continuing reserve. Credit an advance against remaining need once, then rerun all deadlines using pooled cash. Preserve a continuing reserve only when justified by later obligations or a chosen target. Never release the same surplus twice. Show the projected closing balance and any proposed change before confirmation.

**Pass condition.** The one-off case stops collecting after settlement with no buffer. For the recurring June household, retain enough for the next June. The empty-start catch-up leaves $0 at June end, then 11 × $115 less October’s $280 leaves $985 at May end. Next June’s $2,500 adds enough to cover $3,485 exactly. The $985 alone cannot pay the whole $1,100 premium. A delayed June deposit requires a fresh timing check.

### A7. Unused money and outside funds must remain identifiable

**High · Revised decisions 3 and 4.** Turning off carryover can reset the next displayed allowance. It cannot erase cash or make it available twice. With an $800 allocation and $650 of complete eligible activity, $150 remains unassigned if the user declines carryover. A choice to move it into a goal requires a confirmation. With incomplete activity, the remainder is unknown.

C6 should reference the same holding source and reservation ID in Payday and Goals. With $1,000 eligible cash and $600 in Bills, goal set-asides cannot exceed $400 before other holds. Linking previously declared outside funds must reconcile that same $1,000. Stale evidence prevents renewed verification. A payment, reserve release and updated account balance must share a cutoff so they are never applied twice.

**Pass condition.** Test the $150 across rollover, undo and later imported purchases. Test the $600 reserve across two profiles and a relink. A $300 contribution to a $500 commitment leaves $200 to fund. A bank match adds evidence without reposting the contribution.

## Other findings and corrections

| Reference | Disposition |
|---|---|
| F1, F4 | Local start is sound. In [Windows main](../../desktop/src/main/index.ts#L142-L180), constructing the API can throw before local sorting. In shared code, offline failure blocked a local Uber rule when backfill was needed. With detailed provider data, the same offline condition allowed sorting. Split local matching from optional refresh and report each outcome separately. Test offline, absent token, canceled link and failed refresh. |
| F2, F3, F5 | A null item ID fails NOT NULL. An unknown non-null ID fails the foreign key. Identical deposits with distinct IDs can be flagged. The partition uses account name and mask, not permanent identity. Business defaults to true, but a blank category stays outside headline profit. Preserve 1A identity work and 1B use decisions. |
| F6 | The [driver proof](../plans/2026-12-25-next-phase-plan.md#L127) gates changes to stored data. Missing TestFlight distribution does not prove a development build cannot be installed. Keep driver proof, device tests and distribution as separate checks. Phase 2B also needs phone and Windows round trips. |
| C1, C2 | Drop the tagline. PR #15 lists five starting actions including the example. The [handoff](https://github.com/Krowsingre/foxrain/blob/0aaff93b119a0e0ee110ae3bdbccf813759fd24c/design/approved/Foxrain-Handoff.md#L3) bars shipping that prototype’s synthetic data. A blanket prohibition on all future examples is unproven. Keep the sample in the external prototype for now. Four live actions remain once implemented. |
| C3, C4 | Bills owns the schedule. Categories links to the same record. Allow manual goal arithmetic immediately and label it “Based on your entries.” Require at least three qualifying months and the remaining evidence checks for historical suggestions. Keep saved goal records behind the existing gates. |
| C5, C6 | Accept one underlying obligation and shared holding limits, subject to A4 and A7. Assign one funding source to an obligation. A view in a second profile is never a second allocation. |
| C7 | The [next-phase plan, lines 493–497](../plans/2026-12-25-next-phase-plan.md#L493-L497) explicitly excludes budgets from that plan. Keep an explicit scope amendment. This is a scope boundary, not a permanent product ban. The earlier mode switch came from discussion. It was never implemented. |
| M1 | Preserve both features in the backlog. Define tax reserves as a manually chosen hold with no tax calculation. Define planned versus actual against a frozen plan version, period, profile and matched events. Show unmatched items and late corrections. Never use a later plan edit to erase a past variance. |
| M2, M3 | Keep five destinations and the 03E identity. Preserve existing Review, Restore and date controls as specified in A3. Launch with Planned spending. Remaining spending requires coverage for the chosen period, a clear opening allowance, attributed purchases, refunds and exclusions. Completion of 1A and 1B alone cannot establish that. |
| M4, M5 | Keep accessible amounts, scrolling, labels, sufficient touch targets, safe resume and private previews in the core design. Optional reminders and a hide-amounts control can follow. Convert ledger direction once. A $90 card purchase plus a $20 refund leaves $70 expense. Paying the $70 statement changes cash, with zero extra expense. |

## Evidence and handoff

**Executed locally.** Node 24.24, built-in SQLite, synthetic data only. Used the main ledger source with Git blob ID `1068dd554ca4237082171067fab8860189abd90d`. Adapted the desktop test harness for the local driver, import paths and returned row objects. All 15 checks passed, comprising eight ledger regressions and seven probes covering source constraints, hypothetical nullable account linkage, duplicate payroll and bank removal, report impact, both backfill paths and duplicate recovery. Several probes intentionally assert existing failure modes. Passing them establishes reproduction. It does not show a fix. Only A2 changed the schema string in a disposable fixture. The repository’s source and test suite are untouched.

**Independent arithmetic.** Recomputed the reference schedule through the following June, the $8,255 three-month total, $85 protected shortfall, 53-Friday distribution and rounding cases. A4 and A6 include constructed counterexamples for rules that have no implementation yet.

**Unverified.** No production encrypted-driver test, installed Windows app, iPhone build, live bank, real user records, cross-device restore, usability measurement or working Payday implementation was exercised in this review.

**Next revision requested.** Update the handoff, PAYDAY §§B–D and MERGER §§3–5 together. Record the durable storage decision, the two monthly measures, the catch-up distinction and the protected-floor rule explicitly. Add the numeric cases above to the shared fixtures and both client acceptance suites. Keep the checks for unsupported income, account overlap and a failed restore. Submit revised documents for review before implementation.
