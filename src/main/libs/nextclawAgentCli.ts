import { getNextclawAdminBaseUrl } from './endpoints';

/**
 * 云平台 Agent-CLI(nextclaw)的托管凭证。
 *
 * 这两个 32 字节字符串是 AES-256-ECB 的密钥,与服务端 application.yaml 的
 * `nextclaw.api-encrypt.request-key` / `response-key` 一一对应 —— 任一方轮换
 * 都要同步改这里。按 Agent-CLI 规格的设计,它们随客户端分发、用户不可见也不可改,
 * 只经进程 env 交给引擎内的 CLI 使用,不落盘、不进日志。
 */
export const NEXTCLAW_CLI_AES_REQUEST_KEY = '52549111389893486934626385991395';
export const NEXTCLAW_CLI_AES_RESPONSE_KEY = '96103715984234343991809655248883';

/** 托管密钥前缀,用户不可见/不可改。 */
const NEXTCLAW_CLI_ENV_PREFIX = 'LOBSTER_APIKEY_NEXTCLAW';

export type NextclawAgentCliEnvInput = {
  /** 登录会话的 accessToken;未登录时传空。 */
  accessToken?: string | null;
};

/**
 * 组装注入 OpenClaw 引擎进程的 4 个 nextclaw CLI 变量。
 *
 * 用 `LOBSTER_APIKEY_` 前缀是为了复用既有托管密钥通道:
 * - `OpenClawConfigSync.collectSecretEnvVars()` 会把它全量交给引擎进程 env;
 * - `stripUnconsentedProviderEnvKeys()` 不会剥掉这个前缀(见 openclawEngineManager)。
 *
 * 这 4 个变量刻意**不**写进 openclaw.json 的 `${VAR}` 占位符:它们只被引擎内的
 * CLI 现读,不被引擎自身消费。因此必须由 openclawSecretEnv 的
 * ALWAYS_COMPARE_SECRET_ENV_VAR_KEYS 把它们并入「是否硬重启」的比较集合
 * (2026-11-16 修复:此前 referenced 过滤看不见这 4 个键,「登出空 token →
 * 重登有值」的翻转被抹掉,引擎不换进程,CLI 读到空 token 报 exit 3);
 * 两边键集合的一致性由 nextclawAgentCli.test.ts 锁死。
 */
export const buildNextclawAgentCliEnvVars = (
  input: NextclawAgentCliEnvInput,
): Record<string, string> => ({
  [`${NEXTCLAW_CLI_ENV_PREFIX}_ACCESS_TOKEN`]: input.accessToken?.trim() ?? '',
  [`${NEXTCLAW_CLI_ENV_PREFIX}_BASE_URL`]: getNextclawAdminBaseUrl(),
  [`${NEXTCLAW_CLI_ENV_PREFIX}_AES_REQUEST_KEY`]: NEXTCLAW_CLI_AES_REQUEST_KEY,
  [`${NEXTCLAW_CLI_ENV_PREFIX}_AES_RESPONSE_KEY`]: NEXTCLAW_CLI_AES_RESPONSE_KEY,
});