import './BrandMigrationPanel.css';

import {
  BrandMigrationPhase,
  BrandMigrationScope,
  type BrandMigrationState,
  BrandMigrationStep,
  getBrandMigrationPercent,
} from '../../shared/branding/migration';
import { i18nService } from '../services/i18n';

const STEP_LABEL_KEYS: Record<BrandMigrationStep, string> = {
  [BrandMigrationStep.Scanning]: 'brandMigrationScanning',
  [BrandMigrationStep.Copying]: 'brandMigrationCopyingProfile',
  [BrandMigrationStep.Database]: 'brandMigrationDatabase',
  [BrandMigrationStep.Merging]: 'brandMigrationMerging',
  [BrandMigrationStep.Validating]: 'brandMigrationValidating',
  [BrandMigrationStep.Publishing]: 'brandMigrationPublishing',
};

export function BrandMigrationPanel({ state }: { state: BrandMigrationState }) {
  const t = (key: string) => i18nService.t(key);
  const initializing = state.phase === BrandMigrationPhase.Initializing;
  const progress = state.progress;
  const percent = getBrandMigrationPercent(state);
  const stepKey = initializing ? 'brandMigrationInitializing'
    : progress?.step === BrandMigrationStep.Copying && progress.scope === BrandMigrationScope.Workspace
      ? 'brandMigrationCopyingWorkspace'
      : STEP_LABEL_KEYS[progress?.step ?? BrandMigrationStep.Scanning];
  const stepLabel = t(stepKey);

  return (
    // MasterGo 1825:35965: 200x168 image; 16px copy gaps; 26px before the
    // 320x5 bar; 16px before its label. T1=#181818, T3=#6B6B6B.
    <section
      data-brand-migration-panel="true"
      aria-labelledby="brand-migration-title"
      className="brand-migration-panel engine-preparing-copy flex w-[320px] max-w-full flex-col items-center"
    >
      <div className="brand-migration-copy flex w-[316px] max-w-full flex-col items-center gap-4 text-center">
        <img
          src={`${import.meta.env.BASE_URL}common/loading-update.png`}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="h-[168px] w-[200px] shrink-0 select-none object-contain"
        />
        <h2 id="brand-migration-title" className="text-[20px] font-medium leading-7 text-[#181818] dark:text-foreground">
          {t('brandMigrationTitle')}
        </h2>
        <p
          lang={i18nService.getLanguage()}
          className="brand-migration-description w-full whitespace-pre-line text-[16px] font-normal leading-6 text-[#6B6B6B] dark:text-secondary"
        >
          {t('brandMigrationProgress')}
        </p>
      </div>
      <div className="mt-[26px] flex w-full flex-col items-center gap-4">
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-label={stepLabel}
          aria-valuetext={`${stepLabel} ${percent}%`}
          className="h-[5px] w-full overflow-hidden rounded-[20px] bg-[#D8D8D8] dark:bg-white/15"
        >
          <div
            className="brand-migration-bar h-full rounded-[20px]"
            style={{ width: `${percent}%` }}
          />
        </div>
        <p className="h-[18px] text-center text-[16px] font-medium leading-[18px] text-[#181818] dark:text-foreground">
          {/* Keep real stage context accessible, but visually show only the
              overall percentage. Stage changes never hide or reset it. */}
          <span role="status" className="sr-only">{stepLabel}</span>
          <span data-brand-migration-percent="true">{percent}%</span>
        </p>
      </div>
    </section>
  );
}
