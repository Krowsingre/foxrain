// Formatting, colors, icon paths and chart math shared by the Windows and iPhone
// apps. Matches design/approved (Krowsingre Publishing). No UI framework code here.
import type { AccountUse, BalanceRecord, Category, Flexibility, CategoryKind, CurrencyState, DayTotals, DuplicateAction, FlowType, HistoryItem, Pnl, ProfileBalance, TxnRow, Use } from './ledger';
import { OPEN_LABELS, categoryFits, starterName } from './ledger';

export const ICON_PATHS = {
  ledger: 'M4 4h16v16H4zM4 9h16M9 9v11M12 13h5m-5 3h5',
  review: 'M9 12l2 2 4-5 M20 12a8 8 0 1 1-8-8h5l3 3z',
  reports: 'M4 19V9m7 10V4m7 15v-6',
  rules: 'M4 6h4m4 0h8M4 18h9m4 0h3M8 4h4v4H8zM13 16h4v4h-4z',
  banks: 'M3 9l9-6 9 6H3zm2 3v6m7-6v6m7-6v6M3 21h18',
  settings: 'M5 5a10 10 0 1 0 14 0A10 10 0 0 0 5 5M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
  sync: 'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5M4 14a8 8 0 0 0 14 4l3-3m0 5v-5h-5',
  search: 'M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0m-2 5 6 6',
  filter: 'M3 7h6m4 0h8M3 17h11m4 0h3M9 5h4v4H9zM14 15h4v4h-4z',
  export: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  close: 'M6 6l12 12M18 6 6 18',
  add: 'M5 12h14M12 5v14',
} as const;
export type IconName = keyof typeof ICON_PATHS;

export const COLORS = {
  canvas: '#fffefa', rail: '#f6f5ef', ink: '#242824', muted: '#696c65', line: '#e8e7e0',
  rust: '#ae471f', green: '#167056', warnText: '#a14d17', warnBg: '#fcf0de', hot: '#f9e6d9', hotText: '#9f3d19',
} as const;

/** Cents to "$1,234.56" with a real minus sign for negatives. */
export const money = (cents: number, currency?: string | null) => {
  const n = (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Another currency is shown with its code, never a dollar sign and never converted (audit C7).
  if (currency && currency !== 'USD') return `${cents < 0 ? '−' : ''}${n} ${currency}`;
  return `${cents < 0 ? '−' : ''}$${n}`;
};

/** An amount whose currency may not be checked yet: dollars only when confirmed, never a $ on anything else. */
export const moneyChecked = (cents: number, code: string | null, state: string) => {
  if (state === 'confirmed_usd') return money(cents);
  if (state === 'confirmed_foreign') return money(cents, code);
  const n = (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${cents < 0 ? '−' : ''}${n}${code ? ` ${code}` : ''} (currency not checked)`;
};

/** A transfer question's note: a missing side is said plainly, and a manual edit isn't blamed on the bank (0.12.1 follow-up, C2). */
/** Who changed a pair is read from its rows' origin, not from how the pair was found: two manual rows can be matched too. */
export function transferNote(l: { status: string; out: { origin: string }; in: { origin: string } | null; ambiguous: boolean }): string {
  if (!l.in) return 'The other side is no longer in your books. Only this side is left.';
  if (l.status === 'needs_review') {
    const manual = [l.out.origin, l.in.origin].filter((o) => o === 'manual').length;
    return manual === 2 ? 'Changed Since You Entered It' : manual === 0 ? 'Changed by the Bank' : 'Changed Since You Confirmed It';
  }
  return l.ambiguous ? 'More Than One Match' : '';
}

/** A transaction amount as money in (+) or out (−). Plaid amounts are positive for money out. */
export const signed = (amount_cents: number, currency?: string | null) => {
  const v = -amount_cents;
  return `${v > 0 ? '+' : ''}${money(v, currency)}`;
};
/** A cash flow figure (money in is positive): + for in, − for out. */
export const flowSigned = (cents: number) => signed(-cents);
/** Cash change, or why a profile with a shared account has none (P2). */
export const cashChangeText = (cents: number | null) => (cents == null ? 'Includes a Shared Account' : flowSigned(cents));

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const parse = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return { y, m, d };
};
export const shortDate = (iso: string, withYear = false) => {
  const { y, m, d } = parse(iso);
  return `${MONTHS[m - 1].slice(0, 3)} ${d}${withYear ? `, ${y}` : ''}`;
};
export const longDate = (iso: string) => {
  const { y, m, d } = parse(iso);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
};
export const monthLabel = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};
export const isoDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** "10:24 AM" today, otherwise "Dec 24, 10:24 AM". Input is SQLite UTC "YYYY-MM-DD HH:MM:SS". */
export function syncedAt(sqliteUtc: string | null) {
  if (!sqliteUtc) return null;
  const t = new Date(sqliteUtc.replace(' ', 'T') + 'Z');
  const time = t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return t.toDateString() === new Date().toDateString() ? time : `${shortDate(isoDate(t))}, ${time}`;
}

export const accountLabel = (r: Pick<TxnRow, 'account_name' | 'account_mask'>) =>
  r.account_mask ? `${r.account_name} · ${r.account_mask}` : r.account_name;

export const merchantName = (r: Pick<TxnRow, 'merchant' | 'description'>) => r.merchant || r.description || 'Unknown';

const hash = (s: string) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);

const TILE_COLORS = ['#6458d8', '#cd4337', '#a47748', '#a4427c', '#315c54', '#2e3030', '#647e44', '#bf5239', '#53728f', '#595f61', '#30534f', '#4772b4', '#446c8b', '#784583', '#466e48', '#b5754f', '#7c5843'];
export const tileColor = (name: string) => TILE_COLORS[hash(name.toLowerCase()) % TILE_COLORS.length];

const CATEGORY_COLORS: Record<string, string> = {
  'Sales / Revenue': '#3d8a76',
  'Other Income': '#218577',
  'Software & Subscriptions': '#8881bd',
  Supplies: '#638ab5',
  Meals: '#c47d53',
  Travel: '#9a8241',
  'Office Expense': '#668c99',
  Advertising: '#ba6983',
  'Transfer between Accounts': '#929594',
  'Credit Card Payment': '#929594',
};
const OTHER_COLORS = ['#6f8f6a', '#b07a4f', '#5f7fa8', '#9b6b9e', '#a08a3e', '#5d8f8a', '#b0655e'];
export const categoryColor = (c: Pick<Category, 'name' | 'kind'>) =>
  CATEGORY_COLORS[starterName(c.name)] ?? (c.kind === 'transfer' ? '#929594' : OTHER_COLORS[hash(c.name) % OTHER_COLORS.length]);

export const KIND_LABEL: Record<CategoryKind, string> = { income: 'Income', expense: 'Expenses', transfer: 'Not Income or Expense' };

/** Where a category came from, as shown under the category picker. */
export const SOURCE_LABEL: Record<string, string> = { you: 'Set by You', rule: 'Set by a Rule', plaid: 'Set by Auto Sort' };

export type Period = { id: string; label: string; from: string; to: string };

/** A period id is a month "YYYY-MM", "this-year", "last-year", "custom" or "all". */
export function periodFor(id: string, custom: [string, string] = ['', '']): Period {
  const y = new Date().getFullYear();
  if (/^\d{4}-\d{2}$/.test(id)) {
    const [yy, mm] = id.split('-').map(Number);
    return { id, label: monthLabel(id), from: `${id}-01`, to: isoDate(new Date(yy, mm, 0)) };
  }
  if (id === 'this-year') return { id, label: `${y}`, from: `${y}-01-01`, to: `${y}-12-31` };
  if (id === 'last-year') return { id, label: `${y - 1}`, from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
  if (id === 'custom') {
    const ok = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
    // An unfinished range is invalid (from after to), so nothing is queried until both dates are set.
    if (!ok(custom[0]) || !ok(custom[1])) return { id, label: 'Custom Range', from: '9999-12-31', to: '0000-01-01' };
    return { id, label: `${shortDate(custom[0], true)} to ${shortDate(custom[1], true)}`, from: custom[0], to: custom[1] };
  }
  return { id: 'all', label: 'All Time', from: '1900-01-01', to: '2999-12-31' };
}

/** Running-total polyline points for a 120x44 sparkline, or null when there is too little data. */
export function sparkPoints(days: DayTotals[], from: string, to: string, pick: (d: DayTotals) => number): string | null {
  const today = isoDate(new Date());
  const end = to < today ? to : today;
  const dates = days.filter((d) => d.date >= from && d.date <= end);
  if (dates.length < 2) return null;
  const v = [0];
  for (const d of dates) v.push(v[v.length - 1] + pick(d));
  const lo = Math.min(...v);
  const h = Math.max(...v) - lo || 1;
  const step = 120 / (v.length - 1);
  const pts = v.map((x, i) => `${(i * step).toFixed(1)},${(38 - ((x - lo) / h) * 34).toFixed(1)}`).join(' ');
  return pts;
}

export const errorText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

// ---- duplicates (1A.3, 1A.3a): the same wording and buttons on both apps ------------------


export type DuplicateView = {
  /** Short label for the list row, or null when there's nothing to say. */
  badge: string | null;
  /** The sentence shown in the transaction's detail. */
  text: string;
  /** Buttons, first is the main one. */
  actions: { label: string; action: DuplicateAction; done: string }[];
} | null;

export function duplicateView(row: Pick<TxnRow, 'duplicate_status' | 'decision_state'>): DuplicateView {
  switch (row.duplicate_status) {
    case 'possible':
      return {
        badge: 'Possible Duplicate',
        text: 'This looks like a copy of another charge. It stays out of profit and loss until you decide.',
        actions: [
          { label: 'Keep Both Charges', action: 'keep', done: 'Both Charges Included' },
          { label: 'Confirm Duplicate', action: 'confirm', done: 'Duplicate Excluded' },
        ],
      };
    case 'confirmed_copy':
      return row.decision_state === 'needs_review'
        ? {
          badge: 'Check Again',
          text: 'This changed since you decided. Check again?',
          actions: [
            { label: 'Confirm Duplicate', action: 'confirm', done: 'Duplicate Excluded' },
            { label: 'Keep Both Charges', action: 'keep', done: 'Both Charges Included' },
            { label: 'Back to Review', action: 'reopen', done: 'Back in Review' },
          ],
        }
        : {
          badge: 'Duplicate',
          text: 'You confirmed this is a copy. It stays out of profit and loss.',
          actions: [
            { label: 'Back to Review', action: 'reopen', done: 'Back in Review' },
            { label: 'Keep Both Charges', action: 'keep', done: 'Both Charges Included' },
          ],
        };
    case 'orphaned':
      return {
        badge: 'Check Duplicate',
        text: 'The transaction you kept was removed by the bank. Count this one instead?',
        actions: [
          { label: 'Count This One', action: 'keep', done: 'Counted' },
          { label: 'Keep Excluded', action: 'exclude', done: 'Kept Excluded' },
        ],
      };
    default:
      return null;
  }
}

/** The lines under a report's totals while it's Provisional (1A.2). Empty when it isn't. */
export function provisionalLines(p: Pnl): string[] {
  if (!p.provisional) return [];
  const out: string[] = [];
  // Duplicates and account choices are different questions, so they get their own lines (P1).
  const m = p.membership_risk;
  const r = p.incoming_risk;
  const di = p.at_risk.income_cents - m.income_cents - r.income_cents;
  const de = p.at_risk.expense_cents - m.expense_cents - r.expense_cents;
  if (di) out.push(`Possible duplicate income: ${money(di)} · Income including them: ${money(p.income_cents + di)}`);
  if (de) out.push(`Possible duplicate expenses: ${money(de)} · Expenses including them: ${money(p.expense_cents + de)}`);
  if (m.income_cents || m.expense_cents) out.push(`Waiting for an account choice: ${money(m.income_cents)} income · ${money(m.expense_cents)} expenses`);
  if (r.count) out.push(`Sent again after restoring, not decided: ${money(r.income_cents)} income · ${money(r.expense_cents)} expenses`);
  return out;
}

// ---- Phase 1B labels, shared by both apps -------------------------------------------------

export const USE_LABEL: Record<Use, string> = { business: 'Business', personal: 'Personal', undecided: 'Needs a Decision' };
export const ACCOUNT_USE_LABEL: Record<AccountUse, string> = { business: 'Business', personal: 'Personal', ask: 'Ask' };

export function currencyStateLabel(state: CurrencyState, code: string | null): string {
  switch (state) {
    case 'confirmed_usd': return 'USD';
    case 'confirmed_foreign': return `${code ?? 'Other'} (not counted)`;
    case 'unknown': return 'Unknown';
    case 'backfill_failed': return 'Check Failed, Retried Next Sync';
    default: return 'Waiting for the Next Sync';
  }
}

/** One line per open item in a period, with income and expenses apart (1B.4). Empty when clean. */
export function openLines(p: Pnl): string[] {
  // Amounts add US-dollar rows only; others are counted, never added as dollars (audit A4).
  return p.open.map((o) => {
    const other = o.not_usd ? `${o.not_usd} in another or unchecked currency, not added` : '';
    if (o.not_usd === o.count) return `${OPEN_LABELS[o.kind]} (${o.count}): ${other}`;
    const [i, e] = o.kind === 'undetermined' ? ['in', 'out'] : ['income', 'expenses'];
    return `${OPEN_LABELS[o.kind]} (${o.count}): ${money(o.income_cents)} ${i} · ${money(o.expense_cents)} ${e}${other ? ` · ${other}` : ''}`;
  });
}

/** F1: counted rows whose type isn't confirmed, under a report's totals. Null when there are none. */
export function typeUnconfirmedLine(p: Pnl): string | null {
  const t = p.type_unconfirmed;
  if (!t.count) return null;
  return `Type not confirmed (${t.count}): ${money(t.income_cents)} income · ${money(t.expense_cents)} expenses, counted`;
}

/** Types you can pick in the Type menu, in the menu's order. Not known is Foxrain's answer, never a choice. */
export const FLOW_TYPE_CHOICES: FlowType[] = ['earned_income', 'refund', 'financing_in', 'spending', 'interest_fees', 'debt_principal', 'transfer', 'owner_draw'];
/** Same direction rules as the ledger's setFlowType, so the menu offers only what it accepts. */
export function typeFits(t: FlowType, row: TxnRow) {
  const transferish = row.in_transfer_pair === 1 || row.category_kind === 'transfer';
  if (t === 'owner_draw') return transferish;
  if (t === 'transfer') return true;
  return ['earned_income', 'refund', 'financing_in'].includes(t) ? row.amount_cents < 0 : row.amount_cents > 0;
}

/** F4: flexibility of a personal spending category, as shown. */
export const FLEXIBILITY_LABEL: Record<Flexibility, string> = { fixed: 'Fixed', needed: 'Needed but Flexible', optional: 'Optional', irregular: 'Irregular' };
/** The order categories are grouped in on the Rules page and in pickers. */
export const CATEGORY_GROUPS = ['Business Income', 'Business Expenses', 'Personal Income', 'Personal Expenses', KIND_LABEL.transfer];

/** F4: the line Review shows on a row whose category is of the other use. Null when it fits. */
export function scopeQuestionText(row: Pick<TxnRow, 'scope_question' | 'use'>): string | null {
  if (!row.scope_question) return null;
  return row.use === 'personal' ? 'A personal transaction with a business category.' : 'A business transaction with a personal category.';
}

/** F4: a category's group in pickers: its use and kind. */
export function categoryGroup(c: Pick<Category, 'scope' | 'kind'>): string {
  if (c.kind === 'transfer') return KIND_LABEL.transfer;
  return `${c.scope === 'personal' ? 'Personal' : 'Business'} ${c.kind === 'income' ? 'Income' : 'Expenses'}`;
}
/**
 * F4: the categories a picker offers, in order: not archived, and, when a use is given, only those
 * that fit it. The one already set is always listed, so a picker never shows a row as blank.
 */
export function categoryChoices(cats: Category[], use?: Use, current?: number | null): Category[] {
  const order = (c: Category) => (c.kind === 'transfer' ? 4 : (c.scope === 'personal' ? 2 : 0) + (c.kind === 'income' ? 0 : 1));
  return cats
    .filter((c) => c.id === current || (!c.archived && (!use || categoryFits(use, c))))
    .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
}

/** F3: a bank account's last balance, as one line. Null when none has been received. */
export function balanceLine(b: BalanceRecord | null): string | null {
  if (!b) return null;
  const code = b.currency_code ?? 'USD';
  const parts = [b.current_cents == null ? 'Balance Not Given' : `Balance ${money(b.current_cents, code)}`];
  if (b.available_cents != null) parts.push(`Available ${money(b.available_cents, code)}`);
  parts.push(b.source_as_of ? `as of ${shortDate(b.source_as_of.slice(0, 10))}` : 'Bank didn’t say how current this is');
  return parts.join(' · ');
}

/** F2: a history interval's plain label. */
export const HISTORY_STATE_LABEL: Record<'provider_limited' | 'unknown_start' | 'gap' | 'invalidated', string> = {
  provider_limited: 'Before the Bank’s History Window',
  unknown_start: 'Before the First Transaction Received',
  gap: 'Sync Missed',
  invalidated: 'Checked Statement Changed',
};

/** F2: a History row's label: why the interval isn't known, and its dates with years. */
export function historyItemText(h: HistoryItem): string {
  const label = h.reason === 'download_not_finished' ? 'Bank History Download Not Finished'
    : h.reason === 'entered_by_hand' ? 'Entered by Hand' : HISTORY_STATE_LABEL[h.state];
  return `${label} · ${h.from_date ? `${shortDate(h.from_date, true)} to ${shortDate(h.to_date, true)}` : `Up to ${shortDate(h.to_date, true)}`}`;
}

/** F2: the report's note for months whose history isn't complete. Null when every month is. */
/** Incomplete months as runs: "before March 2025", "May 2026", "June 2026 to August 2026". */
export function incompleteRuns(months: string[]): string[] {
  const next = (m: string) => { const [y, n] = m.split('-').map(Number); return n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, '0')}`; };
  const runs: [string, string][] = [];
  for (const m of [...months].sort()) {
    const last = runs[runs.length - 1];
    if (last && next(last[1]) === m) last[1] = m; else runs.push([m, m]);
  }
  return runs.map(([a, b]) => a <= '1900-01' ? `before ${monthLabel(next(b))}` : a === b ? monthLabel(a) : `${monthLabel(a)} to ${monthLabel(b)}`);
}

export function incompleteHistoryLine(p: Pnl): string | null {
  if (!p.incomplete_months.length) return null;
  return `History Incomplete: ${incompleteRuns(p.incomplete_months).join(', ')}`;
}

/** The History tile (P4): short, however long the period. */
export function historyTileText(p: Pnl): string {
  if (!p.incomplete_months.length) return 'Complete';
  const runs = incompleteRuns(p.incomplete_months);
  return runs.length <= 2 ? `Incomplete ${runs.join(', ')}` : `Incomplete: ${p.incomplete_months.length} months`;
}

/** Where a transaction's type came from (F1). */
export const FLOW_SOURCE_LABEL: Record<string, string> = {
  you: 'Set by You', pairing: 'From a Confirmed Pair', legacy: 'From before 0.12', rule: 'From the Category',
};

/** The figures an earlier version reported, while a period still has unchecked currency (1B.5). */
export function referenceLine(p: Pnl): string | null {
  const r = p.reference;
  if (!r) return null;
  const first = monthLabel(r.months[0]);
  const last = monthLabel(r.months[r.months.length - 1]);
  const span = r.months.length === 1 ? first : `${first} to ${last}`;
  return `Before the currency check (saved ${r.captured_at.slice(0, 10)}), ${span}: ${money(r.income_cents)} income · ${money(r.expense_cents)} expenses · ${money(r.net_cents)} net`;
}

/** Where a transaction's Business or Personal came from. */
export const USE_SOURCE_LABEL: Record<string, string> = { you: 'Set by You', account: 'Account Default', legacy: 'From before 0.10', none: 'Not Set' };

/** Manual account kinds (1C). */
export const MANUAL_KIND_LABEL: Record<'cash' | 'bank' | 'card', string> = { cash: 'Cash', bank: 'Bank', card: 'Card' };

/** "12.34", "$1,234.5" or "-3" as cents; null when it isn't an amount. */
export function parseCents(text: string): number | null {
  // A whole amount only: optional minus and dollar sign, digits with optional comma grouping in threes,
  // and up to two decimals after a point. "5,00", "5$2" and "5 0" are refused, never guessed (audit C1).
  const m = /^(-)?\$?(-)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{0,2}))?$/.exec(text.trim());
  if (!m || (m[1] && m[2])) return null;
  const whole = m[3].replace(/,/g, '');
  if (whole.length > 13) return null; // keeps cents a safe integer
  const cents = Number(whole) * 100 + Number(((m[4] ?? '') + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents)) return null;
  return m[1] || m[2] ? -cents : cents;
}

/** A fresh key for one entry form, so saving it twice adds one entry. */
export const entryKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

/** What an amount box says when it can't read the text (audit C1). */
export const AMOUNT_HELP = 'Enter an amount like 1,234.56.';

// ---- profiles (P2, P4) -----------------------------------------------------------------

/** P4: which report a profile leads with. By default Cash flow (business profit is never your overall position), or Business P&L for a profile made from the Business template. */
export function headlineFor(prefs: Record<string, string>, template: 'business' | 'personal' | null): 'pnl' | 'cash' {
  const h = prefs.headline;
  if (h === 'pnl' || h === 'cash') return h;
  return template === 'business' ? 'pnl' : 'cash';
}

export const CASH_TILES = [['surplus', 'Operating Surplus'], ['income', 'Earned Income'], ['spending', 'Spending'], ['balance', 'Balance'], ['coverage', 'History']] as const;
export const PNL_TILES = [['net', 'Business Net Profit'], ['income', 'Business Income'], ['expenses', 'Business Expenses']] as const;

/** The dashboard tiles the profile chose, in their fixed order; all of them until it chooses. */
export function pickTiles<T extends readonly (readonly [string, string])[]>(prefs: Record<string, string>, all: T): T[number][] {
  const picked = prefs.tiles?.split(',').filter(Boolean);
  return picked ? all.filter(([id]) => picked.includes(id)) : [...all];
}

/** P2: a profile's combined balance, or why it has none. */
export function balanceText(b: ProfileBalance | null): string {
  if (!b) return '';
  if (b.reason === 'shared_account') return 'Includes a shared account. No combined balance.';
  if (b.reason === 'empty') return 'No Accounts';
  if (b.reason === 'no_eligible_balance' || b.cents == null) return 'No Balance from the Bank';
  return money(b.cents);
}

/** P3: a rule is saved only as previewed. Shown when the matches changed before Save. */
export const RULE_CHANGED = 'The matches changed. Check the new count and save again.';
/** The same, from the transaction dialog, where the other changes were already saved. */
export const RULE_CHANGED_AFTER_SAVE = 'Changes saved. The rule’s matches changed, so it was not added. Check the new count and save again.';
/** The rule shortcut's count line. */
export const ruleAlsoText = (n: number) => `Also fills ${n} other uncategorized ${n === 1 ? 'entry' : 'entries'}`;

// ---- 2A.1 and 2B.1 labels, shared by both apps ----------------------------------------------

/** The question on a row the bank sent again after a restore that isn't matched (2A.1). */
export const INCOMING_QUESTION = 'New after reconnecting. Is this already in your books?';
export const NOT_RETURNED_NOTE = 'The bank didn’t send these again after the restore. They stay counted.';
/** Shown where the backup password is set (2B.1). */
export const LOST_PASSWORD_NOTE = 'There’s no way to recover a lost backup password. Keep it in a password manager. Your books on this device aren’t affected.';
export const RESTORE_NOTE = 'Your current books are replaced by the backup. Foxrain keeps a safety copy of them first.';
