import { load, loadPeople } from '../../service-desk/_load';
import { TicketsClient } from './_components.js';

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
    category?: string;
    contactName?: string;
    contactEmail?: string;
    assignee_id?: string;
    resolution?: string;
  };
}

export default async function TicketsPage() {
  const [{ data, error }, people] = await Promise.all([
    load<Ticket[]>('/support/tickets'),
    loadPeople(),
  ]);
  return <TicketsClient tickets={data ?? []} people={people} loadError={error} />;
}
