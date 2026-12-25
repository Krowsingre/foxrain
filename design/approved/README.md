# Foxrain · Approved interactive design

Developed by **Krowsingre Publishing**.

Download [Foxrain.html](Foxrain.html) using GitHub's Download raw file button and open it in a browser. No build, sign-in, bank token or internet connection is needed. Resize to 393 × 852 for the iPhone layout or 1440 × 960 for desktop.

1. Open Review and select Juniper Café. Compare the two charges and keep both or confirm the duplicate.
2. Categorize Paper & Pine as Supplies. Open Reports and select Supplies to inspect the included charges.
3. Search and filter the ledger, change months and export either the visible rows or the profit and loss entries.
4. Add a rule for Harbor Market. Check the review count. Inspect each sample account in Banks.
5. Use Preferences (KP on mobile) to restore a confirmed duplicate or reset the sample data.

The self-contained prototype uses fictional data and browser storage when available. Sync is simulated. Never enter live financial data. The desktop and iPhone layouts share one HTML file. This is a reference for the existing Electron and Expo applications.

Read [the engineering handoff](Foxrain-Handoff.md) before implementation. The [logo](Foxrain.svg) and icon paths in the HTML are original vector assets. The [ledger test harness](fox-test.mjs) runs against an in-memory SQLite database.

![Desktop ledger](Foxrain-Desktop.png)
![Profit and loss](Foxrain-Report.png)
![iPhone ledger](Foxrain-iPhone.png)
![iPhone review](Foxrain-Review.png)
