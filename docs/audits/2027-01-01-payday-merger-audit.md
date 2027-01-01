# Audit: Foxrain and Payday merger proposal (PR #15)

1 January 2027 · Krowsingre Publishing · Audited: PR #15, branch `docs/payday-foxrain-merger` at `d555a0e`. The PR holds `README.md`, `PAYDAY.md`, `MERGER.md` and the 12-page PDF.

Cross-checked against:
- `main` at `802e42f` (desktop 0.8.1);
- next-phase plan revision 5;
- profiles plan revision 5 (PR #11, `c114a0e`);
- savings goals plan revision 8 (PR #10, `c0efc04`);
- the approved design handoff (`0aaff93`).

**Recommendations only. Nothing was implemented, and no plan was changed.**

Labels:
- **Reproduced:** run against the real ledger code on the encrypted driver.
- **Measured:** recomputed by hand from the stated inputs.
- **Inferred:** read from code or documents, not run.

## Verdict

Approve the direction: one Foxrain app, Payday as the personal Home, and one set of records for planning, bookkeeping and goals. The calculation contract is careful, and every worked number in it checks out.

Revise before building. There are four reasons:

1. **The proposed order delivers Payday last.** Nine releases come before the first payday screen. That works against "immediate usability". Much of it can move earlier without touching the approved safety gates (R1 to R3).
2. **Three items conflict with your own past decisions:**
   - the welcome tagline is flavour text;
   - "Explore an example" ships fictional data;
   - known bills move out of the Categories page where the goals plan puts them (C1 to C3).
3. **The code blocks three first-launch paths today.** These were reproduced below. They need a named release and tests.
4. **Some Home and Reports items have no specification anywhere:** tax reserves, and planned versus actual. They need a spec or should be dropped (M1).

## 1. Workflows checked

Each workflow was traced through the proposal to a screen, a record and a plan section. The product itself couldn't be walked, because Payday isn't built (see Gaps).

| # | Workflow | Has a destination? | Notes |
|---|---|---|---|
| W1 | First launch → Plan my next paycheck → one pay + one bill → estimate | Yes (Home, Bills) | Blocked today by the server setup screen on both apps (F1). |
| W2 | First launch → Track my transactions → manual account → first entry | Yes (Transactions, Accounts) | Blocked today: the schema refuses accounts without a bank (F2). |
| W3 | First launch → Set a savings goal → target and per-check amount | Yes (Goals) | The goals plan allows no plan under 3 qualifying months. The PR asks for manual arithmetic first (C4). |
| W4 | First launch → Connect my bank → cancel → working app | Yes | Today, cancelling leaves you on the setup screen if no server is set (F1). |
| W5 | First launch → Explore an example → exit | Yes | Conflicts with the "no fictional data" instruction (C2). |
| W6 | Add bill → live share → Upcoming / By frequency → detail → Paid / Partly paid / Skip once | Yes (Bills) | The Goals known-bill record must become this record (C3). |
| W7 | Review payday → How much arrived → split → Record payday → View record → correction | Yes (Home) | One receipt per deposit. Needs a backup policy for its table before release (R4). |
| W8 | Shortfall → first gap → top-up or installments → preview → confirm | Yes (Home, Bills) | All arithmetic verified (Measured, section 3). |
| W9 | Between checks → Planned spending → Remaining spending | Partly | Remaining spending needs tracked activity and a spending scope. Not needed for a first release (M3). |
| W10 | Bank sync → match bill payment and paycheck → evidence | Yes (MERGER §3) | Identical paychecks are hidden as duplicates today (F3). |
| W11 | Existing bookkeeping: sync, Review, duplicates, Auto sort, Rules, Categories, report, drill-down, both CSVs, Remove bank, updates, Face ID | Yes, all but one | **Confirmed duplicates with Restore** (in Preferences today) isn't placed in the new navigation (M2). |
| W12 | Switch profile on Home (Personal / Business / Master) | Yes | Business Home lists "Tax reserves and obligations", which no plan defines (M1). |
| W13 | Windows: sidebar, Ctrl+\, dense tables, side-by-side plans | Yes | Keep Review's count visible on the Transactions entry (M2). |

## 2. Findings in the current code

**F1. Both apps require a server before anything else.** (Inferred)
- `app/App.tsx` (`Gate`) shows `Setup` until a server token exists.
- The Windows renderer shows "Connect to your server" until `setup:save` has run.
- The ledger itself is local in both apps, so opening it without a server needs no schema change. Only bank actions need the server.

**F2. A bank-less account can't exist.** (Reproduced)
- `accounts.item_id` is `NOT NULL REFERENCES bank_items` in `shared/ledger.ts`.
- Inserting a "Cash" account with no bank failed with `FOREIGN KEY constraint failed`.
- Every list and report also inner-joins `bank_items` (`TXN_FROM`). So even a worked-around manual row would vanish from the ledger and from reports.
- Manual accounts need a schema change through the safe-upgrade runner, and a left join in every read path.

**F3. Two identical real paychecks collapse into one.** (Reproduced)
- Two $1,800 "ACME PAYROLL" deposits on the same day and account gave one ledger row, one possible duplicate, and $1,800 of income instead of $3,600.
- `markDuplicates` partitions on account, date, amount, merchant, description and pending. Two identical manual entries, such as two $5 coffees, would also collapse.
- Payday treats deposits as the basis of the split. So 1A must keep a possible-duplicate deposit visible as uncertain, not absent. Duplicate detection also shouldn't run across manual entries by default. The proposal's PAY-04 test is right; it needs a home in 1A.

**F4. Auto sort fails entirely when the bank is unreachable.** (Reproduced)
- With one rule ("uber" → Travel) and a failing server, `autoSort` threw `offline`, and the local rule never ran.
- On Windows, `api()` also throws "Server not set up yet." before any local work starts.
- Local rules and category matching must be split from the one-time Plaid re-download.

**F5. New transactions default to business.** (Inferred) `is_business DEFAULT 1`. A manually entered paycheck or grocery bill would land in the business profit and loss. Phase 1B's "Needs a decision" covers this, so manual entry must come after 1B, or ask for use on entry.

**F6. The iPhone isn't protected by safe upgrades and can't be installed.** (Inferred)
- It runs `SCHEMA` and `prepareLedger` on every open, and the next-phase plan blocks iPhone releases that change stored data until its driver proof passes.
- TestFlight isn't set up.
- The PDF is an iPhone design, so these two items decide when you can use it on the phone. Both need you: the driver check needs a device build, and TestFlight needs your Apple credentials.

## 3. Arithmetic checked (Measured)

Every worked number in the PR and the PDF matches:

- **Reference household:** annual bills $30,000, so $2,500 per check. $3,600 − $2,500 − $300 = $800.
- **June with $1,100 reserved:**
  - June costs $1,500 + $425 + $160 + $1,100 + $300 = $3,485.
  - Closing reserve: $1,100 + $2,500 − $3,485 = $115.
  - July and August are $2,385 each.
  - June to August: 13 payments, $8,255. Registration in October is correctly outside the window.
- **Starting from $0:**
  - $2,500 − $2,085 = $415.
  - Insurance on June 10 leaves −$685. Childcare on June 15 leaves −$985.
  - $800 of spending plus $185 of savings covers the $985. That gives $3,485 / $115 / $0.
  - Later in the year: $115 a month over the 11 following months covers the $280 registration and next June's $1,100.
- **$200 protected:** $3,400 is available against $3,485 needed, leaving an $85 gap.
- **$100 over three checks** with cumulative half-up rounding: $33.33, $33.34, $33.33.
- **Dates:**
  - Jan 31 monthly gives Feb 28, then Mar 31.
  - Every 28 days gives Feb 28, then Mar 28.
  - Weekly from Fri Jan 1 2027 gives 53 checks before Jan 1 2028.
- **Smaller examples:**
  - $1,100 ÷ 12 = $91.67.
  - The sheet's $3,626.67 − $2,624.58 − $300 = $702.09.
  - $2,600 pay gives $100 savings; $2,400 pay gives a $100 gap.
  - $1,200 with $300 already assigned over 6 checks is $150 per check.
  - $300 toward a $500 goal leaves $200.

## 4. Conflicts with your decisions or the existing plans

**C1. Welcome tagline.** (Inferred) README "First launch" adds "Plan your money, track your spending and save for what matters." That's flavour text, which your UI rule forbids. **Fix:** keep the heading "Welcome to Foxrain" and the five actions, and drop the tagline.

**C2. "Explore an example" ships fictional data.** (Inferred)
- The approved design handoff says not to ship the prototype's fictional financial data.
- The PR isolates the sample well: out of books, backups, exports and sync. But it is still fictional data in the product, and a sixth first-launch choice.
- **Recommendation:** leave it out of the first release, because it works against minimalism. It's your call.

**C3. Known bills move.** (Inferred)
- The goals plan G2 keeps known bills in the Categories page. It only supports "months between payments", so weekly, two-weekly, four-weekly and one-off bills aren't possible.
- The PR moves bills to a Bills tab with real calendars. I agree.
- **Amend goals G2 and G4:**
  - one obligation record, owned by Bills;
  - the provision per bill is the annual cost over the 12-month cycle from the shared calendar, divided by 12, with rounding defined once;
  - the Categories page links to Bills.

**C4. Goals with no history.** (Inferred)
- The goals plan's "Minimum history" says fewer than 3 qualifying months gives no plans. The PR wants a goal usable on day one from your own entries. This doesn't contradict G2: only history-based plans need history.
- **Amend G3:** a goal can exist with a manual per-check or per-month amount, labelled "Based on your entries". The three plans appear once history qualifies.

**C5. Two meanings of "protected".** (Inferred)
- Goals protects amounts **per category** (a minimum spend that is never cut).
- Payday protects a **spending floor per check**.
- If both exist separately, the same groceries can be protected twice, or a bill can count both as a bill and in the floor. The PR warns about this itself.
- **Fix:** one record. The floor is the sum of protected everyday categories not already covered by a bill, shown both ways.

**C6. Bill reserves and goal set-asides share cash.** (Inferred)
- Goals G3.2 has a reserved amount per holding account, and set-asides that must fit under verified available funds.
- A Payday bills reserve is also money held somewhere. If it isn't entered as a reserve in that same model, a goal set-aside can claim the same dollars.
- **Fix:** the bills reserve is a reserve in profiles F3 and goals G3.2, with its holding account, or "outside Foxrain" with its own identity. It counts in the same check.

**C7. Stated facts the PR gets wrong.** (Inferred) Both are minor:
- The README says the next-phase plan "explicitly excludes budgets". No plan does: `git grep` finds no budget exclusion in any of the three. `FOXRAIN.md` only lists budgets under what the app doesn't do today.
- The "Planning / Accounting / Goals mode switch" it supersedes isn't written anywhere in the repository.
- **Fix:** reword both, so the next reviewer doesn't go looking for them.

**No conflict found** with your approved profile decisions:
- one ledger;
- Master built in and never summed;
- All, Business only and Personal only filters;
- Moved in and Moved out;
- start with Master only;
- current membership for history;
- profiles before goals.

The PR keeps all of them. It also keeps duplicate policy option A.

## 5. Missing or unspecified

**M1. Features with no specification.** (Inferred)
- The Business Home's "Tax reserves and obligations".
- The Reports tab's "planned versus actual".
- Personal cash flow is covered by profiles F1, but the other two aren't in any plan. Each needs a spec or should be cut. For minimalism, I'd cut both from the first release.

**M2. Existing functions to place.** (Inferred)
- **Confirmed duplicates with Restore:** today in Preferences on both apps. Put it in Settings or in Review.
- **Review's count** must stay visible on the Transactions tab and the Windows sidebar. Today it's a top-level entry with a badge, and hiding it would let possible duplicates sit unseen.
- **The period picker** belongs with Transactions and Reports.

**M3. Remaining spending.**
- PDF page 6 says spending is a per-check allocation, "never an account balance or a running total".
- The README adds a "Remaining spending" that depends on tracked purchases and a defined spending scope.
- **Recommendation:** the first release shows Planned spending only. Remaining spending comes after matching works (1A, 1B).

**M4. New scope that costs time.**
- Reminders and notifications, dark mode, hiding amounts, covering the app-switcher preview, Dynamic Type at full scale, and drafts for every form.
- All are reasonable. For a minimal first release, I'd keep accessibility basics (system fonts, 44 pt targets, VoiceOver labels, not relying on colour alone) and defer reminders and hiding amounts.

**M5. Sign convention.** The ledger stores money out as positive. Payday shows magnitudes. Convert in one place only, at the ledger boundary, as MERGER §1 says, and test it with a refund.

## 6. Recommended order

The PR's order puts Payday after 1A, 1B, 1C, F1 to F4, P1 to P5, 2B, shared schedules and the unified interface. It's safe, but you'd wait a long time for the first useful screen. I'd change it as follows. Each step keeps the existing safety gates.

| Step | Release | Why here | Needs |
|---|---|---|---|
| R1 | **Start without a server** (Windows) | Fixes F1 and F4 with no schema change. Bank actions ask for the server only when used. | Your approval |
| R2 | **Payday engine and fixtures** (shared code only) | Pure functions with every number in section 3 as tests. Not shipped, so no risk. | Your approval |
| R3 | Clickable prototype of the seven screens with fictional data, outside the app | The PDF's own stage 1. Tests navigation before any schema work. | Your approval |
| 1A, 1B | As planned, plus F3's deposit handling and no duplicate detection across manual rows | Matching and "Needs a decision" must exist before manual and bank money mix. | Next-phase plan |
| R4 | **Payday on Master** (Windows): manual income, bills, reviews and receipts. No bank matching yet. | The first real Payday use. Records carry a profile id set to Master, so profiles can adopt them later. | **Your decision:** this ships Payday data before portable backup (2B). The goals plan required 2B before stored goals. |
| 1C | Manual accounts and entries (schema change through the safe-upgrade runner) | Fixes F2. | 1B |
| F1 to P5, 2B, G2 to G4, 2A, 3, 2C | As in the existing plans, with C3 to C6 applied | | |
| iPhone | Driver proof, then TestFlight, then the same releases | F6 | Your Apple account and a device build |

If you'd rather keep the PR's order, which is the safest, the only changes needed are C1 to C7 and M1 to M5.

## 7. The PR's five open decisions: my recommendations

1. **Scope, five tabs and the 03E look:** approve. Keep the Payday hierarchy (dark amount panel, three rows), in 03E's colours. Keep Review's count visible (M2).
2. **1C and manual goals:**
   - Approve, with 1C split into R1 (no schema change) and 1C proper.
   - Manual goal amounts as in C4.
   - Self-hosted linking is the only bank route for now. A hosted service is out of scope.
3. **Protected floor, carryover, partial deposits and catch-ups:**
   - The floor is computed from protected categories (C5), and the prompt asks once at setup.
   - At period end, carryover is off by default (unused spending money isn't counted anywhere) and offered as a choice.
   - A partial deposit covers Bills first, then Savings.
   - Catch-ups are spread over the checks before the deadline, always previewed.
4. **Pooled obligations and outside funds:**
   - Each obligation has one funding source.
   - Outside funds are a named reserve (C6).
   - A manual balance is enough for Planned spending, never for Remaining spending (M3).
5. **Weeks and one-offs in Goals, horizon and rounding:**
   - Goals uses Payday's calendar (C3).
   - The horizon is 12 months from review plus the next payday, as the PR says.
   - Cumulative half-up rounding is used in both views. The monthly view is the sum of its checks, so a 53-payday year shows one month with an extra check rather than a different monthly figure.

## 8. What this audit didn't cover

- **No running product.** Payday isn't built, and no prototype exists to click. So no workflow was walked in an app, and no screenshots or timings exist. The usability targets are untested.
- **The reference video** wasn't available. Its observations are taken from the PR as written.
- **The iPhone** wasn't run. F6 is from code and the plan, and needs a device build.
- **Plaid and Windows:** no live Plaid data. F3 and F4 used the test harness's fake bank on Linux, not the Windows installer.
- **Your own books** weren't used. Only synthetic rows.
- **Design:** the PDF's visual system wasn't compared pixel by pixel with the 03E design. That needs the prototype (R3).

## 9. Response to review 2

This answers `docs/audits/2027-01-01-payday-merger-response.md` on PR #15 (`8dd9a09`). I checked each claim against `main` at `802e42f`. I agree with all of it, and four of its corrections are to my own mistakes.

**My errors, confirmed:**

- **C7 was wrong.** The next-phase plan's "Not in this plan" section (lines 494–497) does list "budgets". My search cut its output short before that line. A scope amendment is needed, as PR #15 said.
- **F2 was too broad.** `profitAndLoss` and `dailyTotals` don't join `bank_items`. Only the list, count, detail and CSV do, through `TXN_FROM`. That makes it worse, not better: a manual row would be counted in the report but missing from its drill-down and CSV. That is review 2's A2.
- **F4 was too broad.** Auto sort fails offline only when a bank needs the one-time re-download, meaning its rows have no Plaid codes. My test rows had none.
- **F6:** a missing TestFlight doesn't stop a development build on a device. The driver check, device testing and distribution are separate steps.

**A3 is new and real.**
- Restore on a confirmed duplicate calls `keep` on Windows, where both charges count. On iPhone it calls `reopen`, which sends the row back to Review.
- My `docs/FOXRAIN.md` said both keep both charges. The correction is PR #16.

**A4 to A7 hold.**
- **A4:** bills-first on a partial deposit hides the protected floor. The $100, $120, $50 example shows a $70 gap, not $20. I withdraw my "Bills first, then Savings" answer to decision 3.
- **A5:** my decision 5 ("monthly view = sum of its checks") contradicts my C3 ("annual ÷ 12"). Both measures are needed, under different names.
  - $636 a year gives $53 per normalized month and $12 per check over 53 Fridays.
  - January 2027 has five checks, so $60. February has four, so $48.
- **A6:** a catch-up for a one-off bill must stop once the bill is paid. The recurring household numbers check out: $0 at June end, $985 at May end, $3,485 next June.
- **A7:** declining carryover leaves the $150 unassigned. It can't erase it. Goals and Payday must use one reservation ID for the same holding source.

**A1 (durable Payday records later):**
- I accept the split: an offline estimate first, which saves nothing, and stored receipts only once 1C, F3, F4 and P1 can identify the cash behind them.
- That replaces my R4. The earlier ship date for stored Payday data was a trade-off for embre to decide, and the estimate now gives immediate use without it.

No remaining disagreements.
