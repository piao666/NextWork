import { XMarkIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';

interface EmployeeDeleteDialogProps {
  name: string;
  onClose: () => void;
  onConfirm: () => Promise<boolean>;
}

const EmployeeDeleteDialog: React.FC<EmployeeDeleteDialogProps> = ({ name, onClose, onConfirm }) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pendingRef = useRef(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const confirm = async () => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setIsDeleting(true);
    setFailed(false);
    try {
      if (await onConfirm()) onClose();
      else setFailed(true);
    } catch (error) {
      console.error('[EmployeeDelete] Delete failed', error);
      setFailed(true);
    } finally {
      pendingRef.current = false;
      setIsDeleting(false);
    }
  };

  return createPortal(
    <dialog
      ref={dialogRef}
      className="employee-delete-dialog"
      aria-labelledby="employee-delete-title"
      aria-describedby="employee-delete-description"
      aria-busy={isDeleting}
      onCancel={event => {
        event.preventDefault();
        if (!pendingRef.current) onClose();
      }}
    >
      <button type="button" className="employee-delete-close" aria-label={i18nService.t('close')} disabled={isDeleting} onClick={onClose}>
        <XMarkIcon className="h-3.5 w-3.5" />
      </button>
      <h2 id="employee-delete-title">{i18nService.t('employeeDeleteTitle').replace('{name}', name)}</h2>
      <p id="employee-delete-description">{i18nService.t('employeeDeleteDescription')}</p>
      {failed && <p role="alert" className="text-red-500">{i18nService.t('agentDeleteFailed')}</p>}
      <div className="employee-form-actions">
        <button type="button" autoFocus disabled={isDeleting} onClick={onClose}>{i18nService.t('cancel')}</button>
        <button type="button" disabled={isDeleting} onClick={() => void confirm()} className="employee-delete-confirm">{i18nService.t('delete')}</button>
      </div>
    </dialog>,
    document.body,
  );
};

export default EmployeeDeleteDialog;
