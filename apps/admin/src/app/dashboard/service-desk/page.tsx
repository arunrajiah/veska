import { ServiceDeskListClient } from './_components.js';
import { load } from './_load';

export interface ServiceDeskItem {
  id: string;
  number: string;
  title: string;
  description: string | null;
  category: 'it' | 'hr' | 'facilities' | 'finance' | 'other';
  status: 'open' | 'in-progress' | 'waiting' | 'resolved' | 'closed';
  priority: 'low' | 'medium' | 'high' | 'critical';
  requestedBy: string;
  assignedTo: string | null;
  slaHours: number;
  slaBreached: boolean;
  dueAt: string | null;
  createdAt: string;
}

export default async function ServiceDeskPage() {
  const { data, error } = await load<ServiceDeskItem[]>('/service-desk/tickets');
  return <ServiceDeskListClient items={data ?? []} loadError={error} />;
}
