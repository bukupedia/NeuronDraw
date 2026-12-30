import { describe, expect, it } from 'vitest';
import { createWorker } from '../src/index';
import { MODELS } from '../src/models';
import type { Env, ModelConfig } from '../src/types';
import {
  ALLOWED_ORIGIN,
  type ErrorBody,
  type ImageBody,
  generateRequest,
  makeEnv,
  PNG_BASE64,
} from './helpers';

const worker = createWorker();

function call(request: Request, env: Env = makeEnv()): Promise<Response> {
  return worker.fetch(request, env);
}

function get(path: string, headers: Record<string, string> = {}): Request {
  return new Request(`https://api.neuron.test${path}`, { headers });
}

describe('health endpoint', () => {
  it('returns ok and public model metadata', async () => {
    const response = await call(get('/health', { origin: ALLOWED_ORIGIN }));
    expect(response.status).toBe(200);

    const body = (await response.json()) as { ok: boolean; models: Array<Record<string, unknown>> };
    expect(body.ok).toBe(true);
    expect(body.models).toHaveLength(3);
    expect(Object.keys(body.models[0]!).sort()).toEqual(['enabled', 'id', 'label', 'supports', 'transport']);
    expect(JSON.stringify(body)).not.toMatch(/secret|app_secret|allowed_origin/i);
  });

  it('also serves GET /', async () => {
    const response = await call(get('/'));
    expect(response.status).toBe(200);
    expect(((await response.json()) as { ok: boolean }).ok).toBe(true);
  });

  it('echoes the exact allowed origin and always varies on Origin', async () => {
    const response = await call(get('/health', { origin: ALLOWED_ORIGIN }));
    expect(response.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(response.headers.get('vary')).toContain('Origin');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('omits Access-Control-Allow-Origin for non-browser callers', async () => {
    const response = await call(get('/health'));
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('vary')).toContain('Origin');
  });

  it('rejects a disallowed origin with 403 and no ACAO header', async () => {
    const response = await call(get('/health', { origin: 'https://evil.example' }));
    expect(response.status).toBe(403);
    const body = (await response.json()) as ErrorBody;
    expect(body.error.code).toBe('forbidden_origin');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('vary')).toContain('Origin');
  });

  it('rejects an origin that only shares the allowlisted path prefix', async () => {
    const response = await call(get('/health', { origin: `${ALLOWED_ORIGIN}/NeuronDraw` }));
    expect(response.status).toBe(403);
  });

  it('rejects the opaque "null" origin', async () => {
    const response = await call(get('/health', { origin: 'null' }));
    expect(response.status).toBe(403);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('requires an exact host and port match', async () => {
    const response = await call(get('/health', { origin: 'https://bukupedia.github.io:8443' }));
    expect(response.status).toBe(403);
  });

  it('returns 405 for a non-GET request', async () => {
    const response = await call(new Request('https://api.neuron.test/health', { method: 'POST' }));
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });

  it('returns 404 for unknown paths', async () => {
    const response = await call(get('/nope'));
    expect(response.status).toBe(404);
    expect(((await response.json()) as ErrorBody).error.code).toBe('not_found');
  });
});

describe('CORS preflight', () => {
  function preflight(origin: string): Request {
    return new Request('https://api.neuron.test/api/generate', {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,x-app-key',
      },
    });
  }

  it('answers 204 with allow headers for a listed origin', async () => {
    const response = await call(preflight('http://localhost:4321'));
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:4321');
    expect(response.headers.get('access-control-allow-methods')).toContain('POST');
    expect(response.headers.get('access-control-allow-headers')).toContain('X-App-Key');
    expect(response.headers.get('vary')).toContain('Origin');
  });

  it('runs before auth so unauthenticated preflights succeed', async () => {
    const response = await call(preflight(ALLOWED_ORIGIN), makeEnv({ APP_SECRET: 'super-secret' }));
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
  });

  it('rejects a disallowed origin', async () => {
    const response = await call(preflight('https://evil.example'));
    expect(response.status).toBe(403);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('POST /api/generate', () => {
  it('returns a normalized image for schnell', async () => {
    const calls: Array<{ model: string; inputs: unknown }> = [];
    const env = makeEnv({
      AI: {
        run: async (model, inputs) => {
          calls.push({ model, inputs });
          return { image: PNG_BASE64 };
        },
      },
    });

    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }, { origin: ALLOWED_ORIGIN }),
      env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);

    const body = (await response.json()) as ImageBody;
    expect(body.image).toBe(PNG_BASE64);
    expect(body.mime).toBe('image/png');
    expect(body.ext).toBe('png');
    expect(body.model).toBe('flux-1-schnell');
    expect(body.width).toBeNull();
    expect(body.height).toBeNull();
    expect(typeof body.ms).toBe('number');

    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBe('@cf/black-forest-labs/flux-1-schnell');
    expect(calls[0]!.inputs).toEqual({ prompt: 'a cat' });
  });

  it('marks image responses and errors as non-cacheable and non-sniffable', async () => {
    const okEnv = makeEnv({ AI: { run: async () => ({ image: PNG_BASE64 }) } });
    const ok = await call(generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }), okEnv);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');

    const rejected = await call(
      new Request('https://api.neuron.test/api/generate', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: 'a cat',
      }),
    );
    expect(rejected.status).toBe(415);
    expect(rejected.headers.get('cache-control')).toBe('no-store');
    expect(rejected.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('returns requested dimensions for klein and sends multipart', async () => {
    const calls: Array<{ model: string; inputs: unknown }> = [];
    const env = makeEnv({
      AI: {
        run: async (model, inputs) => {
          calls.push({ model, inputs });
          return { image: PNG_BASE64 };
        },
      },
    });

    const response = await call(
      generateRequest({ model: 'flux-2-klein-4b', prompt: 'a dog', params: { width: 512, height: 640, seed: 7 } }),
      env,
    );
    expect(response.status).toBe(200);

    const body = (await response.json()) as ImageBody;
    expect(body.width).toBe(512);
    expect(body.height).toBe(640);

    const inputs = calls[0]!.inputs as { multipart: { contentType: string } };
    expect(inputs.multipart.contentType).toMatch(/^multipart\/form-data; boundary=-+/);
  });

  it('rejects a non-JSON content type with 415', async () => {
    const request = new Request('https://api.neuron.test/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'prompt=a cat',
    });
    const response = await call(request);
    expect(response.status).toBe(415);
    expect(((await response.json()) as ErrorBody).error.code).toBe('unsupported_media_type');
  });

  it('rejects malformed JSON with 400', async () => {
    const request = new Request('https://api.neuron.test/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"model":',
    });
    const response = await call(request);
    expect(response.status).toBe(400);
    expect(((await response.json()) as ErrorBody).error.code).toBe('invalid_input');
  });

  it('rejects an oversized body with 413', async () => {
    const response = await call(generateRequest({ model: 'flux-1-schnell', prompt: 'x'.repeat(20_000) }));
    expect(response.status).toBe(413);
    expect(((await response.json()) as ErrorBody).error.code).toBe('payload_too_large');
  });

  it.each([
    ['unknown model', { model: 'flux-9-ultra', prompt: 'a cat' }],
    ['unsupported parameter', { model: 'flux-1-schnell', prompt: 'a cat', params: { seed: 1 } }],
    ['out-of-range steps', { model: 'flux-1-schnell', prompt: 'a cat', params: { steps: 12 } }],
    ['steps on klein', { model: 'flux-2-klein-4b', prompt: 'a cat', params: { steps: 4 } }],
    ['empty prompt', { model: 'flux-1-schnell', prompt: '   ' }],
  ])('rejects %s with 400 invalid_input', async (_label, body) => {
    const response = await call(generateRequest(body));
    expect(response.status).toBe(400);
    expect(((await response.json()) as ErrorBody).error.code).toBe('invalid_input');
  });

  it('rejects a disabled model with 403 model_disabled', async () => {
    const models: ModelConfig[] = MODELS.map((model) =>
      model.id === 'flux-2-klein-4b' ? { ...model, enabled: false } : model,
    );
    const scoped = createWorker({ models });
    const response = await scoped.fetch(
      generateRequest({ model: 'flux-2-klein-4b', prompt: 'a cat' }),
      makeEnv({ ALLOWED_ORIGIN: undefined }),
    );
    expect(response.status).toBe(403);
    expect(((await response.json()) as ErrorBody).error.code).toBe('model_disabled');
  });

  it('rejects a non-POST method with 405', async () => {
    const response = await call(get('/api/generate'));
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toContain('POST');
  });
});

describe('optional X-App-Key gate', () => {
  const secret = 'test-secret-value';

  it('is disabled when APP_SECRET is unset', async () => {
    const response = await call(generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }), makeEnv());
    expect(response.status).toBe(200);
  });

  it('is disabled when APP_SECRET is an empty string', async () => {
    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }),
      makeEnv({ APP_SECRET: '' }),
    );
    expect(response.status).toBe(200);
  });

  it('rejects a missing key with 401', async () => {
    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }),
      makeEnv({ APP_SECRET: secret }),
    );
    expect(response.status).toBe(401);
    expect(((await response.json()) as ErrorBody).error.code).toBe('unauthorized');
  });

  it('rejects a wrong key with 401', async () => {
    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }, { 'x-app-key': 'nope' }),
      makeEnv({ APP_SECRET: secret }),
    );
    expect(response.status).toBe(401);
  });

  it('accepts the matching key', async () => {
    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }, { 'x-app-key': secret }),
      makeEnv({ APP_SECRET: secret }),
    );
    expect(response.status).toBe(200);
  });
});

describe('rate limiting binding', () => {
  it('returns 429 with Retry-After when the binding denies', async () => {
    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }),
      makeEnv({ RATE_LIMITER: { limit: async () => ({ success: false }) } }),
    );
    expect(response.status).toBe(429);
    const body = (await response.json()) as ErrorBody;
    expect(body.error.code).toBe('quota_or_rate');
    expect(response.headers.get('retry-after')).toBe('60');
  });

  it('passes through when the binding allows and keys on the client IP', async () => {
    const keys: string[] = [];
    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }, { 'cf-connecting-ip': '203.0.113.7' }),
      makeEnv({
        RATE_LIMITER: {
          limit: async ({ key }) => {
            keys.push(key);
            return { success: true };
          },
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(keys).toEqual(['203.0.113.7']);
  });

  it('skips the binding entirely when it is not configured', async () => {
    const response = await call(generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }), makeEnv());
    expect(response.status).toBe(200);
  });
});

describe('upstream error mapping', () => {
  function failingEnv(message: string): Env {
    return makeEnv({
      AI: {
        run: async () => {
          throw new Error(message);
        },
      },
    });
  }

  it('maps 3036 to 429 quota_or_rate with a reset hint', async () => {
    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }),
      failingEnv(
        'AiError: 3036: You have used up your daily free allocation of 10,000 neurons. Please upgrade to Workers Paid.',
      ),
    );
    expect(response.status).toBe(429);
    const body = (await response.json()) as ErrorBody;
    expect(body.error.code).toBe('quota_or_rate');
    expect(body.error.retryAfter).toBeGreaterThan(0);
    expect(response.headers.get('retry-after')).not.toBeNull();
  });

  it('keeps 4006 as a quota alias', async () => {
    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }),
      failingEnv('4006: quota exhausted'),
    );
    expect(response.status).toBe(429);
    expect(((await response.json()) as ErrorBody).error.code).toBe('quota_or_rate');
  });

  it('maps 3040 (out of capacity) to 503 temporarily_unavailable', async () => {
    const response = await call(
      generateRequest({ model: 'flux-2-klein-4b', prompt: 'a cat' }),
      failingEnv('AiError: 3040: Capacity temporarily exceeded, please try again.'),
    );
    expect(response.status).toBe(503);
    const body = (await response.json()) as ErrorBody;
    expect(body.error.code).toBe('temporarily_unavailable');
    expect(body.error.retryAfter).toBe(30);
  });

  it.each(['3007', '3008'])('maps %s to 504 timeout', async (code) => {
    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }),
      failingEnv(`${code}: Request timeout`),
    );
    expect(response.status).toBe(504);
    expect(((await response.json()) as ErrorBody).error.code).toBe('timeout');
  });

  it('maps a safety rejection to 422 without suggesting a bypass', async () => {
    const response = await call(
      generateRequest({ model: 'flux-2-klein-4b', prompt: 'a cat' }),
      failingEnv('Request blocked by safety filter: content policy violation'),
    );
    expect(response.status).toBe(422);
    const body = (await response.json()) as ErrorBody;
    expect(body.error.code).toBe('rejected_by_provider');
    expect(body.error.message).not.toMatch(/bypass|jailbreak|disable.?filter/i);
  });

  it('maps an unknown upstream failure to a sanitized 502', async () => {
    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }),
      failingEnv('500 Internal Server Error at https://internal.example/v1?token=abc'),
    );
    expect(response.status).toBe(502);
    const text = await response.text();
    const body = JSON.parse(text) as ErrorBody;
    expect(body.error.code).toBe('upstream');
    expect(text).not.toMatch(/token=abc|internal\.example|at \w+\./);
    expect(Object.keys(body.error).sort()).toEqual(['code', 'message']);
  });

  it('returns 504 when the inference exceeds the budget', async () => {
    const scoped = createWorker({ aiTimeoutMs: 5 });
    const response = await scoped.fetch(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }),
      makeEnv({
        ALLOWED_ORIGIN: undefined,
        AI: {
          run: () => new Promise((resolve) => setTimeout(() => resolve({ image: PNG_BASE64 }), 50)),
        },
      }),
    );
    expect(response.status).toBe(504);
    expect(((await response.json()) as ErrorBody).error.code).toBe('timeout');
  });

  it('rejects an unusable upstream image with 502', async () => {
    const response = await call(
      generateRequest({ model: 'flux-1-schnell', prompt: 'a cat' }),
      makeEnv({ AI: { run: async () => ({ image: 'not-base64!!' }) } }),
    );
    expect(response.status).toBe(502);
  });
});
