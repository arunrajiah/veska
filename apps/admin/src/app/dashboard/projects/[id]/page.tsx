import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverFetch } from '@/lib/api';
import { ProjectDetailClient } from './_components';
import { errorOf, type Project, type Task } from '../_shared';

const STATUS_STYLES: Record<string, string> = {
  planning: 'bg-gray-100 text-gray-600',
  active: 'bg-green-50 text-green-700',
  on_hold: 'bg-yellow-50 text-yellow-700',
  completed: 'bg-blue-50 text-blue-700',
  cancelled: 'bg-red-50 text-red-600',
};

export default async function ProjectDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const res = await serverFetch(`/projects/${id}`);
  if (res.status === 404) notFound();
  if (!res.ok) throw new Error(await errorOf(res));
  const project = (await res.json()) as Project;

  const [taskRes, settingsRes] = await Promise.all([
    serverFetch(`/projects/tasks?projectId=${id}`).catch(() => null),
    serverFetch('/tenant-settings').catch(() => null),
  ]);
  const tasks = taskRes?.ok ? ((await taskRes.json()) as Task[]) : [];
  const settings = settingsRes?.ok ? ((await settingsRes.json()) as { currency?: string }) : {};

  const d = project.data;
  const status = d.status ?? 'planning';

  return (
    <div className="px-8 py-8 max-w-7xl">
      <div className="mb-4">
        <Link href="/dashboard/projects" className="text-xs text-gray-400 hover:text-gray-700">
          ← Projects
        </Link>
      </div>

      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <h1 className="text-2xl font-semibold text-gray-900">{d?.name ?? 'Unnamed project'}</h1>
            <span
              className={`text-xs px-2.5 py-1 rounded-full font-medium capitalize ${STATUS_STYLES[status] ?? 'bg-gray-100 text-gray-600'}`}
            >
              {status.replace(/_/g, ' ')}
            </span>
          </div>
        </div>
      </div>

      <ProjectDetailClient
        projectId={id}
        project={d}
        tasks={tasks}
        tasksError={taskRes?.ok ? '' : 'Tasks could not be loaded. Refresh to try again.'}
        currency={d.currency ?? settings.currency ?? 'USD'}
      />
    </div>
  );
}
