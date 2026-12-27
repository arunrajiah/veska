// Encryption for credentials stored in the database (SMTP and mailbox passwords).
// AES-256-GCM, stored as "iv:tag:ciphertext" in hex.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

function key(): Buffer {
  const raw = process.env['SETTINGS_ENCRYPTION_KEY'];
  if (raw) {
    // Keys of 32+ bytes keep their original meaning, so existing values still decrypt.
    const head = Buffer.from(raw.slice(0, 32));
    return head.length === 32 ? head : createHash('sha256').update(raw).digest();
  }
  const fallback = process.env['MAGIC_LINK_SECRET'];
  if (!fallback) throw new Error('Set SETTINGS_ENCRYPTION_KEY to store passwords');
  return createHash('sha256').update(`veska-settings:${fallback}`).digest();
}

export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ciphertext.toString('hex')}`;
}

export function decryptSecret(encrypted: string): string {
  const [iv, tag, data] = encrypted.split(':');
  if (!iv || !tag || !data) throw new Error('Invalid encrypted value');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  return decipher.update(data, 'hex', 'utf8') + decipher.final('utf8');
}
