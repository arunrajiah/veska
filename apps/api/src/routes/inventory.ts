import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { eq, and, isNull, ilike, asc, desc, inArray, sql } from 'drizzle-orm';
import { schema } from '@veska/core';
import type { TenantContext } from '../middleware/tenant-context.js';

export const inventoryRouter = new Hono<{ Variables: TenantContext }>();

type Row = Record<string, unknown>;
type Db = TenantContext['tenantCtx']['db'];

// The catalog used to save products under a lower-case type; both are the same products.
const PRODUCT_TYPES = ['Product', 'product'];

/** Movements oldest first, because an adjustment replaces everything counted before it. */
function loadMovements(db: Db, tenantId: string, filter: { productId?: string; warehouseId?: string } = {}) {
  const conditions = [
    eq(schema.entityRecords.tenantId, tenantId),
    eq(schema.entityRecords.entityType, 'StockMovement'),
    isNull(schema.entityRecords.deletedAt),
  ];
  if (filter.productId) {
    conditions.push(sql`${schema.entityRecords.data}->>'product_id' = ${filter.productId}`);
  }
  if (filter.warehouseId) {
    conditions.push(sql`${schema.entityRecords.data}->>'warehouse_id' = ${filter.warehouseId}`);
  }
  return db.query.entityRecords.findMany({
    where: and(...conditions),
    orderBy: [asc(schema.entityRecords.createdAt)],
  });
}

function stockLevels(movements: Array<{ data: unknown; createdAt: Date }>) {
  const levels = new Map<
    string,
    { productId: string; warehouseId: string; quantity: number; productName: unknown; lastUpdated: Date }
  >();
  for (const m of movements) {
    const d = m.data as Row;
    const productId = String(d['product_id'] ?? '');
    const warehouseId = String(d['warehouse_id'] ?? '');
    if (!productId) continue;
    const key = `${productId}::${warehouseId}`;
    const level = levels.get(key) ?? {
      productId,
      warehouseId,
      quantity: 0,
      productName: d['product_name'],
      lastUpdated: m.createdAt,
    };
    const qty = Number(d['quantity']);
    if (d['type'] === 'adjustment') level.quantity = qty;
    else if (d['type'] === 'in') level.quantity += qty;
    else if (d['type'] === 'out') level.quantity -= qty;
    level.lastUpdated = m.createdAt;
    levels.set(key, level);
  }
  return [...levels.values()];
}

function sumBy(levels: ReturnType<typeof stockLevels>, key: 'productId' | 'warehouseId') {
  const totals = new Map<string, number>();
  for (const l of levels) totals.set(l[key], (totals.get(l[key]) ?? 0) + l.quantity);
  return totals;
}

function findProducts(db: Db, tenantId: string) {
  return db.query.entityRecords.findMany({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      inArray(schema.entityRecords.entityType, PRODUCT_TYPES),
      isNull(schema.entityRecords.deletedAt),
    ),
  });
}

function findWarehouses(db: Db, tenantId: string) {
  return db.query.entityRecords.findMany({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      eq(schema.entityRecords.entityType, 'Warehouse'),
      isNull(schema.entityRecords.deletedAt),
    ),
  });
}

const nameMap = (records: Array<{ id: string; data: unknown }>) =>
  new Map(records.map((r) => [r.id, (r.data as Row)['name']]));

/** Every product with its stock on hand, for totals elsewhere that must agree with the inventory screens. */
export async function productsWithStock(db: Db, tenantId: string) {
  const [records, movements] = await Promise.all([findProducts(db, tenantId), loadMovements(db, tenantId)]);
  const stock = sumBy(stockLevels(movements), 'productId');
  return records.map((record) => presentProduct(record, stock));
}

/** Totals for the dashboard. */
export async function inventoryTotals(db: Db, tenantId: string) {
  const products = await productsWithStock(db, tenantId);
  return {
    totalProducts: products.length,
    lowStockItems: products.filter((p) => {
      const reorder = (p.data as Row)['reorder_level'];
      return reorder != null && p.stock <= Number(reorder);
    }).length,
    totalInventoryValue: products.reduce((sum, p) => sum + p.stock * (Number(p.data.cost_price) || 0), 0),
  };
}

/** One set of field names, whichever screen saved the product, plus its stock on hand. */
function presentProduct<T extends { id: string; data: unknown }>(record: T, stock: Map<string, number>) {
  const d = record.data as Row;
  return {
    ...record,
    data: {
      ...d,
      unit_price: d['unit_price'] ?? d['basePrice'] ?? d['price'],
      cost_price: d['cost_price'] ?? d['cost'],
      unit_of_measure: d['unit_of_measure'] ?? d['unit'],
    },
    stock: stock.get(record.id) ?? 0,
  };
}

// ── Products ──────────────────────────────────────────────────

inventoryRouter.get('/products', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const category = c.req.query('category');
  const search = c.req.query('search');

  const conditions = [
    eq(schema.entityRecords.tenantId, tenantId),
    inArray(schema.entityRecords.entityType, PRODUCT_TYPES),
    isNull(schema.entityRecords.deletedAt),
  ];

  if (category) {
    conditions.push(sql`${schema.entityRecords.data}->>'category' = ${category}`);
  }
  if (search) {
    conditions.push(ilike(sql`${schema.entityRecords.data}->>'name'`, `%${search}%`));
  }

  const [records, movements] = await Promise.all([
    db.query.entityRecords.findMany({
      where: and(...conditions),
      orderBy: [desc(schema.entityRecords.createdAt)],
    }),
    loadMovements(db, tenantId),
  ]);

  const stock = sumBy(stockLevels(movements), 'productId');
  return c.json(records.map((record) => presentProduct(record, stock)));
});

inventoryRouter.get('/products/:id', async (c) => {
  const id = c.req.param('id');
  const { db, tenantId } = c.get('tenantCtx');

  const record = await db.query.entityRecords.findFirst({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      inArray(schema.entityRecords.entityType, PRODUCT_TYPES),
      eq(schema.entityRecords.id, id),
      isNull(schema.entityRecords.deletedAt),
    ),
  });

  if (!record) return c.json({ error: 'Product not found' }, 404);
  const stock = sumBy(stockLevels(await loadMovements(db, tenantId, { productId: id })), 'productId');
  return c.json(presentProduct(record, stock));
});

inventoryRouter.post(
  '/products',
  zValidator(
    'json',
    z.object({
      name: z.string().min(1),
      sku: z.string().min(1),
      description: z.string().optional(),
      category: z.string().optional(),
      unit_price: z.number().optional(),
      cost_price: z.number().optional(),
      unit_of_measure: z.enum(['each', 'kg', 'l', 'm', 'box', 'pack']).optional(),
      reorder_level: z.number().nonnegative().optional(),
      status: z.enum(['active', 'inactive']).optional().default('active'),
      notes: z.string().optional(),
      // Stock already on the shelf, recorded as the product's first movement.
      opening_stock: z.number().nonnegative().optional(),
      warehouse_id: z.string().optional(),
    }),
  ),
  async (c) => {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const { opening_stock: opening, warehouse_id: warehouseId, ...body } = c.req.valid('json');

    if (opening && !(await findWarehouses(db, tenantId)).some((w) => w.id === warehouseId)) {
      return c.json({ error: 'Choose the warehouse that holds the opening stock' }, 400);
    }

    const record = await db.transaction(async (tx) => {
      const [product] = await tx
        .insert(schema.entityRecords)
        .values({ tenantId, entityType: 'Product', data: body, createdBy: identityId })
        .returning();
      if (product && opening) {
        await tx.insert(schema.entityRecords).values({
          tenantId,
          entityType: 'StockMovement',
          data: {
            type: 'in',
            product_id: product.id,
            product_name: body.name,
            warehouse_id: warehouseId,
            quantity: opening,
            reference: 'Opening stock',
          },
          createdBy: identityId,
        });
      }
      return product;
    });

    if (!record) return c.json({ error: 'Failed to create product' }, 500);
    return c.json(record, 201);
  },
);

// Fields left out stay as they are; null clears an optional field.
inventoryRouter.patch(
  '/products/:id',
  zValidator(
    'json',
    z.object({
      name: z.string().min(1).optional(),
      sku: z.string().min(1).optional(),
      description: z.string().nullable().optional(),
      category: z.string().nullable().optional(),
      unit_price: z.number().nullable().optional(),
      cost_price: z.number().nullable().optional(),
      unit_of_measure: z.enum(['each', 'kg', 'l', 'm', 'box', 'pack']).optional(),
      reorder_level: z.number().nonnegative().nullable().optional(),
      status: z.enum(['active', 'inactive']).optional(),
      notes: z.string().nullable().optional(),
    }),
  ),
  async (c) => {
    const id = c.req.param('id');
    const { db, tenantId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    const product = await db.query.entityRecords.findFirst({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        inArray(schema.entityRecords.entityType, PRODUCT_TYPES),
        eq(schema.entityRecords.id, id),
        isNull(schema.entityRecords.deletedAt),
      ),
    });

    if (!product) return c.json({ error: 'Product not found' }, 404);

    const [updated] = await db
      .update(schema.entityRecords)
      .set({
        data: { ...(product.data as Record<string, unknown>), ...body },
        updatedAt: new Date(),
      })
      .where(eq(schema.entityRecords.id, id))
      .returning();

    return c.json(updated);
  },
);

// ── Warehouses ────────────────────────────────────────────────

inventoryRouter.get('/warehouses', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');

  const [records, movements] = await Promise.all([findWarehouses(db, tenantId), loadMovements(db, tenantId)]);
  const stock = sumBy(stockLevels(movements), 'warehouseId');
  return c.json(records.map((record) => ({ ...record, stock: stock.get(record.id) ?? 0 })));
});

inventoryRouter.get('/warehouses/:id', async (c) => {
  const id = c.req.param('id');
  const { db, tenantId } = c.get('tenantCtx');

  const record = await db.query.entityRecords.findFirst({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      eq(schema.entityRecords.entityType, 'Warehouse'),
      eq(schema.entityRecords.id, id),
      isNull(schema.entityRecords.deletedAt),
    ),
  });

  if (!record) return c.json({ error: 'Warehouse not found' }, 404);
  return c.json(record);
});

inventoryRouter.post(
  '/warehouses',
  zValidator(
    'json',
    z.object({
      name: z.string().min(1),
      location: z.string().optional(),
      capacity: z.number().nonnegative().optional(),
      manager: z.string().optional(),
      notes: z.string().optional(),
    }),
  ),
  async (c) => {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    const [record] = await db
      .insert(schema.entityRecords)
      .values({ tenantId, entityType: 'Warehouse', data: body, createdBy: identityId })
      .returning();

    if (!record) return c.json({ error: 'Failed to create warehouse' }, 500);
    return c.json(record, 201);
  },
);

// ── Stock levels (computed from movements) ────────────────────

inventoryRouter.get('/stock', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const productId = c.req.query('productId');
  const warehouseId = c.req.query('warehouseId');

  const [movements, products, warehouses] = await Promise.all([
    loadMovements(db, tenantId, { ...(productId && { productId }), ...(warehouseId && { warehouseId }) }),
    findProducts(db, tenantId),
    findWarehouses(db, tenantId),
  ]);
  const productById = new Map(products.map((p) => [p.id, p.data as Row]));
  const warehouseNames = nameMap(warehouses);

  return c.json(
    stockLevels(movements).map((level) => {
      const product = productById.get(level.productId);
      return {
        ...level,
        productName: product?.['name'] ?? level.productName ?? null,
        sku: product?.['sku'] ?? null,
        warehouseName: warehouseNames.get(level.warehouseId) ?? null,
        reorderLevel: product?.['reorder_level'] ?? null,
      };
    }),
  );
});

// ── Stock movements ───────────────────────────────────────────

inventoryRouter.get('/movements', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const productId = c.req.query('productId');
  const warehouseId = c.req.query('warehouseId');

  const [movements, products, warehouses] = await Promise.all([
    loadMovements(db, tenantId, { ...(productId && { productId }), ...(warehouseId && { warehouseId }) }),
    findProducts(db, tenantId),
    findWarehouses(db, tenantId),
  ]);
  const productNames = nameMap(products);
  const warehouseNames = nameMap(warehouses);

  // Newest first
  return c.json(
    movements.reverse().map((m) => {
      const d = m.data as Row;
      return {
        ...m,
        data: {
          ...d,
          product_name: productNames.get(String(d['product_id'])) ?? d['product_name'],
          warehouse_name: warehouseNames.get(String(d['warehouse_id'])),
        },
      };
    }),
  );
});

inventoryRouter.post(
  '/movements',
  zValidator(
    'json',
    z.object({
      type: z.enum(['in', 'out', 'adjustment']),
      product_id: z.string().min(1),
      warehouse_id: z.string().min(1),
      quantity: z.number(),
      reference: z.string().optional(),
      notes: z.string().optional(),
    }),
  ),
  async (c) => {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    const [products, warehouses] = await Promise.all([findProducts(db, tenantId), findWarehouses(db, tenantId)]);
    if (!products.some((p) => p.id === body.product_id)) return c.json({ error: 'Product not found' }, 400);
    if (!warehouses.some((w) => w.id === body.warehouse_id)) return c.json({ error: 'Warehouse not found' }, 400);
    if (body.type !== 'adjustment' && body.quantity <= 0) {
      return c.json({ error: 'Quantity must be more than zero' }, 400);
    }

    const [record] = await db
      .insert(schema.entityRecords)
      .values({ tenantId, entityType: 'StockMovement', data: body, createdBy: identityId })
      .returning();

    if (!record) return c.json({ error: 'Failed to record movement' }, 500);
    return c.json(record, 201);
  },
);
