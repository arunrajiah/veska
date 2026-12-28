'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle, XCircle, Loader2 } from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { errorText } from '../settings/_errors';

/**
 * Two kinds of approval share this screen: triggers, which expenses, leave, invoices and
 * purchase orders start, and requests made directly through the API.
 */
export type ApprovalKind = 'trigger' | 'request';

/** Sends the decision. Resolves to true when it was the last step, so nothing is left to decide. */
export async function decide(
  kind: ApprovalKind,
  id: string,
  decision: 'approved' | 'rejected',
  reason?: string,
): Promise<boolean> {
  if (kind === 'trigger') {
    const res = await apiFetch<{ finished?: boolean }>(`/approval-requests/triggers/${id}/decide`, {
      method: 'PATCH',
      body: JSON.stringify({ decision, reason: reason || undefined }),
    });
    return res.finished !== false;
  }
  const action = decision === 'approved' ? 'approve' : 'reject';
  const res = await apiFetch<{ status: string }>(`/approval-requests/${id}/${action}`, {
    method: 'POST',
    body: JSON.stringify({ comment: reason || undefined }),
  });
  return res.status !== 'pending';
}

interface DetailActionsProps {
  kind: ApprovalKind;
  requestId: string;
  status: string;
}

export function DetailActions({ kind, requestId, status }: DetailActionsProps) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [loadingAction, setLoadingAction] = useState<'approve' | 'reject' | null>(null);
  const [showReject, setShowReject] = useState(false);
  const [comment, setComment] = useState('');

  if (status !== 'pending') return null;

  async function submit(action: 'approve' | 'reject') {
    setLoadingAction(action);
    setError('');
    try {
      await decide(kind, requestId, action === 'approve' ? 'approved' : 'rejected', comment);
      setShowReject(false);
      setComment('');
      router.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoadingAction(null);
    }
  }

  return (
    <div className="space-y-3">
      {error && (
        <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {error}
        </p>
      )}
      {!showReject ? (
        <div className="flex gap-2">
          <button
            onClick={() => setShowReject(true)}
            disabled={!!loadingAction}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium border border-red-200 text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50"
          >
            <XCircle size={14} />
            Reject
          </button>
          <button
            onClick={() => void submit('approve')}
            disabled={!!loadingAction}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-green-600 text-white hover:bg-green-700 transition-colors disabled:opacity-50"
          >
            {loadingAction === 'approve' ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <CheckCircle size={14} />
            )}
            Approve
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <label className="block text-sm font-medium text-gray-700">
            Rejection reason (optional)
          </label>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={3}
            placeholder="Add a comment..."
            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-300 focus:border-transparent resize-none"
          />
          <div className="flex gap-2">
            <button
              onClick={() => setShowReject(false)}
              className="px-3 py-2 text-sm text-gray-600 hover:text-gray-900"
            >
              Cancel
            </button>
            <button
              onClick={() => void submit('reject')}
              disabled={!!loadingAction}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-red-600 text-white hover:bg-red-700 transition-colors disabled:opacity-50"
            >
              {loadingAction === 'reject' ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <XCircle size={14} />
              )}
              Confirm Reject
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
