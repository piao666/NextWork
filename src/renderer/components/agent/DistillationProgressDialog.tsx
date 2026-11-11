import './distillationStates.css';

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { DistillationJob } from '../../../shared/agentDistillation/contracts';
import closeIcon from '../../assets/distillation/close.svg';
import flaskAnimation from '../../assets/distillation/flask.gif';
import flaskStill from '../../assets/distillation/flask-still.png';
import { DISTILLATION_BACKGROUND_DELAY_MS, DISTILLATION_COPY_INTERVAL_MS, DistillationWaitingCopy, distillationWaitingCopy } from '../../services/distillationPresentation';
import { i18nService } from '../../services/i18n';

const formatLongMaterialCharacters = (characters: number, language: string): string => {
  const normalizedCharacters = Math.max(0, Math.round(characters));
  if (language === 'zh' && normalizedCharacters >= 10_000) {
    return `${Number((normalizedCharacters / 10_000).toFixed(1))}万`;
  }
  return normalizedCharacters.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US');
};

const getLongMaterialCurrentBatch = (longMaterial: NonNullable<DistillationJob['longMaterial']>): number => {
  const completedBatches = Math.max(0, longMaterial.completedBatches ?? longMaterial.batches);
  const currentBatch = completedBatches + 1;
  return longMaterial.totalBatches
    ? Math.min(currentBatch, Math.max(1, longMaterial.totalBatches))
    : Math.max(1, currentBatch);
};

export function DistillationDialogFrame({ children, onClose, label, className = '', inline = false }: {
  children: ReactNode; onClose: () => void; label: string; className?: string; inline?: boolean;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    dialogRef.current?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
      }
      if (event.key !== 'Tab') return;
      const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), summary, [tabindex="0"]') ?? [])
        .filter(element => element.getClientRects().length > 0);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) {
        event.preventDefault(); first.focus();
      }
    };
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('keydown', handleKey, true);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  const content = <div className="distillation-state-backdrop">
    <section ref={dialogRef} tabIndex={-1} className={`distillation-state-dialog ${className}`} role="dialog" aria-modal="true" aria-label={label}>
      {children}
      <button className="distillation-state-close" type="button" aria-label={i18nService.t('close')} onClick={onClose}>
        <img src={closeIcon} alt="" />
      </button>
    </section>
  </div>;
  return inline ? content : createPortal(content, document.body);
}

export default function DistillationProgressDialog({ job, onBackground, inline = false }: {
  job?: DistillationJob; onBackground: () => void; inline?: boolean;
}) {
  const [elapsedMs, setElapsedMs] = useState(0);
  const [language, setLanguage] = useState(i18nService.getLanguage());
  const titleId = useId();
  const copy = distillationWaitingCopy(elapsedMs, job?.stage, job?.phase);
  const background = copy === DistillationWaitingCopy.Background;
  const longMaterial = job?.longMaterial;
  const longMaterialTitle = longMaterial
    ? i18nService.t('distillation.longMaterialProgress')
      .replace('{characters}', formatLongMaterialCharacters(longMaterial.sourceCharacters, language))
      .replace('{batch}', String(getLongMaterialCurrentBatch(longMaterial)))
    : null;
  useEffect(() => i18nService.subscribe(() => setLanguage(i18nService.getLanguage())), []);
  useEffect(() => {
    const startedAt = performance.now();
    let timer: number | undefined;
    const update = () => {
      const elapsed = performance.now() - startedAt;
      setElapsedMs(elapsed);
      if (elapsed >= DISTILLATION_BACKGROUND_DELAY_MS) return;
      const nextCopy = DISTILLATION_COPY_INTERVAL_MS - elapsed % DISTILLATION_COPY_INTERVAL_MS;
      timer = window.setTimeout(update, Math.ceil(Math.min(nextCopy, DISTILLATION_BACKGROUND_DELAY_MS - elapsed)));
    };
    update();
    return () => window.clearTimeout(timer);
  }, []);
  return <DistillationDialogFrame inline={inline} onClose={onBackground} label={i18nService.t('employeeDistillCreateTitle')}
    className={`${background ? 'distillation-state-background' : 'distillation-state-waiting'}${longMaterial ? ' distillation-state-long-material' : ''}`}>
    <picture className="distillation-state-flask">
      <source media="(prefers-reduced-motion: reduce)" srcSet={flaskStill} />
      <img src={flaskAnimation} alt="" />
    </picture>
    <div className="distillation-state-copy" data-copy={copy} lang={language} role="status" aria-live="polite" aria-atomic="true">
      <p id={titleId} className="distillation-state-title">
        {longMaterialTitle ?? (copy === DistillationWaitingCopy.Finishing ? i18nService.t('distillation.copy.finishing.title')
          : <>{i18nService.t(background ? 'distillation.copy.background.prefix' : 'distillation.copy.prefix')}
            <strong>{i18nService.t(`distillation.copy.${copy}.subject`)}</strong>{i18nService.t('distillation.copy.suffix')}</>)}
      </p>
      <p className="distillation-state-subtitle">
        {i18nService.t(longMaterial ? 'distillation.copy.background.subtitle' : `distillation.copy.${copy}.subtitle`)}
      </p>
    </div>
    <button className="distillation-state-continue" type="button" onClick={onBackground}>
      {i18nService.t('distillation.continueInBackground')}
    </button>
  </DistillationDialogFrame>;
}
