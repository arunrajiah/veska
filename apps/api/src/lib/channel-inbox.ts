/** What happens with a verified inbound message: link an account, talk to the agent, or open a ticket. */
import { randomInt } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { channelConversation, runAgent } from './agent.js';
import { connectionFor, deliver, deliverEmail, type ChannelName, type Connection, type Inbound } from './channels.js';
import { recordInboundReply } from './sequence-runner.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];

// No 0/O or 1/I, since people type these on a phone.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE = /^(?:\/start\s+|link\s+)?([A-HJ-NP-Z2-9]{8})$/i;

export async function createLinkCode(tenantId: string, userId: string): Promise<{ code: string; expiresInMinutes: number }> {
  const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  await sharedDb.execute(sql`DELETE FROM "channelLinkCodes" WHERE "userId" = ${userId}::uuid OR "expiresAt" < now()`);
  await sharedDb.execute(sql`
    INSERT INTO "channelLinkCodes" (code, "tenantId", "userId", "expiresAt")
    VALUES (${code}, ${tenantId}::uuid, ${userId}::uuid, now() + interval '15 minutes')
  `);
  return { code, expiresInMinutes: 15 };
}

async function useLinkCode(tenantId: string, channel: ChannelName, senderId: string, text: string): Promise<boolean> {
  const code = text.match(CODE)?.[1]?.toUpperCase();
  if (!code) return false;
  // Deleting is what claims the code, so it works exactly once.
  const row = rowsOf(await sharedDb.execute(sql`
    DELETE FROM "channelLinkCodes" WHERE code = ${code} AND "tenantId" = ${tenantId}::uuid AND "expiresAt" > now() RETURNING "userId"
  `))[0];
  if (!row) return false;
  await sharedDb.execute(sql`
    INSERT INTO "channelLinks" ("tenantId", "userId", "channelName", "senderId")
    VALUES (${tenantId}::uuid, ${String(row['userId'])}::uuid, ${channel}, ${senderId})
    ON CONFLICT ("tenantId", "channelName", "senderId") DO UPDATE SET "userId" = EXCLUDED."userId", "createdAt" = now()
  `);
  return true;
}

async function linkedUser(tenantId: string, channel: ChannelName, senderId: string): Promise<string | null> {
  const row = rowsOf(await sharedDb.execute(sql`
    SELECT l."userId" FROM "channelLinks" l
    JOIN "users" u ON u.id = l."userId" AND u."tenantId" = l."tenantId"::text AND u.status = 'active'
    WHERE l."tenantId" = ${tenantId}::uuid AND l."channelName" = ${channel} AND l."senderId" = ${senderId}
  `))[0];
  return row ? String(row['userId']) : null;
}

export interface TicketMessage {
  from: 'customer' | 'team';
  text: string;
  at: string;
  name?: string;
}

/** Add to the sender's open ticket on this channel, or start a new one. */
export async function messageToTicket(tenantId: string, channel: ChannelName, msg: Inbound, contactId: string | null): Promise<{ number: string; created: boolean }> {
  const entry: TicketMessage = {
    from: 'customer', text: msg.text.slice(0, 20_000), at: new Date().toISOString(), ...(msg.senderName ? { name: msg.senderName } : {}),
  };
  return sharedDb.transaction(async (tx) => {
    // Two quick messages from one person must not open two tickets.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:${channel}:${msg.senderId}`}))`);
    const open = rowsOf(await tx.execute(sql`
      UPDATE "entityRecords" SET
        data = data || jsonb_build_object(
          'messages', COALESCE(data->'messages', '[]'::jsonb) || ${JSON.stringify([entry])}::jsonb,
          'status', CASE WHEN data->>'status' = 'waiting_customer' THEN 'open' ELSE data->>'status' END),
        "updatedAt" = now()
      WHERE id = (
        SELECT id FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}::uuid AND "entityType" = 'Ticket' AND "deletedAt" IS NULL
          AND data->>'channel' = ${channel} AND data->>'channel_sender' = ${msg.senderId}
          AND data->>'status' NOT IN ('resolved', 'closed')
        ORDER BY "createdAt" DESC LIMIT 1)
      RETURNING data->>'ticket_number' AS number
    `))[0];
    if (open) return { number: String(open['number']), created: false };
    const number = `TKT-${Date.now()}`;
    const data = {
      ticket_number: number,
      subject: (msg.subject || msg.text.split('\n')[0] || 'New message').slice(0, 120),
      description: entry.text,
      status: 'open',
      priority: 'medium',
      channel,
      channel_sender: msg.senderId,
      channel_reply_to: msg.replyTo,
      contactName: msg.senderName ?? msg.senderId,
      ...(channel === 'email' ? { contactEmail: msg.senderId } : {}),
      ...(contactId ? { contact_id: contactId } : {}),
      messages: [entry],
    };
    await tx.execute(sql`
      INSERT INTO "entityRecords" ("tenantId", "entityType", data) VALUES (${tenantId}::uuid, 'Ticket', ${JSON.stringify(data)}::jsonb)
    `);
    return { number, created: true };
  });
}

type Reply = (text: string) => Promise<void>;

export async function handleInbound(conn: Connection, msg: Inbound, send: Reply = (t) => deliver(conn, msg.replyTo, t, msg.subject ? `Re: ${msg.subject}` : undefined)): Promise<void> {
  const { tenantId, channel } = conn;
  // In a group everybody would see the answer, so only private chats are handled.
  if (!msg.text || !msg.direct) return;

  // An email sender can be forged, so email never links to, or acts as, a member of staff.
  if (channel !== 'email') {
    if (await useLinkCode(tenantId, channel, msg.senderId, msg.text)) {
      await send('Your account is linked. Ask me about your customers, deals, invoices or tickets.');
      return;
    }
    const userId = await linkedUser(tenantId, channel, msg.senderId);
    if (userId) {
      let answer: string;
      try {
        const conversationId = await channelConversation(tenantId, userId, channel);
        answer = (await runAgent({ tenantId, userId, conversationId, message: msg.text })).answer;
      } catch (err) {
        console.error('[channels] agent failed:', err);
        answer = 'I could not process that just now. Please try again in a moment.';
      }
      await send(answer);
      return;
    }
    if (channel === 'slack') {
      await send('I do not know who you are yet. In Veska, open Channels, choose "Link my account" and send me the code shown there.');
      return;
    }
  }

  // Automatic replies must not stop a sequence or open tickets.
  if (msg.automatic) return;
  const contactId = channel === 'email' || channel === 'whatsapp'
    ? await recordInboundReply(tenantId, channel, msg.senderId, msg.text).catch((err: unknown) => {
        console.error('[channels] CRM reply tracking failed:', err);
        return null;
      })
    : null;
  const ticket = await messageToTicket(tenantId, channel, msg, contactId);
  if (ticket.created) await send(`Thanks for your message. We have opened ticket ${ticket.number} and will get back to you here.`);
}

/** Outbound messages queued by tickets, workflows and plugins. */
export async function sendQueuedMessage(job: {
  tenantId: string;
  channelName: string;
  recipientChannelId: string;
  message: { text: string; subject?: string; magicLink?: { label: string; url: string } };
}): Promise<void> {
  const { tenantId, channelName, message } = job;
  const text = message.magicLink ? `${message.text}\n\n${message.magicLink.label}: ${message.magicLink.url}` : message.text;
  let to = job.recipientChannelId.trim();
  if (/^[0-9a-f-]{36}$/i.test(to)) {
    const contact = rowsOf(await sharedDb.execute(sql`
      SELECT email, phone, "doNotContact" FROM "crmContacts" WHERE id::text = ${to} AND "tenantId" = ${tenantId}
    `))[0];
    if (contact?.['doNotContact']) return;
    to = String((channelName === 'email' ? contact?.['email'] : contact?.['phone']) ?? '');
  }
  if (!to) throw new Error(`No ${channelName} address for the recipient`);
  if (channelName === 'email') return deliverEmail(tenantId, to, message.subject, text);
  const conn = await connectionFor(tenantId, channelName);
  if (!conn) throw new Error(`${channelName} is not connected`);
  await deliver(conn, to, text);
}
