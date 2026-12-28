'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, Clock, CheckCircle2 } from 'lucide-react';
import { LocalTime } from '@/components/local-time';
import { currentIdentityId } from '@/lib/api-client';
import { callApi, messageOf, nameFor, personName, type Person } from '../_api';
import { CATEGORIES, STATUS_COLORS } from '../_components.js';
import type { ServiceDeskDetail } from './page.js';

type Status = ServiceDeskDetail['status'];

/** The moves the API accepts from each status. */
const NEXT_STATUSES: Record<Status, Status[]> = {
  open: ['in-progress', 'waiting', 'closed'],
  'in-progress': ['waiting', 'resolved', 'closed'],
  waiting: ['in-progress', 'resolved', 'closed'],
  resolved: ['closed'],
  closed: [],
};

function SlaCountdown({ dueAt, status }: { dueAt: string | null; status: Status }) {
  if (!dueAt) return null;
  if (status === 'resolved' || status === 'closed') return null;
  const ms = new Date(dueAt).getTime() - Date.now();
  const days = Math.floor(ms / (1000 * 60 * 60 * 24));
  const hours = Math.floor((ms % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));

  if (ms < 0) {
    return (
      <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-sm font-medium bg-red-100 text-red-700">
        <AlertCircle size={14} /> SLA Breached
      </span>
    );
  }
  if (hours <= 4 && days === 0) {
    return (
      <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-sm font-medium bg-amber-100 text-amber-700">
        <Clock size={14} /> {hours}h remaining (urgent)
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-sm font-medium bg-green-50 text-green-700">
      <CheckCircle2 size={14} />
      {days > 0 ? `${days}d ${hours}h` : `${hours}h`} remaining
    </span>
  );
}

export function ServiceDeskDetailClient({ item, people }: { item: ServiceDeskDetail; people: Person[] }) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const next = NEXT_STATUSES[item.status] ?? [];
  const [statusChoice, setStatusChoice] = useState<Status | ''>('');
  const [assignee, setAssignee] = useState(item.assignedTo ?? '');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const d = item;
  const busy = saving || refreshing;
  const base = `/service-desk/tickets/${item.id}`;

  async function run(action: () => Promise<unknown>) {
    setSaving(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSaving(false);
      startTransition(() => router.refresh());
    }
  }

  function saveStatus() {
    if (!statusChoice) return;
    void run(async () => {
      await callApi(`${base}/status`, 'PUT', { status: statusChoice });
      setStatusChoice('');
    });
  }

  function saveAssignee() {
    void run(() => callApi(`${base}/assign`, 'PUT', { assignedTo: assignee }));
  }

  function addNote(resolve: boolean) {
    void run(async () => {
      const authorId = currentIdentityId();
      if (!authorId) throw new Error('Please sign in again.');
      const authorName = nameFor(people, authorId);
      await callApi(`${base}/comments`, 'POST', {
        content: note.trim(),
        authorId,
        ...(authorName && authorName !== authorId ? { authorName } : {}),
      });
      setNote('');
      if (resolve) await callApi(`${base}/status`, 'PUT', { status: 'resolved' });
    });
  }

  return (
    <div className="px-8 py-8 max-w-7xl">
      {/* Breadcrumb */}
      <div className="flex items-center gap-2 text-sm text-gray-400 mb-5">
        <a href="/dashboard/service-desk" className="hover:text-gray-600">
          Service Desk
        </a>
        <span>/</span>
        <span className="text-gray-600 font-mono">
          {d.number}
        </span>
      </div>

      {/* Header */}
      <div className="flex items-start justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-2 mb-2 flex-wrap">
            <span
              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${CATEGORIES[d.category]?.color ?? 'bg-gray-100 text-gray-600'}`}
            >
              {CATEGORIES[d.category]?.label ?? d.category}
            </span>
            <span
              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium capitalize ${STATUS_COLORS[d.status] ?? 'bg-gray-100 text-gray-600'}`}
            >
              {d.status.replace('-', ' ')}
            </span>
          </div>
          <h1 className="text-xl font-semibold text-gray-900">{d.title}</h1>
        </div>
        <SlaCountdown dueAt={d.dueAt} status={d.status} />
      </div>

      {error && (
        <p role="alert" className="mb-4 text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <div className="grid grid-cols-3 gap-6">
        {/* Main */}
        <div className="col-span-2 space-y-5">
          {d.description && (
            <div className="bg-white border border-gray-200 rounded-xl shadow-sm">
              <div className="px-5 py-3 border-b border-gray-100 bg-gray-50">
                <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                  Description
                </h2>
              </div>
              <p className="px-5 py-4 text-sm text-gray-700 whitespace-pre-wrap">{d.description}</p>
            </div>
          )}

          {/* Notes and resolution */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm">
            <div className="px-5 py-3 border-b border-gray-100 bg-gray-50">
              <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                Notes and resolution
              </h2>
            </div>
            <div className="px-5 py-4 space-y-3">
              {d.comments.length === 0 && <p className="text-sm text-gray-400">No notes yet.</p>}
              {d.comments.map((c) => (
                <div key={c.id} className="bg-gray-50 rounded-lg px-4 py-2.5">
                  <p className="text-sm text-gray-700 whitespace-pre-wrap break-words">{c.content}</p>
                  <p className="text-xs text-gray-400 mt-1">
                    {c.authorName ?? nameFor(people, c.authorId)}, <LocalTime value={c.createdAt} />
                  </p>
                </div>
              ))}
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={4}
                aria-label="Note"
                placeholder="Add a note or describe the resolution"
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 resize-none"
              />
              <div className="flex gap-2">
                <button
                  onClick={() => addNote(false)}
                  disabled={busy || !note.trim()}
                  className="border border-gray-200 text-gray-600 text-sm px-4 py-2 rounded-lg hover:bg-gray-50 disabled:opacity-50 transition-colors"
                >
                  Add note
                </button>
                {next.includes('resolved') && (
                  <button
                    onClick={() => addNote(true)}
                    disabled={busy || !note.trim()}
                    className="bg-green-700 text-white text-sm px-4 py-2 rounded-lg hover:bg-green-800 disabled:opacity-50 transition-colors"
                  >
                    Save & Mark Resolved
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Sidebar */}
        <div className="space-y-4">
          {/* Details */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-5 space-y-3">
            <h3 className="text-sm font-semibold text-gray-900">Details</h3>
            {[
              { label: 'Category', value: CATEGORIES[d.category]?.label ?? d.category },
              { label: 'Priority', value: <span className="capitalize">{d.priority}</span> },
              { label: 'Requested by', value: d.requestedBy },
              { label: 'Assigned To', value: d.assignedTo ?? 'Unassigned' },
              { label: 'Resolve within', value: `${d.slaHours} hours` },
              { label: 'Due By', value: <LocalTime value={d.dueAt} /> },
              { label: 'Created', value: <LocalTime value={d.createdAt} /> },
            ].map(({ label, value }) => (
              <div key={label}>
                <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-0.5">
                  {label}
                </p>
                <p className="text-sm text-gray-900">{value}</p>
              </div>
            ))}
          </div>

          {/* Assign */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-5">
            <h3 className="text-sm font-semibold text-gray-900 mb-3">Assign</h3>
            <input
              value={assignee}
              onChange={(e) => setAssignee(e.target.value)}
              list="service-desk-people"
              aria-label="Assign to"
              placeholder="Name"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 mb-3"
            />
            <datalist id="service-desk-people">
              {people.map((p) => (
                <option key={p.id} value={personName(p)} />
              ))}
            </datalist>
            <button
              onClick={saveAssignee}
              disabled={busy || !assignee.trim() || assignee === d.assignedTo}
              className="w-full bg-gray-900 text-white text-sm py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50 transition-colors"
            >
              Save Assignee
            </button>
          </div>

          {/* Status Updater */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-5">
            <h3 className="text-sm font-semibold text-gray-900 mb-3">Update Status</h3>
            {next.length === 0 ? (
              <p className="text-sm text-gray-400">This request is closed.</p>
            ) : (
              <>
                <select
                  value={statusChoice}
                  onChange={(e) => setStatusChoice(e.target.value as Status | '')}
                  aria-label="New status"
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 mb-3 capitalize"
                >
                  <option value="">Choose a status</option>
                  {next.map((s) => (
                    <option key={s} value={s}>
                      {s.replace('-', ' ')}
                    </option>
                  ))}
                </select>
                <button
                  onClick={saveStatus}
                  disabled={busy || !statusChoice}
                  className="w-full bg-gray-900 text-white text-sm py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50 transition-colors"
                >
                  {busy ? 'Saving…' : 'Save Status'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
