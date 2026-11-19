import { FolderIcon } from '@heroicons/react/24/outline';
import React from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';

interface WorkdirRestoreModalProps {
  /** 库里存着、但磁盘上已经不存在的工作目录路径。 */
  missingCwd: string;
  /** 「否」分支要落的默认工作目录（与主进程回退同源，verify IPC 带回）。 */
  defaultDirectory: string;
  /** 是 → 打开系统文件夹选择器；选完（或取消走默认）由父组件收尾。 */
  onChooseNewFolder: () => void;
  /** 否 → 直接切到默认工作目录。 */
  onUseDefault: () => void;
}

/**
 * 工作目录恢复弹窗（2026-11-19 需求：本地文件夹改名/删除后继续历史会话）。
 *
 * 只弹一次、无二次确认：
 *   - 「选择文件夹」→ 系统选目录弹窗，选中即重建连接继续对话；
 *     选择器被取消也按「否」处理（落默认目录），行为单一路径。
 *   - 「使用默认目录」→ cwd 直接落库为默认目录，继续对话。
 * 会话与模型数据不动（引擎转录在 engine home，cwd 只影响后续轮的落盘/执行），
 * 切完目录直接继续对话即可。
 */
const WorkdirRestoreModal: React.FC<WorkdirRestoreModalProps> = ({
  missingCwd,
  defaultDirectory,
  onChooseNewFolder,
  onUseDefault,
}) => {
  const modal = (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center">
      {/* Backdrop：点外面不算选择，保持弹窗（用户必须二选一，避免误触后静默发错目录）。 */}
      <div className="absolute inset-0 bg-black/40 dark:bg-black/60" />

      <div className="relative w-96 rounded-xl shadow-2xl bg-surface border border-border p-5">
        <div className="flex flex-col items-center text-center">
          <div className="w-10 h-10 rounded-full bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center mb-3">
            <FolderIcon className="w-5 h-5 text-amber-500" />
          </div>
          <h3 className="text-sm font-semibold text-foreground mb-2">
            {i18nService.t('coworkWorkdirRestoreTitle')}
          </h3>
          <p className="text-sm text-secondary mb-2 break-all">
            {i18nService
              .t('coworkWorkdirRestoreBody')
              .replace('{path}', missingCwd)}
          </p>
          <p className="text-xs text-secondary/80 mb-5">
            {i18nService.t('coworkWorkdirRestoreHint')}
          </p>
          <div className="flex items-center gap-3 w-full">
            <button
              type="button"
              onClick={onUseDefault}
              className="flex-1 px-4 py-2 text-sm rounded-lg text-foreground border border-border hover:bg-surface-raised transition-colors"
              title={defaultDirectory}
            >
              {i18nService.t('coworkWorkdirRestoreUseDefault')}
            </button>
            <button
              type="button"
              onClick={onChooseNewFolder}
              className="flex-1 px-4 py-2 text-sm rounded-lg bg-primary text-primary-foreground hover:opacity-90 transition-opacity"
            >
              {i18nService.t('coworkWorkdirRestoreChooseFolder')}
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

export default WorkdirRestoreModal;
