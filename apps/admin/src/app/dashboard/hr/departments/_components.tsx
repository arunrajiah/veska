import { Plus } from 'lucide-react';
import Link from 'next/link';
import { formatCurrency } from '@/lib/currency';

interface DepartmentRow {
  id: string;
  name: string;
  headCount: number;
  head: string;
  budget: number | null;
  notes: string;
}

export function DepartmentsTable({
  rows,
  currency,
  error,
}: {
  rows: DepartmentRow[];
  currency: string;
  error: string | null;
}) {
  return (
    <div className="px-8 py-8 max-w-5xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Departments</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            {rows.length} {rows.length === 1 ? 'department' : 'departments'}
          </p>
        </div>
        <Link
          href="/dashboard/hr/departments/new"
          className="flex items-center gap-1.5 bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
        >
          <Plus size={15} /> New Department
        </Link>
      </div>

      {error && (
        <p role="alert" className="mb-4 text-sm text-red-600">
          {error}
        </p>
      )}

      {error && rows.length === 0 ? null : rows.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-8 py-16 text-center">
          <p className="text-gray-400 text-sm">No departments yet.</p>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Department Name
                </th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Head Count
                </th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Head</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Budget</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((dept) => (
                <tr
                  key={dept.id}
                  className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50"
                >
                  <td className="px-4 py-3 font-medium text-gray-900">
                    {dept.name}
                    {dept.notes && (
                      <span className="block text-xs font-normal text-gray-500">{dept.notes}</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-gray-600">{dept.headCount}</td>
                  <td className="px-4 py-3 text-gray-500">{dept.head || '-'}</td>
                  <td className="px-4 py-3 text-gray-500">
                    {dept.budget == null ? '-' : formatCurrency(dept.budget, currency)}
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
