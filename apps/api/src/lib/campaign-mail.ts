/** Turns the text of a campaign into an email. Text only allows headings, lists, bold and links, so no HTML can get in. */
import { esc } from './html.js';
import { clickUrl, contactVars, openPixelUrl, publicBase, renderTemplate, trackingSignature, verifyTracking } from './sequences.js';

export const unsubscribeLink = (recipientId: string) => `${publicBase()}/m/u/${recipientId}/${trackingSignature(recipientId, 'unsubscribe')}`;
export const surveyLink = (answerId: string) => `${publicBase()}/m/s/${answerId}/${trackingSignature(answerId, 'survey')}`;
export const linkIsValid = (id: string, purpose: 'unsubscribe' | 'survey', sig: string) => verifyTracking(id, purpose, sig);

const INLINE = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s()]+)\)|\*\*([^*\n]+)\*\*|(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])/g;
const LINK_LINE = /^\[([^\]\n]{1,200})\]\((https?:\/\/[^\s()]+)\)$/;

function inline(text: string, href: (url: string) => string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    out += esc(text.slice(last, m.index));
    out += m[3] ? `<strong>${esc(m[3])}</strong>` : `<a href="${esc(href(m[2] ?? m[4]!))}" style="color:#4f46e5">${esc(m[1] ?? m[4])}</a>`;
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}

export interface SurveyBlock {
  kind: 'nps' | 'csat';
  question: string;
  /** Missing in previews and test emails. */
  link?: string;
}
export const scores = (kind: 'nps' | 'csat') => (kind === 'nps' ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : [1, 2, 3, 4, 5]);
export const scaleText = (kind: 'nps' | 'csat') => (kind === 'nps' ? '0 is not at all likely, 10 is extremely likely' : '1 is very unhappy, 5 is very happy');

export function surveyHtml(s: SurveyBlock): string {
  const cells = scores(s.kind).map((n) => `<a href="${s.link ? esc(`${s.link}?score=${n}`) : '#'}" style="display:inline-block;min-width:18px;margin:2px;padding:8px 7px;border:1px solid #c7d2fe;border-radius:6px;color:#3730a3;text-decoration:none;text-align:center">${n}</a>`).join('');
  return `<p style="margin-top:24px"><strong>${esc(s.question)}</strong></p><p>${cells}</p><p style="color:#6b7280;font-size:12px">${scaleText(s.kind)}</p>`;
}

export interface CampaignMail {
  subject: string;
  body: string;
  contact: Record<string, unknown>;
  senderName: string;
  company: string;
  address: string;
  /** Missing in previews and test emails, which are not tracked. */
  recipientId?: string;
  survey?: SurveyBlock | null;
}

export function buildMail(m: CampaignMail): { subject: string; html: string; text: string } {
  const vars = contactVars(m.contact, { sender_name: m.senderName });
  // A contact can choose their own name in a web form, so it must not become a link or a heading.
  const safe = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v ?? '').replace(/[[\]*#\r\n]+/g, ' ').replace(/https?:\/\//gi, '').trim()]));
  const subject = renderTemplate(m.subject, safe).replace(/\s+/g, ' ').trim();
  const body = renderTemplate(m.body, safe).replace(/\r/g, '').trim();
  const href = (url: string) => (m.recipientId ? clickUrl(m.recipientId, url) : url);
  const blocks = body.split(/\n{2,}/).map((block) => {
    const button = block.trim().match(LINK_LINE);
    if (button) return `<p style="margin:24px 0"><a href="${esc(href(button[2]!))}" style="background:#4f46e5;color:#ffffff;padding:11px 20px;border-radius:8px;text-decoration:none;display:inline-block">${esc(button[1])}</a></p>`;
    if (/^#{1,3} /.test(block)) {
      const [head, ...rest] = block.split('\n');
      return `<h2 style="font-size:20px;line-height:1.3;margin:24px 0 8px">${inline(head!.replace(/^#+ /, ''), href)}</h2>${rest.length ? `<p>${rest.map((l) => inline(l, href)).join('<br>')}</p>` : ''}`;
    }
    const lines = block.split('\n');
    if (lines.every((l) => /^[-*] /.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.slice(2), href)}</li>`).join('')}</ul>`;
    return `<p>${lines.map((l) => inline(l, href)).join('<br>')}</p>`;
  }).join('\n');
  const leave = m.recipientId ? unsubscribeLink(m.recipientId) : '#';
  const from = [m.company, m.address].filter(Boolean).join(', ');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;background:#f3f4f6"><div style="max-width:600px;margin:0 auto;padding:28px 24px;background:#ffffff;color:#111827;font:16px/1.55 system-ui,-apple-system,Segoe UI,sans-serif">${blocks}${m.survey ? surveyHtml(m.survey) : ''}
<p style="margin-top:32px;padding-top:16px;border-top:1px solid #e5e7eb;color:#6b7280;font-size:12px">${esc(from)}<br><a href="${esc(leave)}" style="color:#6b7280">Unsubscribe</a></p></div>${m.recipientId ? `<img src="${esc(openPixelUrl(m.recipientId))}" width="1" height="1" alt="" style="display:none">` : ''}</body></html>`;
  const text = [
    body.replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s()]+)\)/g, '$1: $2').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/^#{1,3} /gm, ''),
    m.survey ? `${m.survey.question} (${scaleText(m.survey.kind)})\n${m.survey.link ?? ''}` : '',
    `${from}\nUnsubscribe: ${leave}`,
  ].filter(Boolean).join('\n\n');
  return { subject, html, text };
}
