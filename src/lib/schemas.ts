import { z } from 'zod';

/**
 * Where a limit comes from:
 * - `provider`: stated by Cloudflare Workers AI documentation or the model input schema.
 * - `app`: imposed by NeuronDraw because the provider does not publish a limit.
 */
const sourceBasis = z.enum(['provider', 'app']);

const rangeLimit = z
  .strictObject({
    min: z.number().nullable(),
    max: z.number().nullable(),
    basis: z.strictObject({ min: sourceBasis.nullable(), max: sourceBasis.nullable() }),
  })
  .refine((limit) => limit.min === null || limit.max === null || limit.min <= limit.max, {
    message: 'min must be less than or equal to max',
  })
  .refine((limit) => (limit.min === null) === (limit.basis.min === null), {
    message: 'basis.min must be null exactly when min is null',
  })
  .refine((limit) => (limit.max === null) === (limit.basis.max === null), {
    message: 'basis.max must be null exactly when max is null',
  });

const promptLimit = z.strictObject({
  max: z.number().int().positive(),
  basis: sourceBasis,
});

export const ModelSchema = z
  .strictObject({
    id: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'id must be kebab-case'),
    modelId: z.string().regex(/^@cf\/[a-z0-9-]+\/[a-z0-9.-]+$/, 'modelId must be a @cf/ Workers AI model ID'),
    label: z.string().min(1),
    shortLabel: z.string().min(1),
    description: z.string().min(1),
    enabled: z.boolean(),
    transport: z.enum(['json', 'multipart']),
    supports: z.strictObject({
      width: z.boolean(),
      height: z.boolean(),
      steps: z.boolean(),
      seed: z.boolean(),
      guidance: z.boolean(),
      imageInput: z.boolean(),
    }),
    defaults: z.strictObject({
      steps: z.number().int().optional(),
      width: z.number().int().optional(),
      height: z.number().int().optional(),
    }),
    limits: z.strictObject({
      promptMaxLength: promptLimit,
      steps: rangeLimit.nullable(),
      width: rangeLimit.nullable(),
      height: rangeLimit.nullable(),
      seed: rangeLimit.nullable(),
      guidance: rangeLimit.nullable(),
    }),
    cost: z.strictObject({
      tier: z.enum(['low', 'medium', 'very-high']),
      neuronsPerImageEstimate: z.number().positive(),
      neuronsPerImageEstimateMax: z.number().positive().optional(),
      estimateUnverified: z.string().min(1).optional(),
      basis: z.string().min(1),
      warning: z.string().min(1).optional(),
    }),
    notes: z.array(z.string().min(1)),
  })
  .superRefine((model, ctx) => {
    const numericParams = ['steps', 'width', 'height'] as const;
    const capabilityParams = ['steps', 'width', 'height', 'seed', 'guidance'] as const;

    for (const param of capabilityParams) {
      if (model.supports[param] && model.limits[param] === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['limits', param],
          message: `supported parameter "${param}" needs a limit definition`,
        });
      }
      if (!model.supports[param] && model.limits[param] !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['limits', param],
          message: `unsupported parameter "${param}" must have a null limit`,
        });
      }
    }

    for (const param of numericParams) {
      const fallback = model.defaults[param];
      if (fallback === undefined) continue;
      if (!model.supports[param]) {
        ctx.addIssue({
          code: 'custom',
          path: ['defaults', param],
          message: `default set for unsupported parameter "${param}"`,
        });
        continue;
      }
      const limit = model.limits[param];
      if (limit && ((limit.min !== null && fallback < limit.min) || (limit.max !== null && fallback > limit.max))) {
        ctx.addIssue({
          code: 'custom',
          path: ['defaults', param],
          message: `default ${fallback} is outside the documented range`,
        });
      }
    }

    const maxEstimate = model.cost.neuronsPerImageEstimateMax;
    if (maxEstimate !== undefined && maxEstimate < model.cost.neuronsPerImageEstimate) {
      ctx.addIssue({
        code: 'custom',
        path: ['cost', 'neuronsPerImageEstimateMax'],
        message: 'upper estimate must be greater than or equal to the lower estimate',
      });
    }

    if (model.transport === 'json') {
      for (const param of ['width', 'height', 'seed', 'guidance'] as const) {
        if (model.supports[param]) {
          ctx.addIssue({
            code: 'custom',
            path: ['supports', param],
            message: `json transport models cannot support "${param}" in this app`,
          });
        }
      }
    }
  });

export const ModelsFileSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    defaultModelId: z.string().min(1),
    models: z.array(ModelSchema).min(1),
  })
  .superRefine((file, ctx) => {
    const ids = new Set<string>();
    for (const [index, model] of file.models.entries()) {
      if (ids.has(model.id)) {
        ctx.addIssue({ code: 'custom', path: ['models', index, 'id'], message: `duplicate model id "${model.id}"` });
      }
      ids.add(model.id);
    }

    const defaultModel = file.models.find((model) => model.id === file.defaultModelId);
    if (!defaultModel) {
      ctx.addIssue({ code: 'custom', path: ['defaultModelId'], message: `"${file.defaultModelId}" is not defined in models` });
    } else if (!defaultModel.enabled) {
      ctx.addIssue({ code: 'custom', path: ['defaultModelId'], message: 'the default model must be enabled' });
    }

    if (!file.models.some((model) => model.enabled)) {
      ctx.addIssue({ code: 'custom', path: ['models'], message: 'at least one model must be enabled' });
    }
  });

export const PresetSchema = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'id must be kebab-case'),
  label: z.string().min(1),
  description: z.string().min(1),
  prompt: z.string().min(1).max(2048),
  tags: z.array(z.string().min(1)),
});

export const PresetsFileSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    presets: z.array(PresetSchema),
  })
  .superRefine((file, ctx) => {
    const ids = new Set<string>();
    for (const [index, preset] of file.presets.entries()) {
      if (ids.has(preset.id)) {
        ctx.addIssue({ code: 'custom', path: ['presets', index, 'id'], message: `duplicate preset id "${preset.id}"` });
      }
      ids.add(preset.id);
    }
  });

export const SiteConfigSchema = z.strictObject({
  schemaVersion: z.literal(1),
  name: z.string().min(1),
  tagline: z.string().min(1),
  description: z.string().min(1),
  freeTierNeuronsPerDay: z.number().int().positive(),
  links: z.strictObject({
    repository: z.url(),
    workersAiModels: z.url(),
    workersAiPricing: z.url(),
  }),
});

export type Model = z.infer<typeof ModelSchema>;
export type Preset = z.infer<typeof PresetSchema>;
export type SiteConfig = z.infer<typeof SiteConfigSchema>;
