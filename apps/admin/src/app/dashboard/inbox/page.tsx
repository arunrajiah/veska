import { load } from '../service-desk/_load';
import type { Ticket } from '../support/page';
import { InboxClient } from './_client';

export default async function InboxPage() {
  // Messages that arrive on a connected channel are kept on the sender's support ticket.
  const { data, error } = await load<Ticket[]>('/support/tickets');
  const conversations = (data ?? [])
    .filter((t) => t.data.messages?.length)
    .sort((a, b) => lastAt(b).localeCompare(lastAt(a)));

  return <InboxClient conversations={conversations} loadError={error} />;
}

function lastAt(t: Ticket): string {
  return t.data.messages?.at(-1)?.at ?? '';
}
