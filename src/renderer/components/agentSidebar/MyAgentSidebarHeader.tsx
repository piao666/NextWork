import { PlusIcon } from '@heroicons/react/24/outline';
import React from 'react';

import { i18nService } from '../../services/i18n';
import Tooltip, { TooltipAlign, TooltipPosition } from '../ui/Tooltip';

interface MyAgentSidebarHeaderProps {
  onCreateAgent: () => void;
  showCreateAgentButton?: boolean;
}

const MyAgentSidebarHeader: React.FC<MyAgentSidebarHeaderProps> = ({
  onCreateAgent,
  showCreateAgentButton = true,
}) => {
  return (
    <div className="group sticky top-0 z-30 -ml-[6px] flex h-9 w-[calc(100%+12px)] items-center justify-between rounded-lg bg-[#F3F4F6] pl-3 pr-1 dark:bg-surface-raised">
      <h2 className="min-w-0 truncate text-[13px] text-[#6B6B6B] dark:text-white">
        {i18nService.t('myAgentSidebarTitle')}
      </h2>
      {showCreateAgentButton && (
        <Tooltip
          content={i18nService.t('createNewAgent')}
          position={TooltipPosition.Bottom}
          align={TooltipAlign.End}
          delay={300}
          className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
        >
          <button
            type="button"
            onClick={onCreateAgent}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]"
            aria-label={i18nService.t('createNewAgent')}
          >
            <PlusIcon className="h-4 w-4" />
          </button>
        </Tooltip>
      )}
    </div>
  );
};

export default MyAgentSidebarHeader;
