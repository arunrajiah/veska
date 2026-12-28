import { companyCurrency, employeeName, load } from '../_data';
import { DepartmentsTable } from './_components.js';

interface HrRecord {
  id: string;
  data: Record<string, unknown>;
}

export default async function DepartmentsPage() {
  const [departments, employees, currency] = await Promise.all([
    load<HrRecord[]>('/hr/departments'),
    load<HrRecord[]>('/hr/employees'),
    companyCurrency(),
  ]);
  const staff = employees.data ?? [];

  const rows = (departments.data ?? []).map(({ id, data }) => {
    const name = String(data['name'] ?? '');
    const headId = String(data['head_id'] ?? data['managerId'] ?? '');
    const head = staff.find((e) => e.id === headId);
    return {
      id,
      name,
      // Counted from the employee records, so it is always current
      headCount: staff.filter(
        (e) =>
          e.data['status'] !== 'inactive' &&
          String(e.data['department'] ?? '').toLowerCase() === name.toLowerCase(),
      ).length,
      head: head ? employeeName(head.data) : headId,
      budget: data['budget'] == null ? null : Number(data['budget']),
      notes: String(data['notes'] ?? ''),
    };
  });

  return (
    <DepartmentsTable
      rows={rows}
      currency={currency}
      error={departments.error ?? employees.error}
    />
  );
}
