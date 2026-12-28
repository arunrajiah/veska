import { serverFetch } from '@/lib/api';
import type { Project, Task } from '../_shared';
import { AllTasksClient } from './_components';

export default async function TasksPage() {
  const [taskRes, projectRes] = await Promise.all([
    serverFetch('/projects/tasks').catch(() => null),
    serverFetch('/projects').catch(() => null),
  ]);
  const tasks = taskRes?.ok ? ((await taskRes.json()) as Task[]) : [];
  const projects = projectRes?.ok ? ((await projectRes.json()) as Project[]) : [];

  return (
    <AllTasksClient
      tasks={tasks}
      projects={projects}
      loadError={
        taskRes?.ok && projectRes?.ok
          ? ''
          : 'Some of this page could not be loaded. Refresh to try again.'
      }
    />
  );
}
