import { describe, expect, test } from 'vitest';

import {
  getPasswordStrength,
  isValidNewPassword,
  PasswordPolicy,
  PasswordStrength,
  PasswordValidationIssue,
  validatePasswordLogin,
  validatePasswordUpdate,
} from './passwordPolicy';

describe('password login validation', () => {
  test.each(['zhang3_214', '13800138000', ' employee.name '])('accepts the employee username %s with an initial password', username => {
    expect(validatePasswordLogin(username, '123456')).toBeNull();
  });

  test('checks only required credentials and the username limit', () => {
    expect(validatePasswordLogin('', '123456')).toBe(PasswordValidationIssue.UsernameRequired);
    expect(validatePasswordLogin(' '.repeat(8), '123456')).toBe(PasswordValidationIssue.UsernameRequired);
    expect(validatePasswordLogin('account', '')).toBe(PasswordValidationIssue.PasswordRequired);
    expect(validatePasswordLogin('a'.repeat(PasswordPolicy.UsernameMaxLength), '123456')).toBeNull();
    expect(validatePasswordLogin('a'.repeat(PasswordPolicy.UsernameMaxLength + 1), '123456')).toBe(PasswordValidationIssue.UsernameTooLong);
  });
});

describe('new password policy', () => {
  test.each([
    ['abc1234', false],
    ['abc12345', true],
    ['abcdefgh', false],
    ['12345678', false],
    ['中文12345678', false],
    ['a'.repeat(15) + '1', true],
    ['a'.repeat(16) + '1', false],
    ['Abcd123!', true],
    [' Abc123 ', true],
  ])('validates %s', (password, expected) => {
    expect(isValidNewPassword(password)).toBe(expected);
  });

  test('allows first-time setting and weak existing passwords, but rejects unchanged or mismatched passwords', () => {
    expect(validatePasswordUpdate('', 'NewPass123', 'NewPass123')).toBeNull();
    expect(validatePasswordUpdate('123456', 'NewPass123', 'NewPass123')).toBeNull();
    expect(validatePasswordUpdate('NewPass123', 'NewPass123', 'NewPass123')).toBe(PasswordValidationIssue.PasswordUnchanged);
    expect(validatePasswordUpdate('123456', 'NewPass123', 'newPass123')).toBe(PasswordValidationIssue.ConfirmationMismatch);
    expect(validatePasswordUpdate('', '123456', '123456')).toBe(PasswordValidationIssue.InvalidNewPassword);
    expect(validatePasswordUpdate(' Abc123 ', 'Abc12345', 'Abc12345 ')).toBe(PasswordValidationIssue.ConfirmationMismatch);
  });

  test.each([
    ['', PasswordStrength.Empty, 0],
    ['123456', PasswordStrength.Weak, 1],
    ['abcd1234', PasswordStrength.Medium, 2],
    ['abcdefgh1234', PasswordStrength.Medium, 3],
    ['Abcdefgh1234', PasswordStrength.Strong, 4],
    ['abcdefg1234!', PasswordStrength.Strong, 4],
  ])('scores %s without making strength a separate submission gate', (password, level, segments) => {
    expect(getPasswordStrength(password)).toEqual({ level, segments });
  });
});
