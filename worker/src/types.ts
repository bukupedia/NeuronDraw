export interface AiBinding {
  run(model: string, inputs: unknown): Promise<unknown>;
}

export interface RateLimiterBinding {
  limit(options: { key: string; delta?: number }): Promise<{ success: boolean }>;
}

export interface Env {
  AI: AiBinding;
  /** Comma-separated exact browser origins (scheme + host + optional port, no path). */
  ALLOWED_ORIGIN?: string;
  /** Optional shared secret. When unset or empty the X-App-Key check is disabled entirely. */
  APP_SECRET?: string;
  /** Optional Workers Rate Limiting binding. Availability on the Free plan is unverified. */
  RATE_LIMITER?: RateLimiterBinding;
}

export type Transport = 'json' | 'multipart';

export interface NumericLimit {
  min: number | null;
  max: number | null;
}

export interface ModelSupports {
  width: boolean;
  height: boolean;
  steps: boolean;
  seed: boolean;
  guidance: boolean;
  imageInput: boolean;
}

export interface ModelDefaults {
  steps?: number;
  width?: number;
  height?: number;
}

export interface ModelConfig {
  id: string;
  modelId: string;
  label: string;
  enabled: boolean;
  transport: Transport;
  supports: ModelSupports;
  /** App-level prompt cap, mirrored from src/data/models.json. */
  promptMaxLength: number;
  limits: {
    steps: NumericLimit | null;
    width: NumericLimit | null;
    height: NumericLimit | null;
    seed: NumericLimit | null;
    guidance: NumericLimit | null;
  };
  defaults: ModelDefaults;
}

/** Public projection served by GET /health. Never includes env or binding details. */
export interface PublicModel {
  id: string;
  label: string;
  enabled: boolean;
  transport: Transport;
  supports: ModelSupports;
}
