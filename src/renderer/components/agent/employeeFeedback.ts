export const EmployeeFeedbackKind = {
  AddSuccess: 'add-success',
  AddFailure: 'add-failure',
  UpdateSuccess: 'update-success',
  UpdateFailure: 'update-failure',
} as const;
export type EmployeeFeedbackKind = typeof EmployeeFeedbackKind[keyof typeof EmployeeFeedbackKind];

export const EmployeeUpdateButtonState = {
  Hidden: 'hidden',
  Available: 'available',
  Updating: 'updating',
  Completed: 'completed',
} as const;
export type EmployeeUpdateButtonState = typeof EmployeeUpdateButtonState[keyof typeof EmployeeUpdateButtonState];

export function getEmployeeUpdateButtonState(pendingCount: number, isUpdating: boolean, completedThisVisit: boolean): EmployeeUpdateButtonState {
  if (isUpdating) return EmployeeUpdateButtonState.Updating;
  if (pendingCount > 0) return EmployeeUpdateButtonState.Available;
  return completedThisVisit ? EmployeeUpdateButtonState.Completed : EmployeeUpdateButtonState.Hidden;
}

export const EMPLOYEE_FEEDBACK_DURATION_MS = 3000;

export const employeeFeedbackLabels = {
  [EmployeeFeedbackKind.AddSuccess]: 'employeeAddSucceeded',
  [EmployeeFeedbackKind.AddFailure]: 'employeeAddFailed',
  [EmployeeFeedbackKind.UpdateSuccess]: 'employeeUpdateSucceeded',
  [EmployeeFeedbackKind.UpdateFailure]: 'employeeUpdateFailed',
} as const;

export function isEmployeeFeedbackSuccess(kind: EmployeeFeedbackKind) {
  return kind === EmployeeFeedbackKind.AddSuccess || kind === EmployeeFeedbackKind.UpdateSuccess;
}
