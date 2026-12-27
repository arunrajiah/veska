import { redirect } from 'next/navigation';
import { sessionEnded } from '@/lib/session-check';
import { DashboardShell } from './_shell.js';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  // Without this, an expired session leaves people on an empty dashboard that /login sends them back to.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (await sessionEnded()) redirect('/api/auth/sign-out' as any);
  return <DashboardShell>{children}</DashboardShell>;
}
