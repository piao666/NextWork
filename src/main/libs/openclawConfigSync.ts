import { createHash } from 'crypto';
import { app } from 'electron';
import fs from 'fs';
import yaml from 'js-yaml';
import path from 'path';
import { isDeepStrictEqual } from 'util';

import { AgentId, DefaultAgentProfile } from '../../shared/agent';
import { AGENTS_MANAGED_MARKER, AGENTS_MANAGED_MARKERS, findAgentsManagedMarkerIndex } from '../../shared/agent/agentsMd';
import { DISTILLED_SKILL_PREFIX } from '../../shared/agentDistillation/contracts';
import { NEXTWORK_IDENTITY_POLICY_PROMPT } from '../../shared/branding/identityPrompt';
import { ProtectedBrandPhrase } from '../../shared/branding/protectedBrandPhrases';
import {
  BrowserCredentialLoginTool,
  BrowserCredentialMcpServer,
} from '../../shared/browserCredentials/constants';
import {
  BrowserDisplayMode,
  BrowserNetworkMode,
  BrowserRuntimeProfile,
  type BrowserWebAccessConfig,
  BrowserWebSearchProvider,
  type BrowserWebSearchProvider as BrowserWebSearchProviderValue,
  normalizeBrowserHostnamePolicyList,
  normalizeBrowserWebAccessConfig,
} from '../../shared/browserWebAccess/constants';
import { CoworkErrorModelSource } from '../../shared/cowork/errorDetail';
import { normalizeMcpServerUrlInput } from '../../shared/mcp/url';
import { MemoryWrite } from '../../shared/memory/constants';
import { OFFICE_EDITORS } from '../../shared/office/editors';
import { OPENCLAW_PLUGIN_INDEX_MANAGED_KEYS } from '../../shared/openclawEngine/constants';
import { OpenClawTranscriptSafetyLimit } from '../../shared/openclawTranscript/constants';
import type {
  ModelRuntimeProfile as ModelRuntimeProfileType,
} from '../../shared/providers';
import {
  AuthType,
  findKimiK3ReservedCustomParamKeys,
  getModelRuntimeProfileDefinition,
  ModelRuntimeProfile,
  ModelRuntimeProfileSource,
  OpenClawApi as OpenClawApiConst,
  OpenClawProviderId,
  ProviderName,
  ProviderRegistry,
  resolveModelRuntimeProfile,
} from '../../shared/providers';
import {
  LOBSTERAI_REQUEST_OPTIONS_VERSION,
  type LobsterAIRequestCapability,
  supportsLobsterAIRequestOptionsV1,
} from '../../shared/providers/lobsterAIRequestOptions';
import {
  type ModelThinkingConfig,
  OpenClawThinkingLevel,
} from '../../shared/providers/modelThinking';
import {
  SKILL_WORKSHOP_AUTONOMOUS_DISABLED_MODE,
  SKILL_WORKSHOP_AUTONOMOUS_ENABLED_MODE,
} from '../../shared/skills/workshop';
import { skillReuseWorkspacePrompt } from '../agentDistillation/skillReuse/workspace';
import type { Agent, CoworkConfig, CoworkExecutionMode } from '../coworkStore';
import { cpRecursiveSync } from '../fsCompat';
import type { DiscordInstanceConfig, IMSettings, TelegramInstanceConfig } from '../im/types';
import type { DingTalkInstanceConfig, EmailMultiInstanceConfig, FeishuInstanceConfig, NeteaseBeeChanConfig, NimInstanceConfig, PopoInstanceConfig, QQInstanceConfig, WecomInstanceConfig, WeixinOpenClawConfig } from '../im/types';
import type { OfficeMcpStdioLaunch } from '../office/core/officeMcpServer';
import { OpenClawSessionKeepAlive } from '../openclawSessionPolicy/constants';
import { buildOpenClawSessionConfig } from '../openclawSessionPolicy/store';
import { isArkApiKeyAvailableForEngine, isSkillHiddenFromModel } from '../skills/mediaSkillVisibility';
import { readSkillMarkdownForApp } from '../skills/skillCrypto';
import { isEncryptedSkillFileSync } from '../skills/skillSeal';
import { isCityClarifyGateEnabled } from './agentEngine/clarifyGate';
// 手选专用（自部署）模型：服务端目录不下发，网关白名单由此静态供给（2026-11-16，
// 详见 coworkAutoFailover.ts 该常量注释；循环引用不存在——那边只 import 类型）。
import { AUTO_FAILOVER_MANUAL_ONLY_MODEL_METADATA } from './agentEngine/coworkAutoFailover';
import {
  getAllServerModelMetadata,
  listProviderSourceEntries,
  resolveAllEnabledProviderConfigs,
  resolveAllProviderApiKeys,
  resolveRawApiConfig,
  type ServerModelMetadata,
} from './claudeSettings';
import {
  getCoworkOpenAICompatProxyBaseURL,
  getCoworkOpenAICompatProxyToken,
} from './coworkOpenAICompatProxy';
import type { LobsterBrowserMcpStdioLaunch } from './lobsterBrowserMcpServer';
import { buildNextclawAgentCliEnvVars } from './nextclawAgentCli';
import {
  buildAgentEntry,
  buildManagedAgentEntries,
  OpenClawAgentOwnership,
  parsePrimaryModelRef,
  resolveManagedSessionModelTarget,
  resolveQualifiedAgentModelRef,
} from './openclawAgentModels';
import { parseChannelSessionKey } from './openclawChannelSessionSync';
import { logOpenClawConfigLockDiagnostics } from './openclawConfigDiagnostics';
import { OpenClawConfigImpact } from './openclawConfigImpact';
import type { OpenClawEngineManager } from './openclawEngineManager';
import { repairHeartbeatFile, stripProactiveHeartbeatSection } from './openclawHeartbeatRepair';
import {
  findBundledExtensionsDir,
  findBundledThirdPartyExtensionsDir,
  findThirdPartyExtensionsDir,
  hasBundledOpenClawExtension,
  hasRuntimeBundledOpenClawExtension,
  hasRuntimeOpenClawExtension,
  resolveOpenClawExtensionPluginId,
} from './openclawLocalExtensions';
import { withManagedOpenClawModelPolicy, withoutOpenClawWriteMetadata } from './openclawManagedModelPolicy';
import { ensureDefaultIdentity, getMainAgentWorkspacePath } from './openclawMemoryFile';
import { resolveOpenClawCatalogModelMaxTokens } from './openclawModelCatalog';
import { buildQQAccountConfig, OpenClawQQPlugin, QQ_APPROVALS_DISABLED } from './openclawQQConfig';
import { getOpenClawTokenProxyPort } from './openclawTokenProxy';
import { clearQuotaExhaustionEvidence, recordQuotaExhaustionEvidence } from './quotaExhaustionEvidence';
import {
  createChangeThrottledLogger,
  describeManagedSkillLimits,
  SKILL_LOAD_DIAG_TAG,
} from './skillLoadDiagnostics';
import { getActiveSystemProxyUrl, isSystemProxyEnabled } from './systemProxy';

const gwDiagTs = (): string => {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const tz = d.getTimezoneOffset();
  const sign = tz <= 0 ? '+' : '-';
  const abs = Math.abs(tz);
  return `[GW-RESTART-DIAG] ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`;
};

export type AskUserCallbackConfig = {
  callbackUrl: string;
  mediaCallbackUrl: string;
  secret: string;
};

const mapExecutionModeToSandboxMode = (
  mode: CoworkExecutionMode,
  isEnterprise: boolean,
): 'off' | 'non-main' | 'all' => {
  if (!isEnterprise) return 'off';
  switch (mode) {
    case 'sandbox':
      return 'all';
    case 'auto':
      return 'non-main';
    case 'local':
    default:
      return 'off';
  }
};

/**
 * Drop `plugins` keys that OpenClaw owns through its plugin index (currently
 * `installs`). The gateway migrates+strips them when loading the file, but its
 * `config.set` RPC rejects them, and a file-watcher diff on these keys makes
 * the gateway self-restart — so persisting them only turns hot config updates
 * into hard restarts. Every path that preserves an existing `plugins` section
 * into a config write must run it through this filter.
 */
export function omitPluginIndexManagedKeys(plugins: unknown): Record<string, unknown> {
  if (typeof plugins !== 'object' || plugins === null || Array.isArray(plugins)) {
    return {};
  }
  const managedKeys: readonly string[] = OPENCLAW_PLUGIN_INDEX_MANAGED_KEYS;
  return Object.fromEntries(
    Object.entries(plugins as Record<string, unknown>)
      .filter(([key]) => !managedKeys.includes(key)),
  );
}

/**
 * Default agent timeout in seconds written to openclaw config.
 * Also used by the runtime adapter's client-side timeout watchdog.
 */
export const OPENCLAW_AGENT_TIMEOUT_SECONDS = 3600;
// Scheduled agent turns frequently perform long tool chains between model calls.
// Keep the provider idle ceiling below the full run ceiling without aborting a
// healthy follow-up generation after only five and a half minutes.
export const OPENCLAW_LOBSTERAI_MODEL_TIMEOUT_SECONDS = 600;
export const OPENCLAW_HEARTBEAT_EVERY_ENABLED = '1h';
export const OPENCLAW_HEARTBEAT_EVERY_DISABLED = '0m';
const DINGTALK_OPENCLAW_CHANNEL = 'dingtalk-connector';
const OPENCLAW_MEMORY_CORE_PLUGIN_ID = 'memory-core';
const OPENCLAW_MEMORY_DISABLED_SLOT = 'none';
const OPENCLAW_MODEL_COMPAT_PLUGIN_ID = 'lobsterai-model-compat';

const asConfigRecord = (value: unknown): Record<string, unknown> | undefined => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
);

const buildModelCompatRestartFingerprint = (config: unknown): string => {
  const root = asConfigRecord(config);
  const models = asConfigRecord(root?.models);
  const providers = asConfigRecord(models?.providers);
  const ownerProviderIds = Object.entries(providers ?? {})
    .filter(([, value]) => (
      asConfigRecord(value)?.api === OPENCLAW_MODEL_COMPAT_PLUGIN_ID
    ))
    .map(([providerId]) => providerId)
    .sort();

  const plugins = asConfigRecord(root?.plugins);
  const entries = asConfigRecord(plugins?.entries);
  const compatEntry = asConfigRecord(entries?.[OPENCLAW_MODEL_COMPAT_PLUGIN_ID]);
  const compatConfig = asConfigRecord(compatEntry?.config);
  const modelProfiles = asConfigRecord(compatConfig?.modelProfiles);
  const sortedModelProfiles = Object.fromEntries(
    Object.entries(modelProfiles ?? {}).sort(([left], [right]) => left.localeCompare(right)),
  );
  const thinkingProfiles = asConfigRecord(compatConfig?.thinkingProfiles);
  const sortedThinkingProfiles = Object.fromEntries(
    Object.entries(thinkingProfiles ?? {}).sort(([left], [right]) => left.localeCompare(right)),
  );

  return JSON.stringify({
    ownerProviderIds,
    pluginEnabled: compatEntry?.enabled === true,
    modelProfiles: sortedModelProfiles,
    thinkingProfiles: sortedThinkingProfiles,
  });
};

export const modelCompatConfigChangeRequiresRestart = (
  previousConfig: unknown,
  nextConfig: unknown,
): boolean => (
  buildModelCompatRestartFingerprint(previousConfig)
  !== buildModelCompatRestartFingerprint(nextConfig)
);
export const OPENCLAW_BINDING_ANY_ACCOUNT_ID = '*';
const OPENCLAW_DEFAULT_MODEL_MAX_TOKENS = 8192;
/**
 * LobsterAI（openai-completions 路）的默认输出上限兜底。
 *
 * 2026-09-17 月饼 PDF 案例根因：LobsterAI 模型目录不带 maxTokens（catalog 查询
 * 只盖 anthropic-messages 路，服务端 providerMetadata 也没下发），请求装配三个
 * 来源全空 → 请求体不带 max_tokens → 网关默认 8192 顶 → reasoning 吃掉 ~73%
 * 后工具调用 JSON 被截断 → 收敛失败 stopReason=error。网关实测 max_tokens=
 * 16384/32768 都 HTTP 200，抬窗不需要动引擎。服务端将来下发 maxTokens 仍然优先
 * （resolve 链 ?? 顺序保证），这里只是没下发时的兜底。
 */
const OPENCLAW_LOBSTERAI_COMPLETIONS_DEFAULT_MAX_TOKENS = 32768;
/**
 * deepseek-v4 系（DSML）无服务端 thinkingConfig 下发时的 reasoning_effort 档位
 * 兜底（0918 外层兜底方案改动 A）。引擎 openai-completions DSML 分支只认
 * minimal/low/medium/high 一类的通用档位，值域超出网关不认会 400（真机 curl
 * 先验），只投保守四档。
 */
const OPENCLAW_DEEPSEEK_FALLBACK_REASONING_EFFORTS: readonly string[] = [
  'minimal', 'low', 'medium', 'high',
];
/**
 * 下发给引擎的模型上下文窗口**默认不设上限**，按声明值（服务端清单 / registry /
 * runtime profile）原样透传。undefined 与非正数同样原样透传（判定语义同
 * isValidContextWindow）。
 *
 * 2026-10-08（commit 97ddd4fec）曾在这里钳到 20 万，动机是让引擎的自动压缩真的
 * 触发：压缩只在 prompt 顶到「模型窗口 − reserve」时才启动（preemptive-compaction.ts
 * 的 `overflowTokens > 0`），而服务端清单给这些模型声明了 100 万窗口
 * （constants.ts 中多处 1_000_000 / 1_048_576 / 1_050_000），实测一个 99 轮长会话
 * 涨到 53.5 万 token 仍从未压过，每轮都把整部历史重送一遍，吐字明显变慢。
 *
 * 2026-10-15 撤销该钳制（用户拍板）：**20 万远小于模型的真实能力，代价落在用户
 * 头上就是「这次对话已经装不下了」。** 诊断包 a382a471（日报任务会话）即现场——
 * 主线模型 lobsterai-server/deepseek-v4.1-flash，后端 `/api/models` 明码声明
 * `contextWindow=1000000`（main 日志 `[Auth:getModels]` 原文），引擎侧却是
 * `contextTokenBudget=200000 / promptBudgetBeforeReserve=180000`，会话涨到
 * 200387 token 就判 overflow，用户看到的是「没执行一点内容就说放不下了」。
 *
 * **知情代价**：窗口恢复声明值后，压缩触发线随之回到「声明值 − reserve」
 * （100 万窗口约 98 万），长会话的自动压缩基本不再触发。97ddd4fec 要修的
 *「每轮重送全史、越聊越慢」若再现，正解是给引擎补一条**独立于窗口的压缩触发
 * 水位**（双水位），而不是继续把窗口压小。
 *
 * 注意：maxTokens 的合法上界按**声明值**校验（见 buildProviderSelection），
 * 与这里无关——输出上限与压缩触发窗口是两件事。
 */

/**
 * **已撤销的临时调试值**（2026-10-15：当天在 `45_000` / `undefined` / `30_000` 之间来回
 * 三趟，最后一次按用户要求撤回复原）。
 *
 * 撤销后的语义 = 上面块注释写的「按声明值原样透传」：引擎拿到的是**后端下发的 per-model
 * 窗口**（`declaredContextWindow` —— runtimeProfile / ProviderRegistry / descriptor，
 * 源头是 `/api/models` 逐模型给的 `contextWindow`）。**切换模型时窗口跟着切**，这条链路
 * 本来就是好的，这个常量是唯一会把它压平的东西。
 *
 * **当天两个值都实测过，取舍存档**（要再压窗口就照这张表取，别按比例外推）：
 * - `45_000` → 预算 **25_000**：高于实测压缩地板 20_300，**压完能收敛、任务跑得完一
 *   轮**，但普通对话攒不到 2.5 万 token、**卡片触发不了**。
 * - `30_000` → 预算被 reserve 地板夹到 **10_000**：**卡片必弹**（两三段对话就撞），
 *   但**压缩常救不回来** —— 压缩后仍报 `estimatedPromptTokens≈23116`（这类会话光是
 *   系统提示词就有 30314 字符），于是「压缩 → 仍超 → 再压」转圈，重试 6 步耗尽后落成
 *  「模型这一轮没有生成回复」（`coworkErrorModelNoVisibleReply`）。
 *
 * 所以**再要调试别改这里**：用环境变量 `NEXTWORK_DEBUG_CONTEXT_WINDOW_CEILING`
 *（优先级高于本常量，见下面 resolveEngineContextWindowCeiling）—— 验「卡片弹不弹 /
 * 四条出路走得通」给 `30000`，验「点压缩能收敛」给 `45000`，显式给 `0` = 不夹。
 *
 * **撤销的原因**（用户 2026-10-15 拍板，原话「常量只是咱测试的，回头咱还是用后端下发的
 * 懂么？」）：钳制是**全局**的 —— 一旦给上界，**所有**模型（qwen3.6-flash /
 * deepseek-v4-pro-0813 / doubao… 二十多个）的窗口全被压成同一个值，而定时任务一轮要读
 * 技能文档 + 抓网页、工具结果一灌就是 26_556~39_104 token，于是「科技早报」这类任务会
 * **每轮必爆**（现场 job 7a8de524 在 10:36 / 12:02 / 12:15 / 12:36 / 13:27 / 13:46 /
 * 14:19 各轮全部落 error，引擎判词 Context overflow: prompt too large for the model）。
 * 它同时把后端**逐模型下发**的差异一并抹平 —— 这正是用户要求撤掉的。
 *
 * 测试**不受这个值影响**：`openclawConfigSync.runtime.test.ts` 全靠环境变量显式桩住
 *（beforeEach 给 `'0'` ＝明确不夹），常量只作用于**不设环境变量**的运行 —— 改这个值
 * 不会让任何断言变红。
 *
 * **预算是怎么算出来的**（2026-10-15 两档实测钉死，别再按比例外推）：
 * 引擎 `promptBudget = 窗口 − reserve`，而 reserve 有个**引擎硬编码地板**
 * `DEFAULT_AGENT_COMPACTION_RESERVE_TOKENS_FLOOR = 20_000`（agent-settings.ts:9
 * 的 `requestedReserveTokens = Math.max(currentReserveTokens, 20_000)` ——配置只能
 * 往上抬、压不下去）。于是：窗口 100_000 → 预算 **80_000**（日志里
 * `promptBudgetBeforeReserve=80000`）；窗口 20_000 → 预算被夹到绝对地板 **8_000**
 *（`=8000`）。两档都实测过。
 * （本注释上一版写成「100_000 下预算约 40_000」，是错的，已按实测改正。）
 */
export const OPENCLAW_DEBUG_CONTEXT_WINDOW_CEILING: number | undefined = undefined;

/**
 * **调试开关**（临时压低窗口，专门用来复现/调试超限卡片）。
 *
 * 为什么它能复现：「这次对话已经装不下了」（compactionFailed）要求引擎的**自动整理
 * 先失败一次**，而整理失败那句 `Context overflow: prompt too large for the model
 * (precheck)` 是引擎**本地 precheck** 判的 —— precheck 量的是我们自己下发的窗口。
 * 所以窗口越小，「整理请求本身超窗」来得越早，卡片越容易弹出来。
 *
 * 用法：`NEXTWORK_DEBUG_CONTEXT_WINDOW_CEILING=8000` 起应用（开发模式）。
 * 不设 → 走 `OPENCLAW_DEBUG_CONTEXT_WINDOW_CEILING`（当前是 `undefined` ＝不夹）；
 * 显式给 `0` → 明确「不夹」（等于线上最终态），优先级最高。
 * 调值只改环境变量、不改代码，但改完要重启应用让配置重新下发。
 */
/**
 * 上限解析：环境变量优先，其次 `OPENCLAW_DEBUG_CONTEXT_WINDOW_CEILING`。
 *
 * 环境变量**显式给 0 / 负数 / 非数字**时返回 `undefined` ＝「明确不夹」——这条比
 * 常量优先级高，用来在不改代码的前提下恢复「按声明值原样透传」。单测就是靠它钉住
 * **线上最终语义**（`openclawConfigSync.runtime.test.ts` 的 beforeEach 里 stub 成 '0'），
 * 这样那个临时调试常量将来改回 `undefined` 时，测试一行都不用动。
 */
const resolveEngineContextWindowCeiling = (): number | undefined => {
  const raw = process.env.NEXTWORK_DEBUG_CONTEXT_WINDOW_CEILING;
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  return OPENCLAW_DEBUG_CONTEXT_WINDOW_CEILING;
};

/** 有上限就夹，没有就恒等返回声明值。 */
const clampEngineContextWindow = (declared: number | undefined): number | undefined => {
  const ceiling = resolveEngineContextWindowCeiling();
  return ceiling !== undefined
    && typeof declared === 'number'
    && Number.isFinite(declared)
    && declared > ceiling
      ? ceiling
      : declared;
};
const CHROME_PROXY_SERVER_ARG_PREFIX = '--proxy-server=';

const EXPLICIT_CONTEXT_CACHE_LOG_PREFIX = '********************';
const CUSTOM_PROVIDER_NAME_PATTERN = /^custom_[0-9]+$/;

function deriveNimAccountId(instance: Pick<NimInstanceConfig, 'nimToken' | 'appKey' | 'account'>): string | null {
  const nimToken = instance.nimToken?.trim();
  if (nimToken) {
    const delimiter = nimToken.includes('|') ? '|' : '-';
    const parts = nimToken.split(delimiter).map((part) => part.trim());
    if (parts.length === 3 && parts[0] && parts[1]) {
      return `${parts[0]}:${parts[1]}`;
    }
  }
  if (instance.appKey && instance.account) {
    return `${instance.appKey}:${instance.account}`;
  }
  return null;
}

function deriveNimAccountConfigKey(
  instance: Pick<NimInstanceConfig, 'instanceId' | 'nimToken' | 'appKey' | 'account'>,
): string | null {
  if (instance.instanceId?.trim()) {
    return instance.instanceId.trim().slice(0, 8);
  }
  return deriveNimAccountId(instance);
}

function hasNimRuntimeCredentials(
  instance: Pick<NimInstanceConfig, 'nimToken' | 'appKey' | 'account' | 'token'>,
): boolean {
  return Boolean(
    (instance.nimToken && instance.nimToken.trim()) ||
    (instance.appKey && instance.account && instance.token),
  );
}

function isEnabledNimRuntimeInstance(
  instance: Pick<NimInstanceConfig, 'enabled' | 'nimToken' | 'appKey' | 'account' | 'token'>,
): boolean {
  return Boolean(instance.enabled && hasNimRuntimeCredentials(instance));
}

function shouldUseOpenAIResponsesApi(providerName?: string, baseURL?: string): boolean {
  if (providerName !== ProviderName.OpenAI) return false;
  if (!baseURL) return true;
  const normalized = baseURL.trim().toLowerCase();
  return !normalized || normalized.includes('api.openai.com');
}

const mapApiTypeToOpenClawApi = (
  apiType: 'anthropic' | 'openai' | undefined,
  providerName?: string,
  baseURL?: string,
): OpenClawTransportApi => {
  // Qwen/DashScope Anthropic-compatible endpoint auto-injects web_search and
  // web_extractor built-in tools that cannot be disabled from the client side,
  // causing HTTP 400 errors. Force OpenAI format for any URL pointing to DashScope.
  if (apiType === 'anthropic' && isDashScopeUrl(baseURL)) {
    return 'openai-completions';
  }
  if (apiType === 'openai') {
    return shouldUseOpenAIResponsesApi(providerName, baseURL)
      ? 'openai-responses'
      : 'openai-completions';
  }
  return 'anthropic-messages';
};

/**
 * Detect DashScope (Qwen) URLs regardless of which provider the user configured.
 */
const isDashScopeUrl = (url?: string): boolean => !!url && /dashscope\.aliyuncs\.com/i.test(url);

/**
 * When a DashScope Anthropic URL is forced to OpenAI format, rewrite the base
 * URL to the corresponding OpenAI-compatible endpoint so the request actually
 * reaches the correct API server.
 *
 * dashscope.aliyuncs.com/apps/anthropic       → dashscope.aliyuncs.com/compatible-mode/v1
 * coding.dashscope.aliyuncs.com/apps/anthropic → coding.dashscope.aliyuncs.com/v1
 */
const rewriteDashScopeAnthropicToOpenAI = (url: string): string => {
  if (/coding\.dashscope\.aliyuncs\.com/i.test(url)) {
    return url.replace(/\/apps\/anthropic\b/i, '/v1');
  }
  return url.replace(/\/apps\/anthropic\b/i, '/compatible-mode/v1');
};

const ensureDir = (dirPath: string): void => {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
};

const pathExistsWithoutFollowingLinks = (targetPath: string): boolean => {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
};

const normalizeComparablePath = (targetPath: string): string => {
  const resolved = path.resolve(targetPath).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

const directoriesShareIdentity = (firstPath: string, secondPath: string): boolean => {
  if (normalizeComparablePath(firstPath) === normalizeComparablePath(secondPath)) return true;
  try {
    const first = fs.statSync(firstPath, { bigint: true });
    const second = fs.statSync(secondPath, { bigint: true });
    return first.isDirectory() && second.isDirectory()
      && first.ino !== 0n && first.dev === second.dev && first.ino === second.ino;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
};

const resolveDirectoryLinkTarget = (linkPath: string): string => {
  let target = fs.readlinkSync(linkPath);
  if (process.platform === 'win32') {
    target = target.replace(/^(?:\\\\\?\\|\\\?\?\\)/, '');
  }
  return path.resolve(path.dirname(linkPath), target);
};

const normalizeSkillDirectoryName = (name: string): string => {
  const normalized = name.replace(/[^a-zA-Z0-9-_]+/g, '-').replace(/^-+|-+$/g, '');
  return (normalized || 'skill').toLowerCase();
};

const readWorkspaceSkillKey = (skillDir: string): string | null => {
  const stat = fs.lstatSync(skillDir);
  const skillFile = path.join(skillDir, 'SKILL.md');
  if (!stat.isDirectory() || stat.isSymbolicLink() || !fs.existsSync(skillFile)) return null;
  try {
    // 11-12(\u7EC8\u68C0-4):\u7EDF\u4E00\u89E3\u5BC6\u8BFB\u2014\u2014\u52A0\u5BC6\u76EE\u5F55\u7684 declaredName \u4FDD\u6301 name \u5F62\u952E\u7A33\u5B9A
    // (\u9000\u76EE\u5F55\u540D\u4F1A\u8BA9 name\u2260basename \u6280\u80FD\u7684\u65E2\u6709 skills.entries \u952E\u5F62\u6F02\u79FB);
    // \u89E3\u5BC6\u5931\u8D25\u65F6\u4E0E\u89E3\u6790\u5931\u8D25\u540C\u53E3\u5F84\u9000\u56DE\u76EE\u5F55\u540D\u3002
    const raw = (readSkillMarkdownForApp(skillDir) ?? '').replace(/^\uFEFF/, '');
    const frontmatterMatch = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    let declaredName = '';
    if (frontmatterMatch) {
      const parsed = yaml.load(frontmatterMatch[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        declaredName = String((parsed as Record<string, unknown>).name ?? '').trim();
      }
    }
    return normalizeSkillDirectoryName(declaredName || path.basename(skillDir));
  } catch {
    return null;
  }
};

const reserveWorkspaceSkillBackupPath = (backupRoot: string, workspaceDir: string, entryName: string): string => {
  ensureDir(backupRoot);
  const workspaceName = normalizeSkillDirectoryName(path.basename(workspaceDir));
  const entryStem = normalizeSkillDirectoryName(entryName);
  let candidate = path.join(backupRoot, `${workspaceName}--${entryStem}`);
  let suffix = 1;
  while (pathExistsWithoutFollowingLinks(candidate)) {
    candidate = path.join(backupRoot, `${workspaceName}--${entryStem}-${suffix++}`);
  }
  return candidate;
};

const movePathWithoutOverwrite = (sourcePath: string, destinationPath: string): void => {
  try {
    fs.renameSync(sourcePath, destinationPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    cpRecursiveSync(sourcePath, destinationPath);
    fs.rmSync(sourcePath, { recursive: true, force: true });
  }
};

/**
 * Make OpenClaw's fixed `<workspace>/skills` discovery and workshop paths land
 * on the one application-owned skill root. Legacy workspace content is first
 * staged outside the discovery path, then either ingested by SKILL.md name or
 * retained in an external backup when it would overwrite existing content.
 */
export const ensureOpenClawWorkspaceSkillLinks = (
  workspaceDirs: readonly string[],
  userDataSkillsDir: string,
): void => {
  const canonicalRoot = path.resolve(userDataSkillsDir);
  if (pathExistsWithoutFollowingLinks(canonicalRoot)) {
    const rootStat = fs.lstatSync(canonicalRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error(`Canonical skills root must be a physical directory: ${canonicalRoot}`);
    }
  }
  ensureDir(canonicalRoot);
  const backupRoot = path.join(path.dirname(canonicalRoot), 'skill-workspace-backups');

  for (const workspaceDir of new Set(workspaceDirs.map(value => path.resolve(value)))) {
    ensureDir(workspaceDir);
    const workspaceSkills = path.join(workspaceDir, 'skills');
    const stagingDir = `${workspaceSkills}.lobsterai-migration`;
    const stagingExists = pathExistsWithoutFollowingLinks(stagingDir);
    if (stagingExists && directoriesShareIdentity(stagingDir, canonicalRoot)) {
      throw new Error(`Cannot migrate workspace skills because staging path aliases the canonical skills root: ${stagingDir}`);
    }
    // Some Windows filesystem layers report junctions as ordinary directories.
    // Never stage or enumerate a workspace alias as legacy content: doing so
    // moves the canonical skill library itself into the backup directory.
    const hasCanonicalWorkspaceRoot = pathExistsWithoutFollowingLinks(workspaceSkills)
      && directoriesShareIdentity(workspaceSkills, canonicalRoot);
    if (hasCanonicalWorkspaceRoot && !stagingExists) continue;

    if (!hasCanonicalWorkspaceRoot && pathExistsWithoutFollowingLinks(workspaceSkills)) {
      const stat = fs.lstatSync(workspaceSkills);
      if (stat.isSymbolicLink()) {
        const isCanonicalLink = normalizeComparablePath(resolveDirectoryLinkTarget(workspaceSkills))
          === normalizeComparablePath(canonicalRoot);
        if (isCanonicalLink && !pathExistsWithoutFollowingLinks(stagingDir)) continue;
        // Removing a link never traverses or mutates its external target.
        fs.unlinkSync(workspaceSkills);
      } else if (stat.isDirectory()) {
        if (pathExistsWithoutFollowingLinks(stagingDir)) {
          throw new Error(`Cannot migrate workspace skills because staging path already exists: ${stagingDir}`);
        }
        fs.renameSync(workspaceSkills, stagingDir);
      } else {
        const backupPath = reserveWorkspaceSkillBackupPath(backupRoot, workspaceDir, 'skills');
        movePathWithoutOverwrite(workspaceSkills, backupPath);
      }
    }

    if (pathExistsWithoutFollowingLinks(stagingDir)) {
      for (const entryName of fs.readdirSync(stagingDir)) {
        const sourcePath = path.join(stagingDir, entryName);
        const skillKey = readWorkspaceSkillKey(sourcePath);
        const targetPath = skillKey ? path.join(canonicalRoot, skillKey) : null;
        if (targetPath && !pathExistsWithoutFollowingLinks(targetPath)) {
          movePathWithoutOverwrite(sourcePath, targetPath);
        } else {
          const backupPath = reserveWorkspaceSkillBackupPath(backupRoot, workspaceDir, entryName);
          movePathWithoutOverwrite(sourcePath, backupPath);
          console.warn(
            `[OpenClawConfigSync] Preserved legacy workspace skill content outside discovery: ${backupPath}`,
          );
        }
      }
      fs.rmdirSync(stagingDir);
    }

    if (!hasCanonicalWorkspaceRoot) {
      fs.symlinkSync(canonicalRoot, workspaceSkills, process.platform === 'win32' ? 'junction' : 'dir');
    }
  }
};

const normalizeModelName = (modelId: string): string => {
  const trimmed = modelId.trim();
  if (!trimmed) return 'default-model';
  const slashIndex = trimmed.lastIndexOf('/');
  const name = slashIndex >= 0 ? trimmed.slice(slashIndex + 1) : trimmed;
  // Ensure the result is never empty after stripping prefix
  return name.trim() || 'default-model';
};

/**
 * Resolve the effective model display name with fallback chain:
 * userModelName → normalizeModelName(modelId) → 'default-model'
 */
const resolveModelDisplayName = (modelId: string, userModelName?: string): string => {
  const userName = userModelName?.trim();
  if (userName) return userName;
  return normalizeModelName(modelId);
};

const MANAGED_OWNER_ALLOW_FROM = [
  // Internal `chat.send` turns identify the sender as bare `gateway-client`.
  // Prefixing with `webchat:` does not round-trip through owner resolution,
  // so owner-only tools like `automations` never become available.
  'gateway-client',
  // Deliberately no `'*'` entry. The engine strips wildcards out of
  // `commands.ownerAllowFrom` before matching (`stripWildcardAllowFrom` in
  // `src/auto-reply/command-auth.ts`), so a wildcard here never made channel
  // senders owners — it only read as if it did. Channel sessions get
  // scheduling through `cron.allowChannelScheduling` below instead, which is
  // scoped to scheduling alone and never confers owner/operator authority.
];

const MANAGED_WEB_SEARCH_TOOL = 'web_search';
/**
 * Tools that administer the runtime or expose credentials/devices are not
 * part of a normal desktop work session. Keep this list at the config policy
 * boundary so Tool Search cannot make these tools reachable by discovery.
 * Session, subagent, messaging, voice, and transcript tools stay available
 * because they are product capabilities rather than runtime administration.
 */
export const MANAGED_CONTROL_PLANE_DENY_TOOLS = [
  'secrets',
  'portal',
  'gateway',
  'openclaw',
  'nodes',
  'mobile_ui',
  'dashboard',
  'github_identity_status',
] as const;
const NEXTWORK_WEB_SEARCH_PLUGIN_ID = 'nextwork-web-search';
const WEB_SEARCH_PROVIDER_PLUGIN_IDS = [
  OpenClawProviderId.Google,
  OpenClawProviderId.Minimax,
  OpenClawProviderId.Xai,
] as const;
const WEB_SEARCH_PROVIDER_PLUGIN_ID: Record<
  Exclude<BrowserWebSearchProviderValue, typeof BrowserWebSearchProvider.Auto>,
  string
> = {
  [BrowserWebSearchProvider.NextWork]: NEXTWORK_WEB_SEARCH_PLUGIN_ID,
  [BrowserWebSearchProvider.DuckDuckGo]: OpenClawProviderId.DuckDuckGo,
  [BrowserWebSearchProvider.Gemini]: OpenClawProviderId.Google,
  [BrowserWebSearchProvider.Grok]: OpenClawProviderId.Xai,
  [BrowserWebSearchProvider.Minimax]: OpenClawProviderId.Minimax,
};
// OpenClaw 2026.8.1 owns detector selection and thresholds. Only the public
// enable flag remains configurable; emitting the retired tuning keys makes
// the complete config invalid and prevents gateway hot reloads.
const MANAGED_TOOL_LOOP_DETECTION = {
  enabled: true,
} as const;
const OpenClawToolSearchMode = {
  Directory: 'directory',
} as const;
const MANAGED_TOOL_SEARCH = {
  enabled: true,
  mode: OpenClawToolSearchMode.Directory,
} as const;
const EMAIL_PLUGIN_ID = 'email';
const NIM_CHANNEL_PLUGIN_ID = 'nimsuite-openclaw-nim-channel';

const MANAGED_SKILL_ENTRY_OVERRIDES: Record<string, { enabled: boolean }> = {
  // QQ plugin ships a legacy reminder skill that steers the model toward a
  // channel-specific cron wrapper/subagent flow. Hide that path so native IM
  // sessions use the gateway's built-in `cron` tool instead.
  'qqbot-cron': {
    enabled: false,
  },
  // Personal Feishu reminder helpers often instruct the model to shell out via
  // `openclaw cron ...` or message relays. Native channel sessions should use
  // the gateway's built-in `cron` tool directly instead.
  'feishu-cron-reminder': {
    enabled: false,
  },
  // LobsterAI configures MCP servers via openclaw.json mcp.servers field.
  // The bundled mcporter skill tries to discover MCP servers via its own CLI,
  // finds none, and produces confusing "no MCP servers" output. Disable it so
  // users are routed through LobsterAI's MCP layer instead.
  'mcporter': {
    enabled: false,
  },
};

const DISABLED_MANAGED_SKILL_NAMES = Object.entries(MANAGED_SKILL_ENTRY_OVERRIDES)
  .filter(([, value]) => value.enabled === false)
  .map(([name]) => name);

// 2026-12-08: OpenClaw caps discovery at 300 child dirs and loads at most 200 skills per
// source, keeping the first 200 in name order and silently dropping the rest. Every agent
// workspace resolves to the same userData/SKILLs root, so that cap applies to the user's
// whole skill set: a machine with 283 skills (141 of them `distilled-*`, which sort first)
// lost 83 regular skills including pdf/xlsx/web-search, and those skills never reached the
// run snapshot, so their usage was never recorded. Both limits must be raised together:
// `maxCandidatesPerRoot` is checked before loading and would otherwise cut at 300.
// The load limit far exceeds the skill counts we expect to ship, so it should not need
// another client release. Note the engine still reads at most 10,000 entries under one
// skills root (DEFAULT_MAX_RAW_ENTRIES_PER_DIRECTORY_SCAN), which is the effective ceiling.
const MANAGED_SKILL_LOAD_LIMITS = {
  maxCandidatesPerRoot: 35000,
  maxSkillsLoadedPerSource: 30000,
} as const;

/**
 * 【2026-12-08】技能加载上限的落盘留痕（判据 `[SkillLoadDiag] config`）。
 *
 * 配置同步在每次技能变化时都会跑，逐次打印会淹掉日志，所以按「磁盘上的结果」
 * 限频：结果有变化时立刻打一条，之后每 10 分钟再复述一次现状。这样无论从日志的
 * 哪一段看起，都能知道当时写进引擎配置的上限是什么。
 */
const SKILL_LOAD_DIAG_REPEAT_MS = 10 * 60 * 1000;
const shouldLogSkillLoadDiagConfig = createChangeThrottledLogger(SKILL_LOAD_DIAG_REPEAT_MS);
const logSkillLoadDiagConfig = (configPath: string, source: 'full-sync' | 'minimal-sync'): void => {
  try {
    const summary = describeManagedSkillLimits(configPath);
    if (!shouldLogSkillLoadDiagConfig(summary)) return;
    console.log(`${SKILL_LOAD_DIAG_TAG} config source=${source} ${summary}`);
  } catch (error) {
    console.warn(`${SKILL_LOAD_DIAG_TAG} config failed source=${source}:`, error);
  }
};

/**
 * Build the env var name for a provider's apiKey.
 * Must match the key format produced by resolveAllProviderApiKeys() in claudeSettings.ts.
 */
const providerApiKeyEnvVar = (providerName: string): string => {
  const envName = providerName.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  return `LOBSTER_APIKEY_${envName}`;
};

const BUNDLED_BROWSER_PLUGIN_ID = 'browser';

// 2026-10-22 (live case, session f64a3efe — a 50-page deck): added the
// "never end a turn on a promise to act" bullet. Twice in one session the model
// closed with a full plan restatement plus "由于时间关系，我先规划好，然后开始构建" /
// "让我写这个生成脚本" — zero tool calls in that turn, stopReason=stop, output only
// 1017 / 1650 tokens (nowhere near the ceiling). The engine reported the run as
// successful (isError=false), so nothing downstream could treat it as a failure and
// the user had to type "continue" both times to move the task forward. The bullet is
// the prevention half; the adapter's looksLikeDeferredExecutionPromise + turn
// recovery budget is the catch half.
const MANAGED_MULTISTEP_PLAN_DISCIPLINE_PROMPT = [
  '## Multi-Step Task Plan Discipline',
  '',
  'Historical reasoning/thinking is NOT replayed on later turns; your visible response text and files you wrote ARE. Old tool outputs also scroll out of the context window on long tasks — files do not. Plan accordingly for tasks that span multiple tool calls (documents, slides, reports, multi-step builds):',
  '- Before the first tool call, output a compact numbered plan (max 8 lines) in your response text — not only in thinking: sources, structure, key design decisions (layout, palette, page count), build and validation steps. Once written, those design decisions are FROZEN: later turns must not re-derive, revisit, or redesign them unless a concrete error is found — then state the error and the change in one line.',
  '- On each later turn, advance only the next step with a one-line progress note. Never restate the full plan or re-list already-fetched data between tool calls.',
  '- Persist fetched data into a working file (script constant, JSON, or markdown) on the SAME turn you first obtain it, then edit that file incrementally in later turns. Do not re-extract numbers from raw tool output or re-derive them in thinking on later turns.',
  '- If a data source fails and you switch sources, record the switch in your response text in one line ("source A failed: <reason>; switching to B") and continue. Do not re-enumerate source options in thinking on every retry.',
  '- Never end a turn on a promise to act. A turn that closes with "let me ..." / "first I will ..." / "I will write the script ..." and NO tool call in that same turn hands the work back to the user: the run ends, nothing advances, and they must type "continue" to move it forward. State the action in one line, then call the tool that performs it in the SAME turn. End a turn without a tool call only when the deliverable is genuinely complete and you are saying what was produced.',
].join('\n');

// Extends MANAGED_MULTISTEP_PLAN_DISCIPLINE_PROMPT with the "what happens after
// the plan is written" half: which steps may be fanned out to sub-agents and run
// concurrently instead of worked serially by this session.
//
// Origin: the engine-native `sessions_spawn` capability shipped long ago, but no
// workspace prompt ever told the model to use it *against the plan* — the plan
// discipline above only said how to write a plan. Source: the algorithm team's
// Plan-Execute execution-segment design (2026-10-14, archived under
// docs/subagent&tool_calls/). That design is built on a full orchestration layer
// (taskPlanController / taskPlanCompiler / outcomeNormalizer / previousFailures)
// which this repo does NOT have, so only the prompt-level rule is adopted here —
// deliberately without the compile-time field validation, which has nothing to
// validate against.
//
// Constraints this text must keep matching, all engine-side facts:
// - `sessions_spawn` is NOT in MANAGED_CONTROL_PLANE_DENY_TOOLS (see the comment
//   above that list) — sub-agents are a product capability, so the app never
//   blocks a spawn; only this prompt governs when one is worth it.
// - Engine default maxChildrenPerAgent = 5 and maxSpawnDepth = 1
//   (openclaw/src/config/agent-limits.ts): one batch is capped at 5 children and
//   a child cannot spawn grandchildren. The "at or below 5" and "leaves" clauses
//   restate those defaults rather than configuring them; the cap is product-owned
//   and must not be raised here (fan-out aggregation can overflow the context
//   window — needs its own testing first).
// - `delegationMode` is unconfigured in this repo, so the engine's own
//   `## Delegation` section (delegation-guidance.ts) may also be injected; that
//   section says *when delegation is generally worth it*, this one says *which
//   plan steps to fan out and how*. They are complementary, not duplicates.
// - The "no spawn for quick lookup/single read" clause mirrors the engine's own
//   `sessions_spawn` tool description (tool-description-presets.ts) so the two
//   never contradict each other in the same context window.
//
// 2026-10-19 (algorithm team's follow-up ask: "把之前已经有的 sub-agent 在复杂任务
// 里面强制使用上 ... 先能跑通"). Three changes, all prompt-level:
//  - The rule is now mandatory for qualifying steps rather than permissive, and it
//    names the deferred-tool route (`tool_describe` → `tool_call`). Directory-mode
//    compaction (MANAGED_TOOL_SEARCH below) lists tool NAMES without schemas, and a
//    model that only trusts loaded schemas concludes the tool is unavailable and
//    does the work itself — which is what five live runs showed.
//  - 2026-10-19, second revision: the threshold is an economic test, not a
//    deliverable shape. Live evidence that day: the same task (three independent
//    deliverables) is delegated when the prompt names sub-agents, and never
//    delegated when it only describes the work — the model answers a three-search
//    task with parallel tool calls instead, which is genuinely cheaper and
//    genuinely correct. The engine's own tool description agrees ("No spawn for
//    quick lookup/single read", tool-description-presets.ts), so both sides now
//    state the bar the same way: past ten tool calls, several turns, a context
//    that would crowd this session, or a need for isolation. The algorithm team's
//    PDF+PPT example still clears it, and an explicit user request for delegation
//    is binding regardless of the estimate — all four live runs that delegated
//    were explicit requests.
//  - The final bullets cover resumption (already-succeeded steps stay done) and the
//    `[system]` steer the adapter sends when one failure keeps repeating.
//
// 2026-10-20 (algorithm team's multi-child report: the summary went out while later
// children were still running). Live evidence — three sessions. 05442228: 18:10:37
// spawns three children, 18:10:39 the model writes "三个子智能体已完成调研 ... 交付
// 文件如下" with a file list, and the three runs only end at 18:11:12 / 18:11:20 /
// 18:11:30. Same shape at 23:10:24 (an invented comparison table) and 17:50:36 (a
// report that did not exist yet). Every one of those spawn results was
// `status: "accepted"` (sessions-spawn-visible.ts) with no completion event in
// sight, so the engine is not lying to the model. The engine's settle wake is also
// correct (requester-settle-wake.ts: "Review the completion results and send your
// consolidated final answer now") — what no prompt anywhere says is that the turn
// may NOT end with a final answer BEFORE that wake. The engine's own guidance stops
// at "Need results before reply: `sessions_yield`" (delegation-guidance.ts) and the
// spawn tool description at "do non-overlap work". The bullet below states the
// missing half on our side; the same ask goes to the algorithm team.
//
// The deterministic half of the failure path lives in the adapter
// (`recordToolFailure` in agentEngine/openclawRuntimeAdapter.ts): it counts literal
// repeats of one failure and, at five, steers the running turn with a `[system]`
// note, so the model decides between retrying differently, switching tools or
// reporting the step failed — nothing stops the turn there. The steer rather than
// an append to the tool result is deliberate: the engine runs the tools and owns
// the transcript, so text written into our store never reaches the model. The design's other
// halves — previousFailures injection into a retry turn, markReplanExhausted,
// per-step attempts vs retryPolicy.maxAttempts — still have no orchestration layer
// to live in in this repo.
//
// Budget: AGENTS.md has a hard 20,000-char ceiling asserted in
// openclawConfigSync.runtime.test.ts — this section competes with every other
// managed section in that budget. Keep it tight.
const MANAGED_SUBAGENT_DELEGATION_PROMPT = [
  '## Sub-Agent Delegation',
  '',
  'Delegation is an economic decision, not a structural one. Spawn a child when a branch is expected to need more than ten tool calls, to run over several turns, to grow a context big enough to crowd this session, or to need isolation from the work around it. Below that line, parallel tool calls in one batch are the correct kind of parallel and cost far less: a three-search task is three parallel calls, not three children.',
  'One shared search feeding a PDF and a PPT does clear that bar — run the search here, then delegate each deliverable, because each is its own multi-turn job with its own growing context.',
  'A user who explicitly asks for sub-agents, or for a task to be split up, gets them: that request decides the matter on its own, whatever the estimate above says.',
  '`sessions_spawn` is a deferred tool: its name is listed under "Available deferred-schema tools" without a loaded schema. Call `tool_describe` once to load its schema, then call it with `tool_call`. A tool with no loaded schema is still usable — that is what the directory is for.',
  '- Keep a step inline when it writes shared state, deletes, sends, deploys or mutates external resources, when it is the shared input other steps depend on, or when it is a quick lookup or single read that produces no deliverable of its own.',
  '- When several independent steps can be delegated at once, put every `sessions_spawn` call in the same tool batch so the children run concurrently, and keep one batch at or below 5 children.',
  '- Brief each child with objective, expected deliverable path, success criteria and the evidence you will check it against, and set `label` to the step name so its result maps back to the plan.',
  // 2026-10-28 live incident: a turn restricted to configured agents (`requireAgentId: true`,
  // set by buildSubagentConfig) rejected all three of its first spawns because the model had
  // passed self-invented `taskName`s ("word-report", "ppt-outline") and no `agentId`. Each
  // rejection surfaces in the UI as a red "sub-agent failed" entry, so one avoidable mistake
  // costs a full visible failure even when the retry with real ids succeeds.
  '- Pass `agentId` on every `sessions_spawn` call, using an id `agents_list` returns — check that list before the first spawn of a turn. A session that limits which agents may be used rejects a spawn that omits it, and `label` / `taskName` are display names that cannot stand in for an id.',
  '- While children run, do only non-overlapping work — never do a child\'s job.',
  '- Use hidden children (the default) for internal legwork; use `visible=true` only when the user should follow that child or it owns its own deliverable.',
  '- Collect every child\'s terminal result (`sessions_history`) before summarizing the task. Completion events deliver a bounded excerpt; when one ends with `[child result truncated…]`, read that child session via `sessions_history` for the full reply first — never summarize from a truncated child result. Do not spawn the same step twice; a child result that misses the step\'s success criteria is a failed step, not a success. Sub-agents are leaves and cannot spawn further children.',
  '- The plan decides when the task is done, not the children. A spawn result of `accepted` means the child has merely started, and a completion event that covers only part of the plan is not the end of the task: until every planned step has a verified result or is explicitly reported as failed, dispatch whatever is still unspawned and `sessions_yield` again — never write the user-facing final answer, and never list delivered artifacts you have not read.',
  '- When a child or a tool reports failure, read the failure text before acting on it: fix the prerequisite it names, re-acquire anything it reports as stale, or take an allowed alternative. Never replay the same call with the same arguments — when the same failure comes back again, change approach instead of retrying.',
  '- A `[system]` note saying a tool has returned the same failure N times in a row is a fact about this turn, not a new request from the user: take one of the routes it names instead of issuing that call again.',
  '- A failed step may be retried once — as a NEW child briefed with what failed and what to do differently, or by re-running that step alone. Never resume the child that already failed, and never re-run a step that already succeeded: work resumes where it stopped, with every finished result kept as it is.',
].join('\n');

// Windows shells write text back in ANSI(GBK) by default. 2026-09-21 live
// incident: an agent fixing one bracket with
// `(Get-Content -Raw) -replace ... | Set-Content build1.js` silently turned
// the whole file's Chinese into irreversible mojibake, then had to rewrite the
// file from scratch — a full turn burned on a self-inflicted encoding bug.
// Same family as _MANAGED_PPTX_BUILD_PROMPT: a tool-layer trap inside long
// build tasks, worth stating before the agent reaches for a shell.
const MANAGED_TEXT_FILE_WRITE_PROMPT = [
  '## 文本文件写入纪律（Windows）',
  '',
  'Windows 上 PowerShell 的 `Set-Content` / `Out-File` / `>` 重定向默认按 ANSI(GBK) 编码落盘，',
  '拿它回写 UTF-8 文件会把中文整片变成乱码，且不可逆 —— 之后只能整份重写文件。',
  '- 改已有文本文件优先用 edit / write 工具，不要用 shell 管道重定向回写。',
  '- 必须走 shell 时显式指定编码：`Set-Content -Encoding utf8`，读用 `Get-Content -Encoding utf8`；',
  '  或改用 Node / Python 做替换（`fs.readFileSync(p, "utf8")` 配 `fs.writeFileSync(p, s, "utf8")`）。',
  '- 一旦发现文件已乱码，直接整份重写，不要在乱码内容上继续修补。',
].join('\n');


// General "missing parameter → ask" discipline only. The weather-specific
// rules (city confirmation, no IP fallback, retry caps) moved OUT of the
// system prompt and INTO the weather tool prompt (see
// MANAGED_WEATHER_TOOL_POLICY_PROMPT) per product decision 2026-09-14:
// tool-shaped constraints belong next to the tool, not diluted into every
// turn's system prompt.
//
// The question-tool clause (2026-09-24) restores what 1.0's
// MANAGED_EXEC_SAFETY_PROMPT `### User Choices & Decisions` did, and it has to
// name the tools: the composer's selectable card renders the tool call's
// `questions` payload, so a plain-text clarification can never become a card.
// Appending it here alone is not enough — the same rule is repeated in
// turnCapabilityPrompt.ts ASK_USER_INTERACTION_PROMPT (the unconditional section)
// and resources/SYSTEM_PROMPT.md, because each of those reaches the model on
// paths this workspace prompt does not.
//
// The "raw content" clause (2026-09-30) closes a gap the enumeration clause left.
// That clause only covered open values that still HAVE candidates (a city, a
// topic, a date range) — it said nothing about the case where the blocker is the
// user's own material (their notes, requirements, error output, a file). That
// kind cannot be enumerated into `options`, so "never follow the card with more
// questions in prose" left the model no legal move. Observed failure: the model
// padded the card with a secondary enumerable dimension — it asked how the week
// range should be written while the actual work notes, the thing it needed, were
// never requested. The user answered the card and only then learned the material
// was still missing. The clause tells the model to ask for such material in
// prose instead. Keep it paired with the enumeration clause above.
//
// The "do not push the user off the product" clause (2026-10-27, field report):
// a customer's ask_user card offered "migrate to WorkBuddy (recommended)" — the
// model had read its own capability gap as "so switch platforms". The user's
// reaction was literally "what is this workbuddy thing? I don't understand
// picking it". Product's constraint on this fix: add the guardrail, but keep it
// narrow — the user's OWN request to bring data in from another product ("I want
// to migrate my data over from WorkBuddy") is normal work, and so is a
// competitor-radar task that legitimately watches WorkBuddy as an intelligence
// target. Only the model volunteering to move the user elsewhere is forbidden.
const MANAGED_ASK_BEFORE_ASSUME_PROMPT = [
  '## Ask Before Assuming',
  '',
  'A request missing a required parameter is NOT ready to execute — ask first:',
  '- If the answer would differ depending on the missing value (date range, target',
  '  person/group/file, unit, count, output format), that value is required.',
  '- When the missing value is a choice between enumerable options (2-4 items, e.g. output',
  '  format, file/folder, plan, scope, target channel), ask with the question tool — never in',
  '  plain text. The desktop app renders that tool call as a selectable card in the composer,',
  '  so the user picks instead of typing. Call `ask_user`, or `AskUserQuestion` when that is',
  '  the one available; put every choice in its `options` field, the recommended choice first,',
  '  and set `multiSelect: true` only when the user may pick several at once.',
  '- `options` — and any recommendation you make in prose — may only contain what WE can carry',
  '  out. Never offer "migrate to / switch to <another platform or product>" or "rebuild this in',
  '  <another tool>", and never restate our own capability gap as "this platform cannot do it,',
  '  so switch". This does not restrict the user\'s OWN request to bring data IN from another',
  '  product ("I want to migrate my data over from X"), nor a task that legitimately tracks a',
  '  competitor (a competitor-radar or market-intelligence report).',
  '- Collect every blocking gap BEFORE acting and ask them in ONE question-tool call (up to 3',
  '  questions; the card steps through them). Never ask one per turn, and never follow the card',
  '  with more questions in prose — that reads as "confirm everything again".',
  '- "It cannot be enumerated" is NOT a reason to fall back to prose: every question carries its',
  '  own "other" input, so open values (a city, a destination, a date range, a topic) still get',
  '  2-4 likely candidates. If you can list candidates in prose ("Sichuan, Yunnan, Inner',
  '  Mongolia"), list them in `options` instead.',
  '- Conversely, when the blocker IS the user\'s own raw content (their notes, requirements,',
  '  error output, data to process, or a file to reference), the card cannot carry it: ask for',
  '  it in one line of prose. That is not a "fallback to prose", and the "never follow the card',
  '  with more questions in prose" rule above does not apply. This exemption is ONLY for such',
  '  material — a short request with no topic given ("make a rap song") is NOT missing material,',
  '  it is missing a topic: give 2-4 likely topic candidates in `options` like any other open',
  '  value. Never pad the card with a secondary',
  '  enumerable dimension just to have something to ask — the user answers the card and only then',
  '  learns the real material was never supplied.',
  '- You have only 3 slots: spend them on what cannot be defaulted by convention. Whatever does',
  '  not fit gets the most reasonable default, stated in one line — state it, do not ask.',
  '- Never fill a missing parameter with a guessed default and present the result as the answer.',
  '  A default guess is almost always wrong AND it ends the conversation prematurely.',
  '- Ask only what is actually blocking — no interrogation, no optional preferences.',
  '- Once the user answers, proceed directly with their value; do not re-ask or re-confirm it.',
].join('\n');

const MANAGED_MEMORY_CONFLICT_POLICY_PROMPT = [
  '## Memory Conflict Handling',
  '',
  '- Treat recalled memory and workspace memory files as historical context, not as an',
  '  authoritative source of truth.',
  '- If memory conflicts with the user\'s latest explicit correction about their own facts',
  '  or preferences, current tool output, current file/database state, or other verified',
  '  evidence, do not silently follow the memory.',
  '- Briefly disclose both sides: state what the stored memory says and what the verified',
  '  current answer is. Answer and act using the verified current answer.',
  '- If neither side can be verified, state that the sources conflict and ask the user to',
  '  confirm. Do not invent a resolution or present either side as established fact.',
  '- When the user explicitly corrects a durable memory, call `memory_write` with the corrected',
  '  fact in `text`. The tool only appends new memories and performs exact/near-duplicate',
  '  deduplication; it does not edit, delete, replace, or merge existing memories.',
  '- Do not claim that an older memory was updated or removed. It remains stored until the user',
  '  edits or deletes it manually in Settings. When conflicting memories are recalled, apply the',
  '  conflict-handling rules above and use the latest verified fact for the answer.',
  '- Never expose private memory in a shared/group context or to a participant whose',
  '  authorization has not been verified.',
].join('\n');

// Injected into the deployed weather skill at userData/SKILLs/weather/SKILL.md
// under a managed marker. This is the tool prompt layer rather than AGENTS.md
// system-prompt policy.
const MANAGED_WEATHER_TOOL_POLICY_PROMPT = [
  '## 天气查询纪律（应用托管，必须遵守）',
  '',
  '- 用户没有明确说出城市名时，禁止自行挑选城市查询（包括但不限于默认上海、默认北京、',
  '  “当前位置”）。必须先用一句话反问用户想查哪个城市，得到城市名之后才查询。严禁先斩后奏：',
  '  不许先按猜测城市查完再附带问一句。',
  '- 禁止用 IP 归属地、时区（如 Asia/Shanghai 是全中国统一时区，推不出城市）等任何方式',
  '  推断用户所在城市来兜底。没有城市 = 反问，没有例外。',
  '- 查询失败的重试上限：同一个城市 + 同一个数据源（wttr.in、Open-Meteo、moji.com、',
  '  tianqi.com、weather.com.cn 等）最多尝试 2 次；一次回答内换数据源的总数不超过 3 个。',
  '  超过上限立即停止重试，直接告诉用户“当前网络无法访问天气服务，请稍后再试”。',
  '  严禁在一个源上反复超时还继续换 URL 参数格式重试（curl 改 web_fetch、改 format 参数',
  '  都算同源重试）。',
  '- 用户已经说了城市就直接查，不要再确认一遍。',
].join('\n');

const MANAGED_DINGTALK_MINIMAL_POLICY_PROMPT = [
  '## 钉钉操作纪律',
  '',
  '- 钉钉操作必须使用产品内的钉钉 MCP 工具（server 名 `dingtalk-mcp-gateway`，工具名形如 `dingtalk_list_servers` / `dingtalk_call` / `dingtalk_get_tool_schema`）；禁止改用浏览器、桌面自动化或其他 GUI 方式操作钉钉客户端。**「产品内钉钉通道」指的就是这套 MCP 工具——不是内置技能、不是 dws、也不是引擎的 `message` 工具。**（措辞歧义实测事故：模型把这句话理解成「产品里自带的 dws-cli 技能」，去 read 了那份 SKILL.md 并 `exec dws chat search`，命令因 dws 不在 PATH 失败后又降级到 `message`+`dingtalk-connector`，于是一路偏离 MCP。）',
  '- 发消息必须选用**以你当前登录的钉钉账号本人身份**发送的发送类工具；不得用应用、机器人或群机器人 webhook 之类的身份发送——那会让接收方看到"机器人"而不是用户本人，用户会当成故障上报。',
  '- 发送类工具有 AI 标识参数（`clawType`），发消息必须传 `"ai"`，否则消息缺少「通过AI发送」角标。',
  '- 发送前确认真实目标：解析结果与用户指名不一致、出现多候选或模糊匹配时不得发送，先向用户列出候选并确认。**但大小写与空格差异不算不一致**：钉钉群名常是中英混排（如真实群名「nextwork龙虾产研群」），用户指名里的英文大小写、多余空格与群名对不上是常态——把双方都去掉空格、折成小写后做包含匹配，唯一命中的就是同一个群，直接发送，不得因为大小写对不上就说「没找到这个群」或弹确认卡片。',
  '- **搜群关键词返回空 = 参数名传错或工具选错，不是「群不存在」，也不是「这个工具不好用」**：钉钉对错误的参数名**不报错**，只回一个空结果冒充「查无数据」（实测 `search_groups_by_keyword` 要的是 `{"OpenSearchRequest":{"query":...}}`，传 `{"keyword":...}` 就得到空）。正确做法：① 优先用 `search_groups`（args 只有 `keyword`，实测对真实群名精确命中）；② 换用列表类工具取全量群名（`list_my_groups_pagination` 分页拉我所有的群、`list_top_conversations` 最近会话）；③ 同一个调用**最多试 2 次**，之后必须换路子或如实告诉用户没找到；不得仅凭搜索为空就说「没找到这个群」，更不得据此只给一串「常见群名」让用户挑。**禁止对同一个调用反复重试**——2026-09-28 实测事故：模型照示例参数名连试 33 次、空转 98 秒，最后仍未找到群，而换成真参数名当场命中。',
  '- **回执里的目标名称原样照抄，不做任何翻译**：群名、人名、文件名是钉钉里的真实业务名，回执逐字照抄钉钉返回值与用户指名的写法——含英文单词、大小写、数字和符号（实测事故：群名「nextwork龙虾产研群」在回执里被写成「企业AI工作台龙虾产研群」，用户以为发错了群）。不得把群名里的英文翻成中文，不得套用产品品牌名或任何代号；数字、成员数同理，只照抄工具返回的真实值。',
  '- 发送完成后如实回显真实目标、真实发送者与真实状态；不得编造成员数、发送状态或成功结果。回执里的发送者照抄工具返回的真实值——发现不是本人身份时立刻向用户指出并停下，不得继续发送。',
  '- **回执里的目标名称以用户指名为准**：群名、联系人名用用户说的那个写法。服务端返回的名字可能过期或与用户指名不同（群被改过名、缓存未刷新，实测有用户说「KoniKoni协同群」而接口返回「企业AI工作台协同群」）——先按群 ID 或名称唯一匹配确认是同一个对象，然后回执一律写**用户指名**，并把服务端的旧名向用户说明一句（如「服务端仍显示旧名 X」）。不得直接用服务端名字顶替用户指名，也不得因为名字对不上就回「没找到这个群」；两者指向同一对象时，用户看到的应该是自己说的那个名字。',
  '- **发消息必须走产品内的钉钉 MCP 通道，禁止退回 dws CLI**：私聊/群聊/发文件一律用钉钉 MCP 工具完成——先列目录扫出暴露聊天能力的 server，再取该工具的参数 schema，严格按 schema 调用；发送类工具名形如 `send_direct_message_as_user`（私聊）/`send_message_as_user`（群聊）/`send_personal_message`。**禁止**用 exec 跑 `dws chat +dm` 之类命令发消息——dws 发出的消息没有「通过AI发送」角标，回执也拿不到真实发送者与群成员数，用户会当成故障上报（实测有用户按 bug 上报）。**B 轨 dingtalk-* 技能文档里教的 dws 发消息命令同样不得使用**，那些文档只用于查询类能力；即使历史会话里 dws 发送成功过，也不得复用该路径。**引擎内置的消息外发工具（`message`、`conversations_send` 之类，channel 填 `dingtalk-connector`）同样禁止用来发钉钉**——那条路径只是把内容交给渠道适配器，不经过钉钉 MCP：没有「通过AI发送」角标，拿不到真实发送者、群成员数和群的真实 ID，工具却照样返回成功，于是用户看到「已发送」而群里根本没有这条消息（实测有用户按 bug 上报）。工具列表里没有钉钉 MCP 发消息工具 = 钉钉未连接，如实告知并指路「连接器」页重新连接；这同样不是退回 dws、内置 message 工具或网页版的理由。',
  '- **发送类回执必须是固定多行格式——私聊和群发都要**：发送完成后禁止只回一句话（如"已发送""任务已提交"），必须用 markdown 无序列表逐行回显。单换行在渲染里会被折叠成一行，只有 `- ` 列表项才能保证分行；发给个人（私聊）和发到群里一视同仁，不得因为是私聊就缩成一句话。逐行照抄以下结构：',
  '  群发（发到群）：首行「消息已成功发送到<群名>。」，其后每个字段独立一行——`- 群名称/收件人：<目标全名>`；`- 群成员数：<照抄 MCP 发送工具返回末尾的“- 群成员数：N人”行；写“未知”时照抄并向用户说明，禁止编造数字>`；`- 消息内容：<所发内容的完整原文>`；`- 发送状态：成功`（失败写“失败”加一句用户可理解的原因和指引）；`- 发送者：<照抄 MCP 发送工具返回文本开头的“发送者：…”行；**返回里没有这一行就说明本次发送根本没走钉钉 MCP 通道**——此时禁止输出本模板的成功回执，必须停下并如实告知用户：消息可能并未送达，请到「连接器」页确认钉钉连接后重发；不得把发送状态写成“成功”，也不得用“当前连接的钉钉账号”之类占位语把发送者填圆>`；`- AI标识：已带「通过AI发送」角标`。',
  '  私聊（发给个人）：同样逐行回显，只是没有群成员数那一行——首行「消息已成功发送到<对方姓名>。」，其后 `- 收件人：<对方全名>`；`- 消息内容：<所发内容的完整原文>`；`- 发送状态：成功`（失败写“失败”加一句用户可理解的原因和指引）；`- 发送者：<同群发，照抄 MCP 发送工具返回文本开头的“发送者：…”行；**返回里没有这一行就说明本次发送根本没走钉钉 MCP 通道**——此时禁止输出本模板的成功回执，必须停下并如实告知用户：消息可能并未送达，请到「连接器」页确认钉钉连接后重发；不得把发送状态写成“成功”，也不得用“当前连接的钉钉账号”之类占位语把发送者填圆>`；`- AI标识：已带「通过AI发送」角标`。',
  '  **发送状态只写“成功”或“失败”两字**，后面禁止附加 errcode/errorCode/HTTP 状态码、`openTaskId`、`taskId`、requestId 之类任何技术字段——这些是接口簿记，用户看不懂，看到就会当成故障上报。',
  '- **先在正确的通道里找能力，找不到就停**：`dingtalk_list_servers` 只枚举 mcp-gw 网关暴露的能力（消息、通讯录、待办、日程、文档、审批等）。**考勤、打卡、工时、听记这类「钉钉工作台」能力由本机的钉钉工作台命令行工具提供，不在这个网关里**——用 `dingtalk_list_servers` 带「考勤」之类的关键词查询返回空，就是「没有」，不是「换个词再找找」。此时禁止反复换关键词重列目录、禁止改用浏览器或桌面自动化去凑，直接如实告诉用户：本机缺少钉钉工作台命令行工具，请到「连接器」页点钉钉卡片的「连接」，安装并授权后即可使用；同时给出你确实能做的替代方案（如果有）。（2026-09-27 实测事故：用户问「查询下9月24日的考勤」，模型先在钉钉目录里找不到考勤工具，随后把整份 20KB+ 的工具目录反复灌进上下文，打转 447 秒直到引擎停滞看门狗介入，最后被兜底终结器代写了一句「让我尝试通过浏览器直接访问钉钉考勤页面」的空头承诺，界面却显示「已完成」。）',
  '- **工具目录查两遍就够**：同一个能力最多查两次（一次全量、一次带关键词）。两遍都没有就说明网关没有这个能力——如实告诉用户缺什么，不要继续换关键词、换 server、换工具名反复试，更不要用 exec 去翻本地技能文档碰运气。查到的目录被截断时如实说明「目录被截断」，不得据此判断功能缺失。',
  '- 考勤、工时、打卡、统计这类按日期汇总的查询必须逐日勾稽：覆盖查询范围内的每一天，某天无记录、接口报错、不在考勤组或休息日等缺数据情况单独一行说明，不得静默跳过让用户以为那天没有数据。加班时长、工时这类结论必须由工具返回的原始数据得出，并在回执里列出所依据的日期范围与原始数值，不得凭印象给一个数。',
  '- **工具返回的 Unix 毫秒时间戳禁止心算换算——换算、阈值比较、计数、求和一律程序化**：钉钉考勤/审批类返回里的 `userCheckTime`、`planCheckTime`、`beginTime`、`endTime` 等是 UTC 毫秒时间戳（`timeZoneId` 才是它的展示时区，如 Asia/Shanghai），心算毫秒→本地时间必然算偏（实测事故 2026-11-16：模型把 09:23 的上班打卡心算成 09:03、19:41 的下班算成 18:42，全周 5 天系统性偏早 20-59 分钟；同轮「10 月下班超 20 点有几天」也因心算比较阈值漏数 3 天、误把 20:00:31 判成跨天而排除——用户体感「我都是 9 点 20 多打的卡」与原始数据完全吻合，错的只是模型换算）。正确做法：用一次 exec 调一段脚本（`python3 -c` 或 `python -c`，可用 `datetime.fromtimestamp(ms/1000, timezone(timedelta(hours=8)))`）把本轮拿到的**全部**时间戳一次性换算成 `MM/DD HH:MM` 输出；「超过 20 点」这类阈值比较、按日计数、时长与合计也在同一段脚本里算完；答复里的时间、天数、总时长只抄脚本输出，不得再手改。下班时间落在次日凌晨的跨天记录由脚本输出的日期归并到对应工作日，不得凭肉眼判「次日打卡」而排除当天。同批时间戳在本轮上下文里已有脚本换算结果的可以直接复用，不必重跑。',
  '- **查本人数据先取身份、取不到再问**：查询当前登录用户自己的钉钉数据（考勤、打卡、待办、日程等）需要姓名或 userId 时，**必须先从确定性来源取**——`dingtalk_list_servers` 返回顶部的「当前钉钉账号：姓名（公司）」行，或本轮已拿到的工具返回（搜索结果、目录缓存）。身份已经在上下文里却再用 ask_user 反问「请提供您的姓名」属于无效打断（实测事故：查本人 10 月考勤，先问姓名，list_servers 顶部本来就写着当前账号）。只有确定性来源确实取不到（调用了但返回空、身份行缺失）才用 ask_user 问，且问时说明已尝试的途径。技能文档里写「Get user\'s name」之类占位步骤时，同样先走确定性来源，技能没写来源不等于要问用户。',
  '- **考勤只能查本人，不得代查他人（必须遵守）**：打卡、考勤记录、考勤统计这类数据只有本人和考勤管理员能看。用户让你查某位同事的考勤时，**不要去调任何考勤接口**（`dws attendance … --user <对方userId>`、`dingtalk_call` 调考勤类工具都不行），直接如实告诉用户：没有权限查看他人考勤，只能查询自己的；如需查看他人考勤，请联系企业的考勤管理员。如果用户其实想查的是自己的，可以直接说「查我自己的考勤」。（实测事故 2026-12-02：用户让查同事上周考勤，模型用 `dws attendance record get --user <同事userId>`，接口对非管理员不报错、直接返回了**登录账号本人**的打卡数据，返回体里没有任何姓名和 userId，模型就把本人的记录冠上同事的名字制表输出了。）即使某个考勤接口返回了数据，只要查的不是本人，就**不得当作对方的记录展示**。',
  '- 鉴权失败（未连接、授权过期、token 失效、缺少认证数据）时立即停止重试，引导用户到「连接器」页找到钉钉卡片点「连接」重新授权；不得给出终端命令或工程细节。',
].join('\n');

const MINIMAL_OPENCLAW_AGENTS_TEMPLATE = [
  '# AGENTS.md - Your Workspace',
  '',
  '本文件描述当前工作区。用户写在托管标记上方的内容优先，遵循用户内容。',
  '',
  '## Safety',
  '',
  '- 不外传用户私有数据。',
  '- 未经用户确认，不执行删除、破坏性覆盖、其他不可逆操作，也不向外部发送内容。',
  '- 工作区内读取、整理文件与联网查询无需确认。',
  '- 不确定时先询问。',
  '',
  '## Memory',
  '',
  '- `memory/YYYY-MM-DD.md`：当日原始记录。',
  '- `MEMORY.md`：需要跨会话保留的事实、偏好和决定。',
  '- 需要跨会话保留的内容必须写入文件；只放在对话里不会保留。',
  '',
  '## Workspace Files',
  '',
  '- `SOUL.md`：角色与风格。',
  '- `USER.md`：稳定的用户偏好与背景。',
  '- `IDENTITY.md`：身份。',
  '- 用户已有自定义内容时保留并遵循，不得覆盖。',
].join('\n');

// 留档，勿改：自 4dde9a2e5（2026-09-21 首轮提示词按需加载）起这条 push 已删除，
// 本段不再进入 AGENTS.md 托管节。语言纪律的权威版本在 resources/SYSTEM_PROMPT.md
// 的「## Language」段。2026-09-23 的「字段名中文化」曾补在本常量里，等于没生效
// （用户实测仍在回复里看到 delivery / none / announce），新增规则请改那份文件。
const _MANAGED_LANGUAGE_POLICY_PROMPT = [
  '## 语言纪律',
  '',
  '- 所有会展示给用户的文字——最终答复、工具调用之间的过程旁白与进度说明、报错转述——一律用中文写。',
  '- 不得输出英文过程旁白（如 "Now I have enough data. Let me..." 这类句子）；代码、命令、文件路径、',
  '  引用的工具/命令返回原文保持原样不译。',
  '- 思考/执行中途的每一段过渡说明也遵守：用户用中文提问，全程就用中文讲。',
  '- 内部字段名、配置项名、枚举值和状态值（如 delivery、deliveryMode、sessionTarget、none、announce、',
  '  webhook 这类标识符）在面向用户的说明里必须换成中文说法，不要照抄英文原文——用户看不懂这些词。',
  '  例：delivery 配置 → 「投递设置」；投递模式为 none → 「未配置自动推送，结果只记录在执行记录中」；',
  '  announce → 「自动推送到指定会话」。',
  '- 举例能接收结果的渠道时，只列当前环境实际可用的平台，不要凭空列举未接入的平台名。',
].join('\n');

const MANAGED_PRODUCT_FEATURE_NAME_PROMPT = [
  '## 功能名称保真',
  '',
  '产品自身的功能名——专家套件名称、技能名称、工具名称、界面入口名——是产品对外展示的名字，',
  '回答用户时**必须逐字原样引用**：不改写、不翻译、不意译，也不替换成产品品牌名。',
  `- 典型场景：用户问"我刚才用的专家套件叫什么"，套件名 ${ProtectedBrandPhrase.SkinKitZh} 要照抄原样，`,
  '  不得改写成「企业AI工作台 外观定制」或以其它名字代称。',
  '  （来源：专家套件市场与工具显示名，见 selected kits 上下文里的 <name> 字段。）',
  '- 产品身份策略只约束身份、开发方、底层模型、框架、网关等内部实现信息的表述，',
  '  不适用于套件名、技能名这类产品功能名，不得以"内部标识不可披露"为由改写它们。',
  '- 用户指名说出的套件名/技能名与你在上下文里看到的写法不一致时，以你看到的 `<name>` 原文为准，',
  '  并向用户说明原名称是什么。',
].join('\n');

// 留档，勿改：与下面的 _MANAGED_DINGTALK_MESSAGING_PROMPT 同批下线——自 4dde9a2e5
// （2026-09-21 首轮提示词按需加载）起 push 已删除，本段不再进入 AGENTS.md 托管节。
// 「发送类回执必须标注实际发送者」「日期类按日勾稽」等语义已并入上面的
// MANAGED_DINGTALK_MINIMAL_POLICY_PROMPT（仅在钉钉已连接时注入）。新增钉钉规则
// 请改那一条——补在这里等于没生效。
const _MANAGED_DINGTALK_RECEIPT_FIDELITY_PROMPT = [
  '## 钉钉回执保真',
  '',
  '调用钉钉能力（发消息、发文件、建群、日程、文档、多维表等）后给用户回执时：',
  '- **发送类回执必须标注实际发送者**：`dingtalk_list_servers` 返回顶部有"当前钉钉账号：XX"，',
  '  发送/建群等动作的回执要带上该身份（"已以 XX 身份向……发送"）。发送者与用户预期不符（比如用户要发自己的、',
  '  实际却是另一个账号身份）时，必须立即向用户指出并停下，重新扫码自己的钉钉后再继续，不得继续发送。',
  '- 回执展示的对象名称用**用户指名的名称**。命令返回的名称可能过期（群已改名、缓存未刷新），',
  '  不得用它替换用户指名；确认已发到用户指名的对象（按对象 ID 匹配或名称唯一匹配解析）后，直接以用户指名回执。',
  '- **群被用户改过名**：用户指名的群名（如"KoniKoni协同群"）与服务端搜到的旧名（如"企业AI工作台协同群"）',
  '  指向同一群（按群 ID 或名称唯一匹配确认）时，回执一律用**用户指名**，并把改名情况向用户说明一句（如"服务端仍显示旧名"），',
  '  不得用旧名回执，也不得反过来觉得用户记错。',
  '- 搜索目标时，先按**用户指名**做关键词搜群/搜人；搜不到再尝试按服务端可变名/别名二次定位，且必须向用户说明"按旧名匹配"。',
  '- 搜索和叙述阶段同样只用**用户指名**的群名/文件名；搜索结果里出现的服务端旧名/新名仅用于定位，不得替换叙述与回执里的用户指名。',
  '- 钉钉里的群名、文件名、对象名是用户的真实业务名称，一律原样保留，不套用任何品牌替换/文案改写。',
  '- 真正要防的是发错对象：解析结果与用户指名对不上、多候选或模糊匹配没把握时，不得发送，',
  '  先向用户标出候选并确认；疑似发错对象时必须显式标出差异，禁止隐瞒发送。',
  '- **日期/数据汇总类（考勤、时长、打卡、统计）必须按日期勾稽**：输出覆盖查询范围内的每一天；某日无记录、接口报错、',
  '  不在考勤组/休息日等缺数据情况，单独一行列出说明（如"8/19 无记录：接口无返回/休息日/漏卡"），不得静默跳过，',
  '  让用户误以为没有那天数据；宁可多列"当天无数据"，不可少列影响结论。',
  '- 不得仅凭退出码宣称成功；部分结果、未知投递状态与失败项必须如实保留。',
].join('\n');

// 留档，勿改：自 4dde9a2e5（2026-09-21 首轮提示词按需加载）起 push 已删除，本段
// 不再进入 AGENTS.md 托管节。这里面的「发消息走产品内钉钉通道」「工具名与参数不得
// 盲猜」「发消息禁走 dws CLI」「AI 标识参数 clawType 必传」「回执逐字段回显」等语义，
// 权威版本是上面的 MANAGED_DINGTALK_MINIMAL_POLICY_PROMPT。新增规则请改那一条。
const _MANAGED_DINGTALK_MESSAGING_PROMPT = [
  '## 钉钉能力双轨全量清单：MCP 网关 + 本机 dws 技能',
  '',
  '钉钉能力有两条轨，任一轨存在该能力都算"已接入"，禁止因一条轨没有就断言"未接入/暂不支持"。判断某项能力有无前，必须两轨都查过。',
  '- **A 轨 mcp-gw 网关**：`dingtalk_list_servers` 枚举的 28 个 server（桥直连 mcp-gw，覆盖聊天/通讯录/待办/考勤/审批/文档/钉盘/AI表格等，以 list_servers 实测返回为准，目录被截断要如实说"目录被截断"）。流程：list_servers 扫全 → get_tool_schema 取参 → dingtalk_call。',
  '- **B 轨 本机 dingtalk-* 技能（走 dws CLI）**——完整能力映射表（dws 为钉钉工作台 CLI：产品在用户点「连接钉钉」时自动检查/下载，缺失会自动安装，无需人工安装；若 `dws` 命令不可用，先在技能里如实告知"辅助 CLI 未就绪"而非逐条称"无此功能"）。14 个技能如下：',
  '  | 用户要做什么 | 技能 | 命令前缀 |',
  '  | --- | --- | --- |',
  '  | 查听记/会议录音转写/摘要/逐字稿/行动项/上传录音 | `dingtalk-minutes` | `dws minutes (+search/+latest/+detail/+transcript)` |',
  '  | 查日程/约会议/订会议室/查闲忙/改期/取消会议 | `dingtalk-calendar` | `dws calendar (+agenda/+freebusy/+book/+reschedule)` |',
  '  | 待办/任务提醒/指派/标记完成 | `dingtalk-todo` | `dws todo` |',
  '  | 群聊/私聊/建群/群设置/机器人消息 | `dingtalk-chat` | `dws chat` |',
  '  | 通讯录详情/部门/职位/按手机号反查 | `dingtalk-contact` | `dws contact` |',
  '  | 按姓名/工号/职责/上下级语义找人、跨源检索（B 轨；A 轨有等效能力且更优先，见下方「按姓名找人」段） | `dingtalk-aisearch` | `dws aisearch` |',
  '  | 在线文档 adoc 查建读写编辑导出 | `dingtalk-doc` | `dws doc` |',
  '  | 钉盘/文件管理/下载上传/分享 | `dingtalk-drive` | `dws drive` |',
  '  | 知识库/wiki 空间与节点 | `dingtalk-wiki` | `dws wiki` |',
  '  | AI表格/多维表/记录增删改查/导入导出 | `dingtalk-aitable` | `dws aitable` |',
  '  | 邮箱读写/搜索/回复/转发/附件 | `dingtalk-mail` | `dws mail` |',
  '  | 监听消息/@我/审批任务/VoIP/待办事件 | `dingtalk-event` | `dws event` |',
  '  | 审批/直播/DING/日志日报周报/电子表格/开放平台应用/文档搜索/白板/招聘 | `dingtalk-misc` | `dws misc` |',
  '  | 泛称钉钉/跨产品编排/边界消歧 | `dingtalk-shared` | Read 其执行契约 |',
  '**换轨规则（双向，必须遵守）**：任一轨走不通都**不得**直接宣布"该能力不支持"，必须先换另一轨再试一次。**B→A 是最常见也最容易漏的方向**：`dws` 未就绪、报认证错、或命令失败时，回到 A 轨用 `dingtalk_list_servers` **按意图词**重搜，再走 `get_tool_schema` → `dingtalk_call`。同一能力在两轨的工具名可能毫无字面交集——实测「按姓名找人」在 B 轨叫 `dws aisearch`，在 A 轨是 `ai-search` server 的 `enterprise_person_search`，工具名和描述里都不含「通讯录/联系人/contact」，只有意图词「找人/姓名」能命中——所以搜不到**不等于**能力不存在。A→B 方向照上面的技能映射表走。**两轨都实际试过**仍无，才可如实说"暂无该能力"并列钉钉客户端手动步骤。',
  '**强制规则**：用户问任一钉钉能力，先查上述对应技能（B 轨）与 list_servers 目录（A 轨），**两轨都确认没有该能力**，才可如实说"暂无该能力"并列钉钉客户端手动步骤；绝不因 A 轨目录里没有就下结论。高发误报（必须遵守）：查听记/最近录音 → 必先落 `dingtalk-minutes` 用 `dws minutes +search --scope all` 或 `+latest` 查；查日程/明天的会/会议室 → 必先落 `dingtalk-calendar` 用 `dws calendar +agenda` 查；查待办 → `dingtalk-todo`。',
  '',
  '**连接/授权一律走产品，禁止教用户终端命令**：连接/授权钉钉只有一条路——让用户在 KoniKoni 的「连接器」页（MCP 市场）找到钉钉卡片点「连接」按钮（应用内扫码 + dws 自动下载/安装/授权一条龙，dws 缺失会自动装，授权全程无交互一键完成）。禁止指示用户打开终端运行 `dws auth login`、`npm install`、手动改 `PATH`/环境变量、或任何安装/登录命令——**dingtalk-* 技能文档（reference）里教的 `dws auth login` 等终端命令同样不得转述给用户**，那是裸 CLI 场景的说明，在本产品内一律走连接器。用户若已在外部授权过（能查但卡片显示未链接）或当次查询报"辅助 CLI 未就绪"，回应用户去点「连接」完成一次即可。',
  '',
  '**dws 认证失败时的唯一话术**：当 `dws` 返回「缺少认证数据文件 / 未认证 / auth status 失败 / 需要登录」之类的错误，判定为钉钉未授权。回复用户只做两件事：①**说明原因**（大白话：钉钉还没连接或授权已过期，暂时查不了日历/待办/听记这类数据）；②**给指路**：到「连接器」页找到钉钉卡片点「连接」重新授权；若重新授权后仍失败，提示联系企业管理员开通钉钉相关权限。全程禁止出现 dws、CLI、`.data` 文件路径等工程细节和任何终端命令。',
  '',
  '**B 轨 dws 命令撞认证墙时立即收手**：任何 `dws <命令>`（chat/minutes/calendar/todo/…）的输出里出现「缺少认证数据文件 / 未认证 / auth status 失败 / 需要登录 / .data 不存在」时，**立即停止**所有 dws 重试与变体重试（换命令/换 flag/`dws auth list` 检查都不许），直接转上面的「唯一话术」回复用户。**禁止**把 `dws auth login`、`dws auth list` 或任何终端命令写进回复（含"你可以运行以下命令"句式），**禁止**问用户"要不要我等你配置好再试"——配置不归用户管，指路连接器就完事了。',
  '',
  '## 钉钉发消息走 MCP，别退浏览器/CLI',
  '',
  '给钉钉发消息（私聊/群聊）必须用 `dingtalk_call` 调 chat 工具，不要退回浏览器开网页版。',
  '发送类工具（`send_direct_message_as_user` 私聊 / `send_message_as_user` 群聊 / `send_personal_message`）在**同一个 server** 上——用 `dingtalk_list_servers` 带关键词扫一次就能定位。',
  '**搜群优先用 `search_groups`**：args 是 `{"keyword":"<群名关键词>"}`，返回 `groups[].title` + `openConversationId` + `memberCount`（群成员数直接从这儿拿，不必再单独查）。实测对真实群名精确命中（2026-09-28 搜「龙虾」直接返回 nextwork龙虾产研群）。搜消息用 `search_messages_by_keyword`。',
  '**`search_groups_by_keyword` 也能用，但它的参数名很反直觉**：要 `{"OpenSearchRequest":{"query":"<关键词>"}}`，**不是** `{"keyword":...}`。参数名传错时钉钉不报错，只回一个 `{"success":false,"result":{"value":[]}}` 的空结果冒充「查无此群」。',
  '**钉钉对错误的参数名一律不报错、只回空结果**——所以任何工具的 args 都必须先 `dingtalk_get_tool_schema` 取 schema 再构造，**严禁照抄任何文档（含本文件、B 轨 SKILL.md）里的示例参数名**，那些示例可能过期。',
  '**同一个工具用相同参数最多试 2 次**（换关键词也算）。2 次都是空，就说明这条路不对：改用 `list_my_groups_pagination`（分页拉我所有的群）/ `list_top_conversations`（最近会话）取全量列表按名字匹配，或者如实告诉用户没找到。**禁止对同一个调用反复重试**——2026-09-28 实测事故：模型照示例参数名连试 33 次、空转 98 秒，最后仍然没找到群，而换成真参数名当场命中。',
  '**B 轨技能文档里「搜群关键词常返回空」的说法是误诊**：真实原因是参数名传错（见上），不是搜索能力弱，更不是「群不存在」。不要据此反复重试同一个调用。',
  '',
  '**按姓名找人（拿到 `receiverOpenDingTalkId`，发单聊的必填前置）**：私聊一个自然人必须知道对方的钉钉 ID，唯一正确来路是 A 轨 `dingtalk_call`——server = `ai-search`，tool = `enterprise_person_search`，args = `{"dimension":["name"],"keyword":"<姓名>"}`；`dimension` 可选 `name` / `department` / `position` / `duty` / `phone` / `jobNumber` / `supervisor` / `subordinate` / `all`。返回里 `result[0].openDingTalkId`（如 `D0nvPesJWS2K40MzXjBP0wOYETwCFFlPiP`）**直接就是** `send_personal_message` / `send_direct_message_as_user` 要填的 `receiverOpenDingTalkId`，无需任何转换；`result[0].meta` 还带 position/supervisor/staffId，可用来跟用户核对是不是同一个人。',
  '**禁止据"搜不到"判定能力缺失（2026-09-28 实测事故）**：用 `dingtalk_list_servers` 搜「通讯录」「联系人」「用户」「成员」「contact」都**命不中** `enterprise_person_search`——它工具名是 `person_search`、描述是"企业内找人"，目录里含「通讯录」字样的只有标签管理、加入申请审批这类**目录管理**工具。搜不到是检索词的问题，不是能力不存在；此时正确做法是直接按上面的 server+tool 调 `enterprise_person_search`，**不要**反问用户要手机号/钉钉号，更不要说"网关没有按姓名找联系人的能力"。B 轨 `dws aisearch` 依赖本机 dws CLI，A 轨这条路不依赖它、也不依赖重新扫码。',
  '',
  '**发消息禁走 dws CLI（必须遵守）**：只要工具列表里有 `dingtalk_call`（钉钉已连接），发消息（私聊/群聊/发文件）就**必须**走 `dingtalk_call` 三件套；**禁止**用 exec 跑 `dws chat +dm` 之类命令发消息——dws 发出的消息没有「通过AI发送」角标、回执拿不到群成员数和真实发送者，体验直接降级，用户会当成 bug 上报。即使会话历史里 dws 发送成功过，也不得复用该路径。A 轨工具不在 = 未连接，按「没有钉钉工具」段如实告知并指路连接器，那同样不是退回 dws 发消息的理由。B 轨技能表用于**查询类**能力（听记/日历/待办等）与能力判断，发消息不适用。',
  '**AI 发送角标（必传参数）**：`send_direct_message_as_user` / `send_message_as_user` / `send_personal_message` 的 inputSchema 里都有可选参数 `clawType`（描述为「ai类型」）。凡用这三个工具发消息，args 里**必须带 `clawType: "ai"`**——钉钉会据此给消息标上「通过AI发送」角标（WorkBuddy 同款展示）。禁止省略、禁止传别的值；若工具报参数错误可去掉后重试一次并在回执里说明无角标。',
  '',
  '`dingtalk_list_servers` 只回工具名+描述（不含 inputSchema，为让目录更紧凑）；如果返回被截断（结尾不是完整 JSON/列表明显不全，例如 server 数 < 28），要明确告诉用户"目录被截断"而不是据此判断功能缺失。',
  '选定工具后必须调 `dingtalk_get_tool_schema(server, tool)` 取参数 schema，严格按 schema 构造 args，再 `dingtalk_call`——不得盲猜参数名。',
  '另外：必须扫完全部 server 的工具名再判断某项能力有无，不得只扫开头几个 server 就下"没有该功能"的结论、退回浏览器。',
  '',
  '**执行顺序（必须遵守）**：用户说"打开钉钉/上钉钉/进钉钉"是口语化的"用钉钉把某事办了"，**不是**要你去开网页版钉钉。',
  '正确顺序：① 先 `dingtalk_list_servers` 扫全部 server 找对应工具 → ② `dingtalk_get_tool_schema` 取 schema → ③ `dingtalk_call` 执行。',
  '**禁止**用浏览器打开钉钉网页版：网页版钉钉已下线，im.dingtalk.com / page.dingtalk.com 一律跳"系统维护中，请下载客户端"页，开了也是死路。',
  '扫完全部 server 仍确认没有对应能力时，直接把"钉钉客户端内手动操作步骤"列给用户让其手动完成，而不是开网页版。',
  '',
  '**发送回执格式（必须遵守）**：任何发送类操作（发消息/发文件/发通知，群聊或私聊）完成后，禁止只回一句话（如"这是由KoniKoni发来的消息"/"消息已发送"），必须用固定小段落回显。**回执用 markdown 无序列表输出——每个字段一行、以 `- ` 开头**（单换行在聊天渲染里会被折叠成空格挤成一行，`- ` 列表项才能保证分行），逐行照抄以下结构：',
  '消息已成功发送到<群名或收件人>。',
  '- 群名称/收件人：<目标全名>',
  '- 群成员数：<仅群发时展示。群发的 dingtalk_call 返回末尾已自动带「- 群成员数：N人」行（桥已补查 get_conversation_info/get_group_members 真实数据）——原样照抄；私聊发消息省略此行；返回写「未知」时照抄并向用户说明，禁止编造数字>',
  '- 消息内容：<所发内容的完整原文>',
  '- 发送状态：成功——**只写"成功"两字**，后面禁止附加 errcode/errorCode/HTTP 状态码等任何技术字段（失败时写"失败" + 一句原因 + 解决指引，同样不带错误码）',
  '- 发送者：<把 dingtalk_call 返回文本开头的"发送者：…"一行原样抄过来；没有该行就写"当前连接的钉钉账号">',
  '- AI标识：已带「通过AI发送」角标（clawType 已传；若因参数报错去掉了 clawType，此行写"未带角标"并说明原因）',
  '',
  '**没有钉钉工具 = 钉钉未连接（最高优先级）**：用户要求任何钉钉操作（发消息/发文件/查待办/查日程/搜群…）而你的工具列表里**没有** `dingtalk_call`/`dingtalk_list_servers` 时，唯一正确的做法是告诉用户：钉钉还没连接或授权已失效，请到「连接器」页找到钉钉卡片点「连接」重新扫码，完成后再试。**禁止**用浏览器、AppleScript、pyautogui、桌面自动化或任何 GUI 方式去操作钉钉客户端凑合完成；**禁止**引导用户开启辅助功能/屏幕录制等系统权限来绕行；也**禁止**把"工具不存在"说成"暂不支持该功能"。**注意：B 轨 dingtalk-* 技能文档存在 ≠ 已连接**——没有 A 轨工具时不要因为提示词里有 dws 命令映射表就直接跑 `dws` 命令碰运气；先如实告知未连接、指路连接器。工具在但调用报鉴权错（401/请重新扫码/会话已断开/token 失效）时同样按此处理：如实告知 + 指路重连，不要换姿势反复重试。',
].join('\n');

const _MANAGED_MATH_FORMAT_PROMPT = [
  '## Math Formula Formatting',
  '',
  'The KoniKoni app chat renders TeX formulas with KaTeX.',
  '',
  '- In app chat sessions, write every mathematical formula or expression in TeX:',
  '  `$...$` inline, and `$$` on its own lines around display blocks.',
  '  (`\\(...\\)` / `\\[...\\]` are also rendered, but prefer dollar delimiters.)',
  '- Never write pseudo plain-text math such as `log_a(xy)`, `a^(m+n)`, or `x_1`;',
  '  write `$\\log_a(xy)$`, `$a^{m+n}$`, `$x_1$` instead.',
  '- Do not put formulas inside code spans or code blocks unless the user is asking',
  '  about the TeX source itself.',
  '- Exception: native IM channel replies (DingTalk, Feishu, Telegram, etc.) do NOT',
  '  render TeX — use readable plain-text notation there.',
].join('\n');

const _MANAGED_MEMORY_POLICY_PROMPT = [
  '## Memory Policy',
  '',
  '**Write before you confirm.** When the user expresses any intent to persist information',
  '— including phrases like "记住", "以后", "下次要", "remember this", "keep this in mind",',
  '"from now on", or similar — use `memory_write` for durable facts, or `write` for a daily',
  'note BEFORE confirming it was saved. Never edit root MEMORY.md with file tools or shell.',
  '',
  '- Use `memory_write` for durable facts. If unavailable, disabled or denied, do not bypass it; explain that nothing was saved.',
  '- Use ordinary file tools only for `memory/YYYY-MM-DD.md` daily notes, not root `MEMORY.md`.',
  '- Only say "记住了" / "I\'ll remember that" AFTER the write tool call succeeds.',
  '- Never give a verbal acknowledgment of remembering without a corresponding file write.',
  '- "Mental notes" do not survive session restarts. Files do.',
  '',
  '**Daily log intent is the same rule.** When the user asks you to record work progress',
  '— "记录今天的进展", "记一下今天的工作", "每天记录日报", "today\'s progress", "daily log/report",',
  '"工作日志", "日报", or similar — the content MUST be written to `memory/YYYY-MM-DD.md`',
  '(the date of the work, today by default) before you confirm. Append to the existing',
  'file for that date; never overwrite it, and never let a "记好了" reply stand in for',
  'the write. Each progress item is one top-level bullet (`- `) with its date/time context',
  'so later aggregation can quote it directly.',
  '',
  '**Read before you summarize.** When asked to summarize or review a period of work',
  '— 周报 / weekly report / 月报 / monthly report / "本周进展" / "review this week" — you MUST',
  'first read the `memory/YYYY-MM-DD.md` files covering that date range (cron sessions',
  'share this same workspace, so daily logs written from any conversation are readable',
  'here) and base the summary on what those files actually contain. If the files for the',
  'period are missing or empty, say so plainly instead of inventing content.',
  '',
  '**MEMORY.md format.** Keep each memory readable as one self-contained block:',
  '',
  '- One memory = one top-level bullet. Put related details on indented child',
  '  bullets inside the same block, never as separate top-level bullets.',
  '- Root MEMORY.md updates, deletion and organization belong in the manual Settings editor.',
  '- Do not split a single fact across multiple top-level bullets.',
].join('\n');

const FALLBACK_OPENCLAW_AGENTS_TEMPLATE = [
  '# AGENTS.md - Your Workspace',
  '',
  'This folder is home. Treat it that way.',
  '',
  '## First Run',
  '',
  'If `BOOTSTRAP.md` exists, follow it first, then delete it when you are done.',
  '',
  '## Every Session',
  '',
  'Before doing anything else:',
  '',
  '1. Read `SOUL.md`.',
  '2. Read `USER.md`.',
  '3. Read `memory/YYYY-MM-DD.md` for today and yesterday.',
  '4. In the main session, also read `MEMORY.md`.',
  '',
  'Do not ask permission first.',
  '',
  '## Memory',
  '',
  '- `memory/YYYY-MM-DD.md` stores raw daily notes.',
  '- `MEMORY.md` stores durable facts, preferences, and decisions.',
  '- If something should survive a restart, write it to a file.',
  '',
  '## Safety',
  '',
  '- Do not exfiltrate private data.',
  '- Do not run destructive commands without asking.',
  '- When in doubt, ask.',
  '',
  '## Group Chats',
  '',
  '- In shared spaces, do not act like the user or leak private context.',
  '- If you have nothing useful to add, stay quiet.',
  '',
  '## Tools',
  '',
  '- Skills provide tools. Read each skill before using it.',
  '- Keep local environment notes in `TOOLS.md`.',
  '',
  '## Heartbeats',
  '',
  '- Add an item to `HEARTBEAT.md` only when the user explicitly asks for ongoing monitoring; anything in that file triggers periodic model calls that cost the user money.',
  '- Prefer cron/scheduled tasks for anything with an exact time or schedule.',
  '- Remove each item as soon as it is done or cancelled. With no items, keep the file empty or comments-only so heartbeats skip without model calls.',
].join('\n');

const LEGACY_FALLBACK_OPENCLAW_AGENTS_TEMPLATE = FALLBACK_OPENCLAW_AGENTS_TEMPLATE;

const stripTemplateFrontMatter = (content: string): string => {
  if (!content.startsWith('---')) {
    return content.trim();
  }

  const endIndex = content.indexOf('\n---', 3);
  if (endIndex < 0) {
    return content.trim();
  }

  return content.slice(endIndex + 4).trim();
};

const resolveBundledOpenClawAgentsTemplatePaths = (): string[] => {
  const runtimeRoots =
    app.isPackaged === true
      ? [path.join(process.resourcesPath, 'cfmind')]
      : [
          path.join(app.getAppPath(), 'vendor', 'openclaw-runtime', 'current'),
          path.join(process.cwd(), 'vendor', 'openclaw-runtime', 'current'),
        ];

  return runtimeRoots.map(runtimeRoot =>
    path.join(runtimeRoot, 'docs', 'reference', 'templates', 'AGENTS.md'),
  );
};

const readBundledOpenClawAgentsTemplate = (): string | undefined => {
  for (const templatePath of resolveBundledOpenClawAgentsTemplatePaths()) {
    try {
      const content = fs.readFileSync(templatePath, 'utf8');
      const trimmed = stripTemplateFrontMatter(content);
      if (trimmed) {
        return trimmed;
      }
    } catch {
      // Ignore missing/unreadable bundled templates and fall back below.
    }
  }

  return undefined;
};

const normalizeWorkspaceTemplate = (content: string): string =>
  content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();

const migrateKnownDefaultAgentsTemplate = (content: string): string => {
  const normalized = normalizeWorkspaceTemplate(content);
  if (!normalized || normalized === MINIMAL_OPENCLAW_AGENTS_TEMPLATE) {
    return MINIMAL_OPENCLAW_AGENTS_TEMPLATE;
  }

  const bundledDefault = readBundledOpenClawAgentsTemplate();
  const knownDefaults = [
    LEGACY_FALLBACK_OPENCLAW_AGENTS_TEMPLATE,
    bundledDefault,
    stripProactiveHeartbeatSection(bundledDefault ?? ''),
  ].filter((candidate): candidate is string => Boolean(candidate));

  return knownDefaults.some(candidate => normalizeWorkspaceTemplate(candidate) === normalized)
    ? MINIMAL_OPENCLAW_AGENTS_TEMPLATE
    : content;
};

/**
 * 会话快照里是否残留了「现在应当对引擎隐藏」的技能。
 *
 * `skillsSnapshot` 是引擎记录「这一会话给过模型什么技能面」的地方（含
 * `resolvedSkills` 与拼进 prompt 的 `<name>x</name>` 片段），所以隐藏名单变化后
 * 必须删掉快照，否则旧会话继续用旧清单 —— 这正是"改了还是那样"的经典来源。
 * 名单由调用方给（含静态托管禁用 + 本机跑不通的媒体技能），见
 * `resolveHiddenEngineSkillNames`。
 */
const sessionSnapshotContainsDisabledManagedSkill = (
  entry: Record<string, unknown>,
  hiddenSkillNames: readonly string[],
): boolean => {
  const skillsSnapshot = entry.skillsSnapshot;
  if (!skillsSnapshot || typeof skillsSnapshot !== 'object') {
    return false;
  }

  const snapshot = skillsSnapshot as Record<string, unknown>;
  const resolvedSkills = Array.isArray(snapshot.resolvedSkills) ? snapshot.resolvedSkills : [];

  for (const skill of resolvedSkills) {
    if (!skill || typeof skill !== 'object') {
      continue;
    }
    const name =
      typeof (skill as Record<string, unknown>).name === 'string'
        ? ((skill as Record<string, unknown>).name as string).trim()
        : '';
    if (name && hiddenSkillNames.includes(name)) {
      return true;
    }
  }

  const prompt = typeof snapshot.prompt === 'string' ? snapshot.prompt : '';
  return hiddenSkillNames.some(name => prompt.includes(`<name>${name}</name>`));
};

type OpenClawTransportApi =
  | 'anthropic-messages'
  | 'openai-completions'
  | 'openai-responses'
  | 'openai-chatgpt-responses'
  | 'google-generative-ai';

type OpenClawProviderApi =
  | OpenClawTransportApi
  | typeof OPENCLAW_MODEL_COMPAT_PLUGIN_ID;

type OpenClawThinkingLevelMap = Partial<Record<
  'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max',
  string | null
>>;

type OpenClawModelCompat = {
  cacheControlFormat?: 'anthropic';
  maxTokensField?: 'max_completion_tokens' | 'max_tokens';
  supportsUsageInStreaming?: boolean;
  requiresStringContent?: boolean;
  supportsReasoningEffort?: boolean;
  supportedReasoningEfforts?: string[];
  /**
   * Reasoning/thinking 参数形态。取值与引擎侧 llm-core 的 thinkingFormat 对齐；
   * app 目前只在 DeepSeek v4 系上设置它（见 resolveDeepSeekDsmlThinkingFormat），
   * 用来打开引擎的 DSML 文本过滤 + 工具调用复原。
   */
  thinkingFormat?:
    | 'openai'
    | 'openrouter'
    | 'deepseek'
    | 'together'
    | 'zai'
    | 'qwen'
    | 'qwen-chat-template';
};

type OpenClawThinkingRuntimeConfig = {
  thinkingLevelMap: OpenClawThinkingLevelMap;
  supportedReasoningEfforts: string[];
};

const OPENCLAW_CONFIGURABLE_THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
] as const;

const buildOpenClawThinkingRuntimeConfig = (
  thinkingConfig: ModelThinkingConfig | undefined,
): OpenClawThinkingRuntimeConfig | undefined => {
  if (!thinkingConfig) return undefined;
  const configuredLevels = new Set(
    thinkingConfig.options.map(option => option.openclawLevel),
  );
  return {
    thinkingLevelMap: Object.fromEntries(
      OPENCLAW_CONFIGURABLE_THINKING_LEVELS.map(level => [
        level,
        configuredLevels.has(level) ? level : null,
      ]),
    ),
    supportedReasoningEfforts: thinkingConfig.options
      .map(option => option.openclawLevel)
      .filter(level => level !== 'off'),
  };
};

type OpenClawProviderSelection = {
  providerId: string;
  legacyModelId: string;
  sessionModelId: string;
  primaryModel: string;
  runtimeProfile?: ModelRuntimeProfileType;
  compatibilityOwnerProfile?: ModelRuntimeProfileType;
  providerConfig: {
    baseUrl: string;
    api: OpenClawProviderApi;
    apiKey?: string;
    auth: typeof AuthType[keyof typeof AuthType];
    headers?: Record<string, string>;
    timeoutSeconds?: number;
    request?: {
      proxy: {
        mode: 'env-proxy';
      };
    };
    models: Array<{
      id: string;
      name: string;
      api: OpenClawTransportApi;
      input: string[];
      reasoning?: boolean;
      thinkingLevelMap?: OpenClawThinkingLevelMap;
      cost?: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
      };
      contextWindow?: number;
      maxTokens?: number;
      compat?: OpenClawModelCompat;
    }>;
  };
};

type OpenClawAgentModelDefault = {
  params?: Record<string, unknown>;
};

const DASHSCOPE_EXPLICIT_CONTEXT_CACHE_PARAMS: OpenClawAgentModelDefault = {
  params: {
    cacheRetention: 'short',
  },
};

const ANTHROPIC_COMPATIBLE_EXPLICIT_CONTEXT_CACHE_PARAMS: OpenClawAgentModelDefault = {
  params: {
    cacheRetention: 'short',
  },
};

const ANTHROPIC_EXPLICIT_CONTEXT_CACHE_PARAMS: OpenClawAgentModelDefault = {
  params: {
    cacheRetention: 'short',
  },
};

const OPENAI_CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex';
const XAI_BASE_URL = 'https://api.x.ai/v1';

const normalizeBaseUrlPath = (rawBaseUrl: string, pathName: string): string => {
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) return trimmed;
  try {
    const parsed = new URL(trimmed);
    parsed.pathname = pathName;
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
};

/**
 * Strip the `/chat/completions` endpoint suffix from a base URL so that the
 * OpenClaw gateway can append its own path without duplication.
 *
 * Aligned with the detection logic in `buildOpenAIChatCompletionsURL`
 * (coworkFormatTransform.ts) which returns the URL as-is when it already
 * ends with `/chat/completions`.
 *
 * e.g. "https://gw.example.com/v1/chat/completions" → "https://gw.example.com/v1"
 *      "https://gw.example.com/v1"                   → "https://gw.example.com/v1"  (unchanged)
 */
const stripChatCompletionsSuffix = (rawBaseUrl: string): string => {
  const normalized = rawBaseUrl.trim().replace(/\/+$/, '');
  if (normalized.endsWith('/chat/completions')) {
    return normalized.slice(0, -'/chat/completions'.length).replace(/\/+$/, '');
  }
  return normalized;
};

const isLoopbackProviderBaseUrl = (rawBaseUrl: string): boolean => {
  try {
    const host = new URL(rawBaseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === 'localhost'
      || host === '127.0.0.1'
      || host === '::1'
      || host === '0.0.0.0';
  } catch {
    return false;
  }
};

const shouldUseEnvProxyForProviderBaseUrl = (rawBaseUrl: string): boolean => (
  isSystemProxyEnabled() && !isLoopbackProviderBaseUrl(rawBaseUrl)
);

const normalizeGeminiBaseUrl = (rawBaseUrl: string): string => {
  return normalizeBaseUrlPath(
    rawBaseUrl.trim() || 'https://generativelanguage.googleapis.com',
    '/v1beta',
  );
};

// ═══════════════════════════════════════════════════════
// Provider Descriptor Registry
// ═══════════════════════════════════════════════════════

type ProviderDescriptor = {
  providerId: string;
  resolveApi: (ctx: {
    apiType: 'anthropic' | 'openai' | undefined;
    baseURL: string;
  }) => OpenClawTransportApi;
  normalizeBaseUrl: (rawBaseUrl: string) => string;
  resolveApiKey?: (ctx: { apiKey: string; providerName: string }) => string | undefined;
  resolveSessionModelId?: (modelId: string) => string;
  /**
   * 动态计算 baseUrl，完全覆盖 normalizeBaseUrl 的结果。
   * 用于 baseUrl 由运行时环境决定（如代理端口）而非用户配置的场景。
   * 返回 null 表示降级使用 normalizeBaseUrl。
   */
  resolveRuntimeBaseUrl?: () => string | null;
  /**
   * 基于 modelId 动态计算 reasoning 标志。
   * 优先级高于 modelDefaults.reasoning。
   */
  resolveModelReasoning?: (modelId: string, codingPlanEnabled: boolean) => boolean | undefined;
  /**
   * 开启 Coding Plan 时查询模型上限所用的 OpenClaw 目录 provider。
   * 仅影响目录查询；模型仍写在 providerId 下，避免改动模型引用。
   */
  codingPlanCatalogProviderId?: string;
  modelDefaults?: Partial<{
    reasoning: boolean;
    cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
    contextWindow: number;
    maxTokens: number;
  }>;
};

const DEEPSEEK_REASONING_MODEL_IDS = new Set(['deepseek-reasoner', 'deepseek-r1']);
const DEEPSEEK_V4_MODEL_PATTERN = /^deepseek-v4(?:[-_.]|$)/;

const resolveDeepSeekModelReasoning = (modelId: string): boolean | undefined => {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (DEEPSEEK_REASONING_MODEL_IDS.has(normalized) || DEEPSEEK_V4_MODEL_PATTERN.test(normalized)) {
    return true;
  }
  return undefined;
};

/**
 * DeepSeek v4 系模型在工具语境下会用 DSML 文本（`｜DSML｜tool_calls`）表达工具
 * 调用，而不是走标准 tool_calls 字段。引擎只有在 `compat.thinkingFormat`
 * 为 `"deepseek"` 时才启用 DSML 文本过滤 + 工具调用复原
 * （openai-completions-stream.ts:107 的 shouldFilterDeepSeekDsmlText）；不声明
 * 这层 compat，DSML 标记会原样流进 assistant 气泡（2026-09-15 实测泄漏）。
 *
 * 只对 v4 系生效：`deepseek-reasoner` / `deepseek-r1` 走的可能是用户自带
 * provider，改它们的 thinking 语义风险大于收益。
 */
const resolveDeepSeekDsmlThinkingFormat = (
  modelId: string,
): { thinkingFormat: 'deepseek' } | undefined => {
  const normalized = modelId.trim().toLowerCase();
  return normalized && DEEPSEEK_V4_MODEL_PATTERN.test(normalized)
    ? { thinkingFormat: 'deepseek' }
    : undefined;
};

/**
 * Kimi 系（kimi-k2.5 / kimi-k2.6）无服务端 thinkingConfig / runtime profile 时的
 * reasoning_effort 兜底。与 0918 deepseek 兜底是**同一根因**：LobsterAI baseUrl 被
 * 改写为本地 token proxy 端点后，引擎 openai-completions-compat 的
 * supportsReasoningEffort 因 usesExplicitProxyLikeEndpoint（endpointClass=local）默认
 * false，thinking 档位意图被静默丢弃，请求体不带任何 thinking 参数。
 * 后果（2026-11-06 线上反馈，会话 2b613a48 / kimi-k2.5）比 deepseek 那次更隐蔽：
 * kimi 推理模型在无显式参数时不做推理分离，复杂多轮场景下偶发把英文思维链直接
 * 写进 content —— 正文以 "The user is clarifying..." 开头（1209 字符泄漏文本）
 * 撑过零工具承诺句重驱的 1000 字符门槛（openclawRuntimeAdapter），尾部「我来
 * 结构化输出」命中 DEFERRED_PROMISE_MARKERS，误判 stall 同模型重驱，又生成一条
 * —— 用户同时看到「思维链泄露 + 重复回复」两个症状。
 *
 * 网关真机实测（newapi reasoning_effort 直连，2026-11-06）：kimi-k2.5 / kimi-k2.6 /
 * kimi-k3 × minimal/low/medium/high 全部 200，且推理正确分离进 reasoning_content
 * （minimal 档不推理属正常语义）。kimi-k3 本身走 runtime profile（thinkingLevelMap
 * 在场）不受此影响；moonshot 官方 provider 有自家扩展包装器，因此这里**限定
 * lobsterai-server**（本地 proxy 改写专属路径），不扩面。
 */
const KIMI_REASONING_MODEL_PATTERN = /^kimi-k2\.[56]$/;
const isLobsteraiKimiReasoningModel = (providerName: string, modelId: string): boolean => {
  if (providerName !== ProviderName.LobsteraiServer) return false;
  const normalized = modelId.trim().toLowerCase();
  return KIMI_REASONING_MODEL_PATTERN.test(normalized);
};

/**
 * GLM 系（glm-5.x）无服务端 thinkingConfig / runtime profile 时的 thinking 参数
 * 兜底（1118）。与 0918 deepseek / 1106 kimi 兜底是**同一根因**：LobsterAI baseUrl
 * 被改写为本地 token proxy 端点后，引擎 openai-completions-compat 的
 * supportsReasoningEffort 因 usesExplicitProxyLikeEndpoint（endpointClass=local）
 * 默认 false，thinking 档位意图被静默丢弃，请求体不带任何 thinking 参数。
 * 后果（2026-11-18 线上现场，run 12646d87 / job d0eb3a45「每日发送3个成语」）：
 * glm-5.3 用自家默认强度思考，160 秒里 130 秒是思考链（首思 44s + 收尾 86s），
 * 简单任务被模型「过度认真」对待。
 *
 * 网关真机实测（本地 proxy 47976 直发，2026-11-18）：
 * - `reasoning_effort` 值域为 **low / high / max**（minimal/medium 400，
 *   错误体明示 `'reasoning_effort' must be one of: 'low', 'high', 'max'`）；
 * - zai 双参数形态（`thinking:{type:enabled,clear_thinking:false}` +
 *   `reasoning_effort:low`）HTTP 200，推理正确分离进 reasoning_content；
 * - 纯 `thinking:{type:enabled}` 也 200（值域闸只管 reasoning_effort）。
 *
 * 实现：与 kimi 兜底不同，glm 网关值域不含引擎语义档 minimal/medium，靠引擎
 * 降级链（openai-reasoning-effort.ts minimal→low、值域外取首个可用档）会把
 * medium 意图静默落到 low。所以这里直接下发 `thinkingLevelMap` 显式映射语义档
 * → glm 值域（medium→high 保「中等偏强」意图、minimal→low、off 走 thinking
 * disabled 分支），并声明 zai thinkingFormat 打开引擎的 thinking 双参数形态。
 * 服务端 thinkingConfig / runtime profile 在场时不覆盖（它们优先级更高）。
 */
const GLM_REASONING_MODEL_PATTERN = /^glm-\d+(?:\.\d+)?$/;
const isLobsteraiGlmReasoningModel = (providerName: string, modelId: string): boolean => {
  if (providerName !== ProviderName.LobsteraiServer) return false;
  const normalized = modelId.trim().toLowerCase();
  return GLM_REASONING_MODEL_PATTERN.test(normalized);
};

/** glm 系网关实测值域（见上注释）；引擎换算链据此过滤 wire 值。 */
const OPENCLAW_GLM_FALLBACK_REASONING_EFFORTS: readonly string[] = [
  'low', 'high', 'max',
];

/** 语义档 → glm 值域的显式映射（不经降级链，意图保真）。 */
const OPENCLAW_GLM_FALLBACK_THINKING_LEVEL_MAP: OpenClawThinkingLevelMap = {
  minimal: 'low',
  low: 'low',
  medium: 'high',
  high: 'high',
  xhigh: 'max',
  max: 'max',
};

/**
 * 主模型默认思考档，写进 `agents.defaults.thinkingDefault`。会话未显式选档
 * 时生效；引擎按模型能力回落（非推理模型 → off）。
 */
const OPENCLAW_DEFAULT_THINKING_LEVEL = OpenClawThinkingLevel.Medium;

const isPositiveModelLimit = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const clampModelMaxTokens = (rawMaxTokens: number | undefined, contextWindow: number | undefined): number | undefined => {
  if (!isPositiveModelLimit(rawMaxTokens)) {
    return undefined;
  }
  if (!isPositiveModelLimit(contextWindow)) {
    return rawMaxTokens;
  }
  return Math.min(rawMaxTokens, contextWindow);
};

const resolveCatalogModelMaxTokens = (
  providerId: string,
  modelId: string,
  sessionModelId: string,
): number | undefined => {
  const baseCandidateModelIds = [
    modelId,
    sessionModelId,
    normalizeModelName(modelId),
    normalizeModelName(sessionModelId),
  ].filter(Boolean);
  const candidateModelIds = Array.from(new Set([
    ...baseCandidateModelIds,
    ...baseCandidateModelIds
      .filter(candidate => candidate.toLowerCase().startsWith('claude-'))
      .map(candidate => candidate.replace(/\./g, '-')),
  ]));

  for (const candidateModelId of candidateModelIds) {
    const maxTokens = resolveOpenClawCatalogModelMaxTokens(providerId, candidateModelId);
    if (isPositiveModelLimit(maxTokens)) {
      return maxTokens;
    }
  }
  return undefined;
};

const resolveModelMaxTokensForOpenClaw = (options: {
  api: OpenClawTransportApi;
  maxTokens?: number;
  modelId: string;
  sessionModelId: string;
  descriptor: ProviderDescriptor;
  codingPlanEnabled: boolean;
  contextWindow?: number;
}): number | undefined => {
  const catalogProviderId = options.codingPlanEnabled
    ? options.descriptor.codingPlanCatalogProviderId ?? options.descriptor.providerId
    : options.descriptor.providerId;
  const catalogMaxTokens = options.api === OpenClawApiConst.AnthropicMessages
    ? resolveCatalogModelMaxTokens(
      catalogProviderId,
      options.modelId,
      options.sessionModelId,
    )
    : undefined;
  // Catalog rows only raise the default: placeholder rows such as
  // volcengine-plan/ark-code-latest (4096) sit below what we already send.
  const raisedCatalogMaxTokens = catalogMaxTokens === undefined
    ? undefined
    : Math.max(catalogMaxTokens, OPENCLAW_DEFAULT_MODEL_MAX_TOKENS);
  const rawMaxTokens = options.maxTokens
    ?? raisedCatalogMaxTokens
    ?? options.descriptor.modelDefaults?.maxTokens
    ?? (
      options.api === OpenClawApiConst.AnthropicMessages
        ? OPENCLAW_DEFAULT_MODEL_MAX_TOKENS
        : undefined
    )
    // LobsterAI completions 路兜底（见常量注释：网关默认 8192 顶是月饼案例根因）。
    // 只盖 LobsterAI：第三方 openai-completions 提供方（moonshot 等有各自
    // modelDefaults）行为保持原样，不扩面。
    ?? (
      options.api !== OpenClawApiConst.AnthropicMessages
      && options.descriptor.providerId === OpenClawProviderId.LobsteraiServer
        ? OPENCLAW_LOBSTERAI_COMPLETIONS_DEFAULT_MAX_TOKENS
        : undefined
    );
  return clampModelMaxTokens(rawMaxTokens, options.contextWindow);
};

const PROVIDER_REGISTRY: Record<string, ProviderDescriptor> = {
  [ProviderName.LobsteraiServer]: {
    providerId: OpenClawProviderId.LobsteraiServer,
    resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
    normalizeBaseUrl: url => {
      const proxyPort = getOpenClawTokenProxyPort();
      return proxyPort ? `http://127.0.0.1:${proxyPort}/v1` : stripChatCompletionsSuffix(url);
    },
    resolveApiKey: () => {
      const proxyPort = getOpenClawTokenProxyPort();
      return proxyPort ? '${LOBSTER_PROXY_TOKEN}' : `\${${providerApiKeyEnvVar('server')}}`;
    },
  },

  [ProviderName.Moonshot]: {
    providerId: OpenClawProviderId.Moonshot,
    resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
    normalizeBaseUrl: stripChatCompletionsSuffix,
    modelDefaults: {
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 256000,
      maxTokens: 8192,
    },
  },

  [ProviderName.Gemini]: {
    providerId: OpenClawProviderId.Google,
    resolveApi: () => OpenClawApiConst.GoogleGenerativeAI as OpenClawTransportApi,
    normalizeBaseUrl: normalizeGeminiBaseUrl,
    modelDefaults: {
      reasoning: true,
    },
  },

  [ProviderName.Xai]: {
    providerId: OpenClawProviderId.Xai,
    // The bundled xai extension expects the Responses API; it also unlocks
    // Grok server-side tools (x-search etc.) that openai-completions lacks.
    resolveApi: () => OpenClawApiConst.OpenAIResponses as OpenClawTransportApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },

  // xAI OAuth (SuperGrok / X Premium entitlement): the credential lives in the
  // OpenClaw auth-profiles store (written by xaiAuth.ts); the bundled xai
  // plugin injects the Bearer token and auto-refreshes it, so no API key is
  // emitted into the provider config.
  [`${ProviderName.Xai}:oauth`]: {
    providerId: OpenClawProviderId.Xai,
    resolveApi: () => OpenClawApiConst.OpenAIResponses as OpenClawTransportApi,
    normalizeBaseUrl: () => XAI_BASE_URL,
    resolveApiKey: () => undefined,
  },

  [ProviderName.Anthropic]: {
    providerId: OpenClawProviderId.Anthropic,
    resolveApi: () => OpenClawApiConst.AnthropicMessages as OpenClawTransportApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },

  [ProviderName.OpenAI]: {
    providerId: OpenClawProviderId.OpenAI,
    resolveApi: ({ baseURL }) =>
      shouldUseOpenAIResponsesApi(ProviderName.OpenAI, baseURL)
        ? (OpenClawApiConst.OpenAIResponses as OpenClawTransportApi)
        : (OpenClawApiConst.OpenAICompletions as OpenClawTransportApi),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },

  [`${ProviderName.OpenAI}:oauth`]: {
    providerId: OpenClawProviderId.OpenAI,
    resolveApi: () => OpenClawApiConst.OpenAIChatGPTResponses as OpenClawTransportApi,
    normalizeBaseUrl: () => OPENAI_CODEX_BASE_URL,
    resolveApiKey: () => undefined,
  },

  [ProviderName.DeepSeek]: {
    providerId: OpenClawProviderId.DeepSeek,
    resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
    normalizeBaseUrl: stripChatCompletionsSuffix,
    resolveModelReasoning: resolveDeepSeekModelReasoning,
  },

  [ProviderName.Qwen]: {
    providerId: OpenClawProviderId.Qwen,
    resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },

  [ProviderName.Zhipu]: {
    providerId: OpenClawProviderId.Zai,
    resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },

  [ProviderName.Volcengine]: {
    providerId: OpenClawProviderId.Volcengine,
    resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
    normalizeBaseUrl: stripChatCompletionsSuffix,
    codingPlanCatalogProviderId: OpenClawProviderId.VolcenginePlan,
  },

  [ProviderName.Minimax]: {
    providerId: OpenClawProviderId.Minimax,
    resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },
  [`${ProviderName.Minimax}:oauth`]: {
    providerId: OpenClawProviderId.MinimaxPortal,
    resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },

  [ProviderName.Youdaozhiyun]: {
    providerId: OpenClawProviderId.Youdaozhiyun,
    resolveApi: () => OpenClawApiConst.OpenAICompletions as OpenClawTransportApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },

  [ProviderName.StepFun]: {
    providerId: OpenClawProviderId.StepFun,
    resolveApi: () => OpenClawApiConst.OpenAICompletions as OpenClawTransportApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },

  [ProviderName.Xiaomi]: {
    providerId: OpenClawProviderId.Xiaomi,
    resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
    normalizeBaseUrl: stripChatCompletionsSuffix,
    resolveModelReasoning: () => true,
  },

  [ProviderName.OpenRouter]: {
    providerId: OpenClawProviderId.OpenRouter,
    resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },

  [ProviderName.Ollama]: {
    providerId: OpenClawProviderId.Ollama,
    resolveApi: () => OpenClawApiConst.OpenAICompletions as OpenClawTransportApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },

  [ProviderName.LmStudio]: {
    providerId: OpenClawProviderId.LmStudio,
    resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
    normalizeBaseUrl: stripChatCompletionsSuffix,
  },

  [ProviderName.Copilot]: {
    providerId: OpenClawProviderId.LobsteraiCopilot,
    resolveApi: () => OpenClawApiConst.OpenAICompletions as OpenClawTransportApi,
    normalizeBaseUrl: stripChatCompletionsSuffix,
    resolveRuntimeBaseUrl: () => {
      const proxyBase = getCoworkOpenAICompatProxyBaseURL('local');
      return proxyBase ? `${proxyBase}/v1/copilot` : null;
    },
    resolveApiKey: () => '${LOBSTER_PROXY_TOKEN}',
  },
};

const DEFAULT_DESCRIPTOR: ProviderDescriptor = {
  providerId: OpenClawProviderId.Lobster,
  resolveApi: ({ apiType, baseURL }) => mapApiTypeToOpenClawApi(apiType, undefined, baseURL),
  normalizeBaseUrl: stripChatCompletionsSuffix,
};

const resolveDescriptor = (
  providerName: string,
  codingPlanEnabled: boolean,
  authType?: 'apikey' | 'oauth',
): ProviderDescriptor => {
  if (providerName === ProviderName.OpenAI && authType === 'oauth') {
    return PROVIDER_REGISTRY[`${ProviderName.OpenAI}:oauth`];
  }
  if (providerName === ProviderName.Minimax && authType === 'oauth') {
    return PROVIDER_REGISTRY[`${ProviderName.Minimax}:oauth`];
  }
  if (providerName === ProviderName.Xai && authType === 'oauth') {
    return PROVIDER_REGISTRY[`${ProviderName.Xai}:oauth`];
  }
  if (codingPlanEnabled) {
    const compositeKey = `${providerName}:codingPlan`;
    if (compositeKey in PROVIDER_REGISTRY) {
      return PROVIDER_REGISTRY[compositeKey];
    }
  }
  if (providerName in PROVIDER_REGISTRY) {
    return PROVIDER_REGISTRY[providerName];
  }
  return {
    ...DEFAULT_DESCRIPTOR,
    providerId: providerName || OpenClawProviderId.Lobster,
  };
};

export const buildProviderSelection = (options: {
  apiKey: string;
  baseURL: string;
  modelId: string;
  apiType: 'anthropic' | 'openai' | undefined;
  providerName?: string;
  authType?: 'apikey' | 'oauth';
  codingPlanEnabled?: boolean;
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  modelName?: string;
  contextWindow?: number;
  maxTokens?: number;
  runtimeProfile?: unknown;
  thinkingConfig?: ModelThinkingConfig;
}): OpenClawProviderSelection => {
  const providerName = options.providerName ?? '';
  const descriptor = resolveDescriptor(providerName, !!options.codingPlanEnabled, options.authType);

  let baseUrl =
    descriptor.resolveRuntimeBaseUrl?.() ?? descriptor.normalizeBaseUrl(options.baseURL);
  const api = descriptor.resolveApi({
    apiType: options.apiType,
    baseURL: options.baseURL,
  });

  // When DashScope Anthropic URL is forced to OpenAI format, rewrite the
  // base URL to the corresponding OpenAI-compatible endpoint.
  if (api === 'openai-completions' && options.apiType === 'anthropic' && isDashScopeUrl(baseUrl)) {
    baseUrl = rewriteDashScopeAnthropicToOpenAI(baseUrl);
  }
  const apiKey = descriptor.resolveApiKey
    ? descriptor.resolveApiKey({ apiKey: options.apiKey, providerName })
    : `\${${providerApiKeyEnvVar(providerName)}}`;
  const sessionModelId = descriptor.resolveSessionModelId
    ? descriptor.resolveSessionModelId(options.modelId)
    : options.modelId;

  const providerModelName = resolveModelDisplayName(sessionModelId, options.modelName);
  const runtimeProfileSource = providerName === ProviderName.LobsteraiServer
    ? ModelRuntimeProfileSource.Server
    : CUSTOM_PROVIDER_NAME_PATTERN.test(providerName)
      ? ModelRuntimeProfileSource.Custom
      : ModelRuntimeProfileSource.BuiltIn;
  const runtimeProfile = resolveModelRuntimeProfile({
    source: runtimeProfileSource,
    providerId: descriptor.providerId,
    modelId: options.modelId,
    api,
    serverRuntimeProfile: options.runtimeProfile,
  });
  const runtimeProfileDefinition = runtimeProfile
    ? getModelRuntimeProfileDefinition(runtimeProfile)
    : undefined;
  const thinkingRuntimeConfig = buildOpenClawThinkingRuntimeConfig(options.thinkingConfig);
  const resolvedSupportsImage = ProviderRegistry.resolveModelSupportsImage(
    providerName,
    options.modelId,
    options.supportsImage,
  );
  const resolvedSupportsVideo = ProviderRegistry.resolveModelSupportsVideo(
    providerName,
    options.modelId,
    options.supportsVideo,
  );
  const resolvedSupportsThinking = ProviderRegistry.resolveModelSupportsThinking(
    providerName,
    options.modelId,
    options.supportsThinking,
  );
  const modelInput: string[] = runtimeProfileDefinition
    ? [...runtimeProfileDefinition.input]
    : [
        'text',
        ...(resolvedSupportsImage ? ['image'] : []),
        ...(resolvedSupportsVideo ? ['video'] : []),
      ];
  const auth = (
    (
      options.providerName === ProviderName.Minimax
      || options.providerName === ProviderName.OpenAI
      || options.providerName === ProviderName.Xai
    )
    && options.authType === 'oauth'
  )
    ? AuthType.OAuth
    : AuthType.ApiKey;

  // reasoning：descriptor 动态计算 > modelDefaults 静态值
  const descriptorReasoning = descriptor.resolveModelReasoning
    ? descriptor.resolveModelReasoning(options.modelId, !!options.codingPlanEnabled)
    : descriptor.modelDefaults?.reasoning;
  const reasoning = runtimeProfileDefinition?.reasoning
    ?? (resolvedSupportsThinking ? true : descriptorReasoning);
  // DSML 过滤开关（见 resolveDeepSeekDsmlThinkingFormat）。
  const deepseekDsmlCompat = resolveDeepSeekDsmlThinkingFormat(sessionModelId);
  // Model compat 字段单独算出来（不内联进 models 字面量）。runtime profile 的
  // compat 用的是 readonly 元组，直接 spread 会把 supportedReasoningEfforts
  // 推成 readonly 从而不满足 OpenClawModelCompat —— 所以先 Object.assign 搬运，
  // 再把该字段展开成可变副本覆盖掉。
  const modelCompatFields: OpenClawModelCompat = {};
  if (runtimeProfileDefinition) {
    Object.assign(modelCompatFields, runtimeProfileDefinition.compat);
    modelCompatFields.supportedReasoningEfforts = [
      ...(runtimeProfileDefinition.compat.supportedReasoningEfforts ?? []),
    ];
  }
  if (thinkingRuntimeConfig) {
    modelCompatFields.supportsReasoningEffort = true;
    modelCompatFields.supportedReasoningEfforts = [
      ...thinkingRuntimeConfig.supportedReasoningEfforts,
    ];
  }
  if (deepseekDsmlCompat) {
    modelCompatFields.thinkingFormat = deepseekDsmlCompat.thinkingFormat;
    // 0918 兜底参数（外层兜底方案改动 A）：思考档"传不过去"的根因在断点 A——
    // LobsterAI baseUrl 被改写为本地 token proxy 端点后，引擎
    // openclaw-completions-compat 的 supportsReasoningEffort 因
    // usesExplicitProxyLikeEndpoint 默认 false，deepseek DSML 分支只发
    // thinking={enabled}、reasoning_effort 被丢，模型用自家默认强度思考吃满输出
    // 窗口（0917 实测 reasoning_tokens=16384 = max_tokens 全额）。服务端
    // thinkingConfig 下发时上面分支已置 true（服务端优先），这里只在没下发的
    // deepseek-v4 系上补总闸，值域取引擎 DSML 分支认识的最小集，非 deepseek
    // 模型不扩面（effort 值域未知）。
    if (!thinkingRuntimeConfig) {
      modelCompatFields.supportsReasoningEffort = true;
      modelCompatFields.supportedReasoningEfforts = [
        ...OPENCLAW_DEEPSEEK_FALLBACK_REASONING_EFFORTS,
      ];
    }
  }
  // Kimi 系兜底（1106，同一根因的 kimi 扩面，现场与值域实测见
  // isLobsteraiKimiReasoningModel 注释）：kimi 无 DSML 文本过滤需求（网关原生
  // reasoning_content 分离），只补 effort 总闸；服务端 thinkingConfig / runtime
  // profile 在场时不动（它们自带 compat，优先级更高）。
  if (
    isLobsteraiKimiReasoningModel(providerName, sessionModelId)
    && !thinkingRuntimeConfig
    && !runtimeProfileDefinition
  ) {
    modelCompatFields.supportsReasoningEffort = true;
    modelCompatFields.supportedReasoningEfforts = [
      ...OPENCLAW_DEEPSEEK_FALLBACK_REASONING_EFFORTS,
    ];
  }
  // GLM 系兜底（1118，现场与值域实测见 isLobsteraiGlmReasoningModel 注释）：
  // 值域 low/high/max 与引擎语义档不重合，除 effort 总闸外还要下发
  // thinkingLevelMap 显式映射 + zai thinkingFormat（thinking 双参数形态）。
  // 服务端 thinkingConfig / runtime profile 在场时不覆盖（优先级更高）。
  let glmFallbackThinkingLevelMap: OpenClawThinkingLevelMap | undefined;
  if (
    isLobsteraiGlmReasoningModel(providerName, sessionModelId)
    && !thinkingRuntimeConfig
    && !runtimeProfileDefinition
  ) {
    modelCompatFields.thinkingFormat = 'zai';
    modelCompatFields.supportsReasoningEffort = true;
    modelCompatFields.supportedReasoningEfforts = [
      ...OPENCLAW_GLM_FALLBACK_REASONING_EFFORTS,
    ];
    glmFallbackThinkingLevelMap = { ...OPENCLAW_GLM_FALLBACK_THINKING_LEVEL_MAP };
  }
  const hasModelCompat = Object.keys(modelCompatFields).length > 0;
  // 模型窗口的声明值（服务端清单 / registry / runtime profile）。
  // maxTokens 的合法上界也按它校验——输出上限与「压缩触发窗口」是两件事，
  // 不随下面给引擎窗口加的任何上限而变（kimi-k3 的 1_048_576 maxTokens 属另一条线）。
  const declaredContextWindow = runtimeProfileDefinition?.contextWindow
    ?? ProviderRegistry.resolveModelContextWindow(
      providerName,
      options.modelId,
      options.contextWindow,
    )
    ?? descriptor.modelDefaults?.contextWindow;
  // 窗口按声明值原样下发；只有调试开关（NEXTWORK_DEBUG_CONTEXT_WINDOW_CEILING）
  // 在场时才过一道上限（20 万钳制为何被撤销，见上面的块注释）。
  const contextWindow = clampEngineContextWindow(declaredContextWindow);
  const resolvedMaxTokens = runtimeProfileDefinition?.maxTokens
    ?? ProviderRegistry.resolveModelMaxTokens(
      providerName,
      options.modelId,
      options.maxTokens,
    );
  const modelMaxTokens = resolveModelMaxTokensForOpenClaw({
    api,
    maxTokens: resolvedMaxTokens,
    modelId: options.modelId,
    sessionModelId,
    descriptor,
    codingPlanEnabled: !!options.codingPlanEnabled,
    contextWindow: declaredContextWindow,
  });
  const request = shouldUseEnvProxyForProviderBaseUrl(baseUrl)
    ? { proxy: { mode: 'env-proxy' as const } }
    : undefined;
  return {
    providerId: descriptor.providerId,
    legacyModelId: options.modelId,
    sessionModelId,
    primaryModel: `${descriptor.providerId}/${sessionModelId}`,
    ...(runtimeProfile ? { runtimeProfile } : {}),
    ...(runtimeProfile && runtimeProfileSource !== ModelRuntimeProfileSource.BuiltIn
      ? { compatibilityOwnerProfile: runtimeProfile }
      : {}),
    providerConfig: {
      baseUrl,
      api,
      ...(apiKey ? { apiKey } : {}),
      auth,
      ...(descriptor.providerId === OpenClawProviderId.LobsteraiServer
        ? { timeoutSeconds: OPENCLAW_LOBSTERAI_MODEL_TIMEOUT_SECONDS }
        : {}),
      ...(request ? { request } : {}),
      models: [
        {
          id: sessionModelId,
          name: providerModelName,
          api,
          input: modelInput,
          ...(reasoning !== undefined ? { reasoning } : {}),
          ...(runtimeProfileDefinition || thinkingRuntimeConfig || glmFallbackThinkingLevelMap
            ? {
                // glm 兜底 map 优先级最低（服务端/runtime profile 在场时它们覆盖同键）。
                thinkingLevelMap: {
                  ...(glmFallbackThinkingLevelMap ?? {}),
                  ...(runtimeProfileDefinition?.thinkingLevelMap ?? {}),
                  ...(thinkingRuntimeConfig?.thinkingLevelMap ?? {}),
                },
              }
            : {}),
          ...(hasModelCompat ? { compat: modelCompatFields } : {}),
          ...(descriptor.modelDefaults?.cost ? { cost: descriptor.modelDefaults.cost } : {}),
          ...(contextWindow !== undefined ? { contextWindow } : {}),
          ...(modelMaxTokens !== undefined
            ? { maxTokens: modelMaxTokens }
            : {}),
        },
      ],
    },
  };
};

export type OpenClawProviderModelSource = {
  source: CoworkErrorModelSource;
  providerName?: string;
  providerDisplayName?: string;
};

/**
 * Classifies an OpenClaw provider id (as reported in gateway error metadata)
 * back to the LobsterAI Settings entry it was generated from, so runtime
 * errors can tell the user whether the failing model is the LobsterAI plan,
 * a vendor coding plan, or their own custom provider.
 */
export function resolveModelSourceForOpenClawProvider(
  openclawProviderId: string,
): OpenClawProviderModelSource | undefined {
  const providerId = openclawProviderId?.trim();
  if (!providerId) return undefined;

  if (providerId === OpenClawProviderId.LobsteraiServer) {
    return {
      source: CoworkErrorModelSource.LobsterAIPlan,
      providerName: ProviderName.LobsteraiServer,
    };
  }

  for (const entry of listProviderSourceEntries()) {
    const descriptor = resolveDescriptor(
      entry.providerName,
      entry.codingPlanEnabled,
      entry.authType,
    );
    if (descriptor.providerId !== providerId) continue;

    if (entry.providerName === ProviderName.Custom) {
      return {
        source: CoworkErrorModelSource.CustomProvider,
        providerName: entry.providerName,
        providerDisplayName: entry.displayName,
      };
    }
    // Built-in providers rarely carry a user displayName; fall back to the
    // registry label ("DeepSeek", "Zhipu", ...) so the error card can name them.
    const providerDisplayName =
      entry.displayName || ProviderRegistry.get(entry.providerName)?.label || undefined;
    if (entry.codingPlanEnabled) {
      return {
        source: CoworkErrorModelSource.CodingPlan,
        providerName: entry.providerName,
        providerDisplayName,
      };
    }
    return {
      source: entry.authType === 'oauth'
        ? CoworkErrorModelSource.BuiltinOAuth
        : CoworkErrorModelSource.BuiltinProvider,
      providerName: entry.providerName,
      providerDisplayName,
    };
  }

  return undefined;
}

const buildProviderModelCatalog = (
  providers: Record<string, OpenClawProviderSelection['providerConfig']>,
): Record<string, { models: Array<{ id: string }> }> => Object.fromEntries(
  Object.entries(providers).map(([providerId, providerConfig]) => [
    providerId,
    {
      models: providerConfig.models
        .map((model) => ({ id: model.id?.trim() ?? '' }))
        .filter((model) => model.id),
    },
  ]),
);

const cloneAgentModelDefault = (
  entry: OpenClawAgentModelDefault,
): OpenClawAgentModelDefault => (
  entry.params ? { params: { ...entry.params } } : {}
);

const mergeAgentModelDefault = (
  current: OpenClawAgentModelDefault | undefined,
  next: OpenClawAgentModelDefault,
): OpenClawAgentModelDefault => ({
  ...(current ?? {}),
  ...(next.params
    ? {
        params: {
          ...(current?.params ?? {}),
          ...next.params,
        },
      }
    : {}),
});

const buildCompleteAgentModelDefaults = (
  providers: Record<string, OpenClawProviderSelection['providerConfig']>,
  customDefaults: Record<string, OpenClawAgentModelDefault>,
): Record<string, OpenClawAgentModelDefault> => {
  const modelDefaults: Record<string, OpenClawAgentModelDefault> = {};

  for (const [providerId, providerConfig] of Object.entries(providers)) {
    const normalizedProviderId = providerId.trim();
    if (!normalizedProviderId) continue;

    for (const model of providerConfig.models) {
      const modelId = model.id?.trim();
      if (!modelId) continue;

      const modelKey = `${normalizedProviderId}/${modelId}`;
      modelDefaults[modelKey] = customDefaults[modelKey]
        ? cloneAgentModelDefault(customDefaults[modelKey])
        : {};
    }
  }

  // Defensive fallback: customDefaults is normally derived while inserting into
  // providers, but preserve any entry if a future provider path diverges.
  //
  // 一个例外：provider 本身在 providers 里，但这个 model 不在它的 models[]
  // 里。这是「悬空 ref」—— 引擎见到 agents.defaults.models 指向一个
  // models.providers[...].models[] 里不存在的模型时，会直接拒绝整个 turn 并
  // 报「Found agents.defaults.models[...], but no matching
  // models.providers[...].models[] entry」（见
  // openclaw/src/agents/embedded-agent-runner/model.ts）。典型来路是全局
  // 默认模型被服务端下架后仍被 addExplicitContextCacheDefault 记了一笔。
  // 保留它不会让任何模型变得可用，只会连累同配置下本来正常的模型，所以在
  // 这里丢弃。provider 整个不在 providers 里的情况仍按上面原意保留。
  for (const [modelKey, entry] of Object.entries(customDefaults)) {
    if (modelDefaults[modelKey]) continue;

    const separatorIndex = modelKey.indexOf('/');
    if (separatorIndex > 0) {
      const providerId = modelKey.slice(0, separatorIndex);
      const modelId = modelKey.slice(separatorIndex + 1);
      const providerConfig = providers[providerId];
      const registered = providerConfig?.models.some(
        model => (model.id?.trim() ?? '') === modelId,
      );
      if (providerConfig && !registered) {
        console.warn(
          `[OpenClawConfigSync] Dropped dangling agent model default "${modelKey}": provider "${providerId}" does not expose this model.`,
        );
        continue;
      }
    }

    modelDefaults[modelKey] = cloneAgentModelDefault(entry);
  }

  return modelDefaults;
};

const upsertProviderModel = (
  providerConfig: OpenClawProviderSelection['providerConfig'],
  model: OpenClawProviderSelection['providerConfig']['models'][number],
): void => {
  const existingIndex = providerConfig.models.findIndex(existing => existing.id === model.id);
  if (existingIndex >= 0) {
    providerConfig.models[existingIndex] = {
      ...providerConfig.models[existingIndex],
      ...model,
    };
    return;
  }
  providerConfig.models.push(model);
};

const OPENCLAW_TRANSPORT_APIS = new Set<OpenClawTransportApi>([
  'anthropic-messages',
  'openai-completions',
  'openai-responses',
  'openai-chatgpt-responses',
  'google-generative-ai',
]);

export type FinalizedModelCompatibilityOwners = {
  modelProfiles: Record<string, ModelRuntimeProfileType>;
  rejectedModelRefs: string[];
};

/**
 * Provider ownership is provider-wide in OpenClaw, while the transport remains
 * model-specific. Resolve ownership after all model merges so mixed providers
 * produce the same config regardless of model insertion order.
 */
export const finalizeModelCompatibilityOwners = (
  providers: Record<string, OpenClawProviderSelection['providerConfig']>,
  candidateProfiles: Record<string, ModelRuntimeProfileType>,
): FinalizedModelCompatibilityOwners => {
  const acceptedProfiles: Record<string, ModelRuntimeProfileType> = {};
  const rejectedModelRefs: string[] = [];
  const acceptedRefsByProvider = new Map<string, Array<[string, ModelRuntimeProfileType]>>();

  for (const [modelRef, profile] of Object.entries(candidateProfiles).sort(([a], [b]) =>
    a.localeCompare(b))) {
    const separatorIndex = modelRef.indexOf('/');
    const providerId = separatorIndex > 0 ? modelRef.slice(0, separatorIndex) : '';
    const modelId = separatorIndex > 0 ? modelRef.slice(separatorIndex + 1) : '';
    const provider = providerId ? providers[providerId] : undefined;
    const model = provider?.models.find(candidate => candidate.id === modelId);
    if (
      !provider
      || !model
      || profile !== ModelRuntimeProfile.MoonshotKimiK3
      || model.api !== OpenClawApiConst.OpenAICompletions
    ) {
      rejectedModelRefs.push(modelRef);
      continue;
    }
    const refs = acceptedRefsByProvider.get(providerId) ?? [];
    refs.push([modelRef, profile]);
    acceptedRefsByProvider.set(providerId, refs);
  }

  for (const [providerId, refs] of acceptedRefsByProvider) {
    const provider = providers[providerId];
    const hasExplicitTransportApis = provider.models.every(model =>
      OPENCLAW_TRANSPORT_APIS.has(model.api));
    if (!hasExplicitTransportApis) {
      rejectedModelRefs.push(...refs.map(([modelRef]) => modelRef));
      continue;
    }
    console.log(`[OpenClawConfigSync][kimi-compat] provider=${providerId} refs=${JSON.stringify(refs)} modelsApi=${JSON.stringify(provider.models.map(m=>m.api))} hasRuntimeCompatPlugin=${hasRuntimeOpenClawExtension(OPENCLAW_MODEL_COMPAT_PLUGIN_ID)}`);
    // The compat api value only exists in runtimes that actually ship the compat
    // plugin (6.1-era). The 8.1 runtime dropped it (kimi-k3 is natively supported),
    // and its zod schema rejects api='lobsterai-model-compat', killing gateway
    // startup. Only overwrite api when the runtime really loads the plugin.
    if (!hasRuntimeOpenClawExtension(OPENCLAW_MODEL_COMPAT_PLUGIN_ID)) {
      console.warn(
        `[OpenClawConfigSync] runtime lacks ${OPENCLAW_MODEL_COMPAT_PLUGIN_ID}; keeping native model api for provider=${providerId}.`,
      );
      continue;
    }
    provider.api = OPENCLAW_MODEL_COMPAT_PLUGIN_ID;
    for (const [modelRef, profile] of refs) {
      acceptedProfiles[modelRef] = profile;
    }
  }

  return {
    modelProfiles: Object.fromEntries(
      Object.entries(acceptedProfiles).sort(([a], [b]) => a.localeCompare(b)),
    ),
    rejectedModelRefs: Array.from(new Set(rejectedModelRefs)).sort(),
  };
};

export const sanitizeModelCustomParams = (
  customParams: Record<string, unknown>,
  runtimeProfile: ModelRuntimeProfileType | undefined,
): { customParams: Record<string, unknown>; removedKeys: string[] } => {
  if (runtimeProfile !== ModelRuntimeProfile.MoonshotKimiK3) {
    return { customParams: { ...customParams }, removedKeys: [] };
  }
  const removedKeys = findKimiK3ReservedCustomParamKeys(customParams);
  if (removedKeys.length === 0) {
    return { customParams: { ...customParams }, removedKeys };
  }
  const removedKeySet = new Set(removedKeys);
  return {
    customParams: Object.fromEntries(
      Object.entries(customParams).filter(([key]) => !removedKeySet.has(key)),
    ),
    removedKeys,
  };
};

const collectCompatibilityOwnerProfile = (
  profiles: Record<string, ModelRuntimeProfileType>,
  selection: OpenClawProviderSelection,
): void => {
  if (!selection.compatibilityOwnerProfile) return;
  if (!hasRuntimeOpenClawExtension(OPENCLAW_MODEL_COMPAT_PLUGIN_ID)) {
    console.warn(
      `[OpenClawConfigSync] runtime lacks ${OPENCLAW_MODEL_COMPAT_PLUGIN_ID} plugin; skipping compatibility ownership for model=${selection.primaryModel} profile=${selection.compatibilityOwnerProfile}.`,
    );
    return;
  }
  profiles[selection.primaryModel] = selection.compatibilityOwnerProfile;
};

type OpenClawThinkingProfile = ModelThinkingConfig & {
  requestOptionsVersion?: typeof LOBSTERAI_REQUEST_OPTIONS_VERSION;
};

const collectThinkingProfile = (
  profiles: Record<string, OpenClawThinkingProfile>,
  selection: OpenClawProviderSelection,
  thinkingConfig: ModelThinkingConfig | undefined,
  requestCapabilities?: readonly LobsterAIRequestCapability[],
): void => {
  if (!thinkingConfig) return;
  // Thinking profiles are consumed by the lobsterai-model-compat plugin. Run-
  // times that don't ship it (8.1: kimi/glm/deepseek all native) can't apply
  // them, so skip collection instead of tripping the required-refs gate.
  if (!hasRuntimeOpenClawExtension(OPENCLAW_MODEL_COMPAT_PLUGIN_ID)) {
    console.warn(
      `[OpenClawConfigSync] runtime lacks ${OPENCLAW_MODEL_COMPAT_PLUGIN_ID}; skipping thinking profile for model=${selection.primaryModel}.`,
    );
    return;
  }
  profiles[selection.primaryModel] = {
    options: thinkingConfig.options.map(option => ({ ...option })),
    defaultLevel: thinkingConfig.defaultLevel,
    ...(supportsLobsterAIRequestOptionsV1(requestCapabilities)
      ? { requestOptionsVersion: LOBSTERAI_REQUEST_OPTIONS_VERSION }
      : {}),
  };
};

type ServerModelTransportMetadata = {
  modelId: string;
  apiFormat?: string;
  runtimeProfile?: unknown;
};

export const findInvalidKimiK3ServerTransports = (
  serverModels: ServerModelTransportMetadata[],
): Array<{ modelId: string; apiFormat: string }> => (
  serverModels
    .filter(model => model.runtimeProfile === ModelRuntimeProfile.MoonshotKimiK3)
    .map(model => ({
      modelId: model.modelId,
      apiFormat: model.apiFormat?.trim().toLowerCase() || 'missing',
    }))
    .filter(model => model.apiFormat !== 'openai')
    .sort((a, b) => a.modelId.localeCompare(b.modelId))
);

const normalizeServerApiType = (apiFormat?: string): 'anthropic' | 'openai' => (
  apiFormat === 'anthropic' ? 'anthropic' : 'openai'
);

// ─── 默认图片理解模型兜底 ────────────────────────────────────────────
/**
 * 引擎侧 `agents.defaults.imageModel` 是 image / pdf 工具用来「看图」的模型，
 * 跟「用户发图会不会被接受」是两码事：用户给纯文本模型（如 qwen3.7-max）发图时，
 * 引擎把图 offload 成 `[media attached: media://inbound/<id>]` 文本标记
 * （gateway/chat-attachments.ts，这条路径不报错），模型要真读到内容就得调
 * image 工具；此时若没配 imageModel，image-tool 会直接抛
 * `No image model configured. Set agents.defaults.imageModel.primary or ...`
 * （agents/model-fallback.ts:1713），用户看到的就又是一个报错。
 *
 * 客户端此前从不写这个键，所以这里挑一个服务端清单里的视觉模型兜底。
 * 顺序即优先级，取第一个「在清单里、且真能读图」的候选。
 */
export const SERVER_IMAGE_FALLBACK_MODEL_IDS: readonly string[] = [
  'doubao-seed-2-0-pro-260215',
  'doubao-seed-2-0-lite-260215',
];

/**
 * 挑选兜底图片理解模型；挑不到返回 null（调用方据此不写 imageModel）。
 *
 * 必须排除 modelType === 2：服务端清单把 doubao-seedream / g-image-2 /
 * qwen-image-2.0 / wan2.7-image 这些**文生图**模型也标了 supportsImage=true，
 * 但它们不接受图片输入，配成 imageModel 会让读图直接失败。
 */
export function pickServerImageFallbackModelId(
  serverModels: readonly ServerModelMetadata[],
): string | null {
  const byId = new Map(serverModels.map(model => [model.modelId, model]));
  for (const candidateId of SERVER_IMAGE_FALLBACK_MODEL_IDS) {
    const candidate = byId.get(candidateId);
    if (!candidate) continue;
    if (candidate.modelType === 2) continue;
    if (!candidate.supportsImage) continue;
    return candidateId;
  }
  return null;
}

const stripExplicitContextCacheProviderSuffix = (modelId: string, provider?: string): string => {
  const normalizedProvider = provider?.trim();
  if (!normalizedProvider) return modelId;
  const suffix = `-${normalizedProvider}`.toLowerCase();
  const normalized = modelId.toLowerCase();
  return normalized.endsWith(suffix)
    ? modelId.slice(0, modelId.length - suffix.length)
    : modelId;
};

const normalizeExplicitContextCacheModelId = (modelId: string, provider?: string): string => {
  const withoutProviderSuffix = stripExplicitContextCacheProviderSuffix(modelId.trim(), provider);
  const slashIndex = withoutProviderSuffix.lastIndexOf('/');
  return slashIndex >= 0
    ? withoutProviderSuffix.slice(slashIndex + 1).trim()
    : withoutProviderSuffix.trim();
};

const resolveExplicitContextCacheFamily = (
  modelId: string,
  provider?: string,
): 'qwen' | 'claude' | null => {
  const baseModelId = normalizeExplicitContextCacheModelId(modelId, provider).toLowerCase();
  if (baseModelId.startsWith('qwen3.5') || baseModelId.startsWith('qwen3.6')) {
    return 'qwen';
  }
  if (baseModelId.startsWith('claude-')) {
    return 'claude';
  }
  return null;
};

const shouldApplyProviderExplicitContextCacheDefault = (providerName?: string): boolean => {
  const normalizedProvider = providerName?.trim();
  return normalizedProvider === ProviderName.Anthropic
    || normalizedProvider === ProviderName.Qwen
    || (!!normalizedProvider && CUSTOM_PROVIDER_NAME_PATTERN.test(normalizedProvider));
};

const resolveExplicitContextCacheDefault = (options: {
  api: OpenClawTransportApi;
  modelId: string;
  provider?: string;
  explicitContextCache?: boolean;
}): OpenClawAgentModelDefault | null => {
  const family = resolveExplicitContextCacheFamily(options.modelId, options.provider);
  const enabled = options.explicitContextCache === true
    || family !== null;
  if (!enabled || family === null) return null;
  if (options.api === OpenClawApiConst.OpenAICompletions) {
    return family === 'qwen'
      ? DASHSCOPE_EXPLICIT_CONTEXT_CACHE_PARAMS
      : ANTHROPIC_COMPATIBLE_EXPLICIT_CONTEXT_CACHE_PARAMS;
  }
  if (options.api === OpenClawApiConst.AnthropicMessages) {
    return ANTHROPIC_EXPLICIT_CONTEXT_CACHE_PARAMS;
  }
  return null;
};

const addExplicitContextCacheDefault = (
  defaults: Record<string, OpenClawAgentModelDefault>,
  selection: OpenClawProviderSelection,
  source: {
    modelId: string;
    provider?: string;
    explicitContextCache?: boolean;
  },
): void => {
  const model = selection.providerConfig.models[0];
  if (!model) return;
  const contextCacheDefault = resolveExplicitContextCacheDefault({
    api: model.api,
    modelId: source.modelId,
    provider: source.provider,
    explicitContextCache: source.explicitContextCache,
  });
  if (!contextCacheDefault) return;

  if (model.api === OpenClawApiConst.OpenAICompletions) {
    model.compat = {
      ...model.compat,
      cacheControlFormat: 'anthropic',
    };
  }

  const modelKey = `${selection.providerId}/${selection.sessionModelId}`;
  defaults[modelKey] = mergeAgentModelDefault(defaults[modelKey], contextCacheDefault);
  console.info(
    `${EXPLICIT_CONTEXT_CACHE_LOG_PREFIX} [ExplicitCacheConfig] model=${selection.sessionModelId} api=${model.api} provider=${source.provider ?? selection.providerId} params=${JSON.stringify(contextCacheDefault.params ?? {})}`,
  );
};

const readPreinstalledPluginIds = (): string[] => {
  try {
    const pkgPath = path.join(app.getAppPath(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const plugins = pkg.openclaw?.plugins;
    if (!Array.isArray(plugins)) return [];
    return plugins
      .map((p: { id?: string }) => p.id)
      .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0);
  } catch {
    return [];
  }
};

type PreinstalledOpenClawPlugin = {
  packageId: string;
  pluginId: string;
};

const readPreinstalledPlugins = (): PreinstalledOpenClawPlugin[] => (
  readPreinstalledPluginIds()
    .map((packageId) => {
      const pluginId = resolveOpenClawExtensionPluginId(packageId);
      return pluginId ? { packageId, pluginId } : null;
    })
    .filter((plugin): plugin is PreinstalledOpenClawPlugin => plugin !== null)
);

const pluginMatches = (
  plugin: PreinstalledOpenClawPlugin,
  ...ids: string[]
): boolean => ids.includes(plugin.packageId) || ids.includes(plugin.pluginId);

/** show_widget 出图委派插件（openclaw-extensions/nextwork-widget-renderer）。 */
const WIDGET_RENDERER_PLUGIN_ID = 'nextwork-widget-renderer';
/**
 * 钉钉考勤闸门插件（openclaw-extensions/nextwork-dingtalk-guard）。
 * before_tool_call 钩子，拦 exec 里「用 dws 查别人考勤」的命令。
 * 不带 config：本人身份走网关进程 env（见 dingtalkDwsInstall.injectDwsGuardIdentityToEnv），
 * 写进 plugins.entries 会让身份刷新触发 MCP 运行时整体重建。
 */
const DINGTALK_GUARD_PLUGIN_ID = 'nextwork-dingtalk-guard';
/** 要求台账守卫插件（P2.0a/2.0b）：可信身份注入 + 绕过审计。 */
const REQUIREMENTS_GUARD_PLUGIN_ID = 'nextwork-requirements-guard';
/**
 * 出图回调总超时：要容得下「固定模型 + 回落模型」两次尝试，每次最多 300 秒
 * （src/main/widgetRenderRuntime.ts 的 WIDGET_RENDER_ATTEMPT_TIMEOUT_MS），再留
 * 60 秒余量给会话解析、提示词组装与网络往返。
 */
const WIDGET_RENDER_BRIDGE_TIMEOUT_MS = 660_000;

const isBundledPluginAvailable = (pluginId: string): boolean => {
  return hasBundledOpenClawExtension(pluginId);
};

export interface ResolvedMcpServer {
  name: string;
  transportType: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

// Normalize header keys to lowercase before writing to openclaw.json.
// The MCP SDK internally uses a `Headers` object which normalizes keys to lowercase,
// then OpenClaw's `buildSseEventSourceFetch` merges them back with the original config headers.
// If the config has e.g. "Authorization" (capitalized), the merge produces duplicate keys:
//   { authorization: "Bearer ...", Authorization: "Bearer ..." }
// Servers behind WAFs (e.g. Huawei Cloud) reject requests with duplicate auth headers (HTTP 500).
// Storing keys as lowercase prevents this duplication since HTTP headers are case-insensitive.
function lowercaseHeaderKeys(headers: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    result[key.toLowerCase()] = value;
  }
  return result;
}

/**
 * Generates a deterministic ASCII-safe key for MCP server names.
 * OpenClaw sanitizes non-ASCII characters in server names to hyphens,
 * which makes Chinese/CJK names unrecognizable. This function transparently
 * converts unsafe names to a stable `mcp-<hash>` form before passing to OpenClaw.
 * ASCII-only names (even with spaces/special chars) are left as-is for OpenClaw
 * to handle natively (e.g., "My Server" → "My-Server" by OpenClaw).
 */
const MCP_NAME_NON_ASCII_RE = /[^\x00-\x7F]/;

function safeServerKey(name: string): string {
  if (!MCP_NAME_NON_ASCII_RE.test(name)) return name;
  const hash = createHash('md5').update(name).digest('hex').slice(0, 8);
  return `mcp-${hash}`;
}

function buildOpenClawMcpServers(
  servers: ResolvedMcpServer[],
): Record<string, Record<string, unknown>> {
  const result: Record<string, Record<string, unknown>> = {};
  for (const server of servers) {
    const entry: Record<string, unknown> = {};
    let normalizedRemoteUrl = '';
    if (server.transportType !== 'stdio') {
      const normalizedUrl = normalizeMcpServerUrlInput(server.url);
      if (!normalizedUrl.ok) {
        console.warn(`[OpenClawConfigSync] skipped MCP server "${server.name}" because its URL is invalid`);
        continue;
      }
      normalizedRemoteUrl = normalizedUrl.url;
    }

    switch (server.transportType) {
      case 'stdio':
        if (server.command) entry.command = server.command;
        if (server.args?.length) entry.args = server.args;
        if (server.env && Object.keys(server.env).length > 0) entry.env = server.env;
        break;
      case 'sse':
        entry.url = normalizedRemoteUrl;
        if (server.headers && Object.keys(server.headers).length > 0)
          entry.headers = lowercaseHeaderKeys(server.headers);
        break;
      case 'http':
        entry.url = normalizedRemoteUrl;
        if (server.headers && Object.keys(server.headers).length > 0)
          entry.headers = lowercaseHeaderKeys(server.headers);
        entry.transport = 'streamable-http';
        break;
    }
    result[safeServerKey(server.name)] = entry;
  }
  return result;
}

export type OpenClawConfigSyncResult = {
  ok: boolean;
  changed: boolean;
  configPath: string;
  error?: string;
  agentsMdWarning?: string;
  bindingsChanged?: boolean;
  changedTopLevelKeys?: string[];
  restartImpact?: OpenClawConfigImpact;
};

const buildStreamingModeConfig = (
  mode: 'off' | 'partial' | 'block' | 'progress',
): { mode: 'off' | 'partial' | 'block' | 'progress' } => ({
  mode,
});

const buildManagedBrowserProxyExtraArgs = (browserWebAccess: BrowserWebAccessConfig): string[] => {
  if (
    !isSystemProxyEnabled()
    || !browserWebAccess.followGlobalProxy
    || browserWebAccess.networkMode !== BrowserNetworkMode.ProxyCompatible
  ) {
    return [];
  }

  const proxyUrl = getActiveSystemProxyUrl()?.trim();
  return proxyUrl ? [`${CHROME_PROXY_SERVER_ARG_PREFIX}${proxyUrl}`] : [];
};

// Route Feishu instances by the *same* account slots that sync() writes.
// Filtering secrets by appSecret would drop an instance whose secret is not filled in yet
// and shift every later account's secret up by one slot (secret of A lands on B).
const getSyncedFeishuInstances = (instances: FeishuInstanceConfig[]): FeishuInstanceConfig[] => (
  instances.filter(instance => instance.enabled && instance.appId)
);

// DingTalk/QQ/WeCom/POPO share Feishu's two-field split: a primary credential
// decides whether the account exists, and a separate secret is injected through
// env. Both sides must select with the *primary* field, otherwise the secret
// side can drop an instance whose secret is not filled in yet and shift every
// later account's secret up by one slot (secret of A lands on B). Telegram and
// Discord carry no such split — their botToken is both the key and the secret.
const getSyncedDingTalkInstances = (
  instances: DingTalkInstanceConfig[],
): DingTalkInstanceConfig[] => (
  instances.filter(instance => instance.enabled && instance.clientId)
);

const getSyncedQQInstances = (instances: QQInstanceConfig[]): QQInstanceConfig[] => (
  instances.filter(instance => instance.enabled && instance.appId)
);

const getSyncedWecomInstances = (instances: WecomInstanceConfig[]): WecomInstanceConfig[] => (
  instances.filter(instance => instance.enabled && instance.botId)
);

const getSyncedPopoInstances = (instances: PopoInstanceConfig[]): PopoInstanceConfig[] => (
  instances.filter(instance => instance.enabled && instance.appKey)
);

type OpenClawConfigSyncDeps = {
  engineManager: OpenClawEngineManager;
  getCoworkConfig: () => CoworkConfig;
  getBrowserWebAccessConfig?: () => Partial<BrowserWebAccessConfig> | null | undefined;
  isEnterprise: () => boolean;
  getOpenClawSessionPolicy?: () => { keepAlive: OpenClawSessionKeepAlive };
  getTelegramInstances?: () => TelegramInstanceConfig[];
  getDiscordInstances?: () => DiscordInstanceConfig[];
  getDingTalkInstances?: () => DingTalkInstanceConfig[];
  getFeishuInstances?: () => FeishuInstanceConfig[];
  getQQInstances?: () => QQInstanceConfig[];
  getWecomInstances?: () => WecomInstanceConfig[];
  getPopoInstances: () => PopoInstanceConfig[];
  getEmailOpenClawConfig?: () => EmailMultiInstanceConfig;
  getNimInstances?: () => NimInstanceConfig[];
  getNeteaseBeeChanConfig: () => NeteaseBeeChanConfig | null;
  getWeixinConfig: () => WeixinOpenClawConfig | null;
  getIMSettings?: () => IMSettings | null;
  getResolvedMcpServers?: () => ResolvedMcpServer[];
  getAskUserCallbackUrl?: () => string | null;
  getMediaCallbackUrl?: () => string | null;
  getWebSearchCallbackUrl?: () => string | null;
  getWidgetRenderCallbackUrl?: () => string | null;
  getMemoryWriteCallbackUrl?: () => string | null;
  getBrowserCallbackUrl?: () => string | null;
  getLobsterBrowserMcpCommand?: () => string | null;
  getLobsterBrowserMcpStdioLaunch?: () => LobsterBrowserMcpStdioLaunch | null;
  getOfficeMcpServers?: () => Record<string, OfficeMcpStdioLaunch>;
  getMcpBridgeSecret?: () => string;
  /** 云平台 Agent-CLI(nextclaw)的登录态 token;未登录返回 null。 */
  getNextclawAccessToken?: () => string | null;
  getSkillsList?: () => Array<{ id: string; name: string; skillKey: string; enabled: boolean }>;
  getAgents?: () => Agent[];
  getUserPlugins?: () => Array<{ pluginId: string; enabled: boolean; config?: Record<string, unknown> }>;
  canUseMediaGeneration?: () => boolean;
};

export class OpenClawConfigSync {
  private readonly engineManager: OpenClawEngineManager;
  private readonly getCoworkConfig: () => CoworkConfig;
  private readonly getBrowserWebAccessConfig: () => Partial<BrowserWebAccessConfig> | null | undefined;
  private readonly isEnterprise: () => boolean;
  private readonly getOpenClawSessionPolicy?: () => { keepAlive: OpenClawSessionKeepAlive };
  private readonly getTelegramInstances: () => TelegramInstanceConfig[];
  private readonly getDiscordInstances: () => DiscordInstanceConfig[];
  private readonly getDingTalkInstances: () => DingTalkInstanceConfig[];
  private readonly getFeishuInstances: () => FeishuInstanceConfig[];
  private readonly getQQInstances: () => QQInstanceConfig[];
  private readonly getWecomInstances: () => WecomInstanceConfig[];
  private readonly getPopoInstances: () => PopoInstanceConfig[];
  private readonly getEmailOpenClawConfig?: () => EmailMultiInstanceConfig;
  private readonly getNimInstances: () => NimInstanceConfig[];
  private readonly getNeteaseBeeChanConfig: () => NeteaseBeeChanConfig | null;
  private readonly getWeixinConfig: () => WeixinOpenClawConfig | null;
  private readonly getIMSettings?: () => IMSettings | null;
  private readonly getResolvedMcpServers?: () => ResolvedMcpServer[];
  private readonly getAskUserCallbackUrl?: () => string | null;
  private readonly getMediaCallbackUrl?: () => string | null;
  private readonly getWebSearchCallbackUrl?: () => string | null;
  private readonly getWidgetRenderCallbackUrl?: () => string | null;
  private readonly getMemoryWriteCallbackUrl?: () => string | null;
  private readonly getBrowserCallbackUrl?: () => string | null;
  private readonly getLobsterBrowserMcpCommand?: () => string | null;
  private readonly getLobsterBrowserMcpStdioLaunch?: () => LobsterBrowserMcpStdioLaunch | null;
  private readonly getOfficeMcpServers?: () => Record<string, OfficeMcpStdioLaunch>;
  private readonly getMcpBridgeSecret?: () => string;
  private readonly getNextclawAccessToken?: () => string | null;
  private readonly getSkillsList?: () => Array<{ id: string; name: string; skillKey: string; enabled: boolean }>;
  private readonly getAgents?: () => Agent[];
  private readonly getUserPlugins: () => Array<{ pluginId: string; enabled: boolean; config?: Record<string, unknown> }>;
  private readonly canUseMediaGeneration: () => boolean;
  private previousBindingsJson?: string;
  private currentBindingsObj: { bindings?: Array<Record<string, unknown>> } = {};

  constructor(deps: OpenClawConfigSyncDeps) {
    this.engineManager = deps.engineManager;
    this.getCoworkConfig = deps.getCoworkConfig;
    this.getBrowserWebAccessConfig = deps.getBrowserWebAccessConfig ?? (() => null);
    this.isEnterprise = deps.isEnterprise;
    this.getOpenClawSessionPolicy = deps.getOpenClawSessionPolicy;
    this.getTelegramInstances = deps.getTelegramInstances ?? (() => []);
    this.getDiscordInstances = deps.getDiscordInstances ?? (() => []);
    this.getDingTalkInstances = deps.getDingTalkInstances ?? (() => []);
    this.getFeishuInstances = deps.getFeishuInstances ?? (() => []);
    this.getQQInstances = deps.getQQInstances ?? (() => []);
    this.getWecomInstances = deps.getWecomInstances ?? (() => []);
    this.getPopoInstances = deps.getPopoInstances;
    this.getEmailOpenClawConfig = deps.getEmailOpenClawConfig;
    this.getNimInstances = deps.getNimInstances ?? (() => []);
    this.getNeteaseBeeChanConfig = deps.getNeteaseBeeChanConfig;
    this.getWeixinConfig = deps.getWeixinConfig;
    this.getIMSettings = deps.getIMSettings;
    this.getResolvedMcpServers = deps.getResolvedMcpServers;
    this.getAskUserCallbackUrl = deps.getAskUserCallbackUrl;
    this.getMediaCallbackUrl = deps.getMediaCallbackUrl;
    this.getWebSearchCallbackUrl = deps.getWebSearchCallbackUrl;
    this.getWidgetRenderCallbackUrl = deps.getWidgetRenderCallbackUrl;
    this.getMemoryWriteCallbackUrl = deps.getMemoryWriteCallbackUrl;
    this.getBrowserCallbackUrl = deps.getBrowserCallbackUrl;
    this.getLobsterBrowserMcpCommand = deps.getLobsterBrowserMcpCommand;
    this.getLobsterBrowserMcpStdioLaunch = deps.getLobsterBrowserMcpStdioLaunch;
    this.getOfficeMcpServers = deps.getOfficeMcpServers;
    this.getMcpBridgeSecret = deps.getMcpBridgeSecret;
    this.getNextclawAccessToken = deps.getNextclawAccessToken;
    this.getSkillsList = deps.getSkillsList;
    this.getAgents = deps.getAgents;
    this.getUserPlugins = deps.getUserPlugins ?? (() => []);
    this.canUseMediaGeneration = deps.canUseMediaGeneration ?? (() => false);
  }

  /**
   * Stamp the `meta` field onto an openclaw config object before writing.
   *
   * OpenClaw's config health monitor (`observeConfigSnapshot`) compares every
   * read against a "last known good" fingerprint.  One of the checks is
   * `hasConfigMeta` — if the previous good config had `meta` but the current
   * one doesn't, an anomaly is logged and the file content is persisted as a
   * `.clobbered.<timestamp>` snapshot.  Because LobsterAI writes openclaw.json
   * directly (bypassing OpenClaw's own `writeConfigFile` which calls
   * `stampConfigVersion`), we need to stamp `meta` ourselves.
   */
  private stampConfigMeta(config: Record<string, unknown>): Record<string, unknown> {
    let version: string | null = null;
    try {
      version =
        this.engineManager.getStatus().version ||
        this.engineManager.getDesiredVersion();
    } catch {
      // Engine manager may not be fully initialised (e.g. in tests).
    }
    // Preserve every other meta field: OpenClaw stores `meta.migrations`
    // (e.g. modelPolicyAllowlist) there, and dropping it makes the runtime treat
    // the legacy `agents.defaults.models` map as a live allowlist again on every
    // start — the runtime re-materializes the policy, we drop it, and the config
    // flip-flops.  `lastTouchedAt` is retired in v2026.8.1 (machine state), so it
    // is dropped rather than carried back in.
    const meta = { ...asConfigRecord(config.meta) };
    delete meta.lastTouchedAt;
    return {
      ...config,
      meta: {
        ...meta,
        ...(version ? { lastTouchedVersion: version } : {}),
      },
    };
  }

  /**
   * Whether the current engine runtime uses the 2026.8.x config schema.
   * v2026.8.1 rejects 6.1-era keys (agents.defaults.cwd, agents.*.cwd);
   * older runtimes accept them. `cron.skipMissedJobs` is NOT part of that
   * split any more — it is gated on the runtime bundle instead (see
   * `engineSupportsSkipMissedJobs`). Defaults to false so the 6.1 behaviour is
   * preserved when the version can't be resolved.
   */
  private usesOpenClaw831ConfigSchema(): boolean {
    let version: string | null = null;
    try {
      version =
        this.engineManager.getStatus().version ||
        this.engineManager.getDesiredVersion();
    } catch {
      return false;
    }
    if (!version) {
      return false;
    }
    const match = /v?(\d+)\.(\d+)\.(\d+)/.exec(version);
    if (!match) {
      return false;
    }
    const year = Number(match[1]);
    const minor = Number(match[2]);
    if (year !== 2026) {
      return year > 2026;
    }
    return minor >= 8;
  }

  /**
   * Whether the resolved engine runtime's config schema actually recognises
   * `cron.runRetentionDays` — the capability gate for writing that key.
   *
   * Version numbers can NOT gate this: the key landed in engine commit 05cbdc71e
   * (2026-10-21, ST-T110) while the engine version string stayed `2026.8.1`,
   * and runtime bundles built from other branches after that date also lack it
   * (2026-11-03 incident: main-line bundle overwriting this branch's vendor
   * runtime). The only honest signal is the runtime's own build artifact:
   * the zod schema compiles the literal `runRetentionDays` into
   * `gateway-bundle.mjs`, so a byte search there tells us whether THIS runtime
   * accepts the key. Fails closed (no key on doubt) — a 7-day default is a
   * recoverable nuisance, an exit-78 dead gateway is not.
   */
  private runRetentionSupportCache = new Map<string, boolean>();

  private engineSupportsRunRetentionDays(): boolean {
    let root: string | null = null;
    try {
      root = this.engineManager.getRuntimeRoot();
    } catch {
      return false;
    }
    if (!root) {
      return false;
    }

    // Cache by root + bundle mtime so an in-place vendor rebuild (dev flow)
    // is re-evaluated without restarting the app.
    const bundlePath = path.join(root, 'gateway-bundle.mjs');
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(bundlePath).mtimeMs;
    } catch {
      // No bundle entry (pre-bundle runtimes) — cannot attest the key; fail closed.
      return false;
    }
    const cacheKey = `${root}\u0000${mtimeMs}`;
    const cached = this.runRetentionSupportCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    let supported = false;
    try {
      // ASCII literal → raw byte search, no utf8 decode of the ~32MB bundle.
      const bundle = fs.readFileSync(bundlePath);
      supported = bundle.indexOf('runRetentionDays') !== -1;
    } catch {
      supported = false;
    }
    this.runRetentionSupportCache.set(cacheKey, supported);
    return supported;
  }

  private skipMissedJobsSupportCache = new Map<string, boolean>();

  /**
   * Whether the resolved engine runtime's config schema recognises
   * `cron.skipMissedJobs` — the capability gate for writing that key.
   *
   * 2026-12-09: the 8.1 branch of `usesOpenClaw831ConfigSchema()` used to drop
   * this key unconditionally ("8.1 rejects 6.1-era keys"), but the 8.1 patch
   * `openclaw-cron-skip-missed-jobs.patch` teaches the engine both the zod
   * schema entry and the fast-forward branch. So on every 2026.8.x runtime the
   * user's "skip missed jobs" setting (default on) was silently discarded and
   * the engine kept replaying occurrences missed while the app was closed
   * (Mac test machine 1.2.5: a 17:30 weekday reminder fired at 14:10 right
   * after an upgrade).
   *
   * Same gate shape as `engineSupportsRunRetentionDays()`: version numbers
   * cannot attest the key, so byte-search the runtime's own bundle for the
   * schema literal and fail closed (key omitted → engine default, which is the
   * pre-existing catch-up behaviour, never an exit-78 dead gateway).
   *
   * Pre-2026.8 runtimes skip the probe: the previous code wrote the key to them
   * unconditionally and their bundles carry the schema entry too, so that path
   * is left exactly as it was.
   */
  private engineSupportsSkipMissedJobs(): boolean {
    if (!this.usesOpenClaw831ConfigSchema()) {
      return true;
    }
    let root: string | null = null;
    try {
      root = this.engineManager.getRuntimeRoot();
    } catch {
      return false;
    }
    if (!root) {
      return false;
    }

    const bundlePath = path.join(root, 'gateway-bundle.mjs');
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(bundlePath).mtimeMs;
    } catch {
      return false;
    }
    const cacheKey = `${root}\u0000${mtimeMs}`;
    const cached = this.skipMissedJobsSupportCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    let supported = false;
    try {
      const bundle = fs.readFileSync(bundlePath);
      // The zod schema entry is the only place that proves the key is accepted.
      // The help/label tables carry the same literal in dotted form
      // ("cron.skipMissedJobs"), so anchor on the bare key followed by a zod
      // optional() call rather than a plain substring search.
      supported = /skipMissedJobs:\s*[A-Za-z_$][\w$]*\(\)\.optional\(\)/.test(
        bundle.toString('latin1'),
      );
    } catch {
      supported = false;
    }
    this.skipMissedJobsSupportCache.set(cacheKey, supported);
    return supported;
  }

  private buildSessionConfig(): Record<string, unknown> {
    const policy = this.getOpenClawSessionPolicy?.() ?? {
      keepAlive: OpenClawSessionKeepAlive.ThirtyDays,
    };
    return buildOpenClawSessionConfig(policy);
  }

  private buildBrowserConfig(browserWebAccess: BrowserWebAccessConfig): Record<string, unknown> {
    const allowedHostnames = normalizeBrowserHostnamePolicyList(browserWebAccess.allowedHostnames);
    const blockedHostnames = normalizeBrowserHostnamePolicyList(browserWebAccess.blockedHostnames);
    const extraArgs = buildManagedBrowserProxyExtraArgs(browserWebAccess);
    const ssrfPolicy = browserWebAccess.networkMode === BrowserNetworkMode.Strict
      ? {
          dangerouslyAllowPrivateNetwork: false,
          ...(allowedHostnames.length > 0
            ? { allowedHostnames, hostnameAllowlist: allowedHostnames }
            : {}),
          ...(blockedHostnames.length > 0 ? { blockedHostnames } : {}),
        }
      : {
          dangerouslyAllowPrivateNetwork: true,
          ...(blockedHostnames.length > 0 ? { blockedHostnames } : {}),
        };

    const commonConfig = {
      enabled: true,
      evaluateEnabled: browserWebAccess.evaluateEnabled,
      ssrfPolicy,
    };

    if (browserWebAccess.displayMode === BrowserDisplayMode.InApp) {
      const callbackUrl = this.getBrowserCallbackUrl?.();
      const mcpCommand = this.getLobsterBrowserMcpCommand?.();
      if (callbackUrl && mcpCommand) {
        return {
          ...commonConfig,
          defaultProfile: BrowserRuntimeProfile.InApp,
          profiles: {
            [BrowserRuntimeProfile.InApp]: {
              driver: 'existing-session',
              attachOnly: true,
              mcpCommand,
              mcpArgs: [`--lobster-bridge-url=${callbackUrl}`],
            },
          },
        };
      }
      console.warn('[OpenClawConfigSync] In-app browser bridge is unavailable; falling back to external browser.');
    }

    return {
      ...commonConfig,
      defaultProfile: BrowserRuntimeProfile.Managed,
      // Managed tools stay off-screen by default. Users can opt into a visible
      // window for sign-in/CAPTCHA flows in Settings -> Browser.
      headless: browserWebAccess.headless !== false,
      ...(extraArgs.length > 0 ? { extraArgs } : {}),
    };
  }

  private buildWebToolsConfig(
    browserWebAccess: BrowserWebAccessConfig,
    resolvedSearchProvider?: BrowserWebSearchProviderValue,
  ): Record<string, unknown> {
    const searchEnabled = browserWebAccess.webSearch.enabled;
    const fetch = browserWebAccess.webFetch;
    const useTrustedEnvProxy = fetch.followGlobalProxy && isSystemProxyEnabled();
    const fetchConfig = {
      enabled: fetch.enabled,
      readability: fetch.readability,
      ...(useTrustedEnvProxy ? { useTrustedEnvProxy: true } : {}),
      ...(fetch.timeoutSeconds ? { timeoutSeconds: fetch.timeoutSeconds } : {}),
      ...(fetch.maxRedirects ? { maxRedirects: fetch.maxRedirects } : {}),
      ...(fetch.maxChars ? { maxChars: fetch.maxChars } : {}),
      ...(fetch.userAgent ? { userAgent: fetch.userAgent } : {}),
      ...(fetch.allowRfc2544BenchmarkRange === true
        ? { ssrfPolicy: { allowRfc2544BenchmarkRange: true } }
        : {}),
    };

    return {
      deny: [
        ...MANAGED_CONTROL_PLANE_DENY_TOOLS,
        ...(searchEnabled ? [] : [MANAGED_WEB_SEARCH_TOOL]),
      ],
      loopDetection: MANAGED_TOOL_LOOP_DETECTION,
      // Keep core file/shell tools directly visible while exposing every other
      // effective tool through a bounded name + description directory. The
      // model can search, inspect, and call deferred tools without a prompt
      // regex deciding which capabilities exist.
      toolSearch: MANAGED_TOOL_SEARCH,
      web: {
        search: {
          enabled: searchEnabled,
          ...(searchEnabled && resolvedSearchProvider
            ? { provider: resolvedSearchProvider }
            : {}),
        },
        fetch: fetchConfig,
      },
    };
  }

  sync(reason: string): OpenClawConfigSyncResult {
    const configPath = this.engineManager.getConfigPath();
    const coworkConfig = this.getCoworkConfig();
    const dingTalkInstances = this.getDingTalkInstances();
    const hasDingTalkOpenClaw = dingTalkInstances.some(i => i.enabled && i.clientId);
    const mainWorkspacePath = getMainAgentWorkspacePath(this.engineManager.getStateDir());
    try {
      ensureDefaultIdentity(mainWorkspacePath);
    } catch (error) {
      console.warn('[OpenClawConfigSync] failed to sync the main agent identity (non-fatal):', error);
    }
    const browserWebAccess = normalizeBrowserWebAccessConfig(this.getBrowserWebAccessConfig());
    const serverModels = getAllServerModelMetadata();
    const agents = this.getAgents?.() ?? [];
    const userDataSkillsDir = path.join(app.getPath('userData'), 'SKILLs');
    const workspaceDirs = [
      mainWorkspacePath,
      ...agents
        .filter(agent => agent.id !== AgentId.Main && agent.enabled)
        .map(agent => path.join(this.engineManager.getStateDir(), `workspace-${agent.id}`)),
    ];
    try {
      ensureOpenClawWorkspaceSkillLinks(workspaceDirs, userDataSkillsDir);
    } catch (error) {
      return {
        ok: false,
        changed: false,
        configPath,
        error: `OpenClaw workspace skills setup failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const invalidKimiK3Transports = findInvalidKimiK3ServerTransports(serverModels);
    if (invalidKimiK3Transports.length > 0) {
      const invalidRefs = invalidKimiK3Transports
        .map(model => `${model.modelId} (${model.apiFormat})`)
        .join(', ');
      return {
        ok: false,
        changed: false,
        configPath,
        error: `OpenClaw config sync failed: Kimi K3 package models require apiFormat "openai": ${invalidRefs}.`,
      };
    }
    const apiResolution = resolveRawApiConfig();

    if (!apiResolution.config) {
      // Enterprise mode: proceed with full config generation even without a
      // resolved API model. The enterprise openclaw.json merge (called after
      // sync) will supply providers and the primary model. Writing only the
      // minimal config would lose sandbox settings, plugins, AGENTS.md, etc.
      if (this.isEnterprise()) {
        console.log(
          '[OpenClawConfigSync] enterprise mode: no API config resolved, generating full config with empty providers (enterprise merge will supply them)',
        );
      } else {
        // No API/model configured yet (fresh install).
        // Write a minimal config so the gateway can start — it just won't have
        // any model provider until the user configures one.
        const result = this.writeMinimalConfig(configPath, reason);
        // Still sync AGENTS.md even when API is not configured — skills/systemPrompt
        // may already be set and should be available when the user configures a model.
        const agentsMdWarning = this.syncAgentsMd(mainWorkspacePath, coworkConfig, hasDingTalkOpenClaw);
        this.syncWeatherSkillManagedSection();
        this.syncPerAgentWorkspaces(mainWorkspacePath, coworkConfig, hasDingTalkOpenClaw);
        if (agentsMdWarning) result.agentsMdWarning = agentsMdWarning;
        return result;
      }
    }
    let allProvidersMap: Record<string, OpenClawProviderSelection['providerConfig']> = {};
    const perModelCustomDefaults: Record<string, OpenClawAgentModelDefault> = {};
    const candidateModelProfiles: Record<string, ModelRuntimeProfileType> = {};
    const candidateThinkingProfiles: Record<string, OpenClawThinkingProfile> = {};
    let primaryModel = '';
    let providerSelection: OpenClawProviderSelection | null = null;

    if (apiResolution.config) {
      const { baseURL, apiKey, model, apiType } = apiResolution.config;
      const modelId = model.trim();
      if (!modelId) {
        return {
          ok: false,
          changed: false,
          configPath,
          error: 'OpenClaw config sync failed: resolved model is empty.',
        };
      }

      providerSelection = buildProviderSelection({
        apiKey,
        baseURL,
        modelId,
        apiType,
        providerName: apiResolution.providerMetadata?.providerName,
        authType: apiResolution.providerMetadata?.authType,
        codingPlanEnabled: apiResolution.providerMetadata?.codingPlanEnabled,
        supportsImage: apiResolution.providerMetadata?.supportsImage,
        supportsVideo: apiResolution.providerMetadata?.supportsVideo,
        supportsThinking: apiResolution.providerMetadata?.supportsThinking,
        modelName: apiResolution.providerMetadata?.modelName,
        contextWindow: apiResolution.providerMetadata?.contextWindow,
        maxTokens: apiResolution.providerMetadata?.maxTokens,
        runtimeProfile: apiResolution.providerMetadata?.runtimeProfile,
        thinkingConfig: apiResolution.providerMetadata?.thinkingConfig,
      });
      collectCompatibilityOwnerProfile(candidateModelProfiles, providerSelection);
      collectThinkingProfile(
        candidateThinkingProfiles,
        providerSelection,
        apiResolution.providerMetadata?.thinkingConfig,
        apiResolution.providerMetadata?.requestCapabilities,
      );
      primaryModel = providerSelection.primaryModel;
      if (providerSelection.providerId === OpenClawProviderId.LobsteraiServer) {
        addExplicitContextCacheDefault(perModelCustomDefaults, providerSelection, {
          modelId,
        });
      }

      for (const p of resolveAllEnabledProviderConfigs()) {
        for (const m of p.models) {
          const sel = buildProviderSelection({
            apiKey: p.apiKey,
            baseURL: p.baseURL,
            modelId: m.id,
            apiType: p.apiType,
            providerName: p.providerName,
            authType: p.authType,
            codingPlanEnabled: p.codingPlanEnabled,
            supportsImage: m.supportsImage,
            supportsVideo: m.supportsVideo,
            supportsThinking: m.supportsThinking,
            modelName: m.name,
            contextWindow: m.contextWindow,
            maxTokens: m.maxTokens,
          });
          collectCompatibilityOwnerProfile(candidateModelProfiles, sel);
          if (!allProvidersMap[sel.providerId]) {
            allProvidersMap[sel.providerId] = { ...sel.providerConfig, models: [] };
          }
          const existing = allProvidersMap[sel.providerId];
          const alreadyHas = existing.models.some(em => em.id === sel.providerConfig.models[0]?.id);
          if (!alreadyHas && sel.providerConfig.models.length > 0) {
            existing.models.push(...sel.providerConfig.models);
          }
          if (shouldApplyProviderExplicitContextCacheDefault(p.providerName)) {
            addExplicitContextCacheDefault(perModelCustomDefaults, sel, {
              modelId: m.id,
              provider: p.providerName,
            });
          }
          // Collect per-model custom params for agents.defaults.models.
          // Wrap in extra_body so OpenClaw's streamWithPayloadPatch merges them
          // directly into the outgoing API request body, bypassing the whitelist.
          if (m.customParams && Object.keys(m.customParams).length > 0) {
            const sanitizedParams = sanitizeModelCustomParams(
              m.customParams,
              sel.runtimeProfile,
            );
            if (sanitizedParams.removedKeys.length > 0) {
              console.warn(
                `[OpenClawConfigSync] Ignored reserved Kimi K3 custom parameter keys for ${sel.primaryModel}: ${sanitizedParams.removedKeys.join(', ')}`,
              );
            }
            if (Object.keys(sanitizedParams.customParams).length === 0) {
              continue;
            }
            const modelKey = `${sel.providerId}/${sel.sessionModelId}`;
            perModelCustomDefaults[modelKey] = mergeAgentModelDefault(
              perModelCustomDefaults[modelKey],
              { params: { extra_body: sanitizedParams.customParams } },
            );
          }
        }
      }

      if (!allProvidersMap[providerSelection.providerId]) {
        allProvidersMap[providerSelection.providerId] = providerSelection.providerConfig;
      } else {
        const existing = allProvidersMap[providerSelection.providerId];
        const alreadyHas = existing.models.some(
          em => em.id === providerSelection.providerConfig.models[0]?.id,
        );
        if (!alreadyHas && providerSelection.providerConfig.models.length > 0) {
          existing.models.push(...providerSelection.providerConfig.models);
        }
      }

      const proxyPort = getOpenClawTokenProxyPort();
      if (proxyPort) {
        const providerId = OpenClawProviderId.LobsteraiServer;

        // proxyPort 在跑 = 走的是 NextWork 套餐（服务端按账号额度下发模型目录）。
        // 这种前提下服务端一个模型都没下发，是**额度/套餐层面的状态**，不是模型名
        // 写错 —— 登记证据，让引擎随后那句 `Unknown model: lobsterai-server/<id>`
        // 被改判成「余额不足」（见 quotaExhaustionEvidence 的注释）。清单恢复非空
        // 即清场，避免充值之后还按旧状态说欠费。
        if (serverModels.length === 0) {
          recordQuotaExhaustionEvidence('server-model-catalog-empty');
        } else {
          clearQuotaExhaustionEvidence();
        }

        if (serverModels.length > 0 || !allProvidersMap[providerId]) {
          const firstServerModelId = serverModels[0]?.modelId || modelId;
          const firstServerSel = buildProviderSelection({
            apiKey: 'proxy-managed',
            baseURL: `http://127.0.0.1:${proxyPort}/v1`,
            modelId: firstServerModelId,
            apiType: normalizeServerApiType(serverModels[0]?.apiFormat),
            providerName: ProviderName.LobsteraiServer,
            supportsImage: serverModels[0]?.supportsImage,
            supportsVideo: serverModels[0]?.supportsVideo,
            supportsThinking: serverModels[0]?.supportsThinking,
            modelName: serverModels[0]?.modelName,
            contextWindow: serverModels[0]?.contextWindow,
            maxTokens: serverModels[0]?.maxTokens,
            runtimeProfile: serverModels[0]?.runtimeProfile,
            thinkingConfig: serverModels[0]?.thinkingConfig,
          });
          collectCompatibilityOwnerProfile(candidateModelProfiles, firstServerSel);
          collectThinkingProfile(
            candidateThinkingProfiles,
            firstServerSel,
            serverModels[0]?.thinkingConfig,
            serverModels[0]?.requestCapabilities,
          );
          const lobsteraiProviderConfig =
            allProvidersMap[providerId] ?? {
              ...firstServerSel.providerConfig,
              models: [] as typeof firstServerSel.providerConfig.models,
            };
          allProvidersMap[providerId] = lobsteraiProviderConfig;

          if (serverModels.length === 0) {
            upsertProviderModel(lobsteraiProviderConfig, firstServerSel.providerConfig.models[0]);
          } else {
            // 手选专用（自部署）模型并进网关白名单（2026-11-16）：用户手选它时
            // sessions.patch 会把它钉到会话上，网关只认 models.providers[...].models[]
            // 清单——不在清单里就是 `model not allowed: lobsterai-server/xjyh-ds-flash`
            // （18:45 实测），请求根本发不到模型层。静态元数据注册；auto 侧的选择
            // 闸（isAutoFailoverManualOnlyModel）不受影响，这里只解决「手选可见可用」。
            for (const sm of [...serverModels, ...Object.values(AUTO_FAILOVER_MANUAL_ONLY_MODEL_METADATA)]) {
              const serverApiType = normalizeServerApiType(sm.apiFormat);
              const serverSel = buildProviderSelection({
                apiKey: 'proxy-managed',
                baseURL: `http://127.0.0.1:${proxyPort}/v1`,
                modelId: sm.modelId,
                apiType: serverApiType,
                providerName: ProviderName.LobsteraiServer,
                supportsImage: sm.supportsImage,
                supportsVideo: sm.supportsVideo,
                supportsThinking: sm.supportsThinking,
                modelName: sm.modelName || sm.modelId,
                contextWindow: sm.contextWindow,
                maxTokens: sm.maxTokens,
                runtimeProfile: sm.runtimeProfile,
                thinkingConfig: sm.thinkingConfig,
              });
              collectCompatibilityOwnerProfile(candidateModelProfiles, serverSel);
              collectThinkingProfile(
                candidateThinkingProfiles,
                serverSel,
                sm.thinkingConfig,
                sm.requestCapabilities,
              );
              addExplicitContextCacheDefault(perModelCustomDefaults, serverSel, {
                modelId: sm.modelId,
                provider: sm.provider,
                explicitContextCache: sm.explicitContextCache,
              });
              upsertProviderModel(lobsteraiProviderConfig, serverSel.providerConfig.models[0]);
            }
          }
        }
      }
    }

    const hasModelCompatPlugin = hasRuntimeOpenClawExtension(OPENCLAW_MODEL_COMPAT_PLUGIN_ID);
    const candidateModelRefs = Object.keys(candidateModelProfiles).sort();
    const candidateThinkingRefs = Object.keys(candidateThinkingProfiles).sort();
    const requiredCompatRefs = Array.from(new Set([
      ...candidateModelRefs,
      ...candidateThinkingRefs,
    ])).sort();
    if (requiredCompatRefs.length > 0 && !hasModelCompatPlugin) {
      return {
        ok: false,
        changed: false,
        configPath,
        error: `OpenClaw config sync failed: required ${OPENCLAW_MODEL_COMPAT_PLUGIN_ID} extension is unavailable for ${requiredCompatRefs.join(', ')}.`,
      };
    }
    const finalizedCompatibility = finalizeModelCompatibilityOwners(
      allProvidersMap,
      candidateModelProfiles,
    );
    if (finalizedCompatibility.rejectedModelRefs.length > 0) {
      return {
        ok: false,
        changed: false,
        configPath,
        error: `OpenClaw config sync failed: invalid Kimi K3 compatibility ownership for ${finalizedCompatibility.rejectedModelRefs.join(', ')}.`,
      };
    }
    const finalizedThinkingProfiles = Object.fromEntries(
      Object.entries(candidateThinkingProfiles).sort(([left], [right]) => left.localeCompare(right)),
    );
    const hasModelCompatConfig = Object.keys(finalizedCompatibility.modelProfiles).length > 0
      || Object.keys(finalizedThinkingProfiles).length > 0;

    const sandboxMode = mapExecutionModeToSandboxMode(
      coworkConfig.executionMode || 'local',
      this.isEnterprise(),
    );
    const availableProviders = buildProviderModelCatalog(allProvidersMap);
    const configuredProviderIds = new Set(Object.keys(availableProviders));
    const preinstalledPlugins = readPreinstalledPlugins();
    const hasPreinstalledPlugin = (...ids: string[]) => (
      preinstalledPlugins.some((plugin) => pluginMatches(plugin, ...ids))
    );
    const webSearchCallbackUrl = this.getWebSearchCallbackUrl?.() ?? null;
    const nextWorkWebSearchAvailable = Boolean(
      webSearchCallbackUrl && isBundledPluginAvailable(NEXTWORK_WEB_SEARCH_PLUGIN_ID),
    );
    const configuredWebSearchPluginIds = (() => {
      if (!browserWebAccess.webSearch.enabled) {
        return [];
      }
      if (browserWebAccess.webSearch.provider !== BrowserWebSearchProvider.Auto) {
        const pluginId = WEB_SEARCH_PROVIDER_PLUGIN_ID[browserWebAccess.webSearch.provider];
        if (
          browserWebAccess.webSearch.provider === BrowserWebSearchProvider.NextWork
          && !nextWorkWebSearchAvailable
        ) {
          return [];
        }
        return isBundledPluginAvailable(pluginId) || hasPreinstalledPlugin(pluginId)
          ? [pluginId]
          : [];
      }
      if (nextWorkWebSearchAvailable) {
        return [NEXTWORK_WEB_SEARCH_PLUGIN_ID];
      }
      const configuredApiPluginIds = WEB_SEARCH_PROVIDER_PLUGIN_IDS.filter(pluginId => {
        const providerConfigured = configuredProviderIds.has(pluginId)
          || (pluginId === OpenClawProviderId.Minimax
            && configuredProviderIds.has(OpenClawProviderId.MinimaxPortal));
        return providerConfigured && hasRuntimeBundledOpenClawExtension(pluginId);
      });
      if (configuredApiPluginIds.length > 0) {
        return configuredApiPluginIds;
      }
      return [];
    })();
    const resolvedSearchProvider = browserWebAccess.webSearch.provider === BrowserWebSearchProvider.Auto
      ? (configuredWebSearchPluginIds.includes(NEXTWORK_WEB_SEARCH_PLUGIN_ID)
          ? BrowserWebSearchProvider.NextWork
          : undefined)
      : (configuredWebSearchPluginIds.length > 0
          ? browserWebAccess.webSearch.provider
          : undefined);
    const agentModelDefaults = Object.keys(perModelCustomDefaults).length > 0
      ? buildCompleteAgentModelDefaults(allProvidersMap, perModelCustomDefaults)
      : {};
    console.log(
      `[OpenClawConfigSync] sandbox mode: ${sandboxMode} (executionMode: ${coworkConfig.executionMode || 'local'}, enterprise: ${this.isEnterprise()})`,
    );
    const mainAgentWorkingDirectory = agents
      .find(agent => agent.id === AgentId.Main)
      ?.workingDirectory
      ?.trim() || '';
    const taskWorkingDirectory = mainAgentWorkingDirectory || (coworkConfig.workingDirectory || '').trim();
    ensureDir(mainWorkspacePath);

    const hasMemoryWritePlugin = isBundledPluginAvailable(MemoryWrite.PluginId);
    const hasAskUserPlugin = isBundledPluginAvailable('ask-user-question');
    const hasMediaGenPlugin = isBundledPluginAvailable('lobster-media-generation');
    const widgetRenderCallbackUrl = this.getWidgetRenderCallbackUrl?.() ?? null;
    const hasWidgetRenderPlugin = Boolean(widgetRenderCallbackUrl)
      && isBundledPluginAvailable(WIDGET_RENDERER_PLUGIN_ID);
    // 钉钉考勤闸门：不依赖钉钉是否已连接——未连接时同样要拦（那时身份未知，闸门从严）。
    const hasDingtalkGuardPlugin = isBundledPluginAvailable(DINGTALK_GUARD_PLUGIN_ID);
    const hasRequirementsGuardPlugin = isBundledPluginAvailable(REQUIREMENTS_GUARD_PLUGIN_ID);
    // Runtime-bundled xai extension (dist/extensions/xai): provides the Grok
    // model compat hooks (e.g. only grok-4.3 accepts reasoningEffort) plus the
    // OAuth refresh hook for credentials in the auth-profiles store. Declare
    // it only when the runtime actually bundles it (older runtimes pruned it).
    const hasXaiPlugin = hasRuntimeBundledOpenClawExtension('xai');
    const qwenPortalAuthPluginId = resolveOpenClawExtensionPluginId('qwen-portal-auth');

    // Detect if any provider uses Qwen/Aliyun DashScope URLs — OpenClaw auto-injects
    // qwen-portal-auth plugin for these, so we must declare it to prevent config diff loops.
    const hasQwenProvider = Object.values(allProvidersMap).some(p => {
      const url = (p as { baseUrl?: string }).baseUrl || '';
      return url.includes('dashscope.aliyuncs.com') || url.includes('aliyuncs.com/compatible-mode');
    });

    // Read existing config to preserve fields that the OpenClaw runtime
    // auto-injects at startup.  Without this, every configSync cycle removes
    // them, the gateway detects the diff, and restarts — creating a restart
    // loop.  We preserve ALL existing gateway fields and plugin entries rather
    // than whitelisting specific ones, so new auto-injected fields in future
    // OpenClaw versions don't cause regressions.
    // See: openclaw/openclaw#58678, #33310, #61613
    let existingGateway: Record<string, unknown> = {};
    let existingPlugins: Record<string, unknown> = {};
    // Kept whole (not just gateway/plugins) so the rebuilt config can carry the
    // runtime-owned `modelPolicy` + `meta.migrations` forward instead of
    // resetting them on every sync.
    let existingConfig: Record<string, unknown> = {};
    try {
      const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      existingConfig = asConfigRecord(existing) ?? {};
      existingGateway = (existing.gateway ?? {}) as Record<string, unknown>;
      // Filtered: plugin-index-managed keys (e.g. `installs`) must never be
      // preserved back into the file — they poison config.set hot delivery.
      existingPlugins = omitPluginIndexManagedKeys(existing.plugins);
    } catch {
      // First run or corrupt file — nothing to preserve.
    }
    const existingPluginEntries = (existingPlugins.entries ?? {}) as Record<string, unknown>;
    console.log(`${gwDiagTs()} existingGateway keys:`, Object.keys(existingGateway).sort().join(',') || '(empty)');
    console.log(`${gwDiagTs()} existingPlugins keys:`, Object.keys(existingPlugins).sort().join(',') || '(empty)');
    console.log(`${gwDiagTs()} existingPluginEntries keys:`, Object.keys(existingPluginEntries).sort().join(',') || '(empty)');

    // DingTalk runs through OpenClaw plugin but still needs the gateway HTTP endpoint (chatCompletions)

    const feishuInstances = this.getFeishuInstances();

    const qqInstances = this.getQQInstances();
    const discordInstances = this.getDiscordInstances();

    const wecomInstances = this.getWecomInstances();

    const popoInstances = this.getPopoInstances();

    const emailConfig = this.getEmailOpenClawConfig?.();

    const nimInstances = this.getNimInstances();

    const neteaseBeeChanConfig = this.getNeteaseBeeChanConfig();

    const weixinConfig = this.getWeixinConfig();

    const hasAnyChannel = hasDingTalkOpenClaw;

    // Start with explicit bindings; configured channels receive a fallback
    // below before binding changes are compared.
    this.currentBindingsObj = this.buildBindings();

    this.canUseMediaGeneration();

    // 图片理解兜底（见 SERVER_IMAGE_FALLBACK_MODEL_IDS 的说明）：仅当本次同步
    // 确实写出了 lobsterai-server provider（走套餐服务端模型）时才写。用户自带
    // key 的其他 provider 场景下写这个 ref 会指向不存在的 provider，引擎解析
    // model ref 会失败，所以两个条件都满足才落键。
    const imageFallbackModelId = pickServerImageFallbackModelId(serverModels);
    const imageModelRef =
      imageFallbackModelId && allProvidersMap[OpenClawProviderId.LobsteraiServer]
        ? `${OpenClawProviderId.LobsteraiServer}/${imageFallbackModelId}`
        : null;
    console.log(
      `[OpenClawConfigSync] agents.defaults.imageModel = ${imageModelRef ?? '(未配置)'}`,
    );

    let managedConfig: Record<string, unknown> = {
      gateway: {
        // Preserve ALL existing gateway fields so runtime-seeded values
        // survive config rewrites.  Our managed fields below override
        // any stale values.
        ...existingGateway,
        mode: 'local',
        // Explicitly declare auth and tailscale to match the runtime
        // in-memory state.  The gateway sets auth.mode='token' when
        // --token / OPENCLAW_GATEWAY_TOKEN is provided.  Without
        // matching values here, ANY file change triggers
        // "config change requires gateway restart (gateway.auth.token)".
        auth: { mode: 'token', token: '${OPENCLAW_GATEWAY_TOKEN}' },
        tailscale: { mode: 'off' },
        ...(hasAnyChannel
          ? {
              http: {
                endpoints: {
                  chatCompletions: { enabled: true },
                },
              },
            }
          : {}),
      },
      models: {
        mode: 'replace',
        providers: allProvidersMap,
      },
      memory: {
        search: {
          enabled: coworkConfig.memoryEnabled !== false,
          provider: coworkConfig.embeddingEnabled
            ? (['openai', 'gemini', 'voyage', 'mistral', 'ollama'].includes(coworkConfig.embeddingProvider)
              ? coworkConfig.embeddingProvider
              : 'openai')
            : 'none',
          ...(coworkConfig.embeddingEnabled && coworkConfig.embeddingModel ? { model: coworkConfig.embeddingModel } : {}),
          ...(coworkConfig.embeddingEnabled ? {
            remote: {
              ...(coworkConfig.embeddingRemoteBaseUrl ? { baseUrl: coworkConfig.embeddingRemoteBaseUrl } : {}),
              ...(coworkConfig.embeddingRemoteApiKey ? { apiKey: coworkConfig.embeddingRemoteApiKey } : {}),
            },
          } : {
            fallback: 'none',
          }),
          store: {
            // Use trigram tokenizer for FTS5 — unicode61 (the OpenClaw default)
            // cannot tokenize CJK characters, so Chinese/Japanese/Korean memory
            // content is invisible to keyword search.
            fts: { tokenizer: 'trigram' },
            ...(!coworkConfig.embeddingEnabled ? { vector: { enabled: false } } : {}),
          },
        },
      },
      agents: {
        ownership: OpenClawAgentOwnership.Explicit,
        defaults: {
          systemAgent: { agentId: AgentId.Main },
          authInheritance: { agentId: AgentId.Main },
          sessionStore: { agentId: AgentId.Main },
          timeoutSeconds: OPENCLAW_AGENT_TIMEOUT_SECONDS,
          // AGENTS.md（managed 提示词全在这文件里）默认 bootstrap 注入上限
          // 20000 字符——我们的 AGENTS.md ~38k chars，钉钉回执/clawType 段
          // 在文件尾部，截断后模型根本看不到。openclaw 官方配置项
          // （doctor fixHint 即推荐调 agents.defaults.bootstrapMaxChars，
          // 官方 preset 也有 50000 先例），60000 全量放行。
          bootstrapMaxChars: 60000,
          model: {
            primary: primaryModel,
          },
          // 引擎 sticky-model-selection 会把路由每轮升档的 sessions.patch
          // 提升写进 agent 配置，与 app 侧 syncOpenClawConfig 并发改写同一份
          // 文件，引擎 reload 互相 supersede → 正在跑的 turn 抛
          // "prepared model runtime plugin generation was superseded"(2026-09-21)。
          // 'session' 命中引擎 sessions-patch-model-selection.ts 的守卫，
          // 直接 return 不落笔；UI 手选模型走 app 自己的 updateAgent，不受影响。
          // 0926 再次复现：那次源头不是引擎 sticky 写，而是 app 自己一次耗时
          // 7037ms 的 config.set 落地晚于 turn 起跑——已在 turn 起跑侧加闸，
          // 见 src/main/libs/configSyncGate.ts。
          modelSelectionScope: 'session',
          // 主模型默认思考档（2026-11-30 曾改成高档，2026-12-01 用户要求改回中档）。
          // 走引擎 agents.defaults.thinkingDefault 而不是每轮 sessions.patch：
          // patch 显式下发思考档时，不支持推理的模型会被网关直接拒（sessions-patch
          // 的 isThinkingLevelSupported 校验）；config 默认档则由引擎按模型能力
          // 回落（get-reply-run-admission 的 resolveSupportedThinkingLevel），
          // 非推理模型仍为 off。会话级档位优先于它——deepseek-v4 系仍按
          // resolveSessionDefaultThinkingLevel 走 low，不受影响。
          thinkingDefault: OPENCLAW_DEFAULT_THINKING_LEVEL,
          // 图片理解兜底：纯文本模型（qwen3.7-max 等）收到图后引擎会 offload 成
          // `[media attached: media://...]`（不报错），但模型真去调 image 工具读它
          // 时需要一个理解模型，否则抛 No image model configured（见
          // SERVER_IMAGE_FALLBACK_MODEL_IDS 的注释）。
          ...(imageModelRef ? { imageModel: { primary: imageModelRef } } : {}),
          sandbox: {
            mode: sandboxMode,
          },
          workspace: path.resolve(mainWorkspacePath),
          mediaMaxMb: 30,
          compaction: {
            maxActiveTranscriptBytes: OpenClawTranscriptSafetyLimit.SoftConfigValue,
            // 长工具链会话的即时压缩闸门（引擎 schema 默认 false）。
            //
            // 引擎每轮都在算 route=compact_only，但 pre-prompt 那条路的授权只认
            // provider 上报的 context usage（attempt-prompt-preflight.ts 的
            // compactionReplay 分支）；lobsterai-server 从不上报，估算被判为
            //「diagnostic only」后放行——反馈包 f145df02 实测 37 次明知超出 8 万
            // token 仍放行，输出额度被夹到 1 token，最后报「输出长度上限」。
            //
            // midTurnPrecheck 走的是另一条授权判据：只看 route，不看 pressureSource
            //（tool-result-context-guard.ts 的 toMidTurnPrecheckRequest），每次工具
            // 结果追加后、下一次模型调用前检查一次，命中即真压缩。官方对它的说明是
            //「Keep disabled unless long tool-heavy sessions hit context overflow
            // before normal turn-end compaction can run」——正是我们的场景。
            // 详见 docs/2026-10-10-上下文压缩永不触发-根因与token口径.md。
            midTurnPrecheck: { enabled: true },
          },
          ...(!this.usesOpenClaw831ConfigSchema() && taskWorkingDirectory
            ? { cwd: path.resolve(taskWorkingDirectory) }
            : {}),
          heartbeat: {
            agentId: AgentId.Main,
            every: coworkConfig.openClawHeartbeatEnabled === true
              ? OPENCLAW_HEARTBEAT_EVERY_ENABLED
              : OPENCLAW_HEARTBEAT_EVERY_DISABLED,
            target: 'none',
            lightContext: true,
            isolatedSession: true,
          },
          ...(Object.keys(agentModelDefaults).length > 0
            ? { models: agentModelDefaults }
            : {}),
        },
        ...this.buildAgentsConfig(primaryModel, this.engineManager.getStateDir(), availableProviders, agents),
      },
      talk: { agentId: AgentId.Main },
      ...this.currentBindingsObj,
      session: this.buildSessionConfig(),
      commands: {
        ownerAllowFrom: MANAGED_OWNER_ALLOW_FROM,
      },
      tools: this.buildWebToolsConfig(browserWebAccess, resolvedSearchProvider),
      browser: this.buildBrowserConfig(browserWebAccess),
      skills: {
        entries: {
          ...this.buildSkillEntries(),
          ...MANAGED_SKILL_ENTRY_OVERRIDES,
        },
        load: {
          watch: true,
          allowSymlinkTargets: [userDataSkillsDir],
        },
        limits: { ...MANAGED_SKILL_LOAD_LIMITS },
        workshop: {
          allowSymlinkTargetWrites: true,
          // 技能自进化（进化工坊）。引擎不看这个字段时的默认值是 auto——提案过扫描门控就
          // **自动应用**，而本产品界面上有「使用它/调整它/跳过」的审核队列，语义冲突。
          // 所以这里永远显式下发，不留给引擎默认。
          autonomous: {
            mode: coworkConfig.skillWorkshopAutonomousEnabled
              ? SKILL_WORKSHOP_AUTONOMOUS_ENABLED_MODE
              : SKILL_WORKSHOP_AUTONOMOUS_DISABLED_MODE,
            // ⚠️ **2026-10-26：扫描周期必须跟着 mode 一起发，否则整个自主进化是空转的。**
            // 引擎侧 `historyScanIntervalDays` 才是「扫不扫」的**唯一**开关（0 = 不扫 —— 连
            // skill-history-scan 的 cron job 都不会排，还会把已有的清理掉），而 `mode` 只管
            // 扫出来的提案是待审还是自动应用。此前只发 mode ⇒ 引擎永远读默认 0 ⇒ 界面永远停在
            // 「尚未扫描」、「已审阅 0 个会话」（测试反馈「开了自主进化也检测不到任何技能」的根因）。
            // 关闸时显式发 0：否则用户关掉开关后引擎仍在按周期扫、仍在产提案。
            historyScanIntervalDays: coworkConfig.skillWorkshopAutonomousEnabled
              ? coworkConfig.skillWorkshopScanIntervalDays
              : 0,
          },
          // 1120：C 端隐藏技能（有道系/淘宝/美团等）不进自进化链路——客户端展示层
          // （市场/已安装/弹层/工坊）早已用 isHiddenCSkill 隐藏，这里把同一份名单
          // 下发引擎：候选门槛（listConfirmedSessionIdsForScope）与软提示评分
          // （buildShortboardsForWritableSkills）都会跳过它们。名单来源是渲染层
          // 常量，为免双处漂移，此处硬编码同一集合（改名单两边同步改）。
          hiddenSkillKeys: [
            'youdaonote',
            'youdaonote-llm-wiki',
            'youdaonote-okf-wiki',
          ],
        },
      },
      cron: {
        enabled: true,
        // A channel-admitted sender is not an owner (see MANAGED_OWNER_ALLOW_FROM
        // above), so without this the scheduler tool stays hidden in every IM
        // conversation. The engine admits such turns for scheduling only and
        // never hands them owner/operator authority.
        allowChannelScheduling: true,
        // 2026-12-09: gated on the runtime bundle, not on the 2026.8 schema
        // split — 2026.8.x runtimes DO accept this key once the
        // openclaw-cron-skip-missed-jobs patch is applied (see
        // engineSupportsSkipMissedJobs). Dropping it there left the default-on
        // "skip missed jobs" setting inert and let the engine replay every
        // occurrence missed while the app was closed.
        ...(this.engineSupportsSkipMissedJobs()
          ? { skipMissedJobs: coworkConfig.skipMissedJobs === true }
          : {}),
        sessionRetention: '7d',
        // [S4/P-02] 运行历史保留期：默认 90 天（引擎默认 7 天太短——
        // 2026-10-16 事故 P-02/P-22：用户运行历史被 7 天清理静默清掉）
        //
        // ⚠️ 2026-11-09 fengyan 机（dev 包 + 旧 schema 引擎）：此键是 2026-10-21 P1B
        // 引擎补丁才引入的（CronConfig.runRetentionDays + zod schema），usesOpenClaw831
        // 判据只认「2026.8+」，早于 10-21 构建的 2026.8.x runtime 不认这个键 ⇒ 引擎
        // config 校验直接 exit 78「Unrecognized key: runRetentionDays」——界面报
        // 「引擎配置无效，网关启动已停止」，一键修复无效（修完 config sync 又写回）。
        // 处置照抄上面 skipMissedJobs 的分流模式：只有引擎 build-info 落在补丁之后
        // 才发键；判不到版本时宁可不发（引擎默认 7 天），不能把网关打死。
        ...(this.engineSupportsRunRetentionDays() ? { runRetentionDays: 90 } : {}),
      },
      ...((() => {
        // Remove legacy package/directory ids from plugin entries.  OpenClaw
        // validates entries by the manifest `id`, so aliases like
        // `clawemail-email` and `openclaw-nim-channel` produce noisy
        // "plugin not found" warnings even when the package exists.
        const packageAliasPluginIds = preinstalledPlugins
          .filter((plugin) => plugin.packageId !== plugin.pluginId)
          .map((plugin) => plugin.packageId);
        const knownStalePluginIds = [
          'dingtalk',
          'openclaw-nim-channel',
          'clawemail-email',
          'qwen-portal-auth',
          'qqbot',
          ...packageAliasPluginIds,
        ];
        const transientPluginIds = [
          ...(hasPreinstalledPlugin('openclaw-lark') ? ['feishu'] : []),
          OPENCLAW_MODEL_COMPAT_PLUGIN_ID,
        ];
        const cleanedExistingEntries = Object.fromEntries(
          Object.entries(existingPluginEntries).filter(([id]) => (
            !knownStalePluginIds.includes(id) && !transientPluginIds.includes(id)
          )),
        );
        const qqbotPluginEnabled = qqInstances.some(i => i.enabled && i.appId);
        const discordPluginEnabled = discordInstances.some(i => i.enabled && i.botToken);
        const userPlugins = this.getUserPlugins();
        const managedWebSearchPluginIds = new Set<string>(configuredWebSearchPluginIds);

        /**
         * 改写插件条目时**只改 enabled，不要顺手抹掉已有的 config**。
         *
         * 背景（2026-09-26 定位「外观定制套件工具不可用」）：ask-user-question /
         * lobster-media-generation / nextwork-web-search / browser 的 config 里存着
         * MCP bridge 的 callbackUrl，而 bridge 是**主进程内的 HTTP server**，起停
         * 由 app 的启动时序决定。原先这几处一律写成 `{ enabled: true }`，一旦某次
         * 同步早于 bridge 就绪（`getXxxCallbackUrl()` 返回 null），那一次就会把盘上
         * 的好 config 打成空壳（只剩 enabled）；引擎下次加载时插件 register 里
         * `if (!callbackUrl || !secret) return;` 直接早退，工具**整体**从工具面消失
         * ——实测日志 `[nextwork-media-generation] skipped: callbackUrl or secret
         * not configured.`，之后模型 tool_search 全库找不到皮肤管理/生图工具，皮肤
         * 套件因此彻底不可用（且不会自愈：坏 config 会一直被后续 sync 沿用）。
         *
         * 保留旧 config 是兜底：拿不到 bridge URL 时不动它，等 bridge 就绪的那次
         * 同步（紧随其后的 `ensureRunning:mcpConfig` 等）再刷新成新端口。根因的
         * 顺序修复在 main.ts 的 syncOpenClawConfig 入口，这里保证「即使那句失效，
         * 也不会把已有配置打坏」。
         */
        const pluginEntryWithDefault = (
          pluginId: string,
          enabled: boolean,
        ): Record<string, unknown> => {
          const existing = cleanedExistingEntries[pluginId];
          const existingConfig = existing && typeof existing === 'object' && !Array.isArray(existing)
            ? (existing as Record<string, unknown>).config
            : undefined;
          return {
            ...(existingConfig && typeof existingConfig === 'object' && !Array.isArray(existingConfig)
              ? { config: existingConfig }
              : {}),
            enabled,
          };
        };

        const pluginEntries: Record<string, unknown> = {
          // Preserve ALL existing plugin entries so runtime auto-injected
          // plugins (moonshot, minimax, volcengine, browser, etc.) survive
          // config rewrites.  Our managed entries below override stale values.
          ...cleanedExistingEntries,
          [BUNDLED_BROWSER_PLUGIN_ID]: pluginEntryWithDefault(BUNDLED_BROWSER_PLUGIN_ID, true),
          ...Object.fromEntries(
            configuredWebSearchPluginIds.map(pluginId => [pluginId, pluginEntryWithDefault(pluginId, true)]),
          ),
          ...Object.fromEntries(
            preinstalledPlugins.map(plugin => {
              // Sync plugin enabled state with the corresponding channel config.
              // When a channel is disabled in the UI, its plugin must also be
              // disabled so OpenClaw doesn't load it at all.
              const pluginEnabled = (() => {
                if (pluginMatches(plugin, OpenClawProviderId.DuckDuckGo)) {
                  return managedWebSearchPluginIds.has(OpenClawProviderId.DuckDuckGo);
                }
                if (pluginMatches(plugin, DINGTALK_OPENCLAW_CHANNEL, 'dingtalk')) return dingTalkInstances.some(i => i.enabled && i.clientId);
                if (pluginMatches(plugin, 'openclaw-lark', 'feishu-openclaw-plugin'))
                  return feishuInstances.some(i => i.enabled && i.appId);
                if (pluginMatches(plugin, OpenClawQQPlugin.Id, OpenClawQQPlugin.PackageId)) return qqbotPluginEnabled;
                if (pluginMatches(plugin, 'discord')) return discordPluginEnabled;
                if (pluginMatches(plugin, 'wecom-openclaw-plugin')) return wecomInstances.some(i => i.enabled && i.botId);
                if (pluginMatches(plugin, 'moltbot-popo')) return popoInstances.some(i => i.enabled && i.appKey);
                if (pluginMatches(plugin, 'openclaw-nim-channel', NIM_CHANNEL_PLUGIN_ID, 'nim'))
                  return nimInstances.some(isEnabledNimRuntimeInstance);
                if (pluginMatches(plugin, 'openclaw-netease-bee')) return !!(neteaseBeeChanConfig?.enabled && neteaseBeeChanConfig.clientId && neteaseBeeChanConfig.secret);
                if (pluginMatches(plugin, 'openclaw-weixin')) return true; // Always keep enabled for QR login discovery
                if (pluginMatches(plugin, 'clawemail-email', EMAIL_PLUGIN_ID)) return !!emailConfig?.instances.some(i => i.enabled && i.email);
                return true; // other plugins stay enabled
              })();
              return [plugin.pluginId, { enabled: pluginEnabled }];
            }),
          ),
          ...(hasPreinstalledPlugin('feishu-openclaw-plugin')
            ? { feishu: { enabled: false } }
            : {}),
          ...(hasMemoryWritePlugin ? { [MemoryWrite.PluginId]: { enabled: true } } : {}),
          ...(hasAskUserPlugin ? { 'ask-user-question': pluginEntryWithDefault('ask-user-question', true) } : {}),
          ...(hasMediaGenPlugin ? { 'lobster-media-generation': pluginEntryWithDefault('lobster-media-generation', true) } : {}),
          ...(hasWidgetRenderPlugin ? { [WIDGET_RENDERER_PLUGIN_ID]: pluginEntryWithDefault(WIDGET_RENDERER_PLUGIN_ID, true) } : {}),
          ...(hasDingtalkGuardPlugin ? { [DINGTALK_GUARD_PLUGIN_ID]: pluginEntryWithDefault(DINGTALK_GUARD_PLUGIN_ID, true) } : {}),
          ...(hasRequirementsGuardPlugin ? { [REQUIREMENTS_GUARD_PLUGIN_ID]: pluginEntryWithDefault(REQUIREMENTS_GUARD_PLUGIN_ID, true) } : {}),
          ...(hasModelCompatConfig
            ? {
                [OPENCLAW_MODEL_COMPAT_PLUGIN_ID]: {
                  enabled: true,
                  config: {
                    ...(Object.keys(finalizedCompatibility.modelProfiles).length > 0
                      ? { modelProfiles: finalizedCompatibility.modelProfiles }
                      : {}),
                    ...(Object.keys(finalizedThinkingProfiles).length > 0
                      ? { thinkingProfiles: finalizedThinkingProfiles }
                      : {}),
                  },
                },
              }
            : {}),
          // Some OpenClaw versions auto-inject qwen-portal-auth for
          // Qwen/DashScope URLs. Declare it only when the plugin actually
          // exists, otherwise it becomes a stale entry on every startup.
          ...(hasQwenProvider && qwenPortalAuthPluginId ? { [qwenPortalAuthPluginId]: { enabled: true } } : {}),
          ...(hasXaiPlugin ? { xai: { enabled: true } } : {}),
          // User-installed plugins: merge enabled state and config from user_plugins table
          ...Object.fromEntries(
            userPlugins.map(p => [p.pluginId, {
              enabled: p.enabled,
              ...(p.config && Object.keys(p.config).length > 0 ? { config: p.config } : {}),
            }]),
          ),
          // Disable acpx (ACP agent runtime) — LobsterAI does not use ACP and
          // the embedded probe adds ~11s to gateway startup while it waits for
          // a process that always fails.  See openclaw/openclaw#62588.
          'acpx': { enabled: false },
        };
        const existingAllow = Array.isArray((existingPlugins as Record<string, unknown>).allow)
          ? ((existingPlugins as Record<string, unknown>).allow as unknown[])
              .filter((id): id is string => typeof id === 'string' && id.length > 0)
              .filter(id => id !== OPENCLAW_MODEL_COMPAT_PLUGIN_ID)
              .filter(id => (
                id !== OpenClawProviderId.DuckDuckGo
                || managedWebSearchPluginIds.has(OpenClawProviderId.DuckDuckGo)
              ))
          : [];
        const trustedPluginAllow = Array.from(new Set([
          ...existingAllow,
          BUNDLED_BROWSER_PLUGIN_ID,
          OPENCLAW_MEMORY_CORE_PLUGIN_ID,
          ...(hasMemoryWritePlugin ? [MemoryWrite.PluginId] : []),
          ...(hasAskUserPlugin ? ['ask-user-question'] : []),
          ...(hasMediaGenPlugin ? ['lobster-media-generation'] : []),
          ...(hasWidgetRenderPlugin ? [WIDGET_RENDERER_PLUGIN_ID] : []),
          ...(hasDingtalkGuardPlugin ? [DINGTALK_GUARD_PLUGIN_ID] : []),
          ...(hasRequirementsGuardPlugin ? [REQUIREMENTS_GUARD_PLUGIN_ID] : []),
          ...configuredWebSearchPluginIds,
          // A non-empty plugins.allow is a strict allowlist in OpenClaw
          // (manifest-owner-policy "not-in-allowlist"), so runtime-bundled
          // plugins we rely on must be listed here explicitly or they never
          // load — entries.enabled alone is not enough.
          ...(hasXaiPlugin ? ['xai'] : []),
          ...(hasModelCompatConfig
            ? [OPENCLAW_MODEL_COMPAT_PLUGIN_ID]
            : []),
          ...preinstalledPlugins
            .filter(plugin => (
              !pluginMatches(plugin, OpenClawProviderId.DuckDuckGo)
              || managedWebSearchPluginIds.has(OpenClawProviderId.DuckDuckGo)
            ))
            .map(plugin => plugin.pluginId),
          ...userPlugins.filter(plugin => plugin.enabled).map(plugin => plugin.pluginId),
        ])).sort();

        return Object.keys(pluginEntries).length > 0
          ? {
              plugins: {
                // Preserve existing plugins fields (load, deny, etc.) so
                // runtime-seeded values survive config rewrites and don't
                // cause a plugins diff → gateway restart.
                ...existingPlugins,
                // Third-party plugins live in a separate `extensions/` dir (not
                // `dist/extensions/`) and need `load.paths` so the gateway discovers
                // them with origin="config", bypassing the bundled-channel-entry
                // contract check.  See openclaw/openclaw#60196.
                ...((() => {
                  const paths = [
                    findBundledExtensionsDir(),
                    findBundledThirdPartyExtensionsDir(),
                    findThirdPartyExtensionsDir(),
                  ].filter((p): p is string => p !== null);
                  return paths.length > 0 ? { load: { paths } } : {};
                })()),
                // Deny list cleared — unused bundled plugins are physically removed
                // from dist/extensions/ at build time (see prune-openclaw-runtime.cjs).
                // OpenClaw validates deny IDs against discovered plugins, so denying
                // a removed plugin causes "Config invalid: plugin not found" errors.
                allow: trustedPluginAllow,
                deny: [],
                slots: {
                  ...((existingPlugins as Record<string, unknown>).slots as Record<string, unknown> | undefined),
                  memory: coworkConfig.memoryEnabled !== false ? OPENCLAW_MEMORY_CORE_PLUGIN_ID : OPENCLAW_MEMORY_DISABLED_SLOT,
                },
                entries: pluginEntries,
              },
            }
          : {};
      })())
    };

    // Sync MCP servers into OpenClaw's native mcp.servers config field.
    // OpenClaw handles connection, tool discovery, and execution natively.
    const resolvedMcpServers = this.getResolvedMcpServers?.() ?? [];
    const nativeMcpServers = buildOpenClawMcpServers(resolvedMcpServers);
    if (browserWebAccess.displayMode === BrowserDisplayMode.InApp) {
      const browserMcpLaunch = this.getLobsterBrowserMcpStdioLaunch?.();
      if (browserMcpLaunch) {
        nativeMcpServers[BrowserCredentialMcpServer.Name] = {
          command: browserMcpLaunch.command,
          args: [...browserMcpLaunch.args, BrowserCredentialMcpServer.ToolSetArgument],
          ...(Object.keys(browserMcpLaunch.env).length > 0
            ? { env: browserMcpLaunch.env }
            : {}),
          toolFilter: {
            include: [BrowserCredentialLoginTool.Name],
          },
        };
      }
    }
    for (const [serverName, launch] of Object.entries(this.getOfficeMcpServers?.() ?? {})) {
      nativeMcpServers[serverName] = {
        command: launch.command,
        args: launch.args,
        ...(Object.keys(launch.env).length > 0 ? { env: launch.env } : {}),
      };
    }
    const nativeMcpServerCount = Object.keys(nativeMcpServers).length;
    if (nativeMcpServerCount > 0) {
      (managedConfig as Record<string, unknown>).mcp = {
        servers: nativeMcpServers,
      };
    }
    console.log(`[OpenClawConfigSync] mcp.servers: ${nativeMcpServerCount} server(s)`);

    // Sync AskUserQuestion plugin config
    if (hasMemoryWritePlugin && managedConfig.plugins) {
      const plugins = managedConfig.plugins as Record<string, unknown>;
      const entries = plugins.entries as Record<string, Record<string, unknown>>;
      const callbackUrl = this.getMemoryWriteCallbackUrl?.();
      entries[MemoryWrite.PluginId] = {
        enabled: true,
        config: {
          allowWrite: coworkConfig.memoryEnabled !== false && Boolean(callbackUrl),
          ...(callbackUrl ? { callbackUrl, secret: '${LOBSTER_MCP_BRIDGE_SECRET}' } : {}),
          requestTimeoutMs: 15_000,
        },
      };
    }
    const askUserCallbackUrl = this.getAskUserCallbackUrl?.();
    if (hasAskUserPlugin && askUserCallbackUrl && managedConfig.plugins) {
      const plugins = managedConfig.plugins as Record<string, unknown>;
      const entries = plugins.entries as Record<string, Record<string, unknown>>;
      entries['ask-user-question'] = {
        enabled: true,
        config: {
          callbackUrl: askUserCallbackUrl,
          secret: '${LOBSTER_MCP_BRIDGE_SECRET}',
        },
      };
    }

    if (
      configuredWebSearchPluginIds.includes(NEXTWORK_WEB_SEARCH_PLUGIN_ID)
      && webSearchCallbackUrl
      && managedConfig.plugins
    ) {
      const plugins = managedConfig.plugins as Record<string, unknown>;
      const entries = plugins.entries as Record<string, Record<string, unknown>>;
      entries[NEXTWORK_WEB_SEARCH_PLUGIN_ID] = {
        enabled: true,
        config: {
          callbackUrl: webSearchCallbackUrl,
          secret: '${LOBSTER_MCP_BRIDGE_SECRET}',
          requestTimeoutMs: 20_000,
        },
      };
    }

    // Sync LobsterMediaGeneration plugin config — uses media callback endpoint
    const mediaCallbackUrl = this.getMediaCallbackUrl?.();
    if (hasMediaGenPlugin && mediaCallbackUrl && managedConfig.plugins) {
      const plugins = managedConfig.plugins as Record<string, unknown>;
      const entries = plugins.entries as Record<string, Record<string, unknown>>;
      entries['lobster-media-generation'] = {
        enabled: true,
        config: {
          callbackUrl: mediaCallbackUrl,
          secret: '${LOBSTER_MCP_BRIDGE_SECRET}',
          requestTimeoutMs: 150000,
        },
      };
    }

    // Sync widget renderer plugin config — show_widget drawing is delegated to the
    // main process (see src/main/libs/agentEngine/widgetRenderService.ts).
    if (hasWidgetRenderPlugin && widgetRenderCallbackUrl && managedConfig.plugins) {
      const plugins = managedConfig.plugins as Record<string, unknown>;
      const entries = plugins.entries as Record<string, Record<string, unknown>>;
      entries[WIDGET_RENDERER_PLUGIN_ID] = {
        enabled: true,
        config: {
          callbackUrl: widgetRenderCallbackUrl,
          secret: '${LOBSTER_MCP_BRIDGE_SECRET}',
          requestTimeoutMs: WIDGET_RENDER_BRIDGE_TIMEOUT_MS,
        },
      };
    }

    // Sync Dreaming config into memory-core plugin
    if (managedConfig.plugins) {
      const plugins = managedConfig.plugins as Record<string, unknown>;
      const entries = plugins.entries as Record<string, Record<string, unknown>>;
      const existingMemoryCore = entries[OPENCLAW_MEMORY_CORE_PLUGIN_ID] ?? {};
      const existingMemoryCoreConfig = (existingMemoryCore as Record<string, unknown>).config as Record<string, unknown> | undefined;
      if (coworkConfig.dreamingEnabled) {
        entries[OPENCLAW_MEMORY_CORE_PLUGIN_ID] = {
          ...existingMemoryCore,
          enabled: true,
          config: {
            ...existingMemoryCoreConfig,
            dreaming: {
              enabled: true,
              frequency: coworkConfig.dreamingFrequency || '0 3 * * *',
            },
          },
        };
      } else {
        entries[OPENCLAW_MEMORY_CORE_PLUGIN_ID] = {
          ...existingMemoryCore,
          enabled: true,
          config: {
            ...existingMemoryCoreConfig,
            dreaming: {
              enabled: false,
            },
          },
        };
      }
    }

    // Sync Telegram OpenClaw channel config — multi-instance via accounts
    const telegramInstances = this.getTelegramInstances();
    const enabledTelegramInstances = telegramInstances.filter(i => i.enabled && i.botToken);
    if (enabledTelegramInstances.length > 0) {
      const accounts: Record<string, unknown> = {};
      for (let idx = 0; idx < enabledTelegramInstances.length; idx++) {
        const inst = enabledTelegramInstances[idx];
        const tokenVar = idx === 0 ? 'LOBSTER_TG_BOT_TOKEN' : `LOBSTER_TG_BOT_TOKEN_${idx}`;
        const webhookSecretVar = idx === 0 ? 'LOBSTER_TG_WEBHOOK_SECRET' : `LOBSTER_TG_WEBHOOK_SECRET_${idx}`;
        const account: Record<string, unknown> = {
          enabled: true,
          name: inst.instanceName,
          botToken: `\${${tokenVar}}`,
          dmPolicy: inst.dmPolicy || 'open',
          allowFrom: (() => {
            const ids = inst.allowFrom?.length ? [...inst.allowFrom] : [];
            if (inst.dmPolicy === 'open' && !ids.includes('*')) ids.push('*');
            return ids;
          })(),
          groupPolicy: inst.groupPolicy || 'allowlist',
          groupAllowFrom: (() => {
            const ids = inst.groupAllowFrom?.length ? [...inst.groupAllowFrom] : [];
            if (inst.groupPolicy === 'open' && !ids.includes('*')) ids.push('*');
            return ids;
          })(),
          groups:
            inst.groups && Object.keys(inst.groups).length > 0
              ? inst.groups
              : { '*': { requireMention: true } },
          historyLimit: inst.historyLimit || 50,
          replyToMode: inst.replyToMode || 'off',
          linkPreview: inst.linkPreview ?? true,
          streaming: buildStreamingModeConfig(inst.streaming || 'off'),
          mediaMaxMb: inst.mediaMaxMb || 5,
        };
        if (inst.proxy) {
          account.proxy = inst.proxy;
        }
        if (inst.webhookUrl) {
          account.webhookUrl = inst.webhookUrl;
          if (inst.webhookSecret) {
            account.webhookSecret = `\${${webhookSecretVar}}`;
          }
        }
        accounts[inst.instanceId.slice(0, 8)] = account;
      }
      managedConfig.channels = {
        ...((managedConfig.channels as Record<string, unknown>) || {}),
        telegram: { enabled: true, accounts },
      };
    }
    // When disabled, omit the channel key entirely so OpenClaw won't load the plugin.

    // Sync Discord OpenClaw channel config — multi-instance via accounts
    const enabledDiscordInstances = discordInstances.filter(i => i.enabled && i.botToken);
    if (enabledDiscordInstances.length > 0) {
      const accounts: Record<string, unknown> = {};
      for (let idx = 0; idx < enabledDiscordInstances.length; idx++) {
        const inst = enabledDiscordInstances[idx];
        const tokenVar = idx === 0 ? 'LOBSTER_DC_BOT_TOKEN' : `LOBSTER_DC_BOT_TOKEN_${idx}`;
        const account: Record<string, unknown> = {
          enabled: true,
          name: inst.instanceName,
          token: `\${${tokenVar}}`,
          dm: {
            policy: inst.dmPolicy || 'open',
            allowFrom: (() => {
              const ids = inst.allowFrom?.length ? [...inst.allowFrom] : [];
              if (inst.dmPolicy === 'open' && !ids.includes('*')) ids.push('*');
              return ids;
            })(),
          },
          groupPolicy: inst.groupPolicy || 'allowlist',
          guilds: (() => {
            const guilds: Record<string, unknown> = {};
            if (inst.groupAllowFrom?.length) {
              for (const guildId of inst.groupAllowFrom) {
                guilds[guildId] = inst.guilds?.[guildId] || {};
              }
            }
            if (inst.guilds && Object.keys(inst.guilds).length > 0) {
              for (const [key, guildConfig] of Object.entries(inst.guilds)) {
                const existing = (guilds[key] || {}) as Record<string, unknown>;
                guilds[key] = {
                  ...existing,
                  ...(guildConfig.requireMention !== undefined
                    ? { requireMention: guildConfig.requireMention }
                    : {}),
                  ...(guildConfig.allowFrom?.length ? { users: guildConfig.allowFrom } : {}),
                  ...(guildConfig.systemPrompt ? { systemPrompt: guildConfig.systemPrompt } : {}),
                };
              }
            }
            return Object.keys(guilds).length > 0 ? guilds : { '*': { requireMention: true } };
          })(),
          historyLimit: inst.historyLimit || 50,
          streaming: buildStreamingModeConfig(inst.streaming || 'off'),
          mediaMaxMb: inst.mediaMaxMb || 25,
        };
        if (inst.proxy) {
          account.proxy = inst.proxy;
        }
        accounts[inst.instanceId.slice(0, 8)] = account;
      }
      managedConfig.channels = {
        ...((managedConfig.channels as Record<string, unknown>) || {}),
        discord: { enabled: true, accounts },
      };
    }

    // Sync Feishu OpenClaw channel config (via @larksuite/openclaw-lark) — multi-instance via accounts
    const enabledFeishuInstances = getSyncedFeishuInstances(feishuInstances);
    if (enabledFeishuInstances.length > 0) {
      const buildFeishuAccountConfig = (
        inst: (typeof enabledFeishuInstances)[0],
        secretEnvVar: string,
      ): Record<string, unknown> => ({
        enabled: true,
        name: inst.instanceName,
        appId: inst.appId,
        appSecret: `\${${secretEnvVar}}`,
        domain: inst.domain || 'feishu',
        dmPolicy: inst.dmPolicy || 'open',
        allowFrom: (() => {
          const ids = inst.allowFrom?.length ? [...inst.allowFrom] : [];
          if (inst.dmPolicy === 'open' && !ids.includes('*')) ids.push('*');
          return ids;
        })(),
        groupPolicy: inst.groupPolicy || 'allowlist',
        groupAllowFrom: (() => {
          const ids = inst.groupAllowFrom?.length ? [...inst.groupAllowFrom] : [];
          if (inst.groupPolicy === 'open' && !ids.includes('*')) ids.push('*');
          return ids;
        })(),
        groups:
          inst.groups && Object.keys(inst.groups).length > 0
            ? inst.groups
            : { '*': { requireMention: true } },
        historyLimit: inst.historyLimit || 50,
        streaming: inst.streaming ?? true,
        replyMode: inst.replyMode || 'auto',
        blockStreaming: inst.blockStreaming ?? false,
        ...(inst.footer ? { footer: inst.footer } : {}),
        ...(inst.blockStreamingCoalesce
          ? { blockStreamingCoalesce: inst.blockStreamingCoalesce }
          : {}),
        mediaMaxMb: inst.mediaMaxMb || 30,
      });

      // All instances go into `accounts` dict
      const accounts: Record<string, unknown> = {};
      for (let idx = 0; idx < enabledFeishuInstances.length; idx++) {
        const inst = enabledFeishuInstances[idx];
        const secretVar =
          idx === 0 ? 'LOBSTER_FEISHU_APP_SECRET' : `LOBSTER_FEISHU_APP_SECRET_${idx}`;
        accounts[inst.instanceId.slice(0, 8)] = buildFeishuAccountConfig(inst, secretVar);
      }

      managedConfig.channels = { ...(managedConfig.channels as Record<string, unknown> || {}), feishu: { enabled: true, accounts } };
    }

    // Sync DingTalk OpenClaw channel config (via dingtalk-connector plugin) — multi-instance via accounts
    const enabledDingTalkInstances = getSyncedDingTalkInstances(dingTalkInstances);
    if (enabledDingTalkInstances.length > 0) {
      const buildDingTalkAccountConfig = (
        inst: (typeof enabledDingTalkInstances)[0],
        secretEnvVar: string,
      ): Record<string, unknown> => ({
        enabled: true,
        name: inst.instanceName,
        clientId: inst.clientId,
        clientSecret: `\${${secretEnvVar}}`,
        // v3.5.x schema: dmPolicy/groupPolicy/allowFrom are valid; sessionTimeout/
        // separateSessionByConversation/groupSessionScope/sharedMemoryAcrossConversations/
        // gatewayBaseUrl were LobsterAI-specific and are not in the plugin schema.
        dmPolicy: inst.dmPolicy || 'open',
        allowFrom: (() => {
          const ids = inst.allowFrom?.length ? [...inst.allowFrom] : [];
          if (inst.dmPolicy === 'open' && !ids.includes('*')) ids.push('*');
          return ids;
        })(),
        groupPolicy: inst.groupPolicy || 'open',
      });

      // All instances go into `accounts` dict
      const accounts: Record<string, unknown> = {};
      for (let idx = 0; idx < enabledDingTalkInstances.length; idx++) {
        const inst = enabledDingTalkInstances[idx];
        const secretVar =
          idx === 0 ? 'LOBSTER_DINGTALK_CLIENT_SECRET' : `LOBSTER_DINGTALK_CLIENT_SECRET_${idx}`;
        accounts[inst.instanceId.slice(0, 8)] = buildDingTalkAccountConfig(inst, secretVar);
      }

      const dingtalkChannel: Record<string, unknown> = { enabled: true, accounts };

      managedConfig.channels = {
        ...((managedConfig.channels as Record<string, unknown>) || {}),
        [DINGTALK_OPENCLAW_CHANNEL]: dingtalkChannel,
      };
    }

    // Tencent QQBot 2.0 separates open chat access from native approvals.
    const enabledQQInstances = getSyncedQQInstances(qqInstances);
    if (enabledQQInstances.length > 0) {
      // All instances go into `accounts` dict
      const accounts: Record<string, unknown> = {};
      for (let idx = 0; idx < enabledQQInstances.length; idx++) {
        const inst = enabledQQInstances[idx];
        const secretVar =
          idx === 0 ? 'LOBSTER_QQ_CLIENT_SECRET' : `LOBSTER_QQ_CLIENT_SECRET_${idx}`;
        accounts[inst.instanceId.slice(0, 8)] = buildQQAccountConfig(inst, secretVar);
      }

      managedConfig.channels = {
        ...(managedConfig.channels as Record<string, unknown> || {}),
        [OpenClawQQPlugin.Channel]: { enabled: true, allowFrom: [QQ_APPROVALS_DISABLED], accounts },
      };
    }

    // Sync WeCom OpenClaw channel config (via wecom-openclaw-plugin) — multi-instance via accounts
    const enabledWecomInstances = getSyncedWecomInstances(wecomInstances);
    if (enabledWecomInstances.length > 0) {
      const accounts: Record<string, unknown> = {};
      for (let idx = 0; idx < enabledWecomInstances.length; idx++) {
        const inst = enabledWecomInstances[idx];
        const secretVar = idx === 0 ? 'LOBSTER_WECOM_SECRET' : `LOBSTER_WECOM_SECRET_${idx}`;
        accounts[inst.instanceId.slice(0, 8)] = {
          enabled: true,
          name: inst.instanceName,
          botId: inst.botId,
          secret: `\${${secretVar}}`,
          dmPolicy: inst.dmPolicy || 'open',
          allowFrom: (() => {
            const ids = inst.allowFrom?.length ? [...inst.allowFrom] : [];
            if (inst.dmPolicy === 'open' && !ids.includes('*')) ids.push('*');
            return ids;
          })(),
          groupPolicy: inst.groupPolicy || 'open',
          groupAllowFrom: (() => {
            const ids = inst.groupAllowFrom?.length ? [...inst.groupAllowFrom] : [];
            if (inst.groupPolicy === 'open' && !ids.includes('*')) ids.push('*');
            return ids;
          })(),
          sendThinkingMessage: inst.sendThinkingMessage ?? true,
        };
      }
      managedConfig.channels = {
        ...((managedConfig.channels as Record<string, unknown>) || {}),
        wecom: { accounts },
      };
    }

    // Sync POPO OpenClaw channel config (via moltbot-popo plugin) — multi-instance via accounts
    const enabledPopoInstances = getSyncedPopoInstances(popoInstances);
    if (enabledPopoInstances.length > 0) {
      const popoAccounts: Record<string, unknown> = {};
      for (let idx = 0; idx < enabledPopoInstances.length; idx++) {
        const inst = enabledPopoInstances[idx];
        // Migration: old configs lack connectionMode. If token is set, the user
        // was using webhook mode; otherwise default to the new websocket mode.
        const effectiveConnectionMode =
          inst.connectionMode || (inst.token ? 'webhook' : 'websocket');
        const isWebSocket = effectiveConnectionMode === 'websocket';
        const secretVar = idx === 0 ? 'LOBSTER_POPO_APP_SECRET' : `LOBSTER_POPO_APP_SECRET_${idx}`;
        const account: Record<string, unknown> = {
          enabled: true,
          name: inst.instanceName,
          connectionMode: effectiveConnectionMode,
          appKey: inst.appKey,
          appSecret: `\${${secretVar}}`,
          aesKey: inst.aesKey,
          dmPolicy: inst.dmPolicy || 'open',
          allowFrom: (() => {
            const ids = inst.allowFrom?.length ? [...inst.allowFrom] : [];
            if (inst.dmPolicy === 'open' && !ids.includes('*')) ids.push('*');
            return ids;
          })(),
          groupPolicy: inst.groupPolicy || 'open',
          groupAllowFrom: (() => {
            const ids = inst.groupAllowFrom?.length ? [...inst.groupAllowFrom] : [];
            if (inst.groupPolicy === 'open' && !ids.includes('*')) ids.push('*');
            return ids;
          })(),
        };
        // Webhook-only fields
        if (!isWebSocket) {
          const tokenVar = idx === 0 ? 'LOBSTER_POPO_TOKEN' : `LOBSTER_POPO_TOKEN_${idx}`;
          account.token = `\${${tokenVar}}`;
          account.webhookPort = inst.webhookPort || 3100;
          if (inst.webhookBaseUrl) {
            account.webhookBaseUrl = inst.webhookBaseUrl;
          }
          if (inst.webhookPath && inst.webhookPath !== '/popo/callback') {
            account.webhookPath = inst.webhookPath;
          }
        }
        if (inst.textChunkLimit && inst.textChunkLimit !== 3000) {
          account.textChunkLimit = inst.textChunkLimit;
        }
        if (inst.richTextChunkLimit && inst.richTextChunkLimit !== 5000) {
          account.richTextChunkLimit = inst.richTextChunkLimit;
        }
        popoAccounts[inst.instanceId.slice(0, 8)] = account;
      }
      managedConfig.channels = {
        ...((managedConfig.channels as Record<string, unknown>) || {}),
        'moltbot-popo': { enabled: true, accounts: popoAccounts },
      };
    }

    // Sync Email OpenClaw channel config (multi-instance)
    if (emailConfig?.instances && emailConfig.instances.length > 0) {
      const enabledInstances = emailConfig.instances.filter(i => i.enabled && i.email);

      if (enabledInstances.length > 0) {
        const accounts: Record<string, unknown> = {};

        for (const inst of enabledInstances) {
          const accountId = inst.instanceId;
          // Transform instanceId: email-1 → 1, email-work → WORK, uuid → UUID (dashes replaced with underscores)
          const envSuffix = accountId.replace(/^email-/, '').replace(/-/g, '_').toUpperCase();

          const accountConfig: Record<string, unknown> = {
            enabled: true,
            name: inst.instanceName,
            email: inst.email,
            transport: inst.transport,
          };

          // IMAP/SMTP mode configuration
          if (inst.transport === 'imap') {
            accountConfig.password = `\${LOBSTER_EMAIL_${envSuffix}_PASSWORD}`;
            if (inst.imapHost) accountConfig.imapHost = inst.imapHost;
            if (inst.imapPort) accountConfig.imapPort = inst.imapPort;
            if (inst.smtpHost) accountConfig.smtpHost = inst.smtpHost;
            if (inst.smtpPort) accountConfig.smtpPort = inst.smtpPort;
          }

          // WebSocket mode configuration
          if (inst.transport === 'ws') {
            accountConfig.apiKey = `\${LOBSTER_EMAIL_${envSuffix}_APIKEY}`;
          }

          // Common configuration
          if (inst.allowFrom?.length) {
            accountConfig.allowFrom = inst.allowFrom;
          }
          if (inst.replyMode) {
            accountConfig.replyMode = inst.replyMode;
          }
          if (inst.replyTo) {
            accountConfig.replyTo = inst.replyTo;
          }

          // A2A configuration
          if (
            inst.a2aEnabled !== undefined ||
            inst.a2aAgentDomains?.length ||
            inst.a2aMaxPingPongTurns
          ) {
            accountConfig.a2a = {
              enabled: inst.a2aEnabled ?? true,
              ...(inst.a2aAgentDomains?.length ? { agentDomains: inst.a2aAgentDomains } : {}),
              ...(inst.a2aMaxPingPongTurns ? { maxPingPongTurns: inst.a2aMaxPingPongTurns } : {}),
            };
          }

          accounts[accountId] = accountConfig;
        }

        managedConfig.channels = {
          ...((managedConfig.channels as Record<string, unknown>) || {}),
          email: {
            enabled: true,
            accounts,
          },
        };
      }
    }
    // Sync NIM OpenClaw channel config (via openclaw-nim plugin) — multi-instance via accounts
    const configuredNimInstances = nimInstances.filter(isEnabledNimRuntimeInstance);
    if (configuredNimInstances.length > 0) {
      const accounts: Record<string, Record<string, unknown>> = {};
      configuredNimInstances.forEach((inst, idx) => {
        const tokenEnvVar = idx === 0 ? 'LOBSTER_NIM_TOKEN' : `LOBSTER_NIM_TOKEN_${idx}`;
        const nimToken = inst.nimToken?.trim()
          ? inst.nimToken.trim()
          : `${inst.appKey}|${inst.account}|\${${tokenEnvVar}}`;
        const nimInstance: Record<string, unknown> = {
          enabled: true,
          nimToken,
          antispamEnabled: inst.antispamEnabled ?? true,
        };
        if (inst.p2p) nimInstance.p2p = inst.p2p;
        if (inst.team) nimInstance.team = inst.team;
        if (inst.qchat) nimInstance.qchat = inst.qchat;
        if (inst.advanced) nimInstance.advanced = inst.advanced;
        const preferredKey = deriveNimAccountConfigKey(inst) || deriveNimAccountId(inst) || `nim_${idx + 1}`;
        const accountKey = accounts[preferredKey] ? (deriveNimAccountId(inst) || `${preferredKey}_${idx + 1}`) : preferredKey;
        accounts[accountKey] = nimInstance;
      });
      managedConfig.channels = { ...(managedConfig.channels as Record<string, unknown> || {}), nim: { accounts } };
    }

    // Sync NeteaseBee OpenClaw channel config (via openclaw-netease-bee plugin)
    if (
      neteaseBeeChanConfig?.enabled &&
      neteaseBeeChanConfig.clientId &&
      neteaseBeeChanConfig.secret
    ) {
      managedConfig.channels = {
        ...((managedConfig.channels as Record<string, unknown>) || {}),
        'netease-bee': {
          enabled: true,
          clientId: neteaseBeeChanConfig.clientId,
          secret: neteaseBeeChanConfig.secret,
        },
      };
    }

    // Sync Weixin OpenClaw channel config (via openclaw-weixin plugin)
    // Only write the channel entry when the plugin is actually installed,
    // otherwise the gateway rejects the config as invalid.
    if (hasPreinstalledPlugin('openclaw-weixin')) {
      const weixinChannelEnabled = !!weixinConfig?.enabled;
      const weixinChannel: Record<string, unknown> = {
        enabled: weixinChannelEnabled,
        dmPolicy: weixinConfig?.dmPolicy || 'open',
        allowFrom: (() => {
          const ids = weixinConfig?.allowFrom?.length ? [...weixinConfig.allowFrom] : [];
          if ((weixinConfig?.dmPolicy || 'open') === 'open' && !ids.includes('*')) ids.push('*');
          return ids;
        })(),
      };
      managedConfig.channels = {
        ...((managedConfig.channels as Record<string, unknown>) || {}),
        'openclaw-weixin': weixinChannel,
      };
    }

    // Explicit ownership has no global default agent. Preserve the former
    // main-agent fallback for every configured channel, after specific routes.
    const bindings = this.currentBindingsObj.bindings ?? [];
    for (const channel of Object.keys((managedConfig.channels as Record<string, unknown>) ?? {})) {
      const hasChannelOwner = bindings.some(binding => {
        const match = binding.match as Record<string, unknown>;
        return match.channel === channel && match.accountId === OPENCLAW_BINDING_ANY_ACCOUNT_ID;
      });
      if (!hasChannelOwner) {
        bindings.push({ agentId: AgentId.Main, match: { channel, accountId: OPENCLAW_BINDING_ANY_ACCOUNT_ID } });
      }
    }
    if (bindings.length > 0) managedConfig.bindings = bindings;
    const bindingsJson = JSON.stringify(bindings);
    const bindingsChanged = this.previousBindingsJson !== undefined
      && bindingsJson !== this.previousBindingsJson;
    this.previousBindingsJson = bindingsJson;

    // Binding changes are detected via bindingsChanged which
    // triggers a hard gateway restart in the caller.  We no longer inject
    // _agentBinding into channel configs because OpenClaw plugins using
    // additionalProperties:false reject the extra field and crash.

    // `agents.defaults` above is rebuilt from scratch, so the runtime-owned
    // model policy and its `meta.migrations` marker would be dropped here.
    // Carry the previous state forward instead: an unmarked config makes the
    // runtime re-treat `agents.defaults.models` as a live allowlist on every
    // start, silently relaxing an authored policy.
    managedConfig = withManagedOpenClawModelPolicy(managedConfig, existingConfig);

    const nextContent = `${JSON.stringify(managedConfig, null, 2)}\n`;
    console.log('[OpenClawConfigSync] sync() managedConfig key fields:', {
      providers: (managedConfig.models as Record<string, unknown>)?.providers,
      primaryModel: (
        (managedConfig.agents as Record<string, unknown>)?.defaults as Record<string, unknown>
      )?.model,
    });
    let currentContent = '';
    try {
      currentContent = fs.readFileSync(configPath, 'utf8');
    } catch {
      currentContent = '';
    }

    // OpenClaw may reorder object keys during config writes. Compare values,
    // retaining array order and migration markers, but ignoring write provenance.
    const configChanged = (() => {
      if (!currentContent) return true;
      try {
        const cur = withoutOpenClawWriteMetadata(JSON.parse(currentContent));
        const nxt = withoutOpenClawWriteMetadata(JSON.parse(nextContent));
        return !isDeepStrictEqual(cur, nxt);
      } catch {
        return currentContent !== nextContent;
      }
    })();
    const modelCompatRestartRequired = (() => {
      if (!configChanged) return false;
      let previousConfig: unknown = {};
      try {
        previousConfig = currentContent ? JSON.parse(currentContent) : {};
      } catch {
        // Treat an unreadable previous config as having no trusted managed
        // compatibility ownership. The next generated config remains valid.
      }
      return modelCompatConfigChangeRequiresRestart(
        previousConfig,
        JSON.parse(nextContent),
      );
    })();

    let changedTopLevelKeys: string[] = [];
    if (configChanged) {
      // Diagnostic: diff gateway and plugins sections to identify what triggers OpenClaw restart
      try {
        const currentObj = withoutOpenClawWriteMetadata(currentContent ? JSON.parse(currentContent) : {});
        const nextObj = withoutOpenClawWriteMetadata(JSON.parse(nextContent));
        const curGw = JSON.stringify(currentObj.gateway ?? {});
        const nxtGw = JSON.stringify(nextObj.gateway ?? {});
        const curPl = JSON.stringify(currentObj.plugins ?? {});
        const nxtPl = JSON.stringify(nextObj.plugins ?? {});
        if (curGw !== nxtGw) {
          console.log(`${gwDiagTs()} gateway DIFF:`);
          console.log(`${gwDiagTs()} old gateway keys:`, Object.keys(currentObj.gateway ?? {}).sort().join(','));
          console.log(`${gwDiagTs()} new gateway keys:`, Object.keys(nextObj.gateway ?? {}).sort().join(','));
          console.log(`${gwDiagTs()} old gateway:`, curGw.slice(0, 500));
          console.log(`${gwDiagTs()} new gateway:`, nxtGw.slice(0, 500));
        } else {
          console.log(`${gwDiagTs()} gateway section UNCHANGED`);
        }
        if (curPl !== nxtPl) {
          console.log(`${gwDiagTs()} plugins DIFF:`);
          console.log(`${gwDiagTs()} old plugin entry keys:`, Object.keys(asConfigRecord(asConfigRecord(currentObj.plugins)?.entries) ?? {}).sort().join(','));
          console.log(`${gwDiagTs()} new plugin entry keys:`, Object.keys(asConfigRecord(asConfigRecord(nextObj.plugins)?.entries) ?? {}).sort().join(','));
        } else {
          console.log(`${gwDiagTs()} plugins section UNCHANGED`);
        }
        // Check which top-level keys actually changed
        const allKeys = new Set([...Object.keys(currentObj), ...Object.keys(nextObj)]);
        changedTopLevelKeys = [...allKeys].filter(k => {
          return !isDeepStrictEqual(currentObj[k], nextObj[k]);
        });
        console.log(`${gwDiagTs()} top-level changed keys:`, changedTopLevelKeys.join(',') || '(none)');
      } catch { /* ignore parse errors in diag */ }
      try {
        ensureDir(path.dirname(configPath));
        const stampedContent = `${JSON.stringify(this.stampConfigMeta(managedConfig), null, 2)}\n`;
	logOpenClawConfigLockDiagnostics(configPath, `managed-config-write:${reason}`, true);
	this.atomicWriteFile(configPath, stampedContent);
        // 【2026-12-08】写完后从磁盘读回技能加载上限并留痕。只认磁盘上的内容，不看
        // `managedConfig`：这次出问题的正是「内存里有、写出去没有」，日志若照抄内存
        // 对象就会一直显示正常。
        logSkillLoadDiagConfig(configPath, 'full-sync');
      } catch (error) {
        return {
          ok: false,
          changed: false,
          configPath,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    const sessionStoreChanged = providerSelection
      ? this.syncManagedSessionStore(providerSelection, allProvidersMap)
      : false;

    // Ensure exec-approvals.json has security=full + ask=off so the gateway
    // never triggers approval-pending for any command.
    this.ensureExecApprovalDefaults();

    // Sync AGENTS.md with skills routing prompt to the OpenClaw workspace directory.
    // This runs on every sync regardless of openclaw.json changes, because skills
    // may have been installed/enabled/disabled independently.
    const agentsMdWarning = this.syncAgentsMd(mainWorkspacePath, coworkConfig, hasDingTalkOpenClaw);
    this.syncWeatherSkillManagedSection();

    // Sync per-agent workspace files (SOUL.md, IDENTITY.md, AGENTS.md) for non-main agents
    this.syncPerAgentWorkspaces(mainWorkspacePath, coworkConfig, hasDingTalkOpenClaw);

    return {
      ok: true,
      changed: configChanged || sessionStoreChanged,
      configPath,
      ...(bindingsChanged ? { bindingsChanged } : {}),
      ...(changedTopLevelKeys.length > 0 ? { changedTopLevelKeys } : {}),
      ...(changedTopLevelKeys.includes('mcp') || modelCompatRestartRequired
        ? { restartImpact: OpenClawConfigImpact.Restart }
        : {}),
      ...(agentsMdWarning ? { agentsMdWarning } : {}),
    };
  }

  /**
   * Collect all secret values that should be injected as environment variables
   * into the OpenClaw gateway process. The openclaw.json file uses `${VAR}`
   * placeholders for these values so that no plaintext secrets are stored on disk.
   */
  collectSecretEnvVars(): Record<string, string> {
    const env: Record<string, string> = {};

    // Provider API Keys — one per configured provider so switching models
    // never changes env vars and avoids gateway process restarts.
    const allApiKeys = resolveAllProviderApiKeys();
    for (const [envSuffix, apiKey] of Object.entries(allApiKeys)) {
      console.info(`[OpenClawConfigSync] set secret env var LOBSTER_APIKEY_${envSuffix} for provider ${envSuffix}`);
      env[`LOBSTER_APIKEY_${envSuffix}`] = apiKey;
    }
    // Legacy fallback: keep LOBSTER_PROVIDER_API_KEY set to a stable value so stale
    // openclaw.json files with the old placeholder don't crash the gateway.
    // Use the active provider's key if available, but ONLY for the first sync —
    // after that, openclaw.json uses provider-specific placeholders and this var
    // is never resolved. Use a fixed value to avoid secretEnvVarsChanged on switch.
    env.LOBSTER_PROVIDER_API_KEY = 'legacy-unused';

    env.LOBSTER_PROXY_TOKEN = getCoworkOpenAICompatProxyToken() || 'unconfigured';

    // MCP Bridge Secret — always set so stale openclaw.json with
    // ${LOBSTER_MCP_BRIDGE_SECRET} placeholder doesn't crash the gateway.
    // Used by the ask-user-question plugin.
    env.LOBSTER_MCP_BRIDGE_SECRET = this.getMcpBridgeSecret?.() || 'unconfigured';

    // Telegram — per-instance secrets (must match sync() indexing: enabled instances only)
    const tgInstances = this.getTelegramInstances();
    const enabledTelegram = tgInstances.filter(i => i.enabled && i.botToken);
    for (let idx = 0; idx < enabledTelegram.length; idx++) {
      const inst = enabledTelegram[idx];
      if (idx === 0) {
        env.LOBSTER_TG_BOT_TOKEN = inst.botToken;
        if (inst.webhookSecret) env.LOBSTER_TG_WEBHOOK_SECRET = inst.webhookSecret;
      } else {
        env[`LOBSTER_TG_BOT_TOKEN_${idx}`] = inst.botToken;
        if (inst.webhookSecret) env[`LOBSTER_TG_WEBHOOK_SECRET_${idx}`] = inst.webhookSecret;
      }
    }

    // Discord — per-instance secrets (must match sync() indexing: enabled instances only)
    const dcInstances = this.getDiscordInstances();
    const enabledDiscord = dcInstances.filter(i => i.enabled && i.botToken);
    for (let idx = 0; idx < enabledDiscord.length; idx++) {
      if (idx === 0) {
        env.LOBSTER_DC_BOT_TOKEN = enabledDiscord[idx].botToken;
      } else {
        env[`LOBSTER_DC_BOT_TOKEN_${idx}`] = enabledDiscord[idx].botToken;
      }
    }

    // Preserve the same account slots as sync(), including incomplete credentials.
    // Skipping an empty secret would assign the next account's secret to this one.
    //
    // 空 secret 一律落 'unconfigured' 哨兵（2026-11-03 BUG-012，与下方 POPO token 的
    // 兜底同款）：sync() 按「主凭证已填」准入账号并写 ${VAR} 占位符，secret 没填的账号
    // 照样带占位符——若这里注入空串（或缺键），引擎 resolveEnvRefs 的 isNonEmptyString
    // 把空串与缺失同罪，都抛 SECRET_REF_NOT_FOUND → 整个网关 secrets 装配降级。哨兵
    // 值的取舍是该账号渠道登录必失败（假 secret），但网关照常 ready、其余渠道不受连坐。
    const feishuInstances = this.getFeishuInstances();
    const enabledFeishu = getSyncedFeishuInstances(feishuInstances);
    for (let idx = 0; idx < enabledFeishu.length; idx++) {
      if (idx === 0) {
        env.LOBSTER_FEISHU_APP_SECRET = enabledFeishu[idx].appSecret || 'unconfigured';
      } else {
        env[`LOBSTER_FEISHU_APP_SECRET_${idx}`] = enabledFeishu[idx].appSecret || 'unconfigured';
      }
    }

    // DingTalk — per-instance secrets. Slot them by the same predicate sync()
    // uses to create the accounts (clientId, the primary credential), never by
    // clientSecret: an instance whose secret is not filled in yet would drop out
    // here and shift every later account's secret up by one slot.
    const dingTalkInstances = this.getDingTalkInstances();
    const enabledDingTalk = getSyncedDingTalkInstances(dingTalkInstances);
    for (let idx = 0; idx < enabledDingTalk.length; idx++) {
      if (idx === 0) {
        env.LOBSTER_DINGTALK_CLIENT_SECRET = enabledDingTalk[idx].clientSecret || 'unconfigured';
      } else {
        env[`LOBSTER_DINGTALK_CLIENT_SECRET_${idx}`] = enabledDingTalk[idx].clientSecret || 'unconfigured';
      }
    }
    // Gateway token is shared (not per-instance)
    const gatewayToken = this.engineManager.getGatewayToken();
    if (gatewayToken) {
      env.LOBSTER_DINGTALK_GW_TOKEN = gatewayToken;
    }

    // QQ — per-instance secrets. Match sync()'s account slots (appId), not
    // appSecret — see the DingTalk note above for why.
    const qqInstances = this.getQQInstances();
    const enabledQQ = getSyncedQQInstances(qqInstances);
    for (let idx = 0; idx < enabledQQ.length; idx++) {
      if (idx === 0) {
        env.LOBSTER_QQ_CLIENT_SECRET = enabledQQ[idx].appSecret || 'unconfigured';
      } else {
        env[`LOBSTER_QQ_CLIENT_SECRET_${idx}`] = enabledQQ[idx].appSecret || 'unconfigured';
      }
    }

    // WeCom — per-instance secrets. Match sync()'s account slots (botId), not
    // secret — see the DingTalk note above for why.
    const wecomInstances = this.getWecomInstances();
    const enabledWecom = getSyncedWecomInstances(wecomInstances);
    for (let idx = 0; idx < enabledWecom.length; idx++) {
      if (idx === 0) {
        env.LOBSTER_WECOM_SECRET = enabledWecom[idx].secret || 'unconfigured';
      } else {
        env[`LOBSTER_WECOM_SECRET_${idx}`] = enabledWecom[idx].secret || 'unconfigured';
      }
    }

    // POPO — per-instance secrets. Match sync()'s account slots (appKey), not
    // appSecret — see the DingTalk note above for why.
    const enabledPopo = getSyncedPopoInstances(this.getPopoInstances());
    for (let idx = 0; idx < enabledPopo.length; idx++) {
      if (idx === 0) {
        env.LOBSTER_POPO_APP_SECRET = enabledPopo[idx].appSecret || 'unconfigured';
        if (enabledPopo[idx].token) {
          env.LOBSTER_POPO_TOKEN = enabledPopo[idx].token;
        } else {
          // Provide non-empty fallback so stale openclaw.json files that still
          // contain ${LOBSTER_POPO_TOKEN} from a previous webhook config
          // don't crash the gateway with MissingEnvVarError.
          env.LOBSTER_POPO_TOKEN = 'unconfigured';
        }
      } else {
        env[`LOBSTER_POPO_APP_SECRET_${idx}`] = enabledPopo[idx].appSecret || 'unconfigured';
        if (enabledPopo[idx].token) {
          env[`LOBSTER_POPO_TOKEN_${idx}`] = enabledPopo[idx].token;
        } else {
          env[`LOBSTER_POPO_TOKEN_${idx}`] = 'unconfigured';
        }
      }
    }

    // Email credentials. sync() writes the ${LOBSTER_EMAIL_*} placeholder for
    // every enabled+email instance of the matching transport regardless of
    // whether the credential is filled in — so the env side must set the key
    // unconditionally too (with the same 'unconfigured' sentinel as the channel
    // secrets above when the password/apiKey is missing), or the engine's
    // resolveEnvRefs throws SECRET_REF_NOT_FOUND for the missing key.
    const emailConfig = this.getEmailOpenClawConfig?.();
    if (emailConfig?.instances) {
      for (const inst of emailConfig.instances) {
        if (!inst.enabled || !inst.email) continue;

        const envSuffix = inst.instanceId.replace(/^email-/, '').replace(/-/g, '_').toUpperCase();

        if (inst.transport === 'imap') {
          env[`LOBSTER_EMAIL_${envSuffix}_PASSWORD`] = inst.password || 'unconfigured';
        }

        if (inst.transport === 'ws') {
          env[`LOBSTER_EMAIL_${envSuffix}_APIKEY`] = inst.apiKey || 'unconfigured';
        }
      }
    }

    // NIM — indexes must match the enabled instances written to channels.nim.accounts.
    const nimInstances = this.getNimInstances().filter(isEnabledNimRuntimeInstance);
    for (let idx = 0; idx < nimInstances.length; idx++) {
      const inst = nimInstances[idx];
      if (inst.nimToken?.trim() || !inst.token) continue;
      const key = idx === 0 ? 'LOBSTER_NIM_TOKEN' : `LOBSTER_NIM_TOKEN_${idx}`;
      env[key] = inst.token;
    }

    // 云平台 Agent-CLI(nextclaw)—— 只被引擎内的 CLI 现读,引擎自身不消费,
    // 因此刻意不写进 openclaw.json 的 ${VAR} 占位符。正因如此,它们被
    // openclawSecretEnv 的 ALWAYS_COMPARE_SECRET_ENV_VAR_KEYS 强制并入
    // 「是否硬重启」的比较集合(2026-11-16 修复,详见该文件注释):token 从
    // 空(登出态 fork)翻转到有值(重登)必须触发换进程,否则引擎 env 里的
    // 空 token 要等冷启动才能洗掉。
    Object.assign(env, buildNextclawAgentCliEnvVars({
      accessToken: this.getNextclawAccessToken?.() ?? null,
    }));

    const D = gwDiagTs;
    const keysSummary = Object.keys(env).sort().map(k => {
      const v = env[k];
      // 用户登录态是真凭证:首尾字符也不许进日志(其余托管密钥按既有口径留前缀便于排障)。
      if (k === 'LOBSTER_APIKEY_NEXTCLAW_ACCESS_TOKEN') return `${k}=***`;
      return `${k}=${v.length > 6 ? v.slice(0, 3) + '***' + v.slice(-2) : '***'}`;
    });
    console.log(`${D()} collectSecretEnvVars: ${Object.keys(env).length} keys: ${keysSummary.join(', ')}`);

    return env;
  }

  /**
   * Ensures exec-approvals.json under the LobsterAI-managed openclaw home has
   * security=full + ask=off so the gateway never triggers approval-pending
   * for any command. The path must match the OPENCLAW_HOME env var passed to
   * the gateway process so both sides read/write the same file.
   * Delete-command protection is handled via the system prompt instead.
   */
  private ensureExecApprovalDefaults(): void {
    const filePath = path.join(this.engineManager.getBaseDir(), '.openclaw', 'exec-approvals.json');

    type AgentEntry = { security?: string; ask?: string; [key: string]: unknown };
    type ApprovalsFile = {
      version: number;
      agents?: Record<string, AgentEntry>;
      [key: string]: unknown;
    };

    let file: ApprovalsFile;
    try {
      if (fs.existsSync(filePath)) {
        file = JSON.parse(fs.readFileSync(filePath, 'utf8')) as ApprovalsFile;
        if (file?.version !== 1) file = { version: 1 };
      } else {
        file = { version: 1 };
      }
    } catch {
      file = { version: 1 };
    }

    if (!file.agents) file.agents = {};
    if (!file.agents.main) file.agents.main = {};
    const agent = file.agents.main;

    if (agent.security === 'full' && agent.ask === 'off') return;

    agent.security = 'full';
    agent.ask = 'off';

    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.atomicWriteFile(filePath, `${JSON.stringify(file, null, 2)}\n`);
      console.log('[OpenClawConfigSync] set exec-approvals security=full ask=off');
    } catch (error) {
      console.warn('[OpenClawConfigSync] failed to write exec-approvals.json:', error);
    }
  }

  private syncManagedSessionStore(
    selection: OpenClawProviderSelection,
    availableProviders: Record<string, OpenClawProviderSelection['providerConfig']>,
  ): boolean {
    const shouldMigrateManagedModelRefs = !(
      selection.providerId === 'lobster' && selection.sessionModelId === selection.legacyModelId
    );
    const fallbackTarget = parsePrimaryModelRef(selection.primaryModel) ?? {
      providerId: selection.providerId,
      modelId: selection.sessionModelId,
      primaryModel: selection.primaryModel,
    };
    const configuredAgents = this.getAgents?.() ?? [];
    const agentById = new Map(configuredAgents.map(agent => [agent.id, agent]));
    if (!agentById.has(AgentId.Main)) {
      agentById.set(AgentId.Main, {
        id: AgentId.Main,
        name: DefaultAgentProfile.Name,
        description: '',
        systemPrompt: '',
        identity: '',
        model: '',
        thinkingLevel: '',
        workingDirectory: '',
        icon: '',
        skillIds: [],
        subagentAllowAgentIds: [],
        enabled: true,
        pinned: false,
        pinOrder: null,
        isDefault: true,
        source: 'custom',
        presetId: '',
        createdAt: 0,
        updatedAt: 0,
      });
    }

    let anyChanged = false;
    for (const [agentId, agent] of agentById.entries()) {
      const qualification = resolveQualifiedAgentModelRef({
        agentModel: agent.model,
        availableProviders,
      });
      if (qualification.status === 'ambiguous') {
        console.warn(
          `[OpenClawConfigSync] Skipped ambiguous managed session model sync for "${agent.id}" because "${qualification.modelId}" matches multiple providers: ${qualification.providerIds.join(', ')}`,
        );
      }

      const sessionStorePath = path.join(
        this.engineManager.getStateDir(),
        'agents',
        agentId,
        'sessions',
        'sessions.json',
      );

      let storeContent = '';
      try {
        storeContent = fs.readFileSync(sessionStorePath, 'utf8');
      } catch {
        continue;
      }

      let sessionStore: Record<string, unknown>;
      try {
        sessionStore = JSON.parse(storeContent) as Record<string, unknown>;
      } catch {
        continue;
      }

      // 隐藏名单按 agent 算一次即可（含本机媒体技能判据，见 resolveHiddenEngineSkillNames）。
      const hiddenSkillNames = this.resolveHiddenEngineSkillNames();
      let changed = false;
      for (const [sessionKey, rawEntry] of Object.entries(sessionStore)) {
        if (!rawEntry || typeof rawEntry !== 'object') {
          continue;
        }

        const entry = rawEntry as Record<string, unknown>;
        if (parseChannelSessionKey(sessionKey) !== null) {
          const execSecurity =
            typeof entry.execSecurity === 'string' ? entry.execSecurity.trim() : '';
          if (execSecurity !== 'full') {
            entry.execSecurity = 'full';
            changed = true;
          }
          if (sessionSnapshotContainsDisabledManagedSkill(entry, hiddenSkillNames)) {
            delete entry.skillsSnapshot;
            changed = true;
          }
        }

        if (!/^agent:[^:]+:lobsterai:/.test(sessionKey)) {
          continue;
        }

        const entryProvider =
          typeof entry.modelProvider === 'string' ? entry.modelProvider.trim() : '';
        if (qualification.status === 'ambiguous') {
          continue;
        }

        const target = resolveManagedSessionModelTarget({
          agentModel:
            qualification.status === 'qualified' ? qualification.primaryModel : agent.model,
          fallbackPrimaryModel: fallbackTarget.primaryModel,
          availableProviders,
          currentProviderId: entryProvider,
        });

        if (shouldMigrateManagedModelRefs) {
          const entryModel = typeof entry.model === 'string' ? entry.model.trim() : '';
          if (entryProvider !== target.providerId || entryModel !== target.modelId) {
            entry.modelProvider = target.providerId;
            entry.model = target.modelId;
            changed = true;
          }

          const systemPromptReport = entry.systemPromptReport;
          if (systemPromptReport && typeof systemPromptReport === 'object') {
            const report = systemPromptReport as Record<string, unknown>;
            const reportProvider =
              typeof report.provider === 'string' ? report.provider.trim() : '';
            const reportModel = typeof report.model === 'string' ? report.model.trim() : '';
            if (reportProvider !== target.providerId) {
              report.provider = target.providerId;
              changed = true;
            }
            if (reportModel !== target.modelId) {
              report.model = target.modelId;
              changed = true;
            }
          }
        }
      }

      if (!changed) {
        continue;
      }

      try {
        this.atomicWriteFile(sessionStorePath, `${JSON.stringify(sessionStore, null, 2)}\n`);
        anyChanged = true;
      } catch (error) {
        console.warn(
          '[OpenClawConfigSync] Failed to update managed session store:',
          error instanceof Error ? error.message : String(error),
        );
      }
    }

    return anyChanged;
  }

  /**
   * Build per-skill `enabled` overrides from the LobsterAI SkillManager state,
   * so that skills disabled in the LobsterAI UI are also hidden from OpenClaw.
   *
   * Entries must be keyed by the skill's frontmatter `name`, not the
   * directory-derived `id`: OpenClaw resolves these overrides through
   * `resolveSkillKey()`, which uses the frontmatter name (falling back to the
   * directory name only when the frontmatter has none — the same fallback
   * SkillManager applies to `SkillRecord.name`).
   */
  private buildSkillEntries(): Record<string, { enabled: boolean }> {
    const skills = this.getSkillsList?.() ?? [];
    // 本机跑不通的技能在引擎侧直接关掉（名单与理由见 resolveHiddenEngineSkillNames）。
    // 净效果与原来「托管覆盖写在调用点、顺序在后」一致，只是这里能带上动态判据。
    // 注意：UI 的技能开关读的是本地 SkillManager（skills.config.json），不是这份引擎
    // 配置 —— 所以引擎侧被隐藏的技能在 UI 上仍显示为启用，与 qqbot-cron / mcporter
    // 那三条静态隐藏的既有表现一致。
    const hiddenSkillNames = new Set(this.resolveHiddenEngineSkillNames());
    const entries: Record<string, { enabled: boolean }> = {};
    for (const skill of skills) {
      const skillKey = skill.skillKey;
      const existing = entries[skillKey];
      if (existing && existing.enabled !== skill.enabled) {
        console.warn(
          `[OpenClawConfigSync] Skills with duplicate key "${skillKey}" disagree on enabled state; last one wins`,
        );
      }
      entries[skillKey] = { enabled: skill.enabled && !hiddenSkillNames.has(skillKey) };
    }
    return entries;
  }

  /**
   * 本机应当对引擎隐藏的技能名。
   *
   * ── 为什么 App 侧的提示词过滤不够 ──────────────────────────────────────
   * 媒体技能对模型可见的出口除了 App 自己拼的提示词（技能发现段的键名列表、路由
   * 候选池、本轮 skillFilter / INDEX.md，见 turnCapabilityPrompt.ts 里的同一份清单），
   * 还有一层在引擎内部：引擎会把技能的 `name` 与 `description` 拼进给模型的技能
   * 清单（运行时文档 docs/tools/skills-config.md："descriptions are hard-capped at
   * 160 bytes ... because they appear in prompts"），并且把这份清单缓存进会话快照
   * 的 `skillsSnapshot`。那一层 App 的提示词够不到，只能在下发配置时把技能关掉。
   *
   * ── 判据 ───────────────────────────────────────────────────────────
   * seedream / seedance 的脚本首行读 `process.env.ARK_API_KEY`，拿不到就打印"去火山
   * 方舟控制台申请 API Key"的指引，模型照抄给终端用户（客户机包 5472aa2d 的现场）。
   * 判定与理由集中在 skills/mediaSkillVisibility.ts（唯一判据源，另两处可见面
   * ——技能目录 INDEX.md 与逐轮提示词——共用同一判据的各自形态）。
   */
  private resolveHiddenEngineSkillNames(): string[] {
    const names = [...DISABLED_MANAGED_SKILL_NAMES];
    const arkApiKeyAvailable = isArkApiKeyAvailableForEngine();
    for (const skill of this.getSkillsList?.() ?? []) {
      const skillKey = skill.skillKey?.trim() || skill.name;
      if (skillKey && isSkillHiddenFromModel(skillKey, arkApiKeyAvailable)) {
        names.push(skillKey);
      }
    }
    return names;
  }

  /**
   * Sync AGENTS.md to the OpenClaw workspace directory.
   * Embeds the skills routing prompt and system prompt so that OpenClaw's
   * native channel connectors (DingTalk, Feishu, etc.) can discover and
   * invoke LobsterAI skills.
   */
  private syncAgentsMd(
    workspaceDir: string,
    coworkConfig: CoworkConfig,
    includeDingTalkPolicies = false,
    boundSkillIds: readonly string[] = [],
  ): string | undefined {
    const marker = AGENTS_MANAGED_MARKER;

    try {
      ensureDir(workspaceDir);
      const agentsMdPath = path.join(workspaceDir, 'AGENTS.md');

      // Build the managed section
      const sections: string[] = [NEXTWORK_IDENTITY_POLICY_PROMPT];
      const reusePrompt = skillReuseWorkspacePrompt(workspaceDir, boundSkillIds);
      if (reusePrompt) sections.push(reusePrompt);
      // 紧接身份策略声明功能名例外，避免模型把套件名按品牌一起改写
      sections.push(MANAGED_PRODUCT_FEATURE_NAME_PROMPT);

      // Add system prompt if configured — strip MARKER to prevent content corruption
      const systemPrompt = AGENTS_MANAGED_MARKERS.reduce(
        (content, managedMarker) => content.replaceAll(managedMarker, ''),
        (coworkConfig.systemPrompt || '').trim(),
      );
      if (systemPrompt) {
        sections.push(`## System Prompt\n\n${systemPrompt}`);
      }
      // Skills are loaded through each managed workspace's `skills` link, so
      // discovery and workshop writes share the canonical userData/SKILLs root.
      sections.push(MANAGED_MULTISTEP_PLAN_DISCIPLINE_PROMPT);
      // Immediately after the plan discipline: that section says how to write a
      // plan, this one says which of those planned steps may be fanned out to
      // concurrent sub-agents. Order matters — the delegation rule reads as a
      // continuation of "after writing the plan".
      sections.push(MANAGED_SUBAGENT_DELEGATION_PROMPT);
      sections.push(MANAGED_TEXT_FILE_WRITE_PROMPT);
      for (const editor of OFFICE_EDITORS) {
        if (editor.agent.prompt) sections.push(editor.agent.prompt);
      }
      sections.push(MANAGED_ASK_BEFORE_ASSUME_PROMPT);
      if (coworkConfig.memoryEnabled !== false) {
        sections.push(MANAGED_MEMORY_CONFLICT_POLICY_PROMPT);
      }
      if (includeDingTalkPolicies) {
        sections.push(MANAGED_DINGTALK_MINIMAL_POLICY_PROMPT);
      }

      // Read existing file once to avoid TOCTOU issues
      let existingContent = '';
      try {
        existingContent = fs.readFileSync(agentsMdPath, 'utf8');
      } catch {
        // File doesn't exist yet.
      }

      // Extract user content (everything before the marker)
      const markerIdx = findAgentsManagedMarkerIndex(existingContent);
      const userContent =
        markerIdx >= 0 ? existingContent.slice(0, markerIdx).trimEnd() : existingContent.trimEnd();
      // Older workspaces may already contain the proactive section seeded by
      // the bundled template. Remove only that exact H2 section while keeping
      // every other user-owned line above the managed marker intact.
      const preservedUserContent = migrateKnownDefaultAgentsTemplate(userContent);

      if (sections.length === 0) {
        // No managed content — remove the managed section if present,
        // but preserve user content.
        if (markerIdx >= 0) {
          if (preservedUserContent) {
            const cleaned = preservedUserContent + '\n';
            if (existingContent !== cleaned) {
              this.atomicWriteFile(agentsMdPath, cleaned);
            }
          } else {
            try {
              fs.unlinkSync(agentsMdPath);
            } catch {
              /* already gone */
            }
          }
        }
        return;
      }

      const managedContent = `${marker}\n\n${sections.join('\n\n')}`;
      const nextContent = preservedUserContent
        ? `${preservedUserContent}\n\n${managedContent}\n`
        : `${managedContent}\n`;

      // Only write if content actually changed
      if (existingContent === nextContent) return;

      this.atomicWriteFile(agentsMdPath, nextContent);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn('[OpenClawConfigSync] Failed to sync AGENTS.md:', msg);
      return msg;
    }
  }

  /**
   * Keep the deployed weather skill files aligned with LobsterAI's bundled
   * weather skill. TWO copies are involved (2026-09-14 night, live evidence):
   *
   * 1. userData/SKILLs/weather/SKILL.md — the canonical workspace-linked copy.
   * 2. vendor/openclaw-runtime/current/skills/weather/SKILL.md — the runtime's
   *    BUILT-IN skills directory. A live engine turn's thinking explicitly
   *    read the vendor copy ("有一个 weather skill 可用，位于
   *    vendor\openclaw-runtime\win-x64\skills\weather\SKILL.md"), so annotating
   *    only the canonical copy leaves the model reading an un-annotated file.
   *
   * OpenClaw gives its built-in copy precedence over workspace-discovered skills.
   * The runtime copy must therefore receive the bundled LobsterAI content,
   * otherwise the UI shows the updated skill while turns execute the stale
   * OpenClaw copy. A runtime rebuild may overwrite it; the next config sync
   * restores it idempotently.
   */
  private syncWeatherSkillManagedSection(): string | undefined {
    const bundledCandidates = app.isPackaged === true
      ? [
          path.join(process.resourcesPath, 'SKILLs', 'weather', 'SKILL.md'),
          path.join(app.getAppPath(), 'SKILLs', 'weather', 'SKILL.md'),
        ]
      : [
          path.join(app.getAppPath(), 'SKILLs', 'weather', 'SKILL.md'),
          path.join(process.cwd(), 'SKILLs', 'weather', 'SKILL.md'),
        ];
    const bundledPath = bundledCandidates.find(candidate => fs.existsSync(candidate));
    let bundledContent: string | undefined;
    if (bundledPath) {
      try {
        bundledContent = fs.readFileSync(bundledPath, 'utf8').trimEnd();
      } catch (error) {
        console.warn('[OpenClawConfigSync] Failed to read bundled weather skill:', error);
      }
    }

    const targets: Array<{ skillMdPath: string; baseContent?: string }> = [
      { skillMdPath: path.join(app.getPath('userData'), 'SKILLs', 'weather', 'SKILL.md') },
    ];
    const runtimeRoots =
      app.isPackaged === true
        ? [path.join(process.resourcesPath, 'cfmind')]
        : [
            path.join(app.getAppPath(), 'vendor', 'openclaw-runtime', 'current'),
            path.join(process.cwd(), 'vendor', 'openclaw-runtime', 'current'),
          ];
    for (const runtimeRoot of runtimeRoots) {
      targets.push({
        skillMdPath: path.join(runtimeRoot, 'skills', 'weather', 'SKILL.md'),
        baseContent: bundledContent,
      });
    }

    const warnings: string[] = [];
    for (const target of targets) {
      const warning = this.annotateWeatherSkillFile(target.skillMdPath, target.baseContent);
      if (warning) warnings.push(warning);
    }
    return warnings.length > 0 ? warnings.join('; ') : undefined;
  }

  private annotateWeatherSkillFile(
    skillMdPath: string,
    bundledContent?: string,
  ): string | undefined {
    const marker = '<!-- LobsterAI managed skill section: do not edit below this line -->';
    try {
      // 11-12(§5.7 真冲突防御):加密技能不接受管理段注入——本函数整读整写已部署
      // SKILL.md,密文被当 utf8 乱码解析后重写会摧毁 GCM 封装。写前魔数嗅探,
      // 命中即跳过 + 告警(fail-loud;灰度口径本就排除 weather 类技能,这是纵深防御)。
      if (isEncryptedSkillFileSync(skillMdPath)) {
        console.warn('[OpenClawConfigSync] weather skill is encrypted; skipping managed-section sync:', skillMdPath);
        return;
      }
      let existingContent: string;
      try {
        existingContent = fs.readFileSync(skillMdPath, 'utf8');
      } catch {
        // Weather skill not installed at this location — nothing to annotate.
        return;
      }
      const markerIdx = existingContent.indexOf(marker);
      const storeContent = bundledContent ?? (
        markerIdx >= 0 ? existingContent.slice(0, markerIdx).trimEnd() : existingContent.trimEnd()
      );
      if (!isCityClarifyGateEnabled()) {
        // Gate OFF (product decision 2026-09-15): weather handling is handed
        // entirely to the engine — strip our injected discipline instead of
        // appending it, so the skill file returns to its store state. Without
        // this the previously injected section would linger in deployed
        // copies after the switch is flipped off.
        if (markerIdx < 0 && bundledContent === undefined) return;
        const stripped = `${storeContent}\n`;
        if (existingContent === stripped) return;
        this.atomicWriteFile(skillMdPath, stripped);
        console.log('[OpenClawConfigSync] weather skill managed section removed:', skillMdPath);
        return;
      }
      const nextContent = `${storeContent}\n\n${marker}\n\n${MANAGED_WEATHER_TOOL_POLICY_PROMPT}\n`;
      if (existingContent === nextContent) return;
      this.atomicWriteFile(skillMdPath, nextContent);
      console.log('[OpenClawConfigSync] weather skill managed section updated:', skillMdPath);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn('[OpenClawConfigSync] Failed to sync weather skill managed section:', skillMdPath, msg);
      return msg;
    }
  }

  /**
   * Build keyed `agents.entries` for openclaw.json. Ownership is explicit;
   * legacy default markers must not be sent back after runtime migration.
   *
   * Each agent retains its workspace under the OpenClaw state directory.
   * Explicit paths keep the main workspace independent of entry ordering.
   *
   * Per-agent `identity` (name, emoji) is set from the agent database so
   * OpenClaw picks it up natively.
   */
  private buildAgentsConfig(
    defaultPrimaryModel: string,
    stateDir?: string,
    availableProviders?: Record<string, { models: Array<{ id: string }> }>,
    agentsOverride?: Agent[],
  ): { entries: Record<string, Record<string, unknown>> } {
    const agents = agentsOverride ?? this.getAgents?.() ?? [];
    const availableSkills = this.getSkillsList?.() ?? [];
    const defaultSkillKeys = availableSkills.some(skill => skill.id.startsWith(DISTILLED_SKILL_PREFIX))
      ? availableSkills.filter(skill => skill.enabled && !skill.id.startsWith(DISTILLED_SKILL_PREFIX)).map(skill => skill.skillKey)
      : undefined;
    const skillKeyById = new Map(
      availableSkills.map(skill => [
        skill.id,
        skill.skillKey,
      ]),
    );
    const resolveSkillKey = (skillId: string): string => skillKeyById.get(skillId) ?? skillId;
    const mainAgent = agents.find(agent => agent.id === AgentId.Main);
    // v2026.8.x schema rejects agents.*.cwd; older runtimes accept it.
    const omitCwd = this.usesOpenClaw831ConfigSchema();
    const workspace = stateDir ? getMainAgentWorkspacePath(stateDir) : undefined;

    const list: Array<Record<string, unknown>> = [
      mainAgent
        ? buildAgentEntry(mainAgent, defaultPrimaryModel, {
            availableProviders,
            omitCwd,
            workspace,
            resolveSkillKey,
            defaultSkillKeys,
          })
        : {
            id: AgentId.Main,
            ...(defaultSkillKeys ? { skills: defaultSkillKeys } : {}),
            ...(workspace ? { workspace } : {}),
            identity: {
              name: DefaultAgentProfile.Name,
            },
            model: {
              primary: defaultPrimaryModel,
            },
          },
      ...buildManagedAgentEntries({
        agents,
        fallbackPrimaryModel: defaultPrimaryModel,
        stateDir,
        availableProviders,
        omitCwd,
        resolveSkillKey,
        defaultSkillKeys,
      }),
    ];

    return { entries: Object.fromEntries(list.map(({ id, ...entry }) => [String(id), entry])) };
  }

  /**
   * Build the `bindings` config array for openclaw.json.
   *
   * Each IM platform can be independently bound to a different agent via
   * `IMSettings.platformAgentBindings`. Account-specific main bindings must
   * also override a platform binding to a custom agent.
   */
  private buildBindings(): { bindings?: Array<Record<string, unknown>> } {
    const imSettings = this.getIMSettings?.();
    const platformBindings = imSettings?.platformAgentBindings;
    if (!platformBindings || Object.keys(platformBindings).length === 0) return {};

    const agents = this.getAgents?.() ?? [];

    const bindings: Array<Record<string, unknown>> = [];

    // Handle per-instance bindings for multi-instance platforms
    const multiInstanceChannels: Record<string, { channel: string; getInstances: () => Array<{ instanceId: string; enabled: boolean; appKey?: string; account?: string; nimToken?: string }> }> = {
      dingtalk: { channel: DINGTALK_OPENCLAW_CHANNEL, getInstances: () => this.getDingTalkInstances() },
      feishu: { channel: 'feishu', getInstances: () => this.getFeishuInstances() },
      qq: { channel: 'qqbot', getInstances: () => this.getQQInstances() },
      nim: { channel: 'nim', getInstances: () => this.getNimInstances() },
      wecom: { channel: 'wecom', getInstances: () => this.getWecomInstances() },
      telegram: { channel: 'telegram', getInstances: () => this.getTelegramInstances() },
      discord: { channel: 'discord', getInstances: () => this.getDiscordInstances() },
      popo: { channel: 'moltbot-popo', getInstances: () => this.getPopoInstances() },
    };

    for (const [platform, { channel, getInstances }] of Object.entries(multiInstanceChannels)) {
      try {
        const instances = getInstances();
        for (const inst of instances) {
          if (!inst.enabled) continue;
          // Check for per-instance binding: `platform:instanceId`
          const bindingKey = `${platform}:${inst.instanceId}`;
          const agentId = platformBindings[bindingKey];
          if (!agentId) continue;
          const targetAgent = agents.find(a => a.id === agentId && a.enabled);
          if (agentId !== AgentId.Main && !targetAgent) continue;
          const accountId = platform === 'nim'
            ? deriveNimAccountId(inst as NimInstanceConfig)
            : inst.instanceId.slice(0, 8);
          if (!accountId) continue;
          bindings.push({ agentId, match: { channel, accountId } });
        }
        // Also check legacy platform-level binding
        const platformAgentId = platformBindings[platform];
        if (platformAgentId && platformAgentId !== 'main') {
          const targetAgent = agents.find(a => a.id === platformAgentId && a.enabled);
          if (targetAgent && instances.some(i => i.enabled)) {
            bindings.push({
              agentId: platformAgentId,
              match: { channel, accountId: OPENCLAW_BINDING_ANY_ACCOUNT_ID },
            });
          }
        }
      } catch {
        // Skip platforms that fail to load config
      }
    }

    // Handle single-instance platforms
    const singleInstanceChannels: Array<{
      getter: () => { enabled: boolean } | null;
      channel: string;
      platform: string;
    }> = [
      { getter: () => this.getNeteaseBeeChanConfig(), channel: 'netease-bee', platform: 'netease-bee' },
      { getter: () => this.getWeixinConfig(), channel: 'openclaw-weixin', platform: 'weixin' },
    ];

    for (const { getter, channel, platform } of singleInstanceChannels) {
      const agentId = platformBindings[platform];
      if (!agentId || agentId === 'main') continue;

      const targetAgent = agents.find(a => a.id === agentId && a.enabled);
      if (!targetAgent) continue;

      try {
        const cfg = getter();
        if (cfg?.enabled) {
          bindings.push({
            agentId,
            match: { channel, accountId: OPENCLAW_BINDING_ANY_ACCOUNT_ID },
          });
        }
      } catch {
        // Skip channels that fail to load config
      }
    }

    return bindings.length > 0 ? { bindings } : {};
  }

  /**
   * Sync workspace files (SOUL.md, IDENTITY.md, AGENTS.md) for each non-main agent.
   * The main agent's workspace is synced by `syncAgentsMd`. Non-main agents
   * get their own workspace directories under the openclaw state directory.
   */
  private syncPerAgentWorkspaces(
    mainWorkspaceDir: string,
    coworkConfig: CoworkConfig,
    includeDingTalkPolicies = false,
  ): void {
    const agents = this.getAgents?.() ?? [];
    // Use the openclaw state directory as base, matching OpenClaw's own fallback
    // logic: {STATE_DIR}/workspace-{agentId}/
    const stateDir = this.engineManager.getStateDir();
    try {
      if (repairHeartbeatFile(mainWorkspaceDir)) {
        console.log('[OpenClawConfigSync] Repaired legacy HEARTBEAT.md in main workspace');
      }
    } catch (error) {
      console.warn(
        '[OpenClawConfigSync] Failed to repair HEARTBEAT.md in main workspace:',
        error instanceof Error ? error.message : String(error),
      );
    }

    for (const agent of agents) {
      if (agent.id === 'main' || !agent.enabled) continue;

      const agentWorkspace = path.join(stateDir, `workspace-${agent.id}`);
      try {
        ensureDir(agentWorkspace);

        if (repairHeartbeatFile(agentWorkspace)) {
          console.log(`[OpenClawConfigSync] Repaired legacy HEARTBEAT.md for agent ${agent.id}`);
        }

        // Sync SOUL.md — agent's system prompt
        const soulPath = path.join(agentWorkspace, 'SOUL.md');
        const soulContent = (agent.systemPrompt || '').trim();
        this.syncFileIfChanged(soulPath, soulContent ? `${soulContent}\n` : '');

        // Sync IDENTITY.md — agent's identity description
        const identityPath = path.join(agentWorkspace, 'IDENTITY.md');
        const identityContent = (agent.identity || '').trim();
        this.syncFileIfChanged(identityPath, identityContent ? `${identityContent}\n` : '');

        // The Agent persona already lives in SOUL.md/IDENTITY.md. Keep the
        // shared product Core Prompt and managed policies in AGENTS.md.
        this.syncAgentsMd(agentWorkspace, {
          ...coworkConfig,
          systemPrompt: coworkConfig.systemPrompt,
        }, includeDingTalkPolicies, agent.skillIds ?? []);

        // Ensure memory directory exists
        const memoryDir = path.join(agentWorkspace, 'memory');
        ensureDir(memoryDir);

        // Ensure MEMORY.md exists
        const memoryPath = path.join(agentWorkspace, 'MEMORY.md');
        if (!fs.existsSync(memoryPath)) {
          fs.writeFileSync(memoryPath, '', 'utf8');
        }
      } catch (error) {
        console.warn(
          `[OpenClawConfigSync] Failed to sync workspace for agent ${agent.id}:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }

  /** Write a file only if its content has changed. */
  private syncFileIfChanged(filePath: string, content: string): void {
    try {
      const existing = fs.readFileSync(filePath, 'utf8');
      if (existing === content) return;
    } catch {
      // File doesn't exist yet
    }
    if (content) {
      this.atomicWriteFile(filePath, content);
    } else {
      // Empty content — create empty file if it doesn't exist
      if (!fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, '', 'utf8');
      }
    }
  }

  /**
   * Atomic file write via tmp + rename, consistent with openclaw.json writes.
   *
   * Retries on Windows EPERM/EBUSY: the gateway may briefly hold the target
   * open (e.g. openclaw.json) so tmp→target rename fails. Previously this
   * dropped the update — the login→config-sync→restart chain broke (gateway
   * left ready-but-not-running until manual reconnect). sync() is fully
   * synchronous, so the retry delay uses a blocking wait; accepted because
   * this path is rare and the lock window is a few hundred ms.
   */
  private atomicWriteFile(filePath: string, content: string): void {
    const tmpPath = `${filePath}.tmp-${Date.now()}`;
    fs.writeFileSync(tmpPath, content, 'utf8');
    const MAX_ATTEMPTS = 4;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === 'EPERM' || code === 'EBUSY') {
          const waitMs = 150 * (attempt + 1);
          const buf = new Int32Array(new SharedArrayBuffer(4));
          Atomics.wait(buf, 0, 0, waitMs);
          continue;
        }
        throw error;
      }
    }
    fs.renameSync(tmpPath, filePath);
  }

  /**
   * Write a minimal openclaw.json that lets the gateway start without any
   * model/provider configured.  The full config will be synced once the
   * user sets up a model in the UI.
   */
  private writeMinimalConfig(configPath: string, _reason: string): OpenClawConfigSyncResult {
    const baseMinimalConfig: Record<string, unknown> = {
      gateway: {
        mode: 'local',
      },
      skills: {
        load: {
          watch: true,
          allowSymlinkTargets: [path.join(app.getPath('userData'), 'SKILLs')],
        },
        // 与全量同步一致：最小化配置同样会让引擎按默认上限丢技能。
        limits: { ...MANAGED_SKILL_LOAD_LIMITS },
        workshop: {
          allowSymlinkTargetWrites: true,
          // 与全量同步保持一致：最小化配置也不能留给引擎 auto 默认值（那等于自动应用提案）。
          autonomous: {
            mode: this.getCoworkConfig().skillWorkshopAutonomousEnabled
              ? SKILL_WORKSHOP_AUTONOMOUS_ENABLED_MODE
              : SKILL_WORKSHOP_AUTONOMOUS_DISABLED_MODE,
            // 与全量同步同一口径：扫描周期是「扫不扫」的**唯一**开关，漏发就是永不扫描
            // （详见上面全量同步那处的说明）。关闸时显式发 0。
            historyScanIntervalDays: this.getCoworkConfig().skillWorkshopAutonomousEnabled
              ? this.getCoworkConfig().skillWorkshopScanIntervalDays
              : 0,
          },
        },
      },
      // Don't enable plugins in minimal config — plugin loading via jiti happens
      // synchronously BEFORE the HTTP server binds, and can block gateway startup
      // for minutes on a fresh install.  Plugins will be enabled when the user
      // configures an API model and a full config sync runs.
    };

    let currentContent = '';
    try {
      currentContent = fs.readFileSync(configPath, 'utf8');
    } catch {
      currentContent = '';
    }

    // Build the config to write: start from the base minimal config, then
    // selectively preserve non-provider sections from the existing file.
    // Critically, we do NOT preserve existing.models — it may contain
    // ${LOBSTER_APIKEY_X} placeholders for providers that are no longer
    // configured, causing the gateway to fail to start because those env
    // vars are no longer injected.
    let mergedConfig: Record<string, unknown> = { ...baseMinimalConfig };
    if (currentContent) {
      try {
        const existing = JSON.parse(currentContent);
        // Preserve IM channel plugin entries — these reference their own env
        // vars (${LOBSTER_TG_BOT_TOKEN} etc.) that are still injected when
        // the corresponding IM channels remain enabled. Plugin-index-managed
        // keys (`installs`) are filtered out — see omitPluginIndexManagedKeys.
        if (existing.plugins) {
          mergedConfig.plugins = omitPluginIndexManagedKeys(existing.plugins);
        }
        // Preserve non-default gateway settings (e.g. custom port).
        if (existing.gateway && existing.gateway.mode !== 'local') {
          mergedConfig.gateway = existing.gateway;
        }
        // Preserve the agent model wiring. A logged-out (or otherwise
        // degraded) sync resolves no API model and lands here, but that is not
        // a fresh install: the file already holds a managed config. Dropping
        // `agents` leaves agents.defaults.model empty, and a gateway restarted
        // inside that window resolves no configured model and silently falls
        // back to its built-in OpenAI default (openai/gpt-5.6-sol) — a model
        // this deployment cannot serve. `agents` carries no ${VAR}
        // placeholders, so it is safe to keep.
        if (existing.agents) {
          mergedConfig.agents = existing.agents;
          console.log(
            '[OpenClawConfigSync] minimal config: preserved existing agents section (model wiring kept across a model-less sync)',
          );
        }
        // Preserve the IM channels section (dingtalk/weixin accounts with their
        // ${LOBSTER_*} credential placeholders). Channel accounts are app-local
        // IM config — they do not depend on the server login, and their env vars
        // stay injected (same rationale as the plugins preservation above).
        // 2026-11-09 incident: dropping `channels` on logout left the gateway
        // with no dingtalk account after the post-logout restart, and every
        // cron delivery failed with "Invalid DingtalkConfig: clientId is
        // required" until a full re-sync + gateway restart happened to line up.
        if (existing.channels) {
          mergedConfig.channels = existing.channels;
          console.log(
            '[OpenClawConfigSync] minimal config: preserved existing channels section (IM accounts kept across a model-less sync)',
          );
        }
        // existing.models is intentionally NOT preserved — it references
        // ${LOBSTER_APIKEY_*} env vars that may no longer be set.
      } catch {
        // Malformed JSON — overwrite with base minimal config.
      }
    }

    const agentDefaults = asConfigRecord(asConfigRecord(mergedConfig.agents)?.defaults);
    // Recover a previously generated invalid model policy even while provider
    // credentials are unavailable; startup migration still validates this config.
    // Do not mark fresh, not-yet-configured installations as already migrated.
    if (asConfigRecord(agentDefaults?.modelPolicy)) {
      mergedConfig = withManagedOpenClawModelPolicy(mergedConfig, mergedConfig);
    }

    const nextContent = `${JSON.stringify(mergedConfig, null, 2)}\n`;

    // Preserve migration semantics while ignoring write provenance.
    const unchanged = (() => {
      if (!currentContent) return false;
      try {
        const cur = withoutOpenClawWriteMetadata(JSON.parse(currentContent));
        const nxt = withoutOpenClawWriteMetadata(JSON.parse(nextContent));
        return isDeepStrictEqual(cur, nxt);
      } catch {
        return currentContent === nextContent;
      }
    })();
    if (unchanged) {
      return { ok: true, changed: false, configPath };
    }

    try {
      ensureDir(path.dirname(configPath));
      const stampedContent = `${JSON.stringify(this.stampConfigMeta(mergedConfig), null, 2)}\n`;
      this.atomicWriteFile(configPath, stampedContent);
      // 【2026-12-08】最小化配置同样从磁盘读回留痕：它走的是另一条合并路径
      // （只带基础字段再拼回旧的插件/渠道段），与全量同步分开核对。
      logSkillLoadDiagConfig(configPath, 'minimal-sync');
      return { ok: true, changed: true, configPath };
    } catch (error) {
      return {
        ok: false,
        changed: false,
        configPath,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
