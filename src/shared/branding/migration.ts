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
export const BrandMigrationStep = {
  Scanning: 'scanning',
  Copying: 'copying',
  Database: 'database',
  Merging: 'merging',
  Validating: 'validating',
  Publishing: 'publishing',
} as const;
export type BrandMigrationStep = typeof BrandMigrationStep[keyof typeof BrandMigrationStep];
export const BrandMigrationScope = {
  Profile: 'profile',
  Workspace: 'workspace',
} as const;
export type BrandMigrationScope = typeof BrandMigrationScope[keyof typeof BrandMigrationScope];

/** A task is a copied file/database/link/empty directory, a merge entry,
 * validation, publication, or startup. These units measure completed work, not
 * elapsed time. An ordinary file can contribute a fraction based on bytes written. */
export interface BrandMigrationWork {
  completedUnits: number;
  totalUnits: number;
}

// Main-process initialization and renderer module preparation finish after the worker.
export const BRAND_MIGRATION_STARTUP_UNITS = 2;

export interface BrandMigrationProgress {
  step: BrandMigrationStep;
  scope: BrandMigrationScope;
  completedBytes: number;
  totalBytes: number;
  work: BrandMigrationWork;
}

/** Only the renderer's successful preparation may present 100%. */
export function getBrandMigrationPercent(state: BrandMigrationState): number {
  if (state.phase === BrandMigrationPhase.Ready) return 100;
  const work = state.progress?.work;
  if (!work || !Number.isFinite(work.totalUnits) || work.totalUnits <= 0
    || !Number.isFinite(work.completedUnits) || work.completedUnits < 0) return 0;
  return Math.min(99, Math.floor(work.completedUnits / work.totalUnits * 100));
}

/** Stage changes must not discard already completed work, including worker exit. */
export function mergeBrandMigrationState(previous: BrandMigrationState, next: BrandMigrationState): BrandMigrationState {
  return { ...next, progress: next.progress ?? previous.progress };
}

export interface BrandMigrationState {
  phase: BrandMigrationPhase;
  diagnosticPath?: string;
  progress?: BrandMigrationProgress;
}
export interface BrandMigrationBridge {
  getState: () => Promise<BrandMigrationState>;
  onChanged: (callback: (state: BrandMigrationState) => void) => () => void;
  exit: () => void;
}
export const BRAND_MIGRATION_QUERY = 'brandMigration';

export const BRAND_MIGRATION_MARKER = '.konikoni-migration.json';
