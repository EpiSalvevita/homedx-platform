import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { getMfaEncryptionKeys } from '../config/env.config';

/**
 * AES-256-GCM encryption for small secrets at rest (TOTP seeds).
 * Format: "v1:<keyId>:<iv b64url>:<tag b64url>:<ciphertext b64url>".
 * The key id lets MFA_ENCRYPTION_KEY rotate: old ciphertexts stay readable
 * through MFA_ENCRYPTION_KEY_PREVIOUS and are re-encrypted on next use.
 * Never log plaintext or ciphertext.
 */
export function encryptSecret(plaintext: Buffer): string {
  const { current } = getMfaEncryptionKeys();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', current.key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', current.id, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(':');
}

export function decryptSecret(payload: string): { plaintext: Buffer; needsReencrypt: boolean } {
  const parts = payload.split(':');
  if (parts.length !== 5 || parts[0] !== 'v1') {
    throw new Error('Unsupported secret format');
  }
  const [, keyId, ivRaw, tagRaw, ctRaw] = parts;
  const { current, previous } = getMfaEncryptionKeys();
  const key = [current, ...previous].find((k) => k.id === keyId);
  if (!key) {
    throw new Error('No key available for this secret (key id unknown)');
  }
  const decipher = createDecipheriv('aes-256-gcm', key.key, Buffer.from(ivRaw, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ctRaw, 'base64url')),
    decipher.final(),
  ]);
  return { plaintext, needsReencrypt: key.id !== current.id };
}
