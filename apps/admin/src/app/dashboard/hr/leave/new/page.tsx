import { loadEmployeeOptions } from '../../_data';
import LeaveForm from './leave-form.js';

export default async function NewLeavePage() {
  return <LeaveForm employees={await loadEmployeeOptions()} />;
}
