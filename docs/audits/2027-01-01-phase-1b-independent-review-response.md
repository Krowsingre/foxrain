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

- *Review period mismatch*: fixed. The Transfers and Refunds lists now follow the chosen period, like their counts. A pair is listed when either side is in the period. The counts still count transactions, not pairs; changing that is a wording and behavior change outside the approved plan, so it is left for embre to decide.
- *Partial-period reference*: not changed. The reference only covers whole months, and the line doesn't name them. Naming the months would change wording embre approved, so it is left for embre to decide.

**What changed for the person using Foxrain.** "Currency not checked" no longer shows a dollar amount for rows whose currency isn't known; it shows how many there are. A confirmed transfer whose amounts no longer match can't be confirmed again until they do (Not a transfer still works). No data migration; ledger version is unchanged.

**Not verified here.** Installed Windows app, iPhone, a live bank, and a real ledger copy. The Windows screens were walked in a browser build over the real ledger code (Review, Transfers, Refunds, Confirm currency, Reports, Banks, past review and Undo) with no page errors.
