import { getTranslations } from 'next-intl/server';
import { ApprovalsClient, type ApprovalRequest } from './_client.js';
import { loadApprovals } from './_data.js';
import { errorText } from '../settings/_errors.js';

export default async function ApprovalsPage() {
  // Load translations to keep namespace active (used by ApprovalsClient at runtime)
  await getTranslations('approvals');

  let all: ApprovalRequest[] = [];
  let fetchError = '';
  try {
    all = await loadApprovals();
  } catch (err) {
    fetchError = errorText(err, 'Could not load approval requests.');
  }

  return (
    <ApprovalsClient
      pending={all.filter((r) => r.status === 'pending')}
      all={all}
      fetchError={fetchError}
    />
  );
}
