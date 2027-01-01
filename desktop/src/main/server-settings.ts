// Where the bank-link server is saved. The books never need it: only bank
// actions (link, sync, remove, and Auto sort's bank category re-download) do.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Settings = { serverUrl: string };

export function readSettings(dir: string): Settings | null {
  try {
    const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as Partial<Settings>;
    return typeof s.serverUrl === 'string' && s.serverUrl ? { serverUrl: s.serverUrl } : null;
  } catch {
    return null;
  }
}

/** A server address and an app token are both saved. */
export function serverConfigured(dir: string): boolean {
  return !!readSettings(dir) && existsSync(join(dir, 'app-token'));
}

/**
 * Checks what Setup saves: a https:// address (or localhost) and a non-empty token,
 * both trimmed. Nothing is saved when either is missing, so setup can't get stuck.
 */
export function checkSetup(serverUrl: string, token: string): { origin: string; token: string } {
  const address = (serverUrl ?? '').trim();
  const t = (token ?? '').trim();
  if (!address) throw new Error('Enter the server address.');
  if (!t) throw new Error('Enter the app token.');
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error('Enter the server address, starting with https://');
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw new Error('Server address must start with https://');
  return { origin: url.origin, token: t };
}
