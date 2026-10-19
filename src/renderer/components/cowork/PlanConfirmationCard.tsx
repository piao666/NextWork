import { DocumentCheckIcon } from '@heroicons/react/24/outline';
import React from 'react';

import { i18nService } from '../../services/i18n';
import {
  bucketLength,
  getMessageLineCount,
  reportConversationBlockAction,
} from './conversationAnalytics';

interface PlanConfirmationCardProps {
  /** 计划正文，只用于埋点参数（原来的埋点跟着按钮从 ProposedPlanBlock 搬过来）。 */
  planText: string;
  onConfirm: () => void;
  onAdjust: () => void;
}

/**
 * 计划确认卡片（「确认执行 / 调整计划」）。
 *
 * 按钮原先长在对话流的计划卡片底部（ProposedPlanBlock），现在搬到输入框槽位：
 * 计划正文仍留在对话流里可读，动作就地占用输入框的位置。
 */
const PlanConfirmationCard: React.FC<PlanConfirmationCardProps> = ({
  planText,
  onConfirm,
  onAdjust,
}) => {
  const handleConfirm = () => {
    reportConversationBlockAction({
      actionType: 'plan_confirm_execute',
      blockType: 'proposed_plan',
      params: {
        planLength: planText.length,
        planLengthBucket: bucketLength(planText.length),
        planLineCount: getMessageLineCount(planText),
      },
    });
    onConfirm();
  };

  const handleAdjust = () => {
    reportConversationBlockAction({
      actionType: 'plan_adjust',
      blockType: 'proposed_plan',
      params: {
        planLength: planText.length,
        planLengthBucket: bucketLength(planText.length),
        planLineCount: getMessageLineCount(planText),
      },
    });
    onAdjust();
  };

  return (
    <div
      className="animate-message-in py-2"
      data-cowork-search-exclude="true"
    >
      <div className="flex items-center gap-3 rounded-2xl border border-border bg-surface px-3.5 py-4">
        <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10">
          <DocumentCheckIcon className="h-4 w-4 text-primary" />
        </div>
        <div className="min-w-0 flex-1 text-[15px] font-semibold leading-6 text-black dark:text-foreground">
          {i18nService.t('coworkPlanConfirmationReady')}
        </div>
        <div className="flex shrink-0 items-center gap-4">
          <button
            type="button"
            onClick={handleAdjust}
            className="inline-flex h-8 items-center justify-center rounded-full bg-surface-raised px-[19px] py-1.5 text-sm font-medium leading-5 text-foreground transition-colors hover:text-foreground dark:bg-surface-raised dark:text-secondary"
          >
            {i18nService.t('coworkPlanAdjust')}
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className="inline-flex h-8 items-center justify-center rounded-full bg-primary px-5 py-1.5 text-sm font-medium leading-5 text-white transition-colors hover:bg-primary-hover dark:text-primary-foreground"
          >
            {i18nService.t('coworkPlanConfirmExecute')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default PlanConfirmationCard;