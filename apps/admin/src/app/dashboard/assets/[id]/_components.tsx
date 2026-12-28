'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { X } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';
import {
  CATEGORIES,
  CATEGORY_COLORS,
  CURRENCIES,
  DEPRECIATION_METHODS,
  STATUS_COLORS,
  STATUSES,
  assetBody,
  errorOf,
  fmtDate,
  fmtMoney,
  type Asset,
} from '../_shared';

function EditAssetSlideOver({
  asset,
  onClose,
  onSaved,
}: {
  asset: Asset;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const d = asset;

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const fd = new FormData(e.currentTarget);
    const body = { ...assetBody(fd), status: fd.get('status') as string };
    try {
      const res = await apiRequest(`/assets/${asset.id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await errorOf(res));
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update asset');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-black/30" onClick={onClose} />
      <div className="relative bg-white w-full max-w-lg h-full overflow-y-auto shadow-xl flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <h2 className="text-base font-semibold text-gray-900">Edit Asset</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={18} />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 px-6 py-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Name *</label>
            <input
              name="name"
              required
              defaultValue={d.name}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Category</label>
              <select
                name="category"
                defaultValue={d.category}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c.charAt(0).toUpperCase() + c.slice(1)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Status</label>
              <select
                name="status"
                defaultValue={d.status}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              >
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s.charAt(0).toUpperCase() + s.slice(1)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Assigned To</label>
              <input
                name="assignedTo"
                defaultValue={d.assignedTo ?? ''}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Location</label>
            <input
              name="location"
              defaultValue={d.location ?? ''}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Purchase Date</label>
              <input
                name="purchaseDate"
                type="date"
                defaultValue={d.purchaseDate?.slice(0, 10)}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Purchase Price</label>
              <input
                name="purchasePrice"
                type="number"
                step="0.01"
                min="0"
                defaultValue={d.purchasePrice}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Currency</label>
              <select
                name="currency"
                defaultValue={asset.currency}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              >
                {CURRENCIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Depreciation</label>
              <select
                name="depreciationMethod"
                defaultValue={asset.depreciationMethod}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              >
                {DEPRECIATION_METHODS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Useful Life (years)
              </label>
              <input
                name="usefulLifeYears"
                type="number"
                min="1"
                step="1"
                required
                defaultValue={asset.usefulLifeYears}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Value at End of Life
              </label>
              <input
                name="salvageValue"
                type="number"
                min="0"
                step="0.01"
                defaultValue={asset.salvageValue}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Serial Number</label>
              <input
                name="serialNumber"
                defaultValue={d.serialNumber ?? ''}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm font-mono outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
            <textarea
              name="notes"
              rows={3}
              defaultValue={d.notes ?? ''}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 resize-none"
            />
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <div className="flex gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="bg-gray-900 text-white text-sm px-5 py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50 transition-colors"
            >
              {saving ? 'Saving…' : 'Update'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="border border-gray-200 text-gray-600 text-sm px-5 py-2 rounded-lg hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function AssetDetailClient({ asset }: { asset: Asset }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [showEdit, setShowEdit] = useState(false);

  const d = asset;
  const status = d.status;
  const cat = d.category;

  // Depreciation calc
  const purchasePrice = Number(d.purchasePrice);
  const currentValue = d.currentBookValue;
  const depreciated = purchasePrice > 0 ? purchasePrice - currentValue : 0;
  const depreciationPct = purchasePrice > 0 ? Math.round((depreciated / purchasePrice) * 100) : 0;

  async function patchStatus(newStatus: string) {
    if (!confirm(`Mark this asset as ${newStatus}?`)) return;
    setActionLoading(newStatus);
    setError('');
    try {
      const res = await apiRequest(`/assets/${asset.id}`, {
        method: 'PUT',
        body: JSON.stringify({ status: newStatus }),
      });
      if (!res.ok) throw new Error(await errorOf(res));
      startTransition(() => router.refresh());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The asset could not be changed.');
    } finally {
      setActionLoading(null);
    }
  }

  return (
    <div className="px-8 py-8 max-w-7xl">
      <Link
        href="/dashboard/assets"
        className="text-sm text-gray-500 hover:text-gray-900 mb-6 inline-block"
      >
        ← Assets
      </Link>

      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold text-gray-900">{d.name}</h1>
            <span
              className={`text-xs px-2.5 py-1 rounded-full font-medium capitalize ${STATUS_COLORS[status] ?? 'bg-gray-100 text-gray-600'}`}
            >
              {status}
            </span>
          </div>
          {d.category && (
            <span
              className={`mt-2 inline-block text-xs px-2 py-0.5 rounded-full font-medium capitalize ${CATEGORY_COLORS[cat] ?? 'bg-gray-100 text-gray-600'}`}
            >
              {cat}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowEdit(true)}
            className="border border-gray-200 text-gray-700 text-sm px-4 py-2 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Edit
          </button>
          {status !== 'retired' && status !== 'disposed' && (
            <button
              onClick={() => void patchStatus('retired')}
              disabled={actionLoading !== null}
              className="border border-amber-200 text-amber-600 text-sm px-4 py-2 rounded-lg hover:bg-amber-50 disabled:opacity-50 transition-colors"
            >
              {actionLoading === 'retired' ? 'Retiring…' : 'Retire'}
            </button>
          )}
          {status !== 'disposed' && (
            <button
              onClick={() => void patchStatus('disposed')}
              disabled={actionLoading !== null}
              className="border border-red-200 text-red-600 text-sm px-4 py-2 rounded-lg hover:bg-red-50 disabled:opacity-50 transition-colors"
            >
              {actionLoading === 'disposed' ? 'Saving…' : 'Dispose'}
            </button>
          )}
        </div>
      </div>

      {error && <p className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="grid grid-cols-3 gap-6">
        {/* Left: all fields */}
        <div className="col-span-2">
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-6">
            <h2 className="text-sm font-semibold text-gray-900 mb-4">Asset Details</h2>
            <div className="grid grid-cols-2 gap-x-8 gap-y-4 text-sm">
              {[
                { label: 'Serial Number', value: d.serialNumber || '-' },
                {
                  label: 'Category',
                  value: d.category
                    ? d.category.charAt(0).toUpperCase() + d.category.slice(1)
                    : '-',
                },
                {
                  label: 'Status',
                  value: d.status ? d.status.charAt(0).toUpperCase() + d.status.slice(1) : '-',
                },
                { label: 'Assigned To', value: d.assignedTo || '-' },
                { label: 'Location', value: d.location || '-' },
                { label: 'Purchase Date', value: fmtDate(d.purchaseDate) },
                { label: 'Purchase Price', value: fmtMoney(d.purchasePrice, d.currency) },
                { label: 'Current Value', value: fmtMoney(currentValue, d.currency) },
                {
                  label: 'Depreciation',
                  value:
                    DEPRECIATION_METHODS.find((m) => m.value === d.depreciationMethod)?.label ??
                    '-',
                },
                { label: 'Useful Life', value: `${d.usefulLifeYears} years` },
              ].map(({ label, value }) => (
                <div key={label}>
                  <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                    {label}
                  </p>
                  <p className="text-gray-800">{value}</p>
                </div>
              ))}
              {d.notes && (
                <div className="col-span-2">
                  <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                    Notes
                  </p>
                  <p className="text-gray-600">{d.notes}</p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right: Depreciation + AI Insights */}
        <div className="space-y-4">
          {/* Depreciation card */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-5">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-4">
              Depreciation
            </p>
            {purchasePrice > 0 ? (
              <div className="space-y-3">
                <div className="flex justify-between items-center">
                  <p className="text-xs text-gray-500">Purchase Price</p>
                  <p className="text-sm font-medium text-gray-900">
                    {fmtMoney(purchasePrice, d.currency)}
                  </p>
                </div>
                <div className="flex justify-between items-center">
                  <p className="text-xs text-gray-500">Current Value</p>
                  <p className="text-sm font-medium text-gray-900">
                    {fmtMoney(currentValue, d.currency)}
                  </p>
                </div>
                <div className="flex justify-between items-center">
                  <p className="text-xs text-gray-500">Depreciated</p>
                  <p className="text-sm font-medium text-red-600">
                    {fmtMoney(depreciated, d.currency)}
                  </p>
                </div>
                <div className="mt-2">
                  <div className="flex justify-between mb-1">
                    <p className="text-xs text-gray-400">Value retained</p>
                    <p className="text-xs font-medium text-gray-700">{100 - depreciationPct}%</p>
                  </div>
                  <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-green-500 rounded-full"
                      style={{ width: `${100 - depreciationPct}%` }}
                    />
                  </div>
                  <p className="text-xs text-gray-400 mt-1">{depreciationPct}% depreciated</p>
                </div>
              </div>
            ) : (
              <p className="text-xs text-gray-400 text-center py-2">No purchase price set.</p>
            )}
          </div>
        </div>
      </div>

      {showEdit && (
        <EditAssetSlideOver
          asset={asset}
          onClose={() => setShowEdit(false)}
          onSaved={() =>
            startTransition(() => {
              router.refresh();
            })
          }
        />
      )}
    </div>
  );
}
