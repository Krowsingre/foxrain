// Plaid's web Link, loaded from Plaid's CDN. Bank (OAuth) logins open in a
// pop-up window, so no redirect URI is needed on Windows.
type PlaidHandler = { open: () => void; destroy: () => void };
type PlaidCreate = (config: {
  token: string;
  onSuccess: (publicToken: string, metadata: { institution: { name: string; institution_id?: string } | null }) => void;
  onExit: (error: { display_message?: string; error_message?: string } | null) => void;
}) => PlaidHandler;

declare global {
  interface Window {
    Plaid?: { create: PlaidCreate };
  }
}

const SCRIPT = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';

function loadPlaid(): Promise<{ create: PlaidCreate }> {
  if (window.Plaid) return Promise.resolve(window.Plaid);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.onload = () => (window.Plaid ? resolve(window.Plaid) : reject(new Error('Plaid failed to load')));
    s.onerror = () => reject(new Error('Could not reach Plaid. Check your internet connection.'));
    document.head.appendChild(s);
  });
}

/** Opens Plaid's bank login. Resolves null if the user closes it. */
export async function openPlaidLink(token: string) {
  const Plaid = await loadPlaid();
  return new Promise<{ publicToken: string; institution: string | null; institutionId: string | null } | null>((resolve, reject) => {
    const handler = Plaid.create({
      token,
      onSuccess: (publicToken, metadata) => {
        handler.destroy();
        resolve({ publicToken, institution: metadata.institution?.name ?? null, institutionId: metadata.institution?.institution_id ?? null });
      },
      onExit: (error) => {
        handler.destroy();
        if (error) reject(new Error(error.display_message || error.error_message || 'Bank link failed'));
        else resolve(null);
      },
    });
    handler.open();
  });
}
