'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Folder, FolderOpen, CheckCircle2, AlertCircle, Plus, ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { apiRequest } from '@/lib/api-client';
import { errorOf, fmtDate, PROJECT_STATUSES, type Project, type Task } from './_shared';

const STATUS_STYLES: Record<string, string> = {
  planning: 'bg-gray-100 text-gray-600',
  active: 'bg-green-50 text-green-700',
  on_hold: 'bg-yellow-50 text-yellow-700',
  completed: 'bg-blue-50 text-blue-700',
  cancelled: 'bg-red-50 text-red-600',
};

const TABS = [{ key: null, label: 'All' }, ...PROJECT_STATUSES] as const;
type TabKey = (typeof TABS)[number]['key'];

function ProgressBar({ pct }: { pct: number }) {
  const clamped = Math.min(100, Math.max(0, pct));
  return (
    <div
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={`${clamped}% complete`}
      className="w-full bg-gray-100 rounded-full h-1.5"
    >
      <div className="bg-indigo-500 h-1.5 rounded-full" style={{ width: `${clamped}%` }} />
    </div>
  );
}

function MemberInitials({ name }: { name: string }) {
  const parts = name.trim().split(' ');
  const initials = (parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '');
  return (
    <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-indigo-100 text-indigo-700 text-xs font-semibold -ml-1 first:ml-0 border border-white">
      {initials.toUpperCase()}
    </span>
  );
}

export default function ProjectsPage() {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabKey>(null);
  const t = useTranslations('projects');

  useEffect(() => {
    async function load() {
      try {
        const [projectRes, taskRes] = await Promise.all([
          apiRequest('/projects'),
          apiRequest('/projects/tasks'),
        ]);
        if (!projectRes.ok) throw new Error(await errorOf(projectRes));
        if (!taskRes.ok) throw new Error(await errorOf(taskRes));
        setProjects((await projectRes.json()) as Project[]);
        setTasks((await taskRes.json()) as Task[]);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load projects');
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, []);

  const today = new Date().toISOString().slice(0, 10);

  const totalProjects = projects.length;
  const activeCount = projects.filter((p) => p.data.status === 'active').length;
  const completedCount = projects.filter((p) => p.data.status === 'completed').length;
  const isProjectOverdue = ({ data }: Project) =>
    !!data.end_date &&
    data.end_date < today &&
    data.status !== 'completed' &&
    data.status !== 'cancelled';
  const overdueCount = projects.filter(isProjectOverdue).length;

  const activeLabel = TABS.find((tab) => tab.key === activeTab)!.label;
  const filtered = activeTab
    ? projects.filter((p) => (p.data.status ?? 'planning') === activeTab)
    : projects;

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">{t('title')}</h1>
          <p className="text-sm text-gray-500 mt-0.5">Track and manage all your projects</p>
        </div>
        <Link
          href="/dashboard/projects/new"
          className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 transition-colors"
        >
          <Plus size={14} />
          {t('newProject')}
        </Link>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-gray-200 p-5 flex items-start gap-4">
          <div className="p-2 bg-indigo-50 rounded-lg">
            <Folder size={20} className="text-indigo-600" />
          </div>
          <div>
            <p className="text-sm text-gray-500">{t('title')}</p>
            <p className="text-2xl font-semibold text-gray-900 mt-0.5">{totalProjects}</p>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-5 flex items-start gap-4">
          <div className="p-2 bg-green-50 rounded-lg">
            <FolderOpen size={20} className="text-green-600" />
          </div>
          <div>
            <p className="text-sm text-gray-500">{t('statusActive')}</p>
            <p className="text-2xl font-semibold text-green-700 mt-0.5">{activeCount}</p>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-5 flex items-start gap-4">
          <div className="p-2 bg-blue-50 rounded-lg">
            <CheckCircle2 size={20} className="text-blue-600" />
          </div>
          <div>
            <p className="text-sm text-gray-500">{t('statusCompleted')}</p>
            <p className="text-2xl font-semibold text-blue-700 mt-0.5">{completedCount}</p>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-5 flex items-start gap-4">
          <div className="p-2 bg-red-50 rounded-lg">
            <AlertCircle size={20} className="text-red-500" />
          </div>
          <div>
            <p className="text-sm text-gray-500">Overdue projects</p>
            <p className="text-2xl font-semibold text-red-600 mt-0.5">{overdueCount}</p>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Project filter tabs"
        className="flex gap-1 border-b border-gray-200 overflow-x-auto"
      >
        {TABS.map((tab) => (
          <button
            key={tab.label}
            role="tab"
            aria-selected={activeTab === tab.key}
            aria-controls="projects-tab-panel"
            onClick={() => setActiveTab(tab.key)}
            className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
              activeTab === tab.key
                ? 'border-indigo-600 text-indigo-700'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Content */}
      <div id="projects-tab-panel" role="tabpanel" aria-label={`${activeLabel} projects`}>
        {loading ? (
          <div className="p-8 text-center text-sm text-gray-400">Loading projects…</div>
        ) : error ? (
          <div className="bg-white rounded-xl border border-gray-200 p-8 text-center text-sm text-red-600">
            {error}
          </div>
        ) : filtered.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-200 p-16 text-center">
            <Folder size={40} className="mx-auto text-gray-300 mb-3" />
            <p className="text-sm font-medium text-gray-600">
              {totalProjects === 0 ? 'No projects yet' : `No ${activeLabel.toLowerCase()} projects`}
            </p>
            {totalProjects === 0 && (
              <>
                <p className="text-xs text-gray-400 mt-1 mb-4">
                  Organize your work and collaborate with your team.
                </p>
                <Link
                  href="/dashboard/projects/new"
                  className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 transition-colors"
                >
                  <Plus size={14} />
                  Create your first project
                </Link>
              </>
            )}
          </div>
        ) : (
          <div aria-live="polite" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((project) => {
              const d = project.data;
              const status = d.status ?? 'planning';
              const projectTasks = tasks.filter((task) => task.data.project_id === project.id);
              const tasksDone = projectTasks.filter((task) => task.data.status === 'done').length;
              const progress = projectTasks.length
                ? Math.round((tasksDone / projectTasks.length) * 100)
                : 0;
              const isOverdue = isProjectOverdue(project);

              return (
                <div
                  key={project.id}
                  role="article"
                  aria-label={d.name ?? 'Untitled project'}
                  tabIndex={0}
                  onClick={() => router.push(`/dashboard/projects/${project.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      router.push(`/dashboard/projects/${project.id}`);
                    }
                  }}
                  className="bg-white rounded-xl border border-gray-200 p-5 hover:border-indigo-200 hover:shadow-md transition-all cursor-pointer flex flex-col gap-3 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-semibold text-gray-900 text-sm leading-snug line-clamp-1">
                      {d.name ?? 'Untitled project'}
                    </h3>
                    <span
                      className={`text-xs px-2 py-0.5 rounded-full font-medium flex-shrink-0 capitalize ${STATUS_STYLES[status] ?? 'bg-gray-100 text-gray-600'}`}
                    >
                      {status.replace(/_/g, ' ')}
                    </span>
                  </div>

                  {d.description && (
                    <p className="text-xs text-gray-500 line-clamp-2">{d.description}</p>
                  )}

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs text-gray-500">
                      <span>
                        {tasksDone}/{projectTasks.length} tasks
                      </span>
                      <span className="font-medium">{progress}%</span>
                    </div>
                    <ProgressBar pct={progress} />
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="flex items-center">
                      {d.owner && <MemberInitials name={d.owner} />}
                    </div>
                    <div className="text-xs text-gray-400 flex items-center gap-2">
                      {isOverdue ? (
                        <span className="text-red-500 font-medium">Overdue</span>
                      ) : d.end_date ? (
                        <span>Due {fmtDate(d.end_date)}</span>
                      ) : null}
                      <ChevronRight size={13} className="text-gray-300" />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
