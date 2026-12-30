import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALLOWED_MIME,
  ObjectUrlRegistry,
  base64ToBytes,
  buildFilename,
  createImageBlob,
  isAllowedMime,
} from '../src/lib/image.ts';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const WEBP_BASE64 = 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';

describe('MIME allowlist', () => {
  it('accepts only png, webp, and jpeg', () => {
    assert.deepEqual([...ALLOWED_MIME], ['image/png', 'image/webp', 'image/jpeg']);
    for (const mime of ALLOWED_MIME) assert.equal(isAllowedMime(mime), true);

    for (const mime of ['image/gif', 'image/svg+xml', 'text/html', '', null, 42]) {
      assert.equal(isAllowedMime(mime), false, `mime=${String(mime)}`);
    }
  });
});

describe('base64 decoding', () => {
  it('decodes the PNG signature bytes', () => {
    const bytes = base64ToBytes(PNG_BASE64);
    assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it('accepts unpadded base64', () => {
    const unpadded = PNG_BASE64.replace(/=+$/, '');
    assert.ok(unpadded.length % 4 !== 0);
    assert.deepEqual([...base64ToBytes(unpadded).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  });

  it('strips a data URL prefix', () => {
    assert.equal(base64ToBytes(`data:image/png;base64,${PNG_BASE64}`).length, base64ToBytes(PNG_BASE64).length);
  });

  it('rejects empty, malformed, and impossible base64', () => {
    for (const value of ['', '   ', 'not base64!!', 'A', 'iVBORw0KGgo===']) {
      assert.throws(() => base64ToBytes(value), `value=${value}`);
    }
  });

  it('builds a Blob with the allowed MIME type', () => {
    const blob = createImageBlob(WEBP_BASE64, 'image/webp');
    assert.equal(blob.type, 'image/webp');
    assert.ok(blob.size > 0);
  });

  it('rejects a disallowed MIME type even with valid bytes', () => {
    assert.throws(() => createImageBlob(PNG_BASE64, 'image/gif'), /Unsupported image type/);
  });
});

describe('object URL registry', () => {
  it('revokes the previous URL when replacing the image and on clear', () => {
    const created: string[] = [];
    const revoked: string[] = [];
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;

    let counter = 0;
    URL.createObjectURL = () => {
      counter += 1;
      const url = `blob:test/${counter}`;
      created.push(url);
      return url;
    };
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
    };

    try {
      const registry = new ObjectUrlRegistry();
      const blob = new Blob(['a'], { type: 'image/png' });

      const first = registry.set(blob);
      assert.equal(first, 'blob:test/1');
      assert.equal(revoked.length, 0);

      const second = registry.set(blob);
      assert.equal(second, 'blob:test/2');
      assert.deepEqual(revoked, ['blob:test/1'], 'old object URL must be revoked');
      assert.equal(registry.current, 'blob:test/2');

      registry.clear();
      assert.deepEqual(revoked, ['blob:test/1', 'blob:test/2']);
      assert.equal(registry.current, null);

      registry.clear();
      assert.equal(revoked.length, 2, 'clear is idempotent');
      assert.deepEqual(created, ['blob:test/1', 'blob:test/2']);
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });
});

describe('download filenames', () => {
  const date = new Date('2026-12-30T12:34:56.789Z');

  it('formats model-timestamp.ext', () => {
    assert.equal(buildFilename('flux-1-schnell', 'png', date), 'flux-1-schnell-2026-12-30T12-34-56-789Z.png');
    assert.equal(buildFilename('flux-2-klein-4b', 'webp', date), 'flux-2-klein-4b-2026-12-30T12-34-56-789Z.webp');
  });

  it('sanitizes path traversal and separators out of the model id', () => {
    const name = buildFilename('../../etc/passwd', 'jpg', date);
    assert.ok(!name.includes('/'), name);
    assert.ok(!name.includes('..'), name);
    assert.match(name, /^etc-passwd-\d{4}-\d{2}-\d{2}T.*\.jpg$/);
  });

  it('rejects extensions outside the allowlist', () => {
    for (const ext of ['svg', 'html', 'exe', '']) {
      assert.throws(() => buildFilename('flux-1-schnell', ext, date), /Unsupported file extension/);
    }
  });
});
