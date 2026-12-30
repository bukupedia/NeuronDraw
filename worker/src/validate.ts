import { z } from 'zod';
import { ApiError } from './errors';
import type { ModelConfig } from './types';

/** Generous for a 2048-character prompt plus a handful of numeric parameters. */
export const MAX_BODY_BYTES = 16 * 1024;

const PARAM_ORDER = ['steps', 'width', 'height', 'seed', 'guidance'] as const;
export type ParamName = (typeof PARAM_ORDER)[number];
export type NumericParams = Partial<Record<ParamName, number>>;

const envelopeSchema = z.strictObject({
  model: z.string().min(1),
  prompt: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export interface GenerateRequest {
  model: string;
  prompt: string;
  params: Record<string, unknown>;
}

function mediaType(header: string | null): string {
  const [type] = (header ?? '').split(';');
  return (type ?? '').trim().toLowerCase();
}

async function readBodyText(request: Request): Promise<string> {
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
      throw new ApiError('payload_too_large', `Request body must be ${MAX_BODY_BYTES} bytes or fewer.`);
    }
  }

  const body = request.body;
  if (body === null) throw new ApiError('invalid_input', 'A JSON request body is required.');

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new ApiError('payload_too_large', `Request body must be ${MAX_BODY_BYTES} bytes or fewer.`);
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/**
 * Enforce JSON-only requests: strict Content-Type, a hard byte cap applied
 * before parsing, and a strict envelope shape (no unknown top-level fields).
 */
export async function readGenerateRequest(request: Request): Promise<GenerateRequest> {
  if (mediaType(request.headers.get('content-type')) !== 'application/json') {
    throw new ApiError('unsupported_media_type', 'Content-Type must be application/json.');
  }

  const text = await readBodyText(request);
  if (text.trim() === '') throw new ApiError('invalid_input', 'A JSON request body is required.');

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError('invalid_input', 'Body must be valid JSON.');
  }

  const result = envelopeSchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
    throw new ApiError('invalid_input', `Body must match { model, prompt, params? }. ${path}${issue?.message ?? ''}`.trim());
  }

  return {
    model: result.data.model,
    prompt: result.data.prompt,
    params: result.data.params ?? {},
  };
}

export function validatePrompt(model: ModelConfig, prompt: string): string {
  const value = prompt.trim();
  if (value === '') throw new ApiError('invalid_input', 'Prompt must not be empty.');
  if (value.length > model.promptMaxLength) {
    throw new ApiError('invalid_input', `Prompt must be ${model.promptMaxLength} characters or fewer.`);
  }
  return value;
}

/**
 * Reject any parameter the model does not support instead of dropping it, then
 * apply the configured limits. `guidance` is only required to be a finite
 * number: the provider documents a float but no range, so no bounds are invented.
 */
export function validateParams(model: ModelConfig, params: Record<string, unknown>): NumericParams {
  const validated: NumericParams = {};

  for (const [key, value] of Object.entries(params)) {
    const name = key as ParamName;
    if (!PARAM_ORDER.includes(name) || !model.supports[name]) {
      throw new ApiError('invalid_input', `Parameter "${key}" is not supported by ${model.id}.`);
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ApiError('invalid_input', `Parameter "${name}" must be a finite number.`);
    }
    if (name === 'guidance') {
      validated.guidance = value;
      continue;
    }
    if (!Number.isInteger(value)) {
      throw new ApiError('invalid_input', `Parameter "${name}" must be an integer.`);
    }
    const limit = model.limits[name];
    if (limit !== null) {
      if (limit.min !== null && value < limit.min) {
        throw new ApiError('invalid_input', `Parameter "${name}" must be at least ${limit.min}.`);
      }
      if (limit.max !== null && value > limit.max) {
        throw new ApiError('invalid_input', `Parameter "${name}" must be at most ${limit.max}.`);
      }
    }
    validated[name] = value;
  }

  return validated;
}
