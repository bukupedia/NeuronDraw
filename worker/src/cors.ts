const DEFAULT_ALLOWED_ORIGINS = ['https://bukupedia.github.io', 'http://localhost:4321', 'http://127.0.0.1:4321'];

function normalizeOrigin(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * A browser sends a serialized origin: scheme + host + optional port, nothing
 * else. Anything with a path, query, fragment, or the opaque `null` value is
 * malformed or non-browser and is rejected rather than normalized into a match.
 */
function parseRequestOrigin(raw: string): string | null {
  const origin = normalizeOrigin(raw);
  if (origin === null) return null;
  try {
    const url = new URL(raw.trim());
    if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return null;
  } catch {
    return null;
  }
  return origin;
}

/**
 * Parse ALLOWED_ORIGIN into exact origins. Entries with a path are reduced to
 * their origin (a path never takes part in the comparison) and a warning is
 * logged so misconfiguration is visible in `wrangler tail`.
 */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === '') return [...DEFAULT_ALLOWED_ORIGINS];

  const origins: string[] = [];
  for (const entry of raw.split(',')) {
    const origin = normalizeOrigin(entry);
    if (origin === null) {
      console.warn('[cors] ignoring invalid ALLOWED_ORIGIN entry');
      continue;
    }
    try {
      const url = new URL(entry.trim());
      if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
        console.warn(`[cors] ALLOWED_ORIGIN entry has a path, comparing origin only: ${origin}`);
      }
    } catch {
      /* normalizeOrigin already handled parse failures */
    }
    if (!origins.includes(origin)) origins.push(origin);
  }
  return origins;
}

export interface CorsResult {
  /** True when the request may proceed (always true for non-browser callers). */
  allowed: boolean;
  /** Normalized browser origin, or null when the request carries no Origin header. */
  origin: string | null;
  /** Headers to merge into every response. Always includes `Vary: Origin`. */
  headers: Record<string, string>;
}

/**
 * CORS is a browser policy, not authentication: any non-browser client can send
 * a forged Origin header. Never treat an allowed origin as proof of identity.
 */
export function resolveCors(request: Request, allowedOrigins: readonly string[]): CorsResult {
  const rawOrigin = request.headers.get('Origin');
  if (rawOrigin === null || rawOrigin.trim() === '') {
    // Non-browser caller (curl, server-to-server): no ACAO header, no rejection.
    return { allowed: true, origin: null, headers: { Vary: 'Origin' } };
  }

  const origin = parseRequestOrigin(rawOrigin);
  const allowed = origin !== null && allowedOrigins.includes(origin);
  const headers: Record<string, string> = { Vary: 'Origin' };

  if (allowed) {
    // Echo the exact matched origin; never fall back to allowedOrigins[0].
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, X-App-Key';
    headers['Access-Control-Max-Age'] = '600';
  }

  return { allowed, origin, headers };
}
