import type { RecordEvent, VeskaPluginContext } from '@veska/sdk';

interface Config { accessToken: string; calendarId?: string }
type Ctx = VeskaPluginContext<Config>;
interface Deal { title?: string; value?: number | string; currency?: string; expectedCloseDate?: string | null; status?: string }
interface Ticket { subject?: string; ticket_number?: string; priority?: string; status?: string }

function calendar(ctx: Ctx, method: string, path: string, body?: unknown) {
  return fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(ctx.config.calendarId || 'primary')}/events${path}`, {
    method,
    headers: { Authorization: `Bearer ${ctx.config.accessToken}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

/** Google allows a-v and 0-9 in ids. Using our own id means a repeat updates the event instead of adding one. */
const eventId = (kind: string, id: string) => `veska${kind}${id.toLowerCase().replace(/[^a-v0-9]/g, '')}`;

async function save(ctx: Ctx, id: string, event: Record<string, unknown>) {
  let res = await calendar(ctx, 'POST', '', { id, ...event });
  if (res.status === 409) res = await calendar(ctx, 'PUT', `/${id}`, { status: 'confirmed', ...event });
  if (!res.ok) throw new Error(`Google Calendar answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return { eventId: id };
}

/** Deal.created and Deal.updated: an all-day event on the expected close date. */
export async function onDealChanged({ record, changed }: RecordEvent<Deal>, ctx: Ctx) {
  const deal = record.data;
  if (!['expectedCloseDate', 'title', 'value', 'status'].some((f) => changed.includes(f))) return { skipped: 'Nothing the calendar shows has changed' };
  const id = eventId('d', record.id);
  if (!deal.expectedCloseDate || deal.status === 'lost') {
    const res = await calendar(ctx, 'DELETE', `/${id}`);
    if (!res.ok && res.status !== 404 && res.status !== 410) throw new Error(`Google Calendar answered ${res.status}`);
    return { removed: res.ok };
  }
  const start = deal.expectedCloseDate.slice(0, 10);
  // The end of an all-day event is the day after.
  const end = new Date(Date.parse(start) + 86_400_000).toISOString().slice(0, 10);
  return save(ctx, id, {
    summary: `${deal.status === 'won' ? 'Won' : 'Closing'}: ${deal.title ?? 'Deal'}`,
    description: Number(deal.value) ? `Value: ${deal.value} ${deal.currency ?? ''}`.trim() : '',
    start: { date: start },
    end: { date: end },
    transparency: 'transparent',
  });
}

/** Ticket.created and Ticket.updated: a reminder in an hour when a ticket becomes urgent. */
export async function onTicketChanged({ record, changed }: RecordEvent<Ticket>, ctx: Ctx) {
  const ticket = record.data;
  if (!changed.includes('priority') || !['urgent', 'critical'].includes(ticket.priority ?? '')) return { skipped: 'Not newly urgent' };
  const at = (hours: number) => ({ dateTime: new Date(Date.now() + hours * 3_600_000).toISOString() });
  return save(ctx, eventId('t', record.id), {
    summary: `Urgent: ${ticket.subject ?? 'Ticket'}`,
    description: ticket.ticket_number ?? '',
    start: at(1),
    end: at(1.5),
    colorId: '11',
  });
}
