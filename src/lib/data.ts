import modelsFileJson from '../data/models.json';
import presetsFileJson from '../data/presets.json';
import siteConfigJson from '../data/site-config.json';
import {
  ModelsFileSchema,
  PresetsFileSchema,
  SiteConfigSchema,
  type Model,
  type Preset,
  type SiteConfig,
} from './schemas';

type Schema<Output> = {
  safeParse: (value: unknown) => { success: true; data: Output } | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } };
};

function load<Output>(source: string, schema: Schema<Output>, value: unknown): Output {
  const result = schema.safeParse(value);
  if (result.success) return result.data;

  const details = result.error.issues
    .map((issue) => `  • ${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`)
    .join('\n');
  throw new Error(`Invalid static data in ${source}:\n${details}`);
}

const modelsFile = load('src/data/models.json', ModelsFileSchema, modelsFileJson);
const presetsFile = load('src/data/presets.json', PresetsFileSchema, presetsFileJson);

export const siteConfig: SiteConfig = load('src/data/site-config.json', SiteConfigSchema, siteConfigJson);
export const models: readonly Model[] = modelsFile.models;
export const presets: readonly Preset[] = presetsFile.presets;

export const defaultModel: Model = models.find((model) => model.id === modelsFile.defaultModelId)!;
export const enabledModels: readonly Model[] = models.filter((model) => model.enabled);

export function estimateFreeTierImages(neuronsPerImage: number, freeTierNeurons = siteConfig.freeTierNeuronsPerDay): number {
  return Math.max(1, Math.floor(freeTierNeurons / neuronsPerImage));
}

export const costTierLabel: Record<Model['cost']['tier'], string> = {
  low: 'Low cost',
  medium: 'Medium cost',
  'very-high': 'Very high cost',
};
