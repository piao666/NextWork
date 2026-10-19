import { ArrowPathIcon } from '@heroicons/react/24/outline';
import React from 'react';

import { i18nService } from '../../services/i18n';
import { COWORK_DETAIL_CONTENT_CLASS, COWORK_DETAIL_GUTTER_CLASS } from './messageDisplayUtils';

interface SessionHandoffCardProps {
  /** 同意：开一个新任务，把胶囊精华带过去。 */
  onAccept: () => void;
  /** 拒绝：只关掉卡片。 */
  onDecline: () => void;
  /**
   * 正在创建新任务。两个按钮一起禁用 —— fork 是一次 IPC 往返，
   * 连点两次会造出两个内容相同的新任务。
   */
  busy?: boolean;
}

/**
 * 「压缩后占用仍偏高 → 建议开新任务」卡片。
 *
 * 挂在对话流末尾（与实时压缩条同一位置），不是弹窗也不是输入框槽位：
 * 它是一条**可以不理会的建议**，用户继续聊下去完全合理，所以不能抢焦点、
 * 也不能挡住输入。
 *
 * 两个按钮都会让卡片消失（由调用方写 per-session 的已处理记录），
 * 具体语义见 coworkService.handleSessionHandoff。
 */
const SessionHandoffCard: React.FC<SessionHandoffCardProps> = ({
  onAccept,
  onDecline,
  busy = false,
}) => {
  return (
    <div
      className={`${COWORK_DETAIL_GUTTER_CLASS} animate-message-in`}
      data-cowork-search-exclude="true"
    >
      <div className={COWORK_DETAIL_CONTENT_CLASS}>
        <div className="rounded-2xl border border-border bg-surface px-4 py-4">
          <div className="flex items-start gap-3">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10">
              <ArrowPathIcon className="h-4 w-4 text-primary" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[15px] font-semibold leading-6 text-black dark:text-foreground">
                {i18nService.t('coworkSessionHandoffTitle')}
              </div>
              <p className="mt-1 text-sm leading-6 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {i18nService.t('coworkSessionHandoffMessage')}
              </p>
              <div className="mt-3 flex items-center justify-end gap-4">
                <button
                  type="button"
                  onClick={onDecline}
                  disabled={busy}
                  className="inline-flex h-8 items-center justify-center rounded-full bg-surface-raised px-[19px] py-1.5 text-sm font-medium leading-5 text-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60 dark:bg-surface-raised dark:text-secondary"
                >
                  {i18nService.t('coworkSessionHandoffDecline')}
                </button>
                <button
                  type="button"
                  onClick={onAccept}
                  disabled={busy}
                  className="inline-flex h-8 items-center justify-center rounded-full bg-primary px-5 py-1.5 text-sm font-medium leading-5 text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60 dark:text-primary-foreground"
                >
                  {i18nService.t('coworkSessionHandoffAccept')}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SessionHandoffCard;