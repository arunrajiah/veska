'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { callApi, messageOf } from '../../../service-desk/_api';

export function LeaveDecision({
  leaveId,
  currentStatus,
}: {
  leaveId: string;
  currentStatus: string;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState('');

  async function decide(status: 'approved' | 'rejected') {
    setLoading(status);
    setError('');
    try {
      await callApi(`/hr/leave/${leaveId}`, 'PATCH', { status });
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setLoading(null);
      router.refresh();
    }
  }

  return (
    <div>
      <div className="flex justify-end gap-2">
        {currentStatus !== 'approved' && (
          <button
            onClick={() => void decide('approved')}
            disabled={loading !== null}
            className="text-sm px-4 py-2 rounded-lg bg-green-600 text-white hover:bg-green-700 transition-colors disabled:opacity-50"
          >
            {loading === 'approved' ? 'Approving…' : 'Approve'}
          </button>
        )}
        {currentStatus !== 'rejected' && (
          <button
            onClick={() => void decide('rejected')}
            disabled={loading !== null}
            className="text-sm px-4 py-2 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50"
          >
            {loading === 'rejected' ? 'Rejecting…' : 'Reject'}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-600 text-right">
          {error}
        </p>
      )}
    </div>
  );
}
