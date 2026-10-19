/**
 * 集中管理所有业务 API 端点。
 * 后续新增的业务接口也应在此文件中配置。
 */

import {
  normalizeNextworkApiEnv,
  normalizeNextworkAppProfile,
  type NextworkAppProfile,
} from '../../shared/runtimeEnvironment';
import { configService } from './config';

/**
 * 主进程注入的环境身份（main.ts 的 webPreferences.additionalArguments → preload
 * 暴露成 window.electron.appProfile）。
 *
 * 运行时值必须优先于构建期烘焙值：vite.config.ts 的 define 在打包时若没拿到
 * NEXTWORK_APP_PROFILE 就烘成空串，renderer 只能靠 `import.meta.env.DEV` 兜底，
 * 打包后恒为 false → test 包静默落到 'prod'。后果是拿测试环境的 token 打生产
 * 域名（nextclaw-server.maas.com.cn）→ 401 → 渲染进程强制登出 → 主进程清空凭证
 * → 定时任务报「模型凭证未同步成功」（2026-10-13 现场）。主进程那份 APP_PROFILE
 * 有 inferPackagedAppProfile() 按 execPath 兜底，以它为准。
 */
const readInjectedAppProfile = (): NextworkAppProfile | null => {
  if (typeof window === 'undefined') return null;
  const injected = (window as { electron?: { appProfile?: unknown } }).electron?.appProfile;
  return normalizeNextworkAppProfile(injected);
};

// 与主进程 appConstants.ts 的 APP_PROFILE 同口径。
const APP_PROFILE = readInjectedAppProfile()
  ?? normalizeNextworkAppProfile(process.env.NEXTWORK_APP_PROFILE)
  ?? (import.meta.env.DEV ? 'dev' : 'prod');

/**
 * 与主进程 libs/endpoints.ts 的 getExplicitApiEnv() 保持逐字同口径：test 包直接
 * 当 test 环境，不看本地持久化的 testMode。少了这条短路，打包后的 renderer 一旦
 * 读不到（或读晚了）那份持久化配置，就会用 defaultConfig 的 `testMode: false`
 * 判定成生产域名——2026-10-13 现场 15:10:39 那次 401 就是这么来的。
 */
const getExplicitApiEnv = () => {
  const explicitApiEnv = normalizeNextworkApiEnv(process.env.NEXTWORK_API_ENV);
  if (explicitApiEnv) return explicitApiEnv;
  if (APP_PROFILE === 'test') return 'test';
  return null;
};

// isTestMode() is invoked on every endpoint resolution, so its diagnostics
// must fire once instead of on every call (otherwise the renderer console
// floods and memory grows unbounded).
let endpointsEnvLogEmitted = false;
const logEndpointsEnvOnce = (message: string, extra?: unknown) => {
  if (endpointsEnvLogEmitted) return;
  endpointsEnvLogEmitted = true;
  if (extra !== undefined) {
    console.log(message, extra);
  } else {
    console.log(message);
  }
  // renderer 的 console 只有 error 级别会被主进程转发落盘（main.ts 的
  // console-message 那处），log/warn 出不去。环境判定是「为什么打到了生产域名」
  // 唯一的现场证据，必须显式发 log:fromRenderer，否则诊断包里查不到。
  try {
    if (typeof window === 'undefined') return;
    const detail = extra === undefined ? '' : ` ${JSON.stringify(extra) ?? '<unserializable>'}`;
    window.electron?.log?.fromRenderer(
      'info',
      'Endpoints',
      `${message}${detail} appProfile=${APP_PROFILE}`,
    );
  } catch {
    // 测试环境（vitest node）没有 window，跳过即可
  }
};

const isTestMode = () => {
  const explicitApiEnv = getExplicitApiEnv();
  if (explicitApiEnv) {
    logEndpointsEnvOnce('[Endpoints] Using NEXTWORK_API_ENV:', explicitApiEnv);
    return explicitApiEnv === 'test';
  }

  // 生产包不吃持久化的 testMode，与主进程 isTestModeEnabled() 的保护对齐。
  // 否则一份本地残留会把生产前端整个拽到测试域名（2026-10-12 客户现场）。
  if (APP_PROFILE === 'prod') {
    logEndpointsEnvOnce('[Endpoints] Production profile ignores the persisted testMode');
    return false;
  }

  const config = configService.getConfig();
  const testMode = config.app?.testMode;

  // 兼容历史配置：未显式设置 NEXTWORK_API_ENV 时，继续读取本地 testMode。
  if (typeof testMode === 'boolean') {
    logEndpointsEnvOnce('[Endpoints] Using legacy configured testMode:', testMode);
    return testMode;
  }

  // 兜底保持旧行为：源码开发默认测试环境，打包默认生产环境。
  const isDev = import.meta.env.DEV || import.meta.env.MODE === 'development';

  logEndpointsEnvOnce('[Endpoints] Auto-detect environment:', {
    'import.meta.env.DEV': import.meta.env.DEV,
    'import.meta.env.MODE': import.meta.env.MODE,
    isDev,
  });

  return isDev;
};

export const isTestModeEnabled = () => isTestMode();

// 企业鉴权接口在打包环境中不应跟随持久化的 testMode。
// 否则生产包可能因为本地配置残留而继续调用测试服务。
//
// 与主进程 libs/endpoints.ts 的 isEnterpriseAuthTestMode() 同口径：
// getExplicitApiEnv() 认 APP_PROFILE（test 包 → 'test'，prod 包 → null），
// 剩下只有源码开发才吃持久化 testMode（对应主进程的 !app.isPackaged）。
// 少了前半段，打包后的 test 包会把 zs-admin 打到生产域名，拿测试环境的账号体系
// 去换 token，环境与主进程整条链路对不上（2026-10-13 现场）。
const isEnterpriseAuthTestMode = () => {
  const explicitApiEnv = getExplicitApiEnv();
  if (explicitApiEnv) {
    return explicitApiEnv === 'test';
  }

  return import.meta.env.DEV && isTestMode();
};

// 自动更新检查 - NextClaw 自定义后端
export const getUpdateCheckUrl = () => isTestMode()
  ? 'https://nextclaw-server-test.maas.com.cn/api/check-update'
  : 'https://nextclaw-server.maas.com.cn/api/check-update';

// 手动检查更新 - NextClaw 自定义后端
export const getManualUpdateCheckUrl = () => isTestMode()
  ? 'https://nextclaw-server-test.maas.com.cn/api/check-update'
  : 'https://nextclaw-server.maas.com.cn/api/check-update';

// 手动下载页
export const getFallbackDownloadUrl = () => isTestMode()
  ? 'https://nextclaw-server-test.maas.com.cn/download-list'
  : 'https://nextclaw-server.maas.com.cn/download-list';

// TODO(cxy): 社区 youdao 市场代码，等后端接好即删。后端接口文档见 skill.ts 顶部注释。
// Skill 商店 - 官方技能市场
export const getSkillStoreUrl = () => isTestMode()
  ? 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/test/skill-store'
  : 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/prod/skill-store';

// Kit 商店
export const getKitStoreUrl = () => isTestMode()
  ? 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/test/kit-store'
  : 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/prod/kit-store';

// Skill 商店 - 自定义技能市场
export const getCustomSkillStoreUrl = () => {
  const baseUrl = isTestMode() ? 'https://nextclaw-server-test.maas.com.cn' : 'https://nextclaw-server.maas.com.cn';
  return `${baseUrl}/api/skills/list`; // 技能列表接口
};

// Skill 词典翻译接口（服务端离线词典查表：trim+小写精确匹配，未命中返回空串，公开无需 token）
export const getSkillDictTranslateUrl = () => {
  const baseUrl = isTestMode() ? 'https://nextclaw-server-test.maas.com.cn' : 'https://nextclaw-server.maas.com.cn';
  return `${baseUrl}/api/skills/dict-translate`;
};

// 通用大模型翻译接口（任意文本批量翻译，同步一次 LLM 调用；需登录 Bearer token；慢，响应超时 ≥60s）。
// 与 dict-translate 完全独立：dict-translate 查不到的老式已装技能名/详情，用这个兜底。
export const getGeneralTranslateUrl = () => {
  const baseUrl = isTestMode() ? 'https://nextclaw-server-test.maas.com.cn' : 'https://nextclaw-server.maas.com.cn';
  return `${baseUrl}/api/translate`;
};

// 登录地址
export const getLoginOvermindUrl = () => isEnterpriseAuthTestMode()
  ? 'https://api-overmind.youdao.com/openapi/get/luna/hardware/nextclaw/test/login-url'
  : 'https://api-overmind.youdao.com/openapi/get/luna/hardware/nextclaw/prod/login-url';

// Portal 页面
const PORTAL_BASE_TEST = 'https://c.youdao.com/dict/hardware/cowork/nextclaw-portal.html#';
const PORTAL_BASE_PROD = 'https://c.youdao.com/dict/hardware/octopus/nextclaw-portal.html#';

const getPortalBase = () => isTestMode() ? PORTAL_BASE_TEST : PORTAL_BASE_PROD;

export const PortalPricingKeyfrom = {
  HtmlShare: 'html_share',
  RechargeActivity: 'recharge_activity',
  SiteDeployment: 'site_deployment',
} as const;
export type PortalPricingKeyfrom =
  typeof PortalPricingKeyfrom[keyof typeof PortalPricingKeyfrom];

export interface PortalPricingUrlOptions {
  traceId?: string;
}

export const getPortalLoginUrl = () => `${getPortalBase()}/login`;
export const getPortalPricingUrl = (
  keyfrom?: PortalPricingKeyfrom,
  options: PortalPricingUrlOptions = {},
) => {
  const query = new URLSearchParams();
  if (keyfrom) query.set('keyfrom', keyfrom);
  if (options.traceId) query.set('trace_id', options.traceId);
  const queryString = query.toString();
  const suffix = queryString ? `?${queryString}` : '';
  return `${getPortalBase()}/pricing${suffix}`;
};
export const getPortalProfileUrl = () => `${getPortalBase()}/profile`;
export const getPortalCreditsDetailUrl = () => `${getPortalBase()}/profile/detail`;
export const getPortalRechargeUrl = () => `${getPortalBase()}/`;
export const getPortalInvitationUrl = () => `${getPortalBase()}/invitation`;
export const getPortalCreditsResetActivityUrl = (campaignCode?: string) => (
  `${getPortalBase()}/profile?activity=credits_reset${campaignCode ? `&campaignCode=${encodeURIComponent(campaignCode)}` : ''}`
);

export const getEnterpriseMemberProfileUrl = (enterpriseId: number) => (
  `${getPortalBase()}/enterprise/profile/${encodeURIComponent(String(enterpriseId))}`
);

const getEnterpriseConsoleBaseUrl = (enterpriseId: number) => (
  `${getPortalBase()}/enterprise/console/${encodeURIComponent(String(enterpriseId))}`
);

export const getEnterpriseOverviewUrl = (enterpriseId: number) => (
  `${getEnterpriseConsoleBaseUrl(enterpriseId)}/overview`
);

export const getEnterpriseUsageUrl = (enterpriseId: number) => (
  `${getEnterpriseConsoleBaseUrl(enterpriseId)}/usage`
);

export const getEnterpriseBillingUrl = (enterpriseId: number) => (
  `${getEnterpriseConsoleBaseUrl(enterpriseId)}/billing`
);

export const getEnterpriseRechargeUrl = (enterpriseId: number) => (
  `${getEnterpriseConsoleBaseUrl(enterpriseId)}/recharge`
);
export const getEnterpriseRegisterUrl = () => isTestMode()
  ? 'http://120.27.156.194:30310/register'
  : 'http://nextwork.maas.com.cn/register';

// NextClaw 自定义登录接口
export const getSendSmsCodeUrl = () => isEnterpriseAuthTestMode()
  ? 'https://zs-admin-test.maas.com.cn/admin-api/system/auth/send-sms-code'
  : 'https://zs-admin.maas.com.cn/admin-api/system/auth/send-sms-code';

export const getSmsLoginUrl = () => isEnterpriseAuthTestMode()
  ? 'https://zs-admin-test.maas.com.cn/admin-api/system/auth/sms-login'
  : 'https://zs-admin.maas.com.cn/admin-api/system/auth/sms-login';

export const getSmsLoginConfirmUrl = () => isEnterpriseAuthTestMode()
  ? 'https://zs-admin-test.maas.com.cn/admin-api/system/auth/sms-login-confirm'
  : 'https://zs-admin.maas.com.cn/admin-api/system/auth/sms-login-confirm';

export const getLogoutUrl = () => isEnterpriseAuthTestMode()
  ? 'https://zs-admin-test.maas.com.cn/admin-api/system/auth/logout'
  : 'https://zs-admin.maas.com.cn/admin-api/system/auth/logout';

// 获取企业余额
export const getEnterpriseBalanceUrl = () => isEnterpriseAuthTestMode()
  ? 'https://zs-admin-test.maas.com.cn/admin-api/system/enterprise/balance'
  : 'https://zs-admin.maas.com.cn/admin-api/system/enterprise/balance';

// 获取企业图标（tenantId 从 token 解析）
export const getEnterpriseLogoUrl = () => isTestMode()
  ? 'https://nextclaw-server-test.maas.com.cn/api/admin/enterprise/logo'
  : 'https://nextclaw-server.maas.com.cn/api/admin/enterprise/logo';

// 获取临时 Token（用于跨端跳转）
export const getIssueTempTokenUrl = () => isEnterpriseAuthTestMode()
  ? 'https://zs-admin-test.maas.com.cn/admin-api/system/auth/issue-temp-token'
  : 'https://zs-admin.maas.com.cn/admin-api/system/auth/issue-temp-token';

// Web 端充值页面地址
export const getRechargeWebUrl = () => isTestMode()
  ? 'https://zs-test.maas.com.cn/cloud-platform/dashboard/home'
  : 'https://zs.maas.com.cn/cloud-platform/dashboard/home';

// 获取用户 newapi 配置
export const getUserNewapiConfigUrl = () => isEnterpriseAuthTestMode()
  ? 'https://zs-admin-test.maas.com.cn/admin-api/system/user/get'
  : 'https://zs-admin.maas.com.cn/admin-api/system/user/get';

// 获取模型列表
export const getModelChannelsUrl = () => isTestMode()
  ? 'https://nextclaw-server-test.maas.com.cn/api/platform/modellist'
  : 'https://nextclaw-server.maas.com.cn/api/platform/modellist';

// C1：获取当前登录企业可见的一级分类。
// 后端从 Authorization token 解析企业 deptId，返回员工市场和该企业绑定的一级分类。
// 已下线（当前链路走下方级联接口），保留定义。
export const getEmployeePrimaryCategoryListUrl = () => isTestMode()
  ? 'https://zs-agi-admin-test.maas.com.cn/api/admin/digital-employee/primary-category/my-categories'
  : 'https://zs-agi-admin.maas.com.cn/api/admin/digital-employee/primary-category/my-categories';

// C2：根据一级分类 ID 获取二级分类。
// 客户端传 all=true 和 status=1，全量获取启用的二级分类。
// 已下线（当前链路走下方级联接口），保留定义。
export const getEmployeePrimaryCategoryChildrenUrl = (primaryCategoryId: number) => {
  const baseUrl = isTestMode()
    ? 'https://zs-agi-admin-test.maas.com.cn'
    : 'https://zs-agi-admin.maas.com.cn';
  return `${baseUrl}/api/admin/digital-employee/primary-category/${primaryCategoryId}/categories`;
};

// C3：根据一级分类 / 二级分类获取数字员工列表。
// 客户端传 all=true 不做分页；employees.ts 追加 categoryId、primaryCategoryId、status=1 和 name。
// 已下线（当前链路走下方级联接口），保留定义。
export const getPublicEmployeeListUrl = () => isTestMode()
  ? 'https://zs-agi-admin-test.maas.com.cn/api/public/digital-employee/list'
  : 'https://zs-agi-admin.maas.com.cn/api/public/digital-employee/list';

// 获取数字员工快捷指令列表
// 已下线（级联接口已内嵌 quickCommands），保留定义。
export const getEmployeeQuickCommandListUrl = (employeeId: number) => {
  const baseUrl = isTestMode()
    ? 'https://nextclaw-server-test.maas.com.cn'
    : 'https://nextclaw-server.maas.com.cn';
  return `${baseUrl}/api/admin/digital-employee/employee/${employeeId}/quick-command/list`;
};

// 级联接口：一次返回完整级联树（一级分类 → 二级分类 → 数字员工全量），
// 替代旧的 C1(一级分类)/C2(二级分类)/C3(员工列表) 三趟往返。
export const getEmployeeCascadeUrl = () => {
  const baseUrl = isTestMode()
    ? 'https://nextclaw-server-test.maas.com.cn'
    : 'https://nextclaw-server.maas.com.cn';
  return `${baseUrl}/api/admin/digital-employee/primary-category/cascade`;
};

// WebSocket 连接地址
export const getWebSocketUrl = () => isTestMode()
  ? 'wss://nextclaw-server-test.maas.com.cn/ws'
  : 'wss://nextclaw-server.maas.com.cn/ws';
