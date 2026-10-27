import { useState } from 'react';

import { type DistillationJob, DistillationStatus, isDistillationActive } from '../../../shared/agentDistillation/contracts';
import { unwrapDistillation, useDistillationJobs } from '../../services/agentDistillation';
import { distillationFileSummary } from '../../services/distillationPresentation';
import { i18nService } from '../../services/i18n';

export function DistillationJobDetails({ job, onOpen, refresh }: { job: DistillationJob; onOpen: (agentId: string) => void; refresh: () => Promise<void> }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (cancel: boolean) => {
    setBusy(true);
    try {
      await unwrapDistillation(cancel ? window.electron.agents.distillation.cancel(job.id) : window.electron.agents.distillation.retry(job.id));
      setError('');
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : i18nService.t('distillation.error.model_failed')); }
    finally { setBusy(false); }
  };
  const success = job.status === DistillationStatus.Succeeded;
  return <section className="space-y-2 rounded-xl border border-gray-200 bg-white p-3 text-sm text-gray-800 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" aria-live="polite">
    <div className="flex justify-between gap-3"><strong>{job.name}</strong><span>{i18nService.t(`distillation.status.${job.status}`)}</span></div>
    {job.model && <p className="break-all text-xs">{i18nService.t('distillation.model')}: {job.model}</p>}
    <p className="break-all text-xs">{i18nService.t('distillation.promptVersion')}: {job.promptVersion}</p>
    {job.modelCalls !== undefined && <p className="text-xs">{job.modelCalls} {i18nService.t('distillation.modelCalls')} · {i18nService.t('distillation.modelTime')}: {Math.round((job.modelDurationMs ?? 0) / 1000)}</p>}
    {isDistillationActive(job.status) && job.activeModelRequests?.map(request => <p key={request.id} className="text-xs">{i18nService.t(request.extractionKey ? `distillation.extract.${request.extractionKey}` : `distillation.stage.${request.stage ?? job.stage}`)} · {i18nService.t('distillation.waiting')}: {Math.max(0, Math.floor((Date.now() - request.startedAt) / 1000))} · {i18nService.t('distillation.requestLimit')}: {request.timeoutMs / 1000}</p>)}
    {isDistillationActive(job.status) && !job.activeModelRequests?.length && job.modelStartedAt && <p className="text-xs">{i18nService.t('distillation.waiting')}: {Math.max(0, Math.floor((Date.now() - job.modelStartedAt) / 1000))}</p>}
    {isDistillationActive(job.status) && job.failedModelRequest && <p className="text-xs">{i18nService.t('distillation.draining')}</p>}
    {isDistillationActive(job.status) && job.modelStartedAt && (job.modelAttempt ?? 1) > 1 && <p className="text-xs">{i18nService.t('distillation.repairing')} ({job.modelAttempt}/3)</p>}
    {isDistillationActive(job.status) && <p>{i18nService.t(`distillation.stage.${job.stage}`)} {job.total > 0 ? `${job.completed}/${job.total}` : ''}</p>}
    {job.errorCode && <p role="alert">{i18nService.t(`distillation.error.${job.errorCode}`)}</p>}
    {job.failedModelRequest && <p className="text-xs">{i18nService.t('distillation.timeoutTask')}: {i18nService.t(job.failedModelRequest.extractionKey ? `distillation.extract.${job.failedModelRequest.extractionKey}` : `distillation.stage.${job.failedModelRequest.stage ?? job.stage}`)} · {i18nService.t('distillation.requestLimit')}: {job.failedModelRequest.timeoutMs / 1000}</p>}
    {job.diagnostic && <details><summary>{i18nService.t('distillation.diagnostic')}</summary><pre className="whitespace-pre-wrap break-all text-xs">{job.diagnostic}</pre></details>}
    {!!job.validationIssues?.length && <details><summary>{i18nService.t('distillation.validationHistory')}</summary><ul className="space-y-2 text-xs">
      {job.validationIssues.map((issue, index) => <li key={`${issue.at}-${index}`}><p>{new Date(issue.at).toLocaleString()} · {i18nService.t(issue.extractionKey ? `distillation.extract.${issue.extractionKey}` : `distillation.stage.${issue.stage}`)} · {i18nService.t('distillation.attempt')} {issue.attempt}</p><pre className="whitespace-pre-wrap break-all">{issue.detail}</pre></li>)}
    </ul></details>}
    {success && (job.warnings.length > 0 || job.files.some(file => file.errorCode)) && <p>{i18nService.t('distillation.partial')}</p>}
    {job.files.length > 0 && <details><summary>{i18nService.t('distillation.files')}</summary><ul className="mt-2 space-y-1">
      {job.files.map(file => <li key={file.id}>{file.name}: {distillationFileSummary(file, job.status, key => i18nService.t(key))}</li>)}
    </ul></details>}
    {[...new Set(job.warnings)].map(warning => <p key={warning}>{i18nService.t(`distillation.warning.${warning}`)}</p>)}
    {!!job.pendingCapabilities?.length && <p>{i18nService.t('distillation.pendingCapabilities')}: {job.pendingCapabilities.join('、')}</p>}
    <div className="flex gap-4">
      {success ? <button type="button" onClick={() => onOpen(job.agentId)}>{i18nService.t('distillation.open')}</button>
        : isDistillationActive(job.status) ? <button type="button" disabled={busy} onClick={() => void act(true)}>{i18nService.t('cancel')}</button>
          : <button type="button" disabled={busy} onClick={() => void act(false)}>{i18nService.t('distillation.retry')}</button>}
    </div>
    {error && <p role="alert">{error}</p>}
  </section>;
}

export default function AgentDistillationJobs({ onOpen, visible }: { onOpen: (id: string) => void; visible: boolean }) {
  const { jobs, refresh } = useDistillationJobs();
  if (!visible || !jobs.length) return null;
  return <aside className="fixed bottom-5 right-5 z-40 max-h-[45vh] w-96 max-w-[90vw] overflow-y-auto rounded-xl shadow-xl">
    <details className="rounded-xl bg-white p-2 dark:bg-gray-900" open={jobs.some(job => isDistillationActive(job.status) || job.status === DistillationStatus.AwaitingReview)}>
      <summary className="cursor-pointer p-2">{i18nService.t('distillation.title')}</summary>
      <div className="space-y-2">{jobs.slice(0, 10).map(job => <DistillationJobDetails key={job.id} job={job} onOpen={onOpen} refresh={refresh} />)}</div>
    </details>
  </aside>;
}
