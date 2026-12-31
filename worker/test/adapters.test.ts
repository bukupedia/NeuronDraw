import { describe, expect, it } from 'vitest';
import { prepareModelInput } from '../src/adapters';
import { prepareKleinInput } from '../src/adapters/klein';
import { prepareSchnellInput } from '../src/adapters/schnell';
import { ApiError } from '../src/errors';
import { findModel, MODELS } from '../src/models';
import type { NumericParams } from '../src/validate';
import { validateParams } from '../src/validate';
import { expectApiError, readStream } from './helpers';

const schnell = findModel(MODELS, 'flux-1-schnell')!;
const klein4b = findModel(MODELS, 'flux-2-klein-4b')!;
const klein9b = findModel(MODELS, 'flux-2-klein-9b')!;

describe('schnell JSON adapter', () => {
  it('sends only the prompt by default', () => {
    const result = prepareSchnellInput(schnell, 'a cat', {});
    expect(result.inputs).toEqual({ prompt: 'a cat' });
    expect(result.width).toBeNull();
    expect(result.height).toBeNull();
  });

  it('includes steps when provided', () => {
    const params = validateParams(schnell, { steps: 8 });
    expect(prepareSchnellInput(schnell, 'a cat', params).inputs).toEqual({ prompt: 'a cat', steps: 8 });
  });

  it.each(['seed', 'width', 'height', 'guidance'])('rejects unsupported parameter %s', async (param) => {
    await expectApiError(() => validateParams(schnell, { [param]: 1 }), 'invalid_input');
  });

  it('rejects unsupported parameters inside the adapter too', async () => {
    await expectApiError(() => prepareSchnellInput(schnell, 'a cat', { seed: 1 } as NumericParams), 'invalid_input');
  });

  it.each([0, 9, 4.5])('rejects steps value %s', async (steps) => {
    await expectApiError(() => validateParams(schnell, { steps }), 'invalid_input');
  });

  it('accepts the documented step bounds', () => {
    expect(validateParams(schnell, { steps: 1 }).steps).toBe(1);
    expect(validateParams(schnell, { steps: 8 }).steps).toBe(8);
  });

  it('routes by transport', () => {
    expect(prepareModelInput(schnell, 'a cat', {}).inputs).toEqual({ prompt: 'a cat' });
  });
});

describe('klein multipart adapter', () => {
  it('serializes multipart with a boundary and the prompt field', async () => {
    const result = prepareKleinInput(klein4b, 'a dog', {});
    const multipart = result.inputs as { multipart: { body: ReadableStream<Uint8Array>; contentType: string } };

    expect(multipart.multipart.contentType).toMatch(/^multipart\/form-data; boundary=.+/);
    expect(multipart.multipart.body).toBeInstanceOf(ReadableStream);

    const body = await readStream(multipart.multipart.body);
    expect(body).toContain('name="prompt"');
    expect(body).toContain('a dog');
    expect(body).toContain(`--${multipart.multipart.contentType.split('boundary=')[1]}`);
  });

  it('applies the documented width/height defaults', async () => {
    const result = prepareKleinInput(klein4b, 'a dog', {});
    expect(result.width).toBe(1024);
    expect(result.height).toBe(768);

    const multipart = result.inputs as { multipart: { body: ReadableStream<Uint8Array> } };
    const body = await readStream(multipart.multipart.body);
    expect(body).toContain('name="width"');
    expect(body).toContain('1024');
    expect(body).toContain('name="height"');
    expect(body).toContain('768');
  });

  it('forwards explicit width, height, seed, and guidance as form fields', async () => {
    const params = validateParams(klein9b, { width: 512, height: 640, seed: 42, guidance: 2.5 });
    const result = prepareKleinInput(klein9b, 'a dog', params);
    expect(result.width).toBe(512);
    expect(result.height).toBe(640);

    const multipart = result.inputs as { multipart: { body: ReadableStream<Uint8Array> } };
    const body = await readStream(multipart.multipart.body);
    expect(body).toMatch(/name="width"\r\n\r\n512/);
    expect(body).toMatch(/name="height"\r\n\r\n640/);
    expect(body).toMatch(/name="seed"\r\n\r\n42/);
    expect(body).toMatch(/name="guidance"\r\n\r\n2\.5/);
  });

  it('omits seed and guidance when not supplied', async () => {
    const result = prepareKleinInput(klein4b, 'a dog', {});
    const multipart = result.inputs as { multipart: { body: ReadableStream<Uint8Array> } };
    const body = await readStream(multipart.multipart.body);
    expect(body).not.toContain('name="seed"');
    expect(body).not.toContain('name="guidance"');
  });

  it('rejects steps because klein fixes them at 4', async () => {
    await expectApiError(() => validateParams(klein4b, { steps: 4 }), 'invalid_input');
    await expectApiError(() => prepareKleinInput(klein4b, 'a dog', { steps: 4 } as NumericParams), 'invalid_input');
  });

  it('accepts integers and floats for guidance but not non-finite values', () => {
    expect(validateParams(klein4b, { guidance: 3 }).guidance).toBe(3);
    expect(validateParams(klein4b, { guidance: 3.5 }).guidance).toBe(3.5);
    expect(() => validateParams(klein4b, { guidance: Number.NaN })).toThrow(ApiError);
    expect(() => validateParams(klein4b, { guidance: Number.POSITIVE_INFINITY })).toThrow(ApiError);
    expect(() => validateParams(klein4b, { guidance: '3' })).toThrow(ApiError);
  });

  it.each([255, 1921, 300.5, -1])('rejects width %s outside the documented range', (width) => {
    expect(() => validateParams(klein4b, { width })).toThrow(ApiError);
  });

  it('accepts the documented size bounds', () => {
    expect(validateParams(klein4b, { width: 256, height: 1920 })).toEqual({ width: 256, height: 1920 });
  });
});
