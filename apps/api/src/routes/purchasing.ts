import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { eq, and, isNull, desc, sql } from 'drizzle-orm';
import { schema } from '@veska/core';
import type { TenantContext } from '../middleware/tenant-context.js';
import { sharedDb } from '../shared.js';
import { checkApprovalRequired } from '../lib/approval-gate.js';
import { pendingTriggerFor } from '../lib/approvals.js';

export const purchasingRouter = new Hono<{ Variables: TenantContext }>();

const PO_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'ordered',
  'partial_received',
  'received',
  'cancelled',
] as const;

const PAYMENT_TERMS = ['net30', 'net60', 'net90', 'immediate'] as const;

type POStatus = (typeof PO_STATUSES)[number];

const PO_TRANSITIONS: Record<POStatus, POStatus[]> = {
  draft: ['pending_approval', 'cancelled'],
  pending_approval: ['approved', 'draft', 'cancelled'],
  approved: ['ordered', 'cancelled'],
  ordered: ['partial_received', 'received'],
  partial_received: ['received', 'cancelled'],
  received: [],
  cancelled: [],
};

// ── Vendors ───────────────────────────────────────────────────
//
// Vendors live in the "vendors" table, the same one /vendors uses. Vendor records that
// were saved as entity records by earlier versions are still listed and editable here.

const VENDOR_CATEGORIES = ['supplier', 'contractor', 'service-provider', 'utility', 'general'] as const;
const VENDOR_STATUSES = ['active', 'inactive', 'blacklisted'] as const;
const TERM_DAYS: Record<string, number> = { immediate: 0, net30: 30, net60: 60, net90: 90 };

type Row = Record<string, unknown>;

/** Every vendor of the tenant (or just one), with its order count and spend. */
async function loadVendors(tenantId: string, id?: string) {
  const only = id ?? null;
  const [table, legacy, totals] = await Promise.all([
    sharedDb.execute(sql`
      SELECT * FROM "vendors" WHERE "tenantId" = ${tenantId} AND (${only}::text IS NULL OR id = ${only})
    `),
    sharedDb.execute(sql`
      SELECT * FROM "entityRecords"
      WHERE "tenantId"::text = ${tenantId} AND "entityType" = 'Vendor' AND "deletedAt" IS NULL
        AND (${only}::text IS NULL OR id::text = ${only})
    `),
    sharedDb.execute(sql`
      SELECT data->>'vendor_id' AS "vendorId", COUNT(*)::int AS orders,
        COALESCE(SUM(NULLIF(data->>'total', '')::numeric), 0)::float AS spend
      FROM "entityRecords"
      WHERE "tenantId"::text = ${tenantId} AND "entityType" = 'PurchaseOrder' AND "deletedAt" IS NULL
        AND data->>'status' IS DISTINCT FROM 'cancelled'
        AND (${only}::text IS NULL OR data->>'vendor_id' = ${only})
      GROUP BY 1
    `),
  ]);
  const byVendor = new Map((totals.rows as Row[]).map((r) => [String(r['vendorId']), r]));
  const spendOf = (vendorId: string) => ({
    totalOrders: Number(byVendor.get(vendorId)?.['orders'] ?? 0),
    totalSpend: Number(byVendor.get(vendorId)?.['spend'] ?? 0),
  });

  const current = (table.rows as Row[]).map((v) => {
    const days = Number(v['paymentTerms']);
    const term = Object.keys(TERM_DAYS).find((k) => TERM_DAYS[k] === days);
    return {
      id: String(v['id']),
      tenantId,
      entityType: 'Vendor',
      createdAt: v['createdAt'],
      updatedAt: v['updatedAt'],
      legacy: false,
      data: {
        name: v['name'],
        code: v['code'],
        email: v['email'],
        phone: v['phone'],
        website: v['website'],
        address: v['address'],
        category: v['category'],
        currency: v['currency'],
        taxId: v['taxId'],
        status: v['status'],
        rating: v['rating'] != null ? Number(v['rating']) : null,
        notes: v['notes'],
        paymentTerms: days,
        ...(term ? { payment_terms: term } : {}),
        ...spendOf(String(v['id'])),
      } as Row,
    };
  });
  const old = (legacy.rows as Row[]).map((r) => {
    const data = r['data'] as Row;
    return {
      ...r,
      id: String(r['id']),
      createdAt: r['createdAt'],
      legacy: true,
      data: {
        ...data,
        paymentTerms: data['paymentTerms'] ?? TERM_DAYS[String(data['payment_terms'])] ?? null,
        ...spendOf(String(r['id'])),
      } as Row,
    };
  });
  return [...current, ...old].sort((a, b) =>
    String(a.data['name'] ?? '').localeCompare(String(b.data['name'] ?? '')),
  );
}

purchasingRouter.get('/vendors', async (c) => {
  return c.json(await loadVendors(c.get('tenantCtx').tenantId));
});

purchasingRouter.get('/vendors/:id', async (c) => {
  const [record] = await loadVendors(c.get('tenantCtx').tenantId, c.req.param('id'));
  if (!record) return c.json({ error: 'Vendor not found' }, 404);
  return c.json(record);
});

purchasingRouter.post(
  '/vendors',
  zValidator(
    'json',
    z.object({
      name: z.string().trim().min(1),
      email: z.string().email().optional(),
      phone: z.string().optional(),
      website: z.string().optional(),
      address: z.string().optional(),
      category: z.enum(VENDOR_CATEGORIES).optional().default('general'),
      currency: z.string().length(3).optional().default('USD'),
      payment_terms: z.enum(PAYMENT_TERMS).optional(),
      paymentTerms: z.number().int().nonnegative().optional(),
      contact_person: z.string().optional(),
      notes: z.string().optional(),
    }),
  ),
  async (c) => {
    const { tenantId } = c.get('tenantCtx');
    const body = c.req.valid('json');
    const days = body.paymentTerms ?? TERM_DAYS[body.payment_terms ?? 'net30'] ?? 30;

    const inserted = await sharedDb.execute(sql`
      INSERT INTO "vendors" ("tenantId", name, code, category, email, phone, website, address, currency, "paymentTerms", notes)
      VALUES (
        ${tenantId}, ${body.name},
        (SELECT 'VEN-' || lpad((COUNT(*) + 1)::text, 4, '0') FROM "vendors" WHERE "tenantId" = ${tenantId}),
        ${body.category}, ${body.email ?? null}, ${body.phone ?? null}, ${body.website ?? null},
        ${body.address ?? null}, ${body.currency}, ${days}, ${body.notes ?? null}
      )
      RETURNING id
    `);
    const id = (inserted.rows[0] as { id: string } | undefined)?.id;
    if (!id) return c.json({ error: 'Failed to create vendor' }, 500);
    if (body.contact_person) {
      await sharedDb.execute(sql`
        INSERT INTO "vendorContacts" ("tenantId", "vendorId", name, "isPrimary")
        VALUES (${tenantId}, ${id}, ${body.contact_person}, true)
      `);
    }
    return c.json((await loadVendors(tenantId, id))[0], 201);
  },
);

// Fields left out stay as they are; null clears an optional field.
purchasingRouter.patch(
  '/vendors/:id',
  zValidator(
    'json',
    z.object({
      name: z.string().trim().min(1).optional(),
      email: z.string().email().nullable().optional(),
      phone: z.string().nullable().optional(),
      website: z.string().nullable().optional(),
      address: z.string().nullable().optional(),
      category: z.enum(VENDOR_CATEGORIES).optional(),
      currency: z.string().length(3).optional(),
      paymentTerms: z.number().int().nonnegative().optional(),
      status: z.enum(VENDOR_STATUSES).optional(),
      notes: z.string().nullable().optional(),
    }),
  ),
  async (c) => {
    const { tenantId } = c.get('tenantCtx');
    const id = c.req.param('id');
    const body = c.req.valid('json');
    const [existing] = await loadVendors(tenantId, id);
    if (!existing) return c.json({ error: 'Vendor not found' }, 404);

    if (existing.legacy) {
      await sharedDb.execute(sql`
        UPDATE "entityRecords" SET data = data || ${JSON.stringify(body)}::jsonb, "updatedAt" = now()
        WHERE id::text = ${id} AND "tenantId"::text = ${tenantId} AND "entityType" = 'Vendor'
      `);
    } else {
      const sets = Object.entries(body)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => sql`${sql.identifier(k)} = ${v}`);
      sets.push(sql`"updatedAt" = now()`);
      await sharedDb.execute(sql`
        UPDATE "vendors" SET ${sql.join(sets, sql`, `)} WHERE id = ${id} AND "tenantId" = ${tenantId}
      `);
    }
    return c.json((await loadVendors(tenantId, id))[0]);
  },
);

// ── Purchase Orders ────────────────────────────────────────────

/** Adds the vendor's name and one set of field names, whatever wrote the record. */
async function presentOrders<T extends { data: unknown }>(tenantId: string, orders: T[]): Promise<T[]> {
  if (!orders.length) return orders;
  const names = new Map((await loadVendors(tenantId)).map((v) => [v.id, v.data['name']]));
  return orders.map((o) => {
    const d = o.data as Row;
    return {
      ...o,
      data: {
        ...d,
        number: d['number'] ?? d['orderNumber'],
        vendor_name: names.get(String(d['vendor_id'])) ?? d['vendor_name'] ?? d['vendorName'],
        order_date: d['order_date'] ?? d['orderDate'],
        expected_date: d['expected_date'] ?? d['expectedDelivery'],
        total: d['total'] ?? d['amount'],
      },
    };
  });
}

purchasingRouter.get('/orders', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const status = c.req.query('status');
  const vendorId = c.req.query('vendorId');

  const conditions = [
    eq(schema.entityRecords.tenantId, tenantId),
    eq(schema.entityRecords.entityType, 'PurchaseOrder'),
    isNull(schema.entityRecords.deletedAt),
  ];

  if (status) {
    conditions.push(sql`${schema.entityRecords.data}->>'status' = ${status}`);
  }
  if (vendorId) {
    conditions.push(sql`${schema.entityRecords.data}->>'vendor_id' = ${vendorId}`);
  }

  const records = await db.query.entityRecords.findMany({
    where: and(...conditions),
    orderBy: [desc(schema.entityRecords.createdAt)],
  });

  return c.json(await presentOrders(tenantId, records));
});

purchasingRouter.get('/orders/:id', async (c) => {
  const id = c.req.param('id');
  const { db, tenantId } = c.get('tenantCtx');

  const record = await db.query.entityRecords.findFirst({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      eq(schema.entityRecords.entityType, 'PurchaseOrder'),
      eq(schema.entityRecords.id, id),
      isNull(schema.entityRecords.deletedAt),
    ),
  });

  if (!record) return c.json({ error: 'Purchase order not found' }, 404);
  return c.json((await presentOrders(tenantId, [record]))[0]);
});

purchasingRouter.post(
  '/orders',
  zValidator(
    'json',
    z.object({
      vendor_id: z.string().min(1),
      order_date: z.string().optional(),
      expected_date: z.string().optional(),
      items: z
        .array(
          z.object({
            description: z.string().min(1),
            quantity: z.number().positive(),
            unit_price: z.number().nonnegative(),
            product_id: z.string().optional(),
          }),
        )
        .optional()
        .default([]),
      total: z.number().nonnegative().optional(),
      notes: z.string().optional(),
    }),
  ),
  async (c) => {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    if (!(await loadVendors(tenantId, body.vendor_id)).length) return c.json({ error: 'Vendor not found' }, 400);

    const poNumber = `PO-${Date.now()}`;
    const total = body.total ?? body.items.reduce((sum, i) => sum + i.quantity * i.unit_price, 0);
    const data = { ...body, total, number: poNumber, status: 'draft' };

    const [record] = await db
      .insert(schema.entityRecords)
      .values({ tenantId, entityType: 'PurchaseOrder', data, createdBy: identityId })
      .returning();

    if (!record) return c.json({ error: 'Failed to create purchase order' }, 500);
    return c.json(record, 201);
  },
);

purchasingRouter.patch(
  '/orders/:id',
  zValidator(
    'json',
    z.object({
      status: z.enum(PO_STATUSES),
    }),
  ),
  async (c) => {
    const id = c.req.param('id');
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const { status: newStatus } = c.req.valid('json');

    const order = await db.query.entityRecords.findFirst({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'PurchaseOrder'),
        eq(schema.entityRecords.id, id),
        isNull(schema.entityRecords.deletedAt),
      ),
    });

    if (!order) return c.json({ error: 'Purchase order not found' }, 404);

    const currentStatus = ((order.data as Record<string, unknown>)['status'] ?? 'draft') as POStatus;
    const allowedTransitions = PO_TRANSITIONS[currentStatus] ?? [];

    if (!allowedTransitions.includes(newStatus)) {
      return c.json(
        { error: `Invalid transition from '${currentStatus}' to '${newStatus}'. Allowed: ${allowedTransitions.join(', ') || 'none'}` },
        422,
      );
    }

    const orderData = order.data as Record<string, unknown>;
    const poTotal = typeof orderData['total'] === 'number' ? orderData['total'] : undefined;

    // A running approval is decided by its approvers, not by this route.
    if (currentStatus === 'pending_approval') {
      const triggerId = await pendingTriggerFor(tenantId, id);
      if (triggerId && newStatus === 'approved') {
        return c.json({ error: 'This order is waiting for its approvers. Decide it on the Approvals page.' }, 409);
      }
      if (triggerId) {
        // Recalled or cancelled: a later decision must not change the order.
        await sharedDb.execute(sql`
          UPDATE "approvalTriggers" SET status = 'cancelled', "updatedAt" = now()
          WHERE "entityId"::text = ${id} AND "tenantId"::text = ${tenantId} AND status = 'pending'
        `);
      }
    }

    // When submitting for approval (draft → pending_approval), check if chain exists
    if (newStatus === 'pending_approval') {
      const approvalCheck = await checkApprovalRequired(db, tenantId, 'purchase_order', id, identityId, poTotal);
      if (approvalCheck.required) {
        // Approval chain found — status stays pending_approval and trigger is created
        const [updated] = await db
          .update(schema.entityRecords)
          .set({
            data: { ...orderData, status: 'pending_approval' },
            updatedAt: new Date(),
          })
          .where(eq(schema.entityRecords.id, id))
          .returning();
        return c.json({ status: 'pending_approval', approvalTriggerId: approvalCheck.required ? approvalCheck.triggerId : undefined, order: updated });
      }
      // No chain — allow direct transition
    }

    // When approving directly (no chain), check if chain exists first
    if (newStatus === 'approved' && currentStatus !== 'pending_approval') {
      const approvalCheck = await checkApprovalRequired(db, tenantId, 'purchase_order', id, identityId, poTotal);
      if (approvalCheck.required) {
        const [updated] = await db
          .update(schema.entityRecords)
          .set({
            data: { ...orderData, status: 'pending_approval' },
            updatedAt: new Date(),
          })
          .where(eq(schema.entityRecords.id, id))
          .returning();
        return c.json({ status: 'pending_approval', approvalTriggerId: approvalCheck.triggerId, order: updated });
      }
    }

    const [updated] = await db
      .update(schema.entityRecords)
      .set({
        data: { ...orderData, status: newStatus },
        updatedAt: new Date(),
      })
      .where(eq(schema.entityRecords.id, id))
      .returning();

    // Insert approval notification when PO is approved
    if (newStatus === 'approved') {
      const poNumber = String(orderData['number'] ?? id.slice(0, 8).toUpperCase());
      await db.insert(schema.entityRecords).values({
        tenantId,
        entityType: 'Notification',
        data: {
          type: 'success',
          title: 'Purchase order approved',
          body: `PO ${poNumber} has been approved.`,
          read: false,
        },
        createdBy: identityId,
      });
    }

    return c.json(updated);
  },
);
