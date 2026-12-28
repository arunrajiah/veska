'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Plus, CheckCircle, XCircle } from 'lucide-react';
import { BulkActionBar } from '@/components/bulk-action-bar.js';
import { formatCurrency } from '@/lib/currency';
import { callApi, messageOf } from '../service-desk/_api';
import { totalsByCurrency } from '../hr/_fields';
import type { Expense } from './page.js';

function getStatus(e: Expense): string {
  return e.data.status ?? 'draft';
}

function getTitle(e: Expense): string {
  return e.data.description ?? e.data.title ?? '-';
}

function getSubmittedBy(e: Expense): string {
  return e.data.employee_name ?? e.data.employeeName ?? '-';
}

function getAmount(e: Expense): number {
  const a = e.data.amount ?? 0;
  return typeof a === 'number' ? a : parseFloat(String(a)) || 0;
}

const STATUS_COLORS: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-600',
  submitted: 'bg-yellow-50 text-yellow-700',
  approved: 'bg-green-50 text-green-700',
  rejected: 'bg-red-50 text-red-700',
  paid: 'bg-blue-50 text-blue-700',
};

type FilterTab = 'all' | 'draft' | 'submitted' | 'paid' | 'approved' | 'rejected';

// ---------------------------------------------------------------------------
// Main Client Component
// ---------------------------------------------------------------------------
export function ExpensesClient({
  expenses,
  error,
  currency,
}: {
  expenses: Expense[];
  error: string | null;
  currency: string;
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkLoading, setBulkLoading] = useState(false);

  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(null), 3500);
      return () => clearTimeout(t);
    }
  }, [toast]);

  const filtered =
    activeTab === 'all' ? expenses : expenses.filter((e) => getStatus(e) === activeTab);

  const allVisibleSelected = filtered.length > 0 && filtered.every((e) => selected.has(e.id));

  const toggleAll = () => {
    if (allVisibleSelected) {
      setSelected((prev) => {
        const next = new Set(prev);
        filtered.forEach((e) => next.delete(e.id));
        return next;
      });
    } else {
      setSelected((prev) => {
        const next = new Set(prev);
        filtered.forEach((e) => next.add(e.id));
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
        '/expenses/bulk',
        'POST',
        { ids: Array.from(selected), action },
      );
      const failCount = result.failed.length;
      setToast({
        message:
          failCount > 0
            ? `${result.processed} processed, ${failCount} not: ${result.failed[0]!.error}`
            : `${result.processed} expense${result.processed !== 1 ? 's' : ''} ${action === 'approve' ? 'approved' : 'rejected'}`,
        type: failCount > 0 ? 'error' : 'success',
      });
      setSelected(new Set());
      router.refresh();
    } catch (err) {
      setToast({
        message: messageOf(err),
        type: 'error',
      });
    } finally {
      setBulkLoading(false);
    }
  };

  const total = (status: string) =>
    totalsByCurrency(
      expenses
        .filter((e) => getStatus(e) === status)
        .map((e) => ({ amount: getAmount(e), currency: e.data.currency ?? 'USD' })),
      currency,
    );
  const pendingApproval = expenses.filter((e) => getStatus(e) === 'submitted').length;

  const decide = async (expense: Expense, status: 'approved' | 'rejected') => {
    setActionLoading(expense.id + '-' + status);
    try {
      await callApi(`/expenses/${expense.id}`, 'PATCH', { status });
      setToast({ message: `Expense ${status}`, type: 'success' });
    } catch (err) {
      setToast({ message: messageOf(err), type: 'error' });
    } finally {
      setActionLoading(null);
      router.refresh();
    }
  };

  const tabs: Array<{ id: FilterTab; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'draft', label: 'Drafts' },
    { id: 'submitted', label: 'Pending' },
    { id: 'approved', label: 'Approved' },
    { id: 'rejected', label: 'Rejected' },
    { id: 'paid', label: 'Paid' },
  ];

  return (
    <div className="px-8 py-8 max-w-6xl">
      {toast && (
        <div
          className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${
            toast.type === 'success' ? 'bg-green-600 text-white' : 'bg-red-600 text-white'
          }`}
        >
          {toast.message}
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-semibold text-gray-900">Expenses</h1>
        <Link
          href="/dashboard/expenses/new"
          className="flex items-center gap-1.5 bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
        >
          <Plus size={15} />
          New expense
        </Link>
      </div>

      {/* Stats */}
      <div className={error ? 'hidden' : 'grid grid-cols-4 gap-4 mb-6'}>
        <div className="bg-white border border-gray-200 rounded-xl px-5 py-4">
          <p className="text-xs text-gray-500 mb-1">Waiting for Approval</p>
          <p className="text-xl font-semibold text-gray-900">{total('submitted')}</p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl px-5 py-4">
          <p className="text-xs text-gray-500 mb-1">Pending Claims</p>
          <p className="text-xl font-semibold text-yellow-600">{pendingApproval}</p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl px-5 py-4">
          <p className="text-xs text-gray-500 mb-1">Approved, Not Paid</p>
          <p className="text-xl font-semibold text-green-700">{total('approved')}</p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl px-5 py-4">
          <p className="text-xs text-gray-500 mb-1">Paid</p>
          <p className="text-xl font-semibold text-gray-900">{total('paid')}</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 mb-4">
        {tabs.map(({ id, label }) => (
          <button
            key={id}
            onClick={() => setActiveTab(id)}
            className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${
              activeTab === id
                ? 'bg-gray-900 text-white'
                : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
            }`}
          >
            {label}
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
        <div className="bg-white border border-gray-200 rounded-xl px-8 py-16 text-center">
          <p className="text-gray-400 text-sm">No expenses found.</p>
          <Link
            href="/dashboard/expenses/new"
            className="mt-4 inline-flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-900"
          >
            <Plus size={14} /> Add an expense
          </Link>
        </div>
      ) : (
        <>
          <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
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
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Title</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                    Submitted By
                  </th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                    Category
                  </th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-gray-500">Amount</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Date</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Status</th>
                  <th className="px-4 py-3 text-xs font-medium text-gray-500 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((expense) => {
                  const status = getStatus(expense);
                  const isPending = status === 'submitted';
                  const isChecked = selected.has(expense.id);
                  return (
                    <tr
                      key={expense.id}
                      onClick={() => router.push(`/dashboard/expenses/${expense.id}`)}
                      className={`border-b border-gray-50 last:border-0 hover:bg-gray-50/50 cursor-pointer ${isChecked ? 'bg-blue-50/30' : ''}`}
                    >
                      <td
                        className="px-4 py-3 w-8"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleOne(expense.id);
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleOne(expense.id)}
                          className="rounded border-gray-300 text-gray-900 focus:ring-gray-900"
                        />
                      </td>
                      <td className="px-4 py-3 font-medium text-gray-900">{getTitle(expense)}</td>
                      <td className="px-4 py-3 text-gray-600">{getSubmittedBy(expense)}</td>
                      <td className="px-4 py-3">
                        <span className="capitalize text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-700">
                          {expense.data.category ?? '-'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-medium text-gray-900">
                        {formatCurrency(getAmount(expense), expense.data.currency ?? 'USD')}
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-500">
                        {expense.data.date ? expense.data.date.slice(0, 10) : '-'}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${STATUS_COLORS[status] ?? 'bg-gray-100 text-gray-600'}`}
                        >
                          {status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                        {isPending ? (
                          <div className="flex items-center justify-end gap-2">
                            <button
                              onClick={() => void decide(expense, 'approved')}
                              disabled={actionLoading !== null}
                              className="inline-flex items-center gap-1 text-xs text-green-600 hover:text-green-800 border border-green-100 px-2 py-1 rounded-lg transition-colors disabled:opacity-50"
                            >
                              <CheckCircle size={11} />
                              {actionLoading === expense.id + '-approved' ? '…' : 'Approve'}
                            </button>
                            <button
                              onClick={() => void decide(expense, 'rejected')}
                              disabled={actionLoading !== null}
                              className="inline-flex items-center gap-1 text-xs text-red-500 hover:text-red-700 border border-red-100 px-2 py-1 rounded-lg transition-colors disabled:opacity-50"
                            >
                              <XCircle size={11} />
                              {actionLoading === expense.id + '-rejected' ? '…' : 'Reject'}
                            </button>
                          </div>
                        ) : (
                          <Link
                            href={`/dashboard/expenses/${expense.id}`}
                            className="text-xs text-gray-500 hover:text-gray-900"
                          >
                            View →
                          </Link>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <BulkActionBar
            selectedCount={selected.size}
            onClear={() => setSelected(new Set())}
            actions={[
              {
                label: bulkLoading ? 'Processing…' : 'Approve All',
                onClick: () => void handleBulkAction('approve'),
              },
              {
                label: 'Reject All',
                onClick: () => void handleBulkAction('reject'),
                variant: 'danger',
              },
            ]}
          />
        </>
      )}
    </div>
  );
}
