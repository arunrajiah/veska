'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { callApi, messageOf } from '../../../service-desk/_api';
import { CurrencySelect } from '../../../hr/_fields';

export default function RunForm({ currency }: { currency: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError('');

    const fd = new FormData(e.currentTarget);
    const body = {
      name: fd.get('name') as string,
      period: fd.get('period') as string,
      periodStart: fd.get('period_start') as string,
      periodEnd: fd.get('period_end') as string,
      currency: fd.get('currency') as string,
      notes: (fd.get('notes') as string) || undefined,
    };

    try {
      const run = await callApi<{ id: string }>('/payroll-runs', 'POST', body);
      router.push(`/dashboard/payroll/runs/${run.id}`);
      router.refresh();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="px-8 py-8 max-w-xl">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-gray-900">New pay run</h1>
        <p className="text-sm text-gray-500 mt-1">
          Every active employee paid in this currency is added with their gross pay for the period.
          Hourly staff are paid for their approved hours. You enter tax and other deductions on the
          next page.
        </p>
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="bg-white border border-gray-200 rounded-xl p-6 space-y-4"
      >
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Name *</label>
          <input
            name="name"
            required
            placeholder="e.g. May 2026 payroll"
            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
          />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Paid *</label>
            <select
              name="period"
              defaultValue="monthly"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 bg-white"
            >
              <option value="monthly">Monthly</option>
              <option value="bi-weekly">Every two weeks</option>
              <option value="weekly">Weekly</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Currency *</label>
            <CurrencySelect defaultValue={currency} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Period start *</label>
            <input
              name="period_start"
              type="date"
              required
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Period end *</label>
            <input
              name="period_end"
              type="date"
              required
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
          <textarea
            name="notes"
            rows={3}
            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 resize-none"
            placeholder="Optional notes…"
          />
        </div>

        {error && <p className="text-xs text-red-500">{error}</p>}

        <div className="flex gap-3 pt-2">
          <button
            type="submit"
            disabled={saving}
            className="bg-gray-900 text-white text-sm px-5 py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50 transition-colors"
          >
            {saving ? 'Creating…' : 'Create pay run'}
          </button>
          <button
            type="button"
            onClick={() => router.back()}
            className="border border-gray-200 text-gray-600 text-sm px-5 py-2 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
