import { StatusClient } from './_components.js';

const API_BASE = process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export interface HealthData {
  status: string;
  services?: {
    database?: { status: string; latencyMs?: number };
    redis?: { status: string; latencyMs?: number };
    api?: { status: string; uptimeSeconds?: number };
  };
  timestamp?: string;
}

export interface MetricsData {
  entities?: Record<string, number>;
  activity?: {
    last24h?: number;
    last7d?: number;
    last30d?: number;
  };
  tenants?: number;
  uptime?: { human: string };
}

async function fetchHealth(): Promise<HealthData> {
  try {
    const res = await fetch(`${API_BASE}/health`, { cache: 'no-store' });
    // A 503 still carries the state of each service.
    return (await res.json()) as HealthData;
  } catch {
    return { status: 'error' };
  }
}

async function fetchMetrics(): Promise<MetricsData | null> {
  try {
    const res = await fetch(`${API_BASE}/health/metrics`, { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as MetricsData;
  } catch {
    return null;
  }
}

export default async function StatusPage() {
  const [health, metrics] = await Promise.all([fetchHealth(), fetchMetrics()]);

  return (
    <div className="px-8 py-8 max-w-5xl">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-gray-900">System Status</h1>
        <p className="text-sm text-gray-500 mt-0.5">
          Health and record counts for this Veska installation
        </p>
      </div>

      <StatusClient health={health} metrics={metrics} />
    </div>
  );
}
