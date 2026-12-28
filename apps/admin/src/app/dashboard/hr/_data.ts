import { load } from '../service-desk/_load';
import type { EmployeeOption } from './_fields';

export { load };

type Data = Record<string, unknown>;

/** The first of these keys that has a value. Imported and older records use other names. */
export function field(d: Data, ...keys: string[]): string {
  for (const k of keys) if (d[k] != null && d[k] !== '') return String(d[k]);
  return '';
}

export function employeeName(d: Data): string {
  return (
    [field(d, 'first_name', 'firstName'), field(d, 'last_name', 'lastName')]
      .filter(Boolean)
      .join(' ') || field(d, 'name')
  );
}

/** Empty when this person may not see employees. The forms then take a typed name. */
export async function loadEmployeeOptions(): Promise<EmployeeOption[]> {
  const { data } = await load<{ id: string; data: Data }[]>('/hr/employees');
  return (data ?? [])
    .filter((e) => e.data['status'] !== 'inactive')
    .map((e) => ({ id: e.id, name: employeeName(e.data) || 'Unnamed employee' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function companyCurrency(): Promise<string> {
  return (await load<{ currency?: string }>('/tenant-settings')).data?.currency || 'USD';
}

/** An employee stores the name of their department. */
export async function loadDepartmentNames(): Promise<string[]> {
  const { data } = await load<{ data: { name?: string } }[]>('/hr/departments');
  return (data ?? [])
    .map((d) => d.data.name ?? '')
    .filter(Boolean)
    .sort();
}
