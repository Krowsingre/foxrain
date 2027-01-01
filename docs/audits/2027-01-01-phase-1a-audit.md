# Phase 1A audit · Fix wrong totals

**Date:** 1 January 2027 · **Build:** desktop 0.9.0, branch `claude/phase-1a` · **Spec:** [next-phase plan](../plans/2026-12-25-next-phase-plan.md), Phase 1A and the Payday amendments to 1A.

Each finding is labelled **Reproduced** (run and seen), **Measured** (timed or counted) or **Inferred** (from reading code or docs only).

## 1. Workflows checked

Walked in the built Windows renderer, driven by Playwright against the real `shared/ledger.ts` on a seeded encrypted test database (three links: two to the same bank, one stale; a possible duplicate, an orphaned confirmed copy, a manual blank, a legacy decision).

| # | Workflow | Result |
| --- | --- | --- |
| W1 | Open Ledger: header shows "2 of 3 banks updated · 1 needs attention", links to Banks; summary marked Provisional | Reproduced |
| W2 | Review › Duplicates: orphaned row "Check duplicate" and possible row "Possible duplicate" listed; legacy list shown | Reproduced |
| W3 | Open the orphaned copy: "The transaction you kept was removed by the bank. Count this one instead?", **Count this one** / **Keep excluded**; Count this one moves $50 from at-risk to the headline | Reproduced |
| W4 | Open the possible duplicate: **Keep both charges** / **Confirm duplicate**; confirm excludes it | Reproduced |
| W5 | Legacy decision › **Confirm**: shows current matching rows, or "No matching transaction today" and **Confirm without a pair**; list empties after | Reproduced |
| W6 | Reports: Provisional box with at-risk lines and reasons | Reproduced |
| W7 | Banks: stale bank "Needs attention"; "Card · 0916 may be linked twice" side by side; **Same account** removes the suggestion and the rows become a possible duplicate in Review | Reproduced |
| W8 | Rules › New rule "uber": preview "Apply to 1 uncategorized entry" (the manual blank is skipped); apply fills exactly that row | Reproduced |
| W9 | Open the manual blank: **Let rules and auto sort choose** hands it back and the rule fills it | Reproduced |
| W10 | Upgrade a 0.7.2-shaped ledger (Windows runner and the iPhone path) with a confirmed copy and a "Keep both" | Reproduced (tests) |

No page errors in any run. Screens were not walked on iPhone (see gaps).

## 2. Findings

### Done-when criteria

| Item | Done when | Result |
| --- | --- | --- |
| 1A.1 | Two institutions, same card name and last 4, $5 each: $10 gross expenses | **Reproduced** (test). Also: same bank twice is a suggestion only; Different accounts remembered through two more syncs; same `persistent_account_id` merges; two accounts on one link with the same mask never merge; merge and reversal hooks run inside the transaction. |
| 1A.2 / rule 1 | Every path agrees with hand-computed totals | **Reproduced** (test): P&L gross income and gross expenses separately, at-risk lines, Provisional reasons, daily totals, report-only count, each category drill-down's rows and sum, Review counts. |
| 1A.2a | Every total rebuilt from the CSV alone | **Reproduced** (test): income, expenses, at-risk and Provisional rebuilt from columns; every `exclusion_reason` checked. |
| 1A.3 | Decisions kept | **Reproduced** (tests): first audit's sequence (confirm, bank changes description) keeps the decision as `needs_review`; re-audit F03 "Keep both" migrates to `both_real`, `legacy`, no counterpart, still counted, never re-flagged; confirming attaches the chosen pair; Back to Review deletes the decision. |
| 1A.3a | No confirmed duplicate hides an amount without it shown at risk | **Reproduced** (test): the re-audit's $50 table exactly ($0 headline, $50 at risk, Provisional; Count this one gives $50 and clears it); pending kept row that posts under a new id is not treated as removed. |
| 1A.4 | Both reproductions pass | **Reproduced** (tests): assign, rule, clear, sync twice, auto sort: stays blank; manual blank on a pending row keeps source `you` when it posts. |
| 1A.5 | Parity test passes; the old preview query is gone | **Reproduced** (test) with competing priorities, a possible duplicate, a confirmed copy and a manual blank; a rule that loses every row previews 0. **Inferred:** `rulePreview` now calls `planRules`; no separate query remains. |
| 1A.6 | One bank's fresh sync can't make a stale bank look current | **Reproduced** (test): never synced, partial failure, 3-day staleness, total failure, recovery; upgrade starts `last_success_at` from `last_sync_at`. |
| Payday 1A | Possible duplicate deposit stays visible | **Reproduced** (test). Identical paychecks stay in the ledger as uncertain; identical charges are hidden. |
| Payday 1A | Back to Review / Keep both charges, same on both apps | **Reproduced** on Windows; **Inferred** on iPhone (same shared `duplicateView` wording and actions; typechecks). |

### Other results

- **Measured:** 20,000 transactions on two links of the same card, encrypted file database: sync 648 ms, Same account re-match 97 ms, full-year P&L 39 ms, report CSV 134 ms, rule preview 19 ms, Review duplicates list 13 ms.
- **Reproduced:** opening the books still changes nothing in `transactions` (startup test from Phase 0 passes against ledger version 3). The version 3 migration adds tables and columns only; it doesn't recompute the matcher's suggestions on open. They are recomputed at the next sync or decision.
- **Reproduced:** full suite 93 passing, 0 failing; desktop and iPhone typecheck clean.
- **Inferred:** the iPhone app upgrades through `PRAGMA user_version < 3` in `prepareLedger`, the same steps as the Windows migration; the test runs it twice and checks it runs once.

### Found by the Codex review on PR 20, fixed

- **Reproduced, fixed:** three links to one card, Same account for (a, c) then (b, c) left a split off, so three identical rows gave one possible duplicate instead of two. Same account now joins the two whole groups and records which accounts moved, so a reversal moves exactly those back.
- **Reproduced, fixed:** a `persistent_account_id` that arrives on a later sync (including every account after the upgrade) didn't join accounts that already had identities. It now does.
- **Reproduced, fixed:** re-confirming a duplicate that changed left it in "Check again?". A decision now keeps a snapshot of both rows when you decide, and asks again only if either row changes after that. This also makes the iPhone upgrade give the same result as Windows for a legacy confirmed copy.

## 3. Differences from the plan, for embre

1. **An exclusion reason for uncategorized rows.** The plan's list for `exclusion_reason` has no value for a business row with no category, which is left out of the totals. Leaving it empty would say "included". The build uses `uncategorized`. Needs your OK.
2. **"Decisions from before 0.8".** That's the plan's heading for the legacy list, used as written. Those decisions were also made in 0.8.0 to 0.8.2, so "before 0.9" would be accurate. Needs your OK to change the wording.

Both are small and don't change any totals. Nothing else differs from the plan.

**embre approved both on 1 January 2027.** The plan now lists `uncategorized`, and the heading reads "Decisions from before 0.9".

## 4. Gaps

- **A real 0.7.x or 0.8.x database.** The plan's 1A gate says the upgrade must run on a copy of a real database. Tests use the real 0.7.2 schema with synthetic rows. This needs your own books: copying `foxrain.db` and running 0.9.0 against the copy, or installing 0.9.0 once it's released (Phase 0 snapshots the ledger first).
- **iPhone screens** were not run. There's no iPhone simulator here and TestFlight isn't set up. The iPhone code typechecks and uses the same shared ledger and wording, but it's unseen.
- **Plaid institution id.** Taken from Plaid Link's success metadata on both apps. Not seen against a live link here; links saved before 0.9.0 have none, so they fall back to the bank name for suggestions, as the plan says.
- **Installed Windows app.** Walked in a browser with a stand-in bridge to the real ledger, not in the installed Electron app. CI builds the installer.
