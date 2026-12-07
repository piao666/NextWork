import path from 'path';

export interface BrandPathMapping {
  source: string;
  target: string;
}

const CONTENT_FIELDS = /(?:content|text|body|message|prompt|instructions|soul|identity)/i;

export function remapBrandPath(value: string, mappings: BrandPathMapping[]): string {
  for (const mapping of mappings) {
    const windows = /^[a-z]:[\\/]/i.test(mapping.source) || mapping.source.startsWith('\\\\');
    const paths = windows ? path.win32 : path.posix;
    const normalized = paths.normalize(value);
    const source = paths.resolve(mapping.source);
    const relative = paths.relative(source, normalized);
    if (!paths.isAbsolute(value) || relative === '..' || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative)) {
      continue;
    }
    return paths.join(mapping.target, relative);
  }
  return value;
}

export function remapBrandConfig(value: unknown, mappings: BrandPathMapping[]): unknown {
  if (typeof value === 'string') return remapBrandPath(value, mappings);
  if (Array.isArray(value)) return value.map(item => remapBrandConfig(item, mappings));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    CONTENT_FIELDS.test(key) ? item : remapBrandConfig(item, mappings),
  ]));
}

export function remapStoredBrandValue(value: string, mappings: BrandPathMapping[]): string {
  try {
    const parsed: unknown = JSON.parse(value);
    const updated = remapBrandConfig(parsed, mappings);
    return JSON.stringify(parsed) === JSON.stringify(updated) ? value : JSON.stringify(updated);
  } catch {
    return remapBrandPath(value, mappings);
  }
}
