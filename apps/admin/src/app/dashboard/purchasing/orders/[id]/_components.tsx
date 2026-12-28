'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';

import { PO_STATUS_COLORS, fmtDate, label, money, send } from '../../../inventory/_shared.js';
import type { PurchaseOrder } from '../_components.js';
import type { GRN } from '../../grn/_components.js';

export function OrderDetailClient({
  order,
  grns,
  currency,
}: {
  order: PurchaseOrder;
  grns: GRN[];
  currency: string;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [error, setError] = useState('');

  const d = order.data;
  const status = d.status ?? 'draft';
  const items = d.items ?? [];

  async function patchStatus(newStatus: string) {
    setActionLoading(newStatus);
    setError('');
    try {
      await send('PATCH', `/purchasing/orders/${order.id}`, { status: newStatus });
      startTransition(() => router.refresh());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update the order');
    } finally {
      setActionLoading(null);
    }
  }

  // The steps the API allows from each status. Goods arrive through a goods receipt, which
  // also updates stock; an order without line items has nothing to receive, so it is closed by hand.
  const receivable = ['approved', 'ordered', 'partial_received'].includes(status);
  const steps: Array<{ to: string; text: string; busy: string }> = [
    ...(status === 'draft'
      ? [{ to: 'pending_approval', text: 'Submit for Approval', busy: 'Submitting…' }]
      : []),
    ...(status === 'pending_approval'
      ? [
          { to: 'approved', text: 'Approve', busy: 'Approving…' },
          { to: 'draft', text: 'Back to Draft', busy: 'Updating…' },
        ]
      : []),
    ...(status === 'approved'
      ? [{ to: 'ordered', text: 'Mark as Ordered', busy: 'Updating…' }]
      : []),
    ...(status === 'ordered' && items.length === 0
      ? [{ to: 'received', text: 'Mark as Received', busy: 'Updating…' }]
      : []),
  ];
  const canCancel = ['draft', 'pending_approval', 'approved', 'partial_received'].includes(status);

  return (
    <div className="px-8 py-8 max-w-7xl">
      <Link
        href="/dashboard/purchasing/orders"
        className="text-sm text-gray-500 hover:text-gray-900 mb-6 inline-block"
      >
        ← Purchase Orders
      </Link>

      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold text-gray-900 font-mono">
              {d.number ?? order.id.slice(0, 8).toUpperCase()}
            </h1>
            <span
              className={`text-xs px-2.5 py-1 rounded-full font-medium capitalize ${PO_STATUS_COLORS[status] ?? 'bg-gray-100 text-gray-600'}`}
            >
              {label(status)}
            </span>
          </div>
          {d.vendor_name && <p className="text-sm text-gray-500 mt-1">{d.vendor_name}</p>}
        </div>

        {/* Action bar */}
        <div className="flex items-center gap-2">
          {steps.map((step) => (
            <button
              key={step.to}
              onClick={() => void patchStatus(step.to)}
              disabled={actionLoading !== null}
              className={
                step.to === 'draft'
                  ? 'border border-gray-200 text-gray-700 text-sm px-4 py-2 rounded-lg hover:bg-gray-50 disabled:opacity-50 transition-colors'
                  : 'bg-blue-600 text-white text-sm px-4 py-2 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors'
              }
            >
              {actionLoading === step.to ? step.busy : step.text}
            </button>
          ))}
          {receivable && items.length > 0 && (
            <Link
              href={`/dashboard/purchasing/grn?new=true&poId=${order.id}`}
              className="bg-green-600 text-white text-sm px-4 py-2 rounded-lg hover:bg-green-700 transition-colors"
            >
              Receive Goods
            </Link>
          )}
          {canCancel && (
            <button
              onClick={() => void patchStatus('cancelled')}
              disabled={actionLoading !== null}
              className="border border-red-200 text-red-600 text-sm px-4 py-2 rounded-lg hover:bg-red-50 disabled:opacity-50 transition-colors"
            >
              {actionLoading === 'cancelled' ? 'Cancelling…' : 'Cancel'}
            </button>
          )}
        </div>
      </div>

      {error && <p className="text-sm text-red-600 mb-4">{error}</p>}

      <div className="grid grid-cols-3 gap-6">
        {/* Left: PO body */}
        <div className="col-span-2 space-y-6">
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-6">
            <div className="grid grid-cols-2 gap-x-8 gap-y-4 text-sm mb-6">
              <div>
                <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                  Vendor
                </p>
                <p className="text-gray-800">{d.vendor_name ?? '-'}</p>
              </div>
              <div>
                <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                  Order Date
                </p>
                <p className="text-gray-800">{fmtDate(d.order_date)}</p>
              </div>
              <div>
                <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                  Expected Date
                </p>
                <p className="text-gray-800">{fmtDate(d.expected_date)}</p>
              </div>
              {d.notes && (
                <div className="col-span-2">
                  <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                    Notes
                  </p>
                  <p className="text-gray-600">{d.notes}</p>
                </div>
              )}
            </div>

            {items.length > 0 && (
              <div>
                <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-3">
                  Line Items
                </p>
                <div className="overflow-hidden border border-gray-100 rounded-lg">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-gray-50 border-b border-gray-100">
                        <th className="text-left px-4 py-2 text-xs font-medium text-gray-500">
                          Description
                        </th>
                        <th className="text-right px-4 py-2 text-xs font-medium text-gray-500">
                          Qty
                        </th>
                        <th className="text-right px-4 py-2 text-xs font-medium text-gray-500">
                          Unit Price
                        </th>
                        <th className="text-right px-4 py-2 text-xs font-medium text-gray-500">
                          Total
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item, i) => (
                        <tr key={i} className="border-b border-gray-50 last:border-0">
                          <td className="px-4 py-2.5 text-gray-700">{item.description}</td>
                          <td className="px-4 py-2.5 text-gray-600 text-right">{item.quantity}</td>
                          <td className="px-4 py-2.5 text-gray-600 text-right">
                            {money(item.unit_price, currency)}
                          </td>
                          <td className="px-4 py-2.5 text-gray-800 text-right font-medium">
                            {money(item.quantity * item.unit_price, currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-gray-200 bg-gray-50">
                        <td
                          colSpan={3}
                          className="px-4 py-2.5 text-sm font-semibold text-gray-700 text-right"
                        >
                          Total
                        </td>
                        <td className="px-4 py-2.5 text-sm font-bold text-gray-900 text-right">
                          {money(d.total, currency)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right sidebar: GRNs + timeline */}
        <div className="space-y-4">
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-4">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">
              Goods Received ({grns.length})
            </p>
            {grns.length === 0 ? (
              <p className="text-xs text-gray-400 text-center py-4">No GRNs yet.</p>
            ) : (
              <div className="space-y-2">
                {grns.map((grn) => {
                  return (
                    <div
                      key={grn.id}
                      className="flex items-center justify-between py-2 border-b border-gray-100 last:border-0"
                    >
                      <div>
                        <p className="text-xs font-mono text-gray-700">
                          {grn.data.number ?? grn.id.slice(0, 8).toUpperCase()}
                        </p>
                        <p className="text-xs text-gray-400">{fmtDate(grn.data.received_date)}</p>
                      </div>
                      <span className="text-xs text-gray-500">
                        {(grn.data.items ?? []).reduce(
                          (s, i) => s + Number(i.received_qty ?? 0),
                          0,
                        )}{' '}
                        received
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            <Link
              href="/dashboard/purchasing/grn"
              className="mt-3 block text-xs text-gray-500 hover:text-gray-900 text-center"
            >
              View all GRNs →
            </Link>
          </div>

          {/* Timeline */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-4">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">
              Timeline
            </p>
            <ol className="relative border-l border-gray-200 space-y-4 ml-2">
              {[
                { label: 'Order created', date: order.createdAt.slice(0, 10), active: true },
                {
                  label: 'Approved',
                  date: undefined,
                  active: ['approved', 'ordered', 'partial_received', 'received'].includes(status),
                },
                {
                  label: 'Ordered from vendor',
                  date: undefined,
                  active: ['ordered', 'partial_received', 'received'].includes(status),
                },
                {
                  label: status === 'partial_received' ? 'Goods partly received' : 'Goods received',
                  date: grns[0]?.data.received_date,
                  active: ['partial_received', 'received'].includes(status),
                },
              ].map((ev, i) => (
                <li key={i} className="ml-4">
                  <div
                    className={`absolute -left-1.5 w-3 h-3 rounded-full border-2 ${ev.active ? 'bg-gray-900 border-gray-900' : 'bg-white border-gray-300'}`}
                  />
                  <p
                    className={`text-xs font-medium ${ev.active ? 'text-gray-900' : 'text-gray-400'}`}
                  >
                    {ev.label}
                  </p>
                  {ev.date && ev.active && (
                    <p className="text-xs text-gray-400">{fmtDate(ev.date)}</p>
                  )}
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}
