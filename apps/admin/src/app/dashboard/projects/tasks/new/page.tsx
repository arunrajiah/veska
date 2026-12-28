import { serverFetch } from '@/lib/api';
import type { Project } from '../../_shared';
import TaskForm from './task-form';

export default async function NewTaskPage({
  searchParams,
}: {
  searchParams: Promise<{ projectId?: string; returnTo?: string }>;
}) {
  const { projectId, returnTo } = await searchParams;
  const res = await serverFetch('/projects').catch(() => null);
  const projects = res?.ok ? ((await res.json()) as Project[]) : null;
  return (
    <TaskForm
      projects={projects}
      {...(projectId !== undefined && { projectId })}
      {...(returnTo?.startsWith('/dashboard/') && { returnTo })}
    />
  );
}
