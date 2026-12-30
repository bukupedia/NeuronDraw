import { describe, expect, it } from 'vitest';
import { normalizeImagePayload } from '../src/normalize';
import { expectApiError, JPEG_BASE64, PNG_BASE64, WEBP_BASE64 } from './helpers';

describe('output normalization', () => {
  it('detects PNG from magic bytes', () => {
    expect(normalizeImagePayload({ image: PNG_BASE64 })).toEqual({
      base64: PNG_BASE64,
      mime: 'image/png',
      ext: 'png',
    });
  });

  it('detects WebP from magic bytes', () => {
    const result = normalizeImagePayload({ image: WEBP_BASE64 });
    expect(result.mime).toBe('image/webp');
    expect(result.ext).toBe('webp');
  });

  it('detects JPEG from magic bytes', () => {
    const result = normalizeImagePayload({ image: JPEG_BASE64 });
    expect(result.mime).toBe('image/jpeg');
    expect(result.ext).toBe('jpg');
  });

  it('strips an optional data URL prefix', () => {
    const result = normalizeImagePayload({ image: `data:image/png;base64,${PNG_BASE64}` });
    expect(result.base64).toBe(PNG_BASE64);
    expect(result.mime).toBe('image/png');
  });

  it('accepts the REST-style { result: { image } } wrapper', () => {
    expect(normalizeImagePayload({ result: { image: PNG_BASE64 } }).ext).toBe('png');
  });

  it('accepts a bare base64 string', () => {
    expect(normalizeImagePayload(PNG_BASE64).ext).toBe('png');
  });

  it('accepts unpadded base64', () => {
    const unpadded = PNG_BASE64.replace(/=+$/, '');
    expect(unpadded.length % 4).not.toBe(0);
    expect(normalizeImagePayload({ image: unpadded }).mime).toBe('image/png');
  });

  it.each([
    ['unknown signature', 'AAAA'],
    ['truncated prefix', 'iVBO'],
    ['invalid base64 characters', 'iVBORw0KGgo!!!!'],
    ['empty string', ''],
    ['non-base64 padding', 'iVBORw0KGgo==='],
  ])('rejects %s with a 502-mapped error', async (_label, value) => {
    await expectApiError(() => normalizeImagePayload({ image: value }), 'upstream');
  });

  it.each([[undefined], [null], [{ image: 42 }], [{}], [{ result: {} }], [123]])(
    'rejects a payload without an image string (%s)',
    async (value) => {
      await expectApiError(() => normalizeImagePayload(value), 'upstream');
    },
  );

  it('never labels unknown bytes as JPEG', async () => {
    const error = await expectApiError(() => normalizeImagePayload({ image: 'R0lGODlhAQABAAAAACw=' }), 'upstream');
    expect(error.status).toBe(502);
    expect(error.message).not.toMatch(/jpeg/i);
  });
});
