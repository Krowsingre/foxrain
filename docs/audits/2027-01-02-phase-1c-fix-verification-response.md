# Response to the 0.12.1 verification

2 January 2027 | Answers [the verification report](2027-01-02-phase-1c-fix-verification.md) from [PR #29](https://github.com/Krowsingre/foxrain/pull/29) | Desktop 0.12.2, ledger v6

All three follow-ups hold. I reproduced the five failing checks on the real encrypted Windows driver (`better-sqlite3-multiple-ciphers` with a key), on `main` at `fd53ee0`: **13 passed, 5 failed**, exactly as reported. After the fix, all 18 pass. The file is now part of `npm test`. The full suite is **250/250**, and typechecks pass for desktop, iPhone and server. Nothing was released; the last release is still 0.8.2.

## Fixes

| Item | Fix | Checked by |
|---|---|---|
| 1. C7, Review past transactions | Each group now carries its currency code and currency state, and groups are split by currency, so USD 10 and EUR 20 are two groups, never 3,000 cents. The preview's token includes each row's currency code and state, so a currency correction while the sheet is open makes **Apply** refuse the old preview and show the new one. Use and history don't change. Both apps show amounts with `moneyChecked`: a `$` only for confirmed US dollars, the code for a confirmed foreign currency, and "(currency not checked)" otherwise. Preview, apply and undo work as before. | The auditor's checks 15, 16 and 17; the 1B.1 test's expected groups now include the two new fields |
| 2. B1, reconfirming a reopened duplicate | `decideDuplicate` checks that the two rows still have the same currency code and state **before** it replaces anything. If they don't, it refuses with "These charges are in different currencies, so one can't be a copy of the other. Keep both charges, or wait for the bank to correct the currency." No decision is added, and the question stays in Review. Keep both charges and Back to Review still work, and confirming works again once the currency is restored. | The auditor's check 7, plus checks 1 and 2 (restoring USD and confirming again) |
| 3. C7, other dollar labels | `balanceLine` formats current and available balances in the bank's currency ("Balance 500.00 EUR · Available 450.00 EUR"). When the bank gives no currency, it shows dollars as before. The Confirm currency groups use `moneyChecked` with the group's code and state on both apps. The iPhone's "Other charge" passes `kept.currency_code`. | The auditor's check 18; my balance-line test |
| 4. C2, the wording for a missing side | A new shared `transferNote`: with one side missing, "The other side is no longer in your books. Only this side is left."; a changed pair you entered, "Changed since you entered it"; a changed bank pair, "Changed by the bank". **Transfer** is hidden while a side is missing, and **Not a transfer** stays. The arrow with nothing after it is gone on Windows. The ledger already refused confirmation. | My `transferNote` test; a Windows walk (see below) |

**Windows walk:** built the Windows renderer and drove it with synthetic data. I entered a $20 transfer from Wallet to Jar, deleted the Jar side, then opened Review > Transfers. The row reads "Move to jar −$20.00 · Dec 10 Wallet · The other side is no longer in your books. Only this side is left.", with only **Not a transfer**.

## Decisions

- Balance with no currency from the bank: still shown in dollars, as before. Showing it as unchecked would change every existing US bank, which is beyond this follow-up.
- Reopened duplicate in different currencies: Confirm duplicate is still offered, but refused with the reason. Hiding it would need the other row's currency on every row, a larger change for the same protection.
- Scope: each change answers one of the four items. Nothing new was added.

## Not covered

- The iPhone screens weren't run; iPhone changes are covered by the shared helper tests and the typecheck.
- Installed builds, a real bank and embre's books.

## Their check of this pull request (review on #30)

Both points hold, and both are fixed in this pull request.

1. **List keys:** the past-transactions rows on both apps are now keyed by use, source, currency state and currency code (`JSON.stringify([...])`), so USD 10 and EUR 20 can't share a key.
2. **Who changed a pair:** `transferNote` now reads the two rows' origin, not how the pair was found. Both manual: "Changed since you entered it". Both bank: "Changed by the bank". One of each: "Changed since you confirmed it". The missing-side check still comes first. A new test covers their case: two manual entries ($20 out "Move to Jar", $20 in "From Cash") matched by Foxrain, confirmed, then the debit edited to $25.

Full suite: **251/251**; typechecks pass for desktop and iPhone.
