import { redirect } from 'next/navigation';
import { TimeTrackingPageClient } from './_components.js';
import { loadTimeEntries } from './_entries';

export default async function TimeTrackingPage({
  searchParams,
}: {
  searchParams: Promise<{ new?: string }>;
}) {
  if ((await searchParams).new) redirect('/dashboard/time/new');
  const { data, error } = await loadTimeEntries();
  return <TimeTrackingPageClient entries={data ?? []} error={error} />;
}
