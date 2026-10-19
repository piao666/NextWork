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
    <div className="agent-sidebar-row-box sidebar-interactive-row flex h-7 items-center gap-2 rounded-md pl-[30px] pr-2.5 text-[12px] font-[400] text-[#797979]">
      <button
        type="button"
        onClick={onClick}
        disabled={isLoading}
        className="min-w-0 text-left transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isLoading ? i18nService.t('loading') : label}
      </button>
      {secondaryLabel && onSecondaryClick && (
        <>
          <span aria-hidden="true" className="h-3 w-px shrink-0 bg-[#DFDFDF]" />
          <button
            type="button"
            onClick={onSecondaryClick}
            className="min-w-0 text-left transition-colors hover:text-foreground"
          >
            {secondaryLabel}
          </button>
        </>
      )}
    </div>
  );
};

export default ExpandAgentTasksRow;
