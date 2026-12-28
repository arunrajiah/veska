import { today } from '../../inventory/_shared.js';

export interface OrderRecord {
  id: string;
  data: {
    number?: string;
    customer_name?: string;
    status?: string;
    items?: Array<{
      product_id?: string;
      description?: string;
      quantity?: number;
      unit_price?: number;
    }>;
    total?: number;
    shipping_address?: string;
    order_date?: string;
    delivery_date?: string;
  };
  createdAt: string;
}

/** Value of this month's orders, leaving out drafts and cancelled ones. */
export function orderedThisMonth(orders: OrderRecord[]): number {
  const month = today().slice(0, 7);
  return orders
    .filter(
      (o) =>
        !['draft', 'cancelled'].includes(o.data.status ?? 'draft') &&
        (o.data.order_date ?? o.createdAt).startsWith(month),
    )
    .reduce((sum, o) => sum + Number(o.data.total ?? 0), 0);
}
