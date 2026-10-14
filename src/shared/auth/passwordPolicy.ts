export const PasswordPolicy = {
  UsernameMaxLength: 64,
  MinLength: 8,
  MaxLength: 16,
  StrongMinLength: 12,
} as const;

export const PasswordValidationIssue = {
  UsernameRequired: 'enterpriseAuthUsernameRequired',
  UsernameTooLong: 'enterpriseAuthUsernameTooLong',
  PasswordRequired: 'enterpriseAuthPasswordRequired',
  InvalidNewPassword: 'enterpriseAuthPasswordRules',
  ConfirmationMismatch: 'enterpriseAuthPasswordMismatch',
  PasswordUnchanged: 'enterpriseAuthPasswordUnchanged',
} as const;
export type PasswordValidationIssue = typeof PasswordValidationIssue[keyof typeof PasswordValidationIssue];

export const PasswordStrength = {
  Empty: 'empty',
  Weak: 'weak',
  Medium: 'medium',
  Strong: 'strong',
} as const;
export type PasswordStrength = typeof PasswordStrength[keyof typeof PasswordStrength];

export function validatePasswordLogin(username: string, password: string): PasswordValidationIssue | null {
  if (!username.trim()) return PasswordValidationIssue.UsernameRequired;
  if (username.trim().length > PasswordPolicy.UsernameMaxLength) return PasswordValidationIssue.UsernameTooLong;
  if (!password) return PasswordValidationIssue.PasswordRequired;
  return null;
}

export function isValidNewPassword(password: string): boolean {
  return password.length >= PasswordPolicy.MinLength
    && password.length <= PasswordPolicy.MaxLength
    && /[A-Za-z]/.test(password)
    && /[0-9]/.test(password);
}

export function validatePasswordUpdate(
  oldPassword: string,
  newPassword: string,
  confirmation: string,
): PasswordValidationIssue | null {
  if (!isValidNewPassword(newPassword)) return PasswordValidationIssue.InvalidNewPassword;
  if (newPassword !== confirmation) return PasswordValidationIssue.ConfirmationMismatch;
  if (newPassword === oldPassword) return PasswordValidationIssue.PasswordUnchanged;
  return null;
}

export function getPasswordStrength(password: string): { level: PasswordStrength; segments: number } {
  if (!password) return { level: PasswordStrength.Empty, segments: 0 };
  if (!isValidNewPassword(password)) return { level: PasswordStrength.Weak, segments: 1 };
  if (password.length < PasswordPolicy.StrongMinLength) return { level: PasswordStrength.Medium, segments: 2 };
  const categories = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9\s]/]
    .filter(pattern => pattern.test(password)).length;
  return categories >= 3
    ? { level: PasswordStrength.Strong, segments: 4 }
    : { level: PasswordStrength.Medium, segments: 3 };
}
