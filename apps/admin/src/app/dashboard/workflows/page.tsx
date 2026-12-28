import { apiFetch } from '@/lib/api.js';
import { WorkflowsClient } from './_components.js';
import type { Workflow } from './_components.js';
import { errorText } from '../settings/_errors.js';

export default async function WorkflowsPage() {
  let workflows: Workflow[] = [];
  let error = '';
  try {
    const data = await apiFetch<Workflow[] | { workflows: Workflow[] }>('/api/v1/workflows', '');
    workflows = Array.isArray(data) ? data : data.workflows;
  } catch (err) {
    error = errorText(err, 'Could not load the workflows.');
  }

  return (
    <>
      {error && (
        <p className="m-4 text-sm text-red-600 bg-red-50 border border-red-200 px-3 py-2 rounded-lg">{error}</p>
      )}
      <WorkflowsClient initialWorkflows={workflows} />
    </>
  );
}
