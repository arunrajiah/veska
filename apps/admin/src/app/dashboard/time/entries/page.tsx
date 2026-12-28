import { loadTimeEntries } from '../_entries';
import { TimeEntriesClient } from './_components.js';

export default async function TimeEntriesPage() {
  const { data, error } = await loadTimeEntries();
  return <TimeEntriesClient entries={data ?? []} error={error} />;
}
