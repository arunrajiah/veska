import { apiFetch } from '@/lib/api.js';
import { DealsTable, type DealStage } from './_components.js';
import { errorText } from '../../settings/_errors.js';

interface DealRecord {
  id: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export default async function DealsPage() {
  let deals: DealRecord[] = [];
  let stages: DealStage[] = [];
  let error = '';
  try {
    const pipeline = await apiFetch<Record<string, { name: string; deals: DealRecord[] }>>('/api/v1/crm/pipeline', '');
    stages = Object.entries(pipeline).map(([slug, s]) => ({ slug, name: s.name }));
    deals = Object.values(pipeline)
      .flatMap((s) => s.deals)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  } catch (err) {
    error = errorText(err, 'Could not load deals.');
  }

  return (
    <div className="px-4 py-8 max-w-6xl">
      {error && (
        <p className="mb-4 text-sm text-red-600 bg-red-50 border border-red-200 px-3 py-2 rounded-lg">{error}</p>
      )}
      <DealsTable initialDeals={deals} stages={stages} />
    </div>
  );
}
