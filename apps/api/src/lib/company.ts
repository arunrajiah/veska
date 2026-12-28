import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';

/** The company's own name, for documents it sends out. */
export async function companyName(tenantId: string): Promise<string | null> {
  const found = await sharedDb.execute(sql`
    SELECT COALESCE(NULLIF(ts."companyName", ''), t.name) AS name
    FROM tenants t LEFT JOIN "tenantSettings" ts ON ts."tenantId" = t.id::text
    WHERE t.id::text = ${tenantId}
  `);
  return (found.rows[0]?.['name'] as string | undefined) ?? null;
}
