# Response to the independent 0.10.0 audit

1 January 2027 · Audit: [PR 23](https://github.com/Krowsingre/foxrain/pull/23), `docs/audits/2027-01-01-phase-1b-independent-review.md` at c632232 · Fixes: branch `claude/phase-1b-audit-fixes`

All six findings were **reproduced** with the auditor's test file on the project's own encrypted driver (better-sqlite3-multiple-ciphers): 1 control passed, 10 checks failed at db15db8, the same result the auditor reported with a compatibility adapter. All are fixed. The auditor's file is now part of `npm test` (`desktop/test/foxrain-1b-audit.test.ts`), with two edits: the A5 and A6 calls pass the preview token the A5 fix requires, and an A5 control checks that an unchanged preview still applies. Our extra cases for the probes and completion orders are in `desktop/test/audit-1b-fixes.test.ts`. Full suite: 158 of 158 on the encrypted driver.

| Finding | Reproduced | Fix |
| --- | --- | --- |
| A1 late Auto sort download | Yes, $100 with no warning | A history download takes a snapshot of each row when it starts. A row that changed since (newer sync, your edit) is left alone. The download writes bank categories, and a currency only on rows not yet verified. After it, duplicates, transfers and refunds are matched again. The sync position is never moved (unchanged). |
| A2 transfer reconfirm / one side recategorized | Yes, both | Confirming rechecks the pair now: opposite equal amounts, both posted, within 5 days, same checked currency, different permanent accounts, neither a duplicate copy, not a confirmed refund. A failing pair stays in Review with the reason. Recategorizing one side of a confirmed pair reopens it (Review, period provisional) and puts the other side's earlier category back. |
| A3 refund after becoming a charge / also a transfer | Yes, both | Confirming rechecks: credit still a credit, purchase a posted expense, same merchant, purchase not later, same checked currency, not in a confirmed transfer. Confirming a transfer drops refund questions on both rows, and the reverse. Suggestions that no longer hold are dropped on each match run. Partial refunds still work (tested). |
| A4 currencies combined | Yes, both, and both probes | Duplicates are only matched within one currency; transfers and refunds need the same checked currency. Open amounts and the uncategorized amounts add US-dollar rows only; other rows are counted, shown as "N in another or unchecked currency, not added". The CSV open lines say "USD only" and add a count line. |
| A5 preview drift | Yes, both | Each preview returns a token of exactly which rows it covers and their values. Applying needs that token and is refused, with nothing changed, if the rows differ now. Both apps pass the token, drop previews that arrive after the choices changed, and preview again after a refusal. |
| A6 undo after posting | Yes, and the currency probe | When a pending row posts, its review rows move to the posted id, so Undo restores it once; a real later edit is still left alone (tested). A currency you confirmed moves too; if the bank then sends a different one, the row goes back to unknown and asks. |

**Additional checks.**

- *Review period mismatch*: fixed. The Transfers and Refunds lists now follow the chosen period, like their counts. A transfer pair is listed when either side is in the period; a refund when its credit is.
- *Counts*: after first leaving it out as outside the plan, embre approved it (1 January 2027). The Transfers and Refunds tab counts now count pairs, with exactly the same predicate as their lists, so a count always equals the rows listed. The Review total still counts each transaction once.
- *Partial-period reference*: embre approved naming the months (1 January 2027). The line now reads "Before the currency check (saved 2027-01-01), November 2026 to December 2026: …" (one month: just that month). Saved figures still exist only for whole months, so a period shorter than a month still shows no reference; that is unchanged and stated here so it isn't mistaken for a gap.

**What changed for the person using Foxrain.** "Currency not checked" no longer shows a dollar amount for rows whose currency isn't known; it shows how many there are. A confirmed transfer whose amounts no longer match can't be confirmed again until they do (Not a transfer still works). No data migration; ledger version is unchanged.

**Not verified here.** Installed Windows app, iPhone, a live bank, and a real ledger copy. The Windows screens were walked in a browser build over the real ledger code (Review, Transfers, Refunds, Confirm currency, Reports, Banks, past review and Undo) with no page errors.

## Decisions and why

These are the choices made while fixing, so they can be audited on their own.

1. **A1: snapshot, not a lock.** A download that started before a newer sync could be held off with a lock, but the bank call can take many seconds and would block normal use. Instead each history download records every row's amount, date, pending state, currency fields and bank category when it starts, and skips any row that differs when it finishes. Rows that appeared since are untouched, because they weren't in the snapshot. The sync position is never moved by this path, as before.
2. **A1: currency only where still unverified.** The download writes a currency only when the row's currency is `backfill_pending`, `backfill_failed` or `unknown` and wasn't set by you. A checked currency is never overwritten by an older page.
3. **A2/A3: recheck at confirm time, refuse rather than repair.** Suggestions can go stale between showing and clicking. Confirming now repeats every matching condition in the same transaction and, if one fails, refuses with the reason and leaves the item in Review. It never silently edits the pair to make it fit. **Not a transfer** and **Not a refund** are always allowed, because rejecting is safe.
4. **A2: recategorizing one side reopens the pair.** The plan says a changed side sends a confirmed pair back to Review. Your own category edit is a change too, so it is treated the same way: the pair goes to needs review, the other side's earlier category is restored, and the period is Provisional. Other open suggestions for the edited row are dropped so it isn't asked twice.
5. **A2/A3: transfer and refund are exclusive.** Confirming either removes open questions of the other kind for the same credit, and candidates for one exclude rows already confirmed as the other. One dollar can't be removed from income twice.
6. **A4: never add across currencies.** Matching (duplicates, transfers, refunds) needs both rows in the same checked currency. Open amounts add only US-dollar rows; others are counted and shown as "N in another or unchecked currency, not added". Showing a count without a dollar figure was chosen over converting, because no exchange rates exist in the plan.
7. **A5: a token instead of a second preview.** Applying a past-transaction review or a currency confirmation needs a token computed from exactly the rows previewed and their values. If anything differs, nothing changes and the app previews again. This keeps "nothing changes until you confirm what you saw" literal. Both apps also ignore a preview that arrives after the choices changed. The currency preview's counts and its token come from one read of the rows, so a sync landing mid-preview makes Confirm refuse instead of changing rows you didn't see (found by the Codex review on PR 24, test `Codex #24`).
8. **A6: follow the posted row.** When a pending row posts under a new id, its review-history rows and a currency you set move with it, so Undo works once and your decision isn't lost. If the bank sends a different currency for the posted row, it goes back to unknown and asks, instead of keeping a decision that may no longer apply.
9. **Scope.** The two extra suggestions were left out until embre approved them, in line with embre's rule that changes to the plan need their OK. Nothing else beyond the findings was added.

## Code changes by file

| File | Change |
| --- | --- |
| `shared/ledger.ts` | A1 `historySnapshot`/`applyHistory` and rematch after download; A2 `decideTransfer` recheck, reopen on recategorize; A3 `findRefunds` cleanup and `decideRefund` recheck; A4 `SAME_CURRENCY` in duplicates, transfers, refunds; USD-only open amounts with `not_usd`; A5 `useToken`, `currencyToken`, `PREVIEW_CHANGED`; A6 `carryOver` moves review rows and your currency; period argument on `transferLinks`/`refundLinks`; `reviewCounts` counts pairs |
| `shared/format.ts` | open lines show other-currency counts; `referenceLine` names months |
| `desktop/src/main/index.ts`, `desktop/src/preload/index.ts`, `app/src/bank.ts` | token and period arguments |
| `desktop/src/renderer/src/App.tsx`, `app/src/screens.tsx` | pass tokens, drop late previews, preview again after a refusal, lists follow the period |
| `desktop/test/foxrain-1b-audit.test.ts` | the auditor's tests (token passed in A5/A6, two controls added) |
| `desktop/test/audit-1b-fixes.test.ts` | our tests: other orders, probes, partial refunds, posting, period, counts, reference months |
| `desktop/test/phase-1b.test.ts` | tokens, `not_usd`, CSV lines, pair counts |
| `docs/FOXRAIN.md` | the behavior above |
