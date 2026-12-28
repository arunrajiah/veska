import Link from 'next/link';
import { apiFetch } from '@/lib/api.js';
import { LeadDetailClient } from './_components.js';
import { errorText } from '../../../settings/_errors.js';

interface LeadRecord {
  id: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export default async function LeadDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  let record: LeadRecord | null = null;
  let problem = '';
  try {
    record = await apiFetch<LeadRecord>(`/api/v1/crm/leads/${id}`, '');
  } catch (err) {
    problem = errorText(err, 'Could not load this record.');
  }

  if (!record) {
    return (
      <div className="px-4 py-8 max-w-3xl">
        <p className="text-gray-500 text-sm">{problem}</p>
        <Link
          href="/dashboard/crm/leads"
          className="mt-4 inline-block text-sm text-gray-600 hover:text-gray-900"
        >
          ← Back to leads
        </Link>
      </div>
    );
  }

  const d = record.data;
  const status = (d['status'] as string) ?? 'new';

  return (
    <div className="px-4 py-8 max-w-5xl">
      <div className="mb-6">
        <Link
          href="/dashboard/crm/leads"
          className="text-xs text-gray-400 hover:text-gray-700 transition-colors"
        >
          ← Leads
        </Link>
      </div>

      <LeadDetailClient
        leadId={id}
        data={d}
        status={status}
        createdAt={record.createdAt}
        updatedAt={record.updatedAt}
      />
    </div>
  );
}
