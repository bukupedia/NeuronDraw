import { ApiError, errorPayload } from './errors';

const BASE_HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

function buildHeaders(cors: Record<string, string>, extra: Record<string, string> = {}): Headers {
  const headers = new Headers(BASE_HEADERS);
  for (const [name, value] of Object.entries(cors)) headers.set(name, value);
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  return headers;
}

export function jsonResponse(
  body: unknown,
  status: number,
  cors: Record<string, string>,
  extra: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), { status, headers: buildHeaders(cors, extra) });
}

export function errorResponse(error: ApiError, cors: Record<string, string>): Response {
  const extra: Record<string, string> = {};
  if (error.retryAfter !== undefined) extra['retry-after'] = String(error.retryAfter);
  return jsonResponse(errorPayload(error), error.status, cors, extra);
}

export function emptyResponse(status: number, cors: Record<string, string>): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(cors)) headers.set(name, value);
  headers.set('cache-control', 'no-store');
  return new Response(null, { status, headers });
}
