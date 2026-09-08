import React, { useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { RootState } from '../../store';
import { logout } from '../../store/slices/loginSlice';
import { authService } from '../../services/auth';
import { i18nService } from '../../services/i18n';
import { ArrowLeftIcon, ArrowRightOnRectangleIcon, UserCircleIcon } from '@heroicons/react/24/outline';

interface LoginStatusProps {
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onBack: () => void;
}

const LoginStatus: React.FC<LoginStatusProps> = ({
  isSidebarCollapsed,
  onToggleSidebar: _onToggleSidebar,
  onBack,
}) => {
  const dispatch = useDispatch();
  const { userInfo } = useSelector((state: RootState) => state.login);

  const handleLogout = useCallback(async () => {
    await authService.logout();
    dispatch(logout());
  }, [dispatch]);

  return (
    <div className={`h-full flex flex-col transition-all duration-200 ${isSidebarCollapsed ? 'pl-1.5' : ''}`}>
      {/* 顶部导航 */}
      <div className="shrink-0 flex items-center gap-3 px-4 py-3 border-b border-border">
        <button
          onClick={onBack}
          className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-secondary hover:bg-surface-raised transition-colors"
          aria-label={i18nService.t('back')}
        >
          <ArrowLeftIcon className="h-5 w-5" />
        </button>
        <h1 className="text-base font-semibold text-foreground">
          {i18nService.t('account')}
        </h1>
      </div>

      {/* 用户信息 */}
      <div className="flex-1 flex items-center justify-center px-6">
        <div className="w-full max-w-sm space-y-6">
          {/* 头像和名称 */}
          <div className="flex flex-col items-center space-y-4">
            {userInfo?.avatar ? (
              <img
                src={userInfo.avatar}
                alt={userInfo.nickname || userInfo.phone}
                className="w-20 h-20 rounded-full object-cover border-2 border-primary"
              />
            ) : (
              <div className="w-20 h-20 rounded-full bg-primary/20 flex items-center justify-center">
                <UserCircleIcon className="w-12 h-12 text-primary" />
              </div>
            )}
            <div className="text-center">
              <h2 className="text-xl font-semibold text-foreground">
                {userInfo?.nickname || i18nService.t('user')}
              </h2>
              <p className="text-sm text-secondary mt-1">
                {userInfo?.phone ? `${userInfo.phone.slice(0, 3)}****${userInfo.phone.slice(-4)}` : ''}
              </p>
            </div>
          </div>

          {/* 账户信息卡片 */}
          <div className="space-y-3 p-4 rounded-xl bg-surface border border-border">
            <div className="flex justify-between items-center py-2">
              <span className="text-sm text-secondary">
                {i18nService.t('phoneNumber')}
              </span>
              <span className="text-sm font-medium text-foreground">
                {userInfo?.phone || '-'}
              </span>
            </div>
            <div className="flex justify-between items-center py-2 border-t border-border">
              <span className="text-sm text-secondary">
                {i18nService.t('userId')}
              </span>
              <span className="text-sm font-medium text-foreground">
                {userInfo?.id || '-'}
              </span>
            </div>
          </div>

          {/* 登出按钮 */}
          <button
            onClick={handleLogout}
            className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl border border-border text-secondary hover:bg-surface-raised transition-colors"
          >
            <ArrowRightOnRectangleIcon className="h-5 w-5" />
            <span className="font-medium">{i18nService.t('logout')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default LoginStatus;
