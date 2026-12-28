import { redirect } from 'next/navigation';
import { companyCurrency, load } from '../../hr/_data';
import type { PayrollRun } from '../_run';
import { PayrollRunsClient } from './_components.js';

export default async function PayrollRunsPage({
  searchParams,
}: {
  searchParams: Promise<{ new?: string }>;
}) {
  if ((await searchParams).new) redirect('/dashboard/payroll/runs/new');
  const [{ data, error }, currency] = await Promise.all([
    load<PayrollRun[]>('/payroll-runs'),
    companyCurrency(),
  ]);
  return <PayrollRunsClient runs={data ?? []} error={error} currency={currency} />;
}
