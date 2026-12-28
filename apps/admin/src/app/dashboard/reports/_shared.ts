export interface SavedReport {
  id: string;
  name: string;
  description?: string | null;
  createdAt?: string;
  config: {
    entityType: string;
    /** Set on reports made in the custom report builder. */
    fields?: string[];
    /** Set on reports made on the reports page. */
    metrics?: { field: string; aggregation: string; label: string }[];
    filters?: { field: string; operator: string; value: string }[];
    groupBy?: string;
    dateRange?: { field: string; from: string; to: string };
    [key: string]: unknown;
  };
}

export interface RunResult {
  rows: Record<string, unknown>[];
  summary?: { rowCount: number };
}

export async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: unknown };
  return typeof body.error === 'string'
    ? body.error
    : `Something went wrong (${res.status}). Please try again.`;
}
