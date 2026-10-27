import { useCallback, useEffect, useRef, useState } from 'react';

import { type DistillationJob, type DistillationResult, DistillationStatus } from '../../shared/agentDistillation/contracts';
import { agentService } from './agent';
import { i18nService } from './i18n';
import { skillService } from './skill';

export async function unwrapDistillation<Result>(request: Promise<DistillationResult<Result>>): Promise<Result> {
  const result = await request;
  if (!result.success) throw new Error(`${i18nService.t(`distillation.error.${result.errorCode}`)}${result.detail ? ` (${result.detail})` : ''}`);
  return result.value;
}

export function useDistillationJobs() {
  const [jobs, setJobs] = useState<DistillationJob[]>([]);
  const [error, setError] = useState('');
  const completed = useRef(new Set<string>());
  const mounted = useRef(false);
  const loading = useRef(false);
  const refresh = useCallback(async () => {
    if (loading.current || !window.electron?.agents?.distillation) return;
    loading.current = true;
    try {
      const next = await unwrapDistillation(window.electron.agents.distillation.list());
      if (!mounted.current) return;
      setJobs(next);
      setError('');
      for (const job of next) {
        if (job.status === DistillationStatus.Succeeded && !completed.current.has(job.id)) {
          completed.current.add(job.id);
          void agentService.loadAgents();
          void skillService.loadSkills();
        }
      }
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : i18nService.t('distillation.error.model_failed'));
    } finally { loading.current = false; }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 1500);
    return () => { mounted.current = false; window.clearInterval(interval); };
  }, [refresh]);
  return { jobs, error, refresh };
}
