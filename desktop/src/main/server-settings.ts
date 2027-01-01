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
