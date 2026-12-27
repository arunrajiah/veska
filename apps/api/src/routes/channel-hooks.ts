import { Hono } from 'hono';
import { connectionByKey, parseWebhook, verifyWebhook } from '../lib/channels.js';
import { queueInbound } from '../lib/slack-socket.js';

/** Public: POST /hooks/channels/:key. The key picks the tenant, the signature proves the sender. */
export const channelHooksRouter = new Hono();

channelHooksRouter.post('/:key', async (c) => {
  const conn = await connectionByKey(c.req.param('key'));
  if (!conn) return c.json({ error: 'Not found' }, 404);
  const body = await c.req.text();
  if (body.length > 1_000_000) return c.json({ error: 'Too large' }, 413);
  if (!verifyWebhook(conn, (name) => c.req.header(name), body)) return c.json({ error: 'Invalid signature' }, 401);

  if (conn.channel === 'slack') {
    const challenge = (JSON.parse(body) as { type?: string; challenge?: string });
    if (challenge.type === 'url_verification') return c.json({ challenge: challenge.challenge });
  }
  const msg = parseWebhook(conn.channel, body);
  if (msg) await queueInbound(conn, msg);
  // Twilio treats a text body as a reply to send, so answer it with empty TwiML.
  return conn.channel === 'whatsapp' ? c.body('<Response/>', 200, { 'Content-Type': 'text/xml' }) : c.json({ ok: true });
});
