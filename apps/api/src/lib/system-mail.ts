import { sendEmail } from '../workers/email-worker.js';

/**
 * Account mail (invites, password resets). Uses the company's own SMTP settings, and falls
 * back to the installation's Resend key, since a new company has no SMTP configured yet.
 * Returns whether the message was handed over; never throws.
 */
export async function sendSystemEmail(
  tenantId: string,
  to: string,
  subject: string,
  html: string,
  jobName: string,
): Promise<boolean> {
  try {
    const outcome = await sendEmail(tenantId, to, subject, html, jobName);
    if (outcome === 'sent') return true;
    const apiKey = process.env['RESEND_API_KEY'];
    if (!apiKey) return false;
    const { Resend } = await import('resend');
    const { error } = await new Resend(apiKey).emails.send({
      from: process.env['EMAIL_FROM_ADDRESS'] ?? 'Veska <noreply@example.com>',
      to,
      subject,
      html,
    });
    if (error) console.error('[system-mail] Resend rejected the message:', error.message);
    return !error;
  } catch (err) {
    console.error('[system-mail] send failed:', err);
    return false;
  }
}
