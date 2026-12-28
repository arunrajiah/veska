'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { callApi, messageOf } from '../../service-desk/_api';
import { totalsByCurrency } from '../../hr/_fields';
import { StatusBadge, day, money, type PayrollRun } from '../_run';

export function PayrollRunsClient({
  runs,
  error,
  currency,
}: {
  runs: PayrollRun[];
  error: string | null;
  currency: string;
}) {
  const router = useRouter();
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');

  const totalRuns = runs.length;
  const paid = runs.filter((r) => r.status === 'paid');
  const open = runs.filter((r) => ['draft', 'processing', 'approved'].includes(r.status)).length;

  async function processRun(id: string) {
    setActionLoading(id);
    setActionError('');
    try {
      await callApi(`/payroll-runs/${id}/status`, 'PUT', { status: 'processing' });
      router.refresh();
    } catch (err) {
      setActionError(messageOf(err));
    } finally {
      setActionLoading(null);
    }
  }

  return (
    <div className="px-8 py-8 max-w-7xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Payroll Runs</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            {totalRuns} run{totalRuns !== 1 ? 's' : ''}
          </p>
        </div>
        <Link
          href="/dashboard/payroll/runs/new"
          className="bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
        >
          + New Payroll Run
        </Link>
      </div>

      {(error || actionError) && (
        <p role="alert" className="mb-6 text-sm text-red-600">
          {error || actionError}
        </p>
      )}

      {/* Stats */}
      <div className={error ? 'hidden' : 'grid grid-cols-4 gap-4 mb-8'}>
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-5 py-4">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">
            Total Runs
          </p>
          <p className="text-2xl font-semibold text-gray-900">{totalRuns}</p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-5 py-4">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">Paid</p>
          <p className="text-2xl font-semibold text-green-700">{paid.length}</p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-5 py-4">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">
            Not Paid Yet
          </p>
          <p className="text-2xl font-semibold text-blue-700">{open}</p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-5 py-4">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">
            Net Pay Paid
          </p>
          <p className="text-2xl font-semibold text-gray-900">
            {totalsByCurrency(
              paid.map((r) => ({ amount: Number(r.totalNet), currency: r.currency })),
              currency,
            )}
          </p>
        </div>
      </div>

      {/* Table */}
      {error ? null : runs.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-8 py-16 text-center">
          <p className="text-gray-400 text-sm">No payroll runs yet.</p>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Name</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Period</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Status</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Employees</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Gross</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Net</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">
                  Deductions
                </th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Paid On</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr
                  key={run.id}
                  className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50 cursor-pointer"
                  onClick={() => router.push(`/dashboard/payroll/runs/${run.id}`)}
                >
                  <td className="px-5 py-3 font-medium text-gray-900">{run.name}</td>
                  <td className="px-5 py-3 text-gray-600">
                    {day(run.periodStart)} to {day(run.periodEnd)}
                  </td>
                  <td className="px-5 py-3">
                    <StatusBadge status={run.status} />
                  </td>
                  <td className="px-5 py-3 text-gray-600">{run.employeeCount}</td>
                  <td className="px-5 py-3 text-gray-600">{money(run.totalGross, run.currency)}</td>
                  <td className="px-5 py-3 text-gray-600">{money(run.totalNet, run.currency)}</td>
                  <td className="px-5 py-3 text-gray-600">
                    {money(run.totalDeductions, run.currency)}
                  </td>
                  <td className="px-5 py-3 text-gray-500 text-xs">
                    {run.paidAt ? day(run.paidAt) : ''}
                  </td>
                  <td className="px-5 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center justify-end gap-2">
                      {run.status === 'draft' && (
                        <button
                          onClick={() => void processRun(run.id)}
                          disabled={actionLoading === run.id}
                          className="text-xs bg-blue-600 text-white px-3 py-1 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
                        >
                          {actionLoading === run.id ? 'Processing…' : 'Process'}
                        </button>
                      )}
                    </div>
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
