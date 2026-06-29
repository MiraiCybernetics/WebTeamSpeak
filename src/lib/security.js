import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

export function randomId(prefix = '') {
  const id = crypto.randomUUID();
  return prefix ? `${prefix}_${id}` : id;
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('base64url');
  const key = await scrypt(String(password), salt, 64);
  return `scrypt$${salt}$${Buffer.from(key).toString('base64url')}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, salt, expected] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !salt || !expected) return false;

  const key = await scrypt(String(password), salt, 64);
  const expectedBuffer = Buffer.from(expected, 'base64url');
  if (expectedBuffer.length !== key.length) return false;
  return crypto.timingSafeEqual(expectedBuffer, key);
}

export function sanitizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    disabled: Boolean(user.disabled),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    hasIdentity: Boolean(user.teamSpeakIdentity),
    identityUid: user.teamSpeakIdentityUid || null,
  };
}
