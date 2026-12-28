import { load } from '../_data';
import { LeaveClient } from './_components.js';
import type { LeaveRecord } from './_components.js';

export default async function LeavePage() {
  const { data, error } = await load<LeaveRecord[]>('/hr/leave');
  return <LeaveClient records={data ?? []} error={error} />;
}
