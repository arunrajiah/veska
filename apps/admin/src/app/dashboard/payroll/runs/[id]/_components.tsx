'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { callApi, messageOf } from '../../../service-desk/_api';
import { StatusBadge, day, money, type PayrollRun } from '../../_run';

const DEDUCTIONS = [
  { key: 'taxDeduction', label: 'Tax' },
  { key: 'socialSecurity', label: 'Social security' },
  { key: 'medicare', label: 'Medicare' },
  { key: 'otherDeductions', label: 'Other' },
] as const;

type DeductionKey = (typeof DEDUCTIONS)[number]['key'];

interface PayrollItem extends Record<DeductionKey, string> {
  id: string;
  employeeId: string;
  employeeName: string;
  baseSalary: string;
  hoursWorked: string | null;
  grossPay: string;
  totalDeductions: string;
  netPay: string;
}

export interface PayrollRunWithItems extends PayrollRun {
  items: PayrollItem[];
}

const NEXT_STEP: Partial<Record<PayrollRun['status'], { status: string; label: string }>> = {
  draft: { status: 'processing', label: 'Start processing' },
  processing: { status: 'approved', label: 'Approve' },
  approved: { status: 'paid', label: 'Mark as paid' },
};

function downloadCsv(run: PayrollRunWithItems) {
  const rows = [
    [
      'Employee',
      'Hours',
      'Gross',
      ...DEDUCTIONS.map((d) => d.label),
      'Total deductions',
      'Net',
      'Currency',
    ],
    ...run.items.map((i) => [
      // A leading = + - @ would run as a formula in a spreadsheet
      i.employeeName.replace(/^[=+\-@]/, "'$&"),
      i.hoursWorked ?? '',
      i.grossPay,
      ...DEDUCTIONS.map((d) => i[d.key]),
      i.totalDeductions,
      i.netPay,
      run.currency,
    ]),
  ];
  const csv = rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `payroll-${run.periodStart}-to-${run.periodEnd}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

const button =
  'text-sm px-4 py-2 rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50 transition-colors';

export function PayrollRunDetail({ run }: { run: PayrollRunWithItems }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [notes, setNotes] = useState(run.notes ?? '');

  const editable = run.status === 'draft' || run.status === 'processing';
  const next = NEXT_STEP[run.status];
  const cur = run.currency;

  async function act(path: string, method: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      await callApi(`/payroll-runs/${run.id}${path}`, method, body);
      return true;
    } catch (err) {
      setError(messageOf(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function change(path: string, method: string, body?: unknown) {
    if (await act(path, method, body)) {
      setEditing(null);
      router.refresh();
    }
  }

  async function remove() {
    if (!confirm('Delete this payroll run?')) return;
    if (await act('', 'DELETE')) {
      router.push('/dashboard/payroll/runs');
      router.refresh();
    }
  }

  function saveDeductions(e: React.FormEvent<HTMLFormElement>, itemId: string) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    void change(
      `/items/${itemId}`,
      'PUT',
      Object.fromEntries(DEDUCTIONS.map((d) => [d.key, Number(fd.get(d.key) || 0)])),
    );
  }

  return (
    <div className="px-8 py-8 max-w-7xl">
      <div className="mb-4">
        <Link href="/dashboard/payroll/runs" className="text-xs text-gray-400 hover:text-gray-700">
          ← Payroll Runs
        </Link>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold text-gray-900">{run.name}</h1>
            <StatusBadge status={run.status} />
          </div>
          <p className="text-sm text-gray-500 mt-1">
            {day(run.periodStart)} to {day(run.periodEnd)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {run.items.length > 0 && (
            <button onClick={() => downloadCsv(run)} className={button}>
              Download CSV
            </button>
          )}
          {editable && (
            <button
              onClick={() => void change('/recalculate', 'POST')}
              disabled={busy}
              className={button}
            >
              Recalculate
            </button>
          )}
          {run.status === 'draft' && (
            <button onClick={() => void remove()} disabled={busy} className={button}>
              Delete
            </button>
          )}
          {next && (
            <>
              <button
                onClick={() => {
                  if (confirm('Cancel this payroll run?'))
                    void change('/status', 'PUT', { status: 'cancelled' });
                }}
                disabled={busy}
                className="text-sm px-4 py-2 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-50 transition-colors"
              >
                Cancel run
              </button>
              <button
                onClick={() => void change('/status', 'PUT', { status: next.status })}
                disabled={busy}
                className="text-sm px-4 py-2 rounded-lg bg-gray-900 text-white hover:bg-gray-700 disabled:opacity-50 transition-colors"
              >
                {next.label}
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="mb-6 text-sm text-red-600">
          {error}
        </p>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {[
          { label: 'Employees', value: String(run.employeeCount) },
          { label: 'Gross pay', value: money(run.totalGross, cur) },
          { label: 'Deductions', value: money(run.totalDeductions, cur) },
          { label: 'Net pay', value: money(run.totalNet, cur) },
        ].map((s) => (
          <div
            key={s.label}
            className="bg-white border border-gray-200 rounded-xl shadow-sm px-5 py-4"
          >
            <p className="text-xs text-gray-500 mb-1">{s.label}</p>
            <p className="text-2xl font-semibold text-gray-900">{s.value}</p>
          </div>
        ))}
      </div>

      {editable && (
        <p className="mb-4 text-sm text-gray-500">
          Veska does not work out tax or other deductions. Enter the amounts from your accountant or
          payroll provider for each employee before you approve the run.
        </p>
      )}

      <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-x-auto mb-6">
        {run.items.length === 0 ? (
          <p className="px-5 py-12 text-sm text-gray-500 text-center">
            No active employees are paid in {cur}. Add them under Employees
            {editable ? ', then choose Recalculate.' : '.'}
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50 text-xs text-gray-500">
                <th className="text-left px-4 py-3 font-medium">Employee</th>
                <th className="text-right px-4 py-3 font-medium">Hours</th>
                <th className="text-right px-4 py-3 font-medium">Gross</th>
                {DEDUCTIONS.map((d) => (
                  <th key={d.key} className="text-right px-4 py-3 font-medium">
                    {d.label}
                  </th>
                ))}
                <th className="text-right px-4 py-3 font-medium">Net</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {run.items.map((item) => (
                <tr key={item.id} className="border-b border-gray-50 last:border-0">
                  <td className="px-4 py-3 font-medium text-gray-900">
                    <Link
                      href={`/dashboard/hr/employees/${item.employeeId}`}
                      className="hover:underline"
                    >
                      {item.employeeName}
                    </Link>
                    {Number(item.baseSalary) === 0 && (
                      <span className="block text-xs font-normal text-amber-600">
                        No salary on record
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right text-gray-600 tabular-nums">
                    {item.hoursWorked ? Number(item.hoursWorked) : ''}
                  </td>
                  <td className="px-4 py-3 text-right text-gray-900 tabular-nums">
                    {money(item.grossPay, cur)}
                  </td>
                  {editing === item.id ? (
                    <td colSpan={DEDUCTIONS.length} className="px-4 py-2">
                      <form
                        id={`deductions-${item.id}`}
                        onSubmit={(e) => saveDeductions(e, item.id)}
                        className="grid grid-cols-4 gap-2"
                      >
                        {DEDUCTIONS.map((d) => (
                          <input
                            key={d.key}
                            name={d.key}
                            aria-label={`${d.label} for ${item.employeeName}`}
                            type="number"
                            min="0"
                            step="0.01"
                            defaultValue={Number(item[d.key])}
                            className="w-full min-w-20 border border-gray-200 rounded-lg px-2 py-1 text-sm text-right outline-none focus:ring-2 focus:ring-gray-900"
                          />
                        ))}
                      </form>
                    </td>
                  ) : (
                    DEDUCTIONS.map((d) => (
                      <td key={d.key} className="px-4 py-3 text-right text-gray-600 tabular-nums">
                        {money(item[d.key], cur)}
                      </td>
                    ))
                  )}
                  <td className="px-4 py-3 text-right font-medium text-gray-900 tabular-nums">
                    {money(item.netPay, cur)}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap text-xs">
                    {editing === item.id ? (
                      <>
                        <button
                          type="submit"
                          form={`deductions-${item.id}`}
                          disabled={busy}
                          className="text-indigo-600 hover:underline disabled:opacity-50"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditing(null)}
                          className="ml-3 text-gray-500 hover:underline"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        {editable && (
                          <button
                            onClick={() => setEditing(item.id)}
                            className="mr-3 text-indigo-600 hover:underline"
                          >
                            Edit deductions
                          </button>
                        )}
                        {run.status !== 'cancelled' && (
                          <Link
                            href={`/dashboard/payroll/payslips/${item.id}/print`}
                            className="text-indigo-600 hover:underline"
                          >
                            Payslip
                          </Link>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-gray-100 bg-gray-50 flex items-center justify-between">
          <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Notes</h2>
          {run.status !== 'paid' && (
            <button
              onClick={() => void change('', 'PUT', { notes })}
              disabled={busy || notes === (run.notes ?? '')}
              className="text-xs text-gray-600 hover:text-gray-900 px-3 py-1 rounded hover:bg-gray-100 disabled:opacity-50 transition-colors"
            >
              Save
            </button>
          )}
        </div>
        <textarea
          aria-label="Notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          readOnly={run.status === 'paid'}
          rows={4}
          placeholder={run.status === 'paid' ? 'No notes' : 'Add notes about this payroll run'}
          className="w-full p-4 text-sm text-gray-700 bg-white outline-none resize-none"
        />
      </div>
    </div>
  );
}
