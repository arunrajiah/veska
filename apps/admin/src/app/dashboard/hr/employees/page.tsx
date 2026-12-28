import { load } from '../_data';
import { EmployeesClient } from './_components.js';
import type { EmployeeRecord } from './_components.js';

export default async function EmployeesPage() {
  const { data, error } = await load<EmployeeRecord[]>('/hr/employees');
  return <EmployeesClient employees={data ?? []} error={error} />;
}
