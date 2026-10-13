/**
 * 「未登录时不能拿它发消息」的模型判据。
 *
 * 背景（2026-10-13 现场）：用户在企业版客户端登录 → 退出登录 → 继续在同一个
 * 对话里发消息，引擎拿**登出前就存在本地**的企业 provider 凭证打上游，换回
 * `HTTP 401: Authentication Fails, Your api key: ****029c is invalid`，
 * 错误条却写着「API 密钥无效或已过期，请在设置中检查并更新您的 API 密钥」——
 * 那把 key 是企业在部署配置里下发的，用户既不知道也没配过，照着做永远修不好。
 *
 * 两头夹出来的这条缝：
 *   - 登出链**刻意不清** `app_config.providers`（清了没法恢复：企业 provider 只在
 *     启动时由 enterpriseConfigSync 写入一次，见 main.ts clearLocalAuthSession 的注释）；
 *   - 发送链此前**没有**任何登录态判据（主进程 cowork:session:start / continue
 *     只看引擎就绪与模型 gate），而界面上这些模型算「非平台模型」，
 *     被 hasAccessibleUserModel 放行。
 *
 * 判据只覆盖**跟着账号/企业走**的那两类模型：
 *   1. 平台套餐模型（`lobsterai-server`）—— 它的凭证就是登录 session 本身；
 *   2. 企业配置下发的 provider（`app_config.enterpriseManagedProviders`）。
 * 用户在设置里自己加的 provider（custom_*、自己填 key 的内置服务商）**不在**范围内：
 * 未登录时用自己配的模型是既有能力（见 CoworkPromptInput 的 hasAccessibleUserModel），
 * 不能被这条判据误伤。
 */

import { ProviderName } from '@shared/providers';

import { configService } from './config';

/**
 * 企业配置下发的 provider 名单（provider id，如 'deepseek'）。
 *
 * 没有企业配置的普通客户端读不到这个字段 —— 返回空数组 = 没有受管 provider。
 */
export const getEnterpriseManagedProviders = (): string[] => {
  const configured = configService.getConfig()?.enterpriseManagedProviders;
  if (!Array.isArray(configured)) return [];
  return configured.filter(id => typeof id === 'string' && id.trim().length > 0);
};

/**
 * 这个 provider 是「跟着账号/企业走」的那一类吗。
 *
 * 两个用途，判据必须是同一个：
 *   1. 未登录时能不能拿它的模型发消息（isLoginRequiredModel）；
 *   2. 它报了鉴权失败时该说哪句话（coworkErrorDisplay 的 translateCoworkErrorKey）——
 *      受管 provider 说「登录状态已过期，请重新登录」，用户自己配的 provider 才说
 *      「API 密钥无效，请在设置中检查」。
 */
export const isManagedProviderKey = (providerKey: string | null | undefined): boolean => {
  const key = providerKey?.trim();
  if (!key) return false;
  if (key === ProviderName.LobsteraiServer) return true;
  return getEnterpriseManagedProviders().includes(key);
};

/**
 * 这个模型在**未登录**状态下能不能用。
 *
 * 调用方一律先确认 `!isLoggedIn` 再问本函数 —— 登录状态下它没有任何意义，
 * 只会把线上正常可用的平台模型判成「要登录」。
 */
export const isLoginRequiredModel = (
  model: { providerKey?: string } | null | undefined,
): boolean => isManagedProviderKey(model?.providerKey);