'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { callApi, messageOf } from '../../service-desk/_api';
import { Plus, Check, XCircle } from 'lucide-react';
import { BulkActionBar } from '@/components/bulk-action-bar.js';
import { useTranslations } from 'next-intl';

export interface LeaveRecord {
  id: string;
  data: Record<string, unknown> & { status?: string };
  createdAt: string;
}

function getField(d: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = d[k];
    if (v != null && v !== '') return String(v);
  }
  return '';
}

function StatusBadge({ status }: { status?: string }) {
  const t = useTranslations('hr');
  if (status === 'approved')
    return (
      <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-green-50 text-green-700">
        {t('leaveStatus.approved')}
      </span>
    );
  if (status === 'rejected')
    return (
      <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-red-50 text-red-700">
        {t('leaveStatus.rejected')}
      </span>
    );
  return (
    <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-yellow-50 text-yellow-700">
      {t('leaveStatus.pending')}
    </span>
  );
}

function LeaveTypeBadge({ type }: { type?: string }) {
  const colors: Record<string, string> = {
    annual: 'bg-blue-50 text-blue-700',
    sick: 'bg-orange-50 text-orange-700',
    parental: 'bg-pink-50 text-pink-700',
  };
  const t = type ?? 'annual';
  return (
    <span
      className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${colors[t] ?? 'bg-gray-100 text-gray-600'}`}
    >
      {t}
    </span>
  );
}

/** Calendar days from the first to the last day, both included. */
function leaveDays(d: Record<string, unknown>): number {
  const start = Date.parse(getField(d, 'start_date', 'startDate').slice(0, 10));
  const end = Date.parse(getField(d, 'end_date', 'endDate').slice(0, 10));
  return Number.isNaN(end - start) ? 0 : Math.round((end - start) / 86400000) + 1;
}

function LeaveActionButtons({
  leaveId,
  status,
  onRefresh,
  onError,
}: {
  leaveId: string;
  status: string;
  onRefresh: () => void;
  onError: (message: string) => void;
}) {
  const [loading, setLoading] = useState<string | null>(null);

  async function doAction(action: 'approve' | 'reject') {
    setLoading(action);
    try {
      await callApi(`/hr/leave/${leaveId}`, 'PATCH', {
        status: action === 'approve' ? 'approved' : 'rejected',
      });
    } catch (err) {
      onError(messageOf(err));
    } finally {
      setLoading(null);
      onRefresh();
    }
  }

  if (status !== 'pending') return null;

  return (
    <div className="flex items-center gap-1">
      <button
        onClick={() => void doAction('approve')}
        disabled={loading !== null}
        className="flex items-center gap-1 text-xs px-2 py-1 rounded border border-green-200 text-green-700 hover:bg-green-50 disabled:opacity-50 transition-colors"
      >
        <Check size={11} /> Approve
      </button>
      <button
        onClick={() => void doAction('reject')}
        disabled={loading !== null}
        className="flex items-center gap-1 text-xs px-2 py-1 rounded border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-50 transition-colors"
      >
        <XCircle size={11} /> Reject
      </button>
    </div>
  );
}

type FilterTab = 'all' | 'pending' | 'approved' | 'rejected';

export function LeaveClient({
  records: initial,
  error,
}: {
  records: LeaveRecord[];
  error: string | null;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [filter, setFilter] = useState<FilterTab>('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkLoading, setBulkLoading] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const t = useTranslations('hr');

  const pending = initial.filter((r) => (r.data.status ?? 'pending') === 'pending');
  const approved = initial.filter((r) => r.data.status === 'approved');
  const totalDays = approved.reduce((sum, r) => sum + leaveDays(r.data), 0);

  const filtered = initial.filter((r) => {
    if (filter === 'all') return true;
    return (r.data.status ?? 'pending') === filter;
  });

  const allVisibleSelected = filtered.length > 0 && filtered.every((r) => selected.has(r.id));

  const toggleAll = () => {
    if (allVisibleSelected) {
      setSelected((prev) => {
        const next = new Set(prev);
        filtered.forEach((r) => next.delete(r.id));
        return next;
      });
    } else {
      setSelected((prev) => {
        const next = new Set(prev);
        filtered.forEach((r) => next.add(r.id));
        return next;
      });
    }
  };

  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBulkAction = async (action: 'approve' | 'reject') => {
    if (selected.size === 0) return;
    setBulkLoading(true);
    try {
      const result = await callApi<{ processed: number; failed: { id: string; error: string }[] }>(
        '/hr/leave/bulk',
        'POST',
        { ids: Array.from(selected), action },
      );
      const failCount = result.failed.length;
      setToast({
        message:
          failCount > 0
            ? `${result.processed} processed, ${failCount} not: ${result.failed[0]!.error}`
            : `${result.processed} request${result.processed !== 1 ? 's' : ''} ${action === 'approve' ? 'approved' : 'rejected'}`,
        type: failCount > 0 ? 'error' : 'success',
      });
      setSelected(new Set());
      startTransition(() => router.refresh());
    } catch (err) {
      setToast({
        message: messageOf(err),
        type: 'error',
      });
    } finally {
      setBulkLoading(false);
    }
  };

  // Auto-clear toast
  if (toast) {
    setTimeout(() => setToast(null), 3500);
  }

  const TABS: { key: FilterTab; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'pending', label: 'Pending' },
    { key: 'approved', label: 'Approved' },
    { key: 'rejected', label: 'Rejected' },
  ];

  return (
    <div className="px-8 py-8 max-w-6xl">
      {toast && (
        <div
          className={`fixed bottom-6 right-6 z-[100] px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${
            toast.type === 'success' ? 'bg-green-600 text-white' : 'bg-red-600 text-white'
          }`}
        >
          {toast.message}
        </div>
      )}

      {/* Stats */}
      <div className={error ? 'hidden' : 'grid grid-cols-3 gap-4 mb-6'}>
        {[
          { label: t('leaveStatus.pending'), value: pending.length },
          { label: t('leaveStatus.approved'), value: approved.length },
          { label: 'Approved days', value: totalDays },
        ].map((s) => (
          <div key={s.label} className="bg-white border border-gray-200 rounded-xl shadow-sm p-4">
            <p className="text-xs text-gray-500 mb-1">{s.label}</p>
            <p className="text-2xl font-bold text-gray-900">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold text-gray-900">{t('leaveRequests')}</h1>
        <Link
          href="/dashboard/hr/leave/new"
          className="flex items-center gap-1.5 bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
        >
          <Plus size={15} /> {t('newLeaveRequest')}
        </Link>
      </div>

      {/* Filter Tabs */}
      <div className="flex gap-1 border-b border-gray-200 mb-4">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setFilter(t.key)}
            className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
              filter === t.key
                ? 'border-gray-900 text-gray-900'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="mb-4 text-sm text-red-600">
          {error}
        </p>
      )}

      {/* Table */}
      {error ? null : filtered.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-8 py-16 text-center">
          <p className="text-gray-400 text-sm">No leave requests found.</p>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="px-4 py-3 w-8">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={toggleAll}
                    className="rounded border-gray-300 text-gray-900 focus:ring-gray-900"
                  />
                </th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Employee</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Type</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Start Date
                </th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">End Date</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Days</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Status</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((record) => {
                const d = record.data as Record<string, unknown>;
                const empName = getField(d, 'employee_name', 'employeeName', 'employee_id') || '-';
                const type = getField(d, 'leave_type', 'type') || 'annual';
                const startDate = getField(d, 'start_date', 'startDate');
                const endDate = getField(d, 'end_date', 'endDate');
                const days = leaveDays(d) || '-';
                const status = getField(d, 'status') || 'pending';
                const isChecked = selected.has(record.id);
                return (
                  <tr
                    key={record.id}
                    className={`border-b border-gray-50 last:border-0 hover:bg-gray-50/50 ${isChecked ? 'bg-blue-50/30' : ''}`}
                  >
                    <td
                      className="px-4 py-3 w-8"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleOne(record.id);
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleOne(record.id)}
                        className="rounded border-gray-300 text-gray-900 focus:ring-gray-900"
                      />
                    </td>
                    <td className="px-4 py-3 font-medium text-gray-900">
                      <Link href={`/dashboard/hr/leave/${record.id}`} className="hover:underline">
                        {empName}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <LeaveTypeBadge type={type} />
                    </td>
                    <td className="px-4 py-3 text-gray-400 text-xs">
                      {startDate ? startDate.slice(0, 10) : '-'}
                    </td>
                    <td className="px-4 py-3 text-gray-400 text-xs">
                      {endDate ? endDate.slice(0, 10) : '-'}
                    </td>
                    <td className="px-4 py-3 text-gray-600">{days}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <LeaveActionButtons
                        leaveId={record.id}
                        status={status}
                        onRefresh={() => startTransition(() => router.refresh())}
                        onError={(message) => setToast({ message, type: 'error' })}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <BulkActionBar
        selectedCount={selected.size}
        onClear={() => setSelected(new Set())}
        actions={[
          {
            label: bulkLoading ? 'Processing…' : t('approveAll'),
            onClick: () => void handleBulkAction('approve'),
          },
          {
            label: t('rejectAll'),
            onClick: () => void handleBulkAction('reject'),
            variant: 'danger',
          },
        ]}
      />
    </div>
  );
}
