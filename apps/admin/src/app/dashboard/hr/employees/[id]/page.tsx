import Link from 'next/link';
import { formatCurrency } from '@/lib/currency';
import { companyCurrency, employeeName, field, load, loadDepartmentNames } from '../../_data';
import { EditToggle } from './_components.js';

interface HrRecord {
  id: string;
  data: Record<string, unknown>;
}

function StatusBadge({ status }: { status?: string }) {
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

function LeaveTypeBadge({ type }: { type?: string }) {
  const colors: Record<string, string> = {
    annual: 'bg-blue-50 text-blue-700',
    sick: 'bg-orange-50 text-orange-700',
    personal: 'bg-purple-50 text-purple-700',
    maternity: 'bg-pink-50 text-pink-700',
    paternity: 'bg-teal-50 text-teal-700',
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

export default async function EmployeeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [{ data: record, error, status: httpStatus }, leave, currency, departments] =
    await Promise.all([
      load<HrRecord>(`/hr/employees/${id}`),
      load<HrRecord[]>(`/hr/leave?employeeId=${id}`),
      companyCurrency(),
      loadDepartmentNames(),
    ]);
  const leaveRecords = leave.data ?? [];

  if (!record) {
    return (
      <div className="px-8 py-8">
        <p className="text-gray-500 text-sm">
          {httpStatus === 404 ? 'Employee not found.' : error}
        </p>
        <Link
          href="/dashboard/hr/employees"
          className="mt-4 inline-block text-sm text-gray-600 hover:text-gray-900"
        >
          ← Back to employees
        </Link>
      </div>
    );
  }

  const d = record.data;
  const fullName = employeeName(d) || 'Employee';
  const position = field(d, 'title', 'position');
  const status = field(d, 'status') || 'inactive';
  const startDate = field(d, 'hire_date', 'startDate', 'start_date');

  const salary = Number(d['salary'] ?? 0);
  const hourly = d['pay_type'] ? d['pay_type'] === 'hourly' : salary < 200;

  return (
    <div className="px-8 py-8 max-w-5xl">
      <div className="mb-4">
        <Link href="/dashboard/hr/employees" className="text-xs text-gray-400 hover:text-gray-700">
          ← Employees
        </Link>
      </div>

      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold text-gray-900">{fullName}</h1>
            <StatusBadge status={status} />
          </div>
          {position && <p className="text-sm text-gray-500 mt-0.5">{position}</p>}
        </div>
      </div>

      <EditToggle employee={{ id, data: d }} currency={currency} departments={departments} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left: Details */}
        <div className="space-y-4">
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
            <div className="px-5 py-3 border-b border-gray-100 bg-gray-50">
              <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                Details
              </h2>
            </div>
            <dl className="divide-y divide-gray-50">
              {[
                { label: 'Email', value: field(d, 'email') },
                { label: 'Phone', value: field(d, 'phone') },
                { label: 'Department', value: field(d, 'department') },
                { label: 'Position', value: position },
                { label: 'Start Date', value: startDate ? startDate.slice(0, 10) : '' },
                {
                  label: hourly && salary ? 'Hourly rate' : 'Yearly salary',
                  value: salary ? formatCurrency(salary, field(d, 'currency') || currency) : '',
                },
                { label: 'Notes', value: field(d, 'notes') },
              ].map(({ label, value }) => (
                <div key={label} className="px-5 py-3 flex items-center gap-4">
                  <dt className="text-xs text-gray-500 w-28 shrink-0">{label}</dt>
                  <dd className="text-sm text-gray-900">
                    {value || <span className="text-gray-300">-</span>}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>

        {/* Right: Leave history */}
        <div className="space-y-4">
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
            <div className="px-5 py-3 border-b border-gray-100 bg-gray-50">
              <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                Leave History
              </h2>
            </div>
            {leaveRecords.length === 0 ? (
              <p className="px-5 py-4 text-sm text-gray-400">
                {leave.error ?? 'No leave requests.'}
              </p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-50 bg-gray-50/50">
                    <th className="text-left px-4 py-2 text-xs font-medium text-gray-500">Type</th>
                    <th className="text-left px-4 py-2 text-xs font-medium text-gray-500">Dates</th>
                    <th className="text-left px-4 py-2 text-xs font-medium text-gray-500">
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {leaveRecords.map((lr) => {
                    const ld = lr.data as Record<string, unknown>;
                    const start = field(ld, 'start_date', 'startDate');
                    const end = field(ld, 'end_date', 'endDate');
                    return (
                      <tr key={lr.id} className="border-b border-gray-50 last:border-0">
                        <td className="px-4 py-2.5">
                          <LeaveTypeBadge type={field(ld, 'leave_type', 'type')} />
                        </td>
                        <td className="px-4 py-2.5 text-xs text-gray-500">
                          {start ? start.slice(0, 10) : '-'} → {end ? end.slice(0, 10) : '-'}
                        </td>
                        <td className="px-4 py-2.5 text-xs capitalize text-gray-600">
                          {field(ld, 'status') || 'pending'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
