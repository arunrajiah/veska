'use client';

import { useState } from 'react';
import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';

export interface DashboardAlerts {
  summary: string | null;
  items: Array<{ type: string; description: string; targetId: string | null }>;
  generatedAt: string | null;
}

const KINDS: Record<string, { label: string; href: string }> = {
  budget_overrun: { label: 'Over budget', href: '/dashboard/budgets' },
  sla_breach: { label: 'Late ticket', href: '/dashboard/service-desk' },
  overdue_invoice: { label: 'Overdue invoice', href: '/dashboard/finance/invoices' },
  expiring_contract: { label: 'Contract ending', href: '/dashboard/contracts' },
};

const SHORT = 5;

/** What the last anomaly scan found. Takes no space when there is nothing to report. */
export function AlertsPanel({ alerts, since }: { alerts: DashboardAlerts | null; since: (date: string) => string }) {
  const [showAll, setShowAll] = useState(false);

  if (!alerts) return <p className="text-xs text-red-500">Alerts could not be loaded.</p>;
  const { items, summary, generatedAt } = alerts;
  if (items.length === 0) return null;

  return (
    <section className="bg-white border border-amber-200 rounded-xl p-5">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <AlertTriangle size={15} className="text-amber-600" />
        <h2 className="text-sm font-semibold text-gray-900">Needs attention ({items.length})</h2>
        {generatedAt && (
          <span suppressHydrationWarning className="text-xs text-gray-400 ml-auto">
            Checked {since(generatedAt).toLowerCase()}
          </span>
        )}
      </div>
      {summary && <p className="text-sm text-gray-700 mb-3">{summary}</p>}
      <ul className="divide-y divide-gray-100">
        {(showAll ? items : items.slice(0, SHORT)).map((item, i) => {
          const kind = KINDS[item.type];
          const href = kind && (item.targetId ? `${kind.href}/${item.targetId}` : kind.href);
          const body = (
            <>
              <span className="text-xs font-medium text-amber-700 sm:w-32 flex-shrink-0">{kind?.label ?? 'Alert'}</span>
              <span className="text-sm text-gray-700 min-w-0 break-words">{item.description}</span>
            </>
          );
          const row = 'flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-3 py-2';
          return (
            <li key={`${item.type}-${item.targetId}-${i}`}>
              {href ? (
                <Link href={href as Parameters<typeof Link>[0]['href']} className={`${row} hover:bg-gray-50`}>
                  {body}
                </Link>
              ) : (
                <div className={row}>{body}</div>
              )}
            </li>
          );
        })}
      </ul>
      {items.length > SHORT && (
        <button
          type="button"
          onClick={() => setShowAll(!showAll)}
          className="mt-2 text-xs font-medium text-indigo-600 hover:text-indigo-700"
        >
          {showAll ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </section>
  );
}
