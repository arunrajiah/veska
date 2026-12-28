import { serverFetch } from '@/lib/api';
import { RecurringClient } from './_components';
import { errorOf, type RecurringInvoice } from './_shared';

export default async function RecurringPage() {
  const res = await serverFetch('/recurring-invoices').catch(() => null);
  const records = res?.ok ? ((await res.json()) as RecurringInvoice[]) : [];
  const loadError = res?.ok
    ? ''
    : res
      ? await errorOf(res)
      : 'Recurring invoices could not be loaded.';

  return <RecurringClient records={records} loadError={loadError} />;
}
