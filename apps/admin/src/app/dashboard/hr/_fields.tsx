'use client';

import { SUPPORTED_CURRENCIES, formatCurrency } from '@/lib/currency';

export interface EmployeeOption {
  id: string;
  name: string;
}

export interface EmployeeValue {
  employee_id?: string;
  employee_name: string;
}

const inputClass =
  'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 bg-white';

/** Pick an employee. People who may not see the employee list type the name instead. */
export function EmployeeField({
  employees,
  value,
  onChange,
  required,
}: {
  employees: EmployeeOption[];
  value: EmployeeValue;
  onChange: (value: EmployeeValue) => void;
  required?: boolean;
}) {
  if (employees.length === 0) {
    return (
      <input
        id="employee_name"
        name="employee_name"
        value={value.employee_name}
        onChange={(e) => onChange({ employee_name: e.target.value })}
        required={required}
        placeholder="Employee name"
        className={inputClass}
      />
    );
  }
  return (
    <select
      id="employee_name"
      name="employee_id"
      value={value.employee_id ?? ''}
      onChange={(e) => {
        const found = employees.find((x) => x.id === e.target.value);
        onChange(
          found ? { employee_id: found.id, employee_name: found.name } : { employee_name: '' },
        );
      }}
      required={required}
      className={inputClass}
    >
      <option value="">Select an employee</option>
      {employees.map((e) => (
        <option key={e.id} value={e.id}>
          {e.name}
        </option>
      ))}
    </select>
  );
}

export function CurrencySelect({
  defaultValue,
  name = 'currency',
}: {
  defaultValue: string;
  name?: string;
}) {
  return (
    <select id={name} name={name} defaultValue={defaultValue} className={inputClass}>
      {!SUPPORTED_CURRENCIES.some((c) => c.code === defaultValue) && (
        <option value={defaultValue}>{defaultValue}</option>
      )}
      {SUPPORTED_CURRENCIES.map((c) => (
        <option key={c.code} value={c.code}>
          {c.code} ({c.name})
        </option>
      ))}
    </select>
  );
}

/** Amounts in different currencies are never added together: one total per currency. */
export function totalsByCurrency(
  rows: { amount: number; currency: string }[],
  emptyCurrency: string,
): string {
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(r.currency, (totals.get(r.currency) ?? 0) + r.amount);
  if (totals.size === 0) return formatCurrency(0, emptyCurrency);
  return [...totals].map(([currency, total]) => formatCurrency(total, currency)).join(' + ');
}
