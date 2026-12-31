import { ApiError } from './errors';

export interface NormalizedImage {
  /** Raw base64 without any `data:` prefix. */
  base64: string;
  mime: 'image/png' | 'image/webp' | 'image/jpeg';
  ext: 'png' | 'webp' | 'jpg';
}

const SIGNATURES: ReadonlyArray<{ prefix: string; mime: NormalizedImage['mime']; ext: NormalizedImage['ext'] }> = [
  { prefix: 'iVBOR', mime: 'image/png', ext: 'png' },
  { prefix: 'UklGR', mime: 'image/webp', ext: 'webp' },
  { prefix: '/9j/', mime: 'image/jpeg', ext: 'jpg' },
];

const DATA_URL_PREFIX = /^data:[^;,]*;base64,/i;
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/;

function invalidOutput(): ApiError {
  return new ApiError('upstream', 'The image model returned an unexpected response. Please try again.');
}

/**
 * Accept the base64 image Workers AI returns, strip an optional `data:` prefix,
 * and identify the format from magic bytes. Unknown or malformed payloads are a
 * 502 - never silently labelled JPEG.
 */
export function normalizeImagePayload(raw: unknown): NormalizedImage {
  let value: unknown = raw;

  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const nested = record['result'];
    if (typeof record['image'] === 'string') {
      value = record['image'];
    } else if (nested !== null && typeof nested === 'object') {
      // The REST API wraps results as { result: { image } }; the binding returns { image }.
      value = (nested as Record<string, unknown>)['image'];
    }
  }

  if (typeof value !== 'string') throw invalidOutput();

  const base64 = value.trim().replace(DATA_URL_PREFIX, '');
  // A remainder of 1 can never be valid base64; unpadded output (remainder 2 or 3) is accepted.
  if (base64 === '' || !BASE64_BODY.test(base64) || base64.length % 4 === 1) throw invalidOutput();

  for (const signature of SIGNATURES) {
    if (base64.startsWith(signature.prefix)) {
      return { base64, mime: signature.mime, ext: signature.ext };
    }
  }
  throw invalidOutput();
}
