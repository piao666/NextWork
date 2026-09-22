import type { PublishingSubscriptionRecoveryMode } from '@shared/publishing/constants';
import type { FC, RefObject } from 'react';
import { useCallback, useEffect, useRef } from 'react';

import { i18nService } from '@/services/i18n';
import type { Artifact } from '@/types/artifact';

import {
  ArtifactFileShareIntent,
  type ArtifactFileShareIntent as ArtifactFileShareIntentValue,
  ArtifactFileSharePrimaryAction,
  getArtifactFileSharePrimaryAction,
} from './artifactFileShareDialogModel';
import {
  ArtifactFileSharePermission,
  type ArtifactFileSharePermission as ArtifactFileSharePermissionValue,
} from './artifactFileSharePermission';
import ArtifactPreviewIdentity from './ArtifactPreviewIdentity';
import type { PublishingRecoveryAnalyticsContext } from './publishingAnalytics';
import { getPublishingRecoveryFooterActions } from './publishingRecoveryFooterModel';
import PublishingSubscriptionRecoveryButton from './PublishingSubscriptionRecoveryButton';
import { shouldShowPublishingSubscriptionRecovery } from './publishingSubscriptionRecoveryPolicy';
import {
  PublishingTrialStatus,
  usePublishingTrialStatus,
} from './PublishingTrialStatus';
import { usePublishingRecoveryExposureLifecycle } from './usePublishingRecoveryExposureLifecycle';

const t = (key: string) => i18nService.t(key);

export const ArtifactFileSharePhase = {
  Preparing: 'preparing',
  Ready: 'ready',
  Error: 'error',
} as const;

export type ArtifactFileSharePhase =
  (typeof ArtifactFileSharePhase)[keyof typeof ArtifactFileSharePhase];

export const ArtifactFileShareOperation = {
  Creating: 'creating',
  Permission: 'permission',
  UpdateFile: 'update_file',
} as const;

export type ArtifactFileShareOperation =
  (typeof ArtifactFileShareOperation)[keyof typeof ArtifactFileShareOperation];

export const ArtifactFileShareCopyStatus = {
  Idle: 'idle',
  Copied: 'copied',
  Failed: 'failed',
} as const;

export type ArtifactFileShareCopyStatus =
  (typeof ArtifactFileShareCopyStatus)[keyof typeof ArtifactFileShareCopyStatus];

export const ArtifactFileShareUpdateStatus = {
  Idle: 'idle',
  Updated: 'updated',
} as const;

export type ArtifactFileShareUpdateStatus =
  (typeof ArtifactFileShareUpdateStatus)[keyof typeof ArtifactFileShareUpdateStatus];

interface ArtifactFileShareDialogProps {
  artifact: Artifact;
  phase: ArtifactFileSharePhase;
  operation?: ArtifactFileShareOperation;
  intent?: ArtifactFileShareIntentValue;
  committedPermission?: ArtifactFileSharePermissionValue;
  selectedPermission: ArtifactFileSharePermissionValue;
  isPermissionDirty: boolean;
  stoppedNotice?: string;
  isPermissionLocked?: boolean;
  message?: string;
  error?: string;
  shareCodeUnavailable?: boolean;
  accessExpiresAt?: string | null;
  ownerAccountKey?: string | null;
  subscriptionStatus?: string | null;
  recoveryMode?: PublishingSubscriptionRecoveryMode;
  recoveryAnalyticsContext?: PublishingRecoveryAnalyticsContext | null;
  recoveryExposureKey?: string;
  canRetry: boolean;
  canCreate: boolean;
  canSubmitPermission: boolean;
  canCopy: boolean;
  showUpdateFile?: boolean;
  canUpdateFile: boolean;
  copyStatus: ArtifactFileShareCopyStatus;
  updateStatus: ArtifactFileShareUpdateStatus;
  closeButtonRef: RefObject<HTMLButtonElement>;
  onClose: () => void;
  onRetry: () => void;
  onPermissionChange: (permission: ArtifactFileSharePermissionValue) => void;
  onCreate: () => void;
  onSubmitPermission: () => void;
  onUpdateFile: () => void;
  onCopy: () => void;
  onRecoveryExposure?: () => void;
  onRecoveryClick?: () => void;
}

const CloseIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M4.5 4.5l7 7" />
    <path d="M11.5 4.5l-7 7" />
  </svg>
);

const RefreshIcon = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M13.5 8a5.5 5.5 0 1 1-1.87-4.13" />
    <path d="M13.5 2.5V6H10" />
  </svg>
);

const LinkIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M6.6 9.4a2.6 2.6 0 0 0 3.68 0l2.12-2.12a2.6 2.6 0 0 0-3.68-3.68l-.7.7" />
    <path d="M9.4 6.6a2.6 2.6 0 0 0-3.68 0L3.6 8.72a2.6 2.6 0 0 0 3.68 3.68l.7-.7" />
  </svg>
);

const LoadingIndicator = () => (
  <span
    className="inline-block h-3.5 w-3.5 rounded-full border-2 border-primary/30 border-t-primary motion-safe:animate-spin"
    aria-hidden="true"
  />
);

const AccessSwitch: FC<{
  checked: boolean;
  disabled: boolean;
  label: string;
  onToggle: () => void;
}> = ({ checked, disabled, label, onToggle }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    title={label}
    disabled={disabled}
    onClick={onToggle}
    className={`inline-flex h-[22px] w-10 flex-shrink-0 items-center rounded-full transition-colors ${
      disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
    } ${checked ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'}`}
  >
    <span
      className={`h-[18px] w-[18px] rounded-full bg-white shadow transition-transform ${
        checked ? 'translate-x-[20px]' : 'translate-x-[2px]'
      }`}
    />
  </button>
);

const ACCESS_MODE_OPTIONS: ReadonlyArray<{
  value: ArtifactFileSharePermissionValue;
  labelKey: string;
}> = [
  {
    value: ArtifactFileSharePermission.Public,
    labelKey: 'htmlShareAccessModePublic',
  },
  {
    value: ArtifactFileSharePermission.Code,
    labelKey: 'artifactFileShareCodeAccess',
  },
];

const ArtifactFileShareDialog = ({
  artifact,
  phase,
  operation,
  intent,
  committedPermission,
  selectedPermission,
  isPermissionDirty,
  stoppedNotice,
  isPermissionLocked = false,
  message,
  error,
  shareCodeUnavailable = false,
  accessExpiresAt,
  ownerAccountKey,
  subscriptionStatus,
  recoveryMode,
  recoveryAnalyticsContext,
  recoveryExposureKey,
  canRetry,
  canCreate,
  canSubmitPermission,
  canCopy,
  showUpdateFile = true,
  canUpdateFile,
  copyStatus,
  updateStatus,
  closeButtonRef,
  onClose,
  onRetry,
  onPermissionChange,
  onCreate,
  onSubmitPermission,
  onUpdateFile,
  onCopy,
  onRecoveryExposure,
  onRecoveryClick,
}: ArtifactFileShareDialogProps) => {
  const trialStatus = usePublishingTrialStatus(accessExpiresAt);
  const isPreparing = phase === ArtifactFileSharePhase.Preparing;
  const isReady = phase === ArtifactFileSharePhase.Ready;
  const isCreating = operation === ArtifactFileShareOperation.Creating;
  const isPermissionUpdating = operation === ArtifactFileShareOperation.Permission;
  const isUpdatingFile = operation === ArtifactFileShareOperation.UpdateFile;
  const permissionDisabled =
    !isReady || Boolean(operation) || isPermissionLocked || trialStatus.isExpired;
  const displayedPermission = trialStatus.isExpired
    ? ArtifactFileSharePermission.Stopped
    : selectedPermission;
  // 访问权限开关是「开放访问 / 停止访问」两态，开放时的具体方式由「访问方式」决定。
  // 关掉后能否创建由 canCreate 兜底（Controller 侧已排除 Stopped），这里不再二次锁死。
  const isAccessEnabled = displayedPermission !== ArtifactFileSharePermission.Stopped;
  const lastEnabledPermissionRef = useRef<ArtifactFileSharePermissionValue>(
    displayedPermission === ArtifactFileSharePermission.Stopped
      ? ArtifactFileSharePermission.Public
      : displayedPermission,
  );
  useEffect(() => {
    if (displayedPermission !== ArtifactFileSharePermission.Stopped) {
      lastEnabledPermissionRef.current = displayedPermission;
    }
  }, [displayedPermission]);
  const handleAccessToggle = useCallback(() => {
    onPermissionChange(
      isAccessEnabled ? ArtifactFileSharePermission.Stopped : lastEnabledPermissionRef.current,
    );
  }, [isAccessEnabled, onPermissionChange]);
  const primaryAction = getArtifactFileSharePrimaryAction(
    intent,
    isReady,
    isPermissionDirty,
  );
  const copyButtonLabel =
    copyStatus === ArtifactFileShareCopyStatus.Copied
      ? t('copied')
      : copyStatus === ArtifactFileShareCopyStatus.Failed
        ? t('copyFailed')
        : t('htmlShareCopyLink');
  const updateButtonLabel = isUpdatingFile
    ? t('htmlShareUpdatingFile')
    : updateStatus === ArtifactFileShareUpdateStatus.Updated
      ? t('htmlShareUpdateComplete')
      : t('htmlShareUpdateFile');
  const showSubscriptionRecovery = Boolean(
    isReady
    && intent === ArtifactFileShareIntent.Manage
    && recoveryMode
    && onRecoveryClick
    && shouldShowPublishingSubscriptionRecovery({
      ownerAccountKey,
      subscriptionStatus,
      recoveryMode,
      isExpired: trialStatus.isExpired,
      isAvailable: !trialStatus.isExpired
        && committedPermission !== ArtifactFileSharePermission.Stopped,
    }),
  );
  usePublishingRecoveryExposureLifecycle(
    recoveryAnalyticsContext,
    showSubscriptionRecovery,
  );
  const footerActions = getPublishingRecoveryFooterActions({
    showRecovery: showSubscriptionRecovery,
    canCopy: canCopy && !operation,
    showCopyInStandardFooter: primaryAction === ArtifactFileSharePrimaryAction.Copy,
  });
  const copyActionClassName = footerActions.showRecovery
    ? 'border border-border bg-background text-secondary hover:bg-surface hover:text-foreground'
    : copyStatus === ArtifactFileShareCopyStatus.Failed
      ? 'bg-red-500 text-white hover:bg-red-500/90'
      : 'bg-primary text-primary-foreground hover:bg-primary-hover';

  return (
    <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/35 px-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-busy={isPreparing || Boolean(operation)}
        aria-labelledby="artifact-file-share-dialog-title"
        aria-describedby="artifact-file-share-dialog-description"
        className="relative w-full max-w-[440px] rounded-2xl bg-background p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <h2
              id="artifact-file-share-dialog-title"
              className="text-lg font-semibold leading-7 text-foreground"
            >
              {t('htmlShare')}
            </h2>
            <PublishingTrialStatus status={trialStatus} />
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            disabled={Boolean(operation)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            aria-label={t('close')}
            title={t('close')}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="mt-4 flex items-center gap-3 rounded-xl bg-surface px-3 py-2.5">
          <ArtifactPreviewIdentity
            artifact={artifact}
            className="flex min-w-0 flex-1 items-center gap-3"
            iconContainerClassName="flex h-9 w-9 flex-shrink-0 items-center justify-center"
            iconClassName="h-9 w-9 object-contain"
          />
          {footerActions.showStandardActions
            && isReady && intent === ArtifactFileShareIntent.Manage && showUpdateFile && (
              <button
                type="button"
                onClick={onUpdateFile}
                disabled={!canUpdateFile || Boolean(operation) || trialStatus.isExpired}
                title={
                  committedPermission === ArtifactFileSharePermission.Stopped
                    ? t('htmlShareDisabledCannotUpdate')
                    : undefined
                }
                className="inline-flex h-8 flex-shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshIcon />
                {updateButtonLabel}
              </button>
            )}
        </div>

        <div className="mt-5 flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium text-foreground">
            {t('artifactFileShareAccessPermission')}
          </h3>
          <AccessSwitch
            checked={isAccessEnabled}
            disabled={permissionDisabled}
            label={t('artifactFileShareAccessPermission')}
            onToggle={handleAccessToggle}
          />
        </div>

        <div
          id="artifact-file-share-dialog-description"
          className="mt-2 min-h-5 text-xs leading-5 text-muted"
        >
          {isPreparing && (
            <span className="inline-flex items-center gap-2" role="status">
              <LoadingIndicator />
              {message || t('artifactFileSharePreparing')}
            </span>
          )}
          {!isPreparing && isPermissionUpdating && !error && (
            <span role="status">{t('htmlShareAccessModeUpdating')}</span>
          )}
          {!isPreparing && isCreating && !error && (
            <span role="status">{t('artifactFileShareCreating')}</span>
          )}
          {!isPreparing && isUpdatingFile && !error && (
            <span className="inline-flex items-center gap-2" role="status">
              <LoadingIndicator />
              {t('htmlShareUpdatingFileHint')}
            </span>
          )}
          {!isPreparing && error && (
            <span className="text-red-500" role="alert">
              {error}
            </span>
          )}
          {!isPreparing && !error && !isPermissionUpdating && !isCreating && !isUpdatingFile && message && (
            <span role="status">{message}</span>
          )}
          {!isPreparing && !error && !message && shareCodeUnavailable && (
            <span>{t('htmlShareCodeUnavailable')}</span>
          )}
          {!isPreparing && !error && !message && !shareCodeUnavailable
            && (trialStatus.isExpired || stoppedNotice) && (
              <span className="font-medium text-red-500" role="status">
                {trialStatus.isExpired ? t('htmlShareStoppedNotice') : stoppedNotice}
              </span>
            )}
          {!isPreparing && !error && !message && !shareCodeUnavailable
            && !trialStatus.isExpired && !stoppedNotice && (
              <span role="status">
                {isAccessEnabled
                  ? displayedPermission === ArtifactFileSharePermission.Code
                    ? t('htmlShareAccessModeCodeHint')
                    : t('htmlShareAccessModePublicHint')
                  : intent === ArtifactFileShareIntent.Create
                    ? t('artifactFileShareEnableToCreateHint')
                    : t('htmlShareAvailabilityClosedHint')}
              </span>
            )}
        </div>

        <div className="mt-4 border-t border-border pt-4">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <h3 className="text-sm font-medium text-foreground">
              {t('htmlShareAccessMode')}
            </h3>
            <div
              className="flex flex-wrap items-center gap-x-5 gap-y-2"
              role="radiogroup"
              aria-label={t('htmlShareAccessMode')}
            >
              {ACCESS_MODE_OPTIONS.map(option => {
                const isSelected = displayedPermission === option.value;
                const isPending = isPermissionUpdating && displayedPermission === option.value;
                const isOptionDisabled = permissionDisabled || !isAccessEnabled;
                return (
                  <label
                    key={option.value}
                    className={`inline-flex items-center gap-2 text-sm transition-colors ${
                      isOptionDisabled
                        ? 'cursor-not-allowed text-muted'
                        : 'cursor-pointer text-foreground'
                    }`}
                  >
                    <input
                      type="radio"
                      name="artifact-file-share-permission"
                      value={option.value}
                      checked={isSelected}
                      disabled={isOptionDisabled}
                      onChange={() => onPermissionChange(option.value)}
                      className="h-4 w-4 accent-primary"
                    />
                    <span>{t(option.labelKey)}</span>
                    {isPending && <LoadingIndicator />}
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-end gap-3">
          {footerActions.showStandardActions
            && phase === ArtifactFileSharePhase.Error && canRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex h-10 min-w-[88px] items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover"
              >
                {t('artifactFileShareRetry')}
              </button>
            )}
          {footerActions.showStandardActions
            && primaryAction === ArtifactFileSharePrimaryAction.Create && (
              <button
                type="button"
                onClick={onCreate}
                disabled={!canCreate || Boolean(operation)}
                className="inline-flex h-10 min-w-[104px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {!isCreating && <LinkIcon />}
                {isCreating
                  ? t('artifactFileShareCreating')
                  : t('artifactFileShareCreateLink')}
              </button>
            )}
          {footerActions.showStandardActions
            && primaryAction === ArtifactFileSharePrimaryAction.UpdatePermission && (
              <button
                type="button"
                onClick={onSubmitPermission}
                disabled={!canSubmitPermission || Boolean(operation) || trialStatus.isExpired}
                className="inline-flex h-10 min-w-[128px] items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isPermissionUpdating
                  ? t('artifactFileSharePermissionUpdating')
                  : t('artifactFileShareUpdatePermissionAction')}
              </button>
            )}
          {footerActions.showCopy && (
            <button
              type="button"
              onClick={onCopy}
              disabled={footerActions.isCopyDisabled}
              className={`inline-flex h-10 min-w-[104px] items-center justify-center rounded-lg px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${copyActionClassName}`}
            >
              {copyButtonLabel}
            </button>
          )}
          {footerActions.showRecovery && recoveryMode && onRecoveryClick && (
            <PublishingSubscriptionRecoveryButton
              recoveryMode={recoveryMode}
              exposureKey={recoveryExposureKey}
              onExposure={onRecoveryExposure}
              onClick={onRecoveryClick}
            />
          )}
        </div>
      </div>
    </div>
  );
};

export default ArtifactFileShareDialog;