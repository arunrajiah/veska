import { serverFetch } from '@/lib/api.js';
import Link from 'next/link';
import { ArrowLeft, CheckCircle, XCircle, Clock, Circle } from 'lucide-react';
import { DetailActions } from '../_actions';
import type { ApprovalRequest } from '../_client';
import { fromRequest, fromTrigger, type RequestRow, type TriggerDecision, type TriggerRow } from '../_data';
import { errorText } from '../../settings/_errors';

interface Step {
  order: number;
  label: string;
  approverRole: string;
  status?: string;
  decidedAt?: string;
  decidedBy?: string | null;
  comment?: string | null;
}

type Detail = ApprovalRequest & { steps: Step[] };

async function fetchRequest(id: string): Promise<Detail | null> {
  const res = await serverFetch(`/api/v1/approval-requests/triggers/${id}`);
  if (res.ok) {
    const row = (await res.json()) as TriggerRow;
    const chain = row.chainSteps?.length
      ? row.chainSteps
      : [{ order: 1, label: 'Approval', approverRole: 'Admin' }];
    const decisions = (row.metadata?.['decisions'] ?? []) as TriggerDecision[];
    const steps = chain.map((step, i): Step => {
      const d = decisions.filter((x) => x.step === i).at(-1);
      return {
        ...step,
        order: i + 1,
        ...(d && {
          status: d.decision,
          decidedAt: d.at,
          comment: d.reason,
          // Only the person who made the final decision is known by name.
          decidedBy: d === decisions.at(-1) ? row.decidedByName : null,
        }),
      };
    });
    return { ...fromTrigger(row), steps };
  }

  const direct = await serverFetch(`/api/v1/approval-requests/${id}`);
  if (direct.status === 404) return null;
  if (!direct.ok) throw new Error(`API error ${direct.status}: ${await direct.text()}`);
  const row = (await direct.json()) as RequestRow;
  const steps = (row.chainSteps ?? []).map((step, i): Step => {
    const d = row.decisions?.find((x) => x.step === i + 1);
    return {
      ...step,
      order: i + 1,
      ...(d && {
        status: d.decision,
        decidedAt: d.decidedAt,
        decidedBy: d.approverName,
        comment: d.comment,
      }),
    };
  });
  return { ...fromRequest(row), steps };
}

function statusBadge(status: string) {
  const map: Record<string, { cls: string; label: string }> = {
    pending: { cls: 'bg-yellow-100 text-yellow-700', label: 'Pending' },
    approved: { cls: 'bg-green-100 text-green-700', label: 'Approved' },
    rejected: { cls: 'bg-red-100 text-red-700', label: 'Rejected' },
    cancelled: { cls: 'bg-gray-100 text-gray-500', label: 'Cancelled' },
  };
  return map[status.toLowerCase()] ?? { cls: 'bg-gray-100 text-gray-600', label: status };
}

function entityTypeLabel(type: string): string {
  const words = type.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
  return words.replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatDateTime(dateString: string): string {
  try {
    return new Date(dateString).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return dateString;
  }
}

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function ApprovalDetailPage({ params }: PageProps) {
  const { id } = await params;
  let request: Detail | null = null;
  let error = 'Approval request not found.';
  try {
    request = await fetchRequest(id);
  } catch (err) {
    error = errorText(err, 'Could not load this approval request.');
  }

  if (!request) {
    return (
      <div className="p-8">
        <Link
          href="/dashboard/approvals"
          className="inline-flex items-center gap-2 text-sm text-gray-500 hover:text-gray-700 mb-6"
        >
          <ArrowLeft size={16} />
          Back to Approvals
        </Link>
        <div className="text-center py-20">
          <p className="text-gray-500">{error}</p>
        </div>
      </div>
    );
  }

  const badge = statusBadge(request.status);

  return (
    <div className="p-8 max-w-3xl">
      {/* Back link */}
      <Link
        href="/dashboard/approvals"
        className="inline-flex items-center gap-2 text-sm text-gray-500 hover:text-gray-700 mb-6"
      >
        <ArrowLeft size={16} />
        Back to Approvals
      </Link>

      {/* Header */}
      <div className="flex items-start justify-between gap-4 mb-8">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <h1 className="text-2xl font-bold text-gray-900">{request.entityTitle}</h1>
            <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${badge.cls}`}>
              {badge.label}
            </span>
          </div>
          <p className="text-sm text-gray-500">
            {entityTypeLabel(request.entityType)} &middot; Submitted{' '}
            {formatDateTime(request.createdAt)}
            {request.requestedBy ? ` by ${request.requestedBy}` : ''}
          </p>
        </div>
      </div>

      {/* Step Progress */}
      {request.steps.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-200 p-6 mb-6 shadow-sm">
          <h2 className="text-sm font-semibold text-gray-700 mb-4 uppercase tracking-wider">
            Approval Steps
          </h2>
          <div className="space-y-3">
            {request.steps.map((step, idx) => {
              const isCompleted = step.status === 'approved';
              const isRejected = step.status === 'rejected';
              const isCurrent = step.order === request.currentStep && request.status === 'pending';
              const isPending = !isCompleted && !isRejected;

              return (
                <div key={idx} className="flex items-start gap-3">
                  <div className="flex-shrink-0 mt-0.5">
                    {isCompleted ? (
                      <CheckCircle size={18} className="text-green-500" />
                    ) : isRejected ? (
                      <XCircle size={18} className="text-red-500" />
                    ) : isCurrent ? (
                      <Clock size={18} className="text-yellow-500" />
                    ) : (
                      <Circle size={18} className="text-gray-300" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-sm font-medium ${
                          isCompleted
                            ? 'text-green-700'
                            : isRejected
                              ? 'text-red-700'
                              : isCurrent
                                ? 'text-yellow-700'
                                : 'text-gray-400'
                        }`}
                      >
                        Step {step.order}: {step.label}
                      </span>
                      <span className="text-xs text-gray-400">{step.approverRole}</span>
                    </div>
                    {step.decidedAt && (
                      <p className="text-xs text-gray-400 mt-0.5">
                        {step.status}
                        {step.decidedBy ? ` by ${step.decidedBy}` : ''} &middot;{' '}
                        {formatDateTime(step.decidedAt)}
                      </p>
                    )}
                    {step.comment && (
                      <p className="text-xs text-gray-500 mt-0.5 italic">
                        &ldquo;{step.comment}&rdquo;
                      </p>
                    )}
                    {isPending && isCurrent && (
                      <span className="inline-block mt-0.5 text-xs text-yellow-600 font-medium">
                        Awaiting decision
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Action Buttons */}
      {request.status === 'pending' && (
        <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
          <h2 className="text-sm font-semibold text-gray-700 mb-4 uppercase tracking-wider">
            Take Action
          </h2>
          <DetailActions kind={request.kind} requestId={request.id} status={request.status} />
        </div>
      )}
    </div>
  );
}
