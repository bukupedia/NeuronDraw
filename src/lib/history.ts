import { PARAM_NAMES, type ClientModelConfig, type ParamName } from './validation';

/**
 * Local generation history. Everything in here is treated as untrusted input on
 * read: the store can be edited by hand, truncated by the browser, or left over
 * from an older build. Only small JPEG thumbnails are kept — never the
 * full-resolution image, the Worker URL, or the app key.
 */

export const HISTORY_KEY = 'neurondraw:history';
export const HISTORY_VERSION = 1;
export const MAX_HISTORY_ITEMS = 20;
export const MAX_HISTORY_BYTES = 1_536_000;
export const MAX_THUMBNAIL_EDGE = 160;
export const MAX_THUMBNAIL_BYTES = 40_000;
export const THUMBNAIL_MIME = 'image/jpeg';
export const THUMBNAIL_QUALITY = 0.7;

const THUMBNAIL_URI = /^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/;
const MIME_VALUES = ['image/png', 'image/webp', 'image/jpeg'];
const EXT_VALUES = ['png', 'webp', 'jpg'];

export type HistoryParams = Partial<Record<ParamName, number>>;

export interface HistoryItem {
  id: string;
  createdAt: string;
  model: string;
  prompt: string;
  params: HistoryParams;
  mime: string;
  ext: string;
  width: number | null;
  height: number | null;
  elapsedMs: number;
  thumbnail: string | null;
}

/** What the UI hands over; `id`/`createdAt` are filled in when omitted. */
export interface HistoryDraft {
  id?: string;
  createdAt?: string;
  model: string;
  prompt: string;
  params?: Readonly<Record<string, number | undefined>>;
  mime: string;
  ext: string;
  width?: number | null;
  height?: number | null;
  elapsedMs?: number;
  thumbnail?: string | null;
}

export type HistoryWarning =
  | 'storage_unavailable'
  | 'storage_full'
  | 'thumbnail_dropped'
  | 'invalid_entry'
  | 'version_mismatch';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface HistoryReadResult {
  items: HistoryItem[];
  warning: HistoryWarning | null;
  /** Entries rejected during validation, for diagnostics and tests. */
  dropped: number;
}

export type HistoryWriteStatus = 'saved' | 'evicted' | 'thumbnail_dropped' | 'failed';

export interface HistoryWriteResult extends HistoryReadResult {
  status: HistoryWriteStatus;
  saved: HistoryItem | null;
}

export interface HistoryLimits {
  maxItems?: number;
  maxBytes?: number;
}

export function defaultStorage(): StorageLike | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    /* privacy mode can throw on property access alone */
    return null;
  }
}

function byteLength(text: string): number {
  if (typeof TextEncoder === 'undefined') return text.length;
  return new TextEncoder().encode(text).length;
}

function newId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return `h-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function isQuotaError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { name?: unknown; code?: unknown; message?: unknown };
  if (candidate.name === 'QuotaExceededError' || candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
  if (candidate.code === 22 || candidate.code === 1014) return true;
  return typeof candidate.message === 'string' && /quota/i.test(candidate.message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toInteger(value: unknown): number | null {
  const numeric = toFiniteNumber(value);
  return numeric !== null && Number.isInteger(numeric) ? numeric : null;
}

/** Strict scheme/host/size check: only inline raster thumbnails get through. */
export function sanitizeThumbnail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!THUMBNAIL_URI.test(value)) return null;
  if (byteLength(value) > MAX_THUMBNAIL_BYTES) return null;
  return value;
}

function sanitizeParams(raw: unknown): HistoryParams {
  const params: HistoryParams = {};
  if (!isPlainObject(raw)) return params;
  for (const name of PARAM_NAMES) {
    const numeric = toFiniteNumber(raw[name]);
    if (numeric === null) continue;
    if (name === 'guidance') {
      params.guidance = numeric;
      continue;
    }
    const integer = toInteger(numeric);
    if (integer !== null) params[name] = integer;
  }
  return params;
}

function sanitizeIsoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/** Rejects anything that does not survive a round trip through the schema. */
export function sanitizeHistoryItem(raw: unknown): HistoryItem | null {
  if (!isPlainObject(raw)) return null;

  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id : null;
  const createdAt = sanitizeIsoDate(raw.createdAt);
  const model = typeof raw.model === 'string' && raw.model.trim() !== '' ? raw.model : null;
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.slice(0, 2048) : null;
  const mime = typeof raw.mime === 'string' && MIME_VALUES.includes(raw.mime) ? raw.mime : null;
  const ext = typeof raw.ext === 'string' && EXT_VALUES.includes(raw.ext) ? raw.ext : null;

  if (id === null || createdAt === null || model === null || prompt === null) return null;
  if (prompt.trim() === '' || mime === null || ext === null) return null;

  const width = toInteger(raw.width);
  const height = toInteger(raw.height);
  const elapsedMs = toFiniteNumber(raw.elapsedMs);

  return {
    id,
    createdAt,
    model,
    prompt,
    params: sanitizeParams(raw.params),
    mime,
    ext,
    width: width !== null && width > 0 ? width : null,
    height: height !== null && height > 0 ? height : null,
    elapsedMs: elapsedMs !== null && elapsedMs >= 0 ? Math.round(elapsedMs) : 0,
    thumbnail: sanitizeThumbnail(raw.thumbnail),
  };
}

export function serializeHistory(items: readonly HistoryItem[]): string {
  return JSON.stringify({ version: HISTORY_VERSION, items });
}

/** Parses one stored payload; never throws, drops only what it cannot trust. */
export function parseHistory(raw: string | null): HistoryReadResult {
  if (raw === null || raw.trim() === '') return { items: [], warning: null, dropped: 0 };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { items: [], warning: 'invalid_entry', dropped: 0 };
  }

  if (!isPlainObject(parsed)) return { items: [], warning: 'invalid_entry', dropped: 0 };
  if (parsed.version !== HISTORY_VERSION) return { items: [], warning: 'version_mismatch', dropped: 0 };
  if (!Array.isArray(parsed.items)) return { items: [], warning: 'invalid_entry', dropped: 0 };

  const items: HistoryItem[] = [];
  const seen = new Set<string>();
  let dropped = 0;

  for (const candidate of parsed.items) {
    const item = sanitizeHistoryItem(candidate);
    if (item === null || seen.has(item.id)) {
      dropped += 1;
      continue;
    }
    seen.add(item.id);
    items.push(item);
  }

  items.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));

  return {
    items: items.slice(0, MAX_HISTORY_ITEMS),
    warning: dropped > 0 ? 'invalid_entry' : null,
    dropped,
  };
}

export function loadHistory(storage: StorageLike | null = defaultStorage()): HistoryReadResult {
  if (storage === null) return { items: [], warning: 'storage_unavailable', dropped: 0 };
  try {
    return parseHistory(storage.getItem(HISTORY_KEY));
  } catch {
    return { items: [], warning: 'storage_unavailable', dropped: 0 };
  }
}

type PersistOutcome =
  | { kind: 'saved'; items: HistoryItem[]; evicted: boolean }
  | { kind: 'quota'; items: HistoryItem[] }
  | { kind: 'unavailable' };

function persist(storage: StorageLike, items: readonly HistoryItem[], maxBytes: number): PersistOutcome {
  let list = items.slice();
  let evicted = false;

  for (;;) {
    const payload = serializeHistory(list);
    const fits = byteLength(payload) <= maxBytes;

    if (fits) {
      try {
        storage.setItem(HISTORY_KEY, payload);
        return { kind: 'saved', items: list, evicted };
      } catch (error) {
        if (!isQuotaError(error)) return { kind: 'unavailable' };
        if (list.length <= 1) return { kind: 'quota', items: list };
      }
    } else if (list.length <= 1) {
      return { kind: 'quota', items: list };
    }

    list = list.slice(0, -1);
    evicted = true;
  }
}

export interface AddHistoryOptions {
  storage?: StorageLike | null;
  now?: () => number;
  limits?: HistoryLimits;
}

/**
 * Prepends the new item, then evicts oldest-first until the payload fits both
 * the local budget and the browser quota. A thumbnail is the first thing to go.
 */
export function addHistoryItem(draft: HistoryDraft, options: AddHistoryOptions = {}): HistoryWriteResult {
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const maxItems = options.limits?.maxItems ?? MAX_HISTORY_ITEMS;
  const maxBytes = options.limits?.maxBytes ?? MAX_HISTORY_BYTES;
  const now = options.now ?? (() => Date.now());

  if (storage === null) {
    return { items: [], status: 'failed', saved: null, warning: 'storage_unavailable', dropped: 0 };
  }

  const current = loadHistory(storage);
  const item = sanitizeHistoryItem({
    ...draft,
    id: draft.id ?? newId(),
    createdAt: draft.createdAt ?? new Date(now()).toISOString(),
  });

  if (item === null) {
    return { items: current.items, status: 'failed', saved: null, warning: 'invalid_entry', dropped: 0 };
  }

  const withItem = [item, ...current.items.filter((entry) => entry.id !== item.id)].slice(0, maxItems);
  const attempt = persist(storage, withItem, maxBytes);

  if (attempt.kind === 'unavailable') {
    return { items: current.items, status: 'failed', saved: null, warning: 'storage_unavailable', dropped: 0 };
  }

  if (attempt.kind === 'saved') {
    return {
      items: attempt.items,
      status: attempt.evicted ? 'evicted' : 'saved',
      saved: item,
      warning: attempt.evicted ? 'storage_full' : null,
      dropped: 0,
    };
  }

  const withoutThumbnail: HistoryItem = { ...item, thumbnail: null };
  const retryList = [withoutThumbnail, ...current.items.filter((entry) => entry.id !== item.id)].slice(0, maxItems);
  const retry = persist(storage, retryList, maxBytes);

  if (retry.kind === 'saved') {
    return { items: retry.items, status: 'thumbnail_dropped', saved: withoutThumbnail, warning: 'thumbnail_dropped', dropped: 0 };
  }

  return {
    items: current.items,
    status: 'failed',
    saved: null,
    warning: retry.kind === 'unavailable' ? 'storage_unavailable' : 'storage_full',
    dropped: 0,
  };
}

export function removeHistoryItem(
  id: string,
  storage: StorageLike | null = defaultStorage(),
): HistoryReadResult & { removed: boolean } {
  const current = loadHistory(storage);
  const items = current.items.filter((item) => item.id !== id);
  if (items.length === current.items.length) return { ...current, removed: false };
  if (storage === null) return { ...current, removed: false };

  try {
    storage.setItem(HISTORY_KEY, serializeHistory(items));
  } catch {
    return { ...current, removed: false };
  }

  return { items, warning: current.warning, dropped: current.dropped, removed: true };
}

export function clearHistory(storage: StorageLike | null = defaultStorage()): { ok: boolean; warning: HistoryWarning | null } {
  if (storage === null) return { ok: false, warning: 'storage_unavailable' };
  try {
    storage.removeItem(HISTORY_KEY);
    return { ok: true, warning: null };
  } catch {
    return { ok: false, warning: 'storage_unavailable' };
  }
}

/** Keeps only the parameters the target model actually sends. */
export function filterParamsForModel(
  model: Pick<ClientModelConfig, 'supports'>,
  params: Readonly<Record<string, number | null | undefined>>,
): HistoryParams {
  const filtered: HistoryParams = {};
  for (const name of PARAM_NAMES) {
    if (!model.supports[name]) continue;
    const value = params[name];
    if (typeof value === 'number' && Number.isFinite(value)) filtered[name] = value;
  }
  return filtered;
}

export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return 'unknown time';

  const seconds = Math.round((now - then) / 1000);
  if (seconds < 0) return 'just now';
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  if (seconds < 604_800) return `${Math.floor(seconds / 86_400)} d ago`;

  return new Date(then).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export interface ThumbnailContext {
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
}

export interface ThumbnailCanvas {
  getContext(type: '2d'): ThumbnailContext | null;
  toDataURL(type?: string, quality?: number): string;
}

export interface DecodedImage {
  image: unknown;
  width: number;
  height: number;
  release?: () => void;
}

export interface ThumbnailDeps {
  decode?: (blob: Blob) => Promise<DecodedImage | null>;
  createCanvas?: (width: number, height: number) => ThumbnailCanvas | null;
}

async function defaultDecode(blob: Blob): Promise<DecodedImage | null> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
  }
  if (typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') return null;

  const url = URL.createObjectURL(blob);
  try {
    const element = new Image();
    element.src = url;
    await element.decode();
    return {
      image: element,
      width: element.naturalWidth,
      height: element.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

function defaultCreateCanvas(width: number, height: number): ThumbnailCanvas | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * Downscales to a 160 px longest edge and re-encodes as JPEG. Any failure —
 * no canvas, tainted pixel data, oversized result — degrades to `null` so the
 * history entry is still saved, just without a picture.
 */
export async function createThumbnail(blob: Blob, deps: ThumbnailDeps = {}): Promise<string | null> {
  if (typeof Blob === 'undefined' || !(blob instanceof Blob)) return null;

  const decode = deps.decode ?? defaultDecode;
  const createCanvas = deps.createCanvas ?? defaultCreateCanvas;
  let decoded: DecodedImage | null = null;

  try {
    decoded = await decode(blob);
    if (decoded === null || !(decoded.width > 0) || !(decoded.height > 0)) return null;

    const scale = Math.min(1, MAX_THUMBNAIL_EDGE / Math.max(decoded.width, decoded.height));
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));

    const canvas = createCanvas(width, height);
    if (canvas === null) return null;

    const context = canvas.getContext('2d');
    if (context === null) return null;

    context.drawImage(decoded.image, 0, 0, width, height);
    return sanitizeThumbnail(canvas.toDataURL(THUMBNAIL_MIME, THUMBNAIL_QUALITY));
  } catch {
    return null;
  } finally {
    decoded?.release?.();
  }
}
