import { ExclamationTriangleIcon, MinusIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useMemo } from 'react';

import { i18nService } from '../../services/i18n';
import { replaceOpenClawBrandText } from '../../../shared/branding/openClawBrandText';
import type { CoworkPermissionRequest, CoworkPermissionResult } from '../../types/cowork';

type DangerLevel = 'safe' | 'caution' | 'destructive';

const DANGER_REASON_I18N_MAP: Record<string, string> = {
  'recursive-delete': 'dangerReasonRecursiveDelete',
  'git-force-push': 'dangerReasonGitForcePush',
  'git-reset-hard': 'dangerReasonGitResetHard',
  'disk-overwrite': 'dangerReasonDiskOverwrite',
  'disk-format': 'dangerReasonDiskFormat',
  'file-delete': 'dangerReasonFileDelete',
  'git-push': 'dangerReasonGitPush',
  'process-kill': 'dangerReasonProcessKill',
  'permission-change': 'dangerReasonPermissionChange',
};

function detectDangerLevelFromCommand(command: string): DangerLevel {
  const destructivePatterns = [
    /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f?|--recursive)\b/i,
    /\bgit\s+push\s+.*--force\b/i,
    /\bgit\s+reset\s+--hard\b/i,
    /\bdd\b/i,
    /\bmkfs\b/i,
  ];
  if (destructivePatterns.some(p => p.test(command))) return 'destructive';

  const cautionPatterns = [
    /\b(rm|rmdir|unlink|del|erase|remove-item|trash)\b/i,
    /\bgit\s+push\b/i,
    /\b(kill|killall|pkill)\b/i,
    /\b(chmod|chown)\b/i,
    /\bgit\s+clean\b/i,
    /\bsudo\b/i,
  ];
  if (cautionPatterns.some(p => p.test(command))) return 'caution';

  return 'safe';
}

interface CoworkPermissionModalProps {
  permission: CoworkPermissionRequest;
  onRespond: (result: CoworkPermissionResult) => void;
  onMinimize?: () => void;
  /** Keep the modal mounted (so in-progress answers survive) but visually hidden while minimized. */
  hidden?: boolean;
}

/**
 * 执行权限的浮层确认（Bash 审批、文件写入那类）。
 *
 * 提问类确认（AskUserQuestion）不走这里：它是一问一答的对话内容，
 * 内联渲染在对话流末尾（CoworkQuestionWizard），App 侧已对提问类返回 null。
 * 旧版曾在这里再实现一套问题列表 + 选项按钮，已删除，别再往回加。
 */
const CoworkPermissionModal: React.FC<CoworkPermissionModalProps> = ({
  permission,
  onRespond,
  onMinimize,
  hidden = false,
}) => {
  const toolInput = useMemo(() => permission.toolInput ?? {}, [permission.toolInput]);

  const formatToolInput = (input: Record<string, unknown>): string => {
    try {
      return JSON.stringify(input, null, 2);
    } catch {
      return String(input);
    }
  };

  const { dangerLevel, dangerReasonText } = useMemo(() => {
    if (permission.toolName !== 'Bash') {
      return { dangerLevel: 'safe' as DangerLevel, dangerReasonText: '' };
    }

    const input = permission.toolInput as Record<string, unknown>;
    const command = String(input?.command ?? '');
    const level =
      typeof input?.dangerLevel === 'string' &&
      ['safe', 'caution', 'destructive'].includes(input.dangerLevel)
        ? (input.dangerLevel as DangerLevel)
        : detectDangerLevelFromCommand(command);

    const reason = typeof input?.dangerReason === 'string' ? input.dangerReason : '';
    const i18nKey = DANGER_REASON_I18N_MAP[reason];
    const reasonText = i18nKey ? i18nService.t(i18nKey) : '';

    return { dangerLevel: level, dangerReasonText: reasonText };
  }, [permission.toolInput, permission.toolName]);

  const handleApprove = () => {
    onRespond({
      behavior: 'allow',
      updatedInput: toolInput && typeof toolInput === 'object' ? toolInput : {},
    });
  };

  const handleDeny = () => {
    onRespond({
      behavior: 'deny',
      message: 'Permission denied',
    });
  };

  return (
    <div className={`fixed inset-0 z-50 items-center justify-center modal-backdrop ${hidden ? 'hidden' : 'flex'}`}>
      <div className="modal-content w-fit min-w-[28rem] max-w-[calc(100vw-2rem)] mx-4 bg-surface rounded-2xl shadow-modal overflow-hidden">
        {/* Header */}
        <div className="flex items-center gap-3 px-6 py-4 border-b border-border">
          <div className="p-2 rounded-full bg-yellow-100 dark:bg-yellow-900/30">
            <ExclamationTriangleIcon className="h-6 w-6 text-yellow-600 dark:text-yellow-500" />
          </div>
          <div className="flex-1">
            <h2 className="text-lg font-semibold text-foreground">
              {i18nService.t('coworkPermissionRequired')}
            </h2>
            <p className="text-sm text-secondary">
              {i18nService.t('coworkPermissionDescription')}
            </p>
          </div>
          {onMinimize && (
            <button
              type="button"
              onClick={onMinimize}
              className="p-2 rounded-lg hover:bg-surface-raised text-secondary transition-colors"
              aria-label={i18nService.t('coworkPermissionMinimize')}
              title={i18nService.t('coworkPermissionMinimize')}
            >
              <MinusIcon className="h-5 w-5" />
            </button>
          )}
          <button
            type="button"
            onClick={handleDeny}
            className="p-2 rounded-lg hover:bg-surface-raised text-secondary transition-colors"
            aria-label={i18nService.t('coworkPermissionCancel')}
            title={i18nService.t('coworkPermissionCancel')}
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[60vh] space-y-4 overflow-y-auto px-6 py-4">
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wider text-secondary">
              {i18nService.t('coworkToolName')}
            </label>
            <div className="rounded-lg bg-background px-3 py-2">
              <code className="text-sm text-foreground">{replaceOpenClawBrandText(permission.toolName)}</code>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wider text-secondary">
              {i18nService.t('coworkToolInput')}
            </label>
            <div className="rounded-lg bg-background px-3 py-2">
              <pre className="font-mono text-code whitespace-pre-wrap break-words text-foreground">
                {formatToolInput(permission.toolInput)}
              </pre>
            </div>
          </div>
        </div>

        {dangerLevel === 'destructive' && (
          <div className="mx-6 my-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-800 dark:bg-red-900/20">
            <ExclamationTriangleIcon className="mt-0.5 h-5 w-5 flex-shrink-0 text-red-500" />
            <div>
              <p className="text-sm font-medium text-red-700 dark:text-red-400">
                {i18nService.t('coworkDestructiveOperation')}
              </p>
              {dangerReasonText && (
                <p className="mt-0.5 text-xs text-red-600 dark:text-red-500">
                  {dangerReasonText}
                </p>
              )}
            </div>
          </div>
        )}
        {dangerLevel === 'caution' && (
          <div className="mx-6 my-4 flex items-start gap-2 rounded-lg border border-yellow-200 bg-yellow-50 p-3 dark:border-yellow-800 dark:bg-yellow-900/20">
            <ExclamationTriangleIcon className="mt-0.5 h-5 w-5 flex-shrink-0 text-yellow-500" />
            <div>
              <p className="text-sm font-medium text-yellow-700 dark:text-yellow-400">
                {i18nService.t('coworkCautionOperation')}
              </p>
              {dangerReasonText && (
                <p className="mt-0.5 text-xs text-yellow-600 dark:text-yellow-500">
                  {dangerReasonText}
                </p>
              )}
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-3 border-t border-border px-6 py-4">
          <button
            onClick={handleDeny}
            className="rounded-lg px-4 py-2 text-sm font-medium text-secondary transition-colors hover:bg-surface-raised"
          >
            {i18nService.t('coworkDeny')}
          </button>
          <button
            onClick={handleApprove}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {i18nService.t('coworkApprove')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default CoworkPermissionModal;