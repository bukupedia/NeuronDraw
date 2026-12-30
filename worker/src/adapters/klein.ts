import { ApiError } from '../errors';
import type { ModelConfig } from '../types';
import type { NumericParams } from '../validate';
import type { AdapterResult } from './types';

/**
 * FLUX.2 klein models use multipart/form-data even for prompt-only requests.
 * Steps are fixed at 4 by the Workers AI build, so `steps` is rejected rather
 * than silently ignored. FormData does not expose its boundary, so the body is
 * serialized through a Response to obtain a matching Content-Type header.
 */
export function prepareKleinInput(model: ModelConfig, prompt: string, params: NumericParams): AdapterResult {
  if ('steps' in params) {
    throw new ApiError('invalid_input', `Parameter "steps" is not supported by ${model.id}.`);
  }

  const width = params.width ?? model.defaults.width ?? null;
  const height = params.height ?? model.defaults.height ?? null;

  const form = new FormData();
  form.append('prompt', prompt);
  if (width !== null) form.append('width', String(width));
  if (height !== null) form.append('height', String(height));
  if (params.seed !== undefined) form.append('seed', String(params.seed));
  if (params.guidance !== undefined) form.append('guidance', String(params.guidance));

  const serialized = new Response(form);
  const contentType = serialized.headers.get('content-type');
  const body = serialized.body;
  if (contentType === null || body === null) {
    throw new ApiError('upstream', 'Could not serialize the multipart request.');
  }

  return {
    inputs: { multipart: { body, contentType } },
    width,
    height,
  };
}
