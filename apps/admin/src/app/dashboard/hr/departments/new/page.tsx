import { companyCurrency, loadEmployeeOptions } from '../../_data';
import DepartmentForm from './department-form.js';

export default async function NewDepartmentPage() {
  const [employees, currency] = await Promise.all([loadEmployeeOptions(), companyCurrency()]);
  return <DepartmentForm employees={employees} currency={currency} />;
}
