import Link from 'next/link';
import { apiFetch } from '@/lib/api.js';
import { formatCurrency } from '@/lib/currency.js';

interface Payslip {
  id: string;
  data: { employee_name?: string; gross_pay?: number; deductions?: number; net_pay?: number; period_start?: string; period_end?: string; status?: string; currency?: string };
}

export default async function PayslipsPage() {
  let payslips: Payslip[] = [];
  let failed = false;
  try {
    payslips = await apiFetch<Payslip[]>('/api/v1/payroll/payslips', '');
  } catch {
    failed = true;
  }

  return (
    <div className="px-4 sm:px-8 py-8 max-w-5xl">
      <h1 className="text-2xl font-semibold text-gray-900">Payslips</h1>
      <p className="text-sm text-gray-500 mt-0.5 mb-6">{payslips.length} {payslips.length === 1 ? 'payslip' : 'payslips'}</p>
      <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
        {payslips.length ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50 text-xs text-gray-500">
                <th className="text-left px-4 py-3 font-medium">Employee</th>
                <th className="text-left px-4 py-3 font-medium">Period</th>
                <th className="text-right px-4 py-3 font-medium">Gross</th>
                <th className="text-right px-4 py-3 font-medium">Deductions</th>
                <th className="text-right px-4 py-3 font-medium">Net</th>
                <th className="text-left px-4 py-3 font-medium">Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {payslips.map(({ id, data: d }) => {
                const money = (n?: number) => formatCurrency(n ?? 0, d.currency ?? 'USD');
                return (
                  <tr key={id} className="border-b border-gray-50 last:border-0">
                    <td className="px-4 py-3 font-medium text-gray-900">{d.employee_name}</td>
                    <td className="px-4 py-3 text-gray-600">{[d.period_start, d.period_end].filter(Boolean).map((v) => v!.slice(0, 10)).join(' to ')}</td>
                    <td className="px-4 py-3 text-right text-gray-600 tabular-nums">{money(d.gross_pay)}</td>
                    <td className="px-4 py-3 text-right text-gray-600 tabular-nums">{money(d.deductions)}</td>
                    <td className="px-4 py-3 text-right font-medium text-gray-900 tabular-nums">{money(d.net_pay)}</td>
                    <td className="px-4 py-3">
                      <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${d.status === 'paid' ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-600'}`}>{d.status === 'paid' ? 'Paid' : 'Draft'}</span>
                    </td>
                    <td className="px-4 py-3 text-right"><Link href={`/dashboard/payroll/payslips/${id}/print`} className="text-indigo-600 hover:underline">Print</Link></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : <p className="px-8 py-16 text-center text-sm text-gray-500">{failed ? 'The payslips could not be loaded.' : 'No payslips yet.'}</p>}
      </div>
    </div>
  );
}
