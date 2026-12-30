import { describe, expect, it } from 'vitest';
import { findModel, MODELS } from '../src/models';
import { readGenerateRequest, validateParams, validatePrompt, MAX_BODY_BYTES } from '../src/validate';
import { expectApiError } from './helpers';

const schnell = findModel(MODELS, 'flux-1-schnell')!;

function request(body: string, headers: Record<string, string> = {}): Request {
  return new Request('https://api.neuron.test/api/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

describe('request envelope validation', () => {
  it('parses a minimal body', async () => {
    const parsed = await readGenerateRequest(request(JSON.stringify({ model: 'flux-1-schnell', prompt: 'a cat' })));
    expect(parsed).toEqual({ model: 'flux-1-schnell', prompt: 'a cat', params: {} });
  });

  it('parses params', async () => {
    const parsed = await readGenerateRequest(
      request(JSON.stringify({ model: 'flux-2-klein-4b', prompt: 'a cat', params: { width: 512 } })),
    );
    expect(parsed.params).toEqual({ width: 512 });
  });

  it.each(['text/plain', 'application/x-www-form-urlencoded', ''])('rejects Content-Type %s', async (type) => {
    const headers: Record<string, string> = type === '' ? { 'content-type': '' } : { 'content-type': type };
    await expectApiError(() => readGenerateRequest(request('{}', headers)), 'unsupported_media_type');
  });

  it('accepts a charset parameter on the JSON content type', async () => {
    const parsed = await readGenerateRequest(
      request('{"model":"flux-1-schnell","prompt":"a cat"}', { 'content-type': 'application/json; charset=utf-8' }),
    );
    expect(parsed.model).toBe('flux-1-schnell');
  });

  it('rejects malformed JSON', async () => {
    await expectApiError(() => readGenerateRequest(request('{"model":')), 'invalid_input');
  });

  it('rejects an empty body', async () => {
    await expectApiError(() => readGenerateRequest(request('')), 'invalid_input');
  });

  it('rejects unknown top-level fields such as image input', async () => {
    await expectApiError(
      () => readGenerateRequest(request(JSON.stringify({ model: 'flux-2-klein-4b', prompt: 'x', input_image_0: 'abc' }))),
      'invalid_input',
    );
  });

  it('rejects a missing prompt', async () => {
    await expectApiError(() => readGenerateRequest(request(JSON.stringify({ model: 'flux-1-schnell' }))), 'invalid_input');
  });

  it('rejects a body larger than the cap', async () => {
    const huge = JSON.stringify({ model: 'flux-1-schnell', prompt: 'x'.repeat(MAX_BODY_BYTES) });
    expect(huge.length).toBeGreaterThan(MAX_BODY_BYTES);
    await expectApiError(() => readGenerateRequest(request(huge)), 'payload_too_large');
  });

  it('rejects a declared Content-Length above the cap before reading', async () => {
    const declared = new Request('https://api.neuron.test/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(MAX_BODY_BYTES + 1) },
      body: '{}',
    });
    await expectApiError(() => readGenerateRequest(declared), 'payload_too_large');
  });
});

describe('prompt validation', () => {
  it('trims and accepts a normal prompt', () => {
    expect(validatePrompt(schnell, '  a cat  ')).toBe('a cat');
  });

  it.each(['', '   ', '\n\t'])('rejects empty prompt %j', async (prompt) => {
    await expectApiError(() => validatePrompt(schnell, prompt), 'invalid_input');
  });

  it('accepts exactly the maximum length', () => {
    expect(validatePrompt(schnell, 'x'.repeat(2048))).toHaveLength(2048);
  });

  it('rejects a prompt above the maximum length', async () => {
    await expectApiError(() => validatePrompt(schnell, 'x'.repeat(2049)), 'invalid_input');
  });
});

describe('parameter validation', () => {
  it('rejects unknown parameter names', async () => {
    await expectApiError(() => validateParams(schnell, { negative_prompt: 'blurry' }), 'invalid_input');
  });

  it('rejects non-numeric values', async () => {
    await expectApiError(() => validateParams(schnell, { steps: '4' }), 'invalid_input');
  });

  it('allows arbitrary integer seeds', () => {
    expect(validateParams(findModel(MODELS, 'flux-2-klein-4b')!, { seed: 123456789 })).toEqual({ seed: 123456789 });
  });
});
