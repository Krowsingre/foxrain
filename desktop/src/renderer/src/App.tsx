import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  formatMoney,
  type BankRow, type Category, type CategoryKind, type Pnl, type Rule, type TxnRow, type TxnSort,
} from '../../../../shared/ledger';
import type { FoxrainBridge } from '../../preload';
import type { UpdateState } from '../../main';
import { openPlaidLink } from './plaid';

declare global {
  interface Window {
    foxrain: FoxrainBridge;
  }
}

const fx = window.foxrain;

export default function App() {
  const [configured, setConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    fx.setupStatus().then((s) => setConfigured(s.configured));
  }, []);

  if (configured === null) return null;
  return configured ? <Main /> : <Setup onDone={() => setConfigured(true)} />;
}

function Setup({ onDone }: { onDone: () => void }) {
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await fx.saveSetup(url, token);
      onDone();
    } catch (err) {
      setError(message(err));
    }
  };

  return (
    <form className="setup" onSubmit={save}>
      <h1>Connect to your Foxrain server</h1>
      <p className="muted">Use the Worker address and the app token you set on Cloudflare.</p>
      <label>
        Server address
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://foxrain-server.you.workers.dev" required />
      </label>
      <label>
        App token
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} required />
      </label>
      {error && <p className="error">{error}</p>}
      <button type="submit">Save</button>
    </form>
  );
}

// ---- main window ---------------------------------------------------------------

type Tab = 'transactions' | 'report' | 'rules' | 'banks' | 'prefs';
const TABS: { id: Tab; label: string }[] = [
  { id: 'transactions', label: 'Transactions' },
  { id: 'report', label: 'Profit & loss' },
  { id: 'rules', label: 'Rules & categories' },
  { id: 'banks', label: 'Banks' },
  { id: 'prefs', label: 'Preferences' },
];

function Main() {
  const [tab, setTab] = useState<Tab>('transactions');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [version, setVersion] = useState(0); // bump to make tabs reload
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');

  const refresh = useCallback(async () => {
    setCategories(await fx.categories());
    setVersion((v) => v + 1);
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  const autoSort = () =>
    run('Sorting…', fx.autoSort, (n) => `${n} transaction${n === 1 ? '' : 's'} sorted`);

  const run = async (label: string, fn: () => Promise<number | null>, done?: (n: number) => string) => {
    setBusy(true);
    setStatus(label);
    try {
      const n = await fn();
      await refresh();
      setStatus(n == null ? '' : done ? done(n) : `${n} change${n === 1 ? '' : 's'} saved`);
    } catch (err) {
      setStatus(message(err));
    } finally {
      setBusy(false);
    }
  };

  const linkBank = () =>
    run('Opening bank login…', async () => {
      const result = await openPlaidLink(await fx.linkToken());
      if (!result) return null;
      setStatus('Saving transactions…');
      return fx.bankLinked(result.publicToken, result.institution);
    });

  return (
    <div className="main">
      <header>
        <h1>Foxrain</h1>
        <button disabled={busy} onClick={linkBank}>Link bank</button>
        <button disabled={busy} onClick={() => run('Syncing…', fx.syncAll)}>Sync</button>
        <button disabled={busy} onClick={autoSort}>Auto sort</button>
        <span className="muted">{status}</span>
        <UpdateControl />
      </header>
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? 'tab active' : 'tab'} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>
      <main>
        {tab === 'transactions' && (
          <Transactions
            categories={categories}
            version={version}
            categoryFilter={categoryFilter}
            setCategoryFilter={setCategoryFilter}
          />
        )}
        {tab === 'report' && (
          <Report
            version={version}
            busy={busy}
            onAutoSort={autoSort}
            onReviewUncategorized={() => {
              setCategoryFilter('none');
              setTab('transactions');
            }}
          />
        )}
        {tab === 'rules' && <Rules categories={categories} version={version} onChanged={refresh} />}
        {tab === 'banks' && <Banks version={version} onChanged={refresh} />}
        {tab === 'prefs' && <Preferences />}
      </main>
    </div>
  );
}

// ---- updates -------------------------------------------------------------------

function UpdateControl() {
  const [version, setVersion] = useState('');
  const [u, setU] = useState<UpdateState>({ state: 'idle' });

  useEffect(() => {
    fx.appVersion().then(setVersion);
    fx.updateState().then(setU);
    return fx.onUpdateState(setU);
  }, []);

  let body: React.ReactNode;
  switch (u.state) {
    case 'checking':
      body = <span className="muted">Checking for updates…</span>;
      break;
    case 'available':
      body = <button onClick={() => fx.installUpdate()}>Update to {u.version}</button>;
      break;
    case 'updating':
      body = null;
      break;
    case 'updated':
      body = <button className="link" onClick={() => fx.checkForUpdate()}>Updated to {u.version}</button>;
      break;
    case 'none':
      body = <button className="link" onClick={() => fx.checkForUpdate()}>Up to date · check again</button>;
      break;
    case 'error':
      body = (
        <button className="link" title={u.message} onClick={() => fx.checkForUpdate()}>
          Couldn’t check for updates ({u.message}) · try again
        </button>
      );
      break;
    case 'unsupported':
      body = <span className="muted">Updates work in the installed app</span>;
      break;
    default:
      body = <button className="link" onClick={() => fx.checkForUpdate()}>Check for updates</button>;
  }

  return (
    <div className="update">
      {u.state === 'updating' && (
        <div className="updating">
          <div>Updating to {u.version}… {u.percent}%</div>
          <div className="bar"><div style={{ width: `${u.percent}%` }} /></div>
        </div>
      )}
      {body}
      <span className="muted small">v{version}</span>
    </div>
  );
}

function Preferences() {
  const [prefs, setPrefs] = useState<{ checkUpdatesOnLaunch: boolean } | null>(null);
  const [version, setVersion] = useState('');

  useEffect(() => {
    fx.prefs().then(setPrefs);
    fx.appVersion().then(setVersion);
  }, []);

  if (!prefs) return null;
  return (
    <div className="prefs">
      <section>
        <h2>Updates</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={prefs.checkUpdatesOnLaunch}
            onChange={async (e) => setPrefs(await fx.setPrefs({ checkUpdatesOnLaunch: e.target.checked }))}
          />
          Update on launch
        </label>
        <div className="toolbar flush">
          <button className="quiet" onClick={() => fx.checkForUpdate()}>Check for updates</button>
          <span className="muted">Current version: {version}</span>
        </div>
      </section>
    </div>
  );
}

// ---- transactions --------------------------------------------------------------

function CategorySelect({ categories, value, onChange }: {
  categories: Category[];
  value: number | null;
  onChange: (id: number | null) => void;
}) {
  const groups: { kind: CategoryKind; label: string }[] = [
    { kind: 'income', label: 'Income' },
    { kind: 'expense', label: 'Expenses' },
    { kind: 'transfer', label: 'Not income or expense' },
  ];
  return (
    <select className={value == null ? 'unset' : ''} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">Uncategorized</option>
      {groups.map((g) => (
        <optgroup key={g.kind} label={g.label}>
          {categories.filter((c) => c.kind === g.kind).map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

type Suggestion = { text: string; categoryId: number; categoryName: string };

type CategoryFilter = 'all' | 'none' | number;

const SORTS: { id: TxnSort; label: string }[] = [
  { id: 'date', label: 'Date' },
  { id: 'description', label: 'Description' },
  { id: 'category', label: 'Category' },
];

function Transactions({ categories, version, categoryFilter, setCategoryFilter }: {
  categories: Category[];
  version: number;
  categoryFilter: CategoryFilter;
  setCategoryFilter: (v: CategoryFilter) => void;
}) {
  const [rows, setRows] = useState<TxnRow[]>([]);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ by: TxnSort; descending: boolean }>({ by: 'date', descending: true });
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [duplicates, setDuplicates] = useState(0);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [note, setNote] = useState('');

  const reload = useCallback(async () => {
    setRows(
      await fx.transactions({
        search,
        category: categoryFilter === 'all' ? null : categoryFilter,
        showDuplicates,
        sort: sort.by,
        descending: sort.descending,
        limit: 2000,
      }),
    );
    setDuplicates(await fx.duplicateCount());
  }, [search, categoryFilter, showDuplicates, sort]);
  useEffect(() => {
    reload();
  }, [reload, version]);

  const sortBy = (by: TxnSort) =>
    setSort((s) => (s.by === by ? { by, descending: !s.descending } : { by, descending: by === 'date' || by === 'amount' }));

  const header = (by: TxnSort, label: string, className = '') => (
    <th className={`sortable ${sort.by === by ? 'sorted' : ''} ${className}`} onClick={() => sortBy(by)}>
      {label}
      {sort.by === by ? (sort.descending ? ' ▼' : ' ▲') : ''}
    </th>
  );

  const changeCategory = async (r: TxnRow, id: number | null) => {
    await fx.setCategory(r.transaction_id, id);
    // Update in place so the row doesn't jump while categorizing a list.
    setRows((rs) => rs.map((x) => (x.transaction_id === r.transaction_id ? { ...x, category_id: id } : x)));
    const text = r.merchant ?? r.description;
    const cat = categories.find((c) => c.id === id);
    setNote('');
    setSuggestion(text && cat ? { text, categoryId: cat.id, categoryName: cat.name } : null);
  };

  const makeRule = async (s: Suggestion) => {
    const n = await fx.addRule(s.text, s.categoryId);
    setSuggestion(null);
    setNote(`Rule added. ${n} more transaction${n === 1 ? '' : 's'} put in ${s.categoryName}.`);
    await reload();
  };

  const toggleBusiness = async (r: TxnRow) => {
    const next = !r.is_business;
    await fx.setBusiness(r.transaction_id, next);
    setRows((rs) => rs.map((x) => (x.transaction_id === r.transaction_id ? { ...x, is_business: next ? 1 : 0 } : x)));
  };

  const notDuplicate = async (r: TxnRow) => {
    await fx.setNotDuplicate(r.transaction_id, true);
    await reload();
  };

  return (
    <>
      <div className="toolbar">
        <input className="search" placeholder="Search transactions" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select
          value={String(categoryFilter)}
          onChange={(e) => {
            const v = e.target.value;
            setCategoryFilter(v === 'all' || v === 'none' ? v : Number(v));
          }}
        >
          <option value="all">All categories</option>
          <option value="none">Uncategorized</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {duplicates > 0 && (
          <label className="check">
            <input type="checkbox" checked={showDuplicates} onChange={(e) => setShowDuplicates(e.target.checked)} />
            Show duplicates ({duplicates})
          </label>
        )}
        <span className="muted">{rows.length} shown</span>
      </div>
      {suggestion && (
        <div className="banner">
          Always put “{suggestion.text}” in {suggestion.categoryName}?
          <button onClick={() => makeRule(suggestion)}>Make a rule</button>
          <button className="quiet" onClick={() => setSuggestion(null)}>No thanks</button>
        </div>
      )}
      {note && <div className="banner">{note}</div>}
      {rows.length === 0 ? (
        <p className="muted empty">
          {categoryFilter === 'none' ? 'Everything is categorized.' : categoryFilter === 'all' ? 'No transactions yet. Link a bank to start.' : 'None.'}
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              {SORTS.map((h) => <Fragment key={h.id}>{header(h.id, h.label)}</Fragment>)}
              <th>Business</th>
              {header('amount', 'Amount', 'num')}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.transaction_id} className={r.duplicate_of ? 'duplicate' : r.is_business ? '' : 'personal'}>
                <td className="nowrap">{r.date}</td>
                <td>
                  {r.merchant ?? r.description}
                  {r.pending ? <span className="muted"> (pending)</span> : null}
                  {r.duplicate_of ? (
                    <>
                      <span className="tag">Duplicate</span>
                      <button className="link" onClick={() => notDuplicate(r)}>Not a duplicate</button>
                    </>
                  ) : null}
                  <div className="sub">{r.account_name}</div>
                </td>
                <td>
                  <CategorySelect categories={categories} value={r.category_id} onChange={(id) => changeCategory(r, id)} />
                </td>
                <td className="center">
                  <input type="checkbox" checked={!!r.is_business} onChange={() => toggleBusiness(r)} aria-label="Business" />
                </td>
                <td className={`num nowrap ${r.amount_cents < 0 ? 'income' : ''}`}>{formatMoney(-r.amount_cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

// ---- profit & loss -------------------------------------------------------------

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

type RangeId = 'this-month' | 'last-month' | 'this-year' | 'last-year' | 'last-12' | 'all' | 'custom';
const RANGES: { id: RangeId; label: string }[] = [
  { id: 'this-month', label: 'This month' },
  { id: 'last-month', label: 'Last month' },
  { id: 'this-year', label: 'This year' },
  { id: 'last-year', label: 'Last year' },
  { id: 'last-12', label: 'Last 12 months' },
  { id: 'all', label: 'All time' },
  { id: 'custom', label: 'Custom…' },
];

function rangeDates(id: RangeId): [string, string] {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth();
  switch (id) {
    case 'this-month': return [iso(new Date(y, m, 1)), iso(new Date(y, m + 1, 0))];
    case 'last-month': return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
    case 'this-year': return [`${y}-01-01`, `${y}-12-31`];
    case 'last-year': return [`${y - 1}-01-01`, `${y - 1}-12-31`];
    case 'last-12': return [iso(new Date(y, m - 11, 1)), iso(new Date(y, m + 1, 0))];
    default: return ['1900-01-01', '2999-12-31'];
  }
}

const usd = (cents: number) =>
  `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function Report({ version, busy, onAutoSort, onReviewUncategorized }: {
  version: number;
  busy: boolean;
  onAutoSort: () => void;
  onReviewUncategorized: () => void;
}) {
  const [range, setRange] = useState<RangeId>('this-year');
  const [custom, setCustom] = useState<[string, string]>(() => rangeDates('this-month'));
  const [pnl, setPnl] = useState<Pnl | null>(null);
  const [note, setNote] = useState('');
  const [from, to] = useMemo(() => (range === 'custom' ? custom : rangeDates(range)), [range, custom]);

  useEffect(() => {
    if (from && to) fx.pnl(from, to).then(setPnl);
  }, [from, to, version]);

  const exportCsv = async () => {
    try {
      const path = await fx.exportCsv(from, to);
      setNote(path ? `Saved ${path}` : '');
    } catch (err) {
      setNote(message(err));
    }
  };

  return (
    <div className="report">
      <div className="toolbar">
        <select value={range} onChange={(e) => setRange(e.target.value as RangeId)}>
          {RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
        </select>
        {range === 'custom' && (
          <>
            <input type="date" value={custom[0]} onChange={(e) => setCustom([e.target.value, custom[1]])} />
            <span className="muted">to</span>
            <input type="date" value={custom[1]} onChange={(e) => setCustom([custom[0], e.target.value])} />
          </>
        )}
        <button className="quiet" onClick={exportCsv}>Export CSV</button>
        <span className="muted">{note}</span>
      </div>
      {pnl && (
        <div className="pnl">
          {pnl.uncategorized.count > 0 && (
            <div className="banner warn">
              {pnl.uncategorized.count} business transaction{pnl.uncategorized.count === 1 ? ' isn’t' : 's aren’t'} categorized
              yet ({usd(pnl.uncategorized.money_in_cents)} in, {usd(pnl.uncategorized.money_out_cents)} out) and
              {pnl.uncategorized.count === 1 ? ' is' : ' are'} not in these totals.
              <div className="toolbar flush">
                <button disabled={busy} onClick={onAutoSort}>Auto sort</button>
                <button className="quiet" onClick={onReviewUncategorized}>Sort manually</button>
              </div>
            </div>
          )}
          <Section title="Income" lines={pnl.income} total={pnl.income_cents} />
          <Section title="Expenses" lines={pnl.expenses} total={pnl.expense_cents} />
          <div className={`net ${pnl.net_cents < 0 ? 'loss' : ''}`}>
            <span>{pnl.net_cents < 0 ? 'Net loss' : 'Net profit'}</span>
            <span>{usd(pnl.net_cents)}</span>
          </div>
          <p className="muted small">
            Counts business transactions that have posted (pending ones are left out). Transfers and card payments
            are not income or expenses. This is a bookkeeping summary, not tax advice.
          </p>
        </div>
      )}
    </div>
  );
}

function Section({ title, lines, total }: { title: string; lines: Pnl['income']; total: number }) {
  return (
    <section>
      <h2>{title}</h2>
      {lines.length === 0 ? (
        <p className="muted small">None in this period.</p>
      ) : (
        <table>
          <tbody>
            {lines.map((l) => (
              <tr key={l.category_id ?? l.name}>
                <td>{l.name} <span className="muted small">({l.count})</span></td>
                <td className="num">{usd(l.total_cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="total"><span>Total {title.toLowerCase()}</span><span>{usd(total)}</span></div>
    </section>
  );
}

// ---- rules & categories --------------------------------------------------------

function Rules({ categories, version, onChanged }: { categories: Category[]; version: number; onChanged: () => Promise<void> }) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [text, setText] = useState('');
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [catName, setCatName] = useState('');
  const [catKind, setCatKind] = useState<CategoryKind>('expense');
  const [note, setNote] = useState('');

  useEffect(() => {
    fx.rules().then(setRules);
  }, [version]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || categoryId == null) return;
    try {
      const n = await fx.addRule(text, categoryId);
      setNote(`Rule added. It categorized ${n} transaction${n === 1 ? '' : 's'}.`);
      setText('');
      await onChanged();
    } catch (err) {
      setNote(message(err));
    }
  };

  const addCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await fx.addCategory(catName, catKind);
      setNote(`Added category ${catName.trim()}.`);
      setCatName('');
      await onChanged();
    } catch (err) {
      setNote(message(err).includes('UNIQUE') ? 'That category already exists.' : message(err));
    }
  };

  return (
    <div className="rules">
      <section>
        <h2>Auto-categorize rules</h2>
        <p className="muted small">
          When a transaction’s merchant or description contains the text, it goes in the category. Rules never change a
          category you picked yourself, and they run on every sync.
        </p>
        <form className="toolbar" onSubmit={add}>
          <input placeholder="Text, e.g. Uber" value={text} onChange={(e) => setText(e.target.value)} />
          <CategorySelect categories={categories} value={categoryId} onChange={setCategoryId} />
          <button type="submit" disabled={!text.trim() || categoryId == null}>Add rule</button>
        </form>
        {note && <div className="banner">{note}</div>}
        {rules.length === 0 ? (
          <p className="muted small">No rules yet. You can also make one from the Transactions tab after picking a category.</p>
        ) : (
          <table>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id}>
                  <td>Contains “{r.match_text}”</td>
                  <td>{r.category_name}</td>
                  <td className="num">
                    <button className="quiet" onClick={async () => { await fx.deleteRule(r.id); await onChanged(); }}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section>
        <h2>Categories</h2>
        <form className="toolbar" onSubmit={addCategory}>
          <input placeholder="New category name" value={catName} onChange={(e) => setCatName(e.target.value)} />
          <select value={catKind} onChange={(e) => setCatKind(e.target.value as CategoryKind)}>
            <option value="expense">Expense</option>
            <option value="income">Income</option>
            <option value="transfer">Not income or expense</option>
          </select>
          <button type="submit" disabled={!catName.trim()}>Add category</button>
        </form>
        <table>
          <tbody>
            {categories.map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td>
                <td className="muted">{c.kind === 'transfer' ? 'Not income or expense' : c.kind === 'income' ? 'Income' : 'Expense'}</td>
                <td className="muted">{c.tax_line ? `Schedule C ${c.tax_line}` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

// ---- banks ---------------------------------------------------------------------

function Banks({ version, onChanged }: { version: number; onChanged: () => Promise<void> }) {
  const [banks, setBanks] = useState<BankRow[]>([]);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [note, setNote] = useState('');

  useEffect(() => {
    fx.banks().then(setBanks);
  }, [version]);

  const remove = async (b: BankRow) => {
    setNote('Removing…');
    try {
      await fx.removeBank(b.item_id);
      setConfirming(null);
      setNote(`Removed ${b.institution_name ?? 'the bank'}.`);
      await onChanged();
    } catch (err) {
      setNote(message(err));
    }
  };

  return (
    <div className="banks">
      {note && <div className="banner">{note}</div>}
      {banks.length === 0 ? (
        <p className="muted empty">No banks linked. Use Link bank above.</p>
      ) : (
        <table>
          <thead>
            <tr><th>Bank</th><th>Linked</th><th className="num">Accounts</th><th className="num">Transactions</th><th /></tr>
          </thead>
          <tbody>
            {banks.map((b) => (
              <tr key={b.item_id}>
                <td>{b.institution_name ?? 'Bank'}</td>
                <td className="muted">{b.linked_at.slice(0, 10)}</td>
                <td className="num">{b.accounts}</td>
                <td className="num">{b.transactions}</td>
                <td className="num">
                  {confirming === b.item_id ? (
                    <span className="confirm">
                      Disconnect and delete its {b.transactions} transactions from Foxrain?
                      <button className="danger" onClick={() => remove(b)}>Yes, remove</button>
                      <button className="quiet" onClick={() => setConfirming(null)}>Cancel</button>
                    </span>
                  ) : (
                    <button className="quiet" onClick={() => setConfirming(b.item_id)}>Remove</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const message = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
