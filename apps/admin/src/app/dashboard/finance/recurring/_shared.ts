export interface RecurringInvoice {
  id: string;
  name: string;
  status: string;
  frequency: string;
  startDate: string;
  endDate: string | null;
  nextRunDate: string;
  lastRunDate: string | null;
  totalRuns: number;
  templateData: {
    customerName?: string;
    customerEmail?: string;
    amount?: number;
    currency?: string;
    dueInDays?: number;
    notes?: string;
  };
}

/** The readable reason a request failed. */
export async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string | { issues?: { path?: (string | number)[]; message?: string }[] };
  };
  if (typeof body.error === 'string') return body.error;
  const issue = body.error?.issues?.[0];
  if (issue?.message) return `${String(issue.path?.at(-1) ?? 'Form')}: ${issue.message}`;
  return `Something went wrong (${res.status}). Please try again.`;
}
