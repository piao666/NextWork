import { ArrowLeftIcon, CheckCircleIcon,ExclamationCircleIcon } from '@heroicons/react/24/solid';
import React, { useCallback, useEffect, useRef,useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { authService } from '../../services/auth';
import { getEnterpriseRegisterUrl } from '../../services/endpoints';
import { RootState } from '../../store';
import { clearError, EnterpriseIdentity,loginFailure, loginSuccess, setCountdown, setLoading } from '../../store/slices/loginSlice';
import { getEnterpriseRoleDisplayLabel } from '../../utils/enterpriseRole';
import DocumentModal from './DocumentModal';

interface LoginViewProps {
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onBack: () => void;
  onLoginSuccess?: () => void;
}

const LoginView: React.FC<LoginViewProps> = ({
  isSidebarCollapsed: _isSidebarCollapsed,
  onToggleSidebar: _onToggleSidebar,
  onBack: _onBack,
  onLoginSuccess,
}) => {
  const dispatch = useDispatch();
  const { isLoading, error, countdown } = useSelector((state: RootState) => state.login);

  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [sendSuccess, setSendSuccess] = useState(false);
  const [agreedToTerms, setAgreedToTerms] = useState(true);
  const [showDocumentModal, setShowDocumentModal] = useState(false);
  const [documentType, setDocumentType] = useState<'user-agreement' | 'privacy-policy'>('user-agreement');
  const phoneInputRef = useRef<HTMLInputElement>(null);
  
  // 多企业选择相关状态
  const [viewMode, setViewMode] = useState<'login' | 'selectEnterprise'>('login');
  const [enterprises, setEnterprises] = useState<EnterpriseIdentity[]>([]);
  const [preLoginToken, setPreLoginToken] = useState<string>('');
  const [selectedDeptId, setSelectedDeptId] = useState<number | null>(null);
  const [selectedRoleId, setSelectedRoleId] = useState<number | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  useEffect(() => {
    phoneInputRef.current?.focus();
  }, []);

  useEffect(() => {
    return () => {
      authService.clearCountdown();
      dispatch(setCountdown(0));
    };
  }, [dispatch]);

  const handleSendCode = useCallback(async () => {
    if (!authService.isValidPhone(phone)) {
      dispatch(loginFailure('请输入正确的手机号'));
      return;
    }

    dispatch(setLoading(true));
    dispatch(clearError());

    try {
      const response = await authService.sendCode(phone);

      if (response.success) {
        setCodeSent(true);
        setSendSuccess(true);
        dispatch(setLoading(false));
        authService.startCountdown((count) => {
          dispatch(setCountdown(count));
        });
        setTimeout(() => setSendSuccess(false), 2000);
      } else {
        dispatch(loginFailure(response.message || '发送验证码失败，请重试'));
      }
    } catch (error) {
      console.error('[LoginView] Send code error:', error);
      dispatch(loginFailure(error instanceof Error ? error.message : '发送验证码失败，请重试'));
    }
  }, [phone, dispatch]);

  const handleLogin = useCallback(async () => {
    console.log('[LoginView] handleLogin called', { phone, code, codeSent });
    
    if (!authService.isValidPhone(phone)) {
      console.log('[LoginView] Invalid phone');
      dispatch(loginFailure('请输入正确的手机号'));
      return;
    }

    if (!/^\d{4}$/.test(code)) {
      console.log('[LoginView] Invalid code:', code);
      dispatch(loginFailure('请输入4位数字验证码'));
      return;
    }

    if (!agreedToTerms) {
      console.log('[LoginView] Terms not agreed');
      dispatch(loginFailure('请勾选用户协议/隐私协议'));
      return;
    }

    console.log('[LoginView] Starting login...');
    dispatch(setLoading(true));
    dispatch(clearError());

    try {
      // 🔥 使用多企业登录接口
      const response = await authService.smsLoginMultiEnterprise(phone, code);
      console.log('[LoginView] Login response:', response);

      if (response.success) {
        if (response.nextAction === 'select_enterprise') {
          // 🔥 需要选择企业 - 切换到企业选择视图
          console.log('[LoginView] 需要选择企业');
          dispatch(setLoading(false));
          setPreLoginToken(response.preLoginToken!);
          setEnterprises(response.enterprises!);
          setViewMode('selectEnterprise');
        } else {
          // 🔥 直接登录成功（单企业）
          console.log('[LoginView] Login success, dispatching...');
          console.log('[LoginView] Token:', response.user?.token);
          dispatch(loginSuccess(response.user!));

          // 登录成功立即进对话界面，不等引擎/模型加载（模型同步放后台异步执行，
          // 失败有降级路径，不再让登录页卡在网关重启上）
          onLoginSuccess?.();
          // 账号收敛：等登录态落盘后按新账号重拉会话列表。登出时列表已被清空，
          // 不在这里重拉的话切账号后侧边栏一直是空的（只走门户 OAuth 的老路径会漏）。
          void authService.completeAccountSwitch(response.user!);
          void authService.triggerModelLoad().catch((error) => {
            console.warn('[LoginView] Background model load failed (non-blocking):', error);
          });
        }
      } else {
        console.log('[LoginView] Login failed:', response.message);
        dispatch(loginFailure(response.message || '登录失败，请重试'));
      }
    } catch (error) {
      console.error('[LoginView] Login error:', error);
      dispatch(loginFailure(error instanceof Error ? error.message : '登录失败，请重试'));
    }
  }, [phone, code, codeSent, agreedToTerms, dispatch, onLoginSuccess]);

  const handlePhoneChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value.replace(/\D/g, '').slice(0, 11);
    setPhone(value);
    dispatch(clearError());
  }, [dispatch]);

  const handleCodeChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value.replace(/\D/g, '').slice(0, 4);
    setCode(value);
    dispatch(clearError());
  }, [dispatch]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent, action: 'send' | 'login') => {
    if (e.key === 'Enter') {
      if (action === 'send' && !codeSent) {
        void handleSendCode();
      } else if (action === 'login' && codeSent) {
        void handleLogin();
      }
    }
  }, [handleSendCode, handleLogin, codeSent]);

  // 处理企业选择确认
  const handleEnterpriseConfirm = useCallback(async (deptId?: number, roleId?: number) => {
    // 使用传入的 deptId 或当前 selectedDeptId
    const targetDeptId = deptId ?? selectedDeptId;
    if (!targetDeptId) return;
    
    console.log('[LoginView] Enterprise confirmed:', targetDeptId);
    dispatch(setLoading(true));
    dispatch(clearError());

    try {
      // 找到选中的企业信息
      const selectedEnterprise = enterprises.find(e => (
        e.deptId === targetDeptId && (roleId == null || e.roleId === roleId)
      )) ?? enterprises.find(e => e.deptId === targetDeptId);
      
      // 调用确认接口
      const response = await authService.confirmEnterpriseSelection(
        preLoginToken,
        targetDeptId
      );

      if (response.success && response.user) {
        console.log('[LoginView] Enterprise selection confirmed');
        console.log('[LoginView] Response user before supplement:', JSON.stringify(response.user));
        console.log('[LoginView] Selected enterprise:', JSON.stringify(selectedEnterprise));
        
        // 补充企业信息到用户对象
        if (selectedEnterprise) {
          response.user.phone = phone; // 使用登录时的手机号
          response.user.nickname = selectedEnterprise.nickname;
          response.user.userName = selectedEnterprise.nickname;
          response.user.enterpriseName = selectedEnterprise.enterpriseName;
          response.user.role = getEnterpriseRoleDisplayLabel(selectedEnterprise.roleId, selectedEnterprise.role);
          response.user.roleId = selectedEnterprise.roleId;
          
          console.log('[LoginView] Response user after supplement:', JSON.stringify(response.user));
          
          // 补充完整后落盘并收敛账号视图（写配置 + 按新账号重拉会话列表）
          void authService.completeAccountSwitch(response.user);
          console.log('[LoginView] 完整用户信息已保存:', response.user);
        }
        
        dispatch(loginSuccess(response.user));

        console.log('[LoginView] Token:', response.user?.token);

        // 🔥 初始化 WebSocket 连接（企业选择确认后立即连接）
        console.log('[LoginView] ✅ Initializing WebSocket connection after enterprise selection...');
        const { websocketService } = await import('../../services/websocket');
        websocketService.disconnect(); // 先断开旧连接（如果存在）
        websocketService.connect(response.user.token!);

        // 登录成功立即进对话界面；模型加载放后台异步执行，不再让登录页等网关重启
        onLoginSuccess?.();
        void authService.triggerModelLoad().catch((error) => {
          console.warn('[LoginView] Background model load failed (non-blocking):', error);
        });
      } else {
        console.log('[LoginView] Enterprise selection failed:', response.message);
        
        // 检查是否是 token 过期错误
        const needRelogin = (response as any).needRelogin;
        if (needRelogin) {
          // Token 过期，显示 Toast 提示并返回登录页
          window.dispatchEvent(new CustomEvent('app:showToast', { 
            detail: '身份认证已过期，请重新登录' 
          }));
          
          // 重置状态，回到登录页面
          setViewMode('login');
          setPhone('');
          setCode('');
          setPreLoginToken('');
          setEnterprises([]);
          setSelectedDeptId(null);
          setSelectedRoleId(null);
          dispatch(clearError());
        } else {
          // 其他错误，正常显示错误信息
          dispatch(loginFailure(response.message || '确认失败，请重试'));
        }
      }
    } catch (error) {
      console.error('[LoginView] Enterprise selection error:', error);
      dispatch(loginFailure(error instanceof Error ? error.message : '确认失败，请重试'));
    } finally {
      dispatch(setLoading(false));
    }
  }, [selectedDeptId, preLoginToken, phone, enterprises, dispatch, onLoginSuccess]);

  const isPhoneValid = authService.isValidPhone(phone);
  const isCodeValid = /^\d{4}$/.test(code);

  // 从企业选择返回登录表单
  const handleBackToLogin = useCallback(() => {
    setViewMode('login');
    setPreLoginToken('');
    setEnterprises([]);
    setSelectedDeptId(null);
    setSelectedRoleId(null);
    setHoveredKey(null);
    dispatch(clearError());
  }, [dispatch]);

  return (
    // z-[200] keeps the login view above every in-app overlay (onboarding
    // spotlight, permission modals, engine overlays) — nothing may cover login.
    <div className="fixed inset-0 z-[200] overflow-hidden">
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
            className="flex flex-col relative overflow-hidden"
            style={{ width: viewMode === 'selectEnterprise' ? '360px' : '480px', height: '540px', transition: 'width 0.3s ease' }}
          >
            <div style={{ padding: '48px 40px 0 40px' }}>
              <div className="mb-8">
                <img
                  src={`${import.meta.env.BASE_URL}secondaryhomeicon-white.png`}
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
                  企业级AI工作台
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
                  本地安全、数据不外泄
                </p>
              </div>
            </div>

            <div 
              className="relative mt-auto flex items-end justify-center" 
              style={{ 
                height: '326px', 
                paddingBottom: viewMode === 'selectEnterprise' ? '80px' : '30px',
                transition: 'padding-bottom 0.3s ease'
              }}
            >
              <img
                src={`${import.meta.env.BASE_URL}loginbottom.png`}
                alt="Lobster"
                style={{ 
                  width: viewMode === 'selectEnterprise' ? '300px' : '424px', 
                  height: viewMode === 'selectEnterprise' ? '227px' : '320px', 
                  marginBottom: 12, 
                  display: 'block',
                  transition: 'width 0.3s ease, height 0.3s ease'
                }}
                draggable={false}
              />
            </div>
          </div>

          <div 
            className="flex flex-col bg-gradient-to-br from-surface-raised/30 to-surface border-l border-border-subtle"
            style={{ 
              width: viewMode === 'selectEnterprise' ? '540px' : '420px', 
              height: '540px', 
              padding: '48px 40px',
              transition: 'width 0.3s ease'
            }}
          >
            {viewMode === 'login' ? (
              // 登录表单视图
              <div className="w-full space-y-5">
              <div className="mb-8">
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
                  欢迎登录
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
                    marginTop: '8px'
                  }}
                >
                  <span>还没有账号？</span>
                  <a
                    href="#"
                    onClick={(e) => {
                      e.preventDefault();
                      // 🔥 临时修改：强制走测试环境（用于测试打包）
                      window.electron.shell.openExternal(getEnterpriseRegisterUrl());
                    }}
                    style={{
                      color: 'var(--lobster-primary-hover)',
                      textDecoration: 'none',
                      marginLeft: '4px',
                      cursor: 'pointer'
                    }}
                  >
                    企业注册
                  </a>
                </p>
              </div>

              <div className="space-y-2">
                <label className="block text-sm font-medium text-secondary">
                  手机号
                </label>
                <div className="relative">
                  <input
                    ref={phoneInputRef}
                    type="tel"
                    value={phone}
                    onChange={handlePhoneChange}
                    onKeyDown={(e) => handleKeyDown(e, 'send')}
                    placeholder="请输入手机号"
                    disabled={isLoading}
                    className="w-full px-4 py-3 rounded-xl bg-surface border border-border text-foreground text-sm placeholder-muted focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary disabled:opacity-50 transition-colors"
                  />
                  {sendSuccess && (
                    <div className="absolute right-3 top-1/2 -translate-y-1/2">
                      <CheckCircleIcon className="h-5 w-5 text-green-500" />
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-sm font-medium text-secondary">
                  验证码
                </label>
                <div className="flex gap-3">
                  <input
                    type="text"
                    inputMode="numeric"
                    value={code}
                    onChange={handleCodeChange}
                    onKeyDown={(e) => handleKeyDown(e, 'login')}
                    placeholder="请输入验证码"
                    disabled={isLoading || !codeSent}
                    className="flex-1 px-4 py-3 rounded-xl bg-surface border border-border text-foreground text-sm placeholder-muted focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary disabled:opacity-50 disabled:bg-surface-raised transition-colors"
                    maxLength={4}
                  />
                  <button
                    onClick={handleSendCode}
                    disabled={isLoading || countdown > 0 || !isPhoneValid}
                    style={{
                      backgroundColor: (isLoading || countdown > 0 || !isPhoneValid) ? 'var(--lobster-surface-raised)' : 'var(--lobster-primary-hover)',
                      color: (isLoading || countdown > 0 || !isPhoneValid) ? 'var(--lobster-text-muted)' : '#FFFFFF'
                    }}
                    className="px-4 py-3 rounded-xl text-sm font-medium hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-all whitespace-nowrap"
                  >
                    {countdown > 0 ? `${countdown}s` : '获取验证码'}
                  </button>
                </div>
              </div>

              {error && (
                <div className="flex items-center gap-2 p-2 rounded-xl bg-red-50 border border-red-200">
                  <ExclamationCircleIcon className="h-4 w-4 text-red-500 shrink-0" />
                  <span className="text-xs text-red-600 truncate">{error}</span>
                </div>
              )}

              <div 
                className="items-start"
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
                  type="checkbox" 
                  className="mt-[1px] w-4 h-4 shrink-0" 
                  checked={agreedToTerms}
                  onChange={(e) => {
                    setAgreedToTerms(e.target.checked);
                    if (e.target.checked) {
                      dispatch(clearError());
                    }
                  }}
                />
                <span className="block pt-[1px]">
                  <span style={{ color: 'var(--lobster-foreground)' }}>您已阅读并同意 </span>
                  <a 
                    href="#" 
                    style={{ color: 'var(--lobster-primary-hover)', textDecoration: 'none', cursor: 'pointer' }}
                    onClick={(e) => {
                      e.preventDefault();
                      setDocumentType('user-agreement');
                      setShowDocumentModal(true);
                    }}
                  >
                    《用户协议》
                  </a>
                  <span style={{ color: 'var(--lobster-foreground)' }}> 和 </span>
                  <a 
                    href="#" 
                    style={{ color: 'var(--lobster-primary-hover)', textDecoration: 'none', cursor: 'pointer' }}
                    onClick={(e) => {
                      e.preventDefault();
                      setDocumentType('privacy-policy');
                      setShowDocumentModal(true);
                    }}
                  >
                    《隐私政策》
                  </a>
                </span>
              </div>

              <div className="pt-2">
                <button
                  onClick={handleLogin}
                  disabled={isLoading || !codeSent || !isCodeValid}
                  style={{ backgroundColor: 'var(--lobster-primary-hover)' }}
                  className="w-full py-3 px-4 rounded-xl hover:opacity-90 text-white text-base font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {isLoading ? (
                    <>
                      <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                      </svg>
                      <span>登录中...</span>
                    </>
                  ) : (
                    <span>登 录</span>
                  )}
                </button>
              </div>

              <div 
                className="flex items-center gap-3"
                style={{ paddingTop: '8px' }}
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
                  让企业AI化从焦虑变为机遇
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
              // 企业选择视图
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
                    选择要登录的企业
                  </h3>
                  <button
                    onClick={handleBackToLogin}
                    className="flex items-center gap-1"
                    style={{
                      backgroundColor: 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                      fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                      fontSize: '14px',
                      fontWeight: 400,
                      color: 'var(--lobster-primary-hover)',
                      padding: 0
                    }}
                  >
                    <ArrowLeftIcon className="h-4 w-4" />
                    <span>返回</span>
                  </button>
                </div>

                {/* 企业列表 - 支持滚动，撑满剩余空间 */}
                <div 
                  className="flex-1 overflow-y-auto enterprise-list-scroll"
                  style={{
                    marginRight: '-30px', // 向右扩展 30px，让滚动条更靠右
                    paddingRight: '30px', // 恢复内容区域的正常位置
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '16px',
                    minHeight: 0 // 允许 flex-1 正常工作
                  }}
                >
                  {enterprises.map((enterprise, index) => {
                    const enterpriseKey = `${enterprise.userId}-${enterprise.deptId}-${enterprise.roleId ?? index}`;
                    const isHovered = hoveredKey === enterpriseKey;
                    const isProcessing = isLoading && selectedDeptId === enterprise.deptId && selectedRoleId === enterprise.roleId;
                    
                    return (
                    <div
                      key={enterpriseKey}
                      className="relative"
                    >
                      <div
                        onClick={() => {
                          if (!isLoading) {
                            setSelectedDeptId(enterprise.deptId);
                            setSelectedRoleId(enterprise.roleId ?? null);
                            handleEnterpriseConfirm(enterprise.deptId, enterprise.roleId);
                          }
                        }}
                        onMouseEnter={() => setHoveredKey(enterpriseKey)}
                        onMouseLeave={() => setHoveredKey(null)}
                        className="cursor-pointer transition-all"
                        style={{
                          width: '100%',
                          maxWidth: '460px',
                          height: '98px', // 高度减少 2px
                          borderRadius: '12px',
                          opacity: 1,
                          background: isHovered ? 'rgba(36, 75, 255, 0.05)' : '#FFFFFF',
                          border: isHovered 
                            ? '2px solid #244BFF' 
                            : '1px solid #EAEAEA',
                          padding: '16px 20px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '16px',
                          pointerEvents: isLoading ? 'none' : 'auto'
                        }}
                      >
                        {/* 企业图标 - 统一使用 user 头像 */}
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

                        {/* 企业信息 */}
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
                              backgroundColor: isHovered ? '#D9DFFF' : '#EEEEEE',
                              fontFamily: 'PingFang SC, -apple-system, BlinkMacSystemFont, sans-serif',
                              fontSize: '14px',
                              fontWeight: 500,
                              lineHeight: '18px',
                              color: isHovered ? 'var(--lobster-primary-hover)' : '#3D3D3D'
                            }}
                          >
                            {getEnterpriseRoleDisplayLabel(enterprise.roleId, enterprise.role)}
                          </div>
                        </div>

                        {/* 进入按钮和箭头容器 */}
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            flexShrink: 0
                          }}
                        >
                          {/* 进入按钮 - 根据卡片悬停状态切换样式 */}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!isLoading) {
                                setSelectedDeptId(enterprise.deptId);
                                setSelectedRoleId(enterprise.roleId ?? null);
                                handleEnterpriseConfirm(enterprise.deptId, enterprise.roleId);
                              }
                            }}
                            disabled={isLoading}
                            style={{
                              width: '96px',
                              height: '40px',
                              borderRadius: '6px',
                              opacity: 1,
                              backgroundColor: isHovered ? 'var(--lobster-primary-hover)' : '#FFFFFF',
                              color: isHovered ? '#FFFFFF' : 'var(--lobster-primary-hover)',
                              fontSize: '14px',
                              fontWeight: 500,
                              border: isHovered ? 'none' : '1px solid #244BFF',
                              cursor: isLoading ? 'not-allowed' : 'pointer',
                              transition: 'all 0.2s',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0
                            }}
                            onMouseEnter={(e) => {
                              if (!isLoading && !isHovered) {
                                e.currentTarget.style.backgroundColor = '#F5F7FF';
                              }
                            }}
                            onMouseLeave={(e) => {
                              if (!isHovered) {
                                e.currentTarget.style.backgroundColor = '#FFFFFF';
                              }
                            }}
                          >
                            {isProcessing ? (
                              <>
                                <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                                </svg>
                                <span>进入中</span>
                              </>
                            ) : (
                              <span>进入企业</span>
                            )}
                          </button>

                          {/* 箭头图标 - 在按钮旁边 */}
                          <svg 
                            width="20" 
                            height="20" 
                            viewBox="0 0 16 16" 
                            fill="none" 
                            xmlns="http://www.w3.org/2000/svg"
                          >
                            <path 
                              d="M6 12L10 8L6 4" 
                              stroke={isHovered ? 'var(--lobster-primary-hover)' : '#808183'} 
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
                  <div className="mt-4 flex items-center gap-2 p-3 rounded-xl bg-red-50 border border-red-200">
                    <ExclamationCircleIcon className="h-5 w-5 text-red-500 shrink-0" />
                    <span className="text-sm text-red-600">{error}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <DocumentModal
        isOpen={showDocumentModal}
        onClose={() => setShowDocumentModal(false)}
        title={documentType === 'user-agreement' ? '用户协议' : '隐私政策'}
        documentPath={documentType === 'user-agreement' ? '/UserAgreement.md' : '/PrivacyPolicy.md'}
      />
    </div>
  );
};

export default LoginView;
