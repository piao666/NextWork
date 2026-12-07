import { useEffect, useRef, useState } from 'react';

import { type InspectedMaterialFile, type MaterialInspection, MaterialIssue } from '../../../shared/agentDistillation/materialPreflight';
import { unwrapDistillation } from '../../services/agentDistillation';
import { i18nService } from '../../services/i18n';

export interface MaterialFile { id: string; file: File }

export function materialInspectionMessage(report: MaterialInspection): string {
  if (!report.issue) return '';
  const keys: Record<MaterialIssue, string> = {
    [MaterialIssue.Characters]: 'employeeDistillCharactersExceeded',
    [MaterialIssue.References]: 'employeeDistillReferencesExceeded',
    [MaterialIssue.Batches]: 'employeeDistillBatchesExceeded',
    [MaterialIssue.VisionPages]: 'employeeDistillVisionPagesExceeded',
    [MaterialIssue.Files]: 'employeeDistillFilesInvalid',
  };
  return i18nService.t(keys[report.issue]).replace('{count}', report.characters.toLocaleString());
}

export function useMaterialInspection(files: MaterialFile[], model: string, active: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [revision, setRevision] = useState(0);
  const entries = useRef(new Map<string, { requestId: string; result?: InspectedMaterialFile; error?: string }>());
  const key = JSON.stringify([files.map(file => file.id), model, attempt]);
  const current = useRef({ key, active });
  current.current = { key, active };
  const [state, setState] = useState<{ key: string; report?: MaterialInspection; error?: string }>();

  useEffect(() => {
    const cache = entries.current;
    return () => {
      for (const entry of cache.values()) {
        void window.electron.agents.distillation.cancelInspection(entry.requestId).catch(() => {});
      }
      cache.clear();
    };
  }, [model, active]);

  useEffect(() => {
    if (!active) return;
    const cache = entries.current;
    const ids = new Set(files.map(item => item.id));
    for (const [id, entry] of cache) {
      if (ids.has(id)) continue;
      cache.delete(id);
      void window.electron.agents.distillation.cancelInspection(entry.requestId).catch(() => {});
    }
    for (const item of files) {
      if (cache.has(item.id)) continue;
      const entry: { requestId: string; result?: InspectedMaterialFile; error?: string } = { requestId: crypto.randomUUID() };
      cache.set(item.id, entry);
      void (async () => {
        try {
          const report = await unwrapDistillation(window.electron.agents.distillation.inspectFiles({
            requestId: entry.requestId, model, files: [{ name: item.file.name, note: '',
              path: window.electron.dialog.getPathForFile?.(item.file) ?? '' }],
          }));
          if (cache.get(item.id) !== entry) return;
          entry.result = report.files[0];
        } catch (error) {
          if (cache.get(item.id) !== entry) return;
          entry.error = error instanceof Error ? error.message : i18nService.t('employeeDistillFilesInvalid');
        }
        setRevision(value => value + 1);
      })();
    }
  }, [files, model, active, attempt]);

  useEffect(() => {
    if (!active || !files.length || files.some(item => {
      const entry = entries.current.get(item.id);
      return !entry?.result || entry.result.errorCode || entry.error;
    })) return;
    let cancelled = false;
    const requestId = crypto.randomUUID();
    void (async () => {
      try {
        const input = files.map(item => ({ name: item.file.name, note: '',
          path: window.electron.dialog.getPathForFile?.(item.file) ?? '' }));
        const report = await unwrapDistillation(window.electron.agents.distillation.inspectFiles({ requestId, files: input, model }));
        if (!cancelled && current.current.active && current.current.key === key) setState({ key, report });
      } catch (error) {
        if (!cancelled && current.current.active && current.current.key === key) setState({ key,
          error: error instanceof Error ? error.message : i18nService.t('employeeDistillFilesInvalid') });
      }
    })();
    return () => {
      cancelled = true;
      void window.electron.agents.distillation.cancelInspection(requestId).catch(() => {});
    };
  }, [files, model, active, key, revision]);

  const checked = active && files.length > 0 && state?.key === key ? state : undefined;
  const pending = active && files.length > 0 && !checked;
  const fileStates = files.map(item => entries.current.get(item.id));
  const failed = fileStates.find(entry => entry?.error || entry?.result?.errorCode);
  const error = failed?.error || (failed?.result?.errorCode ? i18nService.t(`distillation.error.${failed.result.errorCode}`) : '')
    || checked?.error || (checked?.report ? materialInspectionMessage(checked.report) : '');
  return { report: checked?.report, pending, error,
    fileStates,
    ready: !files.length || Boolean(checked?.report && !checked.report.issue && !checked.report.errorCode),
    retry: () => {
      for (const [id, entry] of entries.current) {
        if (entry.error || entry.result?.errorCode) entries.current.delete(id);
      }
      setAttempt(value => value + 1);
    } };
}
