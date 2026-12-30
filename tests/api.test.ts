import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import modelsJson from '../src/data/models.json' with { type: 'json' };
import { ModelsFileSchema } from '../src/lib/schemas.ts';
import {
  DEFAULT_TIMEOUT_MS,
  WorkerApiError,
  buildPayload,
  checkHealth,
  generateImage,
  normalizeWorkerUrl,
  type GeneratePayload,
} from '../src/lib/api.ts';
import { toClientModel, type ClientModelConfig } from '../src/lib/validation.ts';

// Same validation the page runs at load time, so the fixtures are the production shape.
const modelsFile = ModelsFileSchema.parse(modelsJson);
const byId = new Map(modelsFile.models.map((model) => [model.id, toClientModel(model)]));
const schnell = byId.get('flux-1-schnell') as ClientModelConfig;
const klein4b = byId.get('flux-2-klein-4b') as ClientModelConfig;

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

interface Captured {
  url: string;
  init: RequestInit | undefined;
  headers: Headers;
  body: unknown;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function makeFetch(responder: (captured: Captured, call: number) => Promise<Response> | Response) {
  const calls: Captured[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const captured: Captured = { url, init, headers, body };
    calls.push(captured);
    return responder(captured, calls.length);
  };
  return { fetchImpl, calls };
}

const payload: GeneratePayload = { model: 'flux-1-schnell', prompt: 'a lighthouse', params: { steps: 4 } };

describe('payload shaping', () => {
  it('sends only parameters the model supports', () => {
    assert.deepEqual(buildPayload(schnell, 'a cat', { steps: 4, width: 512, seed: 7 }), {
      model: 'flux-1-schnell',
      prompt: 'a cat',
      params: { steps: 4 },
    });

    assert.deepEqual(buildPayload(klein4b, 'a cat', { width: 512, height: 640, guidance: 3.5 }), {
      model: 'flux-2-klein-4b',
      prompt: 'a cat',
      params: { width: 512, height: 640, guidance: 3.5 },
    });
  });

  it('omits params entirely for a prompt-only request', () => {
    assert.deepEqual(buildPayload(schnell, 'a cat', {}), { model: 'flux-1-schnell', prompt: 'a cat', params: {} });
  });
});

describe('Worker URL handling', () => {
  it('strips trailing slashes', () => {
    assert.equal(normalizeWorkerUrl(' https://example.workers.dev/// '), 'https://example.workers.dev');
  });

  it('rejects empty and non-http URLs', () => {
    for (const url of ['', '   ', 'example.workers.dev', 'ftp://example.com']) {
      assert.throws(() => normalizeWorkerUrl(url), WorkerApiError, `url=${url}`);
    }
  });

  it('rejects script, data, and file schemes before any request is built', () => {
    const rejected = [
      'javascript:alert(document.cookie)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'blob:https://example.workers.dev/1234',
      '//example.workers.dev',
      'https://',
    ];

    for (const url of rejected) {
      assert.throws(
        () => normalizeWorkerUrl(url),
        (error: unknown) => error instanceof WorkerApiError && error.code === 'not_configured',
        `url=${url}`,
      );
    }
  });

  it('rejects a URL that embeds credentials', () => {
    assert.throws(() => normalizeWorkerUrl('https://user:pass@example.workers.dev'), WorkerApiError);
    assert.throws(() => normalizeWorkerUrl('https://user@example.workers.dev'), WorkerApiError);
  });

  it('accepts an uppercase scheme, a mounted path, and a local port', () => {
    assert.equal(normalizeWorkerUrl('HTTPS://example.workers.dev/proxy'), 'HTTPS://example.workers.dev/proxy');
    assert.equal(normalizeWorkerUrl('http://localhost:8787//'), 'http://localhost:8787');
  });

  it('accepts the slashless http form the URL parser normalizes', () => {
    // `new URL('http:host')` resolves to `http://host/`, so it is a real origin, not a bypass.
    assert.equal(normalizeWorkerUrl('http:example.workers.dev'), 'http:example.workers.dev');
  });
});

describe('generateImage transport', () => {
  it('posts JSON to /api/generate with no key header by default', async () => {
    const { fetchImpl, calls } = makeFetch(() =>
      jsonResponse(200, { image: PNG_BASE64, mime: 'image/png', ext: 'png', model: 'flux-1-schnell', width: null, height: null, ms: 1200 }),
    );

    const result = await generateImage(payload, { workerUrl: 'https://example.workers.dev/', fetchImpl });

    assert.deepEqual(result, {
      image: PNG_BASE64,
      mime: 'image/png',
      ext: 'png',
      model: 'flux-1-schnell',
      width: null,
      height: null,
      ms: 1200,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, 'https://example.workers.dev/api/generate');
    assert.equal(calls[0]?.init?.method, 'POST');
    assert.equal(calls[0]?.headers.get('content-type'), 'application/json');
    assert.equal(calls[0]?.headers.get('x-app-key'), null);
    assert.deepEqual(calls[0]?.body, payload);
  });

  it('adds X-App-Key only when one is provided', async () => {
    const responder = () =>
      jsonResponse(200, { image: PNG_BASE64, mime: 'image/png', ext: 'png', model: 'flux-1-schnell', width: null, height: null, ms: 10 });

    const withoutKey = makeFetch(responder);
    await generateImage(payload, { workerUrl: 'https://example.workers.dev', fetchImpl: withoutKey.fetchImpl });
    assert.equal(withoutKey.calls[0]?.headers.get('x-app-key'), null);

    const withKey = makeFetch(responder);
    await generateImage(payload, { workerUrl: 'https://example.workers.dev', appKey: 'secret-key', fetchImpl: withKey.fetchImpl });
    assert.equal(withKey.calls[0]?.headers.get('x-app-key'), 'secret-key');

    const blankKey = makeFetch(responder);
    await generateImage(payload, { workerUrl: 'https://example.workers.dev', appKey: '   ', fetchImpl: blankKey.fetchImpl });
    assert.equal(blankKey.calls[0]?.headers.get('x-app-key'), null);
  });

  it('never retries a failed request', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(503, { error: { code: 'temporarily_unavailable', message: 'busy' } }));
    await assert.rejects(() => generateImage(payload, { workerUrl: 'https://example.workers.dev', fetchImpl }), WorkerApiError);
    assert.equal(calls.length, 1, 'exactly one attempt');
  });
});

describe('error envelope parsing', () => {
  const cases: Array<{ status: number; code: string; retryAfter?: number }> = [
    { status: 400, code: 'invalid_input' },
    { status: 401, code: 'unauthorized' },
    { status: 403, code: 'forbidden_origin' },
    { status: 403, code: 'model_disabled' },
    { status: 422, code: 'rejected_by_provider' },
    { status: 429, code: 'quota_or_rate', retryAfter: 90 },
    { status: 502, code: 'upstream' },
    { status: 503, code: 'temporarily_unavailable' },
    { status: 504, code: 'timeout' },
  ];

  for (const testCase of cases) {
    it(`maps HTTP ${testCase.status} ${testCase.code}`, async () => {
      const error: Record<string, unknown> = { code: testCase.code, message: 'server says no' };
      if (testCase.retryAfter !== undefined) error.retryAfter = testCase.retryAfter;

      const { fetchImpl } = makeFetch(() => jsonResponse(testCase.status, { error }));
      const caught = await generateImage(payload, { workerUrl: 'https://example.workers.dev', fetchImpl }).catch((reason: unknown) => reason);

      assert.ok(caught instanceof WorkerApiError, 'expected WorkerApiError');
      assert.equal(caught.code, testCase.code);
      assert.equal(caught.status, testCase.status);
      assert.equal(caught.message, 'server says no');
      assert.equal(caught.retryAfter, testCase.retryAfter ?? null);
    });
  }

  it('falls back to the status when the body is not the expected envelope', async () => {
    const { fetchImpl } = makeFetch(() => new Response('<html>gateway</html>', { status: 500 }));
    const caught = await generateImage(payload, { workerUrl: 'https://example.workers.dev', fetchImpl }).catch((reason: unknown) => reason);
    assert.ok(caught instanceof WorkerApiError);
    assert.equal(caught.code, 'upstream');
    assert.equal(caught.status, 500);
    assert.doesNotMatch(caught.message, /gateway/);
  });

  it('rejects a success body with an unusable payload', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse(200, { image: PNG_BASE64, mime: 'image/gif', ext: 'gif' }));
    const caught = await generateImage(payload, { workerUrl: 'https://example.workers.dev', fetchImpl }).catch((reason: unknown) => reason);
    assert.ok(caught instanceof WorkerApiError);
    assert.equal(caught.code, 'bad_response');
  });

  it('rejects a non-JSON success body', async () => {
    const { fetchImpl } = makeFetch(() => new Response('not json', { status: 200 }));
    const caught = await generateImage(payload, { workerUrl: 'https://example.workers.dev', fetchImpl }).catch((reason: unknown) => reason);
    assert.ok(caught instanceof WorkerApiError);
    assert.equal(caught.code, 'bad_response');
  });
});

describe('timeout and cancel', () => {
  function hangingFetch(): { fetchImpl: typeof fetch; abortedAt: () => number | null } {
    let abortedAt: number | null = null;
    const fetchImpl = (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          abortedAt = Date.now();
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    return { fetchImpl: fetchImpl as unknown as typeof fetch, abortedAt: () => abortedAt };
  }

  it('reports a timeout after the configured budget and aborts the request', async () => {
    const hanging = hangingFetch();
    const started = Date.now();
    const caught = await generateImage(payload, {
      workerUrl: 'https://example.workers.dev',
      fetchImpl: hanging.fetchImpl,
      timeoutMs: 20,
    }).catch((reason: unknown) => reason);

    assert.ok(caught instanceof WorkerApiError);
    assert.equal(caught.code, 'timeout');
    assert.ok(Date.now() - started < 1000);
    assert.notEqual(hanging.abortedAt(), null, 'the fetch signal must be aborted');
  });

  it('distinguishes a caller cancel from a timeout', async () => {
    const hanging = hangingFetch();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);

    const caught = await generateImage(payload, {
      workerUrl: 'https://example.workers.dev',
      fetchImpl: hanging.fetchImpl,
      signal: controller.signal,
      timeoutMs: 5000,
    }).catch((reason: unknown) => reason);

    assert.ok(caught instanceof WorkerApiError);
    assert.equal(caught.code, 'cancelled');
  });

  it('defaults to a 60 second budget', () => {
    assert.equal(DEFAULT_TIMEOUT_MS, 60_000);
  });

  it('maps a network failure to a typed error', async () => {
    const fetchImpl = async (): Promise<Response> => {
      throw new TypeError('Failed to fetch');
    };
    const caught = await generateImage(payload, {
      workerUrl: 'https://example.workers.dev',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }).catch((reason: unknown) => reason);

    assert.ok(caught instanceof WorkerApiError);
    assert.equal(caught.code, 'network');
  });
});

describe('health check', () => {
  it('reads public model metadata', async () => {
    const { fetchImpl, calls } = makeFetch(() =>
      jsonResponse(200, {
        ok: true,
        models: [
          { id: 'flux-1-schnell', label: 'FLUX.1 schnell', enabled: true, transport: 'json', supports: {} },
          { id: 'flux-2-klein-4b', label: 'FLUX.2 klein 4B', enabled: false, transport: 'multipart' },
        ],
      }),
    );

    const result = await checkHealth({ workerUrl: 'https://example.workers.dev', appKey: 'secret-key', fetchImpl });
    assert.equal(calls[0]?.url, 'https://example.workers.dev/health');
    assert.equal(calls[0]?.init?.method, 'GET');
    assert.equal(calls[0]?.headers.get('x-app-key'), null, 'health check must never send the app key');
    assert.deepEqual(result.models, [
      { id: 'flux-1-schnell', label: 'FLUX.1 schnell', enabled: true, transport: 'json' },
      { id: 'flux-2-klein-4b', label: 'FLUX.2 klein 4B', enabled: false, transport: 'multipart' },
    ]);
  });

  it('rejects an unexpected health payload', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse(200, { ok: 'yes' }));
    const caught = await checkHealth({ workerUrl: 'https://example.workers.dev', fetchImpl }).catch((reason: unknown) => reason);
    assert.ok(caught instanceof WorkerApiError);
    assert.equal(caught.code, 'bad_response');
  });
});
