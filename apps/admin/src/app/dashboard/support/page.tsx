import { load } from '../service-desk/_load';
import { SupportClient } from './_client.js';

export interface Ticket {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  data: {
    ticket_number?: string;
    subject?: string;
    description?: string;
    status?: 'open' | 'in_progress' | 'waiting_customer' | 'resolved' | 'closed';
    priority?: 'low' | 'medium' | 'high' | 'urgent' | 'critical';
    channel?: string;
    contactName?: string;
    contactEmail?: string;
    assignee_id?: string;
    messages?: Array<{ from: 'customer' | 'team'; text: string; at: string; name?: string }>;
  };
}

export default async function SupportPage() {
  const { data, error } = await load<Ticket[]>('/support/tickets');
  return <SupportClient tickets={data ?? []} loadError={error} />;
}
