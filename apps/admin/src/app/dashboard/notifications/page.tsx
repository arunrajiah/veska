import { cookies } from 'next/headers';
import { load } from '../service-desk/_load';
import { NotificationsClient } from './_components.js';

export interface Notification {
  id: string;
  title: string;
  body: string | null;
  type: 'info' | 'warning' | 'error' | 'success' | 'ai_insight' | 'anomaly' | 'approval';
  isRead: boolean;
  actionUrl: string | null;
  link: string | null;
  createdAt: string;
}

export default async function NotificationsPage() {
  const userId = (await cookies()).get('veska_identity')?.value ?? '';
  const { data, error } = await load<Notification[]>(
    `/notifications?userId=${encodeURIComponent(userId)}&limit=50`,
  );
  return <NotificationsClient notifications={data ?? []} userId={userId} loadError={error} />;
}
