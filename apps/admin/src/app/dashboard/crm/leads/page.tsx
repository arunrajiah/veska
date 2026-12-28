import { apiFetch } from '@/lib/api.js';
import { LeadsTable } from './_components.js';
import { errorText } from '../../settings/_errors.js';

interface LeadRecord {
  id: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export default async function LeadsPage() {
  let leads: LeadRecord[] = [];
  let error = '';
  try {
    leads = await apiFetch<LeadRecord[]>('/api/v1/crm/leads?limit=200', '');
  } catch (err) {
    error = errorText(err, 'Could not load leads.');
  }

  return (
    <div className="px-4 py-8 max-w-6xl">
      {error && (
        <p className="mb-4 text-sm text-red-600 bg-red-50 border border-red-200 px-3 py-2 rounded-lg">{error}</p>
      )}
      <LeadsTable initialLeads={leads} />
    </div>
  );
}
