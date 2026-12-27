'use client';

import { useState, useTransition } from 'react';
import { apiRequest } from '@/lib/api-client';

/** The rep's own forecast call for a deal; "automatic" follows the win probability. */
export function ForecastSelect({ dealId, initial }: { dealId: string; initial: string | null }) {
  const [value, setValue] = useState(initial ?? '');
  const [error, setError] = useState(false);
  const [pending, start] = useTransition();
  const save = (next: string) => {
    const before = value;
    setValue(next);
    start(async () => {
      const r = await apiRequest(`/crm/deals/${dealId}`, { method: 'PATCH', body: JSON.stringify({ forecast_category: next }) }).catch(() => null);
      setError(!r?.ok);
      if (!r?.ok) setValue(before);
    });
  };
  return (
    <label className="mt-6 flex flex-wrap items-center gap-2 text-sm text-gray-600">Forecast category
      <select value={value} disabled={pending} onChange={(e) => save(e.target.value)} className="rounded border border-gray-300 px-2 py-1 text-sm">
        <option value="">Automatic (from probability)</option>
        <option value="commit">Commit</option>
        <option value="best_case">Best case</option>
        <option value="pipeline">Pipeline</option>
        <option value="omitted">Leave out of forecast</option>
      </select>
      {error && <span role="alert" className="text-red-600">Not saved</span>}
    </label>
  );
}
