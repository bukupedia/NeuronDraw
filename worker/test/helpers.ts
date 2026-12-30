import { expect } from 'vitest';
import { ApiError } from '../src/errors';
import type { Env } from '../src/types';

export const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
export const WEBP_BASE64 = 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';
export const JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDs0NDT/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

export const ALLOWED_ORIGIN = 'https://bukupedia.github.io';

export interface ErrorBody {
  error: { code: string; message: string; retryAfter?: number };
}

export interface ImageBody {
  image: string;
  mime: string;
  ext: string;
  model: string;
  width: number | null;
  height: number | null;
  ms: number;
}

export function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    AI: { run: async () => ({ image: PNG_BASE64 }) },
    ALLOWED_ORIGIN: `${ALLOWED_ORIGIN},http://localhost:4321,http://127.0.0.1:4321`,
    ...overrides,
  };
}

export function generateRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('https://api.neuron.test/api/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

export async function expectApiError(run: () => unknown | Promise<unknown>, code: string): Promise<ApiError> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe(code);
    return error as ApiError;
  }
  throw new Error(`Expected an ApiError with code "${code}"`);
}

export async function readStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}
