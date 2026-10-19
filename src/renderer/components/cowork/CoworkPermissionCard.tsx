import { ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useMemo } from 'react';

import { replaceOpenClawBrandText } from '../../../shared/branding/openClawBrandText';
import { i18nService } from '../../services/i18n';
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

interface CoworkPermissionCardProps {
  permission: CoworkPermissionRequest;
  onRespond: (result: CoworkPermissionResult) => Promise<boolean> | boolean | void;
  /** 产物面板展开时槽位会变矮（Input Area 让位给面板），卡片跟着收一档限高。 */
  compact?: boolean;
}

/**
 * 执行权限的确认卡片（Bash 审批、文件写入那类）。
 *
 * 内联渲染在输入框槽位（CoworkSessionDetail 的 Input Area），与提问卡片同一
 * 位置同一套外壳：待答期间输入框本体让位，答完卡片消失。
 *
 * 以前是全屏浮层（CoworkPermissionModal，`fixed inset-0 modal-backdrop`）且可以
 * 最小化；改成内联后浮层与最小化都退役 —— 卡片不再遮挡任何内容，最小化失去
 * 意义。提问类确认（AskUserQuestion）不走这里，见 CoworkQuestionWizard。
 *
 * 审批契约不能丢：允许时回 `{ behavior: 'allow', updatedInput: toolInput }`，
 * 引擎要靠 updatedInput 拿回（可能被用户改过的）入参。
 */
const CoworkPermissionCard: React.FC<CoworkPermissionCardProps> = ({
  permission,
  onRespond,
  compact = false,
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
    <div
      className="animate-message-in py-2"
      data-cowork-search-exclude="true"
    >
      {/* 高度上限必须自带：输入框槽位是 shrink-0 不可滚。 */}
      <div className={`flex ${compact ? 'max-h-[min(40vh,260px)]' : 'max-h-[min(60vh,420px)]'} flex-col overflow-hidden rounded-2xl border border-border bg-surface px-3.5 py-6`}>
        {/* 顶部：警示 + 标题/描述 + 拒绝 */}
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-yellow-100 dark:bg-yellow-900/30">
            <ExclamationTriangleIcon className="h-4 w-4 text-yellow-600 dark:text-yellow-500" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold leading-6 text-black dark:text-foreground">
              {i18nService.t('coworkPermissionRequired')}
            </div>
            <div className="mt-1 text-[13px] font-normal leading-6 text-secondary">
              {i18nService.t('coworkPermissionDescription')}
            </div>
          </div>
          <button
            type="button"
            onClick={handleDeny}
            className="ml-3 shrink-0 rounded-md p-0.5 text-foreground transition-colors hover:bg-surface-raised hover:text-foreground dark:text-secondary"
            aria-label={i18nService.t('coworkPermissionCancel')}
            title={i18nService.t('coworkPermissionCancel')}
          >
            <XMarkIcon className="h-[18px] w-[18px]" />
          </button>
        </div>

        {/* 工具名与入参：唯一滚动的部分，参数可能很长 */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mt-3">
            <div className="text-xs font-medium uppercase tracking-wider text-secondary">
              {i18nService.t('coworkToolName')}
            </div>
            <div className="mt-1 rounded-lg bg-background px-3 py-2">
              <code className="text-sm text-foreground">{replaceOpenClawBrandText(permission.toolName)}</code>
            </div>
          </div>

          <div className="mt-3">
            <div className="text-xs font-medium uppercase tracking-wider text-secondary">
              {i18nService.t('coworkToolInput')}
            </div>
            <div className="mt-1 rounded-lg bg-background px-3 py-2">
              <pre className="font-mono text-code whitespace-pre-wrap break-words text-foreground">
                {formatToolInput(permission.toolInput)}
              </pre>
            </div>
          </div>
        </div>

        {/* 危险等级：固定在滚动区外，长参数滚起来时也看得见 */}
        {dangerLevel === 'destructive' && (
          <div className="mt-3 flex shrink-0 items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-800 dark:bg-red-900/20">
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
          <div className="mt-3 flex shrink-0 items-start gap-2 rounded-lg border border-yellow-200 bg-yellow-50 p-3 dark:border-yellow-800 dark:bg-yellow-900/20">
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

        {/* 底栏：拒绝 / 允许 */}
        <div className="mt-3 flex shrink-0 items-center justify-end gap-4">
          <button
            type="button"
            onClick={handleDeny}
            className="inline-flex h-8 items-center justify-center rounded-full bg-surface-raised px-[19px] py-1.5 text-sm font-medium leading-5 text-foreground transition-colors hover:text-foreground dark:bg-surface-raised dark:text-secondary"
          >
            {i18nService.t('coworkDeny')}
          </button>
          <button
            type="button"
            onClick={handleApprove}
            className="inline-flex h-8 items-center justify-center rounded-full bg-primary px-5 py-1.5 text-sm font-medium leading-5 text-white transition-colors hover:bg-primary-hover dark:text-primary-foreground"
          >
            {i18nService.t('coworkApprove')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default CoworkPermissionCard;