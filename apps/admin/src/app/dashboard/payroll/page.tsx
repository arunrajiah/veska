'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  DollarSign,
  Users,
  Calendar,
  Clock,
  Play,
  Eye,
  FileText,
  ChevronRight,
} from 'lucide-react';
import { callApi, messageOf } from '../service-desk/_api';
import { totalsByCurrency } from '../hr/_fields';
import { StatusBadge, day, money, type PayrollRun } from './_run';

export default function PayrollPage() {
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const t = useTranslations('payroll');

  useEffect(() => {
    callApi<PayrollRun[]>('/payroll-runs')
      .then(setRuns)
      .catch((err) => setError(messageOf(err)))
      .finally(() => setLoading(false));
  }, []);

  const live = runs.filter((r) => r.status !== 'cancelled');
  const lastRun = live.reduce<PayrollRun | undefined>(
    (last, r) => (!last || r.periodEnd > last.periodEnd ? r : last),
    undefined,
  );
  const openRuns = live.filter((r) => r.status !== 'paid').length;
  const year = String(new Date().getFullYear());
  const paidThisYear = live.filter((r) => r.status === 'paid' && r.periodEnd.startsWith(year));

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">{t('title')}</h1>
          <p className="text-sm text-gray-500 mt-0.5">Manage pay runs and payslips</p>
        </div>
        <Link
          href="/dashboard/payroll/runs/new"
          className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 transition-colors"
        >
          <Play size={14} />
          {t('runPayroll')}
        </Link>
      </div>

      {/* Summary cards */}
      <div
        role="region"
        aria-label="Payroll summary"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
      >
        <div className="bg-white rounded-xl border border-gray-200 p-5 flex items-start gap-4">
          <div className="p-2 bg-indigo-50 rounded-lg">
            <Users size={20} className="text-indigo-600" />
          </div>
          <div>
            <p className="text-sm text-gray-500">{t('totalHeadcount')}</p>
            <p className="text-2xl font-semibold text-gray-900 mt-0.5">
              {lastRun?.employeeCount ?? '-'}
            </p>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-5 flex items-start gap-4">
          <div className="p-2 bg-green-50 rounded-lg">
            <Calendar size={20} className="text-green-600" />
          </div>
          <div>
            <p className="text-sm text-gray-500">{t('lastRun')}</p>
            <p className="text-lg font-semibold text-gray-900 mt-0.5">
              {lastRun ? day(lastRun.periodEnd) : '-'}
            </p>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-5 flex items-start gap-4">
          <div className="p-2 bg-blue-50 rounded-lg">
            <Clock size={20} className="text-blue-600" />
          </div>
          <div>
            <p className="text-sm text-gray-500">Not paid yet</p>
            <p className="text-lg font-semibold text-gray-900 mt-0.5">
              {openRuns} {openRuns === 1 ? 'run' : 'runs'}
            </p>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-5 flex items-start gap-4">
          <div className="p-2 bg-amber-50 rounded-lg">
            <DollarSign size={20} className="text-amber-600" />
          </div>
          <div>
            <p className="text-sm text-gray-500">Gross pay in {year}</p>
            <p className="text-lg font-semibold text-gray-900 mt-0.5">
              {paidThisYear.length
                ? totalsByCurrency(
                    paidThisYear.map((r) => ({
                      amount: Number(r.totalGross),
                      currency: r.currency,
                    })),
                    'USD',
                  )
                : '-'}
            </p>
          </div>
        </div>
      </div>

      {/* Recent payroll runs */}
      <div className="bg-white rounded-xl border border-gray-200">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <h2 className="text-sm font-semibold text-gray-900">{t('payrollRuns')}</h2>
          <Link
            href="/dashboard/payroll/runs"
            className="text-xs text-indigo-600 hover:text-indigo-700 font-medium"
          >
            View all
          </Link>
        </div>

        {loading ? (
          <div className="p-8 text-center text-sm text-gray-400">Loading payroll runs…</div>
        ) : error ? (
          <div role="alert" className="p-8 text-center text-sm text-red-600">
            {error}
          </div>
        ) : runs.length === 0 ? (
          <div className="p-8 text-center">
            <DollarSign size={32} className="mx-auto text-gray-300 mb-2" />
            <p className="text-sm text-gray-500 font-medium">No payroll runs yet</p>
            <p className="text-xs text-gray-400 mt-1">Start your first pay run to see it here.</p>
            <Link
              href="/dashboard/payroll/runs/new"
              className="mt-4 inline-flex items-center gap-1 text-sm text-indigo-600 hover:text-indigo-700 font-medium"
            >
              <Play size={13} /> Run Payroll
            </Link>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-500 border-b border-gray-100 bg-gray-50">
                  <th scope="col" className="text-left px-5 py-3 font-medium">
                    Period
                  </th>
                  <th scope="col" className="text-left px-5 py-3 font-medium">
                    Status
                  </th>
                  <th scope="col" className="text-left px-5 py-3 font-medium">
                    Employee Count
                  </th>
                  <th scope="col" className="text-right px-5 py-3 font-medium">
                    Net Pay
                  </th>
                  <th scope="col" className="text-right px-5 py-3 font-medium">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {runs.slice(0, 8).map((run) => (
                  <tr key={run.id} className="hover:bg-gray-50 transition-colors">
                    <td className="px-5 py-3 font-medium text-gray-900">
                      {run.name}
                      <span className="block text-xs font-normal text-gray-500">
                        {day(run.periodStart)} to {day(run.periodEnd)}
                      </span>
                    </td>
                    <td className="px-5 py-3">
                      <StatusBadge status={run.status} />
                    </td>
                    <td className="px-5 py-3 text-gray-600">{run.employeeCount}</td>
                    <td className="px-5 py-3 text-right font-medium text-gray-900">
                      {money(run.totalNet, run.currency)}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <Link
                        href={`/dashboard/payroll/runs/${run.id}`}
                        className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-700 font-medium"
                      >
                        <Eye size={13} /> View
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Quick links */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {[
          {
            href: '/dashboard/payroll/runs',
            icon: Play,
            label: t('payrollRuns'),
            desc: 'Manage and process pay runs',
          },
          {
            href: '/dashboard/payroll/payslips',
            icon: FileText,
            label: t('payslips'),
            desc: 'View and download payslips',
          },
        ].map((link) => (
          <Link
            key={link.href}
            href={link.href as any}
            className="bg-white rounded-xl border border-gray-200 p-5 flex items-center justify-between hover:border-indigo-200 hover:bg-indigo-50/30 transition-colors group"
          >
            <div className="flex items-center gap-3">
              <div className="p-2 bg-indigo-50 rounded-lg group-hover:bg-indigo-100 transition-colors">
                <link.icon size={18} className="text-indigo-600" />
              </div>
              <div>
                <p className="text-sm font-medium text-gray-900">{link.label}</p>
                <p className="text-xs text-gray-500 mt-0.5">{link.desc}</p>
              </div>
            </div>
            <ChevronRight
              size={16}
              className="text-gray-400 group-hover:text-indigo-500 transition-colors"
            />
          </Link>
        ))}
      </div>
    </div>
  );
}
