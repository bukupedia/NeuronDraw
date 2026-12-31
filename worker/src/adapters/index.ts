import type { ModelConfig } from '../types';
import type { NumericParams } from '../validate';
import { prepareKleinInput } from './klein';
import { prepareSchnellInput } from './schnell';
import type { AdapterResult } from './types';

export type { AdapterResult } from './types';

/**
 * Unified adapter entry point. Transport differences live in the per-model
 * adapters so the request handler stays transport-agnostic.
 */
export function prepareModelInput(model: ModelConfig, prompt: string, params: NumericParams): AdapterResult {
  switch (model.transport) {
    case 'json':
      return prepareSchnellInput(model, prompt, params);
    case 'multipart':
      return prepareKleinInput(model, prompt, params);
  }
}
