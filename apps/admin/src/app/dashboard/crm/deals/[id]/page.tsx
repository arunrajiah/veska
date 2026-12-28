import Link from 'next/link';
import { apiFetch } from '@/lib/api.js';
import { DealDetailClient } from './_components.js';
import { errorText } from '../../../settings/_errors.js';
import { ForecastSelect } from './_forecast';
import { CallPanel } from '@/components/call-panel';
import { CrmAiPanel } from '@/components/crm-ai-panel';

interface DealRecord {
  id: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export default async function DealDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  let record: DealRecord | null = null;
  let problem = '';
  try {
    record = await apiFetch<DealRecord>(`/api/v1/crm/deals/${id}`, '');
  } catch (err) {
    problem = errorText(err, 'Could not load this record.');
  }

  const pipeline = await apiFetch<Record<string, { name: string }>>('/api/v1/crm/pipeline', '').catch(
    () => ({}) as Record<string, { name: string }>,
  );
  const stages = Object.entries(pipeline).map(([slug, s]) => ({ slug, name: s.name }));

  if (!record) {
    return (
      <div className="px-4 py-8 max-w-3xl">
        <p className="text-gray-500 text-sm">{problem}</p>
        <Link
          href="/dashboard/crm/deals"
          className="mt-4 inline-block text-sm text-gray-600 hover:text-gray-900"
        >
          ← Back to deals
        </Link>
      </div>
    );
  }

  const d = record.data;
  const stage = String(d['stage'] ?? d['stageId'] ?? '');

  return (
    <div className="px-4 py-8 max-w-5xl">
      <div className="mb-6">
        <Link
          href="/dashboard/crm/deals"
          className="text-xs text-gray-400 hover:text-gray-700 transition-colors"
        >
          ← Deals
        </Link>
      </div>

      <DealDetailClient stages={stages} dealId={id} data={d} stage={stage} />
      {d['status'] === 'open' && <ForecastSelect dealId={id} initial={(d['forecast_category'] as string | null) ?? null} />}
      <CallPanel dealId={id} />
      <CrmAiPanel dealId={id} />
    </div>
  );
}
