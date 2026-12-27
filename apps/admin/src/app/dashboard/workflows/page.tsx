import { serverFetch } from '@/lib/api.js';
import { WorkflowsClient } from './_components.js';
import type { Workflow } from './_components.js';


export default async function WorkflowsPage() {
  let workflows: Workflow[] = [];
  try {
    const res = await serverFetch(`/api/v1/workflows?limit=50`, {
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': process.env.NEXT_PUBLIC_TENANT_ID ?? 'demo-tenant',
      },
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      workflows = Array.isArray(data)
        ? (data as Workflow[])
        : ((data.workflows ?? data.data ?? []) as Workflow[]);
    }
  } catch {
    workflows = [];
  }

  return <WorkflowsClient initialWorkflows={workflows} />;
}
