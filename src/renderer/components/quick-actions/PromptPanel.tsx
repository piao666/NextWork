import React from 'react';
import { useDispatch,useSelector } from 'react-redux';

import { RootState } from '../../store';
import { selectPrompt } from '../../store/slices/quickActionSlice';
import type { LocalizedPrompt, LocalizedQuickAction } from '../../types/quickAction';

interface PromptPanelProps {
  action: LocalizedQuickAction;
  onPromptSelect: (prompt: string, promptId: string) => void;
}

const PromptPanel: React.FC<PromptPanelProps> = ({ action, onPromptSelect }) => {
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
                group relative flex h-10 flex-row items-center gap-2 rounded-lg border-0 px-4 py-2 text-left transition-all duration-200
                ${
                  isPromptSelected
                    ? 'bg-[rgba(225,227,232,0.5)] dark:bg-white/10'
                    : 'bg-white hover:bg-[rgba(225,227,232,0.5)] dark:bg-transparent dark:hover:bg-white/[0.08]'
                }
              `}
            >
              <i className="iconfont icon-Nw_icon_wenzi inline-flex h-4 w-4 shrink-0 items-center justify-center text-[#000000] dark:text-foreground" style={{ fontSize: 16, lineHeight: 1 }} aria-hidden="true" />
              <div className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 text-sm font-medium text-[#000000] dark:text-foreground">{prompt.label}</span>
                {prompt.description && <span className="truncate text-[13px] text-[#868686] dark:text-secondary">/ {prompt.description}</span>}
              </div>
                <i
                  aria-hidden="true"
                  className="iconfont icon-Nw_icon_zuoshangjiantou ml-auto inline-flex h-3 w-3 -translate-x-1 shrink-0 items-center justify-center text-black opacity-0 transition-all duration-200 group-hover:translate-x-0 group-hover:opacity-100 dark:text-foreground"
                  style={{ fontSize: 12, lineHeight: 1 }}
                />
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default PromptPanel;
