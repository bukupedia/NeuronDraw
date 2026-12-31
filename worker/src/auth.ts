const encoder = new TextEncoder();

async function sha256(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return new Uint8Array(digest);
}

type SubtleCryptoWithTimingSafeEqual = SubtleCrypto & {
  timingSafeEqual?: (a: ArrayBufferView, b: ArrayBufferView) => boolean;
};

/**
 * Compare two secrets in constant time without leaking their lengths. Both
 * inputs are hashed to 32-byte digests first, so the comparison always runs over
 * equal-length buffers. workerd exposes `crypto.subtle.timingSafeEqual`; Node
 * (used by the unit tests) does not, hence the portable XOR fallback over the
 * equal-length digests. No `node:crypto` import - this must run on workerd.
 */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([sha256(a), sha256(b)]);

  const subtle = crypto.subtle as SubtleCryptoWithTimingSafeEqual;
  if (typeof subtle.timingSafeEqual === 'function') return subtle.timingSafeEqual(left, right);

  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

export type AppKeyStatus = 'disabled' | 'ok' | 'missing' | 'invalid';

/** The X-App-Key gate is fully inert until APP_SECRET is configured. */
export async function appKeyStatus(request: Request, secret: string | undefined): Promise<AppKeyStatus> {
  if (secret === undefined || secret === '') return 'disabled';

  const supplied = request.headers.get('X-App-Key');
  if (supplied === null) return 'missing';
  return (await constantTimeEqual(supplied, secret)) ? 'ok' : 'invalid';
}
