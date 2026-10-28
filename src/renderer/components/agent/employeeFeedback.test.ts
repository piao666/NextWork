import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { EmployeeFeedbackKind, employeeFeedbackLabels, EmployeeUpdateButtonState, getEmployeeUpdateButtonState, isEmployeeFeedbackSuccess } from './employeeFeedback';

describe('employee update button lifecycle', () => {
  test('is hidden on a fresh visit without pending updates', () => {
    expect(getEmployeeUpdateButtonState(0, false, false)).toBe(EmployeeUpdateButtonState.Hidden);
  });

  test('shows pending, updating, completed, then hides on the next visit', () => {
    expect(getEmployeeUpdateButtonState(2, false, false)).toBe(EmployeeUpdateButtonState.Available);
    expect(getEmployeeUpdateButtonState(2, true, false)).toBe(EmployeeUpdateButtonState.Updating);
    expect(getEmployeeUpdateButtonState(0, true, false)).toBe(EmployeeUpdateButtonState.Updating);
    expect(getEmployeeUpdateButtonState(0, false, true)).toBe(EmployeeUpdateButtonState.Completed);
    expect(getEmployeeUpdateButtonState(0, false, false)).toBe(EmployeeUpdateButtonState.Hidden);
  });

  test('prioritizes failed or newly pending updates over the completed check', () => {
    expect(getEmployeeUpdateButtonState(1, false, false)).toBe(EmployeeUpdateButtonState.Available);
    expect(getEmployeeUpdateButtonState(1, false, true)).toBe(EmployeeUpdateButtonState.Available);
  });

  test('keeps completion local to the visit and does not reopen categories on every refresh', () => {
    const source = readFileSync(path.resolve('src/renderer/components/agent/AgentsView.tsx'), 'utf8');
    expect(source.replace(/\r\n/g, '\n')).toContain('useState(false);\n  const updateVisitRef');
    expect(source).toContain('updateVisitRef.current += 1;');
    expect(source).toContain('}, [activeTab, forceMarketOpenRequestId]);');
    expect(source).toContain('updateVisitRef.current === updateVisit');
    expect(source).toContain('lastMarketOpenRequestRef.current === forceMarketOpenRequestId');
    expect(source).toContain('updateButtonState !== EmployeeUpdateButtonState.Hidden');
    expect(source).toContain('setCompletedUpdate(failCount === 0 && successCount > 0)');
  });
});

describe('employee operation feedback', () => {
  test('distinguishes the four outcomes with localized labels', () => {
    expect(isEmployeeFeedbackSuccess(EmployeeFeedbackKind.AddSuccess)).toBe(true);
    expect(isEmployeeFeedbackSuccess(EmployeeFeedbackKind.UpdateSuccess)).toBe(true);
    expect(isEmployeeFeedbackSuccess(EmployeeFeedbackKind.AddFailure)).toBe(false);
    expect(isEmployeeFeedbackSuccess(EmployeeFeedbackKind.UpdateFailure)).toBe(false);
    const translations = readFileSync(path.resolve('src/renderer/services/i18n.ts'), 'utf8');
    for (const label of Object.values(employeeFeedbackLabels)) {
      expect(translations.match(new RegExp(`${label}:`, 'g'))).toHaveLength(2);
    }
  });

  test('uses a dismissing portal toast with remote result icons instead of a blocking modal', () => {
    const source = readFileSync(path.resolve('src/renderer/components/agent/EmployeeFeedbackToast.tsx'), 'utf8');
    expect(source).toContain('createPortal');
    expect(source).toContain('document.body');
    expect(source).toContain('EmployeeIconName.Success : EmployeeIconName.Failure');
    expect(source).toContain('clearTimeout(timeout)');
    expect(source).toContain('[feedback, onDismiss]');
    const view = readFileSync(path.resolve('src/renderer/components/agent/AgentsView.tsx'), 'utf8');
    expect(view).not.toContain('successModal');
    expect(view).not.toContain('errorModal.show');
    expect(view).toContain('onHireFailure={handleHireFailure}');
    expect(view).toContain('hiringEmployeeIdsRef.current.has(employee.id)');
  });
});
