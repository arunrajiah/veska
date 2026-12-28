// Sequence engine: pure helpers for templating, send-window scheduling,
// unsubscribe signatures and step validation. No I/O, so it is unit tested
// directly; lib/sequence-runner.ts does the database and channel work.

import { createHmac, timingSafeEqual } from 'node:crypto';

export const STEP_TYPES = ['email', 'whatsapp', 'sms', 'call', 'task'] as const;
export type StepType = (typeof STEP_TYPES)[number];

export interface SendWindow {
  days: number[]; // 0 = Sunday .. 6 = Saturday, in the window's timezone
  startHour: number; // inclusive, 0-23
  endHour: number; // exclusive, 1-24
  timezone: string; // IANA name, e.g. "Asia/Kolkata"
}

export const DEFAULT_WINDOW: SendWindow = { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17, timezone: 'UTC' };

export interface StepInput {
  type: string;
  delayDays?: number;
  subject?: string | null;
  body?: string | null;
}

// ── Templating ────────────────────────────────────────────────

/**
 * Replace {{ key }} and {{ key | fallback }} placeholders. Unknown or empty
 * values use the fallback, or render as an empty string, so a message never
 * ships with raw braces.
 */
export function renderTemplate(tpl: string | null | undefined, vars: Record<string, unknown>): string {
  if (!tpl) return '';
  return tpl
    .replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g, (_m, key: string, fallback?: string) => {
      const v = vars[key];
      const s = v == null ? '' : String(v).trim();
      return s || (fallback ?? '');
    })
    .replace(/[ \t]+([,.!?])/g, '$1');
}

export function contactVars(contact: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const name = String(contact['name'] ?? '').trim();
  const [first, ...rest] = name.split(/\s+/);
  return {
    name,
    first_name: first ?? '',
    last_name: rest.join(' '),
    email: contact['email'] ?? '',
    phone: contact['phone'] ?? '',
    company: contact['company'] ?? contact['companyName'] ?? '',
    title: contact['title'] ?? '',
    ...extra,
  };
}

/** Placeholders used in a template that are not in the known variable list. */
export function unknownPlaceholders(tpl: string | null | undefined, known: string[]): string[] {
  if (!tpl) return [];
  const out = new Set<string>();
  for (const m of tpl.matchAll(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)/g)) if (!known.includes(m[1]!)) out.add(m[1]!);
  return [...out];
}

export const TEMPLATE_VARS = ['name', 'first_name', 'last_name', 'email', 'phone', 'company', 'title', 'sender_name'];

// ── Send window scheduling ────────────────────────────────────

export function normalizeWindow(w: unknown): SendWindow {
  const o = (w && typeof w === 'object' ? w : {}) as Partial<SendWindow>;
  const days = Array.isArray(o.days) ? [...new Set(o.days.map(Number).filter((d) => d >= 0 && d <= 6))] : DEFAULT_WINDOW.days;
  let startHour = Number.isInteger(o.startHour) ? Number(o.startHour) : DEFAULT_WINDOW.startHour;
  let endHour = Number.isInteger(o.endHour) ? Number(o.endHour) : DEFAULT_WINDOW.endHour;
  startHour = Math.min(Math.max(startHour, 0), 23);
  endHour = Math.min(Math.max(endHour, startHour + 1), 24);
  let timezone = typeof o.timezone === 'string' && o.timezone ? o.timezone : DEFAULT_WINDOW.timezone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch {
    timezone = 'UTC';
  }
  return { days: days.length ? days.sort() : DEFAULT_WINDOW.days, startHour, endHour, timezone };
}

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const formatters = new Map<string, Intl.DateTimeFormat>();

function localParts(d: Date, timeZone: string) {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
    formatters.set(timeZone, fmt);
  }
  const parts = fmt.formatToParts(d);
  const weekday = WEEKDAY[parts.find((p) => p.type === 'weekday')?.value ?? 'Sun'] ?? 0;
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  return { weekday, hour };
}

export function inWindow(d: Date, w: SendWindow): boolean {
  const { weekday, hour } = localParts(d, w.timezone);
  return w.days.includes(weekday) && hour >= w.startHour && hour < w.endHour;
}

/**
 * When a step should run: `delayDays` after `from`, moved forward to the next
 * moment inside the send window. Calls and tasks are created for humans, so
 * they also respect the window (nobody wants a 3am task).
 */
export function scheduleNext(from: Date, delayDays: number, window: SendWindow): Date {
  const t = new Date(from.getTime() + Math.max(0, delayDays) * 86_400_000);
  if (inWindow(t, window)) return t;
  // Walk forward in 15-minute steps from the next quarter hour. Quarter hours
  // land exactly on the window start in every zone, including UTC+5:30 and
  // UTC+5:45, and stepping in UTC keeps it correct across DST changes.
  const q = 15 * 60_000;
  let c = Math.floor(t.getTime() / q) * q;
  for (let i = 0; i < 96 * 15; i++) {
    c += q;
    if (inWindow(new Date(c), window)) return new Date(c);
  }
  return t; // window can never match (should not happen after normalizeWindow)
}

// ── Steps ─────────────────────────────────────────────────────

export function validateSteps(steps: unknown): string | null {
  if (!Array.isArray(steps) || steps.length === 0) return 'at least one step is required';
  if (steps.length > 30) return 'a sequence can have at most 30 steps';
  for (const [i, raw] of steps.entries()) {
    const s = raw as StepInput;
    const n = i + 1;
    if (!(STEP_TYPES as readonly string[]).includes(s?.type)) return `step ${n}: type must be one of ${STEP_TYPES.join(', ')}`;
    const delay = s.delayDays ?? 0;
    if (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0 || delay > 365) return `step ${n}: delayDays must be 0 to 365`;
    if (s.type === 'email' && (!s.subject?.trim() || !s.body?.trim())) return `step ${n}: email steps need a subject and body`;
    if ((s.type === 'whatsapp' || s.type === 'sms') && !s.body?.trim()) return `step ${n}: ${s.type} steps need a body`;
    if ((s.type === 'call' || s.type === 'task') && !(s.subject?.trim() || s.body?.trim())) return `step ${n}: ${s.type} steps need a subject`;
    const bad = [...unknownPlaceholders(s.subject, TEMPLATE_VARS), ...unknownPlaceholders(s.body, TEMPLATE_VARS)];
    if (bad.length) return `step ${n}: unknown placeholder(s) ${bad.join(', ')}. Use ${TEMPLATE_VARS.join(', ')}`;
  }
  return null;
}

// ── Unsubscribe links ─────────────────────────────────────────

const secret = () => process.env['UNSUBSCRIBE_SECRET'] ?? process.env['MAGIC_LINK_SECRET'] ?? 'veska-dev-unsubscribe-secret';

export function unsubscribeSignature(contactId: string): string {
  return createHmac('sha256', secret()).update(`unsubscribe:${contactId}`).digest('base64url').slice(0, 32);
}

export function verifyUnsubscribe(contactId: string, sig: string): boolean {
  const expected = Buffer.from(unsubscribeSignature(contactId));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function unsubscribeUrl(contactId: string): string {
  return `${publicBase()}/forms/u/${encodeURIComponent(contactId)}/${unsubscribeSignature(contactId)}`;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** Where customers reach this API. API_PUBLIC_URL is the documented name, the others are older. An empty value counts as not set. */
export const publicBase = () =>
  (process.env['API_PUBLIC_URL'] || process.env['PUBLIC_API_URL'] || process.env['API_URL'] || 'http://localhost:3001').replace(/\/+$/, '');

/** Signature binding a tracking id (and, for clicks, the target URL) so links cannot be forged into open redirects. */
export function trackingSignature(trackingId: string, url = ''): string {
  return createHmac('sha256', secret()).update(`track:${trackingId}:${url}`).digest('base64url').slice(0, 22);
}

export function verifyTracking(trackingId: string, url: string, sig: string): boolean {
  const expected = Buffer.from(trackingSignature(trackingId, url));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function openPixelUrl(trackingId: string): string {
  return `${publicBase()}/track/o/${encodeURIComponent(trackingId)}/${trackingSignature(trackingId)}.gif`;
}

export function clickUrl(trackingId: string, url: string): string {
  return `${publicBase()}/track/c/${encodeURIComponent(trackingId)}?u=${encodeURIComponent(url)}&s=${trackingSignature(trackingId, url)}`;
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g;

/** Escape text and turn bare URLs into links (tracked when a tracking id is given). */
function linkify(text: string, trackingId?: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const url = m[0];
    out += escapeHtml(text.slice(last, m.index));
    const href = trackingId ? clickUrl(trackingId, url) : url;
    out += `<a href="${escapeHtml(href)}">${escapeHtml(url)}</a>`;
    last = (m.index ?? 0) + url.length;
  }
  return out + escapeHtml(text.slice(last));
}

/**
 * Plain-text body to simple HTML with the unsubscribe footer email law
 * requires. With a tracking id, links go through the click redirect and a
 * 1x1 open pixel is appended.
 */
export function emailHtml(body: string, contactId: string, trackingId?: string, opts: { unsubscribe?: boolean } = {}): string {
  const paragraphs = body
    .split(/\n{2,}/)
    .map((p) => `<p>${linkify(p, trackingId).replace(/\n/g, '<br>')}</p>`)
    .join('');
  const pixel = trackingId ? `<img src="${escapeHtml(openPixelUrl(trackingId))}" width="1" height="1" alt="" style="display:none">` : '';
  if (opts.unsubscribe === false) return `${paragraphs}${pixel}`; // person-to-person mail
  return `${paragraphs}<p style="color:#888;font-size:12px;margin-top:24px">Not interested? <a href="${unsubscribeUrl(contactId)}">Unsubscribe</a>.</p>${pixel}`;
}

// ── Phone normalisation (matches crm-intelligence normPhone) ──

export const phoneKey = (p?: string | null): string => {
  const d = (p ?? '').replace(/\D/g, '');
  return d.length >= 7 ? d.slice(-10) : '';
};
