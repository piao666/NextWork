import { forwardRef } from 'react';

import { i18nService } from '../services/i18n';
import type { UserInfo } from '../store/slices/loginSlice';
import CopyButton from './common/CopyButton';
import { WebpLogo } from './EnterpriseLogo';

interface PostpaidUserMenuProps {
  userInfo: UserInfo;
  logoUrl?: string | null;
  position: { left: number; bottom: number };
  isLoggingOut: boolean;
  onLogout: () => void;
}

const PostpaidUserMenu = forwardRef<HTMLDivElement, PostpaidUserMenuProps>(function PostpaidUserMenu({
  userInfo,
  logoUrl,
  position,
  isLoggingOut,
  onLogout,
}, ref) {
  const userName = userInfo.userName || userInfo.nickname || userInfo.username || i18nService.t('user');

  return (
    <div
      ref={ref}
      className="postpaid-user-menu fixed z-50 box-border flex h-[240px] w-[320px] flex-col gap-6 rounded-2xl border-[0.5px] border-[#EBEBEB] bg-white p-5 text-black shadow-[0px_4px_12px_0px_rgba(0,0,0,0.08)]"
      style={{ left: position.left, bottom: position.bottom }}
    >
      <div className="flex h-10 shrink-0 items-start gap-2">
        <WebpLogo
          iconUrl={logoUrl}
          className="rounded-full"
          style={{ width: 40, height: 40, objectFit: 'cover' }}
        />
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex h-[18px] items-center justify-between gap-2">
            <span className="min-w-0 truncate text-[16px] font-semibold leading-[18px] text-black" title={userName}>
              {userName}
            </span>
            {userInfo.role && (
              <span
                className="max-w-[55%] shrink-0 truncate rounded bg-[#F5F6F7] px-2 py-[3px] text-[12px] font-[500] leading-4 text-[#6B6B6B]"
                title={userInfo.role}
              >
                {userInfo.role}
              </span>
            )}
          </div>
          <div className="mt-2 h-3 truncate text-[13px] font-[400] leading-3 text-[#585858]">
            {userInfo.phone || userInfo.username}
          </div>
        </div>
      </div>
      <div className="flex min-h-[70px] shrink-0 flex-col">
        <div className="mb-2.5 h-[18px] text-[13px] font-[400] leading-[18px] text-[#868686]">
          {i18nService.t('enterpriseProfileInfo')}
        </div>
        {userInfo.enterpriseName && (
          <div className="h-[18px] truncate text-[15px] font-semibold leading-[18px] text-black" title={userInfo.enterpriseName}>
            {userInfo.enterpriseName}
          </div>
        )}
        {userInfo.deptId && (
          <div className="mt-0.5 flex h-[22px] items-center justify-between gap-2 text-[13px] font-[400] leading-[22px] text-black">
            <span className="min-w-0 truncate" title={userInfo.deptId}>
              {i18nService.t('enterpriseProfileId').replace('{id}', userInfo.deptId)}
            </span>
            <CopyButton
              value={userInfo.deptId}
              className="shrink-0"
              ariaLabel={i18nService.t('enterpriseProfileCopyId')}
              hoverTooltipText={i18nService.t('enterpriseProfileCopyIdTooltip')}
              tooltipText={i18nService.t('copySucceeded')}
              tooltipClassName="rounded bg-[#2B2B2B] px-2 py-1 text-[12px] font-[400] leading-[18px] text-white after:absolute after:left-1/2 after:top-full after:-translate-x-1/2 after:border-4 after:border-transparent after:border-t-[#2B2B2B] after:content-['']"
              icon={(
                <img
                  src={`${import.meta.env.BASE_URL}new/NW_icon_copy.svg`}
                  alt=""
                  aria-hidden="true"
                  className="h-4 w-4 hover:brightness-0"
                />
              )}
            />
          </div>
        )}
      </div>
      <div role="separator" className="h-px shrink-0 border-t border-[#EBEBEB]" />
      <button
        type="button"
        onClick={onLogout}
        disabled={isLoggingOut}
        aria-busy={isLoggingOut}
        className="inline-flex h-[22px] shrink-0 self-start items-center gap-2 rounded text-[14px] font-[400] leading-[22px] text-[#2B2B2B] transition-colors hover:text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#294AFB] disabled:cursor-not-allowed disabled:opacity-60"
      >
        <i className="iconfont icon-ico_tuichu h-4 w-4 shrink-0 text-[16px] leading-none" aria-hidden="true" />
        <span>{i18nService.t(isLoggingOut ? 'authLoggingOut' : 'authLogout')}</span>
      </button>
    </div>
  );
});

export default PostpaidUserMenu;
