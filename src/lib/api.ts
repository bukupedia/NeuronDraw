import { isAllowedExtension, isAllowedMime, type AllowedExtension, type AllowedMime } from './image';
import { PARAM_NAMES, type ClientModelConfig } from './validation';

export const DEFAULT_TIMEOUT_MS = 60_000;

export type ApiErrorCode =
  | 'not_configured'
  | 'invalid_input'
  | 'unauthorized'
  | 'forbidden_origin'
  | 'model_disabled'
  | 'unsupported_media_type'
  | 'payload_too_large'
  | 'not_found'
  | 'method_not_allowed'
  | 'rejected_by_provider'
  | 'quota_or_rate'
  | 'upstream'
  | 'temporarily_unavailable'
  | 'timeout'
  | 'network'
  | 'cancelled'
  | 'bad_response';

const KNOWN_CODES: readonly ApiErrorCode[] = [
  'not_configured',
  'invalid_input',
  'unauthorized',
  'forbidden_origin',
  'model_disabled',
  'unsupported_media_type',
  'payload_too_large',
  'not_found',
  'method_not_allowed',
  'rejected_by_provider',
  'quota_or_rate',
  'upstream',
  'temporarily_unavailable',
  'timeout',
  'network',
  'cancelled',
  'bad_response',
];

export class WorkerApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number | null;
  readonly retryAfter: number | null;

  constructor(code: ApiErrorCode, message: string, options: { status?: number; retryAfter?: number } = {}) {
    super(message);
    this.name = 'WorkerApiError';
    this.code = code;
    this.status = options.status ?? null;
    this.retryAfter = options.retryAfter ?? null;
  }
}

export interface GeneratePayload {
  model: string;
  prompt: string;
  params: Record<string, number>;
}

export interface GenerateResult {
  image: string;
  mime: AllowedMime;
  ext: AllowedExtension;
  model: string;
  width: number | null;
  height: number | null;
  ms: number;
}

export interface HealthModel {
  id: string;
  label: string;
  enabled: boolean;
  transport: string;
}

export interface HealthResult {
  ok: boolean;
  models: HealthModel[];
}

export interface RequestOptions {
  workerUrl: string;
  appKey?: string;
  /** Caller cancel handle (Cancel button, navigation, new request). */
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Injectable for tests and local harnesses. */
  fetchImpl?: typeof fetch;
}

/** Only parameters the selected model supports reach the wire. */
export function buildPayload(
  model: ClientModelConfig,
  prompt: string,
  params: Readonly<Record<string, number>>,
): GeneratePayload {
  const supported: Record<string, number> = {};
  for (const name of PARAM_NAMES) {
    if (!model.supports[name]) continue;
    const value = params[name];
    if (value !== undefined) supported[name] = value;
  }
  return { model: model.id, prompt, params: supported };
}

const WORKER_URL_SCHEME_MESSAGE = 'The Worker URL must be an absolute http:// or https:// URL.';

/**
 * Only absolute http(s) URLs are usable, and only they are ever persisted.
 * Parsing instead of prefix-matching rejects `javascript:`, `data:`, `file:`,
 * protocol-relative values, and URLs without a host; embedded credentials are
 * refused so a password never reaches `localStorage` or the request line.
 */
export function normalizeWorkerUrl(workerUrl: string): string {
  const trimmed = workerUrl.trim().replace(/\/+$/, '');
  if (trimmed === '') throw new WorkerApiError('not_configured', 'No Worker URL configured.');

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new WorkerApiError('not_configured', WORKER_URL_SCHEME_MESSAGE);
  }

  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.hostname === '') {
    throw new WorkerApiError('not_configured', WORKER_URL_SCHEME_MESSAGE);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new WorkerApiError('not_configured', 'The Worker URL must not embed credentials.');
  }
  return trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function badResponse(): WorkerApiError {
  return new WorkerApiError('bad_response', 'The Worker returned an unexpected response.');
}

function mapStatusToCode(status: number): ApiErrorCode {
  switch (status) {
    case 400:
      return 'invalid_input';
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden_origin';
    case 404:
      return 'not_found';
    case 405:
      return 'method_not_allowed';
    case 413:
      return 'payload_too_large';
    case 415:
      return 'unsupported_media_type';
    case 422:
      return 'rejected_by_provider';
    case 429:
      return 'quota_or_rate';
    case 503:
      return 'temporarily_unavailable';
    case 504:
      return 'timeout';
    default:
      return status >= 500 ? 'upstream' : 'bad_response';
  }
}

function parseErrorEnvelope(body: unknown): { code: ApiErrorCode; message: string; retryAfter?: number } | null {
  if (!isRecord(body) || !isRecord(body['error'])) return null;
  const error = body['error'];
  const code = error['code'];
  if (typeof code !== 'string' || !(KNOWN_CODES as readonly string[]).includes(code)) return null;
  const retryAfter = error['retryAfter'];
  return {
    code: code as ApiErrorCode,
    message: typeof error['message'] === 'string' && error['message'] !== '' ? error['message'] : 'Request failed.',
    ...(typeof retryAfter === 'number' && Number.isFinite(retryAfter) ? { retryAfter } : {}),
  };
}

export function parseGenerateResult(body: unknown): GenerateResult {
  if (!isRecord(body)) throw badResponse();
  const { image, mime, ext, model, width, height, ms } = body;

  if (typeof image !== 'string' || image === '') throw badResponse();
  if (!isAllowedMime(mime)) throw badResponse();
  if (!isAllowedExtension(ext)) throw badResponse();
  if (typeof model !== 'string' || model === '') throw badResponse();
  if (width !== null && typeof width !== 'number') throw badResponse();
  if (height !== null && typeof height !== 'number') throw badResponse();
  if (typeof ms !== 'number' || !Number.isFinite(ms)) throw badResponse();

  return { image, mime, ext, model, width, height, ms };
}

async function performRequest(url: string, init: RequestInit, options: RequestOptions): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new WorkerApiError('network', 'This browser cannot reach the Worker.');

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  let cancelled = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onCallerAbort = (): void => {
    cancelled = true;
    controller.abort();
  };

  if (options.signal !== undefined) {
    if (options.signal.aborted) {
      cancelled = true;
      controller.abort();
    } else {
      options.signal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal, mode: 'cors', credentials: 'omit' });
    const text = await response.text();

    let body: unknown = null;
    if (text.trim() !== '') {
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }

    if (!response.ok) {
      const envelope = parseErrorEnvelope(body);
      if (envelope !== null) {
        throw new WorkerApiError(envelope.code, envelope.message, {
          status: response.status,
          ...(envelope.retryAfter !== undefined ? { retryAfter: envelope.retryAfter } : {}),
        });
      }
      const code = mapStatusToCode(response.status);
      throw new WorkerApiError(code, `The Worker responded with HTTP ${response.status}.`, { status: response.status });
    }

    if (body === undefined) throw new WorkerApiError('bad_response', 'The Worker returned a non-JSON response.');
    return body;
  } catch (error) {
    if (error instanceof WorkerApiError) throw error;
    if (timedOut) throw new WorkerApiError('timeout', 'The request timed out.');
    if (cancelled) throw new WorkerApiError('cancelled', 'Generation cancelled.');
    throw new WorkerApiError(
      'network',
      'Could not reach the Worker. Check the Worker URL, that it is deployed, and that this origin is allowlisted.',
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onCallerAbort);
  }
}

function buildHeaders(appKey: string | undefined): Headers {
  const headers = new Headers({ 'content-type': 'application/json', accept: 'application/json' });
  const key = appKey?.trim() ?? '';
  if (key !== '') headers.set('x-app-key', key);
  return headers;
}

/** Single attempt, no retries: a failed generation must never spend extra Neurons. */
export async function generateImage(payload: GeneratePayload, options: RequestOptions): Promise<GenerateResult> {
  const base = normalizeWorkerUrl(options.workerUrl);
  const body = await performRequest(
    `${base}/api/generate`,
    { method: 'POST', headers: buildHeaders(options.appKey), body: JSON.stringify(payload) },
    options,
  );
  return parseGenerateResult(body);
}

export async function checkHealth(options: RequestOptions): Promise<HealthResult> {
  const base = normalizeWorkerUrl(options.workerUrl);
  const body = await performRequest(`${base}/health`, { method: 'GET', headers: { accept: 'application/json' } }, options);

  if (!isRecord(body) || body['ok'] !== true || !Array.isArray(body['models'])) {
    throw new WorkerApiError('bad_response', 'The Worker health check returned an unexpected response.');
  }

  const models: HealthModel[] = [];
  for (const entry of body['models']) {
    if (!isRecord(entry) || typeof entry['id'] !== 'string') continue;
    models.push({
      id: entry['id'],
      label: typeof entry['label'] === 'string' ? entry['label'] : entry['id'],
      enabled: entry['enabled'] === true,
      transport: typeof entry['transport'] === 'string' ? entry['transport'] : 'unknown',
    });
  }

  return { ok: true, models };
}
