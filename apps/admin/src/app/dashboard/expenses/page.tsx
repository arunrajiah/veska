import { companyCurrency, load } from '../hr/_data';
import { ExpensesClient } from './_components.js';

export interface Expense {
  id: string;
  entityType?: string;
  data: {
    // Older records carry the camelCase names
    title?: string;
    description?: string;
    employee_name?: string;
    employee_id?: string;
    employeeName?: string;
    amount?: number;
    currency?: string;
    category?: string;
    status?: string;
    receipt_url?: string;
    notes?: string;
    date?: string;
  };
  createdAt: string;
  updatedAt?: string;
}

export default async function ExpensesPage() {
  const [{ data, error }, currency] = await Promise.all([
    load<Expense[]>('/expenses'),
    companyCurrency(),
  ]);
  return <ExpensesClient expenses={data ?? []} error={error} currency={currency} />;
}
