import { ArrowRightIcon } from '@heroicons/react/24/outline';
import React from 'react';
import { useDispatch,useSelector } from 'react-redux';

import { i18nService } from '../../services/i18n';
import { RootState } from '../../store';
import { selectPrompt } from '../../store/slices/quickActionSlice';
import type { LocalizedPrompt, LocalizedQuickAction } from '../../types/quickAction';
import XMarkIcon from '../icons/XMarkIcon';

interface PromptPanelProps {
  action: LocalizedQuickAction;
  onPromptSelect: (prompt: string, promptId: string) => void;
  onClose?: () => void;
}

const PromptPanel: React.FC<PromptPanelProps> = ({ action, onPromptSelect, onClose }) => {
  const dispatch = useDispatch();
  const selectedPromptId = useSelector(
    (state: RootState) => state.quickAction.selectedPromptId
  );

  const handlePromptClick = (prompt: LocalizedPrompt) => {
    dispatch(selectPrompt(prompt.id));
    onPromptSelect(prompt.prompt, prompt.id);
  };

  if (!action.prompts || action.prompts.length === 0) {
    return null;
  }

  return (
    <div data-skin-prompt-panel="true" className="w-full max-w-[820px] animate-fade-in-up">
      {/* 标题 */}
      <div className="mb-2.5 flex items-center gap-2 px-0.5">
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={i18nService.t('coworkQuickActionCollapse')}
            title={i18nService.t('coworkQuickActionCollapse')}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[#181818] transition-colors duration-150 hover:bg-[rgba(225,227,232,0.5)]"
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        )}
        <span className="text-sm font-medium text-[#000000]">
          {action.label}
        </span>
      </div>

      {/* 提示词卡片网格 */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {action.prompts.map((prompt) => {
          const isPromptSelected = selectedPromptId === prompt.id;

          return (
            <button
              key={prompt.id}
              type="button"
              onClick={() => handlePromptClick(prompt)}
              className={`
                group relative flex h-10 flex-row items-center gap-2 rounded-lg border px-4 py-2 text-left transition-all duration-200
                ${
                  isPromptSelected
                    ? 'border-transparent bg-[rgba(225,227,232,0.5)]'
                    : 'border-[#EBEBEB] bg-white hover:border-transparent hover:bg-[rgba(225,227,232,0.5)]'
                }
              `}
            >
              <i className="iconfont icon-Nw_icon_wenzi inline-flex h-4 w-4 shrink-0 items-center justify-center text-[#000000]" style={{ fontSize: 16, lineHeight: 1 }} aria-hidden="true" />
              <div className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 text-sm font-medium text-[#000000]">{prompt.label}</span>
                {prompt.description && <span className="truncate text-[13px] text-[#868686]">/ {prompt.description}</span>}
              </div>
                <ArrowRightIcon
                  className={`
                    w-3.5 h-3.5 transition-all duration-200
                    ${
                      isPromptSelected
                        ? 'text-primary translate-x-0 opacity-100'
                        : 'text-secondary -translate-x-1 opacity-0 group-hover:translate-x-0 group-hover:opacity-100'
                    }
                  `}
                />
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default PromptPanel;
