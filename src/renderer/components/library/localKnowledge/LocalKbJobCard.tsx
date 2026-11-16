import {
  ArrowPathIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  NoSymbolIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import {
  type LocalKbJob,
  LocalKbJobKind,
  LocalKbJobStatus,
} from '../../../../shared/docClassify/constants';
import { getJobProgress } from './localKbModel';
import { BUTTON, formatDuration, ICON_BUTTON, NoticeTone, t, tf } from './localKbUi';

/** Elapsed time that ticks on its own so the rest of the page does not re-render every second. */
const Elapsed: React.FC<{ startedAt: number }> = ({ startedAt }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (startedAt <= 0) return null;
  return <span className="tabular-nums">{tf('localKbElapsed', { time: formatDuration(now - startedAt) })}</span>;
};

const stepLabel = (job: LocalKbJob): string => {
  const key = job.step ? `localKbStep_${job.step}` : 'localKbStep_working';
  const label = t(key);
  return label === key ? t('localKbStep_working') : label;
};

export interface LocalKbJobCardProps {
  job: LocalKbJob;
  cancelling: boolean;
  onCancel: () => void;
  onRetry: () => void;
  onDismiss: () => void;
}

const LocalKbJobCard: React.FC<LocalKbJobCardProps> = ({ job, cancelling, onCancel, onRetry, onDismiss }) => {
  const kindKey = job.kind === LocalKbJobKind.Place ? 'place' : 'organize';

  if (job.status === LocalKbJobStatus.Running) {
    const progress = getJobProgress(job);
    const percent = progress ? Math.round((progress.done / progress.total) * 100) : null;
    const detail = job.detail && !progress ? job.detail : '';
    return (
      <div role="status" aria-live="polite" className="rounded-xl border border-border bg-surface px-4 py-3">
        <div className="flex items-center gap-3">
          <ArrowPathIcon className="h-4 w-4 shrink-0 text-primary motion-safe:animate-spin" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
              <span className="font-medium text-foreground">{t(`localKbJobRunning_${kindKey}`)}</span>
              <span className="text-secondary">
                {stepLabel(job)}
                {progress && ` ${progress.done}/${progress.total}`}
                {detail && ` · ${detail}`}
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-secondary">
              <Elapsed startedAt={job.startedAt} />
            </div>
          </div>
          <button type="button" onClick={onCancel} disabled={cancelling} className={BUTTON}>
            {cancelling ? t('localKbCancelling') : t('cancel')}
          </button>
        </div>
        {percent !== null && (
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-label={stepLabel(job)}
            className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-surface-raised"
          >
            <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
    );
  }

  if (job.status === LocalKbJobStatus.Failed) {
    const message = job.error || t('unknownError');
    return (
      <div role="alert" className="flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3">
        <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
        <p className="min-w-0 flex-1 break-words text-xs leading-5 text-foreground">
          {tf(job.kind === LocalKbJobKind.Place ? 'localKbPlaceFailed' : 'localKbJobFailed', { message })}
        </p>
        <button type="button" onClick={onRetry} className={BUTTON}>
          <ArrowPathIcon className="h-4 w-4" aria-hidden="true" />
          {t('retry')}
        </button>
        <button type="button" onClick={onDismiss} aria-label={t('close')} className={ICON_BUTTON}>
          <XMarkIcon className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    );
  }

  if (job.status === LocalKbJobStatus.Cancelled) {
    return (
      <div role="status" className="flex items-center gap-3 rounded-xl border border-border bg-surface px-4 py-2.5">
        <NoSymbolIcon className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-xs text-secondary">{t(`localKbJobCancelled_${kindKey}`)}</p>
        <button type="button" onClick={onDismiss} aria-label={t('close')} className={ICON_BUTTON}>
          <XMarkIcon className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    );
  }

  return null;
};

export default LocalKbJobCard;

const NOTICE_STYLE: Record<NoticeTone, { box: string; icon: React.ReactNode }> = {
  [NoticeTone.Info]: {
    box: 'border-border bg-surface text-secondary',
    icon: <InformationCircleIcon className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />,
  },
  [NoticeTone.Success]: {
    box: 'border-success/30 bg-success/5 text-foreground',
    icon: <CheckCircleIcon className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />,
  },
  [NoticeTone.Error]: {
    box: 'border-destructive/30 bg-destructive/5 text-foreground',
    icon: <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />,
  },
};

export const LocalKbNotice: React.FC<{
  tone: NoticeTone;
  text: string;
  onClose: () => void;
}> = ({ tone, text, onClose }) => {
  const style = NOTICE_STYLE[tone];
  return (
    <div
      role={tone === NoticeTone.Error ? 'alert' : 'status'}
      className={`flex items-center gap-3 rounded-xl border px-4 py-2.5 ${style.box}`}
    >
      {style.icon}
      <p className="min-w-0 flex-1 break-words text-xs leading-5">{text}</p>
      <button type="button" onClick={onClose} aria-label={t('close')} className={`${ICON_BUTTON} !h-7 !w-7`}>
        <XMarkIcon className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
};
