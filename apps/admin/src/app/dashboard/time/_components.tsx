'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { callApi, messageOf } from '../service-desk/_api';
import type { TimeEntry } from './_entries';

/** Entry dates are plain days, so they are shown without a time zone shift. */
export function fmtDate(d?: string) {
  if (!d) return '-';
  return new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function TimeStatus({ status = 'draft' }: { status?: string | undefined }) {
  const colors: Record<string, string> = {
    submitted: 'bg-yellow-50 text-yellow-700',
    approved: 'bg-green-50 text-green-700',
  };
  return (
    <span
      className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${colors[status] ?? 'bg-gray-100 text-gray-600'}`}
    >
      {status}
    </span>
  );
}

// Weekly bar chart: pure SVG, Mon-Sun, max height 80px
function WeeklyBarChart({ entries }: { entries: TimeEntry[] }) {
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  // Figure out current week (Mon = 0)
  const now = new Date();
  const day = now.getDay();
  const mondayOffset = day === 0 ? -6 : 1 - day;
  const monday = new Date(now);
  monday.setDate(now.getDate() + mondayOffset);
  monday.setHours(0, 0, 0, 0);

  const dayHours = DAYS.map((_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const iso = d.toLocaleDateString('en-CA');
    return entries
      .filter((e) => e.data?.date?.slice(0, 10) === iso)
      .reduce((s, e) => s + Number(e.data?.hours ?? 0), 0);
  });

  const maxH = Math.max(...dayHours, 1);
  const chartH = 80;
  const barW = 28;
  const gap = 12;
  const totalW = DAYS.length * (barW + gap) - gap;

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-5">
      <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-4">
        This Week
      </h2>
      <svg width={totalW} height={chartH + 24} className="overflow-visible">
        {DAYS.map((label, i) => {
          const h = dayHours[i] ?? 0;
          const barH = Math.max(2, Math.round((h / maxH) * chartH));
          const x = i * (barW + gap);
          const y = chartH - barH;
          return (
            <g key={label}>
              <rect
                x={x}
                y={y}
                width={barW}
                height={barH}
                rx={4}
                fill={h > 0 ? '#6366f1' : '#e5e7eb'}
              />
              <text
                x={x + barW / 2}
                y={chartH + 14}
                textAnchor="middle"
                fontSize={10}
                fill="#9ca3af"
              >
                {label}
              </text>
              {h > 0 && (
                <text x={x + barW / 2} y={y - 4} textAnchor="middle" fontSize={9} fill="#6366f1">
                  {h}h
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function TimeTrackingPageClient({
  entries,
  error,
}: {
  entries: TimeEntry[];
  error: string | null;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [actionError, setActionError] = useState('');
  const [approvingId, setApprovingId] = useState<string | null>(null);

  // Stats for this week
  const now = new Date();
  const day = now.getDay();
  const mondayOffset = day === 0 ? -6 : 1 - day;
  const monday = new Date(now);
  monday.setDate(now.getDate() + mondayOffset);
  monday.setHours(0, 0, 0, 0);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  const [from, to] = [monday, sunday].map((d) => d.toLocaleDateString('en-CA')) as [string, string];

  const thisWeek = entries.filter((e) => {
    const d = e.data?.date;
    if (!d) return false;
    return d.slice(0, 10) >= from && d.slice(0, 10) <= to;
  });

  const totalHoursWeek = thisWeek.reduce((s, e) => s + Number(e.data?.hours ?? 0), 0);
  const billableHours = thisWeek
    .filter((e) => e.data?.billable !== false)
    .reduce((s, e) => s + Number(e.data?.hours ?? 0), 0);
  const nonBillableHours = totalHoursWeek - billableHours;
  const pendingApproval = entries.filter((e) => e.data?.status === 'submitted').length;

  async function handleApprove(id: string) {
    setApprovingId(id);
    setActionError('');
    try {
      await callApi(`/time/entries/${id}`, 'PATCH', { status: 'approved' });
      startTransition(() => router.refresh());
    } catch (err) {
      setActionError(messageOf(err));
    } finally {
      setApprovingId(null);
    }
  }

  return (
    <div className="px-8 py-8 max-w-7xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Time Tracking</h1>
          <p className="text-sm text-gray-500 mt-0.5">Track and manage time entries</p>
        </div>
        <Link
          href="/dashboard/time/new"
          className="bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
        >
          + Log Time
        </Link>
      </div>

      {(error || actionError) && (
        <p role="alert" className="mb-4 text-sm text-red-600">
          {error || actionError}
        </p>
      )}

      {/* Stats */}
      <div className={error ? 'hidden' : 'grid grid-cols-4 gap-4 mb-8'}>
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-5 py-4">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">
            Hours This Week
          </p>
          <p className="text-2xl font-semibold text-gray-900">{totalHoursWeek.toFixed(1)}h</p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-5 py-4">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">
            Billable Hours
          </p>
          <p className="text-2xl font-semibold text-green-700">{billableHours.toFixed(1)}h</p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-5 py-4">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">
            Non-Billable
          </p>
          <p className="text-2xl font-semibold text-gray-600">{nonBillableHours.toFixed(1)}h</p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-5 py-4">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">
            Pending Approval
          </p>
          <p className="text-2xl font-semibold text-yellow-600">{pendingApproval}</p>
        </div>
      </div>

      {/* Weekly bar chart */}
      <div className="mb-8">
        <WeeklyBarChart entries={thisWeek} />
      </div>

      {/* Table */}
      {error ? null : entries.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-8 py-16 text-center">
          <p className="text-gray-400 text-sm">No time entries yet.</p>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
          <div className="px-5 py-3 border-b border-gray-100 bg-gray-50">
            <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-widest">
              All Entries
            </h2>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Date</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Employee</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Project</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Hours</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">
                  Description
                </th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Billable</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-gray-500">Status</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => {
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
                    <td className="px-5 py-3 text-right">
                      {d?.status === 'submitted' && (
                        <button
                          onClick={() => void handleApprove(entry.id)}
                          disabled={approvingId === entry.id}
                          className="text-xs text-green-600 hover:text-green-800 disabled:opacity-50"
                        >
                          {approvingId === entry.id ? '…' : 'Approve'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
