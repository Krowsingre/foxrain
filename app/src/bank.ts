// The phone's books: every ledger call the screens make, bound to the encrypted
// on-device database and the Foxrain server. Bank links use native Plaid Link.
import { createPlaidLinkSession, LinkSuccess } from 'react-native-plaid-link-sdk';
import * as ledger from '../../shared/ledger';
import type { CategoryKind, TxnFilter } from '../../shared/ledger';
import { profileGate, type ProfileRef } from '../../shared/profile-gate';
import { api } from './api';
import { getDb } from './db';

// P3: every query and report runs for one profile. The context is resolved when a request
// starts; a result from before a switch is dropped, and a membership change since the screen
// read the profile makes the screen reload (PROFILE_CHANGED) instead of using old figures.
type ScopedFn = (db: ledger.LedgerDb, ctx: ledger.ProfileContext, ...args: never[]) => Promise<unknown>;
const SCOPED: Record<string, ScopedFn> = {
  autoSort: (db, ctx) => ledger.autoSort(db, ctx, api),
  freshness: (db, ctx) => ledger.freshness(db, ctx),
  transactions: (db, ctx, f: TxnFilter) => ledger.transactions(db, ctx, f),
  count: (db, ctx, f: TxnFilter) => ledger.transactionCount(db, ctx, f),
  months: (db, ctx) => ledger.ledgerMonths(db, ctx),
  reviewCounts: (db, ctx, from: string, to: string) => ledger.reviewCounts(db, ctx, from, to),
  legacyDecisions: (db, ctx) => ledger.legacyDecisions(db, ctx),
  confirmedDuplicates: (db, ctx) => ledger.confirmedDuplicates(db, ctx),
  rulePreview: (db, ctx, text: string, c: number | null, except: string | null) => ledger.rulePreview(db, ctx, text, c, except ?? null),
  saveRule: (db, ctx, text: string, c: number, token: string, except: string | null) => ledger.saveRule(db, ctx, text, c, token, except ?? null),
  pnl: (db, ctx, from: string, to: string) => ledger.profitAndLoss(db, ctx, from, to),
  daily: (db, ctx, from: string, to: string) => ledger.dailyTotals(db, ctx, from, to),
  cashFlow: (db, ctx, from: string, to: string) => ledger.cashFlow(db, ctx, from, to),
  reportCsv: (db, ctx, from: string, to: string) => ledger.reportCsv(db, ctx, from, to),
  transferLinks: (db, ctx, period?: { from: string; to: string }) => ledger.transferLinks(db, ctx, undefined, period),
  refundLinks: (db, ctx, period?: { from: string; to: string }) => ledger.refundLinks(db, ctx, undefined, period),
  profileBalance: (db, ctx) => ledger.profileBalance(db, ctx),
};
const gate = profileGate(async (name, ref, ...args) => {
  const db = await getDb();
  return SCOPED[name](db, await ledger.contextForRequest(db, ref as ProfileRef), ...(args as never[]));
});
const scoped = <T,>(name: keyof typeof SCOPED, ...args: unknown[]) => gate.scoped<T>(name, ...args);

/** Loads the profile this phone last used, or Master, and makes every scoped call use it. */
export async function loadProfile(wanted: number | null): Promise<ledger.ProfileContext> {
  const db = await getDb();
  const list = await ledger.profiles(db);
  const pick = list.find((p) => p.id === wanted && p.status === 'active') ?? list.find((p) => p.kind === 'master')!;
  const ctx = await ledger.profileContext(db, pick.id);
  gate.set({ profile_id: ctx.profile_id, version: ctx.version });
  return ctx;
}
export const onProfileChanged = (fn: () => void) => gate.onChanged(fn);

export async function linkBank(): Promise<boolean> {
  const { link_token } = await api.createLinkToken();
  const success = await new Promise<LinkSuccess | null>((resolve, reject) => {
    createPlaidLinkSession({
      token: link_token,
      onEvent: () => {},
      onSuccess: (s) => resolve(s),
      onExit: (e) => (e.error ? reject(new Error(e.error.displayMessage ?? 'Bank link failed')) : resolve(null)),
    })
      .then((session) => session.open())
      .catch(reject);
  });
  if (!success) return false; // closed the bank login

  const institution = success.metadata.institution?.name ?? null;
  const institutionId = success.metadata.institution?.id ?? null;
  const { item_id } = await api.exchange(success.publicToken, institution);
  const db = await getDb();
  await ledger.saveLinkedItem(db, item_id, institution, institutionId);
  await ledger.syncBank(db, api, item_id);
  lastLinked = await ledger.itemLedgerAccounts(db, item_id);
  return true;
}

/** P1: the accounts of the bank just linked, so the screen can ask which profiles they join. */
export let lastLinked: { ledger_account_id: number; name: string; mask: string | null }[] = [];

export const books = {
  syncAll: async () => ledger.syncAll(await getDb(), api),
  syncBank: async (item_id: string) => ledger.syncBank(await getDb(), api, item_id),
  lastSynced: async () => ledger.lastSynced(await getDb()),
  autoSort: () => scoped<ledger.AutoSortResult>('autoSort'),
  banks: async () => ledger.banks(await getDb()),
  freshness: () => scoped<ledger.Freshness>('freshness'),
  accountSuggestions: async () => ledger.accountSuggestions(await getDb()),
  decideAccounts: async (a: string, b: string, d: 'same' | 'different', choices?: Record<number, ledger.SplitChoice>) => ledger.decideAccounts(await getDb(), a, b, d, choices),
  splitPreview: async (a: string, b: string) => ledger.accountSplitPreview(await getDb(), a, b),
  removeBank: async (item_id: string) => ledger.removeBank(await getDb(), api, item_id),
  transactions: (f: TxnFilter) => scoped<ledger.TxnRow[]>('transactions', f),
  count: (f: TxnFilter) => scoped<number>('count', f),
  transaction: async (id: string) => ledger.transactionById(await getDb(), id),
  months: () => scoped<string[]>('months'),
  reviewCounts: (from: string, to: string) => scoped<Awaited<ReturnType<typeof ledger.reviewCounts>>>('reviewCounts', from, to),
  decideDuplicate: async (id: string, d: ledger.DuplicateAction) => ledger.decideDuplicate(await getDb(), id, d),
  legacyDecisions: () => scoped<ledger.TxnRow[]>('legacyDecisions'),
  duplicateCandidates: async (id: string) => ledger.duplicateCandidates(await getDb(), id),
  confirmLegacyDecision: async (id: string, other: string | null) => ledger.confirmLegacyDecision(await getDb(), id, other),
  releaseCategory: async (id: string) => ledger.releaseCategory(await getDb(), id),
  confirmedDuplicates: () => scoped<ledger.TxnRow[]>('confirmedDuplicates'),
  categories: async () => ledger.categories(await getDb()),
  addCategory: async (name: string, kind: CategoryKind, scope: ledger.CategoryScope) => ledger.addCategory(await getDb(), name, kind, scope),
  renameCategory: async (id: number, name: string) => ledger.renameCategory(await getDb(), id, name),
  setCategoryArchived: async (id: number, archived: boolean) => ledger.setCategoryArchived(await getDb(), id, archived),
  deleteCategory: async (id: number) => ledger.deleteCategory(await getDb(), id),
  categoryUse: async (id: number) => ledger.categoryUse(await getDb(), id),
  setCategoryFlexibility: async (id: number, f: ledger.Flexibility, c: number) => ledger.setCategoryFlexibility(await getDb(), id, f, c),
  setCategory: async (id: string, c: number | null) => ledger.setCategory(await getDb(), id, c),
  setBusiness: async (id: string, b: boolean) => ledger.setBusiness(await getDb(), id, b),
  setNote: async (id: string, note: string) => ledger.setNote(await getDb(), id, note),
  rules: async () => ledger.rules(await getDb()),
  deleteRule: async (id: number) => ledger.deleteRule(await getDb(), id),
  rulePreview: (text: string, c: number | null, except: string | null = null) => scoped<ledger.RulePreview>('rulePreview', text, c, except),
  saveRule: (text: string, c: number, token: string, except: string | null = null) => scoped<ledger.RuleSave>('saveRule', text, c, token, except),
  pnl: (from: string, to: string) => scoped<ledger.Pnl>('pnl', from, to),
  daily: (from: string, to: string) => scoped<ledger.DayTotals[]>('daily', from, to),
  cashFlow: (from: string, to: string) => scoped<ledger.CashFlow>('cashFlow', from, to),
  profileBalance: () => scoped<ledger.ProfileBalance>('profileBalance'),
  reportCsv: (from: string, to: string) => scoped<{ csv: string; count: number }>('reportCsv', from, to),
  // Phase 1B
  setUse: async (id: string, u: ledger.Use) => ledger.setUse(await getDb(), id, u),
  setFlowType: async (id: string, t: ledger.FlowType | null) => ledger.setFlowType(await getDb(), id, t),
  historyItems: async () => {
    const db = await getDb();
    await ledger.serialized(() => ledger.refreshCoverage(db));
    return ledger.historyItems(db);
  },
  checkStatement: async (st: ledger.StatementCheck) => ledger.checkStatement(await getDb(), st),
  setDefaultUse: async (account_id: string, u: ledger.AccountUse) => ledger.setAccountDefaultUse(await getDb(), account_id, u),
  useReviewPreview: async (r: ledger.UseReviewRequest) => ledger.useReviewPreview(await getDb(), r),
  applyUseReview: async (r: ledger.UseReviewApply) => ledger.applyUseReview(await getDb(), r),
  useReviews: async (account_id?: string) => ledger.useReviews(await getDb(), account_id),
  undoUseReview: async (id: number) => ledger.undoUseReview(await getDb(), id),
  transferLinks: (period?: { from: string; to: string }) => scoped<ledger.TransferLink[]>('transferLinks', period),
  decideTransfer: async (id: number, a: 'confirm' | 'reject') => ledger.decideTransfer(await getDb(), id, a),
  refundLinks: (period?: { from: string; to: string }) => scoped<ledger.RefundLink[]>('refundLinks', period),
  decideRefund: async (id: number, a: 'confirm' | 'reject') => ledger.decideRefund(await getDb(), id, a),
  allAccounts: async () => ledger.allAccounts(await getDb()),
  currencyPreview: async (r: ledger.CurrencyRequest) => ledger.currencyPreview(await getDb(), r),
  confirmCurrency: async (r: ledger.CurrencyRequest & { code: string; token: string }) => ledger.confirmCurrency(await getDb(), r),
  currencyAssessment: async () => ledger.currencyAssessment(await getDb()),
  markAssessmentSeen: async () => ledger.markAssessmentSeen(await getDb()),
  // 1C: accounts and entries you keep by hand. None of these use the server.
  manualAccounts: async () => ledger.manualAccounts(await getDb()),
  addManualAccount: async (a: ledger.ManualAccountInput) => ledger.addManualAccount(await getDb(), a),
  updateManualAccount: async (id: string, a: ledger.ManualAccountInput) => ledger.updateManualAccount(await getDb(), id, a),
  removeManualAccount: async (id: string) => ledger.removeManualAccount(await getDb(), id),
  addManualEntry: async (e: ledger.ManualEntryInput) => ledger.addManualEntry(await getDb(), e),
  updateManualEntry: async (id: string, e: Parameters<typeof ledger.updateManualEntry>[2]) => ledger.updateManualEntry(await getDb(), id, e),
  deleteManualEntry: async (id: string) => ledger.deleteManualEntry(await getDb(), id),
  // Profiles (P1 to P4). Managing profiles is global; what they show goes through scoped().
  profiles: async () => ledger.profiles(await getDb()),
  addProfile: async (name: string, t: 'business' | 'personal' | null) => ledger.addProfile(await getDb(), name, t),
  renameProfile: async (id: number, name: string) => ledger.renameProfile(await getDb(), id, name),
  moveProfile: async (id: number, step: -1 | 1) => ledger.moveProfile(await getDb(), id, step),
  archiveProfile: async (id: number, archived: boolean) => ledger.setProfileArchived(await getDb(), id, archived),
  deleteProfile: async (id: number) => ledger.deleteProfile(await getDb(), id),
  profileAccounts: async (id: number) => ledger.profileAccounts(await getDb(), id),
  setProfileAccount: async (id: number, ledgerAccountId: number, f: ledger.UseFilter | null) => ledger.setProfileAccount(await getDb(), id, ledgerAccountId, f),
  askPrompts: async () => ledger.askPrompts(await getDb()),
  answerAsk: async (ledgerAccountId: number, a: 'ask' | 'keep') => ledger.answerAskPrompt(await getDb(), ledgerAccountId, a),
  profilePrefs: async (id: number) => ledger.profilePrefs(await getDb(), id),
  setProfilePref: async (id: number, key: (typeof ledger.PROFILE_PREF_KEYS)[number], value: string | null) => ledger.setProfilePref(await getDb(), id, key, value),
};
