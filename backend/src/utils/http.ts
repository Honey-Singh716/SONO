import type { IncomingMessage, ServerResponse } from 'node:http';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code = 'api_error') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function sendJson(response: ServerResponse, status: number, value: unknown): void {
  if (response.headersSent || response.destroyed) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

export async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const contentLength = Number(request.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > limit) {
    throw new ApiError(413, `Request payload exceeds the ${limit}-byte server limit.`, 'payload_too_large');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > limit) {
      throw new ApiError(413, `Request payload exceeds the ${limit}-byte server limit.`, 'payload_too_large');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, total);
}

const MAX_JSON_NESTING_DEPTH = 32;
const UNSAFE_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertJsonNestingDepth(raw: string, maxDepth = MAX_JSON_NESTING_DEPTH): void {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      depth += 1;
      if (depth > maxDepth) {
        throw new ApiError(400, 'JSON payload exceeds maximum nesting depth.', 'invalid_json');
      }
    } else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth < 0) {
        throw new ApiError(400, 'Request body contains invalid JSON.', 'invalid_json');
      }
    }
  }
}

export function parseSafeJsonObject<T>(
  raw: string,
  limit = 64 * 1024,
  maxDepth = MAX_JSON_NESTING_DEPTH,
): T {
  if (Buffer.byteLength(raw, 'utf8') > limit) {
    throw new ApiError(413, `Request payload exceeds the ${limit}-byte server limit.`, 'payload_too_large');
  }
  assertJsonNestingDepth(raw, maxDepth);
  try {
    const parsed: unknown = JSON.parse(raw, (key, value) => {
      if (UNSAFE_JSON_KEYS.has(key)) {
        throw new ApiError(400, 'JSON contains disallowed property names.', 'invalid_json');
      }
      return value;
    });
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new ApiError(400, 'Request body must be a JSON object.', 'invalid_json');
    }
    return parsed as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'Request body contains invalid JSON.', 'invalid_json');
  }
}

export async function readJsonBody<T>(request: IncomingMessage, limit = 64 * 1024): Promise<T> {
  const buffer = await readBody(request, limit);
  if (!buffer.length) return {} as T;
  return parseSafeJsonObject<T>(buffer.toString('utf8'), limit);
}

export function parsePageValue(value: string | null, fallback: number): number {
  if (value == null) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new RangeError('Pagination values must be non-negative integers.');
  }
  return parsed;
}

export function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ApiError(400, 'Malformed URL path encoding.', 'invalid_url');
  }
}

export function decodeHeader(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] ?? '' : value ?? '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function clientIp(request: IncomingMessage): string {
  return request.socket.remoteAddress ?? 'unknown';
}
