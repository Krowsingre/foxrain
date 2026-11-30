// The only functions the Foxrain window can call. No tokens or database
// handles cross this bridge.
import { contextBridge, ipcRenderer } from 'electron';
import type { TxnRow } from '../../../shared/ledger';

const foxrain = {
  setupStatus: (): Promise<{ configured: boolean; serverUrl: string }> => ipcRenderer.invoke('setup:status'),
  saveSetup: (serverUrl: string, token: string): Promise<void> => ipcRenderer.invoke('setup:save', serverUrl, token),
  linkToken: (): Promise<string> => ipcRenderer.invoke('bank:linkToken'),
  bankLinked: (publicToken: string, institution: string | null): Promise<number> =>
    ipcRenderer.invoke('bank:linked', publicToken, institution),
  syncAll: (): Promise<number> => ipcRenderer.invoke('bank:syncAll'),
  recent: (): Promise<TxnRow[]> => ipcRenderer.invoke('ledger:recent'),
};

export type FoxrainBridge = typeof foxrain;

contextBridge.exposeInMainWorld('foxrain', foxrain);
