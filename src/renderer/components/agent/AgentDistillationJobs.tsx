import './distillationStates.css';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { type DistillationJob, DistillationStatus, isDistillationActive } from '../../../shared/agentDistillation/contracts';
import { unwrapDistillation, useDistillationJobs } from '../../services/agentDistillation';
import { dismissDistillationJob, readDistillationDismissals } from '../../services/distillationDismissals';
import { distillationProgress, hasSkippedDistillationFiles } from '../../services/distillationPresentation';
import { i18nService } from '../../services/i18n';
import EmployeeIcon from '../icons/EmployeeIcon';
import { EmployeeIconName } from '../icons/employeeIconData';
import Tooltip, { TooltipAppearance, TooltipPosition } from '../ui/Tooltip';
import AgentAvatarIcon from './AgentAvatarIcon';
import DistillationProgressDialog from './DistillationProgressDialog';


export function DistillationJobList({ jobs, onSelect, onRetry, onDismiss, busyId, error }: {
  jobs: DistillationJob[]; onSelect: (job: DistillationJob) => void; onRetry: (job: DistillationJob) => void;
  onDismiss: (job: DistillationJob) => void; busyId?: string; error?: string;
}) {
  return <>
    <h2 className="distillation-jobs-heading">{i18nService.t('distillation.listTitle').replace('{count}', String(jobs.length))}</h2>
    {jobs.map(job => {
      const active = isDistillationActive(job.status);
      const success = job.status === DistillationStatus.Succeeded;
      const progress = distillationProgress(job);
      const progressLabel = i18nService.t('distillation.progressLabel').replace('{name}', job.name)
        .replace('{stage}', i18nService.t(`distillation.stage.${job.stage}`)).replace('{progress}', String(progress));
      return <div className="distillation-job" key={job.id} data-attention={!active} data-partial={hasSkippedDistillationFiles(job)}>
        <button type="button" className="distillation-job-main" onClick={() => { if (active) onSelect(job); }}
          aria-disabled={!active} title={active ? progressLabel : job.errorCode ? i18nService.t(`distillation.error.${job.errorCode}`) : job.name}>
          <span className="distillation-job-avatar"><AgentAvatarIcon value={job.icon} className="h-7 w-7" /></span>
          <span className="distillation-job-info">
            <span className="distillation-job-name">{job.name}</span>
            {active ? <span className="distillation-job-progress">
              <span className="distillation-job-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label={progressLabel}>
                <span className="distillation-job-fill" style={{ width: `${progress}%` }} />
              </span>
              <span className="distillation-job-percent">{progress}%</span>
            </span> : <span className="distillation-job-status" data-success={success}>
              {i18nService.t(hasSkippedDistillationFiles(job) ? 'distillation.completedWithSkippedFiles'
                : success ? 'distillation.resultNotes' : job.errorCode ? `distillation.error.${job.errorCode}` : `distillation.status.${job.status}`)}
            </span>}
          </span>
        </button>
        {!active && !success && <div className="distillation-job-actions">
          <Tooltip portal appearance={TooltipAppearance.Employee} content={i18nService.t('distillation.deleteTooltip')} position={TooltipPosition.Top} delay={150}>
            <button type="button" aria-label={i18nService.t('distillation.removeFromList')}
              disabled={busyId === job.id} onClick={() => onDismiss(job)}><EmployeeIcon className="distillation-job-delete" name={EmployeeIconName.DistillationDelete} /></button>
          </Tooltip>
          <Tooltip portal appearance={TooltipAppearance.Employee} content={i18nService.t('distillation.retryTooltip')} position={TooltipPosition.Top} delay={150}>
            <button type="button" aria-label={i18nService.t('distillation.retry')}
              disabled={busyId === job.id} onClick={() => onRetry(job)}><EmployeeIcon className="distillation-job-retry" name={EmployeeIconName.Retry} /></button>
          </Tooltip>
        </div>}
      </div>;
    })}
    {error && <p role="alert" className="distillation-jobs-error">{error}</p>}
  </>;
}

export default function AgentDistillationJobs({ visible, onSucceeded, recentJob }: {
  visible: boolean; onSucceeded?: (job: DistillationJob) => void; recentJob?: DistillationJob | null;
}) {
  const { jobs, refresh, error: listError } = useDistillationJobs();
  const [selectedId, setSelectedId] = useState('');
  const [expanded, setExpanded] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>();
  const hoverRegion = useRef<HTMLDivElement>(null);
  const openList = () => {
    clearTimeout(closeTimer.current);
    setExpanded(true);
  };
  const closeList = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      if (!hoverRegion.current?.querySelector(':hover') && !hoverRegion.current?.contains(document.activeElement)) {
        setExpanded(false);
      }
    }, 150);
  };
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const [dismissed, setDismissed] = useState(() => {
    try { return readDistillationDismissals(); }
    catch (reason) {
      console.warn('[Distillation] Could not read dismissed jobs', reason);
      return new Set<string>();
    }
  });
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [position, setPosition] = useState({ left: 16, top: 110, badgeRight: 16, badgeTop: 80, maxHeight: 400 });
  const statuses = useRef(new Map<string, DistillationStatus>());
  const recentObserved = useRef('');
  const allJobs = recentJob && !jobs.some(job => job.id === recentJob.id) && recentObserved.current !== recentJob.id
    ? [recentJob, ...jobs] : jobs;
  const shownJobs = allJobs.filter(job => !dismissed.has(job.id) && (isDistillationActive(job.status)
    || job.status === DistillationStatus.Failed || job.status === DistillationStatus.Interrupted || hasSkippedDistillationFiles(job)));
  const activeCount = shownJobs.filter(job => isDistillationActive(job.status)).length;
  const hasPartialSuccess = shownJobs.some(hasSkippedDistillationFiles);
  const selected = allJobs.find(job => job.id === selectedId);

  useEffect(() => {
    if (selected && !isDistillationActive(selected.status)) setSelectedId('');
  }, [selected]);

  useEffect(() => {
    if (recentJob) {
      if (!statuses.current.has(recentJob.id)) statuses.current.set(recentJob.id, DistillationStatus.Queued);
      if (jobs.some(job => job.id === recentJob.id)) recentObserved.current = recentJob.id;
    }
    for (const job of jobs) {
      const previous = statuses.current.get(job.id);
      if (previous && previous !== DistillationStatus.Succeeded && job.status === DistillationStatus.Succeeded) {
        onSucceeded?.(job);
        setSelectedId(current => current === job.id ? '' : current);
      }
      statuses.current.set(job.id, job.status);
    }
  }, [jobs, recentJob, onSucceeded]);
  useEffect(() => {
    if (!visible || selectedId || !shownJobs.length) {
      clearTimeout(closeTimer.current);
      setExpanded(false);
    }
  }, [visible, selectedId, shownJobs.length]);
  useLayoutEffect(() => {
    if (!visible || !shownJobs.length) return;
    const anchor = document.querySelector('[data-distillation-anchor]');
    const updatePosition = () => {
      const bounds = anchor?.getBoundingClientRect();
      const hasAnchor = Boolean(bounds?.width && bounds?.height);
      const top = hasAnchor ? Math.max(8, Math.min(bounds!.top, window.innerHeight - 100)) : 110;
      setPosition({
        left: hasAnchor ? Math.max(8, Math.min(bounds!.right + 3, window.innerWidth - 284)) : 16,
        top, maxHeight: Math.max(80, window.innerHeight - top - 16),
        badgeRight: hasAnchor ? Math.max(8, window.innerWidth - bounds!.right + 10) : 16,
        badgeTop: hasAnchor ? bounds!.top + (bounds!.height - 22) / 2 : 80,
      });
    };
    updatePosition();
    const observer = new ResizeObserver(updatePosition);
    if (anchor) observer.observe(anchor);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [visible, shownJobs.length]);

  const retry = async (job: DistillationJob) => {
    if (busyId) return;
    setBusyId(job.id);
    setError('');
    try {
      await unwrapDistillation(window.electron.agents.distillation.retry(job.id));
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : i18nService.t('distillation.error.model_failed'));
    } finally { setBusyId(''); }
  };
  const dismiss = (job: DistillationJob) => {
    try {
      setDismissed(dismissDistillationJob(job.id));
      setSelectedId(current => current === job.id ? '' : current);
      setError('');
    } catch (reason) {
      console.error('[Distillation] Could not persist dismissed job', reason);
      setError(i18nService.t('distillation.dismissFailed'));
    }
  };
  if (!visible) return null;
  return <>
    {shownJobs.length > 0 && createPortal(<div ref={hoverRegion} style={{ display: 'contents' }}
      onFocus={openList} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) closeList(); }}
      onKeyDown={event => { if (event.key === 'Escape') { clearTimeout(closeTimer.current); setExpanded(false); } }}>
      <button type="button" className="distillation-jobs-badge" aria-expanded={expanded}
        style={{ right: position.badgeRight, top: position.badgeTop }} onMouseEnter={openList} onMouseLeave={closeList} onMouseMove={openList}>
        <span className={activeCount > 0 ? 'distillation-jobs-count shimmer-text' : undefined}>
          {i18nService.t(activeCount > 0 ? 'distillation.activeCount' : hasPartialSuccess ? 'distillation.recordsCount' : 'distillation.failedCount')
            .replace('{count}', String(activeCount > 0 ? activeCount : shownJobs.length))}
        </span>
      </button>
      {expanded && <aside className="distillation-jobs" aria-label={i18nService.t('distillation.title')} onMouseEnter={openList} onMouseLeave={closeList}
        style={{ left: position.left, top: position.top, maxHeight: position.maxHeight }}>
        <DistillationJobList jobs={shownJobs} onSelect={job => setSelectedId(job.id)} onRetry={job => void retry(job)}
          onDismiss={dismiss} busyId={busyId} error={error || listError} />
      </aside>}
    </div>, document.body)}
    {selected && isDistillationActive(selected.status)
      && <DistillationProgressDialog key={selected.id} job={selected} onBackground={() => setSelectedId('')} />}
  </>;
}
