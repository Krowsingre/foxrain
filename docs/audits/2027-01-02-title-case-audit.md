# Audit of title case (desktop 0.15.0, ledger version 9)

2 January 2027 · Claude, for embre and the independent reviewer. Branch `claude/title-case`, on top of PR 35.

embre's rules: "capitalize correctly… it would be Update on Launch", then the choice "Everything short, incl. category names". Full sentences keep sentence case.

Labels: **Reproduced** = seen in the running app; **Measured** = a test; **Inferred** = read from code.

## 1. What changed
- Both apps: buttons, tabs, headings, fields, menu choices, dialog titles, short notes and toasts, empty states, type names, Review reasons, report and CSV row labels. Rule: capital first and last word and every other word except a, an, the, and, or, but, nor, for, on, in, at, to, by, of, as, from, with, over, into, per, against, about, before, after, without, within, between, through, under, via.
- Left in sentence case because they're sentences: for example "Bank didn’t say how current this is", "You also have income from this merchant", "Rules apply in every profile" where it stands alone, "Something went wrong", "Choose how this account belongs here", and every text ending in a full stop or question mark.
- **Ledger version 9:** renames the 27 starter categories whose names change (list: `CATEGORY_NAMES_V9` in `shared/ledger.ts`, frozen copy in `migrations.ts`). A category keeps its name if you renamed it, or if one of the same use already has the new name. Both apps; backups from version 8 are upgraded on restore.
- Until the rename runs, the transfer category, Auto sort's bank-category map, the Category Use suggestions and the category colors find the starter categories under either spelling (`starterName`).

## 2. Findings
| # | Finding | Label | Evidence |
| --- | --- | --- | --- |
| 1 | Ledger, Review, Reports (Cash Flow), Rules, Banks and Preferences show the new text: "This Year", "Auto Sort", "Needs a Decision", "Operating Surplus", "Car & Truck", "Sync All Banks", "Update on Launch", "Current Version: 0.14.0". | Reproduced | walk screenshots `title-case-walk/` |
| 2 | Windows upgrade to 9 renames starters, keeps a renamed one ("My fuel") and leaves a starter alone when you already made one with the new name. iPhone path gives the same names and is stable when run twice. | Measured | `test/title-case.test.ts` |
| 3 | The Master check (step to 7) still passes on old-spelling books. | Measured | `test/master-check.test.ts` |
| 4 | 347 tests pass; desktop and iPhone typechecks pass. | Measured | `npm test`, `tsc` |

## 3. Gaps
- Text put together from pieces (for example "3 transactions not counted until reviewed") was checked only where the walk showed it; some composed notes may still be in sentence case. Say which ones you see and they'll be changed.
- The iPhone screens weren't run on a phone.
- Report CSV row labels changed case. Anything that reads those rows by exact name would need the new names.
