import { ApiError } from '../errors';
import type { ModelConfig } from '../types';
import type { NumericParams } from '../validate';
import type { AdapterResult } from './types';

/**
 * FLUX.1 schnell takes a JSON body and the provider schema is
 * `additionalProperties: false`, so any parameter other than `prompt`/`steps`
 * would be rejected upstream. Validation rejects them first; this assertion
 * keeps the adapter safe if it is ever called directly.
 */
export function prepareSchnellInput(model: ModelConfig, prompt: string, params: NumericParams): AdapterResult {
  for (const key of Object.keys(params)) {
    if (key !== 'steps') {
      throw new ApiError('invalid_input', `Parameter "${key}" is not supported by ${model.id}.`);
    }
  }

  const inputs: Record<string, unknown> = { prompt };
  if (params.steps !== undefined) inputs['steps'] = params.steps;

  return { inputs, width: null, height: null };
}
