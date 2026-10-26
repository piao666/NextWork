import { store } from '../store';
import { authService } from './auth';
import { getRechargeWebUrl } from './endpoints';
import { i18nService } from './i18n';

/**
 * 「去充值 / 去购买 / 升级」的**唯一出口**。
 *
 * 背景（2026-10-26 用户报障）：客户端里原本散布着近十处购买入口，跳的全是网易门户
 * —— `c.youdao.com/dict/hardware/{cowork,octopus}/nextclaw-portal.html` 与
 * `lobsterai.youdao.com/portal`（即 renderer/services/endpoints.ts 的 PORTAL_BASE_*）。
 * 那是 LobsterAI 时期的站点，NextWork 这边根本没有对应页面，点过去要么落在网易域名、
 * 要么是空页。用户原话「点去购买，去网易那了」。
 *
 * 现在的规则（用户当天拍板）：
 *   1. 充值只有一个出口 = 左下角 Sidebar 那套：签发一次性 IdentityToken → 打开 zs 平台
 *      充值页（`getRechargeWebUrl()`）。所有「买 / 升级 / 充值」一律走这里，
 *      **不再有第二个购买入口，也不再弹「套餐模型 · 去购买」**。
 *   2. 我们根本没有的页面（积分明细 / 个人中心 / 邀请 / 服务条款）入口直接删掉，
 *      不要留一个点了没反应、或者又把用户送去网易域名的按钮。
 *
 * 为什么把凭证逻辑收在这里：Sidebar 原来那份是内联的，而各处购买入口各自
 * `openExternal(portalUrl)` 裸跳 —— 收口之后「哪些地方会打开外链」只剩这一个可审计的点。
 */
const showToast = (detail: string): void => {
  try {
    window.dispatchEvent(new CustomEvent('app:showToast', { detail }));
  } catch {
    // 提示是尽力而为，不能打断充值主流程
  }
};

// 防连点：一次点击可能开出多个支付页。与 Sidebar 原实现的 2s 缓冲同口径。
let rechargeInFlight = false;

/**
 * 打开我们自己的充值页。
 *
 * @param source 调用来源，仅用于日志定位（如 'account_menu'、'model_selector'）。
 * @returns 是否成功打开充值页；false 时已经给过用户提示，调用方不必再提示。
 */
export const openOwnRechargePage = async (source: string): Promise<boolean> => {
  if (rechargeInFlight) return false;

  const token = store.getState().login.userInfo?.token;
  if (!token) {
    showToast(i18nService.t('coworkErrorNextWorkLoginExpired'));
    return false;
  }

  rechargeInFlight = true;
  try {
    const tempTokenResult = await authService.issueTempToken('enterprise_recharge', token);
    if (!tempTokenResult.success || !tempTokenResult.identityToken) {
      console.warn(
        `[Recharge] failed to issue recharge identity token (source=${source}):`,
        tempTokenResult.message,
      );
      showToast(
        tempTokenResult.message?.includes('网络')
          ? '网络连接失败，请检查网络后重试'
          : `获取充值凭证失败：${tempTokenResult.message || '未知错误'}`,
      );
      return false;
    }

    const rechargeUrl = `${getRechargeWebUrl()}?IdentityToken=${tempTokenResult.identityToken}`;
    console.debug(`[Recharge] opening own recharge page (source=${source})`);
    const result = await window.electron.shell.openExternal(rechargeUrl);
    if (result && result.success === false) {
      throw new Error(result.error || 'openExternal returned failure without error');
    }
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[Recharge] failed to open recharge page (source=${source}):`, message);
    showToast('充值跳转失败，请稍后重试');
    return false;
  } finally {
    setTimeout(() => {
      rechargeInFlight = false;
    }, 2000);
  }
};