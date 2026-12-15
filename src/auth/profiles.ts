// Phone-number profiles. Profile records live under the unscoped system key
// `sw:profiles`; all user data is namespaced per phone by storage.ts.
// NOTE: this is a client-only app — PINs are hashed for casual privacy but this
// is NOT secure authentication. There is no server, SMS, or real verification.

import { activeUserId, setActiveUser } from '../lib/storage';

export interface Profile {
  phone: string;
  pinHash: string;
  createdAt: number;
}

const PROFILES_KEY = 'sw:profiles';

function readProfiles(): Profile[] {
  try {
    const raw = localStorage.getItem(PROFILES_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeProfiles(p: Profile[]) {
  try {
    localStorage.setItem(PROFILES_KEY, JSON.stringify(p));
  } catch { /* quota */ }
}

/** djb2-style hash — obfuscation only, not cryptographic. */
export function hashPin(pin: string): string {
  let h = 5381;
  const s = `songwrap:${pin}`;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export function normalizePhone(raw: string): string {
  return raw.replace(/[\s\-()]/g, '');
}

export function isValidPhone(phone: string): boolean {
  return /^\+?\d{8,15}$/.test(phone);
}

export function getProfiles(): Profile[] {
  return readProfiles();
}

export function findProfile(phone: string): Profile | undefined {
  return readProfiles().find((p) => p.phone === phone);
}

export function createProfile(phone: string, pin: string): Profile {
  const profile: Profile = { phone, pinHash: hashPin(pin), createdAt: Date.now() };
  writeProfiles([...readProfiles().filter((p) => p.phone !== phone), profile]);
  return profile;
}

export function verifyPin(phone: string, pin: string): boolean {
  const p = findProfile(phone);
  return !!p && p.pinHash === hashPin(pin);
}

export function signIn(phone: string) {
  setActiveUser(phone);
  window.dispatchEvent(new Event('sw:authchange'));
}

export function signOut() {
  setActiveUser(null);
  window.dispatchEvent(new Event('sw:authchange'));
}

export function currentUser(): string | null {
  return activeUserId();
}
