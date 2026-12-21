import type { IncomingMessage, ServerResponse } from 'node:http';
import { clientIp, sendJson } from '../utils/http.ts';

interface Bucket {
  count: number;
  resetAt: number;
}

const MAX_BUCKETS = 10_000;
const buckets = new Map<string, Bucket>();

function sweepExpired(now: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  if (buckets.size >= MAX_BUCKETS) {
    const excess = buckets.size - Math.floor(MAX_BUCKETS * 0.8);
    let removed = 0;
    for (const key of buckets.keys()) {
      buckets.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

export function checkRateLimit(request: IncomingMessage, response: ServerResponse): boolean {
  const path = request.url ?? '/';
  const address = clientIp(request);
  const now = Date.now();
  sweepExpired(now);

  let category = 'api';
  let max = 180;
  let windowMs = 60_000;

  if (path.includes('/auth/login') || path.includes('/auth/register') || path.includes('/auth/check-phone')) {
    category = 'auth';
    max = 15;
  } else if (path.includes('/process')) {
    category = 'transcribe';
    max = 5;
  } else if (path.includes('/uploads') && request.method === 'POST') {
    category = 'upload';
    max = 30;
  }

  const key = `${address}:${category}`;
  const current = buckets.get(key);
  if (!current || current.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  current.count += 1;
  if (current.count <= max) return true;

  response.setHeader('Retry-After', String(Math.max(1, Math.ceil((current.resetAt - now) / 1000))));
  sendJson(response, 429, { error: 'Too many requests. Try again shortly.' });
  return false;
}

export function resetRateLimitsForTest(): void {
  buckets.clear();
}
