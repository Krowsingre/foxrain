# Phase 1B audit · Classification you can trust

**Date:** 1 January 2027 · **Build:** desktop 0.10.0, branch `claude/phase-1b`, ledger version 4 · **Spec:** [next-phase plan](../plans/2026-12-25-next-phase-plan.md), Phase 1B, the Payday amendments, and embre's choice of 1 January 2027 to show the currency summary right after the upgrade.

Each finding is labelled **Reproduced** (run and seen), **Measured** (timed or counted) or **Inferred** (from reading code or docs only).

## 1. Workflows checked

Walked in the built Windows renderer, driven by Playwright against the real `shared/ledger.ts` on a seeded test database. The seed is the plan's done-when month: a client payment, a shop purchase and its later refund, a card autopay and the card's payment credit, a $500 contractor payment and a $500 client deposit on another account, a EUR hotel, a row with no currency, and a grocery run on a card left on Ask. A two-year currency summary was added as the upgrade would leave it.

| # | Workflow | Result |
| --- | --- | --- |
| W1 | First open: **Currency check** lists 2026 and 2025 for Blue Bank with rows, income, expenses and Linked. **OK** marks it seen and it doesn't come back | Reproduced |
| W2 | Reports before review: Provisional box lists Uncategorized (1) $50 income, Needs a decision (2) $300 income and $80 expenses, Currency not checked (1) $35 expenses, each with income and expenses apart | Reproduced |
| W3 | Review tabs: All 5, Uncategorized 1, Duplicates, Needs a decision 2, Transfers 2, Refunds 1, Currency 1 | Reproduced |
| W4 | Transfers: only autopay → card payment is listed; the $500 contractor and $500 deposit are not. **Transfer** pairs them | Reproduced |
| W5 | Refunds: "Shop +$50.00 · refund of −$200.00 on Dec 3 (Supplies)". **Refund** files it under Supplies | Reproduced |
| W6 | Needs a decision › Grocer: Use offers Business, Personal, Needs a decision; Personal takes it out of Review | Reproduced |
| W7 | Currency › **Confirm currency**: every account listed; for December it shows EUR (left alone), USD 5 (left alone), Unknown 1 (1 will change); confirming counts the $35 | Reproduced |
| W8 | Reports after: income $1,500, expenses $685 (shop 200 − refund 50 + Joe 500 + the $35 row), no open items, not Provisional; the EUR hotel and the personal grocery are listed as left out | Reproduced |
| W9 | Banks: each account has **New transactions** (Business, Personal, Ask) and **Review past transactions for this account** | Reproduced |
| W10 | Past review on the card: preview shows Personal · Set by you (left alone) and Needs a decision · Account default; Business gives "Set 1", ticking "Include ones I set myself" gives "Set 2"; applying adds $80 of expenses; **Undo** puts it back to $685 | Reproduced |
| W11 | Upgrade a 0.9-shaped ledger on the Windows runner and on the iPhone path: same use, currency states, account defaults, reference figures | Reproduced (tests) |
| W12 | First sync after the upgrade: currency read from a full download, sync position not moved, rows not returned become unknown, a failed download gives "check failed" and recovers next sync | Reproduced (tests) |

No page errors. Screens were not run on an iPhone (see gaps). Screenshots were taken of each step for this check and are not part of the repository.

## 2. Findings

### Done-when criteria

| Item | Done when | Result |
| --- | --- | --- |
| 1B.1 | A mixed-use card links without its personal purchases entering the P&L unreviewed; old accounts can be reviewed on request | **Reproduced** (tests and W6, W10): new links default to Ask; Needs a decision is excluded, listed and Provisional; Personal is excluded and not flagged; a default change touches no existing row (legacy, you or account); the preview lists exactly what apply changes; Undo restores and leaves rows you changed since; pending to posted keeps the use. |
| 1B.2 | The first audit's example isn't paired; card payments are | **Reproduced** (tests and W4): A matching B and C is ambiguous and never paired; rejecting A–B lets A–C be confirmed; a row can't be in two confirmed pairs (also refused by the database); rejected pairs aren't suggested again; a bank change sends a pair back to Review and puts the categories back; gross income and gross expenses are checked separately, not only net. |
| 1B.3 | Refunds net correctly | **Reproduced** (tests and W5): $20 and $20 net to $0; two $5 refunds leave $10 and a third can't exceed the purchase; a larger refund goes to Review; a next-month refund reduces that month and says so; a merchant you earn from is flagged, not suggested; a refund in an income category is flagged. |
| 1B.4 | No total without its open items | **Reproduced** (test and W2): each kind once with its own income and expenses; a clean period shows none and isn't Provisional; the CSV header carries the same lines. |
| 1B.5 | No row counts without confirmed USD; every past period shows verified totals or its reference figures | **Reproduced** (tests): the fixture's reference figures equal the earlier report; after the upgrade nothing counts until checked; Plaid's currency sets the state; CAD is excluded and listed; manual confirmation changes exactly the previewed rows, records you and the time, and a later download never overrides it. |
| 1B seeded month | Income $1,500, expenses $650, net $850, rebuilt from the CSV alone | **Reproduced** (test). |

### Other findings

| # | Finding | Label |
| --- | --- | --- |
| F1 | On a card left on Ask, the card side of a confirmed payment stayed "Needs a decision" and was counted in both the open items and "left out: needs a decision" although it can't affect a total. Changed so a row filed as a transfer isn't asked and is counted as a transfer. **This differs from the plan's wording and needs embre's OK.** | Reproduced, fixed |
| F2 | The plan labels reference figures "as reported by Foxrain 0.7.x on <date>". They are computed with the 0.9 (1A) rules, which no released version showed, so that label would be wrong for someone upgrading from 0.8.2. The screens say "Before the currency check (saved <date>)" instead. **Needs embre's OK.** | Inferred from code |
| F3 | Stale banks appear in the Provisional reasons and the CSV ("Open: Banks needing attention") with a count, but not with income and expense amounts: the missing transactions aren't known. This is how 1A already showed them. | Inferred from code |
| F4 | The currency check downloads each bank's full history once, with the same 60 second limit as Auto sort. A bank whose history takes longer will fail every sync and stay "check failed" until you use Confirm currency. Not seen with the sandbox; a real bank with years of history could hit it. | Inferred from code |
| F5 | A Codex review on PR 21 found the duplicate comparison could show a different row than Confirm saves. Fixed there; 1B includes the fix. | Reproduced, fixed |

### Scale

| Check | Result | Label |
| --- | --- | --- |
| 20,000 rows over two years, three accounts, encrypted file: first sync | 1.1 s | Measured |
| Empty sync (runs the transfer and refund finders) | 0.24 s | Measured |
| Transfer finder with 727 planted pairs | 16 ms, all 727 suggested | Measured |
| Refund finder | 0.16 s | Measured |
| Two-year P&L / Review counts / transfer list | 54 ms / 27 ms / 106 ms | Measured |

## 3. Gaps

- **iPhone:** the 1B screens typecheck and share the ledger code, but weren't run on a phone or simulator (no Mac here). The iPhone also runs the 1B upgrade in `prepareLedger` without Phase 0's protection, as before.
- **Installed Windows app:** walked in the built renderer with the real ledger, not in the installed Electron app. The encrypted Windows driver runs the tests in CI (`ledger-tests-windows`).
- **Live banks:** all Plaid data is synthetic. Plaid's `iso_currency_code` and `unofficial_currency_code` handling and the transfer evidence codes are tested against fixtures, not a live or sandbox bank. F4 needs a real bank with long history to check.
- **Your books:** nothing has been run on your 0.8.2 ledger. The first open after updating would show the Currency check window, and totals stay provisional until each bank's first sync.
