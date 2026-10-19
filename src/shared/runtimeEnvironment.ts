export type NextworkApiEnv = 'test' | 'prod';
export type NextworkAppProfile = 'dev' | 'dev-prod' | 'test' | 'prod';

export const normalizeNextworkApiEnv = (value: unknown): NextworkApiEnv | null => {
  if (typeof value !== 'string') return null;

  const normalized = value.trim().toLowerCase();
  if (normalized === 'test' || normalized === 'testing') return 'test';
  if (normalized === 'prod' || normalized === 'production') return 'prod';
  return null;
};

export const normalizeNextworkAppProfile = (value: unknown): NextworkAppProfile | null => {
  if (typeof value !== 'string') return null;

  const normalized = value.trim().toLowerCase();
  if (normalized === 'dev' || normalized === 'development') return 'dev';
  if (normalized === 'dev-prod' || normalized === 'development-prod') return 'dev-prod';
  if (normalized === 'test' || normalized === 'testing') return 'test';
  if (normalized === 'prod' || normalized === 'production') return 'prod';
  return null;
};
