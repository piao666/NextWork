/**
 * 天问知识库入库状态条（能力二，入云前本地审计版）。
 *
 * Agent 产出文档落盘后自动提交本地审计（不再直接上传）。
 * 状态流转：等待本地检测 → 检测完成，等待选择 → 在“我的文件 → 知识库”
 * 页面由用户选择后上传（开发方案 §16.2/§16.4）。
 */

import { CheckCircleIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import { i18nService } from '../../services/i18n';

const t = (key: string): string => i18nService.t(key);

interface TianwenUploadPromptProps {
  /** 刚落盘的文件路径。 */
  filePath: string;
  /** 是否已绑定天问。 */
  configured: boolean;
}

type AuditState = 'idle' | 'auditing' | 'review' | 'ready' | 'error' | 'skipped';

const TianwenUploadPrompt: React.FC<TianwenUploadPromptProps> = ({ filePath, configured }) => {
  const [state, setState] = useState<AuditState>('idle');
  const [message, setMessage] = useState('');
  const audit = window.electron?.knowledgeAudit;

  useEffect(() => {
    if (!filePath || !configured || !audit?.submit) {
      setState('skipped');
      return;
    }

    let cancelled = false;
    const submit = async () => {
      setState('auditing');
      try {
        const result = await audit.submit(filePath);
        if (cancelled) return;
        if (!result?.jobIds?.length) {
          setState('error');
          setMessage(t('knowledgeAuditSubmitFailed'));
          return;
        }
        // 状态推进由 onChanged 事件驱动（§16.4 状态文案）。
        const unsubscribe = audit.onChanged((payload) => {
          if (cancelled || !payload.jobId || !result.jobIds.includes(payload.jobId)) return;
          if (payload.status === 'ready_for_selection') {
            setState('ready');
          } else if (payload.status === 'awaiting_review') {
            setState('review');
          } else if (payload.status === 'failed') {
            setState('error');
            setMessage(t('knowledgeAuditStatusFailed'));
          }
        });
        return () => {
          cancelled = true;
          unsubscribe();
        };
      } catch (e: any) {
        if (cancelled) return;
        setState('error');
        setMessage(e?.message || t('knowledgeAuditSubmitFailed'));
      }
    };
    const cleanup = submit();
    return () => {
      cancelled = true;
      void cleanup?.then((fn) => fn?.());
    };
  }, [configured, filePath, audit]);

  if (state === 'skipped' || state === 'idle') return null;

  return (
    <div className="flex items-center gap-2 rounded-md bg-neutral-50 px-3 py-1.5 text-xs dark:bg-neutral-800">
      {state === 'auditing' && (
        <>
          <div className="h-3 w-3 animate-spin rounded-full border border-neutral-300 border-t-blue-500" />
          <span className="text-neutral-500">{t('knowledgeAuditStatusPending')}…</span>
        </>
      )}
      {state === 'review' && (
        <>
          <ExclamationCircleIcon className="h-4 w-4 text-amber-500" />
          <span className="text-neutral-600 dark:text-neutral-300">
            {t('knowledgeAuditStatusAwaitingReview')}
          </span>
        </>
      )}
      {state === 'ready' && (
        <>
          <CheckCircleIcon className="h-4 w-4 text-green-500" />
          <span className="text-neutral-600 dark:text-neutral-300">
            {t('knowledgeAuditStatusReadyForSelection')}
          </span>
        </>
      )}
      {state === 'error' && (
        <>
          <ExclamationCircleIcon className="h-4 w-4 text-amber-500" />
          <span className="text-neutral-500">{t('knowledgeAuditStatusFailed')}: {message}</span>
        </>
      )}
    </div>
  );
};

export default TianwenUploadPrompt;
