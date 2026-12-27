// CRM intelligence engine: pure, deterministic functions with no I/O so they
// run identically in the API, workers and tests. Every score comes with the
// factors that produced it, so users (and the AI agent) can explain it.

const DAY = 86_400_000;

// ── Types ─────────────────────────────────────────────────────

export interface ContactLike {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  company?: string | null;
  title?: string | null;
  tags?: unknown;
  notes?: string | null;
  ownerId?: string | null;
  source?: string | null;
  createdAt?: string | Date | null;
  [key: string]: unknown;
}

export interface ActivityLike {
  type: string;
  createdAt: string | Date;
  completedAt?: string | Date | null;
  dueAt?: string | Date | null;
  contactId?: string | null;
  dealId?: string | null;
}

export interface DealLike {
  id: string;
  title?: string;
  value: number | string;
  status: string; // open | won | lost
  stageId?: string | null;
  contactId?: string | null;
  expectedCloseDate?: string | Date | null;
  stageChangedAt?: string | Date | null;
  closedAt?: string | Date | null;
  createdAt?: string | Date | null;
  probability?: number | null; // from the deal's stage, 0-100
  forecastCategory?: string | null; // rep's own call; null = derived from probability
}

export interface Factor {
  label: string;
  points: number;
}

const toTime = (d: string | Date | null | undefined): number | null => {
  if (d == null) return null;
  const t = d instanceof Date ? d.getTime() : Date.parse(d);
  return Number.isNaN(t) ? null : t;
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// ── Lead scoring ──────────────────────────────────────────────

export const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'live.com',
  'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com',
  'yandex.com', 'zoho.com', 'qq.com', '163.com', 'rediffmail.com',
]);

const SENIORITY: Array<[RegExp, number, string]> = [
  [/\b(ceo|cto|cfo|coo|cmo|cio|chief|founder|co-founder|owner|president|partner|principal)\b/i, 20, 'Decision maker title'],
  [/\b(vp|vice president|head of|director|gm|general manager)\b/i, 14, 'Senior title'],
  [/\b(manager|lead|supervisor)\b/i, 8, 'Manager title'],
];

const SOURCE_POINTS: Record<string, number> = {
  referral: 12, demo_request: 12, web_form: 8, inbound: 8, event: 6, partner: 8,
  whatsapp: 6, email: 4, import: 0, cold: 0,
};

export interface ScoreResult {
  score: number;
  grade: 'A' | 'B' | 'C' | 'D';
  factors: Factor[];
}

export function gradeFor(score: number): ScoreResult['grade'] {
  if (score >= 75) return 'A';
  if (score >= 50) return 'B';
  if (score >= 25) return 'C';
  return 'D';
}

/**
 * Explainable 0-100 score blending fit (who they are) and engagement (what
 * they do). Weights are intentionally simple so a business owner can reason
 * about them; tenants can layer custom rules on top via workflows.
 */
export function scoreContact(
  contact: ContactLike,
  activities: ActivityLike[] = [],
  deals: DealLike[] = [],
  now: number = Date.now(),
): ScoreResult {
  const factors: Factor[] = [];
  const add = (label: string, points: number) => {
    if (points !== 0) factors.push({ label, points });
  };

  // Fit
  const email = (contact.email ?? '').trim().toLowerCase();
  if (email) {
    add('Has email', 8);
    const domain = email.split('@')[1] ?? '';
    if (domain && !FREE_EMAIL_DOMAINS.has(domain)) add('Business email domain', 10);
  }
  if (contact.phone) add('Has phone', 5);
  if (contact.company) add('Company known', 5);
  if (contact.title) {
    const hit = SENIORITY.find(([re]) => re.test(String(contact.title)));
    if (hit) add(hit[2], hit[1]);
  }
  const src = (contact.source ?? '').toLowerCase();
  if (src && SOURCE_POINTS[src]) add(`Source: ${src.replace('_', ' ')}`, SOURCE_POINTS[src]!);

  // Engagement
  const recent = activities.filter((a) => {
    const t = toTime(a.createdAt);
    return t != null && now - t <= 30 * DAY && a.type !== 'stage_change';
  });
  if (recent.length) add(`${recent.length} touchpoint(s) in 30 days`, Math.min(recent.length * 4, 20));
  const inbound = recent.filter((a) => a.type === 'form_submission' || a.type === 'meeting');
  if (inbound.length) add('Meeting or form submission', 8);

  const last = activities.reduce<number | null>((m, a) => {
    const t = toTime(a.createdAt);
    return t != null && (m == null || t > m) ? t : m;
  }, null);
  if (last != null) {
    const age = (now - last) / DAY;
    if (age > 90) add('No activity for 90+ days', -15);
    else if (age > 45) add('No activity for 45+ days', -8);
  }

  // Commercial
  const open = deals.filter((d) => d.status === 'open');
  if (open.length) add('Has open deal', 10);
  if (deals.some((d) => d.status === 'won')) add('Existing customer', 10);

  const raw = factors.reduce((s, f) => s + f.points, 0);
  const score = Math.max(0, Math.min(100, Math.round(raw)));
  return { score, grade: gradeFor(score), factors };
}

// ── Duplicate detection and merge ─────────────────────────────

export const normEmail = (e?: string | null): string => {
  if (!e) return '';
  const [local = '', domain = ''] = e.trim().toLowerCase().split('@');
  if (!domain) return '';
  // Gmail ignores dots and +tags; other providers ignore +tags.
  let l = local.split('+')[0]!;
  if (domain === 'gmail.com' || domain === 'googlemail.com') l = l.replace(/\./g, '');
  return `${l}@${domain === 'googlemail.com' ? 'gmail.com' : domain}`;
};

export const normPhone = (p?: string | null): string => {
  const d = (p ?? '').replace(/\D/g, '');
  return d.length >= 7 ? d.slice(-10) : '';
};

export const normName = (n?: string | null): string =>
  (n ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();

export interface DuplicateGroup {
  ids: string[];
  reasons: string[];
  confidence: 'high' | 'medium';
}

/** Group contacts that are likely the same person (union-find over shared keys). */
export function findDuplicates(contacts: ContactLike[]): DuplicateGroup[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const reasons = new Map<string, Set<string>>();
  for (const c of contacts) parent.set(c.id, c.id);

  const link = (key: string, reason: string, byKey: Map<string, string>, id: string) => {
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, id);
      return;
    }
    const a = find(prev);
    const b = find(id);
    if (a !== b) parent.set(b, a);
    const root = find(id);
    const set = reasons.get(root) ?? new Set<string>();
    set.add(reason);
    // carry reasons of a merged-away root
    for (const r of [a, b]) reasons.get(r)?.forEach((x) => set.add(x));
    reasons.set(root, set);
  };

  const byEmail = new Map<string, string>();
  const byPhone = new Map<string, string>();
  const byNameCo = new Map<string, string>();
  for (const c of contacts) {
    const e = normEmail(c.email);
    if (e) link(e, 'Same email', byEmail, c.id);
    const p = normPhone(c.phone);
    if (p) link(p, 'Same phone', byPhone, c.id);
    const n = normName(c.name);
    const co = normName(c.company);
    if (n && co) link(`${n}|${co}`, 'Same name and company', byNameCo, c.id);
  }

  const groups = new Map<string, string[]>();
  for (const c of contacts) {
    const r = find(c.id);
    groups.set(r, [...(groups.get(r) ?? []), c.id]);
  }
  const out: DuplicateGroup[] = [];
  for (const [root, ids] of groups) {
    if (ids.length < 2) continue;
    const rs = [...(reasons.get(root) ?? [])].sort();
    out.push({
      ids,
      reasons: rs,
      confidence: rs.some((r) => r === 'Same email' || r === 'Same phone') ? 'high' : 'medium',
    });
  }
  return out;
}

const MERGE_FIELDS = ['email', 'phone', 'company', 'title', 'ownerId', 'source'] as const;

/** Fill blanks on the primary from the others, union tags, concatenate notes. */
export function mergeContactRecords(primary: ContactLike, others: ContactLike[]): ContactLike {
  const merged: ContactLike = { ...primary };
  for (const o of others) {
    for (const f of MERGE_FIELDS) {
      if ((merged[f] == null || merged[f] === '') && o[f] != null && o[f] !== '') merged[f] = o[f];
    }
  }
  const tags = new Set<string>();
  for (const c of [primary, ...others]) {
    if (Array.isArray(c.tags)) c.tags.forEach((t) => tags.add(String(t)));
  }
  merged.tags = [...tags];
  const notes = [primary, ...others].map((c) => c.notes).filter((n): n is string => !!n?.trim());
  merged.notes = notes.length ? [...new Set(notes)].join('\n---\n') : (primary.notes ?? null);
  return merged;
}

// ── Forecasting ───────────────────────────────────────────────

export interface ForecastBucket {
  period: string; // YYYY-MM or 'no_date'
  pipeline: number;
  weighted: number;
  commit: number;
  bestCase: number;
  won: number;
  dealCount: number;
}

export interface Forecast {
  buckets: ForecastBucket[];
  totals: Omit<ForecastBucket, 'period'>;
  winRate: number | null; // won / (won + lost), 0-1
  avgDealSize: number | null;
  avgSalesCycleDays: number | null;
}

const COMMIT_THRESHOLD = 70;
const BEST_CASE_THRESHOLD = 30;

export const FORECAST_CATEGORIES = ['pipeline', 'best_case', 'commit', 'omitted'] as const;
export type ForecastCategory = (typeof FORECAST_CATEGORIES)[number];

/** The rep's category when set, otherwise derived from the win probability. */
export function forecastCategory(d: Pick<DealLike, 'forecastCategory' | 'probability'>): ForecastCategory {
  if (FORECAST_CATEGORIES.includes(d.forecastCategory as ForecastCategory)) return d.forecastCategory as ForecastCategory;
  const p = num(d.probability);
  return p >= COMMIT_THRESHOLD ? 'commit' : p >= BEST_CASE_THRESHOLD ? 'best_case' : 'pipeline';
}

/** Weighted pipeline forecast by expected close month, plus historic win metrics. */
export function buildForecast(deals: DealLike[]): Forecast {
  const map = new Map<string, ForecastBucket>();
  const bucket = (period: string) => {
    let b = map.get(period);
    if (!b) {
      b = { period, pipeline: 0, weighted: 0, commit: 0, bestCase: 0, won: 0, dealCount: 0 };
      map.set(period, b);
    }
    return b;
  };
  const periodOf = (d: string | Date | null | undefined) => {
    const t = toTime(d);
    return t == null ? 'no_date' : new Date(t).toISOString().slice(0, 7);
  };

  let won = 0;
  let lost = 0;
  let wonValue = 0;
  const cycles: number[] = [];

  for (const d of deals) {
    const v = num(d.value);
    if (d.status === 'won') {
      won++;
      wonValue += v;
      bucket(periodOf(d.closedAt ?? d.expectedCloseDate)).won += v;
      const s = toTime(d.createdAt);
      const e = toTime(d.closedAt);
      if (s != null && e != null && e >= s) cycles.push((e - s) / DAY);
      continue;
    }
    if (d.status === 'lost') {
      lost++;
      continue;
    }
    const category = forecastCategory(d);
    if (category === 'omitted') continue;
    const p = Math.max(0, Math.min(100, num(d.probability)));
    const b = bucket(periodOf(d.expectedCloseDate));
    b.pipeline += v;
    b.weighted += (v * p) / 100;
    // Best case includes commit, so the two are never added together.
    if (category === 'commit') b.commit += v;
    if (category !== 'pipeline') b.bestCase += v;
    b.dealCount++;
  }

  const round = (n: number) => Math.round(n * 100) / 100;
  const buckets = [...map.values()]
    .map((b) => ({ ...b, weighted: round(b.weighted) }))
    .sort((a, b) => (a.period === 'no_date' ? 1 : b.period === 'no_date' ? -1 : a.period.localeCompare(b.period)));
  const totals = buckets.reduce(
    (t, b) => ({
      pipeline: t.pipeline + b.pipeline,
      weighted: round(t.weighted + b.weighted),
      commit: t.commit + b.commit,
      bestCase: t.bestCase + b.bestCase,
      won: t.won + b.won,
      dealCount: t.dealCount + b.dealCount,
    }),
    { pipeline: 0, weighted: 0, commit: 0, bestCase: 0, won: 0, dealCount: 0 },
  );
  return {
    buckets,
    totals,
    winRate: won + lost ? round(won / (won + lost)) : null,
    avgDealSize: won ? round(wonValue / won) : null,
    avgSalesCycleDays: cycles.length ? Math.round(cycles.reduce((a, b) => a + b, 0) / cycles.length) : null,
  };
}

// ── Deal health and next best action ─────────────────────────

export interface DealHealth {
  dealId: string;
  health: 'healthy' | 'at_risk' | 'stalled' | 'closed';
  score: number; // 0-100, higher is healthier
  signals: Factor[];
  nextBestAction: string;
}

export function assessDeal(
  deal: DealLike,
  activities: ActivityLike[] = [],
  now: number = Date.now(),
): DealHealth {
  if (deal.status !== 'open') {
    return { dealId: deal.id, health: 'closed', score: 100, signals: [], nextBestAction: 'None, deal is closed' };
  }
  const signals: Factor[] = [];
  const add = (label: string, points: number) => signals.push({ label, points });

  const done = activities.filter((a) => a.type !== 'stage_change');
  const last = done.reduce<number | null>((m, a) => {
    const t = toTime(a.completedAt ?? a.createdAt);
    return t != null && (m == null || t > m) ? t : m;
  }, null);
  const idleDays = last == null ? null : (now - last) / DAY;
  const openTasks = activities.filter((a) => a.type === 'task' && !a.completedAt);
  const overdueTasks = openTasks.filter((a) => {
    const t = toTime(a.dueAt);
    return t != null && t < now;
  });
  const futureTasks = openTasks.filter((a) => {
    const t = toTime(a.dueAt);
    return t == null || t >= now;
  });

  if (idleDays == null) add('No activity logged yet', -25);
  else if (idleDays > 30) add(`No activity for ${Math.floor(idleDays)} days`, -35);
  else if (idleDays > 14) add(`No activity for ${Math.floor(idleDays)} days`, -20);
  else add('Recent activity', 5);

  if (overdueTasks.length) add(`${overdueTasks.length} overdue task(s)`, -15);
  if (!futureTasks.length) add('No next step scheduled', -10);

  const close = toTime(deal.expectedCloseDate);
  const prob = num(deal.probability);
  if (close == null) add('No expected close date', -10);
  else if (close < now) add('Expected close date has passed', -25);
  else if (close - now < 7 * DAY && prob < 50) add('Closing within 7 days at low probability', -15);

  const inStage = toTime(deal.stageChangedAt);
  if (inStage != null && now - inStage > 45 * DAY) add(`In current stage ${Math.floor((now - inStage) / DAY)} days`, -15);
  if (!deal.contactId) add('No contact linked', -10);

  const score = Math.max(0, Math.min(100, 100 + signals.reduce((s, f) => s + Math.min(f.points, 0), 0)));
  const health: DealHealth['health'] =
    (idleDays == null || idleDays > 30) && score < 50 ? 'stalled' : score < 70 ? 'at_risk' : 'healthy';

  // Next best action: address the most damaging signal first.
  const worst = [...signals].sort((a, b) => a.points - b.points)[0];
  let nextBestAction = 'Keep momentum: confirm next meeting and decision timeline';
  if (worst && worst.points < 0) {
    const l = worst.label;
    if (l.startsWith('No contact')) nextBestAction = 'Link the decision maker contact to this deal';
    else if (l.startsWith('Expected close date has passed')) nextBestAction = 'Reconfirm timeline with the buyer and update the close date';
    else if (l.includes('overdue')) nextBestAction = 'Complete or reschedule the overdue task(s)';
    else if (l.startsWith('No activity') || l.startsWith('No activity logged')) nextBestAction = 'Reach out today: call or message the contact to re-engage';
    else if (l.startsWith('In current stage')) nextBestAction = 'Identify the blocker and agree a mutual action plan to advance the stage';
    else if (l.startsWith('No next step')) nextBestAction = 'Schedule a follow-up task with a due date';
    else if (l.startsWith('No expected close')) nextBestAction = 'Set an expected close date to include this deal in the forecast';
    else if (l.startsWith('Closing within')) nextBestAction = 'Qualify budget and authority now, or push the close date';
  }
  return { dealId: deal.id, health, score, signals, nextBestAction };
}

// ── Round-robin assignment ────────────────────────────────────

export function nextRoundRobin(pool: unknown, index: number): { ownerId: string | null; nextIndex: number } {
  const ids = Array.isArray(pool) ? pool.map(String).filter(Boolean) : [];
  if (!ids.length) return { ownerId: null, nextIndex: index };
  const i = ((index % ids.length) + ids.length) % ids.length;
  return { ownerId: ids[i]!, nextIndex: (i + 1) % ids.length };
}

// ── Industry presets ──────────────────────────────────────────

export interface IndustryPreset {
  key: string;
  label: string;
  pipeline: string;
  stages: Array<{ name: string; probability: number; color: string }>;
  dealFields: Array<{ name: string; label: string; type: string; options?: string[] }>;
  contactFields: Array<{ name: string; label: string; type: string; options?: string[] }>;
  lostReasons: string[];
}

const C = ['#94a3b8', '#60a5fa', '#818cf8', '#a78bfa', '#f59e0b', '#22c55e'];
const st = (names: Array<[string, number]>) => names.map(([name, probability], i) => ({ name, probability, color: C[Math.min(i, C.length - 1)]! }));
const COMMON_LOST = ['Price', 'Chose competitor', 'No decision', 'No budget', 'Bad timing', 'Unresponsive'];

export const INDUSTRY_PRESETS: IndustryPreset[] = [
  { key: 'saas', label: 'SaaS / Software', pipeline: 'New business',
    stages: st([['Discovery', 10], ['Demo', 25], ['Trial / POC', 45], ['Proposal', 60], ['Negotiation', 80], ['Closed won', 100]]),
    dealFields: [{ name: 'arr', label: 'ARR', type: 'number' }, { name: 'seats', label: 'Seats', type: 'number' }, { name: 'plan', label: 'Plan', type: 'select', options: ['Starter', 'Growth', 'Enterprise'] }, { name: 'renewal_date', label: 'Renewal date', type: 'date' }],
    contactFields: [{ name: 'persona', label: 'Persona', type: 'select', options: ['Champion', 'Economic buyer', 'Technical evaluator', 'End user'] }],
    lostReasons: [...COMMON_LOST, 'Missing feature', 'Security review failed'] },
  { key: 'agency', label: 'Agency / Consulting', pipeline: 'Engagements',
    stages: st([['Inquiry', 10], ['Discovery call', 25], ['Scoping', 40], ['Proposal sent', 60], ['Contract', 85], ['Signed', 100]]),
    dealFields: [{ name: 'engagement_type', label: 'Engagement type', type: 'select', options: ['Project', 'Retainer', 'Hourly'] }, { name: 'start_date', label: 'Start date', type: 'date' }, { name: 'monthly_retainer', label: 'Monthly retainer', type: 'number' }],
    contactFields: [{ name: 'referral_source', label: 'Referral source', type: 'text' }],
    lostReasons: [...COMMON_LOST, 'Scope mismatch', 'Went in-house'] },
  { key: 'real_estate', label: 'Real estate', pipeline: 'Buyers and sellers',
    stages: st([['New lead', 10], ['Qualified', 25], ['Showing / Valuation', 40], ['Offer', 60], ['Under contract', 85], ['Closed', 100]]),
    dealFields: [{ name: 'property_address', label: 'Property address', type: 'text' }, { name: 'listing_type', label: 'Listing type', type: 'select', options: ['Buy', 'Sell', 'Rent', 'Lease'] }, { name: 'bedrooms', label: 'Bedrooms', type: 'number' }, { name: 'commission_pct', label: 'Commission %', type: 'number' }],
    contactFields: [{ name: 'budget_max', label: 'Max budget', type: 'number' }, { name: 'preapproved', label: 'Mortgage pre-approved', type: 'boolean' }, { name: 'preferred_area', label: 'Preferred area', type: 'text' }],
    lostReasons: [...COMMON_LOST, 'Financing fell through', 'Inspection issues', 'Chose another agent'] },
  { key: 'healthcare', label: 'Healthcare / Clinics', pipeline: 'Patient intake',
    stages: st([['Inquiry', 10], ['Consultation booked', 35], ['Consulted', 55], ['Treatment plan', 75], ['Scheduled', 90], ['Treated', 100]]),
    dealFields: [{ name: 'treatment', label: 'Treatment', type: 'text' }, { name: 'insurance_covered', label: 'Insurance covered', type: 'boolean' }, { name: 'appointment_date', label: 'Appointment date', type: 'date' }],
    contactFields: [{ name: 'date_of_birth', label: 'Date of birth', type: 'date' }, { name: 'insurance_provider', label: 'Insurance provider', type: 'text' }, { name: 'consent_marketing', label: 'Marketing consent', type: 'boolean' }],
    lostReasons: [...COMMON_LOST, 'Not covered by insurance', 'No-show'] },
  { key: 'manufacturing', label: 'Manufacturing / B2B distribution', pipeline: 'Orders',
    stages: st([['RFQ received', 15], ['Quote sent', 35], ['Sample / Trial', 50], ['Negotiation', 70], ['PO received', 95], ['Delivered', 100]]),
    dealFields: [{ name: 'quantity', label: 'Quantity', type: 'number' }, { name: 'incoterms', label: 'Incoterms', type: 'select', options: ['EXW', 'FOB', 'CIF', 'DAP', 'DDP'] }, { name: 'lead_time_days', label: 'Lead time (days)', type: 'number' }],
    contactFields: [{ name: 'buyer_role', label: 'Buyer role', type: 'select', options: ['Procurement', 'Engineering', 'Owner'] }],
    lostReasons: [...COMMON_LOST, 'Lead time too long', 'Failed quality spec', 'MOQ too high'] },
  { key: 'ecommerce', label: 'E-commerce / Retail (B2B and wholesale)', pipeline: 'Wholesale',
    stages: st([['Lead', 10], ['Catalog sent', 25], ['Sample order', 50], ['Terms agreed', 75], ['First order', 100]]),
    dealFields: [{ name: 'channel', label: 'Channel', type: 'select', options: ['Wholesale', 'Marketplace', 'Retail partner', 'D2C'] }, { name: 'reorder_cycle_days', label: 'Reorder cycle (days)', type: 'number' }],
    contactFields: [{ name: 'store_url', label: 'Store URL', type: 'text' }],
    lostReasons: [...COMMON_LOST, 'Margin too low'] },
  { key: 'financial_services', label: 'Financial services / Accounting', pipeline: 'Client onboarding',
    stages: st([['Prospect', 10], ['Fact find', 30], ['Proposal', 55], ['KYC / Compliance', 75], ['Onboarded', 100]]),
    dealFields: [{ name: 'aum', label: 'Assets under management', type: 'number' }, { name: 'service', label: 'Service', type: 'select', options: ['Bookkeeping', 'Tax', 'Advisory', 'Audit', 'Wealth'] }, { name: 'kyc_complete', label: 'KYC complete', type: 'boolean' }],
    contactFields: [{ name: 'risk_profile', label: 'Risk profile', type: 'select', options: ['Conservative', 'Balanced', 'Growth'] }],
    lostReasons: [...COMMON_LOST, 'Failed KYC'] },
  { key: 'education', label: 'Education / Training', pipeline: 'Admissions',
    stages: st([['Inquiry', 10], ['Info session', 30], ['Application', 50], ['Offer', 75], ['Enrolled', 100]]),
    dealFields: [{ name: 'program', label: 'Program', type: 'text' }, { name: 'intake', label: 'Intake', type: 'text' }, { name: 'scholarship', label: 'Scholarship', type: 'boolean' }],
    contactFields: [{ name: 'guardian_name', label: 'Parent / guardian', type: 'text' }, { name: 'grade_level', label: 'Grade / level', type: 'text' }],
    lostReasons: [...COMMON_LOST, 'Chose another school', 'Did not meet requirements'] },
  { key: 'construction', label: 'Construction / Home services', pipeline: 'Jobs',
    stages: st([['Lead', 10], ['Site visit', 30], ['Estimate sent', 50], ['Follow-up', 65], ['Contract signed', 90], ['Job complete', 100]]),
    dealFields: [{ name: 'job_address', label: 'Job address', type: 'text' }, { name: 'job_type', label: 'Job type', type: 'select', options: ['Repair', 'Install', 'Renovation', 'New build', 'Maintenance'] }, { name: 'permit_required', label: 'Permit required', type: 'boolean' }],
    contactFields: [{ name: 'property_type', label: 'Property type', type: 'select', options: ['Residential', 'Commercial'] }],
    lostReasons: [...COMMON_LOST, 'Quote too high', 'Project cancelled'] },
  { key: 'hospitality', label: 'Hospitality / Events / Travel', pipeline: 'Bookings',
    stages: st([['Inquiry', 15], ['Proposal', 40], ['Tentative hold', 60], ['Deposit paid', 90], ['Event completed', 100]]),
    dealFields: [{ name: 'event_date', label: 'Event date', type: 'date' }, { name: 'guest_count', label: 'Guests', type: 'number' }, { name: 'event_type', label: 'Event type', type: 'select', options: ['Wedding', 'Corporate', 'Conference', 'Group stay', 'Private dining'] }],
    contactFields: [{ name: 'dietary_notes', label: 'Dietary notes', type: 'textarea' }],
    lostReasons: [...COMMON_LOST, 'Date unavailable'] },
  { key: 'legal', label: 'Legal / Professional services', pipeline: 'Matters',
    stages: st([['Intake', 10], ['Conflict check', 25], ['Consultation', 45], ['Engagement letter', 75], ['Retained', 100]]),
    dealFields: [{ name: 'practice_area', label: 'Practice area', type: 'text' }, { name: 'conflict_cleared', label: 'Conflict cleared', type: 'boolean' }, { name: 'fee_type', label: 'Fee type', type: 'select', options: ['Hourly', 'Fixed', 'Contingency', 'Retainer'] }],
    contactFields: [{ name: 'opposing_party', label: 'Opposing party', type: 'text' }],
    lostReasons: [...COMMON_LOST, 'Conflict of interest'] },
  { key: 'nonprofit', label: 'Nonprofit / Fundraising', pipeline: 'Donations and grants',
    stages: st([['Identified', 10], ['Cultivation', 30], ['Ask made', 55], ['Pledged', 85], ['Received', 100]]),
    dealFields: [{ name: 'gift_type', label: 'Gift type', type: 'select', options: ['One-time', 'Recurring', 'Major gift', 'Grant', 'In-kind'] }, { name: 'campaign', label: 'Campaign', type: 'text' }],
    contactFields: [{ name: 'donor_tier', label: 'Donor tier', type: 'select', options: ['Supporter', 'Patron', 'Major donor'] }, { name: 'gift_aid', label: 'Gift aid / tax receipt', type: 'boolean' }],
    lostReasons: ['Declined', 'Funding priorities changed', 'Unresponsive', 'Bad timing'] },
  { key: 'recruiting', label: 'Recruiting / Staffing', pipeline: 'Placements',
    stages: st([['Job intake', 10], ['Sourcing', 25], ['Shortlist sent', 45], ['Interviews', 65], ['Offer', 85], ['Placed', 100]]),
    dealFields: [{ name: 'role', label: 'Role', type: 'text' }, { name: 'fee_pct', label: 'Fee %', type: 'number' }, { name: 'positions', label: 'Positions', type: 'number' }],
    contactFields: [{ name: 'candidate_or_client', label: 'Type', type: 'select', options: ['Client', 'Candidate'] }, { name: 'notice_period', label: 'Notice period', type: 'text' }],
    lostReasons: [...COMMON_LOST, 'Role filled internally', 'Candidate declined'] },
  { key: 'automotive', label: 'Automotive / Dealerships', pipeline: 'Vehicle sales',
    stages: st([['Lead', 10], ['Appointment', 30], ['Test drive', 50], ['Finance application', 70], ['Sold', 100]]),
    dealFields: [{ name: 'vehicle', label: 'Vehicle', type: 'text' }, { name: 'trade_in', label: 'Trade-in', type: 'boolean' }, { name: 'finance_type', label: 'Finance', type: 'select', options: ['Cash', 'Loan', 'Lease'] }],
    contactFields: [{ name: 'current_vehicle', label: 'Current vehicle', type: 'text' }],
    lostReasons: [...COMMON_LOST, 'Finance declined'] },
  { key: 'insurance', label: 'Insurance', pipeline: 'Policies',
    stages: st([['Lead', 10], ['Needs analysis', 30], ['Quote', 50], ['Application', 75], ['Bound', 100]]),
    dealFields: [{ name: 'line', label: 'Line of business', type: 'select', options: ['Auto', 'Home', 'Life', 'Health', 'Commercial'] }, { name: 'premium', label: 'Annual premium', type: 'number' }, { name: 'renewal_date', label: 'Renewal date', type: 'date' }],
    contactFields: [{ name: 'current_carrier', label: 'Current carrier', type: 'text' }],
    lostReasons: [...COMMON_LOST, 'Underwriting declined'] },
  { key: 'logistics', label: 'Logistics / Transport', pipeline: 'Lanes and contracts',
    stages: st([['Lead', 10], ['Rate request', 30], ['Quote sent', 50], ['Trial shipment', 75], ['Contracted', 100]]),
    dealFields: [{ name: 'lane', label: 'Lane (origin to destination)', type: 'text' }, { name: 'mode', label: 'Mode', type: 'select', options: ['FTL', 'LTL', 'Air', 'Ocean', 'Courier'] }, { name: 'monthly_volume', label: 'Monthly volume', type: 'number' }],
    contactFields: [{ name: 'shipper_type', label: 'Shipper type', type: 'text' }],
    lostReasons: [...COMMON_LOST, 'Capacity unavailable'] },
  { key: 'general', label: 'General B2B', pipeline: 'Sales',
    stages: st([['Lead', 10], ['Qualified', 25], ['Meeting', 40], ['Proposal', 60], ['Negotiation', 80], ['Won', 100]]),
    dealFields: [{ name: 'source', label: 'Lead source', type: 'text' }],
    contactFields: [],
    lostReasons: COMMON_LOST },
];

export const getPreset = (key: string) => INDUSTRY_PRESETS.find((p) => p.key === key);
