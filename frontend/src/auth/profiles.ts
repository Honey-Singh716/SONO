import { audioEngine } from '../audio/AudioEngine';
import { setActiveUser } from '../lib/storage';
import { clearInMemoryLyricsCache } from '../lyric/service';
import { apiFetch, setCsrfToken } from '../services/apiClient';
import type { AuthUser } from '../types';

const RECENT_PHONES_KEY = 'sw:recentPhones';
const LEGACY_PROFILES_KEY = 'sw:profiles';

let activeAuthUser: AuthUser | null = null;

// Remove any legacy insecure PIN hashes from localStorage while preserving phone hints
function scrubLegacyProfiles(): string[] {
  try {
    const raw = localStorage.getItem(LEGACY_PROFILES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const phones = Array.isArray(parsed)
      ? parsed
        .map((item) => (typeof item === 'object' && item && 'phone' in item ? String((item as { phone: unknown }).phone) : ''))
        .filter((p) => isValidPhone(p))
      : [];
    if (phones.length) {
      const existing = getRecentPhones();
      writeRecentPhones([...new Set([...existing, ...phones])]);
    }
    localStorage.removeItem(LEGACY_PROFILES_KEY);
    return phones;
  } catch {
    return [];
  }
}

function writeRecentPhones(phones: string[]): void {
  try {
    localStorage.setItem(RECENT_PHONES_KEY, JSON.stringify(phones.slice(0, 6)));
  } catch { /* quota */ }
}

export function getRecentPhones(): string[] {
  scrubLegacyProfiles();
  try {
    const raw = localStorage.getItem(RECENT_PHONES_KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(arr) ? arr.filter((p): p is string => typeof p === 'string' && isValidPhone(p)) : [];
  } catch {
    return [];
  }
}

export function rememberPhone(phone: string): void {
  const existing = getRecentPhones().filter((p) => p !== phone);
  writeRecentPhones([phone, ...existing]);
}

export function normalizePhone(raw: string): string {
  return raw.replace(/[\s\-()]/g, '').trim();
}

export function isValidPhone(phone: string): boolean {
  return /^\+?\d{8,15}$/.test(phone);
}

interface AuthSessionResponse {
  authenticated: boolean;
  user: AuthUser | null;
  csrfToken: string | null;
}

export async function restoreSession(): Promise<AuthUser | null> {
  try {
    const res = await apiFetch<AuthSessionResponse>('/api/v1/auth/me');
    if (res.authenticated && res.user) {
      activeAuthUser = res.user;
      setCsrfToken(res.csrfToken);
      setActiveUser(res.user.phone);
      rememberPhone(res.user.phone);
      return res.user;
    }
  } catch {
    // Offline or unauthenticated
  }
  activeAuthUser = null;
  setCsrfToken(null);
  setActiveUser(null);
  return null;
}

export async function checkPhoneExists(phone: string): Promise<boolean> {
  const res = await apiFetch<{ exists: boolean }>('/api/v1/auth/check-phone', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone }),
  });
  return res.exists;
}

export async function registerProfile(phone: string, pin: string, displayName?: string): Promise<AuthUser> {
  const res = await apiFetch<AuthSessionResponse>('/api/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, pin, ...(displayName?.trim() ? { displayName: displayName.trim() } : {}) }),
  });
  if (!res.authenticated || !res.user) throw new Error('Registration failed.');
  activeAuthUser = res.user;
  setCsrfToken(res.csrfToken);
  setActiveUser(res.user.phone);
  rememberPhone(res.user.phone);
  window.dispatchEvent(new Event('sw:authchange'));
  return res.user;
}

export async function loginProfile(phone: string, pin: string): Promise<AuthUser> {
  const res = await apiFetch<AuthSessionResponse>('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, pin }),
  });
  if (!res.authenticated || !res.user) throw new Error('Sign in failed.');
  activeAuthUser = res.user;
  setCsrfToken(res.csrfToken);
  setActiveUser(res.user.phone);
  rememberPhone(res.user.phone);
  window.dispatchEvent(new Event('sw:authchange'));
  return res.user;
}

export async function signOut(): Promise<void> {
  // Retry once: if the request never reaches the server, the session cookie
  // stays valid and a refresh would silently sign the user back in.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
      break;
    } catch {
      if (attempt === 1) {
        // Clear client state regardless; the server session expires on its own.
      } else {
        await new Promise((resolve) => window.setTimeout(resolve, 600));
      }
    }
  }
  activeAuthUser = null;
  setCsrfToken(null);
  setActiveUser(null);
  audioEngine.reset();
  clearInMemoryLyricsCache();
  window.dispatchEvent(new Event('sw:authchange'));
}

export function currentUser(): string | null {
  return activeAuthUser?.phone ?? null;
}

export function currentAuthUser(): AuthUser | null {
  return activeAuthUser;
}
