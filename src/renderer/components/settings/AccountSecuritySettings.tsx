import { validatePasswordUpdate } from '@shared/auth/passwordPolicy';
import { useCallback, useEffect, useRef, useState } from 'react';

import { authService } from '../../services/auth';
import { i18nService } from '../../services/i18n';

interface AccountSecuritySettingsProps {
  onClose: () => void;
  onSuccess: (message: string) => void;
  onSubmittingChange?: (isSubmitting: boolean) => void;
}

const inputClassName =
  'mt-[8px] block h-[40px] w-full rounded-[8px] border bg-white px-[16px] py-[5px] text-[14px] text-[#2B2B2B] placeholder-muted outline-none disabled:opacity-60 dark:bg-surface dark:text-foreground dark:placeholder:text-secondary';
const labelClassName = 'block text-[14px] leading-[24px] text-[#2B2B2B] dark:text-foreground';

export default function AccountSecuritySettings({
  onClose,
  onSuccess,
  onSubmittingChange,
}: AccountSecuritySettingsProps) {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const oldPasswordRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(false);
  const submittingRef = useRef(false);
  const fieldClassName = `${inputClassName} ${error ? 'border-[#F00E0E] focus:border-[#F00E0E] focus:ring-0 dark:border-red-400 dark:focus:border-red-400' : 'border-[#EAEAEA] focus:border-[#294AFB] focus:ring-2 focus:ring-primary/20 dark:border-border dark:focus:border-blue-400 dark:focus:ring-blue-400/20'}`;
  const handleClose = useCallback(() => {
    if (!submittingRef.current) onClose();
  }, [onClose]);

  useEffect(() => {
    mountedRef.current = true;
    const previousFocus = document.activeElement;
    oldPasswordRef.current?.focus();
    return () => {
      mountedRef.current = false;
      onSubmittingChange?.(false);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [onSubmittingChange]);

  return (
    <form
      ref={formRef}
      aria-labelledby="account-security-title"
      aria-busy={isSubmitting}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col outline-none"
      onSubmit={async event => {
        event.preventDefault();
        if (submittingRef.current) return;
        const issue = validatePasswordUpdate(oldPassword, newPassword, confirmation);
        if (issue) {
          setError(i18nService.t(issue));
          return;
        }
        submittingRef.current = true;
        onSubmittingChange?.(true);
        setIsSubmitting(true);
        setError(null);
        formRef.current?.focus();
        try {
          const result = await authService.updateOwnPassword({ oldPassword, newPassword });
          if (!mountedRef.current || (!result.success && result.cancelled)) return;
          if (result.success) {
            setOldPassword('');
            setNewPassword('');
            setConfirmation('');
            onSuccess(i18nService.t('enterpriseAuthPasswordUpdatedNotice'));
            onSubmittingChange?.(false);
            onClose();
          } else {
            setError(result.message);
          }
        } catch {
          if (mountedRef.current)
            setError(i18nService.t('enterpriseAuthPasswordUpdateUnconfirmed'));
        } finally {
          submittingRef.current = false;
          if (mountedRef.current) {
            onSubmittingChange?.(false);
            setIsSubmitting(false);
          }
        }
      }}
    >
      <div className="flex-1 overflow-y-auto px-6 pt-[8px] pb-4">
        <div className="w-full min-w-0">
          <div className="border-b border-[#EAEBEF] dark:border-border">
            <h4
              id="account-security-title"
              className="mb-[-1px] flex h-[46px] w-fit min-w-[64px] items-center border-b-2 border-solid border-[#294AFB] py-[12px] text-[16px] font-medium leading-[20px] text-[#294AFB] dark:border-blue-400 dark:text-blue-400"
            >
              {i18nService.t('enterpriseAuthChangePassword')}
            </h4>
          </div>
          <div
            className={`relative mt-[20px] w-full rounded-[16px] bg-[#F8F9FB] px-[16px] pt-[16px] pb-[24px] ${error ? 'h-[336px]' : 'h-[304px]'} dark:bg-surface-raised`}
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-[16px] border border-[#EAEBEF] dark:border-border"
            />
            <div className="flex flex-col gap-[24px]">
              <label className={labelClassName} htmlFor="account-current-password">
                {i18nService.t('enterpriseAuthOldPassword')}
                <input
                  id="account-current-password"
                  ref={oldPasswordRef}
                  type="password"
                  autoComplete="current-password"
                  value={oldPassword}
                  disabled={isSubmitting}
                  onChange={event => {
                    setOldPassword(event.target.value);
                    setError(null);
                  }}
                  placeholder={i18nService.t('enterpriseAuthOldPasswordPlaceholder')}
                  aria-invalid={Boolean(error)}
                  aria-describedby={
                    error ? 'account-password-hint account-password-error' : 'account-password-hint'
                  }
                  className={fieldClassName}
                />
              </label>
              <label className={labelClassName} htmlFor="account-new-password">
                {i18nService.t('enterpriseAuthNewPassword')}
                <input
                  id="account-new-password"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  disabled={isSubmitting}
                  onChange={event => {
                    setNewPassword(event.target.value);
                    setError(null);
                  }}
                  placeholder={i18nService.t('enterpriseAuthNewPasswordPlaceholder')}
                  aria-invalid={Boolean(error)}
                  aria-describedby={
                    error
                      ? 'account-password-rules account-password-error'
                      : 'account-password-rules'
                  }
                  className={fieldClassName}
                />
              </label>
              <label className={labelClassName} htmlFor="account-confirm-password">
                {i18nService.t('enterpriseAuthConfirmPassword')}
                <input
                  id="account-confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmation}
                  disabled={isSubmitting}
                  onChange={event => {
                    setConfirmation(event.target.value);
                    setError(null);
                  }}
                  placeholder={i18nService.t('enterpriseAuthConfirmPasswordPlaceholder')}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'account-password-error' : undefined}
                  className={fieldClassName}
                />
              </label>
            </div>
            {error && (
              <p
                id="account-password-error"
                role="alert"
                title={error}
                className="mt-[8px] h-[24px] truncate text-[12px] leading-[24px] text-[#F00E0E] dark:text-red-400"
              >
                {error}
              </p>
            )}
          </div>
          <p id="account-password-hint" className="sr-only">
            {i18nService.t('enterpriseAuthOldPasswordHint')}
          </p>
          <p id="account-password-rules" className="sr-only">
            {i18nService.t('enterpriseAuthPasswordRules')}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 justify-end gap-3 px-6 pb-5 pt-3">
        <button
          type="button"
          onClick={handleClose}
          disabled={isSubmitting}
          className="rounded-xl border border-[#EAEBEF] px-4 py-2 text-sm font-medium text-foreground hover:bg-surface-raised disabled:opacity-60 dark:border-border"
        >
          {i18nService.t('cancel')}
        </button>
        <button
          type="submit"
          disabled={isSubmitting}
          className="rounded-xl bg-[#294AFB] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary-hover"
        >
          {i18nService.t(isSubmitting ? 'saving' : 'save')}
        </button>
      </div>
    </form>
  );
}
