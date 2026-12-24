// The only functions the Foxrain window can call. No tokens or database
// handles cross this bridge.
import { contextBridge, ipcRenderer } from 'electron';
import type {
  BankRow, Category, CategoryKind, Pnl, Rule, TxnFilter, TxnRow,
} from '../../../shared/ledger';

const call = <T,>(channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args) as Promise<T>;

const foxrain = {
  setupStatus: () => call<{ configured: boolean; serverUrl: string }>('setup:status'),
  saveSetup: (serverUrl: string, token: string) => call<void>('setup:save', serverUrl, token),

  linkToken: () => call<string>('bank:linkToken'),
  bankLinked: (publicToken: string, institution: string | null) => call<number>('bank:linked', publicToken, institution),
  syncAll: () => call<number>('bank:syncAll'),
  banks: () => call<BankRow[]>('bank:list'),
  removeBank: (itemId: string) => call<void>('bank:remove', itemId),

  transactions: (filter: TxnFilter) => call<TxnRow[]>('ledger:transactions', filter),
  categories: () => call<Category[]>('ledger:categories'),
  addCategory: (name: string, kind: CategoryKind) => call<void>('ledger:addCategory', name, kind),
  setCategory: (txnId: string, categoryId: number | null) => call<void>('ledger:setCategory', txnId, categoryId),
  setBusiness: (txnId: string, isBusiness: boolean) => call<void>('ledger:setBusiness', txnId, isBusiness),

  rules: () => call<Rule[]>('rules:list'),
  addRule: (text: string, categoryId: number) => call<number>('rules:add', text, categoryId),
  deleteRule: (id: number) => call<void>('rules:delete', id),

  pnl: (from: string, to: string) => call<Pnl>('report:pnl', from, to),
  exportCsv: (from: string, to: string) => call<string | null>('export:csv', from, to),
};

export type FoxrainBridge = typeof foxrain;

contextBridge.exposeInMainWorld('foxrain', foxrain);
