'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { X } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';
import {
  CONTRACT_TYPES,
  CURRENCIES,
  STATUS_COLORS,
  TYPE_COLORS,
  daysUntil,
  errorOf,
  fmtDate,
  fmtMoney,
  typeLabel,
  type Contract,
  type ContractEvent,
} from '../_shared';

function EditContractSlideOver({
  contract,
  onClose,
  onSaved,
}: {
  contract: Contract;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const d = contract;

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const fd = new FormData(e.currentTarget);
    const text = (name: string) => (fd.get(name) as string).trim() || null;
    const body = {
      title: fd.get('title') as string,
      partyA: fd.get('partyA') as string,
      partyB: fd.get('partyB') as string,
      partyBEmail: text('partyBEmail'),
      type: fd.get('type') as string,
      value: fd.get('value') ? Number(fd.get('value')) : null,
      currency: fd.get('currency') as string,
      startDate: text('startDate'),
      endDate: text('endDate'),
      autoRenew: fd.get('autoRenew') === 'on',
      content: text('content'),
    };
    try {
      const res = await apiRequest(`/contracts/${contract.id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await errorOf(res));
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update contract');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-black/30" onClick={onClose} />
      <div className="relative bg-white w-full max-w-lg h-full overflow-y-auto shadow-xl flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <h2 className="text-base font-semibold text-gray-900">Edit Contract</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={18} />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 px-6 py-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Title *</label>
            <input
              name="title"
              required
              defaultValue={d.title}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Your Company *</label>
            <input
              name="partyA"
              required
              defaultValue={contract.partyA}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Other Party *</label>
              <input
                name="partyB"
                required
                defaultValue={d.partyB}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Other Party Email
              </label>
              <input
                name="partyBEmail"
                type="email"
                defaultValue={d.partyBEmail ?? ''}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Type</label>
              <select
                name="type"
                defaultValue={d.type ?? 'service'}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              >
                {CONTRACT_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Value</label>
              <input
                name="value"
                type="number"
                step="0.01"
                min="0"
                defaultValue={d.value ?? ''}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Currency</label>
              <select
                name="currency"
                defaultValue={contract.currency ?? 'USD'}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              >
                {CURRENCIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Start Date</label>
              <input
                name="startDate"
                type="date"
                defaultValue={d.startDate?.slice(0, 10)}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">End Date</label>
              <input
                name="endDate"
                type="date"
                defaultValue={d.endDate?.slice(0, 10)}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <input
              name="autoRenew"
              id="autoRenewEdit"
              type="checkbox"
              defaultChecked={d.autoRenew}
              className="rounded border-gray-300"
            />
            <label htmlFor="autoRenewEdit" className="text-sm text-gray-700">
              Auto-renew
            </label>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
            <textarea
              name="content"
              rows={3}
              defaultValue={d.content ?? ''}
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

/** The changes the server allows from each status. Signing moves a contract to signed. */
const NEXT_STATUS: Record<string, { status: string; label: string }[]> = {
  draft: [
    { status: 'review', label: 'Start review' },
    { status: 'sent', label: 'Mark as sent' },
    { status: 'terminated', label: 'Terminate' },
  ],
  review: [
    { status: 'draft', label: 'Back to draft' },
    { status: 'sent', label: 'Mark as sent' },
    { status: 'terminated', label: 'Terminate' },
  ],
  sent: [{ status: 'terminated', label: 'Terminate' }],
  signed: [{ status: 'active', label: 'Activate' }],
  active: [
    { status: 'expired', label: 'Mark as expired' },
    { status: 'terminated', label: 'Terminate' },
  ],
};

export function ContractDetailPageClient({
  contract,
  events,
}: {
  contract: Contract;
  events: ContractEvent[];
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [showEdit, setShowEdit] = useState(false);

  const d = contract;
  const status = d.status;
  const canSign = ['draft', 'review', 'sent'].includes(status);
  const days = daysUntil(d.endDate);

  async function run(action: string, path: string, method: string, body?: unknown) {
    setActionLoading(action);
    setError('');
    try {
      const res = await apiRequest(`/contracts/${contract.id}${path}`, {
        method,
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      if (!res.ok) throw new Error(await errorOf(res));
      if (method === 'DELETE') router.push('/dashboard/contracts');
      startTransition(() => router.refresh());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The contract could not be changed.');
    } finally {
      setActionLoading(null);
    }
  }

  function setStatus(next: string) {
    if (next === 'terminated' && !confirm('Terminate this contract?')) return;
    void run(next, '/status', 'PUT', { status: next });
  }

  function sign(party: 'a' | 'b') {
    const name = prompt(`Name of the person who signed for ${party === 'a' ? d.partyA : d.partyB}`);
    if (name?.trim())
      void run(`sign-${party}`, '/sign', 'POST', { party, signatureName: name.trim() });
  }

  // Expiry countdown color
  const expiryColor =
    days == null
      ? 'text-gray-500'
      : days < 0
        ? 'text-red-600'
        : days < 30
          ? 'text-red-500'
          : days < 90
            ? 'text-orange-500'
            : 'text-green-600';

  return (
    <div className="px-8 py-8 max-w-7xl">
      <Link
        href="/dashboard/contracts"
        className="text-sm text-gray-500 hover:text-gray-900 mb-6 inline-block"
      >
        ← Contracts
      </Link>

      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold text-gray-900">{d.title}</h1>
            <span
              className={`text-xs px-2.5 py-1 rounded-full font-medium capitalize ${STATUS_COLORS[status] ?? 'bg-gray-100 text-gray-600'}`}
            >
              {status}
            </span>
            {
              <span
                className={`text-xs px-2.5 py-1 rounded-full font-medium capitalize ${TYPE_COLORS[d.type] ?? 'bg-gray-100 text-gray-600'}`}
              >
                {typeLabel(d.type)}
              </span>
            }
          </div>
          {d.partyB && <p className="text-sm text-gray-500 mt-1">{d.partyB}</p>}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowEdit(true)}
            className="border border-gray-200 text-gray-700 text-sm px-4 py-2 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Edit
          </button>
          {(NEXT_STATUS[status] ?? []).map((n) => (
            <button
              key={n.status}
              onClick={() => setStatus(n.status)}
              disabled={actionLoading !== null}
              className={`border text-sm px-4 py-2 rounded-lg disabled:opacity-50 transition-colors ${
                n.status === 'terminated'
                  ? 'border-red-200 text-red-600 hover:bg-red-50'
                  : 'border-gray-200 text-gray-700 hover:bg-gray-50'
              }`}
            >
              {actionLoading === n.status ? 'Saving…' : n.label}
            </button>
          ))}
          {status === 'draft' && (
            <button
              onClick={() => {
                if (confirm('Delete this draft?')) void run('delete', '', 'DELETE');
              }}
              disabled={actionLoading !== null}
              className="border border-red-200 text-red-600 text-sm px-4 py-2 rounded-lg hover:bg-red-50 disabled:opacity-50 transition-colors"
            >
              Delete
            </button>
          )}
        </div>
      </div>

      {error && <p className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="grid grid-cols-3 gap-6">
        {/* Left: details */}
        <div className="col-span-2">
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-6">
            <h2 className="text-sm font-semibold text-gray-900 mb-4">Contract Details</h2>
            <div className="grid grid-cols-2 gap-x-8 gap-y-4 text-sm">
              {[
                { label: 'Your Company', value: d.partyA },
                { label: 'Other Party', value: d.partyB },
                { label: 'Other Party Email', value: d.partyBEmail ?? '-' },
                {
                  label: 'Type',
                  value: typeLabel(d.type),
                },
                { label: 'Value', value: fmtMoney(d.value, d.currency) },
                { label: 'Start Date', value: fmtDate(d.startDate) },
                { label: 'End Date', value: fmtDate(d.endDate) },
                { label: 'Auto-Renew', value: d.autoRenew ? 'Yes' : 'No' },
                { label: 'Signed Date', value: fmtDate(d.signedAt) },
              ].map(({ label, value }) => (
                <div key={label}>
                  <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                    {label}
                  </p>
                  <p className="text-gray-800">{value}</p>
                </div>
              ))}
              {d.content && (
                <div className="col-span-2">
                  <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                    Notes
                  </p>
                  <p className="text-gray-600">{d.content}</p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right: Expiry countdown + AI Insights */}
        <div className="space-y-4">
          {/* Expiry countdown */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-5">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-4">
              Expiry Countdown
            </p>
            {d.endDate ? (
              <div className="text-center">
                <p className={`text-4xl font-bold ${expiryColor}`}>
                  {days == null ? '-' : days < 0 ? 'Expired' : `${days}`}
                </p>
                {days != null && days >= 0 && (
                  <p className="text-xs text-gray-400 mt-1">days remaining</p>
                )}
                <p className="text-xs text-gray-400 mt-2">Expires {fmtDate(d.endDate)}</p>
                {d.autoRenew && (
                  <p className="text-xs text-green-600 mt-2 font-medium">Auto-renews</p>
                )}
              </div>
            ) : (
              <p className="text-xs text-gray-400 text-center py-2">No end date set</p>
            )}
          </div>

          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-5">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">
              Signatures
            </p>
            {(
              [
                ['a', d.partyA, d.signatureA],
                ['b', d.partyB, d.signatureB],
              ] as const
            ).map(([party, company, signature]) => (
              <div key={party} className="flex items-center justify-between py-1.5 text-sm">
                <div>
                  <p className="text-xs text-gray-400">{company}</p>
                  <p className="text-gray-800">{signature ?? 'Not signed'}</p>
                </div>
                {!signature && canSign && (
                  <button
                    onClick={() => sign(party)}
                    disabled={actionLoading !== null}
                    className="text-xs text-gray-600 hover:text-gray-900 underline disabled:opacity-50"
                  >
                    Record signature
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-5">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">
              History
            </p>
            {events.map((ev) => (
              <div key={ev.id} className="py-1.5">
                <p className="text-sm text-gray-800">{ev.description}</p>
                <p className="text-xs text-gray-400">{fmtDate(ev.createdAt)}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {showEdit && (
        <EditContractSlideOver
          contract={contract}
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
