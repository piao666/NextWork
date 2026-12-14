import { ShieldCheckIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useState } from 'react';

import type { PendingRelationConfirmation } from '../../../shared/office/requirements/types';
import { i18nService } from '../../services/i18n';

interface RequirementsConfirmationCardProps {
  /** 当前会话工作目录（任务工作区根） */
  cwd: string;
}

const REFRESH_INTERVAL_MS = 10_000;

/**
 * 补遗覆盖关系确认卡片（§12.3 可信用户确认入口）。
 *
 * 信任模型：本组件的按钮点击经 preload contextBridge → 主进程 IPC，
 * 是 userConfirmed 的唯一可信置位路径；模型经 MCP 无法伪造。
 * 依据可定位的补遗关系在此展示原文对照，由用户决定覆盖或保留冲突。
 */
const RequirementsConfirmationCard: React.FC<RequirementsConfirmationCardProps> = ({ cwd }) => {
  const [pending, setPending] = useState<PendingRelationConfirmation[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!cwd) return;
    try {
      const list = await window.electron.officeRequirements.listPendingConfirmations(cwd);
      setPending(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [cwd]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { void refresh(); }, REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const resolve = async (entry: PendingRelationConfirmation, decision: 'confirm' | 'reject') => {
    setBusyKey(entry.relationKey);
    try {
      await window.electron.officeRequirements.resolveConfirmation({
        cwd,
        taskId: entry.taskId,
        relationKey: entry.relationKey,
        decision,
        candidateRevision: entry.candidateRevision,
        fingerprint: entry.fingerprint,
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  if (pending.length === 0) return null;

  return (
    <div className="animate-message-in py-2" data-cowork-search-exclude="true">
      <div className="rounded-2xl border border-amber-400/60 bg-surface px-3.5 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-400/15">
            <ShieldCheckIcon className="h-4 w-4 text-amber-600 dark:text-amber-400" />
          </div>
          <div className="min-w-0 flex-1 text-[15px] font-semibold leading-6 text-black dark:text-foreground">
            {i18nService.t('requirementsConfirmationTitle')}
          </div>
          <button
            type="button"
            onClick={() => { void refresh(); }}
            className="shrink-0 text-xs text-secondary underline-offset-2 hover:underline"
          >
            {i18nService.t('requirementsConfirmationRefresh')}
          </button>
        </div>
        <p className="mt-1 text-xs leading-5 text-secondary">
          {i18nService.t('requirementsConfirmationDesc')}
        </p>
        {error && (
          <p className="mt-1 text-xs leading-5 text-red-600 dark:text-red-400">{error}</p>
        )}
        <div className="mt-2 flex flex-col gap-3">
          {pending.map(entry => (
            <div key={`${entry.taskId}:${entry.relationKey}`} className="rounded-xl border border-border bg-surface-raised px-3 py-2">
              <div className="text-xs font-medium text-secondary">{entry.relationKey}</div>
              <div className="mt-1 grid grid-cols-1 gap-2 text-sm leading-5 sm:grid-cols-2">
                <div>
                  <div className="text-xs text-secondary">{i18nService.t('requirementsOriginalClause')}</div>
                  <blockquote className="mt-0.5 border-l-2 border-border pl-2 text-foreground">{entry.supersededQuote}</blockquote>
                </div>
                <div>
                  <div className="text-xs text-secondary">{i18nService.t('requirementsAddendumClause')}</div>
                  <blockquote className="mt-0.5 border-l-2 border-amber-400/60 pl-2 text-foreground">{entry.addendumQuote}</blockquote>
                </div>
              </div>
              {entry.relation.evidence?.quote && (
                <div className="mt-1 text-xs leading-5 text-secondary">
                  {i18nService.t('requirementsConfirmationEvidence')}：{entry.relation.evidence.quote}
                </div>
              )}
              <div className="mt-2 flex items-center gap-3">
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => { void resolve(entry, 'confirm'); }}
                  className="inline-flex h-8 items-center justify-center rounded-full bg-primary px-4 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {i18nService.t('requirementsConfirmSupersede')}
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => { void resolve(entry, 'reject'); }}
                  className="inline-flex h-8 items-center justify-center rounded-full bg-surface px-4 text-sm font-medium text-foreground transition-colors hover:text-secondary disabled:opacity-50"
                >
                  {i18nService.t('requirementsKeepConflict')}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default RequirementsConfirmationCard;