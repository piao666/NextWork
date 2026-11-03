import { ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import { OpenClawEnginePhase, OpenClawEngineWarningCode } from '../../../shared/openclawEngine/constants';
import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import type { OpenClawEngineStatus } from '../../types/cowork';

interface EngineStartupWarningNoticeProps {
  suspended?: boolean;
}

// OpenClawEngineStatus.warning carries a stable code for startup work that
// failed *beside* a usable gateway (the raw diagnostic stays in the main log).
// The banner says what the user lost in one localized line; it is deliberately
// not the full-screen EngineFailureOverlay, which is reserved for a gateway
// that never came up.
const WARNING_MESSAGE_KEYS: Record<string, string> = {
  [OpenClawEngineWarningCode.LegacySessionMigrationFailed]:
    'coworkEngineWarningLegacySessionMigration',
  [OpenClawEngineWarningCode.ChildProcessSpawnBlocked]:
    'coworkEngineWarningChildProcessSpawnBlocked',
};

const EngineStartupWarningNotice: React.FC<EngineStartupWarningNoticeProps> = ({ suspended = false }) => {
  const [status, setStatus] = useState<OpenClawEngineStatus | null>(
    () => coworkService.getOpenClawEngineStatusSnapshot()
  );
  // Dismissal is tracked per warning code, not as a boolean: a later boot that
  // reports the same failure again is a new fact and should be shown again.
  const [dismissedWarning, setDismissedWarning] = useState<string | null>(null);

  useEffect(() => {
    coworkService.getOpenClawEngineStatus()
      .then((nextStatus) => {
        if (nextStatus) setStatus(nextStatus);
      })
      .catch(() => { /* keep last known status */ });

    return coworkService.onOpenClawEngineStatus((nextStatus) => {
      setStatus(nextStatus);
    });
  }, []);

  const warning = status?.warning ?? null;

  useEffect(() => {
    if (!warning) setDismissedWarning(null);
  }, [warning]);

  const messageKey = warning ? WARNING_MESSAGE_KEYS[warning] : undefined;

  // An unrecognised code means the main process knows about a startup failure
  // this renderer has no wording for; the log still has it, and an empty banner
  // would be worse than none.
  if (suspended || !warning || !messageKey || dismissedWarning === warning) {
    return null;
  }
  // The failure overlay owns the screen whenever the gateway is actually down.
  if (status?.phase === OpenClawEnginePhase.Error) {
    return null;
  }

  return (
    <div className="pointer-events-none fixed inset-x-0 top-4 z-[88] flex justify-center px-4">
      {/* non-draggable：横幅悬在标题栏 drag 带（h-12）内。Electron 的 app-region 在
          原生输入层吞点击（z-index 无解，见 index.css 同名注释），不加这个
          关闭按钮点了会变成拖窗口 —— 2026-11-03 反馈的根因。 */}
      <div className="non-draggable pointer-events-auto flex max-w-[calc(100vw-2rem)] items-start gap-2 rounded-xl border border-amber-300 bg-surface py-2 pl-3 pr-1.5 shadow-lg animate-fade-in-down dark:border-amber-800/70">
        <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <p className="text-xs leading-5 text-foreground">{i18nService.t(messageKey)}</p>
        <button
          type="button"
          onClick={() => setDismissedWarning(warning)}
          aria-label={i18nService.t('coworkEngineWarningDismiss')}
          title={i18nService.t('coworkEngineWarningDismiss')}
          className="ml-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
        >
          <XMarkIcon className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};

export default EngineStartupWarningNotice;