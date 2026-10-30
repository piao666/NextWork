import { type ReactNode, useEffect, useRef, useState } from 'react';

import { i18nService } from '../../services/i18n';

export const LogExportClickThreshold = { Show: 10, Hide: 2 } as const;

export default function AboutVersionRow({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const clicks = useRef(0);
  const exporting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const exportLogs = async () => {
    if (exporting.current) return;
    exporting.current = true;
    setBusy(true);
    setMessage('');
    try {
      const result = await window.electron.log.exportZip();
      if (!mounted.current) return;
      if (!result.success) setMessage(i18nService.t('aboutExportLogsFailed'));
      else if (!result.canceled) setMessage(i18nService.t(result.missingEntries?.length ? 'aboutExportLogsPartial' : 'aboutExportLogsSuccess'));
    } catch {
      if (mounted.current) setMessage(i18nService.t('aboutExportLogsFailed'));
    } finally {
      exporting.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  return <>
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3" data-about-version-row>
      <button type="button" data-about-version-label className="m-0 shrink-0 select-none border-0 bg-transparent p-0 text-sm text-foreground"
        onClick={() => {
          clicks.current += 1;
          if (clicks.current < (visible ? LogExportClickThreshold.Hide : LogExportClickThreshold.Show)) return;
          clicks.current = 0;
          setVisible(!visible);
          setMessage('');
        }}>{i18nService.t('aboutVersion')}</button>
      {children}
    </div>
    {visible && <div data-about-log-export className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-4 py-3">
      <span className="text-sm text-foreground">{i18nService.t('aboutExportLogs')}</span>
      <button type="button" disabled={busy} onClick={() => void exportLogs()}
        className="rounded-md border border-border px-3 py-1 text-xs text-secondary transition-colors hover:border-primary hover:text-primary disabled:cursor-wait disabled:opacity-50">
        {i18nService.t(busy ? 'aboutExportingLogs' : 'aboutExportLogs')}
      </button>
      {message && <p role="status" className="w-full text-xs text-secondary">{message}</p>}
    </div>}
  </>;
}
