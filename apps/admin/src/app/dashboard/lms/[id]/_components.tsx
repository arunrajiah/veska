'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Award, Users, BarChart2, BookOpen } from 'lucide-react';
import { LocalTime } from '@/components/local-time';
import { callApi, messageOf, nameFor, personName, type Person } from '../../service-desk/_api';
import { CATEGORY_LABELS, ENROLLMENT_STATUS_COLORS, formatMinutes } from '../_components.js';
import type { Course, Enrollment } from '../page.js';

const STATUS_COLORS: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-600',
  published: 'bg-green-100 text-green-700',
};

export function CourseDetailClient({
  course,
  enrollments: rows,
  enrollmentsError,
  people,
}: {
  course: Course;
  enrollments: Enrollment[];
  enrollmentsError: string | null;
  people: Person[];
}) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [personId, setPersonId] = useState('');
  const currentStatus = course.status;
  const busy = saving || refreshing;

  const d = course;
  const enrollments = Number(d.stats?.enrolledCount ?? 0);
  const completions = Number(d.stats?.completedCount ?? 0);
  const completionRate = enrollments > 0 ? Math.round((completions / enrollments) * 100) : 0;
  const enrolledIds = new Set(rows.map((r) => r.userId));
  const canEnroll = people.filter((p) => p.identityId && !enrolledIds.has(p.identityId));

  async function run(path: string, method: string, body?: unknown) {
    setSaving(true);
    setError('');
    try {
      await callApi(path, method, body);
      setPersonId('');
      startTransition(() => router.refresh());
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  }

  const togglePublish = () =>
    run(`/lms/courses/${course.id}/${currentStatus === 'published' ? 'unpublish' : 'publish'}`, 'PUT');

  return (
    <div className="px-8 py-8 max-w-5xl">
      {/* Breadcrumb */}
      <div className="flex items-center gap-2 text-sm text-gray-400 mb-5">
        <a href="/dashboard/lms" className="hover:text-gray-600">
          LMS
        </a>
        <span>/</span>
        <span className="text-gray-700 font-medium line-clamp-1">{d.title}</span>
      </div>

      {/* Header */}
      <div className="bg-white border border-gray-200 rounded-xl px-8 py-6 mb-6 shadow-sm">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-2 flex-wrap">
              <h1 className="text-2xl font-bold text-gray-900">{d.title}</h1>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium capitalize ${STATUS_COLORS[currentStatus] ?? 'bg-gray-100 text-gray-600'}`}
              >
                {currentStatus}
              </span>
            </div>
            <div className="flex items-center gap-3 flex-wrap text-sm text-gray-500 mb-2">
              {d.authorId && <span>by {nameFor(people, d.authorId)}</span>}
              {d.category && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700">
                  {CATEGORY_LABELS[d.category] ?? d.category}
                </span>
              )}
              <span className="capitalize">{d.level}</span>
              <span>{formatMinutes(d.durationMinutes)}</span>
              {d.content.length > 0 && (
                <span className="flex items-center gap-1">
                  <BookOpen size={13} />
                  {d.content.length} modules
                </span>
              )}
            </div>
            {d.description && <p className="text-sm text-gray-600">{d.description}</p>}
          </div>
          <button
            onClick={() => void togglePublish()}
            disabled={busy}
            className={`text-sm px-4 py-2 rounded-lg border transition-colors disabled:opacity-50 flex-shrink-0 ${
              currentStatus === 'published'
                ? 'border-gray-200 text-gray-600 hover:bg-gray-50'
                : 'border-green-200 text-green-700 bg-green-50 hover:bg-green-100'
            }`}
          >
            {busy ? '…' : currentStatus === 'published' ? 'Unpublish' : 'Publish'}
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="mb-4 text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
        {[
          {
            label: 'Enrollments',
            value: enrollments.toLocaleString(),
            color: 'text-blue-600',
            icon: <Users size={16} className="text-blue-400" />,
          },
          {
            label: 'Completions',
            value: completions.toLocaleString(),
            color: 'text-green-600',
            icon: <Users size={16} className="text-green-400" />,
          },
          {
            label: 'Completion Rate',
            value: `${completionRate}%`,
            color: 'text-purple-600',
            icon: <BarChart2 size={16} className="text-purple-400" />,
          },
          {
            label: 'Average score',
            value: d.stats?.avgScore != null ? `${Number(d.stats.avgScore)}%` : '-',
            color: 'text-amber-600',
            icon: <Award size={16} className="text-amber-400" />,
          },
        ].map((s) => (
          <div
            key={s.label}
            className="bg-white border border-gray-200 rounded-xl px-5 py-4 shadow-sm"
          >
            <div className="flex items-center gap-2 mb-1">{s.icon}</div>
            <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
            <p className="text-xs text-gray-500 mt-0.5">{s.label}</p>
          </div>
        ))}
      </div>

      {/* Completion bar */}
      {enrollments > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl px-8 py-5 mb-6 shadow-sm">
          <h3 className="text-sm font-semibold text-gray-900 mb-3">Completion Progress</h3>
          <div className="flex items-center justify-between text-xs text-gray-500 mb-2">
            <span>
              {completions} of {enrollments} people completed
            </span>
            <span className="font-medium">{completionRate}%</span>
          </div>
          <div className="w-full bg-gray-100 rounded-full h-3">
            <div
              className="bg-green-500 h-3 rounded-full transition-all"
              style={{ width: `${completionRate}%` }}
            />
          </div>
        </div>
      )}

      {/* People */}
      <div className="bg-white border border-gray-200 rounded-xl px-8 py-5 shadow-sm">
        <h3 className="text-sm font-semibold text-gray-900 mb-3">Enrolled people</h3>
        <div className="flex gap-2 mb-4">
          <select
            value={personId}
            onChange={(e) => setPersonId(e.target.value)}
            aria-label="Person to enroll"
            className="border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
          >
            <option value="">Choose a person</option>
            {canEnroll.map((p) => (
              <option key={p.id} value={p.identityId ?? ''}>
                {personName(p)}
              </option>
            ))}
          </select>
          <button
            onClick={() => void run('/lms/enrollments', 'POST', { courseId: course.id, userId: personId })}
            disabled={busy || !personId}
            className="bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50 transition-colors"
          >
            Enroll
          </button>
        </div>
        {enrollmentsError && <p className="text-sm text-red-600">{enrollmentsError}</p>}
        {!enrollmentsError && rows.length === 0 && (
          <p className="text-sm text-gray-400">Nobody is enrolled yet.</p>
        )}
        <div className="divide-y divide-gray-50">
          {rows.map((en) => (
            <div key={en.id} className="flex items-center gap-3 py-2.5 text-sm">
              <span className="flex-1 text-gray-700">{nameFor(people, en.userId)}</span>
              <span className="text-xs text-gray-400">
                <LocalTime value={en.enrolledAt} dateOnly />
              </span>
              <span className="text-xs text-gray-500">{en.progress}%</span>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${ENROLLMENT_STATUS_COLORS[en.status] ?? 'bg-gray-100 text-gray-500'}`}
              >
                {en.status.replace('-', ' ')}
              </span>
              {en.status !== 'completed' && (
                <button
                  onClick={() => void run(`/lms/enrollments/${en.id}/progress`, 'PUT', { progress: 100 })}
                  disabled={busy}
                  className="text-xs text-gray-600 border border-gray-200 rounded-lg px-3 py-1 hover:bg-gray-50 disabled:opacity-50 transition-colors"
                >
                  Mark completed
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
