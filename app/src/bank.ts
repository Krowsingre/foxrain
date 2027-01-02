// The phone's books: every ledger call the screens make, bound to the encrypted
// on-device database and the Foxrain server. Bank links use native Plaid Link.
import { createPlaidLinkSession, LinkSuccess } from 'react-native-plaid-link-sdk';
import * as ledger from '../../shared/ledger';
import type { CategoryKind, TxnFilter } from '../../shared/ledger';
import { api } from './api';
import { getDb } from './db';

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
  return true;
}

export const books = {
  syncAll: async () => ledger.syncAll(await getDb(), api),
  syncBank: async (item_id: string) => ledger.syncBank(await getDb(), api, item_id),
  lastSynced: async () => ledger.lastSynced(await getDb()),
  autoSort: async () => ledger.autoSort(await getDb(), api),
  banks: async () => ledger.banks(await getDb()),
  freshness: async () => ledger.freshness(await getDb()),
  accountSuggestions: async () => ledger.accountSuggestions(await getDb()),
  decideAccounts: async (a: string, b: string, d: 'same' | 'different') => ledger.decideAccounts(await getDb(), a, b, d),
  removeBank: async (item_id: string) => ledger.removeBank(await getDb(), api, item_id),
  transactions: async (f: TxnFilter) => ledger.transactions(await getDb(), f),
  count: async (f: TxnFilter) => ledger.transactionCount(await getDb(), f),
  transaction: async (id: string) => ledger.transactionById(await getDb(), id),
  months: async () => ledger.ledgerMonths(await getDb()),
  reviewCounts: async (from: string, to: string) => ledger.reviewCounts(await getDb(), from, to),
  decideDuplicate: async (id: string, d: ledger.DuplicateAction) => ledger.decideDuplicate(await getDb(), id, d),
  legacyDecisions: async () => ledger.legacyDecisions(await getDb()),
  duplicateCandidates: async (id: string) => ledger.duplicateCandidates(await getDb(), id),
  confirmLegacyDecision: async (id: string, other: string | null) => ledger.confirmLegacyDecision(await getDb(), id, other),
  releaseCategory: async (id: string) => ledger.releaseCategory(await getDb(), id),
  confirmedDuplicates: async () => ledger.confirmedDuplicates(await getDb()),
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
  addRule: async (text: string, c: number) => ledger.addRule(await getDb(), text, c),
  deleteRule: async (id: number) => ledger.deleteRule(await getDb(), id),
  rulePreview: async (text: string, c: number | null) => ledger.rulePreview(await getDb(), text, c),
  pnl: async (from: string, to: string) => ledger.profitAndLoss(await getDb(), from, to),
  daily: async (from: string, to: string) => ledger.dailyTotals(await getDb(), from, to),
  reportCsv: async (from: string, to: string) => ledger.reportCsv(await getDb(), from, to),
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
  transferLinks: async (period?: { from: string; to: string }) => ledger.transferLinks(await getDb(), undefined, period),
  decideTransfer: async (id: number, a: 'confirm' | 'reject') => ledger.decideTransfer(await getDb(), id, a),
  refundLinks: async (period?: { from: string; to: string }) => ledger.refundLinks(await getDb(), undefined, period),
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
};
