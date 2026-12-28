import { apiFetch } from '@/lib/api.js';
import type { ApprovalRequest } from './_client.js';

type Data = Record<string, unknown>;

/** Kept in a trigger's metadata, one per step decided. Steps count from 0. */
export interface TriggerDecision {
  step: number;
  decision: string;
  reason: string | null;
  at: string;
}

interface Step {
  order: number;
  label: string;
  approverRole: string;
}

export interface TriggerRow {
  id: string;
  entityType: string;
  status: string;
  currentStep: number; // counts from 0
  totalSteps: number;
  requestedByName: string | null;
  decidedByName: string | null;
  rejectionReason: string | null;
  chainSteps: Step[] | null;
  metadata: Data | null;
  entity_data: Data | null;
  createdAt: string;
  updatedAt: string;
}

export interface RequestRow {
  id: string;
  entityType: string;
  entityTitle: string | null;
  status: string;
  currentStep: number; // counts from 1
  totalSteps: number;
  requestedByName: string | null;
  chainSteps?: Step[];
  decisions?: {
    step: number;
    decision: string;
    approverName: string | null;
    comment: string | null;
    decidedAt: string;
  }[];
  createdAt: string;
}

function title(row: TriggerRow): string {
  const d = { ...row.metadata, ...row.entity_data };
  const value =
    d['number'] ?? d['title'] ?? d['description'] ?? d['employee_name'] ?? d['name'] ?? d['reason'];
  return value ? String(value) : `Record ${row.id.slice(0, 8)}`;
}

export function fromTrigger(row: TriggerRow): ApprovalRequest {
  const d = { ...row.metadata, ...row.entity_data };
  const amount = Number(d['total'] ?? d['total_amount'] ?? d['amount'] ?? NaN);
  return {
    kind: 'trigger',
    id: row.id,
    entityTitle: title(row),
    entityType: row.entityType,
    currentStep: Math.min(row.currentStep + 1, row.totalSteps),
    totalSteps: row.totalSteps,
    status: row.status,
    requestedBy: row.requestedByName,
    amount: Number.isNaN(amount) ? null : amount,
    currency: typeof d['currency'] === 'string' ? d['currency'] : null,
    createdAt: row.createdAt,
  };
}

export function fromRequest(row: RequestRow): ApprovalRequest {
  return {
    kind: 'request',
    id: row.id,
    entityTitle: row.entityTitle ?? `Record ${row.id.slice(0, 8)}`,
    entityType: row.entityType,
    currentStep: row.currentStep,
    totalSteps: row.totalSteps,
    status: row.status,
    requestedBy: row.requestedByName,
    createdAt: row.createdAt,
  };
}

/** Everything, newest first. Throws when the API cannot answer. */
export async function loadApprovals(): Promise<ApprovalRequest[]> {
  const [triggers, requests] = await Promise.all([
    apiFetch<{ data: TriggerRow[] }>('/api/v1/approval-requests/triggers?status=all', ''),
    apiFetch<{ requests: RequestRow[] }>('/api/v1/approval-requests', ''),
  ]);
  return [...triggers.data.map(fromTrigger), ...requests.requests.map(fromRequest)].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}
