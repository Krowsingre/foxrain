// Foxrain on iPhone: Ledger, Review, Reports, Rules and Banks, the transaction sheet
// and Preferences. Layout and behavior follow design/approved (Krowsingre Publishing).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Pressable, ScrollView, Share, Switch, Text, TextInput, View,
} from 'react-native';
import type {
  AccountSuggestion, AccountUse, AssessmentRow, BankRow, Category, CategoryKind, CurrencyGroup, DayTotals, DuplicateAction, Freshness,
  ManualAccount, ManualAccountKind, Pnl,
  RefundLink, Rule, RulePreview, TransferLink, TxnFilter, TxnRow, Use, UseReview, UseReviewPreview,
  CashFlow, Profile, ProfileAccountRow, ProfileBalance, ProfileContext, SplitChoice, SplitPreview, UseFilter, AskPrompt,
} from '../../shared/ledger';
import { USE_FILTER_LABEL, REMOVE_BANK_UNAVAILABLE, FLOW_LABELS, autoSortText, freshnessText, provisionalText, scopeSuggestion, type CategoryScope, type Flexibility, type FlowType, type HistoryItem } from '../../shared/ledger';
import {
  KIND_LABEL, SOURCE_LABEL, accountLabel, categoryColor, duplicateView, errorText, longDate, merchantName, money, monthLabel,
  provisionalLines, shortDate, signed, syncedAt, type Period,
  ACCOUNT_USE_LABEL, USE_LABEL, USE_SOURCE_LABEL, currencyStateLabel, openLines, referenceLine,
  MANUAL_KIND_LABEL, entryKey, AMOUNT_HELP, isoDate, moneyChecked, transferNote, parseCents, FLOW_SOURCE_LABEL, FLOW_TYPE_CHOICES, typeFits, typeUnconfirmedLine, historyItemText, incompleteHistoryLine, balanceLine, categoryChoices, categoryGroup, CATEGORY_GROUPS, FLEXIBILITY_LABEL, scopeQuestionText, headlineFor, pickTiles, balanceText, CASH_TILES, PNL_TILES, historyTileText, flowSigned, cashChangeText,
  RULE_CHANGED, RULE_CHANGED_AFTER_SAVE, ruleAlsoText,
} from '../../shared/format';
import { books } from './bank';
import { getAppToken, setAppToken } from './api';
import { Btn, C, Choice, Dot, P, Sheet, Spark, Tabs, Tile, s } from './ui';

export type Page = 'ledger' | 'review' | 'reports' | 'rules' | 'banks';
export type LedgerScope = { category?: number | 'none' | null; accountId?: string | null; itemId?: string | null; reportOnly?: boolean; search?: string };
type Toast = { text: string; undo?: () => Promise<void> };

export type Ctx = {
  /** The profile every figure is for (P3), its preferences (P4) and the list of profiles. */
  profile: ProfileContext;
  profiles: Profile[];
  prefs: Record<string, string>;
  switchProfile: (id: number) => void;
  reloadProfile: () => Promise<void>;
  period: Period;
  periodIds: { id: string; label: string }[];
  setPeriod: (id: string) => void;
  categories: Category[];
  version: number;
  review: Awaited<ReturnType<typeof books.reviewCounts>>;
  lastSync: string | null;
  refresh: () => Promise<void>;
  toast: (t: Toast | string) => void;
  open: (r: TxnRow) => void;
  go: (p: Page, scope?: LedgerScope) => void;
  scope: LedgerScope;
  setScope: (s: LedgerScope) => void;
  busy: string;
  run: (label: string, fn: () => Promise<void>) => Promise<void>;
  sync: () => Promise<void>;
  linkBank: () => Promise<void>;
};

const PAGE = 100;

// ---- shared pieces ---------------------------------------------------------------

export function PageHead({ ctx, title, sub, right }: { ctx: Ctx; title: string; sub: ReactNode; right?: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, marginTop: 14 }}>
      <View style={{ flex: 1 }}>
        <Text style={s.h1} accessibilityRole="header">{title}</Text>
        <Text style={[s.small, { marginTop: 4 }]}>{sub}</Text>
      </View>
      {right ?? <PeriodButton ctx={ctx} />}
    </View>
  );
}

function PeriodButton({ ctx }: { ctx: Ctx }) {
  const [open, setOpen] = useState(false);
  const short = /^\d{4}-\d{2}$/.test(ctx.period.id) ? shortMonth(ctx.period.id) : ctx.period.label;
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={`Period: ${ctx.period.label}`} onPress={() => setOpen(true)}
        style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 8, marginTop: 4 }}>
        <Text style={{ fontWeight: '600', fontSize: 13, color: C.ink }}>{short}</Text>
        <Text style={{ fontSize: 16, color: C.ink, marginTop: -6 }}>⌄</Text>
      </Pressable>
      <Sheet visible={open} title="Period" onClose={() => setOpen(false)}>
        {ctx.periodIds.map((p) => (
          <Pressable key={p.id} accessibilityRole="button" accessibilityState={{ selected: p.id === ctx.period.id }}
            onPress={() => { ctx.setPeriod(p.id); setOpen(false); }} style={s.option}>
            <Text style={[s.optionText, p.id === ctx.period.id && { color: C.rust, fontWeight: '600' }]}>{p.label}</Text>
            {p.id === ctx.period.id && <Text style={{ color: C.rust }}>✓</Text>}
          </Pressable>
        ))}
      </Sheet>
    </>
  );
}

const shortMonth = (ym: string) => `${monthLabel(ym).slice(0, 3)} ${ym.slice(0, 4)}`;

function usePnl(ctx: Ctx) {
  const [pnl, setPnl] = useState<Pnl | null>(null);
  const [days, setDays] = useState<DayTotals[]>([]);
  useEffect(() => {
    books.pnl(ctx.period.from, ctx.period.to).then(setPnl).catch(() => setPnl(null));
    books.daily(ctx.period.from, ctx.period.to).then(setDays).catch(() => setDays([]));
  }, [ctx.period.from, ctx.period.to, ctx.version]);
  return { pnl, days };
}

const headlineOf = (ctx: Ctx) => headlineFor(ctx.prefs, ctx.profiles.find((p) => p.id === ctx.profile.profile_id)?.template ?? null);

function useCashFlow(ctx: Ctx, on: boolean) {
  const [flow, setFlow] = useState<CashFlow | null>(null);
  const [balance, setBalance] = useState<ProfileBalance | null>(null);
  useEffect(() => {
    if (!on) return;
    books.cashFlow(ctx.period.from, ctx.period.to).then(setFlow).catch(() => setFlow(null));
    books.profileBalance().then(setBalance).catch(() => setBalance(null));
  }, [on, ctx.period.from, ctx.period.to, ctx.version]);
  return { flow, balance };
}

/** P4: cash flow tiles, for a profile that leads with cash flow. */
function CashSummary({ ctx, pnl }: { ctx: Ctx; pnl: Pnl | null }) {
  const { flow, balance } = useCashFlow(ctx, true);
  const value: Record<string, string> = {
    surplus: flow ? money(flow.operating_surplus_cents) : '—',
    income: flow ? money(flow.earned_income_cents) : '—',
    spending: flow ? money(flow.spending_cents) : '—',
    balance: balanceText(balance) || '—',
    coverage: pnl ? historyTileText(pnl) : '—',
  };
  const tiles = pickTiles(ctx.prefs, CASH_TILES);
  return (
    <View style={{ marginTop: 20, borderWidth: 1, borderColor: '#e1e2d9', backgroundColor: '#f8f7f1', borderRadius: 17, padding: 19, gap: 12 }}>
      {tiles.map(([id, name], i) => (
        <Pressable key={id} accessibilityRole="button" accessibilityLabel={`${name}, ${value[id]}`} onPress={() => ctx.go('reports')}
          style={[{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }, i > 0 && { borderTopWidth: 1, borderTopColor: '#dedfd5', paddingTop: 12 }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            <Text style={{ fontSize: 13, fontWeight: '500', color: '#595e55' }}>{name}</Text>
            {i === 0 && !!flow?.at_risk.count && <Text style={s.warn}>Provisional</Text>}
          </View>
          <Text style={[s.num, { fontSize: i === 0 ? 24 : 15, fontWeight: '600', color: C.ink, flexShrink: 1, textAlign: 'right' }]}>{value[id]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Summary({ ctx, pnl, days }: { ctx: Ctx; pnl: Pnl | null; days: DayTotals[] }) {
  if (headlineOf(ctx) === 'cash') return <CashSummary ctx={ctx} pnl={pnl} />;
  const shown = new Set(pickTiles(ctx.prefs, PNL_TILES).map(([id]) => id));
  const provisional = !!pnl?.provisional;
  const { from, to } = ctx.period;
  return (
    <View style={{ marginTop: 20, borderWidth: 1, borderColor: '#e1e2d9', backgroundColor: '#f8f7f1', borderRadius: 17, padding: 19 }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
        <View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            <Dot color={C.green} />
            <Text style={{ fontSize: 13, fontWeight: '500', color: '#595e55' }}>Business net profit</Text>
            {provisional && <Text style={s.warn}>Provisional</Text>}
          </View>
          <Text style={[s.num, { fontSize: 32, fontWeight: '600', letterSpacing: -1, marginTop: 8, color: C.ink }]}>
            {pnl ? money(pnl.net_cents) : '—'}
          </Text>
        </View>
        <Spark days={days} from={from} to={to} pick={(d) => d.income_cents - d.expense_cents} color={C.green} id="n" width={116} height={40} label="Net profit over the period" />
      </View>
      <View style={{ height: 1, backgroundColor: '#dedfd5', marginVertical: 16 }} />
      <View style={{ flexDirection: 'row' }}>
        {([
          ['income', 'Business income', pnl?.income_cents, C.green],
          ['expenses', 'Business expenses', pnl?.expense_cents, '#c66232'],
        ] as const).filter(([id]) => shown.has(id)).map(([, ...rest]) => rest).map(([label, v, color], i) => (
          <View key={label as string} style={{ flex: 1, paddingLeft: i ? 18 : 0, borderLeftWidth: i ? 1 : 0, borderLeftColor: '#dedfd5' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              <Dot color={color as string} />
              <Text style={{ fontSize: 13, fontWeight: '500', color: '#595e55' }}>{label as string}</Text>
            </View>
            <Text style={[s.num, { fontSize: 18, fontWeight: '600', marginTop: 6, color: C.ink }]}>{v == null ? '—' : money(v as number)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function TxnItem({ row, ctx, cats }: { row: TxnRow; ctx: Ctx; cats: Map<number, Category> }) {
  const name = merchantName(row);
  const cat = row.category_id != null ? cats.get(row.category_id) : null;
  const badge = duplicateView(row)?.badge;
  const status = badge
    ? badge
    : row.pending ? 'Pending' : row.use !== 'business' ? `${cat?.name ?? 'Uncategorized'} · ${USE_LABEL[row.use]}` : cat?.name ?? 'Uncategorized';
  const income = -row.amount_cents > 0;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${name}, ${signed(row.amount_cents, row.currency_code)}, ${shortDate(row.date)}, ${status}`}
      onPress={() => ctx.open(row)}
      style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 69, paddingVertical: 12, borderTopWidth: 1, borderTopColor: C.line }, pressed && { backgroundColor: '#f6f5ef' }]}>
      <Tile name={name} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 16, fontWeight: '600', color: C.ink }} numberOfLines={1}>{name}</Text>
        <Text style={[s.small, { marginTop: 2 }, (!cat && row.use === 'business' && !row.pending) || row.use === 'undecided' || badge ? { color: C.warnText } : null]} numberOfLines={1}>
          {shortDate(row.date)} · {status}
        </Text>
      </View>
      <Text style={[s.num, { fontSize: 15, fontWeight: '600', color: income ? C.green : C.ink }]}>{signed(row.amount_cents, row.currency_code)}</Text>
    </Pressable>
  );
}

/** Paged transaction list with a total count. */
function useTxns(ctx: Ctx, filter: TxnFilter) {
  const [rows, setRows] = useState<TxnRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const key = JSON.stringify(filter);
  useEffect(() => setLimit(PAGE), [key]);
  useEffect(() => {
    let live = true;
    Promise.all([books.transactions({ ...filter, limit }), books.count(filter)])
      .then(([r, n]) => { if (live) { setRows(r); setTotal(n); } })
      .catch((e) => { if (live) { setRows([]); ctx.toast(errorText(e)); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, limit, ctx.version]);
  return { rows, total, more: () => setLimit((l) => l + PAGE) };
}

function TxnList({ ctx, filter, header, empty }: { ctx: Ctx; filter: TxnFilter; header: ReactNode; empty: ReactNode }) {
  const { rows, total, more } = useTxns(ctx, filter);
  const cats = useMemo(() => new Map(ctx.categories.map((c) => [c.id, c])), [ctx.categories]);
  return (
    <FlatList
      data={rows ?? []}
      keyExtractor={(r) => r.transaction_id}
      renderItem={({ item }) => <TxnItem row={item} ctx={ctx} cats={cats} />}
      ListHeaderComponent={<>{header}</>}
      ListEmptyComponent={rows == null ? <ActivityIndicator style={{ marginTop: 40 }} /> : <View style={{ paddingVertical: 40, alignItems: 'center' }}>{empty}</View>}
      ListFooterComponent={
        rows && rows.length > 0 ? (
          <View style={{ alignItems: 'center', gap: 10, paddingVertical: 18, borderTopWidth: 1, borderTopColor: C.line }}>
            <P small>Showing {rows.length.toLocaleString()} of {total.toLocaleString()}</P>
            {rows.length < total && <Btn label="Show more" onPress={more} />}
          </View>
        ) : undefined
      }
      contentContainerStyle={{ paddingHorizontal: 19, paddingBottom: 24 }}
      keyboardShouldPersistTaps="handled"
    />
  );
}

// ---- Ledger ---------------------------------------------------------------------

export function LedgerPage({ ctx }: { ctx: Ctx }) {
  const [use, setUse] = useState<'all' | 'business' | 'personal'>('all');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [adding, setAdding] = useState(false);
  const { pnl, days } = usePnl(ctx);
  const [fresh, setFresh] = useState<Freshness | null>(null);
  useEffect(() => { books.freshness().then(setFresh).catch(() => setFresh(null)); }, [ctx.version]);
  const scope = ctx.scope;
  const filter: TxnFilter = {
    from: ctx.period.from, to: ctx.period.to, use: use === 'all' ? null : use, showDuplicates,
    category: scope.category ?? null, accountId: scope.accountId ?? null, itemId: scope.itemId ?? null,
    reportOnly: scope.reportOnly, search: scope.search || undefined,
  };
  const narrowed = scope.category != null || scope.accountId || scope.itemId || scope.reportOnly || scope.search;
  const catName = scope.category === 'none' ? 'Uncategorized' : ctx.categories.find((c) => c.id === scope.category)?.name;
  const chips = [
    scope.search && `“${scope.search}”`,
    catName,
    scope.reportOnly && 'In profit and loss',
    scope.itemId && 'One bank',
    scope.accountId && 'One account',
  ].filter(Boolean) as string[];

  const header = (
    <>
      <PageHead ctx={ctx} title="Transactions" sub={ctx.profile.kind === 'master' ? 'All accounts' : ctx.profile.name} />
      {fresh && <Btn kind="link" label={freshnessText(fresh)} onPress={() => ctx.go('banks')} style={{ alignSelf: 'flex-start' }} />}
      <Btn icon="add" label="Add entry" onPress={() => setAdding(true)} style={{ alignSelf: 'flex-start', marginTop: 8 }} />
      <Summary ctx={ctx} pnl={pnl} days={days} />
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 18, marginBottom: 10 }}>
        <Tabs items={[{ id: 'all', label: 'All' }, { id: 'business', label: 'Business' }, { id: 'personal', label: 'Personal' }]} value={use} onChange={setUse} />
        <Btn kind="icon" icon="filter" onPress={() => setFiltersOpen(true)} a11y={narrowed ? 'Filters, on' : 'Filters'} style={narrowed ? { borderColor: C.rust } : null} />
      </View>
      {chips.length > 0 && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
          {chips.map((c) => <Text key={c} style={{ backgroundColor: '#eeeee6', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4, fontSize: 13, overflow: 'hidden' }}>{c}</Text>)}
          <Btn kind="link" label="Clear filters" onPress={() => ctx.setScope({})} />
        </View>
      )}
    </>
  );

  return (
    <>
      <TxnList
        ctx={ctx}
        filter={filter}
        header={header}
        empty={
          narrowed ? <P quiet>No transactions match these filters.</P> : (
            <View style={{ alignItems: 'center', gap: 12 }}>
              <P quiet>{ctx.profile.kind === 'custom' ? 'No transactions in this profile for this period' : `No transactions in ${ctx.period.label}.`}</P>
              <Btn kind="primary" icon="add" label="Link bank" onPress={ctx.linkBank} />
              <Btn icon="add" label="Add manual account" onPress={() => ctx.go('banks')} />
            </View>
          )
        }
      />
      <EntrySheet ctx={ctx} open={adding} onClose={() => setAdding(false)} />
      <FiltersSheet ctx={ctx} open={filtersOpen} onClose={() => setFiltersOpen(false)} showDuplicates={showDuplicates} setShowDuplicates={setShowDuplicates} />
    </>
  );
}

function FiltersSheet({ ctx, open, onClose, showDuplicates, setShowDuplicates }: {
  ctx: Ctx; open: boolean; onClose: () => void; showDuplicates: boolean; setShowDuplicates: (b: boolean) => void;
}) {
  const [search, setSearch] = useState(ctx.scope.search ?? '');
  const [banks, setBanks] = useState<BankRow[]>([]);
  const [manual, setManual] = useState<ManualAccount[]>([]);
  useEffect(() => {
    if (open) {
      setSearch(ctx.scope.search ?? '');
      books.banks().then(setBanks).catch(() => setBanks([]));
      books.manualAccounts().then(setManual).catch(() => setManual([]));
    }
  }, [open, ctx.scope.search]);
  const accountOptions: { value: string; label: string; group?: string }[] = [{ value: '', label: 'All accounts' }];
  for (const b of banks) for (const a of b.account_list) accountOptions.push({ value: a.account_id, label: accountLabel({ account_name: a.name, account_mask: a.mask }), group: b.institution_name ?? 'Bank' });
  for (const a of manual) accountOptions.push({ value: a.account_id, label: a.name, group: 'Manual accounts' });
  return (
    <Sheet visible={open} title="Filters" onClose={onClose}>
      <Text style={s.label}>Search</Text>
      <TextInput style={s.input} value={search} onChangeText={setSearch} placeholder="Search transactions" placeholderTextColor={C.muted}
        returnKeyType="search" onSubmitEditing={() => ctx.setScope({ ...ctx.scope, search })} autoCorrect={false} accessibilityLabel="Search transactions" />
      <Choice
        label="Category"
        value={ctx.scope.category ?? null}
        options={[{ value: null, label: 'All categories' }, { value: 'none', label: 'Uncategorized' }, ...categoryOptions(ctx.categories)] as { value: number | 'none' | null; label: string; group?: string }[]}
        onChange={(v) => ctx.setScope({ ...ctx.scope, search, category: v })}
      />
      <Choice label="Account" value={ctx.scope.accountId ?? ''} options={accountOptions}
        onChange={(v) => ctx.setScope({ ...ctx.scope, search, accountId: v || null, itemId: null })} />
      <View style={[s.line, { marginTop: 10 }]}>
        <P>Show duplicates</P>
        <Switch value={showDuplicates} onValueChange={setShowDuplicates} accessibilityLabel="Show duplicates" />
      </View>
      <Btn kind="primary" label="Done" style={{ marginTop: 18 }} onPress={() => { ctx.setScope({ ...ctx.scope, search }); onClose(); }} />
      <Btn label="Clear filters" style={{ marginTop: 10 }} onPress={() => { ctx.setScope({}); setShowDuplicates(false); onClose(); }} />
    </Sheet>
  );
}

/** F4: with a use, only categories that fit it; archived ones only when already set. Without one (filters), every category. */
const categoryOptions = (cats: Category[], use?: Use, current?: number | null) =>
  (use === undefined && current === undefined ? cats : categoryChoices(cats, use, current))
    .map((c) => ({ value: c.id, label: `${c.name}${c.archived ? ' (archived)' : ''}`, group: categoryGroup(c) }));

// ---- Review ---------------------------------------------------------------------

export function ReviewPage({ ctx }: { ctx: Ctx }) {
  const [tab, setTab] = useState<'all' | 'uncategorized' | 'duplicates' | 'decision' | 'transfers' | 'refunds' | 'currency' | 'type' | 'scope' | 'history'>('all');
  const [confirmingCurrency, setConfirmingCurrency] = useState(false);
  const [legacy, setLegacy] = useState<TxnRow[]>([]);
  const [pairing, setPairing] = useState<TxnRow | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [checking, setChecking] = useState<HistoryItem | null>(null);
  useEffect(() => {
    books.legacyDecisions().then(setLegacy).catch(() => setLegacy([]));
    books.historyItems().then(setHistory).catch(() => setHistory([]));
  }, [ctx.version]);
  const r = ctx.review;
  const header = (
    <>
      <PageHead ctx={ctx} title="Review" sub={r.total ? `${r.total} ${r.total === 1 ? 'item' : 'items'} to review` : 'Nothing to review'} />
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 18, marginBottom: 10, gap: 8 }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <Tabs
            items={[
              { id: 'all', label: 'All', count: r.total }, { id: 'uncategorized', label: 'Uncategorized', count: r.uncategorized },
              { id: 'duplicates', label: 'Duplicates', count: r.duplicates }, { id: 'decision', label: 'Needs a decision', count: r.decision },
              { id: 'transfers', label: 'Transfers', count: r.transfers }, { id: 'refunds', label: 'Refunds', count: r.refunds },
              { id: 'currency', label: 'Currency', count: r.currency },
              { id: 'type', label: 'Type', count: r.type },
              { id: 'scope', label: 'Category use', count: r.scope },
              { id: 'history', label: 'History', count: history.length },
            ]}
            value={tab}
            onChange={setTab}
          />
        </ScrollView>
      </View>
      <Btn label="Auto sort" onPress={() => ctx.run('Sorting', async () => {
        ctx.toast(autoSortText(await books.autoSort()));
      })} style={{ marginBottom: 12 }} />
      {tab === 'duplicates' && legacy.length > 0 && (
        <View style={[s.box, { marginBottom: 12 }]}>
          <Text style={[s.h3, { paddingTop: 14 }]}>Decisions from before 0.9</Text>
          <P small>Confirm each to attach it to a specific pair.</P>
          {legacy.map((l) => (
            <View key={l.transaction_id} style={[s.line, s.lineSep]}>
              <View style={{ flex: 1 }}>
                <P>{merchantName(l)} {signed(l.amount_cents, l.currency_code)}</P>
                <P small>{shortDate(l.date)} · {l.duplicate_status === 'legacy_both_real' ? 'You kept both' : 'You confirmed a copy'}</P>
              </View>
              <Btn label="Confirm" onPress={() => setPairing(l)} />
            </View>
          ))}
        </View>
      )}
    </>
  );
  if (tab === 'history') {
    return (
      <ScrollView contentContainerStyle={{ paddingHorizontal: 19, paddingBottom: 30 }}>
        {header}
        {history.length === 0 ? <P quiet>No history to check.</P> : (
          <View style={s.box}>
            {history.map((h, i) => (
              <View key={`${h.ledger_account_id}-${h.from_date}-${h.state}`} style={[s.line, i > 0 && s.lineSep]}>
                <View style={{ flex: 1 }}>
                  <P>{h.institution_name ?? 'Manual'} · {h.account_name}{h.account_mask ? ` · ${h.account_mask}` : ''}</P>
                  <P small>{historyItemText(h)}</P>
                </View>
                <Btn label="Check" onPress={() => setChecking(h)} a11y="Check against my statement" />
              </View>
            ))}
          </View>
        )}
        <StatementSheet ctx={ctx} item={checking} onClose={() => setChecking(null)} />
      </ScrollView>
    );
  }
  if (tab === 'transfers' || tab === 'refunds') {
    return (
      <ScrollView contentContainerStyle={{ paddingHorizontal: 19, paddingBottom: 30 }}>
        {header}
        {tab === 'transfers' ? <TransferList ctx={ctx} /> : <RefundList ctx={ctx} />}
      </ScrollView>
    );
  }
  return (
    <>
      <TxnList
        ctx={ctx}
        filter={{ from: ctx.period.from, to: ctx.period.to, review: tab }}
        header={<>{header}{tab === 'currency' && <Btn label="Confirm currency" onPress={() => setConfirmingCurrency(true)} style={{ marginBottom: 12 }} />}</>}
        empty={<P quiet>Nothing to review in {ctx.period.label}.</P>}
      />
      <LegacySheet ctx={ctx} row={pairing} onClose={() => setPairing(null)} />
      <CurrencySheet ctx={ctx} open={confirmingCurrency} onClose={() => setConfirmingCurrency(false)} />
    </>
  );
}

/** Confirming a legacy decision: pick the current possible counterpart, or none (1A.3). */
function LegacySheet({ ctx, row, onClose }: { ctx: Ctx; row: TxnRow | null; onClose: () => void }) {
  const [candidates, setCandidates] = useState<TxnRow[] | null>(null);
  useEffect(() => {
    setCandidates(null);
    if (row) books.duplicateCandidates(row.transaction_id).then(setCandidates).catch(() => setCandidates([]));
  }, [row]);
  if (!row) return null;
  const confirm = (other: string | null) => ctx.run('', async () => {
    await books.confirmLegacyDecision(row.transaction_id, other);
    onClose();
    await ctx.refresh();
    ctx.toast('Decision confirmed');
  });
  return (
    <Sheet visible title={`${merchantName(row)} ${signed(row.amount_cents, row.currency_code)}`} onClose={onClose}>
      <P small>{longDate(row.date)} · {accountLabel(row)}</P>
      <P quiet style={{ marginTop: 14 }}>{row.duplicate_status === 'legacy_both_real' ? 'You kept both.' : 'You confirmed this is a copy.'} Pair it with:</P>
      {candidates?.map((c) => (
        <Btn key={c.transaction_id} label={`${merchantName(c)} ${signed(c.amount_cents, c.currency_code)} · ${shortDate(c.date)} · ${accountLabel(c)}`} style={{ marginTop: 8 }} onPress={() => confirm(c.transaction_id)} />
      ))}
      {candidates && candidates.length === 0 && <P small style={{ marginTop: 8 }}>No matching transaction today.</P>}
      {candidates && <Btn label="Confirm without a pair" style={{ marginTop: 10 }} onPress={() => confirm(null)} />}
    </Sheet>
  );
}

/** Open transfer suggestions (1B.2). Nothing is paired until you confirm. */
function TransferList({ ctx }: { ctx: Ctx }) {
  const [links, setLinks] = useState<TransferLink[] | null>(null);
  useEffect(() => { books.transferLinks({ from: ctx.period.from, to: ctx.period.to }).then(setLinks).catch(() => setLinks([])); }, [ctx.version, ctx.period.from, ctx.period.to]);
  const decide = (id: number, a: 'confirm' | 'reject') => ctx.run('', async () => {
    await books.decideTransfer(id, a);
    ctx.toast(a === 'confirm' ? 'Marked as a transfer' : 'Not a transfer');
  });
  if (!links) return <ActivityIndicator style={{ marginTop: 20 }} />;
  if (links.length === 0) return <P quiet>No possible transfers.</P>;
  return (
    <View style={s.box}>
      {links.map((l, i) => (
        <View key={l.id} style={[{ paddingVertical: 14, gap: 8 }, i > 0 && s.lineSep]}>
          <P>{merchantName(l.out)} {signed(l.out.amount_cents, l.out.currency_code)}{l.in ? ` → ${merchantName(l.in)} ${signed(l.in.amount_cents, l.in.currency_code)}` : ''}</P>
          <P small>
            {shortDate(l.out.date)} {accountLabel(l.out)}{l.in ? ` → ${shortDate(l.in.date)} ${accountLabel(l.in)}` : ''}
            {transferNote(l) ? ` · ${transferNote(l)}` : ''}
          </P>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {l.in && <Btn label="Transfer" style={{ flex: 1 }} onPress={() => decide(l.id, 'confirm')} />}
            <Btn label="Not a transfer" style={{ flex: 1 }} onPress={() => decide(l.id, 'reject')} />
          </View>
        </View>
      ))}
    </View>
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
  useEffect(() => { books.refundLinks({ from: ctx.period.from, to: ctx.period.to }).then(setLinks).catch(() => setLinks([])); }, [ctx.version, ctx.period.from, ctx.period.to]);
  const decide = (id: number, a: 'confirm' | 'reject') => ctx.run('', async () => {
    await books.decideRefund(id, a);
    ctx.toast(a === 'confirm' ? 'Marked as a refund' : 'Not a refund');
  });
  if (!links) return <ActivityIndicator style={{ marginTop: 20 }} />;
  if (links.length === 0) return <P quiet>No possible refunds.</P>;
  return (
    <View style={s.box}>
      {links.map((l, i) => (
        <View key={l.id} style={[{ paddingVertical: 14, gap: 8 }, i > 0 && s.lineSep]}>
          <P>{merchantName(l.refund)} {signed(l.refund.amount_cents, l.refund.currency_code)}{l.purchase ? ` · refund of ${signed(l.purchase.amount_cents, l.purchase.currency_code)} on ${shortDate(l.purchase.date)}${l.purchase_category ? ` (${l.purchase_category})` : ''}` : ''}</P>
          <P small>
            {shortDate(l.refund.date)} · {accountLabel(l.refund)}{l.reason ? ` · ${REFUND_REASON[l.reason]}` : ''}{l.later_month ? ` · Reduces ${monthLabel(l.later_month)}` : ''}
          </P>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {l.purchase
              ? <Btn label="Refund" style={{ flex: 1 }} onPress={() => decide(l.id, 'confirm')} />
              : <Btn label="Open" style={{ flex: 1 }} onPress={() => ctx.open(l.refund)} />}
            <Btn label="Not a refund" style={{ flex: 1 }} onPress={() => decide(l.id, 'reject')} />
          </View>
        </View>
      ))}
    </View>
  );
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Confirm currency for an account and date range (1B.5). */
/** F2: "Check against my statement": four figures from the statement, and the count if it shows one. */
function StatementSheet({ ctx, item, onClose }: { ctx: Ctx; item: HistoryItem | null; onClose: () => void }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [f, setF] = useState({ opening: '', closing: '', in: '', out: '', count: '' });
  const [diffs, setDiffs] = useState<string[]>([]);
  useEffect(() => {
    if (!item) return;
    setFrom(item.from_date ?? '');
    setTo(item.to_date);
    setF({ opening: '', closing: '', in: '', out: '', count: '' });
    setDiffs([]);
  }, [item]);
  if (!item) return null;
  const field = (k: keyof typeof f, label: string, numeric = false) => (
    <>
      <Text style={s.label}>{label}</Text>
      <TextInput style={s.input} value={f[k]} onChangeText={(v) => setF({ ...f, [k]: v })} keyboardType={numeric ? 'number-pad' : 'decimal-pad'} accessibilityLabel={label} />
    </>
  );
  const check = () => ctx.run('', async () => {
    const [opening, closing, moneyIn, moneyOut] = [f.opening, f.closing, f.in, f.out].map(parseCents);
    if ([opening, closing, moneyIn, moneyOut].some((v) => v == null)) throw new Error(AMOUNT_HELP);
    const count = f.count.trim() ? Number(f.count) : null;
    if (count != null && !Number.isInteger(count)) throw new Error('Enter the number of transactions as a whole number.');
    const r = await books.checkStatement({ ledger_account_id: item.ledger_account_id, from, to, opening_cents: opening!, closing_cents: closing!,
      money_in_cents: moneyIn!, money_out_cents: moneyOut!, count });
    if (r.matched) {
      onClose();
      await ctx.refresh();
      ctx.toast('Statement matches');
    } else setDiffs(r.differences);
  });
  return (
    <Sheet visible title="Check against my statement" onClose={onClose}>
      <P small>{item.institution_name ?? 'Manual'} · {item.account_name}{item.account_mask ? ` · ${item.account_mask}` : ''}</P>
      <Text style={s.label}>From</Text>
      <TextInput style={s.input} value={from} onChangeText={setFrom} placeholder="YYYY-MM-DD" autoCorrect={false} />
      <Text style={s.label}>To</Text>
      <TextInput style={s.input} value={to} onChangeText={setTo} placeholder="YYYY-MM-DD" autoCorrect={false} />
      {field('opening', 'Opening balance')}
      {field('closing', 'Closing balance')}
      {field('in', 'Total money in')}
      {field('out', 'Total money out')}
      {field('count', 'Number of transactions (optional)', true)}
      {diffs.map((d) => <P key={d} small style={{ marginTop: 8 }}>{d}</P>)}
      <Btn kind="primary" label="Check" onPress={check} style={{ marginTop: 14 }} />
    </Sheet>
  );
}

function CurrencySheet({ ctx, open, onClose }: { ctx: Ctx; open: boolean; onClose: () => void }) {
  const [accounts, setAccounts] = useState<Awaited<ReturnType<typeof books.allAccounts>>>([]);
  const [account, setAccount] = useState('');
  const [from, setFrom] = useState(ctx.period.from);
  const [to, setTo] = useState(ctx.period.to);
  const [code, setCode] = useState('USD');
  const [preview, setPreview] = useState<{ groups: CurrencyGroup[]; will_change: number; token: string } | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!open) return;
    books.allAccounts().then((a) => { setAccounts(a); setAccount((x) => x || a[0]?.account_id || ''); }).catch(() => setAccounts([]));
  }, [open]);
  useEffect(() => {
    // A preview that arrives after the choices changed is dropped (audit A5).
    let live = true;
    setPreview(null);
    if (open && account && DATE.test(from) && DATE.test(to) && from <= to)
      books.currencyPreview({ account_id: account, from, to }).then((p) => live && setPreview(p)).catch(() => live && setPreview(null));
    return () => { live = false; };
  }, [open, account, from, to, reload]);
  if (!open) return null;
  const confirm = () => ctx.run('', async () => {
    if (!preview) return;
    const n = await books.confirmCurrency({ account_id: account, from, to, code, token: preview.token }).catch((e) => { setReload((x) => x + 1); throw e; });
    onClose();
    ctx.toast(`${n} ${n === 1 ? 'transaction' : 'transactions'} confirmed as ${code.toUpperCase()}`);
  });
  return (
    <Sheet visible title="Confirm currency" onClose={onClose}>
      <Choice label="Account" value={account} onChange={setAccount}
        options={accounts.map((a) => ({ value: a.account_id, label: `${a.institution_name ?? 'Bank'} · ${a.name}${a.mask ? ` · ${a.mask}` : ''}` }))} />
      <Text style={s.label}>From</Text>
      <TextInput style={s.input} value={from} onChangeText={setFrom} placeholder="YYYY-MM-DD" autoCorrect={false} />
      <Text style={s.label}>To</Text>
      <TextInput style={s.input} value={to} onChangeText={setTo} placeholder="YYYY-MM-DD" autoCorrect={false} />
      {preview?.groups.map((g) => (
        <P key={`${g.state}-${g.code}`} small style={{ marginTop: 8 }}>
          {currencyStateLabel(g.state, g.code)}: {g.count} · {moneyChecked(g.money_in_cents, g.code, g.state)} in · {moneyChecked(g.money_out_cents, g.code, g.state)} out · {g.will_change ? `${g.will_change} will change` : 'Left alone'}
        </P>
      ))}
      {preview && preview.groups.length === 0 && <P small style={{ marginTop: 8 }}>No transactions in this range.</P>}
      <Text style={s.label}>Currency</Text>
      <TextInput style={s.input} value={code} maxLength={3} autoCapitalize="characters" onChangeText={(v) => setCode(v.toUpperCase())} />
      <Btn kind="primary" label={`Confirm ${preview?.will_change ?? 0} as ${code || '…'}`} disabled={!preview?.will_change} onPress={confirm} style={{ marginTop: 14 }} />
    </Sheet>
  );
}

/** Shown once, on the first open after the 1B upgrade. */
export function AssessmentSheet({ rows, onClose }: { rows: AssessmentRow[]; onClose: () => void }) {
  if (rows.length === 0) return null;
  return (
    <Sheet visible title="Currency check" onClose={onClose}>
      <P quiet>These transactions don’t count in totals until their currency is checked. The next sync checks linked banks. For other banks, use Review › Currency › Confirm currency.</P>
      {rows.map((r) => (
        <View key={`${r.year}-${r.item_id}`} style={[s.line, s.lineSep]}>
          <View style={{ flex: 1 }}>
            <P>{r.year} · {r.institution_name ?? 'Bank'}</P>
            <P small>{r.rows} {r.rows === 1 ? 'transaction' : 'transactions'} · {r.linked ? 'Linked' : 'Not linked'}</P>
          </View>
          <P small>{money(r.income_cents)} income · {money(r.expense_cents)} expenses</P>
        </View>
      ))}
      <Btn kind="primary" label="OK" onPress={onClose} style={{ marginTop: 14 }} />
    </Sheet>
  );
}

// ---- Reports --------------------------------------------------------------------

function CashFlowView({ ctx, pnl }: { ctx: Ctx; pnl: Pnl | null }) {
  const { flow: f, balance } = useCashFlow(ctx, true);
  if (!f) return <ActivityIndicator style={{ marginTop: 30 }} />;
  const empty = [f.earned_income_cents, f.refunds_cents, f.spending_cents, f.interest_fees_cents, f.debt_principal_cents, f.financing_in_cents,
    f.moved_in_cents, f.moved_out_cents, f.cash_change_cents ?? 0, f.at_risk.count, f.paid_from_outside_cents].every((v) => v === 0);
  if (empty) return <P quiet style={{ marginTop: 24 }}>No transactions in this profile for this period</P>;
  const line = (label: string, value: string, bold = false) => (
    <View key={label} style={[s.line, s.lineSep]}>
      <P style={[{ flex: 1 }, bold && { fontWeight: '600' }]}>{label}</P>
      <Text style={[s.num, { fontWeight: '600', fontSize: 15, color: C.ink }]}>{value}</Text>
    </View>
  );
  return (
    <>
      {f.at_risk.count > 0 && (
        <View style={s.box}>
          <Text style={[s.h3, { paddingTop: 14 }]}>Provisional</Text>
          {line('Income at risk', money(f.at_risk.money_in_cents))}
          {line('Spending at risk', money(f.at_risk.money_out_cents))}
          <P small quiet style={{ paddingVertical: 10 }}>{f.at_risk.count} {f.at_risk.count === 1 ? 'transaction' : 'transactions'} not counted until reviewed</P>
        </View>
      )}
      <View style={s.box}>
        <Text style={[s.h3, { paddingTop: 14 }]}>Operating surplus</Text>
        {line('Earned income', flowSigned(f.earned_income_cents))}
        {line('Refunds', flowSigned(f.refunds_cents))}
        {line('Spending', flowSigned(-f.spending_cents))}
        {line('Interest and fees', flowSigned(-f.interest_fees_cents))}
        {line('Loan principal paid', flowSigned(-f.debt_principal_cents))}
        {line('Operating surplus', flowSigned(f.operating_surplus_cents), true)}
        {f.type_unconfirmed.count > 0 && <P small quiet style={{ paddingVertical: 10 }}>If uncertain income is a loan: {flowSigned(f.operating_surplus_lower_cents)}</P>}
      </View>
      <View style={s.box}>
        <Text style={[s.h3, { paddingTop: 14 }]}>Other money movements</Text>
        {line('Loans and credit received', money(f.financing_in_cents))}
        {line('Moved in', money(f.moved_in_cents))}
        {line('Moved out', money(f.moved_out_cents))}
        {f.paid_from_outside_cents > 0 && line('Paid from outside this profile', money(f.paid_from_outside_cents))}
        {line('Cash change', cashChangeText(f.cash_change_cents), true)}
        {line('Balance', balanceText(balance))}
      </View>
      {f.not_usd > 0 && <P small quiet style={{ marginTop: 10 }}>{f.not_usd} {f.not_usd === 1 ? 'transaction is' : 'transactions are'} in another or unchecked currency and not added.</P>}
      {pnl && incompleteHistoryLine(pnl) && <P small quiet style={{ marginTop: 10 }}>{incompleteHistoryLine(pnl)}</P>}
    </>
  );
}

export function ReportsPage({ ctx }: { ctx: Ctx }) {
  const { pnl, days } = usePnl(ctx);
  const [report, setReport] = useState<'pnl' | 'cash'>(() => headlineOf(ctx));
  const tabs = <View style={{ marginTop: 14 }}><Tabs items={[{ id: 'pnl', label: 'Business P&L' }, { id: 'cash', label: 'Cash flow' }]} value={report} onChange={setReport} /></View>;
  if (report === 'cash') {
    return (
      <ScrollView contentContainerStyle={{ paddingHorizontal: 19, paddingBottom: 30 }}>
        <PageHead ctx={ctx} title="Cash flow" sub={ctx.profile.name} />
        {tabs}
        <CashFlowView ctx={ctx} pnl={pnl} />
        <P small style={{ marginTop: 14 }}>Books saved on this device</P>
      </ScrollView>
    );
  }
  const csv = () => ctx.run('Exporting', async () => {
    const { csv: text } = await books.reportCsv(ctx.period.from, ctx.period.to);
    await Share.share({ title: `Foxrain ${ctx.profile.name} profit and loss, ${ctx.period.label}.csv`, message: text });
  });
  const ex = pnl?.excluded;
  const parts = ex ? [
    ex.personal && `personal (${ex.personal})`,
    ex.pending && `pending (${ex.pending})`,
    pnl.uncategorized.count && `uncategorized (${pnl.uncategorized.count})`,
    ex.transfers && `transfers (${ex.transfers})`,
    ex.duplicates && `duplicates (${ex.duplicates})`,
    ex.undecided && `needs a decision (${ex.undecided})`,
    ex.foreign_currency && `other currencies (${ex.foreign_currency})`,
  ].filter(Boolean) : [];
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 19, paddingBottom: 30 }}>
      <PageHead ctx={ctx} title="Profit & loss" sub="Posted business activity" />
      {tabs}
      <Summary ctx={{ ...ctx, prefs: { headline: 'pnl' } }} pnl={pnl} days={days} />
      {pnl?.provisional && (
        <View style={s.box}>
          <Text style={[s.h3, { paddingTop: 14 }]}>Provisional</Text>
          {[...provisionalLines(pnl), ...openLines(pnl)].map((l) => <P key={l} small style={{ marginTop: 6 }}>{l}</P>)}
          {referenceLine(pnl) && <P small style={{ marginTop: 6 }}>{referenceLine(pnl)}</P>}
          <P small quiet style={{ marginTop: 6, paddingBottom: 14 }}>{provisionalText(pnl).join(' · ')}</P>
        </View>
      )}
      {pnl && typeUnconfirmedLine(pnl) && <P small quiet style={{ marginTop: 10 }}>{typeUnconfirmedLine(pnl)}</P>}
      {pnl && incompleteHistoryLine(pnl) && <P small quiet style={{ marginTop: 10 }}>{incompleteHistoryLine(pnl)}</P>}
      <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
        <Btn kind="primary" icon="export" label="CSV" onPress={csv} style={{ flex: 1 }} />
        {ctx.review.total > 0 && <Btn label={`Review ${ctx.review.total} unresolved`} onPress={() => ctx.go('review')} style={{ flex: 2 }} />}
      </View>
      {pnl && (['income', 'expenses'] as const).map((k) => (
        <View key={k} style={s.box}>
          <Text style={[s.h3, { paddingVertical: 14 }]}>{k === 'income' ? 'Income' : 'Expenses'}</Text>
          {pnl[k].length === 0 && <P quiet style={{ paddingBottom: 14 }}>None in this period.</P>}
          {pnl[k].map((l, i) => (
            <Pressable key={l.name} accessibilityRole="button" accessibilityLabel={`${l.name}, ${money(l.total_cents)}, ${l.count} transactions`}
              onPress={() => ctx.go('ledger', { category: l.category_id, reportOnly: true })} style={[s.line, i > 0 && s.lineSep]}>
              <View style={{ flex: 1 }}>
                <P>{l.name}</P>
                <P small>{l.count} {l.count === 1 ? 'transaction' : 'transactions'}</P>
              </View>
              <Text style={[s.num, { fontWeight: '600', fontSize: 15, color: C.ink }]}>{money(l.total_cents)}</Text>
            </Pressable>
          ))}
        </View>
      ))}
      {parts.length > 0 && <P quiet style={{ marginTop: 18 }}>Excludes {parts.join(', ')}. Tap a category to see its transactions.</P>}
      <P small style={{ marginTop: 14 }}>Books saved on this device</P>
    </ScrollView>
  );
}

// ---- Rules ----------------------------------------------------------------------

export function RulesPage({ ctx }: { ctx: Ctx }) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [newRule, setNewRule] = useState(false);
  const [newCat, setNewCat] = useState(false);
  const load = useCallback(() => books.rules().then(setRules).catch(() => setRules([])), []);
  useEffect(() => { load(); }, [load, ctx.version]);
  const [editingCat, setEditingCat] = useState<Category | null>(null);
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 19, paddingBottom: 30 }}>
      <PageHead ctx={ctx} title="Rules" sub="Fill blank categories" right={<View />} />
      <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
        <Btn kind="primary" icon="add" label="New rule" onPress={() => setNewRule(true)} style={{ flex: 1 }} />
        <Btn label="Auto sort" style={{ flex: 1 }} onPress={() => ctx.run('Sorting', async () => {
          ctx.toast(autoSortText(await books.autoSort()));
        })} />
      </View>
      <View style={s.box}>
        {rules.length === 0 && <P quiet style={{ paddingVertical: 16 }}>No rules yet. Rules fill empty categories only.</P>}
        {rules.map((r, i) => (
          <View key={r.id} style={[s.line, i > 0 && s.lineSep]}>
            <View style={{ flex: 1 }}>
              <P>Contains “{r.match_text}”</P>
              <P small>{r.category_name}</P>
            </View>
            <Btn label="Delete" onPress={() => ctx.run('', async () => {
              await books.deleteRule(r.id);
              await load();
              ctx.toast('Rule deleted');
            })} />
          </View>
        ))}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 30 }}>
        <Text style={s.h2} accessibilityRole="header">Categories</Text>
        <Btn icon="add" label="New category" onPress={() => setNewCat(true)} />
      </View>
      {CATEGORY_GROUPS.map((g) => (
        <View key={g} style={s.box}>
          <Text style={[s.h3, { paddingVertical: 14 }]}>{g}</Text>
          {ctx.categories.filter((c) => categoryGroup(c) === g).map((c) => (
            <Pressable key={c.id} accessibilityRole="button" onPress={() => setEditingCat(c)} style={[s.line, s.lineSep, { minHeight: 44 }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, flex: 1 }}>
                <Dot color={categoryColor(c)} square />
                <P>{c.name}{c.archived ? ' (archived)' : ''}</P>
              </View>
              {c.tax_line && <P small>{c.tax_line}</P>}
              {c.scope === 'personal' && c.kind === 'expense' && (
                <P small>{c.flexibility_source === 'you' && c.flexibility ? FLEXIBILITY_LABEL[c.flexibility] : 'Not reviewed'}</P>
              )}
            </Pressable>
          ))}
        </View>
      ))}
      <NewRuleSheet ctx={ctx} open={newRule} onClose={() => setNewRule(false)} onSaved={load} />
      <NewCategorySheet ctx={ctx} open={newCat} onClose={() => setNewCat(false)} />
      <CategoryEditSheet ctx={ctx} category={editingCat} onClose={() => setEditingCat(null)} />
    </ScrollView>
  );
}

/** P3: the preview Save is bound to. pending while a newer preview is on its way; older answers are dropped. */
function useRulePreview(text: string, category: number | null, exceptId: string | null, on = true) {
  const [preview, setPreview] = useState<RulePreview | null>(null);
  const [pending, setPending] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    const t = text.trim();
    if (!on || !t) {
      setPreview(null);
      setPending(false);
      return;
    }
    setPending(true);
    const h = setTimeout(() => books.rulePreview(t, category, exceptId)
      .then((p) => { if (n === seq.current) { setPreview(p); setPending(false); } })
      .catch(() => { if (n === seq.current) { setPreview(null); setPending(false); } }), 250);
    return () => clearTimeout(h);
  }, [text, category, exceptId, on]);
  return { preview, pending, setPreview };
}

function NewRuleSheet({ ctx, open, onClose, onSaved }: { ctx: Ctx; open: boolean; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState('');
  const [cat, setCat] = useState<number | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) { setText(''); setCat(null); setError(''); }
  }, [open]);
  useEffect(() => setError(''), [text, cat]);
  const { preview, pending, setPreview } = useRulePreview(text, cat, null, open);
  return (
    <Sheet visible={open} title="New rule" onClose={onClose}>
      <Text style={s.label}>Description contains</Text>
      <TextInput style={s.input} value={text} onChangeText={setText} autoCapitalize="none" autoCorrect={false} accessibilityLabel="Description contains" />
      {preview != null && <P small style={{ marginTop: 6 }}>Matches {preview.wins} uncategorized {preview.wins === 1 ? 'transaction' : 'transactions'}</P>}
      {preview != null && preview.lostToOtherRules > 0 && <P small>{preview.lostToOtherRules} more match but another rule fills them</P>}
      {preview != null && preview.outsideProfile > 0 && <P small>{preview.outsideProfile} of them {preview.outsideProfile === 1 ? 'is' : 'are'} outside this profile</P>}
      <P small>Rules apply in every profile</P>
      {!!error && <Text style={s.warn}>{error}</Text>}
      <Choice label="Category" value={cat} options={[{ value: null, label: 'Choose a category' }, ...categoryOptions(ctx.categories, undefined, null)]} onChange={setCat} />
      <Btn kind="primary" label="Save rule" disabled={!text.trim() || cat == null || pending || preview == null} style={{ marginTop: 20 }} onPress={() => ctx.run('', async () => {
        const r = await books.saveRule(text.trim(), cat!, preview?.token ?? '');
        if (!r.saved) {
          // Shown in the sheet, next to the new count, rather than as a toast behind it.
          setPreview(r.preview);
          setError(RULE_CHANGED);
          return;
        }
        onClose();
        onSaved();
        await ctx.refresh();
        ctx.toast(`Rule added · ${r.changed} categorized`);
      })} />
    </Sheet>
  );
}

function NewCategorySheet({ ctx, open, onClose }: { ctx: Ctx; open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<CategoryKind>('expense');
  const [scope, setScope] = useState<CategoryScope>('business');
  useEffect(() => { if (!open) { setName(''); setKind('expense'); setScope('business'); } }, [open]);
  return (
    <Sheet visible={open} title="New category" onClose={onClose}>
      <Text style={s.label}>Name</Text>
      <TextInput style={s.input} value={name} onChangeText={setName} accessibilityLabel="Name" />
      <Choice label="Type" value={kind} options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Not income or expense' }]} onChange={setKind} />
      {kind !== 'transfer' && <Choice<CategoryScope> label="Use" value={scope} options={[{ value: 'business', label: 'Business' }, { value: 'personal', label: 'Personal' }]} onChange={setScope} />}
      <Btn kind="primary" label="Save category" disabled={!name.trim()} style={{ marginTop: 20 }} onPress={() => ctx.run('', async () => {
        await books.addCategory(name.trim(), kind, kind === 'transfer' ? 'business' : scope);
        onClose();
        await ctx.refresh();
        ctx.toast('Category added');
      })} />
    </Sheet>
  );
}

/** F4: rename; archive a category in use (or delete one nothing uses); flexibility for personal spending. */
function CategoryEditSheet({ ctx, category, onClose }: { ctx: Ctx; category: Category | null; onClose: () => void }) {
  const [name, setName] = useState('');
  const [flex, setFlex] = useState<Flexibility>('needed');
  const [protectedText, setProtectedText] = useState('0.00');
  const [used, setUsed] = useState<number | null>(null);
  useEffect(() => {
    if (!category) return;
    setName(category.name);
    setFlex(category.flexibility ?? 'needed');
    setProtectedText(category.protected_cents != null ? (category.protected_cents / 100).toFixed(2) : '0.00');
    setUsed(null);
    books.categoryUse(category.id).then(setUsed).catch(() => setUsed(null));
  }, [category]);
  if (!category) return null;
  const flexible = category.scope === 'personal' && category.kind === 'expense';
  const act = (fn: () => Promise<unknown>, done: string) => ctx.run('', async () => {
    await fn();
    onClose();
    await ctx.refresh();
    ctx.toast(done);
  });
  const save = () => act(async () => {
    if (name.trim() !== category.name) await books.renameCategory(category.id, name);
    if (flexible) {
      const cents = parseCents(protectedText);
      if (cents == null || cents < 0) throw new Error(`Protected each month: ${AMOUNT_HELP}`);
      if (category.flexibility_source !== 'you' || flex !== category.flexibility || cents !== category.protected_cents) {
        await books.setCategoryFlexibility(category.id, flex, cents);
      }
    }
  }, 'Changes saved');
  return (
    <Sheet visible title={category.name} onClose={onClose}>
      <P small>{categoryGroup(category)}{used != null ? ` · ${used === 0 ? 'Not used' : `Used ${used} ${used === 1 ? 'time' : 'times'}`}` : ''}</P>
      <Text style={s.label}>Name</Text>
      <TextInput style={s.input} value={name} onChangeText={setName} accessibilityLabel="Name" />
      {flexible && (
        <>
          <Choice<Flexibility> label="Flexibility" value={flex} options={(['fixed', 'needed', 'optional', 'irregular'] as const).map((f) => ({ value: f, label: FLEXIBILITY_LABEL[f] }))} onChange={setFlex} />
          <Text style={s.label}>Protected each month</Text>
          <TextInput style={s.input} value={protectedText} onChangeText={setProtectedText} keyboardType="decimal-pad" accessibilityLabel="Protected each month" />
          {category.flexibility_source !== 'you' && <P small style={{ marginTop: 6 }}>Not reviewed</P>}
        </>
      )}
      <Btn kind="primary" label="Save changes" disabled={!name.trim()} style={{ marginTop: 20 }} onPress={save} />
      <Btn label={category.archived ? 'Restore category' : 'Archive category'} style={{ marginTop: 10 }}
        onPress={() => act(() => books.setCategoryArchived(category.id, !category.archived), category.archived ? 'Category restored' : 'Category archived')} />
      {used === 0 && <Btn kind="danger" label="Delete category" style={{ marginTop: 10 }} onPress={() => act(() => books.deleteCategory(category.id), 'Category deleted')} />}
    </Sheet>
  );
}

// ---- Banks ----------------------------------------------------------------------

export function BanksPage({ ctx }: { ctx: Ctx }) {
  const [banks, setBanks] = useState<BankRow[] | null>(null);
  const [reviewing, setReviewing] = useState<{ account_id: string; label: string } | null>(null);
  const [fresh, setFresh] = useState<Freshness | null>(null);
  const [suggestions, setSuggestions] = useState<AccountSuggestion[]>([]);
  const [manual, setManual] = useState<ManualAccount[]>([]);
  const [editing, setEditing] = useState<ManualAccount | 'new' | null>(null);
  useEffect(() => {
    books.banks().then(setBanks).catch(() => setBanks([]));
    books.freshness().then(setFresh).catch(() => setFresh(null));
    books.accountSuggestions().then(setSuggestions).catch(() => setSuggestions([]));
    books.manualAccounts().then(setManual).catch(() => setManual([]));
  }, [ctx.version]);
  const removeManual = (a: ManualAccount) =>
    Alert.alert(`Remove ${a.name}?`, 'This account has no transactions.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => ctx.run('', async () => { await books.removeManualAccount(a.account_id); await ctx.refresh(); ctx.toast(`Removed ${a.name}`); }) },
    ]);
  const stale = new Set(fresh?.needsAttention.map((b) => b.item_id));
  const [splitting, setSplitting] = useState<{ sg: AccountSuggestion; preview: SplitPreview } | null>(null);
  const answer = (sg: AccountSuggestion, d: 'same' | 'different') => ctx.run('', async () => {
    if (d === 'different') {
      // P1: undoing a merge shows what happens to profile memberships before anything changes.
      const preview = await books.splitPreview(sg.a.account_id, sg.b.account_id);
      if (preview.restored.length || preview.choose.length) {
        setSplitting({ sg, preview });
        return;
      }
    }
    await books.decideAccounts(sg.a.account_id, sg.b.account_id, d);
    await ctx.reloadProfile();
    ctx.toast(d === 'same' ? 'Marked as the same account' : 'Marked as different accounts');
  });
  const remove = (b: BankRow) => Alert.alert(`Remove ${b.institution_name ?? 'bank'}`, REMOVE_BANK_UNAVAILABLE, [{ text: 'OK' }]);
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 19, paddingBottom: 30 }}>
      <PageHead ctx={ctx} title="Banks" sub={fresh ? freshnessText(fresh) : ''} right={<View />} />
      <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
        <Btn kind="primary" icon="add" label="Link bank" onPress={ctx.linkBank} style={{ flex: 1 }} />
        <Btn icon="sync" label="Sync all" onPress={ctx.sync} disabled={!banks?.length} style={{ flex: 1 }} />
      </View>
      <Btn icon="add" label="Add manual account" onPress={() => setEditing('new')} style={{ marginTop: 10 }} />
      {banks == null ? <ActivityIndicator style={{ marginTop: 30 }} /> : banks.length === 0 ? (
        <P quiet style={{ marginTop: 24 }}>No banks linked yet.</P>
      ) : (
        <View style={s.box}>
          {banks.map((b, i) => (
            <View key={b.item_id} style={[{ paddingVertical: 14, gap: 10 }, i > 0 && s.lineSep]}>
              <View>
                <Text style={s.h3}>{b.institution_name ?? 'Bank'}</Text>
                <P small>
                  {b.account_list.map((a) => accountLabel({ account_name: a.name, account_mask: a.mask })).join(', ') || 'No accounts'} · {b.transactions.toLocaleString()} transactions
                </P>
                {b.last_error && <P small style={{ color: '#a3341b' }}>Sync failed: {b.last_error}</P>}
                <P small style={stale.has(b.item_id) ? { color: '#a3341b' } : undefined}>
                  {b.last_success_at ? `Last updated ${syncedAt(b.last_success_at)}` : 'Not updated yet'}{stale.has(b.item_id) ? ' · Needs attention' : ''}
                </P>
              </View>
              {b.account_list.map((a) => {
                const label = accountLabel({ account_name: a.name, account_mask: a.mask });
                return (
                  <View key={a.account_id} style={{ gap: 4 }}>
                    {balanceLine(a.balance) && <P small>{label} · {balanceLine(a.balance)}</P>}
                    <Choice<AccountUse> label={`New transactions on ${label}`} value={a.default_use}
                      options={(['business', 'personal', 'ask'] as const).map((u) => ({ value: u, label: ACCOUNT_USE_LABEL[u] }))}
                      onChange={(u) => ctx.run('', async () => { await books.setDefaultUse(a.account_id, u); ctx.toast(`New transactions: ${ACCOUNT_USE_LABEL[u]}`); })} />
                    <Btn kind="link" label="Review past transactions for this account" onPress={() => setReviewing({ account_id: a.account_id, label })} />
                  </View>
                );
              })}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Btn label={b.last_error ? 'Retry' : 'Sync'} style={{ flex: 1 }} onPress={() => ctx.run('Syncing', async () => {
                  const n = await books.syncBank(b.item_id);
                  ctx.toast(n ? `${n} new or changed` : 'Up to date');
                })} />
                <Btn label="View ledger" style={{ flex: 1.4 }} onPress={() => ctx.go('ledger', { itemId: b.item_id })} />
                <Btn label="Remove" style={{ flex: 1.2 }} onPress={() => remove(b)} />
              </View>
            </View>
          ))}
        </View>
      )}
      {suggestions.map((sg) => (
        <View key={`${sg.a.account_id}|${sg.b.account_id}`} style={[s.box, { paddingVertical: 14, gap: 8 }]}>
          <Text style={s.h3}>{sg.a.mask ? `${sg.a.name} · ${sg.a.mask}` : sg.a.name} may be linked twice</Text>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            {[sg.a, sg.b].map((x, i) => (
              <View key={x.account_id} style={{ flex: 1, borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 10 }}>
                <P>Link {i + 1}</P>
                <P small>{x.institution_name ?? 'Bank'}</P>
                <P small>{x.first_date ? `${shortDate(x.first_date)} to ${shortDate(x.last_date!)}` : 'No transactions'}</P>
                <P small>{x.transactions} {x.transactions === 1 ? 'transaction' : 'transactions'}</P>
              </View>
            ))}
          </View>
          <P small>{sg.matching_rows} matching {sg.matching_rows === 1 ? 'transaction' : 'transactions'}</P>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Btn label="Same account" style={{ flex: 1 }} onPress={() => answer(sg, 'same')} />
            <Btn label="Different accounts" style={{ flex: 1 }} onPress={() => answer(sg, 'different')} />
          </View>
        </View>
      ))}
      {manual.length > 0 && (
        <View style={s.box}>
          <Text style={[s.h3, { paddingTop: 14 }]}>Manual accounts</Text>
          {manual.map((a, i) => (
            <View key={a.account_id} style={[{ paddingVertical: 14, gap: 10 }, i > 0 && s.lineSep]}>
              <View>
                <Text style={s.h3}>{a.name}</Text>
                <P small>
                  {MANUAL_KIND_LABEL[a.kind]}{a.currency_code !== 'USD' ? ` · ${a.currency_code}` : ''} · {a.transactions} {a.transactions === 1 ? 'transaction' : 'transactions'}
                  {a.balance_cents != null ? ` · Balance ${money(a.balance_cents, a.currency_code)}` : ''}
                </P>
                {a.opening_balance_cents != null && <P small>Opening balance {money(a.opening_balance_cents, a.currency_code)} on {longDate(a.opening_balance_date!)}</P>}
                <P small>Never synced</P>
              </View>
              <Choice<AccountUse> label={`New transactions on ${a.name}`} value={a.default_use}
                options={(['business', 'personal', 'ask'] as const).map((u) => ({ value: u, label: ACCOUNT_USE_LABEL[u] }))}
                onChange={(u) => ctx.run('', async () => { await books.setDefaultUse(a.account_id, u); await ctx.refresh(); ctx.toast(`New transactions: ${ACCOUNT_USE_LABEL[u]}`); })} />
              <Btn kind="link" label="Review past transactions for this account" onPress={() => setReviewing({ account_id: a.account_id, label: a.name })} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Btn label="Edit" style={{ flex: 1 }} onPress={() => setEditing(a)} />
                <Btn label="View ledger" style={{ flex: 1.4 }} onPress={() => ctx.go('ledger', { accountId: a.account_id })} />
                {a.transactions === 0 && <Btn label="Remove" style={{ flex: 1.2 }} onPress={() => removeManual(a)} />}
              </View>
            </View>
          ))}
        </View>
      )}
      <P quiet style={{ marginTop: 18 }}>Each device keeps its own books. Changes made here don’t reach Windows.</P>
      <UseReviewSheet ctx={ctx} account={reviewing} onClose={() => setReviewing(null)} />
      {splitting && <SplitSheet ctx={ctx} sg={splitting.sg} preview={splitting.preview} onClose={() => setSplitting(null)} />}
      {editing && <ManualAccountSheet ctx={ctx} account={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </ScrollView>
  );
}

/** Add or edit an account you keep by hand (1C). It is never synced. */
function ManualAccountSheet({ ctx, account, onClose }: { ctx: Ctx; account: ManualAccount | null; onClose: () => void }) {
  const [name, setName] = useState(account?.name ?? '');
  const [kind, setKind] = useState<ManualAccountKind>(account?.kind ?? 'cash');
  const [currency, setCurrency] = useState(account?.currency_code ?? 'USD');
  const [opening, setOpening] = useState(account?.opening_balance_cents != null ? (account.opening_balance_cents / 100).toFixed(2) : '');
  const [openingDate, setOpeningDate] = useState(account?.opening_balance_date ?? isoDate(new Date()));
  const [use, setUse] = useState<AccountUse>(account?.default_use ?? 'ask');
  const save = () => ctx.run('', async () => {
    const cents = opening.trim() === '' ? null : parseCents(opening);
    if (opening.trim() !== '' && cents == null) throw new Error(`Opening balance: ${AMOUNT_HELP}`);
    const input = { name, kind, currency_code: currency, opening_balance_cents: cents, opening_balance_date: cents == null ? null : openingDate, default_use: use };
    if (account) await books.updateManualAccount(account.account_id, input);
    else await books.addManualAccount(input);
    onClose();
    await ctx.refresh();
    ctx.toast(account ? 'Changes saved' : `Added ${name.trim()}`);
  });
  return (
    <Sheet visible title={account ? `Edit ${account.name}` : 'Add manual account'} onClose={onClose}>
      <Text style={s.label}>Name</Text>
      <TextInput style={s.input} value={name} onChangeText={setName} accessibilityLabel="Name" />
      <Choice<ManualAccountKind> label="Type" value={kind} options={(['cash', 'bank', 'card'] as const).map((k) => ({ value: k, label: MANUAL_KIND_LABEL[k] }))} onChange={setKind} />
      {!account && (
        <>
          <Text style={s.label}>Currency</Text>
          <TextInput style={s.input} value={currency} maxLength={3} autoCapitalize="characters" onChangeText={(t) => setCurrency(t.toUpperCase())} accessibilityLabel="Currency" />
        </>
      )}
      <Text style={s.label}>Opening balance</Text>
      <TextInput style={s.input} value={opening} onChangeText={setOpening} keyboardType="numbers-and-punctuation" placeholder="None" placeholderTextColor={C.muted} accessibilityLabel="Opening balance" />
      {opening.trim() !== '' && (
        <>
          <Text style={s.label}>Opening balance date</Text>
          <TextInput style={s.input} value={openingDate} onChangeText={setOpeningDate} placeholder="YYYY-MM-DD" placeholderTextColor={C.muted} accessibilityLabel="Opening balance date" />
        </>
      )}
      <Choice<AccountUse> label="New transactions" value={use} options={(['business', 'personal', 'ask'] as const).map((u) => ({ value: u, label: ACCOUNT_USE_LABEL[u] }))} onChange={setUse} />
      <Btn kind="primary" label={account ? 'Save changes' : 'Add account'} style={{ marginTop: 20 }} onPress={save} />
    </Sheet>
  );
}

/** Add an entry to a manual account (1C): income, a purchase, a deposit, a withdrawal or a transfer. */
function EntrySheet({ ctx, open, onClose }: { ctx: Ctx; open: boolean; onClose: () => void }) {
  const [accounts, setAccounts] = useState<ManualAccount[] | null>(null);
  const [key, setKey] = useState(entryKey);
  const [account, setAccount] = useState('');
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [date, setDate] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<number | null>(null);
  const [other, setOther] = useState('');
  const [use, setUse] = useState<Use | ''>('');
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!open) return;
    setKey(entryKey());
    setDirection('out');
    setDate(isoDate(new Date()));
    setAmount('');
    setDescription('');
    setCategory(null);
    setOther('');
    setUse('');
    setNote('');
    books.manualAccounts().then((a) => { setAccounts(a); setAccount(a[0]?.account_id ?? ''); }).catch(() => setAccounts([]));
  }, [open]);
  if (!open) return null;
  if (accounts && accounts.length === 0) {
    return (
      <Sheet visible title="Add entry" onClose={onClose}>
        <P quiet>No manual accounts yet.</P>
        <Btn kind="primary" label="Add manual account" style={{ marginTop: 16 }} onPress={() => { onClose(); ctx.go('banks'); }} />
      </Sheet>
    );
  }
  const save = () => ctx.run('', async () => {
    const cents = parseCents(amount);
    if (cents == null) throw new Error(AMOUNT_HELP);
    if (cents <= 0) throw new Error('Amount must be more than 0.');
    await books.addManualEntry({
      entry_key: key, account_id: account, date, amount_cents: cents, direction, description,
      category_id: other ? null : category, use: use || undefined, note: note || null, transfer_account_id: other || null,
    });
    onClose();
    await ctx.refresh();
    ctx.toast('Entry added');
  });
  const choices = accounts ?? [];
  return (
    <Sheet visible title="Add entry" onClose={onClose}>
      <Choice<string> label="Account" value={account} options={choices.map((a) => ({ value: a.account_id, label: a.name }))} onChange={setAccount} />
      <View style={{ marginTop: 12 }}>
        <Tabs items={[{ id: 'out', label: 'Money out' }, { id: 'in', label: 'Money in' }]} value={direction} onChange={setDirection} />
      </View>
      <Text style={s.label}>Date</Text>
      <TextInput style={s.input} value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" placeholderTextColor={C.muted} accessibilityLabel="Date" />
      <Text style={s.label}>Amount</Text>
      <TextInput style={s.input} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" accessibilityLabel="Amount" />
      <Text style={s.label}>Description</Text>
      <TextInput style={s.input} value={description} onChangeText={setDescription} accessibilityLabel="Description" />
      <Choice<string> label={direction === 'out' ? 'Transfer to' : 'Transfer from'} value={other}
        options={[{ value: '', label: 'Not a transfer' }, ...choices.filter((a) => a.account_id !== account).map((a) => ({ value: a.account_id, label: a.name }))]} onChange={setOther} />
      {!other && <Choice label="Category" value={category} options={[{ value: null, label: 'Uncategorized' }, ...categoryOptions(ctx.categories, use || undefined, null)]} onChange={setCategory} />}
      <Choice<string> label="Use" value={use} options={[{ value: '', label: 'Account default' }, ...(['business', 'personal', 'undecided'] as const).map((u) => ({ value: u, label: USE_LABEL[u] }))]}
        onChange={(v) => setUse(v as Use | '')} />
      <Text style={s.label}>Note</Text>
      <TextInput style={s.input} value={note} onChangeText={setNote} accessibilityLabel="Note" />
      <Btn kind="primary" label="Add entry" style={{ marginTop: 20 }} onPress={save} />
    </Sheet>
  );
}

/** Correct the date, amount or description of an entry you added. */
function EntryEditSheet({ ctx, row, onClose }: { ctx: Ctx; row: TxnRow; onClose: () => void }) {
  const [direction, setDirection] = useState<'out' | 'in'>(row.amount_cents > 0 ? 'out' : 'in');
  const [date, setDate] = useState(row.date);
  const [amount, setAmount] = useState((Math.abs(row.amount_cents) / 100).toFixed(2));
  const [description, setDescription] = useState(row.description ?? '');
  const save = () => ctx.run('', async () => {
    const cents = parseCents(amount);
    if (cents == null) throw new Error(AMOUNT_HELP);
    if (cents <= 0) throw new Error('Amount must be more than 0.');
    await books.updateManualEntry(row.transaction_id, { date, amount_cents: cents, direction, description });
    onClose();
    await ctx.refresh();
    ctx.toast('Changes saved');
  });
  return (
    <Sheet visible title="Edit entry" onClose={onClose}>
      <Tabs items={[{ id: 'out', label: 'Money out' }, { id: 'in', label: 'Money in' }]} value={direction} onChange={setDirection} />
      <Text style={s.label}>Date</Text>
      <TextInput style={s.input} value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" placeholderTextColor={C.muted} accessibilityLabel="Date" />
      <Text style={s.label}>Amount</Text>
      <TextInput style={s.input} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" accessibilityLabel="Amount" />
      <Text style={s.label}>Description</Text>
      <TextInput style={s.input} value={description} onChangeText={setDescription} accessibilityLabel="Description" />
      <Btn kind="primary" label="Save changes" style={{ marginTop: 20 }} onPress={save} />
    </Sheet>
  );
}

/** Review past transactions for one account (1B.1): preview first, nothing changes until you confirm, and undoable. */
function UseReviewSheet({ ctx, account, onClose }: { ctx: Ctx; account: { account_id: string; label: string } | null; onClose: () => void }) {
  const [from, setFrom] = useState(ctx.period.from);
  const [to, setTo] = useState(ctx.period.to);
  const [target, setTarget] = useState<Use>('undecided');
  const [includeMine, setIncludeMine] = useState(false);
  const [preview, setPreview] = useState<UseReviewPreview | null>(null);
  const [history, setHistory] = useState<UseReview[]>([]);
  const [reload, setReload] = useState(0);
  const req = account && { account_id: account.account_id, from, to, target, includeMine };
  useEffect(() => {
    // A preview that arrives after the choices changed is dropped (audit A5).
    let live = true;
    setPreview(null);
    if (req && DATE.test(from) && DATE.test(to) && from <= to)
      books.useReviewPreview(req).then((p) => live && setPreview(p)).catch(() => live && setPreview(null));
    return () => { live = false; };
  }, [account?.account_id, from, to, target, includeMine, ctx.version, reload]);
  useEffect(() => {
    if (account) books.useReviews(account.account_id).then(setHistory).catch(() => setHistory([]));
  }, [account?.account_id, ctx.version]);
  if (!account || !req) return null;
  const apply = () => ctx.run('', async () => {
    if (!preview) return;
    const r = await books.applyUseReview({ ...req, token: preview.token }).catch((e) => { setReload((x) => x + 1); throw e; });
    ctx.toast({ text: `${r.changed} set to ${USE_LABEL[target]}`, undo: async () => { await books.undoUseReview(r.id); await ctx.refresh(); } });
  });
  const undo = (id: number) => ctx.run('', async () => {
    const r = await books.undoUseReview(id);
    ctx.toast(`${r.restored} restored${r.kept ? ` · ${r.kept} you changed since left alone` : ''}`);
  });
  const open = history.filter((h) => !h.undone_at);
  return (
    <Sheet visible title={account.label} onClose={onClose}>
      <Text style={s.label}>From</Text>
      <TextInput style={s.input} value={from} onChangeText={setFrom} placeholder="YYYY-MM-DD" autoCorrect={false} />
      <Text style={s.label}>To</Text>
      <TextInput style={s.input} value={to} onChangeText={setTo} placeholder="YYYY-MM-DD" autoCorrect={false} />
      <Choice<Use> label="Set to" value={target} onChange={setTarget}
        options={(['undecided', 'business', 'personal'] as const).map((u) => ({ value: u, label: USE_LABEL[u] }))} />
      <View style={[s.line, { paddingVertical: 8 }]}>
        <P style={{ flex: 1 }}>Include ones I set myself</P>
        <Switch value={includeMine} onValueChange={setIncludeMine} />
      </View>
      {preview?.groups.map((g) => (
        <P key={JSON.stringify([g.use, g.source, g.currency_state, g.currency_code])} small style={{ marginTop: 8 }}>
          {USE_LABEL[g.use]} · {USE_SOURCE_LABEL[g.source] ?? g.source}: {g.count} · {moneyChecked(g.money_in_cents, g.currency_code, g.currency_state)} in · {moneyChecked(g.money_out_cents, g.currency_code, g.currency_state)} out · {g.will_change ? `${g.will_change} will change` : 'Left alone'}
        </P>
      ))}
      {preview && preview.groups.length === 0 && <P small style={{ marginTop: 8 }}>No transactions in this range.</P>}
      <Btn kind="primary" label={`Set ${preview?.will_change ?? 0} to ${USE_LABEL[target]}`} disabled={!preview?.will_change} onPress={apply} style={{ marginTop: 14 }} />
      {open.length > 0 && <Text style={[s.h3, { marginTop: 18 }]}>Earlier reviews</Text>}
      {open.map((h) => (
        <View key={h.id} style={[s.line, s.lineSep]}>
          <View style={{ flex: 1 }}>
            <P>{shortDate(h.date_from)} to {shortDate(h.date_to)} · {USE_LABEL[h.target]}</P>
            <P small>{h.rows_changed} changed · {syncedAt(h.applied_at)}</P>
          </View>
          <Btn label="Undo" onPress={() => undo(h.id)} />
        </View>
      ))}
    </Sheet>
  );
}

// ---- Transaction sheet -----------------------------------------------------------

export function TxnSheet({ ctx, row, onClose }: { ctx: Ctx; row: TxnRow | null; onClose: () => void }) {
  const [category, setCategory] = useState<number | null>(null);
  const [use, setUse] = useState<Use>('business');
  const [flow, setFlow] = useState<FlowType | ''>('');
  const [note, setNote] = useState('');
  const [makeRule, setMakeRule] = useState(false);
  const [kept, setKept] = useState<TxnRow | null>(null);
  const [editing, setEditing] = useState(false);
  // What is already in the books: the row as opened, then whatever a save that stopped at a stale rule wrote.
  const [saved, setSaved] = useState<{ category: number | null; use: Use; flow: FlowType | ''; note: string } | null>(null);
  const ruleText = row ? row.merchant || row.description || merchantName(row) : '';
  const ruleOn = !!row && makeRule && category !== row.category_id && category != null;
  const rule = useRulePreview(ruleText, category, row?.transaction_id ?? null, ruleOn);
  const [ruleError, setRuleError] = useState('');
  useEffect(() => {
    if (!row) return;
    setSaved({ category: row.category_id, use: row.use, flow: row.flow_type_source === 'you' ? row.flow_type : '', note: row.note ?? '' });
    setRuleError('');
    setEditing(false);
    setCategory(row.category_id);
    setUse(row.use);
    setFlow(row.flow_type_source === 'you' ? row.flow_type : '');
    setNote(row.note ?? '');
    setMakeRule(false);
    setKept(null);
    const other = row.decision_other ?? row.duplicate_of;
    if (other) books.transaction(other).then(setKept).catch(() => setKept(null));
  }, [row]);
  if (!row) return null;
  const name = merchantName(row);
  const dv = duplicateView(row);
  const dup = !!dv;
  const manualBlank = row.category_id == null && row.category_source === 'you';
  const cats = new Map(ctx.categories.map((c) => [c.id, c.name]));
  const changedCategory = category !== row.category_id && category != null;
  const suggested = row.scope_question ? scopeSuggestion(row, ctx.categories) : null;

  const saveFields = async () => {
    const was = saved ?? { category: row.category_id, use: row.use, flow: row.flow_type_source === 'you' ? row.flow_type : '', note: row.note ?? '' };
    // Use first: the category you pick is checked against the use you pick (F4).
    if (use !== was.use) await books.setUse(row.transaction_id, use);
    if (category !== was.category) await books.setCategory(row.transaction_id, category);
    if (flow !== was.flow) await books.setFlowType(row.transaction_id, flow || null);
    if (note !== was.note) await books.setNote(row.transaction_id, note);
    setSaved({ category, use, flow, note });
    if (makeRule && changedCategory) {
      const r = await books.saveRule(ruleText, category!, rule.preview?.token ?? '', row.transaction_id);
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
  const save = () => ctx.run('', async () => {
    const n = await saveFields();
    if (n === 'stale') return;
    onClose();
    await ctx.refresh();
    ctx.toast(n == null ? 'Changes saved' : `Changes saved · rule added, ${n} more categorized`);
  });
  const decide = (d: DuplicateAction, done: string) => ctx.run('', async () => {
    if ((await saveFields()) === 'stale') return;
    await books.decideDuplicate(row.transaction_id, d);
    onClose();
    await ctx.refresh();
    ctx.toast(d === 'reopen' ? done : { text: done, undo: () => books.decideDuplicate(row.transaction_id, 'reopen') });
  });
  const release = () => ctx.run('', async () => {
    await books.releaseCategory(row.transaction_id);
    onClose();
    await ctx.refresh();
    ctx.toast('Rules and auto sort can choose');
  });
  const detail = (r: TxnRow) =>
    `${longDate(r.date)} · ${accountLabel(r)}${r.institution_name ? ` · ${r.institution_name}` : ''} · ${r.origin === 'manual' ? 'Added by you' : r.pending ? 'Pending' : 'Posted'}`;
  const remove = () =>
    Alert.alert(`Delete ${name}?`, 'Deletes this entry, its category and note from this iPhone. This can’t be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete entry', style: 'destructive', onPress: () => ctx.run('', async () => {
        await books.deleteManualEntry(row.transaction_id);
        onClose();
        await ctx.refresh();
        ctx.toast('Entry deleted');
      }) },
    ]);
  if (editing) return <EntryEditSheet ctx={ctx} row={row} onClose={onClose} />;

  return (
    <Sheet visible title={name} onClose={onClose}>
      <Text style={[s.h2, s.num, { fontSize: 27 }, -row.amount_cents > 0 && { color: C.green }]}>{signed(row.amount_cents, row.currency_code)}</Text>
      <P small style={{ marginTop: 4 }}>{detail(row)}</P>
      {row.description && row.description !== name && <P small>{row.description}</P>}
      {dup && (
        <>
          <P quiet style={{ marginTop: 14 }}>{dv!.text}</P>
          {kept && row.duplicate_status === 'possible' && (
            <P small style={{ marginTop: 6 }}>Other charge: {merchantName(kept)} {money(Math.abs(kept.amount_cents), kept.currency_code)} · {accountLabel(kept)} · {shortDate(kept.date)}</P>
          )}
          {kept && kept.category_id !== row.category_id && (
            <P small style={{ marginTop: 6 }}>Kept copy: {kept.category_id == null ? 'Uncategorized' : cats.get(kept.category_id)} · {USE_LABEL[kept.use]}</P>
          )}
        </>
      )}
      <Choice label="Category" value={category} options={[{ value: null, label: 'Uncategorized' }, ...categoryOptions(ctx.categories, use, row.category_id)]} onChange={setCategory} />
      {row.category_source && category === row.category_id && <P small style={{ marginTop: 6 }}>{SOURCE_LABEL[row.category_source] ?? ''}</P>}
      {scopeQuestionText(row) && use === row.use && category === row.category_id && (
        <>
          <P small style={{ marginTop: 6 }}>{scopeQuestionText(row)}</P>
          {suggested && <Btn kind="link" label={`Use ${suggested.name}`} onPress={() => setCategory(suggested.id)} style={{ alignSelf: 'flex-start' }} />}
        </>
      )}
      {manualBlank && category == null && <Btn kind="link" label="Let rules and auto sort choose" onPress={release} style={{ alignSelf: 'flex-start' }} />}
      {changedCategory && (
        <View style={[s.line, { minHeight: 48 }]}>
          <P style={{ flex: 1 }}>Always put “{row.merchant || name}” in {cats.get(category!)}</P>
          <Switch value={makeRule} onValueChange={setMakeRule} accessibilityLabel="Make a rule" />
        </View>
      )}
      {ruleOn && !rule.pending && rule.preview && <P small>{ruleAlsoText(rule.preview.wins)}</P>}
      {ruleOn && !rule.pending && rule.preview && rule.preview.outsideProfile > 0 && (
        <P small>{rule.preview.outsideProfile} of them {rule.preview.outsideProfile === 1 ? 'is' : 'are'} outside this profile</P>
      )}
      {!!ruleError && <Text style={s.warn}>{ruleError}</Text>}
      <Choice<Use> label="Use" value={use} options={(['business', 'personal', 'undecided'] as const).map((u) => ({ value: u, label: USE_LABEL[u] }))} onChange={setUse} />
      {row.currency_state !== 'confirmed_usd' && <P small style={{ marginTop: 6 }}>Currency: {currencyStateLabel(row.currency_state, row.currency_code)}</P>}
      <Choice<FlowType | ''> label="Type" value={flow}
        options={[{ value: '', label: row.flow_type_source === 'you' ? 'Let Foxrain work it out' : `${FLOW_LABELS[row.flow_type]} (worked out)` },
          ...FLOW_TYPE_CHOICES.filter((t) => typeFits(t, row)).map((t) => ({ value: t, label: FLOW_LABELS[t] }))]}
        onChange={setFlow} />
      {flow === '' && row.flow_type_source && row.flow_type_source !== 'you' && (
        <P small style={{ marginTop: 6 }}>{FLOW_SOURCE_LABEL[row.flow_type_source]}{row.type_question ? ' · Not confirmed' : ''}</P>
      )}
      {row.type_question === 1 && flow === '' && row.flow_type !== 'undetermined' && (
        <Btn kind="link" label={`Confirm ${FLOW_LABELS[row.flow_type].toLowerCase()}`} onPress={() => setFlow(row.flow_type)} style={{ alignSelf: 'flex-start' }} />
      )}
      <Text style={s.label}>Note</Text>
      <TextInput style={s.input} value={note} onChangeText={setNote} accessibilityLabel="Note" />
      {dv && row.duplicate_status === 'possible' ? (
        dv.actions.map((a, i) => (
          <Btn key={a.action} kind={i === 0 ? 'primary' : undefined} label={a.label} style={{ marginTop: i === 0 ? 20 : 10 }} onPress={() => decide(a.action, a.done)} />
        ))
      ) : (
        <>
          <Btn kind="primary" label="Save" disabled={ruleOn && rule.pending} style={{ marginTop: 20 }} onPress={save} />
          {dv?.actions.map((a) => <Btn key={a.action} label={a.label} style={{ marginTop: 10 }} onPress={() => decide(a.action, a.done)} />)}
          {row.origin === 'manual' && (
            <>
              <Btn label="Edit date, amount or description" style={{ marginTop: 10 }} onPress={() => setEditing(true)} />
              <Btn label="Delete entry" style={{ marginTop: 10 }} onPress={remove} />
            </>
          )}
        </>
      )}
    </Sheet>
  );
}

// ---- Preferences -----------------------------------------------------------------

export function PrefsSheet({ ctx, open, onClose, version }: { ctx: Ctx; open: boolean; onClose: () => void; version: string }) {
  const [dups, setDups] = useState<TxnRow[]>([]);
  const [token, setToken] = useState('');
  const [hasToken, setHasToken] = useState(false);
  useEffect(() => {
    if (!open) return;
    books.confirmedDuplicates().then(setDups).catch(() => setDups([]));
    getAppToken().then((t) => setHasToken(!!t));
    setToken('');
  }, [open, ctx.version]);
  return (
    <Sheet visible={open} title="Preferences" onClose={onClose}>
      <Text style={[s.h3, { marginTop: 6 }]}>Server</Text>
      <P small>{hasToken ? 'App token saved' : 'No app token'}</P>
      <TextInput style={[s.input, { marginTop: 8 }]} value={token} onChangeText={setToken} placeholder="New app token" placeholderTextColor={C.muted}
        secureTextEntry autoCapitalize="none" autoCorrect={false} accessibilityLabel="New app token" />
      <Btn label="Save app token" disabled={!token.trim()} style={{ marginTop: 8 }} onPress={() => ctx.run('', async () => {
        await setAppToken(token);
        setToken('');
        setHasToken(true);
        ctx.toast('App token saved');
      })} />
      <Text style={[s.h3, { marginTop: 22 }]}>Confirmed duplicates</Text>
      {dups.length === 0 && <P small>None</P>}
      {dups.map((d) => (
        <Btn key={d.transaction_id} label={`${merchantName(d)} ${signed(d.amount_cents, d.currency_code)} · ${shortDate(d.date)}`} style={{ marginTop: 8 }}
          onPress={() => { onClose(); ctx.open(d); }} />
      ))}
      <Text style={[s.h3, { marginTop: 22 }]}>About</Text>
      <P small>Foxrain {version} · Krowsingre Publishing</P>
    </Sheet>
  );
}


// ---- Profiles (P1 to P4) -----------------------------------------------------------------

/** P1: undoing a merge. Shows the memberships that go back, and asks where later ones belong. Nothing changes until Confirm. */
function SplitSheet({ ctx, sg, preview, onClose }: { ctx: Ctx; sg: AccountSuggestion; preview: SplitPreview; onClose: () => void }) {
  const [choices, setChoices] = useState<Record<number, SplitChoice | null>>({});
  const ready = preview.choose.every((c) => choices[c.profile_id]);
  return (
    <Sheet visible title="Mark as different accounts" onClose={onClose}>
      {preview.restored.length > 0 && <P style={{ marginTop: 10 }}>These profile memberships go back to how they were before:</P>}
      {preview.restored.map((r) => <P key={`${r.profile}-${r.account}`} small>{r.profile}: {r.account} · {USE_FILTER_LABEL[r.use_filter]}</P>)}
      {preview.choose.map((c) => (
        <Choice<SplitChoice | null> key={c.profile_id} label={`${c.profile} (${USE_FILTER_LABEL[c.use_filter]}) was set after the merge. Which account does it apply to?`}
          value={choices[c.profile_id] ?? null}
          options={[{ value: null, label: 'Choose' }, { value: 'survivor', label: preview.survivor_name }, { value: 'split', label: preview.split_name }, { value: 'both', label: 'Both' }]}
          onChange={(v) => setChoices({ ...choices, [c.profile_id]: v })} />
      ))}
      <Btn kind="primary" label="Confirm" disabled={!ready} style={{ marginTop: 20 }} onPress={() => ctx.run('', async () => {
        await books.decideAccounts(sg.a.account_id, sg.b.account_id, 'different', choices as Record<number, SplitChoice>);
        onClose();
        await ctx.reloadProfile();
        ctx.toast('Marked as different accounts');
      })} />
      <Btn label="Cancel" style={{ marginTop: 10 }} onPress={onClose} />
    </Sheet>
  );
}

/** P1: after linking, which profiles the new accounts join. None is preselected; they are always in Master. */
export function JoinProfilesSheet({ ctx, accounts, onClose }: { ctx: Ctx; accounts: { ledger_account_id: number; name: string; mask: string | null }[]; onClose: () => void }) {
  const custom = ctx.profiles.filter((p) => p.kind === 'custom' && p.status === 'active');
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const key = (p: number, a: number) => `${p}:${a}`;
  return (
    <Sheet visible title="Which profiles should these accounts join?" onClose={onClose}>
      <P quiet style={{ marginTop: 6 }}>They are always in Master.</P>
      {accounts.map((a) => (
        <View key={a.ledger_account_id} style={s.box}>
          <Text style={[s.h3, { paddingTop: 14 }]}>{accountLabel({ account_name: a.name, account_mask: a.mask })}</Text>
          {custom.map((p) => (
            <View key={p.id} style={[s.line, { justifyContent: 'space-between' }]}>
              <P>{p.name}</P>
              <Switch accessibilityLabel={`${a.name} in ${p.name}`} value={!!picked[key(p.id, a.ledger_account_id)]}
                onValueChange={(v) => setPicked({ ...picked, [key(p.id, a.ledger_account_id)]: v })} />
            </View>
          ))}
        </View>
      ))}
      <Btn kind="primary" label="Save" style={{ marginTop: 20 }} onPress={() => ctx.run('', async () => {
        for (const p of custom) for (const a of accounts) if (picked[key(p.id, a.ledger_account_id)]) await books.setProfileAccount(p.id, a.ledger_account_id, 'all');
        onClose();
        await ctx.reloadProfile();
      })} />
      <Btn label="Skip" style={{ marginTop: 10 }} onPress={onClose} />
    </Sheet>
  );
}

const PERIOD_PREFS: { value: string; label: string }[] = [
  { value: 'latest', label: 'Latest month' }, { value: 'this-year', label: 'This year' }, { value: 'last-year', label: 'Last year' }, { value: 'all', label: 'All time' },
];
const PROFILE_COLORS: { value: string | null; label: string }[] = [
  { value: null, label: 'Default' }, { value: '#9f3d19', label: 'Rust' }, { value: '#327360', label: 'Green' }, { value: '#3b5f8a', label: 'Blue' }, { value: '#6b4f8a', label: 'Purple' }, { value: '#595e55', label: 'Grey' },
];

/** P4: the switcher, and P1: managing profiles. One sheet: the list, then one profile's accounts and preferences. */
export function ProfilesSheet({ ctx, open, onClose }: { ctx: Ctx; open: boolean; onClose: () => void }) {
  const [list, setList] = useState<Profile[]>(ctx.profiles);
  const [asks, setAsks] = useState<AskPrompt[]>([]);
  const [editing, setEditing] = useState<Profile | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<'business' | 'personal' | null>(null);
  const load = useCallback(async () => {
    setList(await books.profiles());
    setAsks(await books.askPrompts());
  }, []);
  useEffect(() => {
    if (open) load().catch(() => undefined);
    else { setEditing(null); setAdding(false); }
  }, [open, load]);
  const after = async () => {
    await load();
    await ctx.refresh();
  };
  const active = list.filter((p) => p.status === 'active');
  if (editing) {
    const p = list.find((x) => x.id === editing.id) ?? editing;
    return <ProfileDetailSheet ctx={ctx} p={p} onBack={() => { setEditing(null); load().catch(() => undefined); }} onClose={onClose} />;
  }
  return (
    <Sheet visible={open} title={adding ? 'Add profile' : 'Profiles'} onClose={onClose}>
      {adding ? (
        <>
          <Text style={s.label}>Name</Text>
          <TextInput style={s.input} value={name} onChangeText={setName} accessibilityLabel="Name" />
          <Choice<'business' | 'personal' | null> label="Start from" value={template}
            options={[{ value: null, label: 'Empty' }, { value: 'business', label: 'Business template' }, { value: 'personal', label: 'Personal template' }]}
            onChange={(t) => { setTemplate(t); if (!name.trim() && t) setName(t === 'business' ? 'Business' : 'Personal'); }} />
          <Btn kind="primary" label="Save" disabled={!name.trim()} style={{ marginTop: 20 }} onPress={() => ctx.run('', async () => {
            await books.addProfile(name, template);
            setAdding(false);
            setName('');
            setTemplate(null);
            await after();
            await ctx.reloadProfile();
          })} />
          <Btn label="Cancel" style={{ marginTop: 10 }} onPress={() => setAdding(false)} />
        </>
      ) : (
        <>
          {asks.map((a) => (
            <View key={a.ledger_account_id} style={[s.box, { paddingVertical: 12, gap: 8 }]}>
              <P>This account ({accountLabel({ account_name: a.name, account_mask: a.mask })}) is in {a.filters.join(' and ')}. Set new transactions to Ask?</P>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Btn label="Set to Ask" style={{ flex: 1 }} onPress={() => ctx.run('', async () => { await books.answerAsk(a.ledger_account_id, 'ask'); await after(); })} />
                <Btn label="Keep" style={{ flex: 1 }} onPress={() => ctx.run('', async () => { await books.answerAsk(a.ledger_account_id, 'keep'); await after(); })} />
              </View>
            </View>
          ))}
          <View style={s.box}>
            {active.map((p, i) => (
              <Pressable key={p.id} accessibilityRole="button" accessibilityState={{ selected: p.id === ctx.profile.profile_id }}
                accessibilityLabel={`${p.name}, ${p.accounts} ${p.accounts === 1 ? 'account' : 'accounts'}`}
                onPress={() => { onClose(); if (p.id !== ctx.profile.profile_id) ctx.switchProfile(p.id); }}
                style={[s.line, i > 0 && s.lineSep]}>
                <View style={{ flex: 1 }}>
                  <P style={p.id === ctx.profile.profile_id ? { color: C.rust, fontWeight: '600' } : undefined}>{p.name}</P>
                  <P small>{p.accounts} {p.accounts === 1 ? 'account' : 'accounts'}</P>
                </View>
                <Btn kind="link" label="Edit" a11y={`Edit ${p.name}`} onPress={() => setEditing(p)} />
              </Pressable>
            ))}
          </View>
          {list.some((p) => p.status === 'archived') && (
            <View style={s.box}>
              <Text style={[s.h3, { paddingTop: 14 }]}>Archived</Text>
              {list.filter((p) => p.status === 'archived').map((p) => (
                <View key={p.id} style={[s.line, s.lineSep]}>
                  <P style={{ flex: 1 }}>{p.name}</P>
                  <Btn kind="link" label="Edit" a11y={`Edit ${p.name}`} onPress={() => setEditing(p)} />
                </View>
              ))}
            </View>
          )}
          <Btn icon="add" label="Add profile" style={{ marginTop: 16 }} onPress={() => setAdding(true)} />
        </>
      )}
    </Sheet>
  );
}

function ProfileDetailSheet({ ctx, p, onBack, onClose }: { ctx: Ctx; p: Profile; onBack: () => void; onClose: () => void }) {
  const [rows, setRows] = useState<ProfileAccountRow[] | null>(null);
  const [prefs, setPrefs] = useState<Record<string, string>>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const load = useCallback(async () => {
    setRows(await books.profileAccounts(p.id));
    setPrefs(await books.profilePrefs(p.id));
  }, [p.id]);
  useEffect(() => { load().catch(() => undefined); }, [load]);
  const changed = async () => {
    await load();
    if (p.id === ctx.profile.profile_id) await ctx.reloadProfile();
  };
  const setMember = (a: ProfileAccountRow, f: UseFilter | null) => ctx.run('', async () => { await books.setProfileAccount(p.id, a.ledger_account_id, f); await changed(); });
  const setPref = (key: 'headline' | 'period' | 'color' | 'tiles', value: string | null) => ctx.run('', async () => {
    await books.setProfilePref(p.id, key, value);
    if (key === 'headline') await books.setProfilePref(p.id, 'tiles', null);
    await changed();
  });
  const headline = headlineFor(prefs, p.template);
  const allTiles = headline === 'cash' ? CASH_TILES : PNL_TILES;
  const shown = prefs.tiles?.split(',').filter(Boolean) ?? allTiles.map(([id]) => id);
  const master = p.kind === 'master';
  const del = () => Alert.alert(`Delete ${p.name}?`, 'Removes the profile, its account list and its preferences. Transactions and accounts stay in Master.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete profile', style: 'destructive', onPress: () => ctx.run('', async () => { await books.deleteProfile(p.id); onBack(); if (p.id === ctx.profile.profile_id) ctx.switchProfile(0); }) },
  ]);
  return (
    <Sheet visible title={p.name} onClose={onClose}>
      <Btn kind="link" label="‹ Profiles" onPress={onBack} style={{ alignSelf: 'flex-start', marginTop: 6 }} />
      {!master && (
        renaming != null ? (
          <>
            <Text style={s.label}>Name</Text>
            <TextInput style={s.input} value={renaming} onChangeText={setRenaming} accessibilityLabel="Name" />
            <Btn kind="primary" label="Save" disabled={!renaming.trim()} style={{ marginTop: 10 }} onPress={() => ctx.run('', async () => {
              await books.renameProfile(p.id, renaming);
              setRenaming(null);
              onBack();
              await ctx.reloadProfile();
            })} />
          </>
        ) : (
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
            <Btn label="Rename" style={{ flex: 1 }} onPress={() => setRenaming(p.name)} />
            <Btn label={p.status === 'active' ? 'Archive' : 'Restore'} style={{ flex: 1 }} onPress={() => ctx.run('', async () => {
              await books.archiveProfile(p.id, p.status === 'active');
              onBack();
              if (p.id === ctx.profile.profile_id) ctx.switchProfile(0);
            })} />
            <Btn label="Delete" style={{ flex: 1 }} onPress={del} />
          </View>
        )
      )}
      {!master && (
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
          <Btn label="Move up" style={{ flex: 1 }} onPress={() => ctx.run('', async () => { await books.moveProfile(p.id, -1); await changed(); })} />
          <Btn label="Move down" style={{ flex: 1 }} onPress={() => ctx.run('', async () => { await books.moveProfile(p.id, 1); await changed(); })} />
        </View>
      )}
      <View style={s.box}>
        <Text style={[s.h3, { paddingTop: 14 }]}>Accounts</Text>
        {master && <P quiet style={{ paddingBottom: 10 }}>Master always has every account.</P>}
        {rows?.length === 0 && <P quiet style={{ paddingBottom: 10 }}>No accounts yet</P>}
        {rows?.map((a, i) => (
          <View key={a.ledger_account_id} style={[{ paddingVertical: 12, gap: 6 }, i > 0 && s.lineSep]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <P>{accountLabel({ account_name: a.name, account_mask: a.mask })}</P>
                <P small>{[a.institution_name ?? (a.source === 'manual' ? 'Manual account' : null), a.archived ? 'Archived' : null,
                  a.also_in.length ? `Also in: ${a.also_in.join(', ')}` : null].filter(Boolean).join(' · ')}</P>
                {a.provisional && <Text style={s.warn}>Choose how this account belongs here</Text>}
              </View>
              {!master && <Switch accessibilityLabel={`${a.name} in ${p.name}`} value={a.member} onValueChange={(v) => setMember(a, v ? 'all' : null)} />}
            </View>
            {!master && a.member && (
              <Choice<UseFilter | null> label={`Transactions from ${a.name}`} value={a.provisional ? null : a.use_filter ?? 'all'}
                options={[...(a.provisional ? [{ value: null, label: 'Choose' }] : []),
                  ...(a.provisional ? a.conflict_with : (['all', 'business', 'personal'] as UseFilter[])).map((f) => ({ value: f, label: USE_FILTER_LABEL[f] }))]}
                onChange={(f) => { if (f) setMember(a, f); }} />
            )}
          </View>
        ))}
      </View>
      <View style={s.box}>
        <Text style={[s.h3, { paddingTop: 14 }]}>Preferences</Text>
        <Choice<'cash' | 'pnl'> label="Headline report" value={headline}
          options={[{ value: 'cash', label: 'Cash flow' }, { value: 'pnl', label: 'Business P&L' }]} onChange={(v) => setPref('headline', v)} />
        <Choice<string> label="Default period" value={prefs.period ?? 'latest'} options={PERIOD_PREFS} onChange={(v) => setPref('period', v)} />
        <Text style={s.label}>Dashboard tiles</Text>
        {allTiles.map(([id, label]) => (
          <View key={id} style={[s.line, { justifyContent: 'space-between' }]}>
            <P>{label}</P>
            <Switch accessibilityLabel={label} value={shown.includes(id)} onValueChange={(v) => {
              const next = allTiles.map(([t]) => t).filter((t) => (t === id ? v : shown.includes(t)));
              setPref('tiles', next.join(','));
            }} />
          </View>
        ))}
        <Choice<string | null> label="Colour" value={prefs.color ?? null} options={PROFILE_COLORS} onChange={(v) => setPref('color', v)} />
        <View style={{ height: 14 }} />
      </View>
    </Sheet>
  );
}
