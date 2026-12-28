'use client';

import { useState, useMemo } from 'react';
import Link from 'next/link';
import { TimeStatus, fmtDate } from '../_components';
import type { TimeEntry } from '../_entries';

const PAGE_SIZE = 20;

export function TimeEntriesClient({
  entries,
  error,
}: {
  entries: TimeEntry[];
  error: string | null;
}) {
  const [projectFilter, setProjectFilter] = useState('');
  const [dateStart, setDateStart] = useState('');
  const [dateEnd, setDateEnd] = useState('');
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    return entries.filter((e) => {
      const d = e.data;
      if (projectFilter && !d?.project_name?.toLowerCase().includes(projectFilter.toLowerCase()))
        return false;
      if (dateStart && (d?.date ?? '').slice(0, 10) < dateStart) return false;
      if (dateEnd && (d?.date ?? '').slice(0, 10) > dateEnd) return false;
      return true;
    });
  }, [entries, projectFilter, dateStart, dateEnd]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  function exportCSV() {
    const rows = [
      ['Date', 'Employee', 'Project', 'Description', 'Hours', 'Billable', 'Status'],
      ...filtered.map((e) => {
        const d = e.data;
        return [
          d?.date?.slice(0, 10) ?? '',
          d?.employee_name ?? d?.employeeName ?? '',
          d?.project_name ?? '',
          d?.description ?? '',
          String(d?.hours ?? ''),
          d?.billable !== false ? 'Yes' : 'No',
          d?.status ?? 'draft',
        ];
      }),
    ];
    const csv = rows
      .map((r) => r.map((c) => `"${c.replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'time-entries.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="px-8 py-8 max-w-7xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Time Entries</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            {filtered.length} entr{filtered.length !== 1 ? 'ies' : 'y'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={exportCSV}
            className="border border-gray-200 text-gray-700 text-sm px-4 py-2 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Export CSV
          </button>
          <Link
            href="/dashboard/time/new"
            className="bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
          >
            + Log Time
          </Link>
        </div>
      </div>

      {error && (
        <p role="alert" className="mb-4 text-sm text-red-600">
          {error}
        </p>
      )}

      {/* Filters */}
      <div className="flex items-center gap-3 mb-6 flex-wrap">
        <input
          type="text"
          placeholder="Filter by project…"
          value={projectFilter}
          onChange={(e) => {
            setProjectFilter(e.target.value);
            setPage(1);
          }}
          className="border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 w-52"
        />
        <div className="flex items-center gap-2">
          <label className="text-xs text-gray-500">From</label>
          <input
            type="date"
            value={dateStart}
            onChange={(e) => {
              setDateStart(e.target.value);
              setPage(1);
            }}
            className="border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
          />
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-gray-500">To</label>
          <input
            type="date"
            value={dateEnd}
            onChange={(e) => {
              setDateEnd(e.target.value);
              setPage(1);
            }}
            className="border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
          />
        </div>
        {(projectFilter || dateStart || dateEnd) && (
          <button
            onClick={() => {
              setProjectFilter('');
              setDateStart('');
              setDateEnd('');
              setPage(1);
            }}
            className="text-xs text-gray-500 hover:text-gray-900 border border-gray-200 px-2 py-1.5 rounded-lg"
          >
            Clear
          </button>
        )}
      </div>

      {/* Table */}
      {error ? null : paginated.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-8 py-16 text-center">
          <p className="text-gray-400 text-sm">No time entries found.</p>
        </div>
      ) : (
        <>
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden mb-4">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50">
                  <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Date</th>
                  <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">
                    Employee
                  </th>
                  <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Project</th>
                  <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Hours</th>
                  <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">
                    Description
                  </th>
                  <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">
                    Billable
                  </th>
                  <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Status</th>
                </tr>
              </thead>
              <tbody>
                {paginated.map((entry) => {
                  const d = entry.data;
                  return (
                    <tr
                      key={entry.id}
                      className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50"
                    >
                      <td className="px-5 py-3 text-xs text-gray-500">
                        <Link
                          href={`/dashboard/time/entries/${entry.id}`}
                          className="hover:underline"
                        >
                          {fmtDate(d?.date)}
                        </Link>
                      </td>
                      <td className="px-5 py-3 font-medium text-gray-900">
                        {d?.employee_name ?? d?.employeeName ?? '-'}
                      </td>
                      <td className="px-5 py-3 text-gray-600">{d?.project_name ?? '-'}</td>
                      <td className="px-5 py-3 font-medium text-gray-900">
                        {d?.hours != null ? `${d.hours}h` : '-'}
                      </td>
                      <td className="px-5 py-3 text-gray-500 max-w-48 truncate">
                        {d?.description ?? '-'}
                      </td>
                      <td className="px-5 py-3">
                        {d?.billable !== false ? (
                          <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-blue-50 text-blue-700">
                            Billable
                          </span>
                        ) : (
                          <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-gray-100 text-gray-500">
                            Non-billable
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3">
                        <TimeStatus status={d?.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between">
              <p className="text-xs text-gray-500">
                Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filtered.length)}{' '}
                of {filtered.length}
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1}
                  className="text-sm px-3 py-1.5 border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-40 transition-colors"
                >
                  Previous
                </button>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page === totalPages}
                  className="text-sm px-3 py-1.5 border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-40 transition-colors"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
