import type { PublishingSubscriptionRecoveryMode } from '@shared/publishing/constants';
import type { FC, RefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { toAbsoluteArtifactPath } from '@/services/artifactParser';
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
import { getPublishingRecoveryFooterActions } from './publishingRecoveryFooterModel';
import PublishingSubscriptionRecoveryButton from './PublishingSubscriptionRecoveryButton';
import { shouldShowPublishingSubscriptionRecovery } from './publishingSubscriptionRecoveryPolicy';
import {
  PublishingTrialStatus,
  usePublishingTrialStatus,
} from './PublishingTrialStatus';

const t = (key: string) => i18nService.t(key);

/** File size shown under the artifact title, e.g. `25.2 KB`. */
const formatFileSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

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
  onRecoveryClick?: () => void;
}

const CloseIcon = () => (
  <svg
    width="20"
    height="20"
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

/**
 * 会话侧边栏「运行中」同款图标（品牌色 PNG + 反向旋转），
 * 用在主色按钮上时用 filter 压成纯白，避免深底上看不清。
 */
const CreatingSpinner = () => (
  <img
    src={`${import.meta.env.BASE_URL}icon_loading.png`}
    alt=""
    aria-hidden="true"
    draggable={false}
    className="h-3.5 w-3.5 animate-spin [animation-direction:reverse] [filter:brightness(0)_invert(1)]"
  />
);

/** 复制成功浮层里的绿色对勾（20×20）。 */
const CopySuccessBadgeIcon = () => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 20 20"
    fill="none"
    className="h-5 w-5 flex-shrink-0 text-green-500"
    aria-hidden="true"
  >
    <circle cx="10" cy="10" r="10" fill="currentColor" />
    <path
      d="M6 10.2 8.6 12.8 14.1 7.3"
      stroke="#fff"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** 复制成功浮层：设计稿 152×56，绿勾 + 「复制成功！」，居中盖在弹窗上。 */
const CopySuccessToast = () => (
  <div className="pointer-events-none absolute inset-0 z-[5] flex items-center justify-center">
    <div
      role="status"
      className="flex items-center justify-center gap-3"
      style={{
        width: 152,
        height: 56,
        padding: '16px 20px',
        borderRadius: 8,
        background: '#FFFFFF',
        boxShadow: '0px 0px 10px 0px rgba(0, 0, 0, 0.08)',
      }}
    >
      <CopySuccessBadgeIcon />
      <span
        className="whitespace-nowrap"
        style={{
          fontFamily: '"PingFang SC"',
          fontSize: 16,
          fontWeight: 'normal',
          lineHeight: '24px',
          letterSpacing: 'normal',
          textAlign: 'center',
          color: '#1F1F1F',
        }}
      >
        {t('artifactFileShareCopySucceeded')}
      </span>
    </div>
  </div>
);

const CheckIcon = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2.6 6.3 4.9 8.6 9.4 3.9" />
  </svg>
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
    } ${checked ? 'bg-black dark:bg-primary' : 'bg-gray-300 dark:bg-gray-600'}`}
  >
    <span
      className={`h-[18px] w-[18px] rounded-full bg-surface shadow transition-transform ${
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
  onRecoveryClick,
}: ArtifactFileShareDialogProps) => {
  const trialStatus = usePublishingTrialStatus(accessExpiresAt);
  const [fileSizeText, setFileSizeText] = useState<string | undefined>(undefined);
  useEffect(() => {
    const filePath = artifact.filePath;
    if (!filePath) {
      setFileSizeText(undefined);
      return;
    }
    let cancelled = false;
    const statRequest = window.electron?.dialog?.statFile?.(toAbsoluteArtifactPath(filePath));
    if (!statRequest) {
      setFileSizeText(undefined);
      return;
    }
    statRequest
      .then(result => {
        if (cancelled) return;
        setFileSizeText(
          result?.success && typeof result.size === 'number'
            ? formatFileSize(result.size) || undefined
            : undefined,
        );
      })
      .catch(() => {
        if (!cancelled) setFileSizeText(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [artifact.filePath]);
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
  // 复制成功不再改按钮文案（已改由弹窗内的浮层提示，见 CopySuccessToast），失败态仍红底提示。
  const copyButtonLabel =
    copyStatus === ArtifactFileShareCopyStatus.Failed ? t('copyFailed') : t('htmlShareCopyLink');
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
  const footerActions = getPublishingRecoveryFooterActions({
    showRecovery: showSubscriptionRecovery,
    canCopy: canCopy && !operation,
    showCopyInStandardFooter: primaryAction === ArtifactFileSharePrimaryAction.Copy,
  });
  const copyActionClassName = footerActions.showRecovery
    ? 'border border-border bg-background text-secondary hover:bg-surface hover:text-foreground'
    : copyStatus === ArtifactFileShareCopyStatus.Failed
      ? 'bg-red-500 text-white hover:bg-red-500/90'
      : 'bg-[#181818] text-white hover:bg-[#181818]/90 dark:bg-primary';

  return (
    <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/35 px-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-busy={isPreparing || Boolean(operation)}
        aria-labelledby="artifact-file-share-dialog-title"
        aria-describedby="artifact-file-share-dialog-description"
        className="relative w-full max-w-[440px] rounded-2xl bg-white p-6 shadow-2xl dark:bg-background"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <h2
              id="artifact-file-share-dialog-title"
              className="text-[17px] font-medium leading-6 text-foreground"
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
            className="inline-flex h-5 w-5 items-center justify-center rounded text-[#6B6B6B] transition-colors hover:bg-surface hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 dark:text-muted"
            aria-label={t('close')}
            title={t('close')}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="mt-4 flex items-center gap-3 rounded-xl bg-[#F2F2F2] px-4 py-3 dark:bg-surface">
          <ArtifactPreviewIdentity
            artifact={artifact}
            className="flex min-w-0 flex-1 items-center gap-3"
            iconContainerClassName="flex h-6 w-6 flex-shrink-0 items-center justify-center"
            iconClassName="h-6 w-6 object-contain"
            titleClassName="truncate text-[16px] font-medium leading-[22px] text-black dark:text-foreground"
            subtitle={fileSizeText}
            subtitleClassName="mt-0.5 truncate text-[13px] leading-[18px] text-[#868686]"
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
                className="inline-flex h-[38px] flex-shrink-0 items-center gap-1 rounded-lg border-[0.5px] border-[#B5B5B5] bg-transparent px-3 py-2 text-sm font-normal leading-[22px] text-[#585858] transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 dark:border-border dark:text-secondary"
              >
                <i
                  className="iconfont icon-update"
                  style={{ fontSize: 14, lineHeight: 1 }}
                  aria-hidden="true"
                />
                {updateButtonLabel}
              </button>
            )}
        </div>

        <div className="mt-4 flex items-center justify-between gap-3">
          <h3 className="text-[15px] font-medium leading-[22px] text-[#585858] dark:text-foreground">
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
          className="mt-2 min-h-5 text-xs leading-5 text-[#B5B5B5] dark:text-muted"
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
            <h3 className="text-[15px] font-medium leading-[22px] text-[#585858] dark:text-foreground">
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
                      className="peer sr-only"
                    />
                    <span
                      aria-hidden="true"
                      className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border border-[#D1D1D1] text-white transition-colors dark:border-border [&>svg]:opacity-0 peer-checked:border-black peer-checked:bg-black dark:peer-checked:border-primary dark:peer-checked:bg-primary peer-checked:[&>svg]:opacity-100 peer-focus-visible:ring-2 peer-focus-visible:ring-primary/40 peer-disabled:opacity-50"
                    >
                      <CheckIcon />
                    </span>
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
                aria-busy={isCreating}
                className={`inline-flex h-10 min-w-[104px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#181818] px-4 text-sm font-medium text-white transition-colors enabled:hover:bg-[#181818]/90 disabled:cursor-not-allowed dark:bg-primary ${isCreating ? '' : 'disabled:opacity-50'}`}
              >
                <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
                  {isCreating ? <CreatingSpinner /> : <LinkIcon />}
                </span>
                <span className="grid">
                  <span aria-hidden="true" className="invisible col-start-1 row-start-1">{t('artifactFileShareCreating')}</span>
                  <span aria-hidden="true" className="invisible col-start-1 row-start-1">{t('artifactFileShareCreateLink')}</span>
                  <span className="col-start-1 row-start-1">{t(isCreating ? 'artifactFileShareCreating' : 'artifactFileShareCreateLink')}</span>
                </span>
              </button>
            )}
          {footerActions.showStandardActions
            && primaryAction === ArtifactFileSharePrimaryAction.UpdatePermission && (
              <button
                type="button"
                onClick={onSubmitPermission}
                disabled={!canSubmitPermission || Boolean(operation) || trialStatus.isExpired}
                className="inline-flex h-10 min-w-[128px] items-center justify-center rounded-lg bg-[#181818] px-4 text-sm font-medium text-white transition-colors hover:bg-[#181818]/90 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-primary dark:hover:bg-primary-hover"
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
              className={`inline-flex h-10 min-w-[104px] items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${copyActionClassName}`}
            >
              <i
                className="iconfont icon-CheckCircleOutlined text-white"
                style={{ fontSize: 16, lineHeight: 1 }}
                aria-hidden="true"
              />
              {copyButtonLabel}
            </button>
          )}
          {footerActions.showRecovery && recoveryMode && onRecoveryClick && (
            <PublishingSubscriptionRecoveryButton
              recoveryMode={recoveryMode}
              onClick={onRecoveryClick}
            />
          )}
        </div>

        {copyStatus === ArtifactFileShareCopyStatus.Copied && <CopySuccessToast />}
      </div>
    </div>
  );
};

export default ArtifactFileShareDialog;
