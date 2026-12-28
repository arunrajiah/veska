import { loadEmployeeOptions } from '../../hr/_data';
import { TimeForm } from './time-form.js';

export default async function NewTimePage() {
  return (
    <div className="px-8 py-8 max-w-3xl">
      <h1 className="mb-6 text-2xl font-semibold text-gray-900">Log time</h1>
      <TimeForm employees={await loadEmployeeOptions()} />
    </div>
  );
}
