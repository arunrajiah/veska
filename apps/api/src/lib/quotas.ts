// Sales quotas and attainment. A quota is a target per user (or 'team') for a month
// or a quarter. A quarter without its own quota uses the sum of its monthly quotas.

import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { forecastCategory, type DealLike } from './crm-intelligence.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

export const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2]|Q[1-4])$/;
export const TEAM = 'team';

export function monthsOf(period: string): string[] {
  const [year, part] = period.split('-') as [string, string];
  if (!part.startsWith('Q')) return [period];
  const first = (Number(part[1]) - 1) * 3 + 1;
  return [0, 1, 2].map((i) => `${year}-${String(first + i).padStart(2, '0')}`);
}

export interface Quota { ownerId: string; period: string; target: number; currency: string }
export type QuotaDeal = DealLike & { ownerId?: string | null; currency?: string | null };
/** Convert between currencies; null when no rate is known. */
export type Convert = (amount: number, from: string, to: string) => number | null;

export interface Attainment {
  ownerId: string;
  currency: string;
  target: number | null;
  won: number;
  commit: number; // open deals only
  bestCase: number; // open deals, includes commit
  pipeline: number; // all open deals that are not omitted
  attainment: number | null; // won / target
  projected: number; // won + commit
  gap: number | null; // still to win, never negative
  excluded: number; // deals left out because no exchange rate is set
}

/** Rates are stored as "1 base = rate target". */
export function converter(rates: Array<{ base: string; target: string; rate: number }>): Convert {
  const by = new Map<string, Map<string, number>>();
  for (const r of rates) {
    if (!(r.rate > 0)) continue;
    const m = by.get(r.base) ?? new Map<string, number>([[r.base, 1]]);
    if (!m.has(r.target)) m.set(r.target, r.rate); // rows arrive newest first
    by.set(r.base, m);
  }
  return (amount, from, to) => {
    if (from === to) return amount;
    for (const m of by.values()) {
      const f = m.get(from);
      const t = m.get(to);
      if (f && t) return (amount / f) * t;
    }
    return null;
  };
}

const month = (d: unknown) => (d instanceof Date ? d.toISOString() : typeof d === 'string' ? d : '').slice(0, 7);
const round = (n: number) => Math.round(n * 100) / 100;

export function computeAttainment(period: string, quotas: Quota[], deals: QuotaDeal[], convert: Convert, defaultCurrency = 'USD'): Attainment[] {
  const months = new Set(monthsOf(period));
  const inPeriod = deals.filter((d) => months.has(month(d.status === 'won' ? (d.closedAt ?? d.expectedCloseDate) : d.expectedCloseDate)) && d.status !== 'lost');

  const quotaFor = (ownerId: string): { target: number; currency: string } | null => {
    const own = quotas.filter((q) => q.ownerId === ownerId);
    const exact = own.find((q) => q.period === period);
    if (exact) return exact;
    const monthly = own.filter((q) => months.has(q.period));
    if (!monthly.length) return null;
    const currency = monthly[0]!.currency;
    let target = 0;
    for (const q of monthly) {
      const v = convert(q.target, q.currency, currency);
      if (v === null) return null;
      target += v;
    }
    return { target, currency };
  };

  const owners = new Set<string>([TEAM]);
  for (const q of quotas) if (q.period === period || months.has(q.period)) owners.add(q.ownerId);
  for (const d of inPeriod) if (d.ownerId) owners.add(d.ownerId);

  return [...owners].map((ownerId): Attainment => {
    const quota = quotaFor(ownerId);
    const currency = quota?.currency ?? defaultCurrency;
    const a = { won: 0, commit: 0, bestCase: 0, pipeline: 0, excluded: 0 };
    for (const d of inPeriod) {
      if (ownerId !== TEAM && d.ownerId !== ownerId) continue;
      const category = forecastCategory(d);
      if (d.status !== 'won' && category === 'omitted') continue;
      const v = convert(Number(d.value) || 0, d.currency ?? defaultCurrency, currency);
      if (v === null) { a.excluded++; continue; }
      if (d.status === 'won') { a.won += v; continue; }
      a.pipeline += v;
      if (category === 'commit') a.commit += v;
      if (category !== 'pipeline') a.bestCase += v;
    }
    const target = quota ? round(quota.target) : null;
    return {
      ownerId, currency, target, won: round(a.won), commit: round(a.commit), bestCase: round(a.bestCase), pipeline: round(a.pipeline),
      attainment: target ? Math.round((a.won / target) * 1000) / 1000 : null,
      projected: round(a.won + a.commit), gap: target === null ? null : round(Math.max(0, target - a.won)), excluded: a.excluded,
    };
  }).sort((x, y) => (x.ownerId === TEAM ? -1 : y.ownerId === TEAM ? 1 : (y.attainment ?? -1) - (x.attainment ?? -1) || y.won - x.won));
}

export async function loadAttainment(tenantId: string, period: string): Promise<Attainment[]> {
  const months = monthsOf(period);
  const from = `${months[0]!}-01`;
  const [quotas, deals, rates, settings] = await Promise.all([
    sharedDb.execute(sql`SELECT "ownerId", period, target::float AS target, currency FROM "crmQuotas"
      WHERE "tenantId" = ${tenantId} AND period IN (SELECT jsonb_array_elements_text(${JSON.stringify([period, ...months])}::jsonb))`),
    sharedDb.execute(sql`
      SELECT d.id, d."ownerId", d.value, d.currency, d.status, d."forecastCategory", d."expectedCloseDate", d."closedAt",
        COALESCE(d.probability, s.probability) AS probability
      FROM "crmDeals" d LEFT JOIN "dealStages" s ON s.id = d."stageId"
      WHERE d."tenantId" = ${tenantId} AND d.status <> 'lost'
        AND (CASE WHEN d.status = 'won' THEN COALESCE((d."closedAt" AT TIME ZONE 'UTC')::date, d."expectedCloseDate") ELSE d."expectedCloseDate" END) >= ${from}::date
        AND (CASE WHEN d.status = 'won' THEN COALESCE((d."closedAt" AT TIME ZONE 'UTC')::date, d."expectedCloseDate") ELSE d."expectedCloseDate" END) < ${from}::date + make_interval(months => ${months.length})`),
    sharedDb.execute(sql`SELECT "baseCurrency" AS base, "targetCurrency" AS target, rate::float AS rate FROM "exchangeRates"
      WHERE "tenantId" = ${tenantId} AND "effectiveDate" <= CURRENT_DATE ORDER BY "effectiveDate" DESC`),
    sharedDb.execute(sql`SELECT currency FROM "tenantSettings" WHERE "tenantId"::text = ${tenantId} LIMIT 1`),
  ]);
  return computeAttainment(
    period, rowsOf(quotas) as unknown as Quota[], rowsOf(deals) as unknown as QuotaDeal[],
    converter(rowsOf(rates) as unknown as Array<{ base: string; target: string; rate: number }>),
    String(rowsOf(settings)[0]?.['currency'] ?? 'USD'),
  );
}
