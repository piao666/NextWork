export const ImageEditingModelCompatibility = {
  Compatible: 'compatible',
  ExplicitlyUnsupported: 'explicitly-unsupported',
  InsufficientImageInputs: 'insufficient-image-inputs',
} as const;

export type ImageEditingModelCompatibility = typeof ImageEditingModelCompatibility[
  keyof typeof ImageEditingModelCompatibility
];

export interface ImageEditingModelCompatibilityResult {
  compatibility: ImageEditingModelCompatibility;
  maxImages?: number;
}

type UnknownRecord = Record<string, unknown>;

const EDIT_CAPABILITY_KEYS = [
  'imageEdit',
  'imageEditing',
  'supportsImageEdit',
  'supportsImageEditing',
  'supportsEditing',
] as const;

function record(value: unknown): UnknownRecord | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as UnknownRecord;
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as UnknownRecord
      : undefined;
  } catch {
    return undefined;
  }
}

function finiteNumber(value: unknown): number | undefined {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value)
      : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function nestedValue(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    const currentRecord = record(current);
    if (!currentRecord) return undefined;
    current = currentRecord[key];
  }
  return current;
}

function parameterSpec(model: UnknownRecord): UnknownRecord | undefined {
  const pricing = record(model.pricing);
  return record(model.parameterSpec)
    ?? record(model.parameter_spec)
    ?? record(pricing?.parameterSpec)
    ?? record(pricing?.parameter_spec);
}

function resolveMaxImages(model: UnknownRecord): number | undefined {
  const spec = parameterSpec(model);
  const candidates: unknown[] = [
    nestedValue(spec, ['images', 'maxItems']),
    nestedValue(spec, ['properties', 'images', 'maxItems']),
    nestedValue(spec, ['inputSchema', 'properties', 'images', 'maxItems']),
    nestedValue(spec, ['parameters', 'properties', 'images', 'maxItems']),
    nestedValue(spec, ['images', 'max']),
    spec?.maxImages,
    spec?.max_images,
  ];
  for (const candidate of candidates) {
    const parsed = finiteNumber(candidate);
    if (parsed != null) return parsed;
  }
  return undefined;
}

function booleanCapability(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  return undefined;
}

function explicitEditingSupport(model: UnknownRecord): boolean | undefined {
  const containers = [model, record(model.capabilities), record(model.supports)].filter(
    (value): value is UnknownRecord => value != null,
  );
  for (const container of containers) {
    for (const key of EDIT_CAPABILITY_KEYS) {
      const support = booleanCapability(container[key]);
      if (support != null) return support;
    }
  }

  const capabilityText = [model.capabilities, model.description]
    .flatMap(value => Array.isArray(value) ? value : [value])
    .filter((value): value is string => typeof value === 'string')
    .join(' ');
  if (
    /不支持.{0,16}(?:图片|图像)?编辑|仅支持文生图|(?:does not support|unsupported|no support for).{0,16}(?:image[ -]?)?edit|text[ -]?to[ -]?image only/i.test(capabilityText)
  ) return false;
  if (/(?:图片|图像)编辑|图生图|image[ -]?edit|image[ -]?to[ -]?image/i.test(capabilityText)) return true;
  return undefined;
}

export function resolveImageEditingModelCompatibility(
  model: UnknownRecord,
  requiredImages: number,
): ImageEditingModelCompatibilityResult {
  if (explicitEditingSupport(model) === false) {
    return { compatibility: ImageEditingModelCompatibility.ExplicitlyUnsupported };
  }
  const maxImages = resolveMaxImages(model);
  if (maxImages != null && maxImages < requiredImages) {
    return { compatibility: ImageEditingModelCompatibility.InsufficientImageInputs, maxImages };
  }
  return { compatibility: ImageEditingModelCompatibility.Compatible, ...(maxImages != null ? { maxImages } : {}) };
}
