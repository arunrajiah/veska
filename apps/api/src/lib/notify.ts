// Notification dispatcher. Tenants configure channels (Slack incoming
// webhook, generic webhook, email) and route events to them in Settings >
// Notifications; this sends an event to every enabled channel routed for it
// (or for '*'), and always records an in-app notification.

import { createHmac } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { sendEmail } from '../workers/email-worker.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

export interface NotifyPayload {
  title: string;
  text: string; // plain text, may contain line breaks
  link?: string; // admin path or absolute URL
  data?: Row;
}

export interface NotifyResult {
  delivered: Array<{ channelId: string; type: string; ok: boolean; error?: string }>;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

async function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export async function notifyEvent(tenantId: string, event: string, p: NotifyPayload, fetchImpl: typeof post = post): Promise<NotifyResult> {
  const channels = rowsOf(await sharedDb.execute(sql`
    SELECT DISTINCT ch.id::text AS id, ch.type, ch.config
    FROM "notificationRoutes" r JOIN "notificationChannels" ch ON ch.id = r."channelId"
    WHERE r."tenantId" = ${tenantId} AND (r.event = ${event} OR r.event = '*') AND ch.enabled
  `));
  const delivered: NotifyResult['delivered'] = [];
  for (const ch of channels) {
    const cfg = (ch['config'] ?? {}) as Row;
    const type = String(ch['type']);
    try {
      if (type === 'slack') {
        const url = String(cfg['webhookUrl'] ?? '');
        if (!/^https:\/\/hooks\.slack\.com\//.test(url)) throw new Error('slack channel needs a hooks.slack.com webhookUrl');
        await fetchImpl(url, { text: `*${p.title}*\n${p.text}${p.link ? `\n${p.link}` : ''}` });
      } else if (type === 'webhook') {
        const url = String(cfg['url'] ?? cfg['webhookUrl'] ?? '');
        if (!/^https?:\/\//.test(url)) throw new Error('webhook channel needs a url');
        const body = { event, tenantId, ...p, sentAt: new Date().toISOString() };
        const secret = cfg['webhookSecret'] ? String(cfg['webhookSecret']) : '';
        const sig = secret ? createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex') : '';
        await fetchImpl(url, body, sig ? { 'X-Veska-Signature': `sha256=${sig}` } : {});
      } else if (type === 'email') {
        const to = ([] as unknown[]).concat(cfg['recipients'] ?? cfg['email'] ?? cfg['to'] ?? []).map(String).filter((e) => e.includes('@'));
        if (!to.length) throw new Error('email channel needs recipients');
        const html = `<h2 style="font-size:16px">${esc(p.title)}</h2><p>${esc(p.text).replace(/\n/g, '<br>')}</p>`;
        for (const addr of to) {
          const r = await sendEmail(tenantId, addr, p.title, html, `notify.${event}`);
          if (r === 'failed') throw new Error(`email to ${addr} failed`);
        }
      } else {
        throw new Error(`unsupported channel type ${type}`);
      }
      delivered.push({ channelId: String(ch['id']), type, ok: true });
    } catch (err) {
      delivered.push({ channelId: String(ch['id']), type, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  // In-app notification bell. notifications is under row-level security.
  try {
    await sharedDb.transaction(async (tx) => {
      const t = tx as unknown as typeof sharedDb;
      await t.execute(sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`);
      await t.execute(sql`
        INSERT INTO notifications (id, "tenantId", type, title, body, read, link, "createdAt")
        VALUES (gen_random_uuid(), ${tenantId}::uuid, 'info', ${p.title}, ${p.text.slice(0, 2000)}, false,
          ${p.link && p.link.startsWith('/') ? p.link : null}, now())
      `);
    });
  } catch (err) {
    console.warn('[notify] in-app notification failed:', err instanceof Error ? err.message : err);
  }
  return { delivered };
}
