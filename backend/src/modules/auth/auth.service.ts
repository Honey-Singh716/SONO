import { randomUUID } from 'node:crypto';
import { config } from '../../config/env.ts';
import { auditSecurityEvent, privateDb } from '../../database/privateDb.ts';
import { ensureCloudAccount } from '../../database/userStore.ts';
import { generateOpaqueToken, hashPin, sha256Hex, verifyPinHash } from '../../security/crypto.ts';
import { ApiError } from '../../utils/http.ts';
import type { AuthUser } from '../../../../shared/types/index.ts';
import { DEFAULT_SETTINGS, DEFAULT_USER_QUOTA_BYTES } from '../../../../shared/constants/index.ts';

interface UserRow {
  id: string;
  phone: string;
  phone_normalized: string;
  display_name: string | null;
  pin_hash: string;
  failed_attempts: number;
  locked_until: number | null;
  created_at: number;
}

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_DURATION_MS = 5 * 60 * 1000;

export function normalizePhone(raw: string): string {
  return raw.replace(/[\s\-()]/g, '').trim();
}

export function isValidPhone(phone: string): boolean {
  return /^\+?\d{8,15}$/.test(phone);
}

export function isValidPin(pin: string): boolean {
  return /^\d{4,8}$/.test(pin);
}

export function checkPhoneExists(rawPhone: string): boolean {
  const normalized = normalizePhone(rawPhone);
  if (!isValidPhone(normalized)) {
    throw new ApiError(400, 'Enter a valid phone number (8–15 digits, optional +).', 'invalid_phone');
  }
  const row = privateDb.prepare('SELECT id FROM users WHERE phone_normalized = ?').get(normalized);
  return !!row;
}

export async function registerUser(
  rawPhone: string,
  pin: string,
  displayName: string | undefined,
  meta: { ip: string; userAgent?: string },
): Promise<{ user: AuthUser; sessionToken: string; csrfToken: string }> {
  const phone = normalizePhone(rawPhone);
  if (!isValidPhone(phone)) {
    throw new ApiError(400, 'Enter a valid phone number (8–15 digits, optional +).', 'invalid_phone');
  }
  if (!isValidPin(pin)) {
    throw new ApiError(400, 'PIN must be 4–8 digits.', 'invalid_pin');
  }
  const existing = privateDb.prepare('SELECT id FROM users WHERE phone_normalized = ?').get(phone);
  if (existing) {
    throw new ApiError(409, 'An account for this phone number already exists.', 'account_exists');
  }

  const now = Date.now();
  const userId = randomUUID();
  const cleanName = displayName?.trim().slice(0, 80) || null;
  const pinHash = hashPin(pin);

  privateDb.exec('BEGIN');
  try {
    privateDb.prepare(`
      INSERT INTO users(id, phone, phone_normalized, display_name, pin_hash, failed_attempts, locked_until, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?)
    `).run(userId, phone, phone, cleanName, pinHash, now, now);

    privateDb.prepare(`
      INSERT INTO user_preferences(user_id, settings_json, queue_ids_json, queue_index, updated_at)
      VALUES (?, ?, '[]', 0, ?)
    `).run(userId, JSON.stringify(DEFAULT_SETTINGS), now);

    privateDb.prepare(`
      INSERT INTO storage_quotas(user_id, used_bytes, quota_bytes, updated_at)
      VALUES (?, 0, ?, ?)
    `).run(userId, config.userQuotaBytes || DEFAULT_USER_QUOTA_BYTES, now);

    privateDb.exec('COMMIT');
  } catch (error) {
    privateDb.exec('ROLLBACK');
    throw error;
  }

  // Provision the cloud mirror BEFORE issuing a session. On failure the
  // just-created user row is removed (cascades prefs/quota) so the phone can
  // register cleanly once the cloud store recovers.
  try {
    await ensureCloudAccount({ id: userId, phone, displayName: cleanName, createdAt: now });
  } catch (error) {
    privateDb.prepare('DELETE FROM users WHERE id = ?').run(userId);
    auditSecurityEvent('auth_register_rollback', userId, meta.ip, { phoneMasked: maskPhone(phone) });
    throw error;
  }
  const { sessionToken, csrfToken } = createSession(userId, meta);
  auditSecurityEvent('auth_register', userId, meta.ip, { phoneMasked: maskPhone(phone) });
  return {
    user: { id: userId, phone, displayName: cleanName, createdAt: now },
    sessionToken,
    csrfToken,
  };
}

export async function loginUser(
  rawPhone: string,
  pin: string,
  meta: { ip: string; userAgent?: string },
): Promise<{ user: AuthUser; sessionToken: string; csrfToken: string }> {
  const phone = normalizePhone(rawPhone);
  if (!isValidPhone(phone)) {
    throw new ApiError(400, 'Enter a valid phone number (8–15 digits, optional +).', 'invalid_phone');
  }
  if (!pin || typeof pin !== 'string' || pin.length > 32) {
    throw new ApiError(400, 'PIN is required.', 'invalid_pin');
  }

  const row = privateDb.prepare(`
    SELECT id, phone, phone_normalized, display_name, pin_hash, failed_attempts, locked_until, created_at
    FROM users WHERE phone_normalized = ?
  `).get(phone) as UserRow | undefined;

  if (!row) {
    auditSecurityEvent('auth_login_unknown', null, meta.ip, { phoneMasked: maskPhone(phone) });
    throw new ApiError(401, 'Invalid phone number or PIN.', 'invalid_credentials');
  }

  const now = Date.now();
  if (row.locked_until && row.locked_until > now) {
    const seconds = Math.ceil((row.locked_until - now) / 1000);
    auditSecurityEvent('auth_login_locked', row.id, meta.ip, { retryAfterSeconds: seconds });
    throw new ApiError(429, `Too many failed attempts. Try again in ${seconds}s.`, 'account_locked');
  }

  if (!verifyPinHash(pin, row.pin_hash)) {
    const attempts = row.failed_attempts + 1;
    const lockedUntil = attempts >= MAX_FAILED_ATTEMPTS ? now + LOCK_DURATION_MS : null;
    privateDb.prepare(`
      UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?
    `).run(attempts, lockedUntil, now, row.id);
    auditSecurityEvent('auth_login_failed', row.id, meta.ip, { attempts, locked: !!lockedUntil });
    if (lockedUntil) {
      throw new ApiError(429, 'Too many failed PIN attempts. Account temporarily locked for 5 minutes.', 'account_locked');
    }
    throw new ApiError(401, 'Incorrect PIN. Try again.', 'invalid_credentials');
  }

  privateDb.prepare(`
    UPDATE users SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?
  `).run(now, row.id);

  // Provision the cloud mirror before creating the session so a Supabase
  // failure cannot leave an orphaned session row behind.
  await ensureCloudAccount({
    id: row.id,
    phone: row.phone,
    displayName: row.display_name,
    createdAt: row.created_at,
  });
  const { sessionToken, csrfToken } = createSession(row.id, meta);
  auditSecurityEvent('auth_login_success', row.id, meta.ip, {});
  return {
    user: {
      id: row.id,
      phone: row.phone,
      displayName: row.display_name,
      createdAt: row.created_at,
    },
    sessionToken,
    csrfToken,
  };
}

export function logoutSession(sessionId: string, userId: string, ip: string): void {
  privateDb.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  auditSecurityEvent('auth_logout', userId, ip, {});
}

function createSession(userId: string, meta: { ip: string; userAgent?: string }): { sessionToken: string; csrfToken: string } {
  const now = Date.now();
  const sessionToken = generateOpaqueToken(32);
  const csrfToken = generateOpaqueToken(24);
  const tokenHash = sha256Hex(sessionToken);
  const expiresAt = now + config.sessionTtlMs;

  privateDb.prepare(`
    INSERT INTO sessions(id, token_hash, user_id, csrf_token, user_agent, ip_address, expires_at, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(),
    tokenHash,
    userId,
    csrfToken,
    meta.userAgent?.slice(0, 200) ?? null,
    meta.ip,
    expiresAt,
    now,
    now,
  );
  return { sessionToken, csrfToken };
}

export function buildSessionCookie(sessionToken: string, maxAgeSeconds: number): string {
  const parts = [
    `${config.sessionCookieName}=${encodeURIComponent(sessionToken)}`,
    'Path=/',
    'HttpOnly',
    // Cross-site frontend (e.g. Vercel) → API (Render) needs SameSite=None
    // or the browser drops the session cookie on every request, forcing
    // re-login after each refresh. SameSite=None requires Secure.
    config.isProd ? 'SameSite=None' : 'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (config.isProd) parts.push('Secure');
  return parts.join('; ');
}

function maskPhone(phone: string): string {
  if (phone.length <= 4) return '****';
  return `${phone.slice(0, 2)}***${phone.slice(-2)}`;
}
