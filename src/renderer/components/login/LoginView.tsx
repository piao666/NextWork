import './loginAppearance.css';

import { ArrowLeftIcon, CheckCircleIcon, ExclamationCircleIcon } from '@heroicons/react/24/solid';
import { EnterpriseLoginMethod, EnterpriseLoginNextAction } from '@shared/auth/enterpriseAuth';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { authService, type EnterpriseIdentity, type LoginResponse } from '../../services/auth';
import { getEnterpriseRegisterUrl } from '../../services/endpoints';
import { createEnterpriseAuthTrace, EnterpriseAuthOperation, EnterpriseAuthOutcome, EnterpriseAuthStage } from '../../services/enterpriseAuthDiagnostics';
import { i18nService } from '../../services/i18n';
import type { RootState } from '../../store';
import { clearError, loginFailure, loginSuccess, setCountdown, setLoading } from '../../store/slices/loginSlice';
import { getEnterpriseRoleDisplayLabel } from '../../utils/enterpriseRole';
import DocumentModal from './DocumentModal';
import PasswordLoginForm from './PasswordLoginForm';

interface LoginViewProps {
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onBack: () => void;
  onLoginSuccess?: () => void;
}

const AgreementDocument = {
  User: { title: 'enterpriseAuthUserAgreement', path: '/UserAgreement.md' },
  Privacy: { title: 'enterpriseAuthPrivacyPolicy', path: '/PrivacyPolicy.md' },
} as const;
const inputClassName = 'block h-[44px] w-full px-4 rounded-lg bg-surface border border-[#EBEBEB] dark:border-border text-foreground text-[14px] leading-[20px] placeholder-muted focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary disabled:opacity-50 transition-colors';

export default function LoginView({ onLoginSuccess }: LoginViewProps) {
  const dispatch = useDispatch();
  const { isLoading, error, countdown, logoutNotice } = useSelector((state: RootState) => state.login);
  const [method, setMethod] = useState<EnterpriseLoginMethod>(EnterpriseLoginMethod.Sms);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [sendSuccess, setSendSuccess] = useState(false);
  const [sentPhone, setSentPhone] = useState('');
  const [agreedToTerms, setAgreedToTerms] = useState(true);
  const [document, setDocument] = useState<typeof AgreementDocument[keyof typeof AgreementDocument] | null>(null);
  const [enterprises, setEnterprises] = useState<EnterpriseIdentity[]>([]);
  const [preLoginToken, setPreLoginToken] = useState('');
  const [selectedEnterpriseKey, setSelectedEnterpriseKey] = useState<string | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const smsTabRef = useRef<HTMLButtonElement>(null);
  const passwordTabRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(false);
  const loginCompletedRef = useRef(false);
  const busyRef = useRef(false);
  const selectingEnterprise = enterprises.length > 0;

  useEffect(() => {
    mountedRef.current = true;
    dispatch(clearError());
    dispatch(setLoading(false));
    return () => {
      mountedRef.current = false;
      if (!loginCompletedRef.current) authService.cancelEnterpriseLogin();
      authService.clearCountdown();
      dispatch(setCountdown(0));
      dispatch(setLoading(false));
    };
  }, [dispatch]);

  useEffect(() => {
    if (method === EnterpriseLoginMethod.Sms && !selectingEnterprise) phoneRef.current?.focus();
  }, [method, selectingEnterprise]);

  useEffect(() => {
    if (!sendSuccess) return;
    const timer = window.setTimeout(() => setSendSuccess(false), 2000);
    return () => window.clearTimeout(timer);
  }, [sendSuccess]);

  const setError = useCallback((message: string | null) => {
    dispatch(message ? loginFailure(message) : clearError());
  }, [dispatch]);

  const finishLogin = useCallback((response: LoginResponse) => {
    if (!mountedRef.current || response.cancelled) return;
    if (!response.success || !response.user) {
      setError(response.message || i18nService.t('enterpriseAuthLoginFailed'));
      return;
    }
    loginCompletedRef.current = true;
    void authService.completeAccountSwitch();
    dispatch(loginSuccess(response.user));
    onLoginSuccess?.();
    void authService.triggerModelLoad().catch(() => {
      console.warn('[EnterpriseAuth] Background model loading failed');
    });
  }, [dispatch, onLoginSuccess, setError]);

  const beginSubmit = () => {
    if (busyRef.current) return false;
    busyRef.current = true;
    dispatch(setLoading(true));
    dispatch(clearError());
    return true;
  };
  const rejectInput = (message: string) => {
    const operation = method === EnterpriseLoginMethod.Password ? EnterpriseAuthOperation.PasswordLogin : EnterpriseAuthOperation.SmsLogin;
    createEnterpriseAuthTrace(operation).log(EnterpriseAuthStage.Input, EnterpriseAuthOutcome.Failed, { message });
    setError(message);
  };
  const endSubmit = () => {
    busyRef.current = false;
    if (mountedRef.current) dispatch(setLoading(false));
  };

  const handleSendCode = async () => {
    if (countdown > 0 || !authService.isValidPhone(phone) || !beginSubmit()) return;
    try {
      const result = await authService.sendCode(phone);
      if (!mountedRef.current) return;
      if (result.success) {
        setCodeSent(true);
        setSendSuccess(true);
        setSentPhone(phone);
        authService.startCountdown(count => { if (mountedRef.current) dispatch(setCountdown(count)); });
      } else {
        setError(result.message);
      }
    } catch {
      if (mountedRef.current) setError(i18nService.t('enterpriseAuthSendCodeFailed'));
    } finally {
      endSubmit();
    }
  };

  const handleSmsLogin = async () => {
    if (!authService.isValidPhone(phone)) { rejectInput(i18nService.t('enterpriseAuthPhoneInvalid')); return; }
    if (!/^\d{4}$/.test(code) || !codeSent || sentPhone !== phone) { rejectInput(i18nService.t('enterpriseAuthCodeInvalid')); return; }
    if (!agreedToTerms) { rejectInput(i18nService.t('enterpriseAuthTermsRequired')); return; }
    if (!beginSubmit()) return;
    try {
      const result = await authService.smsLoginMultiEnterprise(phone, code);
      if (!mountedRef.current || result.cancelled) return;
      if (result.success && result.nextAction === EnterpriseLoginNextAction.SelectEnterprise && result.enterprises && result.preLoginToken) {
        setEnterprises(result.enterprises);
        setPreLoginToken(result.preLoginToken);
      } else {
        finishLogin(result);
      }
    } catch {
      if (mountedRef.current) setError(i18nService.t('enterpriseAuthLoginFailed'));
    } finally {
      endSubmit();
    }
  };

  const handlePasswordLogin = async (username: string, password: string) => {
    if (!beginSubmit()) return;
    try {
      finishLogin(await authService.passwordLogin(username, password));
    } catch {
      if (mountedRef.current) setError(i18nService.t('enterpriseAuthLoginFailed'));
    } finally {
      endSubmit();
    }
  };

  const backToLogin = () => {
    setEnterprises([]);
    setPreLoginToken('');
    setSelectedEnterpriseKey(null);
    setHoveredKey(null);
    dispatch(clearError());
  };

  const handleSelectEnterprise = async (enterprise: EnterpriseIdentity, key: string) => {
    if (!beginSubmit()) return;
    setSelectedEnterpriseKey(key);
    try {
      const result = await authService.confirmEnterpriseSelection(preLoginToken, enterprise.deptId, { phone, enterprise });
      if (!mountedRef.current || result.cancelled) return;
      if (result.needRelogin) {
        backToLogin();
        setCode('');
        setError(result.message || i18nService.t('enterpriseAuthLoginExpired'));
      } else {
        finishLogin(result);
      }
    } catch {
      if (mountedRef.current) setError(i18nService.t('enterpriseAuthLoginFailed'));
    } finally {
      endSubmit();
    }
  };

  const switchMethod = (nextMethod: EnterpriseLoginMethod) => {
    if (busyRef.current) return;
    setMethod(nextMethod);
    setCode('');
    dispatch(clearError());
  };

  const isPhoneValid = authService.isValidPhone(phone);
  const isCodeValid = /^\d{4}$/.test(code);
  const loginError = error && (
    <div id="enterprise-login-error" role="alert" title={error} className="h-[24px] min-w-0 flex-1 truncate text-[12px] leading-[24px] text-[#F00E0E] dark:text-red-400">
      {error}
    </div>
  );
  const feedbackAndTerms = (
    <>
              <div
                className="mt-auto pb-[22px]"
                style={{
                  fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                  fontSize: '12px',
                  fontWeight: 'normal',
                  lineHeight: '18px',
                  letterSpacing: '0em',
                  fontVariationSettings: '"opsz" auto',
                  zIndex: 1,
                  display: 'flex',
                  alignItems: 'start',
                  gap: '8px'
                }}
              >
                <input
                  id="enterprise-login-terms"
                  type="checkbox"
                  disabled={isLoading}
                  className="mt-[1px] w-4 h-4 shrink-0"
                  checked={agreedToTerms}
                  onChange={(event) => {
                    setAgreedToTerms(event.target.checked);
                    if (event.target.checked) {
                      dispatch(clearError());
                    }
                  }}
                />
                <span className="block">
                  <label htmlFor="enterprise-login-terms" style={{ color: 'var(--lobster-foreground)' }}>{i18nService.t('enterpriseAuthTermsPrefix')}</label>
                  <a
                    href="#"
                    style={{ color: 'var(--login-link, var(--lobster-primary-hover))', textDecoration: 'none', cursor: 'pointer' }}
                    onClick={(event) => {
                      event.preventDefault();
                      setDocument(AgreementDocument.User);
                    }}
                  >
                    {i18nService.t('enterpriseAuthUserAgreement')}
                  </a>
                  <span style={{ color: 'var(--lobster-foreground)' }}>{i18nService.t('enterpriseAuthTermsJoin')}</span>
                  <a
                    href="#"
                    style={{ color: 'var(--login-link, var(--lobster-primary-hover))', textDecoration: 'none', cursor: 'pointer' }}
                    onClick={(event) => {
                      event.preventDefault();
                      setDocument(AgreementDocument.Privacy);
                    }}
                  >
                    {i18nService.t('enterpriseAuthPrivacyPolicy')}
                  </a>
                </span>
              </div>

    </>
  );

  return (
    <div className="enterprise-login non-draggable fixed inset-0 z-[200] overflow-hidden">
      {logoutNotice && (
        <div role="alert" className="absolute left-1/2 top-4 z-10 flex max-w-[calc(100%-32px)] -translate-x-1/2 items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 shadow-lg dark:border-red-900 dark:bg-surface dark:text-red-400">
          <ExclamationCircleIcon className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>{logoutNotice}</span>
        </div>
      )}
      <div
        className="absolute inset-0"
        style={{
          backdropFilter: 'blur(15px)',
          WebkitBackdropFilter: 'blur(10px)',
          background: 'linear-gradient(123deg, rgba(36, 75, 255, 0.2) 28%, rgba(145, 36, 255, 0.2) 117%)'
        }}
      />

      <div className="relative h-full flex items-center justify-center">
        <div
          className="bg-surface rounded-[24px] shadow-2xl overflow-hidden flex"
          style={{
            width: '900px',
            height: '540px'
          }}
        >

          <div
            className="enterprise-login-brand flex flex-col relative overflow-hidden"
            style={{ width: selectingEnterprise ? '360px' : '480px', height: '540px', transition: 'width 0.3s ease', background: 'var(--login-brand-background, linear-gradient(180deg, #f3f3fd00 0%, #f3f3fd 100%))' }}
          >
            <div style={{ padding: '48px 40px 0 40px' }}>
              <div className="mb-8">
                <img
                  src={`${import.meta.env.BASE_URL}secondaryhomeicon-white.png`}
                  className="block dark:hidden"
                  alt="NextWork"
                  style={{
                    height: '36px',
                    width: 'auto',
                    objectFit: 'contain',
                    imageRendering: '-webkit-optimize-contrast',
                    WebkitFontSmoothing: 'antialiased'
                  }}
                  draggable={false}
                />
                <img
                  src={`${import.meta.env.BASE_URL}secondaryhomeicon-black.png`}
                  alt="NextWork"
                  className="hidden dark:block"
                  style={{ height: '36px', width: 'auto', objectFit: 'contain' }}
                  draggable={false}
                />
              </div>

              <div className="mb-12">
                <h2
                  className="font-medium mb-2"
                  style={{
                    fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                    fontSize: '26px',
                    fontWeight: 500,
                    lineHeight: '1.2',
                    color: 'var(--lobster-foreground)'
                  }}
                >
                  {i18nService.t('enterpriseAuthWorkspaceTitle')}
                </h2>
                <p
                  className="font-medium"
                  style={{
                    fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                    fontSize: '26px',
                    fontWeight: 500,
                    lineHeight: '1.2',
                    color: 'var(--lobster-foreground)'
                  }}
                >
                  {i18nService.t('enterpriseAuthWorkspacePrivacy')}
                </p>
              </div>
            </div>

            <div
              className="relative mt-auto flex items-end justify-center"
              style={{
                height: '326px',
                paddingBottom: selectingEnterprise ? '80px' : '30px',
                transition: 'padding-bottom 0.3s ease'
              }}
            >
              <img
                src={`${import.meta.env.BASE_URL}loginbottom.png`}
                alt="Lobster"
                style={{
                  width: selectingEnterprise ? '300px' : '424px',
                  height: selectingEnterprise ? '227px' : '320px',
                  marginBottom: 12,
                  display: 'block',
                  transition: 'width 0.3s ease, height 0.3s ease'
                }}
                draggable={false}
              />
            </div>
          </div>

          <div
            className="enterprise-login-panel flex shrink-0 flex-col overflow-y-auto border-l border-border-subtle"
            style={{
              width: selectingEnterprise ? '540px' : '420px',
              height: '540px',
              padding: selectingEnterprise ? '48px 40px' : '40px 39px 40px 40px',
              backgroundColor: 'var(--login-panel-surface, #FFFFFF)',
              transition: 'width 0.3s ease'
            }}
          >
            {!selectingEnterprise ? (
              <div className="flex min-h-full w-[340px] shrink-0 flex-col">
              <div className="mb-[28px]">
                <h3
                  style={{
                    fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                    fontSize: '24px',
                    fontWeight: 500,
                    lineHeight: '24px',
                    display: 'flex',
                    alignItems: 'center',
                    letterSpacing: '0px',
                    fontVariationSettings: '"opsz" auto',
                    color: 'var(--lobster-foreground)',
                    zIndex: 0
                  }}
                >
                  {i18nService.t('enterpriseAuthWelcome')}
                </h3>
                <p
                  style={{
                    fontFamily: 'AlibabaPuHuiTi, -apple-system, BlinkMacSystemFont, sans-serif',
                    fontSize: '14px',
                    fontWeight: 'normal',
                    lineHeight: '16px',
                    display: 'flex',
                    alignItems: 'center',
                    letterSpacing: '0.04em',
                    fontVariationSettings: '"opsz" auto',
                    fontFeatureSettings: '"kern" on',
                    color: 'var(--lobster-text-muted)',
                    zIndex: 1,
                    marginTop: '12px'
                  }}
                >
                  <span>{i18nService.t('enterpriseAuthRegisterPrompt')}</span>
                  <a
                    href="#"
                    onClick={(event) => {
                      event.preventDefault();
                      window.electron.shell.openExternal(getEnterpriseRegisterUrl());
                    }}
                    style={{
                      color: 'var(--login-link, var(--lobster-primary-hover))',
                      textDecoration: 'none',
                      marginLeft: '4px',
                      cursor: 'pointer'
                    }}
                  >
                    {i18nService.t('enterpriseAuthRegister')}
                  </a>
                </p>
              </div>

              <div role="tablist" aria-label={i18nService.t('enterpriseAuthLogin')} className="relative flex h-[48px] w-[340px] items-start gap-[32px] border-b border-solid border-[#EBEBEB] dark:border-border">
                {[EnterpriseLoginMethod.Sms, EnterpriseLoginMethod.Password].map(tab => (
                  <button key={tab} ref={tab === EnterpriseLoginMethod.Sms ? smsTabRef : passwordTabRef} id={`enterprise-login-tab-${tab}`} type="button" role="tab" aria-selected={method === tab} aria-controls="enterprise-login-panel" tabIndex={method === tab ? 0 : -1} disabled={isLoading} onClick={() => switchMethod(tab)}
                    onKeyDown={event => {
                      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                      event.preventDefault();
                      const next = tab === EnterpriseLoginMethod.Sms ? EnterpriseLoginMethod.Password : EnterpriseLoginMethod.Sms;
                      switchMethod(next);
                      (next === EnterpriseLoginMethod.Sms ? smsTabRef : passwordTabRef).current?.focus();
                    }}
                    style={{ width: i18nService.getLanguage() === 'zh' ? (tab === EnterpriseLoginMethod.Sms ? 70 : 56) : undefined }}
                    className={`flex h-[48px] shrink-0 items-center justify-center whitespace-nowrap border-b-2 border-solid px-0 py-[12px] text-[14px] font-medium leading-[22px] transition-colors disabled:opacity-50 ${method === tab ? 'border-[#294AFB] text-[#294AFB]' : 'border-transparent text-[#585858] dark:text-secondary'}`}
                  >
                    {i18nService.t(tab === EnterpriseLoginMethod.Sms ? 'enterpriseAuthSmsLoginTab' : 'enterpriseAuthPasswordLoginTab')}
                  </button>
                ))}
              </div>

              <div role="tabpanel" id="enterprise-login-panel" aria-labelledby={`enterprise-login-tab-${method}`} aria-busy={isLoading} className="flex flex-1 flex-col mt-[28px]">
                {method === EnterpriseLoginMethod.Password ? (
                  <PasswordLoginForm isLoading={isLoading} error={error} onError={setError} onSubmit={handlePasswordLogin}>
                    {loginError}
                  </PasswordLoginForm>
                ) : (
                  <form className="flex flex-1 flex-col" onSubmit={event => { event.preventDefault(); void handleSmsLogin(); }}>
                    <div className="flex flex-1 flex-col">
              <div>
                <label htmlFor="enterprise-login-phone" className="sr-only">
                  {i18nService.t('enterpriseAuthPhone')}
                </label>
                <div className="relative">
                  <input
                    id="enterprise-login-phone"
                    ref={phoneRef}
                    autoComplete="tel-national"
                    type="tel"
                    value={phone}
                    onChange={event => { setPhone(event.target.value.replace(/\D/g, '').slice(0, 11)); setCode(''); setSendSuccess(false); dispatch(clearError()); }}
                    onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void handleSendCode(); } }}
                    placeholder={i18nService.t('enterpriseAuthPhonePlaceholder')}
                    disabled={isLoading}
                    className={inputClassName}
                  />
                  {sendSuccess && (
                    <div className="absolute right-3 top-1/2 -translate-y-1/2">
                      <CheckCircleIcon className="h-5 w-5 text-green-500" />
                    </div>
                  )}
                </div>
              </div>

              <div className="mt-[24px]">
                <label htmlFor="enterprise-login-code" className="sr-only">
                  {i18nService.t('enterpriseAuthCode')}
                </label>
                <div className="flex gap-[8px]">
                  <input
                    id="enterprise-login-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={code}
                    onChange={event => { setCode(event.target.value.replace(/\D/g, '').slice(0, 4)); dispatch(clearError()); }}
                    placeholder={i18nService.t('enterpriseAuthCodePlaceholder')}
                    disabled={isLoading || !codeSent || sentPhone !== phone}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? 'enterprise-login-error' : undefined}
                    className={`${inputClassName} min-w-0 flex-1`}
                    maxLength={4}
                  />
                  <button
                    type="button"
                    onClick={() => void handleSendCode()}
                    disabled={isLoading || countdown > 0 || !isPhoneValid}
                    style={{
                      backgroundColor: (isLoading || countdown > 0 || !isPhoneValid) ? 'var(--lobster-surface-raised)' : 'var(--lobster-primary-hover)',
                      color: (isLoading || countdown > 0 || !isPhoneValid) ? 'var(--lobster-text-muted)' : '#FFFFFF'
                    }}
                    className="h-[44px] min-w-[100px] shrink-0 px-3 rounded-lg text-[14px] font-medium leading-[20px] hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-all whitespace-nowrap"
                  >
                    {countdown > 0 ? `${countdown}s` : i18nService.t('enterpriseAuthSendCode')}
                  </button>
                </div>
              </div>

                    <div className={`mt-auto ${error ? 'pt-[12px]' : 'pt-[24px]'}`}>
                      {error && <div className="pb-[4px]">{loginError}</div>}
                      {feedbackAndTerms}
                    </div>
                    </div>
              <div className={error ? 'mt-[12px]' : 'mt-[28px]'}>
                <button
                  type="submit"
                  disabled={isLoading || !codeSent || sentPhone !== phone || !isCodeValid}
                  style={{ backgroundColor: 'var(--lobster-primary-hover)' }}
                  className="h-[48px] w-full px-4 rounded-lg hover:opacity-90 text-white text-[16px] leading-[24px] font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {isLoading ? (
                    <>
                      <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                      </svg>
                      <span>{i18nService.t('enterpriseAuthLoggingIn')}</span>
                    </>
                  ) : (
                    <span>{i18nService.t('enterpriseAuthLoginButton')}</span>
                  )}
                </button>
              </div>

                  </form>
                )}
              </div>

              <div
                className="mt-[28px] flex h-[24px] shrink-0 items-center gap-3"
              >
                <div
                  style={{
                    flex: 1,
                    height: '1px',
                    background: 'linear-gradient(90deg, rgba(36, 75, 255, 0) 0%, #244BFF 100%)',
                    zIndex: 2
                  }}
                />
                <p
                  style={{
                    fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                    fontSize: '14px',
                    fontWeight: 600,
                    lineHeight: '24px',
                    letterSpacing: '0.2em',
                    fontVariationSettings: '"opsz" auto',
                    background: 'linear-gradient(90deg, #244BFF 0%, #6D24FF 96%)',
                    WebkitBackgroundClip: 'text',
                    WebkitTextFillColor: 'transparent',
                    backgroundClip: 'text',
                    zIndex: 3,
                    whiteSpace: 'nowrap'
                  }}
                >
                  {i18nService.t('enterpriseAuthWorkspaceTagline')}
                </p>
                <div
                  style={{
                    flex: 1,
                    height: '1px',
                    background: 'linear-gradient(270deg, rgba(36, 75, 255, 0) 0%, #244BFF 100%)',
                    zIndex: 2
                  }}
                />
              </div>
            </div>
            ) : (
              <div className="w-full h-full flex flex-col">
                <div className="mb-6 flex flex-col" style={{ gap: '8px' }}>
                  <h3
                    style={{
                      fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                      fontSize: '24px',
                      fontWeight: 500,
                      lineHeight: '32px',
                      color: 'var(--lobster-foreground)'
                    }}
                  >
                    {i18nService.t('enterpriseAuthSelectEnterprise')}
                  </h3>
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={backToLogin}
                    className="flex items-center gap-1"
                    style={{
                      backgroundColor: 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                      fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                      fontSize: '14px',
                      fontWeight: 400,
                      color: 'var(--login-link, var(--lobster-primary-hover))',
                      padding: 0
                    }}
                  >
                    <ArrowLeftIcon className="h-4 w-4" />
                    <span>{i18nService.t('back')}</span>
                  </button>
                </div>


                <div
                  className="flex-1 overflow-y-auto enterprise-list-scroll"
                  style={{
                    marginRight: '-30px',
                    paddingRight: '30px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '16px',
                    minHeight: 0
                  }}
                >
                  {enterprises.map((enterprise, index) => {
                    const enterpriseKey = `${enterprise.userId}-${enterprise.deptId}-${enterprise.roleId ?? index}`;
                    const isHovered = hoveredKey === enterpriseKey;
                    const isProcessing = isLoading && selectedEnterpriseKey === enterpriseKey;

                    return (
                    <div
                      key={enterpriseKey}
                      className="relative"
                    >
                      <div
                        onClick={() => {
                          if (!isLoading) {
                            void handleSelectEnterprise(enterprise, enterpriseKey);
                          }
                        }}
                        onMouseEnter={() => setHoveredKey(enterpriseKey)}
                        onMouseLeave={() => setHoveredKey(null)}
                        className="enterprise-login-card cursor-pointer transition-all"
                        style={{
                          width: '100%',
                          maxWidth: '460px',
                          height: '98px',
                          borderRadius: '12px',
                          opacity: 1,
                          background: isHovered ? 'var(--login-card-hover, rgba(36, 75, 255, 0.05))' : 'var(--login-panel-surface, #FFFFFF)',
                          border: isHovered
                            ? '2px solid var(--login-link, #244BFF)'
                            : '1px solid var(--login-card-border, #EAEAEA)',
                          padding: '16px 20px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '16px',
                          pointerEvents: isLoading ? 'none' : 'auto'
                        }}
                      >

                        <div
                          style={{
                            width: '56px',
                            height: '56px',
                            borderRadius: '50%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                            overflow: 'hidden'
                          }}
                        >
                          <img
                            src={isHovered ? `${import.meta.env.BASE_URL}user1.svg` : `${import.meta.env.BASE_URL}user0.svg`}
                            alt={enterprise.role}
                            style={{
                              width: '56px',
                              height: '56px',
                              objectFit: 'cover'
                            }}
                          />
                        </div>


                        <div className="flex-1 min-w-0">
                          <div
                            style={{
                              fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                              fontSize: '16px',
                              fontWeight: 500,
                              lineHeight: '24px',
                              color: 'var(--lobster-foreground)'
                            }}
                            className="truncate"
                          >
                            {enterprise.enterpriseName}
                          </div>
                          <div
                            className="enterprise-id"
                            style={{
                              fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                              fontSize: '12px',
                              fontWeight: 400,
                              lineHeight: '16px',
                              color: 'var(--lobster-text-muted)',
                              marginBottom: '4px'
                            }}
                          >
                            ID {enterprise.deptId}
                          </div>
                          <div
                            style={{
                              display: 'inline-block',
                              padding: '2px 10px',
                              borderRadius: '4px',
                              backgroundColor: isHovered ? 'var(--login-role-hover, #D9DFFF)' : 'var(--login-role-surface, #EEEEEE)',
                              fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                              fontSize: '14px',
                              fontWeight: 500,
                              lineHeight: '18px',
                              color: isHovered ? 'var(--login-link, var(--lobster-primary-hover))' : 'var(--login-role-text, #3D3D3D)'
                            }}
                          >
                            {getEnterpriseRoleDisplayLabel(enterprise.roleId, enterprise.role)}
                          </div>
                        </div>


                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            flexShrink: 0
                          }}
                        >

                          <button
                            onClick={(event) => {
                              event.stopPropagation();
                              if (!isLoading) {
                                void handleSelectEnterprise(enterprise, enterpriseKey);
                              }
                            }}
                            disabled={isLoading}
                            style={{
                              width: '96px',
                              height: '40px',
                              borderRadius: '6px',
                              opacity: 1,
                              backgroundColor: isHovered ? 'var(--lobster-primary-hover)' : 'var(--login-panel-surface, #FFFFFF)',
                              color: isHovered ? '#FFFFFF' : 'var(--login-link, var(--lobster-primary-hover))',
                              fontSize: '14px',
                              fontWeight: 500,
                              border: isHovered ? 'none' : '1px solid var(--login-link, #244BFF)',
                              cursor: isLoading ? 'not-allowed' : 'pointer',
                              transition: 'all 0.2s',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0
                            }}
                            onMouseEnter={(event) => {
                              if (!isLoading && !isHovered) {
                                event.currentTarget.style.backgroundColor = 'var(--login-card-hover, #F5F7FF)';
                              }
                            }}
                            onMouseLeave={(event) => {
                              if (!isHovered) {
                                event.currentTarget.style.backgroundColor = 'var(--login-panel-surface, #FFFFFF)';
                              }
                            }}
                          >
                            {isProcessing ? (
                              <>
                                <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                                </svg>
                                <span>{i18nService.t('enterpriseAuthEnteringEnterprise')}</span>
                              </>
                            ) : (
                              <span>{i18nService.t('enterpriseAuthEnterEnterprise')}</span>
                            )}
                          </button>


                          <svg
                            width="20"
                            height="20"
                            viewBox="0 0 16 16"
                            fill="none"
                            xmlns="http://www.w3.org/2000/svg"
                          >
                            <path
                              d="M6 12L10 8L6 4"
                              stroke={isHovered ? 'var(--login-link, var(--lobster-primary-hover))' : 'var(--login-role-text, #808183)'}
                              strokeWidth="1.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </div>
                      </div>
                    </div>
                    );
                  })}
                </div>

                {error && (
                  <div id="enterprise-login-error" role="alert" className="mt-4 flex items-center gap-2 p-3 rounded-xl bg-red-50 border border-red-200 dark:bg-red-950/30 dark:border-red-900">
                    <ExclamationCircleIcon className="h-5 w-5 text-red-500 shrink-0" />
                    <span className="text-sm text-red-600 dark:text-red-400">{error}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <DocumentModal isOpen={document !== null} onClose={() => setDocument(null)} title={document ? i18nService.t(document.title) : ''} documentPath={document?.path ?? ''} />
    </div>
  );
}
