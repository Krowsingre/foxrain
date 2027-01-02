// Code shared by the iPhone app (app/) and the Windows app (desktop/).
// No package imports here: each app plugs in its own database and secret
// storage through the small interfaces below.

// ---- server API -----------------------------------------------------------

export type PlaidAccount = {
  account_id: string;
  name: string;
  mask: string | null;
  type: string;
  subtype: string | null;
  balances: {
    current: number | null;
    /** F3: either may be missing; a missing value stays null, never $0. */
    available?: number | null;
    iso_currency_code?: string | null;
    unofficial_currency_code?: string | null;
    /** When the bank last updated it, if it said. */
    last_updated_datetime?: string | null;
  };
  /** Stable across re-links where Plaid provides it (not every bank or account type). */
  persistent_account_id?: string | null;
};

export type PlaidTransaction = {
  transaction_id: string;
  account_id: string;
  date: string;
  amount: number;
  merchant_name: string | null;
  name: string;
  pending: boolean;
  /** Plaid's own category guess, e.g. { primary: 'TRAVEL', detailed: 'TRAVEL_FLIGHTS' }. */
  personal_finance_category?: { primary: string | null; detailed: string | null } | null;
  /** On a posted transaction: the id it had while pending. */
  pending_transaction_id?: string | null;
  /** ISO 4217 code, or null when Plaid only has an unofficial one (1B.5). */
  iso_currency_code?: string | null;
  unofficial_currency_code?: string | null;
};

export type SyncResult = {
  item_id: string;
  next_cursor: string;
  has_more: boolean;
  accounts: PlaidAccount[];
  added: PlaidTransaction[];
  modified: PlaidTransaction[];
  removed: { transaction_id: string }[];
  /** F2: Plaid's NOT_READY, INITIAL_UPDATE_COMPLETE or HISTORICAL_UPDATE_COMPLETE. Missing from servers before 0.12. */
  transactions_update_status?: string | null;
};

export type Platform = 'ios' | 'desktop';

export function createApi(serverUrl: string, getToken: () => Promise<string | null>, platform: Platform) {
  async function call<T>(path: string, body?: unknown): Promise<T> {
    const token = await getToken();
    if (!token) throw new Error('Server token not set.');
    const res = await fetch(`${serverUrl}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    if (!res.ok) throw new Error(`Server error ${res.status}: ${await res.text()}`);
    return (await res.json()) as T;
  }
  return {
    createLinkToken: () => call<{ link_token: string }>('/link-token', { platform }),
    exchange: (public_token: string, institution_name: string | null) =>
      call<{ item_id: string }>('/exchange', { public_token, institution_name }),
    sync: (item_id: string, cursor: string | null) => call<SyncResult>('/sync', { item_id, cursor }),
    removeItem: (item_id: string) => call<{ ok: true }>('/remove', { item_id }),
  };
}

export type Api = ReturnType<typeof createApi>;

// ---- database -------------------------------------------------------------

/** Minimal async SQLite surface both apps implement on an encrypted db. */
export interface LedgerDb {
  exec(sql: string): Promise<void>;
  run(sql: string, ...params: SqlValue[]): Promise<void>;
  get<T>(sql: string, ...params: SqlValue[]): Promise<T | null>;
  all<T>(sql: string, ...params: SqlValue[]): Promise<T[]>;
  /** Runs fn inside BEGIN/COMMIT on the same (keyed) connection. */
  transaction(fn: () => Promise<void>): Promise<void>;
}

export type SqlValue = string | number | null;

/** Tables added in ledger version 6 (F2, F3). Windows creates them in desktop/src/main/migrations.ts (frozen copy). */
export const SCHEMA_V6_TABLES = `
-- F2: every sync attempt, the evidence coverage is worked out from. Never edited.
CREATE TABLE IF NOT EXISTS sync_log (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id         TEXT NOT NULL,
  started_at      TEXT NOT NULL,
  finished_at     TEXT,
  result          TEXT NOT NULL CHECK (result IN ('ok', 'error')),
  cursor_before   TEXT,
  cursor_after    TEXT,
  history_status  TEXT,
  error           TEXT
);
-- F2: each account's history as intervals with the evidence behind them. Superseded, never deleted.
CREATE TABLE IF NOT EXISTS coverage_intervals (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  ledger_account_id  INTEGER NOT NULL,
  from_date          TEXT NOT NULL,
  to_date            TEXT NOT NULL,
  state              TEXT NOT NULL CHECK (state IN ('provider_limited', 'unknown_start', 'opened', 'provider_complete',
                                                    'gap', 'gap_closed', 'confirmed', 'invalidated')),
  evidence           TEXT,
  source             TEXT NOT NULL CHECK (source IN ('sync', 'you', 'statement')),
  recorded_at        TEXT NOT NULL DEFAULT (datetime('now')),
  superseded_at      TEXT
);
-- F3: each balance received, with where it came from and how current the bank said it was.
CREATE TABLE IF NOT EXISTS account_balances (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  ledger_account_id  INTEGER,
  account_id         TEXT NOT NULL,
  current_cents      INTEGER,
  available_cents    INTEGER,
  currency_code      TEXT,
  observed_at        TEXT NOT NULL,
  source             TEXT NOT NULL CHECK (source IN ('transactions_sync', 'balance_get')),
  source_as_of       TEXT
);
`;

/** Tables added in ledger version 4 (1B). Windows creates them in desktop/src/main/migrations.ts (frozen copy). */
export const SCHEMA_V4_TABLES = `
-- 1B.1: a historical review of one account's use, kept so it can be undone.
CREATE TABLE IF NOT EXISTS use_reviews (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id    TEXT NOT NULL,
  date_from     TEXT NOT NULL,
  date_to       TEXT NOT NULL,
  target        TEXT NOT NULL CHECK (target IN ('business', 'personal', 'undecided')),
  include_mine  INTEGER NOT NULL DEFAULT 0,
  rows_changed  INTEGER NOT NULL DEFAULT 0,
  applied_at    TEXT NOT NULL DEFAULT (datetime('now')),
  undone_at     TEXT
);
CREATE TABLE IF NOT EXISTS use_review_rows (
  review_id       INTEGER NOT NULL REFERENCES use_reviews(id) ON DELETE CASCADE,
  transaction_id  TEXT NOT NULL,
  old_use         TEXT NOT NULL,
  old_source      TEXT,
  old_decided_at  TEXT,
  PRIMARY KEY (review_id, transaction_id)
);

-- 1B.2: transfer pairs. Suggestions and rejections can overlap; only confirmed pairs are exclusive.
CREATE TABLE IF NOT EXISTS transfer_links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  out_id      TEXT NOT NULL,
  in_id       TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('suggested', 'confirmed', 'rejected', 'needs_review')),
  evidence    TEXT,
  decided_at  TEXT,
  source      TEXT,
  -- Both rows as they were when confirmed, and their categories before, for a change or an undo.
  out_amount_cents INTEGER, in_amount_cents INTEGER, out_date TEXT, in_date TEXT,
  out_prev_category_id INTEGER, out_prev_category_source TEXT,
  in_prev_category_id INTEGER, in_prev_category_source TEXT,
  UNIQUE (out_id, in_id)
);
CREATE INDEX IF NOT EXISTS idx_transfer_in ON transfer_links(in_id);
CREATE INDEX IF NOT EXISTS idx_txn_amount ON transactions(amount_cents);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_out_confirmed ON transfer_links(out_id) WHERE status = 'confirmed';
CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_in_confirmed ON transfer_links(in_id) WHERE status = 'confirmed';
CREATE TRIGGER IF NOT EXISTS transfer_confirm_once_insert BEFORE INSERT ON transfer_links WHEN NEW.status = 'confirmed'
BEGIN
  SELECT RAISE(ABORT, 'already in a confirmed transfer') WHERE EXISTS (
    SELECT 1 FROM transfer_links x WHERE x.status = 'confirmed'
       AND (x.out_id IN (NEW.out_id, NEW.in_id) OR x.in_id IN (NEW.out_id, NEW.in_id)));
END;
CREATE TRIGGER IF NOT EXISTS transfer_confirm_once_update BEFORE UPDATE OF status ON transfer_links WHEN NEW.status = 'confirmed'
BEGIN
  SELECT RAISE(ABORT, 'already in a confirmed transfer') WHERE EXISTS (
    SELECT 1 FROM transfer_links x WHERE x.status = 'confirmed' AND x.id <> NEW.id
       AND (x.out_id IN (NEW.out_id, NEW.in_id) OR x.in_id IN (NEW.out_id, NEW.in_id)));
END;

-- 1B.3: refunds linked to the purchase they return. Confirmed links never exceed the purchase.
CREATE TABLE IF NOT EXISTS refund_links (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  refund_id      TEXT NOT NULL,
  purchase_id    TEXT NOT NULL,      -- '' for a flag with no purchase to suggest
  amount_cents   INTEGER NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('suggested', 'confirmed', 'rejected', 'needs_review')),
  -- Why a flag needs you: too_large, income_merchant, income_category, changed.
  reason         TEXT,
  decided_at     TEXT,
  prev_category_id INTEGER,
  prev_category_source TEXT,
  purchase_amount_cents INTEGER,
  UNIQUE (refund_id, purchase_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_refund_confirmed ON refund_links(refund_id) WHERE status = 'confirmed';

-- 1B.5: what Foxrain reported before the currency check, per month (YYYY-MM) and year (YYYY).
CREATE TABLE IF NOT EXISTS report_reference (
  period         TEXT PRIMARY KEY,
  income_cents   INTEGER NOT NULL,
  expense_cents  INTEGER NOT NULL,
  net_cents      INTEGER NOT NULL,
  app_version    TEXT NOT NULL,
  captured_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
-- 1B.5: rows and totals waiting for the currency check, by year and bank, captured in the upgrade.
CREATE TABLE IF NOT EXISTS currency_assessment (
  year              TEXT NOT NULL,
  item_id           TEXT NOT NULL,
  institution_name  TEXT,
  linked            INTEGER NOT NULL,
  rows              INTEGER NOT NULL,
  income_cents      INTEGER NOT NULL,
  expense_cents     INTEGER NOT NULL,
  captured_at       TEXT NOT NULL DEFAULT (datetime('now')),
  seen_at           TEXT,
  PRIMARY KEY (year, item_id)
);
`;

/** Tables added in ledger version 8 (2A.1 transaction continuity, used first by 2B.1 restore). Windows: migration 8 (frozen copy). */
export const SCHEMA_V8_TABLES = `
-- 2A.1: after a restore (and, in 2A, a reconnect) rows the bank sends again are held and matched first.
CREATE TABLE IF NOT EXISTS continuity_windows (
  account_id  TEXT PRIMARY KEY,
  until_date  TEXT NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('restore', 'reconnect')),
  opened_at   TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at   TEXT,
  hidden_at   TEXT
);
-- Rows the bank sent again with the same id while a window was open: not candidates for matching.
CREATE TABLE IF NOT EXISTS continuity_seen (
  transaction_id  TEXT PRIMARY KEY
);
-- Rows held until matched or decided. Never counted; only Review sees them.
CREATE TABLE IF NOT EXISTS incoming_transactions (
  transaction_id  TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL,
  date            TEXT NOT NULL,
  amount_cents    INTEGER NOT NULL,
  merchant        TEXT,
  description     TEXT,
  pending         INTEGER NOT NULL DEFAULT 0,
  currency_code   TEXT,
  row_json        TEXT NOT NULL,
  received_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
-- A bank id matched to the row already in the books: later updates and removals apply to old_id.
CREATE TABLE IF NOT EXISTS transaction_matches (
  new_id      TEXT PRIMARY KEY,
  old_id      TEXT NOT NULL,
  method      TEXT NOT NULL CHECK (method IN ('exact', 'likely', 'you')),
  status      TEXT NOT NULL DEFAULT 'matched' CHECK (status IN ('matched')),
  decided_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_matches_old ON transaction_matches(old_id);
`;

/** Tables added in ledger version 7 (profiles). Windows creates them in desktop/src/main/migrations.ts (frozen copy). */
export const SCHEMA_V7_TABLES = `
-- P1: named views over the one ledger. Master is built in and holds every account.
CREATE TABLE IF NOT EXISTS profiles (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  name                TEXT NOT NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('master', 'custom')),
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  template            TEXT CHECK (template IN ('business', 'personal')),
  sort_order          INTEGER NOT NULL DEFAULT 0,
  membership_version  INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_master ON profiles(kind) WHERE kind = 'master';
-- P1: a custom profile's accounts, by permanent identity. conflict_with is set while a merge left two filters to choose from.
CREATE TABLE IF NOT EXISTS profile_accounts (
  profile_id         INTEGER NOT NULL REFERENCES profiles(id),
  ledger_account_id  INTEGER NOT NULL REFERENCES ledger_accounts(id),
  use_filter         TEXT NOT NULL DEFAULT 'all' CHECK (use_filter IN ('all', 'business', 'personal')),
  added_at           TEXT NOT NULL DEFAULT (datetime('now')),
  conflict_with      TEXT,
  PRIMARY KEY (profile_id, ledger_account_id)
);
-- P1: what changed and when, for the record and for stored plans. Reports use current membership for all dates.
CREATE TABLE IF NOT EXISTS profile_account_history (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id         INTEGER NOT NULL,
  ledger_account_id  INTEGER NOT NULL,
  use_filter         TEXT,
  from_at            TEXT NOT NULL DEFAULT (datetime('now')),
  to_at              TEXT
);
-- P1: memberships of both accounts just before a merge, so a reversal can restore them.
CREATE TABLE IF NOT EXISTS identity_merge_snapshots (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  from_ledger_id     INTEGER NOT NULL,
  to_ledger_id       INTEGER NOT NULL,
  memberships_json   TEXT NOT NULL,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  reversed_at        TEXT
);
-- P4: per-profile preferences. Device settings stay on the device.
CREATE TABLE IF NOT EXISTS profile_prefs (
  profile_id  INTEGER NOT NULL REFERENCES profiles(id),
  key         TEXT NOT NULL,
  value       TEXT,
  PRIMARY KEY (profile_id, key)
);
`;
export const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS bank_items (
  item_id          TEXT PRIMARY KEY,
  institution_name TEXT,
  sync_cursor      TEXT,
  linked_at        TEXT NOT NULL DEFAULT (datetime('now')),
  last_sync_at     TEXT,
  last_error       TEXT,
  institution_id   TEXT,
  last_attempt_at  TEXT,
  last_success_at  TEXT,
  -- Currency check after upgrading (1B.5): 'pending' or 'failed' until a full re-download succeeds.
  currency_backfill TEXT
);

-- An account's permanent identity, apart from the Plaid link it came through (1A.1).
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  display_name       TEXT,
  origin_account_id  TEXT UNIQUE,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS accounts (
  account_id             TEXT PRIMARY KEY,
  item_id                TEXT NOT NULL REFERENCES bank_items(item_id) ON DELETE CASCADE,
  name                   TEXT NOT NULL,
  type                   TEXT,
  subtype                TEXT,
  mask                   TEXT,
  current_balance_cents  INTEGER,
  ledger_account_id      INTEGER REFERENCES ledger_accounts(id),
  persistent_account_id  TEXT,
  -- Use for transactions that arrive after it's set (1B.1). New links ask.
  default_use            TEXT NOT NULL DEFAULT 'ask' CHECK (default_use IN ('business', 'personal', 'ask')),
  -- 1C: an account you keep by hand belongs to the local item MANUAL_ITEM, never synced.
  source                 TEXT NOT NULL DEFAULT 'bank' CHECK (source IN ('bank', 'manual')),
  kind                   TEXT,               -- manual accounts: 'cash', 'bank' or 'card'
  currency_code          TEXT,               -- manual accounts: the currency you chose
  opening_balance_cents  INTEGER,            -- manual accounts: money in the account on opening_balance_date
  opening_balance_date   TEXT,
  opening_balance_source TEXT,               -- 'you'
  created_at             TEXT
);

-- Your answer to "may be linked twice". plaid_account_a < plaid_account_b.
CREATE TABLE IF NOT EXISTS account_identity_decisions (
  plaid_account_a         TEXT NOT NULL,
  plaid_account_b         TEXT NOT NULL,
  decision                TEXT NOT NULL CHECK (decision IN ('same', 'different')),
  decided_at              TEXT NOT NULL DEFAULT (datetime('now')),
  prev_ledger_account_id  INTEGER,
  -- JSON list of the Plaid accounts moved by a 'same' answer, so a reversal moves exactly those back.
  moved_accounts          TEXT,
  PRIMARY KEY (plaid_account_a, plaid_account_b)
);

-- F4: business and personal categories are separate; a name is unique within its scope.
-- Transfer categories (kind 'transfer') fit transfers whatever the row's use.
CREATE TABLE IF NOT EXISTS categories (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  name                TEXT NOT NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('income', 'expense', 'transfer')),
  tax_line            TEXT,
  scope               TEXT NOT NULL DEFAULT 'business' CHECK (scope IN ('business', 'personal')),
  archived            INTEGER NOT NULL DEFAULT 0,
  flexibility         TEXT CHECK (flexibility IN ('fixed', 'needed', 'optional', 'irregular')),
  flexibility_source  TEXT CHECK (flexibility_source IN ('default', 'you')),
  protected_cents     INTEGER
);

CREATE TABLE IF NOT EXISTS transactions (
  transaction_id   TEXT PRIMARY KEY,
  account_id       TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  date             TEXT NOT NULL,
  amount_cents     INTEGER NOT NULL,   -- positive = money out (Plaid convention)
  merchant         TEXT,
  description      TEXT,
  pending          INTEGER NOT NULL DEFAULT 0,
  category_id      INTEGER REFERENCES categories(id),
  is_business      INTEGER NOT NULL DEFAULT 1,
  note             TEXT,
  plaid_primary    TEXT,
  plaid_detailed   TEXT,
  duplicate_of     TEXT,               -- set when this row repeats another one
  not_duplicate    INTEGER NOT NULL DEFAULT 0,
  duplicate_confirmed INTEGER NOT NULL DEFAULT 0,
  category_source  TEXT,               -- 'you', 'rule', 'plaid', 'refund' or 'transfer'
  -- 1B.1: business, personal or undecided ("Needs a Decision"); is_business is kept equal to use = 'business'.
  use              TEXT NOT NULL DEFAULT 'business' CHECK (use IN ('business', 'personal', 'undecided')),
  use_source       TEXT,               -- 'you', 'account' or 'legacy'
  use_decided_at   TEXT,
  -- 1B.5: only confirmed_usd counts.
  currency_code    TEXT,
  currency_state   TEXT NOT NULL DEFAULT 'backfill_pending'
                   CHECK (currency_state IN ('confirmed_usd', 'confirmed_foreign', 'unknown', 'backfill_pending', 'backfill_failed')),
  currency_source  TEXT,               -- 'plaid' or 'you'
  currency_confirmed_at TEXT,
  -- 1C: 'bank' or 'manual'. A manual entry's entry_key makes a repeated save a no-op.
  origin           TEXT NOT NULL DEFAULT 'bank' CHECK (origin IN ('bank', 'manual')),
  entry_key        TEXT,
  -- F1: a flow type you chose ('you') or kept from before F1 ('legacy'). Otherwise it is worked out (FLOW_TYPE).
  flow_type        TEXT CHECK (flow_type IN ('earned_income', 'refund', 'spending', 'interest_fees', 'debt_principal',
                                             'financing_in', 'transfer', 'owner_draw', 'undetermined')),
  flow_type_source TEXT,
  flow_type_decided_at TEXT,
  flow_type_confidence TEXT CHECK (flow_type_confidence IN ('consistent', 'uncertain'))
);
CREATE INDEX IF NOT EXISTS idx_txn_date ON transactions(date);

CREATE TABLE IF NOT EXISTS transaction_splits (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id  TEXT NOT NULL REFERENCES transactions(transaction_id) ON DELETE CASCADE,
  category_id     INTEGER NOT NULL REFERENCES categories(id),
  amount_cents    INTEGER NOT NULL,
  note            TEXT
);

CREATE TABLE IF NOT EXISTS rules (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  match_field  TEXT NOT NULL CHECK (match_field IN ('merchant', 'description')),
  match_text   TEXT NOT NULL,
  category_id  INTEGER NOT NULL REFERENCES categories(id),
  priority     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS receipts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id  TEXT NOT NULL REFERENCES transactions(transaction_id) ON DELETE CASCADE,
  file_uri        TEXT NOT NULL,
  added_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Your duplicate verdicts, kept apart from the matcher's duplicate_of (1A.3).
-- A new decision supersedes the old one, which stays as history.
CREATE TABLE IF NOT EXISTS duplicate_decisions (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id        TEXT NOT NULL,
  other_transaction_id  TEXT,
  verdict               TEXT NOT NULL CHECK (verdict IN ('copy', 'both_real')),
  state                 TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'needs_review', 'orphaned')),
  decided_at            TEXT,
  decided_amount_cents  INTEGER,
  decided_description   TEXT,
  -- The other row as it was when you decided; a change to either side asks again.
  decided_other_amount_cents  INTEGER,
  decided_other_description   TEXT,
  -- Both rows' date, amount, merchant, description and pending state when you decided.
  decided_key           TEXT,
  decided_other_key     TEXT,
  source                TEXT NOT NULL CHECK (source IN ('you', 'legacy')),
  superseded_at         TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dup_decision_active ON duplicate_decisions(transaction_id) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_dup_decision_other ON duplicate_decisions(other_transaction_id);

-- Work the upgrade leaves for the first writable open, e.g. rebuilding duplicate suggestions.
CREATE TABLE IF NOT EXISTS ledger_meta (
  key    TEXT PRIMARY KEY,
  value  TEXT
);
${SCHEMA_V4_TABLES}
${SCHEMA_V6_TABLES}
${SCHEMA_V7_TABLES}
${SCHEMA_V8_TABLES}`;
// Existing iPhone ledgers get SCHEMA_V7_TABLES and SCHEMA_V8_TABLES from upgradeToVersion7 and 8; Windows from migrations 7 and 8.

/** The item that manual accounts belong to. It is never synced, listed as a bank, or removed. */
export const MANUAL_ITEM = 'manual';

export const toCents = (amount: number) => Math.round(amount * 100);

export type DuplicateStatus = 'none' | 'possible' | 'confirmed_copy' | 'both_real' | 'legacy_both_real' | 'orphaned';

export const FLOW_TYPES = ['earned_income', 'refund', 'spending', 'interest_fees', 'debt_principal', 'financing_in', 'transfer', 'owner_draw', 'undetermined'] as const;
export type FlowType = (typeof FLOW_TYPES)[number];

export type TxnRow = {
  transaction_id: string;
  date: string;
  amount_cents: number;
  merchant: string | null;
  description: string | null;
  pending: number;
  account_id: string;
  account_name: string;
  account_mask: string | null;
  item_id: string;
  institution_name: string | null;
  category_id: number | null;
  category_source: string | null;
  /** Kept equal to use = 'business' for older code; read use. */
  is_business: number;
  use: Use;
  use_source: string | null;
  currency_code: string | null;
  currency_state: CurrencyState;
  note: string | null;
  /** The matcher's current suggestion: the row this one seems to repeat. */
  duplicate_of: string | null;
  /** 1 when your active decision says this row is a copy (counted out). */
  duplicate_confirmed: number;
  duplicate_status: DuplicateStatus;
  /** F1: the row's flow type as every report uses it, and where it came from. */
  flow_type: FlowType;
  flow_type_source: 'you' | 'pairing' | 'legacy' | 'plaid' | 'rule' | null;
  flow_type_confidence: 'consistent' | 'uncertain' | null;
  /** 1 while Review asks you to confirm the type. */
  type_question: number;
  category_kind: CategoryKind | null;
  category_scope: CategoryScope | null;
  /** 1 when the category is of the other use (F4): Review lists it with a suggestion. */
  scope_question: number;
  /** 1 when the row is one side of a confirmed transfer pair. */
  in_transfer_pair: number;
  /** Your decision's state, when there is one: active, needs_review or orphaned. */
  decision_state: string | null;
  decision_source: string | null;
  /** The other row your decision names; the one to compare against when reconfirming. */
  decision_other: string | null;
  /** 'bank' or 'manual' (an entry you added by hand, 1C). */
  origin: 'bank' | 'manual';
};

export type Use = 'business' | 'personal' | 'undecided';
export type AccountUse = 'business' | 'personal' | 'ask';
export type CurrencyState = 'confirmed_usd' | 'confirmed_foreign' | 'unknown' | 'backfill_pending' | 'backfill_failed';

export type TxnSort = 'date' | 'description' | 'category' | 'account' | 'amount';

// ---- reporting policy (rule 1) ---------------------------------------------------
//
// The one place that says which rows count. Every report path (profit and loss,
// daily totals, summary metrics, report CSV, counts, drill-downs and Review
// counts) builds its query from these fragments over TXN_FROM. No other code
// filters on duplicate, pending or use state for reporting.
//
// Possible duplicates are left out of the headline and shown on separate
// "at risk" lines for income and expenses (option A, approved 25 December 2026).

/** The active duplicate decision for t, if any (alias d). */
const DUP_JOIN = 'LEFT JOIN duplicate_decisions d ON d.transaction_id = t.transaction_id AND d.superseded_at IS NULL';

/** The matcher's currency condition for two rows: the same code (or both none) and the same check state. */
const SAME_DUP_CURRENCY = (a: string, b: string) =>
  `(COALESCE(${a}.currency_code, '') = COALESCE(${b}.currency_code, '') AND ${a}.currency_state = ${b}.currency_state)`;

/** A row's fingerprint for a duplicate decision: what the matcher compares, except the account. */
const KEY_OF = (id: string) =>
  `(SELECT x.date || '|' || x.amount_cents || '|' || COALESCE(x.merchant, '') || '|' || COALESCE(x.description, '') || '|' || x.pending
      FROM transactions x WHERE x.transaction_id = ${id})`;

const DUP_STATUS = `CASE
    WHEN d.verdict = 'both_real' THEN CASE WHEN d.source = 'legacy' THEN 'legacy_both_real' ELSE 'both_real' END
    WHEN d.verdict = 'copy' AND d.state = 'orphaned' THEN 'orphaned'
    WHEN d.verdict = 'copy' THEN 'confirmed_copy'
    WHEN t.duplicate_of IS NOT NULL THEN 'possible'
    ELSE 'none' END`;

/** Counted as a real transaction: no duplicate question, or you said it's real. */
// Every fragment is null-safe (COALESCE), so NOT (...) never meets a NULL.
const REAL = "((COALESCE(d.verdict, '') = '' AND t.duplicate_of IS NULL) OR COALESCE(d.verdict, '') = 'both_real')";
const POSSIBLE = "(COALESCE(d.verdict, '') = '' AND t.duplicate_of IS NOT NULL)";
const ORPHANED = "(COALESCE(d.verdict, '') = 'copy' AND d.state = 'orphaned')";
const CONFIRMED_COPY = "(COALESCE(d.verdict, '') = 'copy' AND d.state <> 'orphaned')";
/** A confirmed copy whose pair the bank has since changed: excluded, but its amount is at risk until you answer again. */
const CHANGED_COPY = "(COALESCE(d.verdict, '') = 'copy' AND d.state = 'needs_review')";
/** A choice of Uncategorized you made yourself (1A.4). */
const MANUAL_BLANK = "(t.category_id IS NULL AND COALESCE(t.category_source, '') = 'you')";

/** Only a confirmed USD amount counts (1B.5). An unknown currency never becomes USD by assumption. */
const USD = "t.currency_state = 'confirmed_usd'";
const CURRENCY_UNVERIFIED = "t.currency_state IN ('unknown', 'backfill_pending', 'backfill_failed')";
const CURRENCY_FOREIGN = "t.currency_state = 'confirmed_foreign'";
/** Two rows in the same checked currency: only then can they be a duplicate pair, a transfer or a refund (audit A4). */
const SAME_CURRENCY = (a: string, b: string) =>
  `(${a}.currency_state IN ('confirmed_usd', 'confirmed_foreign') AND ${b}.currency_state = ${a}.currency_state AND ${b}.currency_code = ${a}.currency_code)`;
/** Open transfer suggestion on either side, and not already in a confirmed pair (1B.2). */
const POSSIBLE_TRANSFER = `(EXISTS (SELECT 1 FROM transfer_links k WHERE k.status IN ('suggested', 'needs_review')
      AND (k.out_id = t.transaction_id OR k.in_id = t.transaction_id))
  AND NOT EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed' AND (k.out_id = t.transaction_id OR k.in_id = t.transaction_id)))`;
/** A refund suggestion or flag waiting for you (1B.3). */
const REFUND_QUESTION = `EXISTS (SELECT 1 FROM refund_links r WHERE r.refund_id = t.transaction_id AND r.status IN ('suggested', 'needs_review'))
  AND NOT EXISTS (SELECT 1 FROM refund_links r WHERE r.refund_id = t.transaction_id AND r.status = 'confirmed')`;

/** Plaid's stored code points away from the category's type (loan, transfer, card payment, cash advance). */
const plaidDisagrees = (p: string) => `(${p}plaid_primary IN ('TRANSFER_IN', 'TRANSFER_OUT', 'LOAN_PAYMENTS')
  OR COALESCE(${p}plaid_detailed, '') LIKE '%CASH_ADVANCE%' OR COALESCE(${p}plaid_detailed, '') LIKE '%LOAN%' OR COALESCE(${p}plaid_detailed, '') LIKE '%CREDIT_CARD_PAYMENT%')`;
/**
 * F1: a row's flow type, decided once and used by every report. In order: one you chose;
 * a confirmed transfer pair or refund; one kept from before F1 (legacy); then worked out
 * from the category and Plaid's code. A transfer category without a confirmed pair, or
 * no category, is undetermined.
 */
const FLOW_TYPE = `(CASE
    WHEN t.flow_type_source = 'you' THEN t.flow_type
    WHEN EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed' AND (k.out_id = t.transaction_id OR k.in_id = t.transaction_id)) THEN 'transfer'
    WHEN EXISTS (SELECT 1 FROM refund_links r WHERE r.status = 'confirmed' AND r.refund_id = t.transaction_id) THEN 'refund'
    WHEN t.flow_type_source = 'legacy' THEN t.flow_type
    WHEN c.kind IS NULL OR c.kind = 'transfer' THEN 'undetermined'
    WHEN c.kind = 'income' THEN 'earned_income'
    ELSE 'spending' END)`;
/** Where FLOW_TYPE came from: you, pairing, legacy or rule (from the category). Plaid's code only suggests (F1), so it never sets a type. */
const FLOW_SOURCE = `(CASE
    WHEN t.flow_type_source = 'you' THEN 'you'
    WHEN EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed' AND (k.out_id = t.transaction_id OR k.in_id = t.transaction_id)) THEN 'pairing'
    WHEN EXISTS (SELECT 1 FROM refund_links r WHERE r.status = 'confirmed' AND r.refund_id = t.transaction_id) THEN 'pairing'
    WHEN t.flow_type_source = 'legacy' THEN 'legacy'
    WHEN c.kind IS NULL OR c.kind = 'transfer' THEN NULL
    ELSE 'rule' END)`;
/** Flow types the business P&L counts (F1 table). Debt principal, financing, transfers and draws never are. */
const PNL_FLOW = `${FLOW_TYPE} IN ('earned_income', 'refund', 'spending', 'interest_fees')`;
/**
 * A type worked out from the category that Plaid's code doesn't back up: counted as before in the P&L,
 * shown as "type not confirmed", with "Confirm Type" in Review. Legacy rows carry it from the upgrade;
 * newer rows get it whenever Plaid's code points elsewhere.
 */
const TYPE_UNCONFIRMED = `((${FLOW_SOURCE} = 'legacy' AND t.flow_type_confidence = 'uncertain')
    OR (${FLOW_SOURCE} = 'rule' AND ${plaidDisagrees('t.')}))`;
/** F4: a row whose category is of the other use (kept from before 0.12, or kept when you changed its use). Listed, never changed for you. */
const SCOPE_QUESTION = `${REAL} AND c.kind IN ('income', 'expense') AND t.use <> 'undecided' AND c.scope <> t.use`;
/** Waiting for "Confirm Type" in Review: an uncertain legacy type, or a transfer category with no confirmed pair. */
const TYPE_QUESTION = `${REAL} AND t.pending = 0 AND (${TYPE_UNCONFIRMED} OR (c.kind = 'transfer' AND ${FLOW_TYPE} = 'undetermined'))`;

/** Counted in the headline: posted, business, real, confirmed USD, in an income or expense category. */
const INCLUDED = `t.use = 'business' AND t.pending = 0 AND ${REAL} AND ${USD} AND c.kind IN ('income', 'expense') AND ${PNL_FLOW}`;
/** Would count if a duplicate question went the other way: shown on the at-risk lines. */
const AT_RISK = `t.use = 'business' AND t.pending = 0 AND ((${POSSIBLE}) OR (${ORPHANED}) OR (${CHANGED_COPY})) AND ${USD} AND c.kind IN ('income', 'expense') AND ${PNL_FLOW}`;
/** Waiting for a category in Review. A blank you chose yourself isn't waiting. */
const NEEDS_CATEGORY = `t.use = 'business' AND t.category_id IS NULL AND ${REAL} AND NOT (${MANUAL_BLANK})`;
/** Waiting for Business or Personal in Review (1B.1). */
/** Waiting for Business or Personal. A row filed as a transfer counts in neither, so it isn't asked. */
const NEEDS_DECISION = `t.use = 'undecided' AND ${REAL} AND COALESCE(c.kind, '') <> 'transfer'`;
/** Waiting for a duplicate answer in Review. */
const DUPLICATE_QUESTION = `${POSSIBLE} OR COALESCE(d.state, '') IN ('needs_review', 'orphaned')`;
/** Waiting for a currency check (business rows only; personal ones never count). */
const CURRENCY_QUESTION = `t.use <> 'personal' AND ${REAL} AND ${CURRENCY_UNVERIFIED}`;
/** Anything waiting in Review. */
const ANY_QUESTION = `((${NEEDS_CATEGORY}) OR (${DUPLICATE_QUESTION}) OR (${NEEDS_DECISION}) OR (${POSSIBLE_TRANSFER}) OR (${REFUND_QUESTION}) OR (${CURRENCY_QUESTION}) OR (${TYPE_QUESTION}) OR (${SCOPE_QUESTION}))`;

/**
 * Each posted row that could change the headline gets one open reason, the first
 * that applies in this order, so no amount is listed twice (1B.4).
 */
const OPEN_REASON = `CASE
    WHEN t.pending = 1 THEN NULL
    WHEN t.use = 'business' AND ((${POSSIBLE}) OR (${ORPHANED})) THEN 'possible_duplicate'
    WHEN t.use = 'business' AND ${REAL} AND ${CURRENCY_UNVERIFIED} THEN 'unknown_currency'
    WHEN ${NEEDS_DECISION} THEN 'needs_decision'
    WHEN ${NEEDS_CATEGORY} THEN 'uncategorized'
    WHEN t.use = 'business' AND ${REAL} AND ${USD} AND c.kind IN ('income', 'expense') AND ${POSSIBLE_TRANSFER} THEN 'possible_transfer'
    WHEN ${REAL} AND c.kind = 'transfer' AND ${FLOW_TYPE} = 'undetermined' THEN 'undetermined'
    ELSE NULL END`;
/** Signed cents an open row could add: by its category when it has one, else by direction. */
/** Only US-dollar rows add to these amounts; rows in another or unchecked currency are counted apart (audit A4). */
const OPEN_IN = `CASE WHEN NOT ${USD} THEN 0 WHEN c.kind = 'income' THEN -t.amount_cents WHEN c.kind IS NULL AND t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END`;
const OPEN_OUT = `CASE WHEN NOT ${USD} THEN 0 WHEN c.kind = 'expense' THEN t.amount_cents WHEN c.kind IS NULL AND t.amount_cents > 0 THEN t.amount_cents ELSE 0 END`;
/** Hidden from the ledger list unless asked for: copies, and possible duplicates of money going out. A possible duplicate deposit stays visible as uncertain. */
const HIDDEN_IN_LEDGER = `NOT (${REAL}) AND NOT ((${POSSIBLE}) AND t.amount_cents < 0)`;

/** Signed cents a row adds to income and to expenses when it counts. A refund is negative. */
const INCOME_OF = "CASE WHEN c.kind = 'income' THEN -t.amount_cents ELSE 0 END";
const EXPENSE_OF = "CASE WHEN c.kind = 'expense' THEN t.amount_cents ELSE 0 END";

const EXCLUSION_REASON = `CASE
    WHEN ${ORPHANED} THEN 'orphaned_duplicate'
    WHEN ${CONFIRMED_COPY} THEN 'confirmed_duplicate'
    WHEN ${POSSIBLE} THEN 'possible_duplicate'
    WHEN t.use = 'personal' THEN 'personal'
    WHEN t.use = 'undecided' AND COALESCE(c.kind, '') <> 'transfer' THEN 'undecided_use'
    WHEN t.pending = 1 THEN 'pending'
    WHEN ${CURRENCY_FOREIGN} THEN 'currency_foreign'
    WHEN ${CURRENCY_UNVERIFIED} THEN 'currency_unverified'
    WHEN c.kind = 'transfer' THEN 'transfer'
    WHEN c.kind IS NULL THEN 'uncategorized'
    WHEN NOT ${PNL_FLOW} THEN 'flow_type'
    ELSE '' END`;

export type TxnFilter = {
  search?: string;
  uncategorizedOnly?: boolean;
  /** A category id, or 'none' for uncategorized. */
  category?: number | 'none' | null;
  use?: 'business' | 'personal' | 'undecided' | null;
  accountId?: string | null;
  itemId?: string | null;
  /** Only rows counted in profit and loss. */
  reportOnly?: boolean;
  /** Review lists instead of the ledger. */
  review?: 'all' | 'uncategorized' | 'duplicates' | 'decision' | 'transfers' | 'refunds' | 'currency' | 'type' | 'scope' | null;
  /** Ledger only: include rows marked as duplicates. */
  showDuplicates?: boolean;
  sort?: TxnSort;
  descending?: boolean;
  from?: string; // YYYY-MM-DD, inclusive
  to?: string; // YYYY-MM-DD, inclusive
  limit?: number;
};

function filterSql(ctx: ProfileContext, f: TxnFilter) {
  const where: string[] = [profileScope(ctx, f.reportOnly ? 'counted' : f.review ? 'review' : 'ledger')];
  const params: SqlValue[] = [];
  if (f.search?.trim()) {
    where.push("(COALESCE(t.merchant, '') || ' ' || COALESCE(t.description, '')) LIKE ?");
    params.push(`%${f.search.trim()}%`);
  }
  if (f.uncategorizedOnly || f.category === 'none') where.push('t.category_id IS NULL');
  else if (typeof f.category === 'number') {
    where.push('t.category_id = ?');
    params.push(f.category);
  }
  if (f.use) {
    where.push('t.use = ?');
    params.push(f.use);
  }
  if (f.accountId) {
    where.push('t.account_id = ?');
    params.push(f.accountId);
  }
  if (f.itemId) {
    where.push('a.item_id = ?');
    params.push(f.itemId);
  }
  if (f.reportOnly) where.push(INCLUDED);
  if (f.review === 'uncategorized') where.push(NEEDS_CATEGORY);
  else if (f.review === 'duplicates') where.push(`(${DUPLICATE_QUESTION})`);
  else if (f.review === 'decision') where.push(NEEDS_DECISION);
  else if (f.review === 'transfers') where.push(POSSIBLE_TRANSFER);
  else if (f.review === 'refunds') where.push(`(${REFUND_QUESTION})`);
  else if (f.review === 'currency') where.push(CURRENCY_QUESTION);
  else if (f.review === 'type') where.push(`(${TYPE_QUESTION})`);
  else if (f.review === 'scope') where.push(`(${SCOPE_QUESTION})`);
  else if (f.review === 'all') where.push(ANY_QUESTION);
  else if (!f.showDuplicates && !f.reportOnly) where.push(`NOT (${HIDDEN_IN_LEDGER})`);
  if (f.from) {
    where.push('t.date >= ?');
    params.push(f.from);
  }
  if (f.to) {
    where.push('t.date <= ?');
    params.push(f.to);
  }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

const TXN_FROM = `FROM transactions t
       JOIN accounts a ON a.account_id = t.account_id
       JOIN bank_items b ON b.item_id = a.item_id
       LEFT JOIN categories c ON c.id = t.category_id
       ${DUP_JOIN}`;

const TXN_COLUMNS = `t.transaction_id, t.date, t.amount_cents, t.merchant, t.description, t.pending,
            t.account_id, a.name AS account_name, a.mask AS account_mask, a.item_id, b.institution_name,
            t.category_id, t.category_source, t.is_business, t.use, t.use_source, t.currency_code, t.currency_state,
            t.note, t.duplicate_of,
            CASE WHEN ${CONFIRMED_COPY} THEN 1 ELSE 0 END AS duplicate_confirmed,
            ${DUP_STATUS} AS duplicate_status, d.state AS decision_state, d.source AS decision_source, d.other_transaction_id AS decision_other, t.origin,
            ${FLOW_TYPE} AS flow_type, ${FLOW_SOURCE} AS flow_type_source, t.flow_type_confidence,
            CASE WHEN ${TYPE_QUESTION} THEN 1 ELSE 0 END AS type_question, c.kind AS category_kind, c.scope AS category_scope,
            CASE WHEN ${SCOPE_QUESTION} THEN 1 ELSE 0 END AS scope_question,
            CASE WHEN EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed' AND (k.out_id = t.transaction_id OR k.in_id = t.transaction_id)) THEN 1 ELSE 0 END AS in_transfer_pair`;

export function transactions(db: LedgerDb, ctx: ProfileContext, f: TxnFilter = {}): Promise<TxnRow[]> {
  const { sql, params } = filterSql(ctx, f);
  const dir = (f.descending ?? (f.sort === undefined || f.sort === 'date' || f.sort === 'amount')) ? 'DESC' : 'ASC';
  const order = {
    date: `t.date ${dir}`,
    description: `lower(COALESCE(t.merchant, t.description, '')) ${dir}, t.date DESC`,
    // Uncategorized always last.
    category: `c.name IS NULL, lower(c.name) ${dir}, t.date DESC`,
    account: `lower(a.name) ${dir}, a.mask ${dir}, t.date DESC`,
    amount: `t.amount_cents ${dir === 'DESC' ? 'ASC' : 'DESC'}, t.date DESC`, // amount shown is money in, so flip
  }[f.sort ?? 'date'];
  return db.all<TxnRow>(
    `SELECT ${TXN_COLUMNS}
       ${TXN_FROM}
      ${sql}
      ORDER BY ${order}, t.transaction_id LIMIT ?`,
    ...params,
    f.limit ?? 5000,
  );
}

/** How many rows a filter matches, without the display limit. */
export async function transactionCount(db: LedgerDb, ctx: ProfileContext, f: TxnFilter = {}): Promise<number> {
  const { sql, params } = filterSql(ctx, f);
  const r = await db.get<{ n: number }>(`SELECT COUNT(*) AS n ${TXN_FROM} ${sql}`, ...params);
  return r?.n ?? 0;
}

/** Items waiting in Review for a period. Transfers and Refunds count pairs; total counts each row once, even when it has several questions. */
export async function reviewCounts(db: LedgerDb, ctx: ProfileContext, from: string, to: string) {
  const scope = profileScope(ctx, 'review');
  const r = await db.get<Record<string, number | null>>(
    `SELECT SUM(CASE WHEN ${NEEDS_CATEGORY} THEN 1 ELSE 0 END) AS uncategorized,
            SUM(CASE WHEN ${DUPLICATE_QUESTION} THEN 1 ELSE 0 END) AS duplicates,
            SUM(CASE WHEN ${NEEDS_DECISION} THEN 1 ELSE 0 END) AS decision,
            SUM(CASE WHEN ${POSSIBLE_TRANSFER} THEN 1 ELSE 0 END) AS transfers,
            SUM(CASE WHEN ${REFUND_QUESTION} THEN 1 ELSE 0 END) AS refunds,
            SUM(CASE WHEN ${CURRENCY_QUESTION} THEN 1 ELSE 0 END) AS currency,
            SUM(CASE WHEN ${TYPE_QUESTION} THEN 1 ELSE 0 END) AS type,
            SUM(CASE WHEN ${SCOPE_QUESTION} THEN 1 ELSE 0 END) AS scope,
            SUM(CASE WHEN ${ANY_QUESTION} THEN 1 ELSE 0 END) AS total
       ${TXN_FROM} WHERE ${scope} AND t.date >= ? AND t.date <= ?`,
    from,
    to,
  );
  // Transfers and Refunds count pairs, exactly as their lists show them (embre, 1 January 2027).
  const pairs = await db.get<{ transfers: number; refunds: number }>(
    `SELECT (SELECT COUNT(*) FROM transfer_links l WHERE l.status IN ('suggested', 'needs_review')
               AND EXISTS (SELECT 1 ${TXN_FROM} WHERE t.transaction_id IN (l.out_id, l.in_id) AND ${scope} AND t.date >= ? AND t.date <= ?)) AS transfers,
            (SELECT COUNT(*) FROM refund_links l WHERE l.status IN ('suggested', 'needs_review')
               AND EXISTS (SELECT 1 ${TXN_FROM} WHERE t.transaction_id = l.refund_id AND ${scope} AND t.date >= ? AND t.date <= ?)) AS refunds`,
    from, to, from, to);
  const v = (k: string) => r?.[k] ?? 0;
  // 2A.1: rows sent again after a restore that wait for you (pending ones too: they still need an answer).
  const incoming = (await incomingRows(db, ctx)).filter((i) => i.date >= from && i.date <= to).length;
  return {
    uncategorized: v('uncategorized'), duplicates: v('duplicates'), decision: v('decision'),
    transfers: pairs?.transfers ?? 0, refunds: pairs?.refunds ?? 0, currency: v('currency'), type: v('type'), scope: v('scope'),
    incoming, total: v('total') + incoming,
  };
}

/** The row a duplicate repeats, for showing both side by side. */
export async function transactionById(db: LedgerDb, id: string): Promise<TxnRow | null> {
  return db.get<TxnRow>(`SELECT ${TXN_COLUMNS} ${TXN_FROM} WHERE t.transaction_id = ?`, id);
}

/** Dates in the ledger, newest first, for the period picker. */
export async function ledgerMonths(db: LedgerDb, ctx: ProfileContext): Promise<string[]> {
  const rows = await db.all<{ m: string }>(`SELECT DISTINCT substr(t.date, 1, 7) AS m ${TXN_FROM} WHERE ${profileScope(ctx, 'review')} ORDER BY m DESC`);
  return rows.map((r) => r.m);
}

/** iPhone list. Shows duplicates until the iPhone app has a "Not a Duplicate" control. */
export function recentTransactions(db: LedgerDb, ctx: ProfileContext, limit = 100): Promise<TxnRow[]> {
  return transactions(db, ctx, { limit, showDuplicates: true });
}

/** Plaid amounts are positive for money out; show money in as positive. */
export function formatMoney(cents: number): string {
  const sign = cents < 0 ? '-' : '+';
  const dollars = (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sign}$${dollars}`;
}

// ---- bank linking and sync -------------------------------------------------

export async function saveLinkedItem(db: LedgerDb, item_id: string, institution: string | null, institution_id: string | null = null) {
  await db.run('INSERT OR IGNORE INTO bank_items (item_id, institution_name, institution_id) VALUES (?, ?, ?)', item_id, institution, institution_id);
}

/**
 * Gives a Plaid account its permanent ledger account: the same one as another
 * Plaid account with the same persistent_account_id, else a new one (1A.1).
 */
/** Every Plaid account on permanent account `from` moves to `to`; hooks run in the same transaction. Returns who moved. */
async function moveLedgerGroup(db: LedgerDb, from: number, to: number, reversed = false): Promise<string[]> {
  if (from === to) return [];
  const moved = (await db.all<{ account_id: string }>('SELECT account_id FROM accounts WHERE ledger_account_id = ?', from)).map((r) => r.account_id);
  await db.run('UPDATE accounts SET ledger_account_id = ? WHERE ledger_account_id = ?', to, from);
  for (const h of accountMergeHooks) await h(db, { from_ledger_account_id: from, to_ledger_account_id: to, reversed });
  return moved;
}

async function assignLedgerAccount(db: LedgerDb, account_id: string) {
  const row = await db.get<{ ledger_account_id: number | null; persistent_account_id: string | null; name: string }>(
    'SELECT ledger_account_id, persistent_account_id, name FROM accounts WHERE account_id = ?', account_id);
  if (!row) return;
  if (row.ledger_account_id != null) {
    // Plaid may send a persistent id later (or only after an upgrade): join the groups it names.
    if (row.persistent_account_id) {
      const ids = (await db.all<{ id: number }>(
        'SELECT DISTINCT ledger_account_id AS id FROM accounts WHERE persistent_account_id = ? AND ledger_account_id IS NOT NULL ORDER BY 1',
        row.persistent_account_id)).map((r) => r.id);
      // Never over an answer of Different accounts between the groups.
      for (const from of ids.slice(1)) if (!(await differentBetween(db, from, ids[0]))) await moveLedgerGroup(db, from, ids[0]);
    }
    return;
  }
  const same = row.persistent_account_id
    ? await db.get<{ id: number }>(
        'SELECT ledger_account_id AS id FROM accounts WHERE persistent_account_id = ? AND account_id <> ? AND ledger_account_id IS NOT NULL LIMIT 1',
        row.persistent_account_id, account_id)
    : null;
  if (same) {
    await db.run('UPDATE accounts SET ledger_account_id = ? WHERE account_id = ?', same.id, account_id);
    return;
  }
  await db.run('INSERT OR IGNORE INTO ledger_accounts (display_name, origin_account_id) VALUES (?, ?)', row.name, account_id);
  await db.run('UPDATE accounts SET ledger_account_id = (SELECT id FROM ledger_accounts WHERE origin_account_id = ?) WHERE account_id = ?', account_id, account_id);
}

// The app owns the sync cursor. All pages of an update are fetched first and
// then applied with the final cursor in one transaction, so a dropped
// connection or a mid-pagination change never loses or skips transactions.
const MUTATION = 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION';
const MAX_RESTARTS = 3;

async function fetchUpdate(api: Api, item_id: string, startCursor: string | null) {
  for (let attempt = 0; ; attempt++) {
    const pages: SyncResult[] = [];
    let cursor = startCursor;
    try {
      for (;;) {
        const r = await api.sync(item_id, cursor);
        pages.push(r);
        cursor = r.next_cursor;
        if (!r.has_more) return { pages, cursor };
      }
    } catch (e) {
      // Plaid requires restarting the whole loop from the original cursor.
      if (attempt < MAX_RESTARTS && e instanceof Error && e.message.includes(MUTATION)) continue;
      throw e;
    }
  }
}

let writeLock: Promise<unknown> = Promise.resolve();
/** Serializes ledger writes so two syncs never interleave transactions. */
export function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeLock.then(fn, fn);
  writeLock = run.catch(() => undefined);
  return run;
}

/** Inserts a bank row, or updates the bank's own fields on the row already there (never your choices). */
async function upsertBankRow(db: LedgerDb, t: PlaidTransaction, defaults: Map<string, AccountUse>) {
  // A new row takes its account's default use; a known row keeps its use (1B.1).
  const d = defaults.get(t.account_id) ?? 'ask';
  const use: Use = d === 'ask' ? 'undecided' : d;
  const cur = currencyOf(t);
  await db.run(
    `INSERT INTO transactions (transaction_id, account_id, date, amount_cents, merchant, description, pending,
                               plaid_primary, plaid_detailed, use, use_source, is_business,
                               currency_code, currency_state, currency_source, currency_confirmed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'account', ?, ?, ?, 'plaid', datetime('now'))
     ON CONFLICT(transaction_id) DO UPDATE SET date = excluded.date,
       amount_cents = excluded.amount_cents, merchant = excluded.merchant,
       description = excluded.description, pending = excluded.pending,
       plaid_primary = excluded.plaid_primary, plaid_detailed = excluded.plaid_detailed,
       currency_code = CASE WHEN currency_source = 'you' THEN currency_code ELSE excluded.currency_code END,
       currency_state = CASE WHEN currency_source = 'you' THEN currency_state ELSE excluded.currency_state END,
       currency_confirmed_at = CASE WHEN currency_source = 'you' THEN currency_confirmed_at ELSE excluded.currency_confirmed_at END,
       currency_source = CASE WHEN currency_source = 'you' THEN 'you' ELSE 'plaid' END
     WHERE transactions.origin = 'bank'`,
    t.transaction_id, t.account_id, t.date, toCents(t.amount),
    t.merchant_name, t.name, t.pending ? 1 : 0,
    t.personal_finance_category?.primary ?? null, t.personal_finance_category?.detailed ?? null,
    use, use === 'business' ? 1 : 0, cur.code, cur.state,
  );
}

async function hasRow(db: LedgerDb, id: string) {
  return !!(await db.get<{ x: number }>('SELECT 1 AS x FROM transactions WHERE transaction_id = ?', id));
}

/** fromStart re-downloads the bank's whole history (used to fill in Plaid categories for older rows). */
export function syncItem(db: LedgerDb, api: Api, item_id: string, fromStart = false): Promise<number> {
  return serialized(async () => {
    const row = await db.get<{ sync_cursor: string | null }>(
      'SELECT sync_cursor FROM bank_items WHERE item_id = ?',
      item_id,
    );
    const started_at = new Date().toISOString();
    const cursorBefore = fromStart ? null : row?.sync_cursor ?? null;
    const { pages, cursor } = await fetchUpdate(api, item_id, cursorBefore);
    let changes = 0;

    await db.transaction(async () => {
      const upserts = pages.flatMap((r) => [...r.added, ...r.modified]);
      const removed = pages.flatMap((r) => r.removed);
      for (const r of pages) {
        for (const a of r.accounts) {
          await db.run(
            `INSERT INTO accounts (account_id, item_id, name, type, subtype, mask, current_balance_cents, persistent_account_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(account_id) DO UPDATE SET name = excluded.name,
               current_balance_cents = excluded.current_balance_cents,
               persistent_account_id = COALESCE(excluded.persistent_account_id, accounts.persistent_account_id)
             WHERE accounts.source = 'bank'`,
            a.account_id, item_id, a.name, a.type, a.subtype, a.mask,
            a.balances.current == null ? null : toCents(a.balances.current),
            a.persistent_account_id ?? null,
          );
          await assignLedgerAccount(db, a.account_id);
        }
      }
      // F3: the last balance each account was sent this sync, with its source and the bank's own time.
      const latest = new Map<string, PlaidAccount>();
      for (const r of pages) for (const a of r.accounts) latest.set(a.account_id, a);
      for (const a of latest.values()) await recordBalance(db, a, 'transactions_sync');
      const defaults = new Map((await db.all<{ account_id: string; default_use: AccountUse }>(
        'SELECT account_id, default_use FROM accounts WHERE item_id = ?', item_id)).map((a) => [a.account_id, a.default_use]));
      await openRestoreWindows(db);
      const windows = new Map((await db.all<{ account_id: string; until_date: string }>(
        'SELECT account_id, until_date FROM continuity_windows WHERE closed_at IS NULL')).map((w) => [w.account_id, w.until_date]));
      for (const t of upserts) {
        // 2A.1: a bank id already matched to a row in the books updates that row.
        const matched = await matchedOld(db, t.transaction_id);
        if (matched) {
          await upsertBankRow(db, { ...t, transaction_id: matched }, defaults);
          continue;
        }
        if (await hasRow(db, t.transaction_id)) {
          await upsertBankRow(db, t, defaults);
          if (windows.has(t.account_id)) await db.run('INSERT OR IGNORE INTO continuity_seen (transaction_id) VALUES (?)', t.transaction_id);
          continue;
        }
        // A row the books don't have, dated inside an open window, is held until it's matched or you decide.
        // The posted copy of a pending row the books already have is never held: its decisions carry over.
        const until = windows.get(t.account_id);
        const posts = t.pending_transaction_id ? await hasRow(db, (await matchedOld(db, t.pending_transaction_id)) ?? t.pending_transaction_id) : false;
        if (await isIncoming(db, t.transaction_id) || (until && t.date <= until && !posts)) {
          await holdIncoming(db, t);
          continue;
        }
        await upsertBankRow(db, t, defaults);
      }
      // A pending charge that posts comes back with a new id: carry over what
      // you set on the pending one before Plaid's removal deletes it.
      for (const t of upserts) {
        if (!t.pending_transaction_id) continue;
        const from = (await matchedOld(db, t.pending_transaction_id)) ?? t.pending_transaction_id;
        const to = (await matchedOld(db, t.transaction_id)) ?? t.transaction_id;
        if (await hasRow(db, to)) await carryOver(db, from, to);
      }
      for (const t of removed) {
        if (await isIncoming(db, t.transaction_id)) {
          await db.run('DELETE FROM incoming_transactions WHERE transaction_id = ?', t.transaction_id);
          continue;
        }
        // A removal of a matched id removes the row it was matched to (2A.1).
        const matched = await matchedOld(db, t.transaction_id);
        const id = matched ?? t.transaction_id;
        // The copy you kept excluded loses the row it repeated: keep your decision,
        // but show its amount as at risk until you answer again (1A.3a).
        await markOrphaned(db, id);
        await db.run("DELETE FROM transactions WHERE transaction_id = ? AND origin = 'bank'", id);
        if (matched) await db.run('DELETE FROM transaction_matches WHERE new_id = ?', t.transaction_id);
      }
      // Rows are matched only once the bank says its history is complete: before that, a row already in
      // the books may still be on its way with its own id, and a new purchase like it must not take its
      // place (Codex, PR 35). Then nothing more is held for this bank's accounts.
      if (pages[pages.length - 1]?.transactions_update_status === 'HISTORICAL_UPDATE_COMPLETE') {
        await matchIncoming(db);
        await db.run(`UPDATE continuity_windows SET closed_at = datetime('now')
                       WHERE closed_at IS NULL AND account_id IN (SELECT account_id FROM accounts WHERE item_id = ?)`, item_id);
      }
      changes = upserts.length + removed.length;
      await recheckLinks(db);
      await db.run(
        `UPDATE bank_items SET sync_cursor = ?, last_sync_at = datetime('now'), last_success_at = datetime('now'),
           last_error = NULL WHERE item_id = ?`,
        cursor,
        item_id,
      );
      await markDuplicates(db);
      await applyRules(db);
      await applyPlaidCategories(db);
      await findTransfers(db);
      await findRefunds(db);
      await logSync(db, { item_id, started_at, result: 'ok', cursor_before: cursorBefore, cursor_after: cursor,
        history_status: pages[pages.length - 1]?.transactions_update_status ?? null });
    });
    return changes;
  });
}

/**
 * Moves your category (including a blank you chose), business/personal choice,
 * note, duplicate decisions, splits and receipts from one row to another.
 */
async function carryOver(db: LedgerDb, fromId: string, toId: string) {
  const old = await db.get<{ category_id: number | null; category_source: string | null; is_business: number; note: string | null;
    use: Use; use_source: string | null; use_decided_at: string | null;
    currency_code: string | null; currency_state: CurrencyState; currency_source: string | null; currency_confirmed_at: string | null;
    flow_type: FlowType | null; flow_type_source: string | null; flow_type_decided_at: string | null }>(
    `SELECT category_id, category_source, is_business, note, use, use_source, use_decided_at,
            currency_code, currency_state, currency_source, currency_confirmed_at,
            flow_type, flow_type_source, flow_type_decided_at FROM transactions WHERE transaction_id = ?`,
    fromId,
  );
  if (!old || fromId === toId) return;
  // Your choice (source 'you', even a blank) always moves; an automatic one fills only a blank.
  // Use always moves: the posted row is the same purchase (1B.1).
  await db.run(
    `UPDATE transactions SET
       is_business = ?, use = ?, use_source = ?, use_decided_at = ?,
       note = COALESCE(note, ?),
       category_id = CASE WHEN ? = 'you' THEN ? WHEN ? IS NOT NULL AND category_id IS NULL THEN ? ELSE category_id END,
       category_source = CASE WHEN ? = 'you' THEN 'you' WHEN ? IS NOT NULL AND category_id IS NULL THEN ? ELSE category_source END
     WHERE transaction_id = ?`,
    old.use === 'business' ? 1 : 0, old.use, old.use_source, old.use_decided_at, old.note,
    old.category_source, old.category_id, old.category_id, old.category_id,
    old.category_source, old.category_id, old.category_source,
    toId,
  );
  // A type you set follows the row (F1), like the category you chose.
  if (old.flow_type_source === 'you') {
    await db.run("UPDATE transactions SET flow_type = ?, flow_type_source = 'you', flow_type_decided_at = ?, flow_type_confidence = NULL WHERE transaction_id = ?",
      old.flow_type, old.flow_type_decided_at, toId);
  }
  // A decision follows the row, unless the posted row already has its own.
  await db.run(
    `UPDATE duplicate_decisions SET transaction_id = ? WHERE transaction_id = ?
       AND NOT EXISTS (SELECT 1 FROM duplicate_decisions x WHERE x.transaction_id = ? AND x.superseded_at IS NULL)`,
    toId, fromId, toId,
  );
  await db.run('UPDATE duplicate_decisions SET other_transaction_id = ? WHERE other_transaction_id = ?', toId, fromId);
  await db.run('UPDATE transaction_splits SET transaction_id = ? WHERE transaction_id = ?', toId, fromId);
  await db.run('UPDATE receipts SET transaction_id = ? WHERE transaction_id = ?', toId, fromId);
  // A historical review's undo follows the row to its posted id (audit A6).
  await db.run('UPDATE OR IGNORE use_review_rows SET transaction_id = ? WHERE transaction_id = ?', toId, fromId);
  // A currency you confirmed moves too, unless the bank now says otherwise, which asks again.
  if (old.currency_source === 'you') {
    const now = await db.get<{ currency_code: string | null; currency_state: CurrencyState }>(
      'SELECT currency_code, currency_state FROM transactions WHERE transaction_id = ?', toId);
    const agrees = !now || now.currency_state === 'unknown' || now.currency_code == null || now.currency_code === old.currency_code;
    if (agrees) {
      await db.run("UPDATE transactions SET currency_code = ?, currency_state = ?, currency_source = 'you', currency_confirmed_at = ? WHERE transaction_id = ?",
        old.currency_code, old.currency_state, old.currency_confirmed_at, toId);
    } else {
      await db.run("UPDATE transactions SET currency_state = 'unknown', currency_source = NULL, currency_confirmed_at = NULL WHERE transaction_id = ?", toId);
    }
  }
  await db.run('UPDATE OR IGNORE transfer_links SET out_id = ? WHERE out_id = ?', toId, fromId);
  await db.run('UPDATE OR IGNORE transfer_links SET in_id = ? WHERE in_id = ?', toId, fromId);
  await db.run('UPDATE OR IGNORE refund_links SET refund_id = ? WHERE refund_id = ?', toId, fromId);
  await db.run('UPDATE OR IGNORE refund_links SET purchase_id = ? WHERE purchase_id = ?', toId, fromId);
}

/** Plaid's currency for a row: USD, another code, or unknown when it sent none (1B.5). */
function currencyOf(t: PlaidTransaction): { code: string | null; state: CurrencyState } {
  const iso = t.iso_currency_code ?? null;
  const unofficial = t.unofficial_currency_code ?? null;
  if (iso === 'USD') return { code: 'USD', state: 'confirmed_usd' };
  if (iso) return { code: iso, state: 'confirmed_foreign' };
  if (unofficial) return { code: unofficial, state: 'confirmed_foreign' };
  return { code: null, state: 'unknown' };
}

export type SyncSummary = {
  changes: number;
  failed: { item_id: string; institution_name: string | null; message: string }[];
};

/** Syncs one bank and records the outcome on it (shown on Banks). */
export async function syncBank(db: LedgerDb, api: Api, item_id: string): Promise<number> {
  if (item_id === MANUAL_ITEM) throw new Error('Manual accounts are never synced.');
  await db.run("UPDATE bank_items SET last_attempt_at = datetime('now') WHERE item_id = ?", item_id);
  const started_at = new Date().toISOString();
  let n: number;
  try {
    n = await syncItem(db, api, item_id);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await db.run('UPDATE bank_items SET last_error = ? WHERE item_id = ?', message.slice(0, 300), item_id);
    const cur = await db.get<{ sync_cursor: string | null }>('SELECT sync_cursor FROM bank_items WHERE item_id = ?', item_id);
    await logSync(db, { item_id, started_at, result: 'error', cursor_before: cur?.sync_cursor ?? null, cursor_after: null, history_status: null, error: message });
    if (await backfillDue(db, item_id)) await failCurrencyBackfill(db, item_id);
    await serialized(() => refreshCoverage(db));
    throw e;
  }
  await checkCurrency(db, api, item_id);
  await serialized(() => refreshCoverage(db));
  return n;
}

async function backfillDue(db: LedgerDb, item_id: string) {
  const bank = await db.get<{ currency_backfill: string | null }>('SELECT currency_backfill FROM bank_items WHERE item_id = ?', item_id);
  return bank?.currency_backfill === 'pending' || bank?.currency_backfill === 'failed';
}

/**
 * The currency check after the 1B upgrade (1B.5): downloads the bank's full history
 * once and sets each known row's currency from Plaid. Like Auto sort's download it
 * never moves the sync position. If it fails, rows are marked failed (not unknown)
 * and it runs again on the next sync.
 */
async function checkCurrency(db: LedgerDb, api: Api, item_id: string) {
  if (!(await backfillDue(db, item_id))) return;
  try {
    const before = await historySnapshot(db, item_id);
    const { pages } = await withTimeout(fetchUpdate(api, item_id, null), CATEGORY_DOWNLOAD_MS, 'The bank took too long to answer');
    await applyHistory(db, item_id, pages, before);
  } catch {
    await failCurrencyBackfill(db, item_id);
  }
}

/** The re-download failed this time: marked failed (not unknown) and retried next sync. */
async function failCurrencyBackfill(db: LedgerDb, item_id: string) {
  await serialized(() => db.transaction(async () => {
    await db.run(
      `UPDATE transactions SET currency_state = 'backfill_failed'
        WHERE currency_state = 'backfill_pending' AND account_id IN (SELECT account_id FROM accounts WHERE item_id = ?)`, item_id);
    await db.run("UPDATE bank_items SET currency_backfill = 'failed' WHERE item_id = ?", item_id);
  }));
}

/** Syncs every bank. One bank failing doesn't stop the others; each keeps its own cursor. */
export async function syncAll(db: LedgerDb, api: Api): Promise<SyncSummary> {
  const items = await db.all<{ item_id: string; institution_name: string | null }>('SELECT item_id, institution_name FROM bank_items WHERE item_id <> ?', MANUAL_ITEM);
  const summary: SyncSummary = { changes: 0, failed: [] };
  for (const { item_id, institution_name } of items) {
    try {
      summary.changes += await syncBank(db, api, item_id);
    } catch (e) {
      summary.failed.push({ item_id, institution_name, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return summary;
}

// ---- categories ----------------------------------------------------------------

export type CategoryKind = 'income' | 'expense' | 'transfer';
export type CategoryScope = 'business' | 'personal';
export type Flexibility = 'fixed' | 'needed' | 'optional' | 'irregular';
export type Category = {
  id: number; name: string; kind: CategoryKind; tax_line: string | null;
  /** F4: business and personal categories are separate; transfer categories fit either. */
  scope: CategoryScope;
  /** 1 when retired: hidden from pickers and automatic sorting, kept on every row that has it. */
  archived: number;
  /** Personal expense categories only (used by goals). */
  flexibility: Flexibility | null;
  flexibility_source: 'default' | 'you' | null;
  protected_cents: number | null;
};

/** F4: a row takes a category of its own use. Transfer categories fit any row; a row awaiting Business or Personal takes either. */
export function categoryFits(use: Use, c: Pick<Category, 'scope' | 'kind'>): boolean {
  if (c.kind === 'transfer' || use === 'undecided') return true;
  return c.scope === use;
}

/** Starter chart of accounts, mapped to IRS Schedule C lines where one fits. */
export const DEFAULT_CATEGORIES: Pick<Category, 'name' | 'kind' | 'tax_line'>[] = [
  { name: 'Sales / Revenue', kind: 'income', tax_line: 'Line 1' },
  { name: 'Other Income', kind: 'income', tax_line: 'Line 6' },
  { name: 'Advertising', kind: 'expense', tax_line: 'Line 8' },
  { name: 'Car & Truck', kind: 'expense', tax_line: 'Line 9' },
  { name: 'Contract Labor', kind: 'expense', tax_line: 'Line 11' },
  { name: 'Insurance', kind: 'expense', tax_line: 'Line 15' },
  { name: 'Interest & Bank Fees', kind: 'expense', tax_line: 'Line 16b' },
  { name: 'Legal & Professional', kind: 'expense', tax_line: 'Line 17' },
  { name: 'Office Expense', kind: 'expense', tax_line: 'Line 18' },
  { name: 'Rent or Lease', kind: 'expense', tax_line: 'Line 20b' },
  { name: 'Repairs & Maintenance', kind: 'expense', tax_line: 'Line 21' },
  { name: 'Supplies', kind: 'expense', tax_line: 'Line 22' },
  { name: 'Taxes & Licenses', kind: 'expense', tax_line: 'Line 23' },
  { name: 'Travel', kind: 'expense', tax_line: 'Line 24a' },
  { name: 'Meals', kind: 'expense', tax_line: 'Line 24b' },
  { name: 'Utilities', kind: 'expense', tax_line: 'Line 25' },
  { name: 'Wages', kind: 'expense', tax_line: 'Line 26' },
  { name: 'Software & Subscriptions', kind: 'expense', tax_line: 'Line 27a' },
  { name: 'Other Expense', kind: 'expense', tax_line: 'Line 27a' },
  { name: 'Transfer between Accounts', kind: 'transfer', tax_line: null },
  { name: 'Credit Card Payment', kind: 'transfer', tax_line: null },
];

/** Run after SCHEMA on every open (iPhone) or after the safe upgrade (Windows): adds columns older databases lack (a no-op once upgraded), marks duplicates, seeds categories. */
/** Columns that older databases may lack. Windows adds them in ledger version 1 (desktop/src/main/migrations.ts). */
export const LEGACY_COLUMNS: [table: string, column: string, type: string][] = [
  ['transactions', 'plaid_primary', 'TEXT'],
  ['transactions', 'plaid_detailed', 'TEXT'],
  ['transactions', 'duplicate_of', 'TEXT'],
  ['transactions', 'not_duplicate', 'INTEGER NOT NULL DEFAULT 0'],
  ['transactions', 'duplicate_confirmed', 'INTEGER NOT NULL DEFAULT 0'],
  ['transactions', 'category_source', 'TEXT'],
  ['bank_items', 'last_sync_at', 'TEXT'],
  ['bank_items', 'last_error', 'TEXT'],
  // Ledger version 3 (1A). Windows adds these in desktop/src/main/migrations.ts.
  ['bank_items', 'institution_id', 'TEXT'],
  ['bank_items', 'last_attempt_at', 'TEXT'],
  ['bank_items', 'last_success_at', 'TEXT'],
  ['accounts', 'ledger_account_id', 'INTEGER REFERENCES ledger_accounts(id)'],
  ['accounts', 'persistent_account_id', 'TEXT'],
  ['duplicate_decisions', 'decided_key', 'TEXT'],
  ['duplicate_decisions', 'decided_other_key', 'TEXT'],
  // Ledger version 4 (1B).
  ['accounts', 'default_use', "TEXT NOT NULL DEFAULT 'ask' CHECK (default_use IN ('business', 'personal', 'ask'))"],
  ['bank_items', 'currency_backfill', 'TEXT'],
  ['transactions', 'use', "TEXT NOT NULL DEFAULT 'business' CHECK (use IN ('business', 'personal', 'undecided'))"],
  ['transactions', 'use_source', 'TEXT'],
  ['transactions', 'use_decided_at', 'TEXT'],
  ['transactions', 'currency_code', 'TEXT'],
  ['transactions', 'currency_state', "TEXT NOT NULL DEFAULT 'backfill_pending' CHECK (currency_state IN ('confirmed_usd', 'confirmed_foreign', 'unknown', 'backfill_pending', 'backfill_failed'))"],
  ['transactions', 'currency_source', 'TEXT'],
  ['transactions', 'currency_confirmed_at', 'TEXT'],
  // Ledger version 5 (1C).
  ['accounts', 'source', "TEXT NOT NULL DEFAULT 'bank' CHECK (source IN ('bank', 'manual'))"],
  ['accounts', 'kind', 'TEXT'],
  ['accounts', 'currency_code', 'TEXT'],
  ['accounts', 'opening_balance_cents', 'INTEGER'],
  ['accounts', 'opening_balance_date', 'TEXT'],
  ['accounts', 'opening_balance_source', 'TEXT'],
  ['accounts', 'created_at', 'TEXT'],
  ['transactions', 'origin', "TEXT NOT NULL DEFAULT 'bank' CHECK (origin IN ('bank', 'manual'))"],
  ['transactions', 'entry_key', 'TEXT'],
  ['transactions', 'flow_type', "TEXT CHECK (flow_type IN ('earned_income', 'refund', 'spending', 'interest_fees', 'debt_principal', 'financing_in', 'transfer', 'owner_draw', 'undetermined'))"],
  ['transactions', 'flow_type_source', 'TEXT'],
  ['transactions', 'flow_type_decided_at', 'TEXT'],
  ['transactions', 'flow_type_confidence', "TEXT CHECK (flow_type_confidence IN ('consistent', 'uncertain'))"],
];

/**
 * iPhone only (Windows runs the frozen migration in desktop/src/main/migrations.ts):
 * the version 3 data changes, once. Each Plaid account gets its own permanent
 * account; bank freshness starts from the last sync; decisions from before 0.9
 * become legacy decisions without inventing a counterpart (1A.3).
 */
async function upgradeToVersion3(db: LedgerDb) {
  const v = await db.get<{ user_version: number }>('PRAGMA user_version');
  if ((v?.user_version ?? 0) >= 3) return;
  await db.transaction(async () => {
    await db.run('INSERT OR IGNORE INTO ledger_accounts (display_name, origin_account_id) SELECT name, account_id FROM accounts WHERE ledger_account_id IS NULL');
    await db.run('UPDATE accounts SET ledger_account_id = (SELECT id FROM ledger_accounts WHERE origin_account_id = accounts.account_id) WHERE ledger_account_id IS NULL');
    await db.run('UPDATE bank_items SET last_success_at = last_sync_at WHERE last_success_at IS NULL');
    await db.run(
      `INSERT INTO duplicate_decisions (transaction_id, other_transaction_id, verdict, state, decided_at, decided_amount_cents, decided_description, source)
       SELECT transaction_id, NULL, 'both_real', 'active', NULL, amount_cents, description, 'legacy'
         FROM transactions t WHERE not_duplicate = 1
          AND NOT EXISTS (SELECT 1 FROM duplicate_decisions d WHERE d.transaction_id = t.transaction_id AND d.superseded_at IS NULL)`);
    await db.run(
      `INSERT INTO duplicate_decisions (transaction_id, other_transaction_id, verdict, state, decided_at, decided_amount_cents, decided_description, source)
       SELECT transaction_id, duplicate_of, 'copy', 'active', NULL, amount_cents, description, 'legacy'
         FROM transactions t WHERE duplicate_confirmed = 1 AND duplicate_of IS NOT NULL AND not_duplicate = 0
          AND NOT EXISTS (SELECT 1 FROM duplicate_decisions d WHERE d.transaction_id = t.transaction_id AND d.superseded_at IS NULL)`);
    await db.run(
      `UPDATE duplicate_decisions SET
         decided_other_amount_cents = (SELECT amount_cents FROM transactions o WHERE o.transaction_id = duplicate_decisions.other_transaction_id),
         decided_other_description = (SELECT description FROM transactions o WHERE o.transaction_id = duplicate_decisions.other_transaction_id)
        WHERE other_transaction_id IS NOT NULL AND decided_other_amount_cents IS NULL`);
    await db.run(`UPDATE duplicate_decisions SET decided_key = ${KEY_OF('duplicate_decisions.transaction_id')},
                    decided_other_key = ${KEY_OF('duplicate_decisions.other_transaction_id')} WHERE decided_key IS NULL`);
    await db.exec('PRAGMA user_version = 3');
  });
}

/**
 * Ledger version 4 (1B) on iPhone. Windows runs the frozen copy in desktop/src/main/migrations.ts.
 * Use comes from is_business with source legacy; existing accounts default to Business so reports
 * don't move; rows wait for the currency check; what was reported before is kept as reference figures.
 */
export const REFERENCE_V3_SQL = `
INSERT OR IGNORE INTO report_reference (period, income_cents, expense_cents, net_cents, app_version)
SELECT p, SUM(inc), SUM(exp), SUM(inc) - SUM(exp), '0.9.0 or earlier' FROM (
  SELECT substr(t.date, 1, 7) AS p, CASE WHEN c.kind = 'income' THEN -t.amount_cents ELSE 0 END AS inc,
         CASE WHEN c.kind = 'expense' THEN t.amount_cents ELSE 0 END AS exp
    FROM transactions t JOIN categories c ON c.id = t.category_id
    LEFT JOIN duplicate_decisions d ON d.transaction_id = t.transaction_id AND d.superseded_at IS NULL
   WHERE t.is_business = 1 AND t.pending = 0 AND c.kind IN ('income', 'expense')
     AND ((COALESCE(d.verdict, '') = '' AND t.duplicate_of IS NULL) OR COALESCE(d.verdict, '') = 'both_real')
  UNION ALL
  SELECT substr(t.date, 1, 4), CASE WHEN c.kind = 'income' THEN -t.amount_cents ELSE 0 END,
         CASE WHEN c.kind = 'expense' THEN t.amount_cents ELSE 0 END
    FROM transactions t JOIN categories c ON c.id = t.category_id
    LEFT JOIN duplicate_decisions d ON d.transaction_id = t.transaction_id AND d.superseded_at IS NULL
   WHERE t.is_business = 1 AND t.pending = 0 AND c.kind IN ('income', 'expense')
     AND ((COALESCE(d.verdict, '') = '' AND t.duplicate_of IS NULL) OR COALESCE(d.verdict, '') = 'both_real')
) GROUP BY p`;

export const ASSESSMENT_V3_SQL = `
INSERT OR IGNORE INTO currency_assessment (year, item_id, institution_name, linked, rows, income_cents, expense_cents)
SELECT substr(t.date, 1, 4), b.item_id, b.institution_name,
       CASE WHEN COALESCE(b.last_error, '') LIKE '%unknown item%' THEN 0 ELSE 1 END, COUNT(*),
       SUM(CASE WHEN c.kind = 'income' AND t.is_business = 1 AND t.pending = 0 THEN -t.amount_cents ELSE 0 END),
       SUM(CASE WHEN c.kind = 'expense' AND t.is_business = 1 AND t.pending = 0 THEN t.amount_cents ELSE 0 END)
  FROM transactions t JOIN accounts a ON a.account_id = t.account_id JOIN bank_items b ON b.item_id = a.item_id
  LEFT JOIN categories c ON c.id = t.category_id
 GROUP BY substr(t.date, 1, 4), b.item_id`;

async function upgradeToVersion4(db: LedgerDb) {
  const v = await db.get<{ user_version: number }>('PRAGMA user_version');
  if ((v?.user_version ?? 0) >= 4) return;
  await db.transaction(async () => {
    await db.run(REFERENCE_V3_SQL);
    await db.run(ASSESSMENT_V3_SQL);
    await db.run("UPDATE transactions SET use = CASE WHEN is_business = 1 THEN 'business' ELSE 'personal' END, use_source = 'legacy'");
    await db.run("UPDATE transactions SET currency_state = 'backfill_pending', currency_code = NULL, currency_source = NULL");
    await db.run("UPDATE accounts SET default_use = 'business'");
    await db.run("UPDATE bank_items SET currency_backfill = 'pending'");
    await db.run(TRANSFER_SUGGEST_SQL);
    await db.exec('PRAGMA user_version = 4');
  });
}

/** iPhone only: version 5 (1C) adds the entry-key index. No existing row changes. The local item is written with the first manual account. */
async function upgradeToVersion5(db: LedgerDb) {
  await db.exec(MANUAL_INDEXES);
  const v = await db.get<{ user_version: number }>('PRAGMA user_version');
  if ((v?.user_version ?? 0) >= 5) return;
  await db.exec('PRAGMA user_version = 5');
}

/** F4: the personal set, added in ledger version 6. Unreviewed, each is treated as Needed but flexible with its whole baseline protected. */
export const PERSONAL_CATEGORIES: { name: string; kind: 'income' | 'expense' }[] = [
  { name: 'Housing', kind: 'expense' }, { name: 'Home Utilities', kind: 'expense' }, { name: 'Groceries', kind: 'expense' },
  { name: 'Household Essentials', kind: 'expense' }, { name: 'Dining Out', kind: 'expense' }, { name: 'Transport', kind: 'expense' },
  { name: 'Personal Insurance', kind: 'expense' }, { name: 'Health', kind: 'expense' }, { name: 'Education and Childcare', kind: 'expense' },
  { name: 'Subscriptions', kind: 'expense' }, { name: 'Shopping', kind: 'expense' }, { name: 'Entertainment', kind: 'expense' },
  { name: 'Personal Care', kind: 'expense' }, { name: 'Gifts and Giving', kind: 'expense' }, { name: 'Debt Payments (Principal)', kind: 'expense' },
  { name: 'Interest and Fees', kind: 'expense' }, { name: 'Taxes and Reserves', kind: 'expense' }, { name: 'Irregular and Annual Expenses', kind: 'expense' },
  { name: 'Other Personal', kind: 'expense' }, { name: 'Personal Income', kind: 'income' },
];

/** A legacy row's type is uncertain when Plaid disagrees, or a bank row has no saved code (before 0.4.0). A manual entry is yours. */
export const LEGACY_UNCERTAIN = `((plaid_primary IS NULL AND origin = 'bank') OR ${plaidDisagrees('')})`;

/** Ledger version 6 (F1 to F4) on existing rows: keeps every P&L result and claims nothing more. Shared by the iPhone upgrade; Windows has a frozen copy. */
export const FOUNDATIONS_V6_SQL = [
  `UPDATE transactions SET flow_type = 'transfer', flow_type_source = 'legacy'
     WHERE category_id IN (SELECT id FROM categories WHERE kind = 'transfer')
       AND EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed' AND transactions.transaction_id IN (k.out_id, k.in_id))`,
  `UPDATE transactions SET flow_type = CASE (SELECT kind FROM categories c WHERE c.id = transactions.category_id) WHEN 'income' THEN 'earned_income' ELSE 'spending' END,
       flow_type_source = 'legacy', flow_type_confidence = CASE WHEN ${LEGACY_UNCERTAIN} THEN 'uncertain' ELSE 'consistent' END
     WHERE category_id IN (SELECT id FROM categories WHERE kind IN ('income', 'expense'))`,
  `UPDATE transactions SET category_source = 'legacy'
     WHERE use = 'personal' AND category_id IN (SELECT id FROM categories WHERE scope = 'business' AND kind IN ('income', 'expense'))`,
];

export const CATEGORIES_V6_REBUILD = `
CREATE TABLE categories_v6 (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  name                TEXT NOT NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('income', 'expense', 'transfer')),
  tax_line            TEXT,
  scope               TEXT NOT NULL DEFAULT 'business' CHECK (scope IN ('business', 'personal')),
  archived            INTEGER NOT NULL DEFAULT 0,
  flexibility         TEXT CHECK (flexibility IN ('fixed', 'needed', 'optional', 'irregular')),
  flexibility_source  TEXT CHECK (flexibility_source IN ('default', 'you')),
  protected_cents     INTEGER
);
INSERT INTO categories_v6 (id, name, kind, tax_line) SELECT id, name, kind, tax_line FROM categories;
DROP TABLE categories;
ALTER TABLE categories_v6 RENAME TO categories;`;

export const CATEGORY_INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_category_scope_name ON categories(scope, name);`;

/** iPhone only: version 6 (F1 to F4). The categories table is rebuilt once to move uniqueness to (scope, name). */
async function upgradeToVersion6(db: LedgerDb) {
  const v = await db.get<{ user_version: number }>('PRAGMA user_version');
  if ((v?.user_version ?? 0) >= 6) {
    await db.exec(CATEGORY_INDEXES);
    return;
  }
  // SQLite's table rebuild: foreign keys off around the transaction, foreign_key_check inside it.
  await db.exec('PRAGMA foreign_keys = OFF');
  try {
  await db.transaction(async () => {
    const cols = await db.all<{ name: string }>('PRAGMA table_info(categories)');
    if (!cols.some((c) => c.name === 'scope')) await db.exec(CATEGORIES_V6_REBUILD);
    const broken = await db.all('PRAGMA foreign_key_check');
    if (broken.length) throw new Error(`The category upgrade left ${broken.length} broken references.`);
    await db.exec(CATEGORY_INDEXES);
    for (const c of PERSONAL_CATEGORIES)
      await db.run("INSERT OR IGNORE INTO categories (name, kind, scope, flexibility, flexibility_source) VALUES (?, ?, 'personal', ?, ?)",
        c.name, c.kind, c.kind === 'expense' ? 'needed' : null, c.kind === 'expense' ? 'default' : null);
    for (const q of FOUNDATIONS_V6_SQL) await db.run(q);
    await db.exec('PRAGMA user_version = 6');
  });
  } finally {
    await db.exec('PRAGMA foreign_keys = ON');
  }
}

/** iPhone only: version 7 (profiles). New tables and the Master profile; no existing row changes. */
async function upgradeToVersion7(db: LedgerDb) {
  await db.transaction(async () => {
    await db.exec(SCHEMA_V7_TABLES);
    await db.run(MASTER_SQL);
    const v = await db.get<{ user_version: number }>('PRAGMA user_version');
    if ((v?.user_version ?? 0) < 7) await db.exec('PRAGMA user_version = 7');
  });
}

/** iPhone only: version 8 (2A.1 continuity). New tables only; no existing row changes. */
async function upgradeToVersion8(db: LedgerDb) {
  await db.transaction(async () => {
    await db.exec(SCHEMA_V8_TABLES);
    const v = await db.get<{ user_version: number }>('PRAGMA user_version');
    if ((v?.user_version ?? 0) < 8) await db.exec('PRAGMA user_version = 8');
  });
}

/** Ledger version 9: the starter category names in title case (embre, 2 January 2027). A category you renamed keeps its name. */
export const CATEGORY_NAMES_V9: [from: string, to: string][] = [
  ['Sales / revenue', 'Sales / Revenue'],
  ['Other income', 'Other Income'],
  ['Car & truck', 'Car & Truck'],
  ['Contract labor', 'Contract Labor'],
  ['Interest & bank fees', 'Interest & Bank Fees'],
  ['Legal & professional', 'Legal & Professional'],
  ['Office expense', 'Office Expense'],
  ['Rent or lease', 'Rent or Lease'],
  ['Repairs & maintenance', 'Repairs & Maintenance'],
  ['Taxes & licenses', 'Taxes & Licenses'],
  ['Software & subscriptions', 'Software & Subscriptions'],
  ['Other expense', 'Other Expense'],
  ['Transfer between accounts', 'Transfer between Accounts'],
  ['Credit card payment', 'Credit Card Payment'],
  ['Home utilities', 'Home Utilities'],
  ['Household essentials', 'Household Essentials'],
  ['Dining out', 'Dining Out'],
  ['Personal insurance', 'Personal Insurance'],
  ['Education and childcare', 'Education and Childcare'],
  ['Personal care', 'Personal Care'],
  ['Gifts and giving', 'Gifts and Giving'],
  ['Debt payments (principal)', 'Debt Payments (Principal)'],
  ['Interest and fees', 'Interest and Fees'],
  ['Taxes and reserves', 'Taxes and Reserves'],
  ['Irregular and annual expenses', 'Irregular and Annual Expenses'],
  ['Other personal', 'Other Personal'],
  ['Personal income', 'Personal Income'],
];
export const CATEGORY_NAMES_V9_SQL = CATEGORY_NAMES_V9.map(([from, to]) =>
  `UPDATE categories SET name = '${to.replace(/'/g, "''")}' WHERE name = '${from.replace(/'/g, "''")}'
     AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.scope IS categories.scope AND c.name = '${to.replace(/'/g, "''")}')`);

const V9_NEW = new Map(CATEGORY_NAMES_V9);
const V9_OLD = new Map(CATEGORY_NAMES_V9.map(([from, to]) => [to, from]));
/** A category's starter name as Foxrain now writes it, also for books not yet upgraded to version 9. */
export function starterName(name: string): string {
  return V9_NEW.get(name) ?? name;
}
/** Both spellings of a starter name, for looking it up in books before or after version 9. */
function starterSpellings(name: string): [string, string] {
  return [name, V9_OLD.get(name) ?? name];
}

/** iPhone only: version 9 (title-case starter category names). Renames only; no other row changes. */
async function upgradeToVersion9(db: LedgerDb) {
  await db.transaction(async () => {
    const v = await db.get<{ user_version: number }>('PRAGMA user_version');
    if ((v?.user_version ?? 0) >= 9) return;
    for (const q of CATEGORY_NAMES_V9_SQL) await db.exec(q);
    await db.exec('PRAGMA user_version = 9');
  });
}

export const MANUAL_INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_txn_entry_key ON transactions(entry_key) WHERE entry_key IS NOT NULL;`;

export async function prepareLedger(db: LedgerDb) {
  for (const [table, column, type] of LEGACY_COLUMNS) {
    const cols = await db.all<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!cols.some((c) => c.name === column)) await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  await upgradeToVersion3(db);
  await upgradeToVersion4(db);
  await upgradeToVersion5(db);
  await upgradeToVersion6(db);
  await upgradeToVersion7(db);
  await upgradeToVersion8(db);
  await upgradeToVersion9(db);
  await markDuplicates(db);
  await findTransfers(db);
  await findRefunds(db);
  await db.run("DELETE FROM ledger_meta WHERE key = 'rebuild_suggestions'");
  await seedCategories(db);
}

/**
 * Windows, after a verified upgrade, on the first writable open: rebuilds what the
 * matcher suggests (duplicate_of) so the first report matches the one after a sync.
 * Your decisions are never changed. Runs once; the upgrade sets the flag.
 */
export function rebuildSuggestions(db: LedgerDb): Promise<boolean> {
  return serialized(async () => {
    const f = await db.get<{ value: string }>("SELECT value FROM ledger_meta WHERE key = 'rebuild_suggestions'");
    if (!f) return false;
    await db.transaction(async () => {
      await markDuplicates(db);
      await findTransfers(db);
      await findRefunds(db);
      await db.run("DELETE FROM ledger_meta WHERE key = 'rebuild_suggestions'");
    });
    return true;
  });
}

export async function seedCategories(db: LedgerDb) {
  const row = await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM categories WHERE scope = 'business'");
  if (row && row.n > 0) return;
  for (const c of DEFAULT_CATEGORIES) {
    await db.run('INSERT INTO categories (name, kind, tax_line) VALUES (?, ?, ?)', c.name, c.kind, c.tax_line);
  }
}

export function categories(db: LedgerDb): Promise<Category[]> {
  return db.all<Category>(
    `SELECT id, name, kind, tax_line, scope, archived, flexibility, flexibility_source, protected_cents FROM categories
      ORDER BY CASE scope WHEN 'business' THEN 0 ELSE 1 END, CASE kind WHEN 'income' THEN 0 WHEN 'expense' THEN 1 ELSE 2 END, name`,
  );
}

async function checkCategoryName(db: LedgerDb, name: string, scope: CategoryScope, except: number | null) {
  const clean = name.trim();
  if (!clean) throw new Error('Category name is empty.');
  const same = await db.get<{ id: number }>('SELECT id FROM categories WHERE scope = ? AND name = ? AND id IS NOT ?', scope, clean, except);
  if (same) throw new Error(`There’s already a ${scope} category called ${clean}.`);
  return clean;
}

export async function addCategory(db: LedgerDb, name: string, kind: CategoryKind, scope: CategoryScope = 'business') {
  const clean = await checkCategoryName(db, name, scope, null);
  // A new personal expense category starts on the cautious default (F4).
  const flex = scope === 'personal' && kind === 'expense';
  await db.run('INSERT INTO categories (name, kind, scope, flexibility, flexibility_source) VALUES (?, ?, ?, ?, ?)',
    clean, kind, scope, flex ? 'needed' : null, flex ? 'default' : null);
}

/** F4: renaming keeps the id, so every row, rule and plan keeps it. */
/** Foxrain files confirmed transfers under this category by name, so it can't be renamed or archived. */
const FIXED_CATEGORY_TEXT = 'Foxrain uses this category for transfers, so it can’t be renamed or archived.';
export async function renameCategory(db: LedgerDb, id: number, name: string) {
  const c = await db.get<{ scope: CategoryScope; name: string }>('SELECT scope, name FROM categories WHERE id = ?', id);
  if (!c) throw new Error('That category is gone.');
  if (starterName(c.name) === TRANSFER_CATEGORY && name.trim() !== c.name) throw new Error(FIXED_CATEGORY_TEXT);
  await db.run('UPDATE categories SET name = ? WHERE id = ?', await checkCategoryName(db, name, c.scope, id), id);
}

/** F4: a used category is archived: hidden from pickers and automatic sorting, kept on its rows. */
export async function setCategoryArchived(db: LedgerDb, id: number, archived: boolean) {
  const c = await db.get<{ name: string }>('SELECT name FROM categories WHERE id = ?', id);
  if (archived && c && starterName(c.name) === TRANSFER_CATEGORY) throw new Error(FIXED_CATEGORY_TEXT);
  await db.run('UPDATE categories SET archived = ? WHERE id = ?', archived ? 1 : 0, id);
}

/** How many rows, rules and splits use a category. */
export async function categoryUse(db: LedgerDb, id: number): Promise<number> {
  const r = await db.get<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM transactions WHERE category_id = ?) + (SELECT COUNT(*) FROM rules WHERE category_id = ?)
          + (SELECT COUNT(*) FROM transaction_splits WHERE category_id = ?)
          + (SELECT COUNT(*) FROM transfer_links WHERE out_prev_category_id = ? OR in_prev_category_id = ?)
          + (SELECT COUNT(*) FROM refund_links WHERE prev_category_id = ?) AS n`, id, id, id, id, id, id);
  return r?.n ?? 0;
}

/** Deletes a category nothing uses. One that's used can only be archived (F4). */
export async function deleteCategory(db: LedgerDb, id: number) {
  if ((await categoryUse(db, id)) > 0) throw new Error('This category is in use. Archive it instead.');
  await db.run('DELETE FROM categories WHERE id = ?', id);
}

/** F4: your flexibility for a personal expense category, and the amount a month never suggested for cutting. */
export async function setCategoryFlexibility(db: LedgerDb, id: number, flexibility: Flexibility, protected_cents: number) {
  const c = await db.get<{ scope: CategoryScope; kind: CategoryKind }>('SELECT scope, kind FROM categories WHERE id = ?', id);
  if (!c || c.scope !== 'personal' || c.kind !== 'expense') throw new Error('Flexibility is for personal spending categories.');
  if (!['fixed', 'needed', 'optional', 'irregular'].includes(flexibility)) throw new Error('Unknown flexibility.');
  if (!Number.isSafeInteger(protected_cents) || protected_cents < 0) throw new Error('Enter the protected amount in dollars and cents.');
  await db.run("UPDATE categories SET flexibility = ?, flexibility_source = 'you', protected_cents = ? WHERE id = ?", flexibility, protected_cents, id);
}

/**
 * F4 for goals: what may be suggested for cutting from a month's spending in a category.
 * Until you confirm it, a category is Needed but flexible with its whole baseline protected, so nothing.
 * Fixed spending is never cut; otherwise only what's above the protected amount.
 */
export function cuttableCents(c: Pick<Category, 'scope' | 'kind' | 'flexibility' | 'flexibility_source' | 'protected_cents'>, spent_cents: number): number {
  if (c.scope !== 'personal' || c.kind !== 'expense' || c.flexibility_source !== 'you') return 0;
  if (c.flexibility === 'fixed' || spent_cents <= 0) return 0;
  return Math.max(0, spent_cents - (c.protected_cents ?? 0));
}


/** Your category choice. Choosing Uncategorized (null) is a decision too: rules and Auto sort leave it blank. */
export async function setCategory(db: LedgerDb, transaction_id: string, category_id: number | null) {
  await db.transaction(async () => {
    const before = await db.get<{ kind: CategoryKind | null; use: Use }>(
      'SELECT c.kind, t.use FROM transactions t LEFT JOIN categories c ON c.id = t.category_id WHERE t.transaction_id = ?', transaction_id);
    if (category_id != null && before) {
      const next = await db.get<{ scope: CategoryScope; kind: CategoryKind }>('SELECT scope, kind FROM categories WHERE id = ?', category_id);
      if (!next) throw new Error('That category is gone.');
      if (!categoryFits(before.use, next)) {
        throw new Error(next.scope === 'business' ? 'That’s a business category. This transaction is personal.' : 'That’s a personal category. This transaction is business.');
      }
    }
    // A side of a confirmed transfer you recategorize reopens the pair: the other side gets
    // back its earlier category and the pair waits in Review (audit A2).
    const pair = await db.get<{ id: number; out_id: string; in_id: string; out_prev_category_id: number | null; out_prev_category_source: string | null;
      in_prev_category_id: number | null; in_prev_category_source: string | null }>(
      "SELECT * FROM transfer_links WHERE status = 'confirmed' AND (out_id = ? OR in_id = ?)", transaction_id, transaction_id);
    if (pair) {
      await restoreTransferCategories(db, pair);
      await db.run(
        `UPDATE transfer_links SET status = 'needs_review', out_prev_category_id = NULL, out_prev_category_source = NULL,
           in_prev_category_id = NULL, in_prev_category_source = NULL WHERE id = ?`, pair.id);
    }
    await db.run(
      "UPDATE transactions SET category_id = ?, category_source = 'you' WHERE transaction_id = ?",
      category_id,
      transaction_id,
    );
    await releaseFlowTypeAfterCategory(db, transaction_id, before?.kind ?? null, category_id);
    // Your category answers any open transfer or refund question about this row.
    await db.run("DELETE FROM transfer_links WHERE status IN ('suggested', 'needs_review') AND (out_id = ? OR in_id = ?) AND id IS NOT ?",
      transaction_id, transaction_id, pair?.id ?? null);
    await db.run("DELETE FROM refund_links WHERE status IN ('suggested', 'needs_review') AND refund_id = ?", transaction_id);
  });
}

/**
 * F1: a type kept from before F1 belonged to the old category, so a new category releases it.
 * A type you chose stays, unless the category's kind changes (income, expense or transfer).
 */
async function releaseFlowTypeAfterCategory(db: LedgerDb, transaction_id: string, oldKind: CategoryKind | null, category_id: number | null) {
  const next = category_id == null ? null : await db.get<{ kind: CategoryKind }>('SELECT kind FROM categories WHERE id = ?', category_id);
  const kindChanged = (next?.kind ?? null) !== oldKind;
  await db.run(
    `UPDATE transactions SET flow_type = NULL, flow_type_source = NULL, flow_type_decided_at = NULL, flow_type_confidence = NULL
      WHERE transaction_id = ? AND (flow_type_source = 'legacy' OR (flow_type_source = 'you' AND ?))`,
    transaction_id, kindChanged ? 1 : 0);
}

/** F4: the nearest category of the other scope, by name, for Review's suggestion. Never applied for you. */
export const SCOPE_SUGGESTIONS: Record<string, string> = {
  // business → personal
  'Meals': 'Dining Out', 'Travel': 'Transport', 'Car & Truck': 'Transport', 'Insurance': 'Personal Insurance',
  'Interest & Bank Fees': 'Interest and Fees', 'Rent or Lease': 'Housing', 'Utilities': 'Home Utilities', 'Taxes & Licenses': 'Taxes and Reserves',
  'Software & Subscriptions': 'Subscriptions', 'Supplies': 'Household Essentials', 'Repairs & Maintenance': 'Housing',
  'Sales / Revenue': 'Personal Income', 'Other Income': 'Personal Income',
  // personal → business
  'Dining Out': 'Meals', 'Transport': 'Travel', 'Personal Insurance': 'Insurance', 'Interest and Fees': 'Interest & Bank Fees',
  'Housing': 'Rent or Lease', 'Home Utilities': 'Utilities', 'Taxes and Reserves': 'Taxes & Licenses', 'Subscriptions': 'Software & Subscriptions',
  'Household Essentials': 'Supplies', 'Personal Income': 'Other Income',
};
/** The suggested category for a row in Review's list, or the catch-all of its use and kind. */
export function scopeSuggestion(row: Pick<TxnRow, 'use' | 'category_id'>, cats: Category[]): Category | null {
  const cur = cats.find((c) => c.id === row.category_id);
  if (!cur || row.use === 'undecided') return null;
  const live = cats.filter((c) => c.scope === row.use && c.kind === cur.kind && !c.archived);
  const named = SCOPE_SUGGESTIONS[starterName(cur.name)];
  const fallback = row.use === 'personal' ? (cur.kind === 'income' ? 'Personal Income' : 'Other Personal') : cur.kind === 'income' ? 'Other Income' : 'Other Expense';
  return live.find((c) => starterName(c.name) === named) ?? live.find((c) => starterName(c.name) === fallback) ?? null;
}

/** Which types fit a row: money in or money out, and whether it's a transfer. */
const FLOW_FITS: Record<FlowType, (amount_cents: number, transferish: boolean) => boolean> = {
  earned_income: (a) => a < 0,
  refund: (a) => a < 0,
  financing_in: (a) => a < 0,
  spending: (a) => a > 0,
  interest_fees: (a) => a > 0,
  debt_principal: (a) => a > 0,
  transfer: () => true,
  owner_draw: (_a, t) => t,
  undetermined: () => true,
};

export const FLOW_LABELS: Record<FlowType, string> = {
  earned_income: 'Earned Income',
  refund: 'Refund',
  spending: 'Spending',
  interest_fees: 'Interest and Fees',
  debt_principal: 'Loan Principal',
  financing_in: 'Loan or Credit Received',
  transfer: 'Transfer between Your Accounts',
  owner_draw: 'Owner Draw',
  undetermined: 'Not Known',
};

/**
 * F1: sets a row's type yourself ("Confirm Type", or the Type menu). null hands it back to
 * Foxrain, which works it out from pairing and the category. Refuses a type that doesn't fit
 * the money's direction, and an owner draw on a row that isn't a transfer.
 */
/** The category kind a type counted in the P&L needs (earned income in an income category, and so on). */
const KIND_FOR_TYPE: Partial<Record<FlowType, CategoryKind>> = { earned_income: 'income', refund: 'expense', spending: 'expense', interest_fees: 'expense' };
export async function setFlowType(db: LedgerDb, transaction_id: string, type: FlowType | null, now: Date = new Date()) {
  if (type === null) {
    await db.run(
      'UPDATE transactions SET flow_type = NULL, flow_type_source = NULL, flow_type_decided_at = NULL, flow_type_confidence = NULL WHERE transaction_id = ?',
      transaction_id);
    return;
  }
  if (!FLOW_TYPES.includes(type)) throw new Error('Unknown type.');
  const row = await db.get<{ amount_cents: number; kind: CategoryKind | null; paired: number }>(
    `SELECT t.amount_cents, c.kind,
            EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed' AND (k.out_id = t.transaction_id OR k.in_id = t.transaction_id)) AS paired
       FROM transactions t LEFT JOIN categories c ON c.id = t.category_id WHERE t.transaction_id = ?`, transaction_id);
  if (!row) throw new Error('That transaction is gone.');
  const transferish = row.kind === 'transfer' || row.paired === 1;
  if (!FLOW_FITS[type](row.amount_cents, transferish)) {
    throw new Error(type === 'owner_draw' ? 'An owner draw has to be a transfer.' : row.amount_cents < 0 ? 'That type is for money going out.' : 'That type is for money coming in.');
  }
  // The P&L takes a counted row's effect from its category's kind, so a counted type has to agree with it.
  const needs = KIND_FOR_TYPE[type];
  if (needs && row.kind && row.kind !== 'transfer' && row.kind !== needs) {
    throw new Error(needs === 'income' ? 'That type needs an income category.' : 'That type needs an expense category.');
  }
  await db.run(
    "UPDATE transactions SET flow_type = ?, flow_type_source = 'you', flow_type_decided_at = ?, flow_type_confidence = NULL WHERE transaction_id = ?",
    type, now.toISOString(), transaction_id);
}

/** "Let Rules and Auto Sort Choose": hands a category back to the rules, which fill it now if one matches. */
export async function releaseCategory(db: LedgerDb, transaction_id: string) {
  await db.transaction(async () => {
    const before = await db.get<{ kind: CategoryKind | null }>(
      'SELECT c.kind FROM transactions t LEFT JOIN categories c ON c.id = t.category_id WHERE t.transaction_id = ?', transaction_id);
    await db.run('UPDATE transactions SET category_id = NULL, category_source = NULL WHERE transaction_id = ?', transaction_id);
    await releaseFlowTypeAfterCategory(db, transaction_id, before?.kind ?? null, null);
    await writeRulePlan(db, await planRules(db));
  });
}

/** Business transactions count in reports; personal ones are kept but left out. */
export function setBusiness(db: LedgerDb, transaction_id: string, isBusiness: boolean) {
  return setUse(db, transaction_id, isBusiness ? 'business' : 'personal');
}

/** Your answer for one row: Business, Personal or Needs a decision (1B.1). */
export async function setUse(db: LedgerDb, transaction_id: string, use: Use) {
  await db.run(
    "UPDATE transactions SET use = ?, is_business = ?, use_source = 'you', use_decided_at = datetime('now') WHERE transaction_id = ?",
    use, use === 'business' ? 1 : 0, transaction_id);
}

export async function setNote(db: LedgerDb, transaction_id: string, note: string) {
  await db.run('UPDATE transactions SET note = ? WHERE transaction_id = ?', note.trim() || null, transaction_id);
}

// ---- manual accounts and entries (1C) ------------------------------------------

export type ManualAccountKind = 'cash' | 'bank' | 'card';
export type ManualAccountInput = {
  name: string;
  kind: ManualAccountKind;
  /** ISO code; only set when the account is added. Default USD. */
  currency_code?: string;
  /** Money in the account at the start of opening_balance_date. It is a starting position, never income. */
  opening_balance_cents?: number | null;
  opening_balance_date?: string | null;
  default_use?: AccountUse;
};
export type ManualAccount = {
  account_id: string; name: string; kind: ManualAccountKind; currency_code: string;
  opening_balance_cents: number | null; opening_balance_date: string | null; default_use: AccountUse;
  /** Opening balance plus money in, less money out, from the opening date on. Null without an opening balance. */
  balance_cents: number | null;
  transactions: number;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar date in YYYY-MM-DD: 2027-13-01 and 2027-02-30 are refused (Codex review on #25). */
const isDate = (d: string | null | undefined): d is string => {
  if (!d || !DATE_RE.test(d)) return false;
  const [y, m, day] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, day));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === day;
};
const newId = async (db: LedgerDb) => `manual-${(await db.get<{ id: string }>('SELECT lower(hex(randomblob(16))) AS id'))!.id}`;

function checkAccountInput(a: ManualAccountInput) {
  if (!a.name.trim()) throw new Error('Account name is empty.');
  if (!['cash', 'bank', 'card'].includes(a.kind)) throw new Error('Choose cash, bank or card.');
  if (a.opening_balance_cents != null && !Number.isSafeInteger(a.opening_balance_cents)) throw new Error('Opening balance is not an amount.');
  if (a.opening_balance_cents != null && !isDate(a.opening_balance_date))
    throw new Error('An opening balance needs its date.');
}

/** A local account with no bank link. It is never synced or sent to the server. */
export async function addManualAccount(db: LedgerDb, a: ManualAccountInput): Promise<string> {
  checkAccountInput(a);
  const code = (a.currency_code ?? 'USD').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new Error('Currency must be a 3-letter code, such as USD.');
  const id = await newId(db);
  await db.transaction(async () => {
    await db.run("INSERT OR IGNORE INTO bank_items (item_id, institution_name) VALUES ('manual', NULL)");
    await db.run(
      `INSERT INTO accounts (account_id, item_id, name, type, source, kind, currency_code, default_use,
                             opening_balance_cents, opening_balance_date, opening_balance_source, created_at)
       VALUES (?, 'manual', ?, ?, 'manual', ?, ?, ?, ?, ?, ?, datetime('now'))`,
      id, a.name.trim(), a.kind === 'card' ? 'credit' : 'depository', a.kind, code, a.default_use ?? 'ask',
      a.opening_balance_cents ?? null, a.opening_balance_cents == null ? null : (a.opening_balance_date ?? null),
      a.opening_balance_cents == null ? null : 'you');
    await assignLedgerAccount(db, id);
  });
  return id;
}

/** Name, kind and opening balance of a manual account. The currency stays as it was added. */
export async function updateManualAccount(db: LedgerDb, account_id: string, a: ManualAccountInput) {
  checkAccountInput(a);
  if (!(await db.get("SELECT 1 AS x FROM accounts WHERE account_id = ? AND source = 'manual'", account_id)))
    throw new Error('Manual account not found.');
  await db.run(
    `UPDATE accounts SET name = ?, kind = ?, type = ?, opening_balance_cents = ?, opening_balance_date = ?, opening_balance_source = ?
      WHERE account_id = ? AND source = 'manual'`,
    a.name.trim(), a.kind, a.kind === 'card' ? 'credit' : 'depository', a.opening_balance_cents ?? null,
    a.opening_balance_cents == null ? null : (a.opening_balance_date ?? null), a.opening_balance_cents == null ? null : 'you', account_id);
  if (a.default_use) await db.run('UPDATE accounts SET default_use = ? WHERE account_id = ?', a.default_use, account_id);
}

/** Only an account with no entries can be removed, so no history is lost. */
export function removeManualAccount(db: LedgerDb, account_id: string): Promise<void> {
  // One write, under the write lock: the empty check is part of the delete, so an entry saved
  // meanwhile can never be removed with the account (audit C4).
  return serialized(() => db.transaction(async () => {
    if (!(await db.get("SELECT 1 AS x FROM accounts WHERE account_id = ? AND source = 'manual'", account_id)))
      throw new Error('Manual account not found.');
    await db.run(`DELETE FROM accounts WHERE account_id = ? AND source = 'manual'
                    AND NOT EXISTS (SELECT 1 FROM transactions WHERE account_id = ?)`, account_id, account_id);
    if (await db.get('SELECT 1 AS x FROM accounts WHERE account_id = ?', account_id)) throw new Error('Delete this account’s entries first.');
  }));
}

export function manualAccounts(db: LedgerDb): Promise<ManualAccount[]> {
  return db.all<ManualAccount>(
    `SELECT a.account_id, a.name, a.kind, a.currency_code, a.opening_balance_cents, a.opening_balance_date, a.default_use,
            CASE WHEN a.opening_balance_cents IS NULL THEN NULL ELSE a.opening_balance_cents -
              COALESCE((SELECT SUM(t.amount_cents) FROM transactions t WHERE t.account_id = a.account_id AND t.date >= a.opening_balance_date), 0) END
              AS balance_cents,
            (SELECT COUNT(*) FROM transactions t WHERE t.account_id = a.account_id) AS transactions
       FROM accounts a WHERE a.source = 'manual' ORDER BY a.name`);
}

export type ManualEntryInput = {
  /** Made once when the form opens; saving the same form twice adds one entry. */
  entry_key: string;
  account_id: string;
  date: string;
  /** Always positive; direction says which way the money went. */
  amount_cents: number;
  direction: 'in' | 'out';
  description: string;
  category_id?: number | null;
  /** Default: the account's default (Ask gives Needs a decision). */
  use?: Use;
  note?: string | null;
  /** A transfer to or from another manual account: that account gets the other side, and the pair is confirmed. */
  transfer_account_id?: string | null;
};

function checkEntry(e: Pick<ManualEntryInput, 'date' | 'amount_cents' | 'direction' | 'description'>) {
  if (!isDate(e.date)) throw new Error('Enter a real date, as YYYY-MM-DD.');
  if (!Number.isSafeInteger(e.amount_cents) || e.amount_cents <= 0) throw new Error('Amount must be more than 0.');
  if (e.direction !== 'in' && e.direction !== 'out') throw new Error('Choose money in or money out.');
  if (!e.description.trim()) throw new Error('Description is empty.');
}

async function manualAccount(db: LedgerDb, account_id: string) {
  const a = await db.get<{ currency_code: string | null; default_use: AccountUse }>(
    "SELECT currency_code, default_use FROM accounts WHERE account_id = ? AND source = 'manual'", account_id);
  if (!a) throw new Error('Entries can only be added to a manual account.');
  return a;
}

async function insertEntry(db: LedgerDb, key: string, account_id: string, e: ManualEntryInput, signed: number,
  category_id: number | null, category_source: string | null): Promise<string> {
  const a = await manualAccount(db, account_id);
  const use: Use = e.use ?? (a.default_use === 'ask' ? 'undecided' : a.default_use);
  if (category_id != null) {
    const c = await db.get<{ scope: CategoryScope; kind: CategoryKind }>('SELECT scope, kind FROM categories WHERE id = ?', category_id);
    if (!c) throw new Error('That category is gone.');
    if (!categoryFits(use, c)) throw new Error(c.scope === 'business' ? 'That’s a business category. This entry is personal.' : 'That’s a personal category. This entry is business.');
  }
  const code = a.currency_code ?? 'USD';
  const id = await newId(db);
  await db.run(
    `INSERT INTO transactions (transaction_id, account_id, date, amount_cents, merchant, description, pending,
                               category_id, category_source, use, use_source, use_decided_at, is_business, note,
                               currency_code, currency_state, currency_source, currency_confirmed_at, origin, entry_key)
     VALUES (?, ?, ?, ?, NULL, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'you', datetime('now'), 'manual', ?)`,
    id, account_id, e.date, signed, e.description.trim(), category_id, category_source,
    use, e.use ? 'you' : 'account', e.use ? new Date().toISOString() : null, use === 'business' ? 1 : 0, e.note?.trim() || null,
    code, code === 'USD' ? 'confirmed_usd' : 'confirmed_foreign', key);
  return id;
}

/**
 * Adds an entry you typed: income, a purchase, a deposit, a withdrawal or a transfer.
 * Repeating a save with the same entry_key returns the first entry and adds nothing.
 */
export function addManualEntry(db: LedgerDb, e: ManualEntryInput): Promise<string> {
  return serialized(async () => {
    checkEntry(e);
    if (!e.entry_key) throw new Error('Entry key is missing.');
    const seen = await db.get<{ transaction_id: string }>('SELECT transaction_id FROM transactions WHERE entry_key = ?', e.entry_key);
    if (seen) {
      // A transfer saved before 0.12.1 could stop between its rows and its confirmation (audit C3).
      // A retry finishes it if it still matches; otherwise the pair waits in Review.
      const open = await db.get<{ id: number }>(
        "SELECT id FROM transfer_links WHERE status = 'suggested' AND evidence = 'entered' AND ? IN (out_id, in_id)", seen.transaction_id);
      if (open) await db.transaction(() => decideTransferIn(db, open.id, 'confirm')).catch(() => undefined);
      return seen.transaction_id;
    }
    const signed = e.direction === 'out' ? e.amount_cents : -e.amount_cents;
    let transfer = false;
    let id = '';
    await db.transaction(async () => {
      if (e.transfer_account_id) {
        if (e.transfer_account_id === e.account_id) throw new Error('Choose a different account for the other side.');
        const [from, to] = [await manualAccount(db, e.account_id), await manualAccount(db, e.transfer_account_id)];
        if ((from.currency_code ?? 'USD') !== (to.currency_code ?? 'USD'))
          throw new Error('A transfer needs both accounts in the same currency.');
        const cat = await db.get<{ id: number }>('SELECT id FROM categories WHERE name IN (?, ?)', ...starterSpellings(TRANSFER_CATEGORY));
        if (!cat) throw new Error(`The category "${TRANSFER_CATEGORY}" is missing.`);
        const mine = await insertEntry(db, e.entry_key, e.account_id, e, signed, null, null);
        const other = await insertEntry(db, `${e.entry_key}:other`, e.transfer_account_id, { ...e, note: null }, -signed, null, null);
        const [out_id, in_id] = signed > 0 ? [mine, other] : [other, mine];
        await db.run("INSERT INTO transfer_links (out_id, in_id, status, evidence) VALUES (?, ?, 'suggested', 'entered')", out_id, in_id);
        const linkId = (await db.get<{ id: number }>('SELECT id FROM transfer_links WHERE out_id = ? AND in_id = ?', out_id, in_id))!.id;
        // Confirmed in the same transaction: both rows and the pair are saved together, or nothing is.
        await decideTransferIn(db, linkId, 'confirm');
        transfer = true;
        id = mine;
        return;
      }
      const cat = e.category_id ?? null;
      id = await insertEntry(db, e.entry_key, e.account_id, e, signed, cat, cat == null ? null : 'you');
    });
    if (!transfer) {
      await writeRulePlan(db, await planRules(db));
      await findTransfers(db);
      await findRefunds(db);
    }
    return id;
  });
}

/** A correction to an entry you typed. Bank rows can't be edited this way. */
export function updateManualEntry(db: LedgerDb, transaction_id: string,
  e: Pick<ManualEntryInput, 'date' | 'amount_cents' | 'direction' | 'description'>): Promise<void> {
  return serialized(async () => {
    checkEntry(e);
    if (!(await db.get("SELECT 1 AS x FROM transactions WHERE transaction_id = ? AND origin = 'manual'", transaction_id)))
      throw new Error('Only entries you added can be changed.');
    // The edit and the recheck of any pair it's in are one transaction (audit C3).
    await db.transaction(async () => {
      await db.run(
        'UPDATE transactions SET date = ?, amount_cents = ?, description = ? WHERE transaction_id = ?',
        e.date, e.direction === 'out' ? e.amount_cents : -e.amount_cents, e.description.trim(), transaction_id);
      await recheckLinks(db);
    });
    await findTransfers(db);
    await findRefunds(db);
  });
}

/** Deletes an entry you typed, with its splits and receipts. A transfer it was part of goes back to Review. */
export function deleteManualEntry(db: LedgerDb, transaction_id: string): Promise<void> {
  return serialized(() => db.transaction(async () => {
    const row = await db.get<{ origin: string }>('SELECT origin FROM transactions WHERE transaction_id = ?', transaction_id);
    if (row?.origin !== 'manual') throw new Error('Only entries you added can be deleted.');
    await db.run('DELETE FROM transaction_splits WHERE transaction_id = ?', transaction_id);
    await db.run('DELETE FROM receipts WHERE transaction_id = ?', transaction_id);
    await db.run('DELETE FROM transactions WHERE transaction_id = ?', transaction_id);
    await recheckLinks(db);
    // Suggestions for the deleted row go. A pair it was confirmed in stays in Review while the other
    // side is still in your books, and goes once both sides are gone (audit C2).
    await db.run("DELETE FROM transfer_links WHERE status IN ('suggested', 'rejected') AND (out_id = ? OR in_id = ?)", transaction_id, transaction_id);
    await db.run(`DELETE FROM transfer_links WHERE status = 'needs_review' AND (out_id = ? OR in_id = ?)
                    AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.transaction_id IN (transfer_links.out_id, transfer_links.in_id))`,
      transaction_id, transaction_id);
    await db.run("DELETE FROM refund_links WHERE status IN ('suggested', 'rejected') AND (refund_id = ? OR purchase_id = ?)", transaction_id, transaction_id);
    await db.run(`DELETE FROM refund_links WHERE status = 'needs_review' AND (refund_id = ? OR purchase_id = ?)
                    AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.transaction_id IN (refund_links.refund_id, refund_links.purchase_id))`,
      transaction_id, transaction_id);
  }));
}

// ---- auto-categorize rules ----------------------------------------------------

// A rule matches when its text appears (case ignored) in the transaction's
// merchant or description. match_field is stored for later use; today both
// fields are always searched. Higher priority wins, then the newest rule.
//
// Preview and apply run the same function, planRules (1A.5).

export type Rule = { id: number; match_text: string; category_id: number; category_name: string; priority: number };

export function rules(db: LedgerDb): Promise<Rule[]> {
  return db.all<Rule>(
    `SELECT r.id, r.match_text, r.category_id, c.name AS category_name, r.priority
       FROM rules r JOIN categories c ON c.id = r.category_id
      ORDER BY r.priority DESC, r.id DESC`,
  );
}

/**
 * Rows the rules and Auto sort may fill: blank, not a blank you chose, and not a
 * copy you confirmed. Over transactions t with DUP_JOIN.
 */
const AUTO_ELIGIBLE = "t.category_id IS NULL AND COALESCE(t.category_source, '') <> 'you' AND COALESCE(d.verdict, '') <> 'copy'";

/** One row the rules engine would fill. winning_rule_id is null for a proposed rule that isn't saved yet. */
export type RulePlanEntry = { transaction_id: string; winning_rule_id: number | null; category_id: number };

/** SQLite's lower() only folds ASCII; match it exactly. */
const asciiLower = (v: string) => v.replace(/[A-Z]/g, (ch) => ch.toLowerCase());

/**
 * What the rules would set, highest priority first, then the newest rule. With
 * extraRule, a proposed rule is added in memory as the newest at priority 0.
 * Returns also the rows the proposed rule matches but another rule wins.
 */
export async function planRules(
  db: LedgerDb,
  opts: { extraRule?: { match_text: string; category_id: number | null }; only?: Set<string> } = {},
): Promise<{ plan: RulePlanEntry[]; extraLost: string[] }> {
  const saved = await db.all<{ id: number; match_text: string; category_id: number; priority: number; scope: CategoryScope; kind: CategoryKind; archived: number }>(
    `SELECT r.id, r.match_text, r.category_id, r.priority, c.scope, c.kind, c.archived FROM rules r JOIN categories c ON c.id = r.category_id
      ORDER BY r.priority DESC, r.id DESC`);
  type R = { id: number | null; text: string; category_id: number | null; priority: number; cat: Pick<Category, 'scope' | 'kind'> | null; archived: boolean };
  const list: R[] = saved.map((x) => ({ id: x.id, text: asciiLower(x.match_text), category_id: x.category_id, priority: x.priority, cat: x, archived: x.archived === 1 }));
  const extraText = opts.extraRule?.match_text.trim();
  if (extraText) {
    const ec = opts.extraRule!.category_id;
    const cat = ec == null || ec < 0 ? null : await db.get<{ scope: CategoryScope; kind: CategoryKind; archived: number }>('SELECT scope, kind, archived FROM categories WHERE id = ?', ec);
    // An archived category fills nothing, for a proposed rule as for a saved one.
    const extra: R = { id: null, text: asciiLower(extraText), category_id: ec, priority: 0, cat, archived: cat?.archived === 1 };
    // Newest at its priority: before every saved rule of the same or lower priority.
    const at = list.findIndex((x) => x.priority <= 0);
    list.splice(at < 0 ? list.length : at, 0, extra);
  }
  const rows = await db.all<{ transaction_id: string; text: string; use: Use }>(
    `SELECT t.transaction_id, COALESCE(t.merchant, '') || ' ' || COALESCE(t.description, '') AS text, t.use
       FROM transactions t ${DUP_JOIN} WHERE ${AUTO_ELIGIBLE} ORDER BY t.transaction_id`);
  const plan: RulePlanEntry[] = [];
  const extraLost: string[] = [];
  for (const row of rows) {
    if (opts.only && !opts.only.has(row.transaction_id)) continue;
    const text = asciiLower(row.text);
    // F4: a rule never crosses scopes or fills in an archived category; the next rule that fits can.
    const matches = list.filter((x) => x.text && text.includes(x.text) && !x.archived && (!x.cat || categoryFits(row.use, x.cat)));
    if (!matches.length) continue;
    const win = matches[0];
    if (win.id === null && win.category_id == null) continue;
    if (win.id !== null && matches.some((x) => x.id === null)) extraLost.push(row.transaction_id);
    plan.push({ transaction_id: row.transaction_id, winning_rule_id: win.id, category_id: win.category_id as number });
  }
  return { plan, extraLost };
}

/** Writes exactly what planRules returned. Call inside a transaction. */
async function writeRulePlan(db: LedgerDb, r: { plan: RulePlanEntry[] }): Promise<number> {
  for (const e of r.plan) {
    await db.run(
      "UPDATE transactions SET category_id = ?, category_source = 'rule' WHERE transaction_id = ? AND category_id IS NULL",
      e.category_id, e.transaction_id);
  }
  return r.plan.length;
}

/** Adds a rule and applies the rules to every eligible blank. Returns how many it categorized. */
export async function addRule(db: LedgerDb, match_text: string, category_id: number): Promise<number> {
  const text = match_text.trim();
  if (!text) throw new Error('Rule text is empty.');
  let n = 0;
  await db.transaction(async () => {
    await db.run("INSERT INTO rules (match_field, match_text, category_id) VALUES ('merchant', ?, ?)", text, category_id);
    n = await writeRulePlan(db, await planRules(db));
  });
  return n;
}

export async function deleteRule(db: LedgerDb, id: number) {
  await db.run('DELETE FROM rules WHERE id = ?', id);
}

/** Categorizes eligible blanks from the rules. Never overrides a choice already made. Runs inside the caller's transaction. */
export async function applyRules(db: LedgerDb, only?: Set<string>): Promise<number> {
  return writeRulePlan(db, await planRules(db, { only }));
}

export type RulePreview = {
  /** Rows the new rule would fill. */
  wins: number;
  /** Rows it matches that a higher-priority rule fills instead. */
  lostToOtherRules: number;
  /** Of wins, rows outside the profile the preview was made in (rules apply in every profile). */
  outsideProfile: number;
  /** Exactly what adding it would write (for the parity test). */
  plan: RulePlanEntry[];
  /**
   * What this preview showed: the profile and its membership version, the rule, and each row
   * it fills with its category. saveRule writes only if the books still give the same token.
   */
  token: string;
};

const EMPTY_PREVIEW: RulePreview = { wins: 0, lostToOtherRules: 0, outsideProfile: 0, plan: [], token: '' };

/** What adding a rule would do, computed by the same engine that applies it. */
export async function rulePreview(
  db: LedgerDb, ctx: ProfileContext, match_text: string, category_id: number | null = null, except_id: string | null = null,
): Promise<RulePreview> {
  if (!match_text.trim()) return EMPTY_PREVIEW;
  const r = await planRules(db, { extraRule: { match_text, category_id: category_id ?? -1 } });
  // except_id: the row being edited in the transaction dialog, which gets its category from the dialog.
  const mine = r.plan.filter((e) => e.winning_rule_id === null && e.transaction_id !== except_id);
  // P3: rules apply in every profile; the preview says how many of its rows are outside this one.
  const inside = ctx.kind === 'master' ? null : new Set((await db.all<{ id: string }>(
    `SELECT t.transaction_id AS id ${TXN_FROM} WHERE ${profileScope(ctx, 'review')} AND t.transaction_id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(mine.map((e) => e.transaction_id)))).map((x) => x.id));
  // Each row with its category and whether it is outside this profile: a change to any of them needs a new confirmation.
  const token = JSON.stringify({
    p: ctx.profile_id, v: ctx.version, t: match_text.trim(), c: category_id ?? null, x: except_id,
    e: mine.map((e) => [e.transaction_id, e.category_id, inside && !inside.has(e.transaction_id) ? 1 : 0]),
  });
  return { wins: mine.length, lostToOtherRules: r.extraLost.length, outsideProfile: inside ? mine.filter((e) => !inside.has(e.transaction_id)).length : 0, plan: r.plan, token };
}

export type RuleSave = { saved: true; changed: number } | { saved: false; preview: RulePreview };

/**
 * Adds a rule from a preview the user saw (P3). The rule itself applies everywhere from now
 * on, but the change made now is exactly the previewed rows. Inside one write transaction the
 * preview is computed again for the same profile; if the profile's accounts, the matching rows
 * or their categories changed, nothing is written and the new preview comes back instead.
 */
export async function saveRule(
  db: LedgerDb, ctx: ProfileContext, match_text: string, category_id: number, token: string, except_id: string | null = null,
): Promise<RuleSave> {
  const text = match_text.trim();
  if (!text) throw new Error('Rule text is empty.');
  let out: RuleSave = { saved: false, preview: EMPTY_PREVIEW };
  await db.transaction(async () => {
    const now = await rulePreview(db, await profileContext(db, ctx.profile_id), text, category_id, except_id);
    const target = await db.get<{ archived: number }>('SELECT archived FROM categories WHERE id = ?', category_id);
    if (!target || target.archived === 1) throw new Error('That category is archived. Pick another one.');
    if (!token || now.token !== token) {
      out = { saved: false, preview: now };
      return;
    }
    await db.run("INSERT INTO rules (match_field, match_text, category_id) VALUES ('merchant', ?, ?)", text, category_id);
    const shown = new Set((JSON.parse(token).e as [string, number][]).map(([id]) => id));
    out = { saved: true, changed: await writeRulePlan(db, { plan: now.plan.filter((e) => e.winning_rule_id === null && shown.has(e.transaction_id)) }) };
  });
  return out;
}

// ---- duplicates ----------------------------------------------------------------

/**
 * The matcher. Marks rows that repeat another row on the same account: the same
 * permanent ledger account (1A.1), date, amount, merchant, description and
 * pending state. One copy is kept (a row you confirmed as a copy is never the
 * keeper; then the one already kept; then the one imported first); the others
 * point at it with duplicate_of. Rows you said are real are left out of matching.
 *
 * duplicate_of is only the matcher's suggestion. Your decisions live in
 * duplicate_decisions and are never cleared here: a decided row that no longer
 * matches its counterpart becomes needs_review (1A.3).
 */
export async function markDuplicates(db: LedgerDb): Promise<number> {
  await db.run(
    `WITH ranked AS (
       SELECT t.transaction_id,
              FIRST_VALUE(t.transaction_id) OVER w AS keep,
              ROW_NUMBER() OVER w AS n
         FROM transactions t
         JOIN accounts a ON a.account_id = t.account_id
         ${DUP_JOIN}
        WHERE COALESCE(d.verdict, '') <> 'both_real' AND t.origin = 'bank'
       WINDOW w AS (
         PARTITION BY COALESCE(a.ledger_account_id, -1), CASE WHEN a.ledger_account_id IS NULL THEN a.account_id END,
                      t.date, t.amount_cents, COALESCE(t.merchant, ''), COALESCE(t.description, ''), t.pending,
                      COALESCE(t.currency_code, ''), t.currency_state
         ORDER BY COALESCE(d.verdict, '') = 'copy', t.duplicate_of IS NOT NULL, t.rowid)
     )
     UPDATE transactions
        SET duplicate_of = (SELECT CASE WHEN n > 1 THEN keep END FROM ranked WHERE ranked.transaction_id = transactions.transaction_id)
      WHERE origin = 'bank'`,
  );
  // A copy you confirmed whose pair has changed: keep the decision, ask again.
  await db.run(
    `UPDATE duplicate_decisions SET state = 'needs_review'
      WHERE superseded_at IS NULL AND verdict = 'copy' AND state = 'active' AND other_transaction_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM transactions t JOIN transactions o ON o.transaction_id = duplicate_decisions.other_transaction_id
           WHERE t.transaction_id = duplicate_decisions.transaction_id
             AND (t.amount_cents IS NOT duplicate_decisions.decided_amount_cents
                  OR COALESCE(t.description, '') <> COALESCE(duplicate_decisions.decided_description, '')
                  OR o.amount_cents IS NOT duplicate_decisions.decided_other_amount_cents
                  OR COALESCE(o.description, '') <> COALESCE(duplicate_decisions.decided_other_description, '')
                  -- date, merchant and pending too (audit of 1A, finding 2)
                  OR ${KEY_OF('t.transaction_id')} IS NOT COALESCE(duplicate_decisions.decided_key, ${KEY_OF('t.transaction_id')})
                  OR ${KEY_OF('o.transaction_id')} IS NOT COALESCE(duplicate_decisions.decided_other_key, ${KEY_OF('o.transaction_id')})
                  -- the matcher's currency condition: a currency-only correction asks again (audit B1)
                  OR ${SAME_DUP_CURRENCY('t', 'o')} = 0))`,
  );
  const r = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM transactions t ${DUP_JOIN} WHERE ${POSSIBLE}`);
  return r?.n ?? 0;
}

/** The bank removed a row: copies you confirmed against it keep your decision but become orphaned (1A.3a). */
async function markOrphaned(db: LedgerDb, removedId: string) {
  await db.run(
    `UPDATE duplicate_decisions SET state = 'orphaned'
      WHERE superseded_at IS NULL AND verdict = 'copy' AND other_transaction_id = ?`,
    removedId,
  );
}

export type DuplicateAction =
  /** It's a copy: counted out. */
  | 'confirm'
  /** Both are real: counted, and never matched again. Also "Keep Both Charges" and "Count This One". */
  | 'keep'
  /** Back to Review: your current decision is deleted and the matcher's suggestion shows again. */
  | 'reopen'
  /** Orphaned copy only: keep it excluded. */
  | 'exclude';

/**
 * Your call on a duplicate. Each answer is a new decision with source 'you';
 * the previous one is kept as history (superseded), never edited. Back to Review
 * deletes the current decision explicitly (1A.3).
 */
export function decideDuplicate(db: LedgerDb, transaction_id: string, action: DuplicateAction): Promise<void> {
  return serialized(() => db.transaction(async () => {
    const t = await db.get<{ duplicate_of: string | null; amount_cents: number; description: string | null }>(
      'SELECT duplicate_of, amount_cents, description FROM transactions WHERE transaction_id = ?', transaction_id);
    if (!t) return;
    const prev = await db.get<{ other_transaction_id: string | null }>(
      'SELECT other_transaction_id FROM duplicate_decisions WHERE transaction_id = ? AND superseded_at IS NULL', transaction_id);
    if (action === 'reopen') {
      await db.run('DELETE FROM duplicate_decisions WHERE transaction_id = ? AND superseded_at IS NULL', transaction_id);
    } else {
      // A decision keeps the row it was made against while that row exists; it never switches silently to a new suggestion.
      const prevOther = prev?.other_transaction_id
        && (await db.get<{ n: number }>('SELECT 1 AS n FROM transactions WHERE transaction_id = ?', prev.other_transaction_id))
        ? prev.other_transaction_id : null;
      const other = action === 'exclude' ? null : prevOther ?? t.duplicate_of ?? null;
      if (action === 'confirm' && !other) throw new Error('This row isn’t a possible duplicate.');
      // Checked before anything is replaced: a copy must be in the same currency (0.12.1 follow-up, B1).
      if (action === 'confirm' && !(await db.get(
        `SELECT 1 AS x FROM transactions t JOIN transactions o ON o.transaction_id = ? WHERE t.transaction_id = ? AND ${SAME_DUP_CURRENCY('t', 'o')}`,
        other, transaction_id)))
        throw new Error('These charges are in different currencies, so one can’t be a copy of the other. Keep both charges, or wait for the bank to correct the currency.');
      await db.run("UPDATE duplicate_decisions SET superseded_at = datetime('now') WHERE transaction_id = ? AND superseded_at IS NULL", transaction_id);
      await db.run(
        `INSERT INTO duplicate_decisions (transaction_id, other_transaction_id, verdict, state, decided_at, decided_amount_cents, decided_description,
                                          decided_other_amount_cents, decided_other_description, decided_key, decided_other_key, source)
         VALUES (?, ?, ?, 'active', datetime('now'), ?, ?,
                 (SELECT amount_cents FROM transactions WHERE transaction_id = ?), (SELECT description FROM transactions WHERE transaction_id = ?),
                 ${KEY_OF('?')}, ${KEY_OF('?')}, 'you')`,
        transaction_id, other, action === 'keep' ? 'both_real' : 'copy', t.amount_cents, t.description, other, other, transaction_id, other);
    }
    await markDuplicates(db);
  }));
}

/** Copies you confirmed, for Preferences (to undo one). */
export function confirmedDuplicates(db: LedgerDb, ctx: ProfileContext): Promise<TxnRow[]> {
  return db.all<TxnRow>(`SELECT ${TXN_COLUMNS} ${TXN_FROM} WHERE ${CONFIRMED_COPY} AND ${profileScope(ctx, 'review')} ORDER BY t.date DESC`);
}

/** Rows left out as duplicates: possible, confirmed and orphaned. */
export function duplicateCount(db: LedgerDb, ctx: ProfileContext): Promise<number> {
  return db.get<{ n: number }>(`SELECT COUNT(*) AS n ${TXN_FROM} WHERE NOT ${REAL} AND ${profileScope(ctx, 'review')}`).then((r) => r?.n ?? 0);
}

/** "Not a Duplicate" keeps both; false sends it back to Review. */
export async function setNotDuplicate(db: LedgerDb, transaction_id: string, notDuplicate: boolean) {
  await decideDuplicate(db, transaction_id, notDuplicate ? 'keep' : 'reopen');
}

/** Legacy decisions (made before this release), for Review's optional "confirm each" list. */
export function legacyDecisions(db: LedgerDb, ctx: ProfileContext): Promise<TxnRow[]> {
  return db.all<TxnRow>(`SELECT ${TXN_COLUMNS} ${TXN_FROM} WHERE d.source = 'legacy' AND ${profileScope(ctx, 'review')} ORDER BY t.date DESC`);
}

/** Rows that match this one on the same account today: the possible counterparts for a decision. */
export function duplicateCandidates(db: LedgerDb, transaction_id: string): Promise<TxnRow[]> {
  return db.all<TxnRow>(
    `SELECT ${TXN_COLUMNS} ${TXN_FROM}
       JOIN transactions s ON s.transaction_id = ?
       JOIN accounts sa ON sa.account_id = s.account_id
      WHERE t.transaction_id <> s.transaction_id
        AND COALESCE(a.ledger_account_id, a.account_id) = COALESCE(sa.ledger_account_id, sa.account_id)
        AND t.date = s.date AND t.amount_cents = s.amount_cents AND t.pending = s.pending
        AND COALESCE(t.merchant, '') = COALESCE(s.merchant, '') AND COALESCE(t.description, '') = COALESCE(s.description, '')
        AND ${SAME_DUP_CURRENCY('t', 's')} AND t.origin = 'bank' AND s.origin = 'bank'
      ORDER BY t.rowid`,
    transaction_id,
  );
}

/** Confirms a legacy decision, attaching it to a specific pair (or to none). Same verdict, source 'you'. */
export function confirmLegacyDecision(db: LedgerDb, transaction_id: string, other_transaction_id: string | null): Promise<void> {
  return serialized(() => db.transaction(async () => {
    const d = await db.get<{ verdict: string }>(
      "SELECT verdict FROM duplicate_decisions WHERE transaction_id = ? AND superseded_at IS NULL AND source = 'legacy'", transaction_id);
    const t = await db.get<{ amount_cents: number; description: string | null }>(
      'SELECT amount_cents, description FROM transactions WHERE transaction_id = ?', transaction_id);
    if (!d || !t) return;
    // The pair you pick is checked again when it's saved, with the picker's rules (audit B2).
    if (other_transaction_id != null && !(await duplicateCandidates(db, transaction_id)).some((c) => c.transaction_id === other_transaction_id))
      throw new Error('That transaction can’t be a copy of this one.');
    await db.run("UPDATE duplicate_decisions SET superseded_at = datetime('now') WHERE transaction_id = ? AND superseded_at IS NULL", transaction_id);
    await db.run(
      `INSERT INTO duplicate_decisions (transaction_id, other_transaction_id, verdict, state, decided_at, decided_amount_cents, decided_description,
                                        decided_other_amount_cents, decided_other_description, decided_key, decided_other_key, source)
       VALUES (?, ?, ?, 'active', datetime('now'), ?, ?,
               (SELECT amount_cents FROM transactions WHERE transaction_id = ?), (SELECT description FROM transactions WHERE transaction_id = ?),
               ${KEY_OF('?')}, ${KEY_OF('?')}, 'you')`,
      transaction_id, other_transaction_id, d.verdict, t.amount_cents, t.description, other_transaction_id, other_transaction_id,
      transaction_id, other_transaction_id);
    await markDuplicates(db);
  }));
}

// ---- auto sort -----------------------------------------------------------------

/**
 * Plaid category -> starter category name, first match wins. Patterns are matched
 * against Plaid's detailed code (e.g. TRAVEL_FLIGHTS), so they work with both of
 * Plaid's category lists. Anything not matched (wages, medical, personal care, loan
 * payments, entertainment, groceries...) is left for you to sort.
 */
export const PLAID_CATEGORY_MAP: [RegExp, string][] = [
  [/CREDIT_CARD_PAYMENT/, 'Credit Card Payment'],
  [/^TRANSFER_(IN|OUT)_.*(ACCOUNT_TRANSFER|SAVINGS)/, 'Transfer between Accounts'],
  [/^INCOME_.*(INTEREST|DIVIDEND)/, 'Other Income'],
  [/^BANK_FEES/, 'Interest & Bank Fees'],
  [/^FOOD_AND_DRINK_.*GROCER/, ''],
  [/^FOOD_AND_DRINK/, 'Meals'],
  [/^TRAVEL/, 'Travel'],
  [/^TRANSPORTATION_.*(TAXI|RIDE|TRANSIT)/, 'Travel'],
  [/^TRANSPORTATION_.*(GAS|FUEL|PARKING|TOLL)/, 'Car & Truck'],
  [/^GENERAL_SERVICES_AUTOMOTIVE/, 'Car & Truck'],
  [/INSURANCE/, 'Insurance'],
  [/^GENERAL_SERVICES_.*(ACCOUNTING|LEGAL|CONSULTING)/, 'Legal & Professional'],
  [/(POSTAGE|SHIPPING|OFFICE_SUPPLIES)/, 'Office Expense'],
  [/^GOVERNMENT_AND_NON_PROFIT_.*(TAX|GOVERNMENT)/, 'Taxes & Licenses'],
  [/^RENT_AND_UTILITIES_RENT/, 'Rent or Lease'],
  [/^RENT_AND_UTILITIES/, 'Utilities'],
  [/^HOME_IMPROVEMENT_.*REPAIR/, 'Repairs & Maintenance'],
  [/^HOME_IMPROVEMENT_.*HARDWARE/, 'Supplies'],
  [/^GENERAL_MERCHANDISE_.*(ELECTRONICS|COMPUTER)/, 'Supplies'],
];

/** Category name for a Plaid code, or null to leave it for you. */
export function plaidCategoryName(code: string | null): string | null {
  if (!code) return null;
  for (const [pattern, name] of PLAID_CATEGORY_MAP) if (pattern.test(code)) return name || null;
  return null;
}

/** Fills uncategorized transactions from Plaid's guess. Never overrides a choice already made. */
export async function applyPlaidCategories(db: LedgerDb, only?: Set<string>): Promise<number> {
  // The map names business categories; a personal row is never given one (F4).
  const cats = await db.all<{ id: number; name: string; kind: CategoryKind; scope: CategoryScope }>(
    "SELECT id, name, kind, scope FROM categories WHERE scope = 'business' AND archived = 0");
  const byName = new Map(cats.map((c) => [starterName(c.name), c]));
  const rows = await db.all<{ transaction_id: string; amount_cents: number; plaid_primary: string | null; plaid_detailed: string | null; use: Use }>(
    `SELECT t.transaction_id, t.amount_cents, t.plaid_primary, t.plaid_detailed, t.use FROM transactions t ${DUP_JOIN}
      WHERE ${AUTO_ELIGIBLE} AND (t.plaid_detailed IS NOT NULL OR t.plaid_primary IS NOT NULL)`,
  );
  let n = 0;
  for (const r of rows) {
    if (only && !only.has(r.transaction_id)) continue;
    const c = byName.get(plaidCategoryName(r.plaid_detailed ?? r.plaid_primary) ?? '');
    if (!c || (c.kind === 'income' && r.amount_cents >= 0) || !categoryFits(r.use, c)) continue;
    await db.run("UPDATE transactions SET category_id = ?, category_source = 'plaid' WHERE transaction_id = ? AND category_id IS NULL", c.id, r.transaction_id);
    n++;
  }
  return n;
}

/**
 * The Auto sort button: your rules first, then Plaid's guess. A bank synced before
 * Foxrain kept Plaid's categories is re-downloaded once to get them.
 */
/** What Auto sort did. Local sorting and the bank re-download are reported separately. */
export type AutoSortResult = {
  /** Blank categories filled by your rules and by the bank's categories. */
  sorted: number;
  /**
   * The bank category re-download, needed for banks with no bank categories yet:
   * not-needed, done, no-server (none set up) or failed (see error).
   */
  refresh: 'not-needed' | 'done' | 'no-server' | 'failed';
  error?: string;
};

/** How long Auto sort waits for one bank's category download before giving up on it. */
export const CATEGORY_DOWNLOAD_MS = 60_000;

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });
}

/**
 * Downloads a bank's history only to read its bank categories, and writes them onto
 * rows already in the books. It adds no rows, deletes none, and leaves the sync
 * position and freshness alone, so the next normal sync still applies every change
 * since the last one, removals included (audit of 1A, finding 1). The download runs
 * outside the write queue, so other work isn't held up by the bank.
 */
export async function refreshBankCategories(db: LedgerDb, api: Api, item_id: string, ms = CATEGORY_DOWNLOAD_MS): Promise<number> {
  const before = await historySnapshot(db, item_id);
  const { pages } = await withTimeout(fetchUpdate(api, item_id, null), ms, 'The bank took too long to answer');
  return applyHistory(db, item_id, pages, before);
}

/** Each row's amount, date, pending state, currency and bank category when a history download starts. */
const HISTORY_KEY = `t.amount_cents || '|' || t.date || '|' || t.pending || '|' || COALESCE(t.currency_code, '') || '|' || t.currency_state
  || '|' || COALESCE(t.currency_source, '') || '|' || COALESCE(t.plaid_detailed, '')`;
async function historySnapshot(db: LedgerDb, item_id: string): Promise<Map<string, string>> {
  const rows = await db.all<{ id: string; k: string }>(
    `SELECT t.transaction_id AS id, ${HISTORY_KEY} AS k FROM transactions t JOIN accounts a ON a.account_id = t.account_id WHERE a.item_id = ?`, item_id);
  return new Map(rows.map((r) => [r.id, r.k]));
}

/** Rows still unverified may take a currency from a history download (audit A1). */
const UNVERIFIED_CURRENCY = "('backfill_pending', 'backfill_failed', 'unknown')";

/**
 * Writes what a full history download says onto rows already in the books: Plaid's
 * category codes, and each row's currency unless you confirmed it yourself (1B.5).
 * When the bank's currency check is pending, rows the download didn't return become
 * unknown, never USD by assumption. Adds no rows, deletes none, moves no cursor.
 */
async function applyHistory(db: LedgerDb, item_id: string, pages: SyncResult[], before: Map<string, string>): Promise<number> {
  let n = 0;
  await serialized(() => db.transaction(async () => {
    // A row a newer sync or you changed while the download ran keeps what it has now:
    // the download may be older than that change (audit A1).
    const unchanged = async (id: string) => {
      const was = before.get(id);
      if (was == null) return false;
      const now = await db.get<{ k: string }>(`SELECT ${HISTORY_KEY} AS k FROM transactions t WHERE t.transaction_id = ?`, id);
      return now?.k === was;
    };
    for (const t of pages.flatMap((r) => [...r.added, ...r.modified])) {
      if (!(await unchanged(t.transaction_id))) continue;
      const cur = currencyOf(t);
      // Category evidence only; the currency only on rows not yet verified.
      await db.run('UPDATE transactions SET plaid_primary = ?, plaid_detailed = ? WHERE transaction_id = ?',
        t.personal_finance_category?.primary ?? null, t.personal_finance_category?.detailed ?? null, t.transaction_id);
      await db.run(
        `UPDATE transactions SET currency_code = ?, currency_state = ?, currency_confirmed_at = datetime('now'), currency_source = 'plaid'
          WHERE transaction_id = ? AND currency_source IS NOT 'you' AND currency_state IN ${UNVERIFIED_CURRENCY}`,
        cur.code, cur.state, t.transaction_id);
      n++;
    }
    const b = await db.get<{ currency_backfill: string | null }>('SELECT currency_backfill FROM bank_items WHERE item_id = ?', item_id);
    if (b?.currency_backfill) {
      await db.run(
        `UPDATE transactions SET currency_state = 'unknown', currency_source = NULL, currency_confirmed_at = NULL
          WHERE currency_state IN ('backfill_pending', 'backfill_failed')
            AND transaction_id IN (SELECT value FROM json_each(?))
            AND account_id IN (SELECT account_id FROM accounts WHERE item_id = ?)`, JSON.stringify([...before.keys()]), item_id);
      await db.run('UPDATE bank_items SET currency_backfill = NULL WHERE item_id = ?', item_id);
    }
    // Currencies may have changed: matching runs again (audit A4).
    await markDuplicates(db);
    await findTransfers(db);
    await findRefunds(db);
  }));
  return n;
}


/**
 * Fills blank categories. The local rules and category matching run and are saved
 * first, so their results show straight away. Then, for banks with no bank
 * categories yet and a server set (api not null), the categories are downloaded
 * and matching runs again; that step can fail or time out without undoing the
 * local results. sorted counts the rows this run filled, never a difference of totals.
 */
export async function autoSort(db: LedgerDb, ctx: ProfileContext, api: Api | null): Promise<AutoSortResult> {
  // P3: a bulk action acts only on the profile's own rows.
  const blank = (await db.all<{ id: string }>(`SELECT t.transaction_id AS id ${TXN_FROM} WHERE t.category_id IS NULL AND ${profileScope(ctx, 'review')}`)).map((r) => r.id);
  const only = new Set(blank);
  const local = () => serialized(() => db.transaction(async () => {
    await applyRules(db, only);
    await applyPlaidCategories(db, only);
  }));
  await local();
  const stale = await db.all<{ item_id: string }>(
    `SELECT a.item_id FROM transactions t JOIN accounts a ON a.account_id = t.account_id
      WHERE a.item_id <> '${'manual'}'
      GROUP BY a.item_id HAVING COUNT(t.plaid_detailed) = 0`,
  );
  let refresh: AutoSortResult['refresh'] = 'not-needed';
  let error: string | undefined;
  if (stale.length && !api) refresh = 'no-server';
  else if (stale.length && api) {
    refresh = 'done';
    for (const { item_id } of stale) {
      try {
        await refreshBankCategories(db, api, item_id);
      } catch (e) {
        refresh = 'failed';
        error ??= e instanceof Error ? e.message : String(e);
      }
    }
    await local();
  }
  const filled = await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM transactions WHERE category_id IS NOT NULL AND transaction_id IN (SELECT value FROM json_each(?))',
    JSON.stringify(blank));
  return { sorted: filled?.n ?? 0, refresh, ...(error ? { error } : {}) };
}

/** The message both apps show after Auto sort. */
export function autoSortText(r: AutoSortResult): string {
  const sorted = r.sorted ? `${r.sorted} transaction${r.sorted === 1 ? '' : 's'} sorted` : 'Nothing New to Sort';
  if (r.refresh === 'no-server') return `${sorted}. Bank categories need a server.`;
  if (r.refresh === 'failed') return `${sorted}. Bank categories couldn’t be downloaded: ${r.error ?? 'unknown error'}.`;
  return sorted;
}

// ---- reports -------------------------------------------------------------------

export type PnlLine = { category_id: number | null; name: string; total_cents: number; count: number };
export type Pnl = {
  income: PnlLine[];
  expenses: PnlLine[];
  /** Headline totals: possible duplicates left out (option A). */
  income_cents: number;
  expense_cents: number;
  net_cents: number;
  /** Possible and orphaned duplicates that would count if real, kept apart for income and expenses. */
  at_risk: { income_cents: number; expense_cents: number; count: number };
  /**
   * The part of at_risk that is not a duplicate question: rows on an account whose filter in
   * this profile you haven't chosen since a merge (P1). Labelled apart from duplicates.
   */
  membership_risk: { income_cents: number; expense_cents: number; count: number };
  /** The part of at_risk that is rows sent again after a restore, not matched or decided yet (2A.1). US dollars only. */
  incoming_risk: { income_cents: number; expense_cents: number; count: number };
  /** The headline plus the at-risk amounts. */
  including_at_risk: { income_cents: number; expense_cents: number; net_cents: number };
  /** True while anything in the period could make the headline wrong. */
  provisional: boolean;
  /** What makes it provisional, as counts. */
  provisional_reasons: {
    possible_duplicates: number; orphaned_duplicates: number; changed_decisions: number; uncategorized: number; stale_banks: number;
    needs_decision: number; possible_transfers: number; unknown_currency: number; changed_links: number; undetermined: number;
    /** P1: rows on an account whose filter in this profile you haven't chosen since a merge. At risk, not counted. */
    membership_conflicts: number;
    /** 2A.1: rows the bank sent again after a restore that aren't matched or decided yet. At risk, not counted. */
    incoming: number;
  };
  /** Everything unresolved in the period, each row once, with separate income and expense amounts (1B.4). */
  open: OpenItem[];
  /** What was reported before the currency check, while any row in the period waits for it (1B.5). */
  reference: ReferenceFigures | null;
  /** Business transactions not yet categorized (not in the totals above). */
  uncategorized: { count: number; money_in_cents: number; money_out_cents: number };
  /** F2: months in the period whose history isn't complete on every account, as YYYY-MM. */
  incomplete_months: string[];
  /** F1: counted rows whose type isn't confirmed (Plaid's code points elsewhere). In the totals above, as before. */
  type_unconfirmed: { count: number; income_cents: number; expense_cents: number };
  /** Other rows in the period left out of the totals, and why. */
  excluded: { personal: number; pending: number; duplicates: number; transfers: number; undecided: number; foreign_currency: number };
};

/**
 * F1 cash flow for a set of accounts (all of them when none are given). Economic figures come
 * from flow types; cash change is what the depository accounts in the set actually gained or
 * lost. Only posted, real, US-dollar rows are added; the rest are counted apart.
 */
export type CashFlow = {
  earned_income_cents: number;
  refunds_cents: number;
  spending_cents: number;
  interest_fees_cents: number;
  debt_principal_cents: number;
  /** Loans and credit received: a separate line, never income. */
  financing_in_cents: number;
  /** Earned income plus refunds, minus spending, interest and fees, and loan principal. */
  operating_surplus_cents: number;
  /** Operating surplus with uncertain income counted as $0 (F1: it might be a loan advance). */
  operating_surplus_lower_cents: number;
  /** Transfers and owner draws whose other side is outside the set. Internal ones are left out. */
  moved_in_cents: number;
  moved_out_cents: number;
  /** P5: card payments made from an account outside the set ("Paid from Outside This Profile"). Not counted. */
  paid_from_outside_cents: number;
  /** Every posted row on the set's depository accounts. Card accounts are left out: their balance is money owed. */
  /** Null when the profile has a filtered or provisional member: like its balance (P2), it has no cash of its own. */
  cash_change_cents: number | null;
  /** Counted rows whose type isn't confirmed. Spending here is never offered as a cut. */
  type_unconfirmed: { count: number; income_cents: number; expense_cents: number };
  /** Rows not counted because their type isn't known, or they may be duplicates, by direction. */
  at_risk: { count: number; money_in_cents: number; money_out_cents: number };
  /** Rows in another or unchecked currency, not added. */
  not_usd: number;
};

export async function cashFlow(db: LedgerDb, ctx: ProfileContext, from: string, to: string): Promise<CashFlow> {
  // P5: the profile's accounts (any filter) decide what's internal; P2: the filter decides what's counted.
  const ids = await profileAccountIds(db, ctx);
  const counted = profileScope(ctx, 'counted');
  const seen = profileScope(ctx, 'review');
  const inSet = (col: string) => (ids.length ? `${col} IN (${ids.map(() => '?').join(', ')})` : '0');
  // The other side of a confirmed pair, if any: inside the set means the money never left it.
  const other = `(SELECT CASE WHEN k.out_id = t.transaction_id THEN (SELECT o.account_id FROM transactions o WHERE o.transaction_id = k.in_id)
                             ELSE (SELECT o.account_id FROM transactions o WHERE o.transaction_id = k.out_id) END
                    FROM transfer_links k WHERE k.status = 'confirmed' AND (k.out_id = t.transaction_id OR k.in_id = t.transaction_id))`;
  const f = FLOW_TYPE;
  const sum = (type: string, expr: string) => `SUM(CASE WHEN ${f} = '${type}' THEN ${expr} ELSE 0 END)`;
  const r = await db.get<Record<string, number | null>>(
    `SELECT ${sum('earned_income', '-t.amount_cents')} AS earned,
            ${sum('refund', '-t.amount_cents')} AS refunds,
            ${sum('spending', 't.amount_cents')} AS spending,
            ${sum('interest_fees', 't.amount_cents')} AS fees,
            ${sum('debt_principal', 't.amount_cents')} AS principal,
            ${sum('financing_in', '-t.amount_cents')} AS financing,
            SUM(CASE WHEN ${f} IN ('transfer', 'owner_draw') AND t.amount_cents < 0 AND COALESCE(${inSet(other)}, 0) = 0 AND COALESCE(a.type, '') <> 'credit' THEN -t.amount_cents ELSE 0 END) AS moved_in,
            SUM(CASE WHEN ${f} IN ('transfer', 'owner_draw') AND t.amount_cents < 0 AND COALESCE(${inSet(other)}, 0) = 0 AND a.type = 'credit' THEN -t.amount_cents ELSE 0 END) AS paid_outside,
            SUM(CASE WHEN ${f} IN ('transfer', 'owner_draw') AND t.amount_cents > 0 AND COALESCE(${inSet(other)}, 0) = 0 THEN t.amount_cents ELSE 0 END) AS moved_out,
            SUM(CASE WHEN a.type = 'depository' THEN -t.amount_cents ELSE 0 END) AS cash,
            SUM(CASE WHEN ${TYPE_UNCONFIRMED} THEN 1 ELSE 0 END) AS tu_count,
            SUM(CASE WHEN ${TYPE_UNCONFIRMED} AND ${f} IN ('earned_income', 'refund') THEN -t.amount_cents ELSE 0 END) AS tu_in,
            SUM(CASE WHEN ${TYPE_UNCONFIRMED} AND ${f} IN ('spending', 'interest_fees', 'debt_principal') THEN t.amount_cents ELSE 0 END) AS tu_out
       ${TXN_FROM}
      WHERE t.pending = 0 AND ${REAL} AND ${USD} AND t.date >= ? AND t.date <= ? AND ${inSet('t.account_id')} AND ${counted}`,
    ...ids, ...ids, ...ids, from, to, ...ids,
  );
  const risk = await db.get<Record<string, number | null>>(
    `SELECT COUNT(*) AS n, SUM(CASE WHEN t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END) AS mi, SUM(CASE WHEN t.amount_cents > 0 THEN t.amount_cents ELSE 0 END) AS mo
       ${TXN_FROM}
      WHERE t.pending = 0 AND ${USD} AND t.date >= ? AND t.date <= ? AND ${inSet('t.account_id')} AND ${seen}
        AND ((${REAL} AND ${f} = 'undetermined') OR (${POSSIBLE}) OR (${ORPHANED}) OR (${REAL} AND NOT ${counted} AND ${f} NOT IN ('transfer', 'owner_draw')))`,
    from, to, ...ids);
  const nu = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n ${TXN_FROM} WHERE t.pending = 0 AND ${REAL} AND NOT ${USD} AND t.date >= ? AND t.date <= ? AND ${inSet('t.account_id')} AND ${seen}`,
    from, to, ...ids);
  const v = (k: string) => r?.[k] ?? 0;
  const operating = v('earned') + v('refunds') - v('spending') - v('fees') - v('principal');
  return {
    earned_income_cents: v('earned'),
    refunds_cents: v('refunds'),
    spending_cents: v('spending'),
    interest_fees_cents: v('fees'),
    debt_principal_cents: v('principal'),
    financing_in_cents: v('financing'),
    operating_surplus_cents: operating,
    operating_surplus_lower_cents: operating - v('tu_in'),
    moved_in_cents: v('moved_in'),
    moved_out_cents: v('moved_out'),
    paid_from_outside_cents: v('paid_outside'),
    cash_change_cents: ctx.kind !== 'master' && ctx.members.some((m) => m.use_filter !== 'all' || m.provisional) ? null : v('cash'),
    type_unconfirmed: { count: v('tu_count'), income_cents: v('tu_in'), expense_cents: v('tu_out') },
    at_risk: { count: risk?.n ?? 0, money_in_cents: risk?.mi ?? 0, money_out_cents: risk?.mo ?? 0 },
    not_usd: nu?.n ?? 0,
  };
}

export type OpenKind = 'possible_duplicate' | 'unknown_currency' | 'needs_decision' | 'uncategorized' | 'possible_transfer' | 'undetermined';
/** income_cents and expense_cents add US-dollar rows only; not_usd counts the rest, whose amounts aren't added. */
export type OpenItem = { kind: OpenKind; count: number; income_cents: number; expense_cents: number; not_usd: number };
export const OPEN_KINDS: OpenKind[] = ['uncategorized', 'needs_decision', 'possible_transfer', 'undetermined', 'possible_duplicate', 'unknown_currency'];
export const OPEN_LABELS: Record<OpenKind, string> = {
  uncategorized: 'Uncategorized',
  needs_decision: 'Needs a Decision',
  possible_transfer: 'Possible Transfers',
  possible_duplicate: 'Possible Duplicates',
  unknown_currency: 'Currency Not Checked',
  undetermined: 'Type Not Known',
};

/** Days without a successful sync after which a bank needs attention (1A.6). */
export const STALE_DAYS = 3;

/** Profit and loss for business transactions dated from..to (inclusive). Pending ones are left out. */
export async function profitAndLoss(db: LedgerDb, ctx: ProfileContext, from: string, to: string, now: Date = new Date()): Promise<Pnl> {
  const counted = profileScope(ctx, 'counted');
  const seen = profileScope(ctx, 'review');
  const lines = await db.all<{ category_id: number; name: string; kind: CategoryKind; income: number; expense: number; count: number }>(
    `SELECT c.id AS category_id, c.name, c.kind, SUM(${INCOME_OF}) AS income, SUM(${EXPENSE_OF}) AS expense, COUNT(*) AS count
       ${TXN_FROM}
      WHERE ${INCLUDED} AND ${counted} AND t.date >= ? AND t.date <= ?
      GROUP BY c.id ORDER BY c.name`,
    from,
    to,
  );
  const income = lines.filter((l) => l.kind === 'income').map((l) => ({ category_id: l.category_id, name: l.name, total_cents: l.income, count: l.count }));
  const expenses = lines.filter((l) => l.kind === 'expense').map((l) => ({ category_id: l.category_id, name: l.name, total_cents: l.expense, count: l.count }));
  const x = await db.get<Record<string, number | null>>(
    `SELECT SUM(CASE WHEN ${AT_RISK} OR (${INCLUDED} AND NOT ${counted}) THEN ${INCOME_OF} ELSE 0 END) AS risk_income,
            SUM(CASE WHEN ${AT_RISK} OR (${INCLUDED} AND NOT ${counted}) THEN ${EXPENSE_OF} ELSE 0 END) AS risk_expense,
            SUM(CASE WHEN ${AT_RISK} OR (${INCLUDED} AND NOT ${counted}) THEN 1 ELSE 0 END) AS risk_count,
            SUM(CASE WHEN ${INCLUDED} AND NOT ${counted} AND NOT (${AT_RISK}) THEN ${INCOME_OF} ELSE 0 END) AS m_income,
            SUM(CASE WHEN ${INCLUDED} AND NOT ${counted} AND NOT (${AT_RISK}) THEN ${EXPENSE_OF} ELSE 0 END) AS m_expense,
            SUM(CASE WHEN ${INCLUDED} AND NOT ${counted} AND NOT (${AT_RISK}) THEN 1 ELSE 0 END) AS m_count,
            SUM(CASE WHEN ${POSSIBLE} THEN 1 ELSE 0 END) AS possible,
            SUM(CASE WHEN ${ORPHANED} THEN 1 ELSE 0 END) AS orphaned,
            SUM(CASE WHEN COALESCE(d.state, '') = 'needs_review' THEN 1 ELSE 0 END) AS changed,
            SUM(CASE WHEN ${NEEDS_CATEGORY} AND t.pending = 0 THEN 1 ELSE 0 END) AS needs_category,
            SUM(CASE WHEN t.use = 'business' AND t.pending = 0 AND ${REAL} AND t.category_id IS NULL THEN 1 ELSE 0 END) AS u_count,
            SUM(CASE WHEN t.use = 'business' AND t.pending = 0 AND ${REAL} AND ${USD} AND t.category_id IS NULL AND t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END) AS u_in,
            SUM(CASE WHEN t.use = 'business' AND t.pending = 0 AND ${REAL} AND ${USD} AND t.category_id IS NULL AND t.amount_cents > 0 THEN t.amount_cents ELSE 0 END) AS u_out,
            SUM(CASE WHEN ${REAL} AND t.use = 'personal' THEN 1 ELSE 0 END) AS personal,
            SUM(CASE WHEN ${INCLUDED} AND ${TYPE_UNCONFIRMED} THEN 1 ELSE 0 END) AS tu_count,
            SUM(CASE WHEN ${INCLUDED} AND ${TYPE_UNCONFIRMED} THEN ${INCOME_OF} ELSE 0 END) AS tu_in,
            SUM(CASE WHEN ${INCLUDED} AND ${TYPE_UNCONFIRMED} THEN ${EXPENSE_OF} ELSE 0 END) AS tu_out,
            SUM(CASE WHEN ${NEEDS_DECISION} THEN 1 ELSE 0 END) AS undecided,
            SUM(CASE WHEN ${REAL} AND t.use = 'business' AND t.pending = 1 THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN NOT ${REAL} THEN 1 ELSE 0 END) AS duplicates,
            SUM(CASE WHEN ${REAL} AND t.use = 'business' AND t.pending = 0 AND ${CURRENCY_FOREIGN} THEN 1 ELSE 0 END) AS foreign_currency,
            SUM(CASE WHEN ${REAL} AND t.use <> 'personal' AND t.pending = 0 AND c.kind = 'transfer' THEN 1 ELSE 0 END) AS transfers,
            SUM(CASE WHEN ${REAL} AND t.pending = 0 AND ${CURRENCY_UNVERIFIED} AND t.use <> 'personal' THEN 1 ELSE 0 END) AS unverified_any,
            SUM(CASE WHEN EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'needs_review' AND (k.out_id = t.transaction_id OR k.in_id = t.transaction_id))
                       OR EXISTS (SELECT 1 FROM refund_links r WHERE r.status = 'needs_review' AND r.reason = 'changed' AND r.refund_id = t.transaction_id)
                     THEN 1 ELSE 0 END) AS changed_links,
            SUM(CASE WHEN NOT ${counted} AND ${REAL} AND t.use <> 'undecided' THEN 1 ELSE 0 END) AS membership
       ${TXN_FROM}
      WHERE ${seen} AND t.date >= ? AND t.date <= ?`,
    from,
    to,
  );
  const v = (k: string) => x?.[k] ?? 0;
  const stale = (await freshness(db, ctx, now)).needsAttention.length;
  const openRows = await db.all<OpenItem>(
    `SELECT reason AS kind, COUNT(*) AS count, SUM(oin) AS income_cents, SUM(oout) AS expense_cents, SUM(nu) AS not_usd FROM (
       SELECT reason, CASE WHEN reason = 'undetermined' THEN (CASE WHEN usd = 1 AND am < 0 THEN -am ELSE 0 END) ELSE oin END AS oin,
              CASE WHEN reason = 'undetermined' THEN (CASE WHEN usd = 1 AND am > 0 THEN am ELSE 0 END) ELSE oout END AS oout, 1 - usd AS nu FROM (
         SELECT ${OPEN_REASON} AS reason, ${OPEN_IN} AS oin, ${OPEN_OUT} AS oout, t.amount_cents AS am, CASE WHEN ${USD} THEN 1 ELSE 0 END AS usd
           ${TXN_FROM} WHERE ${seen} AND t.date >= ? AND t.date <= ?)
     ) WHERE reason IS NOT NULL GROUP BY reason`, from, to);
  const open = OPEN_KINDS.map((k) => openRows.find((r) => r.kind === k)).filter((r): r is OpenItem => !!r);
  const openCount = (k: OpenKind) => open.find((o) => o.kind === k)?.count ?? 0;
  const income_cents = income.reduce((a, l) => a + l.total_cents, 0);
  const expense_cents = expenses.reduce((a, l) => a + l.total_cents, 0);
  const reasons = {
    possible_duplicates: v('possible'),
    orphaned_duplicates: v('orphaned'),
    changed_decisions: v('changed'),
    uncategorized: v('needs_category'),
    stale_banks: stale,
    needs_decision: openCount('needs_decision'),
    possible_transfers: openCount('possible_transfer'),
    unknown_currency: openCount('unknown_currency'),
    changed_links: v('changed_links'),
    undetermined: openCount('undetermined'),
    membership_conflicts: v('membership'),
    incoming: 0,
  };
  const inc = await incomingRisk(db, ctx, from, to);
  reasons.incoming = inc.count;
  const riskIn = v('risk_income') + inc.income_cents;
  const riskOut = v('risk_expense') + inc.expense_cents;
  return {
    income,
    expenses,
    income_cents,
    expense_cents,
    net_cents: income_cents - expense_cents,
    at_risk: { income_cents: riskIn, expense_cents: riskOut, count: v('risk_count') + inc.count },
    membership_risk: { income_cents: v('m_income'), expense_cents: v('m_expense'), count: v('m_count') },
    incoming_risk: inc,
    including_at_risk: {
      income_cents: income_cents + riskIn,
      expense_cents: expense_cents + riskOut,
      net_cents: income_cents + riskIn - expense_cents - riskOut,
    },
    provisional: Object.values(reasons).some((n) => n > 0),
    provisional_reasons: reasons,
    open,
    // The reference totals were taken across the whole ledger, so only Master can show them.
    reference: ctx.kind === 'master' && v('unverified_any') > 0 ? await referenceFigures(db, from, to) : null,
    uncategorized: { count: v('u_count'), money_in_cents: v('u_in'), money_out_cents: v('u_out') },
    type_unconfirmed: { count: v('tu_count'), income_cents: v('tu_in'), expense_cents: v('tu_out') },
    incomplete_months: await incompleteMonths(db, ctx, from, to),
    excluded: {
      personal: v('personal'), pending: v('pending'), duplicates: v('duplicates'), transfers: v('transfers'),
      undecided: v('undecided'), foreign_currency: v('foreign_currency'),
    },
  };
}

/** Plain words for why a report is provisional, for both apps. */
export function provisionalText(p: Pnl): string[] {
  const r = p.provisional_reasons;
  const n = (k: number, one: string, many: string) => (k ? [`${k} ${k === 1 ? one : many}`] : []);
  return [
    ...n(r.possible_duplicates, 'possible duplicate', 'possible duplicates'),
    ...n(r.orphaned_duplicates, 'duplicate whose kept copy was removed', 'duplicates whose kept copy was removed'),
    ...n(r.changed_decisions, 'duplicate changed since you decided', 'duplicates changed since you decided'),
    ...n(r.uncategorized, 'uncategorized transaction', 'uncategorized transactions'),
    ...n(r.needs_decision, 'transaction needs Business or Personal', 'transactions need Business or Personal'),
    ...n(r.possible_transfers, 'possible transfer', 'possible transfers'),
    ...n(r.changed_links, 'transfer or refund changed by the bank', 'transfers or refunds changed by the bank'),
    ...n(r.unknown_currency, 'transaction whose currency isn’t checked', 'transactions whose currency isn’t checked'),
    ...n(r.undetermined, 'transfer whose type isn’t known', 'transfers whose type isn’t known'),
    ...n(r.membership_conflicts, 'transaction on an account whose filter you need to choose', 'transactions on an account whose filter you need to choose'),
    ...n(r.incoming, 'transaction sent again after restoring, not decided', 'transactions sent again after restoring, not decided'),
    ...n(r.stale_banks, 'bank needs attention', 'banks need attention'),
  ];
}

export type DayTotals = { date: string; income_cents: number; expense_cents: number };

/** Income and expenses per day (profit and loss rows only), for the summary charts. */
export function dailyTotals(db: LedgerDb, ctx: ProfileContext, from: string, to: string): Promise<DayTotals[]> {
  return db.all<DayTotals>(
    `SELECT t.date, SUM(${INCOME_OF}) AS income_cents, SUM(${EXPENSE_OF}) AS expense_cents
       ${TXN_FROM}
      WHERE ${INCLUDED} AND ${profileScope(ctx, 'counted')} AND t.date >= ? AND t.date <= ?
      GROUP BY t.date ORDER BY t.date`,
    from,
    to,
  );
}

/** Quote everything; neutralize spreadsheet formulas in bank-supplied text. */
function csvText(v: string | null) {
  const s = v ?? '';
  return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
}
const csvMoney = (cents: number) => `"${(cents / 100).toFixed(2)}"`;
const csvCents = (cents: number) => `"${cents}"`;

async function csvOf(db: LedgerDb, ctx: ProfileContext, f: TxnFilter): Promise<{ csv: string; count: number }> {
  const rows = await transactions(db, ctx, { ...f, sort: 'date', descending: false, limit: 1_000_000 });
  const cats = new Map((await categories(db)).map((c) => [c.id, c]));
  const head = ['Date', 'Merchant', 'Description', 'Account', 'Amount', 'Category', 'Tax Line', 'Use', 'Pending', 'Status', 'Currency'];
  const body = rows.map((r) => {
    const c = r.category_id == null ? null : cats.get(r.category_id);
    const status = r.duplicate_status === 'possible' ? 'Possible Duplicate'
      : r.duplicate_status === 'confirmed_copy' || r.duplicate_status === 'orphaned' ? 'Duplicate'
      : r.pending ? 'Pending' : 'Posted';
    const account = r.account_mask ? `${r.account_name} · ${r.account_mask}` : r.account_name;
    return [csvText(r.date), csvText(r.merchant), csvText(r.description), csvText(account), csvMoney(-r.amount_cents),
      csvText(c?.name ?? null), csvText(c?.tax_line ?? null), csvText(r.use),
      csvText(r.pending ? 'yes' : 'no'), csvText(status), csvText(r.currency_code ?? r.currency_state)].join(',');
  });
  return { csv: [...profileHeader(ctx), '', head.map(csvText).join(','), ...body].join('\r\n') + '\r\n', count: rows.length };
}

/** P3: exports name the profile and the memberships they were made with. */
function profileHeader(ctx: ProfileContext): string[] {
  const members = ctx.kind === 'master' ? 'every account' : ctx.members.map((m) => `${m.ledger_account_id}:${m.use_filter}${m.provisional ? ':provisional' : ''}`).join(' ') || 'none';
  return [`${csvText('Profile')},${csvText(ctx.name)}`, `${csvText('Profile Id')},${csvText(String(ctx.profile_id))}`,
    `${csvText('Profile Accounts')},${csvText(members)}`, `${csvText('Membership Version')},${csvText(String(ctx.version))}`];
}

/** The report CSV's columns after the basic ones (1A.2a). Defined next to the policy so they can't drift. */
export const REPORT_CSV_COLUMNS = [
  'report_included', 'exclusion_reason', 'income_contribution', 'expense_contribution', 'currency_code', 'currency_state',
  'classification_source', 'duplicate_status', 'review_required', 'at_risk_income', 'at_risk_expense',
] as const;

/**
 * Report CSV for from..to: a header block with the report's totals, then every
 * row in the period, counted or not, with why. Contributions are exact signed
 * cents; summing them rebuilds the report.
 */
export async function reportCsv(db: LedgerDb, ctx: ProfileContext, from: string, to: string, now: Date = new Date()): Promise<{ csv: string; count: number }> {
  const p = await profitAndLoss(db, ctx, from, to, now);
  const counted = profileScope(ctx, 'counted');
  const rows = await db.all<{
    date: string; merchant: string | null; description: string | null; account_name: string; account_mask: string | null;
    amount_cents: number; category: string | null; tax_line: string | null; is_business: number; pending: number;
    included: number; reason: string; income: number; expense: number; source: string | null; dup: string;
    currency_code: string | null; currency_state: string; use: string;
    review: number; risk_income: number; risk_expense: number;
  }>(
    `SELECT t.date, t.merchant, t.description, a.name AS account_name, a.mask AS account_mask, t.amount_cents,
            c.name AS category, c.tax_line, t.is_business, t.pending,
            CASE WHEN ${INCLUDED} AND ${counted} THEN 1 ELSE 0 END AS included,
            CASE WHEN NOT ${counted} AND ${EXCLUSION_REASON} = '' THEN 'profile_membership' ELSE ${EXCLUSION_REASON} END AS reason,
            CASE WHEN ${INCLUDED} AND ${counted} THEN ${INCOME_OF} ELSE 0 END AS income,
            CASE WHEN ${INCLUDED} AND ${counted} THEN ${EXPENSE_OF} ELSE 0 END AS expense,
            'category=' || CASE WHEN t.category_id IS NULL AND t.category_source IS NULL THEN 'none' ELSE COALESCE(t.category_source, 'legacy') END
              || ';use=' || COALESCE(t.use_source, 'none') AS source,
            ${DUP_STATUS} AS dup,
            t.currency_code AS currency_code, t.currency_state AS currency_state, t.use AS use,
            CASE WHEN ${ANY_QUESTION} THEN 1 ELSE 0 END AS review,
            CASE WHEN ${AT_RISK} OR (${INCLUDED} AND NOT ${counted}) THEN ${INCOME_OF} ELSE 0 END AS risk_income,
            CASE WHEN ${AT_RISK} OR (${INCLUDED} AND NOT ${counted}) THEN ${EXPENSE_OF} ELSE 0 END AS risk_expense
       ${TXN_FROM}
      WHERE ${profileScope(ctx, 'review')} AND t.date >= ? AND t.date <= ?
      ORDER BY t.date, t.transaction_id`,
    from,
    to,
  );
  const block = [
    ['Report', `${from} to ${to}`],
    ['Headline Income', csvMoney(p.income_cents)],
    ['Headline Expenses', csvMoney(p.expense_cents)],
    ['Headline Net', csvMoney(p.net_cents)],
    ['Possible Duplicate Income', csvMoney(p.at_risk.income_cents - p.membership_risk.income_cents - p.incoming_risk.income_cents)],
    ['Possible Duplicate Expenses', csvMoney(p.at_risk.expense_cents - p.membership_risk.expense_cents - p.incoming_risk.expense_cents)],
    ['Income Waiting for an Account Choice', csvMoney(p.membership_risk.income_cents)],
    ['Expenses Waiting for an Account Choice', csvMoney(p.membership_risk.expense_cents)],
    ...(p.incoming_risk.count ? [
      ['Income Sent Again after Restoring, Not Decided', csvMoney(p.incoming_risk.income_cents)],
      ['Expenses Sent Again after Restoring, Not Decided', csvMoney(p.incoming_risk.expense_cents)],
    ] : []),
    ['Income Including At-Risk Amounts', csvMoney(p.including_at_risk.income_cents)],
    ['Expenses Including At-Risk Amounts', csvMoney(p.including_at_risk.expense_cents)],
    ['Provisional', p.provisional ? 'yes' : 'no'],
    ...p.open.flatMap((o) => [
      [`Open: ${OPEN_LABELS[o.kind]} (${o.count}) income, USD only`, csvMoney(o.income_cents)],
      [`Open: ${OPEN_LABELS[o.kind]} (${o.count}) expenses, USD only`, csvMoney(o.expense_cents)],
      ...(o.not_usd ? [[`Open: ${OPEN_LABELS[o.kind]} in another or unchecked currency, not added`, String(o.not_usd)]] : []),
    ]),
    ...(p.provisional_reasons.stale_banks ? [['Open: Banks Needing Attention', String(p.provisional_reasons.stale_banks)]] : []),
    ...(p.reference ? [
      ['Reference Income (before the Currency Check)', csvMoney(p.reference.income_cents)],
      ['Reference Expenses (before the Currency Check)', csvMoney(p.reference.expense_cents)],
      ['Reference Net (before the Currency Check)', csvMoney(p.reference.net_cents)],
      ['Reference Months', p.reference.months.join(' ')],
    ] : []),
  ].map(([k, v]) => `${csvText(k)},${v.startsWith('"') ? v : csvText(v)}`);
  const head = ['Date', 'Merchant', 'Description', 'Account', 'Amount', 'Category', 'Tax Line', 'Use', 'Pending', ...REPORT_CSV_COLUMNS];
  const body = rows.map((r) => {
    const account = r.account_mask ? `${r.account_name} · ${r.account_mask}` : r.account_name;
    return [
      csvText(r.date), csvText(r.merchant), csvText(r.description), csvText(account), csvMoney(-r.amount_cents),
      csvText(r.category), csvText(r.tax_line), csvText(r.use), csvText(r.pending ? 'yes' : 'no'),
      csvText(r.included ? 'yes' : 'no'), csvText(r.reason), csvCents(r.income), csvCents(r.expense), csvText(r.currency_code), csvText(r.currency_state),
      csvText(r.source), csvText(r.dup), csvText(r.review ? 'yes' : 'no'), csvCents(r.risk_income), csvCents(r.risk_expense),
    ].join(',');
  });
  // 2A.1: rows sent again after a restore and not decided yet. Never counted; their amounts are at risk.
  for (const i of (await incomingRows(db, ctx)).filter((i) => i.date >= from && i.date <= to)) {
    const usd = i.currency_code === 'USD' && !i.pending;
    const account = i.account_name ?? 'Account';
    body.push([
      csvText(i.date), csvText(i.merchant), csvText(i.description), csvText(account), csvMoney(-i.amount_cents),
      csvText(null), csvText(null), csvText('undecided'), csvText(i.pending ? 'yes' : 'no'),
      csvText('no'), csvText('sent_again_after_restore'), csvCents(0), csvCents(0), csvText(i.currency_code), csvText(usd ? 'confirmed_usd' : 'unknown'),
      csvText('incoming'), csvText('none'), csvText('yes'), csvCents(usd && i.amount_cents < 0 ? -i.amount_cents : 0), csvCents(usd && i.amount_cents > 0 ? i.amount_cents : 0),
    ].join(','));
  }
  return { csv: [...profileHeader(ctx), ...block, '', head.map(csvText).join(','), ...body].join('\r\n') + '\r\n', count: body.length };
}

/** CSV of the ledger rows a filter shows (the current list). */
export function filteredCsv(db: LedgerDb, ctx: ProfileContext, f: TxnFilter) {
  return csvOf(db, ctx, f);
}

/** CSV of every transaction dated from..to except duplicates, for an accountant or a spreadsheet. */
export async function transactionsCsv(db: LedgerDb, ctx: ProfileContext, from: string, to: string): Promise<string> {
  return (await csvOf(db, ctx, { from, to })).csv;
}

// ---- linked banks --------------------------------------------------------------

export type BankAccount = { account_id: string; name: string; mask: string | null; type: string | null; subtype: string | null; default_use: AccountUse; balance: BalanceRecord | null };
export type BankRow = {
  item_id: string;
  institution_name: string | null;
  linked_at: string;
  last_sync_at: string | null;
  last_error: string | null;
  last_attempt_at: string | null;
  last_success_at: string | null;
  accounts: number;
  transactions: number;
  account_list: BankAccount[];
};

export async function banks(db: LedgerDb): Promise<BankRow[]> {
  const rows = await db.all<Omit<BankRow, 'account_list'>>(
    `SELECT b.item_id, b.institution_name, b.linked_at, b.last_sync_at, b.last_error, b.last_attempt_at, b.last_success_at,
            (SELECT COUNT(*) FROM accounts a WHERE a.item_id = b.item_id) AS accounts,
            (SELECT COUNT(*) FROM transactions t JOIN accounts a ON a.account_id = t.account_id WHERE a.item_id = b.item_id) AS transactions
       FROM bank_items b WHERE b.item_id <> 'manual' ORDER BY b.linked_at`,
  );
  const accts = await db.all<Omit<BankAccount, 'balance'> & { item_id: string }>('SELECT account_id, item_id, name, mask, type, subtype, default_use FROM accounts ORDER BY name, mask');
  const withBalance: (BankAccount & { item_id: string })[] = [];
  for (const a of accts) withBalance.push({ ...a, balance: await latestBalance(db, a.account_id) });
  return rows.map((r) => ({ ...r, account_list: withBalance.filter((a) => a.item_id === r.item_id) }));
}

/** When any bank last synced on this device (SQLite UTC time), or null. */
export async function lastSynced(db: LedgerDb): Promise<string | null> {
  const r = await db.get<{ t: string | null }>("SELECT MAX(last_success_at) AS t FROM bank_items WHERE item_id <> 'manual'");
  return r?.t ?? null;
}

// ---- per-bank freshness (1A.6) ---------------------------------------------------

export type Freshness = {
  total: number;
  /** Banks with a successful sync in the last STALE_DAYS days. */
  updated: number;
  needsAttention: { item_id: string; institution_name: string | null; last_success_at: string | null; last_error: string | null }[];
};

/** SQLite's datetime('now') text (UTC, "YYYY-MM-DD HH:MM:SS") as a Date. */
const sqliteTime = (t: string) => new Date(t.replace(' ', 'T') + 'Z');

/** Which banks are current. One bank syncing never makes another look current. */
export async function freshness(db: LedgerDb, ctx: ProfileContext, now: Date = new Date()): Promise<Freshness> {
  const ids = await profileAccountIds(db, ctx);
  const rows = (await db.all<{ item_id: string; institution_name: string | null; last_success_at: string | null; last_error: string | null }>(
    "SELECT item_id, institution_name, last_success_at, last_error FROM bank_items WHERE item_id <> 'manual' ORDER BY linked_at"))
    .filter(() => true);
  if (ctx.kind !== 'master') {
    const items = new Set((await db.all<{ item_id: string; account_id: string }>('SELECT item_id, account_id FROM accounts')).filter((a) => ids.includes(a.account_id)).map((a) => a.item_id));
    rows.splice(0, rows.length, ...rows.filter((r) => items.has(r.item_id)));
  }
  const limit = now.getTime() - STALE_DAYS * 86_400_000;
  const needsAttention = rows.filter((b) => !b.last_success_at || sqliteTime(b.last_success_at).getTime() < limit);
  return { total: rows.length, updated: rows.length - needsAttention.length, needsAttention };
}

/** "2 of 3 banks updated · 1 needs attention", for the ledger header on both apps. */
export function freshnessText(f: Freshness): string {
  if (!f.total) return 'No Banks Linked';
  const base = `${f.updated} of ${f.total} Bank${f.total === 1 ? '' : 's'} Updated`;
  const n = f.needsAttention.length;
  return n ? `${base} · ${n} Need${n === 1 ? 's' : ''} Attention` : base;
}

// ---- account identity (1A.1) ------------------------------------------------------

export type AccountSide = {
  account_id: string; item_id: string; institution_name: string | null; name: string; mask: string | null;
  first_date: string | null; last_date: string | null; transactions: number;
};
export type AccountSuggestion = { a: AccountSide; b: AccountSide; matching_rows: number };

/**
 * "Card · 0916 may be linked twice": two accounts on different links with the same
 * name and last 4 digits at the same bank (same institution id, or the same bank
 * name where a link has no id). A suggestion only: nothing is merged until you
 * answer. Plaid says masks can repeat, so this is never proof.
 */
export async function accountSuggestions(db: LedgerDb): Promise<AccountSuggestion[]> {
  const pairs = await db.all<{ a: string; b: string }>(
    `SELECT x.account_id AS a, y.account_id AS b
       FROM accounts x JOIN accounts y ON x.account_id < y.account_id
       JOIN bank_items bx ON bx.item_id = x.item_id
       JOIN bank_items by ON by.item_id = y.item_id
      WHERE x.item_id <> y.item_id AND x.source = 'bank' AND y.source = 'bank'
        AND x.name = y.name AND COALESCE(x.mask, '') = COALESCE(y.mask, '')
        AND COALESCE(x.ledger_account_id, -1) <> COALESCE(y.ledger_account_id, -2)
        AND CASE WHEN bx.institution_id IS NOT NULL AND by.institution_id IS NOT NULL
                 THEN bx.institution_id = by.institution_id
                 ELSE lower(COALESCE(bx.institution_name, '')) = lower(COALESCE(by.institution_name, '')) END
        AND NOT EXISTS (SELECT 1 FROM account_identity_decisions k WHERE k.plaid_account_a = x.account_id AND k.plaid_account_b = y.account_id)
        AND NOT ${DIFFERENT_BETWEEN('x.ledger_account_id', 'y.ledger_account_id')}
      ORDER BY x.name, x.mask`);
  const side = (id: string) => db.get<AccountSide>(
    `SELECT a.account_id, a.item_id, b.institution_name, a.name, a.mask,
            (SELECT MIN(date) FROM transactions WHERE account_id = a.account_id) AS first_date,
            (SELECT MAX(date) FROM transactions WHERE account_id = a.account_id) AS last_date,
            (SELECT COUNT(*) FROM transactions WHERE account_id = a.account_id) AS transactions
       FROM accounts a JOIN bank_items b ON b.item_id = a.item_id WHERE a.account_id = ?`, id) as Promise<AccountSide>;
  const out: AccountSuggestion[] = [];
  for (const p of pairs) {
    // One-to-one: two identical rows on each side are two matches, not four.
    const m = await db.get<{ n: number | null }>(
      `SELECT SUM(MIN(na, nb)) AS n FROM (
         SELECT SUM(account_id = ?) AS na, SUM(account_id = ?) AS nb FROM transactions WHERE account_id IN (?, ?)
          GROUP BY date, amount_cents, pending, COALESCE(merchant, ''), COALESCE(description, ''))`, p.a, p.b, p.a, p.b);
    out.push({ a: await side(p.a), b: await side(p.b), matching_rows: m?.n ?? 0 });
  }
  return out;
}

/** You said some account in one permanent account is different from some account in the other. */
const DIFFERENT_BETWEEN = (ga: string, gb: string) => `EXISTS (
  SELECT 1 FROM account_identity_decisions k
    JOIN accounts p ON p.account_id = k.plaid_account_a JOIN accounts q ON q.account_id = k.plaid_account_b
   WHERE k.decision = 'different'
     AND ((p.ledger_account_id = ${ga} AND q.ledger_account_id = ${gb}) OR (p.ledger_account_id = ${gb} AND q.ledger_account_id = ${ga})))`;

async function differentBetween(db: LedgerDb, a: number, b: number): Promise<boolean> {
  return !!(await db.get<{ n: number }>(`SELECT 1 AS n WHERE ${DIFFERENT_BETWEEN('?', '?')}`, a, b, b, a));
}

type AccountMergeHook = (db: LedgerDb, change: { from_ledger_account_id: number; to_ledger_account_id: number; reversed: boolean }) => Promise<void>;
const accountMergeHooks: AccountMergeHook[] = [];
/**
 * Later plans (profiles, goals, Payday) register here. Hooks run inside the same
 * transaction as the merge or its reversal, so their records move with it.
 */
export function onAccountMerge(hook: AccountMergeHook) {
  accountMergeHooks.push(hook);
}

/**
 * Your answer to a suggestion. same: b's permanent account becomes a's, so their
 * rows are matched as duplicates; the previous identity is kept for a reversal.
 * different: remembered through later syncs. Changing a same to different reverses it.
 */
export function decideAccounts(db: LedgerDb, accountA: string, accountB: string, decision: 'same' | 'different',
  splitChoices?: Record<number, SplitChoice>): Promise<void> {
  const [a, b] = accountA < accountB ? [accountA, accountB] : [accountB, accountA];
  return serialized(() => db.transaction(async () => {
    const la = await db.get<{ id: number }>('SELECT ledger_account_id AS id FROM accounts WHERE account_id = ?', a);
    const lb = await db.get<{ id: number }>('SELECT ledger_account_id AS id FROM accounts WHERE account_id = ?', b);
    if (!la || !lb) throw new Error('Account not found.');
    // Linking a manual account to a bank account is a later step (MERGER §2.4): refused here, not only in the picker (audit C5).
    if (await db.get("SELECT 1 AS x FROM accounts WHERE account_id IN (?, ?) AND source = 'manual'", a, b))
      throw new Error('A manual account can’t be joined to a bank account.');
    const prev = await db.get<{ decision: string; prev_ledger_account_id: number | null; moved_accounts: string | null }>(
      'SELECT decision, prev_ledger_account_id, moved_accounts FROM account_identity_decisions WHERE plaid_account_a = ? AND plaid_account_b = ?', a, b);
    let prevId = prev?.prev_ledger_account_id ?? null;
    let moved: string[] = prev?.moved_accounts ? JSON.parse(prev.moved_accounts) : [];
    if (decision === 'same' && prev?.decision !== 'same') {
      if (la.id !== lb.id && await differentBetween(db, la.id, lb.id)) {
        throw new Error('You said one of these accounts is different from the other. Change that answer first.');
      }
      // b's whole group joins a's, so earlier answers about either group still hold.
      prevId = lb.id;
      moved = await moveLedgerGroup(db, lb.id, la.id);
    }
    if (decision === 'different' && prev?.decision === 'same' && prevId != null && moved.length) {
      // Move exactly the accounts this answer moved back to their own permanent account.
      const now = await db.get<{ id: number }>('SELECT ledger_account_id AS id FROM accounts WHERE account_id = ?', moved[0]);
      // Profiles follow from the previewed snapshot (P1); refused here if the preview wasn't confirmed.
      await restoreSplit(db, now?.id ?? la.id, prevId, splitChoices);
      await db.run(
        `UPDATE accounts SET ledger_account_id = ? WHERE account_id IN (SELECT value FROM json_each(?))`, prevId, JSON.stringify(moved));
      for (const h of accountMergeHooks) await h(db, { from_ledger_account_id: now?.id ?? la.id, to_ledger_account_id: prevId, reversed: true });
      moved = [];
    }
    await db.run(
      `INSERT INTO account_identity_decisions (plaid_account_a, plaid_account_b, decision, prev_ledger_account_id, moved_accounts)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(plaid_account_a, plaid_account_b) DO UPDATE SET decision = excluded.decision, decided_at = datetime('now'),
         prev_ledger_account_id = excluded.prev_ledger_account_id, moved_accounts = excluded.moved_accounts`,
      a, b, decision, prevId, JSON.stringify(moved));
    await markDuplicates(db);
  }));
}

// ---- use: Business, Personal or Needs a decision (1B.1) -------------------------------

/** An account's default applies only to transactions that arrive after it's set. */
export async function setAccountDefaultUse(db: LedgerDb, account_id: string, use: AccountUse) {
  await db.run('UPDATE accounts SET default_use = ? WHERE account_id = ?', use, account_id);
}

export type UseReviewRequest = { account_id: string; from: string; to: string; target: Use; includeMine?: boolean };
/** Applying needs the token of the preview you saw; if the rows changed since, nothing is written (audit A5). */
export type UseReviewApply = UseReviewRequest & { token: string };

/** A short fingerprint of exactly which rows a preview covers and their values. */
function fingerprint(parts: string[]): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (const ch of parts.join('\n')) {
    const c = ch.codePointAt(0)!;
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${parts.length}-${(h2 >>> 0).toString(36)}${(h1 >>> 0).toString(36)}`;
}
export const PREVIEW_CHANGED = 'These transactions changed since the preview. Nothing was changed; check the new preview.';
/** One group per use, source and currency: amounts in different or unchecked currencies are never added together. */
export type UseReviewGroup = { use: Use; source: string; currency_code: string | null; currency_state: CurrencyState; count: number; money_in_cents: number; money_out_cents: number; will_change: number };
export type UseReviewPreview = { groups: UseReviewGroup[]; will_change: number; left_alone_mine: number; token: string };

/** The rows a historical review changes. Preview and apply both use this, so the preview is exact. */
function useReviewRows(db: LedgerDb, r: UseReviewRequest) {
  return db.all<{ transaction_id: string; use: Use; use_source: string | null; use_decided_at: string | null; amount_cents: number;
    currency_code: string | null; currency_state: CurrencyState; changes: number }>(
    `SELECT transaction_id, use, use_source, use_decided_at, amount_cents, currency_code, currency_state,
            CASE WHEN use <> ? AND (COALESCE(use_source, '') <> 'you' OR ? = 1) THEN 1 ELSE 0 END AS changes
       FROM transactions WHERE account_id = ? AND date >= ? AND date <= ? ORDER BY transaction_id`,
    r.target, r.includeMine ? 1 : 0, r.account_id, r.from, r.to);
}
const useToken = (r: UseReviewRequest, rows: Awaited<ReturnType<typeof useReviewRows>>) =>
  fingerprint([`${r.account_id}|${r.from}|${r.to}|${r.target}|${r.includeMine ? 1 : 0}`,
    ...rows.map((x) => `${x.transaction_id}|${x.use}|${x.use_source ?? ''}|${x.use_decided_at ?? ''}|${x.amount_cents}|${x.currency_code ?? ''}|${x.currency_state}|${x.changes}`)]);

/** "Review Past Transactions for This Account": counts and amounts per current state and source. Changes nothing. */
export async function useReviewPreview(db: LedgerDb, r: UseReviewRequest): Promise<UseReviewPreview> {
  const rows = await useReviewRows(db, r);
  const groups = new Map<string, UseReviewGroup>();
  let left = 0;
  for (const x of rows) {
    const source = x.use_source ?? 'none';
    const k = `${x.use}|${source}|${x.currency_state}|${x.currency_code ?? ''}`;
    const g = groups.get(k) ?? { use: x.use, source, currency_code: x.currency_code, currency_state: x.currency_state, count: 0, money_in_cents: 0, money_out_cents: 0, will_change: 0 };
    g.count++;
    if (x.amount_cents < 0) g.money_in_cents -= x.amount_cents;
    else g.money_out_cents += x.amount_cents;
    g.will_change += x.changes;
    groups.set(k, g);
    if (!x.changes && x.use !== r.target && x.use_source === 'you') left++;
  }
  const list = [...groups.values()].sort((a, b) => a.use.localeCompare(b.use) || a.source.localeCompare(b.source)
    || (a.currency_code ?? '').localeCompare(b.currency_code ?? '') || a.currency_state.localeCompare(b.currency_state));
  return { groups: list, will_change: list.reduce((a, g) => a + g.will_change, 0), left_alone_mine: left, token: useToken(r, rows) };
}

/** Applies a historical review and keeps what each row was, for Undo. */
export function applyUseReview(db: LedgerDb, r: UseReviewApply): Promise<{ id: number; changed: number }> {
  return serialized(async () => {
    let out = { id: 0, changed: 0 };
    await db.transaction(async () => {
      const all = await useReviewRows(db, r);
      if (!r.token || useToken(r, all) !== r.token) throw new Error(PREVIEW_CHANGED);
      const rows = all.filter((x) => x.changes);
      await db.run('INSERT INTO use_reviews (account_id, date_from, date_to, target, include_mine, rows_changed) VALUES (?, ?, ?, ?, ?, ?)',
        r.account_id, r.from, r.to, r.target, r.includeMine ? 1 : 0, rows.length);
      const rev = await db.get<{ id: number; applied_at: string }>('SELECT id, applied_at FROM use_reviews WHERE id = last_insert_rowid()');
      if (!rev) throw new Error('review not saved');
      for (const x of rows) {
        await db.run('INSERT INTO use_review_rows (review_id, transaction_id, old_use, old_source, old_decided_at) VALUES (?, ?, ?, ?, ?)',
          rev.id, x.transaction_id, x.use, x.use_source, x.use_decided_at);
        await db.run("UPDATE transactions SET use = ?, is_business = ?, use_source = 'you', use_decided_at = ? WHERE transaction_id = ?",
          r.target, r.target === 'business' ? 1 : 0, rev.applied_at, x.transaction_id);
      }
      out = { id: rev.id, changed: rows.length };
    });
    return out;
  });
}

export type UseReview = { id: number; account_id: string; date_from: string; date_to: string; target: Use; include_mine: number; rows_changed: number; applied_at: string; undone_at: string | null };

export function useReviews(db: LedgerDb, account_id?: string): Promise<UseReview[]> {
  return db.all<UseReview>(
    `SELECT id, account_id, date_from, date_to, target, include_mine, rows_changed, applied_at, undone_at FROM use_reviews
      ${account_id ? 'WHERE account_id = ?' : ''} ORDER BY id DESC`, ...(account_id ? [account_id] : []));
}

/**
 * Undo restores each row the review changed, unless you've changed that row again
 * since; those are left as you set them and counted.
 */
export function undoUseReview(db: LedgerDb, id: number): Promise<{ restored: number; kept: number }> {
  return serialized(async () => {
    let out = { restored: 0, kept: 0 };
    await db.transaction(async () => {
      const rev = await db.get<UseReview>('SELECT * FROM use_reviews WHERE id = ?', id);
      if (!rev || rev.undone_at) throw new Error('Nothing to undo.');
      const rows = await db.all<{ transaction_id: string; old_use: Use; old_source: string | null; old_decided_at: string | null; unchanged: number | null }>(
        `SELECT r.transaction_id, r.old_use, r.old_source, r.old_decided_at,
                (SELECT 1 FROM transactions t WHERE t.transaction_id = r.transaction_id AND t.use = ? AND t.use_source = 'you' AND t.use_decided_at = ?) AS unchanged
           FROM use_review_rows r WHERE r.review_id = ?`, rev.target, rev.applied_at, id);
      for (const x of rows) {
        if (!x.unchanged) {
          out.kept++;
          continue;
        }
        await db.run('UPDATE transactions SET use = ?, is_business = ?, use_source = ?, use_decided_at = ? WHERE transaction_id = ?',
          x.old_use, x.old_use === 'business' ? 1 : 0, x.old_source, x.old_decided_at, x.transaction_id);
        out.restored++;
      }
      await db.run("UPDATE use_reviews SET undone_at = datetime('now') WHERE id = ?", id);
    });
    return out;
  });
}

// ---- transfer pairs (1B.2) ------------------------------------------------------------

/**
 * Candidate pairs: opposite amounts equal to the cent, within 5 days, between two
 * different permanent accounts, both posted and real, neither categorized by you
 * nor already in a confirmed pair, with at least one piece of supporting evidence.
 * Existing links (rejected ones included) are kept, so a rejection is never re-suggested.
 */
const TRANSFER_EVIDENCE = `TRIM(
    CASE WHEN o.plaid_primary IN ('TRANSFER_OUT', 'TRANSFER_IN') OR i.plaid_primary IN ('TRANSFER_OUT', 'TRANSFER_IN')
           OR COALESCE(o.plaid_detailed, '') LIKE '%CREDIT_CARD_PAYMENT%' OR COALESCE(i.plaid_detailed, '') LIKE '%CREDIT_CARD_PAYMENT%'
         THEN 'bank_says_transfer ' ELSE '' END ||
    CASE WHEN (length(COALESCE(ia.mask, '')) >= 4 AND (COALESCE(o.description, '') || ' ' || COALESCE(o.merchant, '')) LIKE '%' || ia.mask || '%')
           OR (length(COALESCE(oa.mask, '')) >= 4 AND (COALESCE(i.description, '') || ' ' || COALESCE(i.merchant, '')) LIKE '%' || oa.mask || '%')
           OR (length(ia.name) >= 4 AND COALESCE(o.description, '') LIKE '%' || ia.name || '%')
           OR (length(oa.name) >= 4 AND COALESCE(i.description, '') LIKE '%' || oa.name || '%')
         THEN 'mentions_account ' ELSE '' END ||
    CASE WHEN COALESCE(ia.type, '') = 'credit' AND COALESCE(oa.type, '') <> 'credit'
           AND (upper(COALESCE(i.description, '') || ' ' || COALESCE(o.description, '')) LIKE '%PAYMENT%'
             OR upper(COALESCE(i.description, '') || ' ' || COALESCE(o.description, '')) LIKE '%AUTOPAY%'
             OR upper(COALESCE(i.description, '') || ' ' || COALESCE(o.description, '')) LIKE '%PYMT%')
         THEN 'card_payment' ELSE '' END)`;

const rowReal = (t: string, d: string) =>
  `((COALESCE(${d}.verdict, '') = '' AND ${t}.duplicate_of IS NULL) OR COALESCE(${d}.verdict, '') = 'both_real')`;

export const TRANSFER_SUGGEST_SQL = `
INSERT OR IGNORE INTO transfer_links (out_id, in_id, status, evidence, source)
SELECT o.transaction_id, i.transaction_id, 'suggested', ev, 'foxrain' FROM (
  SELECT o.transaction_id AS oid, i.transaction_id AS iid, ${TRANSFER_EVIDENCE} AS ev
    FROM transactions o
    JOIN accounts oa ON oa.account_id = o.account_id
    JOIN transactions i ON i.amount_cents = -o.amount_cents AND i.account_id <> o.account_id
    JOIN accounts ia ON ia.account_id = i.account_id
    LEFT JOIN duplicate_decisions od ON od.transaction_id = o.transaction_id AND od.superseded_at IS NULL
    LEFT JOIN duplicate_decisions idd ON idd.transaction_id = i.transaction_id AND idd.superseded_at IS NULL
   WHERE o.amount_cents > 0 AND o.pending = 0 AND i.pending = 0
     AND abs(julianday(o.date) - julianday(i.date)) <= 5
     AND COALESCE(oa.ledger_account_id, -1) <> COALESCE(ia.ledger_account_id, -2)
     AND ${SAME_CURRENCY('o', 'i')}
     AND ${rowReal('o', 'od')} AND ${rowReal('i', 'idd')}
     AND NOT EXISTS (SELECT 1 FROM refund_links r WHERE r.status = 'confirmed' AND r.refund_id IN (o.transaction_id, i.transaction_id))
     AND COALESCE(o.category_source, '') <> 'you' AND COALESCE(i.category_source, '') <> 'you'
     AND NOT EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed'
                      AND (k.out_id IN (o.transaction_id, i.transaction_id) OR k.in_id IN (o.transaction_id, i.transaction_id)))
) x JOIN transactions o ON o.transaction_id = x.oid JOIN transactions i ON i.transaction_id = x.iid
WHERE x.ev <> ''`;

/** Creates new transfer suggestions and drops suggestions that no longer hold. Never changes a row. */
export async function findTransfers(db: LedgerDb) {
  await db.run(
    `DELETE FROM transfer_links WHERE status = 'suggested' AND (
        NOT EXISTS (SELECT 1 FROM transactions t WHERE t.transaction_id = transfer_links.out_id AND t.pending = 0)
     OR NOT EXISTS (SELECT 1 FROM transactions t WHERE t.transaction_id = transfer_links.in_id AND t.pending = 0)
     OR NOT EXISTS (SELECT 1 FROM transactions o JOIN transactions i ON i.transaction_id = transfer_links.in_id
                     WHERE o.transaction_id = transfer_links.out_id AND i.amount_cents = -o.amount_cents AND o.amount_cents > 0
                       AND abs(julianday(o.date) - julianday(i.date)) <= 5 AND ${SAME_CURRENCY('o', 'i')})
     OR EXISTS (SELECT 1 FROM refund_links r WHERE r.status = 'confirmed' AND r.refund_id IN (transfer_links.out_id, transfer_links.in_id))
     OR EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed' AND k.id <> transfer_links.id
                 AND (k.out_id IN (transfer_links.out_id, transfer_links.in_id) OR k.in_id IN (transfer_links.out_id, transfer_links.in_id))))`);
  await db.run(TRANSFER_SUGGEST_SQL);
}

export type TransferLink = {
  id: number; status: 'suggested' | 'confirmed' | 'rejected' | 'needs_review'; evidence: string | null;
  out: TxnRow; in: TxnRow | null;
  /** Another open suggestion shares a row with this one: it's never treated as a pair until you choose. */
  ambiguous: boolean;
};

/** Open transfer questions (suggested and changed pairs), or all links with a status. */
/** With a period, only pairs with a side dated in it, as Review counts them; the other side is shown as context. */
export async function transferLinks(db: LedgerDb, ctx: ProfileContext, statuses: string[] = ['suggested', 'needs_review'], period?: { from: string; to: string }): Promise<TransferLink[]> {
  const inProfile = profileScope(ctx, 'review');
  const links = await db.all<{ id: number; status: TransferLink['status']; evidence: string | null; out_id: string; in_id: string; shared: number }>(
    `SELECT l.id, l.status, l.evidence, l.out_id, l.in_id,
            (SELECT COUNT(*) FROM transfer_links k WHERE k.id <> l.id AND k.status IN ('suggested', 'needs_review')
               AND (k.out_id IN (l.out_id, l.in_id) OR k.in_id IN (l.out_id, l.in_id))) AS shared
       FROM transfer_links l WHERE l.status IN (SELECT value FROM json_each(?))
        -- P3: one side must be both in this profile and in the period, as Review's count asks.
        AND EXISTS (SELECT 1 ${TXN_FROM} WHERE t.transaction_id IN (l.out_id, l.in_id) AND ${inProfile}
                      AND (? IS NULL OR (t.date >= ? AND t.date <= ?)))
      ORDER BY l.out_id, l.id`, JSON.stringify(statuses), period?.from ?? null, period?.from ?? null, period?.to ?? null);
  const out: TransferLink[] = [];
  for (const l of links) {
    const o = await transactionById(db, l.out_id);
    const i = await transactionById(db, l.in_id);
    if (!o && !i) continue;
    out.push({ id: l.id, status: l.status, evidence: l.evidence, out: (o ?? i)!, in: o ? i : null, ambiguous: l.shared > 0 });
  }
  return out;
}

const TRANSFER_CATEGORY = 'Transfer between Accounts';

/**
 * Confirm moves both rows to "Transfer between Accounts" (source transfer). Not a
 * transfer remembers the pair and never suggests it again; on a confirmed pair it
 * also puts both categories back as they were.
 */
export function decideTransfer(db: LedgerDb, id: number, action: 'confirm' | 'reject'): Promise<void> {
  return serialized(() => decideTransferNow(db, id, action));
}

/** A transfer you entered between two manual accounts is your answer already. */

function decideTransferNow(db: LedgerDb, id: number, action: 'confirm' | 'reject'): Promise<void> {
  return db.transaction(() => decideTransferIn(db, id, action));
}

/** A transfer decision, run inside the caller's transaction. */
function decideTransferIn(db: LedgerDb, id: number, action: 'confirm' | 'reject'): Promise<void> {
  return ((async () => {
    const l = await db.get<{ id: number; status: string; out_id: string; in_id: string;
      out_prev_category_id: number | null; out_prev_category_source: string | null; in_prev_category_id: number | null; in_prev_category_source: string | null }>(
      'SELECT * FROM transfer_links WHERE id = ?', id);
    if (!l) throw new Error('Transfer not found.');
    const was = l.status;
    // Repeating an answer changes nothing (a second click must not overwrite the saved categories).
    if ((action === 'confirm' && was === 'confirmed') || (action === 'reject' && was === 'rejected')) return;
    if (action === 'confirm') {
      const cat = await db.get<{ id: number }>('SELECT id FROM categories WHERE name IN (?, ?)', ...starterSpellings(TRANSFER_CATEGORY));
      if (!cat) throw new Error(`The category "${TRANSFER_CATEGORY}" is missing.`);
      const o = await db.get<{ amount_cents: number; date: string; category_id: number | null; category_source: string | null }>(
        'SELECT amount_cents, date, category_id, category_source FROM transactions WHERE transaction_id = ?', l.out_id);
      const i = await db.get<{ amount_cents: number; date: string; category_id: number | null; category_source: string | null }>(
        'SELECT amount_cents, date, category_id, category_source FROM transactions WHERE transaction_id = ?', l.in_id);
      if (!o || !i) throw new Error('One side of this transfer is no longer in your books.');
      // The pair must still match now, not only when it was suggested (audit A2).
      const ok = await db.get<{ amounts: number; posted: number; dates: number; currency: number; accounts: number; real: number }>(
        `SELECT (o.amount_cents > 0 AND i.amount_cents = -o.amount_cents) AS amounts, (o.pending = 0 AND i.pending = 0) AS posted,
                (abs(julianday(o.date) - julianday(i.date)) <= 5) AS dates, ${SAME_CURRENCY('o', 'i')} AS currency,
                (COALESCE(oa.ledger_account_id, -1) <> COALESCE(ia.ledger_account_id, -2)) AS accounts,
                (${rowReal('o', 'od')} AND ${rowReal('i', 'idd')}) AS real
           FROM transactions o JOIN accounts oa ON oa.account_id = o.account_id
           JOIN transactions i ON i.transaction_id = ? JOIN accounts ia ON ia.account_id = i.account_id
           LEFT JOIN duplicate_decisions od ON od.transaction_id = o.transaction_id AND od.superseded_at IS NULL
           LEFT JOIN duplicate_decisions idd ON idd.transaction_id = i.transaction_id AND idd.superseded_at IS NULL
          WHERE o.transaction_id = ?`, l.in_id, l.out_id);
      const why = !ok ? 'one side is missing' : !ok.amounts ? 'the amounts differ' : !ok.posted ? 'one side is still pending'
        : !ok.dates ? 'the dates are more than 5 days apart' : !ok.currency ? 'the currencies differ or aren’t checked'
        : !ok.accounts ? 'both sides are in the same account' : !ok.real ? 'one side is a duplicate' : null;
      if (why) throw new Error(`This is no longer a matching transfer: ${why}. It stays in Review.`);
      if (await db.get("SELECT 1 AS x FROM refund_links WHERE status = 'confirmed' AND refund_id IN (?, ?)", l.out_id, l.in_id))
        throw new Error('One side is already a confirmed refund.');
      // On a changed pair the categories saved when it was first confirmed are kept.
      const keepPrev = was === 'needs_review' && (l.out_prev_category_source != null || l.out_prev_category_id != null);
      await db.run(
        `UPDATE transfer_links SET status = 'confirmed', decided_at = datetime('now'), source = 'you',
           out_amount_cents = ?, in_amount_cents = ?, out_date = ?, in_date = ?,
           out_prev_category_id = ?, out_prev_category_source = ?, in_prev_category_id = ?, in_prev_category_source = ?
         WHERE id = ?`,
        o.amount_cents, i.amount_cents, o.date, i.date,
        keepPrev ? l.out_prev_category_id : o.category_id, keepPrev ? l.out_prev_category_source : o.category_source,
        keepPrev ? l.in_prev_category_id : i.category_id, keepPrev ? l.in_prev_category_source : i.category_source, id);
      await db.run("UPDATE transactions SET category_id = ?, category_source = 'transfer' WHERE transaction_id IN (?, ?)", cat.id, l.out_id, l.in_id);
      // Other suggestions for either row no longer apply, refund ones included (audit A3).
      await db.run(
        "DELETE FROM transfer_links WHERE id <> ? AND status IN ('suggested', 'needs_review') AND (out_id IN (?, ?) OR in_id IN (?, ?))",
        id, l.out_id, l.in_id, l.out_id, l.in_id);
      await db.run("DELETE FROM refund_links WHERE status IN ('suggested', 'needs_review') AND refund_id IN (?, ?)", l.out_id, l.in_id);
    } else {
      if (was === 'confirmed' || was === 'needs_review') await restoreTransferCategories(db, l);
      await db.run("UPDATE transfer_links SET status = 'rejected', decided_at = datetime('now'), source = 'you' WHERE id = ?", id);
    }
  })());
}

async function restoreTransferCategories(db: LedgerDb, l: { out_id: string; in_id: string;
  out_prev_category_id: number | null; out_prev_category_source: string | null; in_prev_category_id: number | null; in_prev_category_source: string | null }) {
  await db.run("UPDATE transactions SET category_id = ?, category_source = ? WHERE transaction_id = ? AND category_source = 'transfer'",
    l.out_prev_category_id, l.out_prev_category_source, l.out_id);
  await db.run("UPDATE transactions SET category_id = ?, category_source = ? WHERE transaction_id = ? AND category_source = 'transfer'",
    l.in_prev_category_id, l.in_prev_category_source, l.in_id);
}

/**
 * After a sync: a confirmed transfer or refund whose rows the bank changed or removed
 * goes back to Review, and the categories it set are put back as they were.
 */
async function recheckLinks(db: LedgerDb) {
  const changed = await db.all<{ id: number; out_id: string; in_id: string; out_prev_category_id: number | null; out_prev_category_source: string | null;
    in_prev_category_id: number | null; in_prev_category_source: string | null }>(
    `SELECT l.* FROM transfer_links l
       LEFT JOIN transactions o ON o.transaction_id = l.out_id LEFT JOIN transactions i ON i.transaction_id = l.in_id
      WHERE l.status = 'confirmed' AND (o.transaction_id IS NULL OR i.transaction_id IS NULL
        OR o.amount_cents <> l.out_amount_cents OR i.amount_cents <> l.in_amount_cents OR o.date <> l.out_date OR i.date <> l.in_date
        -- a currency-only correction too (audit B1)
        OR NOT ${SAME_CURRENCY('o', 'i')})`);
  for (const l of changed) {
    await restoreTransferCategories(db, l);
    await db.run("UPDATE transfer_links SET status = 'needs_review' WHERE id = ?", l.id);
  }
  const refunds = await db.all<{ id: number; refund_id: string; prev_category_id: number | null; prev_category_source: string | null }>(
    `SELECT l.id, l.refund_id, l.prev_category_id, l.prev_category_source FROM refund_links l
       LEFT JOIN transactions r ON r.transaction_id = l.refund_id LEFT JOIN transactions p ON p.transaction_id = l.purchase_id
      WHERE l.status = 'confirmed' AND (r.transaction_id IS NULL OR p.transaction_id IS NULL
        OR -r.amount_cents <> l.amount_cents OR p.amount_cents <> l.purchase_amount_cents OR NOT ${SAME_CURRENCY('r', 'p')})`);
  for (const l of refunds) {
    await db.run("UPDATE transactions SET category_id = ?, category_source = ? WHERE transaction_id = ? AND category_source = 'refund'",
      l.prev_category_id, l.prev_category_source === 'none' ? null : l.prev_category_source, l.refund_id);
    await db.run("UPDATE refund_links SET status = 'needs_review', reason = 'changed' WHERE id = ?", l.id);
  }
}

// ---- refunds (1B.3) -------------------------------------------------------------------

/** Money in whose description or bank category says refund, reversal or chargeback. */
const REFUND_WORDS = `t.amount_cents < 0 AND (
     upper(COALESCE(t.description, '') || ' ' || COALESCE(t.merchant, '')) LIKE '%REFUND%'
  OR upper(COALESCE(t.description, '') || ' ' || COALESCE(t.merchant, '')) LIKE '%REVERSAL%'
  OR upper(COALESCE(t.description, '') || ' ' || COALESCE(t.merchant, '')) LIKE '%REVERSED%'
  OR upper(COALESCE(t.description, '') || ' ' || COALESCE(t.merchant, '')) LIKE '%CHARGEBACK%'
  OR upper(COALESCE(t.plaid_detailed, '')) LIKE '%REFUND%')`;

/**
 * Suggests each new refund against the latest earlier purchase from the same
 * merchant that still has room for it. Flags instead of suggesting when the refund
 * is larger than what's left of any purchase, when you also earn from that merchant,
 * or when the refund sits in an income category. Never changes a row.
 */
export async function findRefunds(db: LedgerDb) {
  // A suggestion that no longer holds goes: the credit became a charge, changed merchant or
  // currency, or joined a confirmed transfer (audit A3).
  await db.run(
    `DELETE FROM refund_links WHERE status = 'suggested' AND (
        NOT EXISTS (SELECT 1 FROM transactions r JOIN transactions p ON p.transaction_id = refund_links.purchase_id
                     WHERE r.transaction_id = refund_links.refund_id AND r.amount_cents < 0 AND p.amount_cents > 0 AND r.pending = 0
                       AND lower(COALESCE(r.merchant, '')) = lower(COALESCE(p.merchant, '')) AND p.date <= r.date AND ${SAME_CURRENCY('r', 'p')})
     OR EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed' AND refund_links.refund_id IN (k.out_id, k.in_id)))`);
  await db.run(
    `DELETE FROM refund_links WHERE status = 'needs_review' AND purchase_id = '' AND EXISTS (
       SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed' AND refund_links.refund_id IN (k.out_id, k.in_id))`);
  const refunds = await db.all<{ transaction_id: string; amount_cents: number; date: string; merchant: string | null; kind: string | null }>(
    `SELECT t.transaction_id, t.amount_cents, t.date, t.merchant, c.kind ${TXN_FROM}
      WHERE ${REFUND_WORDS} AND t.pending = 0 AND ${REAL} AND COALESCE(t.category_source, '') NOT IN ('you', 'refund', 'transfer')
        AND NOT EXISTS (SELECT 1 FROM refund_links r WHERE r.refund_id = t.transaction_id)
        AND NOT EXISTS (SELECT 1 FROM transfer_links k WHERE k.status = 'confirmed' AND t.transaction_id IN (k.out_id, k.in_id))`);
  for (const r of refunds) {
    const amount = -r.amount_cents;
    const flag = (reason: string) => db.run(
      "INSERT OR IGNORE INTO refund_links (refund_id, purchase_id, amount_cents, status, reason) VALUES (?, '', ?, 'needs_review', ?)",
      r.transaction_id, amount, reason);
    if (r.merchant) {
      const earns = await db.get<{ n: number }>(
        `SELECT COUNT(*) AS n ${TXN_FROM} WHERE lower(t.merchant) = lower(?) AND t.transaction_id <> ? AND t.amount_cents < 0
            AND c.kind = 'income' AND COALESCE(t.category_source, '') <> 'refund' AND NOT (${REFUND_WORDS})`, r.merchant, r.transaction_id);
      if (earns?.n) {
        await flag('income_merchant');
        continue;
      }
      const purchases = await db.all<{ transaction_id: string; amount_cents: number; linked: number }>(
        `SELECT t.transaction_id, t.amount_cents,
                COALESCE((SELECT SUM(l.amount_cents) FROM refund_links l WHERE l.purchase_id = t.transaction_id AND l.status = 'confirmed'), 0) AS linked
           ${TXN_FROM} JOIN transactions rr ON rr.transaction_id = ?
          WHERE lower(t.merchant) = lower(?) AND t.amount_cents > 0 AND t.pending = 0 AND ${REAL} AND c.kind = 'expense' AND t.date <= ?
            AND ${SAME_CURRENCY('t', 'rr')}
          ORDER BY t.date DESC, t.transaction_id`, r.transaction_id, r.merchant, r.date);
      const fit = purchases.find((p) => p.amount_cents - p.linked >= amount);
      if (fit) {
        await db.run("INSERT OR IGNORE INTO refund_links (refund_id, purchase_id, amount_cents, status) VALUES (?, ?, ?, 'suggested')",
          r.transaction_id, fit.transaction_id, amount);
        continue;
      }
      if (purchases.length) {
        await flag('too_large');
        continue;
      }
    }
    if (r.kind === 'income') await flag('income_category');
  }
}

export type RefundLink = {
  id: number; status: 'suggested' | 'confirmed' | 'rejected' | 'needs_review';
  reason: 'too_large' | 'income_merchant' | 'income_category' | 'changed' | null;
  amount_cents: number; refund: TxnRow; purchase: TxnRow | null;
  purchase_category: string | null;
  /** Set when the refund is in a later month than the purchase: it reduces that later month's expenses. */
  later_month: string | null;
};

/** With a period, only refunds dated in it, as Review counts them. */
export async function refundLinks(db: LedgerDb, ctx: ProfileContext, statuses: string[] = ['suggested', 'needs_review'], period?: { from: string; to: string }): Promise<RefundLink[]> {
  const inProfile = profileScope(ctx, 'review');
  const links = await db.all<{ id: number; status: RefundLink['status']; reason: RefundLink['reason']; amount_cents: number; refund_id: string; purchase_id: string }>(
    `SELECT id, status, reason, amount_cents, refund_id, purchase_id FROM refund_links l WHERE status IN (SELECT value FROM json_each(?))
        AND (? IS NULL OR EXISTS (SELECT 1 FROM transactions t WHERE t.transaction_id = l.refund_id AND t.date >= ? AND t.date <= ?))
        AND (${inProfile === '1' ? '1' : `EXISTS (SELECT 1 ${TXN_FROM} WHERE t.transaction_id = l.refund_id AND ${inProfile})`})
      ORDER BY id`,
    JSON.stringify(statuses), period?.from ?? null, period?.from ?? null, period?.to ?? null);
  const out: RefundLink[] = [];
  for (const l of links) {
    const refund = await transactionById(db, l.refund_id);
    if (!refund) continue;
    const purchase = l.purchase_id ? await transactionById(db, l.purchase_id) : null;
    const cat = purchase?.category_id == null ? null : await db.get<{ name: string }>('SELECT name FROM categories WHERE id = ?', purchase.category_id);
    const later = purchase && purchase.date.slice(0, 7) !== refund.date.slice(0, 7) ? refund.date.slice(0, 7) : null;
    out.push({ id: l.id, status: l.status, reason: l.reason, amount_cents: l.amount_cents, refund, purchase, purchase_category: cat?.name ?? null, later_month: later });
  }
  return out;
}

/**
 * Confirm puts the refund in the purchase's category (source refund). The refunds
 * linked to one purchase can't add up to more than it. Not a refund remembers the answer.
 */
export function decideRefund(db: LedgerDb, id: number, action: 'confirm' | 'reject'): Promise<void> {
  return serialized(() => db.transaction(async () => {
    const l = await db.get<{ id: number; status: string; refund_id: string; purchase_id: string; amount_cents: number;
      prev_category_id: number | null; prev_category_source: string | null }>('SELECT * FROM refund_links WHERE id = ?', id);
    if (!l) throw new Error('Refund not found.');
    if ((action === 'confirm' && l.status === 'confirmed') || (action === 'reject' && l.status === 'rejected')) return;
    if (action === 'confirm') {
      if (!l.purchase_id) throw new Error('There is no purchase to link this refund to.');
      const p = await db.get<{ amount_cents: number; category_id: number | null }>('SELECT amount_cents, category_id FROM transactions WHERE transaction_id = ?', l.purchase_id);
      const r = await db.get<{ amount_cents: number; category_id: number | null; category_source: string | null }>(
        'SELECT amount_cents, category_id, category_source FROM transactions WHERE transaction_id = ?', l.refund_id);
      if (!p || !r) throw new Error('The refund or its purchase is no longer in your books.');
      if (p.category_id == null) throw new Error('The purchase has no category yet.');
      // Still a refund of this purchase now, not only when suggested (audit A3).
      const ok = await db.get<{ x: number }>(
        `SELECT 1 AS x FROM transactions rr JOIN transactions t ON t.transaction_id = ? LEFT JOIN categories c ON c.id = t.category_id
           ${DUP_JOIN}
          WHERE rr.transaction_id = ? AND rr.amount_cents < 0 AND rr.pending = 0 AND t.amount_cents > 0 AND t.pending = 0
            AND c.kind = 'expense' AND ${REAL} AND t.date <= rr.date
            AND lower(COALESCE(rr.merchant, '')) = lower(COALESCE(t.merchant, '')) AND ${SAME_CURRENCY('rr', 't')}`, l.purchase_id, l.refund_id);
      if (!ok) throw new Error('This is no longer a refund of that purchase. It stays in Review.');
      if (await db.get("SELECT 1 AS x FROM transfer_links WHERE status = 'confirmed' AND ? IN (out_id, in_id)", l.refund_id))
        throw new Error('This credit is already a confirmed transfer.');
      const linked = await db.get<{ n: number | null }>(
        "SELECT SUM(amount_cents) AS n FROM refund_links WHERE purchase_id = ? AND status = 'confirmed' AND id <> ?", l.purchase_id, id);
      if ((linked?.n ?? 0) + -r.amount_cents > p.amount_cents) throw new Error('The refunds for this purchase would add up to more than the purchase.');
      await db.run(
        `UPDATE refund_links SET status = 'confirmed', reason = NULL, decided_at = datetime('now'), amount_cents = ?, purchase_amount_cents = ?,
           prev_category_id = CASE WHEN status = 'needs_review' AND prev_category_source IS NOT NULL THEN prev_category_id ELSE ? END,
           prev_category_source = CASE WHEN status = 'needs_review' AND prev_category_source IS NOT NULL THEN prev_category_source ELSE ? END
         WHERE id = ?`, -r.amount_cents, p.amount_cents, r.category_id, r.category_source ?? 'none', id);
      await db.run("UPDATE transactions SET category_id = ?, category_source = 'refund' WHERE transaction_id = ?", p.category_id, l.refund_id);
      await db.run("DELETE FROM refund_links WHERE refund_id = ? AND id <> ? AND status IN ('suggested', 'needs_review')", l.refund_id, id);
      await db.run("DELETE FROM transfer_links WHERE status IN ('suggested', 'needs_review') AND ? IN (out_id, in_id)", l.refund_id);
    } else {
      if (l.status === 'confirmed') {
        await db.run("UPDATE transactions SET category_id = ?, category_source = ? WHERE transaction_id = ? AND category_source = 'refund'",
          l.prev_category_id, l.prev_category_source === 'none' ? null : l.prev_category_source, l.refund_id);
      }
      await db.run("UPDATE refund_links SET status = 'rejected', decided_at = datetime('now') WHERE id = ?", id);
    }
  }));
}

// ---- currency (1B.5) ------------------------------------------------------------------

export type CurrencyRequest = { account_id: string; from: string; to: string };
export type CurrencyGroup = { state: CurrencyState; code: string | null; count: number; money_in_cents: number; money_out_cents: number; will_change: number };

const CURRENCY_CHANGES = "currency_state IN ('unknown', 'backfill_pending', 'backfill_failed')";

/** "Confirm Currency": counts and amounts by current state for an account and date range. Changes nothing. */
type CurrencyRow = { transaction_id: string; state: CurrencyState; code: string | null; amount_cents: number; changes: number };

/** One read of the range: the preview's groups and its token both come from these rows (Codex review on #24). */
async function currencyRows(db: LedgerDb, r: CurrencyRequest) {
  return db.all<CurrencyRow>(
    `SELECT transaction_id, currency_state AS state, currency_code AS code, amount_cents,
            CASE WHEN ${CURRENCY_CHANGES} THEN 1 ELSE 0 END AS changes
       FROM transactions WHERE account_id = ? AND date >= ? AND date <= ? ORDER BY transaction_id`, r.account_id, r.from, r.to);
}

function currencyToken(r: CurrencyRequest, rows: CurrencyRow[]) {
  return fingerprint([`${r.account_id}|${r.from}|${r.to}`, ...rows.map((x) => `${x.transaction_id}|${x.state}|${x.code ?? ''}|${x.amount_cents}`)]);
}

export async function currencyPreview(db: LedgerDb, r: CurrencyRequest): Promise<{ groups: CurrencyGroup[]; will_change: number; token: string }> {
  const rows = await currencyRows(db, r);
  const map = new Map<string, CurrencyGroup>();
  for (const x of rows) {
    const k = `${x.state}|${x.code ?? ''}`;
    const g: CurrencyGroup = map.get(k) ?? { state: x.state, code: x.code, count: 0, money_in_cents: 0, money_out_cents: 0, will_change: 0 };
    g.count++;
    if (x.amount_cents < 0) g.money_in_cents -= x.amount_cents;
    else g.money_out_cents += x.amount_cents;
    g.will_change += x.changes;
    map.set(k, g);
  }
  const groups = [...map.values()].sort((a, b) => String(a.state).localeCompare(String(b.state)) || (a.code ?? '').localeCompare(b.code ?? ''));
  return { groups, will_change: groups.reduce((a, g) => a + g.will_change, 0), token: currencyToken(r, rows) };
}

/** Confirms the unverified rows in the range as USD or another currency, recorded as yours with the time. */
export function confirmCurrency(db: LedgerDb, r: CurrencyRequest & { code: string; token: string }): Promise<number> {
  const code = r.code.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return Promise.reject(new Error('Enter a three-letter currency code, such as USD.'));
  return serialized(async () => {
    let n = 0;
    await db.transaction(async () => {
      if (!r.token || currencyToken(r, await currencyRows(db, r)) !== r.token) throw new Error(PREVIEW_CHANGED);
      const c = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM transactions WHERE account_id = ? AND date >= ? AND date <= ? AND ${CURRENCY_CHANGES}`,
        r.account_id, r.from, r.to);
      n = c?.n ?? 0;
      await db.run(
        `UPDATE transactions SET currency_code = ?, currency_state = ?, currency_source = 'you', currency_confirmed_at = datetime('now')
          WHERE account_id = ? AND date >= ? AND date <= ? AND ${CURRENCY_CHANGES}`,
        code, code === 'USD' ? 'confirmed_usd' : 'confirmed_foreign', r.account_id, r.from, r.to);
      await markDuplicates(db);
      await findTransfers(db);
      await findRefunds(db);
    });
    return n;
  });
}

export type ReferenceFigures = { income_cents: number; expense_cents: number; net_cents: number; months: string[]; app_version: string; captured_at: string };

/**
 * What Foxrain reported before the currency check, for the whole months inside from..to.
 * Shown next to a provisional report so history is never shown as $0 with no explanation.
 */
export async function referenceFigures(db: LedgerDb, from: string, to: string): Promise<ReferenceFigures | null> {
  const rows = await db.all<{ period: string; income_cents: number; expense_cents: number; net_cents: number; app_version: string; captured_at: string }>(
    "SELECT * FROM report_reference WHERE length(period) = 7 AND period || '-01' >= ? AND date(period || '-01', '+1 month', '-1 day') <= ? ORDER BY period",
    from, to);
  if (!rows.length) return null;
  return {
    income_cents: rows.reduce((a, r) => a + r.income_cents, 0),
    expense_cents: rows.reduce((a, r) => a + r.expense_cents, 0),
    net_cents: rows.reduce((a, r) => a + r.net_cents, 0),
    months: rows.map((r) => r.period),
    app_version: rows[0].app_version,
    captured_at: rows[0].captured_at,
  };
}

export type AssessmentRow = { year: string; item_id: string; institution_name: string | null; linked: number; rows: number; income_cents: number; expense_cents: number };

/** The currency check summary captured in the upgrade, until you've seen it. */
export function currencyAssessment(db: LedgerDb, includeSeen = false): Promise<AssessmentRow[]> {
  return db.all<AssessmentRow>(
    `SELECT year, item_id, institution_name, linked, rows, income_cents, expense_cents FROM currency_assessment
      ${includeSeen ? '' : 'WHERE seen_at IS NULL'} ORDER BY year DESC, institution_name`);
}

export async function markAssessmentSeen(db: LedgerDb) {
  await db.run("UPDATE currency_assessment SET seen_at = datetime('now') WHERE seen_at IS NULL");
}

/** Accounts for the currency and use pickers, including ones with no recent sync. */
export function allAccounts(db: LedgerDb) {
  return db.all<{ account_id: string; name: string; mask: string | null; institution_name: string | null; default_use: AccountUse; type: string | null;
    source: 'bank' | 'manual' }>(
    `SELECT a.account_id, a.name, a.mask, b.institution_name, a.default_use, a.type, a.source
       FROM accounts a JOIN bank_items b ON b.item_id = a.item_id ORDER BY a.source, b.institution_name, a.name, a.mask`);
}

/**
 * Disconnects a bank at Plaid (through the server) and deletes its accounts
 * and transactions here. If the server no longer knows the bank, the local
 * copy is still removed.
 */
/** P1 (P01): Remove bank deletes history, so it's refused in every case until it returns as Disconnect (next-phase 2A). */
export const REMOVE_BANK_UNAVAILABLE = 'Remove bank isn’t available yet. It will come back as Disconnect, which keeps your history.';

export function removeBank(db: LedgerDb, api: Api, item_id: string): Promise<void> {
  // The old delete (accounts, transactions, splits, receipts) is gone from this release on purpose:
  // refused here, in the backend, whatever the caller, with Master only or any number of profiles.
  void db; void api; void item_id;
  return Promise.reject(new Error(REMOVE_BANK_UNAVAILABLE));
}

// ---- F2 · account coverage ------------------------------------------------------------------
// Each account's history as intervals, each with the evidence behind it (profiles plan F2).
// Worked out from the sync log and the rows received, never edited by hand. A statement you
// check adds a confirmed interval that holds only while the rows it matched stay the same.

export type CoverageState = 'provider_limited' | 'unknown_start' | 'opened' | 'provider_complete' | 'gap' | 'gap_closed' | 'confirmed' | 'invalidated';
export type CoverageInterval = { id?: number; ledger_account_id: number; from_date: string; to_date: string; state: CoverageState; evidence: string | null; source: 'sync' | 'you' | 'statement' };

/** Plaid history window: Foxrain asks for 730 days before the first link. */
export const HISTORY_WINDOW_DAYS = 730;
/** The start of time for an interval with no earlier bound. */
const EARLIEST = '1900-01-01';
const COVERED: CoverageState[] = ['provider_complete', 'gap_closed', 'confirmed', 'opened'];

const dayMs = 86_400_000;
const toDay = (d: Date) => d.toISOString().slice(0, 10);
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return toDay(new Date(Date.UTC(y, m - 1, d) + n * dayMs));
}

/** Records one sync attempt. Called from syncItem (ok) and syncBank (error). */
async function logSync(db: LedgerDb, e: { item_id: string; started_at: string; result: 'ok' | 'error'; cursor_before: string | null; cursor_after: string | null; history_status: string | null; error?: string | null }) {
  await db.run(
    `INSERT INTO sync_log (item_id, started_at, finished_at, result, cursor_before, cursor_after, history_status, error)
     VALUES (?, ?, datetime('now'), ?, ?, ?, ?, ?)`,
    e.item_id, e.started_at, e.result, e.cursor_before, e.cursor_after, e.history_status, e.error?.slice(0, 300) ?? null);
}

/** The intervals a ledger account's evidence supports today. */
async function deriveCoverage(db: LedgerDb, ledger_account_id: number, now: Date): Promise<CoverageInterval[]> {
  const today = toDay(now);
  const out: CoverageInterval[] = [];
  // 2B: after a restore, intervals that rest only on syncs from before it are marked restored.
  // They keep their state; only a sync made after the restore can verify anything new.
  const mark = Number((await db.get<{ value: string }>("SELECT value FROM ledger_meta WHERE key = 'restored_log_mark'"))?.value ?? NaN);
  const logIds = (e: Record<string, unknown>) => [...((e.sync_log as number[]) ?? []), ...((e.failed as number[]) ?? []),
    ...(typeof e.closed_by === 'number' ? [e.closed_by] : []), ...(typeof e.restarted_by === 'number' ? [e.restarted_by] : [])];
  const push = (from: string, to: string, state: CoverageState, evidence: Record<string, unknown>, source: 'sync' | 'you' = 'sync') => {
    const ids = logIds(evidence);
    if (Number.isFinite(mark) && ids.length && ids.every((i) => i <= mark)) evidence = { ...evidence, restored: true };
    if (from <= to) out.push({ ledger_account_id, from_date: from, to_date: to, state, evidence: JSON.stringify(evidence), source });
  };
  // The account first linked holds the evidence. A later link of the same account (a reconnect)
  // restarted its cursor, so it can't close anything: that waits for next-phase 2A.1.
  const first = await db.get<{ account_id: string; item_id: string; source: string; linked_at: string; opening_balance_date: string | null }>(
    `SELECT a.account_id, a.item_id, a.source, b.linked_at, a.opening_balance_date FROM accounts a JOIN bank_items b ON b.item_id = a.item_id
      WHERE a.ledger_account_id = ? ORDER BY b.linked_at, a.account_id LIMIT 1`, ledger_account_id);
  if (!first) return out;
  if (first.source === 'manual') {
    const open = first.opening_balance_date;
    if (open) {
      push(EARLIEST, addDays(open, -1), 'opened', { opening_balance_date: open }, 'you');
      push(open, today, 'unknown_start', { entered_by_hand: true });
    } else push(EARLIEST, today, 'unknown_start', { entered_by_hand: true });
    return out;
  }
  const windowStart = addDays(first.linked_at.slice(0, 10), -HISTORY_WINDOW_DAYS);
  push(EARLIEST, addDays(windowStart, -1), 'provider_limited', { window_start: windowStart, linked_at: first.linked_at });
  const e = (await db.get<{ d: string | null }>("SELECT MIN(date) AS d FROM transactions WHERE account_id = ? AND pending = 0", first.account_id))?.d ?? null;
  if (!e) {
    push(windowStart, today, 'unknown_start', { earliest_received: null });
    return out;
  }
  push(windowStart, addDays(e, -1), 'unknown_start', { earliest_received: e });
  const logs = await db.all<{ id: number; result: 'ok' | 'error'; finished_at: string; cursor_before: string | null; cursor_after: string | null; history_status: string | null }>(
    'SELECT id, result, finished_at, cursor_before, cursor_after, history_status FROM sync_log WHERE item_id = ? ORDER BY id', first.item_id);
  const h = logs.findIndex((l) => l.result === 'ok' && l.history_status === 'HISTORICAL_UPDATE_COMPLETE');
  if (h < 0) {
    const last = [...logs].reverse().find((l) => l.result === 'ok');
    push(e, today, 'unknown_start', { earliest_received: e, history_status: last?.history_status ?? null });
    return out;
  }
  let start = e.slice(0, 10) < windowStart ? windowStart : e;
  let coveredTo = logs[h].finished_at.slice(0, 10);
  let cursor = logs[h].cursor_after;
  let evidence: number[] = [logs[h].id];
  let gap: { from: string; failed: number[] } | null = null;
  for (const l of logs.slice(h + 1)) {
    const day = l.finished_at.slice(0, 10);
    if (l.result === 'error') {
      if (!gap) {
        push(start, coveredTo, 'provider_complete', { sync_log: evidence });
        gap = { from: addDays(coveredTo, 1), failed: [] };
      }
      gap.failed.push(l.id);
      continue;
    }
    const continued = l.cursor_before != null && l.cursor_before === cursor;
    if (gap) {
      push(gap.from, day, continued ? 'gap_closed' : 'gap', continued ? { failed: gap.failed, closed_by: l.id } : { failed: gap.failed, restarted_by: l.id });
      start = addDays(day, 1);
      evidence = [l.id];
      gap = null;
    } else evidence.push(l.id);
    coveredTo = day;
    cursor = l.cursor_after;
  }
  if (gap) {
    push(start, coveredTo, 'provider_complete', { sync_log: evidence });
    push(gap.from, today, 'gap', { failed: gap.failed });
  } else {
    push(start, coveredTo, 'provider_complete', { sync_log: evidence });
    push(addDays(coveredTo, 1), today, 'gap', { not_synced_since: coveredTo });
  }
  return out;
}

/** A fingerprint of the posted rows a statement check matched: each row's id, date and amount. */
async function rowsFingerprint(db: LedgerDb, ledger_account_id: number, from: string, to: string) {
  const rows = await db.all<{ transaction_id: string; date: string; amount_cents: number }>(
    `SELECT t.transaction_id, t.date, t.amount_cents FROM transactions t JOIN accounts a ON a.account_id = t.account_id ${DUP_JOIN}
      WHERE a.ledger_account_id = ? AND t.pending = 0 AND ${REAL} AND t.date >= ? AND t.date <= ? ORDER BY t.transaction_id`,
    ledger_account_id, from, to);
  // FNV-1a over the rows, as hex: the same on both apps without a crypto library.
  let hash = 0x811c9dc5;
  const text = rows.map((r) => `${r.transaction_id}|${r.date}|${r.amount_cents}`).join('\n');
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return {
    rows,
    fingerprint: `${rows.length}:${hash.toString(16).padStart(8, '0')}`,
    money_in_cents: rows.reduce((a, r) => a + (r.amount_cents < 0 ? -r.amount_cents : 0), 0),
    money_out_cents: rows.reduce((a, r) => a + (r.amount_cents > 0 ? r.amount_cents : 0), 0),
  };
}

/**
 * Works out every account's intervals again from its evidence, superseding the old set when it
 * changed, and marks a checked statement invalidated when its rows changed. Runs after a sync,
 * and before the History list is shown.
 */
export async function refreshCoverage(db: LedgerDb, now: Date = new Date()) {
  const ids = (await db.all<{ id: number }>('SELECT DISTINCT ledger_account_id AS id FROM accounts WHERE ledger_account_id IS NOT NULL')).map((r) => r.id);
  await db.transaction(async () => {
    for (const id of ids) {
      const next = await deriveCoverage(db, id, now);
      const cur = await db.all<CoverageInterval>(
        "SELECT ledger_account_id, from_date, to_date, state, evidence, source FROM coverage_intervals WHERE ledger_account_id = ? AND superseded_at IS NULL AND source <> 'statement' ORDER BY from_date",
        id);
      if (JSON.stringify(cur) !== JSON.stringify(next)) {
        await db.run("UPDATE coverage_intervals SET superseded_at = datetime('now') WHERE ledger_account_id = ? AND superseded_at IS NULL AND source <> 'statement'", id);
        for (const i of next) {
          await db.run('INSERT INTO coverage_intervals (ledger_account_id, from_date, to_date, state, evidence, source) VALUES (?, ?, ?, ?, ?, ?)',
            i.ledger_account_id, i.from_date, i.to_date, i.state, i.evidence, i.source);
        }
      }
    }
    const checked = await db.all<{ id: number; ledger_account_id: number; from_date: string; to_date: string; evidence: string }>(
      "SELECT id, ledger_account_id, from_date, to_date, evidence FROM coverage_intervals WHERE state = 'confirmed' AND superseded_at IS NULL");
    for (const c of checked) {
      const was = JSON.parse(c.evidence) as { fingerprint: string };
      const nowPrint = await rowsFingerprint(db, c.ledger_account_id, c.from_date, c.to_date);
      if (nowPrint.fingerprint === was.fingerprint) continue;
      await db.run("UPDATE coverage_intervals SET superseded_at = datetime('now') WHERE id = ?", c.id);
      await db.run(
        "INSERT INTO coverage_intervals (ledger_account_id, from_date, to_date, state, evidence, source) VALUES (?, ?, ?, 'invalidated', ?, 'statement')",
        c.ledger_account_id, c.from_date, c.to_date, JSON.stringify({ confirmation: was, confirmation_id: c.id, now: nowPrint.fingerprint }));
    }
  });
}

/** A checked statement still counts only while its rows are unchanged, even before refreshCoverage records it. */
async function stillConfirmed(db: LedgerDb, c: { ledger_account_id: number; from_date: string; to_date: string; evidence: string | null }) {
  const was = JSON.parse(c.evidence ?? '{}') as { fingerprint?: string };
  return was.fingerprint === (await rowsFingerprint(db, c.ledger_account_id, c.from_date, c.to_date)).fingerprint;
}

export type MonthCheck =
  | { status: 'qualifies' }
  | { status: 'blocked'; reasons: { ledger_account_id: number; state: CoverageState | 'none'; from: string; to: string }[] };

/**
 * The one month-qualification function for reports and goals (F2): a month qualifies only if
 * every day is covered on every account given. Covered means provider_complete, gap_closed,
 * a statement you checked whose rows haven't changed, or a day before the account opened.
 */
export async function monthQualifies(db: LedgerDb, ledgerAccountIds: number[], month: string): Promise<MonthCheck> {
  const first = `${month}-01`;
  const last = addDays(addDays(first, 32).slice(0, 8) + '01', -1);
  const reasons: { ledger_account_id: number; state: CoverageState | 'none'; from: string; to: string }[] = [];
  for (const id of ledgerAccountIds) {
    const rows = await db.all<CoverageInterval>(
      `SELECT ledger_account_id, from_date, to_date, state, evidence, source FROM coverage_intervals
        WHERE ledger_account_id = ? AND superseded_at IS NULL AND to_date >= ? AND from_date <= ? ORDER BY from_date`, id, first, last);
    const confirmed: CoverageInterval[] = [];
    for (const r of rows.filter((x) => x.state === 'confirmed')) if (await stillConfirmed(db, r)) confirmed.push(r);
    const derived = rows.filter((x) => x.source !== 'statement');
    let run: { state: CoverageState | 'none'; from: string; to: string } | null = null;
    for (let d = first; d <= last; d = addDays(d, 1)) {
      const covered = confirmed.some((c) => c.from_date <= d && d <= c.to_date);
      const base = derived.find((x) => x.from_date <= d && d <= x.to_date);
      const state: CoverageState | 'none' = covered ? 'confirmed' : base?.state ?? 'none';
      const ok = covered || (base != null && COVERED.includes(base.state));
      if (!ok) {
        if (run && run.state === state && addDays(run.to, 1) === d) run.to = d;
        else {
          if (run) reasons.push({ ledger_account_id: id, ...run });
          run = { state, from: d, to: d };
        }
      }
    }
    if (run) reasons.push({ ledger_account_id: id, ...run });
  }
  return reasons.length ? { status: 'blocked', reasons } : { status: 'qualifies' };
}

/** Months in a period whose history isn't complete on every account (F2), for the report's note. */
export async function incompleteMonths(db: LedgerDb, ctx: ProfileContext, from: string, to: string): Promise<string[]> {
  const ids = ctx.kind === 'master'
    ? (await db.all<{ id: number }>('SELECT DISTINCT ledger_account_id AS id FROM accounts WHERE ledger_account_id IS NOT NULL')).map((r) => r.id)
    : ctx.members.map((m) => m.ledger_account_id);
  if (!ids.length) return [];
  const out: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addDays(`${m}-28`, 7).slice(0, 7)) {
    if ((await monthQualifies(db, ids, m)).status === 'blocked') out.push(m);
  }
  return out;
}

export type HistoryItem = {
  ledger_account_id: number; account_name: string; account_mask: string | null; institution_name: string | null;
  state: 'provider_limited' | 'unknown_start' | 'gap' | 'invalidated'; from_date: string | null; to_date: string;
  /** Why an unknown_start interval is unknown: before the first row, the bank's history download not finished, or entered by hand. */
  reason: 'before_first' | 'download_not_finished' | 'entered_by_hand' | null;
};

/**
 * Review's History list: every interval that blocks a month (plan F2: before the bank's history
 * window, before the first row, gaps, changed checks), each of which a statement check can cover.
 */
export async function historyItems(db: LedgerDb): Promise<HistoryItem[]> {
  const rows = await db.all<{ ledger_account_id: number; from_date: string; to_date: string; state: HistoryItem['state']; evidence: string | null; name: string; mask: string | null; institution_name: string | null }>(
    `SELECT c.ledger_account_id, c.from_date, c.to_date, c.state, c.evidence, a.name, a.mask, b.institution_name
       FROM coverage_intervals c
       JOIN accounts a ON a.account_id = (SELECT x.account_id FROM accounts x WHERE x.ledger_account_id = c.ledger_account_id ORDER BY x.account_id LIMIT 1)
       JOIN bank_items b ON b.item_id = a.item_id
      WHERE c.superseded_at IS NULL AND c.state IN ('provider_limited', 'unknown_start', 'gap', 'invalidated')
      ORDER BY a.name, c.from_date`);
  const confirmed = await db.all<CoverageInterval>("SELECT ledger_account_id, from_date, to_date, state, evidence, source FROM coverage_intervals WHERE state = 'confirmed' AND superseded_at IS NULL");
  const out: HistoryItem[] = [];
  for (const r of rows) {
    // A gap your statement check already covers isn't asked again.
    const covering = confirmed.find((c) => c.ledger_account_id === r.ledger_account_id && c.from_date <= r.from_date && r.to_date <= c.to_date);
    if (r.state !== 'invalidated' && covering && (await stillConfirmed(db, covering))) continue;
    out.push({ ledger_account_id: r.ledger_account_id, account_name: r.name, account_mask: r.mask, institution_name: r.institution_name,
      state: r.state, from_date: r.from_date === EARLIEST ? null : r.from_date, to_date: r.to_date, reason: unknownReason(r) });
  }
  return out;
}

function unknownReason(r: { state: string; evidence: string | null }): HistoryItem['reason'] {
  if (r.state !== 'unknown_start') return null;
  let e: Record<string, unknown> = {};
  try { e = JSON.parse(r.evidence ?? '{}'); } catch { /* keep {} */ }
  if (e.entered_by_hand) return 'entered_by_hand';
  return 'history_status' in e ? 'download_not_finished' : 'before_first';
}

export type StatementCheck = {
  ledger_account_id: number; from: string; to: string;
  opening_cents: number; closing_cents: number; money_in_cents: number; money_out_cents: number; count?: number | null;
};
export type StatementResult =
  | { matched: true }
  | { matched: false; foxrain: { money_in_cents: number; money_out_cents: number; count: number }; differences: string[] };

/**
 * "Check against My Statement" (F2): records confirmed only when money in and money out each
 * match to the cent, the balances agree with them, and the count matches when you gave one.
 */
export async function checkStatement(db: LedgerDb, s: StatementCheck, now: Date = new Date()): Promise<StatementResult> {
  if (!isDate(s.from) || !isDate(s.to) || s.from > s.to) throw new Error('Enter the statement’s first and last dates, as YYYY-MM-DD.');
  for (const v of [s.opening_cents, s.closing_cents, s.money_in_cents, s.money_out_cents]) {
    if (!Number.isSafeInteger(v)) throw new Error('Enter each amount in dollars and cents.');
  }
  if (s.money_in_cents < 0 || s.money_out_cents < 0) throw new Error('Enter money in and money out as amounts, without a minus sign.');
  const f = await rowsFingerprint(db, s.ledger_account_id, s.from, s.to);
  const diffs: string[] = [];
  const m = (c: number) => `${c < 0 ? '−' : ''}$${(Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (f.money_in_cents !== s.money_in_cents) diffs.push(`Money in: statement ${m(s.money_in_cents)}, Foxrain ${m(f.money_in_cents)}`);
  if (f.money_out_cents !== s.money_out_cents) diffs.push(`Money out: statement ${m(s.money_out_cents)}, Foxrain ${m(f.money_out_cents)}`);
  if (s.closing_cents - s.opening_cents !== s.money_in_cents - s.money_out_cents) {
    diffs.push(`Balances: ${m(s.opening_cents)} to ${m(s.closing_cents)} doesn’t match money in less money out`);
  }
  if (s.count != null && s.count !== f.rows.length) diffs.push(`Transactions: statement ${s.count}, Foxrain ${f.rows.length}`);
  if (diffs.length) return { matched: false, foxrain: { money_in_cents: f.money_in_cents, money_out_cents: f.money_out_cents, count: f.rows.length }, differences: diffs };
  await db.run(
    "INSERT INTO coverage_intervals (ledger_account_id, from_date, to_date, state, evidence, source) VALUES (?, ?, ?, 'confirmed', ?, 'statement')",
    s.ledger_account_id, s.from, s.to,
    JSON.stringify({ opening_cents: s.opening_cents, closing_cents: s.closing_cents, money_in_cents: s.money_in_cents, money_out_cents: s.money_out_cents,
      count: s.count ?? null, confirmed_at: now.toISOString(), fingerprint: f.fingerprint }));
  // A confirmation that replaces an invalidated one answers it.
  await db.run(
    `UPDATE coverage_intervals SET superseded_at = datetime('now') WHERE state = 'invalidated' AND superseded_at IS NULL
        AND ledger_account_id = ? AND from_date >= ? AND to_date <= ?`, s.ledger_account_id, s.from, s.to);
  return { matched: true };
}

// ---- F3 · balance records ---------------------------------------------------------------------
// Each balance received, with its source and how current the bank said it was. Nulls stay null.

export type BalanceRecord = {
  current_cents: number | null;
  available_cents: number | null;
  currency_code: string | null;
  observed_at: string;
  source: 'transactions_sync' | 'balance_get';
  /** The bank's own time for the figure, or null when it didn't say. */
  source_as_of: string | null;
};

/** A balance is fresh for allocating money only when the bank said it's under this old. */
export const BALANCE_FRESH_HOURS = 24;

async function recordBalance(db: LedgerDb, a: PlaidAccount, source: BalanceRecord['source']) {
  const b = a.balances;
  const cents = (v: number | null | undefined) => (v == null ? null : toCents(v));
  await db.run(
    `INSERT INTO account_balances (ledger_account_id, account_id, current_cents, available_cents, currency_code, observed_at, source, source_as_of)
     VALUES ((SELECT ledger_account_id FROM accounts WHERE account_id = ?), ?, ?, ?, ?, ?, ?, ?)`,
    a.account_id, a.account_id, cents(b.current), cents(b.available), b.iso_currency_code ?? b.unofficial_currency_code ?? null,
    new Date().toISOString(), source, b.last_updated_datetime ?? null);
}

/** The last balance received for a Plaid account, or null. */
export async function latestBalance(db: LedgerDb, account_id: string): Promise<BalanceRecord | null> {
  return db.get<BalanceRecord>(
    'SELECT current_cents, available_cents, currency_code, observed_at, source, source_as_of FROM account_balances WHERE account_id = ? ORDER BY id DESC LIMIT 1',
    account_id);
}

/** Every balance a permanent account has had, newest first, across reconnects. */
export function balanceHistory(db: LedgerDb, ledger_account_id: number): Promise<(BalanceRecord & { account_id: string })[]> {
  return db.all<BalanceRecord & { account_id: string }>(
    'SELECT account_id, current_cents, available_cents, currency_code, observed_at, source, source_as_of FROM account_balances WHERE ledger_account_id = ? ORDER BY id DESC',
    ledger_account_id);
}

/** Fresh only when the bank's own time is given and recent. Foxrain's receiving time never counts. */
export function balanceFresh(b: BalanceRecord | null, now: Date = new Date()): boolean {
  if (!b?.source_as_of) return false;
  const t = Date.parse(b.source_as_of);
  return Number.isFinite(t) && now.getTime() - t <= BALANCE_FRESH_HOURS * 3_600_000 && t <= now.getTime() + 60_000;
}

/** F3: only depository accounts in confirmed US dollars can hold savings. Credit, loan and investment balances never do. */
export async function savingsEligible(db: LedgerDb, account_id: string): Promise<boolean> {
  const a = await db.get<{ type: string | null; source: string; currency_code: string | null }>('SELECT type, source, currency_code FROM accounts WHERE account_id = ?', account_id);
  if (!a || a.type !== 'depository') return false;
  if (a.source === 'manual') return (a.currency_code ?? 'USD') === 'USD';
  return (await latestBalance(db, account_id))?.currency_code === 'USD';
}

// ---- profiles (P1 to P5) ----------------------------------------------------------

export const MASTER_SQL = "INSERT INTO profiles (name, kind, sort_order) SELECT 'Master', 'master', 0 WHERE NOT EXISTS (SELECT 1 FROM profiles WHERE kind = 'master')";

export type UseFilter = 'all' | 'business' | 'personal';
export type ProfileMember = { ledger_account_id: number; use_filter: UseFilter; provisional: boolean };
/**
 * P3: which accounts a request is about. Resolved once when a request starts and used
 * until it ends. version is the profile's membership version when it was resolved.
 */
export type ProfileContext = { profile_id: number; kind: 'master' | 'custom'; name: string; version: number; members: ProfileMember[] };
export type Profile = {
  id: number; name: string; kind: 'master' | 'custom'; status: 'active' | 'archived'; template: 'business' | 'personal' | null;
  sort_order: number; membership_version: number; accounts: number;
};
export const USE_FILTER_LABEL: Record<UseFilter, string> = { all: 'All Transactions', business: 'Business Only', personal: 'Personal Only' };

/** Every profile, Master first. */
export function profiles(db: LedgerDb, includeArchived = true): Promise<Profile[]> {
  return db.all<Profile>(
    `SELECT p.id, p.name, p.kind, p.status, p.template, p.sort_order, p.membership_version,
            CASE WHEN p.kind = 'master' THEN (SELECT COUNT(*) FROM ledger_accounts l WHERE EXISTS (SELECT 1 FROM accounts a WHERE a.ledger_account_id = l.id))
                 ELSE (SELECT COUNT(*) FROM profile_accounts m WHERE m.profile_id = p.id) END AS accounts
       FROM profiles p ${includeArchived ? '' : "WHERE p.status = 'active'"}
      ORDER BY p.kind = 'custom', p.sort_order, p.id`);
}

export async function masterProfileId(db: LedgerDb): Promise<number> {
  const r = await db.get<{ id: number }>("SELECT id FROM profiles WHERE kind = 'master'");
  if (!r) throw new Error('Master profile missing.');
  return r.id;
}

/** P3: the snapshot a request runs with. An unknown id falls back to nothing: a request can't see another profile by mistake. */
export async function profileContext(db: LedgerDb, profile_id: number): Promise<ProfileContext> {
  const p = await db.get<{ id: number; kind: 'master' | 'custom'; name: string; membership_version: number }>(
    'SELECT id, kind, name, membership_version FROM profiles WHERE id = ?', profile_id);
  if (!p) throw new Error('That profile no longer exists.');
  const members = p.kind === 'master' ? [] : (await db.all<{ ledger_account_id: number; use_filter: UseFilter; conflict_with: string | null }>(
    'SELECT ledger_account_id, use_filter, conflict_with FROM profile_accounts WHERE profile_id = ? ORDER BY ledger_account_id', profile_id))
    .map((m) => ({ ledger_account_id: m.ledger_account_id, use_filter: m.use_filter, provisional: m.conflict_with != null }));
  return { profile_id: p.id, kind: p.kind, name: p.name, version: p.membership_version, members };
}

/**
 * P3: the context for one request. It is resolved when the request starts and used until it
 * ends. If membership changed since the window read it, the request is refused with
 * PROFILE_CHANGED so the window reloads and shows a new preview instead of applying an old one.
 */
export async function contextForRequest(db: LedgerDb, ref: { profile_id: number; version: number } | null | undefined): Promise<ProfileContext> {
  if (!ref || !Number.isSafeInteger(ref.profile_id)) throw new Error('No profile given.');
  const ctx = await profileContext(db, ref.profile_id);
  if (ctx.version !== ref.version) throw new Error('PROFILE_CHANGED');
  return ctx;
}

export async function masterContext(db: LedgerDb): Promise<ProfileContext> {
  return profileContext(db, await masterProfileId(db));
}

const TRANSFERISH = () => `${FLOW_TYPE} IN ('transfer', 'owner_draw')`;
const FILTERS: UseFilter[] = ['all', 'business', 'personal'];
/**
 * P2 as SQL over t (transactions), a (accounts) and c (categories), with no parameters:
 * - ledger: what the profile's lists show (the filter, transfers always, a provisional member in full);
 * - review: also rows waiting for Business or Personal that the filter might include;
 * - counted: what adds into totals (a provisional member adds nothing until you choose).
 */
export function profileScope(ctx: ProfileContext, mode: 'ledger' | 'review' | 'counted'): string {
  if (ctx.kind === 'master') return '1';
  if (!ctx.members.length) return '0';
  const parts = ctx.members.map((m) => {
    if (!Number.isSafeInteger(m.ledger_account_id) || !FILTERS.includes(m.use_filter)) throw new Error('Bad profile member.');
    let cond: string;
    if (m.provisional) cond = mode === 'counted' ? '0' : '1';
    else if (m.use_filter === 'all') cond = '1';
    else if (mode === 'review') cond = `(t.use IN ('${m.use_filter}', 'undecided') OR ${TRANSFERISH()})`;
    else cond = `(t.use = '${m.use_filter}' OR ${TRANSFERISH()})`;
    return `(a.ledger_account_id = ${m.ledger_account_id} AND ${cond})`;
  });
  return `(${parts.join(' OR ')})`;
}

/** The Plaid accounts in a profile, any filter: the set transfers are judged against (P5). */
export async function profileAccountIds(db: LedgerDb, ctx: ProfileContext): Promise<string[]> {
  if (ctx.kind === 'master') return (await db.all<{ account_id: string }>('SELECT account_id FROM accounts')).map((r) => r.account_id);
  const ids = ctx.members.map((m) => m.ledger_account_id);
  if (!ids.length) return [];
  return (await db.all<{ account_id: string }>(
    `SELECT account_id FROM accounts WHERE ledger_account_id IN (${ids.map(() => '?').join(', ')})`, ...ids)).map((r) => r.account_id);
}

async function bumpMembership(db: LedgerDb, profile_id: number) {
  await db.run('UPDATE profiles SET membership_version = membership_version + 1 WHERE id = ?', profile_id);
}

async function customProfile(db: LedgerDb, profile_id: number) {
  const p = await db.get<{ kind: string }>('SELECT kind FROM profiles WHERE id = ?', profile_id);
  if (!p) throw new Error('That profile no longer exists.');
  if (p.kind === 'master') throw new Error('Master always holds every account. It can’t be changed.');
}

function checkProfileName(name: string) {
  const n = name.trim();
  if (!n) throw new Error('Enter a name.');
  if (n.length > 60) throw new Error('Keep the name under 60 characters.');
  if (n.toLowerCase() === 'master') throw new Error('Master is the built-in profile. Choose another name.');
  return n;
}

/** A new profile, empty or from a template. A template only names it; you still choose the accounts. */
export async function addProfile(db: LedgerDb, name: string, template: 'business' | 'personal' | null = null): Promise<number> {
  const n = checkProfileName(name);
  let id = 0;
  await db.transaction(async () => {
    await db.run(
      "INSERT INTO profiles (name, kind, template, sort_order) VALUES (?, 'custom', ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM profiles))",
      n, template);
    id = (await db.get<{ id: number }>('SELECT last_insert_rowid() AS id'))!.id;
  });
  return id;
}

export async function renameProfile(db: LedgerDb, profile_id: number, name: string) {
  await customProfile(db, profile_id);
  await db.run('UPDATE profiles SET name = ? WHERE id = ?', checkProfileName(name), profile_id);
}

/** Moves a custom profile up (-1) or down (+1) in the switcher. */
export async function moveProfile(db: LedgerDb, profile_id: number, step: -1 | 1) {
  await customProfile(db, profile_id);
  await db.transaction(async () => {
    const list = (await db.all<{ id: number }>("SELECT id FROM profiles WHERE kind = 'custom' ORDER BY sort_order, id")).map((r) => r.id);
    const i = list.indexOf(profile_id);
    const j = i + step;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    for (let k = 0; k < list.length; k++) await db.run('UPDATE profiles SET sort_order = ? WHERE id = ?', k + 1, list[k]);
  });
}

/** Archiving hides a profile from the switcher and keeps everything. */
export async function setProfileArchived(db: LedgerDb, profile_id: number, archived: boolean) {
  await customProfile(db, profile_id);
  await db.run('UPDATE profiles SET status = ? WHERE id = ?', archived ? 'archived' : 'active', profile_id);
}

/** Tables that will reference a profile (goals, saved paydays). A profile any of them use can only be archived. */
const PROFILE_REFERENCES: string[] = [];

/** Deleting removes only memberships and preferences. Transactions and decisions are never touched (P01). */
export async function deleteProfile(db: LedgerDb, profile_id: number) {
  await customProfile(db, profile_id);
  await db.transaction(async () => {
    for (const table of PROFILE_REFERENCES)
      if (await db.get(`SELECT 1 AS x FROM ${table} WHERE profile_id = ?`, profile_id))
        throw new Error('This profile has goal history. Archive it instead.');
    await db.run("UPDATE profile_account_history SET to_at = datetime('now') WHERE profile_id = ? AND to_at IS NULL", profile_id);
    await db.run('DELETE FROM profile_accounts WHERE profile_id = ?', profile_id);
    await db.run('DELETE FROM profile_prefs WHERE profile_id = ?', profile_id);
    await db.run('DELETE FROM profiles WHERE id = ?', profile_id);
  });
}

export type ProfileAccountRow = {
  ledger_account_id: number; name: string; mask: string | null; institution_name: string | null; source: 'bank' | 'manual';
  archived: boolean; member: boolean; use_filter: UseFilter | null; provisional: boolean; conflict_with: UseFilter[];
  default_use: AccountUse; also_in: string[];
};

/** Every permanent account, with whether it's in this profile and which other profiles it's in. */
export async function profileAccounts(db: LedgerDb, profile_id: number): Promise<ProfileAccountRow[]> {
  const rows = await db.all<{
    ledger_account_id: number; name: string; mask: string | null; institution_name: string | null; source: 'bank' | 'manual';
    default_use: AccountUse; use_filter: UseFilter | null; conflict_with: string | null; also_in: string | null; live: number;
  }>(
    `SELECT l.id AS ledger_account_id, a.name, a.mask, b.institution_name, a.source, a.default_use,
            m.use_filter, m.conflict_with,
            (SELECT group_concat(p.name, '|') FROM profile_accounts o JOIN profiles p ON p.id = o.profile_id
              WHERE o.ledger_account_id = l.id AND o.profile_id <> ? AND p.status = 'active') AS also_in,
            1 AS live
       FROM ledger_accounts l
       JOIN accounts a ON a.account_id = (SELECT account_id FROM accounts x WHERE x.ledger_account_id = l.id ORDER BY x.rowid DESC LIMIT 1)
       JOIN bank_items b ON b.item_id = a.item_id
       LEFT JOIN profile_accounts m ON m.profile_id = ? AND m.ledger_account_id = l.id
      ORDER BY a.source, lower(a.name), a.mask`, profile_id, profile_id);
  return rows.map((r) => ({
    ledger_account_id: r.ledger_account_id, name: r.name, mask: r.mask, institution_name: r.institution_name, source: r.source,
    archived: false, member: r.use_filter != null, use_filter: r.use_filter, provisional: r.conflict_with != null,
    conflict_with: r.conflict_with ? (JSON.parse(r.conflict_with) as UseFilter[]) : [], default_use: r.default_use,
    also_in: r.also_in ? r.also_in.split('|') : [],
  }));
}

/**
 * Puts an account in a profile with a filter, changes its filter, or (null) takes it out.
 * Membership only: no transaction, default or decision changes (P02). Choosing a filter
 * also settles a provisional membership left by a merge.
 */
export async function setProfileAccount(db: LedgerDb, profile_id: number, ledger_account_id: number, use_filter: UseFilter | null) {
  await customProfile(db, profile_id);
  if (use_filter != null && !FILTERS.includes(use_filter)) throw new Error('Unknown filter.');
  await db.transaction(async () => {
    if (!(await db.get('SELECT 1 AS x FROM ledger_accounts WHERE id = ?', ledger_account_id))) throw new Error('Account not found.');
    const cur = await db.get<{ use_filter: UseFilter; conflict_with: string | null }>(
      'SELECT use_filter, conflict_with FROM profile_accounts WHERE profile_id = ? AND ledger_account_id = ?', profile_id, ledger_account_id);
    if (cur && cur.use_filter === use_filter && cur.conflict_with == null) return;
    if (!cur && use_filter == null) return;
    await db.run("UPDATE profile_account_history SET to_at = datetime('now') WHERE profile_id = ? AND ledger_account_id = ? AND to_at IS NULL",
      profile_id, ledger_account_id);
    if (use_filter == null) {
      await db.run('DELETE FROM profile_accounts WHERE profile_id = ? AND ledger_account_id = ?', profile_id, ledger_account_id);
      // A removal is an event too (no filter, closed at once), so undoing a merge later keeps it.
      await db.run("INSERT INTO profile_account_history (profile_id, ledger_account_id, use_filter, to_at) VALUES (?, ?, NULL, datetime('now'))",
        profile_id, ledger_account_id);
    } else {
      await db.run(
        `INSERT INTO profile_accounts (profile_id, ledger_account_id, use_filter) VALUES (?, ?, ?)
         ON CONFLICT(profile_id, ledger_account_id) DO UPDATE SET use_filter = excluded.use_filter, conflict_with = NULL`,
        profile_id, ledger_account_id, use_filter);
      await db.run('INSERT INTO profile_account_history (profile_id, ledger_account_id, use_filter) VALUES (?, ?, ?)',
        profile_id, ledger_account_id, use_filter);
    }
    await bumpMembership(db, profile_id);
  });
}

export type AskPrompt = { ledger_account_id: number; account_id: string; name: string; mask: string | null; filters: string[]; default_use: AccountUse };

/**
 * P02: an account in profiles with different filters whose default isn't Ask. Foxrain asks
 * "Set new transactions to Ask?"; nothing changes until you answer. Keep is remembered
 * until the filters change.
 */
export async function askPrompts(db: LedgerDb): Promise<AskPrompt[]> {
  const rows = await db.all<{ ledger_account_id: number; filters: string }>(
    `SELECT m.ledger_account_id, group_concat(DISTINCT m.use_filter) AS filters
       FROM profile_accounts m JOIN profiles p ON p.id = m.profile_id
      WHERE p.status = 'active' AND m.use_filter <> 'all' AND m.conflict_with IS NULL
      GROUP BY m.ledger_account_id HAVING COUNT(DISTINCT m.use_filter) > 1`);
  const out: AskPrompt[] = [];
  for (const r of rows) {
    const sig = r.filters.split(',').sort().join(',');
    const kept = await db.get<{ value: string }>('SELECT value FROM ledger_meta WHERE key = ?', `ask_kept:${r.ledger_account_id}`);
    if (kept?.value === sig) continue;
    const accts = await db.all<{ account_id: string; name: string; mask: string | null; default_use: AccountUse }>(
      "SELECT account_id, name, mask, default_use FROM accounts WHERE ledger_account_id = ? AND default_use <> 'ask'", r.ledger_account_id);
    for (const a of accts) out.push({ ledger_account_id: r.ledger_account_id, ...a, filters: sig.split(',').map((f) => USE_FILTER_LABEL[f as UseFilter]) });
  }
  return out;
}

/** Your answer to an Ask prompt. Only Set to Ask changes anything, and only the default for new transactions. */
export async function answerAskPrompt(db: LedgerDb, ledger_account_id: number, answer: 'ask' | 'keep') {
  await db.transaction(async () => {
    if (answer === 'ask') {
      await db.run("UPDATE accounts SET default_use = 'ask' WHERE ledger_account_id = ?", ledger_account_id);
      await db.run('DELETE FROM ledger_meta WHERE key = ?', `ask_kept:${ledger_account_id}`);
      return;
    }
    const r = await db.get<{ filters: string | null }>(
      `SELECT group_concat(DISTINCT m.use_filter) AS filters FROM profile_accounts m JOIN profiles p ON p.id = m.profile_id
        WHERE p.status = 'active' AND m.use_filter <> 'all' AND m.ledger_account_id = ?`, ledger_account_id);
    const sig = (r?.filters ?? '').split(',').filter(Boolean).sort().join(',');
    await db.run('INSERT INTO ledger_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', `ask_kept:${ledger_account_id}`, sig);
  });
}

/** Per-profile preferences (P4). */
export async function profilePrefs(db: LedgerDb, profile_id: number): Promise<Record<string, string>> {
  const rows = await db.all<{ key: string; value: string | null }>('SELECT key, value FROM profile_prefs WHERE profile_id = ?', profile_id);
  return Object.fromEntries(rows.filter((r) => r.value != null).map((r) => [r.key, r.value as string]));
}

export const PROFILE_PREF_KEYS = ['headline', 'period', 'color', 'tiles'] as const;

/** P1: the permanent accounts of one bank link, for "Which profiles should these accounts join?". */
export function itemLedgerAccounts(db: LedgerDb, item_id: string): Promise<{ ledger_account_id: number; name: string; mask: string | null }[]> {
  return db.all(
    `SELECT DISTINCT a.ledger_account_id, a.name, a.mask FROM accounts a
      WHERE a.item_id = ? AND a.ledger_account_id IS NOT NULL ORDER BY a.name, a.mask`, item_id);
}
export async function setProfilePref(db: LedgerDb, profile_id: number, key: (typeof PROFILE_PREF_KEYS)[number], value: string | null) {
  if (!PROFILE_PREF_KEYS.includes(key)) throw new Error('Unknown preference.');
  if (!(await db.get('SELECT 1 AS x FROM profiles WHERE id = ?', profile_id))) throw new Error('That profile no longer exists.');
  if (value == null) await db.run('DELETE FROM profile_prefs WHERE profile_id = ? AND key = ?', profile_id, key);
  else await db.run('INSERT INTO profile_prefs (profile_id, key, value) VALUES (?, ?, ?) ON CONFLICT(profile_id, key) DO UPDATE SET value = excluded.value',
    profile_id, key, value);
}

export type ProfileBalance = { cents: number | null; reason: 'ok' | 'shared_account' | 'no_eligible_balance' | 'empty' };

/**
 * P2: a combined balance only when every member shows all its transactions and has an
 * eligible balance (F3). One balance per permanent account: the newest by the bank's time,
 * never two added together.
 */
export async function profileBalance(db: LedgerDb, ctx: ProfileContext): Promise<ProfileBalance> {
  let ledgerIds: number[];
  if (ctx.kind === 'master') ledgerIds = (await db.all<{ id: number }>('SELECT DISTINCT ledger_account_id AS id FROM accounts WHERE ledger_account_id IS NOT NULL')).map((r) => r.id);
  else {
    if (ctx.members.some((m) => m.use_filter !== 'all' || m.provisional)) return { cents: null, reason: 'shared_account' };
    ledgerIds = ctx.members.map((m) => m.ledger_account_id);
  }
  if (!ledgerIds.length) return { cents: null, reason: 'empty' };
  let total = 0;
  let counted = 0;
  for (const id of ledgerIds) {
    const accts = await db.all<{ account_id: string; source: string; type: string | null }>('SELECT account_id, source, type FROM accounts WHERE ledger_account_id = ?', id);
    let best: { cents: number; at: string } | null = null;
    for (const a of accts) {
      if (!(await savingsEligible(db, a.account_id))) continue;
      if (a.source === 'manual') {
        const m = (await manualAccounts(db)).find((x) => x.account_id === a.account_id);
        if (m?.balance_cents != null) best = { cents: m.balance_cents, at: '9999' };
        continue;
      }
      const b = await latestBalance(db, a.account_id);
      if (b?.current_cents == null) continue;
      const at = b.source_as_of ?? '';
      if (!best || at > best.at) best = { cents: b.current_cents, at };
    }
    // Master's tile counts eligible accounts only (P4); a custom profile needs every member eligible (P2).
    if (!best) {
      if (ctx.kind === 'master') continue;
      return { cents: null, reason: 'no_eligible_balance' };
    }
    total += best.cents;
    counted++;
  }
  if (!counted) return { cents: null, reason: 'no_eligible_balance' };
  return { cents: total, reason: 'ok' };
}

/**
 * P1 (P06, R03): profiles follow an account merge or its reversal in the same transaction.
 * A merge keeps a snapshot, moves memberships to the surviving identity, joins equal
 * filters and marks conflicting ones provisional (never the union).
 */
onAccountMerge(async (db, { from_ledger_account_id: from, to_ledger_account_id: to, reversed }) => {
  if (!(await db.get("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'profile_accounts'"))) return;
  if (reversed) return; // reversals run through splitAccounts, which restores the snapshot
  const snap = await db.all<{ profile_id: number; ledger_account_id: number; use_filter: UseFilter; conflict_with: string | null; added_at: string }>(
    'SELECT profile_id, ledger_account_id, use_filter, conflict_with, added_at FROM profile_accounts WHERE ledger_account_id IN (?, ?)', from, to);
  const mark = (await db.get<{ n: number | null }>('SELECT MAX(id) AS n FROM profile_account_history'))?.n ?? 0;
  await db.run('INSERT INTO identity_merge_snapshots (from_ledger_id, to_ledger_id, memberships_json) VALUES (?, ?, ?)', from, to, JSON.stringify({ members: snap, mark }));
  for (const m of snap.filter((s) => s.ledger_account_id === from)) {
    const there = snap.find((s) => s.ledger_account_id === to && s.profile_id === m.profile_id);
    await db.run('DELETE FROM profile_accounts WHERE profile_id = ? AND ledger_account_id = ?', m.profile_id, from);
    if (!there) {
      await db.run('INSERT INTO profile_accounts (profile_id, ledger_account_id, use_filter, added_at, conflict_with) VALUES (?, ?, ?, ?, ?)',
        m.profile_id, to, m.use_filter, m.added_at, m.conflict_with);
    } else if (there.use_filter !== m.use_filter || m.conflict_with) {
      const both = [...new Set([there.use_filter, m.use_filter, ...(there.conflict_with ? JSON.parse(there.conflict_with) : []), ...(m.conflict_with ? JSON.parse(m.conflict_with) : [])])].sort();
      await db.run('UPDATE profile_accounts SET conflict_with = ? WHERE profile_id = ? AND ledger_account_id = ?', JSON.stringify(both), m.profile_id, to);
    }
    await bumpMembership(db, m.profile_id);
  }
});

export type SplitChoice = 'survivor' | 'split' | 'both';
export type SplitPreview = {
  /** Memberships that go back to how they were before the merge. */
  restored: { profile: string; account: string; use_filter: UseFilter }[];
  /** Memberships added or changed after the merge: you choose which account each applies to. Keyed by profile id. */
  choose: { profile_id: number; profile: string; use_filter: UseFilter }[];
  survivor_name: string; split_name: string;
};

type MergeSnap = { id: number; created_at: string; members: { profile_id: number; ledger_account_id: number; use_filter: UseFilter; conflict_with: string | null; added_at: string }[]; mark: number };

async function latestSnapshot(db: LedgerDb, split: number, survivor: number): Promise<MergeSnap | null> {
  const r = await db.get<{ id: number; created_at: string; memberships_json: string }>(
    'SELECT id, created_at, memberships_json FROM identity_merge_snapshots WHERE from_ledger_id = ? AND to_ledger_id = ? AND reversed_at IS NULL ORDER BY id DESC LIMIT 1',
    split, survivor);
  if (!r) return null;
  const j = JSON.parse(r.memberships_json);
  return Array.isArray(j) ? { id: r.id, created_at: r.created_at, members: j, mark: 0 } : { id: r.id, created_at: r.created_at, members: j.members, mark: j.mark };
}

async function splitPlan(db: LedgerDb, survivor: number, split: number) {
  const snap = await latestSnapshot(db, split, survivor);
  const current = await db.all<{ profile_id: number; use_filter: UseFilter; conflict_with: string | null }>(
    'SELECT profile_id, use_filter, conflict_with FROM profile_accounts WHERE ledger_account_id = ?', survivor);
  const live = new Set((await db.all<{ id: number }>('SELECT id FROM profiles')).map((r) => r.id));
  const changed = new Set((await db.all<{ profile_id: number }>(
    'SELECT DISTINCT profile_id FROM profile_account_history WHERE ledger_account_id = ? AND id > ?', survivor, snap?.mark ?? 0)).map((r) => r.profile_id));
  const restore = (snap?.members ?? []).filter((m) => live.has(m.profile_id) && !changed.has(m.profile_id));
  const choose = current.filter((c) => changed.has(c.profile_id) && c.conflict_with == null);
  return { snap, restore, choose };
}

/** P1 reversal preview: what a split restores and what needs your choice. Nothing changes. */
export async function accountSplitPreview(db: LedgerDb, accountA: string, accountB: string): Promise<SplitPreview> {
  const [a, b] = accountA < accountB ? [accountA, accountB] : [accountB, accountA];
  const prev = await db.get<{ decision: string; prev_ledger_account_id: number | null }>(
    'SELECT decision, prev_ledger_account_id FROM account_identity_decisions WHERE plaid_account_a = ? AND plaid_account_b = ?', a, b);
  const la = await db.get<{ id: number }>('SELECT ledger_account_id AS id FROM accounts WHERE account_id = ?', a);
  const empty = { restored: [], choose: [], survivor_name: '', split_name: '' };
  if (prev?.decision !== 'same' || prev.prev_ledger_account_id == null || !la) return empty;
  const { restore, choose } = await splitPlan(db, la.id, prev.prev_ledger_account_id);
  const pname = async (id: number) => (await db.get<{ name: string }>('SELECT name FROM profiles WHERE id = ?', id))?.name ?? '';
  const aname = async (id: number) => (await db.get<{ display_name: string }>('SELECT display_name FROM ledger_accounts WHERE id = ?', id))?.display_name ?? '';
  return {
    restored: await Promise.all(restore.map(async (m) => ({ profile: await pname(m.profile_id), account: await aname(m.ledger_account_id), use_filter: m.use_filter }))),
    choose: await Promise.all(choose.map(async (c) => ({ profile_id: c.profile_id, profile: await pname(c.profile_id), use_filter: c.use_filter }))),
    survivor_name: await aname(la.id), split_name: await aname(prev.prev_ledger_account_id),
  };
}

/** Applies a previewed split inside decideAccounts' transaction. */
async function restoreSplit(db: LedgerDb, survivor: number, split: number, choices: Record<number, SplitChoice> | undefined) {
  if (!(await db.get("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'profile_accounts'"))) return;
  const { snap, restore, choose } = await splitPlan(db, survivor, split);
  if ((restore.length || choose.length) && !choices) throw new Error('Check the preview before splitting these accounts.');
  for (const c of choose) if (!choices?.[c.profile_id]) throw new Error('Choose which account each changed membership applies to.');
  const touched = new Set<number>();
  const current = await db.all<{ profile_id: number; use_filter: UseFilter; added_at: string }>(
    'SELECT profile_id, use_filter, added_at FROM profile_accounts WHERE ledger_account_id = ?', survivor);
  for (const c of current) if (!choose.some((x) => x.profile_id === c.profile_id)) {
    await db.run('DELETE FROM profile_accounts WHERE profile_id = ? AND ledger_account_id = ?', c.profile_id, survivor);
    touched.add(c.profile_id);
  }
  for (const m of restore) {
    await db.run(
      `INSERT INTO profile_accounts (profile_id, ledger_account_id, use_filter, added_at, conflict_with) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(profile_id, ledger_account_id) DO UPDATE SET use_filter = excluded.use_filter, conflict_with = excluded.conflict_with`,
      m.profile_id, m.ledger_account_id, m.use_filter, m.added_at, m.conflict_with);
    touched.add(m.profile_id);
  }
  for (const c of choose) {
    const ch = choices![c.profile_id];
    if (ch === 'split' || ch === 'both')
      await db.run(
        `INSERT INTO profile_accounts (profile_id, ledger_account_id, use_filter) VALUES (?, ?, ?)
         ON CONFLICT(profile_id, ledger_account_id) DO UPDATE SET use_filter = excluded.use_filter, conflict_with = NULL`, c.profile_id, split, c.use_filter);
    if (ch === 'split') await db.run('DELETE FROM profile_accounts WHERE profile_id = ? AND ledger_account_id = ?', c.profile_id, survivor);
    touched.add(c.profile_id);
  }
  for (const p of touched) await bumpMembership(db, p);
  if (snap) await db.run("UPDATE identity_merge_snapshots SET reversed_at = datetime('now') WHERE id = ?", snap.id);
}

// ---- P4 migration check --------------------------------------------------------------

/** The whole ledger with no profile: the shape Master has. Used before the profiles upgrade, when no profile exists yet. */
export const WHOLE_LEDGER: ProfileContext = { profile_id: 0, kind: 'master', name: 'Master', version: 0, members: [] };

/**
 * P4: every report figure Master must keep through the profiles upgrade, as one string: the
 * business P&L and cash flow of each month with transactions and of all of them together.
 * Computed with WHOLE_LEDGER just before the upgrade and with Master after it; the two must match.
 */
export async function masterFigures(db: LedgerDb, ctx: ProfileContext, now: Date): Promise<string> {
  const months = [...await ledgerMonths(db, ctx)].sort();
  const periods: [string, string][] = months.map((m) => [`${m}-01`, `${m}-31`]);
  if (months.length) periods.push([`${months[0]}-01`, `${months[months.length - 1]}-31`]);
  const out: unknown[] = [];
  for (const [from, to] of periods) {
    out.push([from, to, await profitAndLoss(db, ctx, from, to, now), await cashFlow(db, ctx, from, to)]);
  }
  return JSON.stringify(out);
}

// ---- 2A.1 · transaction continuity ---------------------------------------------------------
//
// After a restore the live cursor is left behind, so the first sync downloads everything again.
// Rows that come back with ids the books already have simply update those rows. Rows with ids the
// books don't have, dated on or before an account's last row plus 10 days, are held as incoming
// and matched to the rows already there; a match is one-to-one or not made at all. What can't be
// matched waits in Review, isn't counted, and keeps the period Provisional. (Reconnect uses the
// same logic in 2A.)

/** Days after an account's last row that still count as the overlap. */
export const CONTINUITY_WINDOW_DAYS = 10;
/** A likely match: same amount, dates at most this many days apart, and descriptions this similar. */
export const LIKELY_MATCH_DAYS = 5;
export const LIKELY_MATCH_SIMILARITY = 0.6;

async function matchedOld(db: LedgerDb, new_id: string): Promise<string | null> {
  return (await db.get<{ old_id: string }>('SELECT old_id FROM transaction_matches WHERE new_id = ?', new_id))?.old_id ?? null;
}

async function isIncoming(db: LedgerDb, id: string) {
  return !!(await db.get<{ x: number }>('SELECT 1 AS x FROM incoming_transactions WHERE transaction_id = ?', id));
}

async function holdIncoming(db: LedgerDb, t: PlaidTransaction) {
  await db.run(
    `INSERT INTO incoming_transactions (transaction_id, account_id, date, amount_cents, merchant, description, pending, currency_code, row_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(transaction_id) DO UPDATE SET date = excluded.date, amount_cents = excluded.amount_cents, merchant = excluded.merchant,
       description = excluded.description, pending = excluded.pending, currency_code = excluded.currency_code, row_json = excluded.row_json`,
    t.transaction_id, t.account_id, t.date, toCents(t.amount), t.merchant_name, t.name, t.pending ? 1 : 0,
    currencyOf(t).state === 'confirmed_usd' ? 'USD' : currencyOf(t).code, JSON.stringify(t));
}

/**
 * After a restore, opens a window on every bank account with rows: up to its last row's date plus
 * 10 days. Runs once per restore (the restore records when it happened).
 */
export async function openRestoreWindows(db: LedgerDb) {
  const restored = (await db.get<{ value: string }>("SELECT value FROM ledger_meta WHERE key = 'restored_at'"))?.value;
  if (!restored) return;
  const done = (await db.get<{ value: string }>("SELECT value FROM ledger_meta WHERE key = 'continuity_restore'"))?.value;
  if (done === restored) return;
  await db.run('DELETE FROM continuity_seen');
  await db.run(
    `INSERT OR REPLACE INTO continuity_windows (account_id, until_date, reason, opened_at, closed_at, hidden_at)
     SELECT t.account_id, date(MAX(t.date), '+${CONTINUITY_WINDOW_DAYS} days'), 'restore', datetime('now'), NULL, NULL
       FROM transactions t JOIN accounts a ON a.account_id = t.account_id
      WHERE t.origin = 'bank' AND a.source = 'bank'
      GROUP BY t.account_id`);
  await db.run("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('continuity_restore', ?)", restored);
}

/** Lowercase words and numbers that aren't only digits, so card numbers and reference codes don't count. */
export function matchWords(s: string | null): string {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 1 && !/^\d+$/.test(w)).join(' ');
}

/** How alike two bank descriptions are, 0 to 1: the same merchant is 1, otherwise letter pairs in common (Dice). */
export function descriptionSimilarity(a: { merchant: string | null; description: string | null }, b: { merchant: string | null; description: string | null }): number {
  const ma = matchWords(a.merchant);
  const mb = matchWords(b.merchant);
  if (ma && ma === mb) return 1;
  const da = matchWords(a.description).replace(/ /g, '');
  const dbs = matchWords(b.description).replace(/ /g, '');
  if (!da || !dbs) return 0;
  if (da === dbs) return 1;
  const pairs = (x: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < x.length - 1; i++) m.set(x.slice(i, i + 2), (m.get(x.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const pa = pairs(da);
  const pb = pairs(dbs);
  let common = 0;
  for (const [k, n] of pa) common += Math.min(n, pb.get(k) ?? 0);
  const total = da.length - 1 + dbs.length - 1;
  return total > 0 ? (2 * common) / total : 0;
}

type ContinuityRow = { transaction_id: string; ledger_account_id: number | null; account_id: string; date: string; amount_cents: number; merchant: string | null; description: string | null };

const dayGap = (a: string, b: string) => Math.abs(Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000));
const sameLedgerAccount = (i: ContinuityRow, a: ContinuityRow) =>
  i.ledger_account_id != null ? i.ledger_account_id === a.ledger_account_id : i.account_id === a.account_id;

/** Exact: same account, date, amount and description. */
export function exactMatch(i: ContinuityRow, a: ContinuityRow) {
  return sameLedgerAccount(i, a) && i.date === a.date && i.amount_cents === a.amount_cents && (i.description ?? '') === (a.description ?? '');
}
/** Likely: same account and amount, dates within 5 days, descriptions similar enough. */
export function likelyMatch(i: ContinuityRow, a: ContinuityRow) {
  return sameLedgerAccount(i, a) && i.amount_cents === a.amount_cents && dayGap(i.date, a.date) <= LIKELY_MATCH_DAYS
    && descriptionSimilarity(i, a) >= LIKELY_MATCH_SIMILARITY;
}

/**
 * One-to-one pairs only. Rows that could match each other form groups; a group is matched only when it
 * has as many incoming rows as rows in the books, and pairing both sides in date order gives a valid
 * match every time. Anything else is left for you (several identical purchases with different counts).
 */
export function pairUp(incoming: ContinuityRow[], books: ContinuityRow[], edge: (i: ContinuityRow, a: ContinuityRow) => boolean): [ContinuityRow, ContinuityRow][] {
  const adj = incoming.map((i) => books.map((a, k) => (edge(i, a) ? k : -1)).filter((k) => k >= 0));
  const back = books.map(() => [] as number[]);
  adj.forEach((ks, n) => ks.forEach((k) => back[k].push(n)));
  const seenI = new Set<number>();
  const out: [ContinuityRow, ContinuityRow][] = [];
  for (let start = 0; start < incoming.length; start++) {
    if (seenI.has(start) || !adj[start].length) continue;
    const I = new Set<number>([start]);
    const A = new Set<number>();
    const queue = [start];
    seenI.add(start);
    while (queue.length) {
      const n = queue.shift()!;
      for (const k of adj[n]) {
        if (A.has(k)) continue;
        A.add(k);
        for (const m of back[k]) if (!seenI.has(m)) { seenI.add(m); I.add(m); queue.push(m); }
      }
    }
    if (I.size !== A.size) continue;
    const order = (x: ContinuityRow, y: ContinuityRow) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.transaction_id < y.transaction_id ? -1 : 1);
    const is = [...I].map((n) => incoming[n]).sort(order);
    const as = [...A].map((k) => books[k]).sort(order);
    if (is.every((i, n) => edge(i, as[n]))) is.forEach((i, n) => out.push([i, as[n]]));
  }
  return out;
}

/** Rows in the books an incoming row could be: inside a window, not sent again with their own id, not already matched. */
function unclaimedSql(extra = '') {
  return `SELECT t.transaction_id, a.ledger_account_id, t.account_id, t.date, t.amount_cents, t.merchant, t.description
            FROM transactions t JOIN accounts a ON a.account_id = t.account_id
            JOIN continuity_windows w ON w.account_id = t.account_id
           WHERE t.origin = 'bank' AND t.date <= w.until_date
             AND NOT EXISTS (SELECT 1 FROM continuity_seen s WHERE s.transaction_id = t.transaction_id)
             AND NOT EXISTS (SELECT 1 FROM transaction_matches m WHERE m.old_id = t.transaction_id) ${extra}`;
}

async function applyMatch(db: LedgerDb, incoming_id: string, old_id: string, method: 'exact' | 'likely' | 'you') {
  const row = await db.get<{ row_json: string }>('SELECT row_json FROM incoming_transactions WHERE transaction_id = ?', incoming_id);
  if (!row) return;
  const t = JSON.parse(row.row_json) as PlaidTransaction;
  // The row in the books keeps its id and your decisions; the bank's own fields are updated. A decision
  // that depended on a changed field asks again (1A.3, through markDuplicates and recheckLinks).
  await upsertBankRow(db, { ...t, transaction_id: old_id }, new Map());
  await db.run('INSERT OR REPLACE INTO transaction_matches (new_id, old_id, method, status) VALUES (?, ?, ?, \'matched\')', incoming_id, old_id, method);
  await db.run('DELETE FROM incoming_transactions WHERE transaction_id = ?', incoming_id);
}

/** Matches held rows to rows already in the books: exact matches first, then likely ones. Returns how many matched. */
export async function matchIncoming(db: LedgerDb): Promise<number> {
  let matched = 0;
  for (const [stage, edge] of [['exact', exactMatch], ['likely', likelyMatch]] as const) {
    const incoming = await db.all<ContinuityRow>(
      `SELECT i.transaction_id, a.ledger_account_id, i.account_id, i.date, i.amount_cents, i.merchant, i.description
         FROM incoming_transactions i LEFT JOIN accounts a ON a.account_id = i.account_id`);
    if (!incoming.length) break;
    const books = await db.all<ContinuityRow>(unclaimedSql());
    for (const [i, a] of pairUp(incoming, books, edge)) {
      await applyMatch(db, i.transaction_id, a.transaction_id, stage);
      matched++;
    }
  }
  return matched;
}

export type IncomingCandidate = { transaction_id: string; date: string; amount_cents: number; merchant: string | null; description: string | null };
export type IncomingRow = {
  transaction_id: string; account_id: string; account_name: string | null; date: string; amount_cents: number;
  merchant: string | null; description: string | null; pending: boolean; currency_code: string | null;
  /** The nearest rows already in the books that it could be: same account and amount, closest dates first. */
  candidates: IncomingCandidate[];
};

function incomingScope(ctx: ProfileContext): string {
  if (ctx.kind === 'master') return '1';
  const ids = ctx.members.map((m) => m.ledger_account_id).filter((n) => Number.isSafeInteger(n));
  return ids.length ? `a.ledger_account_id IN (${ids.join(', ')})` : '0';
}

/** Held rows waiting for you, in this profile, oldest first. */
export async function incomingRows(db: LedgerDb, ctx: ProfileContext): Promise<IncomingRow[]> {
  if (!(await hasContinuity(db))) return [];
  const rows = await db.all<Omit<IncomingRow, 'candidates' | 'pending'> & { pending: number; ledger_account_id: number | null }>(
    `SELECT i.transaction_id, i.account_id, a.name AS account_name, a.ledger_account_id, i.date, i.amount_cents, i.merchant, i.description, i.pending, i.currency_code
       FROM incoming_transactions i LEFT JOIN accounts a ON a.account_id = i.account_id
      WHERE ${incomingScope(ctx)} ORDER BY i.date, i.transaction_id`);
  const out: IncomingRow[] = [];
  for (const r of rows) {
    const candidates = await db.all<IncomingCandidate>(
      `SELECT transaction_id, date, amount_cents, merchant, description FROM (${unclaimedSql()})
        WHERE amount_cents = ? AND ${r.ledger_account_id == null ? 'account_id = ?' : 'ledger_account_id = ?'}
        ORDER BY ABS(julianday(date) - julianday(?)), transaction_id LIMIT 3`,
      r.amount_cents, r.ledger_account_id ?? r.account_id, r.date);
    const { ledger_account_id: _l, ...rest } = r;
    out.push({ ...rest, pending: !!r.pending, candidates });
  }
  return out;
}

export type IncomingChoice = { kind: 'new' } | { kind: 'same'; transaction_id: string };

/** Your answer for a held row: it's new (it goes into the books), or it's one already there (it's matched to it). */
export function decideIncoming(db: LedgerDb, incoming_id: string, choice: IncomingChoice): Promise<void> {
  return serialized(async () => {
    await db.transaction(async () => {
      const row = await db.get<{ row_json: string; account_id: string }>('SELECT row_json, account_id FROM incoming_transactions WHERE transaction_id = ?', incoming_id);
      if (!row) throw new Error('That transaction was already decided. Refresh and try again.');
      if (choice.kind === 'same') {
        const inc = await db.get<ContinuityRow>(
          `SELECT i.transaction_id, a.ledger_account_id, i.account_id, i.date, i.amount_cents, i.merchant, i.description
             FROM incoming_transactions i LEFT JOIN accounts a ON a.account_id = i.account_id WHERE i.transaction_id = ?`, incoming_id);
        const old = await db.get<ContinuityRow>(`SELECT * FROM (${unclaimedSql()}) WHERE transaction_id = ?`, choice.transaction_id);
        if (!inc || !old || !sameLedgerAccount(inc, old)) throw new Error('That transaction can’t be matched any more. Refresh and try again.');
        await applyMatch(db, incoming_id, choice.transaction_id, 'you');
      } else {
        const t = JSON.parse(row.row_json) as PlaidTransaction;
        const defaults = new Map((await db.all<{ account_id: string; default_use: AccountUse }>(
          'SELECT account_id, default_use FROM accounts WHERE account_id = ?', t.account_id)).map((a) => [a.account_id, a.default_use]));
        await upsertBankRow(db, t, defaults);
        await db.run('DELETE FROM incoming_transactions WHERE transaction_id = ?', incoming_id);
        // You said it's new, so no other held row can be matched to it.
        await db.run('INSERT OR IGNORE INTO continuity_seen (transaction_id) VALUES (?)', t.transaction_id);
        await applyRules(db, new Set([t.transaction_id]));
        await applyPlaidCategories(db, new Set([t.transaction_id]));
      }
      await recheckLinks(db);
      await markDuplicates(db);
      await findTransfers(db);
      await findRefunds(db);
    });
  });
}

export type NotReturnedRow = { transaction_id: string; account_id: string; account_name: string | null; date: string; amount_cents: number; description: string | null };

/**
 * Rows in the books the bank didn't send again after a restore, once it said its history was complete.
 * They stay counted (they happened); this list is for information.
 */
export function notReturned(db: LedgerDb, ctx: ProfileContext): Promise<NotReturnedRow[]> {
  return db.all<NotReturnedRow>(
    `SELECT u.transaction_id, u.account_id, a.name AS account_name, u.date, u.amount_cents, u.description
       FROM (${unclaimedSql("AND w.reason = 'restore' AND w.closed_at IS NOT NULL AND w.hidden_at IS NULL")}) u
       JOIN accounts a ON a.account_id = u.account_id
      WHERE ${incomingScope(ctx)} ORDER BY u.date, u.transaction_id`);
}

/** Hides the not-sent-again list (the rows themselves don't change). */
export function hideNotReturned(db: LedgerDb): Promise<void> {
  return serialized(async () => {
    await db.run("UPDATE continuity_windows SET hidden_at = datetime('now') WHERE closed_at IS NOT NULL AND hidden_at IS NULL");
  });
}

/** Books before ledger version 8 (a safety copy, or the Master check on version 7) have no held rows. */
async function hasContinuity(db: LedgerDb) {
  return !!(await db.get<{ x: number }>("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'incoming_transactions'"));
}

/** Held rows in a period, in a profile: not counted, at risk, income and expenses apart (US dollars only). */
export async function incomingRisk(db: LedgerDb, ctx: ProfileContext, from: string, to: string) {
  if (!(await hasContinuity(db))) return { income_cents: 0, expense_cents: 0, count: 0 };
  const r = await db.get<{ income_cents: number | null; expense_cents: number | null; count: number | null }>(
    `SELECT SUM(CASE WHEN i.currency_code = 'USD' AND i.amount_cents < 0 THEN -i.amount_cents ELSE 0 END) AS income_cents,
            SUM(CASE WHEN i.currency_code = 'USD' AND i.amount_cents > 0 THEN i.amount_cents ELSE 0 END) AS expense_cents,
            COUNT(*) AS count
       FROM incoming_transactions i LEFT JOIN accounts a ON a.account_id = i.account_id
      WHERE i.pending = 0 AND i.date >= ? AND i.date <= ? AND ${incomingScope(ctx)}`, from, to);
  return { income_cents: r?.income_cents ?? 0, expense_cents: r?.expense_cents ?? 0, count: r?.count ?? 0 };
}
