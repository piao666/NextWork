import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';
import EmployeeIcon from '../icons/EmployeeIcon';
import { EmployeeIconName } from '../icons/employeeIconData';
import { EMPLOYEE_FEEDBACK_DURATION_MS, EmployeeFeedbackKind, employeeFeedbackLabels, isEmployeeFeedbackSuccess } from './employeeFeedback';

interface EmployeeFeedbackToastProps {
  feedback: { kind: EmployeeFeedbackKind };
  onDismiss: () => void;
}

const EmployeeFeedbackToast: React.FC<EmployeeFeedbackToastProps> = ({ feedback, onDismiss }) => {
  useEffect(() => {
    const timeout = setTimeout(onDismiss, EMPLOYEE_FEEDBACK_DURATION_MS);
    return () => clearTimeout(timeout);
  }, [feedback, onDismiss]);

  const success = isEmployeeFeedbackSuccess(feedback.kind);
  return createPortal(
    <div className="employee-feedback" role={success ? 'status' : 'alert'} data-employee-feedback={feedback.kind}>
      <EmployeeIcon name={success ? EmployeeIconName.Success : EmployeeIconName.Failure} className={`h-5 w-5 shrink-0 ${success ? 'text-[#06BC64]' : 'text-[#F11625]'}`} />
      <span>{i18nService.t(employeeFeedbackLabels[feedback.kind])}</span>
    </div>,
    document.body,
  );
};

export default EmployeeFeedbackToast;
