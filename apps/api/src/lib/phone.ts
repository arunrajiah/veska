/** Phone numbers and the XML that tells Twilio what to do with a call. */
import { esc } from './html.js';

/** A number in the international form +<digits>, or null. Local numbers get the company's country code. */
export function toE164(raw: unknown, countryCode: string): string | null {
  const text = String(raw ?? '').replace(/^(tel|whatsapp):/i, '').replace(/\(0\)/, '').replace(/(ext|x|#).*$/i, '').trim();
  if (/[a-z]/i.test(text)) return null;
  let digits = text.replace(/\D/g, '');
  if (!text.startsWith('+')) {
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (countryCode === '1') digits = digits.length === 11 && digits.startsWith('1') ? digits : `1${digits}`;
    // Italian numbers keep their leading zero.
    else digits = countryCode + (countryCode === '39' ? digits : digits.replace(/^0/, ''));
  }
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

export interface Voice {
  language: string;
}

export const say = (v: Voice, text: string) => `<Say language="${esc(v.language)}">${esc(text)}</Say>`;
export const twiml = (...parts: string[]) => `<?xml version="1.0" encoding="UTF-8"?><Response>${parts.join('')}</Response>`;

/** Waits for a key, so that a voicemail box is never connected to a customer. */
export const pressToAccept = (v: Voice, text: string, action: string) =>
  `<Gather numDigits="1" timeout="8" action="${esc(action)}">${say(v, text)}</Gather><Hangup/>`;

export function dial(o: { to: string; from?: string; action: string; seconds: number; before?: string; events?: string; recording?: string }): string {
  const record = o.recording ? ` record="record-from-answer-dual" recordingStatusCallback="${esc(o.recording)}"` : '';
  const from = o.from ? ` callerId="${esc(o.from)}"` : '';
  const before = o.before ? ` url="${esc(o.before)}"` : '';
  const events = o.events ? ` statusCallback="${esc(o.events)}" statusCallbackEvent="answered completed"` : '';
  return `<Dial answerOnBridge="true" timeout="${o.seconds}" action="${esc(o.action)}"${from}${record}><Number${before}${events}>${esc(o.to)}</Number></Dial>`;
}

export const voicemail = (v: Voice, greeting: string, action: string, recording: string) =>
  `${say(v, greeting)}<Record maxLength="180" timeout="6" playBeep="true" action="${esc(action)}" recordingStatusCallback="${esc(recording)}"/><Hangup/>`;
