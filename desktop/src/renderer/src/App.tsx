import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AccountSuggestion, AccountUse, AssessmentRow, BankRow, Category, CategoryKind, CurrencyGroup, DayTotals, DuplicateAction, Freshness,
  FlowType, Flexibility, CategoryScope, HistoryItem, ManualAccount, ManualAccountKind, Pnl, RefundLink, Rule, RulePreview, TransferLink, TxnFilter, TxnRow, TxnSort, Use, UseReview, UseReviewPreview,
  CashFlow, Profile, ProfileContext, ProfileAccountRow, UseFilter, AskPrompt, ProfileBalance, SplitChoice, SplitPreview,
  IncomingRow, IncomingChoice, NotReturnedRow,
} from '../../../../shared/ledger';
import { FLOW_LABELS, autoSortText, freshnessText, provisionalText, scopeSuggestion, USE_FILTER_LABEL, REMOVE_BANK_UNAVAILABLE } from '../../../../shared/ledger';
import { ACCOUNT_USE_LABEL, FLOW_SOURCE_LABEL, MANUAL_KIND_LABEL, USE_LABEL, USE_SOURCE_LABEL, currencyStateLabel, duplicateView, entryKey, AMOUNT_HELP, openLines, parseCents, provisionalLines, referenceLine, typeFits, typeUnconfirmedLine, FLOW_TYPE_CHOICES, historyItemText, incompleteHistoryLine, balanceLine, categoryChoices, categoryGroup, CATEGORY_GROUPS, FLEXIBILITY_LABEL, scopeQuestionText, moneyChecked, transferNote, headlineFor, pickTiles, balanceText, CASH_TILES, PNL_TILES, historyTileText, flowSigned, cashChangeText, RULE_CHANGED, RULE_CHANGED_AFTER_SAVE, ruleAlsoText, INCOMING_QUESTION, NOT_RETURNED_NOTE, LOST_PASSWORD_NOTE, RESTORE_NOTE } from '../../../../shared/format';
import type { FoxrainBridge } from '../../preload';
import type { UpdateState } from '../../main';
import { openPlaidLink } from './plaid';
import {
  periodFor, SOURCE_LABEL, type Period,
  Dialog, Icon, KIND_LABEL, Logo, Spark, accountLabel, categoryColor, errorText, isoDate, longDate, merchantName,
  money, monthLabel, shortDate, signed, syncedAt, tileColor, type IconName,
} from './ui';

declare global {
  interface Window {
    foxrain: FoxrainBridge;
  }
}

const fx = window.foxrain;
type ReviewCounts = Awaited<ReturnType<FoxrainBridge['reviewCounts']>>;

export default function App() {
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    fx.ledgerStatus().then((s) => setNotice(s.state === 'read-only' || s.state === 'newer' || s.state === 'failed' ? s.message : null));
  }, []);
  return (
    <>
      {notice && <div className="ledger-notice" role="alert">{notice}</div>}
      <ProfileGate />
    </>
  );
}

/** Asked for only when a bank action needs the server. */
function ServerDialog({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  return (
    <Dialog title="Connect to your server" onClose={onClose}>
      <Setup onDone={onDone} />
    </Dialog>
  );
}

function Setup({ onDone, initialUrl = '' }: { onDone: () => void; initialUrl?: string }) {
  const [url, setUrl] = useState(initialUrl);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await fx.saveSetup(url, token);
      onDone();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <form className="setup-form" onSubmit={save}>
      <label>
        Server address
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://foxrain-server.you.workers.dev" required />
      </label>
      <label>
        App token
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} required />
      </label>
      {error && <p className="error">{error}</p>}
      <button className="btn primary wide" type="submit">Save</button>
    </form>
  );
}

// ---- periods -------------------------------------------------------------------

function PeriodPicker({ months, value, custom, onChange, onCustom }: {
  months: string[];
  value: string;
  custom: [string, string];
  onChange: (id: string) => void;
  onCustom: (c: [string, string]) => void;
}) {
  return (
    <>
      <select aria-label="Period" value={value} onChange={(e) => onChange(e.target.value)}>
        {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        <option value="this-year">This year</option>
        <option value="last-year">Last year</option>
        <option value="all">All time</option>
        <option value="custom">Custom range</option>
      </select>
      {value === 'custom' && (
        <>
          <input type="date" aria-label="From" value={custom[0]} onChange={(e) => onCustom([e.target.value, custom[1]])} />
          <input type="date" aria-label="To" value={custom[1]} onChange={(e) => onCustom([custom[0], e.target.value])} />
        </>
      )}
    </>
  );
}

// ---- shell -----------------------------------------------------------------------

type Page = 'ledger' | 'review' | 'reports' | 'rules' | 'banks' | 'profiles';
const NAV: { id: Page; label: string; icon: IconName }[] = [
  { id: 'ledger', label: 'Ledger', icon: 'ledger' },
  { id: 'review', label: 'Review', icon: 'review' },
  { id: 'reports', label: 'Reports', icon: 'reports' },
  { id: 'rules', label: 'Rules', icon: 'rules' },
  { id: 'banks', label: 'Banks', icon: 'banks' },
];

/** What the ledger is narrowed to, beyond the period. */
type LedgerScope = { category?: number | 'none' | null; accountId?: string | null; itemId?: string | null; reportOnly?: boolean; search?: string };

type Toast = { text: string; undo?: () => Promise<void> };

export type Ctx = {
  /** The profile every figure on screen is for (P3). */
  profile: ProfileContext;
  profiles: Profile[];
  switchProfile: (id: number) => void;
  /** The profile's own preferences (P4): headline, period, color, tiles. */
  prefs: Record<string, string>;
  setPrefs: (p: Record<string, string>) => void;
  /** Membership changed here: reload the profile so every figure uses the new version. */
  reloadProfile: () => Promise<void>;
  period: Period;
  periodValid: boolean;
  categories: Category[];
  version: number;
  /** Runs fn now if a server is set; otherwise asks for the server first, then runs it. */
  needServer: (fn: () => void) => void;
  review: ReviewCounts;
  refresh: () => Promise<void>;
  toast: (t: Toast | string) => void;
  open: (r: TxnRow) => void;
  go: (p: Page, scope?: LedgerScope) => void;
  busy: string;
  run: (label: string, fn: () => Promise<void>) => Promise<void>;
  sync: () => void;
  linkBank: () => void;
  header: (title: string, sub: React.ReactNode, actions?: React.ReactNode) => React.ReactNode;
};

const PROFILE_KEY = 'foxrain.profile';

/** Loads the profile the window last used on this device (P4), or Master, before anything else asks the ledger. */
export function ProfileGate() {
  const [profile, setProfile] = useState<ProfileContext | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const load = useCallback(async (wanted?: number) => {
    const list = await fx.profiles();
    const master = list.find((p) => p.kind === 'master')!;
    const saved = wanted ?? Number(localStorage.getItem(PROFILE_KEY));
    const pick = list.find((p) => p.id === saved && p.status === 'active') ?? master;
    const ctx = await fx.profileContext(pick.id);
    fx.setProfile({ profile_id: ctx.profile_id, version: ctx.version });
    localStorage.setItem(PROFILE_KEY, String(ctx.profile_id));
    setProfiles(list);
    setProfile(ctx);
  }, []);
  useEffect(() => {
    load();
    // Membership changed under a request: reload with the new version instead of showing old figures.
    return fx.onProfileChanged(() => load());
  }, [load]);
  if (!profile) return null;
  return <Shell key={`${profile.profile_id}:${profile.version}`} profile={profile} profiles={profiles} reload={load} />;
}

function Shell({ profile, profiles, reload }: { profile: ProfileContext; profiles: Profile[]; reload: (id?: number) => Promise<void> }) {
  const [page, setPage] = useState<Page>(() => (sessionStorage.getItem('foxrain.page') as Page | null) ?? 'ledger');
  const [scope, setScope] = useState<LedgerScope>({});
  const [months, setMonths] = useState<string[]>([]);
  const [periodId, setPeriodId] = useState('');
  const [custom, setCustom] = useState<[string, string]>(() => {
    const t = isoDate(new Date());
    return [t.slice(0, 8) + '01', t];
  });
  const [categories, setCategories] = useState<Category[]>([]);
  const [version, setVersion] = useState(0);
  const [review, setReview] = useState<ReviewCounts>({ uncategorized: 0, duplicates: 0, decision: 0, transfers: 0, refunds: 0, currency: 0, type: 0, scope: 0, incoming: 0, total: 0 });
  const [assessment, setAssessment] = useState<AssessmentRow[]>([]);
  useEffect(() => {
    fx.currencyAssessment().then(setAssessment).catch(() => setAssessment([]));
  }, []);
  const [toastState, setToast] = useState<Toast | null>(null);
  const [editing, setEditing] = useState<TxnRow | null>(null);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [update, setUpdate] = useState<UpdateState>({ state: 'idle' });
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('foxrain.sidebarCollapsed') === '1');
  const toggleMenu = useCallback(() => setCollapsed((c) => {
    localStorage.setItem('foxrain.sidebarCollapsed', c ? '0' : '1');
    return !c;
  }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
        e.preventDefault();
        toggleMenu();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleMenu]);

  const period = useMemo(() => periodFor(periodId || 'all', custom), [periodId, custom]);
  const periodValid = period.from <= period.to;

  const toast = useCallback((t: Toast | string) => setToast(typeof t === 'string' ? { text: t } : t), []);
  useEffect(() => {
    if (!toastState) return;
    const timer = setTimeout(() => setToast(null), toastState.undo ? 7000 : 3200);
    return () => clearTimeout(timer);
  }, [toastState]);

  const profilePeriodPref = useRef<string | null>(null);
  const refresh = useCallback(async () => {
    if (profilePeriodPref.current == null) profilePeriodPref.current = (await fx.profilePrefs(profile.profile_id).catch(() => ({} as Record<string, string>))).period ?? 'latest';
    const [cats, ms] = await Promise.all([fx.categories(), fx.months()]);
    setCategories(cats);
    const current = isoDate(new Date()).slice(0, 7);
    setMonths(ms.length ? ms : [current]);
    const wanted = profilePeriodPref.current;
    setPeriodId((p) => p || (wanted && wanted !== 'latest' ? wanted : ms[0] || current));
    setVersion((v) => v + 1);
  }, [profile.profile_id]);
  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (periodValid) fx.reviewCounts(period.from, period.to).then(setReview);
  }, [period, periodValid, version]);

  useEffect(() => {
    fx.updateState().then((s) => {
      setUpdate(s);
      if (s.state === 'updated') toast(`Updated to ${s.version}`);
    });
    return fx.onUpdateState(setUpdate);
  }, [toast]);

  const run = useCallback(async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      toast(errorText(e));
    } finally {
      setBusy('');
      await refresh();
    }
  }, [refresh, toast]);

  const [serverAsk, setServerAsk] = useState<(() => void) | null>(null);
  const [joining, setJoining] = useState<{ ledger_account_id: number; name: string; mask: string | null }[] | null>(null);
  const [prefs, setPrefs] = useState<Record<string, string>>({});
  useEffect(() => {
    fx.profilePrefs(profile.profile_id).then(setPrefs).catch(() => setPrefs({}));
  }, [profile.profile_id]);
  const needServer = useCallback((fn: () => void) => {
    fx.setupStatus().then((s) => (s.configured ? fn() : setServerAsk(() => fn)));
  }, []);

  const syncNow = useCallback(() => run('Syncing…', async () => {
    const r = await fx.syncAll();
    if (r.failed.length) {
      const names = r.failed.map((f) => f.institution_name ?? 'A bank').join(', ');
      toast(`${names} couldn’t sync: ${r.failed[0].message}. Other banks updated.`);
    } else toast(`Bank feed updated on this device · ${r.changes} change${r.changes === 1 ? '' : 's'}`);
  }), [run, toast]);

  const sync = useCallback(() => needServer(syncNow), [needServer, syncNow]);

  const linkNow = useCallback(() => run('Opening bank login…', async () => {
    const result = await openPlaidLink(await fx.linkToken());
    if (!result) return;
    setBusy('Saving transactions…');
    const r = await fx.bankLinked(result.publicToken, result.institution, result.institutionId);
    toast(`${result.institution ?? 'Bank'} linked · ${r.changes} transactions`);
    if (profiles.some((p) => p.kind === 'custom' && p.status === 'active') && r.accounts.length) setJoining(r.accounts);
  }), [run, toast, profiles]);
  const linkBank = useCallback(() => needServer(linkNow), [needServer, linkNow]);

  const go = useCallback((p: Page, s: LedgerScope = {}) => {
    setPage(p);
    sessionStorage.setItem('foxrain.page', p);
    setScope(s);
    window.scrollTo(0, 0);
  }, []);

  const header = (title: string, sub: React.ReactNode, actions?: React.ReactNode) => (
    <header>
      <div>
        <h1>{title}</h1>
        <small>{sub}</small>
      </div>
      <div className="actions">{actions}</div>
    </header>
  );

  const switchProfile = useCallback((id: number) => {
    reload(id);
  }, [reload]);
  const ctx: Ctx = {
    profile, profiles, switchProfile, prefs, setPrefs,
    reloadProfile: () => reload(profile.profile_id),
    period, periodValid, categories, version, needServer, review, refresh, toast, open: setEditing, go, busy, run, sync, linkBank, header,
  };
  const picker = (
    <PeriodPicker months={months} value={period.id} custom={custom} onChange={setPeriodId} onCustom={setCustom} />
  );

  return (
    <>
      <aside className={collapsed ? 'collapsed' : undefined}>
        <Logo collapsed={collapsed} onToggle={toggleMenu} />
        <ProfileSwitcher ctx={ctx} collapsed={collapsed} onExpand={toggleMenu} />
        <nav className="nav">
          {NAV.map((n) => (
            <button key={n.id} className={page === n.id ? 'on' : ''} aria-current={page === n.id ? 'page' : undefined} onClick={() => go(n.id)}
              aria-label={collapsed ? (n.id === 'review' && review.total ? `${n.label}, ${review.total} to review` : n.label) : undefined}
              title={collapsed ? n.label : undefined}>
              <Icon name={n.icon} />
              {!collapsed && n.label}
              {n.id === 'review' && (collapsed
                ? review.total > 0 && <span className="badge-dot" aria-hidden="true" />
                : <span className="badge" aria-label={`${review.total} to review`}>{review.total}</span>)}
            </button>
          ))}
        </nav>
        <div className="bottom">
          {update.state === 'available' && (
            <button className="btn primary update-btn" onClick={() => fx.installUpdate()}
              aria-label={collapsed ? `Update to ${update.version}` : undefined} title={collapsed ? `Update to ${update.version}` : undefined}>
              {collapsed ? <Icon name="sync" /> : `Update to ${update.version}`}
            </button>
          )}
          <button onClick={() => setPrefsOpen(true)} aria-label={collapsed ? 'Preferences' : undefined} title={collapsed ? 'Preferences' : undefined}>
            <Icon name="settings" />
            {!collapsed && 'Preferences'}
          </button>
          {!collapsed && (
            <div className="publisher">
              <span className="rule" />
              Krowsingre Publishing
              <span className="rule" />
            </div>
          )}
        </div>
      </aside>
      <main className={collapsed ? 'menu-collapsed' : undefined}>
        {page === 'ledger' && <LedgerPage ctx={ctx} picker={picker} scope={scope} setScope={setScope} />}
        {page === 'review' && <ReviewPage ctx={ctx} picker={picker} />}
        {page === 'reports' && <ReportsPage ctx={ctx} picker={picker} />}
        {page === 'rules' && <RulesPage ctx={ctx} />}
        {page === 'banks' && <BanksPage ctx={ctx} />}
        {page === 'profiles' && <ProfilesPage ctx={ctx} />}
        <footer className="quiet">
          Books saved on this device ·{' '}
          <button className="link" onClick={() => setPrefsOpen(true)}>Preferences</button>
        </footer>
      </main>
      {editing && <TxnDialog ctx={ctx} row={editing} onClose={() => setEditing(null)} />}
      {prefsOpen && <PrefsDialog ctx={ctx} update={update} onClose={() => setPrefsOpen(false)} />}
      {assessment.length > 0 && (
        <AssessmentDialog rows={assessment} onClose={() => {
          setAssessment([]);
          fx.markAssessmentSeen().catch(() => undefined);
        }} />
      )}
      {joining && <JoinProfilesDialog ctx={ctx} accounts={joining} onClose={() => setJoining(null)} />}
      {serverAsk && (
        <ServerDialog
          onClose={() => setServerAsk(null)}
          onDone={() => {
            const next = serverAsk;
            setServerAsk(null);
            next();
          }}
        />
      )}
      {toastState && (
        <div id="msg" role="status" className={collapsed ? 'menu-collapsed' : undefined}>
          {toastState.text}
          {toastState.undo && (
            <button
              className="link light"
              onClick={async () => {
                const u = toastState.undo!;
                setToast(null);
                await u();
                await refresh();
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
      {update.state === 'updating' && (
        <div className="updating" role="alert">
          <div>Updating to {update.version}… {update.percent}%</div>
          <div className="bar"><div style={{ width: `${update.percent}%` }} /></div>
        </div>
      )}
    </>
  );
}

// ---- summary -----------------------------------------------------------------------

const headlineOf = (ctx: Ctx) => headlineFor(ctx.prefs, ctx.profiles.find((p) => p.id === ctx.profile.profile_id)?.template ?? null);
const tilesOf = (ctx: Ctx, all: readonly (readonly [string, string])[]) => pickTiles(ctx.prefs, all);

function useCashFlow(ctx: Ctx, on: boolean) {
  const [flow, setFlow] = useState<CashFlow | null>(null);
  const [balance, setBalance] = useState<ProfileBalance | null>(null);
  useEffect(() => {
    if (!on || !ctx.periodValid) return;
    fx.cashFlow(ctx.period.from, ctx.period.to).then(setFlow);
    fx.profileBalance().then(setBalance);
  }, [on, ctx.period, ctx.periodValid, ctx.version]);
  return { flow, balance };
}

function Summary({ ctx, pnl, days }: { ctx: Ctx; pnl: Pnl | null; days: DayTotals[] }) {
  const { from, to, label } = ctx.period;
  const headline = headlineOf(ctx);
  const { flow, balance } = useCashFlow(ctx, headline === 'cash');
  const provisional = !!pnl?.provisional;
  if (headline === 'cash') {
    const atRisk = !!flow && flow.at_risk.count > 0;
    const value: Record<string, string> = {
      surplus: flow ? money(flow.operating_surplus_cents) : '',
      income: flow ? money(flow.earned_income_cents) : '',
      spending: flow ? money(flow.spending_cents) : '',
      balance: balanceText(balance),
      coverage: pnl ? historyTileText(pnl) : '',
    };
    return (
      <section className="summary">
        {tilesOf(ctx, CASH_TILES).map(([id, name], i) => (
          <button key={id} className="stat" onClick={() => ctx.go('reports')}>
            <span>
              {name}
              {i === 0 && atRisk && <em className="prov">Provisional</em>}
            </span>
            <b className={id === 'balance' || id === 'coverage' ? 'small' : undefined}>{value[id]}</b>
          </button>
        ))}
      </section>
    );
  }
  const stats = [
    { id: 'net', value: pnl?.net_cents ?? 0, color: '#327360', pick: (d: DayTotals) => d.income_cents - d.expense_cents },
    { id: 'income', value: pnl?.income_cents ?? 0, color: '#388475', pick: (d: DayTotals) => d.income_cents },
    { id: 'expenses', value: pnl?.expense_cents ?? 0, color: '#c3693e', pick: (d: DayTotals) => d.expense_cents },
  ];
  return (
    <section className="summary">
      {tilesOf(ctx, PNL_TILES).map(([id, name], i) => {
        const s = stats.find((x) => x.id === id)!;
        return (
          <button key={id} className="stat" onClick={() => ctx.go('reports')}>
            <span>
              <i className="dot" style={{ color: s.color }} />
              {name}
              {i === 0 && provisional && <em className="prov">Provisional</em>}
            </span>
            <b>{money(s.value)}</b>
            <Spark days={days} from={from} to={to} pick={s.pick} color={s.color} id={id} label={`${name} running total, ${label}`} />
          </button>
        );
      })}
    </section>
  );
}

function usePnl(ctx: Ctx) {
  const [pnl, setPnl] = useState<Pnl | null>(null);
  const [days, setDays] = useState<DayTotals[]>([]);
  useEffect(() => {
    if (!ctx.periodValid) return;
    fx.pnl(ctx.period.from, ctx.period.to).then(setPnl);
    fx.daily(ctx.period.from, ctx.period.to).then(setDays);
  }, [ctx.period, ctx.periodValid, ctx.version]);
  return { pnl, days };
}

function InvalidRange() {
  return <div className="empty">The start date is after the end date.</div>;
}

// ---- transaction table --------------------------------------------------------------

const PAGE = 300;

function useRows(filter: TxnFilter, deps: unknown[]) {
  const [rows, setRows] = useState<TxnRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const key = JSON.stringify(filter);
  useEffect(() => setLimit(PAGE), [key]);
  useEffect(() => {
    let live = true;
    Promise.all([fx.transactions({ ...filter, limit }), fx.count(filter)]).then(([r, n]) => {
      if (!live) return;
      setRows(r);
      setTotal(n);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, limit, ...deps]);
  return { rows, total, more: () => setLimit((l) => l + PAGE) };
}

function TxnTable({ ctx, rows, total, more, sort, setSort, emptyText }: {
  ctx: Ctx;
  rows: TxnRow[] | null;
  total: number;
  more: () => void;
  sort: { by: TxnSort; descending: boolean };
  setSort: (s: { by: TxnSort; descending: boolean }) => void;
  emptyText: React.ReactNode;
}) {
  const cats = useMemo(() => new Map(ctx.categories.map((c) => [c.id, c])), [ctx.categories]);
  const multiYear = ctx.period.from.slice(0, 4) !== ctx.period.to.slice(0, 4);
  const head: { by: TxnSort; label: string; className?: string }[] = [
    { by: 'date', label: 'Date' },
    { by: 'description', label: 'Description' },
    { by: 'category', label: 'Category' },
    { by: 'account', label: 'Account', className: 'account' },
    { by: 'amount', label: 'Amount' },
  ];
  if (rows === null) return <div className="empty quiet">Loading…</div>;
  return (
    <div className="table" role="table" aria-label="Transactions">
      <div className="row head" role="row">
        {head.map((h) => (
          <button
            key={h.by}
            role="columnheader"
            className={h.className}
            aria-sort={sort.by === h.by ? (sort.descending ? 'descending' : 'ascending') : 'none'}
            onClick={() => setSort(sort.by === h.by ? { by: h.by, descending: !sort.descending } : { by: h.by, descending: h.by === 'date' || h.by === 'amount' })}
          >
            {h.label}
            {sort.by === h.by ? (sort.descending ? ' ↓' : ' ↑') : ''}
          </button>
        ))}
      </div>
      {rows.map((r) => {
        const name = merchantName(r);
        const color = tileColor(name);
        const c = r.category_id == null ? null : cats.get(r.category_id);
        const v = -r.amount_cents;
        return (
          <button key={r.transaction_id} className="row" role="row" onClick={() => ctx.open(r)}>
            <span className="date">{shortDate(r.date, multiYear)}</span>
            <span className="flex">
              <span className="tile" style={{ background: `${color}15`, color }} aria-hidden="true">{name[0]?.toUpperCase()}</span>
              <strong>
                {name}
                {r.pending ? <small>Pending</small> : r.use !== 'business' ? <small>{USE_LABEL[r.use]}</small> : null}
              </strong>
            </span>
            <span className="tag">
              {duplicateView(r)?.badge ? (
                <span className="warn">{duplicateView(r)!.badge}</span>
              ) : c ? (
                <>
                  <i className="dot" style={{ color: categoryColor(c) }} />
                  {c.name}
                </>
              ) : (
                <span className="warn">Uncategorized</span>
              )}
            </span>
            <span className="account">{accountLabel(r)}</span>
            <span className={`am ${v > 0 ? 'plus' : ''}`}>{signed(r.amount_cents, r.currency_code)}</span>
          </button>
        );
      })}
      {rows.length === 0 && <div className="empty">{emptyText}</div>}
      {rows.length < total && (
        <div className="more">
          <span className="quiet">Showing {rows.length} of {total}</span>
          <button className="btn" onClick={more}>Show more</button>
        </div>
      )}
    </div>
  );
}

// ---- ledger ---------------------------------------------------------------------------

function LedgerPage({ ctx, picker, scope, setScope }: { ctx: Ctx; picker: React.ReactNode; scope: LedgerScope; setScope: (s: LedgerScope) => void }) {
  const { pnl, days } = usePnl(ctx);
  const [use, setUse] = useState<'business' | 'personal' | null>(null);
  const [search, setSearch] = useState(scope.search ?? '');
  const [sort, setSort] = useState<{ by: TxnSort; descending: boolean }>({ by: 'date', descending: true });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [fresh, setFresh] = useState<Freshness | null>(null);
  const bankCount = fresh?.total ?? null;

  useEffect(() => {
    fx.freshness().then(setFresh);
  }, [ctx.version]);

  const filter: TxnFilter = {
    from: ctx.period.from, to: ctx.period.to, use, search,
    category: scope.category ?? null, accountId: scope.accountId ?? null, itemId: scope.itemId ?? null, reportOnly: scope.reportOnly,
    sort: sort.by, descending: sort.descending,
  };
  const { rows, total, more } = useRows(filter, [ctx.version]);
  const narrowed = scope.category != null || !!scope.accountId || !!scope.itemId || !!scope.reportOnly || !!search;
  const catName = scope.category === 'none' ? 'Uncategorized' : ctx.categories.find((c) => c.id === scope.category)?.name;

  return (
    <>
      {ctx.header(
        'Transactions',
        <>All accounts{fresh && <> · <button className="link" onClick={() => ctx.go('banks')}>{freshnessText(fresh)}</button></>}</>,
        <>
          {picker}
          <button className="btn" disabled={!!ctx.busy} onClick={() => setAdding(true)}>
            <Icon name="add" />
            Add entry
          </button>
          <button className="btn primary" disabled={!!ctx.busy} onClick={ctx.sync}>
            <Icon name="sync" />
            {ctx.busy === 'Syncing…' ? 'Syncing…' : 'Sync'}
          </button>
        </>,
      )}
      {adding && <EntryDialog ctx={ctx} onClose={() => setAdding(false)} />}
      {!ctx.periodValid ? <InvalidRange /> : (
        <>
          <Summary ctx={ctx} pnl={pnl} days={days} />
          <div className="tools">
            <div className="tabs" role="tablist">
              {([[null, 'All'], ['business', 'Business'], ['personal', 'Personal']] as const).map(([v, label]) => (
                <button key={label} role="tab" aria-selected={use === v} className={use === v ? 'on' : ''} onClick={() => setUse(v)}>{label}</button>
              ))}
            </div>
            <div className="actions">
              <label className="search">
                <Icon name="search" />
                <input type="search" aria-label="Search transactions" placeholder="Search transactions" value={search} onChange={(e) => setSearch(e.target.value)} />
              </label>
              <button className={`btn ${scope.category != null || scope.accountId || scope.itemId || scope.reportOnly ? 'hot' : ''}`} onClick={() => setFiltersOpen(true)}>
                <Icon name="filter" />
                Filters
              </button>
              <button className="btn" aria-label="Export CSV" onClick={() => setExportOpen(true)}>
                <Icon name="export" />
              </button>
            </div>
          </div>
          {narrowed && (
            <div className="chips">
              {catName && <span className="chip">{catName}</span>}
              {scope.reportOnly && <span className="chip">In profit & loss</span>}
              {(scope.accountId || scope.itemId) && rows?.[0] && <span className="chip">{scope.accountId ? accountLabel(rows[0]) : rows[0].institution_name ?? 'Bank'}</span>}
              <button className="link" onClick={() => { setScope({}); setSearch(''); }}>Clear filters ×</button>
            </div>
          )}
          <TxnTable
            ctx={ctx} rows={rows} total={total} more={more} sort={sort} setSort={setSort}
            emptyText={bankCount === 0 ? (
              <>
                <p>No banks linked yet.</p>
                <button className="btn primary" onClick={ctx.linkBank}>Link bank</button>
                <button className="btn" onClick={() => ctx.go('banks')}>Add manual account</button>
              </>
            ) : ctx.profile.kind === 'custom' && !scope.search && scope.category === undefined && !scope.accountId && !scope.itemId
              ? 'No transactions in this profile for this period' : 'No matching transactions'}
          />
          {filtersOpen && (
            <FiltersDialog
              ctx={ctx} scope={scope} sort={sort}
              onClose={() => setFiltersOpen(false)}
              onApply={(s, so) => {
                setScope(s);
                setSort(so);
                setFiltersOpen(false);
              }}
            />
          )}
          {exportOpen && <ExportDialog ctx={ctx} listFilter={filter} listLabel="Current filtered list" onClose={() => setExportOpen(false)} />}
        </>
      )}
    </>
  );
}

function FiltersDialog({ ctx, scope, sort, onClose, onApply }: {
  ctx: Ctx;
  scope: LedgerScope;
  sort: { by: TxnSort; descending: boolean };
  onClose: () => void;
  onApply: (s: LedgerScope, sort: { by: TxnSort; descending: boolean }) => void;
}) {
  const [banks, setBanks] = useState<BankRow[]>([]);
  const [manual, setManual] = useState<ManualAccount[]>([]);
  const [account, setAccount] = useState(scope.accountId ?? (scope.itemId ? `bank:${scope.itemId}` : ''));
  const [category, setCategory] = useState(scope.category == null ? '' : String(scope.category));
  const [by, setBy] = useState<TxnSort>(sort.by);
  useEffect(() => {
    fx.banks().then(setBanks);
    fx.manualAccounts().then(setManual);
  }, []);
  return (
    <Dialog title="Find transactions" onClose={onClose}>
      <label htmlFor="f-acct">Account</label>
      <select id="f-acct" value={account} onChange={(e) => setAccount(e.target.value)}>
        <option value="">All accounts</option>
        {banks.map((b) => (
          <optgroup key={b.item_id} label={b.institution_name ?? 'Bank'}>
            <option value={`bank:${b.item_id}`}>All {b.institution_name ?? 'bank'} accounts</option>
            {b.account_list.map((a) => <option key={a.account_id} value={a.account_id}>{a.mask ? `${a.name} · ${a.mask}` : a.name}</option>)}
          </optgroup>
        ))}
        {manual.length > 0 && (
          <optgroup label="Manual accounts">
            {manual.map((a) => <option key={a.account_id} value={a.account_id}>{a.name}</option>)}
          </optgroup>
        )}
      </select>
      <label htmlFor="f-cat">Category</label>
      <select id="f-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
        <option value="">All categories</option>
        <option value="none">Uncategorized</option>
        {ctx.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <label htmlFor="f-sort">Sort by</label>
      <select id="f-sort" value={by} onChange={(e) => setBy(e.target.value as TxnSort)}>
        <option value="date">Date</option>
        <option value="description">Description</option>
        <option value="category">Category</option>
        <option value="account">Account</option>
        <option value="amount">Amount</option>
      </select>
      <button
        className="btn primary wide"
        onClick={() => onApply(
          {
            category: category === '' ? null : category === 'none' ? 'none' : Number(category),
            accountId: account && !account.startsWith('bank:') ? account : null,
            itemId: account.startsWith('bank:') ? account.slice(5) : null,
          },
          { by, descending: by === 'date' || by === 'amount' },
        )}
      >
        Show results
      </button>
      <button className="btn wide" onClick={() => onApply({}, { by: 'date', descending: true })}>Clear filters</button>
    </Dialog>
  );
}

function ExportDialog({ ctx, listFilter, listLabel, onClose }: { ctx: Ctx; listFilter: TxnFilter; listLabel: string; onClose: () => void }) {
  const [counts, setCounts] = useState<[number, number] | null>(null);
  const reportFilter: TxnFilter = { from: ctx.period.from, to: ctx.period.to, reportOnly: true };
  useEffect(() => {
    Promise.all([fx.count(reportFilter), fx.count(listFilter)]).then(([a, b]) => setCounts([a, b]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const save = async (kind: 'report' | 'list') => {
    try {
      const label = `${kind === 'report' ? 'profit and loss' : 'transactions'} ${ctx.period.label}`;
      const r = await fx.exportCsv(kind, kind === 'report' ? reportFilter : listFilter, label);
      if (r) ctx.toast(`Saved ${r.count} rows to ${r.path}`);
      onClose();
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };
  return (
    <Dialog title="Export CSV" onClose={onClose}>
      <p className="quiet">{ctx.period.label}{ctx.period.id !== 'all' && ` · ${longDate(ctx.period.from)} to ${longDate(ctx.period.to)}`}</p>
      <button className="btn primary wide" onClick={() => save('report')}>Profit & loss entries{counts && ` (${counts[0]})`}</button>
      <button className="btn wide" onClick={() => save('list')}>{listLabel}{counts && ` (${counts[1]})`}</button>
      <p className="quiet sub">Profit & loss entries leave out personal, pending, uncategorized, transfers and duplicates, so they add up to the report.</p>
    </Dialog>
  );
}

// ---- transaction details ---------------------------------------------------------------

/** F4: offers only categories that fit the row's use, and never an archived one unless it's already set. */
function CategorySelect({ id, categories, value, onChange, use }: { id?: string; categories: Category[]; value: number | null; onChange: (v: number | null) => void; use?: Use }) {
  const list = categoryChoices(categories, use, value);
  const groups = [...new Set(list.map(categoryGroup))];
  return (
    <select id={id} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">Uncategorized</option>
      {groups.map((g) => (
        <optgroup key={g} label={g}>
          {list.filter((c) => categoryGroup(c) === g).map((c) => <option key={c.id} value={c.id}>{c.name}{c.archived ? ' (archived)' : ''}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

function TxnDialog({ ctx, row, onClose }: { ctx: Ctx; row: TxnRow; onClose: () => void }) {
  const [category, setCategory] = useState<number | null>(row.category_id);
  const [use, setUse] = useState<Use>(row.use);
  const [flow, setFlow] = useState<FlowType | ''>(row.flow_type_source === 'you' ? row.flow_type : '');
  const [note, setNote] = useState(row.note ?? '');
  const [makeRule, setMakeRule] = useState(false);
  const [kept, setKept] = useState<TxnRow | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const name = merchantName(row);
  const dv = duplicateView(row);
  const dup = !!dv;
  const manualBlank = row.category_id == null && row.category_source === 'you';
  useEffect(() => {
    const other = row.decision_other ?? row.duplicate_of;
    if (other) fx.transaction(other).then(setKept);
  }, [row.decision_other, row.duplicate_of]);
  const cats = new Map(ctx.categories.map((c) => [c.id, c.name]));
  const changedCategory = category !== row.category_id && category != null;
  const suggested = row.scope_question ? scopeSuggestion(row, ctx.categories) : null;
  const ruleText = row.merchant || row.description || name;
  const rule = useRulePreview(ruleText, category, row.transaction_id, makeRule && changedCategory);
  // What is already in the books: the row as opened, then whatever a save that stopped at a stale rule wrote.
  const [saved, setSaved] = useState({ category: row.category_id, use: row.use, flow: row.flow_type_source === 'you' ? row.flow_type : '' as FlowType | '', note: row.note ?? '' });
  const [ruleError, setRuleError] = useState('');

  const saveFields = async () => {
    // Use first: the category you pick is checked against the use you pick (F4).
    if (use !== saved.use) await fx.setUse(row.transaction_id, use);
    if (category !== saved.category) await fx.setCategory(row.transaction_id, category);
    if (flow !== saved.flow) await fx.setFlowType(row.transaction_id, flow || null);
    if (note !== saved.note) await fx.setNote(row.transaction_id, note);
    setSaved({ category, use, flow, note });
    if (makeRule && changedCategory) {
      const r = await fx.saveRule(ruleText, category!, rule.preview.token, row.transaction_id);
      if (!r.saved) {
        // The other changes are in; only the rule waits for a second Save with the new count.
        rule.setPreview(r.preview);
        setRuleError(RULE_CHANGED_AFTER_SAVE);
        return 'stale' as const;
      }
      return r.changed;
    }
    return null;
  };

  const save = async () => {
    try {
      const n = await saveFields();
      if (n === 'stale') return;
      onClose();
      await ctx.refresh();
      ctx.toast(n == null ? 'Changes saved' : `Changes saved · rule added, ${n} more categorized`);
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };

  const decide = async (d: DuplicateAction, done: string) => {
    try {
      if ((await saveFields()) === 'stale') return;
      await fx.decideDuplicate(row.transaction_id, d);
      onClose();
      await ctx.refresh();
      ctx.toast(d === 'reopen' ? done : { text: done, undo: () => fx.decideDuplicate(row.transaction_id, 'reopen') });
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };

  const release = async () => {
    try {
      await fx.releaseCategory(row.transaction_id);
      onClose();
      await ctx.refresh();
      ctx.toast('Rules and auto sort can choose');
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };

  const detail = (r: TxnRow) =>
    `${longDate(r.date)} · ${accountLabel(r)}${r.institution_name ? ` · ${r.institution_name}` : ''} · ${r.origin === 'manual' ? 'Added by you' : r.pending ? 'Pending' : 'Posted'}`;

  const remove = async () => {
    try {
      await fx.deleteManualEntry(row.transaction_id);
      onClose();
      await ctx.refresh();
      ctx.toast('Entry deleted');
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };

  if (editing) return <EntryEditDialog ctx={ctx} row={row} onClose={onClose} />;
  if (deleting) {
    return (
      <Dialog title={`Delete ${name}?`} onClose={onClose}>
        <p className="quiet">Deletes this entry, its category and note from this device. This can’t be undone.</p>
        <button className="btn danger wide" onClick={remove}>Delete entry</button>
        <button className="btn wide" onClick={() => setDeleting(false)}>Cancel</button>
      </Dialog>
    );
  }

  return (
    <Dialog title={name} onClose={onClose} wide={dup}>
      <h2 className={`amount ${-row.amount_cents > 0 ? 'plus' : ''}`}>{signed(row.amount_cents, row.currency_code)}</h2>
      <small>{detail(row)}</small>
      {row.description && row.description !== name && <small>{row.description}</small>}
      {dup && (
        <>
          <p className="quiet sub">{dv!.text}</p>
          {kept && (
            <div className="compare">
              {[['This copy', row], ['Kept copy', kept]].map(([label, r]) => {
                const t = r as TxnRow;
                return (
                  <div key={label as string}>
                    <h3>{label as string}</h3>
                    <small>{longDate(t.date)}</small>
                    <small>{accountLabel(t)}{t.institution_name ? ` · ${t.institution_name}` : ''}</small>
                    <small>{t.category_id == null ? 'Uncategorized' : cats.get(t.category_id)} · {USE_LABEL[t.use]}</small>
                    <small>{t.pending ? 'Pending' : 'Posted'} · {signed(t.amount_cents, t.currency_code)}</small>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      <label htmlFor="d-cat">Category</label>
      <CategorySelect id="d-cat" categories={ctx.categories} value={category} onChange={setCategory} use={use} />
      {scopeQuestionText(row) && use === row.use && category === row.category_id && (
        <>
          <small>{scopeQuestionText(row)}</small>
          {suggested && <button className="link" onClick={() => setCategory(suggested.id)}>Use {suggested.name}</button>}
        </>
      )}
      {row.category_source && category === row.category_id && <small>{SOURCE_LABEL[row.category_source] ?? ''}</small>}
      {manualBlank && category == null && <button className="link" onClick={release}>Let rules and auto sort choose</button>}
      {changedCategory && (
        <label className="check">
          <input type="checkbox" checked={makeRule} onChange={(e) => setMakeRule(e.target.checked)} />
          Always put “{row.merchant || name}” in {cats.get(category!)}
        </label>
      )}
      {changedCategory && makeRule && !rule.pending && <small>{ruleAlsoText(rule.preview.wins)}</small>}
      {changedCategory && makeRule && !rule.pending && rule.preview.outsideProfile > 0 && (
        <small>{rule.preview.outsideProfile} of them {rule.preview.outsideProfile === 1 ? 'is' : 'are'} outside this profile</small>
      )}
      {ruleError && <p className="error">{ruleError}</p>}
      <label htmlFor="d-use">Use</label>
      <select id="d-use" value={use} onChange={(e) => setUse(e.target.value as Use)}>
        {(['business', 'personal', 'undecided'] as const).map((u) => <option key={u} value={u}>{USE_LABEL[u]}</option>)}
      </select>
      {row.currency_state !== 'confirmed_usd' && <small>Currency: {currencyStateLabel(row.currency_state, row.currency_code)}</small>}
      <label htmlFor="d-type">Type</label>
      <select id="d-type" value={flow} onChange={(e) => setFlow(e.target.value as FlowType | '')}>
        <option value="">{row.flow_type_source === 'you' ? 'Let Foxrain work it out' : `${FLOW_LABELS[row.flow_type]} (worked out)`}</option>
        {FLOW_TYPE_CHOICES.filter((t) => typeFits(t, row)).map((t) => <option key={t} value={t}>{FLOW_LABELS[t]}</option>)}
      </select>
      {flow === '' && row.flow_type_source && row.flow_type_source !== 'you' && (
        <small>{FLOW_SOURCE_LABEL[row.flow_type_source]}{row.type_question ? ' · Not confirmed' : ''}</small>
      )}
      {row.type_question === 1 && flow === '' && row.flow_type !== 'undetermined' && (
        <button className="link" onClick={() => setFlow(row.flow_type)}>Confirm {FLOW_LABELS[row.flow_type].toLowerCase()}</button>
      )}
      <label htmlFor="d-note">Note</label>
      <input id="d-note" value={note} onChange={(e) => setNote(e.target.value)} />
      {dv && row.duplicate_status === 'possible' ? (
        dv.actions.map((a, i) => (
          <button key={a.action} className={`btn wide ${i === 0 ? 'primary' : ''}`} onClick={() => decide(a.action, a.done)}>{a.label}</button>
        ))
      ) : (
        <>
          <button className="btn primary wide" onClick={save} disabled={makeRule && changedCategory && rule.pending}>Save changes</button>
          {dv?.actions.map((a) => (
            <button key={a.action} className="btn wide" onClick={() => decide(a.action, a.done)}>{a.label}</button>
          ))}
          {row.origin === 'manual' && (
            <>
              <button className="btn wide" onClick={() => setEditing(true)}>Edit date, amount or description</button>
              <button className="btn wide" onClick={() => setDeleting(true)}>Delete entry</button>
            </>
          )}
        </>
      )}
    </Dialog>
  );
}

// ---- review ------------------------------------------------------------------------------

function ReviewPage({ ctx, picker }: { ctx: Ctx; picker: React.ReactNode }) {
  const [view, setView] = useState<'all' | 'uncategorized' | 'duplicates' | 'decision' | 'transfers' | 'refunds' | 'currency' | 'type' | 'scope' | 'history' | 'restored'>('all');
  const [notReturned, setNotReturned] = useState<NotReturnedRow[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [checking, setChecking] = useState<HistoryItem | null>(null);
  const [confirmingCurrency, setConfirmingCurrency] = useState(false);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ by: TxnSort; descending: boolean }>({ by: 'date', descending: true });
  const filter: TxnFilter = { from: ctx.period.from, to: ctx.period.to, review: view === 'history' || view === 'restored' ? 'all' : view, search, sort: sort.by, descending: sort.descending };
  const { rows, total, more } = useRows(filter, [ctx.version]);
  const n = ctx.review.total;
  const [legacy, setLegacy] = useState<TxnRow[]>([]);
  const [pairing, setPairing] = useState<TxnRow | null>(null);
  useEffect(() => {
    fx.legacyDecisions().then(setLegacy);
    fx.historyItems().then(setHistory).catch(() => setHistory([]));
    fx.notReturned().then(setNotReturned).catch(() => setNotReturned([]));
  }, [ctx.version]);
  const showRestored = ctx.review.incoming > 0 || notReturned.length > 0 || view === 'restored';
  return (
    <>
      {ctx.header(
        'Review',
        `${n} item${n === 1 ? '' : 's'} to review`,
        <>
          {picker}
          <button
            className="btn primary"
            disabled={!!ctx.busy}
            onClick={() => ctx.run('Sorting…', async () => {
              ctx.toast(autoSortText(await fx.autoSort()));
            })}
          >
            {ctx.busy === 'Sorting…' ? 'Sorting…' : 'Auto sort'}
          </button>
        </>,
      )}
      {!ctx.periodValid ? <InvalidRange /> : (
        <>
          <div className="tools">
            <div className="tabs" role="tablist">
              {([
                ['all', 'All', n], ['uncategorized', 'Uncategorized', ctx.review.uncategorized], ['duplicates', 'Duplicates', ctx.review.duplicates],
                ['decision', 'Needs a decision', ctx.review.decision], ['transfers', 'Transfers', ctx.review.transfers],
                ['refunds', 'Refunds', ctx.review.refunds], ['currency', 'Currency', ctx.review.currency], ['type', 'Type', ctx.review.type], ['scope', 'Category use', ctx.review.scope], ['history', 'History', history.length],
                ...(showRestored ? [['restored', 'After restoring', ctx.review.incoming]] as const : []),
              ] as const).map(([v, label, count]) => (
                <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>
                  {label}
                  {count > 0 && <i>{count}</i>}
                </button>
              ))}
            </div>
            <label className="search">
              <Icon name="search" />
              <input type="search" aria-label="Search review" placeholder="Search transactions" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
          </div>
          {view === 'restored' && <RestoredList ctx={ctx} notReturned={notReturned} />}
          {view === 'transfers' && <TransferList ctx={ctx} />}
          {view === 'refunds' && <RefundList ctx={ctx} />}
          {view === 'currency' && (
            <div className="tools">
              <button className="btn" onClick={() => setConfirmingCurrency(true)}>Confirm currency</button>
            </div>
          )}
          {view === 'history' && (
            history.length === 0 ? <p className="quiet">No history to check</p> : (
              <div className="box">
                {history.map((h) => (
                  <div key={`${h.ledger_account_id}-${h.from_date}-${h.state}`} className="line">
                    <div>
                      {h.institution_name ?? 'Manual'} · {h.account_name}{h.account_mask ? ` · ${h.account_mask}` : ''}
                      <small>{historyItemText(h)}</small>
                    </div>
                    <button className="btn" onClick={() => setChecking(h)}>Check against my statement</button>
                  </div>
                ))}
              </div>
            )
          )}
          {checking && <StatementDialog ctx={ctx} item={checking} onClose={() => setChecking(null)} />}
          {view !== 'transfers' && view !== 'refunds' && view !== 'history' && view !== 'restored' && (
            <TxnTable ctx={ctx} rows={rows} total={total} more={more} sort={sort} setSort={setSort} emptyText="Nothing to review" />
          )}
          {confirmingCurrency && <CurrencyDialog ctx={ctx} onClose={() => setConfirmingCurrency(false)} />}
          {view === 'duplicates' && legacy.length > 0 && (
            <>
              <h3 className="sub">Decisions from before 0.9</h3>
              <p className="quiet">Confirm each to attach it to a specific pair.</p>
              <div className="box">
                {legacy.map((r) => (
                  <div key={r.transaction_id} className="line">
                    <div>
                      {merchantName(r)} {signed(r.amount_cents, r.currency_code)}
                      <small>{shortDate(r.date)} · {r.duplicate_status === 'legacy_both_real' ? 'You kept both' : 'You confirmed a copy'}</small>
                    </div>
                    <button className="btn" onClick={() => setPairing(r)}>Confirm</button>
                  </div>
                ))}
              </div>
            </>
          )}
          {pairing && <LegacyDialog ctx={ctx} row={pairing} onClose={() => setPairing(null)} />}
        </>
      )}
    </>
  );
}

/** Confirming a legacy decision: pick the current possible counterpart, or none (1A.3). */
function LegacyDialog({ ctx, row, onClose }: { ctx: Ctx; row: TxnRow; onClose: () => void }) {
  const [candidates, setCandidates] = useState<TxnRow[] | null>(null);
  useEffect(() => {
    fx.duplicateCandidates(row.transaction_id).then(setCandidates);
  }, [row.transaction_id]);
  const confirm = async (other: string | null) => {
    try {
      await fx.confirmLegacyDecision(row.transaction_id, other);
      onClose();
      await ctx.refresh();
      ctx.toast('Decision confirmed');
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };
  return (
    <Dialog title={`${merchantName(row)} ${signed(row.amount_cents, row.currency_code)}`} onClose={onClose}>
      <small>{longDate(row.date)} · {accountLabel(row)}</small>
      <p className="quiet sub">{row.duplicate_status === 'legacy_both_real' ? 'You kept both.' : 'You confirmed this is a copy.'} Pair it with:</p>
      {candidates?.map((c) => (
        <button key={c.transaction_id} className="btn wide" onClick={() => confirm(c.transaction_id)}>
          {merchantName(c)} {signed(c.amount_cents, c.currency_code)} · {shortDate(c.date)} · {accountLabel(c)}
        </button>
      ))}
      {candidates && candidates.length === 0 && <p className="quiet">No matching transaction today.</p>}
      {candidates && <button className="btn wide" onClick={() => confirm(null)}>Confirm without a pair</button>}
    </Dialog>
  );
}

/** Open transfer suggestions (1B.2). Nothing is paired until you confirm. */
/** 2A.1: rows the bank sent again after a restore that weren't matched, and rows it didn't send again. */
function RestoredList({ ctx, notReturned }: { ctx: Ctx; notReturned: NotReturnedRow[] }) {
  const [rows, setRows] = useState<IncomingRow[] | null>(null);
  const load = useCallback(() => fx.incoming().then(setRows).catch(() => setRows([])), []);
  useEffect(() => {
    load();
  }, [load, ctx.version]);
  const shown = (rows ?? []).filter((r) => r.date >= ctx.period.from && r.date <= ctx.period.to);
  const decide = async (r: IncomingRow, c: IncomingChoice) => {
    try {
      await fx.decideIncoming(r.transaction_id, c);
      await ctx.refresh();
      load();
      ctx.toast(c.kind === 'new' ? 'Added to your books' : 'Matched');
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };
  return (
    <>
      {rows && shown.length === 0 && <p className="quiet">Nothing to decide in this period</p>}
      {shown.length > 0 && (
        <div className="box">
          {shown.map((r) => (
            <div key={r.transaction_id} className="line">
              <div>
                {r.merchant ?? r.description ?? 'Transaction'} {signed(r.amount_cents, r.currency_code)}
                <small>{shortDate(r.date)} · {r.account_name ?? 'Account'}{r.pending ? ' · Pending' : ''}</small>
                <small className="warn">{INCOMING_QUESTION}</small>
              </div>
              <div className="actions">
                {r.candidates.map((c) => (
                  <button key={c.transaction_id} className="btn" onClick={() => decide(r, { kind: 'same', transaction_id: c.transaction_id })}>
                    Yes: {c.merchant ?? c.description ?? 'Transaction'} · {shortDate(c.date)}
                  </button>
                ))}
                <button className="btn" onClick={() => decide(r, { kind: 'new' })}>No, it’s new</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {notReturned.length > 0 && (
        <>
          <h3 className="sub">Not sent again by the bank</h3>
          <p className="quiet">{NOT_RETURNED_NOTE}</p>
          <div className="box">
            {notReturned.map((r) => (
              <div key={r.transaction_id} className="line">
                <span>{r.description ?? 'Transaction'} {signed(r.amount_cents, 'USD')}<small>{shortDate(r.date)} · {r.account_name ?? 'Account'}</small></span>
              </div>
            ))}
          </div>
          <button className="btn" onClick={async () => { await fx.hideNotReturned(); await ctx.refresh(); }}>Hide this list</button>
        </>
      )}
    </>
  );
}

function TransferList({ ctx }: { ctx: Ctx }) {
  const [links, setLinks] = useState<TransferLink[] | null>(null);
  useEffect(() => {
    fx.transferLinks({ from: ctx.period.from, to: ctx.period.to }).then(setLinks);
  }, [ctx.version, ctx.period.from, ctx.period.to]);
  const decide = async (id: number, a: 'confirm' | 'reject') => {
    try {
      await fx.decideTransfer(id, a);
      await ctx.refresh();
      ctx.toast(a === 'confirm' ? 'Marked as a transfer' : 'Not a transfer');
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };
  if (!links) return null;
  if (links.length === 0) return <p className="quiet">No possible transfers</p>;
  return (
    <div className="box">
      {links.map((l) => (
        <div key={l.id} className="line">
          <div>
            {merchantName(l.out)} {signed(l.out.amount_cents, l.out.currency_code)}{l.in ? ` → ${merchantName(l.in)} ${signed(l.in.amount_cents, l.in.currency_code)}` : ''}
            <small>
              {shortDate(l.out.date)} {accountLabel(l.out)}{l.in ? ` → ${shortDate(l.in.date)} ${accountLabel(l.in)}` : ''}
              {transferNote(l) ? ` · ${transferNote(l)}` : ''}
            </small>
          </div>
          <span className="actions">
            {l.in && <button className="btn" onClick={() => decide(l.id, 'confirm')}>Transfer</button>}
            <button className="btn" onClick={() => decide(l.id, 'reject')}>Not a transfer</button>
          </span>
        </div>
      ))}
    </div>
  );
}

const REFUND_REASON: Record<string, string> = {
  too_large: 'Larger than any purchase',
  income_merchant: 'You also have income from this merchant',
  income_category: 'In an income category',
  changed: 'Changed by the bank',
};

/** Open refund suggestions and flags (1B.3). */
function RefundList({ ctx }: { ctx: Ctx }) {
  const [links, setLinks] = useState<RefundLink[] | null>(null);
  useEffect(() => {
    fx.refundLinks({ from: ctx.period.from, to: ctx.period.to }).then(setLinks);
  }, [ctx.version, ctx.period.from, ctx.period.to]);
  const decide = async (id: number, a: 'confirm' | 'reject') => {
    try {
      await fx.decideRefund(id, a);
      await ctx.refresh();
      ctx.toast(a === 'confirm' ? 'Marked as a refund' : 'Not a refund');
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };
  if (!links) return null;
  if (links.length === 0) return <p className="quiet">No possible refunds</p>;
  return (
    <div className="box">
      {links.map((l) => (
        <div key={l.id} className="line">
          <div>
            {merchantName(l.refund)} {signed(l.refund.amount_cents, l.refund.currency_code)}
            {l.purchase && <> · refund of {signed(l.purchase.amount_cents, l.purchase.currency_code)} on {shortDate(l.purchase.date)}{l.purchase_category ? ` (${l.purchase_category})` : ''}</>}
            <small>
              {shortDate(l.refund.date)} · {accountLabel(l.refund)}
              {l.reason ? ` · ${REFUND_REASON[l.reason]}` : ''}
              {l.later_month ? ` · Reduces ${monthLabel(l.later_month)}` : ''}
            </small>
          </div>
          <span className="actions">
            {l.purchase
              ? <button className="btn" onClick={() => decide(l.id, 'confirm')}>Refund</button>
              : <button className="btn" onClick={() => ctx.open(l.refund)}>Open</button>}
            <button className="btn" onClick={() => decide(l.id, 'reject')}>Not a refund</button>
          </span>
        </div>
      ))}
    </div>
  );
}

/** Confirm currency for an account and date range (1B.5). */
/** F2: "Check against my statement": four figures from the statement, and the count if it shows one. */
function StatementDialog({ ctx, item, onClose }: { ctx: Ctx; item: HistoryItem; onClose: () => void }) {
  const [from, setFrom] = useState(item.from_date ?? '');
  const [to, setTo] = useState(item.to_date);
  const [f, setF] = useState({ opening: '', closing: '', in: '', out: '', count: '' });
  const [diffs, setDiffs] = useState<string[]>([]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const check = async () => {
    const [opening, closing, moneyIn, moneyOut] = [f.opening, f.closing, f.in, f.out].map(parseCents);
    if ([opening, closing, moneyIn, moneyOut].some((v) => v == null)) return ctx.toast(AMOUNT_HELP);
    const count = f.count.trim() ? Number(f.count) : null;
    if (count != null && !Number.isInteger(count)) return ctx.toast('Enter the number of transactions as a whole number');
    try {
      const r = await fx.checkStatement({ ledger_account_id: item.ledger_account_id, from, to, opening_cents: opening!, closing_cents: closing!,
        money_in_cents: moneyIn!, money_out_cents: moneyOut!, count });
      if (r.matched) {
        onClose();
        await ctx.refresh();
        ctx.toast('Statement matches');
      } else setDiffs(r.differences);
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };
  return (
    <Dialog title="Check against my statement" onClose={onClose}>
      <small>{item.institution_name ?? 'Manual'} · {item.account_name}{item.account_mask ? ` · ${item.account_mask}` : ''}</small>
      <label htmlFor="st-from">From</label>
      <input id="st-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      <label htmlFor="st-to">To</label>
      <input id="st-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      <label htmlFor="st-open">Opening balance</label>
      <input id="st-open" inputMode="decimal" value={f.opening} onChange={set('opening')} />
      <label htmlFor="st-close">Closing balance</label>
      <input id="st-close" inputMode="decimal" value={f.closing} onChange={set('closing')} />
      <label htmlFor="st-in">Total money in</label>
      <input id="st-in" inputMode="decimal" value={f.in} onChange={set('in')} />
      <label htmlFor="st-out">Total money out</label>
      <input id="st-out" inputMode="decimal" value={f.out} onChange={set('out')} />
      <label htmlFor="st-count">Number of transactions (optional)</label>
      <input id="st-count" inputMode="numeric" value={f.count} onChange={set('count')} />
      {diffs.length > 0 && (
        <div className="box">
          {diffs.map((d) => <div key={d} className="line"><span>{d}</span></div>)}
        </div>
      )}
      <button className="btn primary wide" onClick={check}>Check</button>
    </Dialog>
  );
}

function CurrencyDialog({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const [accounts, setAccounts] = useState<Awaited<ReturnType<FoxrainBridge['allAccounts']>>>([]);
  const [account, setAccount] = useState('');
  const [from, setFrom] = useState(ctx.period.from);
  const [to, setTo] = useState(ctx.period.to);
  const [code, setCode] = useState('USD');
  const [preview, setPreview] = useState<{ groups: CurrencyGroup[]; will_change: number; token: string } | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    fx.allAccounts().then((a) => {
      setAccounts(a);
      setAccount((x) => x || a[0]?.account_id || '');
    });
  }, []);
  useEffect(() => {
    // A preview that arrives after the choices changed is dropped (audit A5).
    let live = true;
    setPreview(null);
    if (account && from <= to) fx.currencyPreview({ account_id: account, from, to }).then((p) => live && setPreview(p));
    return () => { live = false; };
  }, [account, from, to, reload]);
  const confirm = async () => {
    if (!preview) return;
    try {
      const n = await fx.confirmCurrency({ account_id: account, from, to, code, token: preview.token });
      onClose();
      await ctx.refresh();
      ctx.toast(`${n} transaction${n === 1 ? '' : 's'} confirmed as ${code.toUpperCase()}`);
    } catch (e) {
      ctx.toast(errorText(e));
      setReload((n) => n + 1);
    }
  };
  return (
    <Dialog title="Confirm currency" onClose={onClose}>
      <label htmlFor="cc-acct">Account</label>
      <select id="cc-acct" value={account} onChange={(e) => setAccount(e.target.value)}>
        {accounts.map((a) => <option key={a.account_id} value={a.account_id}>{a.institution_name ?? 'Bank'} · {a.name}{a.mask ? ` · ${a.mask}` : ''}</option>)}
      </select>
      <label htmlFor="cc-from">From</label>
      <input id="cc-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      <label htmlFor="cc-to">To</label>
      <input id="cc-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      {preview && (
        <div className="box">
          {preview.groups.map((g) => (
            <div key={`${g.state}-${g.code}`} className="line">
              <span>{currencyStateLabel(g.state, g.code)}<small>{g.count} transaction{g.count === 1 ? '' : 's'} · {moneyChecked(g.money_in_cents, g.code, g.state)} in · {moneyChecked(g.money_out_cents, g.code, g.state)} out</small></span>
              <strong>{g.will_change ? `${g.will_change} will change` : 'Left alone'}</strong>
            </div>
          ))}
          {preview.groups.length === 0 && <div className="line"><span className="quiet">No transactions in this range</span></div>}
        </div>
      )}
      <label htmlFor="cc-code">Currency</label>
      <input id="cc-code" value={code} maxLength={3} onChange={(e) => setCode(e.target.value.toUpperCase())} />
      <button className="btn primary wide" disabled={!preview?.will_change} onClick={confirm}>
        Confirm {preview?.will_change ?? 0} as {code || '…'}
      </button>
    </Dialog>
  );
}

/** Shown once, on the first open after the 1B upgrade (embre chose after, not before). */
function AssessmentDialog({ rows, onClose }: { rows: AssessmentRow[]; onClose: () => void }) {
  return (
    <Dialog title="Currency check" onClose={onClose}>
      <p className="quiet">These transactions don’t count in totals until their currency is checked. The next sync checks linked banks. For other banks, use Review › Currency › Confirm currency.</p>
      <div className="box">
        {rows.map((r) => (
          <div key={`${r.year}-${r.item_id}`} className="line">
            <span>{r.year} · {r.institution_name ?? 'Bank'}<small>{r.rows} transaction{r.rows === 1 ? '' : 's'} · {r.linked ? 'Linked' : 'Not linked'}</small></span>
            <strong>{money(r.income_cents)} income · {money(r.expense_cents)} expenses</strong>
          </div>
        ))}
      </div>
      <button className="btn primary wide" onClick={onClose}>OK</button>
    </Dialog>
  );
}

// ---- reports -------------------------------------------------------------------------------

function ReportsPage({ ctx, picker }: { ctx: Ctx; picker: React.ReactNode }) {
  const { pnl, days } = usePnl(ctx);
  const [exportOpen, setExportOpen] = useState(false);
  const [report, setReport] = useState<'pnl' | 'cash'>(() => headlineOf(ctx));
  const n = ctx.review.total;
  const x = pnl?.excluded;
  const tabs = (
    <div className="tabs" role="tablist" aria-label="Report">
      <button role="tab" aria-selected={report === 'pnl'} className={report === 'pnl' ? 'on' : ''} onClick={() => setReport('pnl')}>Business P&amp;L</button>
      <button role="tab" aria-selected={report === 'cash'} className={report === 'cash' ? 'on' : ''} onClick={() => setReport('cash')}>Cash flow</button>
    </div>
  );
  if (report === 'cash') {
    return (
      <>
        {ctx.header('Cash flow', ctx.profile.name, <>{tabs}{picker}</>)}
        {!ctx.periodValid ? <InvalidRange /> : <CashFlowReport ctx={ctx} pnl={pnl} />}
      </>
    );
  }
  return (
    <>
      {ctx.header(
        'Profit & loss',
        'Posted business activity',
        <>
          {tabs}
          {picker}
          <button className="btn primary" onClick={() => setExportOpen(true)}>
            <Icon name="export" />
            CSV
          </button>
        </>,
      )}
      {!ctx.periodValid ? <InvalidRange /> : (
        <>
          <Summary ctx={{ ...ctx, prefs: { headline: 'pnl' } }} pnl={pnl} days={days} />
          {pnl?.provisional && (
            <section className="box provisional">
              <h3>Provisional</h3>
              {[...provisionalLines(pnl), ...openLines(pnl)].map((l) => <div key={l} className="line"><span>{l}</span></div>)}
              {referenceLine(pnl) && <div className="line"><span>{referenceLine(pnl)}</span></div>}
              <div className="line"><span className="quiet">{provisionalText(pnl).join(' · ')}</span></div>
            </section>
          )}
          {n > 0 && (
            <button className="btn wide review-link" onClick={() => ctx.go('review')}>
              Review {n} unresolved item{n === 1 ? '' : 's'} ›
            </button>
          )}
          <div className="grid">
            {pnl && ([['Income', pnl.income], ['Expenses', pnl.expenses]] as const).map(([title, lines]) => (
              <section key={title} className="box">
                <h3>{title}</h3>
                {lines.map((l) => (
                  <button key={l.category_id} className="line" onClick={() => ctx.go('ledger', { category: l.category_id, reportOnly: true })}>
                    <span>{l.name}<small>{l.count} transaction{l.count === 1 ? '' : 's'}</small></span>
                    <strong>{money(l.total_cents)}</strong>
                  </button>
                ))}
                {lines.length === 0 && <div className="line"><span className="quiet">None in this period</span></div>}
              </section>
            ))}
          </div>
          {pnl && x && (
            <p className="quiet">
              Excludes personal ({x.personal}), pending ({x.pending}), uncategorized ({pnl.uncategorized.count}
              {pnl.uncategorized.count > 0 && `: ${money(pnl.uncategorized.money_in_cents)} in, ${money(pnl.uncategorized.money_out_cents)} out`}),
              transfers ({x.transfers}), duplicates ({x.duplicates}), needs a decision ({x.undecided}) and other currencies ({x.foreign_currency}). Select a category to see its transactions.
            </p>
          )}
          {pnl && typeUnconfirmedLine(pnl) && <p className="quiet">{typeUnconfirmedLine(pnl)}</p>}
          {pnl && incompleteHistoryLine(pnl) && <p className="quiet">{incompleteHistoryLine(pnl)}</p>}
          {exportOpen && (
            <ExportDialog
              ctx={ctx}
              listFilter={{ from: ctx.period.from, to: ctx.period.to }}
              listLabel="All ledger entries"
              onClose={() => setExportOpen(false)}
            />
          )}
        </>
      )}
    </>
  );
}

function CashFlowReport({ ctx, pnl }: { ctx: Ctx; pnl: Pnl | null }) {
  const { flow, balance } = useCashFlow(ctx, true);
  if (!flow) return null;
  const f = flow;
  const lines: [string, number][] = [
    ['Earned income', f.earned_income_cents],
    ['Refunds', f.refunds_cents],
    ['Spending', -f.spending_cents],
    ['Interest and fees', -f.interest_fees_cents],
    ['Loan principal paid', -f.debt_principal_cents],
  ];
  const empty = f.earned_income_cents === 0 && f.refunds_cents === 0 && f.spending_cents === 0 && f.interest_fees_cents === 0
    && f.debt_principal_cents === 0 && f.financing_in_cents === 0 && f.moved_in_cents === 0 && f.moved_out_cents === 0
    && !f.cash_change_cents && f.at_risk.count === 0 && f.paid_from_outside_cents === 0;
  if (empty) return <div className="empty">No transactions in this profile for this period</div>;
  return (
    <>
      {f.at_risk.count > 0 && (
        <section className="box provisional">
          <h3>Provisional</h3>
          <div className="line"><span>Income at risk</span><strong>{money(f.at_risk.money_in_cents)}</strong></div>
          <div className="line"><span>Spending at risk</span><strong>{money(f.at_risk.money_out_cents)}</strong></div>
          <div className="line"><span className="quiet">{f.at_risk.count} transaction{f.at_risk.count === 1 ? '' : 's'} not counted until reviewed</span></div>
        </section>
      )}
      <div className="grid">
        <section className="box">
          <h3>Operating surplus</h3>
          {lines.map(([name, cents]) => <div key={name} className="line"><span>{name}</span><strong>{flowSigned(cents)}</strong></div>)}
          <div className="line"><span><b>Operating surplus</b></span><strong>{flowSigned(f.operating_surplus_cents)}</strong></div>
          {f.type_unconfirmed.count > 0 && (
            <div className="line"><span className="quiet">If uncertain income is a loan: {flowSigned(f.operating_surplus_lower_cents)}</span></div>
          )}
        </section>
        <section className="box">
          <h3>Other money movements</h3>
          <div className="line"><span>Loans and credit received</span><strong>{money(f.financing_in_cents)}</strong></div>
          <div className="line"><span>Moved in</span><strong>{money(f.moved_in_cents)}</strong></div>
          <div className="line"><span>Moved out</span><strong>{money(f.moved_out_cents)}</strong></div>
          {f.paid_from_outside_cents > 0 && <div className="line"><span>Paid from outside this profile</span><strong>{money(f.paid_from_outside_cents)}</strong></div>}
          <div className="line"><span><b>Cash change</b></span><strong>{cashChangeText(f.cash_change_cents)}</strong></div>
          <div className="line"><span>Balance</span><strong>{balanceText(balance)}</strong></div>
        </section>
      </div>
      {f.not_usd > 0 && <p className="quiet">{f.not_usd} transaction{f.not_usd === 1 ? ' is' : 's are'} in another or unchecked currency and not added.</p>}
      {pnl && incompleteHistoryLine(pnl) && <p className="quiet">{incompleteHistoryLine(pnl)}</p>}
    </>
  );
}

// ---- rules ---------------------------------------------------------------------------------

function RulesPage({ ctx }: { ctx: Ctx }) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [ruleOpen, setRuleOpen] = useState(false);
  const [catOpen, setCatOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<Category | null>(null);
  useEffect(() => {
    fx.rules().then(setRules);
  }, [ctx.version]);
  return (
    <>
      {ctx.header(
        'Rules',
        'Fill blank categories · Rules apply in every profile',
        <>
          <button
            className="btn"
            disabled={!!ctx.busy}
            onClick={() => ctx.run('Sorting…', async () => {
              ctx.toast(autoSortText(await fx.autoSort()));
            })}
          >
            {ctx.busy === 'Sorting…' ? 'Sorting…' : 'Auto sort'}
          </button>
          <button className="btn primary" onClick={() => setRuleOpen(true)}>
            <Icon name="add" />
            New rule
          </button>
        </>,
      )}
      <div className="box">
        {rules.map((r) => (
          <div key={r.id} className="line">
            <div>
              “{r.match_text}”
              <small>{r.category_name}</small>
            </div>
            <button
              className="btn"
              onClick={async () => {
                await fx.deleteRule(r.id);
                await ctx.refresh();
                ctx.toast('Rule removed');
              }}
            >
              Remove
            </button>
          </div>
        ))}
        <div className="line">
          <p className="quiet">Rules fill empty categories only. Removing a rule keeps the categories already assigned.</p>
        </div>
      </div>
      <div className="section-head">
        <h2>Categories</h2>
        <button className="btn" onClick={() => setCatOpen(true)}>
          <Icon name="add" />
          New category
        </button>
      </div>
      <div className="grid three">
        {CATEGORY_GROUPS.map((g) => (
          <section key={g} className="box">
            <h3>{g}</h3>
            {ctx.categories.filter((c) => categoryGroup(c) === g).map((c) => (
              <button key={c.id} className="line compact" onClick={() => setEditingCat(c)}>
                <span className="tag"><i className="dot" style={{ color: categoryColor(c) }} />{c.name}{c.archived ? ' (archived)' : ''}</span>
                {c.tax_line && <small>Schedule C {c.tax_line}</small>}
                {c.scope === 'personal' && c.kind === 'expense' && (
                  <small>{c.flexibility_source === 'you' && c.flexibility ? FLEXIBILITY_LABEL[c.flexibility] : 'Not reviewed'}
                    {c.flexibility_source === 'you' && c.protected_cents ? ` · ${money(c.protected_cents)} protected` : ''}</small>
                )}
              </button>
            ))}
          </section>
        ))}
      </div>
      {ruleOpen && <RuleDialog ctx={ctx} onClose={() => setRuleOpen(false)} />}
      {catOpen && <CategoryDialog ctx={ctx} onClose={() => setCatOpen(false)} />}
      {editingCat && <CategoryEditDialog ctx={ctx} category={editingCat} onClose={() => setEditingCat(null)} />}
    </>
  );
}

const NO_PREVIEW: RulePreview = { wins: 0, lostToOtherRules: 0, outsideProfile: 0, plan: [], token: '' };

/** P3: the preview Save is bound to. pending while a newer preview is on its way; older answers are dropped. */
function useRulePreview(text: string, category: number | null, exceptId: string | null, on = true) {
  const [preview, setPreview] = useState<RulePreview>(NO_PREVIEW);
  const [pending, setPending] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    if (!on || !text.trim()) {
      setPreview(NO_PREVIEW);
      setPending(false);
      return;
    }
    setPending(true);
    const t = setTimeout(() => fx.rulePreview(text, category, exceptId)
      .then((p) => { if (n === seq.current) { setPreview(p); setPending(false); } })
      .catch(() => { if (n === seq.current) { setPreview(NO_PREVIEW); setPending(false); } }), 150);
    return () => clearTimeout(t);
  }, [text, category, exceptId, on]);
  return { preview, pending, setPreview };
}

function RuleDialog({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const [text, setText] = useState('');
  const [category, setCategory] = useState<number | null>(null);
  const { preview, pending, setPreview } = useRulePreview(text, category, null);
  const [error, setError] = useState('');
  const wins = preview.wins;
  const lost = preview.lostToOtherRules;
  const add = async () => {
    if (!text.trim() || category == null) return setError('Enter a merchant and pick a category.');
    try {
      const r = await fx.saveRule(text, category, preview.token);
      if (!r.saved) {
        setPreview(r.preview);
        return setError(RULE_CHANGED);
      }
      onClose();
      await ctx.refresh();
      ctx.toast(`${r.changed} entr${r.changed === 1 ? 'y' : 'ies'} categorized`);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <Dialog title="New rule" onClose={onClose}>
      <label htmlFor="r-text">Merchant contains</label>
      <input id="r-text" value={text} onChange={(e) => setText(e.target.value)} placeholder="Merchant name" autoFocus />
      <label htmlFor="r-cat">Assign category</label>
      <CategorySelect id="r-cat" categories={ctx.categories} value={category} onChange={setCategory} />
      {error && <p className="error">{error}</p>}
      {lost > 0 && <small>{lost} more match but another rule fills them</small>}
      {preview.outsideProfile > 0 && <small>{preview.outsideProfile} of them {preview.outsideProfile === 1 ? 'is' : 'are'} outside this profile</small>}
      <small>Rules apply in every profile</small>
      <button className="btn primary wide" onClick={add} disabled={pending}>
        Apply to {wins} uncategorized entr{wins === 1 ? 'y' : 'ies'}
      </button>
    </Dialog>
  );
}

function CategoryDialog({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<CategoryKind>('expense');
  const [scope, setScope] = useState<CategoryScope>('business');
  const [error, setError] = useState('');
  const add = async () => {
    try {
      await fx.addCategory(name, kind, kind === 'transfer' ? 'business' : scope);
      onClose();
      await ctx.refresh();
      ctx.toast(`Added ${name.trim()}`);
    } catch (e) {
      setError(errorText(e).includes('UNIQUE') ? 'That category already exists.' : errorText(e));
    }
  };
  return (
    <Dialog title="New category" onClose={onClose}>
      <label htmlFor="c-name">Name</label>
      <input id="c-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      <label htmlFor="c-kind">Type</label>
      <select id="c-kind" value={kind} onChange={(e) => setKind(e.target.value as CategoryKind)}>
        <option value="income">Income</option>
        <option value="expense">Expense</option>
        <option value="transfer">Not income or expense</option>
      </select>
      {kind !== 'transfer' && (
        <>
          <label htmlFor="c-scope">Use</label>
          <select id="c-scope" value={scope} onChange={(e) => setScope(e.target.value as CategoryScope)}>
            <option value="business">Business</option>
            <option value="personal">Personal</option>
          </select>
        </>
      )}
      {error && <p className="error">{error}</p>}
      <button className="btn primary wide" onClick={add} disabled={!name.trim()}>Add category</button>
    </Dialog>
  );
}

/** F4: rename; archive a category in use (or delete one nothing uses); flexibility for personal spending. */
function CategoryEditDialog({ ctx, category, onClose }: { ctx: Ctx; category: Category; onClose: () => void }) {
  const [name, setName] = useState(category.name);
  const [flex, setFlex] = useState<Flexibility>(category.flexibility ?? 'needed');
  const [protectedText, setProtectedText] = useState(category.protected_cents != null ? (category.protected_cents / 100).toFixed(2) : '0.00');
  const [used, setUsed] = useState<number | null>(null);
  useEffect(() => {
    fx.categoryUse(category.id).then(setUsed);
  }, [category.id]);
  const flexible = category.scope === 'personal' && category.kind === 'expense';
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      onClose();
      await ctx.refresh();
      ctx.toast(done);
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };
  const save = () => act(async () => {
    if (name.trim() !== category.name) await fx.renameCategory(category.id, name);
    if (flexible) {
      const cents = parseCents(protectedText);
      if (cents == null || cents < 0) throw new Error(`Protected each month: ${AMOUNT_HELP}`);
      if (category.flexibility_source !== 'you' || flex !== category.flexibility || cents !== category.protected_cents) {
        await fx.setCategoryFlexibility(category.id, flex, cents);
      }
    }
  }, 'Changes saved');
  return (
    <Dialog title={category.name} onClose={onClose}>
      <small>{categoryGroup(category)}{used != null ? ` · ${used === 0 ? 'Not used' : `Used ${used} time${used === 1 ? '' : 's'}`}` : ''}</small>
      <label htmlFor="ce-name">Name</label>
      <input id="ce-name" value={name} onChange={(e) => setName(e.target.value)} />
      {flexible && (
        <>
          <label htmlFor="ce-flex">Flexibility</label>
          <select id="ce-flex" value={flex} onChange={(e) => setFlex(e.target.value as Flexibility)}>
            {(['fixed', 'needed', 'optional', 'irregular'] as const).map((f) => <option key={f} value={f}>{FLEXIBILITY_LABEL[f]}</option>)}
          </select>
          <label htmlFor="ce-prot">Protected each month</label>
          <input id="ce-prot" inputMode="decimal" value={protectedText} onChange={(e) => setProtectedText(e.target.value)} />
          {category.flexibility_source !== 'you' && <small>Not reviewed</small>}
        </>
      )}
      <button className="btn primary wide" onClick={save} disabled={!name.trim()}>Save changes</button>
      <button className="btn wide" onClick={() => act(() => fx.setCategoryArchived(category.id, !category.archived), category.archived ? 'Category restored' : 'Category archived')}>
        {category.archived ? 'Restore category' : 'Archive category'}
      </button>
      {used === 0 && <button className="btn danger wide" onClick={() => act(() => fx.deleteCategory(category.id), 'Category deleted')}>Delete category</button>}
    </Dialog>
  );
}

// ---- banks ---------------------------------------------------------------------------------

function BanksPage({ ctx }: { ctx: Ctx }) {
  const [banks, setBanks] = useState<BankRow[] | null>(null);
  const [removing, setRemoving] = useState<BankRow | null>(null);
  const [reviewing, setReviewing] = useState<{ account_id: string; label: string } | null>(null);
  const [fresh, setFresh] = useState<Freshness | null>(null);
  const [suggestions, setSuggestions] = useState<AccountSuggestion[]>([]);
  const [manual, setManual] = useState<ManualAccount[] | null>(null);
  const [editingAccount, setEditingAccount] = useState<ManualAccount | 'new' | null>(null);
  const [removingManual, setRemovingManual] = useState<ManualAccount | null>(null);
  useEffect(() => {
    fx.banks().then(setBanks);
    fx.freshness().then(setFresh);
    fx.accountSuggestions().then(setSuggestions);
    fx.manualAccounts().then(setManual);
  }, [ctx.version]);
  const stale = new Set(fresh?.needsAttention.map((b) => b.item_id));
  const [splitting, setSplitting] = useState<{ s: AccountSuggestion; preview: SplitPreview } | null>(null);
  const answer = (s: AccountSuggestion, d: 'same' | 'different') => ctx.run('', async () => {
    if (d === 'different') {
      // P1: undoing a merge shows what happens to profile memberships before anything changes.
      const preview = await fx.splitPreview(s.a.account_id, s.b.account_id);
      if (preview.restored.length || preview.choose.length) {
        setSplitting({ s, preview });
        return;
      }
    }
    await fx.decideAccounts(s.a.account_id, s.b.account_id, d);
    await ctx.reloadProfile();
    ctx.toast(d === 'same' ? 'Marked as the same account' : 'Marked as different accounts');
  });
  const setDefault = (account_id: string, use: AccountUse) => ctx.run('', async () => {
    await fx.setDefaultUse(account_id, use);
    ctx.toast(`New transactions: ${ACCOUNT_USE_LABEL[use]}`);
  });
  const syncOne = (b: BankRow) => ctx.needServer(() => ctx.run('Syncing…', async () => {
    const n = await fx.syncBank(b.item_id);
    ctx.toast(`${b.institution_name ?? 'Bank'} updated · ${n} change${n === 1 ? '' : 's'}`);
  }));
  return (
    <>
      {ctx.header(
        'Banks',
        fresh ? freshnessText(fresh) : '',
        <>
          {!!banks?.length && (
            <button className="btn" disabled={!!ctx.busy} onClick={ctx.sync}>
              <Icon name="sync" />
              {ctx.busy === 'Syncing…' ? 'Syncing…' : banks.length > 1 ? 'Sync all banks' : 'Sync'}
            </button>
          )}
          <button className="btn" disabled={!!ctx.busy} onClick={() => setEditingAccount('new')}>
            <Icon name="add" />
            Add manual account
          </button>
          <button className="btn primary" disabled={!!ctx.busy} onClick={ctx.linkBank}>
            <Icon name="add" />
            Link bank
          </button>
        </>,
      )}
      {banks && (
        <div className="box">
          {banks.map((b) => (
            <div key={b.item_id} className="line">
              <div>
                <strong>{b.institution_name ?? 'Bank'}</strong>
                <small>{b.account_list.map((a) => (a.mask ? `${a.name} · ${a.mask}` : a.name)).join(', ') || 'No accounts yet'} · {b.transactions} transactions</small>
                {b.last_error && <small className="bad">Last sync failed: {b.last_error}</small>}
                <small className={stale.has(b.item_id) ? 'bad' : ''}>
                  {b.last_success_at ? `Last updated ${syncedAt(b.last_success_at)}` : 'Not updated yet'}
                  {stale.has(b.item_id) ? ' · Needs attention' : ''}
                </small>
                {b.account_list.map((a) => {
                  const label = a.mask ? `${a.name} · ${a.mask}` : a.name;
                  return (
                    <div key={a.account_id} className="account-use">
                      <span>{label}</span>
                      {balanceLine(a.balance) && <small>{balanceLine(a.balance)}</small>}
                      <label>
                        New transactions
                        <select aria-label={`New transactions on ${label}`} value={a.default_use} onChange={(e) => setDefault(a.account_id, e.target.value as AccountUse)}>
                          {(['business', 'personal', 'ask'] as const).map((u) => <option key={u} value={u}>{ACCOUNT_USE_LABEL[u]}</option>)}
                        </select>
                      </label>
                      <button className="link" onClick={() => setReviewing({ account_id: a.account_id, label })}>Review past transactions for this account</button>
                    </div>
                  );
                })}
              </div>
              <div className="actions">
                <button className="btn" disabled={!!ctx.busy} onClick={() => syncOne(b)}>{b.last_error ? 'Retry' : 'Sync'}</button>
                <button className="btn" onClick={() => ctx.go('ledger', { itemId: b.item_id })}>View ledger</button>
                <button className="btn" onClick={() => setRemoving(b)}>Remove</button>
              </div>
            </div>
          ))}
          {banks.length === 0 && <div className="line"><p className="quiet">No banks linked yet.</p></div>}
        </div>
      )}
      {suggestions.map((sg) => (
        <section key={`${sg.a.account_id}|${sg.b.account_id}`} className="box">
          <h3>{sg.a.mask ? `${sg.a.name} · ${sg.a.mask}` : sg.a.name} may be linked twice</h3>
          <div className="compare">
            {[sg.a, sg.b].map((x, i) => (
              <div key={x.account_id}>
                <h3>Link {i + 1}</h3>
                <small>{x.institution_name ?? 'Bank'}</small>
                <small>{x.first_date ? `${longDate(x.first_date)} to ${longDate(x.last_date!)}` : 'No transactions'}</small>
                <small>{x.transactions} transaction{x.transactions === 1 ? '' : 's'}</small>
              </div>
            ))}
          </div>
          <small>{sg.matching_rows} matching transaction{sg.matching_rows === 1 ? '' : 's'}</small>
          <div className="actions">
            <button className="btn" disabled={!!ctx.busy} onClick={() => answer(sg, 'same')}>Same account</button>
            <button className="btn" disabled={!!ctx.busy} onClick={() => answer(sg, 'different')}>Different accounts</button>
          </div>
        </section>
      ))}
      {manual && manual.length > 0 && (
        <section className="box">
          <h3>Manual accounts</h3>
          {manual.map((a) => (
            <div key={a.account_id} className="line">
              <div>
                <strong>{a.name}</strong>
                <small>
                  {MANUAL_KIND_LABEL[a.kind]}{a.currency_code !== 'USD' ? ` · ${a.currency_code}` : ''} · {a.transactions} transaction{a.transactions === 1 ? '' : 's'}
                  {a.balance_cents != null ? ` · Balance ${money(a.balance_cents, a.currency_code)}` : ''}
                </small>
                {a.opening_balance_cents != null && <small>Opening balance {money(a.opening_balance_cents, a.currency_code)} on {longDate(a.opening_balance_date!)}</small>}
                <small>Never synced</small>
                <div className="account-use">
                  <span>{a.name}</span>
                  <label>
                    New transactions
                    <select aria-label={`New transactions on ${a.name}`} value={a.default_use} onChange={(e) => setDefault(a.account_id, e.target.value as AccountUse)}>
                      {(['business', 'personal', 'ask'] as const).map((u) => <option key={u} value={u}>{ACCOUNT_USE_LABEL[u]}</option>)}
                    </select>
                  </label>
                  <button className="link" onClick={() => setReviewing({ account_id: a.account_id, label: a.name })}>Review past transactions for this account</button>
                </div>
              </div>
              <div className="actions">
                <button className="btn" onClick={() => setEditingAccount(a)}>Edit</button>
                <button className="btn" onClick={() => ctx.go('ledger', { accountId: a.account_id })}>View ledger</button>
                {a.transactions === 0 && <button className="btn" onClick={() => setRemovingManual(a)}>Remove</button>}
              </div>
            </div>
          ))}
        </section>
      )}
      <p className="quiet sub">Each device keeps its own books. Changes made here don’t reach your iPhone.</p>
      {editingAccount && <ManualAccountDialog ctx={ctx} account={editingAccount === 'new' ? null : editingAccount} onClose={() => setEditingAccount(null)} />}
      {removingManual && (
        <Dialog title={`Remove ${removingManual.name}?`} onClose={() => setRemovingManual(null)}>
          <p className="quiet">This account has no transactions.</p>
          <button
            className="btn danger wide"
            onClick={() => {
              const a = removingManual;
              setRemovingManual(null);
              ctx.run('', async () => {
                await fx.removeManualAccount(a.account_id);
                ctx.toast(`Removed ${a.name}`);
              });
            }}
          >
            Remove
          </button>
          <button className="btn wide" onClick={() => setRemovingManual(null)}>Cancel</button>
        </Dialog>
      )}
      {reviewing && <UseReviewDialog ctx={ctx} account={reviewing} onClose={() => setReviewing(null)} />}
      {removing && (
        <Dialog title={`Remove ${removing.institution_name ?? 'bank'}`} onClose={() => setRemoving(null)}>
          <p className="quiet">{REMOVE_BANK_UNAVAILABLE}</p>
          <button className="btn wide" onClick={() => setRemoving(null)}>Close</button>
        </Dialog>
      )}
      {splitting && (
        <SplitDialog ctx={ctx} s={splitting.s} preview={splitting.preview} onClose={() => setSplitting(null)} />
      )}
    </>
  );
}

/** P1: undoing a merge. Shows the memberships that go back, and asks where later ones belong. Nothing changes until Confirm. */
function SplitDialog({ ctx, s, preview, onClose }: { ctx: Ctx; s: AccountSuggestion; preview: SplitPreview; onClose: () => void }) {
  const [choices, setChoices] = useState<Record<number, SplitChoice>>({});
  const ready = preview.choose.every((c) => choices[c.profile_id]);
  return (
    <Dialog title="Mark as different accounts" onClose={onClose}>
      {preview.restored.length > 0 && (
        <>
          <p>These profile memberships go back to how they were before:</p>
          {preview.restored.map((r) => (
            <div key={`${r.profile}-${r.account}`} className="line"><span>{r.profile}</span><span>{r.account} · {USE_FILTER_LABEL[r.use_filter]}</span></div>
          ))}
        </>
      )}
      {preview.choose.map((c) => (
        <div key={c.profile_id}>
          <label htmlFor={`split-${c.profile_id}`}>{c.profile} ({USE_FILTER_LABEL[c.use_filter]}) was set after the merge. Which account does it apply to?</label>
          <select id={`split-${c.profile_id}`} value={choices[c.profile_id] ?? ''} onChange={(e) => setChoices({ ...choices, [c.profile_id]: e.target.value as SplitChoice })}>
            <option value="" disabled>Choose</option>
            <option value="survivor">{preview.survivor_name}</option>
            <option value="split">{preview.split_name}</option>
            <option value="both">Both</option>
          </select>
        </div>
      ))}
      <button className="btn primary wide" disabled={!ready} onClick={() => ctx.run('', async () => {
        await fx.decideAccounts(s.a.account_id, s.b.account_id, 'different', choices);
        onClose();
        await ctx.reloadProfile();
        ctx.toast('Marked as different accounts');
      })}>Confirm</button>
      <button className="btn wide" onClick={onClose}>Cancel</button>
    </Dialog>
  );
}

/** P1: after linking, which profiles the new accounts join. None is preselected; they are always in Master. */
function JoinProfilesDialog({ ctx, accounts, onClose }: { ctx: Ctx; accounts: { ledger_account_id: number; name: string; mask: string | null }[]; onClose: () => void }) {
  const custom = ctx.profiles.filter((p) => p.kind === 'custom' && p.status === 'active');
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const key = (p: number, a: number) => `${p}:${a}`;
  const save = () => ctx.run('', async () => {
    for (const p of custom) for (const a of accounts) if (picked[key(p.id, a.ledger_account_id)]) await fx.setProfileAccount(p.id, a.ledger_account_id, 'all');
    onClose();
    await ctx.reloadProfile();
  });
  return (
    <Dialog title="Which profiles should these accounts join?" onClose={onClose}>
      <p className="quiet">They are always in Master.</p>
      {accounts.map((a) => (
        <fieldset key={a.ledger_account_id} className="box">
          <legend>{a.name}{a.mask ? ` ··${a.mask}` : ''}</legend>
          {custom.map((p) => (
            <label key={p.id} className="check">
              <input type="checkbox" checked={!!picked[key(p.id, a.ledger_account_id)]}
                onChange={(e) => setPicked({ ...picked, [key(p.id, a.ledger_account_id)]: e.target.checked })} />
              {p.name}
            </label>
          ))}
        </fieldset>
      ))}
      <button className="btn primary wide" onClick={save}>Save</button>
      <button className="btn wide" onClick={onClose}>Skip</button>
    </Dialog>
  );
}

// ---- profiles ------------------------------------------------------------------------------

/** P4: at the top of the menu. Folded, it's the profile's initial. */
function ProfileSwitcher({ ctx, collapsed, onExpand }: { ctx: Ctx; collapsed: boolean; onExpand: () => void }) {
  const active = ctx.profiles.filter((p) => p.status === 'active');
  if (collapsed) {
    return (
      <button className="profile-initial" title={ctx.profile.name} aria-label={`Profile: ${ctx.profile.name}`} onClick={onExpand}
        style={ctx.prefs.color ? { background: ctx.prefs.color, color: '#fff' } : undefined}>
        {ctx.profile.name.slice(0, 1).toUpperCase()}
      </button>
    );
  }
  return (
    <div className="profile-switch" style={ctx.prefs.color ? { borderLeft: `4px solid ${ctx.prefs.color}` } : undefined}>
      <select aria-label="Profile" value={ctx.profile.profile_id} onChange={(e) => ctx.switchProfile(Number(e.target.value))}>
        {active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <button className="link" onClick={() => ctx.go('profiles')}>Profiles</button>
    </div>
  );
}

function ProfilesPage({ ctx }: { ctx: Ctx }) {
  const [list, setList] = useState<Profile[]>(ctx.profiles);
  const [selected, setSelected] = useState<number>(ctx.profile.profile_id);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Profile | null>(null);
  const [deleting, setDeleting] = useState<Profile | null>(null);
  const [asks, setAsks] = useState<AskPrompt[]>([]);
  const load = useCallback(async () => {
    setList(await fx.profiles());
    setAsks(await fx.askPrompts());
  }, []);
  useEffect(() => {
    load();
  }, [load, ctx.version]);
  const sel = list.find((p) => p.id === selected) ?? list[0];
  const after = async () => {
    await load();
    await ctx.reloadProfile();
  };
  return (
    <>
      {ctx.header('Profiles', 'Each profile shows the accounts you choose. Master has every account.',
        <button className="btn primary" onClick={() => setAdding(true)}><Icon name="add" />Add profile</button>)}
      {asks.length > 0 && (
        <section className="box">
          {asks.map((a) => (
            <div key={a.ledger_account_id} className="line">
              <span>This account ({a.name}{a.mask ? ` ··${a.mask}` : ''}) is in {a.filters.join(' and ')}. Set new transactions to Ask?</span>
              <span>
                <button className="btn" onClick={() => ctx.run('', async () => { await fx.answerAsk(a.ledger_account_id, 'ask'); await after(); })}>Set to Ask</button>
                <button className="btn" onClick={() => ctx.run('', async () => { await fx.answerAsk(a.ledger_account_id, 'keep'); await after(); })}>Keep</button>
              </span>
            </div>
          ))}
        </section>
      )}
      <div className="grid">
        <section className="box">
          <h3>Profiles</h3>
          {list.map((p, i) => (
            <div key={p.id} className={`line${p.id === sel?.id ? ' hot' : ''}`}>
              <button className="link" onClick={() => setSelected(p.id)}>
                {p.name}{p.status === 'archived' ? ' (Archived)' : ''}
                <small>{p.accounts} account{p.accounts === 1 ? '' : 's'}</small>
              </button>
              {p.kind === 'custom' && (
                <span>
                  <button className="btn" aria-label={`Move ${p.name} up`} disabled={i <= 1} onClick={() => ctx.run('', async () => { await fx.moveProfile(p.id, -1); await after(); })}>↑</button>
                  <button className="btn" aria-label={`Move ${p.name} down`} disabled={i === list.length - 1} onClick={() => ctx.run('', async () => { await fx.moveProfile(p.id, 1); await after(); })}>↓</button>
                </span>
              )}
            </div>
          ))}
        </section>
        {sel && <ProfileDetail ctx={ctx} p={sel} onChanged={after} onRename={() => setRenaming(sel)} onDelete={() => setDeleting(sel)} />}
      </div>
      {adding && <ProfileNameDialog title="Add profile" withTemplate onClose={() => setAdding(false)}
        onSave={(name, template) => ctx.run('', async () => {
          const id = await fx.addProfile(name, template);
          setAdding(false);
          setSelected(id);
          await after();
        })} />}
      {renaming && <ProfileNameDialog title="Rename profile" initial={renaming.name} onClose={() => setRenaming(null)}
        onSave={(name) => ctx.run('', async () => {
          await fx.renameProfile(renaming.id, name);
          setRenaming(null);
          await after();
        })} />}
      {deleting && (
        <Dialog title={`Delete ${deleting.name}?`} onClose={() => setDeleting(null)}>
          <p className="quiet">Removes the profile, its account list and its preferences. Transactions and accounts stay in Master.</p>
          <button className="btn danger wide" onClick={() => ctx.run('', async () => {
            const d = deleting;
            setDeleting(null);
            await fx.deleteProfile(d.id);
            setSelected(ctx.profiles[0]?.id ?? 0);
            if (d.id === ctx.profile.profile_id) localStorage.removeItem('foxrain.profile');
            await after();
          })}>Delete profile</button>
          <button className="btn wide" onClick={() => setDeleting(null)}>Cancel</button>
        </Dialog>
      )}
    </>
  );
}

function ProfileNameDialog({ title, initial = '', withTemplate = false, onSave, onClose }: {
  title: string; initial?: string; withTemplate?: boolean; onSave: (name: string, template: 'business' | 'personal' | null) => void; onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [template, setTemplate] = useState<'' | 'business' | 'personal'>('');
  return (
    <Dialog title={title} onClose={onClose}>
      <label htmlFor="p-name">Name</label>
      <input id="p-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      {withTemplate && (
        <>
          <label htmlFor="p-template">Start from</label>
          <select id="p-template" value={template} onChange={(e) => {
            const t = e.target.value as '' | 'business' | 'personal';
            setTemplate(t);
            if (!name.trim() && t) setName(t === 'business' ? 'Business' : 'Personal');
          }}>
            <option value="">Empty</option>
            <option value="business">Business template</option>
            <option value="personal">Personal template</option>
          </select>
        </>
      )}
      <button className="btn primary wide" disabled={!name.trim()} onClick={() => onSave(name, template || null)}>Save</button>
      <button className="btn wide" onClick={onClose}>Cancel</button>
    </Dialog>
  );
}

const PERIOD_PREFS: [string, string][] = [['latest', 'Latest month'], ['this-year', 'This year'], ['last-year', 'Last year'], ['all', 'All time']];

function ProfileDetail({ ctx, p, onChanged, onRename, onDelete }: { ctx: Ctx; p: Profile; onChanged: () => Promise<void>; onRename: () => void; onDelete: () => void }) {
  const [rows, setRows] = useState<ProfileAccountRow[] | null>(null);
  const [prefs, setPrefsHere] = useState<Record<string, string>>({});
  useEffect(() => {
    fx.profileAccounts(p.id).then(setRows);
    fx.profilePrefs(p.id).then(setPrefsHere);
  }, [p.id, p.membership_version, ctx.version]);
  const setMember = (a: ProfileAccountRow, f: UseFilter | null) => ctx.run('', async () => {
    await fx.setProfileAccount(p.id, a.ledger_account_id, f);
    await onChanged();
  });
  const setPref = async (key: 'headline' | 'period' | 'color' | 'tiles', value: string | null) => {
    await fx.setProfilePref(p.id, key, value);
    // The two headlines have different tiles, so a new headline starts with all of its own.
    if (key === 'headline') await fx.setProfilePref(p.id, 'tiles', null);
    const next = await fx.profilePrefs(p.id);
    setPrefsHere(next);
    if (p.id === ctx.profile.profile_id) ctx.setPrefs(next);
  };
  const headline = prefs.headline === 'pnl' || prefs.headline === 'cash' ? prefs.headline : (p.template === 'business' ? 'pnl' : 'cash');
  const allTiles = headline === 'cash' ? CASH_TILES : PNL_TILES;
  const shown = prefs.tiles?.split(',').filter(Boolean) ?? allTiles.map(([id]) => id);
  const master = p.kind === 'master';
  return (
    <section className="box">
      <h3>{p.name}</h3>
      {!master && (
        <div className="line">
          <span>
            <button className="btn" onClick={onRename}>Rename</button>
            <button className="btn" onClick={() => ctx.run('', async () => { await fx.archiveProfile(p.id, p.status === 'active'); await onChanged(); })}>
              {p.status === 'active' ? 'Archive' : 'Restore'}
            </button>
            <button className="btn" onClick={onDelete}>Delete</button>
          </span>
        </div>
      )}
      <h4>Accounts</h4>
      {master && <p className="quiet">Master always has every account.</p>}
      {rows?.map((a) => (
        <div key={a.ledger_account_id} className="line">
          <span>
            {master ? a.name : (
              <label className="check">
                <input type="checkbox" checked={a.member} onChange={(e) => setMember(a, e.target.checked ? 'all' : null)} />
                {a.name}
              </label>
            )}
            {a.mask ? ` ··${a.mask}` : ''}
            <small>
              {[a.institution_name ?? (a.source === 'manual' ? 'Manual account' : null), a.archived ? 'Archived' : null,
                a.also_in.length ? `Also in: ${a.also_in.join(', ')}` : null].filter(Boolean).join(' · ')}
            </small>
            {a.provisional && <small className="warn">Choose how this account belongs here</small>}
          </span>
          {!master && a.member && (
            <select aria-label={`${a.name} transactions`} value={a.provisional ? '' : a.use_filter ?? 'all'} onChange={(e) => setMember(a, e.target.value as UseFilter)}>
              {a.provisional && <option value="" disabled>Choose</option>}
              {(a.provisional ? a.conflict_with : (['all', 'business', 'personal'] as UseFilter[])).map((f) => (
                <option key={f} value={f}>{USE_FILTER_LABEL[f]}</option>
              ))}
            </select>
          )}
        </div>
      ))}
      {rows && rows.length === 0 && <p className="quiet">No accounts yet</p>}
      <h4>Preferences</h4>
      <div className="pref-row">
        <label htmlFor="pp-headline">Headline report</label>
        <select id="pp-headline" value={headline} onChange={(e) => setPref('headline', e.target.value)}>
          <option value="cash">Cash flow</option>
          <option value="pnl">Business P&amp;L</option>
        </select>
      </div>
      <div className="pref-row">
        <label htmlFor="pp-period">Default period</label>
        <select id="pp-period" value={prefs.period ?? 'latest'} onChange={(e) => setPref('period', e.target.value)}>
          {PERIOD_PREFS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>
      <span className="label">Dashboard tiles</span>
      {allTiles.map(([id, label]) => (
        <label key={id} className="check">
          <input type="checkbox" checked={shown.includes(id)} onChange={(e) => {
            const next = allTiles.map(([t]) => t).filter((t) => (t === id ? e.target.checked : shown.includes(t)));
            setPref('tiles', next.join(','));
          }} />
          {label}
        </label>
      ))}
      <div className="pref-row">
        <label htmlFor="pp-color">Colour</label>
        <select id="pp-color" value={prefs.color ?? ''} onChange={(e) => setPref('color', e.target.value || null)}>
          <option value="">Default</option>
          {PROFILE_COLORS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>
    </section>
  );
}

const PROFILE_COLORS: [string, string][] = [['#9f3d19', 'Rust'], ['#327360', 'Green'], ['#3b5f8a', 'Blue'], ['#6b4f8a', 'Purple'], ['#595e55', 'Grey']];

/** Add or edit an account you keep by hand (1C). It is never synced. */
function ManualAccountDialog({ ctx, account, onClose }: { ctx: Ctx; account: ManualAccount | null; onClose: () => void }) {
  const [name, setName] = useState(account?.name ?? '');
  const [kind, setKind] = useState<ManualAccountKind>(account?.kind ?? 'cash');
  const [currency, setCurrency] = useState(account?.currency_code ?? 'USD');
  const [opening, setOpening] = useState(account?.opening_balance_cents != null ? (account.opening_balance_cents / 100).toFixed(2) : '');
  const [openingDate, setOpeningDate] = useState(account?.opening_balance_date ?? isoDate(new Date()));
  const [use, setUse] = useState<AccountUse>(account?.default_use ?? 'ask');
  const save = async () => {
    const cents = opening.trim() === '' ? null : parseCents(opening);
    if (opening.trim() !== '' && cents == null) return ctx.toast(`Opening balance: ${AMOUNT_HELP}`);
    const input = { name, kind, currency_code: currency, opening_balance_cents: cents, opening_balance_date: cents == null ? null : openingDate, default_use: use };
    try {
      if (account) await fx.updateManualAccount(account.account_id, input);
      else await fx.addManualAccount(input);
      onClose();
      await ctx.refresh();
      ctx.toast(account ? 'Changes saved' : `Added ${name.trim()}`);
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };
  return (
    <Dialog title={account ? `Edit ${account.name}` : 'Add manual account'} onClose={onClose}>
      <label htmlFor="m-name">Name</label>
      <input id="m-name" value={name} onChange={(e) => setName(e.target.value)} />
      <label htmlFor="m-kind">Type</label>
      <select id="m-kind" value={kind} onChange={(e) => setKind(e.target.value as ManualAccountKind)}>
        {(['cash', 'bank', 'card'] as const).map((k) => <option key={k} value={k}>{MANUAL_KIND_LABEL[k]}</option>)}
      </select>
      {!account && (
        <>
          <label htmlFor="m-cur">Currency</label>
          <input id="m-cur" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
        </>
      )}
      <label htmlFor="m-open">Opening balance</label>
      <input id="m-open" inputMode="decimal" value={opening} placeholder="None" onChange={(e) => setOpening(e.target.value)} />
      {opening.trim() !== '' && (
        <>
          <label htmlFor="m-odate">Opening balance date</label>
          <input id="m-odate" type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} />
        </>
      )}
      <label htmlFor="m-use">New transactions</label>
      <select id="m-use" value={use} onChange={(e) => setUse(e.target.value as AccountUse)}>
        {(['business', 'personal', 'ask'] as const).map((u) => <option key={u} value={u}>{ACCOUNT_USE_LABEL[u]}</option>)}
      </select>
      <button className="btn primary wide" onClick={save}>{account ? 'Save changes' : 'Add account'}</button>
    </Dialog>
  );
}

/** Add an entry to a manual account (1C): income, a purchase, a deposit, a withdrawal or a transfer. */
function EntryDialog({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const [accounts, setAccounts] = useState<ManualAccount[] | null>(null);
  const [key] = useState(entryKey);
  const [account, setAccount] = useState('');
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [date, setDate] = useState(isoDate(new Date()));
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<number | null>(null);
  const [other, setOther] = useState('');
  const [use, setUse] = useState<Use | ''>('');
  const [note, setNote] = useState('');
  useEffect(() => {
    fx.manualAccounts().then((a) => {
      setAccounts(a);
      if (a[0]) setAccount(a[0].account_id);
    });
  }, []);
  if (accounts && accounts.length === 0) {
    return (
      <Dialog title="Add entry" onClose={onClose}>
        <p className="quiet">No manual accounts yet.</p>
        <button className="btn primary wide" onClick={() => { onClose(); ctx.go('banks'); }}>Add manual account</button>
      </Dialog>
    );
  }
  const save = async () => {
    const cents = parseCents(amount);
    if (cents == null) return ctx.toast(AMOUNT_HELP);
    if (cents <= 0) return ctx.toast('Amount must be more than 0.');
    try {
      await fx.addManualEntry({
        entry_key: key, account_id: account, date, amount_cents: cents, direction, description,
        category_id: other ? null : category, use: use || undefined, note: note || null, transfer_account_id: other || null,
      });
      onClose();
      await ctx.refresh();
      ctx.toast('Entry added');
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };
  return (
    <Dialog title="Add entry" onClose={onClose}>
      <label htmlFor="e-acct">Account</label>
      <select id="e-acct" value={account} onChange={(e) => setAccount(e.target.value)}>
        {accounts?.map((a) => <option key={a.account_id} value={a.account_id}>{a.name}</option>)}
      </select>
      <div className="tabs" role="tablist">
        {([['out', 'Money out'], ['in', 'Money in']] as const).map(([v, label]) => (
          <button key={v} role="tab" aria-selected={direction === v} className={direction === v ? 'on' : ''} onClick={() => setDirection(v)}>{label}</button>
        ))}
      </div>
      <label htmlFor="e-date">Date</label>
      <input id="e-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      <label htmlFor="e-amt">Amount</label>
      <input id="e-amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <label htmlFor="e-desc">Description</label>
      <input id="e-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
      <label htmlFor="e-other">{direction === 'out' ? 'Transfer to' : 'Transfer from'}</label>
      <select id="e-other" value={other} onChange={(e) => setOther(e.target.value)}>
        <option value="">Not a transfer</option>
        {accounts?.filter((a) => a.account_id !== account).map((a) => <option key={a.account_id} value={a.account_id}>{a.name}</option>)}
      </select>
      {!other && (
        <>
          <label htmlFor="e-cat">Category</label>
          <CategorySelect id="e-cat" categories={ctx.categories} value={category} onChange={setCategory} use={use || undefined} />
        </>
      )}
      <label htmlFor="e-use">Use</label>
      <select id="e-use" value={use} onChange={(e) => setUse(e.target.value as Use | '')}>
        <option value="">Account default</option>
        {(['business', 'personal', 'undecided'] as const).map((u) => <option key={u} value={u}>{USE_LABEL[u]}</option>)}
      </select>
      <label htmlFor="e-note">Note</label>
      <input id="e-note" value={note} onChange={(e) => setNote(e.target.value)} />
      <button className="btn primary wide" onClick={save}>Add entry</button>
    </Dialog>
  );
}

/** Correct the date, amount or description of an entry you added. */
function EntryEditDialog({ ctx, row, onClose }: { ctx: Ctx; row: TxnRow; onClose: () => void }) {
  const [direction, setDirection] = useState<'out' | 'in'>(row.amount_cents > 0 ? 'out' : 'in');
  const [date, setDate] = useState(row.date);
  const [amount, setAmount] = useState((Math.abs(row.amount_cents) / 100).toFixed(2));
  const [description, setDescription] = useState(row.description ?? '');
  const save = async () => {
    const cents = parseCents(amount);
    if (cents == null) return ctx.toast(AMOUNT_HELP);
    if (cents <= 0) return ctx.toast('Amount must be more than 0.');
    try {
      await fx.updateManualEntry(row.transaction_id, { date, amount_cents: cents, direction, description });
      onClose();
      await ctx.refresh();
      ctx.toast('Changes saved');
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };
  return (
    <Dialog title="Edit entry" onClose={onClose}>
      <div className="tabs" role="tablist">
        {([['out', 'Money out'], ['in', 'Money in']] as const).map(([v, label]) => (
          <button key={v} role="tab" aria-selected={direction === v} className={direction === v ? 'on' : ''} onClick={() => setDirection(v)}>{label}</button>
        ))}
      </div>
      <label htmlFor="x-date">Date</label>
      <input id="x-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      <label htmlFor="x-amt">Amount</label>
      <input id="x-amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <label htmlFor="x-desc">Description</label>
      <input id="x-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
      <button className="btn primary wide" onClick={save}>Save changes</button>
    </Dialog>
  );
}

/** Review past transactions for one account (1B.1): preview first, nothing changes until you confirm, and undoable. */
function UseReviewDialog({ ctx, account, onClose }: { ctx: Ctx; account: { account_id: string; label: string }; onClose: () => void }) {
  const [from, setFrom] = useState(ctx.period.from);
  const [to, setTo] = useState(ctx.period.to);
  const [target, setTarget] = useState<Use>('undecided');
  const [includeMine, setIncludeMine] = useState(false);
  const [preview, setPreview] = useState<UseReviewPreview | null>(null);
  const [history, setHistory] = useState<UseReview[]>([]);
  const [reload, setReload] = useState(0);
  const req = { account_id: account.account_id, from, to, target, includeMine };
  useEffect(() => {
    // A preview that arrives after the choices changed is dropped (audit A5).
    let live = true;
    setPreview(null);
    if (from <= to) fx.useReviewPreview(req).then((p) => live && setPreview(p));
    return () => { live = false; };
  }, [from, to, target, includeMine, ctx.version, reload]);
  useEffect(() => {
    fx.useReviews(account.account_id).then(setHistory);
  }, [account.account_id, ctx.version]);
  const apply = async () => {
    if (!preview) return;
    try {
      const r = await fx.applyUseReview({ ...req, token: preview.token });
      await ctx.refresh();
      ctx.toast({ text: `${r.changed} transaction${r.changed === 1 ? '' : 's'} set to ${USE_LABEL[target]}`, undo: async () => {
        await fx.undoUseReview(r.id);
        await ctx.refresh();
      } });
    } catch (e) {
      ctx.toast(errorText(e));
      setReload((n) => n + 1);
    }
  };
  const undo = async (id: number) => {
    try {
      const r = await fx.undoUseReview(id);
      await ctx.refresh();
      ctx.toast(`${r.restored} restored${r.kept ? ` · ${r.kept} you changed since left alone` : ''}`);
    } catch (e) {
      ctx.toast(errorText(e));
    }
  };
  return (
    <Dialog title={account.label} onClose={onClose}>
      <label htmlFor="ur-from">From</label>
      <input id="ur-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      <label htmlFor="ur-to">To</label>
      <input id="ur-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      <label htmlFor="ur-target">Set to</label>
      <select id="ur-target" value={target} onChange={(e) => setTarget(e.target.value as Use)}>
        {(['undecided', 'business', 'personal'] as const).map((u) => <option key={u} value={u}>{USE_LABEL[u]}</option>)}
      </select>
      <label className="check">
        <input type="checkbox" checked={includeMine} onChange={(e) => setIncludeMine(e.target.checked)} />
        Include ones I set myself
      </label>
      {preview && (
        <div className="box">
          {preview.groups.map((g) => (
            <div key={JSON.stringify([g.use, g.source, g.currency_state, g.currency_code])} className="line">
              <span>{USE_LABEL[g.use]} · {USE_SOURCE_LABEL[g.source] ?? g.source}<small>{g.count} transaction{g.count === 1 ? '' : 's'} · {moneyChecked(g.money_in_cents, g.currency_code, g.currency_state)} in · {moneyChecked(g.money_out_cents, g.currency_code, g.currency_state)} out</small></span>
              <strong>{g.will_change ? `${g.will_change} will change` : 'Left alone'}</strong>
            </div>
          ))}
          {preview.groups.length === 0 && <div className="line"><span className="quiet">No transactions in this range</span></div>}
        </div>
      )}
      <button className="btn primary wide" disabled={!preview?.will_change} onClick={apply}>
        Set {preview?.will_change ?? 0} to {USE_LABEL[target]}
      </button>
      {history.filter((h) => !h.undone_at).length > 0 && (
        <>
          <h3 className="sub">Earlier reviews</h3>
          {history.filter((h) => !h.undone_at).map((h) => (
            <div key={h.id} className="line">
              <span>{shortDate(h.date_from)} to {shortDate(h.date_to)} · {USE_LABEL[h.target]}<small>{h.rows_changed} changed · {syncedAt(h.applied_at)}</small></span>
              <button className="btn" onClick={() => undo(h.id)}>Undo</button>
            </div>
          ))}
        </>
      )}
    </Dialog>
  );
}

// ---- preferences ------------------------------------------------------------------------------

function PrefsDialog({ ctx, update, onClose }: { ctx: Ctx; update: UpdateState; onClose: () => void }) {
  const [prefs, setPrefs] = useState<{ checkUpdatesOnLaunch: boolean } | null>(null);
  const [version, setVersion] = useState('');
  const [confirmed, setConfirmed] = useState<TxnRow[]>([]);
  const [server, setServer] = useState<{ configured: boolean; serverUrl: string }>({ configured: true, serverUrl: '' });
  const [changingServer, setChangingServer] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const load = useCallback(() => fx.confirmedDuplicates().then(setConfirmed), []);
  useEffect(() => {
    fx.prefs().then(setPrefs);
    fx.appVersion().then(setVersion);
    fx.setupStatus().then(setServer);
    load();
  }, [load]);

  const status = (() => {
    switch (update.state) {
      case 'checking': return 'Checking for updates…';
      case 'none': return 'Up to date';
      case 'updated': return `Updated to ${update.version}`;
      case 'available': return `Version ${update.version} is available`;
      case 'error': return `Couldn’t check for updates: ${update.message}`;
      case 'unsupported': return 'Updates work in the installed app';
      default: return '';
    }
  })();

  return (
    <Dialog title="Preferences" onClose={onClose}>
      <h3>Updates</h3>
      {prefs && (
        <label className="check">
          <input type="checkbox" checked={prefs.checkUpdatesOnLaunch} onChange={async (e) => setPrefs(await fx.setPrefs({ checkUpdatesOnLaunch: e.target.checked }))} />
          Update on launch
        </label>
      )}
      <div className="flex">
        {update.state === 'available'
          ? <button className="btn primary" onClick={() => fx.installUpdate()}>Update to {update.version}</button>
          : <button className="btn" onClick={() => fx.checkForUpdate()}>Check for updates</button>}
        <small>{status}</small>
      </div>
      <small>Current version: {version}</small>
      {confirmed.length > 0 && (
        <>
          <h3 className="sub">Confirmed duplicates</h3>
          {confirmed.map((r) => (
            <button
              key={r.transaction_id}
              className="btn wide"
              onClick={() => {
                onClose();
                ctx.open(r);
              }}
            >
              {merchantName(r)} {signed(r.amount_cents, r.currency_code)} · {shortDate(r.date)}
            </button>
          ))}
        </>
      )}
      <h3 className="sub">Server</h3>
      {changingServer ? (
        <Setup initialUrl={server.serverUrl} onDone={() => { setChangingServer(false); fx.setupStatus().then(setServer); }} />
      ) : server.configured ? (
        <div className="flex">
          <small>{server.serverUrl}</small>
          <button className="btn" onClick={() => setChangingServer(true)}>Change server</button>
        </div>
      ) : (
        <div className="flex">
          <button className="btn" onClick={() => ctx.needServer(() => fx.setupStatus().then(setServer))}>Set up server</button>
          <small>Not set up</small>
        </div>
      )}
      <h3 className="sub">Backup</h3>
      <div className="flex">
        <button className="btn" onClick={() => setBackingUp(true)}>Back up books</button>
        <button className="btn" onClick={() => setRestoring(true)}>Restore from backup</button>
      </div>
      {backingUp && <BackupDialog ctx={ctx} onClose={() => setBackingUp(false)} />}
      {restoring && <RestoreDialog onClose={() => setRestoring(false)} />}
      <h3 className="sub">About</h3>
      <small>Foxrain {version} · Krowsingre Publishing</small>
    </Dialog>
  );
}

/** 2B.1: a backup file that only its password opens. */
function BackupDialog({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password !== again) return setError('The passwords don’t match.');
    setBusy(true);
    try {
      const path = await fx.saveBackup(password);
      if (path) {
        onClose();
        ctx.toast('Backup saved');
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="Back up books" onClose={onClose}>
      <form className="setup-form" onSubmit={save}>
        <label>
          Backup password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
        </label>
        <label>
          Confirm password
          <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} required />
        </label>
        <small>{LOST_PASSWORD_NOTE}</small>
        {error && <p className="error">{error}</p>}
        <button className="btn primary wide" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Choose where to save'}</button>
      </form>
    </Dialog>
  );
}

/** 2B.1: pick the file, enter its password, compare, then restore. */
function RestoreDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [preview, setPreview] = useState<Awaited<ReturnType<FoxrainBridge['backupPreview']>> | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const close = () => {
    fx.cancelBackup();
    onClose();
  };
  const choose = async () => {
    setError('');
    setPreview(null);
    const n = await fx.chooseBackup();
    if (n) setName(n);
  };
  const open = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy('Opening…');
    try {
      setPreview(await fx.backupPreview(password));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };
  const restore = async () => {
    setError('');
    setBusy('Restoring…');
    try {
      const r = await fx.restoreBackup();
      if (r.state === 'ready') window.location.reload();
      else setError(r.message ?? 'Your books couldn’t be opened after the restore.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };
  const range = (a: string | null, b: string | null) => (a && b ? `${shortDate(a)} to ${shortDate(b)}` : 'None');
  // Backups record ISO times; the books record SQLite's UTC text. Both show the same way.
  const when = (v: string) => syncedAt(v.includes('T') ? v.replace('T', ' ').replace(/(\.\d+)?Z$/, '') : v) ?? v;
  const rows: [string, (x: NonNullable<typeof preview>['current']) => string][] = [
    ['Dates', (x) => range(x.first_date, x.last_date)],
    ['Banks', (x) => (x.banks.length ? x.banks.join(', ') : 'None')],
    ['Accounts', (x) => String(x.accounts)],
    ['Transactions', (x) => String(x.transactions)],
    ['Rules', (x) => String(x.rules)],
    ['Last change', (x) => (x.last_change ? when(x.last_change) : 'None')],
  ];
  return (
    <Dialog title="Restore from backup" onClose={close} wide={!!preview}>
      <div className="flex">
        <button className="btn" onClick={choose} disabled={!!busy}>{name ? 'Choose another file' : 'Choose backup file'}</button>
        {name && <small>{name}</small>}
      </div>
      {name && !preview && (
        <form className="setup-form" onSubmit={open}>
          <label>
            Backup password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
          </label>
          <button className="btn primary wide" type="submit" disabled={!!busy}>{busy ?? 'Open backup'}</button>
        </form>
      )}
      {preview && (
        <>
          <table className="restore-compare">
            <thead><tr><th /><th>Backup</th><th>These books</th></tr></thead>
            <tbody>
              <tr><td>Made</td><td>{when(preview.backup.created_at)} · Foxrain {preview.backup.app_version}</td><td /></tr>
              {rows.map(([label, f]) => <tr key={label}><td>{label}</td><td>{f(preview.backup)}</td><td>{f(preview.current)}</td></tr>)}
            </tbody>
          </table>
          <small>{RESTORE_NOTE}</small>
          <button className="btn primary wide" onClick={restore} disabled={!!busy}>{busy ?? 'Restore'}</button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </Dialog>
  );
}
