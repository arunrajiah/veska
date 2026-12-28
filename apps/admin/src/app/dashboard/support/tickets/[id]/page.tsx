import Link from 'next/link';
import { load, loadPeople } from '../../../service-desk/_load';
import { TicketDetailClient } from './_components.js';

export interface TicketDetail {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  data: {
    ticketNumber?: string;
    ticket_number?: string;
    channel?: string;
    channel_sender?: string;
    contact_id?: string;
    messages?: Array<{ from: 'customer' | 'team'; text: string; at: string; name?: string }>;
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

export default async function TicketDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [{ data: ticket, error, status }, people] = await Promise.all([
    load<TicketDetail>(`/support/tickets/${encodeURIComponent(id)}`),
    loadPeople(),
  ]);

  if (!ticket) {
    return (
      <div className="px-8 py-8 max-w-3xl">
        <Link
          href="/dashboard/support/tickets"
          className="text-xs text-gray-400 hover:text-gray-700"
        >
          ← Tickets
        </Link>
        <p className="text-gray-500 text-sm mt-4">{status === 404 ? 'Ticket not found.' : error}</p>
      </div>
    );
  }

  return <TicketDetailClient ticket={ticket} people={people} />;
}
