const SECRET_PATTERNS = [
  /(Bearer\s+)[A-Za-z0-9._-]+/gi,
  /(client_id=)[^&\s]+/gi,
  /(api[_-]?key=)[^&\s]+/gi,
  /(gsk_)[A-Za-z0-9]+/gi,
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '$1[redacted]');
  }
  return out;
}

export function logInfo(scope: string, message: string, meta?: Record<string, unknown>): void {
  if (meta) {
    console.info(`[${scope}] ${message}`, sanitizeMeta(meta));
  } else {
    console.info(`[${scope}] ${message}`);
  }
}

export function logWarn(scope: string, message: string, meta?: Record<string, unknown>): void {
  if (meta) {
    console.warn(`[${scope}] ${message}`, sanitizeMeta(meta));
  } else {
    console.warn(`[${scope}] ${message}`);
  }
}

export function logError(scope: string, message: string, error?: unknown): void {
  const detail = error instanceof Error ? redactSecrets(error.message) : String(error ?? '');
  console.error(`[${scope}] ${message}${detail ? `: ${detail}` : ''}`);
}

function sanitizeMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (/token|secret|password|pin|authorization|cookie|key/i.test(k)) {
      clean[k] = '[redacted]';
    } else if (typeof v === 'string') {
      clean[k] = redactSecrets(v);
    } else {
      clean[k] = v;
    }
  }
  return clean;
}
