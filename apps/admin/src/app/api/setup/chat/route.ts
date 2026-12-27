import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';

const API_BASE = process.env.API_URL ?? 'http://localhost:3001';

export async function POST(req: NextRequest) {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('veska_session')?.value;
  if (!sessionToken) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { message, history } = (await req.json()) as {
    message: string;
    history: Array<{ role: string; content: string }>;
  };

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${sessionToken}`,
  };

  const call = async (path: string, body?: unknown) => {
    const res = await fetch(`${API_BASE}/api/v1/config/${path}`, {
      method: 'POST',
      headers: authHeaders,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { ok: res.ok, status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  };

  // Agreement applies the proposal that the chat has just shown.
  if (/^(yes|yep|ok|okay|sure|apply|confirm|looks good|go ahead)[.! ]*$/i.test(message.trim())) {
    const applied = await call('apply/latest');
    if (applied.ok) {
      return NextResponse.json({ reply: 'Your workspace is ready. Taking you to the dashboard...', done: true });
    }
    if (applied.status !== 404) {
      return NextResponse.json({ reply: String(applied.data['error'] ?? 'The setup could not be applied.') });
    }
  }

  const proposal = await call('propose', {
    request: message,
    conversationHistory: history.filter((m) => m.content).map(({ role, content }) => ({ role, content })),
  });
  if (!proposal.ok) {
    return NextResponse.json({ reply: String(proposal.data['error'] ?? 'Setup service unavailable. Please try again.') });
  }
  const changes = (proposal.data['changes'] ?? []) as Array<{ resourceName: string; description: string }>;
  const summary = String(proposal.data['summary'] ?? '');
  const reply = changes.length
    ? `${summary}\n\n${changes.map((c) => `- ${c.resourceName}: ${c.description}`).join('\n')}\n\nShall I apply this setup? Reply "yes" to confirm or describe any changes you would like.`
    : summary;
  return NextResponse.json({ reply, done: false });
}
