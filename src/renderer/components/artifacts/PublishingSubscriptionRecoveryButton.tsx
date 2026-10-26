import type { PublishingSubscriptionRecoveryMode } from '@shared/publishing/constants';

import { i18nService } from '@/services/i18n';

import { getPublishingSubscriptionRecoveryLabelKey } from './publishingSubscriptionRecoveryPolicy';

interface PublishingSubscriptionRecoveryButtonProps {
  recoveryMode: PublishingSubscriptionRecoveryMode;
  onClick: () => void;
  compact?: boolean;
}

const PublishingSubscriptionRecoveryButton = ({
  recoveryMode,
  onClick,
  compact = false,
}: PublishingSubscriptionRecoveryButtonProps) => {
  const label = i18nService.t(getPublishingSubscriptionRecoveryLabelKey(recoveryMode));

  return (
    <button
      type="button"
      onClick={event => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
      aria-label={label}
      title={label}
      className={`inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-lg bg-black font-medium text-white transition-colors hover:bg-neutral-800 active:bg-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/40 focus-visible:ring-offset-2 focus-visible:ring-offset-background dark:bg-white dark:text-black dark:hover:bg-neutral-200 dark:active:bg-neutral-300 dark:focus-visible:ring-white/60 ${
        compact ? 'h-7 px-2.5 text-xs' : 'h-10 min-w-[112px] px-4 text-sm'
      }`}
    >
      {label}
    </button>
  );
};

export default PublishingSubscriptionRecoveryButton;
