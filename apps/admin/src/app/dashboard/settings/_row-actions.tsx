'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { errorText } from './_errors';

/** Turn a settings record on or off, or delete it. `path` is its API address. */
export default function RowActions({ path, enabled }: { path: string; enabled: boolean }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(init: RequestInit) {
    setBusy(true);
    setError('');
    try {
      await apiFetch(path, init);
      router.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run({ method: 'PATCH', body: JSON.stringify({ enabled: !enabled }) })
          }
          className="px-2.5 py-1 rounded-lg text-xs font-medium border border-gray-200 text-gray-600 hover:bg-gray-50 transition-colors disabled:opacity-50"
        >
          {enabled ? 'Disable' : 'Enable'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => (confirming ? void run({ method: 'DELETE' }) : setConfirming(true))}
          onBlur={() => setConfirming(false)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border border-red-100 text-red-500 hover:bg-red-50 transition-colors disabled:opacity-50"
        >
          <Trash2 size={12} />
          {confirming ? 'Confirm?' : 'Delete'}
        </button>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
