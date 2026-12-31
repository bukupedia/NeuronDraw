import type { ModelConfig, PublicModel } from './types';

/**
 * Runtime model registry. Kept in sync with src/data/models.json by
 * test/parity.test.ts, which fails on any drift in id, modelId, label,
 * enabled, transport, supports, limits, or defaults.
 */
export const MODELS: readonly ModelConfig[] = [
  {
    id: 'flux-1-schnell',
    modelId: '@cf/black-forest-labs/flux-1-schnell',
    label: 'FLUX.1 schnell',
    enabled: true,
    transport: 'json',
    supports: { width: false, height: false, steps: true, seed: false, guidance: false, imageInput: false },
    promptMaxLength: 2048,
    limits: {
      steps: { min: 1, max: 8 },
      width: null,
      height: null,
      seed: null,
      guidance: null,
    },
    defaults: { steps: 4 },
  },
  {
    id: 'flux-2-klein-4b',
    modelId: '@cf/black-forest-labs/flux-2-klein-4b',
    label: 'FLUX.2 klein 4B',
    enabled: true,
    transport: 'multipart',
    supports: { width: true, height: true, steps: false, seed: true, guidance: true, imageInput: true },
    promptMaxLength: 2048,
    limits: {
      steps: null,
      width: { min: 256, max: 1920 },
      height: { min: 256, max: 1920 },
      seed: { min: null, max: null },
      guidance: { min: null, max: null },
    },
    defaults: { width: 1024, height: 768 },
  },
  {
    id: 'flux-2-klein-9b',
    modelId: '@cf/black-forest-labs/flux-2-klein-9b',
    label: 'FLUX.2 klein 9B',
    enabled: true,
    transport: 'multipart',
    supports: { width: true, height: true, steps: false, seed: true, guidance: true, imageInput: true },
    promptMaxLength: 2048,
    limits: {
      steps: null,
      width: { min: 256, max: 1920 },
      height: { min: 256, max: 1920 },
      seed: { min: null, max: null },
      guidance: { min: null, max: null },
    },
    defaults: { width: 1024, height: 768 },
  },
];

export const DEFAULT_MODEL_ID = 'flux-1-schnell';

export function findModel(models: readonly ModelConfig[], id: string): ModelConfig | undefined {
  return models.find((model) => model.id === id);
}

export function publicModels(models: readonly ModelConfig[] = MODELS): PublicModel[] {
  return models.map(({ id, label, enabled, transport, supports }) => ({
    id,
    label,
    enabled,
    transport,
    supports: { ...supports },
  }));
}
