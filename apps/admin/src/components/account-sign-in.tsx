'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api-client';

interface Ready { google: boolean; microsoft: boolean; redirectUri: string }
const NAMES = { google: 'Google', microsoft: 'Microsoft' } as const;

/** Buttons that connect the person's own Google or Microsoft account. */
export function AccountSignIn({ mail = false, calendar = false }: { mail?: boolean; calendar?: boolean }) {
  const [ready, setReady] = useState<Ready | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    void apiRequest('/connections').then(async (r) => { if (r.ok) setReady((await r.json()) as Ready); }).catch(() => undefined);
  }, []);
  if (!ready) return null;

  const go = async (provider: keyof typeof NAMES) => {
    setError('');
    const r = await apiRequest('/connections/start', { method: 'POST', body: JSON.stringify({ provider, mail, calendar }) }).catch(() => null);
    const body = ((await r?.json().catch(() => ({}))) ?? {}) as { url?: string; error?: string };
    if (r?.ok && body.url) window.location.assign(body.url);
    else setError(typeof body.error === 'string' ? body.error : 'The sign-in could not be started.');
  };
  const offered = (Object.keys(NAMES) as Array<keyof typeof NAMES>).filter((p) => ready[p]);
  return (
    <div className="space-y-2">
      {offered.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {offered.map((p) => <button key={p} type="button" onClick={() => void go(p)} className="rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">Sign in with {NAMES[p]}</button>)}
        </div>
      )}
      {offered.length < 2 && (
        <p className="text-xs text-gray-500">
          {offered.length ? `Sign-in with ${ready.google ? 'Microsoft' : 'Google'}` : 'Sign-in with Google and Microsoft'} is not set up on this server. An administrator can add it: see Google and Microsoft sign-in in SELF_HOSTING.md.
        </p>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
