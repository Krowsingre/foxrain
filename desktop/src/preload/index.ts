// The only functions the Foxrain window can call. No tokens or database
// handles cross this bridge.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { UpdateState } from '../main';
import type {
  AccountSuggestion, AutoSortResult, BankRow, Category, CategoryKind, DayTotals, DuplicateAction, Freshness, Pnl, Rule,
  RulePreview, SyncSummary, TxnFilter, TxnRow,
} from '../../../shared/ledger';

const call = <T,>(channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args) as Promise<T>;

const foxrain = {
  setupStatus: () => call<{ configured: boolean; serverUrl: string }>('setup:status'),
  saveSetup: (serverUrl: string, token: string) => call<void>('setup:save', serverUrl, token),

  linkToken: () => call<string>('bank:linkToken'),
  bankLinked: (publicToken: string, institution: string | null, institutionId: string | null) =>
    call<number>('bank:linked', publicToken, institution, institutionId),
  syncAll: () => call<SyncSummary>('bank:syncAll'),
  syncBank: (itemId: string) => call<number>('bank:sync', itemId),
  lastSynced: () => call<string | null>('bank:lastSynced'),
  autoSort: () => call<AutoSortResult>('ledger:autoSort'),
  banks: () => call<BankRow[]>('bank:list'),
  freshness: () => call<Freshness>('bank:freshness'),
  accountSuggestions: () => call<AccountSuggestion[]>('bank:accountSuggestions'),
  decideAccounts: (a: string, b: string, d: 'same' | 'different') => call<void>('bank:decideAccounts', a, b, d),
  removeBank: (itemId: string) => call<void>('bank:remove', itemId),

  transactions: (filter: TxnFilter) => call<TxnRow[]>('ledger:transactions', filter),
  count: (filter: TxnFilter) => call<number>('ledger:count', filter),
  transaction: (id: string) => call<TxnRow | null>('ledger:transaction', id),
  months: () => call<string[]>('ledger:months'),
  reviewCounts: (from: string, to: string) => call<{ uncategorized: number; duplicates: number; total: number }>('ledger:reviewCounts', from, to),
  decideDuplicate: (id: string, d: DuplicateAction) => call<void>('ledger:decideDuplicate', id, d),
  legacyDecisions: () => call<TxnRow[]>('ledger:legacyDecisions'),
  duplicateCandidates: (id: string) => call<TxnRow[]>('ledger:duplicateCandidates', id),
  confirmLegacyDecision: (id: string, other: string | null) => call<void>('ledger:confirmLegacyDecision', id, other),
  releaseCategory: (id: string) => call<void>('ledger:releaseCategory', id),
  confirmedDuplicates: () => call<TxnRow[]>('ledger:confirmedDuplicates'),
  setNote: (id: string, note: string) => call<void>('ledger:setNote', id, note),
  categories: () => call<Category[]>('ledger:categories'),
  addCategory: (name: string, kind: CategoryKind) => call<void>('ledger:addCategory', name, kind),
  setCategory: (txnId: string, categoryId: number | null) => call<void>('ledger:setCategory', txnId, categoryId),
  setBusiness: (txnId: string, isBusiness: boolean) => call<void>('ledger:setBusiness', txnId, isBusiness),
  duplicateCount: () => call<number>('ledger:duplicateCount'),
  setNotDuplicate: (txnId: string, notDuplicate: boolean) => call<void>('ledger:setNotDuplicate', txnId, notDuplicate),

  rules: () => call<Rule[]>('rules:list'),
  addRule: (text: string, categoryId: number) => call<number>('rules:add', text, categoryId),
  deleteRule: (id: number) => call<void>('rules:delete', id),
  rulePreview: (text: string, categoryId: number | null) => call<RulePreview>('rules:preview', text, categoryId),

  pnl: (from: string, to: string) => call<Pnl>('report:pnl', from, to),
  daily: (from: string, to: string) => call<DayTotals[]>('report:daily', from, to),
  exportCsv: (kind: 'report' | 'list', filter: TxnFilter, label: string) =>
    call<{ path: string; count: number } | null>('export:csv', kind, filter, label),

  appVersion: () => call<string>('app:version'),
  ledgerStatus: () => call<{ state: 'upgrading' | 'ready' | 'read-only' | 'newer' | 'failed'; message: string | null }>('ledger:status'),
  prefs: () => call<{ checkUpdatesOnLaunch: boolean }>('prefs:get'),
  setPrefs: (p: { checkUpdatesOnLaunch?: boolean }) => call<{ checkUpdatesOnLaunch: boolean }>('prefs:set', p),
  updateState: () => call<UpdateState>('update:state'),
  checkForUpdate: () => call<void>('update:check'),
  installUpdate: () => call<void>('update:install'),
  onUpdateState: (fn: (s: UpdateState) => void) => {
    const listener = (_e: IpcRendererEvent, s: UpdateState) => fn(s);
    ipcRenderer.on('update:state', listener);
    return () => {
      ipcRenderer.removeListener('update:state', listener);
    };
  },
};

export type FoxrainBridge = typeof foxrain;

contextBridge.exposeInMainWorld('foxrain', foxrain);
