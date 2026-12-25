# Foxrain

A private accounting app for iPhone and Windows that reads your bank and card
transactions (read-only, through Plaid) and keeps your books on your device.

| Folder | What it is |
| --- | --- |
| `app/` | The iPhone app (React Native + Expo). Face ID lock, encrypted on-device ledger. |
| `desktop/` | The Windows app (Electron). Same ledger and sync code, encrypted database on your PC. |
| `shared/` | Ledger schema, server calls and sync logic used by both apps. |
| `server/` | A small Cloudflare Worker that holds the Plaid keys and bank tokens and relays new transactions. It stores no transactions. |

## How the pieces fit

1. **Link bank:** the app asks the server for a link token, opens Plaid's bank
   login, and sends the result back. The server swaps it for a bank access
   token, encrypts it (AES-256-GCM) and stores it in Cloudflare D1.
2. **Sync:** the app sends the server its last sync cursor; the server asks
   Plaid for changes and passes them straight through. The app saves them and
   only then advances its cursor, so nothing is lost if a request drops.
3. **Books:** transactions, categories, rules, splits and receipts live in an
   encrypted database on each device: on iPhone keyed from the iOS Keychain,
   on Windows keyed by Windows (DPAPI) for your Windows user account.
4. **Auto sort:** each sync fills in blank categories, first from your rules,
   then from Plaid's own category guess (`PLAID_CATEGORY_MAP` in
   `shared/ledger.ts`). A category you picked is never changed.
5. **Duplicates:** rows that repeat another (same account name and last 4
   digits, from any bank link, and the same date, amount and description) are hidden and left out of reports
   and CSV. "Not a duplicate" puts one back.

No secrets are ever committed. Plaid keys and tokens are set with
`wrangler secret put` and live only in Cloudflare.

## Set up the server (once)

You need Node 20+ and your Cloudflare account.

```sh
cd server
npm install
npx wrangler login
npx wrangler d1 create foxrain        # paste the printed database_id into wrangler.toml
npm run db:init

npx wrangler secret put PLAID_CLIENT_ID   # from dashboard.plaid.com > Developers > Keys
npx wrangler secret put PLAID_SECRET      # use the Sandbox secret first
npx wrangler secret put APP_TOKEN         # any long random string; you paste it into the app
npx wrangler secret put TOKEN_KEY         # 32 random bytes, base64 (see below)
npm run deploy                            # prints your https://foxrain-server.<you>.workers.dev URL
```

Generate a `TOKEN_KEY` (and an `APP_TOKEN`) in PowerShell:

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
```

Keep `TOKEN_KEY` somewhere safe (a password manager): if it is lost, stored
bank links must be re-linked.

`PLAID_ENV` in `wrangler.toml` starts as `sandbox` (fake banks, user
`user_good` / `pass_good`). Switch to `production` once Plaid approves
production access.

### OAuth banks (Chase, Wells Fargo, Capital One and others)

Many big banks log in through their own site or app (OAuth). On iPhone, Plaid
returns you to Foxrain through a universal link on your Worker, so in
production these banks need three extra settings. Sandbox works without them.

1. In `wrangler.toml`, set `APPLE_APP_ID` to `<your Apple Team ID>.com.krowsingre.foxrain`
   (Team ID is on developer.apple.com > Membership) and run `npm run deploy`.
2. In the Plaid dashboard (Developers > API > Allowed redirect URIs), add
   `https://foxrain-server.<you>.workers.dev/plaid-oauth`.
3. In `app/app.json`, replace `YOUR-SUBDOMAIN` in `associatedDomains` with
   your Workers subdomain, then rebuild the app.

## Design

Both apps follow the approved design on the `design/approved-ui` branch
(`design/approved/`). Shared formatting, colors, icons and the logo are in
`shared/format.ts`; ledger rules are in `shared/ledger.ts` and covered by
`npm test` in `desktop/`.

## Windows app (test this first)

The easiest way to get it: download `Foxrain-Setup-<version>.exe` from the
repo's **Releases** page. (Every push also builds a test installer under the
**Actions** tab, as **Foxrain-Windows-installer**.) The
installer isn't code-signed yet, so Windows SmartScreen will warn; choose
**More info > Run anyway**.

On first launch, enter your Worker address and app token. Then use
**Link bank** (in sandbox: any bank, user `user_good`, password `pass_good`)
and **Sync**. Your books are stored in `%APPDATA%\Foxrain`.

To run it from source instead (needs Node 22 and Visual Studio Build Tools
for the encrypted SQLite module):

```powershell
cd desktop
npm install
npm run dev          # opens the app with live reload
npm run dist:win     # builds release\Foxrain-Setup-<version>.exe
```

Bank (OAuth) logins open in a pop-up window on Windows, so the OAuth setup
below is only needed for the iPhone app.

### Updates

With **Update on launch** on (Preferences, on by default), Foxrain checks this
repo's GitHub Releases as it opens. If a newer version is found within a few
seconds, it installs right away: the window shows "Updating to x.y.z…", the
installer runs silently, and Foxrain opens again by itself and says "Updated to
x.y.z". If there's no internet, it opens as usual and tries again next launch.
A version found later, or with **Check for updates**, shows an **Update to
x.y.z** button at the top right that does the same in one click. Your books and
settings are kept.

To publish a new version: raise `"version"` in `desktop/package.json` and
commit. Then on GitHub open **Actions > Release Windows app > Run workflow**,
pick the branch and click **Run workflow**. It tags the commit, builds the
installer and creates the release.

## Set up the iPhone app

1. Put your Worker URL in `app/src/config.ts` (and its host in `associatedDomains` in `app/app.json`).
2. `cd app && npm install`
3. Build a development build in Expo's cloud (no Mac needed):
   `npx eas-cli build --profile development --platform ios`, then install it
   on your iPhone from the link EAS gives you. Plaid's bank login uses native
   code, so the plain Expo Go app cannot run Foxrain.
4. Start the dev server with `npm start`, open Foxrain on the phone, unlock
   with Face ID, and paste your `APP_TOKEN`.

For your own daily use, ship builds through TestFlight with your Apple
Developer account (`npx eas-cli build --platform ios` then
`npx eas-cli submit --platform ios`).

## Not built yet

- Syncing books between devices (each device keeps its own)
- iCloud backup and sync of the ledger
- Receipt capture
- Plaid webhooks for push notifications of new transactions
- CSV / OFX import for banks Plaid can't reach
