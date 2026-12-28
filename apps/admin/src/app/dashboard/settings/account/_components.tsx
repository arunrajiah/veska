'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { User, Lock, LogOut, Smartphone } from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { errorText } from '../_errors';

type UserProfile = {
  name: string | null;
  email: string;
};

// ── Section card wrapper ──────────────────────────────────────────────────────

function SectionCard({
  title,
  icon,
  children,
}: {
  title: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-100 flex items-center gap-2">
        <span className="text-gray-400">{icon}</span>
        <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
      </div>
      <div className="px-6 py-5">{children}</div>
    </div>
  );
}

// ── Profile section ───────────────────────────────────────────────────────────

function ProfileSection({ profile }: { profile: UserProfile | null }) {
  return (
    <SectionCard title="Profile" icon={<User size={15} />}>
      <div className="space-y-4">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-700 font-semibold text-xl select-none">
            {(profile?.name || profile?.email || '').charAt(0).toUpperCase()}
          </div>
          <div>
            <p className="text-sm font-medium text-gray-900">{profile?.name || '-'}</p>
            <p className="text-xs text-gray-500 mt-0.5">{profile?.email ?? '-'}</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Display name</label>
            <p className="text-sm text-gray-900 border border-gray-200 rounded-lg px-3 py-2 bg-gray-50">
              {profile?.name || '-'}
            </p>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Email address</label>
            <p className="text-sm text-gray-900 border border-gray-200 rounded-lg px-3 py-2 bg-gray-50">
              {profile?.email ?? '-'}
            </p>
          </div>
        </div>
      </div>
    </SectionCard>
  );
}

// ── Links to where these are managed ──────────────────────────────────────────

function LinkSection({
  title,
  icon,
  text,
  href,
  label,
}: {
  title: string;
  icon: React.ReactNode;
  text: string;
  href: '/forgot-password' | '/dashboard/settings/security';
  label: string;
}) {
  return (
    <SectionCard title={title} icon={icon}>
      <div className="flex items-center justify-between gap-4">
        <p className="text-sm text-gray-600">{text}</p>
        <Link
          href={href}
          className="flex-shrink-0 bg-indigo-600 text-white text-sm font-medium px-4 py-2 rounded-lg hover:bg-indigo-700 transition-colors"
        >
          {label}
        </Link>
      </div>
    </SectionCard>
  );
}

// ── Sign out ──────────────────────────────────────────────────────────────────

function SignOutSection() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function handleSignOut() {
    setLoading(true);
    try {
      await fetch('/api/auth/sign-out', { method: 'POST' });
    } catch {
      // proceed regardless
    } finally {
      router.push('/login');
    }
  }

  return (
    <SectionCard title="Sign Out" icon={<LogOut size={15} />}>
      <div className="flex items-center justify-between">
        <p className="text-sm text-gray-600">Sign out of your account on this device.</p>
        <button
          onClick={() => void handleSignOut()}
          disabled={loading}
          className="flex-shrink-0 flex items-center gap-2 border border-red-200 text-red-600 text-sm font-medium px-4 py-2 rounded-lg hover:bg-red-50 transition-colors disabled:opacity-60"
        >
          {loading ? (
            <span className="w-3.5 h-3.5 border-2 border-red-300 border-t-red-600 rounded-full animate-spin" />
          ) : (
            <LogOut size={14} />
          )}
          Sign out
        </button>
      </div>
    </SectionCard>
  );
}

// ── Main export ───────────────────────────────────────────────────────────────

export function AccountSettingsClient() {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<UserProfile>('/users/me')
      .then(setProfile)
      .catch((err) => setError(errorText(err, 'Could not load your profile.')));
  }, []);

  return (
    <div className="max-w-3xl mx-auto px-6 py-8 space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-gray-900">Account Settings</h1>
        <p className="text-sm text-gray-500 mt-1">
          Manage your profile, security, and active sessions.
        </p>
      </div>

      {error && (
        <p className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}

      <ProfileSection profile={profile} />
      <LinkSection
        title="Password"
        icon={<Lock size={15} />}
        text="To change your password, ask for a reset link by email."
        href="/forgot-password"
        label="Reset password"
      />
      <LinkSection
        title="Two-Factor Authentication and Sessions"
        icon={<Smartphone size={15} />}
        text="Turn two-factor authentication on or off, and see where you are signed in."
        href="/dashboard/settings/security"
        label="Open Security"
      />
      <SignOutSection />
    </div>
  );
}
