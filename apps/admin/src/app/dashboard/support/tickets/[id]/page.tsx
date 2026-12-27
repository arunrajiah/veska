import Link from 'next/link';
import { apiFetch } from '@/lib/api.js';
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
    assignedTo?: string;
    resolution?: string;
  };
}

export default async function TicketDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const tenantId = process.env.NEXT_PUBLIC_TENANT_ID ?? 'demo-tenant';

  let ticket: TicketDetail | null = null;
  try {
    ticket = await apiFetch<TicketDetail>(`/api/v1/support/tickets/${id}`, tenantId);
  } catch {
    ticket = null;
  }

  if (!ticket) {
    return (
      <div className="px-8 py-8 max-w-3xl">
        <Link
          href="/dashboard/support/tickets"
          className="text-xs text-gray-400 hover:text-gray-700"
        >
          ← Tickets
        </Link>
        <p className="text-gray-500 text-sm mt-4">Ticket not found.</p>
      </div>
    );
  }

  return <TicketDetailClient ticket={ticket} />;
}
