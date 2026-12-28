/** Addresses that must not get marketing email: people who opted out, and addresses that do not work. */
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];

/** Stops marketing email to an address, including sequences that are running. */
export async function optOut(tenantId: string, address: string, source: 'manual' | 'link' | 'bounce', detail: string | null = null): Promise<void> {
  const email = address.trim().toLowerCase();
  // A wish to opt out replaces a delivery failure, never the other way round: removing the failure must not undo the wish.
  const added = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmEmailOptOuts" ("tenantId", email, source, detail) VALUES (${tenantId}, ${email}, ${source}, ${detail})
    ON CONFLICT ("tenantId", email) DO UPDATE SET source = EXCLUDED.source, detail = EXCLUDED.detail
      WHERE "crmEmailOptOuts".source = 'bounce' AND EXCLUDED.source <> 'bounce' RETURNING email
  `));
  if (!added.length) return;
  await sharedDb.execute(sql`
    UPDATE "crmSequenceEnrollments" SET status = 'stopped', "stoppedReason" = ${source === 'bounce' ? 'bounced' : 'do_not_contact'}, "nextRunAt" = NULL, "finishedAt" = now(), "updatedAt" = now()
    WHERE "tenantId" = ${tenantId} AND status IN ('active', 'paused') AND "contactId" IN (SELECT id FROM "crmContacts" WHERE "tenantId" = ${tenantId} AND lower(email) = ${email})
  `);
  await sharedDb.execute(sql`
    INSERT INTO "crmActivities" ("tenantId", type, subject, body, "contactId", "completedAt", metadata)
    SELECT ${tenantId}, 'note', ${source === 'bounce' ? `Email to ${email} could not be delivered` : 'Opted out of marketing emails'}, ${detail}, id, now(), ${JSON.stringify({ [source === 'bounce' ? 'bounce' : 'unsubscribe']: true, source })}::jsonb
    FROM "crmContacts" WHERE "tenantId" = ${tenantId} AND lower(email) = ${email}
  `);
}
