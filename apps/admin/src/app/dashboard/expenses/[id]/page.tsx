import Link from 'next/link';
import { load } from '../../hr/_data';
import type { Expense } from '../page.js';
import { ExpenseDetailClient } from './_components.js';

export default async function ExpenseDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { data: record, error, status } = await load<Expense>(`/expenses/${id}`);

  if (!record) {
    return (
      <div className="px-8 py-8 max-w-3xl">
        <p className="text-gray-500 text-sm">{status === 404 ? 'Expense not found.' : error}</p>
        <Link
          href="/dashboard/expenses"
          className="mt-4 inline-block text-sm text-gray-600 hover:text-gray-900"
        >
          ← Back to expenses
        </Link>
      </div>
    );
  }

  return <ExpenseDetailClient record={record} />;
}
