import { isDeadAddress, markBounced } from '../lib/bounces.js';
import { sql } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import { sharedDb, sharedQueueService } from '../shared.js';
import { decryptSecret } from '../lib/secrets.js';

export const VESKA_HEADER = 'X-Veska-Id';

// ── Email sending abstraction ─────────────────────────────────

async function insertEmailLog(
  tenantId: string,
  toEmail: string,
  subject: string,
  jobName: string,
): Promise<string> {
  const rows = await sharedDb.execute(sql`
    INSERT INTO "emailLog" ("tenantId", "jobName", "toEmail", subject, status)
    VALUES (${tenantId}, ${jobName}, ${toEmail}, ${subject}, 'pending')
    RETURNING id
  `);
  return ((rows as unknown as unknown[])[0] as Record<string, unknown>)['id'] as string;
}

export type EmailDelivery = 'sent' | 'skipped' | 'failed';

/** Send through the tenant's SMTP settings, logging to emailLog. Never throws. */
export async function sendEmail(
  tenantId: string,
  to: string,
  subject: string,
  html: string,
  jobName: string,
  opts: { attachments?: Array<{ filename: string; content: Buffer; contentType: string }>; text?: string; headers?: Record<string, string> } = {},
): Promise<EmailDelivery> {
  const logId = await insertEmailLog(tenantId, to, subject, jobName);

  try {
    // Get SMTP config from tenantSettings
    const rows = await sharedDb.execute(
      sql`SELECT * FROM "tenantSettings" WHERE "tenantId" = ${tenantId}`,
    );
    const settings = (rows as unknown as unknown[])[0] as Record<string, unknown> | undefined;

    if (!settings?.['smtpHost'] || !settings?.['smtpFromEmail']) {
      // No SMTP configured — log as skipped (not an error for dev)
      await sharedDb.execute(
        sql`UPDATE "emailLog" SET status='skipped', "sentAt"=now() WHERE id=${logId}`,
      );
      console.log(
        `[email-worker] SMTP not configured for tenant ${tenantId}, skipped: ${to} — ${subject}`,
      );
      return 'skipped';
    }

    const smtpPass = settings['smtpPassEncrypted'] ? decryptSecret(settings['smtpPassEncrypted'] as string) : undefined;

    const transporter = nodemailer.createTransport({
      host: settings['smtpHost'] as string,
      port: (settings['smtpPort'] as number | undefined) ?? 587,
      secure: settings['smtpPort'] === 465,
      auth: settings['smtpUser']
        ? { user: settings['smtpUser'] as string, pass: smtpPass }
        : undefined,
    });

    await transporter.sendMail({
      from: `"${(settings['smtpFromName'] as string | undefined) ?? 'Veska'}" <${settings['smtpFromEmail'] as string}>`,
      to,
      subject,
      html,
      ...(opts.text ? { text: opts.text } : {}),
      // Lets mailbox sync recognise (and skip) mail Veska already logged.
      headers: { ...opts.headers, [VESKA_HEADER]: logId },
      ...(opts.attachments ? { attachments: opts.attachments } : {}),
    });

    await sharedDb.execute(
      sql`UPDATE "emailLog" SET status='sent', "sentAt"=now() WHERE id=${logId}`,
    );
    return 'sent';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await sharedDb.execute(
      sql`UPDATE "emailLog" SET status='failed', "errorMessage"=${msg} WHERE id=${logId}`,
    );
    const { responseCode, response } = err as { responseCode?: number; response?: string };
    if (responseCode && isDeadAddress(String(responseCode), response ?? msg)) {
      await markBounced(tenantId, to, (response ?? msg).slice(0, 300)).catch((e: unknown) => console.error('[email-worker] could not save the bounce:', e));
    }
    console.error(`[email-worker] Failed to send email to ${to}:`, msg);
    return 'failed';
  }
}

// ── Worker registration ───────────────────────────────────────

export function registerEmailWorker(
  queueService: typeof sharedQueueService,
): void {
  // QueueService routes jobs to the queue named by the prefix before the dot, so workers
  // must listen on 'portal' and 'invoice', not on the full job name.
  queueService.registerWorker('portal', async (job) => {
    if (job.name !== 'portal.send_invite') return;
    const { tenantId, tokenId: _tokenId, email, portalUrl } = job.data as {
      tenantId: string;
      tokenId: string;
      email: string;
      portalUrl: string;
    };
    const subject = 'Your Customer Portal Access';
    const html = `<p>Hello,</p><p>You have been invited to access the customer portal.</p><p><a href="${portalUrl}" style="background:#6366f1;color:white;padding:12px 24px;border-radius:6px;text-decoration:none;display:inline-block">Access Your Portal</a></p><p>This link is unique to you. Please do not share it.</p>`;
    await sendEmail(tenantId, email, subject, html, 'portal.send_invite');
  });

  queueService.registerWorker('invoice', async (job) => {
    if (job.name !== 'invoice.send_reminder') return;
    const { tenantId, invoiceId, recipientEmail } = job.data as {
      tenantId: string;
      invoiceId: string;
      recipientEmail: string;
    };
    // Fetch invoice details
    const rows = await sharedDb.execute(
      sql`SELECT data FROM "entityRecords" WHERE id=${invoiceId} AND "tenantId"=${tenantId}`,
    );
    const invoice = ((rows as unknown as unknown[])[0] as Record<string, unknown> | undefined)?.['data'] as
      | Record<string, unknown>
      | undefined ?? {};
    const subject = `Payment Reminder: Invoice ${(invoice['invoiceNumber'] as string | undefined) ?? invoiceId}`;
    const html = `<p>This is a friendly reminder that invoice <strong>${(invoice['invoiceNumber'] as string | undefined) ?? invoiceId}</strong> for <strong>${(invoice['currency'] as string | undefined) ?? 'USD'} ${(invoice['total'] as string | undefined) ?? '0'}</strong> is due on <strong>${(invoice['dueDate'] as string | undefined) ?? 'N/A'}</strong>.</p><p>Please arrange payment at your earliest convenience.</p>`;
    await sendEmail(tenantId, recipientEmail, subject, html, 'invoice.send_reminder');
  });

  console.log('[email-worker] registered');
}
