import Link from 'next/link';
import { load } from '../../../hr/_data';
import { PayrollRunDetail, type PayrollRunWithItems } from './_components.js';

export default async function PayrollRunDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { data: run, error, status } = await load<PayrollRunWithItems>(`/payroll-runs/${id}`);

  if (!run) {
    return (
      <div className="px-8 py-8 max-w-3xl">
        <p className="text-gray-500 text-sm">{status === 404 ? 'Payroll run not found.' : error}</p>
        <Link
          href="/dashboard/payroll/runs"
          className="mt-4 inline-block text-sm text-gray-600 hover:text-gray-900"
        >
          ← Back to runs
        </Link>
      </div>
    );
  }

  return <PayrollRunDetail run={run} />;
}
