'use client';

import { useState } from 'react';
import EmployeeForm from '../new/employee-form';

export function EditToggle({
  employee,
  currency,
  departments,
}: {
  employee: { id: string; data: Record<string, unknown> };
  currency: string;
  departments: string[];
}) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <EmployeeForm
        employee={employee}
        currency={currency}
        departments={departments}
        onDone={() => setEditing(false)}
      />
    );
  }
  return (
    <button
      onClick={() => setEditing(true)}
      className="mb-6 text-sm px-4 py-2 rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50 transition-colors"
    >
      Edit
    </button>
  );
}
