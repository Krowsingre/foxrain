// The only functions the Foxrain window can call. No tokens or database
// handles cross this bridge.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { UpdateState } from '../main';
import type { RestorePreview } from '../main/backup-restore';
import type {
  AccountSuggestion, AccountUse, AssessmentRow, AutoSortResult, BankRow, Category, CategoryScope, Flexibility, FlowType, HistoryItem, StatementCheck, StatementResult, CategoryKind, CurrencyGroup, CurrencyRequest,
  DayTotals, DuplicateAction, Freshness, ManualAccount, ManualAccountInput, ManualEntryInput, Pnl, RefundLink, Rule, RulePreview, RuleSave, SyncSummary, TransferLink, TxnFilter, TxnRow, Use,
  UseReview, UseReviewPreview, UseReviewRequest, CashFlow, IncomingRow, IncomingChoice, NotReturnedRow, Profile, ProfileContext, ProfileAccountRow, UseFilter, AskPrompt, ProfileBalance, SplitChoice, SplitPreview,
} from '../../../shared/ledger';

type ReviewCounts = Awaited<ReturnType<typeof import('../../../shared/ledger').reviewCounts>>;
type ManualEntryEdit = Parameters<typeof import('../../../shared/ledger').updateManualEntry>[2];
type AccountChoice = Awaited<ReturnType<typeof import('../../../shared/ledger').allAccounts>>[number];

const call = <T,>(channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args) as Promise<T>;

import { profileGate } from '../../../shared/profile-gate';
const gate = profileGate((channel, ...args) => ipcRenderer.invoke(channel, ...args));
const scoped = <T,>(channel: string, ...args: unknown[]) => gate.scoped<T>(channel, ...args);

const foxrain = {
  setupStatus: () => call<{ configured: boolean; serverUrl: string }>('setup:status'),
  saveSetup: (serverUrl: string, token: string) => call<void>('setup:save', serverUrl, token),

  linkToken: () => call<string>('bank:linkToken'),
  bankLinked: (publicToken: string, institution: string | null, institutionId: string | null) =>
    call<{ changes: number; item_id: string; accounts: { ledger_account_id: number; name: string; mask: string | null }[] }>('bank:linked', publicToken, institution, institutionId),
  syncAll: () => call<SyncSummary>('bank:syncAll'),
  syncBank: (itemId: string) => call<number>('bank:sync', itemId),
  lastSynced: () => call<string | null>('bank:lastSynced'),
  autoSort: () => scoped<AutoSortResult>('ledger:autoSort'),
  banks: () => call<BankRow[]>('bank:list'),
  freshness: () => scoped<Freshness>('bank:freshness'),
  accountSuggestions: () => call<AccountSuggestion[]>('bank:accountSuggestions'),
  decideAccounts: (a: string, b: string, d: 'same' | 'different', choices?: Record<number, SplitChoice>) => call<void>('bank:decideAccounts', a, b, d, choices),
  splitPreview: (a: string, b: string) => call<SplitPreview>('bank:splitPreview', a, b),

  /** Sets the profile every scoped request uses and drops results from the one before. */
  setProfile: (ref: { profile_id: number; version: number }) => gate.set(ref),
  onProfileChanged: (fn: () => void) => gate.onChanged(fn),
  profiles: () => call<Profile[]>('profile:list'),
  profileContext: (id: number) => call<ProfileContext>('profile:context', id),
  addProfile: (name: string, template: 'business' | 'personal' | null) => call<number>('profile:add', name, template),
  renameProfile: (id: number, name: string) => call<void>('profile:rename', id, name),
  moveProfile: (id: number, step: -1 | 1) => call<void>('profile:move', id, step),
  archiveProfile: (id: number, archived: boolean) => call<void>('profile:archive', id, archived),
  deleteProfile: (id: number) => call<void>('profile:delete', id),
  profileAccounts: (id: number) => call<ProfileAccountRow[]>('profile:accounts', id),
  setProfileAccount: (id: number, ledgerAccountId: number, f: UseFilter | null) => call<void>('profile:setAccount', id, ledgerAccountId, f),
  askPrompts: () => call<AskPrompt[]>('profile:askPrompts'),
  answerAsk: (ledgerAccountId: number, a: 'ask' | 'keep') => call<void>('profile:answerAsk', ledgerAccountId, a),
  profilePrefs: (id: number) => call<Record<string, string>>('profile:prefs', id),
  setProfilePref: (id: number, key: 'headline' | 'period' | 'color' | 'tiles', value: string | null) => call<void>('profile:setPref', id, key, value),
  profileBalance: () => scoped<ProfileBalance>('profile:balance'),
  removeBank: (itemId: string) => call<void>('bank:remove', itemId),

  transactions: (filter: TxnFilter) => scoped<TxnRow[]>('ledger:transactions', filter),
  count: (filter: TxnFilter) => scoped<number>('ledger:count', filter),
  transaction: (id: string) => call<TxnRow | null>('ledger:transaction', id),
  months: () => scoped<string[]>('ledger:months'),
  reviewCounts: (from: string, to: string) => scoped<ReviewCounts>('ledger:reviewCounts', from, to),
  decideDuplicate: (id: string, d: DuplicateAction) => call<void>('ledger:decideDuplicate', id, d),
  legacyDecisions: () => scoped<TxnRow[]>('ledger:legacyDecisions'),
  duplicateCandidates: (id: string) => call<TxnRow[]>('ledger:duplicateCandidates', id),
  confirmLegacyDecision: (id: string, other: string | null) => call<void>('ledger:confirmLegacyDecision', id, other),
  releaseCategory: (id: string) => call<void>('ledger:releaseCategory', id),
  confirmedDuplicates: () => scoped<TxnRow[]>('ledger:confirmedDuplicates'),
  setNote: (id: string, note: string) => call<void>('ledger:setNote', id, note),
  categories: () => call<Category[]>('ledger:categories'),
  addCategory: (name: string, kind: CategoryKind, scope: CategoryScope) => call<void>('ledger:addCategory', name, kind, scope),
  renameCategory: (id: number, name: string) => call<void>('ledger:renameCategory', id, name),
  setCategoryArchived: (id: number, archived: boolean) => call<void>('ledger:setCategoryArchived', id, archived),
  deleteCategory: (id: number) => call<void>('ledger:deleteCategory', id),
  categoryUse: (id: number) => call<number>('ledger:categoryUse', id),
  setCategoryFlexibility: (id: number, f: Flexibility, protectedCents: number) => call<void>('ledger:setCategoryFlexibility', id, f, protectedCents),
  setCategory: (txnId: string, categoryId: number | null) => call<void>('ledger:setCategory', txnId, categoryId),
  setBusiness: (txnId: string, isBusiness: boolean) => call<void>('ledger:setBusiness', txnId, isBusiness),
  duplicateCount: () => scoped<number>('ledger:duplicateCount'),
  setNotDuplicate: (txnId: string, notDuplicate: boolean) => call<void>('ledger:setNotDuplicate', txnId, notDuplicate),

  setUse: (id: string, use: Use) => call<void>('ledger:setUse', id, use),
  setFlowType: (id: string, type: FlowType | null) => call<void>('ledger:setFlowType', id, type),
  historyItems: () => call<HistoryItem[]>('ledger:historyItems'),
  checkStatement: (s: StatementCheck) => call<StatementResult>('ledger:checkStatement', s),
  setDefaultUse: (accountId: string, use: AccountUse) => call<void>('bank:setDefaultUse', accountId, use),
  useReviewPreview: (r: UseReviewRequest) => call<UseReviewPreview>('bank:useReviewPreview', r),
  applyUseReview: (r: UseReviewRequest & { token: string }) => call<{ id: number; changed: number }>('bank:applyUseReview', r),
  useReviews: (accountId?: string) => call<UseReview[]>('bank:useReviews', accountId),
  undoUseReview: (id: number) => call<{ restored: number; kept: number }>('bank:undoUseReview', id),
  transferLinks: (period?: { from: string; to: string }) => scoped<TransferLink[]>('ledger:transferLinks', period),
  decideTransfer: (id: number, a: 'confirm' | 'reject') => call<void>('ledger:decideTransfer', id, a),
  refundLinks: (period?: { from: string; to: string }) => scoped<RefundLink[]>('ledger:refundLinks', period),
  decideRefund: (id: number, a: 'confirm' | 'reject') => call<void>('ledger:decideRefund', id, a),
  allAccounts: () => call<AccountChoice[]>('ledger:allAccounts'),
  currencyPreview: (r: CurrencyRequest) => call<{ groups: CurrencyGroup[]; will_change: number; token: string }>('ledger:currencyPreview', r),
  confirmCurrency: (r: CurrencyRequest & { code: string; token: string }) => call<number>('ledger:confirmCurrency', r),
  currencyAssessment: () => call<AssessmentRow[]>('ledger:currencyAssessment'),
  markAssessmentSeen: () => call<void>('ledger:markAssessmentSeen'),

  manualAccounts: () => call<ManualAccount[]>('manual:accounts'),
  addManualAccount: (a: ManualAccountInput) => call<string>('manual:addAccount', a),
  updateManualAccount: (id: string, a: ManualAccountInput) => call<void>('manual:updateAccount', id, a),
  removeManualAccount: (id: string) => call<void>('manual:removeAccount', id),
  addManualEntry: (e: ManualEntryInput) => call<string>('manual:addEntry', e),
  updateManualEntry: (id: string, e: ManualEntryEdit) => call<void>('manual:updateEntry', id, e),
  deleteManualEntry: (id: string) => call<void>('manual:deleteEntry', id),

  rules: () => call<Rule[]>('rules:list'),
  deleteRule: (id: number) => call<void>('rules:delete', id),
  rulePreview: (text: string, categoryId: number | null, exceptId: string | null = null) => scoped<RulePreview>('rules:preview', text, categoryId, exceptId),
  saveRule: (text: string, categoryId: number, token: string, exceptId: string | null = null) => scoped<RuleSave>('rules:save', text, categoryId, token, exceptId),

  pnl: (from: string, to: string) => scoped<Pnl>('report:pnl', from, to),
  cashFlow: (from: string, to: string) => scoped<CashFlow>('report:cashFlow', from, to),
  daily: (from: string, to: string) => scoped<DayTotals[]>('report:daily', from, to),
  exportCsv: (kind: 'report' | 'list', filter: TxnFilter, label: string) =>
    scoped<{ path: string; count: number } | null>('export:csv', kind, filter, label),

  incoming: () => scoped<IncomingRow[]>('ledger:incoming'),
  decideIncoming: (id: string, c: IncomingChoice) => call<void>('ledger:decideIncoming', id, c),
  notReturned: () => scoped<NotReturnedRow[]>('ledger:notReturned'),
  hideNotReturned: () => call<void>('ledger:hideNotReturned'),

  /** 2B.1: returns the saved file's path, or null if you cancelled. */
  saveBackup: (password: string) => call<string | null>('backup:save', password),
  /** Returns the chosen file's name, or null if you cancelled. */
  chooseBackup: () => call<string | null>('backup:choose'),
  backupPreview: (password: string) => call<RestorePreview>('backup:preview', password),
  restoreBackup: () => call<{ state: string; message: string | null }>('backup:restore'),
  cancelBackup: () => call<void>('backup:cancel'),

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
