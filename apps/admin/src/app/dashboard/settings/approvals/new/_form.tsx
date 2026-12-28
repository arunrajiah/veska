'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Trash2, Loader2 } from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { errorText } from '../../_errors';

interface Step {
  label: string;
  approverRole: string;
  approverUserId: string;
}

const ENTITY_TYPES = [
  { value: 'expense', label: 'Expense' },
  { value: 'invoice', label: 'Invoice' },
  { value: 'purchase_order', label: 'Purchase Order' },
  { value: 'leave_request', label: 'Leave Request' },
];

export default function NewApprovalChainForm() {
  const router = useRouter();

  const [name, setName] = useState('');
  const [entityType, setEntityType] = useState('expense');
  const [conditionType, setConditionType] = useState<'always' | 'amount_gt'>('always');
  const [conditionValue, setConditionValue] = useState('');
  const [steps, setSteps] = useState<Step[]>([
    { label: '', approverRole: 'Admin', approverUserId: '' },
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [roles, setRoles] = useState<string[]>(['Admin']);
  const [users, setUsers] = useState<{ id: string; name: string | null; email: string }[]>([]);

  useEffect(() => {
    Promise.all([
      apiFetch<{ roles: { name: string }[] }>('/roles'),
      apiFetch<{ users: typeof users }>('/users'),
    ])
      .then(([r, u]) => {
        setRoles(r.roles.map((role) => role.name));
        setUsers(u.users);
      })
      .catch((err) => setError(errorText(err, 'Could not load roles and people.')));
  }, []);

  function addStep() {
    setSteps((prev) => [...prev, { label: '', approverRole: 'Admin', approverUserId: '' }]);
  }

  function removeStep(idx: number) {
    setSteps((prev) => prev.filter((_, i) => i !== idx));
  }

  function updateStep(idx: number, field: keyof Step, value: string) {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, [field]: value } : s)));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (!name.trim()) {
      setError('Name is required.');
      return;
    }
    if (steps.length === 0) {
      setError('At least one step is required.');
      return;
    }
    for (const s of steps) {
      if (!s.label.trim()) {
        setError('Each step must have a label.');
        return;
      }
    }

    const threshold = parseFloat(conditionValue);
    if (conditionType === 'amount_gt' && Number.isNaN(threshold)) {
      setError('Enter the amount above which approval is needed.');
      return;
    }

    const payload = {
      name: name.trim(),
      entityType,
      ...(conditionType === 'amount_gt'
        ? { conditionField: 'amount', conditionOp: 'gt', conditionValue: threshold }
        : { conditionOp: 'always' }),
      steps: steps.map((s, idx) => ({
        order: idx + 1,
        label: s.label.trim(),
        approverRole: s.approverRole,
        approverUserId: s.approverUserId || undefined,
      })),
      enabled: true,
    };

    setSubmitting(true);
    try {
      await apiFetch('/approval-chains', { method: 'POST', body: JSON.stringify(payload) });
      router.push('/dashboard/settings/approvals');
      router.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-8 max-w-2xl">
      {error && (
        <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Section 1: Basic Info */}
      <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
        <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wider mb-5">
          Basic Information
        </h2>
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">
              Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. High-Value Expense Approval"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-indigo-300 focus:border-transparent"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">
              Entity Type <span className="text-red-500">*</span>
            </label>
            <select
              value={entityType}
              onChange={(e) => setEntityType(e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-300 focus:border-transparent bg-white"
            >
              {ENTITY_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Section 2: Condition */}
      <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
        <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wider mb-5">
          Condition (When to Trigger)
        </h2>
        <div className="space-y-3">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="radio"
              name="conditionType"
              value="always"
              checked={conditionType === 'always'}
              onChange={() => setConditionType('always')}
              className="mt-0.5 accent-indigo-600"
            />
            <div>
              <p className="text-sm font-medium text-gray-800">Always trigger</p>
              <p className="text-xs text-gray-500">
                This approval chain activates for every matching entity.
              </p>
            </div>
          </label>

          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="radio"
              name="conditionType"
              value="amount_gt"
              checked={conditionType === 'amount_gt'}
              onChange={() => setConditionType('amount_gt')}
              className="mt-0.5 accent-indigo-600"
            />
            <div className="flex-1">
              <p className="text-sm font-medium text-gray-800">When amount exceeds threshold</p>
              <p className="text-xs text-gray-500 mb-2">
                Only trigger when the entity amount exceeds a specified value.
              </p>
              {conditionType === 'amount_gt' && (
                <div className="flex items-center gap-2">
                  <span className="text-sm text-gray-600">Amount &gt;</span>
                  <input
                    type="number"
                    value={conditionValue}
                    onChange={(e) => setConditionValue(e.target.value)}
                    placeholder="500"
                    min="0"
                    step="any"
                    className="w-32 border border-gray-200 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300 focus:border-transparent"
                  />
                </div>
              )}
            </div>
          </label>
        </div>
      </div>

      {/* Section 3: Approval Steps */}
      <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wider">
            Approval Steps
          </h2>
          <button
            type="button"
            onClick={addStep}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-indigo-200 text-indigo-600 hover:bg-indigo-50 transition-colors"
          >
            <Plus size={13} />
            Add Step
          </button>
        </div>

        {steps.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-6">
            No steps yet. Click &ldquo;Add Step&rdquo; to begin.
          </p>
        ) : (
          <div className="space-y-4">
            {steps.map((step, idx) => (
              <div key={idx} className="flex items-start gap-3 p-4 bg-gray-50 rounded-lg">
                <div className="flex-shrink-0 w-6 h-6 rounded-full bg-indigo-100 text-indigo-700 text-xs font-bold flex items-center justify-center mt-1">
                  {idx + 1}
                </div>
                <div className="flex-1 grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                      Step Label <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={step.label}
                      onChange={(e) => updateStep(idx, 'label', e.target.value)}
                      placeholder="e.g. Finance Review"
                      className="w-full border border-gray-200 rounded-lg px-3 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 focus:border-transparent"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                      Approver Role <span className="text-red-500">*</span>
                    </label>
                    <select
                      value={step.approverRole}
                      onChange={(e) => updateStep(idx, 'approverRole', e.target.value)}
                      className="w-full border border-gray-200 rounded-lg px-3 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 focus:border-transparent"
                    >
                      {roles.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                      Specific Person <span className="text-gray-400 font-normal">(optional)</span>
                    </label>
                    <select
                      value={step.approverUserId}
                      onChange={(e) => updateStep(idx, 'approverUserId', e.target.value)}
                      className="w-full border border-gray-200 rounded-lg px-3 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 focus:border-transparent"
                    >
                      <option value="">Anyone with the role above</option>
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name || u.email}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {steps.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeStep(idx)}
                    className="flex-shrink-0 p-1.5 text-gray-400 hover:text-red-500 transition-colors rounded mt-0.5"
                    title="Remove step"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Submit */}
      <div className="flex items-center justify-end gap-3">
        <button
          type="button"
          onClick={() => router.push('/dashboard/settings/approvals')}
          className="px-4 py-2 text-sm font-medium text-gray-600 hover:text-gray-900 transition-colors"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 transition-colors disabled:opacity-60"
        >
          {submitting && <Loader2 size={14} className="animate-spin" />}
          Create Chain
        </button>
      </div>
    </form>
  );
}
