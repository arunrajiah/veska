'use client';

import { useState } from 'react';
import { Play } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';
import { errorOf, type RunResult, type SavedReport } from '../_shared';

// ──────────────────────────────────────────────
// Run Results
// ──────────────────────────────────────────────
function RunResultsPanel({ results }: { results: RunResult }) {
  const { rows, summary } = results;

  if (!rows || rows.length === 0) {
    return (
      <div className="bg-gray-50 border border-gray-200 rounded-xl p-6 text-center">
        <p className="text-sm text-gray-500">Report ran successfully but returned no rows.</p>
      </div>
    );
  }

  const columns = Object.keys(rows[0] ?? {});

  return (
    <div className="space-y-4">
      {summary && Object.keys(summary).length > 0 && (
        <div className="flex flex-wrap gap-3">
          {Object.entries(summary).map(([k, v]) => (
            <div key={k} className="bg-indigo-50 border border-indigo-100 rounded-lg px-4 py-2">
              <p className="text-xs text-indigo-500 uppercase tracking-wide">{k}</p>
              <p className="text-sm font-semibold text-indigo-900">{String(v)}</p>
            </div>
          ))}
        </div>
      )}
      <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-100">
          <span className="text-xs font-medium text-gray-600">
            {rows.length} row{rows.length !== 1 ? 's' : ''}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-100">
                {columns.map((col) => (
                  <th
                    key={col}
                    className="text-left px-4 py-2.5 text-xs font-medium text-gray-500 whitespace-nowrap"
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50">
                  {columns.map((col) => (
                    <td
                      key={col}
                      className="px-4 py-2.5 text-gray-700 whitespace-nowrap font-mono text-xs"
                    >
                      {row[col] === null || row[col] === undefined ? (
                        <span className="text-gray-300">-</span>
                      ) : (
                        String(row[col])
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────
// Report Detail Client
// ──────────────────────────────────────────────
export function ReportDetailClient({ report }: { report: SavedReport }) {
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState('');
  const [runResults, setRunResults] = useState<RunResult | null>(null);

  async function handleRun() {
    setRunning(true);
    setRunError('');
    setRunResults(null);
    try {
      const res = await apiRequest(`/reports/saved/${report.id}/run`, { method: 'POST' });
      if (!res.ok) {
        setRunError(await errorOf(res));
        return;
      }
      const data = (await res.json()) as RunResult;
      setRunResults(data);
    } catch {
      setRunError('Failed to run report');
    } finally {
      setRunning(false);
    }
  }

  const config = report.config;

  return (
    <div className="px-8 py-8 max-w-4xl space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">{report.name}</h1>
          {report.description && <p className="text-sm text-gray-500 mt-1">{report.description}</p>}
        </div>
        <button
          onClick={() => void handleRun()}
          disabled={running}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 transition-colors disabled:opacity-50"
        >
          <Play size={14} />
          {running ? 'Running…' : 'Run Report'}
        </button>
      </div>

      {/* Config card */}
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <h2 className="text-sm font-semibold text-gray-900 mb-4">Configuration</h2>
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <p className="text-xs text-gray-500 mb-1">Entity type</p>
            <span className="inline-block px-2 py-0.5 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700">
              {report.config.entityType}
            </span>
          </div>
          {report.createdAt && (
            <div>
              <p className="text-xs text-gray-500 mb-1">Created</p>
              <p className="text-gray-700">
                {new Date(report.createdAt).toLocaleDateString('en-US', {
                  month: 'long',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </p>
            </div>
          )}
          {config?.groupBy && (
            <div>
              <p className="text-xs text-gray-500 mb-1">Group by</p>
              <p className="text-gray-700 font-mono text-xs">{config.groupBy}</p>
            </div>
          )}
          {config?.dateRange?.field && (
            <div>
              <p className="text-xs text-gray-500 mb-1">Date range</p>
              <p className="text-gray-700 text-xs font-mono">
                {config.dateRange.field}: {config.dateRange.from || 'any'} to{' '}
                {config.dateRange.to || 'any'}
              </p>
            </div>
          )}
        </div>

        {config.fields && config.fields.length > 0 && !config.groupBy && (
          <div className="mt-4">
            <p className="text-xs text-gray-500 mb-2">Fields</p>
            <p className="text-gray-700 font-mono text-xs">{config.fields.join(', ')}</p>
          </div>
        )}

        {config?.metrics && config.metrics.length > 0 && (
          <div className="mt-4">
            <p className="text-xs text-gray-500 mb-2">Metrics</p>
            <div className="flex flex-wrap gap-2">
              {config.metrics.map((m, i) => (
                <span
                  key={i}
                  className="px-2.5 py-1 rounded-lg bg-gray-100 text-xs text-gray-700 font-mono"
                >
                  {m.aggregation}({m.field}){m.label ? ` as ${m.label}` : ''}
                </span>
              ))}
            </div>
          </div>
        )}

        {config?.filters && config.filters.length > 0 && (
          <div className="mt-4">
            <p className="text-xs text-gray-500 mb-2">Filters</p>
            <div className="flex flex-wrap gap-2">
              {config.filters.map((f, i) => (
                <span
                  key={i}
                  className="px-2.5 py-1 rounded-lg bg-amber-50 text-xs text-amber-700 font-mono"
                >
                  {f.field} {f.operator} {f.value}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Run error */}
      {runError && (
        <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {runError}
        </div>
      )}

      {/* Run results */}
      {runResults && (
        <div>
          <h2 className="text-sm font-semibold text-gray-900 mb-3">Results</h2>
          <RunResultsPanel results={runResults} />
        </div>
      )}
    </div>
  );
}
