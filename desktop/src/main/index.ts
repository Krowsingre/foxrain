// Foxrain for Windows: main process.
//
// Owns the encrypted ledger database, the server address and app token, and
// all calls to the Foxrain server. The window (renderer) only gets the narrow
// functions exposed in ../preload, never the token or the database.
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import * as ledger from '../../../shared/ledger';

const dataDir = () => app.getPath('userData');
const file = (name: string) => join(dataDir(), name);

// ---- secrets at rest (Windows DPAPI via safeStorage) ------------------------

function writeSecret(name: string, value: string) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows encryption is not available.');
  writeFileSync(file(name), safeStorage.encryptString(value));
}

function readSecret(name: string): string | null {
  if (!existsSync(file(name))) return null;
  return safeStorage.decryptString(readFileSync(file(name)));
}

type Settings = { serverUrl: string };

function readSettings(): Settings | null {
  try {
    return JSON.parse(readFileSync(file('settings.json'), 'utf8')) as Settings;
  } catch {
    return null;
  }
}

// ---- encrypted database ------------------------------------------------------

let db: ledger.LedgerDb | null = null;
let ready: Promise<ledger.LedgerDb> | null = null;

/** The ledger, opened and seeded with the starter categories on first use. */
function getDb(): Promise<ledger.LedgerDb> {
  ready ??= (async () => {
    const d = openDb();
    await ledger.seedCategories(d);
    return d;
  })();
  return ready;
}

function openDb(): ledger.LedgerDb {
  if (db) return db;
  let key = readSecret('db.key');
  if (!key) {
    key = randomBytes(32).toString('hex');
    writeSecret('db.key', key);
  }
  const sqlite = new Database(file('foxrain.db'));
  sqlite.pragma(`key='${key}'`); // must come first; key is hex, so no quoting issues
  sqlite.exec(ledger.SCHEMA);

  db = {
    exec: async (sql) => {
      sqlite.exec(sql);
    },
    run: async (sql, ...params) => {
      sqlite.prepare(sql).run(...params);
    },
    get: async <T,>(sql: string, ...params: ledger.SqlValue[]) =>
      (sqlite.prepare(sql).get(...params) as T | undefined) ?? null,
    all: async <T,>(sql: string, ...params: ledger.SqlValue[]) => sqlite.prepare(sql).all(...params) as T[],
    transaction: async (fn) => {
      sqlite.exec('BEGIN');
      try {
        await fn();
        sqlite.exec('COMMIT');
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
  return db;
}

function api(): ledger.Api {
  const settings = readSettings();
  if (!settings) throw new Error('Server not set up yet.');
  return ledger.createApi(settings.serverUrl, async () => readSecret('app-token'), 'desktop');
}

// ---- IPC ------------------------------------------------------------------------

function handlers() {
  ipcMain.handle('setup:status', () => ({
    configured: !!readSettings() && existsSync(file('app-token')),
    serverUrl: readSettings()?.serverUrl ?? '',
  }));

  ipcMain.handle('setup:save', (_e, serverUrl: string, token: string) => {
    const url = new URL(serverUrl.trim());
    if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw new Error('Server address must start with https://');
    writeFileSync(file('settings.json'), JSON.stringify({ serverUrl: url.origin }));
    writeSecret('app-token', token.trim());
  });

  ipcMain.handle('bank:linkToken', async () => (await api().createLinkToken()).link_token);

  ipcMain.handle('bank:linked', async (_e, publicToken: string, institution: string | null) => {
    const a = api();
    const d = await getDb();
    const { item_id } = await a.exchange(publicToken, institution);
    await ledger.saveLinkedItem(d, item_id, institution);
    return ledger.syncItem(d, a, item_id);
  });

  ipcMain.handle('bank:syncAll', async () => ledger.syncAll(await getDb(), api()));
  ipcMain.handle('bank:list', async () => ledger.banks(await getDb()));
  ipcMain.handle('bank:remove', async (_e, itemId: string) => ledger.removeBank(await getDb(), api(), itemId));

  ipcMain.handle('ledger:transactions', async (_e, filter: ledger.TxnFilter) => ledger.transactions(await getDb(), filter));
  ipcMain.handle('ledger:categories', async () => ledger.categories(await getDb()));
  ipcMain.handle('ledger:addCategory', async (_e, name: string, kind: ledger.CategoryKind) =>
    ledger.addCategory(await getDb(), name, kind),
  );
  ipcMain.handle('ledger:setCategory', async (_e, txnId: string, categoryId: number | null) =>
    ledger.setCategory(await getDb(), txnId, categoryId),
  );
  ipcMain.handle('ledger:setBusiness', async (_e, txnId: string, isBusiness: boolean) =>
    ledger.setBusiness(await getDb(), txnId, isBusiness),
  );

  ipcMain.handle('rules:list', async () => ledger.rules(await getDb()));
  ipcMain.handle('rules:add', async (_e, text: string, categoryId: number) => ledger.addRule(await getDb(), text, categoryId));
  ipcMain.handle('rules:delete', async (_e, id: number) => ledger.deleteRule(await getDb(), id));

  ipcMain.handle('report:pnl', async (_e, from: string, to: string) => ledger.profitAndLoss(await getDb(), from, to));

  ipcMain.handle('export:csv', async (e, from: string, to: string) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const options = {
      title: 'Export transactions',
      defaultPath: join(app.getPath('documents'), `Foxrain ${from} to ${to}.csv`),
      filters: [{ name: 'CSV (Excel)', extensions: ['csv'] }],
    };
    const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (r.canceled || !r.filePath) return null;
    // BOM so Excel reads it as UTF-8
    writeFileSync(r.filePath, '\ufeff' + (await ledger.transactionsCsv(await getDb(), from, to)), 'utf8');
    return r.filePath;
  });
}

// ---- window ---------------------------------------------------------------------

function createWindow() {
  const win = new BrowserWindow({
    width: 1000,
    height: 720,
    title: 'Foxrain',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  // Plaid opens bank (OAuth) logins in a pop-up; allow https pop-ups as
  // child windows, send anything else to the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) return { action: 'allow' };
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(join(__dirname, '../renderer/index.html'));
}

app.whenReady().then(() => {
  mkdirSync(dataDir(), { recursive: true });
  handlers();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
