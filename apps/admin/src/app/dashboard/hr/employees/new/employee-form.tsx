'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { callApi, messageOf } from '../../../service-desk/_api';
import { CurrencySelect } from '../../_fields';

type Data = Record<string, unknown>;

/** Adds an employee, or changes one when `employee` is given. */
export default function EmployeeForm({
  currency,
  departments,
  employee,
  onDone,
}: {
  currency: string;
  departments: string[];
  employee?: { id: string; data: Data };
  onDone?: () => void;
}) {
  const d = employee?.data ?? {};
  // Imported and older records use other names for the same fields.
  const was = (...keys: string[]) =>
    String(keys.map((k) => d[k]).find((v) => v != null && v !== '') ?? '');
  const status = was('status') === 'onLeave' ? 'on_leave' : was('status') || 'active';
  const department = was('department');
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const salary = Number(was('salary') || 0);
  const [payType, setPayType] = useState(
    was('pay_type') || (salary > 0 && salary < 200 ? 'hourly' : 'salary'),
  );

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError('');

    const fd = new FormData(e.currentTarget);
    // An emptied field is cleared on an existing employee and left out of a new one.
    const text = (key: string) => (fd.get(key) as string).trim() || (employee ? null : undefined);
    const body = {
      first_name: (fd.get('first_name') as string).trim(),
      last_name: text('last_name'),
      email: text('email'),
      phone: text('phone'),
      department: text('department'),
      title: text('title'),
      hire_date: text('hire_date'),
      salary: text('salary') ? Number(fd.get('salary')) : text('salary'),
      pay_type: fd.get('pay_type') as string,
      currency: fd.get('currency') as string,
      status: fd.get('status') as string,
      notes: text('notes'),
    };

    try {
      if (employee) {
        await callApi(`/hr/employees/${employee.id}`, 'PATCH', body);
        onDone?.();
      } else {
        await callApi('/hr/employees', 'POST', body);
        router.push('/dashboard/hr/employees');
      }
      router.refresh();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={employee ? 'mb-6 max-w-xl' : 'px-8 py-8 max-w-xl'}>
      {!employee && (
        <div className="mb-6">
          <h1 className="text-2xl font-semibold text-gray-900">New employee</h1>
        </div>
      )}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="bg-white border border-gray-200 rounded-xl p-6 space-y-4"
      >
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">First name *</label>
            <input
              name="first_name"
              required
              defaultValue={was('first_name', 'firstName', 'name')}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Last name</label>
            <input
              name="last_name"
              defaultValue={was('last_name', 'lastName')}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Email</label>
            <input
              name="email"
              defaultValue={was('email')}
              type="email"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Phone</label>
            <input
              name="phone"
              defaultValue={was('phone')}
              type="tel"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Department</label>
            <select
              name="department"
              defaultValue={department}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 bg-white"
            >
              <option value="">No department</option>
              {[...new Set([...departments, department])].filter(Boolean).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Title / Role</label>
            <input
              name="title"
              defaultValue={was('title', 'position')}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Hire date</label>
            <input
              name="hire_date"
              defaultValue={was('hire_date', 'startDate', 'start_date').slice(0, 10)}
              type="date"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Paid by</label>
            <select
              name="pay_type"
              value={payType}
              onChange={(e) => setPayType(e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 bg-white"
            >
              <option value="salary">Yearly salary</option>
              <option value="hourly">Hourly rate</option>
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              {payType === 'hourly' ? 'Rate per hour' : 'Salary per year'}
            </label>
            <input
              name="salary"
              type="number"
              min={0}
              step={0.01}
              defaultValue={was('salary')}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Currency</label>
            <CurrencySelect defaultValue={was('currency') || currency} />
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Status</label>
          <select
            name="status"
            defaultValue={status}
            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 bg-white"
          >
            <option value="active">Active</option>
            <option value="on_leave">On leave</option>
            <option value="inactive">Inactive</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
          <textarea
            name="notes"
            defaultValue={was('notes')}
            rows={3}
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
            {saving ? 'Saving…' : employee ? 'Save changes' : 'Create employee'}
          </button>
          <button
            type="button"
            onClick={() => (onDone ? onDone() : router.back())}
            className="border border-gray-200 text-gray-600 text-sm px-5 py-2 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
