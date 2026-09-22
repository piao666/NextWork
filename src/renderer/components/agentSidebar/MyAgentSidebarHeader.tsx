import { ChevronDownIcon, PlusIcon } from '@heroicons/react/24/outline';
import React from 'react';

import { i18nService } from '../../services/i18n';
import Tooltip, { TooltipAlign, TooltipPosition } from '../ui/Tooltip';

interface MyAgentSidebarHeaderProps {
  isExpanded: boolean;
  onCreateAgent: () => void;
  onToggleExpanded: () => void;
  showCreateAgentButton?: boolean;
}

const MyAgentSidebarHeader: React.FC<MyAgentSidebarHeaderProps> = ({
  isExpanded,
  onCreateAgent,
  onToggleExpanded,
  showCreateAgentButton = true,
}) => {
  return (
    <div data-skin-sidebar-section="my-tasks" className="group sticky top-0 z-30 -ml-[6px] flex h-9 w-[calc(100%+12px)] items-center justify-between bg-transparent px-1">
      <button
        type="button"
        onClick={onToggleExpanded}
        className="flex h-full min-w-0 flex-1 items-center gap-1 rounded-lg pl-2 text-left text-[12px] text-[#181818] transition-colors hover:bg-[rgba(225,227,232,0.5)] dark:text-white dark:hover:bg-[rgba(255,255,255,0.08)]"
        aria-expanded={isExpanded}
      >
        <span className="truncate">{i18nService.t('myAgentSidebarTitle')}</span>
        <ChevronDownIcon
          className={`h-3.5 w-3.5 shrink-0 text-[#797979] transition-transform ${isExpanded ? '' : '-rotate-90'}`}
          aria-hidden="true"
        />
      </button>
      <div className="flex shrink-0 items-center">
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
    </div>
  );
};

export default MyAgentSidebarHeader;
