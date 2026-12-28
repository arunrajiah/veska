'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { X } from 'lucide-react';

import { SUPPORTED_CURRENCIES } from '@/lib/currency.js';
import {
  PO_STATUS_COLORS,
  fmtDate,
  label as statusLabel,
  money,
  send,
} from '../../../inventory/_shared.js';
import {
  StarRating,
  VENDOR_CATEGORIES,
  VENDOR_STATUS_COLORS,
  termsText,
  type PurchasingVendor,
} from '../_components.js';
import type { PurchaseOrder } from '../../orders/_components.js';

function EditVendorSlideOver({
  vendor,
  onClose,
  onSaved,
}: {
  vendor: PurchasingVendor;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const d = vendor.data;

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const fd = new FormData(e.currentTarget);
    // An emptied field is cleared; status, category and currency always have a value.
    const text = (name: string) => (fd.get(name) as string).trim() || null;
    try {
      await send('PATCH', `/purchasing/vendors/${vendor.id}`, {
        name: fd.get('name') as string,
        email: text('email'),
        phone: text('phone'),
        website: text('website'),
        address: text('address'),
        category: fd.get('category') as string,
        currency: fd.get('currency') as string,
        paymentTerms: Number(fd.get('paymentTerms') || 0),
        status: fd.get('status') as string,
        notes: text('notes'),
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update vendor');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-black/30" onClick={onClose} />
      <div className="relative bg-white w-full max-w-lg h-full overflow-y-auto shadow-xl flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <h2 className="text-base font-semibold text-gray-900">Edit Vendor</h2>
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
              <label className="block text-xs font-medium text-gray-700 mb-1">Email</label>
              <input
                name="email"
                type="email"
                defaultValue={d.email ?? ''}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Phone</label>
              <input
                name="phone"
                defaultValue={d.phone ?? ''}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Website</label>
            <input
              name="website"
              type="url"
              defaultValue={d.website ?? ''}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Address</label>
            <textarea
              name="address"
              rows={2}
              defaultValue={d.address ?? ''}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 resize-none"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Category</label>
              <select
                name="category"
                defaultValue={VENDOR_CATEGORIES.find((c) => c === d.category) ?? 'general'}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 bg-white"
              >
                {VENDOR_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c.replace('-', ' ')}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Payment Terms (days)
              </label>
              <input
                name="paymentTerms"
                type="number"
                min="0"
                defaultValue={d.paymentTerms ?? 30}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Currency</label>
              <select
                name="currency"
                defaultValue={d.currency ?? 'USD'}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 bg-white"
              >
                {SUPPORTED_CURRENCIES.map((cur) => (
                  <option key={cur.code} value={cur.code}>
                    {cur.code}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Status</label>
              <select
                name="status"
                defaultValue={d.status ?? 'active'}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 bg-white"
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="blacklisted">Blacklisted</option>
              </select>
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

export function PurchasingVendorDetailClient({
  vendor,
  orders,
  currency,
}: {
  vendor: PurchasingVendor;
  orders: PurchaseOrder[];
  currency: string;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [showEdit, setShowEdit] = useState(false);
  const d = vendor.data;
  const status = d.status ?? 'active';

  const [ratingError, setRatingError] = useState('');

  async function rate(score: number) {
    setRatingError('');
    try {
      await send('POST', `/vendors/${vendor.id}/ratings`, { category: 'overall', score });
      startTransition(() => router.refresh());
    } catch (err) {
      setRatingError(err instanceof Error ? err.message : 'Failed to save the rating');
    }
  }

  return (
    <div className="px-8 py-8 max-w-7xl">
      <Link
        href="/dashboard/purchasing/vendors"
        className="text-sm text-gray-500 hover:text-gray-900 mb-6 inline-block"
      >
        ← Purchasing Vendors
      </Link>

      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold text-gray-900">{d.name ?? 'Unnamed Vendor'}</h1>
            <span
              className={`text-xs px-2.5 py-1 rounded-full font-medium capitalize ${VENDOR_STATUS_COLORS[status] ?? 'bg-gray-100 text-gray-600'}`}
            >
              {status}
            </span>
          </div>
          <div className="flex items-center gap-3 mt-2">
            <StarRating rating={d.rating} />
            {!vendor.legacy && (
              <select
                aria-label="Rate this vendor"
                value=""
                onChange={(e) => e.target.value && void rate(Number(e.target.value))}
                className="text-xs border border-gray-200 rounded-lg px-2 py-1 bg-white text-gray-600"
              >
                <option value="">Add a rating</option>
                {[5, 4, 3, 2, 1].map((n) => (
                  <option key={n} value={n}>
                    {n} of 5
                  </option>
                ))}
              </select>
            )}
            {d.category && (
              <span className="text-sm text-gray-500 capitalize">
                {d.category.replace('-', ' ')}
              </span>
            )}
            {ratingError && <span className="text-xs text-red-500">{ratingError}</span>}
          </div>
        </div>
        <button
          onClick={() => setShowEdit(true)}
          className="border border-gray-200 text-gray-700 text-sm px-4 py-2 rounded-lg hover:bg-gray-50 transition-colors"
        >
          Edit
        </button>
      </div>

      <div className="grid grid-cols-3 gap-6">
        {/* Left: details */}
        <div className="col-span-2 space-y-6">
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-6">
            <h2 className="text-sm font-semibold text-gray-900 mb-4">Vendor Details</h2>
            <div className="grid grid-cols-2 gap-x-8 gap-y-4 text-sm">
              {[
                { label: 'Email', value: d.email ?? '-' },
                { label: 'Phone', value: d.phone ?? '-' },
                { label: 'Website', value: d.website ?? '-' },
                { label: 'Payment Terms', value: termsText(d.paymentTerms) },
                { label: 'Category', value: d.category?.replace('-', ' ') ?? '-' },
                { label: 'Currency', value: d.currency ?? '-' },
              ].map(({ label, value }) => (
                <div key={label}>
                  <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                    {label}
                  </p>
                  <p className="text-gray-800">{value}</p>
                </div>
              ))}
              {d.address && (
                <div className="col-span-2">
                  <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                    Address
                  </p>
                  <p className="text-gray-800 whitespace-pre-line">{d.address}</p>
                </div>
              )}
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

        {/* Right: POs + spend */}
        <div className="space-y-4">
          {/* Spend summary */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-4">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">
              Spend Summary
            </p>
            <div className="space-y-3">
              <div>
                <p className="text-xs text-gray-400">Total Orders</p>
                <p className="text-xl font-bold text-gray-900">{d.totalOrders ?? 0}</p>
              </div>
              <div>
                <p className="text-xs text-gray-400">Total Spend</p>
                <p className="text-xl font-bold text-gray-900">{money(d.totalSpend, currency)}</p>
              </div>
            </div>
          </div>

          {/* Purchase Orders list */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-4">
            <div className="flex items-center justify-between mb-3">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                Purchase Orders
              </p>
              <Link
                href="/dashboard/purchasing/orders"
                className="text-xs text-gray-400 hover:text-gray-900"
              >
                View all →
              </Link>
            </div>
            {orders.length === 0 ? (
              <p className="text-xs text-gray-400 text-center py-4">No orders yet.</p>
            ) : (
              <div className="space-y-2">
                {orders.slice(0, 8).map((o) => {
                  const poStatus = o.data.status ?? 'draft';
                  return (
                    <div
                      key={o.id}
                      className="flex items-center justify-between py-1.5 border-b border-gray-100 last:border-0"
                    >
                      <div>
                        <Link
                          href={`/dashboard/purchasing/orders/${o.id}`}
                          className="text-xs font-mono text-gray-700 hover:text-gray-900"
                        >
                          {o.data.number ?? o.id.slice(0, 8).toUpperCase()}
                        </Link>
                        <p className="text-xs text-gray-400">{fmtDate(o.data.order_date)}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs font-medium text-gray-700">
                          {money(o.data.total, currency)}
                        </p>
                        <span
                          className={`text-xs px-1.5 py-0.5 rounded-full font-medium capitalize ${PO_STATUS_COLORS[poStatus] ?? 'bg-gray-100 text-gray-600'}`}
                        >
                          {statusLabel(poStatus)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {showEdit && (
        <EditVendorSlideOver
          vendor={vendor}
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
