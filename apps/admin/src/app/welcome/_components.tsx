'use client';

import { VeskaMark } from '@/components/veska-mark.js';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

type State = 'loading' | 'open' | 'closed' | 'unreachable';

const FIELDS = [
  { key: 'companyName', label: 'Company name', type: 'text', autoComplete: 'organization', placeholder: 'Acme Ltd' },
  { key: 'name', label: 'Your name', type: 'text', autoComplete: 'name', placeholder: 'Jane Smith' },
  { key: 'email', label: 'Work email', type: 'email', autoComplete: 'email', placeholder: 'you@company.com' },
  { key: 'password', label: 'Password', type: 'password', autoComplete: 'new-password', placeholder: 'At least 8 characters' },
] as const;

/** First run: creates the company and its first admin, then signs them in. */
export function WelcomeClient() {
  const router = useRouter();
  const [state, setState] = useState<State>('loading');
  const [form, setForm] = useState({ companyName: '', name: '', email: '', password: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void fetch(`${API_BASE}/auth/setup`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('unavailable'))))
      .then((d: { signupAllowed?: boolean }) => setState(d.signupAllowed ? 'open' : 'closed'))
      .catch(() => setState('unreachable'));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = (await res.json()) as {
        token?: string;
        identityId?: string;
        onboardingComplete?: boolean;
        user?: { tenantId: string };
        error?: string;
      };
      if (!res.ok || !data.token) {
        setError(data.error ?? 'Setup failed. Please try again.');
        return;
      }
      await fetch('/api/auth/set-cookie', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: data.token,
          identityId: data.identityId,
          tenantId: data.user?.tenantId,
          onboardingComplete: data.onboardingComplete,
        }),
      });
      router.push('/onboarding');
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white shadow-lg rounded-2xl p-8">
        <div className="flex flex-col items-center mb-8 text-center">
          <div className="w-10 h-10 rounded-xl bg-indigo-600 flex items-center justify-center mb-3">
            <VeskaMark />
          </div>
          <h1 className="text-xl font-semibold text-gray-900">Set up Veska</h1>
          {state === 'open' && (
            <p className="text-sm text-gray-500 mt-1">Create your company and the first admin account.</p>
          )}
        </div>

        {state === 'loading' && <p className="text-sm text-gray-500 text-center">Checking this installation…</p>}
        {state === 'unreachable' && (
          <p role="alert" className="text-sm text-red-700 text-center">
            The Veska API cannot be reached at {API_BASE}. Start it, then reload this page.
          </p>
        )}
        {state === 'closed' && (
          <div className="text-sm text-gray-600 text-center space-y-4">
            <p>This installation is already set up. Ask an admin to invite you.</p>
            <Link href="/login" className="text-indigo-600 hover:text-indigo-700 font-medium">
              Go to sign in
            </Link>
          </div>
        )}

        {state === 'open' && (
          <form onSubmit={(e) => void submit(e)} className="space-y-4">
            {error && (
              <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
                {error}
              </div>
            )}
            {FIELDS.map((f) => (
              <div key={f.key}>
                <label htmlFor={`welcome-${f.key}`} className="block text-sm font-medium text-gray-700 mb-1.5">
                  {f.label}
                </label>
                <input
                  id={`welcome-${f.key}`}
                  type={f.type}
                  required
                  minLength={f.key === 'password' ? 8 : undefined}
                  autoComplete={f.autoComplete}
                  placeholder={f.placeholder}
                  value={form[f.key]}
                  onChange={(e) => setForm((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
                />
              </div>
            ))}
            <button
              type="submit"
              disabled={saving}
              className="w-full bg-indigo-600 text-white text-sm font-medium py-2.5 rounded-lg hover:bg-indigo-700 transition-colors disabled:opacity-60"
            >
              {saving ? 'Setting up…' : 'Create account'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
