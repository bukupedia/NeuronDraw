export const ALLOWED_MIME = ['image/png', 'image/webp', 'image/jpeg'] as const;
export type AllowedMime = (typeof ALLOWED_MIME)[number];

export const ALLOWED_EXTENSIONS = ['png', 'webp', 'jpg'] as const;
export type AllowedExtension = (typeof ALLOWED_EXTENSIONS)[number];

export const EXTENSION_BY_MIME: Record<AllowedMime, AllowedExtension> = {
  'image/png': 'png',
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
};

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
const DATA_URL_PREFIX = /^data:[^;,]*;base64,/i;

export function isAllowedMime(value: unknown): value is AllowedMime {
  return typeof value === 'string' && (ALLOWED_MIME as readonly string[]).includes(value);
}

export function isAllowedExtension(value: unknown): value is AllowedExtension {
  return typeof value === 'string' && (ALLOWED_EXTENSIONS as readonly string[]).includes(value);
}

/** Decode base64 into bytes without `fetch("data:...")` or innerHTML anywhere. */
export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const value = base64.trim().replace(DATA_URL_PREFIX, '');
  if (value === '') throw new Error('Image payload is empty.');
  if (!BASE64_PATTERN.test(value)) throw new Error('Image payload is not valid base64.');

  const remainder = value.length % 4;
  if (remainder === 1) throw new Error('Image payload has an invalid base64 length.');

  const padded = remainder === 0 ? value : value.padEnd(value.length + (4 - remainder), '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function createImageBlob(base64: string, mime: string): Blob {
  if (!isAllowedMime(mime)) throw new Error(`Unsupported image type: ${mime}`);
  const bytes = base64ToBytes(base64);
  if (bytes.length === 0) throw new Error('Image payload is empty.');
  return new Blob([bytes], { type: mime });
}

/**
 * Owns the single preview object URL: setting a new one revokes the previous URL
 * so repeated generations cannot leak memory.
 */
export class ObjectUrlRegistry {
  #url: string | null = null;

  set(blob: Blob): string {
    this.clear();
    const next = URL.createObjectURL(blob);
    this.#url = next;
    return next;
  }

  clear(): void {
    const current = this.#url;
    this.#url = null;
    if (current === null) return;
    try {
      URL.revokeObjectURL(current);
    } catch {
      /* revocation is best effort */
    }
  }

  get current(): string | null {
    return this.#url;
  }
}

/** `${model}-${timestamp}.${ext}` with the model id reduced to a safe token. */
export function buildFilename(modelId: string, extension: string, date: Date = new Date()): string {
  if (!isAllowedExtension(extension)) throw new Error(`Unsupported file extension: ${extension}`);

  const safeModel = modelId
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .replace(/[.-]+$/, '');
  const stamp = date.toISOString().replace(/[:.]/g, '-');
  return `${safeModel === '' ? 'image' : safeModel}-${stamp}.${extension}`;
}
