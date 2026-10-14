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

const inputClassName = 'w-full px-4 py-3 rounded-xl bg-surface border border-border text-foreground text-sm placeholder-muted focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary disabled:opacity-50 transition-colors';

export default function PasswordLoginForm({ isLoading, error, onError, onSubmit, children }: PasswordLoginFormProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    usernameRef.current?.focus();
    return () => { mountedRef.current = false; };
  }, []);

  return (
    <form
      className="space-y-5"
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
      <label className="block space-y-2" htmlFor="enterprise-login-username">
        <span className="block text-sm font-medium text-secondary">{i18nService.t('enterpriseAuthUsername')}</span>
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
          className={inputClassName}
        />
      </label>
      <label className="block space-y-2" htmlFor="enterprise-login-password">
        <span className="block text-sm font-medium text-secondary">{i18nService.t('enterpriseAuthPassword')}</span>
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
          className={inputClassName}
        />
      </label>
      {children}
      <div className="pt-2">
        <button type="submit" disabled={isLoading} style={{ backgroundColor: 'var(--lobster-primary-hover)' }} className="w-full py-3 px-4 rounded-xl hover:opacity-90 text-white text-base font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2">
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
