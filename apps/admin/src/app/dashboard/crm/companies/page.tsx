import { apiFetch } from '@/lib/api.js';
import { CompaniesTable } from './_components.js';
import { errorText } from '../../settings/_errors.js';

interface CompanyRecord {
  id: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export default async function CompaniesPage() {
  let companies: CompanyRecord[] = [];
  let error = '';
  try {
    companies = await apiFetch<CompanyRecord[]>('/api/v1/crm/companies?limit=200', '');
  } catch (err) {
    error = errorText(err, 'Could not load companies.');
  }

  return (
    <div className="px-4 py-8 max-w-6xl">
      {error && (
        <p className="mb-4 text-sm text-red-600 bg-red-50 border border-red-200 px-3 py-2 rounded-lg">{error}</p>
      )}
      <CompaniesTable initialCompanies={companies} />
    </div>
  );
}
