import { apiFetch } from '@/lib/api.js';
import { PrintButton } from './_print-button.js';

// ── Types ─────────────────────────────────────────────────────
interface PayrollData {
  employee_name?: string;
  gross_pay?: number;
  net_pay?: number;
  deductions?: number;
  period_start?: string;
  period_end?: string;
  status?: 'draft' | 'paid';
  currency?: string;
}

interface PayrollRecord {
  id: string;
  data: PayrollData;
  company?: string | null;
  createdAt: string;
  updatedAt?: string;
}

// ── Helpers ───────────────────────────────────────────────────
function fmt(value: number | undefined | null, currency = 'USD'): string {
  if (value == null || isNaN(value)) return '$0.00';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(value);
}

// ── Page ──────────────────────────────────────────────────────
export default async function PayslipPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const tenantId = process.env.VESKA_TENANT_ID ?? 'demo-tenant';

  let payslip: PayrollRecord | null = null;
  try {
    payslip = await apiFetch<PayrollRecord>(`/api/v1/payroll/payslips/${id}`, tenantId);
  } catch {
    payslip = null;
  }

  if (!payslip) {
    return (
      <div style={{ padding: '2rem', fontFamily: 'sans-serif', color: '#374151' }}>
        Payslip not found.
      </div>
    );
  }

  const d = payslip.data;
  const currency = d.currency ?? 'USD';
  const totalDeductions = d.deductions ?? 0;
  const period = [d.period_start, d.period_end].filter(Boolean).map((v) => v!.slice(0, 10)).join(' to ') || payslip.createdAt.slice(0, 7);
  const status = (d.status ?? 'draft').toUpperCase();

  return (
    <>
      <style>{`
        body {
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          font-size: 14px;
          color: #111827;
          background: #f9fafb;
          padding: 2rem;
        }
        .page {
          max-width: 800px;
          margin: 0 auto;
          background: #fff;
          border: 1px solid #e5e7eb;
          border-radius: 12px;
          padding: 48px;
        }
        .slip-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 32px; }
        .company-name { font-size: 16px; font-weight: 700; margin-top: 8px; }
        .company-sub { font-size: 12px; color: #6b7280; }
        .slip-meta { text-align: right; }
        .slip-meta h1 { font-size: 24px; font-weight: 800; color: #111827; }
        .slip-meta .slip-period { font-size: 14px; color: #6b7280; margin-top: 4px; }
        .status-badge {
          display: inline-block; margin-top: 8px;
          padding: 2px 10px; border-radius: 999px;
          font-size: 11px; font-weight: 600;
          background: #f3f4f6; color: #374151;
        }
        .employee-section {
          background: #f9fafb; border-radius: 8px;
          padding: 20px 24px; margin-bottom: 28px;
          display: flex; justify-content: space-between; align-items: flex-start;
        }
        .emp-block .e-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #9ca3af; margin-bottom: 4px; }
        .emp-block .e-value { font-size: 15px; font-weight: 600; }
        .emp-block .e-sub { font-size: 12px; color: #6b7280; margin-top: 2px; }
        .summary-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-bottom: 28px; }
        .summary-card { padding: 16px 20px; background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; }
        .summary-card .s-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #9ca3af; margin-bottom: 4px; }
        .summary-card .s-value { font-size: 20px; font-weight: 700; color: #111827; }
        .summary-card.highlight { background: #111827; border-color: #111827; }
        .summary-card.highlight .s-label { color: #9ca3af; }
        .summary-card.highlight .s-value { color: #fff; }
        .section-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #6b7280; margin-bottom: 12px; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 28px; }
        thead tr { border-bottom: 2px solid #111827; }
        th { padding: 8px 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #6b7280; text-align: left; }
        th:last-child { text-align: right; }
        tbody tr { border-bottom: 1px solid #f3f4f6; }
        td { padding: 10px 12px; font-size: 14px; color: #374151; }
        td:last-child { text-align: right; font-weight: 500; }
        tfoot td { padding: 10px 12px; font-weight: 700; font-size: 14px; border-top: 2px solid #111827; }
        tfoot td:last-child { text-align: right; }
        .net-pay-row {
          display: flex; justify-content: space-between; align-items: center;
          padding: 20px 24px; background: #111827; border-radius: 10px;
          margin-bottom: 28px;
        }
        .net-pay-row .np-label { font-size: 14px; font-weight: 600; color: #9ca3af; }
        .net-pay-row .np-value { font-size: 24px; font-weight: 800; color: #fff; }
        .slip-footer { margin-top: 32px; padding-top: 20px; border-top: 1px solid #e5e7eb; display: flex; justify-content: space-between; }
        .slip-footer span { font-size: 12px; color: #9ca3af; }
        .print-actions { max-width: 800px; margin: 0 auto 16px; display: flex; justify-content: flex-end; gap: 12px; }

        @media print {
          .no-print { display: none !important; }
          body { background: white !important; padding: 0; }
          .page { border: none; border-radius: 0; padding: 32px; max-width: 100%; }
          @page { margin: 1cm; }
        }
      `}</style>

      <div className="no-print print-actions">
        <PrintButton />
      </div>

      <div className="page">
        {/* Header */}
        <div className="slip-header">
          <div>
            <div className="company-name">{payslip.company}</div>
          </div>
          <div className="slip-meta">
            <h1>PAYSLIP</h1>
            <div className="slip-period">Period: {period}</div>
            <span className="status-badge">{status}</span>
          </div>
        </div>

        {/* Employee info */}
        <div className="employee-section">
          <div className="emp-block">
            <div className="e-label">Employee</div>
            <div className="e-value">{d.employee_name ?? 'Unknown employee'}</div>
          </div>
        </div>

        {/* Summary cards */}
        <div className="summary-grid">
          <div className="summary-card">
            <div className="s-label">Gross Pay</div>
            <div className="s-value">{fmt(d.gross_pay, currency)}</div>
          </div>
          <div className="summary-card">
            <div className="s-label">Total Deductions</div>
            <div className="s-value">{fmt(totalDeductions, currency)}</div>
          </div>
          <div className="summary-card highlight">
            <div className="s-label">Net Pay</div>
            <div className="s-value">{fmt(d.net_pay, currency)}</div>
          </div>
        </div>

        {/* Net pay highlight */}
        <div className="net-pay-row">
          <span className="np-label">Net Pay: {period}</span>
          <span className="np-value">{fmt(d.net_pay, currency)}</span>
        </div>

        {/* Footer */}
        <div className="slip-footer">
          <span>This is a computer-generated payslip and does not require a signature.</span>
          <span>Payslip ID: {payslip.id.slice(0, 8).toUpperCase()}</span>
        </div>
      </div>
    </>
  );
}
