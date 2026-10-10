import React from 'react';

import { i18nService } from '../../services/i18n';

interface ExpandAgentTasksRowProps {
  isLoading: boolean;
  label: string;
  onClick: () => void;
  secondaryLabel?: string;
  onSecondaryClick?: () => void;
}

const ExpandAgentTasksRow: React.FC<ExpandAgentTasksRowProps> = ({
  isLoading,
  label,
  onClick,
  secondaryLabel,
  onSecondaryClick,
}) => {
  return (
    <div className="agent-sidebar-row-box sidebar-interactive-row flex h-7 items-center gap-5 rounded-md pl-[30px] pr-2.5 text-[length:var(--lobster-text-sidebarCompact)] font-normal">
      <button
        type="button"
        onClick={onClick}
        disabled={isLoading}
        className="min-w-0 text-left text-secondary transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isLoading ? i18nService.t('loading') : label}
      </button>
      {secondaryLabel && onSecondaryClick && (
        <button
          type="button"
          onClick={onSecondaryClick}
          className="min-w-0 text-left text-secondary transition-colors hover:text-foreground"
        >
          {secondaryLabel}
        </button>
      )}
    </div>
  );
};

export default ExpandAgentTasksRow;
