import { useCallback, useEffect, useId, useMemo, useRef } from 'react';

import { i18nService } from '@/services/i18n';

import {
  ArtifactSubscriptionBlockReason,
  ArtifactSubscriptionFeature,
  getArtifactSubscriptionPromptCopyKeys,
} from './artifactSubscriptionGate';
import {
  createPublishingAnalyticsDialog,
  getPublishingDialogTypeForSubscriptionReason,
  PublishingAnalyticsActionType,
  type PublishingAnalyticsAttemptContext,
  PublishingAnalyticsCtaId,
  PublishingAnalyticsTarget,
  reportPublishingDialogAction,
  reportPublishingDialogExposure,
} from './publishingAnalytics';
import PublishingRestrictionDialogShell from './PublishingRestrictionDialogShell';

interface ArtifactSubscriptionPromptDialogProps {
  feature: ArtifactSubscriptionFeature;
  reason: ArtifactSubscriptionBlockReason;
  onCancel: () => void;
  onLogin: () => void;
  analyticsAttempt?: PublishingAnalyticsAttemptContext | null;
}

const ArtifactSubscriptionPromptDialog = ({
  feature,
  reason,
  onCancel,
  onLogin,
  analyticsAttempt,
}: ArtifactSubscriptionPromptDialogProps) => {
  const initialButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const copyKeys = getArtifactSubscriptionPromptCopyKeys(feature, reason);
  const analyticsDialog = useMemo(() => (
    analyticsAttempt
      ? createPublishingAnalyticsDialog(
          analyticsAttempt,
          getPublishingDialogTypeForSubscriptionReason(reason),
        )
      : null
  ), [analyticsAttempt, reason]);

  useEffect(() => {
    if (analyticsDialog) reportPublishingDialogExposure(analyticsDialog);
  }, [analyticsDialog]);

  const reportAction = useCallback((
    actionType: PublishingAnalyticsActionType,
    ctaId: PublishingAnalyticsCtaId,
    target: PublishingAnalyticsTarget,
  ) => {
    if (analyticsDialog) {
      reportPublishingDialogAction(analyticsDialog, { actionType, ctaId, target });
    }
  }, [analyticsDialog]);

  const handleClose = useCallback(() => {
    reportAction(
      PublishingAnalyticsActionType.Close,
      PublishingAnalyticsCtaId.Close,
      PublishingAnalyticsTarget.Dismiss,
    );
    onCancel();
  }, [onCancel, reportAction]);

  return (
    <PublishingRestrictionDialogShell
      titleId={titleId}
      descriptionId={descriptionId}
      onClose={handleClose}
      initialFocusRef={initialButtonRef}
      maxWidthClassName="max-w-[448px]"
      overlayClassName="fixed inset-0 z-[10000] flex items-center justify-center bg-black/35 p-4"
    >
      <div className="px-8 py-9">
        <h2 id={titleId} className="px-8 text-center text-lg font-semibold text-foreground">
          {i18nService.t(copyKeys.titleKey)}
        </h2>
        <div
          id={descriptionId}
          className="mt-5 break-words text-center text-sm leading-6 text-foreground"
          aria-live="polite"
        >
          {i18nService.t(copyKeys.messageKey)}
        </div>
        <div className="mt-8 flex flex-col items-stretch gap-3">
          <button
            ref={initialButtonRef}
            type="button"
            onClick={() => {
              reportAction(
                PublishingAnalyticsActionType.Click,
                PublishingAnalyticsCtaId.Primary,
                PublishingAnalyticsTarget.Login,
              );
              onLogin();
            }}
            className="h-11 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            {i18nService.t('publishingTrialLoginAction')}
          </button>
          <button
            type="button"
            onClick={handleClose}
            className="self-center text-sm text-muted transition-colors hover:text-foreground"
          >
            {i18nService.t('cancel')}
          </button>
        </div>
      </div>
    </PublishingRestrictionDialogShell>
  );
};

export default ArtifactSubscriptionPromptDialog;