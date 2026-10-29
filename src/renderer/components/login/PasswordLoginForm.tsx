import { validatePasswordLogin } from '@shared/auth/passwordPolicy';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { createEnterpriseAuthTrace, EnterpriseAuthOperation, EnterpriseAuthOutcome, EnterpriseAuthStage } from '../../services/enterpriseAuthDiagnostics';
import { i18nService } from '../../services/i18n';

interface PasswordLoginFormProps {
  isLoading: boolean;
  error: string | null;
  onError: (message: string | null) => void;
  onSubmit: (username: string, password: string) => Promise<void>;
  children?: ReactNode;
}

const inputClassName = 'block h-[44px] w-full px-4 rounded-lg bg-surface border text-foreground text-[14px] leading-[20px] placeholder-muted focus:outline-none disabled:opacity-50 transition-colors';

export default function PasswordLoginForm({ isLoading, error, onError, onSubmit, children }: PasswordLoginFormProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(false);
  const submittingRef = useRef(false);
  const fieldClassName = `${inputClassName} ${error ? 'border-[#F00E0E] focus:border-[#F00E0E] focus:ring-0' : 'border-[#EBEBEB] dark:border-border focus:ring-2 focus:ring-primary/50 focus:border-primary'}`;

  useEffect(() => {
    mountedRef.current = true;
    usernameRef.current?.focus();
    return () => { mountedRef.current = false; };
  }, []);

  return (
    <form
      className="flex flex-1 flex-col"
      onSubmit={async event => {
        event.preventDefault();
        if (isLoading || submittingRef.current) return;
        const issue = validatePasswordLogin(username, password);
        if (issue) {
          const message = i18nService.t(issue);
          createEnterpriseAuthTrace(EnterpriseAuthOperation.PasswordLogin).log(EnterpriseAuthStage.Input, EnterpriseAuthOutcome.Failed, { message });
          onError(message);
          return;
        }
        submittingRef.current = true;
        try {
          await onSubmit(username.trim(), password);
        } finally {
          submittingRef.current = false;
          if (mountedRef.current) {
            setPassword('');
            passwordRef.current?.focus();
          }
        }
      }}
    >
      <div className="flex flex-1 flex-col">
      <label className="block" htmlFor="enterprise-login-username">
        <span className="sr-only">{i18nService.t('enterpriseAuthUsername')}</span>
        <input
          id="enterprise-login-username"
          ref={usernameRef}
          autoComplete="username"
          spellCheck={false}
          autoCapitalize="none"
          value={username}
          onChange={event => { setUsername(event.target.value); onError(null); }}
          placeholder={i18nService.t('enterpriseAuthUsernamePlaceholder')}
          disabled={isLoading}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'enterprise-login-error' : undefined}
          className={fieldClassName}
        />
      </label>
      <div className="mt-[24px]">
        <label className="sr-only" htmlFor="enterprise-login-password">{i18nService.t('enterpriseAuthPassword')}</label>
        <input
          id="enterprise-login-password"
          ref={passwordRef}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={event => { setPassword(event.target.value); onError(null); }}
          placeholder={i18nService.t('enterpriseAuthPasswordPlaceholder')}
          disabled={isLoading}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'enterprise-login-error' : undefined}
          className={fieldClassName}
        />
      </div>
      <div className={`mt-auto pb-[22px] ${error ? 'pt-[18px]' : 'pt-[24px]'}`}>
        <div className={`flex min-w-0 items-center justify-between gap-2 ${error ? 'h-[24px]' : 'min-h-[18px]'}`}>
          {children}
          <p className={`ml-auto shrink-0 text-right text-[12px] text-[#2B2B2B] dark:text-secondary ${error ? 'leading-[24px]' : 'leading-[18px]'}`}>
            {i18nService.t('enterpriseAuthPasswordHelp')}
          </p>
        </div>
      </div>
      </div>
      <div className="mt-[28px]">
        <button type="submit" disabled={isLoading} style={{ backgroundColor: 'var(--lobster-primary-hover)' }} className="h-[48px] w-full px-4 rounded-lg hover:opacity-90 text-white text-[16px] leading-[24px] font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2">
          {isLoading ? (
            <>
              <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
              </svg>
              <span>{i18nService.t('enterpriseAuthLoggingIn')}</span>
            </>
          ) : <span>{i18nService.t('enterpriseAuthLoginButton')}</span>}
        </button>
      </div>
    </form>
  );
}
