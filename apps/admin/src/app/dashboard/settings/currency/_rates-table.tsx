'use client';

import { useState, useTransition, useCallback } from 'react';
import { Trash2 } from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { errorText } from '../_errors';
import AddRate from './_add-rate.js';

interface ExchangeRate {
  id: string;
  baseCurrency: string;
  targetCurrency: string;
  rate: string | number;
  effectiveDate: string;
  source: string;
}

interface RatesTableProps {
  baseCurrency: string;
  supportedCurrencies: string[];
  initialRates: ExchangeRate[];
}

export default function RatesTable({
  baseCurrency,
  supportedCurrencies,
  initialRates,
}: RatesTableProps) {
  const [rates, setRates] = useState<ExchangeRate[]>(initialRates);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [, startTransition] = useTransition();

  const refreshRates = useCallback(() => {
    startTransition(async () => {
      try {
        const data = await apiFetch<{ rates: ExchangeRate[] }>(
          `/currencies/rates?live=false&base=${baseCurrency}`,
        );
        setError('');
        setRates(data.rates);
      } catch (err) {
        setError(errorText(err));
      }
    });
  }, [baseCurrency]);

  function handleDelete(id: string) {
    setDeletingId(id);
    startTransition(async () => {
      try {
        await apiFetch(`/currencies/rates/${id}`, { method: 'DELETE' });
        setError('');
        setRates((prev) => prev.filter((r) => r.id !== id));
      } catch (err) {
        setError(errorText(err));
      } finally {
        setDeletingId(null);
      }
    });
  }

  return (
    <div className="space-y-4">
      <AddRate
        baseCurrency={baseCurrency}
        supportedCurrencies={supportedCurrencies}
        onAdded={refreshRates}
      />

      {error && <p className="text-sm text-red-600">{error}</p>}

      {rates.length === 0 ? (
        <p className="text-sm text-gray-500 py-4">
          No exchange rates configured yet. Add one above.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-gray-200">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-200">
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Base
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Target
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Rate
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Effective Date
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Source
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-100">
              {rates.map((rate) => (
                <tr key={rate.id} className="hover:bg-gray-50 transition-colors">
                  <td className="px-4 py-3 font-mono font-medium text-gray-900">
                    {rate.baseCurrency}
                  </td>
                  <td className="px-4 py-3 font-mono font-medium text-gray-900">
                    {rate.targetCurrency}
                  </td>
                  <td className="px-4 py-3 text-gray-700">{Number(rate.rate).toFixed(6)}</td>
                  <td className="px-4 py-3 text-gray-600">
                    {String(rate.effectiveDate).split('T')[0]}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                        rate.source === 'api'
                          ? 'bg-blue-50 text-blue-700'
                          : 'bg-gray-100 text-gray-600'
                      }`}
                    >
                      {rate.source}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <button
                      onClick={() => handleDelete(rate.id)}
                      disabled={deletingId === rate.id}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50 transition-colors"
                    >
                      <Trash2 size={13} />
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
