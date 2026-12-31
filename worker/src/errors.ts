export type ErrorCode =
  | 'invalid_input'
  | 'unauthorized'
  | 'forbidden_origin'
  | 'model_disabled'
  | 'not_found'
  | 'method_not_allowed'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'rejected_by_provider'
  | 'quota_or_rate'
  | 'upstream'
  | 'temporarily_unavailable'
  | 'timeout';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  invalid_input: 400,
  unauthorized: 401,
  forbidden_origin: 403,
  model_disabled: 403,
  not_found: 404,
  method_not_allowed: 405,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rejected_by_provider: 422,
  quota_or_rate: 429,
  upstream: 502,
  temporarily_unavailable: 503,
  timeout: 504,
};

const DAILY_QUOTA_MESSAGE =
  'The daily Workers AI allocation for this account is exhausted. Try again after the daily reset.';
const RATE_MESSAGE = 'Too many requests right now. Please wait a moment and try again.';
const TEMP_MESSAGE = 'The image model is temporarily unavailable. Please try again shortly.';
const REJECTED_MESSAGE = 'The model provider rejected this prompt. Try a different prompt.';
const TIMEOUT_MESSAGE = 'The model did not respond in time. Try again or pick a faster model.';
const UPSTREAM_MESSAGE = 'The image model returned an unexpected response. Please try again.';

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryAfter?: number;

  constructor(code: ErrorCode, message: string, options: { status?: number; retryAfter?: number } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = options.status ?? STATUS_BY_CODE[code];
    if (options.retryAfter !== undefined) this.retryAfter = options.retryAfter;
  }
}

export interface ErrorPayload {
  error: {
    code: ErrorCode;
    message: string;
    retryAfter?: number;
  };
}

export function errorPayload(error: ApiError): ErrorPayload {
  const payload: ErrorPayload = { error: { code: error.code, message: error.message } };
  if (error.retryAfter !== undefined) payload.error.retryAfter = error.retryAfter;
  return payload;
}

function secondsUntilUtcMidnight(now: number = Date.now()): number {
  const date = new Date(now);
  const nextReset = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  return Math.max(60, Math.ceil((nextReset - now) / 1000));
}

function describeUpstream(raw: unknown): { text: string; code: string | null } {
  if (typeof raw === 'string') return { text: raw, code: null };
  if (raw !== null && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    const text = typeof record.message === 'string' ? record.message : '';
    const code =
      typeof record.code === 'string' || typeof record.code === 'number' ? String(record.code) : null;
    return { text, code };
  }
  return { text: '', code: null };
}

/**
 * Map a Workers AI failure onto the public error taxonomy. Deliberately returns
 * generic messages: upstream text, headers, and stack traces never reach clients.
 * No retries happen here - the caller decides, and the client shows a cooldown.
 *
 * Internal codes follow the Workers AI error table:
 * 3036 (daily 10,000-neuron allocation exhausted, HTTP 429), 3040 (capacity
 * exceeded, HTTP 429), 5035/3023 (plan or account block), 3007/3008 (timeout).
 * 4006 is not in the published table but is kept as a quota alias because it was
 * reported in the field; both quota paths reset at 00:00 UTC.
 */
export function classifyUpstreamError(raw: unknown): ApiError {
  const { text, code } = describeUpstream(raw);
  const haystack = `${code ?? ''} ${text}`;
  const internalCode = /\b(3036|4006|3040|5035|3023|3007|3008)\b/.exec(haystack)?.[1] ?? null;

  switch (internalCode) {
    case '3036':
    case '4006':
      return new ApiError('quota_or_rate', DAILY_QUOTA_MESSAGE, { retryAfter: secondsUntilUtcMidnight() });
    case '3040':
    case '5035':
    case '3023':
      return new ApiError('temporarily_unavailable', TEMP_MESSAGE, { retryAfter: 30 });
    case '3007':
    case '3008':
      return new ApiError('timeout', TIMEOUT_MESSAGE);
    default:
      break;
  }

  if (/\b429\b/.test(haystack)) {
    return new ApiError('quota_or_rate', RATE_MESSAGE, { retryAfter: 60 });
  }
  if (/safety|nsfw|not safe|content policy|policy violation|blocked|moderat|refus|filter/i.test(text)) {
    return new ApiError('rejected_by_provider', REJECTED_MESSAGE);
  }
  if (/timeout|timed out|abort/i.test(text)) {
    return new ApiError('timeout', TIMEOUT_MESSAGE);
  }
  return new ApiError('upstream', UPSTREAM_MESSAGE);
}

export function timeoutError(): ApiError {
  return new ApiError('timeout', TIMEOUT_MESSAGE);
}
