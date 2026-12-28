/** Finds out which addresses do not work, from the mail server's answer or from the failure report that arrives later. */
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { optOut } from './opt-outs.js';

const GONE = /user unknown|unknown user|no such (user|mailbox|recipient|address)|(user|mailbox|recipient|address|account)[^.\n]{0,60}(does not exist|doesn't exist|not found|unknown|is disabled|no longer (exists|available))|invalid (recipient|mailbox)|unknown recipient|recipient address rejected: undeliverable/i;

/**
 * True only when the address itself is the problem. A full mailbox, a spam filter or a
 * blocked sender says nothing about the address, so the customer keeps getting email.
 */
export function isDeadAddress(status: string, text: string): boolean {
  const code = status.match(/\b5\.(\d{1,3})\.(\d{1,3})\b/) ?? text.match(/\b5\.(\d{1,3})\.(\d{1,3})\b/);
  if (code) {
    const [subject, detail] = [Number(code[1]), Number(code[2])];
    if (subject === 1) return [1, 2, 3, 6, 10].includes(detail);
    if (subject === 2) return detail === 1;
    if (subject === 7 || subject === 3 || subject === 4) return false;
  }
  return /^5/.test(status.trim() || text.trim()) && GONE.test(text);
}

export interface Report { recipient: string; status: string; reason: string; logId: string | null; messageId: string | null }

/** Reads a delivery failure report (RFC 3464). */
export function readReport(raw: string, header: string): Report | null {
  const flat = raw.replace(/\r\n/g, '\n').replace(/\n[ \t]+/g, ' ');
  const at = flat.search(/^Final-Recipient:/im);
  if (at < 0) return null;
  const block = flat.slice(at);
  const field = (name: string, from: string) => from.match(new RegExp(`^${name}:[ \\t]*(.+)$`, 'im'))?.[1]?.trim() ?? '';
  if (field('Action', block).toLowerCase() !== 'failed') return null;
  const recipient = field('Final-Recipient', block).replace(/^[^;]*;\s*/, '').replace(/^<|>$/g, '').toLowerCase();
  if (!/^[^\s@<>"]+@[^\s@<>"]+$/.test(recipient)) return null;
  // The original email follows the report. Its own headers prove that we sent it.
  const original = block.slice(Math.max(0, block.search(/^Content-Type:\s*(message\/rfc822|text\/rfc822-headers)/im)));
  return {
    recipient, status: field('Status', block), reason: field('Diagnostic-Code', block).replace(/^[^;]*;\s*/, '').slice(0, 300),
    logId: field(header, original) || null, messageId: original.match(/^Message-ID:\s*(<[^<>\s]+>)/im)?.[1] ?? null,
  };
}

/** Marks an address as undeliverable, everywhere it matters. */
export async function markBounced(tenantId: string, address: string, reason: string): Promise<void> {
  const email = address.trim().toLowerCase();
  const hit = (await sharedDb.execute(sql`
    UPDATE "crmCampaignRecipients" SET "bouncedAt" = now() WHERE id = (
      SELECT id FROM "crmCampaignRecipients" WHERE "tenantId" = ${tenantId} AND email = ${email} AND "bouncedAt" IS NULL AND status IN ('sending', 'sent') AND "claimedAt" > now() - interval '14 days' ORDER BY "claimedAt" DESC LIMIT 1
    ) RETURNING id
  `)).rows[0]?.['id'] as string | undefined;
  if (hit) {
    await sharedDb.execute(sql`UPDATE "crmActivities" SET metadata = metadata || '{"delivery":"bounced"}'::jsonb WHERE "tenantId" = ${tenantId} AND metadata ? 'trackingId' AND metadata->>'trackingId' = ${hit}`);
  }
  await optOut(tenantId, email, 'bounce', reason || null);
}

/**
 * A report that arrived in a connected mailbox. Anyone can write such an email, so it only
 * counts when it returns an email that this workspace really sent to that address.
 */
export async function takeReport(tenantId: string, raw: string, header: string): Promise<boolean> {
  const r = readReport(raw, header);
  if (!r || !isDeadAddress(r.status, r.reason)) return false;
  const sent = (await sharedDb.execute(sql`
    SELECT 1 WHERE EXISTS (SELECT 1 FROM "emailLog" WHERE id = ${r.logId} AND "tenantId" = ${tenantId} AND lower("toEmail") = ${r.recipient})
      OR EXISTS (SELECT 1 FROM "crmActivities" WHERE "tenantId" = ${tenantId} AND "externalId" = ${`${r.messageId ?? ''}#${r.recipient}`} AND metadata->>'direction' = 'outbound')
  `)).rows.length;
  if (!sent) return false;
  await sharedDb.execute(sql`UPDATE "emailLog" SET status = 'failed', "errorMessage" = ${r.reason || r.status} WHERE id = ${r.logId} AND "tenantId" = ${tenantId}`);
  await markBounced(tenantId, r.recipient, r.reason || r.status);
  return true;
}
