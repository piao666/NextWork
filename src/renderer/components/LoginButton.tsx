import React, {
  useEffect,
  useRef,
  useState,
} from 'react';
import { useSelector } from 'react-redux';

import logoutIconUrl from '../assets/icons/logout.svg';
import rechargeIconUrl from '../assets/icons/recharge.svg';
import { authService } from '../services/auth';
import { i18nService } from '../services/i18n';
// 2026-10-26：账号菜单原先有 5 个入口跳网易门户（积分明细 / 用量概览 / 套餐升级 / 邀请 /
// 积分活动，全是 c.youdao.com 的 lobsterai 站点）。用户拍板：我们没有积分明细、没有邀请、
// 也没有网易的那些页面，一律删掉；「买 / 升级 / 充值」只留自有充值页这一个出口。
// 2026-11-04：积分区 UI（CreditItemRow / 积分展开 / AccountPlanAction 套餐展示）与
// 签到 / StartupCredit 活动入口一并删除——数据源 GetProfileSummary 与活动接口后端
// 均不存在，菜单只剩账户信息 + 充值 + 退出。
import { openOwnRechargePage } from '../services/recharge';
import { RootState } from '../store';
import UserAvatarIcon from './icons/UserAvatarIcon';

const writeAccountMenuRendererLog = (
  level: 'debug' | 'warn',
  message: string,
): void => {
  try {
    window.electron?.log?.fromRenderer?.(level, 'LoginButton', message);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.debug(`[LoginButton] renderer log unavailable: ${errorMessage}`);
  }
};

interface AccountMenuActionProps {
  icon: React.ReactNode;
  label: string;
  onClick: () => void | Promise<void>;
  danger?: boolean;
  title?: string;
  trailing?: React.ReactNode;
}

const AccountMenuAction: React.FC<AccountMenuActionProps> = ({
  icon,
  label,
  onClick,
  danger = false,
  title,
  trailing,
}) => (
  <button
    type="button"
    title={title}
    onClick={() => void onClick()}
    className={`w-full px-4 py-2 text-left text-sm hover:bg-surface-raised transition-colors cursor-pointer flex items-center gap-2 ${
      danger ? 'text-red-500' : 'text-foreground'
    }`}
  >
    {icon}
    <span className="min-w-0 flex-1 truncate">{label}</span>
    {trailing}
  </button>
);

const PortalMenuIcon: React.FC<{ src: string; darkInvert?: boolean }> = ({
  src,
  darkInvert = false,
}) => (
  <img
    src={src}
    alt=""
    className={`h-4 w-4 shrink-0 ${darkInvert ? 'dark:invert' : ''}`}
    aria-hidden="true"
  />
);

interface UserMenuProps {
  onClose: () => void;
}

const UserMenu: React.FC<UserMenuProps> = ({
  onClose,
}) => {
  const user = useSelector((state: RootState) => state.auth.user);

  const handleLogout = async () => {
    await authService.logout();
    onClose();
  };

  const handleRecharge = async () => {
    // 购买出口收口到 services/recharge.ts（左下角那套自有充值页）。
    const message = 'opening own recharge page from account menu';
    console.debug(`[LoginButton] ${message}`);
    writeAccountMenuRendererLog('debug', message);
    await openOwnRechargePage('account_menu');
    onClose();
  };

  const phoneSuffix = user?.phone ? user.phone.slice(-4) : '';

  return (
    <div className="absolute bottom-full left-[-0.5rem] z-50 mb-1 max-h-[calc(100vh-4rem)] w-[14.5rem] overflow-x-hidden overflow-y-auto rounded-xl border border-border bg-surface shadow-popover popover-enter">
      {/* Account info */}
      <div className="border-b border-border px-4 py-3">
        <div className="truncate text-sm font-medium text-foreground">
          {user?.nickname || phoneSuffix}
        </div>
        {phoneSuffix && (
          <div className="mt-0.5 text-xs text-secondary">
            ****{phoneSuffix}
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="py-1">
        {/* 2026-11-04：积分重置活动奖励入口已删（credits-reset-campaign 后端无路由，
            profile-summary 数据源同样已摘）。 */}
        <AccountMenuAction
          icon={<PortalMenuIcon src={rechargeIconUrl} darkInvert />}
          label={i18nService.t('authGoRecharge')}
          onClick={handleRecharge}
        />
        <AccountMenuAction
          icon={<PortalMenuIcon src={logoutIconUrl} darkInvert />}
          label={i18nService.t('authLogout')}
          onClick={handleLogout}
          danger
        />
      </div>
    </div>
  );
};

interface LoginButtonProps {
  onLoginClick?: () => void;
  loggedOutVariant?: 'default' | 'sidebarPromo';
}

const LoginButton: React.FC<LoginButtonProps> = ({
  onLoginClick,
  loggedOutVariant = 'default',
}) => {
  const {
    isLoggedIn: isPortalLoggedIn,
    isLoading: isPortalLoading,
    user,
  } = useSelector((state: RootState) => state.auth);
  const {
    isLoggedIn: isCustomLoggedIn,
    isLoading: isCustomLoading,
    userInfo,
  } = useSelector((state: RootState) => state.login);
  const isLoggedIn = isPortalLoggedIn || isCustomLoggedIn;
  const isLoading = isPortalLoading || isCustomLoading;
  const [showMenu, setShowMenu] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const useSidebarPromoLogin = !isLoggedIn && loggedOutVariant === 'sidebarPromo';
  const displayAvatar = userInfo?.avatar || user?.avatarUrl;
  const displayName = userInfo?.nickname
    || userInfo?.userName
    || user?.nickname
    || (userInfo?.phone ? `****${userInfo.phone.slice(-4)}` : '');

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setShowMenu(false);
      }
    };
    if (showMenu) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showMenu]);

  // 2026-11-04：原登录/登出切换时还负责清「签到快照 + StartupCredit 入口」的预载
  // 竞态（menuOpenRequestRef / mountedRef / authAccountScopeRef 那套），活动体系删除
  // 后菜单打开不再有异步预载，直接收起即可。
  useEffect(() => {
    if (isLoggedIn) return;
    setShowMenu(false);
  }, [isLoggedIn]);

  if (isLoading) {
    return null;
  }

  const handleClick = () => {
    if (isLoggedIn) {
      setShowMenu((prev) => !prev);
      return;
    }
    if (onLoginClick) {
      onLoginClick();
      return;
    }
    const loginVariant = useSidebarPromoLogin ? 'sidebar_promo' : 'default';
    writeAccountMenuRendererLog('debug', `login requested variant=${loginVariant}`);
    void authService.login().catch((error) => {
      writeAccountMenuRendererLog('warn', `login request failed variant=${loginVariant}`);
      throw error;
    });
  };

  // claimFinalReward / closeFinalReward / CreditsFinalRewardModal 已于 2026-11-04 删除：
  // credits-reset-campaign 后端无路由，原调用必然失败。弹窗数据来自 profileSummary
  //（同为已删接口），正常登录态下不再出现。

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={handleClick}
        className={
          useSidebarPromoLogin
            ? 'sidebar-login-rainbow inline-flex h-7 w-[5.75rem] shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-md px-2.5 text-[13px] font-medium leading-none transition-[filter,transform]'
            : 'inline-flex h-7 items-center justify-start gap-2 rounded-md px-1.5 text-sm font-normal text-foreground/80 transition-colors hover:bg-surface-raised cursor-pointer'
        }
      >
        {isLoggedIn ? (
          <>
            {displayAvatar ? (
              <img src={displayAvatar} alt="" className="h-4 w-4 rounded-full" />
            ) : (
              <UserAvatarIcon className="h-4 w-4 shrink-0" />
            )}
            <span className="max-w-[80px] truncate">
              {displayName || i18nService.t('login')}
            </span>
          </>
        ) : (
          useSidebarPromoLogin ? (
            i18nService.t('sidebarLoginNow')
          ) : (
            <>
              <UserAvatarIcon className="h-4 w-4 shrink-0" />
              {i18nService.t('login')}
            </>
          )
        )}
      </button>
      {showMenu && isLoggedIn && (
        <UserMenu onClose={() => setShowMenu(false)} />
      )}
    </div>
  );
};

export default LoginButton;
