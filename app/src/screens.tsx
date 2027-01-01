// Foxrain on iPhone: Ledger, Review, Reports, Rules and Banks, the transaction sheet
// and Preferences. Layout and behavior follow design/approved (Krowsingre Publishing).
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Pressable, ScrollView, Share, Switch, Text, TextInput, View,
} from 'react-native';
import type {
  AccountSuggestion, BankRow, Category, CategoryKind, DayTotals, DuplicateAction, Freshness, Pnl, Rule, RulePreview, TxnFilter, TxnRow,
} from '../../shared/ledger';
import { autoSortText, freshnessText, provisionalText } from '../../shared/ledger';
import {
  KIND_LABEL, SOURCE_LABEL, accountLabel, categoryColor, duplicateView, errorText, longDate, merchantName, money, monthLabel,
  provisionalLines, shortDate, signed, syncedAt, type Period,
} from '../../shared/format';
import { books } from './bank';
import { getAppToken, setAppToken } from './api';
import { Btn, C, Choice, Dot, P, Sheet, Spark, Tabs, Tile, s } from './ui';

export type Page = 'ledger' | 'review' | 'reports' | 'rules' | 'banks';
export type LedgerScope = { category?: number | 'none' | null; accountId?: string | null; itemId?: string | null; reportOnly?: boolean; search?: string };
type Toast = { text: string; undo?: () => Promise<void> };

export type Ctx = {
  period: Period;
  periodIds: { id: string; label: string }[];
  setPeriod: (id: string) => void;
  categories: Category[];
  version: number;
  review: { uncategorized: number; duplicates: number; total: number };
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

function Summary({ ctx, pnl, days }: { ctx: Ctx; pnl: Pnl | null; days: DayTotals[] }) {
  const provisional = !!pnl?.provisional;
  const { from, to } = ctx.period;
  return (
    <View style={{ marginTop: 20, borderWidth: 1, borderColor: '#e1e2d9', backgroundColor: '#f8f7f1', borderRadius: 17, padding: 19 }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
        <View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            <Dot color={C.green} />
            <Text style={{ fontSize: 13, fontWeight: '500', color: '#595e55' }}>Net profit</Text>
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
        {[
          ['Income', pnl?.income_cents, C.green],
          ['Expenses', pnl?.expense_cents, '#c66232'],
        ].map(([label, v, color], i) => (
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
    : row.pending ? 'Pending' : !row.is_business ? `${cat?.name ?? 'Uncategorized'} · Personal` : cat?.name ?? 'Uncategorized';
  const income = -row.amount_cents > 0;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${name}, ${signed(row.amount_cents)}, ${shortDate(row.date)}, ${status}`}
      onPress={() => ctx.open(row)}
      style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 69, paddingVertical: 12, borderTopWidth: 1, borderTopColor: C.line }, pressed && { backgroundColor: '#f6f5ef' }]}>
      <Tile name={name} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 16, fontWeight: '600', color: C.ink }} numberOfLines={1}>{name}</Text>
        <Text style={[s.small, { marginTop: 2 }, (!cat && row.is_business && !row.pending) || badge ? { color: C.warnText } : null]} numberOfLines={1}>
          {shortDate(row.date)} · {status}
        </Text>
      </View>
      <Text style={[s.num, { fontSize: 15, fontWeight: '600', color: income ? C.green : C.ink }]}>{signed(row.amount_cents)}</Text>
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
    (scope.accountId || scope.itemId) && 'One bank',
  ].filter(Boolean) as string[];

  const header = (
    <>
      <PageHead ctx={ctx} title="Transactions" sub="All accounts" />
      {fresh && <Btn kind="link" label={freshnessText(fresh)} onPress={() => ctx.go('banks')} style={{ alignSelf: 'flex-start' }} />}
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
              <P quiet>No transactions in {ctx.period.label}.</P>
              <Btn kind="primary" icon="add" label="Link bank" onPress={ctx.linkBank} />
            </View>
          )
        }
      />
      <FiltersSheet ctx={ctx} open={filtersOpen} onClose={() => setFiltersOpen(false)} showDuplicates={showDuplicates} setShowDuplicates={setShowDuplicates} />
    </>
  );
}

function FiltersSheet({ ctx, open, onClose, showDuplicates, setShowDuplicates }: {
  ctx: Ctx; open: boolean; onClose: () => void; showDuplicates: boolean; setShowDuplicates: (b: boolean) => void;
}) {
  const [search, setSearch] = useState(ctx.scope.search ?? '');
  const [banks, setBanks] = useState<BankRow[]>([]);
  useEffect(() => {
    if (open) {
      setSearch(ctx.scope.search ?? '');
      books.banks().then(setBanks).catch(() => setBanks([]));
    }
  }, [open, ctx.scope.search]);
  const accountOptions: { value: string; label: string; group?: string }[] = [{ value: '', label: 'All accounts' }];
  for (const b of banks) for (const a of b.account_list) accountOptions.push({ value: a.account_id, label: accountLabel({ account_name: a.name, account_mask: a.mask }), group: b.institution_name ?? 'Bank' });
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

const categoryOptions = (cats: Category[]) =>
  cats.map((c) => ({ value: c.id, label: c.name, group: KIND_LABEL[c.kind] }));

// ---- Review ---------------------------------------------------------------------

export function ReviewPage({ ctx }: { ctx: Ctx }) {
  const [tab, setTab] = useState<'all' | 'uncategorized' | 'duplicates'>('all');
  const [legacy, setLegacy] = useState<TxnRow[]>([]);
  const [pairing, setPairing] = useState<TxnRow | null>(null);
  useEffect(() => { books.legacyDecisions().then(setLegacy).catch(() => setLegacy([])); }, [ctx.version]);
  const r = ctx.review;
  const header = (
    <>
      <PageHead ctx={ctx} title="Review" sub={r.total ? `${r.total} ${r.total === 1 ? 'item' : 'items'} to review` : 'Nothing to review'} />
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 18, marginBottom: 10, gap: 8 }}>
        <Tabs
          items={[{ id: 'all', label: 'All', count: r.total }, { id: 'uncategorized', label: 'Uncategorized', count: r.uncategorized }, { id: 'duplicates', label: 'Duplicates', count: r.duplicates }]}
          value={tab}
          onChange={setTab}
        />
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
                <P>{merchantName(l)} {signed(l.amount_cents)}</P>
                <P small>{shortDate(l.date)} · {l.duplicate_status === 'legacy_both_real' ? 'You kept both' : 'You confirmed a copy'}</P>
              </View>
              <Btn label="Confirm" onPress={() => setPairing(l)} />
            </View>
          ))}
        </View>
      )}
    </>
  );
  return (
    <>
      <TxnList
        ctx={ctx}
        filter={{ from: ctx.period.from, to: ctx.period.to, review: tab }}
        header={header}
        empty={<P quiet>Nothing to review in {ctx.period.label}.</P>}
      />
      <LegacySheet ctx={ctx} row={pairing} onClose={() => setPairing(null)} />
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
    <Sheet visible title={`${merchantName(row)} ${signed(row.amount_cents)}`} onClose={onClose}>
      <P small>{longDate(row.date)} · {accountLabel(row)}</P>
      <P quiet style={{ marginTop: 14 }}>{row.duplicate_status === 'legacy_both_real' ? 'You kept both.' : 'You confirmed this is a copy.'} Pair it with:</P>
      {candidates?.map((c) => (
        <Btn key={c.transaction_id} label={`${merchantName(c)} ${signed(c.amount_cents)} · ${shortDate(c.date)} · ${accountLabel(c)}`} style={{ marginTop: 8 }} onPress={() => confirm(c.transaction_id)} />
      ))}
      {candidates && candidates.length === 0 && <P small style={{ marginTop: 8 }}>No matching transaction today.</P>}
      {candidates && <Btn label="Confirm without a pair" style={{ marginTop: 10 }} onPress={() => confirm(null)} />}
    </Sheet>
  );
}

// ---- Reports --------------------------------------------------------------------

export function ReportsPage({ ctx }: { ctx: Ctx }) {
  const { pnl, days } = usePnl(ctx);
  const csv = () => ctx.run('Exporting', async () => {
    const { csv: text } = await books.reportCsv(ctx.period.from, ctx.period.to);
    await Share.share({ title: `Foxrain profit and loss, ${ctx.period.label}.csv`, message: text });
  });
  const ex = pnl?.excluded;
  const parts = ex ? [
    ex.personal && `personal (${ex.personal})`,
    ex.pending && `pending (${ex.pending})`,
    pnl.uncategorized.count && `uncategorized (${pnl.uncategorized.count})`,
    ex.transfers && `transfers (${ex.transfers})`,
    ex.duplicates && `duplicates (${ex.duplicates})`,
  ].filter(Boolean) : [];
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 19, paddingBottom: 30 }}>
      <PageHead ctx={ctx} title="Profit & loss" sub="Posted business activity" />
      <Summary ctx={ctx} pnl={pnl} days={days} />
      {pnl?.provisional && (
        <View style={s.box}>
          <Text style={[s.h3, { paddingTop: 14 }]}>Provisional</Text>
          {provisionalLines(pnl).map((l) => <P key={l} small style={{ marginTop: 6 }}>{l}</P>)}
          <P small quiet style={{ marginTop: 6, paddingBottom: 14 }}>{provisionalText(pnl).join(' · ')}</P>
        </View>
      )}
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
  const groups: CategoryKind[] = ['income', 'expense', 'transfer'];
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
      {groups.map((k) => (
        <View key={k} style={s.box}>
          <Text style={[s.h3, { paddingVertical: 14 }]}>{KIND_LABEL[k]}</Text>
          {ctx.categories.filter((c) => c.kind === k).map((c) => (
            <View key={c.id} style={[s.line, s.lineSep, { minHeight: 44 }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, flex: 1 }}>
                <Dot color={categoryColor(c)} square />
                <P>{c.name}</P>
              </View>
              {c.tax_line && <P small>{c.tax_line}</P>}
            </View>
          ))}
        </View>
      ))}
      <NewRuleSheet ctx={ctx} open={newRule} onClose={() => setNewRule(false)} onSaved={load} />
      <NewCategorySheet ctx={ctx} open={newCat} onClose={() => setNewCat(false)} />
    </ScrollView>
  );
}

function NewRuleSheet({ ctx, open, onClose, onSaved }: { ctx: Ctx; open: boolean; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState('');
  const [cat, setCat] = useState<number | null>(null);
  const [preview, setPreview] = useState<RulePreview | null>(null);
  useEffect(() => {
    if (!open) { setText(''); setCat(null); setPreview(null); }
  }, [open]);
  useEffect(() => {
    const t = text.trim();
    if (!t) return setPreview(null);
    const h = setTimeout(() => books.rulePreview(t, cat).then(setPreview).catch(() => setPreview(null)), 250);
    return () => clearTimeout(h);
  }, [text, cat]);
  return (
    <Sheet visible={open} title="New rule" onClose={onClose}>
      <Text style={s.label}>Description contains</Text>
      <TextInput style={s.input} value={text} onChangeText={setText} autoCapitalize="none" autoCorrect={false} accessibilityLabel="Description contains" />
      {preview != null && <P small style={{ marginTop: 6 }}>Matches {preview.wins} uncategorized {preview.wins === 1 ? 'transaction' : 'transactions'}</P>}
      {preview != null && preview.lostToOtherRules > 0 && <P small>{preview.lostToOtherRules} more match but another rule fills them</P>}
      <Choice label="Category" value={cat} options={[{ value: null, label: 'Choose a category' }, ...categoryOptions(ctx.categories)]} onChange={setCat} />
      <Btn kind="primary" label="Save rule" disabled={!text.trim() || cat == null} style={{ marginTop: 20 }} onPress={() => ctx.run('', async () => {
        const n = await books.addRule(text.trim(), cat!);
        onClose();
        onSaved();
        await ctx.refresh();
        ctx.toast(`Rule added · ${n} categorized`);
      })} />
    </Sheet>
  );
}

function NewCategorySheet({ ctx, open, onClose }: { ctx: Ctx; open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<CategoryKind>('expense');
  useEffect(() => { if (!open) { setName(''); setKind('expense'); } }, [open]);
  return (
    <Sheet visible={open} title="New category" onClose={onClose}>
      <Text style={s.label}>Name</Text>
      <TextInput style={s.input} value={name} onChangeText={setName} accessibilityLabel="Name" />
      <Choice label="Type" value={kind} options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Not income or expense' }]} onChange={setKind} />
      <Btn kind="primary" label="Save category" disabled={!name.trim()} style={{ marginTop: 20 }} onPress={() => ctx.run('', async () => {
        await books.addCategory(name.trim(), kind);
        onClose();
        await ctx.refresh();
        ctx.toast('Category added');
      })} />
    </Sheet>
  );
}

// ---- Banks ----------------------------------------------------------------------

export function BanksPage({ ctx }: { ctx: Ctx }) {
  const [banks, setBanks] = useState<BankRow[] | null>(null);
  const [fresh, setFresh] = useState<Freshness | null>(null);
  const [suggestions, setSuggestions] = useState<AccountSuggestion[]>([]);
  useEffect(() => {
    books.banks().then(setBanks).catch(() => setBanks([]));
    books.freshness().then(setFresh).catch(() => setFresh(null));
    books.accountSuggestions().then(setSuggestions).catch(() => setSuggestions([]));
  }, [ctx.version]);
  const stale = new Set(fresh?.needsAttention.map((b) => b.item_id));
  const answer = (sg: AccountSuggestion, d: 'same' | 'different') => ctx.run('', async () => {
    await books.decideAccounts(sg.a.account_id, sg.b.account_id, d);
    await ctx.refresh();
    ctx.toast(d === 'same' ? 'Marked as the same account' : 'Marked as different accounts');
  });
  const remove = (b: BankRow) => {
    const name = b.institution_name ?? 'this bank';
    Alert.alert(`Remove ${name}?`, `This disconnects the bank and deletes its ${b.transactions.toLocaleString()} transactions from this iPhone. Your bank account is not affected.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => ctx.run('Removing', async () => { await books.removeBank(b.item_id); ctx.toast(`${name} removed`); }) },
    ]);
  };
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 19, paddingBottom: 30 }}>
      <PageHead ctx={ctx} title="Banks" sub={fresh ? freshnessText(fresh) : ''} right={<View />} />
      <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
        <Btn kind="primary" icon="add" label="Link bank" onPress={ctx.linkBank} style={{ flex: 1 }} />
        <Btn icon="sync" label="Sync all" onPress={ctx.sync} disabled={!banks?.length} style={{ flex: 1 }} />
      </View>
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
      <P quiet style={{ marginTop: 18 }}>Each device keeps its own books. Changes made here don’t reach Windows.</P>
    </ScrollView>
  );
}

// ---- Transaction sheet -----------------------------------------------------------

export function TxnSheet({ ctx, row, onClose }: { ctx: Ctx; row: TxnRow | null; onClose: () => void }) {
  const [category, setCategory] = useState<number | null>(null);
  const [business, setBusiness] = useState(true);
  const [note, setNote] = useState('');
  const [makeRule, setMakeRule] = useState(false);
  const [kept, setKept] = useState<TxnRow | null>(null);
  useEffect(() => {
    if (!row) return;
    setCategory(row.category_id);
    setBusiness(!!row.is_business);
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

  const saveFields = async () => {
    if (category !== row.category_id) await books.setCategory(row.transaction_id, category);
    if (business !== !!row.is_business) await books.setBusiness(row.transaction_id, business);
    if (note !== (row.note ?? '')) await books.setNote(row.transaction_id, note);
    if (makeRule && changedCategory) return books.addRule(row.merchant || row.description || name, category!);
    return null;
  };
  const save = () => ctx.run('', async () => {
    const n = await saveFields();
    onClose();
    await ctx.refresh();
    ctx.toast(n == null ? 'Changes saved' : `Changes saved · rule added, ${n} more categorized`);
  });
  const decide = (d: DuplicateAction, done: string) => ctx.run('', async () => {
    await saveFields();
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
  const detail = (r: TxnRow) => `${longDate(r.date)} · ${accountLabel(r)}${r.institution_name ? ` · ${r.institution_name}` : ''} · ${r.pending ? 'Pending' : 'Posted'}`;

  return (
    <Sheet visible title={name} onClose={onClose}>
      <Text style={[s.h2, s.num, { fontSize: 27 }, -row.amount_cents > 0 && { color: C.green }]}>{signed(row.amount_cents)}</Text>
      <P small style={{ marginTop: 4 }}>{detail(row)}</P>
      {row.description && row.description !== name && <P small>{row.description}</P>}
      {dup && (
        <>
          <P quiet style={{ marginTop: 14 }}>{dv!.text}</P>
          {kept && row.duplicate_status === 'possible' && (
            <P small style={{ marginTop: 6 }}>Other charge: {merchantName(kept)} {money(Math.abs(kept.amount_cents))} · {accountLabel(kept)} · {shortDate(kept.date)}</P>
          )}
          {kept && kept.category_id !== row.category_id && (
            <P small style={{ marginTop: 6 }}>Kept copy: {kept.category_id == null ? 'Uncategorized' : cats.get(kept.category_id)} · {kept.is_business ? 'Business' : 'Personal'}</P>
          )}
        </>
      )}
      <Choice label="Category" value={category} options={[{ value: null, label: 'Uncategorized' }, ...categoryOptions(ctx.categories)]} onChange={setCategory} />
      {row.category_source && category === row.category_id && <P small style={{ marginTop: 6 }}>{SOURCE_LABEL[row.category_source] ?? ''}</P>}
      {manualBlank && category == null && <Btn kind="link" label="Let rules and auto sort choose" onPress={release} style={{ alignSelf: 'flex-start' }} />}
      {changedCategory && (
        <View style={[s.line, { minHeight: 48 }]}>
          <P style={{ flex: 1 }}>Always put “{row.merchant || name}” in {cats.get(category!)}</P>
          <Switch value={makeRule} onValueChange={setMakeRule} accessibilityLabel="Make a rule" />
        </View>
      )}
      <Choice label="Use" value={business ? 'b' : 'p'} options={[{ value: 'b', label: 'Business' }, { value: 'p', label: 'Personal' }]} onChange={(v) => setBusiness(v === 'b')} />
      <Text style={s.label}>Note</Text>
      <TextInput style={s.input} value={note} onChangeText={setNote} accessibilityLabel="Note" />
      {dv && row.duplicate_status === 'possible' ? (
        dv.actions.map((a, i) => (
          <Btn key={a.action} kind={i === 0 ? 'primary' : undefined} label={a.label} style={{ marginTop: i === 0 ? 20 : 10 }} onPress={() => decide(a.action, a.done)} />
        ))
      ) : (
        <>
          <Btn kind="primary" label="Save" style={{ marginTop: 20 }} onPress={save} />
          {dv?.actions.map((a) => <Btn key={a.action} label={a.label} style={{ marginTop: 10 }} onPress={() => decide(a.action, a.done)} />)}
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
        <Btn key={d.transaction_id} label={`${merchantName(d)} ${signed(d.amount_cents)} · ${shortDate(d.date)}`} style={{ marginTop: 8 }}
          onPress={() => { onClose(); ctx.open(d); }} />
      ))}
      <Text style={[s.h3, { marginTop: 22 }]}>About</Text>
      <P small>Foxrain {version} · Krowsingre Publishing</P>
    </Sheet>
  );
}

