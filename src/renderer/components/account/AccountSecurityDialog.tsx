import { XMarkIcon } from '@heroicons/react/24/outline';
import {
  getPasswordStrength,
  PasswordStrength,
  validatePasswordUpdate,
} from '@shared/auth/passwordPolicy';
import { useCallback, useEffect, useRef, useState } from 'react';

import { authService } from '../../services/auth';
import { i18nService } from '../../services/i18n';
import Modal from '../common/Modal';

interface AccountSecurityDialogProps {
  onClose: () => void;
  onSuccess: (message: string) => void;
}

const strengthLabels = {
  [PasswordStrength.Empty]: '',
  [PasswordStrength.Weak]: 'enterpriseAuthStrengthWeak',
  [PasswordStrength.Medium]: 'enterpriseAuthStrengthMedium',
  [PasswordStrength.Strong]: 'enterpriseAuthStrengthStrong',
} as const;
const strengthColors = {
  [PasswordStrength.Empty]: 'bg-border',
  [PasswordStrength.Weak]: 'bg-red-500',
  [PasswordStrength.Medium]: 'bg-amber-500',
  [PasswordStrength.Strong]: 'bg-green-500',
} as const;
const inputClassName = 'mt-2 w-full rounded-xl border border-border bg-surface px-4 py-3 text-foreground placeholder-muted outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-60';

export default function AccountSecurityDialog({ onClose, onSuccess }: AccountSecurityDialogProps) {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const oldPasswordRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(false);
  const submittingRef = useRef(false);
  const strength = getPasswordStrength(newPassword);
  const handleClose = useCallback(() => {
    if (!submittingRef.current) onClose();
  }, [onClose]);

  useEffect(() => {
    mountedRef.current = true;
    const previousFocus = document.activeElement;
    oldPasswordRef.current?.focus();
    return () => {
      mountedRef.current = false;
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  return (
    <Modal
      onClose={handleClose}
      onEscape={handleClose}
      overlayClassName="fixed inset-0 z-[150] flex items-center justify-center overflow-y-auto bg-black/35 p-4 backdrop-blur-sm"
      className="relative max-h-[calc(100dvh-2rem)] w-full max-w-[520px] overflow-y-auto rounded-3xl border border-border bg-surface p-6 text-foreground shadow-modal sm:p-9"
    >
      <form
        ref={formRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-security-title"
        aria-busy={isSubmitting}
        tabIndex={-1}
        className="space-y-5 outline-none"
        onKeyDown={event => {
          if (event.key !== 'Tab') return;
          const controls = formRef.current?.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)');
          if (!controls?.length) { event.preventDefault(); return; }
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (document.activeElement === formRef.current) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
            return;
          }
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }}
        onSubmit={async event => {
          event.preventDefault();
          if (submittingRef.current) return;
          const issue = validatePasswordUpdate(oldPassword, newPassword, confirmation);
          if (issue) { setError(i18nService.t(issue)); return; }
          submittingRef.current = true;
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
              onSuccess(i18nService.t('enterpriseAuthPasswordUpdated'));
              onClose();
            } else {
              setError(result.message);
            }
          } catch {
            if (mountedRef.current) setError(i18nService.t('enterpriseAuthPasswordUpdateUnconfirmed'));
          } finally {
            submittingRef.current = false;
            if (mountedRef.current) setIsSubmitting(false);
          }
        }}
      >
        <button type="button" onClick={handleClose} disabled={isSubmitting} aria-label={i18nService.t('close')} className="absolute right-4 top-4 rounded-lg p-1.5 text-secondary hover:bg-surface-raised disabled:opacity-40">
          <XMarkIcon className="h-5 w-5" />
        </button>
        <header className="pb-2 text-center">
          <h2 id="account-security-title" className="text-2xl font-semibold">{i18nService.t('enterpriseAuthPasswordTitle')}</h2>
          <p className="mt-2 text-sm text-muted">{i18nService.t('enterpriseAuthAccountSecurity')}</p>
        </header>
        <label className="block text-sm font-medium text-secondary" htmlFor="account-current-password">
          {i18nService.t('enterpriseAuthOldPassword')}
          <input id="account-current-password" ref={oldPasswordRef} type="password" autoComplete="current-password" value={oldPassword} disabled={isSubmitting} onChange={event => { setOldPassword(event.target.value); setError(null); }} placeholder={i18nService.t('enterpriseAuthOldPasswordPlaceholder')} aria-describedby="account-password-hint" className={inputClassName} />
        </label>
        <p id="account-password-hint" className="text-xs leading-5 text-muted">{i18nService.t('enterpriseAuthOldPasswordHint')}</p>
        <label className="block text-sm font-medium text-secondary" htmlFor="account-new-password">
          {i18nService.t('enterpriseAuthNewPassword')}
          <input id="account-new-password" type="password" autoComplete="new-password" value={newPassword} disabled={isSubmitting} onChange={event => { setNewPassword(event.target.value); setError(null); }} placeholder={i18nService.t('enterpriseAuthPasswordRules')} aria-describedby="account-password-strength" className={inputClassName} />
        </label>
        <div id="account-password-strength" className="space-y-2" aria-live="polite">
          <div className="flex gap-2" aria-hidden="true">
            {[0, 1, 2, 3].map(segment => <span key={segment} className={`h-1.5 flex-1 rounded-full ${segment < strength.segments ? strengthColors[strength.level] : 'bg-border'}`} />)}
          </div>
          {strength.level !== PasswordStrength.Empty && <p className="text-xs text-secondary">{i18nService.t(strengthLabels[strength.level])}</p>}
        </div>
        <label className="block text-sm font-medium text-secondary" htmlFor="account-confirm-password">
          {i18nService.t('enterpriseAuthConfirmPassword')}
          <input id="account-confirm-password" type="password" autoComplete="new-password" value={confirmation} disabled={isSubmitting} onChange={event => { setConfirmation(event.target.value); setError(null); }} placeholder={i18nService.t('enterpriseAuthConfirmPasswordPlaceholder')} aria-invalid={Boolean(error)} aria-describedby={error ? 'account-password-error' : undefined} className={inputClassName} />
        </label>
        {error && <p id="account-password-error" role="alert" className="break-words rounded-xl bg-red-500/10 p-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
        <button type="submit" disabled={isSubmitting} className="w-full rounded-xl bg-primary px-4 py-3.5 font-semibold text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60">
          {i18nService.t(isSubmitting ? 'saving' : 'enterpriseAuthSavePassword')}
        </button>
        <p className="rounded-xl border border-dashed border-primary/30 bg-primary/5 p-3 text-sm leading-6 text-primary">{i18nService.t('enterpriseAuthPasswordEffective')}</p>
      </form>
    </Modal>
  );
}
