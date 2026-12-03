import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import React from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';

interface DeleteConfirmModalProps {
  taskName: string;
  /** [2026-12-03] 删除请求进行中：按钮变成「正在删除…」并禁用，确认框不再关闭。
   *  此前点确认后确认框立刻关闭、界面没有任何进行中的表示，引擎没回应时要干等
   *  30 秒才报错 —— 用户原话「点击删除半天没反应」。 */
  deleting?: boolean;
  /** 删除失败的原因（已本地化）。有值时显示在确认框里，让用户可以直接重试。 */
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

const DeleteConfirmModal: React.FC<DeleteConfirmModalProps> = ({
  taskName,
  deleting = false,
  error = null,
  onConfirm,
  onCancel,
}) => {
  const modal = (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center"
      onClick={deleting ? undefined : onCancel}
    >
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/40 dark:bg-black/60" />

      {/* Modal */}
      <div
        className="relative w-80 rounded-xl shadow-2xl bg-surface border border-border p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col items-center text-center">
          {deleting ? (
            <div className="w-10 h-10 rounded-full flex items-center justify-center mb-3">
              <svg className="w-5 h-5 animate-spin text-primary" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z" />
              </svg>
            </div>
          ) : (
            <div className="w-10 h-10 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center mb-3">
              <ExclamationTriangleIcon className="w-5 h-5 text-red-500" />
            </div>
          )}
          <h3 className="text-sm font-semibold text-foreground mb-2">
            {i18nService.t('scheduledTasksDelete')}
          </h3>
          <p className="text-sm text-secondary mb-5">
            {i18nService.t('scheduledTasksDeleteConfirm').replace('{name}', taskName)}
          </p>
          {error ? (
            <p
              role="alert"
              className="w-full mb-5 rounded-lg border border-red-500/20 bg-red-500/[0.06] px-3 py-2 text-left text-xs leading-5 break-words text-red-600 dark:text-red-400"
            >
              {error}
            </p>
          ) : null}
          <div className="flex items-center gap-3 w-full">
            <button
              type="button"
              onClick={onCancel}
              disabled={deleting}
              className="flex-1 px-4 py-2 text-sm rounded-lg text-foreground border border-border hover:bg-surface-raised transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              {i18nService.t('cancel')}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={deleting}
              className="flex-1 px-4 py-2 text-sm rounded-lg bg-red-500 text-white hover:bg-red-600 transition-colors disabled:cursor-not-allowed disabled:opacity-60"
            >
              {deleting ? i18nService.t('scheduledTasksDeleting') : i18nService.t('scheduledTasksDelete')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') {
    return modal;
  }

  return createPortal(modal, document.body);
};

export default DeleteConfirmModal;
