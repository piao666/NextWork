import {
  CheckCircleIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  ActivityServerErrorCode,
  type DailyCheckInDescriptor,
} from '@shared/activity/constants';
import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';

import dailyCheckInGiftUrl from '../assets/daily-check-in-gift.png';
import { authService } from '../services/auth';
import { i18nService } from '../services/i18n';
import type { RootState } from '../store';
import { ACCOUNT_MENU_COMPACT_CTA_CLASS_NAME } from './accountMenuStyles';
import {
  canClaimDailyCheckIn,
  formatDailyCheckInCredits,
  shouldShowDailyCheckInAccountMenuEntry,
  shouldShowDailyCheckInSidebar,
} from './dailyCheckInActivityState';
import {
  DailyCheckInAnalyticsActionType,
  DailyCheckInAnalyticsResult,
  DailyCheckInAnalyticsSource,
  getDailyCheckInAnalyticsContext,
  getDailyCheckInAnalyticsErrorCode,
  reportDailyCheckInAction,
} from './dailyCheckInAnalytics';
import {
  DailyCheckInRequestError,
  type DailyCheckInSnapshot,
  DailyCheckInStaleRequestError,
  useDailyCheckInActivity,
} from './useDailyCheckInActivity';

const CLAIM_SUCCESS_DURATION_MS = 2200;
const CJK_TEXT_PATTERN = /[\u3400-\u9fff]/;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

const showToast = (message: string): void => {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
};

export const getLocalizedDailyCheckInText = (
  serverText: string | null | undefined,
  fallback: string,
): string => {
  const trimmedText = serverText?.trim();
  if (!trimmedText) return fallback;
  if (i18nService.getLanguage() === 'en' && CJK_TEXT_PATTERN.test(trimmedText)) {
    return fallback;
  }
  return trimmedText;
};

const getRewardValidityDays = (
  claimedAt: string,
  expiresAt: string,
): number | null => {
  const claimedAtMs = Date.parse(claimedAt);
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(claimedAtMs)
      || !Number.isFinite(expiresAtMs)
      || expiresAtMs <= claimedAtMs) {
    return null;
  }
  return Math.max(1, Math.round(
    (expiresAtMs - claimedAtMs) / MILLISECONDS_PER_DAY,
  ));
};

const GiftIcon: React.FC<{ className?: string }> = ({ className = '' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    <path
      d="M4.5 9.25h15v10.25a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1V9.25Z"
      fill="currentColor"
      opacity="0.14"
    />
    <path
      d="M3.5 6.75h17v3.5h-17v-3.5Zm8.5 0v13.5M7.1 6.6C5.7 5.75 5.5 3.5 7.2 3.1c1.75-.4 3.7 2.35 4.8 3.65M16.9 6.6c1.4-.85 1.6-3.1-.1-3.5-1.75-.4-3.7 2.35-4.8 3.65"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

interface DailyCheckInLoginModalProps {
  descriptor: DailyCheckInDescriptor;
  onClose: () => void;
}

export const DailyCheckInLoginModal: React.FC<DailyCheckInLoginModalProps> = ({
  descriptor,
  onClose,
}) => {
  const [startingLogin, setStartingLogin] = useState(false);
  const modalTitle = getLocalizedDailyCheckInText(
    descriptor.guestModalTitle,
    i18nService.t('dailyCheckInGuestModalTitle'),
  );
  const modalDescription = getLocalizedDailyCheckInText(
    descriptor.guestModalDescription,
    i18nService.t('dailyCheckInGuestModalDescription'),
  );
  const modalActionText = getLocalizedDailyCheckInText(
    descriptor.guestModalActionText,
    i18nService.t('dailyCheckInGuestModalAction'),
  );

  const startLogin = async () => {
    if (startingLogin) return;
    setStartingLogin(true);
    try {
      const result = await authService.login();
      if (!result.success) {
        throw new Error(result.error || i18nService.t('dailyCheckInLoginFailed'));
      }
      onClose();
    } catch (error) {
      showToast(error instanceof Error
        ? error.message
        : i18nService.t('dailyCheckInLoginFailed'));
    } finally {
      setStartingLogin(false);
    }
  };

  return createPortal(
    <div
      className="non-draggable fixed inset-0 z-[110] flex items-center justify-center bg-black/30 p-6 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={modalTitle}
    >
      <button
        type="button"
        className="absolute inset-0 cursor-default"
        aria-label={i18nService.t('close')}
        onClick={onClose}
      />
      <section className="relative z-10 w-[320px] overflow-hidden rounded-2xl border border-black/10 bg-surface px-5 pb-4 pt-5 text-center shadow-2xl dark:border-white/10 dark:bg-surface-raised">
        <button
          type="button"
          className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-full text-secondary transition-colors hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10"
          aria-label={i18nService.t('close')}
          onClick={onClose}
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
        <img
          src={dailyCheckInGiftUrl}
          alt=""
          aria-hidden="true"
          className="mx-auto -mt-1 mb-3 h-[78px] w-[92px] object-contain drop-shadow-lg"
        />
        <h2 className="text-base font-semibold text-foreground">
          {modalTitle}
        </h2>
        <p className="mx-auto mt-2 max-w-[260px] text-xs leading-5 text-secondary">
          {modalDescription}
        </p>
        <button
          type="button"
          disabled={startingLogin}
          onClick={() => void startLogin()}
          className="mt-5 flex h-10 w-full items-center justify-center rounded-lg bg-[#4D73E8] text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {startingLogin
            ? i18nService.t('dailyCheckInStartingLogin')
            : modalActionText}
        </button>
        <p className="mt-2 text-[10px] leading-4 text-secondary/80">
          {i18nService.t('dailyCheckInLoginHint')}
        </p>
      </section>
    </div>,
    document.body,
  );
};

interface DailyCheckInHeaderEntryProps {
  enabled?: boolean;
  suppressed?: boolean;
}

interface DailyCheckInAccountMenuEntryProps {
  enabled?: boolean;
  initialSnapshot?: DailyCheckInSnapshot | null;
  loadOnMount?: boolean;
  suppressed?: boolean;
}

interface DailyCheckInSuccessState {
  credits: number;
  validityDays: number | null;
}

interface DailyCheckInSuccessPopoverProps {
  success: DailyCheckInSuccessState;
  className: string;
}

interface DailyCheckInEntryControllerOptions {
  enabled?: boolean;
  initialSnapshot?: DailyCheckInSnapshot | null;
  loadOnMount?: boolean;
  suppressed?: boolean;
  showClaimedToday?: boolean;
  source: DailyCheckInAnalyticsSource;
  successDurationMs?: number | null;
}

const DailyCheckInSuccessPopover: React.FC<DailyCheckInSuccessPopoverProps> = ({
  success,
  className,
}) => (
  <section
    role="status"
    aria-live="polite"
    className={`flex items-center gap-3 rounded-xl border border-[#F1D3C0] bg-[#FFF9F5] p-3 text-[#59321F] shadow-popover dark:border-[#704530] dark:bg-[#302621] dark:text-[#F7D5C1] ${className}`}
  >
    <img
      src={dailyCheckInGiftUrl}
      alt=""
      aria-hidden="true"
      className="h-12 w-12 shrink-0 object-contain"
    />
    <div className="min-w-0">
      <div className="text-sm font-semibold">
        {i18nService.t('dailyCheckInRewardReceived')}
      </div>
      <div className="mt-0.5 text-base font-bold text-[#E36E32]">
        {i18nService.t('dailyCheckInRewardCredits').replace(
          '{credits}',
          formatDailyCheckInCredits(success.credits),
        )}
      </div>
      {success.validityDays !== null && (
        <div className="mt-0.5 text-[10px] text-[#8A6756] dark:text-[#C6A28E]">
          {i18nService.t('dailyCheckInValidityDays').replace(
            '{days}',
            String(success.validityDays),
          )}
        </div>
      )}
    </div>
  </section>
);

const useDailyCheckInEntryController = ({
  enabled = true,
  initialSnapshot = null,
  loadOnMount = true,
  suppressed = false,
  showClaimedToday = false,
  source,
  successDurationMs = CLAIM_SUCCESS_DURATION_MS,
}: DailyCheckInEntryControllerOptions) => {
  const isLoggedIn = useSelector((state: RootState) => state.auth.isLoggedIn);
  const activityEnabled = enabled && (loadOnMount || initialSnapshot !== null);
  const {
    snapshot,
    claiming,
    claim,
  } = useDailyCheckInActivity({
    autoRefresh: loadOnMount,
    enabled: activityEnabled,
    initialSnapshot,
    loadOnMount,
  });
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [success, setSuccess] = useState<DailyCheckInSuccessState | null>(null);
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearSuccessTimer = useCallback(() => {
    if (!successTimerRef.current) return;
    clearTimeout(successTimerRef.current);
    successTimerRef.current = null;
  }, []);

  const showSuccess = useCallback((next: DailyCheckInSuccessState) => {
    clearSuccessTimer();
    setSuccess(next);
    if (successDurationMs === null) return;
    successTimerRef.current = setTimeout(() => {
      setSuccess(null);
      successTimerRef.current = null;
    }, successDurationMs);
  }, [clearSuccessTimer, successDurationMs]);

  useEffect(() => () => clearSuccessTimer(), [clearSuccessTimer]);

  useEffect(() => {
    if (!enabled || suppressed) {
      setLoginModalOpen(false);
      clearSuccessTimer();
      setSuccess(null);
    }
  }, [clearSuccessTimer, enabled, suppressed]);

  useEffect(() => {
    if (isLoggedIn) setLoginModalOpen(false);
  }, [isLoggedIn]);

  const handleClaim = useCallback(async () => {
    if (!snapshot || claiming || success) return;
    const analyticsContext = getDailyCheckInAnalyticsContext({
      context: snapshot.context,
      descriptor: snapshot.descriptor,
      isLoggedIn,
      source,
    });
    reportDailyCheckInAction(analyticsContext, {
      actionType: DailyCheckInAnalyticsActionType.ClaimClick,
    });
    console.debug('[DailyCheckInActivity] claim requested', {
      source,
      activityCode: snapshot.descriptor.activityCode,
      configRevision: snapshot.descriptor.configRevision,
    });
    if (!isLoggedIn || !snapshot.context.authenticated) {
      reportDailyCheckInAction(analyticsContext, {
        actionType: DailyCheckInAnalyticsActionType.LoginRequired,
        result: DailyCheckInAnalyticsResult.Failed,
        errorCode: 'login_required',
      });
      console.debug('[DailyCheckInActivity] login required before claim', {
        source,
        activityCode: snapshot.descriptor.activityCode,
      });
      setLoginModalOpen(true);
      return;
    }

    try {
      const response = await claim();
      showSuccess({
        credits: response.result.creditsGranted,
        validityDays: getRewardValidityDays(
          response.result.claimedAt,
          response.result.expiresAt,
        ),
      });
      console.debug('[DailyCheckInActivity] claim succeeded', {
        source,
        activityCode: response.result.activityCode,
        creditsGranted: response.result.creditsGranted,
      });
      reportDailyCheckInAction(analyticsContext, {
        actionType: DailyCheckInAnalyticsActionType.ClaimSuccess,
        result: DailyCheckInAnalyticsResult.Success,
      });
    } catch (error) {
      if (error instanceof DailyCheckInStaleRequestError) return;
      if (error instanceof DailyCheckInRequestError) {
        if (error.code === ActivityServerErrorCode.AlreadyClaimed) {
          showSuccess({
            credits: snapshot.context.state.rewardCredits,
            validityDays: null,
          });
          reportDailyCheckInAction(analyticsContext, {
            actionType: DailyCheckInAnalyticsActionType.ClaimAlreadyClaimed,
            result: DailyCheckInAnalyticsResult.Success,
            errorCode: getDailyCheckInAnalyticsErrorCode(error.code),
          });
          return;
        }
        if (error.code === ActivityServerErrorCode.LoginRequired) {
          console.debug('[DailyCheckInActivity] server requested login before claim', {
            source,
            activityCode: snapshot.descriptor.activityCode,
          });
          reportDailyCheckInAction(analyticsContext, {
            actionType: DailyCheckInAnalyticsActionType.LoginRequired,
            result: DailyCheckInAnalyticsResult.Failed,
            errorCode: getDailyCheckInAnalyticsErrorCode(error.code),
          });
          setLoginModalOpen(true);
          return;
        }
        if (error.code === ActivityServerErrorCode.NotActive
            || error.code === ActivityServerErrorCode.NotFound) {
          reportDailyCheckInAction(analyticsContext, {
            actionType: DailyCheckInAnalyticsActionType.ClaimUnavailable,
            result: DailyCheckInAnalyticsResult.Failed,
            errorCode: getDailyCheckInAnalyticsErrorCode(error.code),
          });
          return;
        }
      }
      console.warn('[DailyCheckInActivity] claim failed', {
        source,
        activityCode: snapshot.descriptor.activityCode,
      }, error);
      reportDailyCheckInAction(analyticsContext, {
        actionType: DailyCheckInAnalyticsActionType.ClaimFailed,
        result: DailyCheckInAnalyticsResult.Failed,
        errorCode: error instanceof DailyCheckInRequestError
          ? getDailyCheckInAnalyticsErrorCode(error.code)
          : 'unknown',
      });
      showToast(i18nService.t('dailyCheckInClaimFailed'));
    }
  }, [claim, claiming, isLoggedIn, showSuccess, snapshot, source, success]);

  const stateAllowsEntry = snapshot
    ? showClaimedToday
      ? shouldShowDailyCheckInAccountMenuEntry(snapshot.context)
      : shouldShowDailyCheckInSidebar(snapshot.context)
    : false;

  const entryLabel = getLocalizedDailyCheckInText(
    snapshot?.descriptor.cardTitle,
    i18nService.t('dailyCheckInEntry'),
  );
  const buttonLabel = success
    ? i18nService.t('dailyCheckInTodayClaimed')
    : claiming
      ? i18nService.t('dailyCheckInClaiming')
      : entryLabel;

  return {
    buttonLabel,
    claiming,
    entryLabel,
    handleClaim,
    isVisible: enabled && !suppressed && (stateAllowsEntry || success !== null),
    loginModalOpen,
    setLoginModalOpen,
    snapshot,
    success,
  };
};

export const DailyCheckInHeaderEntry: React.FC<
  DailyCheckInHeaderEntryProps
> = ({ enabled = true, suppressed = false }) => {
  const {
    buttonLabel,
    claiming,
    handleClaim,
    isVisible,
    loginModalOpen,
    setLoginModalOpen,
    snapshot,
    success,
  } = useDailyCheckInEntryController({
    enabled,
    suppressed,
    source: DailyCheckInAnalyticsSource.HomeHeader,
  });

  if (!isVisible) return null;

  return (
    <>
      <div className="relative mr-2">
        <button
          type="button"
          disabled={claiming || success !== null}
          onClick={() => void handleClaim()}
          className="inline-flex h-8 max-w-[240px] items-center gap-1.5 rounded-full border border-[#F1D3C0] bg-[#FFF8F3] px-3 text-xs font-medium text-[#7C4328] shadow-subtle transition-colors hover:bg-[#FFF0E6] disabled:cursor-default dark:border-[#704530] dark:bg-[#352A25] dark:text-[#F5C4A5] dark:hover:bg-[#403029]"
        >
          {success ? (
            <CheckCircleIcon className="h-4 w-4 shrink-0 text-[#E36E32]" />
          ) : (
            <img
              src={dailyCheckInGiftUrl}
              alt=""
              aria-hidden="true"
              className="h-4 w-4 shrink-0 object-contain"
            />
          )}
          <span className="truncate">{buttonLabel}</span>
        </button>

        {success && (
          <DailyCheckInSuccessPopover
            success={success}
            className="absolute right-0 top-10 z-50 w-[226px]"
          />
        )}
      </div>

      {loginModalOpen && snapshot && (
        <DailyCheckInLoginModal
          descriptor={snapshot.descriptor}
          onClose={() => setLoginModalOpen(false)}
        />
      )}
    </>
  );
};

export const DailyCheckInAccountMenuEntry: React.FC<
  DailyCheckInAccountMenuEntryProps
> = ({
  enabled = true,
  initialSnapshot = null,
  loadOnMount = true,
  suppressed = false,
}) => {
  const {
    claiming,
    entryLabel,
    handleClaim,
    isVisible,
    loginModalOpen,
    setLoginModalOpen,
    snapshot,
    success,
  } = useDailyCheckInEntryController({
    enabled,
    initialSnapshot,
    loadOnMount,
    suppressed,
    showClaimedToday: true,
    source: DailyCheckInAnalyticsSource.AccountMenu,
  });

  if (!isVisible) return null;

  const actionLabel = success
    ? i18nService.t('dailyCheckInTodayClaimed')
    : snapshot?.context.state.claimedToday
      ? i18nService.t('dailyCheckInClaimedAction')
      : claiming
      ? i18nService.t('dailyCheckInClaiming')
      : i18nService.t('dailyCheckInClaimNow');
  const claimed = success !== null || Boolean(snapshot?.context.state.claimedToday);

  return (
    <>
      <div className="relative px-2 py-1">
        <button
          type="button"
          disabled={claiming || claimed}
          onClick={() => void handleClaim()}
          className="flex h-8 w-full items-center gap-1.5 rounded-lg border border-[#F1D3C0] bg-[#FFF8F3] px-2 text-left text-[13px] font-medium text-[#7C4328] shadow-subtle transition-colors hover:bg-[#FFF0E6] disabled:cursor-default dark:border-[#704530] dark:bg-[#352A25] dark:text-[#F5C4A5] dark:hover:bg-[#403029]"
        >
          {claimed ? (
            <CheckCircleIcon className="h-[18px] w-[18px] shrink-0 text-[#E36E32]" />
          ) : (
            <img
              src={dailyCheckInGiftUrl}
              alt=""
              aria-hidden="true"
              className="h-[18px] w-[18px] shrink-0 object-contain"
            />
          )}
          <span className="min-w-0 flex-1 truncate">{entryLabel}</span>
          <span
            className={`ml-1 ${ACCOUNT_MENU_COMPACT_CTA_CLASS_NAME} ${
              claimed
                ? 'bg-[#F8D8C7] text-white dark:bg-[#704530] dark:text-[#F7D5C1]'
                : 'bg-[#111111] text-white dark:bg-white dark:text-black'
            }`}
          >
            {actionLabel}
          </span>
        </button>

        {success && (
          <DailyCheckInSuccessPopover
            success={success}
            className="absolute left-2 right-2 top-10 z-[60]"
          />
        )}
      </div>

      {loginModalOpen && snapshot && (
        <DailyCheckInLoginModal
          descriptor={snapshot.descriptor}
          onClose={() => setLoginModalOpen(false)}
        />
      )}
    </>
  );
};

interface DailyCheckInSidebarCardProps {
  snapshot: DailyCheckInSnapshot;
  claiming: boolean;
  successCredits: number | null;
  hidden: boolean;
  onClaim: () => void;
  onDismiss: () => void;
}

export const DailyCheckInSidebarCard: React.FC<DailyCheckInSidebarCardProps> = ({
  snapshot,
  claiming,
  successCredits,
  hidden,
  onClaim,
  onDismiss,
}) => {
  const { descriptor, context } = snapshot;
  const { state } = context;
  const rewardCredits = formatDailyCheckInCredits(state.rewardCredits);
  const claimedCredits = formatDailyCheckInCredits(state.claimedCredits);
  const claimDisabled = claiming
    || successCredits !== null
    || (context.authenticated && !canClaimDailyCheckIn(context));

  return (
    <div
      className={`${hidden ? 'pointer-events-none' : 'pointer-events-auto'} relative w-full overflow-hidden rounded-xl border border-[#F2DACC] bg-[linear-gradient(145deg,#FFF8F3,#FFFFFF)] p-2.5 text-[#35251D] shadow-[0_5px_14px_rgba(77,42,25,0.12)]`}
    >
      <div className="flex items-center gap-1.5 pr-5">
        <img
          src={dailyCheckInGiftUrl}
          alt=""
          aria-hidden="true"
          className="h-5 w-5 shrink-0 object-contain"
        />
        <span className="truncate text-[11px] font-semibold">
          {descriptor.cardTitle}
        </span>
        <span className="ml-auto shrink-0 rounded-full bg-[#FFF0E6] px-1.5 py-0.5 text-[8px] text-[#A95A31]">
          {descriptor.periodLabel}
        </span>
      </div>
      <button
        type="button"
        tabIndex={hidden ? -1 : 0}
        onClick={onDismiss}
        className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full text-[#9D7F6E] transition-colors hover:bg-[#FFF0E6] hover:text-[#4A3023]"
        aria-label={i18nService.t('close')}
      >
        <XMarkIcon className="h-3.5 w-3.5" />
      </button>
      <div className="mt-2 text-[13px] font-bold">
        {i18nService.t('dailyCheckInRewardPerDay')
          .replace('{credits}', rewardCredits)}
      </div>
      <div className="mt-0.5 text-[9px] text-[#806A5D]">
        {i18nService.t('dailyCheckInProgress')
          .replace('{claimed}', String(state.claimedDays))
          .replace('{total}', String(state.totalDays))
          .replace('{credits}', claimedCredits)}
      </div>
      <button
        type="button"
        tabIndex={hidden ? -1 : 0}
        disabled={claimDisabled}
        onClick={onClaim}
        className={`mt-2 flex h-8 w-full items-center justify-center gap-1 rounded-lg text-[11px] font-semibold text-white transition-colors disabled:cursor-default ${
          successCredits !== null
            ? 'bg-[#F08A58]'
            : 'bg-[#303136] hover:bg-[#202126] disabled:bg-[#696A6E]'
        }`}
      >
        {successCredits !== null && <CheckCircleIcon className="h-3.5 w-3.5" />}
        {successCredits !== null
          ? i18nService.t('dailyCheckInClaimedCredits')
            .replace('{credits}', formatDailyCheckInCredits(successCredits))
          : claiming
            ? i18nService.t('dailyCheckInClaiming')
            : i18nService.t('dailyCheckInClaimNow')}
      </button>
    </div>
  );
};

interface DailyCheckInProfileCardProps {
  snapshot: DailyCheckInSnapshot;
  claiming: boolean;
  onClaim: () => Promise<void>;
}

export const DailyCheckInProfileCard: React.FC<DailyCheckInProfileCardProps> = ({
  snapshot,
  claiming,
  onClaim,
}) => {
  const { descriptor, context } = snapshot;
  const { state } = context;
  const disabled = claiming || !canClaimDailyCheckIn(context);
  const actionText = state.completed
    ? i18nService.t('dailyCheckInCompleted')
    : state.claimedToday
      ? i18nService.t('dailyCheckInTodayClaimed')
      : claiming
        ? i18nService.t('dailyCheckInClaiming')
        : i18nService.t('dailyCheckInClaimNow');

  return (
    <div className="mx-2 my-1.5 rounded-xl border border-[#F1D7C8] bg-[linear-gradient(145deg,#FFF8F2,#FFFDFB)] p-2.5 text-[#35251D]">
      <div className="flex items-center gap-1.5">
        <GiftIcon className="h-3.5 w-3.5 text-[#E86A30]" />
        <span className="text-[11px] font-semibold">{descriptor.cardTitle}</span>
        <span className="ml-auto rounded-full bg-[#FFF0E6] px-1.5 py-0.5 text-[8px] text-[#A95A31]">
          {descriptor.periodLabel}
        </span>
      </div>
      <div className="mt-2 flex items-end justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold">
            {i18nService.t('dailyCheckInRewardPerDay').replace(
              '{credits}',
              formatDailyCheckInCredits(state.rewardCredits),
            )}
          </div>
          <div className="mt-0.5 truncate text-[9px] text-[#806A5D]">
            {i18nService.t('dailyCheckInProgress')
              .replace('{claimed}', String(state.claimedDays))
              .replace('{total}', String(state.totalDays))
              .replace(
                '{credits}',
                formatDailyCheckInCredits(state.claimedCredits),
              )}
          </div>
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={() => void onClaim()}
          className="shrink-0 rounded-md border border-[#F0CDB9] bg-[#FFF1E8] px-2 py-1 text-[9px] font-semibold text-[#C45D28] transition-colors hover:bg-[#FFE7D7] disabled:cursor-default disabled:opacity-80"
        >
          {actionText}
        </button>
      </div>
    </div>
  );
};
