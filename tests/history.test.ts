import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  HISTORY_KEY,
  HISTORY_VERSION,
  MAX_HISTORY_ITEMS,
  MAX_THUMBNAIL_BYTES,
  addHistoryItem,
  clearHistory,
  createThumbnail,
  filterParamsForModel,
  formatRelativeTime,
  loadHistory,
  parseHistory,
  removeHistoryItem,
  sanitizeThumbnail,
  serializeHistory,
  type HistoryDraft,
  type HistoryItem,
  type StorageLike,
} from '../src/lib/history';
import type { ClientModelConfig } from '../src/lib/validation';

const JPEG = `data:image/jpeg;base64,${'A'.repeat(64)}`;
const WEBP = `data:image/webp;base64,${'B'.repeat(64)}`;
const PNG = `data:image/png;base64,${'C'.repeat(64)}`;

function base64OfLength(length: number): string {
  return 'D'.repeat(length);
}

class MemoryStorage implements StorageLike {
  readonly entries = new Map<string, string>();
  getItemCalls = 0;
  setItemCalls = 0;

  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) this.entries.set(key, value);
  }

  getItem(key: string): string | null {
    this.getItemCalls += 1;
    return this.entries.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.setItemCalls += 1;
    this.entries.set(key, value);
  }

  removeItem(key: string): void {
    this.entries.delete(key);
  }

  raw(): string | null {
    return this.entries.get(HISTORY_KEY) ?? null;
  }
}

/** Behaves like a full quota until enough items have been evicted. */
class QuotaStorage extends MemoryStorage {
  private readonly byteCap: number;

  constructor(byteCap: number) {
    super();
    this.byteCap = byteCap;
  }

  override setItem(key: string, value: string): void {
    if (new TextEncoder().encode(value).length > this.byteCap) {
      const error = new Error('The quota has been exceeded.');
      error.name = 'QuotaExceededError';
      throw error;
    }
    super.setItem(key, value);
  }
}

class BrokenStorage implements StorageLike {
  getItem(): string | null {
    throw new Error('storage is blocked');
  }

  setItem(): void {
    throw new Error('storage is blocked');
  }

  removeItem(): void {
    throw new Error('storage is blocked');
  }
}

function draft(overrides: Partial<HistoryDraft> = {}): HistoryDraft {
  return {
    model: 'flux-1-schnell',
    prompt: 'a quiet harbour at dawn',
    params: { steps: 4 },
    mime: 'image/png',
    ext: 'png',
    width: 1024,
    height: 1024,
    elapsedMs: 1234,
    thumbnail: JPEG,
    ...overrides,
  };
}

function item(overrides: Partial<HistoryItem> = {}): HistoryItem {
  return {
    id: 'item-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    model: 'flux-1-schnell',
    prompt: 'a quiet harbour at dawn',
    params: { steps: 4 },
    mime: 'image/png',
    ext: 'png',
    width: 1024,
    height: 1024,
    elapsedMs: 1234,
    thumbnail: JPEG,
    ...overrides,
  };
}

function seed(storage: MemoryStorage, items: HistoryItem[]): void {
  storage.setItem(HISTORY_KEY, serializeHistory(items));
}

const models = {
  schnell: {
    supports: { steps: true, width: false, height: false, seed: false, guidance: false },
  } as Pick<ClientModelConfig, 'supports'>,
  klein: {
    supports: { steps: false, width: true, height: true, seed: true, guidance: true },
  } as Pick<ClientModelConfig, 'supports'>,
};

describe('history store: ordering and caps', () => {
  it('prepends new items and reports the saved record', () => {
    const storage = new MemoryStorage();
    const first = addHistoryItem(draft({ prompt: 'first' }), { storage, now: () => Date.parse('2026-01-01T00:00:00Z') });
    const second = addHistoryItem(draft({ prompt: 'second' }), { storage, now: () => Date.parse('2026-01-02T00:00:00Z') });

    assert.equal(first.status, 'saved');
    assert.equal(second.status, 'saved');
    assert.equal(second.saved?.prompt, 'second');
    assert.deepEqual(
      second.items.map((entry) => entry.prompt),
      ['second', 'first'],
    );
    assert.deepEqual(loadHistory(storage).items.map((entry) => entry.prompt), ['second', 'first']);
  });

  it(`keeps at most ${MAX_HISTORY_ITEMS} items, evicting the oldest`, () => {
    const storage = new MemoryStorage();
    for (let index = 0; index < MAX_HISTORY_ITEMS + 3; index += 1) {
      addHistoryItem(draft({ prompt: `prompt-${index}` }), {
        storage,
        now: () => Date.parse('2026-01-01T00:00:00Z') + index * 1000,
      });
    }

    const stored = loadHistory(storage).items;
    assert.equal(stored.length, MAX_HISTORY_ITEMS);
    assert.equal(stored[0]?.prompt, `prompt-${MAX_HISTORY_ITEMS + 2}`);
    assert.equal(stored.at(-1)?.prompt, 'prompt-3');
  });

  it('honours a caller-supplied item cap', () => {
    const storage = new MemoryStorage();
    for (let index = 0; index < 4; index += 1) {
      addHistoryItem(draft({ prompt: `p${index}` }), { storage, limits: { maxItems: 2 } });
    }
    assert.deepEqual(loadHistory(storage).items.map((entry) => entry.prompt), ['p3', 'p2']);
  });
});

describe('history store: defensive reads', () => {
  it('returns an empty list for corrupted JSON', () => {
    const storage = new MemoryStorage({ [HISTORY_KEY]: '{"version":1,"items":[{"id":' });

    const result = loadHistory(storage);
    assert.deepEqual(result.items, []);
    assert.equal(result.warning, 'invalid_entry');
  });

  it('refuses a payload written by another schema version', () => {
    const storage = new MemoryStorage({ [HISTORY_KEY]: JSON.stringify({ version: HISTORY_VERSION + 1, items: [item()] }) });

    const result = loadHistory(storage);
    assert.deepEqual(result.items, []);
    assert.equal(result.warning, 'version_mismatch');
  });

  it('drops malformed entries but keeps the valid ones', () => {
    const storage = new MemoryStorage({
      [HISTORY_KEY]: JSON.stringify({
        version: HISTORY_VERSION,
        items: [
          item({ id: 'good-1' }),
          { ...item({ id: 'no-prompt' }), prompt: '' },
          { ...item({ id: 'bad-date' }), createdAt: 'not-a-date' },
          { ...item({ id: 'bad-mime' }), mime: 'text/html' },
          item({ id: 'good-2', prompt: 'second', createdAt: '2026-02-01T00:00:00.000Z' }),
          'nonsense',
        ],
      }),
    });

    const result = loadHistory(storage);
    assert.deepEqual(result.items.map((entry) => entry.id), ['good-2', 'good-1']);
    assert.equal(result.dropped, 4);
    assert.equal(result.warning, 'invalid_entry');
  });

  it('drops duplicate ids and caps overlong prompt text', () => {
    const long = 'x'.repeat(3000);
    const storage = new MemoryStorage({
      [HISTORY_KEY]: JSON.stringify({
        version: HISTORY_VERSION,
        items: [item({ id: 'dupe', prompt: long }), item({ id: 'dupe' })],
      }),
    });

    const result = loadHistory(storage);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0]?.prompt.length, 2048);
    assert.equal(result.dropped, 1);
  });

  it('survives a storage that throws on every access', () => {
    const storage = new BrokenStorage();

    const loaded = loadHistory(storage);
    assert.deepEqual(loaded.items, []);
    assert.equal(loaded.warning, 'storage_unavailable');

    const added = addHistoryItem(draft(), { storage });
    assert.equal(added.status, 'failed');
    assert.equal(added.warning, 'storage_unavailable');
    assert.deepEqual(added.items, []);

    assert.equal(removeHistoryItem('item-1', storage).removed, false);
    assert.deepEqual(clearHistory(storage), { ok: false, warning: 'storage_unavailable' });
  });

  it('rejects an unusable draft instead of writing it', () => {
    const storage = new MemoryStorage();
    const result = addHistoryItem(draft({ prompt: '   ' }), { storage });

    assert.equal(result.status, 'failed');
    assert.equal(result.warning, 'invalid_entry');
    assert.equal(storage.raw(), null);
  });

  it('parses an empty store as a clean, warning-free state', () => {
    assert.deepEqual(parseHistory(null), { items: [], warning: null, dropped: 0 });
    assert.deepEqual(parseHistory('   '), { items: [], warning: null, dropped: 0 });
  });
});

describe('history store: thumbnail allowlist', () => {
  it('accepts inline raster data URLs', () => {
    for (const value of [JPEG, WEBP, PNG]) assert.equal(sanitizeThumbnail(value), value);
  });

  it('rejects foreign schemes, remote URLs and non-images', () => {
    const rejected = [
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      'javascript:alert(1)',
      'https://example.com/thumb.jpg',
      '<img src=x onerror=alert(1)>',
      'data:image/jpeg;base64,not base64!',
      'data:image/jpeg,rawbytes',
      '',
      42,
      null,
    ];
    for (const value of rejected) assert.equal(sanitizeThumbnail(value), null);
  });

  it('rejects a thumbnail above the per-item byte cap', () => {
    const oversized = `data:image/jpeg;base64,${base64OfLength(MAX_THUMBNAIL_BYTES)}`;
    assert.ok(oversized.length > MAX_THUMBNAIL_BYTES);
    assert.equal(sanitizeThumbnail(oversized), null);
  });

  it('scrubs a stored thumbnail that is not an allowed data URL', () => {
    const storage = new MemoryStorage({
      [HISTORY_KEY]: JSON.stringify({
        version: HISTORY_VERSION,
        items: [{ ...item({ id: 'xss' }), thumbnail: 'javascript:alert(1)' }],
      }),
    });

    const stored = loadHistory(storage).items[0];
    assert.equal(stored?.thumbnail, null);
  });
});

describe('history store: quota and budget pressure', () => {
  it('evicts oldest items until the payload fits the quota', () => {
    const storage = new QuotaStorage(1250);
    const results = [];
    for (let index = 0; index < 6; index += 1) {
      results.push(
        addHistoryItem(draft({ id: `p${index}`, prompt: `prompt-${index}`, thumbnail: PNG }), {
          storage,
          now: () => Date.parse('2026-01-01T00:00:00Z') + index * 1000,
        }),
      );
    }

    assert.deepEqual(results.map((result) => result.status), ['saved', 'saved', 'saved', 'saved', 'evicted', 'evicted']);
    const stored = loadHistory(storage).items;
    assert.ok(stored.length >= 1 && stored.length < 6);
    assert.equal(stored[0]?.prompt, 'prompt-5');
    assert.ok(new TextEncoder().encode(storage.raw() ?? '').length <= 1250);
  });

  it('evicts to stay inside the byte budget', () => {
    const storage = new MemoryStorage();
    const limits = { maxBytes: 900 };

    addHistoryItem(draft({ prompt: 'one' }), { storage, limits });
    addHistoryItem(draft({ prompt: 'two' }), { storage, limits });
    const third = addHistoryItem(draft({ prompt: 'three' }), { storage, limits });

    assert.equal(third.status, 'evicted');
    assert.equal(third.warning, 'storage_full');
    assert.ok(new TextEncoder().encode(storage.raw() ?? '').length <= 900);
    assert.equal(third.items[0]?.prompt, 'three');
  });

  it('retries without the thumbnail when even the newest item cannot fit', () => {
    const storage = new QuotaStorage(300);
    const result = addHistoryItem(draft({ prompt: 'no room for a picture', thumbnail: PNG }), { storage });

    assert.equal(result.status, 'thumbnail_dropped');
    assert.equal(result.warning, 'thumbnail_dropped');
    assert.equal(result.saved?.thumbnail, null);
    assert.equal(loadHistory(storage).items[0]?.prompt, 'no room for a picture');
  });

  it('reports a non-fatal failure when nothing can be saved', () => {
    const storage = new QuotaStorage(20);
    const result = addHistoryItem(draft(), { storage });

    assert.equal(result.status, 'failed');
    assert.equal(result.warning, 'storage_full');
    assert.equal(result.saved, null);
  });
});

describe('history store: removal', () => {
  it('removes a single item and leaves the rest intact', () => {
    const storage = new MemoryStorage();
    const first = addHistoryItem(draft({ prompt: 'keep' }), { storage });
    addHistoryItem(draft({ prompt: 'drop' }), { storage });

    const result = removeHistoryItem('missing-id', storage);
    assert.equal(result.removed, false);
    assert.equal(result.items.length, 2);

    const removed = removeHistoryItem(first.saved?.id ?? '', storage);
    assert.equal(removed.removed, true);
    assert.deepEqual(removed.items.map((entry) => entry.prompt), ['drop']);
    assert.deepEqual(loadHistory(storage).items.map((entry) => entry.prompt), ['drop']);
  });

  it('clears the whole store', () => {
    const storage = new MemoryStorage();
    addHistoryItem(draft(), { storage });

    assert.deepEqual(clearHistory(storage), { ok: true, warning: null });
    assert.equal(storage.raw(), null);
    assert.deepEqual(loadHistory(storage).items, []);
  });
});

describe('filterParamsForModel', () => {
  const kleinParams = { width: 1024, height: 768, seed: 42, guidance: 3.5 };

  it('drops klein-only params when restoring onto schnell', () => {
    assert.deepEqual(filterParamsForModel(models.schnell, { ...kleinParams, steps: 4 }), { steps: 4 });
  });

  it('drops schnell-only params when restoring onto klein', () => {
    assert.deepEqual(filterParamsForModel(models.klein, { steps: 4, ...kleinParams }), kleinParams);
  });

  it('ignores non-finite values and unknown keys', () => {
    const filtered = filterParamsForModel(models.klein, {
      width: 1024,
      height: Number.NaN,
      seed: Number.POSITIVE_INFINITY,
      guidance: 2,
      bogus: 5,
    } as Record<string, number>);
    assert.deepEqual(filtered, { width: 1024, guidance: 2 });
  });
});

describe('history payload hygiene', () => {
  it('never serialises credentials, worker URLs or full-size images', () => {
    const storage = new MemoryStorage();
    const fullSize = 'F'.repeat(200_000);
    const result = addHistoryItem(
      draft({
        prompt: 'hygiene check',
        thumbnail: JPEG,
        params: { steps: 4 },
      }),
      { storage, now: () => Date.parse('2026-01-01T00:00:00Z') },
    );

    const raw = storage.raw() ?? '';
    assert.ok(result.saved !== null);
    assert.ok(!raw.includes(fullSize));
    assert.ok(!raw.includes('appKey'));
    assert.ok(!raw.includes('X-App-Key'));
    assert.ok(!raw.includes('workerUrl'));
    assert.ok(!raw.includes('secret'));

    const parsed = JSON.parse(raw) as { version: number; items: HistoryItem[] };
    assert.equal(parsed.version, HISTORY_VERSION);
    assert.deepEqual(Object.keys(parsed.items[0] ?? {}).sort(), [
      'createdAt',
      'elapsedMs',
      'ext',
      'height',
      'id',
      'mime',
      'model',
      'params',
      'prompt',
      'thumbnail',
      'width',
    ]);
    assert.ok((parsed.items[0]?.thumbnail?.length ?? 0) < 2048);
  });

  it('stores only the params that were sent', () => {
    const storage = new MemoryStorage();
    const sent = filterParamsForModel(models.schnell, { steps: 4, width: 1024, seed: 9 });
    const result = addHistoryItem(draft({ params: sent }), { storage });

    assert.deepEqual(result.saved?.params, { steps: 4 });
  });
});

describe('createThumbnail', () => {
  const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });

  function canvasReturning(dataUrl: string) {
    const calls: Array<{ width: number; height: number; draw: unknown[] }> = [];
    const createCanvas = (width: number, height: number) => {
      const record = { width, height, draw: [] as unknown[] };
      calls.push(record);
      return {
        getContext: () => ({
          drawImage: (...args: unknown[]) => {
            record.draw.push(args);
          },
        }),
        toDataURL: () => dataUrl,
      };
    };
    return { createCanvas, calls };
  }

  it('scales the longest edge to 160 px and keeps the aspect ratio', async () => {
    const { createCanvas, calls } = canvasReturning(JPEG);
    const thumbnail = await createThumbnail(pngBlob, {
      decode: async () => ({ image: {}, width: 1280, height: 720 }),
      createCanvas,
    });

    assert.equal(thumbnail, JPEG);
    assert.deepEqual(
      calls.map((call) => [call.width, call.height]),
      [[160, 90]],
    );
  });

  it('never upscales a small source image', async () => {
    const { createCanvas, calls } = canvasReturning(JPEG);
    await createThumbnail(pngBlob, {
      decode: async () => ({ image: {}, width: 64, height: 48 }),
      createCanvas,
    });
    assert.deepEqual(
      calls.map((call) => [call.width, call.height]),
      [[64, 48]],
    );
  });

  it('returns null when decoding fails, no canvas exists, or export is not a data URL', async () => {
    assert.equal(await createThumbnail(pngBlob, { decode: async () => null }), null);
    assert.equal(
      await createThumbnail(pngBlob, {
        decode: async () => ({ image: {}, width: 10, height: 10 }),
        createCanvas: () => null,
      }),
      null,
    );
    assert.equal(
      await createThumbnail(pngBlob, {
        decode: async () => ({ image: {}, width: 10, height: 10 }),
        createCanvas: () => ({ getContext: () => null, toDataURL: () => JPEG }),
      }),
      null,
    );

    const { createCanvas } = canvasReturning('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=');
    assert.equal(
      await createThumbnail(pngBlob, { decode: async () => ({ image: {}, width: 10, height: 10 }), createCanvas }),
      null,
    );
  });

  it('swallows decode and draw exceptions and releases the decoded bitmap', async () => {
    let released = false;
    const failing = await createThumbnail(pngBlob, {
      decode: async () => {
        throw new Error('decode exploded');
      },
    });
    assert.equal(failing, null);

    const drawn = await createThumbnail(pngBlob, {
      decode: async () => ({ image: {}, width: 10, height: 10, release: () => (released = true) }),
      createCanvas: () => ({
        getContext: () => ({
          drawImage: () => {
            throw new Error('tainted canvas');
          },
        }),
        toDataURL: () => JPEG,
      }),
    });
    assert.equal(drawn, null);
    assert.equal(released, true);
  });

  it('rejects a non-Blob input', async () => {
    assert.equal(await createThumbnail(undefined as unknown as Blob), null);
  });
});

describe('formatRelativeTime', () => {
  const now = Date.parse('2026-03-10T12:00:00.000Z');

  it('renders short, human labels', () => {
    assert.equal(formatRelativeTime('2026-03-10T11:59:30.000Z', now), 'just now');
    assert.equal(formatRelativeTime('2026-03-10T11:55:00.000Z', now), '5 min ago');
    assert.equal(formatRelativeTime('2026-03-10T09:00:00.000Z', now), '3 h ago');
    assert.equal(formatRelativeTime('2026-03-08T12:00:00.000Z', now), '2 d ago');
    assert.equal(formatRelativeTime('not-a-date', now), 'unknown time');
  });
});
