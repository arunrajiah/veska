import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { eq, and, isNull, desc, sql } from 'drizzle-orm';
import { schema } from '@veska/core';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';

export const grnRouter = new Hono<{ Variables: TenantContext }>();

const grnItemSchema = z.object({
  product_id: z.string().optional(),
  product_name: z.string().min(1),
  ordered_qty: z.number().nonnegative(),
  received_qty: z.number().nonnegative(),
  unit_cost: z.number().nonnegative().optional(),
});

const grnBodySchema = z.object({
  po_id: z.string().min(1),
  po_number: z.string().min(1),
  received_date: z.string().min(1),
  received_by: z.string().optional(),
  warehouse_id: z.string().optional(),
  warehouse_name: z.string().optional(),
  notes: z.string().optional(),
  items: z.array(grnItemSchema).min(1),
});

// GET /grn — list GRNs, optional ?poId= filter, newest first
grnRouter.get('/', async (c) => {
  try {
    const { db, tenantId } = c.get('tenantCtx');
    const poId = c.req.query('poId');

    const conditions = [
      eq(schema.entityRecords.tenantId, tenantId),
      eq(schema.entityRecords.entityType, 'GoodsReceivedNote'),
      isNull(schema.entityRecords.deletedAt),
    ];

    if (poId) {
      conditions.push(sql`${schema.entityRecords.data}->>'po_id' = ${poId}`);
    }

    const records = await db.query.entityRecords.findMany({
      where: and(...conditions),
      orderBy: [desc(schema.entityRecords.createdAt)],
    });

    return c.json(records);
  } catch (err) {
    return handleRouteError(c, err, 'GET /grn');
  }
});

// GET /grn/:id
grnRouter.get('/:id', async (c) => {
  try {
    const id = c.req.param('id');
    const { db, tenantId } = c.get('tenantCtx');

    const record = await db.query.entityRecords.findFirst({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'GoodsReceivedNote'),
        eq(schema.entityRecords.id, id),
        isNull(schema.entityRecords.deletedAt),
      ),
    });

    if (!record) return c.json({ error: 'Goods received note not found' }, 404);
    return c.json(record);
  } catch (err) {
    return handleRouteError(c, err, 'GET /grn/:id');
  }
});

// POST /grn: record goods received against a purchase order, add them to stock and move
// the order on to partial_received or received.
grnRouter.post('/', zValidator('json', grnBodySchema), async (c) => {
  try {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const body = c.req.valid('json');
    if (!body.items.some((i) => i.received_qty > 0)) {
      return c.json({ error: 'Enter a received quantity for at least one item' }, 400);
    }

    type Row = Record<string, unknown>;
    const outcome = await db.transaction(async (tx) => {
      // Lock the order so two receipts at once cannot both work from the old totals.
      const found = (await tx.execute(sql`
        SELECT id, data FROM "entityRecords"
        WHERE id::text = ${body.po_id} AND "tenantId"::text = ${tenantId}
          AND "entityType" = 'PurchaseOrder' AND "deletedAt" IS NULL
        FOR UPDATE
      `)) as unknown as Array<{ id: string; data: Row }>;
      const order = found[0];
      if (!order) return { error: 'Purchase order not found', status: 404 as const };
      const poStatus = String(order.data['status'] ?? 'draft');
      if (!['approved', 'ordered', 'partial_received'].includes(poStatus)) {
        return {
          error: `Goods cannot be received while the order is ${poStatus.replace(/_/g, ' ')}`,
          status: 422 as const,
        };
      }

      const vendorId = String(order.data['vendor_id'] ?? '');
      const vendor = (await tx.execute(sql`
        SELECT name FROM "vendors" WHERE id = ${vendorId} AND "tenantId" = ${tenantId}
        UNION ALL
        SELECT data->>'name' FROM "entityRecords"
        WHERE id::text = ${vendorId} AND "tenantId"::text = ${tenantId} AND "entityType" = 'Vendor'
      `)) as unknown as Array<{ name: string }>;

      const [record] = await tx
        .insert(schema.entityRecords)
        .values({
          tenantId,
          entityType: 'GoodsReceivedNote',
          data: {
            ...body,
            vendor_id: vendorId,
            vendor_name: vendor[0]?.name ?? order.data['vendorName'] ?? null,
            status: 'posted',
          },
          createdBy: identityId,
        })
        .returning();
      if (!record) return { error: 'Failed to create goods received note', status: 500 as const };
      const number = `GRN-${record.id.slice(0, 8).toUpperCase()}`;
      const [posted] = await tx
        .update(schema.entityRecords)
        .set({ data: { ...(record.data as Row), number } })
        .where(eq(schema.entityRecords.id, record.id))
        .returning();

      // Lines without a product (services, one-off purchases) are not stock.
      for (const item of body.items) {
        if (item.received_qty <= 0 || !item.product_id) continue;
        await tx.insert(schema.entityRecords).values({
          tenantId,
          entityType: 'StockMovement',
          data: {
            product_id: item.product_id,
            product_name: item.product_name,
            warehouse_id: body.warehouse_id ?? 'default',
            type: 'in',
            quantity: item.received_qty,
            reference: number,
            notes: `Received via PO ${body.po_number}`,
          },
          createdBy: identityId,
        });
      }

      // The order is complete when every line has arrived, counting earlier receipts too.
      const receipts = await tx.query.entityRecords.findMany({
        where: and(
          eq(schema.entityRecords.tenantId, tenantId),
          eq(schema.entityRecords.entityType, 'GoodsReceivedNote'),
          isNull(schema.entityRecords.deletedAt),
          sql`${schema.entityRecords.data}->>'po_id' = ${body.po_id}`,
        ),
      });
      const received = new Map<string, number>();
      for (const r of receipts) {
        for (const i of ((r.data as Row)['items'] ?? []) as Row[]) {
          const key = String(i['product_name']);
          received.set(key, (received.get(key) ?? 0) + Number(i['received_qty'] ?? 0));
        }
      }
      const ordered = new Map<string, number>();
      for (const i of (order.data['items'] ?? []) as Row[]) {
        const key = String(i['description']);
        ordered.set(key, (ordered.get(key) ?? 0) + Number(i['quantity'] ?? 0));
      }
      const complete = [...ordered].every(([key, qty]) => (received.get(key) ?? 0) >= qty);
      await tx
        .update(schema.entityRecords)
        .set({
          data: { ...order.data, status: complete ? 'received' : 'partial_received' },
          updatedAt: new Date(),
        })
        .where(eq(schema.entityRecords.id, order.id));
      return { posted };
    });

    if ('error' in outcome) return c.json({ error: outcome.error }, outcome.status);
    return c.json(outcome.posted, 201);
  } catch (err) {
    return handleRouteError(c, err, 'POST /grn');
  }
});

// DELETE /grn/:id — only if status is draft
grnRouter.delete('/:id', async (c) => {
  try {
    const id = c.req.param('id');
    const { db, tenantId } = c.get('tenantCtx');

    const record = await db.query.entityRecords.findFirst({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'GoodsReceivedNote'),
        eq(schema.entityRecords.id, id),
        isNull(schema.entityRecords.deletedAt),
      ),
    });

    if (!record) return c.json({ error: 'Goods received note not found' }, 404);

    const status = ((record.data as Record<string, unknown>)['status'] ?? 'draft') as string;
    if (status !== 'draft') {
      return c.json({ error: 'Only draft GRNs can be deleted' }, 422);
    }

    await db
      .update(schema.entityRecords)
      .set({ deletedAt: new Date() })
      .where(eq(schema.entityRecords.id, id));

    return c.json({ success: true });
  } catch (err) {
    return handleRouteError(c, err, 'DELETE /grn/:id');
  }
});
