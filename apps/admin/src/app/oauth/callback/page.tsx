'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '@/lib/api-client.js';

/** Where Xero, QuickBooks, Google and Microsoft send the browser back to. The session cookie is not sent on that request, so the page finishes from here. */
export default function OAuthCallbackPage() {
  const [error, setError] = useState('');
  const [back, setBack] = useState<'plugins' | 'mailbox'>('plugins');
  const started = useRef(false);

  useEffect(() => {
    // A code works once, so a second effect run must not send it again.
    if (started.current) return;
    started.current = true;
    const query = Object.fromEntries(new URLSearchParams(window.location.search));
    // Signing in for a mailbox or calendar is marked in the state. Everything else is a plugin.
    const account = (query['state'] ?? '').startsWith('account.');
    if (account) setBack('mailbox');
    if (!query['code']) {
      setError('The sign-in was cancelled.');
      return;
    }
    void apiRequest(account ? 'connections/finish' : 'plugins/oauth/finish', { method: 'POST', body: JSON.stringify(query) })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { plugin?: { id: string }; next?: string; error?: string };
        if (res.ok && account) window.location.replace(body.next ?? '/dashboard/crm/mailbox');
        else if (res.ok && body.plugin) window.location.replace(`/dashboard/plugins?open=${encodeURIComponent(body.plugin.id)}`);
        else setError(res.status === 401 ? 'You are signed out. Sign in to Veska and connect again.' : typeof body.error === 'string' ? body.error : 'The sign-in did not work.');
      })
      .catch(() => setError('Veska could not be reached. Try again.'));
  }, []);

  return (
    <main id="main-content" className="min-h-screen flex items-center justify-center p-6">
      <div className="bg-white border border-gray-200 rounded-xl p-8 max-w-sm text-center">
        {error ? (
          <>
            <p role="alert" className="text-sm text-gray-900 mb-4">{error}</p>
            <Link href={back === 'mailbox' ? '/dashboard/crm/mailbox' : '/dashboard/plugins'} className="text-sm text-indigo-600 hover:underline">Back to {back}</Link>
          </>
        ) : <p className="text-sm text-gray-500">Finishing the connection…</p>}
      </div>
    </main>
  );
}
