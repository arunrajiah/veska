/** Website chat: the team's side (/api/v1/crm-chat) and the visitor's side (/chat). */
import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { inMemoryRateLimit } from '../middleware/rate-limit.js';
import { handleRouteError } from '../lib/api-error.js';
import { AiUnavailableError } from '../lib/crm-ai.js';
import { publicBase } from '../lib/sequences.js';
import { chatPage, widgetScript } from '../lib/chat-page.js';
import {
  addMessage, answer, contactDetails, hashToken, messagesOf, newKey, requestPerson, respond, rowsOf, saveDetails, syncTimeline, teamReply, widgetByKey, type Row,
} from '../lib/chat.js';

type Vars = { Variables: TenantContext };
type C = Context<Vars>;
export const crmChatRouter = new Hono<Vars>();
const who = (c: C) => c.get('tenantCtx') as { tenantId: string; identityId: string };

async function guarded(c: Context, label: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AiUnavailableError) return c.json({ error: err.message }, 503);
    return handleRouteError(c, err, label);
  }
}
const valid = <T extends z.ZodTypeAny>(schema: T) => zValidator('json', schema, (r, c) => {
  if (!r.success) return c.json({ error: r.error.issues[0]?.message ?? 'Check what you entered' }, 400);
  return undefined;
});

// ── Widgets ───────────────────────────────────────────────────

const domain = z.string().trim().toLowerCase().transform((d) => d.replace(/^https?:\/\//, '').replace(/\/.*$/, '')).pipe(z.string().regex(/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d+)?$/, 'Enter a website such as example.com'));
const widget = z.object({
  name: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(60),
  greeting: z.string().trim().min(1).max(500),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour such as #4f46e5'),
  active: z.boolean(),
  ai: z.boolean(),
  about: z.string().max(8000, 'The text is too long. Put details in knowledge base articles.'),
  categoryIds: z.array(z.string()).max(100),
  bookingPageId: z.string().nullable(),
  dailyLimit: z.number().int().min(0).max(100_000),
  domains: z.array(domain).max(50),
});

const shown = (w: Row) => ({ ...w, tenantId: undefined, embed: `<script async src="${publicBase()}/chat/${String(w['publicKey'])}/widget.js"></script>`, url: `${publicBase()}/chat/${String(w['publicKey'])}` });

crmChatRouter.get('/widgets', (c) => guarded(c, 'GET /crm-chat/widgets', async () => {
  const { tenantId } = who(c);
  const [widgets, categories, pages] = await Promise.all([
    sharedDb.execute(sql`SELECT * FROM "chatWidgets" WHERE "tenantId" = ${tenantId} ORDER BY "createdAt"`),
    sharedDb.execute(sql`
      SELECT k.id, k.name, (SELECT count(*)::int FROM "kbArticles" a WHERE a."categoryId" = k.id AND a.status = 'published') AS articles FROM "kbCategories" k WHERE k."tenantId" = ${tenantId} ORDER BY k.name
    `),
    sharedDb.execute(sql`SELECT id, name FROM "crmBookingPages" WHERE "tenantId" = ${tenantId} AND active ORDER BY name`),
  ]);
  return c.json({ widgets: rowsOf(widgets).map(shown), categories: rowsOf(categories), bookingPages: rowsOf(pages) });
}));

/** Only things of this company can be shown to its visitors. */
async function own(tenantId: string, w: z.infer<typeof widget>) {
  const cats = rowsOf(await sharedDb.execute(sql`SELECT id FROM "kbCategories" WHERE "tenantId" = ${tenantId} AND id IN (SELECT jsonb_array_elements_text(${JSON.stringify(w.categoryIds)}::jsonb))`)).map((r) => String(r['id']));
  const page = w.bookingPageId ? rowsOf(await sharedDb.execute(sql`SELECT id FROM "crmBookingPages" WHERE id = ${w.bookingPageId} AND "tenantId" = ${tenantId}`))[0]?.['id'] : null;
  return { cats: JSON.stringify(cats), page: (page as string | undefined) ?? null, domains: JSON.stringify([...new Set(w.domains)]) };
}

crmChatRouter.post('/widgets', valid(widget), (c) => guarded(c, 'POST /crm-chat/widgets', async () => {
  const { tenantId } = who(c);
  const w = c.req.valid('json');
  const o = await own(tenantId, w);
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "chatWidgets" ("tenantId", "publicKey", name, title, greeting, color, active, ai, about, "categoryIds", "bookingPageId", "dailyLimit", domains)
    VALUES (${tenantId}, ${newKey(16)}, ${w.name}, ${w.title}, ${w.greeting}, ${w.color}, ${w.active}, ${w.ai}, ${w.about}, ${o.cats}::jsonb, ${o.page}, ${w.dailyLimit}, ${o.domains}::jsonb) RETURNING *
  `))[0]!;
  return c.json(shown(row), 201);
}));

crmChatRouter.put('/widgets/:id', valid(widget), (c) => guarded(c, 'PUT /crm-chat/widgets/:id', async () => {
  const { tenantId } = who(c);
  const w = c.req.valid('json');
  const o = await own(tenantId, w);
  const row = rowsOf(await sharedDb.execute(sql`
    UPDATE "chatWidgets" SET name = ${w.name}, title = ${w.title}, greeting = ${w.greeting}, color = ${w.color}, active = ${w.active}, ai = ${w.ai}, about = ${w.about},
      "categoryIds" = ${o.cats}::jsonb, "bookingPageId" = ${o.page}, "dailyLimit" = ${w.dailyLimit}, domains = ${o.domains}::jsonb
    WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId} RETURNING *
  `))[0];
  return row ? c.json(shown(row)) : c.json({ error: 'Not found' }, 404);
}));

crmChatRouter.delete('/widgets/:id', (c) => guarded(c, 'DELETE /crm-chat/widgets/:id', async () => {
  const gone = rowsOf(await sharedDb.execute(sql`DELETE FROM "chatWidgets" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${who(c).tenantId} RETURNING id`));
  return gone.length ? c.json({ success: true }) : c.json({ error: 'Not found' }, 404);
}));

// ── Conversations ─────────────────────────────────────────────

const session = async (c: C): Promise<Row | null> =>
  rowsOf(await sharedDb.execute(sql`SELECT * FROM "chatSessions" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${who(c).tenantId}`))[0] ?? null;

crmChatRouter.get('/sessions', (c) => guarded(c, 'GET /crm-chat/sessions', async () => {
  const { tenantId } = who(c);
  const status = c.req.query('status') ?? null;
  const limit = Math.min(Math.max(Number(c.req.query('limit')) || 50, 1), 200);
  const rows = rowsOf(await sharedDb.execute(sql`
    SELECT s.id, s.status, s.name, s.email, s.phone, s.page, s."contactId", s."userId", s."seenAt", s."updatedAt", s."createdAt", ct.name AS "contactName",
      (SELECT left(m.text, 160) FROM "chatMessages" m WHERE m."sessionId" = s.id ORDER BY m.id DESC LIMIT 1) AS "lastMessage"
    FROM "chatSessions" s LEFT JOIN "crmContacts" ct ON ct.id = s."contactId"
    WHERE s."tenantId" = ${tenantId} AND (${status}::text IS NULL OR s.status = ${status})
    ORDER BY (s.status = 'waiting') DESC, s."updatedAt" DESC LIMIT ${limit}
  `));
  const waiting = Number(rowsOf(await sharedDb.execute(sql`SELECT count(*) AS n FROM "chatSessions" WHERE "tenantId" = ${tenantId} AND status = 'waiting'`))[0]?.['n']);
  return c.json({ sessions: rows.map((r) => ({ ...r, online: Date.now() - new Date(String(r['seenAt'])).getTime() < 45_000 })), waiting });
}));

crmChatRouter.get('/sessions/:id', (c) => guarded(c, 'GET /crm-chat/sessions/:id', async () => {
  const s = await session(c);
  if (!s) return c.json({ error: 'Chat not found' }, 404);
  return c.json({
    id: s['id'], status: s['status'], name: s['name'], email: s['email'], phone: s['phone'], page: s['page'], contactId: s['contactId'],
    online: Date.now() - new Date(String(s['seenAt'])).getTime() < 45_000, messages: await messagesOf(String(s['id'])),
  });
}));

crmChatRouter.post('/sessions/:id/messages', valid(z.object({ text: z.string().trim().min(1).max(4000) })), (c) => guarded(c, 'POST /crm-chat/sessions/:id/messages', async () => {
  const s = await session(c);
  if (!s) return c.json({ error: 'Chat not found' }, 404);
  return c.json(await teamReply(s, who(c).identityId, c.req.valid('json').text), 201);
}));

/** The AI writes, the person decides whether to send it. */
crmChatRouter.post('/sessions/:id/suggest', (c) => guarded(c, 'POST /crm-chat/sessions/:id/suggest', async () => {
  const s = await session(c);
  const w = s && rowsOf(await sharedDb.execute(sql`SELECT * FROM "chatWidgets" WHERE id = ${s['widgetId'] as string}`))[0];
  if (!s || !w) return c.json({ error: 'Chat not found' }, 404);
  const a = await answer(w, await messagesOf(String(s['id'])), Boolean(s['email'] || s['phone']));
  return a ? c.json({ text: a.reply }) : c.json({ error: 'The AI had no suggestion' }, 502);
}));

crmChatRouter.post('/sessions/:id/status', valid(z.object({ status: z.enum(['ai', 'human', 'closed']) })), (c) => guarded(c, 'POST /crm-chat/sessions/:id/status', async () => {
  const s = await session(c);
  if (!s) return c.json({ error: 'Chat not found' }, 404);
  await sharedDb.execute(sql`UPDATE "chatSessions" SET status = ${c.req.valid('json').status}, "userId" = ${who(c).identityId}, "updatedAt" = now() WHERE id = ${s['id'] as string}`);
  return c.json({ success: true });
}));

crmChatRouter.delete('/sessions/:id', (c) => guarded(c, 'DELETE /crm-chat/sessions/:id', async () => {
  const s = await session(c);
  if (!s) return c.json({ error: 'Chat not found' }, 404);
  await sharedDb.execute(sql`DELETE FROM "crmActivities" WHERE id = ${(s['activityId'] as string) ?? null}`);
  await sharedDb.execute(sql`DELETE FROM "chatSessions" WHERE id = ${s['id'] as string}`);
  return c.json({ success: true });
}));

// ── The visitor's side ────────────────────────────────────────

type Public = { Variables: { widget: Row } };
export const publicChatRouter = new Hono<Public>();
const MAX_PER_DAY = 100;

publicChatRouter.use('/:key/*', async (c, next) => {
  const w = await widgetByKey(c.req.param('key'));
  if (!w) return c.json({ error: 'This chat is not available' }, 404);
  c.set('widget', w);
  await next();
  const domains = (w['domains'] as string[]) ?? [];
  c.res.headers.set('Content-Security-Policy', `frame-ancestors ${domains.length ? domains.flatMap((d) => [`https://${d}`, `http://${d}`]).join(' ') : '*'}`);
  return undefined;
});

publicChatRouter.get('/:key/widget.js', (c) => {
  const w = c.get('widget');
  return c.body(widgetScript(w, `${publicBase()}/chat/${String(w['publicKey'])}/`), 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
});
for (const path of ['/:key', '/:key/']) publicChatRouter.get(path, (c) => c.html(chatPage(c.get('widget'))));

async function visitorSession(c: Context<Public>): Promise<Row | null> {
  const token = c.req.header('x-chat-token') ?? '';
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  return rowsOf(await sharedDb.execute(sql`
    UPDATE "chatSessions" SET "seenAt" = now() WHERE "tokenHash" = ${hashToken(token)} AND "widgetId" = ${c.get('widget')['id'] as string} RETURNING *
  `))[0] ?? null;
}

async function openSession(c: Context<Public>, page: string): Promise<{ s: Row; token?: string }> {
  const s = await visitorSession(c);
  if (s) return { s };
  const token = newKey();
  const w = c.get('widget');
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "chatSessions" ("tenantId", "widgetId", "tokenHash", page) VALUES (${w['tenantId'] as string}, ${w['id'] as string}, ${hashToken(token)}, ${/^https?:\/\//.test(page) ? page.slice(0, 500) : null}) RETURNING *
  `))[0]!;
  // The visitor saw the greeting, so the team and the AI should see it too.
  await addMessage(row, 'ai', String(w['greeting']));
  return { s: row, token };
}

async function reply(c: Context<Public>, s: Row, after: number, token?: string) {
  const status = rowsOf(await sharedDb.execute(sql`SELECT status FROM "chatSessions" WHERE id = ${s['id'] as string}`))[0]?.['status'];
  let messages = await messagesOf(String(s['id']), after);
  // The page shows the greeting itself.
  if (!after) messages = messages.slice(messages[0]?.text === c.get('widget')['greeting'] ? 1 : 0);
  return c.json({ messages: messages.map(({ id, from, text }) => ({ id, from, text })), status, ...(token ? { token } : {}) });
}

publicChatRouter.get('/:key/messages', (c) => guarded(c, 'GET /chat/:key/messages', async () => {
  const s = await visitorSession(c);
  return s ? reply(c, s, Number(c.req.query('after')) || 0) : c.json({ error: 'Chat not found' }, 404);
}));

const sendLimit = inMemoryRateLimit({ windowMs: 60_000, max: 15 });
const after = z.number().int().min(0).default(0);
const page = z.string().max(2000).default('');

publicChatRouter.post('/:key/messages', sendLimit, valid(z.object({ text: z.string().trim().min(1).max(2000), after, page })), (c) => guarded(c, 'POST /chat/:key/messages', async () => {
  const b = c.req.valid('json');
  const { s: opened, token } = await openSession(c, b.page);
  let s = opened;
  const today = Number(rowsOf(await sharedDb.execute(sql`
    SELECT count(*) AS n FROM "chatMessages" WHERE "sessionId" = ${s['id'] as string} AND "from" = 'visitor' AND "createdAt" > now() - interval '1 day'
  `))[0]?.['n']);
  if (today >= MAX_PER_DAY) return c.json({ error: 'This chat is full for today. Please contact us by email.' }, 429);
  if (s['status'] === 'closed') s = rowsOf(await sharedDb.execute(sql`UPDATE "chatSessions" SET status = 'ai' WHERE id = ${s['id'] as string} RETURNING *`))[0]!;
  const id = await addMessage(s, 'visitor', b.text);
  const found = contactDetails(b.text);
  if (found.email || found.phone) s = await saveDetails(s, found);
  await respond(c.get('widget'), s, id);
  await syncTimeline(String(s['id']));
  return reply(c, s, b.after, token);
}));

publicChatRouter.post('/:key/person', sendLimit, valid(z.object({ after, page })), (c) => guarded(c, 'POST /chat/:key/person', async () => {
  const b = c.req.valid('json');
  const { s, token } = await openSession(c, b.page);
  await requestPerson(s);
  return reply(c, s, b.after, token);
}));
