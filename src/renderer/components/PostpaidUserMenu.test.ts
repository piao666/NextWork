import { readFileSync } from 'node:fs';
import path from 'node:path';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { EnterprisePaymentMethod } from '../../shared/enterpriseAccount/constants';
import { i18nService } from '../services/i18n';
import type { UserInfo } from '../store/slices/loginSlice';
import PostpaidUserMenu from './PostpaidUserMenu';

vi.mock('./EnterpriseLogo', () => ({
  WebpLogo: ({ iconUrl, className, style }: {
    iconUrl?: string;
    className?: string;
    style?: React.CSSProperties;
  }) => React.createElement('img', { src: iconUrl, className, style, alt: '' }),
}));

const userInfo: UserInfo = {
  id: 'employee-1',
  userName: '张三',
  phone: '13224301367',
  enterpriseName: 'NextWork–卓世科技',
  deptId: '7235427543625',
  role: '企业成员',
  computeBalance: 1234,
  paymentConfig: { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: false },
};

const originalLanguage = i18nService.getLanguage();

beforeEach(() => {
  i18nService.setLanguage('zh', { persist: false });
});

afterEach(() => {
  i18nService.setLanguage(originalLanguage, { persist: false });
});

const renderMenu = (overrides: Partial<UserInfo> = {}, isLoggingOut = false) => renderToStaticMarkup(
  React.createElement(PostpaidUserMenu, {
    userInfo: { ...userInfo, ...overrides },
    logoUrl: '/enterprise-logo.png',
    position: { left: 20, bottom: 80 },
    isLoggingOut,
    onLogout: vi.fn(),
  }),
);

describe('PostpaidUserMenu', () => {
  test('uses the fixed white card without inheriting the prepaid card layout', () => {
    const html = renderMenu();

    expect(html).toContain('h-[240px] w-[320px] flex-col gap-6');
    expect(html).toContain('rounded-2xl border-[0.5px] border-[#EBEBEB] bg-white p-5');
    expect(html).toContain('shadow-[0px_4px_12px_0px_rgba(0,0,0,0.08)]');
    expect(html).toContain('style="left:20px;bottom:80px"');
    expect(html).not.toContain('sidebar-action-btn');
    expect(html).not.toContain('dark:');
  });

  test('renders a 40px enterprise logo and stacks the name and phone beside the role', () => {
    const html = renderMenu();

    expect(html).toContain('src="/enterprise-logo.png"');
    expect(html).toContain('width:40px;height:40px;object-fit:cover');
    expect(html).toContain('text-[16px] font-semibold leading-[18px] text-black');
    expect(html).toContain('>张三</span>');
    expect(html).toContain('mt-2 h-3 truncate text-[13px] font-[400] leading-3 text-[#585858]');
    expect(html).toContain('>13224301367</div>');
    expect(html).toContain('bg-[#F5F6F7] px-2 py-[3px] text-[12px] font-[500] leading-4 text-[#6B6B6B]');
    expect(html).toContain('>企业成员</span>');
    expect(html).toContain('flex h-[18px] items-center justify-between gap-2');
  });

  test('renders enterprise details with a right-aligned supplied SVG copy action', () => {
    const html = renderMenu();

    expect(html).toContain('mb-2.5 h-[18px] text-[13px] font-[400] leading-[18px] text-[#868686]');
    expect(html).toContain('>企业信息</div>');
    expect(html).toContain('h-[18px] truncate text-[15px] font-semibold leading-[18px] text-black');
    expect(html).toContain('>NextWork–卓世科技</div>');
    expect(html).toContain('mt-0.5 flex h-[22px] items-center justify-between gap-2 text-[13px]');
    expect(html).toContain('>ID 7235427543625</span>');
    expect(html).toContain('aria-label="复制ID"');
    expect(html).toContain('src="/new/NW_icon_copy.svg"');
    expect(html).toContain('class="h-4 w-4 hover:brightness-0"');
    expect(html).not.toContain('icon-ico_fuzhi1');
    expect(html).not.toContain('role="tooltip"');
  });

  test('keeps a thin divider and unboxed logout action without prepaid billing controls', () => {
    const html = renderMenu();

    expect(html).toContain('role="separator" class="h-px shrink-0 border-t border-[#EBEBEB]"');
    expect(html).toContain('text-[14px] font-[400] leading-[22px] text-[#2B2B2B]');
    expect(html).toContain('icon-ico_tuichu h-4 w-4 shrink-0 text-[16px] leading-none');
    expect(html).toContain('>退出登录</span>');
    expect(html).not.toContain('企业算力余额');
    expect(html).not.toContain('算力充值');
    expect(html).not.toContain('1,234');
  });

  test('preserves the logout pending state', () => {
    const html = renderMenu({}, true);

    expect(html).toContain('disabled="" aria-busy="true"');
    expect(html).toContain('>退出中...</span>');
    expect(html).not.toContain('>退出登录</span>');
  });

  test('does not render an empty enterprise ID action or role badge', () => {
    const html = renderMenu({ deptId: undefined, role: undefined, enterpriseName: undefined });

    expect(html).not.toContain('aria-label="复制ID"');
    expect(html).not.toContain('NW_icon_copy.svg');
    expect(html).not.toContain('bg-[#F5F6F7]');
    expect(html).not.toContain('undefined');
    expect(html).toContain('>退出登录</span>');
  });

  test.each([
    [{ userName: '', nickname: '企业昵称' }, '企业昵称'],
    [{ userName: '', nickname: '', username: 'employee' }, 'employee'],
    [{ userName: '', nickname: '', username: '' }, i18nService.t('user')],
  ])('preserves the display-name fallback for %j', (overrides, expectedName) => {
    expect(renderMenu(overrides)).toContain(`>${expectedName}</span>`);
  });

  test('bounds long names and enterprise IDs while retaining their full title', () => {
    const enterpriseName = '很长的企业名称'.repeat(10);
    const html = renderMenu({ enterpriseName });

    expect(html).toContain(`title="${enterpriseName}"`);
    expect(html).toContain('max-w-[55%] shrink-0 truncate');
    expect(html).toContain('class="min-w-0 truncate" title="7235427543625"');
  });

  test('localizes enterprise and copy labels in English', () => {
    i18nService.setLanguage('en', { persist: false });
    const html = renderMenu();

    expect(html).toContain('>Enterprise information</div>');
    expect(html).toContain('aria-label="Copy ID"');
    expect(html).toContain('>Log Out</span>');
    expect(renderMenu({}, true)).toContain('>Logging out...</span>');
    expect(i18nService.t('enterpriseProfileCopyIdTooltip')).toBe('Click to copy ID');
  });

  test('uses the requested Chinese hover copy', () => {
    expect(i18nService.t('enterpriseProfileCopyIdTooltip')).toBe('点击复制ID');
  });

  test('only opts postpaid accounts into the new menu and retains the prepaid card', () => {
    const sidebar = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8');

    expect(sidebar).toContain('const isPostpaid = useSelector(selectIsPostpaidEnterpriseAccount)');
    expect(sidebar).toContain('showUserMenu && userMenuPosition && isPostpaid && (');
    expect(sidebar).toContain('<PostpaidUserMenu');
    expect(sidebar).toContain('showUserMenu && userMenuPosition && !isPostpaid && (');
    expect(sidebar).toContain("minWidth: '340px'");
    expect(sidebar).toContain('showComputeBalance && isEnterpriseAdminRole(userInfo.roleId)');
    expect(sidebar).toContain('sidebar-action-btn rounded-lg border border-[#E5E5E5]');
  });

  test('uses the login department ID to refresh credit without applying another enterprise response', () => {
    const sidebar = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8');

    expect(sidebar).toContain('const enterpriseId = Number(userInfo.deptId)');
    expect(sidebar).toContain('fetchEnterprisePaymentConfig(enterpriseId, userInfo.token)');
    expect(sidebar).toContain('currentUser.deptId !== userInfo.deptId');
  });
});
