'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Upload } from 'lucide-react';
import Link from 'next/link';
import { ImportModal } from '@/components/import-modal.js';
import { useTranslations } from 'next-intl';

export function StatusBadge({ status }: { status?: string | undefined }) {
  if (status === 'active')
    return (
      <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-green-50 text-green-700">
        Active
      </span>
    );
  if (status === 'onLeave' || status === 'on_leave')
    return (
      <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-yellow-50 text-yellow-700">
        On Leave
      </span>
    );
  return (
    <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-gray-100 text-gray-500">
      {status ?? 'Inactive'}
    </span>
  );
}

export interface EmployeeRecord {
  id: string;
  data: Record<string, unknown> & { status?: string };
  createdAt: string;
}

function getField(d: EmployeeRecord['data'], ...keys: string[]): string {
  for (const k of keys) {
    const v = (d as Record<string, unknown>)[k];
    if (v != null && v !== '') return String(v);
  }
  return '';
}

// ---------- Main Employees Table Client Component ----------
export function EmployeesClient({
  employees: initial,
  error,
}: {
  employees: EmployeeRecord[];
  error: string | null;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [showImport, setShowImport] = useState(false);
  const employees = initial;
  const t = useTranslations('hr');

  const total = employees.length;
  const active = employees.filter((e) => e.data.status === 'active').length;
  const onLeave = employees.filter(
    (e) => e.data.status === 'onLeave' || e.data.status === 'on_leave',
  ).length;
  const thisMonth = employees.filter((e) => {
    const d = getField(e.data, 'hire_date', 'startDate', 'start_date');
    if (!d) return false;
    const dt = new Date(d);
    const now = new Date();
    return dt.getFullYear() === now.getFullYear() && dt.getMonth() === now.getMonth();
  }).length;

  return (
    <div className="px-8 py-8 max-w-6xl">
      {/* Stats */}
      <div className={error ? 'hidden' : 'grid grid-cols-4 gap-4 mb-6'}>
        {[
          { label: t('employees'), value: total },
          { label: 'Active', value: active },
          { label: 'On Leave', value: onLeave },
          { label: 'New This Month', value: thisMonth },
        ].map((s) => (
          <div key={s.label} className="bg-white border border-gray-200 rounded-xl shadow-sm p-4">
            <p className="text-xs text-gray-500 mb-1">{s.label}</p>
            <p className="text-2xl font-bold text-gray-900">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold text-gray-900">{t('employees')}</h1>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowImport(true)}
            aria-label="Import employees from CSV"
            className="flex items-center gap-1.5 border border-gray-200 text-gray-700 text-sm px-4 py-2 rounded-lg hover:bg-gray-50 transition-colors"
          >
            <Upload size={15} /> Import CSV
          </button>
          <Link
            href="/dashboard/hr/employees/new"
            className="flex items-center gap-1.5 bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
          >
            <Plus size={15} /> {t('newEmployee')}
          </Link>
        </div>
      </div>
      {showImport && (
        <ImportModal
          entityType="employees"
          onComplete={({ imported, skipped }) => {
            setShowImport(false);
            startTransition(() => router.refresh());
            void imported;
            void skipped;
          }}
          onClose={() => setShowImport(false)}
        />
      )}

      {error && (
        <p role="alert" className="mb-4 text-sm text-red-600">
          {error}
        </p>
      )}

      {/* Table */}
      {error ? null : employees.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-8 py-16 text-center">
          <p className="text-gray-400 text-sm">No employees yet.</p>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th scope="col" className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Name
                </th>
                <th scope="col" className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Position
                </th>
                <th scope="col" className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Department
                </th>
                <th scope="col" className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Email
                </th>
                <th scope="col" className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Status
                </th>
                <th scope="col" className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Start Date
                </th>
                <th scope="col" className="px-4 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {employees.map((emp) => {
                const d = emp.data;
                const firstName = getField(d, 'first_name', 'firstName');
                const lastName = getField(d, 'last_name', 'lastName');
                const name =
                  [firstName, lastName].filter(Boolean).join(' ') || getField(d, 'name') || '-';
                const position = getField(d, 'title', 'position', 'role') || '-';
                const dept = getField(d, 'department') || '-';
                const email = getField(d, 'email') || '-';
                const startDate = getField(d, 'hire_date', 'startDate', 'start_date');
                return (
                  <tr
                    key={emp.id}
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        router.push(`/dashboard/hr/employees/${emp.id}`);
                      }
                    }}
                    className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-inset"
                  >
                    <td className="px-4 py-3 font-medium text-gray-900">
                      <Link href={`/dashboard/hr/employees/${emp.id}`} className="hover:underline">
                        {name}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-gray-600">{position}</td>
                    <td className="px-4 py-3 text-gray-500">{dept}</td>
                    <td className="px-4 py-3 text-gray-500 text-xs">{email}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={d.status} />
                    </td>
                    <td className="px-4 py-3 text-gray-600 text-xs">
                      {startDate ? startDate.slice(0, 10) : '-'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        <Link
                          href={`/dashboard/hr/employees/${emp.id}`}
                          aria-label={`View employee ${name}`}
                          className="text-xs text-gray-500 hover:text-gray-900 px-2 py-1 rounded hover:bg-gray-100"
                        >
                          View →
                        </Link>
                      </div>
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
