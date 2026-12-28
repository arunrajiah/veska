'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { callApi, messageOf } from '../../../service-desk/_api';

interface StatusButtonsProps {
  entryId: string;
  currentStatus: string;
}

export function StatusButtons({ entryId, currentStatus }: StatusButtonsProps) {
  const router = useRouter();
  const [loading, setLoading] = useState<string | null>(null);

  const [error, setError] = useState('');

  const run = async (name: string, call: () => Promise<unknown>) => {
    setLoading(name);
    setError('');
    try {
      await call();
      return true;
    } catch (err) {
      setError(messageOf(err));
      return false;
    } finally {
      setLoading(null);
    }
  };

  const setStatus = async (name: string, status: string) => {
    if (await run(name, () => callApi(`/time/entries/${entryId}`, 'PATCH', { status })))
      router.refresh();
  };
  const handleSubmit = () => setStatus('submit', 'submitted');
  const handleApprove = () => setStatus('approve', 'approved');
  const handleRecall = () => setStatus('recall', 'draft');
  const handleDelete = async () => {
    if (!confirm('Delete this time entry?')) return;
    if (await run('delete', () => callApi(`/time/entries/${entryId}`, 'DELETE'))) {
      router.push('/dashboard/time/entries');
      router.refresh();
    }
  };

  const failure = error && (
    <p role="alert" className="mt-2 text-xs text-red-600 text-right">
      {error}
    </p>
  );

  if (currentStatus === 'draft') {
    return (
      <div>
        <div className="flex justify-end gap-2">
          <button
            onClick={() => void handleDelete()}
            disabled={loading !== null}
            className="text-sm px-4 py-2 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50"
          >
            {loading === 'delete' ? 'Deleting…' : 'Delete'}
          </button>
          <button
            onClick={() => void handleSubmit()}
            disabled={loading !== null}
            className="text-sm px-4 py-2 rounded-lg bg-gray-900 text-white hover:bg-gray-700 transition-colors disabled:opacity-50"
          >
            {loading === 'submit' ? 'Submitting…' : 'Submit'}
          </button>
        </div>
        {failure}
      </div>
    );
  }

  if (currentStatus === 'submitted') {
    return (
      <div>
        <div className="flex justify-end gap-2">
          <button
            onClick={() => void handleApprove()}
            disabled={loading !== null}
            className="text-sm px-4 py-2 rounded-lg bg-green-600 text-white hover:bg-green-700 transition-colors disabled:opacity-50"
          >
            {loading === 'approve' ? 'Approving…' : 'Approve'}
          </button>
          <button
            onClick={() => void handleRecall()}
            disabled={loading !== null}
            className="text-sm px-4 py-2 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 transition-colors disabled:opacity-50"
          >
            {loading === 'recall' ? 'Recalling…' : 'Recall'}
          </button>
        </div>
        {failure}
      </div>
    );
  }

  if (currentStatus === 'approved') {
    return (
      <span className="inline-flex items-center px-3 py-1.5 rounded-full text-sm font-medium bg-green-50 text-green-700">
        Approved
      </span>
    );
  }

  return null;
}
