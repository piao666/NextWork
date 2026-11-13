import React from 'react';

import type { LocalizedQuickAction } from '../../types/quickAction';
import XMarkIcon from '../icons/XMarkIcon';

interface QuickActionBarProps {
  actions: LocalizedQuickAction[];
  selectedActionId?: string | null;
  onActionSelect: (actionId: string) => void;
  onTopButtonClick?: (buttonId: string, prompt: string, skillId?: string) => void;
}

const quickActionIconClass: Record<string, string> = {
  pptx: 'icon-Nw_icon_huandengpian',
  'data-analysis': 'icon-Nw_icon_fenxi',
  'doc-writing': 'icon-Nw_icon_xiezuo',
  website: 'icon-Nw_icon_wangzhan1',
};

const QuickActionBar: React.FC<QuickActionBarProps> = ({
  actions,
  selectedActionId,
  onActionSelect,
}) => {
  if (actions.length === 0) {
    return null;
  }

  return (
    <div data-skin-quick-actions="true" className="flex w-full flex-wrap items-center justify-start gap-1.5">
        {actions.map((action) => {
          const isSelected = action.id === selectedActionId;
          const iconClass = quickActionIconClass[action.id];

          return (
            <button
              key={action.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onActionSelect(action.id)}
              className={`group flex h-9 w-auto max-w-full items-center gap-1.5 rounded-[10px] px-3.5 py-2 text-[13px] font-[400] leading-[18px] text-black transition-colors duration-150 active:scale-[0.98] ${
                isSelected
                  ? 'border border-transparent bg-surface-raised dark:bg-white/10 dark:text-white'
                  : 'border border-[#EBEBEB] bg-surface hover:bg-surface-raised dark:border-white/15 dark:bg-transparent dark:text-white dark:hover:bg-white/10'
              }`}
            >
              {isSelected ? (
                <XMarkIcon className="h-3.5 w-3.5 shrink-0" />
              ) : iconClass ? (
                <i
                  aria-hidden="true"
                  className={`iconfont ${iconClass} inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center`}
                  style={{ fontSize: 14, lineHeight: 1 }}
                />
              ) : null}
              <span className="min-w-0 truncate whitespace-nowrap font-[400]">{action.label}</span>
            </button>
          );
        })}
    </div>
  );
};

export default QuickActionBar;
