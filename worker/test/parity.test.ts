import { describe, expect, it } from 'vitest';
import modelsFile from '../../src/data/models.json';
import { DEFAULT_MODEL_ID, MODELS, publicModels } from '../src/models';
import type { NumericLimit } from '../src/types';

const PARAMS = ['steps', 'width', 'height', 'seed', 'guidance'] as const;

describe('worker registry parity with src/data/models.json', () => {
  it('covers exactly the same models in the same order', () => {
    expect(MODELS.map((model) => model.id)).toEqual(modelsFile.models.map((model) => model.id));
  });

  it('keeps the default model in sync', () => {
    expect(DEFAULT_MODEL_ID).toBe(modelsFile.defaultModelId);
  });

  it.each(modelsFile.models.map((model) => [model.id, model] as const))('matches data for %s', (id, source) => {
    const worker = MODELS.find((model) => model.id === id);
    expect(worker).toBeDefined();
    if (worker === undefined) return;

    expect(worker.modelId).toBe(source.modelId);
    expect(worker.label).toBe(source.label);
    expect(worker.enabled).toBe(source.enabled);
    expect(worker.transport).toBe(source.transport);
    expect(worker.supports).toEqual(source.supports);
    expect(worker.defaults).toEqual(source.defaults);
    expect(worker.promptMaxLength).toBe(source.limits.promptMaxLength.max);

    for (const param of PARAMS) {
      const sourceLimit = source.limits[param];
      const workerLimit = worker.limits[param];
      if (sourceLimit === null) {
        expect(workerLimit).toBeNull();
      } else {
        const expected: NumericLimit = { min: sourceLimit.min, max: sourceLimit.max };
        expect(workerLimit).toEqual(expected);
      }
    }
  });

  it('exposes only public metadata from the health projection', () => {
    for (const model of publicModels()) {
      expect(Object.keys(model).sort()).toEqual(['enabled', 'id', 'label', 'supports', 'transport']);
    }
  });
});
