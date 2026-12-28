import { companyCurrency, loadDepartmentNames } from '../../_data';
import EmployeeForm from './employee-form.js';

export default async function NewEmployeePage() {
  const [currency, departments] = await Promise.all([companyCurrency(), loadDepartmentNames()]);
  return <EmployeeForm currency={currency} departments={departments} />;
}
