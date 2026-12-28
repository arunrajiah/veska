export interface Project {
  id: string;
  data: {
    name?: string;
    description?: string;
    status?: string;
    start_date?: string;
    end_date?: string;
    owner?: string;
    budget?: number;
    currency?: string;
    notes?: string;
  };
}

export interface Task {
  id: string;
  data: {
    title?: string;
    description?: string;
    status?: string;
    priority?: string;
    project_id?: string;
    assignee?: string;
    due_date?: string;
    estimated_hours?: number;
    notes?: string;
  };
}

export const PROJECT_STATUSES = [
  { key: 'planning', label: 'Planning' },
  { key: 'active', label: 'Active' },
  { key: 'on_hold', label: 'On hold' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
] as const;

export const TASK_STATUSES = [
  { key: 'todo', label: 'Todo' },
  { key: 'in_progress', label: 'In Progress' },
  { key: 'review', label: 'Review' },
  { key: 'done', label: 'Done' },
] as const;

export function fmtDate(d?: string) {
  if (!d) return '-';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return d;
  // Dates are calendar days: reading them in the local zone can show the day before.
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The readable reason a request failed. */
export async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string | { issues?: { path?: (string | number)[]; message?: string }[] };
  };
  if (typeof body.error === 'string') return body.error;
  const issue = body.error?.issues?.[0];
  if (issue?.message) {
    const field = issue.path?.join('.').replace(/_/g, ' ');
    return field ? `${field}: ${issue.message}` : issue.message;
  }
  return `Something went wrong (${res.status}). Please try again.`;
}
