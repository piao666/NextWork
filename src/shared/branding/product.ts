export const ProductBrand = {
  Name: 'KoniKoni',
  Slug: 'konikoni',
  LegacyName: 'NextWork',
} as const;

export const ProductProfileNames = {
  dev: { data: 'KoniKoniDev', display: 'KoniKoni Dev', legacy: ['NextWorkDev'] },
  'dev-prod': { data: 'KoniKoniDevProd', display: 'KoniKoni Dev Prod', legacy: ['NextWorkDevProd'] },
  test: { data: 'KoniKoniTest', display: 'KoniKoni Test', legacy: ['NextWorkTest'] },
  prod: { data: 'KoniKoni', display: 'KoniKoni', legacy: ['NextWork', 'NextClaw'] },
} as const;
