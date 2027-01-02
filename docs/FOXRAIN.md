# Foxrain: what it does and what it is meant to do

> **Related proposal for review** · [Foxrain and Payday handoff](plans/2027-01-01-payday/README.md) includes the complete [Payday behavior](plans/2027-01-01-payday/PAYDAY.md), [merger plan](plans/2027-01-01-payday/MERGER.md) and [illustrated iPhone reference](plans/2027-01-01-payday/Payday_iPhone_Development_Plan.pdf). The following inventory describes the earlier baseline. This proposal has no implementation or release approval.

1 January 2027 · Krowsingre Publishing · Written for another LLM picking up this project with no earlier context.

Repository: `Krowsingre/foxrain`. Current release: **Windows desktop 0.8.2**. `main` also holds desktop 0.9.0 (Phase 1A), 0.10.0 (Phase 1B), 0.11.0 (Phase 1C) 0.12.0 (profiles foundations F1 to F4), 0.12.1 and 0.12.2 (fixes from the independent audits of 0.11.0 and 0.12.1), 0.13.0 to 0.13.2 (profiles P1 to P5 and their audit fixes) 0.14.0 (backup and restore on Windows) and 0.15.0 (title case, ledger version 9), none released. iPhone app 0.2.0 exists in the repository but is **not distributed** (TestFlight is not set up).

This document has two parts that must not be confused:

- **Part 1, Works today:** features that exist in the code on `main`. Each one was checked against the source files named.
- **Part 2, Planned, not built:** features that exist only as written plans. None of it is in the code.

Nothing in this document is a feature that is neither in the code nor in a plan. If something isn't listed here, Foxrain doesn't do it and no plan calls for it.

---

## What Foxrain is

A bookkeeping app for one person's business and personal bank accounts. It downloads bank transactions through **Plaid**, keeps them in an **encrypted database on the device**, sorts them into categories, and produces a **business profit and loss report** (Schedule C style) with CSV export.

There is no Foxrain cloud account and no shared database. The only server is the owner's own Cloudflare Worker, which holds the Plaid keys and the bank access tokens.

Three parts:

| Part | Folder | Technology |
| --- | --- | --- |
| Windows app | `desktop/` | Electron 45, React, electron-vite, `better-sqlite3-multiple-ciphers`, electron-updater |
| iPhone app | `app/` | Expo SDK 58, React Native, `expo-sqlite` (SQLCipher), `react-native-plaid-link-sdk` |
| Bank-link server | `server/` | Cloudflare Worker with a D1 database |
| Shared ledger logic | `shared/ledger.ts`, `shared/format.ts` | Used by both apps |

---

# Part 1 · Works today

## 1. Bank-link server (`server/src/index.ts`)

- Routes, all `POST`, each requiring the app token (compared by SHA-256 hash):
  - `/link-token`: makes a Plaid Link token (product `transactions`, country US, `days_requested` 730).
  - `/exchange`: swaps Plaid's public token for an access token and stores it.
  - `/sync`: calls Plaid `/transactions/sync` with the cursor the app sends and returns the pages. The app, not the server, keeps the cursor.
  - `/remove`: calls Plaid `/item/remove` and deletes the stored token.
- `GET /.well-known/apple-app-site-association` is served when `APPLE_APP_ID` is set (for the iPhone's bank OAuth return).
- Access tokens are encrypted with AES-GCM using the `TOKEN_KEY` secret and stored in the D1 `items` table. The Worker creates that table itself.
- Secrets live only in Cloudflare: `PLAID_CLIENT_ID`, `PLAID_SECRET`, `APP_TOKEN`, `TOKEN_KEY`. Defaults to the Plaid **sandbox**.
- `server/dashboard/foxrain-worker.js` is a paste-ready build for setting the Worker up in the Cloudflare dashboard without a command line.

## 2. The ledger (`shared/ledger.ts`)

Same logic on Windows and iPhone. Money is stored in integer cents, with Plaid's sign: positive is money out.

### Syncing
- `syncItem` downloads every page for one bank. In one database transaction it then:
  - upserts accounts (name, type, mask, current balance) and transactions (date, amount, merchant, description, pending, Plaid's category codes);
  - carries your category, business/personal choice, note and duplicate decision from a pending transaction to its posted version;
  - deletes transactions Plaid removed (a duplicate you confirmed against a removed row becomes "orphaned", below);
  - saves the cursor;
  - runs duplicate detection, your rules and Plaid category matching.
- `syncAll` syncs every bank. One bank failing doesn't stop the others, and the error is saved on that bank.
- Each bank records its last attempt and its last successful sync (desktop 0.9.0 and later). The ledger header on both apps says, for example, "2 of 3 banks updated · 1 needs attention", and links to Banks. A bank with no successful sync in 3 days needs attention, and a report whose period includes such a bank is Provisional.
- Syncing only happens when you press **Sync** or **Sync All**, or when you link a bank. There is no background or scheduled sync.

### Categories
- **Title case (desktop 0.15.0, ledger version 9):** labels, short notes, type names and the starter category names are in title case, with short words in lowercase ("Update on Launch", "Car & Truck", "Transfer between Accounts"). Full sentences keep sentence case. The upgrade renames a starter category only if it still has its starter name and no category of the same use already has the new one; a category you renamed keeps your name. Until the upgrade, Foxrain finds the starter categories under either spelling.
- There are 21 starter categories, each with a kind (income, expense or transfer) and a Schedule C line. Examples are Sales / revenue (Line 1), Car & truck (Line 9), Meals (Line 24b), plus Transfer between accounts and Credit card payment.
- You can add categories (name, kind and, for income and expense, Business or Personal).
- **Personal categories (F4, desktop 0.12.0):** 20 personal categories are added alongside the business ones, for example Housing, Groceries, Dining out, Transport, Subscriptions, Taxes and reserves, Irregular and annual expenses, Other personal and Personal income. A name can be used once for Business and once for Personal.
- A business transaction takes business categories and a personal one takes personal categories; transfer categories fit both, and a row that still needs a decision takes any. This holds for your choices, rules, the rule preview, Auto sort (which uses business categories only, as before), manual entries and pending to posted carry-over. Changing a row between Business and Personal never clears its category: if it no longer fits, the row is listed in Review's **Category Use** tab with a suggested category of the other use. A business row with a personal category still counts in profit and loss.
- A category can be renamed and archived. An archived category stays on the rows that have it and is no longer offered or used by rules. A category can be deleted only while no transaction, rule or split uses it.
- Each personal expense category has a flexibility (Fixed, Needed but flexible, Optional or Irregular) and a protected amount per month. They start as Needed but flexible and "Not Reviewed". Nothing uses them yet; the savings goals plan will, and only once you have set them.
- Every transaction has one category, or none. There is no splitting of a transaction in the interface.

### Business or personal (Phase 1B, desktop 0.10.0)
- Every transaction's use is **Business**, **Personal** or **Needs a Decision**. Only Business counts. Needs a decision is left out of totals, listed in Review, and makes the period Provisional. A transaction filed as a transfer isn't asked.
- Each account has a default for new transactions: Business, Personal or Ask. A new link starts on Ask. Changing a default changes only transactions that arrive afterwards. Accounts from before 0.10 start on Business, so old reports don't change.
- Uses from before 0.10 are kept with the source `legacy`. They change only through **Review Past Transactions for This Account** on Banks: pick a date range and Business, Personal or Needs a decision; it shows counts and amounts by current use and source, changes nothing until you confirm, leaves ones you set yourself alone unless you tick "Include Ones I Set Myself", and each review can be undone. Undo leaves rows you changed since.
- A pending transaction that posts keeps its use.

### Transfers (Phase 1B)
- Foxrain suggests pairs between two of your accounts: money out and the same amount in, to the cent, within 5 days, both posted, neither categorized by you. It also needs at least one piece of evidence: Plaid's transfer or credit card payment codes on either row; either row's description naming the other account (its last four digits or its name); or money into a credit card from a non-card account with "payment", "autopay" or "pymt" in a description. Equal amounts alone are never enough. Nothing is paired until you choose **Transfer** or **Not a Transfer** in Review's Transfers tab.
- A row with more than one possible match is marked "More Than One Match" and never treated as a pair. A row can be in one confirmed pair only. A rejected pair isn't suggested again.
- Confirming files both rows under Transfer between accounts (source `transfer`), so neither counts as income or expense. If the bank changes or removes either row, or you recategorize one side, the pair goes back to Review and the earlier categories are put back. Confirming rechecks the pair first (opposite equal amounts, both posted, within 5 days, same checked currency, different accounts); a pair that no longer matches stays in Review. A row can't be both a confirmed transfer and a confirmed refund.

### Refunds (Phase 1B)
- Money in whose description or merchant contains "refund", "reversal", "reversed" or "chargeback", or whose Plaid code says refund, is suggested as a refund of the latest earlier expense from the same merchant that still has room for it. **Refund** gives it the purchase's category (source `refund`), so it reduces that category's expenses; **Not a Refund** is remembered.
- Several refunds can apply to one purchase, but never more than the purchase in total. A refund in a later month reduces that later month, and says so.
- Flagged in Review instead of suggested: a refund larger than what's left of any purchase from that merchant, one from a merchant you also have income from, and one with no purchase that sits in an income category.

### Currency (Phase 1B)
- Each transaction stores Plaid's currency code and a state: confirmed USD, confirmed other currency, unknown, waiting for the check, or check failed. Only confirmed USD counts. Other currencies are left out and listed. Unknown or unchecked ones are left out of the headline and shown as open items, and the period is Provisional. An unknown currency is never assumed to be USD.
- The upgrade to 0.10 marks every existing row as waiting. The first sync of each linked bank downloads its full history once, only to read currencies (it adds no rows, deletes none and doesn't move the sync position). Rows the bank no longer returns become unknown. If that download fails they're marked check failed and it runs again on the next sync.
- **Confirm Currency** (Review › Currency) confirms an account's transactions for a date range as USD or another three-letter code, after showing counts and amounts by current state. Rows already confirmed are left alone. It records that you confirmed it and when. This is how a bank that can't sync any more is resolved.
- The upgrade saves the totals the earlier version reported for each month and year. While a period still has unchecked rows, Reports shows them as "Before the currency check", with the date they were saved and the months they cover.
- On the first open after the upgrade, a **Currency Check** window lists, by year and bank, the transactions waiting for the check with their income and expenses, and whether each bank is still linked.

### Money types, history and balances (F1 to F3, desktop 0.12.0)
- **Type (F1):** each transaction has a money type: earned income, refund, loan or credit received, spending, interest and fees, loan principal, transfer between your accounts, owner draw, or not known. Foxrain works it out from your choice, a confirmed transfer or refund pair, or the category; Plaid's code can only mark it **Type not confirmed**. You can set the type in the transaction dialog. Setting Loan principal, Loan or credit received, or a transfer type takes the row out of profit and loss. Rows from before 0.12 keep their profit and loss figures; where Plaid's code disagrees (for example a loan advance filed as income) or a bank row has no saved code, the row is listed in Review's **Type** tab. A row filed under a transfer category with no confirmed pair has type not known: it's listed in Review and the report is provisional.
- **Cash flow:** earned income, refunds, spending, interest and fees, loan principal, loans and credit received, moved in, moved out and cash change, for the current profile. Shown on the Cash flow report (see Profiles).
- **History (F2):** each sync records its cursors and Plaid's history download status. From these Foxrain keeps, per account, which dates its history is complete for, and why not where it isn't: before the first transaction received, the bank's history download not finished, a sync missed, or entered by hand. Review's **History** tab lists those intervals (it isn't counted in Review's total). **Check against My Statement** takes the statement's dates, opening and closing balances, total money in and total money out (and optionally the count); it confirms the interval only when all of them match Foxrain to the cent, and a later change to those rows undoes the confirmation. The report names any month whose history isn't complete. Needs the updated server (the Worker must be redeployed to pass Plaid's history status on).
- **Balances (F3):** each sync keeps each account's balance, available balance, currency and the bank's own "as of" time, and never turns a missing figure into $0. Banks shows them per account.

### Rules
- A rule is match text plus a category. A transaction whose merchant or description contains the text (ignoring case) gets the category, if it has none yet. The highest priority rule wins, then the newest.
- Before you add a rule, it shows how many uncategorized transactions it would fill, and how many more it matches that another rule fills instead. The preview and the real apply use the same function (`planRules`), so they always agree.
- Saving applies exactly the rows the preview showed (desktop 0.13.1 and later). If the profile's accounts, the matching rows or their categories changed since the preview, nothing is saved, the new count is shown, and the dialog says "The matches changed. Check the new count and save again." Save waits while a preview is being worked out. The same holds for **Always put … in …** in a transaction's detail, which also shows how many other uncategorized entries it fills.
- Rules are deleted from the Rules page.

### Auto sort
- The **Auto Sort** button runs your rules first, then matches Plaid's category codes to starter categories using `PLAID_CATEGORY_MAP`.
  - The map is a list of regular expressions, for example `^TRAVEL` becomes Travel and `CREDIT_CARD_PAYMENT` becomes Credit card payment. Groceries, wages, medical and similar codes are deliberately left unsorted.
  - An income category is never given to money going out.
- It never replaces a category that is already set.
- Your rules and the code matching run and are saved first, so their results show straight away.
- Then a bank synced before Foxrain stored Plaid's codes is downloaded again, only to read its codes. That download writes codes onto rows already in the books and nothing else: it adds no rows, deletes none, and doesn't move the bank's sync position, so the next normal sync still applies every change since the last one, removals included. It needs the server, gives up after 60 seconds, and can fail (no server, offline); the message says separately whether it worked, for example "2 transactions sorted. Bank categories need a server."
- The count is the rows this run filled.
- Each category records where it came from: `you`, `rule` or `plaid`.
- Choosing Uncategorized yourself is a decision (`category_id` empty, source `you`). Rules and auto sort skip it, it isn't counted as waiting in Review, and it survives a pending transaction posting. **Let Rules and Auto Sort Choose** in the transaction's detail hands it back.

### Accounts
- Each Plaid account points at a permanent ledger account. Two accounts with the same `persistent_account_id` from Plaid are the same account automatically.
- Two accounts on different links with the same bank, name and last four digits are only a suggestion. Banks shows "Card · 0916 May Be Linked Twice" with both links side by side (bank, date range, transaction count) and how many rows match. You choose **Same Account** or **Different Accounts**, and your answer is remembered. Nothing is removed or merged without it. The match count pairs rows one to one. Once you say two accounts are different, no later answer or Plaid id joins them, even through a third link.

### Manual accounts (Phase 1C, desktop 0.11.0)
- A manual account exists on its own, with no bank link: a name, a type (Cash, Bank or Card), a three-letter currency (USD by default), an optional opening balance with its date, and a default for new transactions (Business, Personal or Ask). They're kept under one local entry that is never a bank.
- An opening balance sets the starting position only. It is never a transaction and never counts as income. The balance shown is the opening balance minus the entries dated on or after it; with no opening balance, no balance is shown.
- **Add Entry** (Ledger) records money out or money in on a manual account: date, amount, description, category, Use and note. Use starts from the account's default, and Ask puts the entry in Review. An entry is never pending and its currency is the account's, confirmed.
- **Transfer to / Transfer from** another manual account makes the two rows at once, filed as a confirmed transfer, so it's neither income nor spending.
- Entries appear exactly once everywhere bank rows do: the list and its count, detail, filters (manual accounts have their own group; a bank filter leaves them out), Review, profit and loss, the daily chart and both CSVs.
- Only entries you added can be edited (date, amount, description) or deleted. Editing or deleting one side of a transfer sends the pair back to Review; deleting both sides removes the pair. A transfer is saved with both sides and its confirmation together, or not at all. A manual account can be removed only while it has no entries, and it can't be joined to a bank account. Amounts must be written like 1,234.56; anything else, such as 5,00, is refused. An amount in a currency other than US dollars is shown with its code (for example 500.00 EUR), never with a dollar sign.
- Manual accounts are never synced, never offered in Remove bank, never suggested as the same account as a bank one, and never matched as duplicates; saving the same entry twice adds it once. A bank sync never changes a manual account or its entries.
- Linking a manual account to a bank later isn't built (it is planned in the Payday plan).

### Duplicates
- Foxrain flags a possible duplicate when two transactions on the same ledger account have the same date, amount, merchant, description and pending state. Accounts at different banks are never compared, even with the same name and last four digits.
- Your decisions are stored in their own table (`duplicate_decisions`) with the pair, both rows' date, amount, merchant, description and pending state when you decided, and where the decision came from (`you` or `legacy`).
- Possible duplicate charges are hidden from the ledger; possible duplicate deposits stay visible. Both wait in **Review**. The buttons are the same on Windows and iPhone:
  - Possible duplicate: **Keep Both Charges** (it counts and is never flagged again) or **Confirm duplicate** (it stays out of reports).
  - Confirmed duplicate: **Back to Review** (your decision is deleted and it is a possible duplicate again) or **Keep Both Charges**. Confirmed duplicates are also listed in Preferences; selecting one opens it.
  - If the bank changes either row after you decided (date, amount, merchant, description or pending state), your decision stands but the copy's amount is shown as at risk, the period is Provisional, and Review asks "This changed since you decided. Check again?" Confirming again keeps the row you decided against; it never switches to a new match.
  - If the bank removes the row you kept, the confirmed copy stays out of the headline but its amount is shown as at risk, the report is Provisional, and Review asks "The transaction you kept was removed by the bank. Count this one instead?" with **Count This One** and **Keep excluded**.
- Decisions made before 0.9.0 are migrated as `legacy` decisions. A "Keep both" from then never recorded its pair, so none is invented. Review's Duplicates tab lists them under "Decisions from before 0.9" with **Confirm**, which shows the current matching rows to pair it with, or **Confirm without a Pair**. Not confirming changes nothing.

### Profit and loss
- The report counts transactions that are all of these: Business, posted (not pending), counted as real (no duplicate question, or you kept it), confirmed USD, and in an income or expense category. Transfers are left out. One set of rules (`INCLUDED` in `shared/ledger.ts`) is used by the report, daily totals, the ledger's "in profit and loss" filter, category drill-downs and the report CSV.
- For a date range it shows:
  - income and expense lines by category, with counts;
  - headline totals and net profit, with possible duplicates left out (approved option A);
  - while anything could make the headline wrong, a **Provisional** box: possible and orphaned duplicate income and expenses, each with the total including them; in a profile with an account whose filter you haven't chosen since a merge, a separate "Waiting for an account choice" line; each open item (uncategorized, needs a decision, possible transfers, possible duplicates, currency not checked) with its income and expenses apart; the figures from before the currency check when there are any; and the reasons, including banks that need attention and transfers or refunds the bank changed;
  - the uncategorized business money in and out, which is not in the totals;
  - how many transactions were left out and why: personal, pending, uncategorized, transfers, duplicates, needs a decision and other currencies.
- Daily income and expense totals feed the summary chart.
- Clicking a category line opens the ledger filtered to exactly those transactions.

### CSV export
- **Report CSV:** a header block (period, headline income, expenses and net, possible duplicate income and expenses, income and expenses waiting for an account choice, totals including all at-risk amounts, Provisional yes/no), then every transaction in the period. Its columns include `report_included`, `exclusion_reason`, `income_contribution`, `expense_contribution`, `at_risk_income`, `at_risk_expense`, `classification_source`, `duplicate_status` and `review_required`, so every total can be rebuilt from the file alone. The header also lists each open item's income and expenses and, while there are any, the figures from before the currency check. Rows carry `Use`, `currency_code` and `currency_state`, and `classification_source` reads `category=…;use=…`.
- **Filtered list CSV:** the rows in the current ledger filter (Windows only).
- Every field is quoted, and text starting with `=`, `+`, `-` or `@` is neutralised against spreadsheet formulas.

### Removing a bank
- From desktop 0.13.0, **Remove** is refused in the ledger itself (not only hidden): the dialog says "Remove bank isn’t available yet. It will come back as Disconnect, which keeps your history." It stays refused until Phase 2A's Disconnect. Released 0.8.2 still deletes the bank's accounts and transactions after a confirmation.

### Profiles (P1 to P5, desktop 0.13.0)
- **One ledger, seen through profiles.** A profile is a name and a list of accounts; it never copies or moves transactions. The built-in **Master** has every account, can't be renamed, archived or deleted, and is what you start with.
- **Add Profile** (Profiles page) takes a name and an optional template, Business or Personal. The template only fills in the name and the headline report; you pick the accounts.
- **Accounts in a profile:** a checkbox per account, and for each one a filter: All transactions, Business only, or Personal only. An account can be in any number of profiles ("Also in" names the others). Adding or removing an account, or changing its filter, changes nothing in the ledger.
- **Shared cards:** when an account is Business only in one active profile and Personal only in another, and its New transactions setting isn't Ask, the Profiles page offers **Set to Ask** or **Keep**. Foxrain never changes the setting itself. Rows with no use decided are shown in every profile that has the account, counted as at risk, and listed in Review.
- **Switching:** a profile menu at the top of the left menu (the profile's initial in its colour when the menu is folded). Every list, count, report, Review tab, rule preview, Auto sort and CSV export uses the profile chosen when the request started; an answer that arrives after a switch is dropped. The last profile is remembered on that device.
- **Per-profile preferences:** headline report (Cash flow, or Business P&L), default period, which summary tiles show, and a colour. They're stored in the ledger, per profile.
- **Reports:** two tabs, **Business P&L** and **Cash Flow**. Cash flow has Operating surplus (earned income, refunds, spending, interest and fees, loan principal) and Other money movements (loans and credit received, moved in, moved out, cash change, balance), plus income and spending at risk. A profile with a Business only, Personal only or provisional account shows no cash change ("Includes a Shared Account"), as with its balance. The "Before the currency check" reference totals show only in Master. Money moved between two accounts in the same profile isn't counted; money crossing the profile's edge is Moved in or Moved out, never income or spending.
- **Balance:** only checking and savings (depository) accounts with a balance in dollars are added. A profile holding a Business only or Personal only account shows "Includes a shared account. No combined balance." rather than an invented figure. Any other profile shows a figure only when every account in it can be added; otherwise "No Balance from the Bank". Master adds the accounts it can and leaves out the others.
- **Rules apply in every profile.** The rule preview says how many of the rows it would fill are outside the current profile.
- **Linking:** after a link, if custom profiles exist, a dialog offers to add the new accounts to them.
- **Same account found twice:** merging two account records keeps both profile memberships. If their filters differ the membership is marked provisional and the Profiles page asks you to choose. **Different Accounts** (undoing a merge) shows a preview of what goes back where first.
- **Archive** hides a profile from the menu and keeps it. **Delete** removes the profile, its account list and its preferences; transactions and accounts stay in Master.
- **CSV exports** start with the profile's name, id, account list and membership version.
- Both apps. The iPhone has the same through a profile button in its header; not run on a phone.

### Backup and restore (2B.0 and 2B.1, desktop 0.14.0, ledger version 8)
Code: `shared/backup.ts` (the file format, both apps), `desktop/src/main/backup-restore.ts` (Windows), the continuity section at the end of `shared/ledger.ts`.

- **The file** (`.foxrain-backup`) is a logical export, not a copy of the database: a header, then each table's rows as JSON lines, compressed and encrypted with AES-256-GCM under a key made from the backup password with scrypt. It doesn't depend on the device key, so the password alone opens it.
- **What's in it** is a versioned list in code: every table and column is either included or left out with a reason, and a test fails if a new table or column has no entry. Left out: the live sync cursor of each bank. Plaid tokens, the app token and the device key aren't in the ledger at all.
- **Back Up Books** (Preferences): backup password twice, then **Choose Where to Save**. The file is written under a temporary name, opened again in memory and compared with its header (every table's row count and hash), and only then takes its name. The dialog says there's no way to recover a lost backup password.
- **Restore from Backup** (Preferences): **Choose Backup File**, the password, **Open Backup**, then a table comparing the backup with These Books (Made, Dates, Banks, Accounts, Transactions, Rules, Last Change) and **Restore**. Foxrain then:
  1. refuses if an upgrade of the books is unfinished;
  2. makes a safety copy of the current books (Phase 0's way) and checks it;
  3. builds the restored books next to them with Foxrain's own schema for the backup's ledger version (never a schema from the file), inserts the rows, upgrades them if the backup is older, and checks every table against the header;
  4. writes a marker, then swaps the files by rename. If Foxrain stops partway, the next launch finishes the swap or leaves the current books as they were.
- **After a restore** every bank starts with no cursor, so its next sync is a full download. History coverage from the backup is marked restored: it still counts for months already complete, and nothing becomes newly complete except through a sync made after the restore.
- **The first download after a restore (2A.1 matching):** rows with ids already in the books update them. Other rows dated up to 10 days after an account's last row are held, not counted. Once the bank says its history download is complete (so a row already in the books can't still be on its way under its own id), they're matched to rows already in the books on the same account: **exact** (same date, amount and description) or **likely** (same amount, dates within 5 days, and the same merchant or descriptions at least 0.6 alike). Matching is one to one; a group of identical amounts matches only when both sides have the same count and their order by date agrees. A matched row keeps its id, category, use, note and decisions; the bank's new id is recorded so later changes and removals reach it. Rows after the window import as usual.
- **Review › After Restoring** (shown only while there's something in it) lists held rows with "New after reconnecting. Is this already in your books?" (the plan's wording), a **Yes** button for each of up to 3 nearest rows already in the books, and **No, It’s New**. While any are held the report is provisional and their amounts are at risk, and the Report CSV lists them. Once a bank's history download is complete, rows it didn't send again are listed under "Not Sent Again by the Bank" (they stay counted), with **Hide This List**.
- Windows only. The iPhone gets backup and restore with its own safe upgrades (embre's decision, 2 January 2027). It already runs ledger version 8, so the matching above works there too.

### Tables that exist but have no interface
- `transaction_splits` and `receipts` exist in the schema, and sync maintains them. No screen creates or shows splits or receipts.

## 3. Windows app (`desktop/`)

### First run
- The books open straight away, with no server set (desktop 0.8.2 and later).
- The **Connect to Your Server** dialog (Worker address and app token) appears only when a bank action needs it: Link bank, Sync, Retry, or **Set Up Server** in Preferences. After Save, the action continues. Closing the dialog cancels the action.
- An install that already has a server keeps it.
- The token and the database key are encrypted with Windows DPAPI (Electron `safeStorage`).

### Where data lives
- Everything is in `%APPDATA%\Foxrain`:
  - `foxrain.db` is the encrypted ledger;
  - `db.key` and `app-token` are DPAPI-encrypted;
  - `settings.json` and `prefs.json`;
  - the `snapshots` folder holds upgrade copies.

### Screens
The left menu starts with the profile menu and a Profiles link, then holds Ledger, Review (with a count), Reports, Rules, Banks and Preferences. Clicking the logo or pressing Ctrl+\ folds the menu, and the app remembers that choice. The footer reads "Krowsingre Publishing".

- **Ledger:**
  - Tabs: All, Business, Personal. Search box.
  - **Find Transactions** filters: category (including Uncategorized), one account or all of a bank's accounts, and sort order. Clicking a report line opens the ledger limited to the rows in profit and loss.
  - Columns you can sort by: Date, Description, Category, Account, Amount.
  - Period picker (months or a custom range), Sync all, Export CSV.
- **Add Entry** opens the manual entry form (or offers **Add Manual Account** when there is none).
- **Transaction dialog:** category, Use (Business, Personal or Needs a decision), Type (with where it came from, and a Confirm link when it isn't confirmed), note, the currency when it isn't confirmed USD, and the duplicate actions. Then **Save Changes**.
- **Review:** tabs for All, Uncategorized, Duplicates, Needs a decision, Transfers, Refunds, Currency, Type, Category use and History (and After Restoring, after a restore), with search and Auto sort. Transfers and Refunds list the suggested pairs for the chosen period with their two buttons, and their tab counts count pairs. Currency has **Confirm Currency**.
- **Reports:** tabs Business P&L and Cash flow (see Profiles). Business P&L has the summary and lines, the Provisional box with open items, the Type not confirmed and History incomplete lines, Export CSV, and a link to unresolved Review items.
- **Rules:** your rules, and categories grouped as Business income, Business expenses, Personal income, Personal expenses and Not income or expense. Clicking a category opens Rename, Archive (or Restore), Delete when unused, and for personal expenses Flexibility and Protected each month. **New Rule** (with its preview count) and **New Category** (with Business or Personal).
- **Banks:**
  - **Link Bank** opens Plaid's web Link; bank logins open in a pop-up.
  - For each bank: its accounts, number of transactions, when it last synced or its last error, Sync or Retry, and Remove.
  - For each account: its last balance line, **New Transactions** (Business, Personal or Ask) and **Review Past Transactions for This Account**.
  - **Manual accounts:** each with its type, transaction count, balance and opening balance, **Edit**, **View Ledger**, and **Remove** while it has no entries. **Add Manual Account**.
- **Preferences:**
  - Updates: **Update on Launch** and **Check for Updates**, showing "Current version".
  - Server: the saved address with **Change Server**, or **Set Up Server** when none is set. Setup refuses a blank address or token.
  - Confirmed duplicates, each with a Restore button (keeps both charges).
  - Backup: **Back Up Books** and **Restore from Backup** (see Backup and restore).
  - About.

### Updates
- The app checks GitHub Releases through electron-updater.
- With Update on launch on (the default), an update found within 4 seconds of opening is downloaded and installed silently. The app then reopens and says "Updated to x".
- An update found later shows **Update to x** in the menu.
- If a check made at launch fails, for example with no internet, nothing is shown.

### Safe upgrades (Phase 0, released in 0.8.0 and 0.8.1)
Code: `desktop/src/main/safe-upgrade.ts`, `migrations.ts`, `ledger-startup.ts`.

- **Before any change to the database layout:**
  - Foxrain makes an encrypted snapshot with `VACUUM INTO` and flushes it to disk.
  - It records every table's row count and SHA-256 hash.
  - It writes a progress marker, `foxrain-upgrade.json`, safely to disk.
- **The upgrade itself:**
  - It runs in one exclusive transaction.
  - It is checked, then checked again through a fresh read-only connection.
- **If anything fails, or the app is killed partway:**
  - The next launch reads the marker first.
  - It restores from a staged copy of the snapshot. Restoring can be repeated safely after a crash at any step.
- **While upgrading:**
  - A write gate blocks all of Foxrain's own writes.
  - Only one copy of Foxrain can run.
- Versions are numbered:
  - Version 1 is the 0.7.2 layout, frozen as a literal copy.
  - Version 2 adds the starter categories to an empty table.
  - Version 3 (0.9.0, not released) adds account identity, kept duplicate decisions and per-bank freshness. It leaves a note for the first writable open, which rebuilds the duplicate suggestions once before the first report. Your decisions aren't changed.
  - Books saved by a newer Foxrain aren't opened. The notice says to update Foxrain.
  - **Profiles upgrade check (version 7, desktop 0.13.1 and later):** books older than version 7 are upgraded in protected steps: first to 6, then to 7, then to the latest. The figures compared are the business P&L and cash flow of each month and of all months together. After the step to 7, Master must give the same figures to the cent as the whole ledger in the safety copy that step made. `master-check.json` holds no figures: only that copy's file name and digest, recorded when the step was verified. If Master differs, that exact copy is put back and the books open read-only. If the copy is missing or has changed, nothing is replaced: the books stay read-only and the check stays pending. The copy isn't pruned while the check is pending, and a crash in between runs the check on the next open (desktop 0.13.2; Windows only; see iPhone).
- **If the books can't be opened safely,** a notice says so. It says nothing was deleted and where the books and copies are. The app stays read-only rather than failing.
- The newest 3 snapshots are kept.
- Tested by 62 tests on the real encrypted driver, on Linux and Windows CI. They include killing a real process at 12 upgrade points and 11 restore points.

## 4. iPhone app (`app/`)

- **Not distributed.** Builds need Apple credentials, and TestFlight isn't set up.
- **Face ID or passcode unlock** (`expo-local-authentication`) on opening. It locks again whenever the app goes to the background.
- The ledger is encrypted with SQLCipher. Its random key is stored in the iOS Keychain, readable only while the device is unlocked, on this device only.
- The same five destinations as Windows: Ledger, Review, Reports, Rules and Banks, plus Preferences.
  - They cover the same ledger features: filters, transaction sheet, Auto sort, rules and categories, and link, sync and remove a bank.
  - Bank login uses Plaid's native Link SDK.
- The Report CSV is shared through the iOS share sheet. There is no filtered-list CSV.
- Preferences has the app token, Confirmed duplicates with Restore (back to Review, unlike Windows), and About. There is no in-app updater.
- Phase 1C's manual accounts and entries are on the iPhone too (Banks and Ledger), sharing the same ledger code; not run on a phone.
- F1 to F4 are on the iPhone too: the Type choice, Review's Type, Category use and History tabs with the statement check, balance lines on Banks, and category management on Rules. Same ledger code as Windows; not run on a phone.
- Phase 1B's screens are on the iPhone too: the Use choice, Review's seven tabs with Transfers, Refunds and Confirm currency, the open items on Reports, account defaults and past review on Banks, and the Currency check sheet on first open. They share the ledger code with Windows but haven't been run on a phone.
- **Not protected by Phase 0.** The iPhone still applies the schema and `prepareLedger` directly on every open (which is also where it runs the 1B and 1C upgrades). It stays that way until its encrypted driver passes the same checks.
- `app/src/config.ts` holds a placeholder server address that must be set before building.

## 5. What Foxrain does not do today

These aren't in the code. Some of them are planned (Part 2).

- There's no sync between devices. Each device keeps its own books, and both apps say so.
- There's no backup on the iPhone. On Windows the only backup is the `.foxrain-backup` file you save; nothing goes to iCloud or OneDrive.
- There's no CSV or OFX import.
- There's no bank reconciliation against statements.
- There's no transaction splitting and no receipts in the interface.
- There are no savings goals or budgets.
- There's no currency conversion. Other currencies are left out of totals, not converted.
- There are no Plaid webhooks, so nothing updates in the background.
- Nothing can be disconnected or archived. Removing a bank is refused from 0.13.0 until Disconnect exists.

---

# Part 2 · Planned, not built

These plans are written and audited by a separate reviewer LLM. The owner, embre, approves each stage. **Nothing in this part may be built until embre says so in their own words.** On 1 January 2027 embre approved building every step of the plan in order, with an audit after each step and no release until embre asks.

| Plan | File | Status |
| --- | --- | --- |
| Next-phase plan, revision 5 | [`docs/plans/2026-12-25-next-phase-plan.md`](plans/2026-12-25-next-phase-plan.md) on `main` | Merged. Phase 0, R1, 1A, 1B, 1C, and 2B.0/2B.1 with 2A.1 matching (Windows) built. The rest isn't built. |
| Profiles plan | [`docs/plans/2026-12-29-profiles-plan.md`](plans/2026-12-29-profiles-plan.md) on `main` | Merged. F1 to F4 and P1 to P5 built. |
| Savings goals plan | [`docs/plans/2026-12-28-savings-goals-plan.md`](plans/2026-12-28-savings-goals-plan.md) on `main` | Merged. Not built. |

The plans are the authority. What follows is a summary. Where it differs from a plan, the plan wins.

## Build order

1. Phase 0, safe upgrades. **Done.**
2. Phase 1A, fix wrong totals. **Built in desktop 0.9.0.**
3. Phase 1B, classification you can trust. **Built in desktop 0.10.0** (described in Part 1).
3a. Phase 1C, manual accounts and entries. **Built in desktop 0.11.0** (described in Part 1).
4. Profiles foundations F1 to F4. **Built in desktop 0.12.0** (described in Part 1). Profiles P1 to P5. **Built in desktop 0.13.0** (described in Part 1).
5. Savings goals G2 to G4.
6. Alongside or after those: Phase 2B backup (**built for Windows in desktop 0.14.0**, with 2A.1 matching; iPhone later), then 2A disconnect, then the Phase 3 bookkeeping releases. 2C cross-device sync is research only.

## Phase 1A · Fix wrong totals
- **Permanent account identity.** Accounts are matched by Plaid account ID, then by persistent ID. Name and last four digits are only a suggestion you confirm.
- **Duplicate reporting, approved as option A:** the headline totals leave out possible duplicates. Income and expenses each also show the duplicate amount and the total including it. The report is marked **Provisional** until they are reviewed.
- New report CSV columns: included, reason for exclusion, income and expense contribution, currency, classification source, duplicate status, and review needed. A test rebuilds every total from the CSV alone.
- Duplicate decisions are kept even when the bank changes a transaction. Older decisions with no recorded pair keep a legacy state. An "orphaned duplicate" state covers the kept copy being removed by the bank.
- A category you cleared stays cleared through pending-to-posted and automatic sorting.
- Rule preview and applying a rule use the same code.
- Each bank shows how fresh its data is.

## Phase 1B · Classification you can trust
- Each transaction's use is Business, Personal or **Needs a Decision**. Accounts get a default. Historical choices are kept as legacy and never silently rewritten.
- Transfers between your own accounts are **suggested** for pairing and confirmed by you. Rejections are remembered, and only confirmed pairs are exclusive.
- Refunds are suggested, with their own source. Partial and multiple refunds and refunds in a later period are covered.
- Warnings when a report is incomplete.
- Currency is stored per transaction, with states for confirmed USD, confirmed foreign, unknown and waiting for backfill. Existing history comes with a preview and manual confirmation, and last reports are kept for reference.

## Phase 2B · Encrypted backup and verified restore
- A portable backup that opens with its password alone, on another Windows profile or on iPhone. This must be proven before any interface is built.
- Backup and restore use an explicit list of tables. Secrets and live sync cursors are left out, but coverage evidence is kept.
- You see a preview before a restore, and the restore goes into a fresh schema.

## Phase 2A · Disconnect, archive, reconnect
- Disconnecting a bank keeps its history, and archived accounts stay in reports.
- Reconnecting matches the account's permanent identity and handles overlapping history, changed descriptions and dates, and identical real purchases, without inflating totals or losing your decisions.

## Phase 2C · Cross-device sync
- Research only. It needs its own specification and randomized failure testing first.
- The starting direction is change records with causal ordering, no wholesale replacement, and conflicts kept in history. It must also address the sync failures seen in The Bound Vigil.

## Phase 3 · Bookkeeping completeness
Each release needs its own audited specification first:

- 3.1 Reconciliation against statements
- 3.2 Transaction splits
- 3.3 Receipts
- 3.4 Complete exports
- 3.5 CSV and OFX import

## Profiles (PR #11)
embre's request: multiple profiles under a single user, named by the user, each tied to certain bank accounts. Profiles can overlap, and there is a master profile.

- **Decided by embre:**
  - There is **one ledger**, seen through profiles.
  - Profiles come **before** savings goals.
  - A built-in **Master** profile holds every account once. It can't be edited or deleted.
  - Profile totals are never added together. Only Master is the overall figure.
  - Each account in a profile has a filter: All (the default), Business only, or Personal only.
  - On a shared card, unmarked transactions wait in Review, and totals are provisional.
  - **Ask** is recommended, but a saved default is never changed without you.
  - Each profile has its own dashboard, reports, preferences and goals.
  - Money crossing a profile boundary shows as **Moved In** or **Moved Out**. It is never income or spending in Master.
  - You start with Master only. Business and Personal are optional templates.
  - A new profile shows its accounts' **whole past history** (decided 1 January 2027).
- **Foundations built first:**
  - F1, flow types: earned income, spending, financing, internal transfers and owner draws.
  - F2, account coverage: intervals backed by evidence. A month only counts when its coverage is complete.
  - F3, balances with freshness.
  - F4, business and personal categories.
- Removing a bank is unavailable in the profiles release until Phase 2A.

## Savings goals (PR #10)
embre's request: set a financial goal. Foxrain uses your real income and spending to suggest a reasonable target, with three plans from the tightest to the easiest.

- Each goal belongs to a profile, and is funded from a chosen funding source.
- Savings capacity comes from whole monthly figures, using the 25th percentile by nearest rank. Irregular bills get a monthly provision, counted once.
- The three plans are applied month by month and always ordered from most to least effort. Each shows its finish date. A separate deadline plan is worked out if needed.
- Progress keeps estimated, set-aside and balance-based money apart. Money can't be promised to two goals:
  - overlapping funding sources must share one pool;
  - a recurring transfer counts against its source and only up to what the source can support.
- Tier percentages are starting points you can edit. Spending you protect is never cut.
- Goals are stored only after Phase 2B. They stay on one device until 2C.

---

## Working rules for this repository

- **UI wording (embre, firm):** plain, literal labels, with no flavour text or cute names. For example: "Update on Launch", "Check for Updates", "Current version".
- **Secrets:** never commit them. Plaid keys and tokens live only in Cloudflare.
- **Releases:**
  - Bump `desktop/package.json`, merge to `main`, then run the **Release Windows app** workflow (`release.yml`, `workflow_dispatch`).
  - It tags `v<version>` and publishes the installer, blockmap and `latest.yml`.
- **Approvals:**
  - Merges and releases need embre's explicit approval.
  - Audits come from another LLM. Check each finding against the code before acting on it.
