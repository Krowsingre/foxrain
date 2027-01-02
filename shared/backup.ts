// Phase 2B.0 · portable backup format (next-phase plan, 2B.0).
//
// A backup is a logical export, not a database file: every table and column the allowlist
// includes, as JSON lines, compressed and encrypted under a key derived from the backup
// password alone. Nothing in it depends on the device (no DPAPI, Keychain or SQLCipher key),
// so the password opens it anywhere. Restore builds Foxrain's own schema for the backup's
// ledger version and inserts only allowlisted columns; a schema in the file is never used.
//
// The crypto and compression come from the app (`BackupCrypto`): Node's on Windows, pure-JS
// libraries on iPhone. Both must produce the same bytes for the same input; a test checks that.

import { refreshCoverage, type LedgerDb, type SqlValue } from './ledger';

export const BACKUP_FORMAT = 1;
export const BACKUP_MAGIC = 'FOXRAIN-BACKUP 1\n';

/** What each app supplies. Every function is pure: no files, no device keys. */
export type BackupCrypto = {
  randomBytes(n: number): Uint8Array;
  sha256(data: Uint8Array): Uint8Array;
  /** scrypt key derivation. */
  scrypt(password: string, salt: Uint8Array, p: { N: number; r: number; p: number; dkLen: number }): Promise<Uint8Array>;
  /** AES-256-GCM; the result is ciphertext followed by the 16-byte tag. */
  encrypt(key: Uint8Array, nonce: Uint8Array, plain: Uint8Array, aad: Uint8Array): Uint8Array;
  /** Throws if the tag doesn't match (wrong password or an altered file). */
  decrypt(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array, aad: Uint8Array): Uint8Array;
  gzip(data: Uint8Array): Uint8Array;
  gunzip(data: Uint8Array): Uint8Array;
};

/** scrypt cost, stored in each file, so a later change doesn't break old backups. */
export const KDF = { N: 2 ** 15, r: 8, p: 1, dkLen: 32 } as const;

type Include = { include: true; columns: string[]; exclude?: Record<string, string> };
type Exclude = { include: false; reason: string };

/**
 * The allowlist for ledger versions 7 and 8: every persistent table and every column, with a policy.
 * A test lists sqlite_schema and fails if anything here is missing, so a new table or column
 * can't ship without a decision. Excluded columns come back empty after a restore.
 */
export const BACKUP_POLICY: Record<number, Record<string, Include | Exclude>> = {
  7: {
    account_balances: { include: true, columns: ['id', 'ledger_account_id', 'account_id', 'current_cents', 'available_cents', 'currency_code', 'observed_at', 'source', 'source_as_of'] },
    account_identity_decisions: { include: true, columns: ['plaid_account_a', 'plaid_account_b', 'decision', 'decided_at', 'prev_ledger_account_id', 'moved_accounts'] },
    accounts: { include: true, columns: ['account_id', 'item_id', 'name', 'type', 'subtype', 'mask', 'current_balance_cents', 'ledger_account_id', 'persistent_account_id', 'default_use', 'source', 'kind', 'currency_code', 'opening_balance_cents', 'opening_balance_date', 'opening_balance_source', 'created_at'] },
    bank_items: {
      include: true,
      columns: ['item_id', 'institution_name', 'sync_cursor', 'linked_at', 'last_sync_at', 'last_error', 'institution_id', 'last_attempt_at', 'last_success_at', 'currency_backfill'],
      exclude: { sync_cursor: 'the live cursor: a restored bank starts a fresh full download, matched to the rows it already has' },
    },
    categories: { include: true, columns: ['id', 'name', 'kind', 'tax_line', 'scope', 'archived', 'flexibility', 'flexibility_source', 'protected_cents'] },
    coverage_intervals: { include: true, columns: ['id', 'ledger_account_id', 'from_date', 'to_date', 'state', 'evidence', 'source', 'recorded_at', 'superseded_at'] },
    currency_assessment: { include: true, columns: ['year', 'item_id', 'institution_name', 'linked', 'rows', 'income_cents', 'expense_cents', 'captured_at', 'seen_at'] },
    duplicate_decisions: { include: true, columns: ['id', 'transaction_id', 'other_transaction_id', 'verdict', 'state', 'decided_at', 'decided_amount_cents', 'decided_description', 'decided_other_amount_cents', 'decided_other_description', 'decided_key', 'decided_other_key', 'source', 'superseded_at'] },
    identity_merge_snapshots: { include: true, columns: ['id', 'from_ledger_id', 'to_ledger_id', 'memberships_json', 'created_at', 'reversed_at'] },
    ledger_accounts: { include: true, columns: ['id', 'display_name', 'origin_account_id', 'created_at'] },
    ledger_meta: { include: true, columns: ['key', 'value'] },
    profile_account_history: { include: true, columns: ['id', 'profile_id', 'ledger_account_id', 'use_filter', 'from_at', 'to_at'] },
    profile_accounts: { include: true, columns: ['profile_id', 'ledger_account_id', 'use_filter', 'added_at', 'conflict_with'] },
    profile_prefs: { include: true, columns: ['profile_id', 'key', 'value'] },
    profiles: { include: true, columns: ['id', 'name', 'kind', 'status', 'template', 'sort_order', 'membership_version', 'created_at'] },
    receipts: { include: true, columns: ['id', 'transaction_id', 'file_uri', 'added_at'] },
    refund_links: { include: true, columns: ['id', 'refund_id', 'purchase_id', 'amount_cents', 'status', 'reason', 'decided_at', 'prev_category_id', 'prev_category_source', 'purchase_amount_cents'] },
    report_reference: { include: true, columns: ['period', 'income_cents', 'expense_cents', 'net_cents', 'app_version', 'captured_at'] },
    rules: { include: true, columns: ['id', 'match_field', 'match_text', 'category_id', 'priority'] },
    sync_log: { include: true, columns: ['id', 'item_id', 'started_at', 'finished_at', 'result', 'cursor_before', 'cursor_after', 'history_status', 'error'] },
    transaction_splits: { include: true, columns: ['id', 'transaction_id', 'category_id', 'amount_cents', 'note'] },
    transactions: { include: true, columns: ['transaction_id', 'account_id', 'date', 'amount_cents', 'merchant', 'description', 'pending', 'category_id', 'is_business', 'note', 'plaid_primary', 'plaid_detailed', 'duplicate_of', 'not_duplicate', 'duplicate_confirmed', 'category_source', 'use', 'use_source', 'use_decided_at', 'currency_code', 'currency_state', 'currency_source', 'currency_confirmed_at', 'origin', 'entry_key', 'flow_type', 'flow_type_source', 'flow_type_decided_at', 'flow_type_confidence'] },
    transfer_links: { include: true, columns: ['id', 'out_id', 'in_id', 'status', 'evidence', 'decided_at', 'source', 'out_amount_cents', 'in_amount_cents', 'out_date', 'in_date', 'out_prev_category_id', 'out_prev_category_source', 'in_prev_category_id', 'in_prev_category_source'] },
    use_review_rows: { include: true, columns: ['review_id', 'transaction_id', 'old_use', 'old_source', 'old_decided_at'] },
    use_reviews: { include: true, columns: ['id', 'account_id', 'date_from', 'date_to', 'target', 'include_mine', 'rows_changed', 'applied_at', 'undone_at'] },
  },
};
// Version 8 (2A.1 continuity) adds four tables; everything else is as in version 7.
BACKUP_POLICY[8] = {
  ...BACKUP_POLICY[7],
  continuity_windows: { include: true, columns: ['account_id', 'until_date', 'reason', 'opened_at', 'closed_at', 'hidden_at'] },
  continuity_seen: { include: true, columns: ['transaction_id'] },
  incoming_transactions: { include: true, columns: ['transaction_id', 'account_id', 'date', 'amount_cents', 'merchant', 'description', 'pending', 'currency_code', 'row_json', 'received_at'] },
  transaction_matches: { include: true, columns: ['new_id', 'old_id', 'method', 'status', 'decided_at'] },
};

// Version 9 renames starter categories only; the tables are as in version 8.
BACKUP_POLICY[9] = { ...BACKUP_POLICY[8] };

/** The columns a backup carries for a table: the included ones, in the allowlist's order. */
function carried(p: Include): string[] {
  return p.columns.filter((c) => !p.exclude?.[c]);
}

/**
 * Insert order: parents before children, so the restore's foreign keys hold even if checked
 * as rows go in. Every included table must appear here.
 */
const ORDER = [
  'ledger_meta', 'categories', 'rules', 'bank_items', 'ledger_accounts', 'accounts', 'account_identity_decisions',
  'account_balances', 'coverage_intervals', 'sync_log', 'currency_assessment', 'report_reference',
  'transactions', 'transaction_splits', 'receipts', 'duplicate_decisions', 'transfer_links', 'refund_links',
  'use_reviews', 'use_review_rows', 'profiles', 'profile_accounts', 'profile_account_history', 'profile_prefs',
  'identity_merge_snapshots', 'continuity_windows', 'continuity_seen', 'incoming_transactions', 'transaction_matches',
];

export type BackupTable = { name: string; columns: string[]; rows: number; sha256: string };
export type BackupHeader = {
  format: number;
  ledger_version: number;
  app_version: string;
  created_at: string;
  tables: BackupTable[];
  /** A short summary for the restore preview. */
  summary: BackupSummary;
};
export type BackupSummary = {
  transactions: number;
  rules: number;
  banks: string[];
  accounts: number;
  first_date: string | null;
  last_date: string | null;
  /** The latest sync or decision in the books, for the restore preview. Missing in older backups. */
  last_change?: string | null;
};

// UTF-8 by hand: the iPhone's JavaScript engine may not have TextDecoder.
const enc = {
  encode(s: string): Uint8Array {
    const out: number[] = [];
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return Uint8Array.from(out);
  },
};
const dec = {
  decode(b: Uint8Array): string {
    let s = '';
    let chunk: number[] = [];
    const flush = () => { s += String.fromCodePoint(...chunk); chunk = []; };
    for (let i = 0; i < b.length;) {
      const x = b[i];
      const need = x < 0x80 ? 0 : x >= 0xf0 && x < 0xf8 ? 3 : x >= 0xe0 ? 2 : x >= 0xc2 && x < 0xe0 ? 1 : -1;
      if (need < 0 || i + need >= b.length + (need ? 0 : 1)) throw new Error('bad utf-8');
      let c = need === 0 ? x : x & (0x3f >> need);
      for (let k = 1; k <= need; k++) {
        const y = b[i + k];
        if ((y & 0xc0) !== 0x80) throw new Error('bad utf-8');
        c = (c << 6) | (y & 63);
      }
      chunk.push(c);
      if (chunk.length >= 4096) flush();
      i += need + 1;
    }
    flush();
    return s;
  },
};
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const b64 = (b: Uint8Array) => {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export class BackupError extends Error {
  constructor(public code: 'wrong_password' | 'not_a_backup' | 'newer' | 'unsupported' | 'damaged' | 'not_empty', message: string) {
    super(message);
  }
}

export const BACKUP_MESSAGES = {
  wrong_password: 'Wrong password, or the file was changed.',
  not_a_backup: 'This isn’t a Foxrain backup.',
  newer: 'This backup was made by a newer Foxrain. Update Foxrain, then restore it.',
  unsupported: 'This backup’s format isn’t supported.',
  damaged: 'This backup is damaged.',
  not_empty: 'Restore needs empty books.',
} as const;

const fail = (code: keyof typeof BACKUP_MESSAGES) => new BackupError(code, BACKUP_MESSAGES[code]);

/** Reads the ledger version from the books. */
export async function ledgerVersion(db: LedgerDb): Promise<number> {
  return (await db.get<{ user_version: number }>('PRAGMA user_version'))?.user_version ?? 0;
}

/**
 * The backup stream: a header line, then each included table's rows as JSON arrays, one per
 * line, in allowlist column order. Read inside one transaction so it's one consistent state.
 */
export async function exportStream(db: LedgerDb, app_version: string, c: Pick<BackupCrypto, 'sha256'>, now: Date = new Date()): Promise<{ header: BackupHeader; text: string }> {
  const version = await ledgerVersion(db);
  const policy = BACKUP_POLICY[version];
  if (!policy) throw fail('unsupported');
  const bodies: string[] = [];
  const tables: BackupTable[] = [];
  let summary: BackupSummary = { transactions: 0, rules: 0, banks: [], accounts: 0, first_date: null, last_date: null };
  await db.transaction(async () => {
    for (const name of ORDER) {
      const p = policy[name];
      if (!p || !p.include) continue;
      const cols = carried(p);
      const rows = await db.all<Record<string, SqlValue>>(`SELECT ${cols.map((c) => `"${c}"`).join(', ')} FROM "${name}" ORDER BY rowid`);
      const lines = rows.map((r) => JSON.stringify(cols.map((c) => r[c] ?? null)));
      const body = lines.map((l) => `${l}\n`).join('');
      tables.push({ name, columns: cols, rows: rows.length, sha256: hex(c.sha256(enc.encode(body))) });
      bodies.push(body);
    }
    summary = await summarize(db);
  });
  const header: BackupHeader = { format: BACKUP_FORMAT, ledger_version: version, app_version, created_at: now.toISOString(), tables, summary };
  return { header, text: `${JSON.stringify(header)}\n${bodies.join('')}` };
}

/** The restore preview's figures for a set of books: the same for a backup's header and the current books. */
export async function summarize(db: LedgerDb): Promise<BackupSummary> {
  const d = await db.get<{ a: string | null; b: string | null; n: number }>('SELECT MIN(date) AS a, MAX(date) AS b, COUNT(*) AS n FROM transactions');
  const latest = await db.get<{ t: string | null }>(
    `SELECT MAX(t) AS t FROM (
       SELECT MAX(last_success_at) AS t FROM bank_items
       UNION ALL SELECT MAX(decided_at) FROM duplicate_decisions
       UNION ALL SELECT MAX(decided_at) FROM transfer_links
       UNION ALL SELECT MAX(decided_at) FROM refund_links
       UNION ALL SELECT MAX(use_decided_at) FROM transactions
       UNION ALL SELECT MAX(applied_at) FROM use_reviews)`);
  return {
    transactions: d?.n ?? 0,
    rules: (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM rules'))?.n ?? 0,
    banks: (await db.all<{ n: string | null }>("SELECT institution_name AS n FROM bank_items WHERE item_id <> 'manual' ORDER BY linked_at")).map((r) => r.n ?? 'Bank'),
    accounts: (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM accounts'))?.n ?? 0,
    first_date: d?.a ?? null,
    last_date: d?.b ?? null,
    last_change: latest?.t ?? null,
  };
}

/** Seals a stream under the password: magic, a parameter line (also the AAD), then ciphertext. */
export async function seal(text: string, password: string, c: BackupCrypto, kdf: { N: number; r: number; p: number } = KDF): Promise<Uint8Array> {
  if (!password) throw new Error('Enter a backup password.');
  const salt = c.randomBytes(16);
  const nonce = c.randomBytes(12);
  const params = JSON.stringify({ kdf: 'scrypt', N: kdf.N, r: kdf.r, p: kdf.p, salt: b64(salt), cipher: 'aes-256-gcm', nonce: b64(nonce), compression: 'gzip' });
  const aad = enc.encode(`${BACKUP_MAGIC}${params}\n`);
  const key = await c.scrypt(password, salt, { ...kdf, dkLen: 32 });
  const sealed = c.encrypt(key, nonce, c.gzip(enc.encode(text)), aad);
  const out = new Uint8Array(aad.length + sealed.length);
  out.set(aad, 0);
  out.set(sealed, aad.length);
  return out;
}

/** Opens a sealed file with the password. Nothing is written anywhere. */
export async function unseal(file: Uint8Array, password: string, c: BackupCrypto): Promise<string> {
  const magic = enc.encode(BACKUP_MAGIC);
  if (file.length < magic.length || magic.some((b, i) => file[i] !== b)) throw fail('not_a_backup');
  const nl = file.indexOf(10, magic.length);
  if (nl < 0) throw fail('damaged');
  let params: { kdf: string; N: number; r: number; p: number; salt: string; cipher: string; nonce: string; compression: string };
  try {
    params = JSON.parse(dec.decode(file.subarray(magic.length, nl)));
  } catch {
    throw fail('damaged');
  }
  if (params.kdf !== 'scrypt' || params.cipher !== 'aes-256-gcm' || params.compression !== 'gzip') throw fail('unsupported');
  // Refuse absurd costs from a crafted file before spending memory on them.
  if (!(params.N >= 2 ** 10 && params.N <= 2 ** 20 && params.r >= 1 && params.r <= 16 && params.p >= 1 && params.p <= 4)) throw fail('unsupported');
  const aad = file.subarray(0, nl + 1);
  const key = await c.scrypt(password, unb64(params.salt), { N: params.N, r: params.r, p: params.p, dkLen: 32 });
  let plain: Uint8Array;
  try {
    plain = c.decrypt(key, unb64(params.nonce), file.subarray(nl + 1), aad);
  } catch {
    throw fail('wrong_password');
  }
  try {
    return dec.decode(c.gunzip(plain));
  } catch {
    throw fail('damaged');
  }
}

/** Splits and checks a stream: header, then each table's lines, counted and hashed. */
export function parseStream(text: string, appVersion: number, c: Pick<BackupCrypto, 'sha256'>): { header: BackupHeader; rows: Map<string, SqlValue[][]> } {
  const first = text.indexOf('\n');
  if (first < 0) throw fail('damaged');
  let header: BackupHeader;
  try {
    header = JSON.parse(text.slice(0, first));
  } catch {
    throw fail('damaged');
  }
  if (header.format !== BACKUP_FORMAT) throw fail(header.format > BACKUP_FORMAT ? 'newer' : 'unsupported');
  if (header.ledger_version > appVersion) throw fail('newer');
  const policy = BACKUP_POLICY[header.ledger_version];
  if (!policy) throw fail('unsupported');
  // Every table and column must be the allowlist's own for that version: nothing unknown goes in.
  for (const t of header.tables) {
    const p = policy[t.name];
    if (!p || !p.include) throw new BackupError('unsupported', `This backup has a table Foxrain doesn’t know: ${t.name}.`);
    const want = carried(p);
    if (t.columns.length !== want.length || t.columns.some((col, i) => col !== want[i]))
      throw new BackupError('unsupported', `This backup’s ${t.name} columns don’t match Foxrain’s.`);
  }
  const rows = new Map<string, SqlValue[][]>();
  let at = first + 1;
  for (const t of header.tables) {
    let end = at;
    for (let i = 0; i < t.rows; i++) {
      const nl = text.indexOf('\n', end);
      if (nl < 0) throw fail('damaged');
      end = nl + 1;
    }
    const body = text.slice(at, end);
    if (hex(c.sha256(enc.encode(body))) !== t.sha256) throw fail('damaged');
    const list: SqlValue[][] = [];
    for (const line of body.split('\n')) {
      if (!line) continue;
      const v = JSON.parse(line);
      if (!Array.isArray(v) || v.length !== t.columns.length || v.some((x) => x !== null && typeof x !== 'string' && typeof x !== 'number'))
        throw fail('damaged');
      list.push(v);
    }
    rows.set(t.name, list);
    at = end;
  }
  if (at !== text.length) throw fail('damaged');
  return { header, rows };
}

/**
 * Inserts a parsed backup into books that already have Foxrain's own schema for the backup's
 * ledger version and hold no rows of their own (the caller builds them). One transaction;
 * counts are checked after. The caller then upgrades the books if the backup is older.
 */
export async function restoreInto(db: LedgerDb, parsed: { header: BackupHeader; rows: Map<string, SqlValue[][]> }): Promise<void> {
  const { header, rows } = parsed;
  if ((await ledgerVersion(db)) !== header.ledger_version) throw new Error('The new books must be at the backup’s ledger version.');
  await db.transaction(async () => {
    // A fresh schema seeds the starter categories and Master; the backup's own rows replace them.
    for (const t of [...header.tables].reverse()) await db.run(`DELETE FROM "${t.name}"`);
    for (const name of ORDER) {
      const t = header.tables.find((x) => x.name === name);
      if (!t) continue;
      const sql = `INSERT INTO "${name}" (${t.columns.map((c) => `"${c}"`).join(', ')}) VALUES (${t.columns.map(() => '?').join(', ')})`;
      for (const r of rows.get(name) ?? []) await db.run(sql, ...r);
    }
    for (const t of header.tables) {
      const n = (await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM "${t.name}"`))?.n ?? 0;
      if (n !== t.rows) throw fail('damaged');
    }
    await db.run("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('restored_from', ?)", header.created_at);
    await db.run("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('restored_at', datetime('now'))");
    // Coverage resting only on syncs up to here is marked restored (deriveCoverage).
    await db.run("INSERT OR REPLACE INTO ledger_meta (key, value) SELECT 'restored_log_mark', COALESCE(MAX(id), 0) FROM sync_log");
  });
  await refreshCoverage(db);
}

/** Figures a round trip must keep the same (the plan's "identical gross income, gross expenses, rules and decisions"). */
export async function fingerprint(db: LedgerDb): Promise<Record<string, unknown>> {
  const one = async (sql: string) => (await db.get<Record<string, unknown>>(sql)) ?? {};
  return {
    gross: await one("SELECT SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END) AS income, SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END) AS expenses, COUNT(*) AS n FROM transactions"),
    rules: await db.all('SELECT match_field, match_text, category_id, priority FROM rules ORDER BY id'),
    decisions: await db.all('SELECT transaction_id, other_transaction_id, verdict, state FROM duplicate_decisions ORDER BY id'),
    links: await db.all('SELECT out_id, in_id, status FROM transfer_links ORDER BY id'),
    refunds: await db.all('SELECT refund_id, purchase_id, status FROM refund_links ORDER BY id'),
    uses: await db.all('SELECT transaction_id, use, use_source, category_id, category_source, note, flow_type, currency_state FROM transactions ORDER BY transaction_id'),
    profiles: await db.all('SELECT p.name, p.kind, p.status, m.ledger_account_id, m.use_filter FROM profiles p LEFT JOIN profile_accounts m ON m.profile_id = p.id ORDER BY p.id, m.ledger_account_id'),
  };
}
