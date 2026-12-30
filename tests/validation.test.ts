import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import modelsJson from '../src/data/models.json' with { type: 'json' };
import { ModelsFileSchema } from '../src/lib/schemas.ts';
import {
  promptLimitNote,
  toClientModel,
  validateGenerateInput,
  validateParams,
  validatePrompt,
  type ClientModelConfig,
} from '../src/lib/validation.ts';

// Same validation the page runs at load time, so the fixtures are the production shape.
const modelsFile = ModelsFileSchema.parse(modelsJson);
const byId = new Map(modelsFile.models.map((model) => [model.id, toClientModel(model)]));
const schnell = byId.get('flux-1-schnell') as ClientModelConfig;
const klein4b = byId.get('flux-2-klein-4b') as ClientModelConfig;
const klein9b = byId.get('flux-2-klein-9b') as ClientModelConfig;

describe('prompt validation', () => {
  it('trims and accepts a normal prompt', () => {
    const result = validatePrompt(schnell, '  a lighthouse  ');
    assert.deepEqual(result, { ok: true, value: 'a lighthouse' });
  });

  it('rejects an empty or whitespace-only prompt', () => {
    for (const prompt of ['', '   ', '\n\t']) {
      const result = validatePrompt(schnell, prompt);
      assert.equal(result.ok, false);
      assert.equal(result.ok === false && result.field, 'prompt');
    }
  });

  it('accepts exactly the maximum length and rejects one more character', () => {
    assert.equal(validatePrompt(schnell, 'x'.repeat(2048)).ok, true);

    const tooLong = validatePrompt(schnell, 'x'.repeat(2049));
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong.ok === false && tooLong.field, 'prompt');
  });

  it('documents the klein cap as an app-level limit', () => {
    assert.match(promptLimitNote(klein4b), /app-level/);
    assert.match(promptLimitNote(schnell), /provider schema/);
  });
});

describe('parameter validation', () => {
  it('rejects parameters the model does not support instead of dropping them', () => {
    for (const name of ['width', 'height', 'seed', 'guidance']) {
      const result = validateParams(schnell, { [name]: '5' });
      assert.equal(result.ok, false, `${name} should be rejected for schnell`);
      assert.equal(result.ok === false && result.field, name);
      assert.match(result.ok === false ? result.message : '', /not supported/);
    }
  });

  it('ignores blank optional inputs', () => {
    const result = validateParams(schnell, { steps: '4', width: '', seed: '   ' });
    assert.deepEqual(result, { ok: true, value: { steps: 4 } });
  });

  it('rejects steps outside 1-8 and non-integers', () => {
    for (const steps of ['0', '9', '4.5', 'abc']) {
      assert.equal(validateParams(schnell, { steps }).ok, false, `steps=${steps}`);
    }
    assert.deepEqual(validateParams(schnell, { steps: '1' }), { ok: true, value: { steps: 1 } });
    assert.deepEqual(validateParams(schnell, { steps: '8' }), { ok: true, value: { steps: 8 } });
  });

  it('rejects steps for klein, where the provider fixes them', () => {
    const result = validateParams(klein4b, { steps: '4' });
    assert.equal(result.ok, false);
    assert.match(result.ok === false ? result.message : '', /not supported/);
  });

  it('accepts integers within 256-1920 and rejects everything else', () => {
    assert.deepEqual(validateParams(klein4b, { width: '512', height: '640' }), {
      ok: true,
      value: { width: 512, height: 640 },
    });
    assert.deepEqual(validateParams(klein9b, { width: '256', height: '1920' }), {
      ok: true,
      value: { width: 256, height: 1920 },
    });

    for (const width of ['255', '1921', '300.5', '-1']) {
      assert.equal(validateParams(klein4b, { width }).ok, false, `width=${width}`);
    }
  });

  it('accepts any integer seed and rejects fractional or non-numeric seeds', () => {
    assert.deepEqual(validateParams(klein4b, { seed: '123456789' }), { ok: true, value: { seed: 123456789 } });
    for (const seed of ['1.5', 'abc']) {
      assert.equal(validateParams(klein4b, { seed }).ok, false, `seed=${seed}`);
    }
  });

  it('accepts any finite guidance without inventing bounds', () => {
    assert.deepEqual(validateParams(klein4b, { guidance: '3' }), { ok: true, value: { guidance: 3 } });
    assert.deepEqual(validateParams(klein4b, { guidance: '2.5' }), { ok: true, value: { guidance: 2.5 } });
    assert.deepEqual(validateParams(klein4b, { guidance: '150' }), { ok: true, value: { guidance: 150 } });

    for (const guidance of ['abc', 'Infinity']) {
      assert.equal(validateParams(klein4b, { guidance }).ok, false, `guidance=${guidance}`);
    }
  });

  it('rejects unknown parameter names', () => {
    const result = validateParams(schnell, { negative_prompt: 'blurry' });
    assert.equal(result.ok, false);
    assert.match(result.ok === false ? result.message : '', /Unknown parameter/);
  });

  it('combines prompt and parameter validation', () => {
    assert.deepEqual(validateGenerateInput(schnell, ' a cat ', { steps: '4' }), {
      ok: true,
      value: { prompt: 'a cat', params: { steps: 4 } },
    });

    assert.equal(validateGenerateInput(schnell, '', {}).ok, false);
    assert.equal(validateGenerateInput(schnell, 'a cat', { width: '512' }).ok, false);
  });
});
