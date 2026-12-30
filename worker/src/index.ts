import { prepareModelInput } from './adapters';
import { appKeyStatus } from './auth';
import { parseAllowedOrigins, resolveCors } from './cors';
import { ApiError, classifyUpstreamError, timeoutError } from './errors';
import { emptyResponse, errorResponse, jsonResponse } from './http';
import { MODELS, findModel, publicModels } from './models';
import { normalizeImagePayload } from './normalize';
import type { Env, ModelConfig } from './types';
import { readGenerateRequest, validateParams, validatePrompt } from './validate';

export interface WorkerOptions {
  /** Overridable registry so tests can exercise disabled models without touching data files. */
  models?: readonly ModelConfig[];
  /** Wall-clock budget for a single inference. */
  aiTimeoutMs?: number;
  now?: () => number;
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) return pathname.replace(/\/+$/, '');
  return pathname;
}

/**
 * The binding has no cancellation API, so a timeout rejects the request while
 * the upstream call continues and is simply discarded.
 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(timeoutError()), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function createWorker(options: WorkerOptions = {}) {
  const models = options.models ?? MODELS;
  const aiTimeoutMs = options.aiTimeoutMs ?? 60_000;
  const now = options.now ?? (() => Date.now());

  async function handleGenerate(request: Request, env: Env, corsHeaders: Record<string, string>): Promise<Response> {
    try {
      // Auth runs before validation so unauthenticated callers learn nothing about the body schema.
      const keyStatus = await appKeyStatus(request, env.APP_SECRET);
      if (keyStatus === 'missing') throw new ApiError('unauthorized', 'Missing X-App-Key header.');
      if (keyStatus === 'invalid') throw new ApiError('unauthorized', 'Invalid X-App-Key header.');

      if (env.RATE_LIMITER) {
        // Coarse per-IP key: Cloudflare recommends user-scoped keys, but this anonymous
        // endpoint has no stable user identity yet. Unverified on the Workers Free plan.
        const key = request.headers.get('CF-Connecting-IP') ?? 'unknown';
        const { success } = await env.RATE_LIMITER.limit({ key });
        if (!success) {
          throw new ApiError('quota_or_rate', 'Too many requests right now. Please wait a moment and try again.', {
            retryAfter: 60,
          });
        }
      }

      const body = await readGenerateRequest(request);
      const model = findModel(models, body.model);
      if (model === undefined) throw new ApiError('invalid_input', 'Unknown model.');
      if (!model.enabled) throw new ApiError('model_disabled', `${model.label} is not available right now.`);

      const prompt = validatePrompt(model, body.prompt);
      const params = validateParams(model, body.params);
      const { inputs, width, height } = prepareModelInput(model, prompt, params);

      const startedAt = now();
      const raw = await withTimeout(env.AI.run(model.modelId, inputs), aiTimeoutMs);
      const image = normalizeImagePayload(raw);
      const elapsed = Math.max(0, now() - startedAt);

      return jsonResponse(
        { image: image.base64, mime: image.mime, ext: image.ext, model: model.id, width, height, ms: elapsed },
        200,
        corsHeaders,
      );
    } catch (error) {
      if (error instanceof ApiError) return errorResponse(error, corsHeaders);

      // Log only non-sensitive identifiers; upstream messages may echo request details.
      const code = (error as { code?: unknown } | null)?.code;
      console.error('[generate] upstream failure', { code: typeof code === 'string' || typeof code === 'number' ? code : null });
      return errorResponse(classifyUpstreamError(error), corsHeaders);
    }
  }

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);
      const path = normalizePath(url.pathname);
      const cors = resolveCors(request, parseAllowedOrigins(env.ALLOWED_ORIGIN));
      const isKnownPath = path === '/' || path === '/health' || path === '/api/generate';

      if (request.method === 'OPTIONS') {
        // Preflight is answered before any auth check: browsers never send credentials here.
        if (!cors.allowed) {
          return errorResponse(new ApiError('forbidden_origin', 'Origin is not allowed.'), cors.headers);
        }
        if (!isKnownPath) return errorResponse(new ApiError('not_found', 'Not found.'), cors.headers);
        return emptyResponse(204, cors.headers);
      }

      if (!cors.allowed) {
        return errorResponse(new ApiError('forbidden_origin', 'Origin is not allowed.'), cors.headers);
      }

      if (path === '/' || path === '/health') {
        if (request.method !== 'GET') {
          return jsonResponse(
            { error: { code: 'method_not_allowed', message: 'Use GET.' } },
            405,
            cors.headers,
            { allow: 'GET' },
          );
        }
        return jsonResponse({ ok: true, models: publicModels(models) }, 200, cors.headers);
      }

      if (path === '/api/generate') {
        if (request.method !== 'POST') {
          return jsonResponse(
            { error: { code: 'method_not_allowed', message: 'Use POST.' } },
            405,
            cors.headers,
            { allow: 'POST, OPTIONS' },
          );
        }
        return handleGenerate(request, env, cors.headers);
      }

      return errorResponse(new ApiError('not_found', 'Not found.'), cors.headers);
    },
  };
}

export default createWorker();
