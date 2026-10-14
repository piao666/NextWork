import { app } from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { APP_ID, APP_NAME, APP_PROFILE, PRODUCT_NAME } from '../appConstants';
import {
  getAppBackendBaseUrl,
  getServerApiBaseUrl,
  isEnterpriseAuthTestMode,
  isTestModeEnabled,
} from '../libs/endpoints';
import type {
  CoworkSessionDiagnosticsArtifactEntry,
  CoworkSessionDiagnosticsEvidenceCollection,
} from './types';

/**
 * 运行环境证据：这个包是**哪个身份的进程、把请求打到了哪些域名**。
 *
 * 为什么必须随包走（2026-10-13 现场）：会话里只有一句「模型凭证未同步成功」，
 * 而真因在会话之外 —— test 包（NextWork Test / userData NextWorkTest）的渲染进程
 * 把 `enterprise/logo` 打到了生产域名 nextclaw-server.maas.com.cn，401 → 强制登出
 * → 主进程凭证清空 → 定时任务没有 key。整条链路只能靠从日志里反推「主进程用 test、
 * 渲染进程用 prod」两套口径打架，绕了十几轮。环境证据把这件事变成一次 grep：
 * `environment.json` 里 profile / endpoints 两段直接对比，谁的身份、打哪个域名一目了然。
 *
 * 与环境变量一样，**只收白名单**：token / apiKey / 代理口令都可能出现在进程环境里，
 * 黑名单漏一个就是一个外泄面。下面的 ENV_KEYS 是唯一入口，新增要走这里显式加。
 *
 * 2026-10-14 追加 `engine` 与 `effectiveTimeouts` 两段（紧跟下面那组 helper）。起因是
 * 「模型响应超时」的线上包：appVersion 只到 0.3.3，引擎版本读不到，而同一个 appVersion
 * 配不同引擎对 idle watchdog 的行为完全不同（6.1 一律 120s、8.1 认 provider timeoutSeconds）。
 * 判据只能靠会话外的事实补齐，否则每次都要再问客户要一轮。
 */

/** 允许随包带走的环境变量：全是「决定连哪套后端」的非敏感项。 */
const ENV_KEYS: readonly string[] = [
  'NEXTWORK_API_ENV',
  'NEXTWORK_APP_PROFILE',
  'NEXTWORK_OPENCLAW_BASE_DIR',
  'NODE_ENV',
  'LANG',
  'LC_ALL',
  'TZ',
];

const ARCHIVE_NAME = 'environment.json';

/** 白名单取环境变量（导出给测试断言「不夹带敏感变量」）。 */
export const readEnvironmentVariables = (): Record<string, string> => {
  const picked: Record<string, string> = {};
  for (const key of ENV_KEYS) {
    const value = process.env[key];
    if (typeof value === 'string' && value.length > 0) picked[key] = value;
  }
  return picked;
};

/**
 * 端点判定的当前结果。调用的是**主进程**那套解析（libs/endpoints.ts），所以这里
 * 反映的是主进程的口径；渲染进程有自己的那份（renderer/services/endpoints.ts），
 * 它的一致性靠 `[Endpoints]` 日志核对 —— 两边曾经不一致，那次就是这么查出来的。
 */
const readEndpoints = (): Record<string, unknown> => {
  const endpoints: Record<string, unknown> = {};
  const probes: Array<[string, () => unknown]> = [
    ['isTestMode', () => isTestModeEnabled()],
    ['isEnterpriseAuthTestMode', () => isEnterpriseAuthTestMode()],
    ['appBackendBaseUrl', () => getAppBackendBaseUrl()],
    ['serverApiBaseUrl', () => getServerApiBaseUrl()],
  ];

  for (const [name, probe] of probes) {
    try {
      endpoints[name] = probe();
    } catch (error) {
      endpoints[name] = `<failed: ${error instanceof Error ? error.message : 'unknown'}>`;
    }
  }
  return endpoints;
};

/**
 * 引擎身份与「这一轮真正生效的 idle watchdog」推导（2026-10-14 线上故障驱动）。
 *
 * 现场只有一句「模型响应超时」。要判它是「引擎 idle watchdog 按 120s 掐断」还是
 * 「provider 真的挂了」，第一步就得知道**现场那台跑的是哪个引擎**，以及
 * `models.providers.<id>.timeoutSeconds` 这条覆盖链路在不在 —— 它在 2026.8.1 才有，
 * 老引擎（0.3.x 线里的 6.1 源码）配了也不认，一律按云端默认 120s 掐。
 * 上一轮诊断包里只有 appVersion（0.3.3），引擎版本完全读不到，只能反过来再问客户
 * 要一轮 —— 这个字段就是用来消灭那一轮的。
 */

/** 允许随包带走的引擎配置文件：只有这两个，不含任何凭证。 */
const ENGINE_IDENTITY_FILES = ['build-info.json', 'runtime-build-info.json'] as const;

/** 读一个 JSON 文件；任何失败都返回 null —— 辅助证据读不到不该让整包导出失败。 */
const readJsonFile = (filePath: string | null | undefined): Record<string, unknown> | null => {
  if (!filePath) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const readString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** 引擎运行时根目录里的 build-info（先找不带前缀的，再找带前缀的）。 */
const readEngineIdentity = (runtimeRoot: string | null | undefined): Record<string, unknown> => {
  if (!runtimeRoot) {
    // 拿不到根目录要如实写出来：读不到和没去读在排障时是两件事。
    return { runtimeRoot: null, available: false, reason: 'runtime root unresolved' };
  }
  let buildInfo: Record<string, unknown> | null = null;
  let source: string | null = null;
  for (const name of ENGINE_IDENTITY_FILES) {
    const candidate = path.join(runtimeRoot, name);
    const parsed = readJsonFile(candidate);
    if (parsed) {
      buildInfo = parsed;
      source = name;
      break;
    }
  }
  const rootPackage = readJsonFile(path.join(runtimeRoot, 'package.json'));
  return {
    runtimeRoot,
    available: true,
    // 版本三处回落：build-info → 引擎包自身 → 读不到。
    version: readString(buildInfo?.version) ?? readString(rootPackage?.version),
    commit: readString(buildInfo?.commit),
    builtAt: readString(buildInfo?.builtAt),
    buildId: readString(buildInfo?.buildId),
    source,
  };
};

/** `models.providers.<id>.timeoutSeconds` 覆盖 idle watchdog 这条链路的最早引擎版本。 */
const ENGINE_PROVIDER_TIMEOUT_SINCE = '2026.8.1';
/** 引擎源码里的档位（llm-idle-timeout.ts），只有云端默认与我们有关。 */
const CLOUD_DEFAULT_IDLE_TIMEOUT_SECONDS = 120;
const SELF_HOSTED_IDLE_TIMEOUT_SECONDS = 300;
const SELF_HOSTED_PROVIDER_PREFIXES = ['ollama', 'lmstudio', 'vllm', 'sglang', 'llama-cpp'];

const parseVersionParts = (version: string): number[] =>
  version.split(/[.\-+]/).map(part => Number.parseInt(part, 10)).filter(Number.isFinite);

/** `version >= floor`（段位比较，段数不等时缺位按 0）。版本读不到时返回 false。 */
const isVersionAtLeast = (version: string | null, floor: string): boolean => {
  if (!version) return false;
  const left = parseVersionParts(version);
  const right = parseVersionParts(floor);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
};

/**
 * 推导「这一轮真正生效的 idle watchdog 秒数」。
 *
 * **为什么不直接读引擎的运行期变量：它不存在。** idle timeout 是
 * `resolveLlmIdleTimeoutMs` 每次 run 现算的（依赖 provider 是否 self-hosted、是不是
 * cron 轮次、`model.requestTimeoutMs`、以及 run/agent timeout 取 min），引擎自己打的
 * 那行 `[llm-idle-timeout] <provider>/<model> produced no reply ... retrying same model`
 * **不带数值**。所以能带走的只有「推导所需的输入 + 推导结果」，且必须标明这是推导值。
 *
 * 判据式（openclaw/src/agents/embedded-agent-runner/run/llm-idle-timeout.ts:272-290）：
 *   provider.timeoutSeconds > 0 且引擎认这条链路 → min(timeoutSeconds, agentTimeout)
 *   self-hosted provider                        → 300
 *   本地 baseUrl（loopback/私网/.local）          → 0（watchdog 直接关闭）
 *   其余（云端默认）                             → 120
 *
 * 两处保守假设（写在 notes 里，读包人要看得见）：
 *   1. 按**普通轮**推导。cron 轮次另有一档 60s 上限，只看这里会高估；
 *   2. 只看 provider 与 agent timeout 取 min。若某次 run 传了更短的显式 runTimeout，
 *      真实值会更小 —— 目前 adapter 不传，故不纳入。
 */
const deriveEffectiveTimeouts = (
  configPath: string | null | undefined,
  engineVersion: string | null,
): Record<string, unknown> => {
  const cfg = readJsonFile(configPath);
  if (!cfg) {
    return {
      confidence: 'derived',
      available: false,
      reason: configPath ? 'engine config unreadable' : 'engine config path unresolved',
      notes: ['推导输入缺失，无法判断生效值。'],
    };
  }

  const agentTimeoutSeconds = cfg.agents && typeof cfg.agents === 'object'
    ? (cfg.agents as Record<string, unknown>).defaults
      && typeof (cfg.agents as Record<string, unknown>).defaults === 'object'
      ? ((cfg.agents as Record<string, unknown>).defaults as Record<string, unknown>).timeoutSeconds
      : undefined
    : undefined;
  const agentSeconds = typeof agentTimeoutSeconds === 'number' && Number.isFinite(agentTimeoutSeconds)
    && agentTimeoutSeconds > 0
    ? agentTimeoutSeconds
    : null;

  const providers = cfg.models && typeof cfg.models === 'object'
    ? ((cfg.models as Record<string, unknown>).providers as Record<string, unknown> | undefined)
    : undefined;

  const providerTimeoutSupported = isVersionAtLeast(engineVersion, ENGINE_PROVIDER_TIMEOUT_SINCE);

  const rows: Record<string, unknown> = {};
  for (const [providerId, value] of Object.entries(providers ?? {})) {
    if (!value || typeof value !== 'object') continue;
    const providerConfig = value as Record<string, unknown>;
    const timeoutSeconds = typeof providerConfig.timeoutSeconds === 'number'
      && Number.isFinite(providerConfig.timeoutSeconds)
      && providerConfig.timeoutSeconds > 0
      ? providerConfig.timeoutSeconds
      : null;

    const normalizedId = providerId.trim().toLowerCase();
    const looksSelfHosted = SELF_HOSTED_PROVIDER_PREFIXES.some(
      prefix => normalizedId === prefix || normalizedId.startsWith(`${prefix}-`),
    );

    let idleWatchdogSeconds: number;
    let basis: string;
    if (timeoutSeconds !== null && providerTimeoutSupported) {
      idleWatchdogSeconds = agentSeconds !== null
        ? Math.min(timeoutSeconds, agentSeconds)
        : timeoutSeconds;
      basis = 'models.providers.<id>.timeoutSeconds (capped by agents.defaults.timeoutSeconds)';
    } else if (timeoutSeconds !== null) {
      // 配了但引擎不认 —— 这正是老引擎上「配了 600 依然 120s 掐断」的形态。
      idleWatchdogSeconds = CLOUD_DEFAULT_IDLE_TIMEOUT_SECONDS;
      basis = `configured ${timeoutSeconds}s ignored: engine < ${ENGINE_PROVIDER_TIMEOUT_SINCE} does not honor provider timeoutSeconds`;
    } else if (looksSelfHosted) {
      idleWatchdogSeconds = SELF_HOSTED_IDLE_TIMEOUT_SECONDS;
      basis = 'self-hosted provider class default';
    } else {
      idleWatchdogSeconds = CLOUD_DEFAULT_IDLE_TIMEOUT_SECONDS;
      basis = 'cloud provider class default';
    }

    rows[providerId] = {
      timeoutSeconds,
      idleWatchdogSeconds,
      basis,
    };
  }

  return {
    confidence: 'derived',
    available: true,
    agentTimeoutSeconds: agentSeconds,
    providerTimeoutSupported,
    providerTimeoutSupportedSince: ENGINE_PROVIDER_TIMEOUT_SINCE,
    providers: rows,
    notes: [
      '推导值，不是引擎吐出的运行时变量：引擎的 idle 日志行不带数值。',
      '按普通轮推导；cron 轮次另有 60s 上限，读 cron 会话时别照这个数。',
      '硬判据仍是 messages.jsonl 里「最后一条 tool_result → 报错」的实测间隔。',
    ],
  };
};

export function collectEnvironmentEvidence(
  engineInput?: { runtimeRoot?: string | null; configPath?: string | null },
): CoworkSessionDiagnosticsEvidenceCollection {
  const entries: CoworkSessionDiagnosticsArtifactEntry[] = [];

  try {
    const engine = readEngineIdentity(engineInput?.runtimeRoot);
    const payload = {
      capturedAt: new Date().toISOString(),
      profile: {
        appProfile: APP_PROFILE,
        appName: APP_NAME,
        productName: PRODUCT_NAME,
        appId: APP_ID,
      },
      runtime: {
        platform: process.platform,
        arch: process.arch,
        osRelease: os.release(),
        appVersion: app.getVersion(),
        isPackaged: app.isPackaged,
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
      },
      // 引擎身份 + 生效超时推导：appVersion 完全反映不了引擎行为差异。
      engine,
      effectiveTimeouts: deriveEffectiveTimeouts(
        engineInput?.configPath,
        readString(engine.version),
      ),
      paths: {
        userData: app.getPath('userData'),
        execPath: process.execPath,
        resourcesPath: process.resourcesPath,
        logs: app.getPath('logs'),
      },
      env: readEnvironmentVariables(),
      endpoints: readEndpoints(),
    };

    const content = `${JSON.stringify(payload, null, 2)}\n`;
    entries.push({ archiveName: ARCHIVE_NAME, content });
    return {
      entries,
      sections: [{
        name: 'environment',
        status: 'ok',
        rows: 1,
        bytes: Buffer.byteLength(content, 'utf8'),
      }],
    };
  } catch (error) {
    // 环境证据是**辅助**信息：采不到不该让整个导出失败，但必须在 manifest 里
    // 留一条 failed，否则「没采集到」和「没去采集」读起来一模一样。
    return {
      entries,
      sections: [{
        name: 'environment',
        status: 'failed',
        reason: error instanceof Error ? error.message : 'environment evidence collection failed',
      }],
    };
  }
}