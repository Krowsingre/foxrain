import { useCallback, useEffect, useState } from 'react';
import { formatMoney, type TxnRow } from '../../../../shared/ledger';
import type { FoxrainBridge } from '../../preload';
import { openPlaidLink } from './plaid';

declare global {
  interface Window {
    foxrain: FoxrainBridge;
  }
}

const fx = window.foxrain;

export default function App() {
  const [configured, setConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    fx.setupStatus().then((s) => setConfigured(s.configured));
  }, []);

  if (configured === null) return null;
  return configured ? <Ledger /> : <Setup onDone={() => setConfigured(true)} />;
}

function Setup({ onDone }: { onDone: () => void }) {
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await fx.saveSetup(url, token);
      onDone();
    } catch (err) {
      setError(message(err));
    }
  };

  return (
    <form className="setup" onSubmit={save}>
      <h1>Connect to your Foxrain server</h1>
      <p className="muted">Use the Worker address and the app token you set on Cloudflare.</p>
      <label>
        Server address
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://foxrain-server.you.workers.dev" required />
      </label>
      <label>
        App token
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} required />
      </label>
      {error && <p className="error">{error}</p>}
      <button type="submit">Save</button>
    </form>
  );
}

function Ledger() {
  const [rows, setRows] = useState<TxnRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  const reload = useCallback(async () => setRows(await fx.recent()), []);
  useEffect(() => {
    reload();
  }, [reload]);

  const run = async (label: string, fn: () => Promise<number | null>) => {
    setBusy(true);
    setStatus(label);
    try {
      const n = await fn();
      await reload();
      setStatus(n == null ? '' : `${n} change${n === 1 ? '' : 's'} saved`);
    } catch (err) {
      setStatus(message(err));
    } finally {
      setBusy(false);
    }
  };

  const linkBank = () =>
    run('Opening bank login…', async () => {
      const result = await openPlaidLink(await fx.linkToken());
      if (!result) return null;
      setStatus('Saving transactions…');
      return fx.bankLinked(result.publicToken, result.institution);
    });

  return (
    <div className="ledger">
      <header>
        <h1>Foxrain</h1>
        <button disabled={busy} onClick={linkBank}>Link bank</button>
        <button disabled={busy} onClick={() => run('Syncing…', fx.syncAll)}>Sync</button>
        <span className="muted">{status}</span>
      </header>
      {rows.length === 0 ? (
        <p className="muted empty">No transactions yet. Link a bank to start.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Description</th>
              <th>Account</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.transaction_id}>
                <td>{r.date}</td>
                <td>
                  {r.merchant ?? r.description}
                  {r.pending ? <span className="muted"> (pending)</span> : null}
                </td>
                <td className="muted">{r.account_name}</td>
                <td className={`num ${r.amount_cents < 0 ? 'income' : ''}`}>{formatMoney(-r.amount_cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
