// Foxrain for Windows: main process.
//
// Owns the encrypted ledger database, the server address and app token, and
// all calls to the Foxrain server. The window (renderer) only gets the narrow
// functions exposed in ../preload, never the token or the database.
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { autoUpdater } from 'electron-updater';
import * as ledger from '../../../shared/ledger';
import { MIGRATIONS } from './migrations';
import { MESSAGES, WriteGate } from './safe-upgrade';
import { failedMessage, openBooksChecked, type Books, type BooksState } from './ledger-startup';
import { openBackup, recoverRestore, restorePreview, stageRestore, finishSwap, writeBackup, type RestorePreview } from './backup-restore';
import { BackupError } from '../../../shared/backup';
import { checkSetup, readSettings as readServerSettings, serverConfigured as serverSaved } from './server-settings';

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

const readSettings = () => readServerSettings(dataDir());

type Prefs = { checkUpdatesOnLaunch: boolean };
const DEFAULT_PREFS: Prefs = { checkUpdatesOnLaunch: true };

function readPrefs(): Prefs {
  try {
    return { ...DEFAULT_PREFS, ...(JSON.parse(readFileSync(file('prefs.json'), 'utf8')) as Partial<Prefs>) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function writePrefs(p: Partial<Prefs>): Prefs {
  const next = { ...readPrefs(), ...p };
  writeFileSync(file('prefs.json'), JSON.stringify(next));
  return next;
}

// ---- encrypted database ------------------------------------------------------

let db: ledger.LedgerDb | null = null;
/** The open books' own handle, so a restore can take its safety copy and close them (2B.1). */
let raw: InstanceType<typeof Database> | null = null;
let ready: Promise<ledger.LedgerDb> | null = null;

/** Foxrain's own writes wait behind this until the books are open and upgraded (Phase 0). */
const gate = new WriteGate();
type LedgerStatus = { state: 'upgrading' | BooksState; message: string | null };
let ledgerStatus: LedgerStatus = { state: 'upgrading', message: null };

function dbKey(): string {
  let key = readSecret('db.key');
  if (!key) {
    key = randomBytes(32).toString('hex');
    writeSecret('db.key', key);
  }
  return key;
}

/**
 * Opens the books through the safe upgrade, before the window exists. Nothing
 * else writes on open: duplicates are worked out after a sync, and the
 * starter categories are written inside the upgrade (ledger version 2).
 */
function startLedger() {
  ready = (async () => {
    let books: Books;
    try {
      // A restore that stopped part way is finished or undone before anything opens the books.
      recoverRestore(dataDir());
      books = await openBooksChecked({ dir: dataDir(), key: dbKey(), migrations: MIGRATIONS });
    } catch {
      books = { state: 'failed', db: null, message: failedMessage(dataDir()) };
    }
    ledgerStatus = { state: books.state, message: books.message };
    raw = books.db;
    if (books.state === 'ready' && books.db) {
      db = wrap(books.db);
      gate.open();
      // After an upgrade: rebuild the matcher's suggestions before the first report.
      // If this fails, the flag stays and it runs again next open; the books still open.
      await ledger.rebuildSuggestions(db).catch(() => false);
      return db;
    }
    gate.close(books.message ?? failedMessage(dataDir()));
    if (!books.db) throw new Error(books.message ?? failedMessage(dataDir()));
    db = wrap(books.db);
    return db;
  })();
  ready.catch(() => undefined);
}

/** The ledger, once the safe upgrade has finished. */
function getDb(): Promise<ledger.LedgerDb> {
  if (!ready) throw new Error(MESSAGES.unconfirmed);
  return ready;
}

/** For handlers that change the books: refused while upgrading, read-only or newer. */
async function getWritableDb(): Promise<ledger.LedgerDb> {
  const d = await getDb();
  gate.assertWritable();
  return d;
}

function wrap(sqlite: InstanceType<typeof Database>): ledger.LedgerDb {
  return {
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
}

/** A server address and app token are saved. The books open without them; only bank actions need them. */
function serverConfigured(): boolean {
  return serverSaved(dataDir());
}

/** The saved app token, or '' when there is none or it can't be read. */
function savedToken(): string {
  try {
    return (readSecret('app-token') ?? '').trim();
  } catch {
    return '';
  }
}

/** A server address and a readable, non-empty app token are saved. */
function serverReady(): boolean {
  return serverConfigured() && savedToken() !== '';
}

function api(): ledger.Api {
  const settings = readSettings();
  if (!settings || !savedToken()) throw new Error('Server not set up yet.');
  return ledger.createApi(settings.serverUrl, async () => readSecret('app-token'), 'desktop');
}

// ---- IPC ------------------------------------------------------------------------

/** What every profile-scoped request carries (P3): which profile, and the membership version the window last saw. */
type ProfileRef = { profile_id: number; version: number };

/**
 * P3: resolves the profile's membership snapshot when the request starts and uses it until it
 * ends. If the window's membership version is out of date the request is refused, and the
 * window reloads with the new one instead of showing figures for an old membership.
 */
function scoped<A extends unknown[], R>(fn: (db: ledger.LedgerDb, ctx: ledger.ProfileContext, ...args: A) => Promise<R>, writable = false) {
  return async (_e: Electron.IpcMainInvokeEvent, ref: ProfileRef, ...args: A): Promise<R> => {
    const db = writable ? await getWritableDb() : await getDb();
    return fn(db, await ledger.contextForRequest(db, ref), ...args);
  };
}

// ---- 2B.1: backup and restore ---------------------------------------------------------------

/** A backup opened for restoring: kept in memory only, never written anywhere. */
let opened: { bytes: Uint8Array; name: string; parsed: Awaited<ReturnType<typeof openBackup>> | null } | null = null;

/** Backup errors become their plain message; anything else is passed on. */
function plain<T>(p: Promise<T>): Promise<T> {
  return p.catch((e) => {
    throw new Error(e instanceof BackupError ? e.message : e instanceof Error ? e.message : String(e));
  });
}

function backupHandlers() {
  ipcMain.handle('backup:save', async (e, password: string) => {
    const d = await getDb();
    const win = BrowserWindow.fromWebContents(e.sender);
    const name = `Foxrain backup ${new Date().toISOString().slice(0, 10)}.foxrain-backup`;
    const r = win ? await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('documents'), name), filters: [{ name: 'Foxrain backup', extensions: ['foxrain-backup'] }] })
      : await dialog.showSaveDialog({ defaultPath: name });
    if (r.canceled || !r.filePath) return null;
    await plain(writeBackup(d, r.filePath, password, app.getVersion()));
    return r.filePath;
  });
  ipcMain.handle('backup:choose', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts = { properties: ['openFile' as const], filters: [{ name: 'Foxrain backup', extensions: ['foxrain-backup'] }] };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths[0]) return null;
    opened = { bytes: new Uint8Array(readFileSync(r.filePaths[0])), name: r.filePaths[0].split(/[\\/]/).pop() ?? 'backup', parsed: null };
    return opened.name;
  });
  ipcMain.handle('backup:preview', async (_e, password: string): Promise<RestorePreview> => {
    if (!opened) throw new Error('Choose a backup file first.');
    opened.parsed = await plain(openBackup(opened.bytes, password));
    return restorePreview(opened.parsed, await getDb());
  });
  ipcMain.handle('backup:restore', async () => {
    if (!opened?.parsed) throw new Error('Choose a backup file and enter its password first.');
    const parsed = opened.parsed;
    await getDb();
    if (!raw) throw new Error(ledgerStatus.message ?? 'Your books aren’t open.');
    const live = raw;
    // Hold every write for the whole restore: nothing else changes the books while they're copied and replaced.
    await ledger.serialized(async () => {
      const wasOpen = !gate.blocked;
      gate.close('Restoring your books.');
      let m: Awaited<ReturnType<typeof stageRestore>>;
      try {
        m = await plain(stageRestore({ dir: dataDir(), key: dbKey(), live, parsed }));
      } catch (e) {
        if (wasOpen) gate.open();
        throw e;
      }
      live.close();
      raw = null;
      db = null;
      finishSwap(dataDir(), m);
    });
    opened = null;
    startLedger();
    await ready!.catch(() => undefined);
    return ledgerStatus;
  });
  ipcMain.handle('backup:cancel', () => {
    opened = null;
  });
}

function handlers() {
  backupHandlers();
  ipcMain.handle('ledger:status', () => ledgerStatus);

  ipcMain.handle('setup:status', () => ({
    configured: serverReady(),
    serverUrl: readSettings()?.serverUrl ?? '',
  }));

  ipcMain.handle('setup:save', (_e, serverUrl: string, token: string) => {
    const { origin, token: t } = checkSetup(serverUrl, token);
    writeFileSync(file('settings.json'), JSON.stringify({ serverUrl: origin }));
    writeSecret('app-token', t);
  });

  ipcMain.handle('bank:linkToken', async () => (await api().createLinkToken()).link_token);

  ipcMain.handle('bank:linked', async (_e, publicToken: string, institution: string | null, institutionId: string | null = null) => {
    const a = api();
    const d = await getWritableDb();
    const { item_id } = await a.exchange(publicToken, institution);
    await ledger.saveLinkedItem(d, item_id, institution, institutionId);
    const changes = await ledger.syncItem(d, a, item_id);
    // P1: the window then asks which profiles these accounts join, with none preselected.
    return { changes, item_id, accounts: await ledger.itemLedgerAccounts(d, item_id) };
  });

  ipcMain.handle('bank:syncAll', async () => ledger.syncAll(await getWritableDb(), api()));
  ipcMain.handle('bank:sync', async (_e, itemId: string) => ledger.syncBank(await getWritableDb(), api(), itemId));
  ipcMain.handle('bank:lastSynced', async () => ledger.lastSynced(await getDb()));
  ipcMain.handle('ledger:autoSort', scoped((db, ctx) => ledger.autoSort(db, ctx, serverReady() ? api() : null), true));
  ipcMain.handle('bank:list', async () => ledger.banks(await getDb()));
  ipcMain.handle('bank:freshness', scoped((db, ctx) => ledger.freshness(db, ctx)));
  ipcMain.handle('bank:accountSuggestions', async () => ledger.accountSuggestions(await getDb()));
  ipcMain.handle('bank:decideAccounts', async (_e, a: string, b: string, d: 'same' | 'different', choices?: Record<number, ledger.SplitChoice>) =>
    ledger.decideAccounts(await getWritableDb(), a, b, d, choices));
  ipcMain.handle('bank:splitPreview', async (_e, a: string, b: string) => ledger.accountSplitPreview(await getDb(), a, b));
  // P1 (P01): refused here too, before the ledger is even opened, not only hidden in the window.
  ipcMain.handle('bank:remove', async () => {
    throw new Error(ledger.REMOVE_BANK_UNAVAILABLE);
  });

  ipcMain.handle('profile:list', async () => ledger.profiles(await getDb()));
  ipcMain.handle('profile:context', async (_e, id: number) => ledger.profileContext(await getDb(), id));
  ipcMain.handle('profile:add', async (_e, name: string, template: 'business' | 'personal' | null) => ledger.addProfile(await getWritableDb(), name, template));
  ipcMain.handle('profile:rename', async (_e, id: number, name: string) => ledger.renameProfile(await getWritableDb(), id, name));
  ipcMain.handle('profile:move', async (_e, id: number, step: -1 | 1) => ledger.moveProfile(await getWritableDb(), id, step));
  ipcMain.handle('profile:archive', async (_e, id: number, archived: boolean) => ledger.setProfileArchived(await getWritableDb(), id, archived));
  ipcMain.handle('profile:delete', async (_e, id: number) => ledger.deleteProfile(await getWritableDb(), id));
  ipcMain.handle('profile:accounts', async (_e, id: number) => ledger.profileAccounts(await getDb(), id));
  ipcMain.handle('profile:setAccount', async (_e, id: number, ledgerAccountId: number, f: ledger.UseFilter | null) =>
    ledger.setProfileAccount(await getWritableDb(), id, ledgerAccountId, f));
  ipcMain.handle('profile:askPrompts', async () => ledger.askPrompts(await getDb()));
  ipcMain.handle('profile:answerAsk', async (_e, ledgerAccountId: number, a: 'ask' | 'keep') => ledger.answerAskPrompt(await getWritableDb(), ledgerAccountId, a));
  ipcMain.handle('profile:prefs', async (_e, id: number) => ledger.profilePrefs(await getDb(), id));
  ipcMain.handle('profile:setPref', async (_e, id: number, key: (typeof ledger.PROFILE_PREF_KEYS)[number], value: string | null) =>
    ledger.setProfilePref(await getWritableDb(), id, key, value));
  ipcMain.handle('profile:balance', scoped((db, ctx) => ledger.profileBalance(db, ctx)));

  ipcMain.handle('ledger:transactions', scoped((db, ctx, filter: ledger.TxnFilter) => ledger.transactions(db, ctx, filter)));
  ipcMain.handle('ledger:count', scoped((db, ctx, filter: ledger.TxnFilter) => ledger.transactionCount(db, ctx, filter)));
  ipcMain.handle('ledger:transaction', async (_e, id: string) => ledger.transactionById(await getDb(), id));
  ipcMain.handle('ledger:months', scoped((db, ctx) => ledger.ledgerMonths(db, ctx)));
  ipcMain.handle('ledger:incoming', scoped((db, ctx) => ledger.incomingRows(db, ctx)));
  ipcMain.handle('ledger:decideIncoming', async (_e, id: string, c: ledger.IncomingChoice) => ledger.decideIncoming(await getWritableDb(), id, c));
  ipcMain.handle('ledger:notReturned', scoped((db, ctx) => ledger.notReturned(db, ctx)));
  ipcMain.handle('ledger:hideNotReturned', async () => ledger.hideNotReturned(await getWritableDb()));
  ipcMain.handle('ledger:reviewCounts', scoped((db, ctx, from: string, to: string) => ledger.reviewCounts(db, ctx, from, to)));
  ipcMain.handle('ledger:decideDuplicate', async (_e, id: string, d: ledger.DuplicateAction) =>
    ledger.decideDuplicate(await getWritableDb(), id, d));
  ipcMain.handle('ledger:legacyDecisions', scoped((db, ctx) => ledger.legacyDecisions(db, ctx)));
  ipcMain.handle('ledger:duplicateCandidates', async (_e, id: string) => ledger.duplicateCandidates(await getDb(), id));
  ipcMain.handle('ledger:confirmLegacyDecision', async (_e, id: string, other: string | null) =>
    ledger.confirmLegacyDecision(await getWritableDb(), id, other));
  ipcMain.handle('ledger:releaseCategory', async (_e, id: string) => ledger.releaseCategory(await getWritableDb(), id));
  ipcMain.handle('ledger:confirmedDuplicates', scoped((db, ctx) => ledger.confirmedDuplicates(db, ctx)));
  ipcMain.handle('ledger:setNote', async (_e, id: string, note: string) =>
    ledger.setNote(await getWritableDb(), id, note));
  ipcMain.handle('ledger:categories', async () => ledger.categories(await getDb()));
  ipcMain.handle('ledger:addCategory', async (_e, name: string, kind: ledger.CategoryKind, scope: ledger.CategoryScope) =>
    ledger.addCategory(await getWritableDb(), name, kind, scope),
  );
  ipcMain.handle('ledger:renameCategory', async (_e, id: number, name: string) => ledger.renameCategory(await getWritableDb(), id, name));
  ipcMain.handle('ledger:setCategoryArchived', async (_e, id: number, archived: boolean) => ledger.setCategoryArchived(await getWritableDb(), id, archived));
  ipcMain.handle('ledger:deleteCategory', async (_e, id: number) => ledger.deleteCategory(await getWritableDb(), id));
  ipcMain.handle('ledger:categoryUse', async (_e, id: number) => ledger.categoryUse(await getDb(), id));
  ipcMain.handle('ledger:setCategoryFlexibility', async (_e, id: number, f: ledger.Flexibility, c: number) =>
    ledger.setCategoryFlexibility(await getWritableDb(), id, f, c),
  );
  ipcMain.handle('ledger:setCategory', async (_e, txnId: string, categoryId: number | null) =>
    ledger.setCategory(await getWritableDb(), txnId, categoryId),
  );
  ipcMain.handle('ledger:duplicateCount', scoped((db, ctx) => ledger.duplicateCount(db, ctx)));
  ipcMain.handle('ledger:setNotDuplicate', async (_e, txnId: string, notDuplicate: boolean) =>
    ledger.setNotDuplicate(await getWritableDb(), txnId, notDuplicate));
  ipcMain.handle('ledger:setBusiness', async (_e, txnId: string, isBusiness: boolean) =>
    ledger.setBusiness(await getWritableDb(), txnId, isBusiness),
  );

  // Phase 1B: use, transfers, refunds, currency.
  ipcMain.handle('ledger:setUse', async (_e, id: string, use: ledger.Use) => ledger.setUse(await getWritableDb(), id, use));
  ipcMain.handle('ledger:historyItems', async () => {
    const db = await getWritableDb();
    await ledger.serialized(() => ledger.refreshCoverage(db));
    return ledger.historyItems(db);
  });
  ipcMain.handle('ledger:checkStatement', async (_e, s: ledger.StatementCheck) => ledger.checkStatement(await getWritableDb(), s));
  ipcMain.handle('ledger:setFlowType', async (_e, id: string, type: ledger.FlowType | null) => ledger.setFlowType(await getWritableDb(), id, type));
  ipcMain.handle('bank:setDefaultUse', async (_e, accountId: string, use: ledger.AccountUse) =>
    ledger.setAccountDefaultUse(await getWritableDb(), accountId, use));
  ipcMain.handle('bank:useReviewPreview', async (_e, r: ledger.UseReviewRequest) => ledger.useReviewPreview(await getDb(), r));
  ipcMain.handle('bank:applyUseReview', async (_e, r: ledger.UseReviewApply) => ledger.applyUseReview(await getWritableDb(), r));
  ipcMain.handle('bank:useReviews', async (_e, accountId?: string) => ledger.useReviews(await getDb(), accountId));
  ipcMain.handle('bank:undoUseReview', async (_e, id: number) => ledger.undoUseReview(await getWritableDb(), id));
  ipcMain.handle('ledger:transferLinks', scoped((db, ctx, period?: { from: string; to: string }) => ledger.transferLinks(db, ctx, undefined, period)));
  ipcMain.handle('ledger:decideTransfer', async (_e, id: number, a: 'confirm' | 'reject') => ledger.decideTransfer(await getWritableDb(), id, a));
  ipcMain.handle('ledger:refundLinks', scoped((db, ctx, period?: { from: string; to: string }) => ledger.refundLinks(db, ctx, undefined, period)));
  ipcMain.handle('ledger:decideRefund', async (_e, id: number, a: 'confirm' | 'reject') => ledger.decideRefund(await getWritableDb(), id, a));
  ipcMain.handle('ledger:allAccounts', async () => ledger.allAccounts(await getDb()));
  ipcMain.handle('ledger:currencyPreview', async (_e, r: ledger.CurrencyRequest) => ledger.currencyPreview(await getDb(), r));
  ipcMain.handle('ledger:confirmCurrency', async (_e, r: ledger.CurrencyRequest & { code: string; token: string }) => ledger.confirmCurrency(await getWritableDb(), r));
  ipcMain.handle('ledger:currencyAssessment', async () => ledger.currencyAssessment(await getDb()));
  ipcMain.handle('ledger:markAssessmentSeen', async () => ledger.markAssessmentSeen(await getWritableDb()));

  // Phase 1C: accounts and entries you keep by hand. None of these need the server.
  ipcMain.handle('manual:accounts', async () => ledger.manualAccounts(await getDb()));
  ipcMain.handle('manual:addAccount', async (_e, a: ledger.ManualAccountInput) => ledger.addManualAccount(await getWritableDb(), a));
  ipcMain.handle('manual:updateAccount', async (_e, id: string, a: ledger.ManualAccountInput) => ledger.updateManualAccount(await getWritableDb(), id, a));
  ipcMain.handle('manual:removeAccount', async (_e, id: string) => ledger.removeManualAccount(await getWritableDb(), id));
  ipcMain.handle('manual:addEntry', async (_e, e: ledger.ManualEntryInput) => ledger.addManualEntry(await getWritableDb(), e));
  ipcMain.handle('manual:updateEntry', async (_e, id: string, e: Parameters<typeof ledger.updateManualEntry>[2]) =>
    ledger.updateManualEntry(await getWritableDb(), id, e));
  ipcMain.handle('manual:deleteEntry', async (_e, id: string) => ledger.deleteManualEntry(await getWritableDb(), id));

  ipcMain.handle('rules:list', async () => ledger.rules(await getDb()));
  ipcMain.handle('rules:delete', async (_e, id: number) => ledger.deleteRule(await getWritableDb(), id));
  ipcMain.handle('rules:preview', scoped((db, ctx, text: string, categoryId: number | null, exceptId: string | null) => ledger.rulePreview(db, ctx, text, categoryId, exceptId ?? null)));
  ipcMain.handle('rules:save', scoped((db, ctx, text: string, categoryId: number, token: string, exceptId: string | null) => ledger.saveRule(db, ctx, text, categoryId, token, exceptId ?? null), true));

  ipcMain.handle('report:pnl', scoped((db, ctx, from: string, to: string) => ledger.profitAndLoss(db, ctx, from, to)));
  ipcMain.handle('report:daily', scoped((db, ctx, from: string, to: string) => ledger.dailyTotals(db, ctx, from, to)));
  ipcMain.handle('report:cashFlow', scoped((db, ctx, from: string, to: string) => ledger.cashFlow(db, ctx, from, to)));

  // kind 'report': exactly the profit and loss rows. kind 'list': the rows the current filter shows.
  ipcMain.handle('export:csv', async (e, ref: ProfileRef, kind: 'report' | 'list', filter: ledger.TxnFilter, label: string) => {
    // The profile snapshot is taken now, when the export starts, and named in the file (P3).
    const { out, name } = await scoped(async (d, ctx) => ({
      name: ctx.name,
      out: kind === 'report'
        ? await ledger.reportCsv(d, ctx, filter.from ?? '1900-01-01', filter.to ?? '2999-12-31')
        : await ledger.filteredCsv(d, ctx, filter),
    }))(e, ref);
    const win = BrowserWindow.fromWebContents(e.sender);
    const safe = `${name} ${label}`.replace(/[\\/:*?"<>|]/g, '-');
    const options = {
      title: 'Export CSV',
      defaultPath: join(app.getPath('documents'), `Foxrain ${safe}.csv`),
      filters: [{ name: 'CSV (Excel)', extensions: ['csv'] }],
    };
    const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (r.canceled || !r.filePath) return null;
    // BOM so Excel reads it as UTF-8
    writeFileSync(r.filePath, '\ufeff' + out.csv, 'utf8');
    return { path: r.filePath, count: out.count };
  });
}

// ---- updates from GitHub Releases ------------------------------------------------
//
// New versions are published as GitHub Releases of Krowsingre/foxrain (see
// electron-builder.yml and .github/workflows/release.yml). With "Update on
// launch" on, a newer version found while Foxrain opens installs straight
// away: the window shows "Updating to x…", the installer runs silently and
// Foxrain opens again by itself, then says "Updated to x". Found later (or
// checked by hand), it waits for one click on "Update to x", which does the same.

export type UpdateState =
  | { state: 'idle' | 'checking' | 'none' | 'unsupported' }
  | { state: 'available' | 'updated'; version: string }
  | { state: 'updating'; version: string; percent: number }
  | { state: 'error'; message: string };

let updateState: UpdateState = { state: 'idle' };

function setUpdateState(next: UpdateState) {
  updateState = next;
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('update:state', next);
}

/** How long after opening a found update still installs by itself. */
const LAUNCH_WINDOW_MS = 4000;

function updates() {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;

  // Just updated? Say so once.
  const marker = file('updated-to');
  if (existsSync(marker)) {
    const to = readFileSync(marker, 'utf8').trim();
    rmSync(marker, { force: true });
    if (to === app.getVersion()) updateState = { state: 'updated', version: to };
  }

  // Launch checks stay silent if they fail (for example, no internet): the
  // app works as usual and tries again next launch or when asked.
  let quiet = false;
  let autoInstallUntil = 0;
  autoUpdater.on('checking-for-update', () => {
    if (!quiet) setUpdateState({ state: 'checking' });
  });
  autoUpdater.on('update-not-available', () => {
    if (!quiet || updateState.state !== 'updated') setUpdateState({ state: 'none' });
  });
  autoUpdater.on('update-available', (info) => {
    if (Date.now() < autoInstallUntil) void install(info.version);
    else setUpdateState({ state: 'available', version: info.version });
  });
  autoUpdater.on('download-progress', (p) => {
    if (updateState.state === 'updating') setUpdateState({ ...updateState, percent: Math.round(p.percent) });
  });
  autoUpdater.on('error', (e) => {
    if (quiet && (updateState.state === 'idle' || updateState.state === 'updated' || updateState.state === 'checking')) return;
    setUpdateState({ state: 'error', message: friendlyError(e) });
  });

  const check = async (silent: boolean) => {
    // Only an installed copy can update itself (not `npm run dev`).
    if (!app.isPackaged) return setUpdateState({ state: 'unsupported' });
    quiet = silent;
    try {
      await autoUpdater.checkForUpdates();
    } catch {
      // reported through the 'error' event (which reads `quiet`)
    }
  };

  /** Download, then install silently and open again. */
  const install = async (version: string) => {
    if (updateState.state === 'updating') return;
    quiet = false;
    setUpdateState({ state: 'updating', version, percent: 0 });
    try {
      await autoUpdater.downloadUpdate();
      writeFileSync(marker, version);
      autoUpdater.quitAndInstall(true, true);
    } catch {
      // reported through the 'error' event
    }
  };

  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('prefs:get', () => readPrefs());
  ipcMain.handle('prefs:set', (_e, p: Partial<Prefs>) => writePrefs(p));
  ipcMain.handle('update:state', () => updateState);
  ipcMain.handle('update:check', () => check(false));
  ipcMain.handle('update:install', () => {
    if (updateState.state === 'available') return install(updateState.version);
  });

  if (readPrefs().checkUpdatesOnLaunch) {
    autoInstallUntil = Date.now() + LAUNCH_WINDOW_MS;
    void check(true);
  }
}

function friendlyError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EAI_AGAIN|net::ERR_/i.test(m)) return 'No internet connection.';
  return m.split('\n')[0].slice(0, 200);
}

// ---- window ---------------------------------------------------------------------

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#fffefa',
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

// One Foxrain at a time: a second launch focuses the first window and exits,
// so two copies can never write to the books at once.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) {
      if (w.isMinimized()) w.restore();
      w.focus();
    }
  });
  app.whenReady().then(start);
}

function start() {
  mkdirSync(dataDir(), { recursive: true });
  startLedger();
  handlers();
  updates();
  createWindow();
}

app.on('window-all-closed', () => app.quit());
