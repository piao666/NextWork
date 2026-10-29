import './distillationStates.css';

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

import type { DistillationJob } from '../../../shared/agentDistillation/contracts';
import successIcon from '../../assets/distillation/success.svg';
import { DISTILLATION_SUCCESS_DURATION_MS } from '../../services/distillationPresentation';
import { i18nService } from '../../services/i18n';

export default function DistillationSuccessToast({ onDismiss, job }: { onDismiss: () => void; job?: DistillationJob }) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    const timeout = window.setTimeout(() => dismiss.current(), DISTILLATION_SUCCESS_DURATION_MS);
    return () => window.clearTimeout(timeout);
  }, [job?.id]);
  return createPortal(<div className="distillation-success-toast" data-toast-constant="true" role="status">
    <img src={successIcon} alt="" /><span>{i18nService.t('distillation.createdSuccessfully')}</span>
  </div>, document.body);
}
