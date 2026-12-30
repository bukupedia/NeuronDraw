import type { Model } from './schemas';

export interface ClientNumericLimit {
  min: number | null;
  max: number | null;
}

/**
 * Browser-facing projection of a model from src/data/models.json. Built at build
 * time so the client never bundles the data files or zod.
 */
export interface ClientModelConfig {
  id: string;
  label: string;
  shortLabel: string;
  enabled: boolean;
  transport: Model['transport'];
  supports: Model['supports'];
  promptMaxLength: number;
  limits: {
    steps: ClientNumericLimit | null;
    width: ClientNumericLimit | null;
    height: ClientNumericLimit | null;
    seed: ClientNumericLimit | null;
    guidance: ClientNumericLimit | null;
  };
  defaults: Model['defaults'];
  costTier: Model['cost']['tier'];
  neuronsPerImage: number;
  neuronsPerImageMax: number | null;
  costWarning: string | null;
}

export function toClientModel(model: Model): ClientModelConfig {
  return {
    id: model.id,
    label: model.label,
    shortLabel: model.shortLabel,
    enabled: model.enabled,
    transport: model.transport,
    supports: model.supports,
    promptMaxLength: model.limits.promptMaxLength.max,
    limits: {
      steps: toLimit(model.limits.steps),
      width: toLimit(model.limits.width),
      height: toLimit(model.limits.height),
      seed: toLimit(model.limits.seed),
      guidance: toLimit(model.limits.guidance),
    },
    defaults: model.defaults,
    costTier: model.cost.tier,
    neuronsPerImage: model.cost.neuronsPerImageEstimate,
    neuronsPerImageMax: model.cost.neuronsPerImageEstimateMax ?? null,
    costWarning: model.cost.warning ?? null,
  };
}

function toLimit(limit: ClientNumericLimit | null): ClientNumericLimit | null {
  return limit === null ? null : { min: limit.min, max: limit.max };
}

export const PARAM_NAMES = ['steps', 'width', 'height', 'seed', 'guidance'] as const;
export type ParamName = (typeof PARAM_NAMES)[number];

export interface ValidationFailure {
  ok: false;
  field: string;
  message: string;
}

export type ValidationResult<T> = { ok: true; value: T } | ValidationFailure;

function fail(field: string, message: string): ValidationFailure {
  return { ok: false, field, message };
}

/** Why a limit exists matters: `1` step and klein's 2048-char cap are app choices. */
export function promptLimitNote(model: ClientModelConfig): string {
  return model.transport === 'json'
    ? `${model.promptMaxLength} characters, per the provider schema.`
    : `${model.promptMaxLength} characters is an app-level cap; the provider's own limit is undocumented.`;
}

export function validatePrompt(model: ClientModelConfig, raw: string): ValidationResult<string> {
  const value = raw.trim();
  if (value === '') return fail('prompt', 'Enter a prompt before generating.');
  if (value.length > model.promptMaxLength) {
    return fail('prompt', `Prompt is ${value.length} characters; the limit is ${model.promptMaxLength}.`);
  }
  return { ok: true, value };
}

type ParsedNumber = { kind: 'empty' } | { kind: 'invalid' } | { kind: 'value'; value: number };

function parseNumber(raw: string | number | null | undefined): ParsedNumber {
  if (raw === null || raw === undefined) return { kind: 'empty' };
  if (typeof raw === 'number') return Number.isFinite(raw) ? { kind: 'value', value: raw } : { kind: 'invalid' };
  const text = raw.trim();
  if (text === '') return { kind: 'empty' };
  const value = Number(text);
  return Number.isFinite(value) ? { kind: 'value', value } : { kind: 'invalid' };
}

/**
 * Reject unsupported parameters instead of dropping them, then apply the
 * documented/app limits: steps 1-8, width/height 256-1920, integer seed, and a
 * finite guidance with no invented range.
 */
export function validateParams(
  model: ClientModelConfig,
  raw: Readonly<Record<string, string | number | null | undefined>>,
): ValidationResult<Record<string, number>> {
  const params: Record<string, number> = {};

  for (const key of Object.keys(raw)) {
    if (!PARAM_NAMES.includes(key as ParamName)) {
      return fail(key, `Unknown parameter "${key}".`);
    }
    const name = key as ParamName;
    const parsed = parseNumber(raw[name]);
    if (parsed.kind === 'empty') continue;
    if (!model.supports[name]) {
      return fail(name, `"${name}" is not supported by ${model.label}.`);
    }
    if (parsed.kind === 'invalid') {
      return fail(name, `"${name}" must be a number.`);
    }
    if (name === 'guidance') {
      params.guidance = parsed.value;
      continue;
    }
    if (!Number.isInteger(parsed.value)) {
      return fail(name, `"${name}" must be a whole number.`);
    }
    const limit = model.limits[name];
    if (limit !== null) {
      if (limit.min !== null && parsed.value < limit.min) {
        return fail(name, `"${name}" must be at least ${limit.min}.`);
      }
      if (limit.max !== null && parsed.value > limit.max) {
        return fail(name, `"${name}" must be at most ${limit.max}.`);
      }
    }
    params[name] = parsed.value;
  }

  return { ok: true, value: params };
}

export function validateGenerateInput(
  model: ClientModelConfig,
  prompt: string,
  rawParams: Readonly<Record<string, string | number | null | undefined>>,
): ValidationResult<{ prompt: string; params: Record<string, number> }> {
  const validatedPrompt = validatePrompt(model, prompt);
  if (!validatedPrompt.ok) return validatedPrompt;

  const validatedParams = validateParams(model, rawParams);
  if (!validatedParams.ok) return validatedParams;

  return { ok: true, value: { prompt: validatedPrompt.value, params: validatedParams.value } };
}
