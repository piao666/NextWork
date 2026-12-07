import { useEffect, useRef, useState } from 'react';

import { type MaterialInspection, MaterialIssue } from '../../../shared/agentDistillation/materialPreflight';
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
  const key = JSON.stringify([files.map(file => file.id), model, attempt]);
  const current = useRef({ key, active });
  current.current = { key, active };
  const [state, setState] = useState<{ key: string; report?: MaterialInspection; error?: string }>();

  useEffect(() => {
    if (!active || !files.length) return;
    let cancelled = false;
    const requestId = crypto.randomUUID();
    setState(undefined);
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
  }, [files, model, active, key]);

  const checked = active && files.length > 0 && state?.key === key ? state : undefined;
  const pending = active && files.length > 0 && !checked;
  const error = checked?.error || (checked?.report ? materialInspectionMessage(checked.report) : '');
  return { report: checked?.report, pending, error,
    ready: !files.length || Boolean(checked?.report && !checked.report.issue && !checked.report.errorCode),
    retry: () => setAttempt(value => value + 1) };
}
