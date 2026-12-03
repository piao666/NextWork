export const BrandMigrationPhase = {
  Migrating: 'migrating',
  Initializing: 'initializing',
  Ready: 'ready',
  Failed: 'failed',
} as const;
export type BrandMigrationPhase = typeof BrandMigrationPhase[keyof typeof BrandMigrationPhase];
export const BrandMigrationIpc = {
  GetState: 'brand-migration:get-state',
  Changed: 'brand-migration:changed',
  Exit: 'brand-migration:exit',
} as const;
export interface BrandMigrationState {
  phase: BrandMigrationPhase;
  diagnosticPath?: string;
}
export interface BrandMigrationBridge {
  getState: () => Promise<BrandMigrationState>;
  onChanged: (callback: (state: BrandMigrationState) => void) => () => void;
  exit: () => void;
}
export const BRAND_MIGRATION_QUERY = 'brandMigration';

export const BRAND_MIGRATION_MARKER = '.konikoni-migration.json';
