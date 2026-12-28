'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { X, ChevronDown, ChevronRight } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';
import {
  errorOf,
  fmtDate,
  PROJECT_STATUSES,
  TASK_STATUSES,
  type Project,
  type Task,
} from '../_shared';

const PRIORITY_DOT: Record<string, string> = {
  low: 'bg-gray-300',
  medium: 'bg-yellow-400',
  high: 'bg-orange-500',
  urgent: 'bg-red-500',
};

function AddTaskSlideOver({
  projectId,
  open,
  onClose,
  onCreated,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const fd = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {
      title: fd.get('title'),
      description: fd.get('description') || undefined,
      status: fd.get('status') ?? 'todo',
      priority: fd.get('priority') ?? 'medium',
      assignee: fd.get('assignee') || undefined,
      due_date: fd.get('due_date') || undefined,
      estimated_hours: fd.get('estimated_hours') ? Number(fd.get('estimated_hours')) : undefined,
      project_id: projectId,
    };
    try {
      const res = await apiRequest('/projects/tasks', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await errorOf(res));
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create task');
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-black/30" onClick={onClose} />
      <div className="relative bg-white w-full max-w-md h-full overflow-y-auto shadow-xl flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <h2 className="text-base font-semibold text-gray-900">Add Task</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={18} />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 px-6 py-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Title *</label>
            <input
              name="title"
              required
              placeholder="Task title"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Description</label>
            <textarea
              name="description"
              rows={3}
              placeholder="Task description…"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 resize-none"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Status</label>
              <select
                name="status"
                defaultValue="todo"
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              >
                <option value="todo">Todo</option>
                <option value="in_progress">In Progress</option>
                <option value="review">Review</option>
                <option value="done">Done</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Priority</label>
              <select
                name="priority"
                defaultValue="medium"
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Assignee</label>
            <input
              name="assignee"
              placeholder="Assignee name"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Due Date</label>
              <input
                name="due_date"
                type="date"
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Est. Hours</label>
              <input
                name="estimated_hours"
                type="number"
                min="0"
                step="0.5"
                placeholder="0"
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <div className="flex gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="bg-gray-900 text-white text-sm px-5 py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50 transition-colors"
            >
              {saving ? 'Creating…' : 'Add Task'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="border border-gray-200 text-gray-600 text-sm px-5 py-2 rounded-lg hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function TaskCard({ task }: { task: Task }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const d = task.data;
  const priority = d?.priority ?? 'medium';

  async function changeStatus(status: string) {
    setSaving(true);
    setError('');
    try {
      const res = await apiRequest(`/projects/tasks/${task.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error(await errorOf(res));
      startTransition(() => router.refresh());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update task');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="bg-white border border-gray-200 rounded-lg p-3">
      <div className="flex items-start gap-2 cursor-pointer" onClick={() => setExpanded(!expanded)}>
        <div
          className={`w-2 h-2 rounded-full mt-1.5 flex-shrink-0 ${PRIORITY_DOT[priority] ?? 'bg-gray-300'}`}
        />
        <p className="text-xs font-medium text-gray-800 leading-snug flex-1">
          {d?.title ?? 'Untitled task'}
        </p>
        {expanded ? (
          <ChevronDown size={12} className="text-gray-400 flex-shrink-0 mt-0.5" />
        ) : (
          <ChevronRight size={12} className="text-gray-400 flex-shrink-0 mt-0.5" />
        )}
      </div>

      <div className="mt-1.5 ml-4 flex items-center gap-2 text-xs text-gray-400">
        {d?.assignee && <span>{d.assignee}</span>}
        {d?.due_date && <span>{fmtDate(d.due_date)}</span>}
      </div>

      {expanded && (
        <div className="mt-2 ml-4 pt-2 border-t border-gray-100 space-y-1.5">
          {d?.description && <p className="text-xs text-gray-600">{d.description}</p>}
          {d?.notes && <p className="text-xs text-gray-500">{d.notes}</p>}
          {d?.estimated_hours != null && (
            <p className="text-xs text-gray-500">Est: {d.estimated_hours}h</p>
          )}
          <select
            aria-label="Task status"
            value={d?.status ?? 'todo'}
            disabled={saving}
            onChange={(e) => void changeStatus(e.target.value)}
            className="w-full border border-gray-200 rounded px-2 py-1 text-xs bg-white outline-none disabled:opacity-50"
          >
            {TASK_STATUSES.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
          {error && <p className="text-xs text-red-500">{error}</p>}
        </div>
      )}
    </div>
  );
}

export function ProjectDetailClient({
  projectId,
  project,
  tasks,
  tasksError,
  currency,
}: {
  projectId: string;
  project: Project['data'];
  tasks: Task[];
  tasksError: string;
  currency: string;
}) {
  const [showAddTask, setShowAddTask] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const router = useRouter();
  const [, startTransition] = useTransition();

  const doneCount = tasks.filter((t) => t.data?.status === 'done').length;
  const progress = tasks.length > 0 ? Math.round((doneCount / tasks.length) * 100) : 0;

  async function changeStatus(status: string) {
    setSaving(true);
    setError('');
    try {
      const res = await apiRequest(`/projects/${projectId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error(await errorOf(res));
      startTransition(() => router.refresh());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update project');
    } finally {
      setSaving(false);
    }
  }

  const tasksByStatus = TASK_STATUSES.reduce<Record<string, Task[]>>((acc, col) => {
    acc[col.key] = tasks.filter((t) => (t.data?.status ?? 'todo') === col.key);
    return acc;
  }, {});

  return (
    <>
      {/* Large progress bar */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-2">
          <span className="text-sm text-gray-500">
            Progress ({doneCount} of {tasks.length} tasks done)
          </span>
          <span className="text-sm font-semibold text-gray-900">{progress}%</span>
        </div>
        <div className="w-full bg-gray-100 rounded-full h-3">
          <div
            className="bg-indigo-500 h-3 rounded-full transition-all"
            style={{ width: `${Math.min(100, progress)}%` }}
          />
        </div>
      </div>

      {/* Two-column layout */}
      <div className="grid grid-cols-3 gap-6">
        {/* Left: Project details */}
        <div className="space-y-4">
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-5">
            <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">
              Project Details
            </h2>
            {project.description && (
              <p className="text-sm text-gray-600 mb-4">{project.description}</p>
            )}
            <label className="block text-xs text-gray-400 mb-1" htmlFor="project-status">
              Status
            </label>
            <select
              id="project-status"
              value={project.status ?? 'planning'}
              disabled={saving}
              onChange={(e) => void changeStatus(e.target.value)}
              className="w-full mb-4 border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:ring-2 focus:ring-gray-900 disabled:opacity-50"
            >
              {PROJECT_STATUSES.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
            {error && <p className="text-xs text-red-500 mb-3">{error}</p>}
            <dl className="space-y-2 text-sm">
              {project.start_date && (
                <div className="flex justify-between">
                  <dt className="text-gray-400 text-xs">Start Date</dt>
                  <dd className="text-gray-700 text-xs">{fmtDate(project.start_date)}</dd>
                </div>
              )}
              {project.end_date && (
                <div className="flex justify-between">
                  <dt className="text-gray-400 text-xs">End Date</dt>
                  <dd className="text-gray-700 text-xs">{fmtDate(project.end_date)}</dd>
                </div>
              )}
              {project.budget != null && (
                <div className="flex justify-between">
                  <dt className="text-gray-400 text-xs">Budget</dt>
                  <dd className="text-gray-700 text-xs">
                    {new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(
                      project.budget,
                    )}
                  </dd>
                </div>
              )}
              {project.owner && (
                <div className="flex justify-between">
                  <dt className="text-gray-400 text-xs">Owner</dt>
                  <dd className="text-gray-700 text-xs">{project.owner}</dd>
                </div>
              )}
            </dl>
            {project.notes && (
              <p className="text-xs text-gray-500 mt-4 whitespace-pre-wrap">{project.notes}</p>
            )}
          </div>
        </div>

        {/* Right: Tasks kanban */}
        <div className="col-span-2">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-widest">Tasks</h2>
            <button
              onClick={() => setShowAddTask(true)}
              className="text-sm bg-gray-900 text-white px-3 py-1.5 rounded-lg hover:bg-gray-700 transition-colors"
            >
              + Add Task
            </button>
          </div>
          {tasksError && <p className="text-sm text-red-600 mb-3">{tasksError}</p>}
          <div className="grid grid-cols-4 gap-3">
            {TASK_STATUSES.map((col) => {
              const colTasks = tasksByStatus[col.key] ?? [];
              return (
                <div key={col.key} className="bg-gray-50 rounded-xl p-3 min-h-32">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-semibold text-gray-600">{col.label}</p>
                    <span className="text-xs text-gray-400 bg-white rounded-full px-1.5 py-0.5 border border-gray-200">
                      {colTasks.length}
                    </span>
                  </div>
                  <div className="space-y-2">
                    {colTasks.map((task) => (
                      <TaskCard key={task.id} task={task} />
                    ))}
                    {colTasks.length === 0 && (
                      <p className="text-xs text-gray-400 text-center py-4">No tasks</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <AddTaskSlideOver
        projectId={projectId}
        open={showAddTask}
        onClose={() => setShowAddTask(false)}
        onCreated={() => startTransition(() => router.refresh())}
      />
    </>
  );
}
