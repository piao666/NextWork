import { type ChildProcess } from 'child_process';
import crypto from 'crypto';
import { app } from 'electron';
import { EventEmitter } from 'events';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

import { NEXTWORK_RUNTIME_IDENTITY_ENV } from '../../shared/branding/identityPrompt';
import {
  OpenClawEngineErrorCode,
  OpenClawEnginePhase,
  OpenClawEngineWarningCode,
  OpenClawGatewayFailureKind,
  type OpenClawGatewayFailureSnapshot,
} from '../../shared/openclawEngine/constants';
import { OPENCLAW_ENGINE_HOME_DIRNAME } from '../../shared/openclawEngineHome';
import type { NextworkAppProfile } from '../../shared/runtimeEnvironment';
import { APP_PROFILE } from '../appConstants';
import { configureGatewayConnectionDiagnostics } from './agentEngine/gatewayConnectionDiagnostics';
import { appendSkillNodeLibsToEnv, ensureElectronNodeShim, getElectronNodeRuntimePath, getSkillsRoot } from './coworkUtil';
import { writeSkillDecryptKeyfile } from '../skills/skillCrypto';
import { sweepSkillExecCache } from '../skills/skillExecCache';
import { injectDwsBinDirToPath, injectDwsGuardIdentityToEnv } from './dingtalkDwsInstall';
import {
  formatGatewayLogDateKey,
  type GatewayLogEntry,
  getGatewayLogPath,
  getRecentGatewayLogEntries,
  pruneGatewayLogs,
} from './gatewayLogRotation';
import { recoverInstallerResourcesFromTar } from './installerResourceRecovery';
import { mergeNoProxyValue } from './noProxyEnv';
import { getCodexHomeDir } from './openaiCodexAuth';
import { migrateLegacyCronStorageWithDoctor } from './openclawCronLegacyMigration';
import {
  cleanupStaleGatewayLocks,
  GatewayLockCleanupAction,
  type GatewayLockCleanupResult,
} from './openclawGatewayLock';
import {
  isOwnGatewayCommandLine,
  isProcessAlive,
  killProcessTree,
  readProcessCommandLine,
  readProcessParentPid,
  spawnOpenClawGatewayProcess,
  stopOpenClawGatewayProcess,
} from './openclawGatewayProcess';
import {
  describeOpenClawGatewayStall,
  parseOpenClawGatewayStall,
  parseOpenClawGatewayStruggle,
} from './openclawGatewayStall';
import { migrateOpenClaw6xAgentDatabasesTo81Home } from './openclawHomeAgentDbMigration';
import { adoptLegacyOpenClawHome } from './openclawLegacyHomeAdoption';
import { cleanupStaleThirdPartyPluginsFromBundledDir, ensureThirdPartyPluginPeerLinks, healBrokenThirdPartyExtensionDirs, healThirdPartyPluginSdkSubpaths, listLocalOpenClawExtensionIds,syncLocalOpenClawExtensionsIntoRuntime } from './openclawLocalExtensions';
import { migrateAllFtsOnlyMemoryIndexes } from './openclawMemoryIndexMigration';
import { migrateLegacySessionStorageWithDoctor } from './openclawSessionLegacyMigration';
import { ensureOpenClawWorkerShims } from './openclawWorkerShims';
import { appendPythonRuntimeToEnv } from './pythonRuntime';
import { sanitizeTextForLog } from './sanitizeForLog';
import {
  accumulateSkillLoadDiagLine,
  createSkillLoadDiagAccumulator,
  SKILL_LOAD_DIAG_TAG,
  SKILL_LOAD_DIAG_TICK_MS,
  takeSkillLoadDiagSummary,
} from './skillLoadDiagnostics';

const gwDiagTs = (): string => {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const tz = d.getTimezoneOffset();
  const sign = tz <= 0 ? '+' : '-';
  const abs = Math.abs(tz);
  return `[GW-RESTART-DIAG] ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`;
};
import { isSystemProxyEnabled, resolveSystemProxyUrlForTargets, setActiveSystemProxyUrl } from './systemProxy';

type GatewayProcess = ChildProcess;

const DEFAULT_OPENCLAW_VERSION = '2026.2.23';
const GATEWAY_PORT_SCAN_LIMIT = 80;

/**
 * 网关端口**按 app profile 分段**（2026-10-26「测试包与正式包要能同时开」）。
 *
 * 分段前四个 profile 的第一候选都是 18789，同机双开时后启动的那个必然抢不到。
 * 但真正伤人的不是抢不到，是**连错了**：`readGatewayPort()` 读的是自己上次写下的
 * 端口，而那个端口可能已经被另一个包占走；`GatewayClient` 又按
 * `this.gatewayPort ?? readGatewayPort()` 直连、**不走可用性探测**，于是扑到别人家
 * 的网关上换回 `gateway token mismatch`，外加一句误导性的
 * `recommendedNextStep: 'update_auth_credentials'`。
 * 现场（2026-10-26 客户机）：正式包在 18789、测试包在 18790，测试包每次发消息都被拒。
 *
 * 段长取「扫描上限 + 1」，让每个 profile 的完整扫描区间
 * `[DEFAULT_GATEWAY_PORT, DEFAULT_GATEWAY_PORT + GATEWAY_PORT_SCAN_LIMIT]`
 * 首尾相接且互不重叠。改这里的顺序等于改线上端口，别乱动。
 */
const GATEWAY_PORT_SEGMENT_INDEX: Record<NextworkAppProfile, number> = {
  prod: 0,
  test: 1,
  'dev-prod': 2,
  dev: 3,
};
const GATEWAY_PORT_SEGMENT_SPAN = GATEWAY_PORT_SCAN_LIMIT + 1;
/** prod 段的首个端口 —— 生产一直在用的值，不要改。 */
const GATEWAY_PORT_PROD_SEGMENT_START = 18_789;

/** 某个 profile 的段起点。导出给测试断言「各段互不重叠」。 */
export function gatewayPortSegmentStartForProfile(profile: NextworkAppProfile): number {
  return GATEWAY_PORT_PROD_SEGMENT_START
    + GATEWAY_PORT_SEGMENT_INDEX[profile] * GATEWAY_PORT_SEGMENT_SPAN;
}

const DEFAULT_GATEWAY_PORT = gatewayPortSegmentStartForProfile(APP_PROFILE);
// 2026-11-24（线上 9 连超时案）：300s 一刀切与引擎 plugins.bootstrap 的实测
// 耗时（线上慢盘/filter 驱动机型 ~270s）擦线，缓存稍冷即被误杀，且每次重启
// 都重跑同样的注册表构建，形成「超时→杀→再超时」循环。改为双层判定：
// - GATEWAY_BOOT_STALL_MS：网关连续无 stdout/stderr 输出超过该窗口才判死
//   （进程活着且还在吐 startup trace = 在正常推进，不该杀）；
// - GATEWAY_BOOT_TIMEOUT_MS：保留为总时长硬顶，防真死循环无限等待。
// 两层都命中才超时：正常慢启动（持续有输出）最多等到硬顶，静默卡死在
// stall 窗口内就会被杀掉重试。
const GATEWAY_BOOT_TIMEOUT_MS = 300 * 1000;
const GATEWAY_BOOT_STALL_MS = 90 * 1000;
// 无进展窗口的上限放大倍数：慢机型允许最多 5 个「满 stall 窗口仍在推进」的
// 周期（300s 基线 + 450s 缓冲 = 750s 硬顶）。取值依据：线上 9 连败机器的
// 正常日启动也在 270s 量级；给足 2.5 倍余量而不无限等。
const GATEWAY_BOOT_MAX_TIMEOUT_MS = GATEWAY_BOOT_TIMEOUT_MS + 450 * 1000;
// 2026-12-01（诊断包 d7c4f5da，「生成一个 pdf 周报」空等 7 分钟）：一个**已经在跑**
// 的网关，事件循环被占满时 /healthz 与 /startupz 探针（各 1.5s）必然超时。
// doStartGateway 原先把「探针失败」一律当成「进程还没启动完」：等满
// GATEWAY_BOOT_TIMEOUT_MS 后 SIGTERM 一个健康进程再重启，期间所有 startGateway
// 调用方（发消息、配置热投递）全部挂在同一个 promise 上。
//
// 判据三条同时成立才按 running 处理（见 isGatewayRunningButUnresponsive）：
//  1. 曾经 ready 过；2. 近期仍有 stdout/stderr 输出（活着、在动）；3. 连续探针
//     失败未超过 GATEWAY_PROBE_GRACE_MS —— 这一条是安全阀：阵发性被饿时失败
//     是一轮一轮来的（中间成功过即清零起点），始终豁免；永久卡死但仍在打日志的
//     进程，失败起点停在第一次，窗口耗尽即落回原来的等待/重启路径，不会被无限期
//     认成 running。
//
// 锚点为什么是「失败起点」而不是「上一次成功」：探针只在 startGateway 里跑，
// 空闲时没人探。一个健康的网关跑满 5 分钟后「上次成功」必然过期 —— 那种锚点
// 会让本豁免在最常见的现场（就绪 8 分钟后被饿）完全不生效。
// 窗口取 GATEWAY_BOOT_TIMEOUT_MS 同值：豁免期不超过原路径本来就会等的时长，
// 超过之后与原行为一致。冷启动（从未 ready）与静默卡死（无输出）不命中，旧路径不变。
const GATEWAY_PROBE_GRACE_MS = GATEWAY_BOOT_TIMEOUT_MS;
// 「近期有输出」的窗口。与 GATEWAY_BOOT_STALL_MS 同值同义（「有输出 = 在推进」），
// 不引入第二套口径。
const GATEWAY_RUNNING_OUTPUT_FRESH_MS = GATEWAY_BOOT_STALL_MS;
/**
 * 网关就绪等待期的进度上报时间常数。取本机实测的冷启动量级（waitForGatewayReady
 * 约 15 秒），让上报值跟上真实节奏；只影响 UI 进度展示，不参与任何超时判定。
 */
const GATEWAY_READY_TYPICAL_TAU_MS = 9000;
const GATEWAY_MAX_RESTART_ATTEMPTS = 5;
const GATEWAY_RESTART_DELAYS = [3_000, 5_000, 10_000, 20_000, 30_000];
// How long a gateway-initiated restart (SIGUSR1 in-process restart after a
// config change) is trusted to complete before LobsterAI resumes managing the
// process itself.
const GATEWAY_SELF_RESTART_WINDOW_MS = 30_000;
const OPENCLAW_GATEWAY_MAX_OLD_SPACE_MB = 4096;
const OPENCLAW_GATEWAY_MAX_OLD_SPACE_OPTION = `--max-old-space-size=${OPENCLAW_GATEWAY_MAX_OLD_SPACE_MB}`;
const NODE_MAX_OLD_SPACE_RE = /(?:^|\s)--max-old-space-size(?:=|\s|$)/;
const GATEWAY_RECENT_OUTPUT_LINE_LIMIT = 80;
const GATEWAY_PROBE_PATH = {
  Health: '/health',
  Healthz: '/healthz',
  LegacyReady: '/ready',
  Startup: '/startupz',
} as const;
const GATEWAY_STARTUP_STATUS = {
  Started: 'started',
} as const;
const OPENCLAW_CONFIG_STARTUP_FAILURE_PATTERNS = [
  /invalid config(?:\s+at|:|\s)/i,
  /config validation failed:/i,
  /json5 parse failed:/i,
  /failed to parse .* as json5/i,
  /openclaw\.json[\s\S]{0,240}(?:syntaxerror|unexpected token|invalid)/i,
  /(?:syntaxerror|unexpected token|invalid)[\s\S]{0,240}openclaw\.json/i,
];
// 网易 selfheal 簇（fix/openclaw-gateway-startup-selfheal D1）平移：插件校验
// 失败 / manifest 路径被拒时网关"拒绝报告 ready"而退出。旧模式表只认 config
// 语法错，这两类会被当普通 crash 盲重启 5 次——每次重启重跑同样失败的
// upgrade convergence，最后撞引擎自己的 crash-loop breaker（5 分钟暗窗且
// UI 无提示）。与 config 失败分开判定：失败指引不同（重装插件/清残留，非修
// openclaw.json），错误消息不能共用。
const OPENCLAW_GATEWAY_NON_RETRYABLE_STARTUP_FAILURE_PATTERNS = [
  /refusing to report the gateway ready/i,
  /unsafe plugin manifest path/i,
];
// 「refusing to report the gateway ready」有两种来路，处置相反：
//  - 插件校验失败 / manifest 路径被拒 —— 重启会重跑同一份失败的收敛，判死是对的；
//  - 启动收敛期 config 与插件清单仍在变（upgrade convergence 与 config-sync 并发，
//    首次启动必现在这个窗口里）—— 引擎在**同一句**里就给了药方：「Restart OpenClaw
//    so state migrations run against the final config and plugin inventory」。重启后
//    输入已稳定，一次即好。若一并判死，用户看到的是「插件校验未通过，网关启动已停止」
//    且只能手动点重试；表现为启动后首次发送无回复、重发才成功（2026-10-13 报，
//    历史命中 10-08 / 10-10×2 / 10-12×2 均属此类，全是偶发而非每次启动）。
// 此豁免必须先于上表判定：竞态文案里同样含有 "refusing to report the gateway ready"。
const OPENCLAW_GATEWAY_MIGRATION_INPUTS_RACE_PATTERN =
  /plugin migration inputs changed during startup convergence/i;
// 2026-11-03 线上事故（TWT 机）：状态库 skill_usage_sessions 表列漂移（双代运行时
// 共写一库，见 memory state-db-drift-misreported-as-plugin-failure-1103）时，引擎
// 报「startup migrations did not complete cleanly; refusing to report the gateway
// ready」并附带「Failed migrating shared state database schema at …」。这句撞上上面的
// 插件判死 pattern，被误报成「插件校验未通过，请重装运行时」——用户照指引重装/一键
// 修复均无效（一键修复只重建 openclaw.json，不碰 sqlite）。迁移失败同样是持久性、
// 重启不自愈，但指引完全不同：升级到 schema 一致的引擎代次才可能痊愈。单独判定。
// 注意与竞态豁免不相交：「plugin migration inputs changed during startup convergence」
// 和「startup migrations were skipped … Retry startup」（引擎明示可重试的那支）都不含
// 这两个串，不会被误吞进判死分支。
const OPENCLAW_GATEWAY_STATE_MIGRATION_FAILURE_PATTERNS = [
  /startup migrations did not complete cleanly/i,
  /Failed migrating shared state database schema/i,
];
const OPENCLAW_GATEWAY_HEAP_OOM_PATTERNS = [
  /JavaScript heap out of memory/i,
  /Ineffective mark-compacts near heap limit/i,
  /Allocation failed - process out of memory/i,
];

export type { OpenClawEnginePhase } from '../../shared/openclawEngine/constants';

export interface OpenClawEngineStatus {
  phase: OpenClawEnginePhase;
  version: string | null;
  progressPercent?: number;
  message?: string;
  errorCode?: OpenClawEngineErrorCode;
  gatewayPort?: number | null;
  gatewayHttpUrl?: string | null;
  canRetry: boolean;
  // Non-blocking startup notice: the gateway is (or will be) usable, but part
  // of the startup work did not succeed. Carried on every status the manager
  // emits while set, so the renderer can show a dismissible banner instead of
  // the full-screen failure overlay that a `phase: 'error'` would raise.
  warning?: string;
}

export interface OpenClawGatewayConnectionInfo {
  version: string | null;
  port: number | null;
  token: string | null;
  url: string | null;
  clientEntryPath: string | null;
  generation?: number;
}

export const isOpenClawConfigStartupFailure = (text: string | null | undefined): boolean => {
  if (!text) return false;
  return OPENCLAW_CONFIG_STARTUP_FAILURE_PATTERNS.some((pattern) => pattern.test(text));
};

/**
 * Non-retryable gateway startup failures that are NOT config errors: the
 * process exits after plugin verification / manifest path checks refuse to
 * report the gateway ready. Ported from netease fix/openclaw-gateway-startup-
 * selfheal (D1). Restarting cannot fix these — each retry re-runs the same
 * failing upgrade convergence — so callers should enter the error state
 * instead of auto-restarting.
 *
 * `OPENCLAW_GATEWAY_MIGRATION_INPUTS_RACE_PATTERN` is the one exception carved
 * out of that rule: it is a startup-convergence race, not a persistent
 * verification failure, and the engine's own message prescribes the restart.
 */
export const isOpenClawGatewayNonRetryableStartupFailure = (text: string | null | undefined): boolean => {
  if (!text) return false;
  // Must run before the pattern table: the race message is wrapped around the
  // same "refusing to report the gateway ready" sentence the table matches on.
  if (OPENCLAW_GATEWAY_MIGRATION_INPUTS_RACE_PATTERN.test(text)) return false;
  // Same carving-out for state-database migration refusals (1103 事故): the
  // sentence is the same, the cause and the guidance are not — those belong to
  // isOpenClawGatewayStateMigrationStartupFailure, never to this plugin branch.
  if (isOpenClawGatewayStateMigrationStartupFailure(text)) return false;
  return OPENCLAW_GATEWAY_NON_RETRYABLE_STARTUP_FAILURE_PATTERNS.some((pattern) => pattern.test(text));
};

/**
 * State-database migration refusal (2026-11-03 线上): the shared sqlite state
 * schema drifted from what this engine build expects, so startup migrations
 * refuse to report ready. Persistent like the plugin verdict above — restart
 * and Quick Repair both no-ops (Quick Repair rebuilds openclaw.json, not the
 * sqlite state) — but the guidance differs: aligning the engine generation
 * (updating the app) is the only self-serve path. Classified separately so the
 * plugin-failure copy never claims this class again.
 */
export const isOpenClawGatewayStateMigrationStartupFailure = (text: string | null | undefined): boolean => {
  if (!text) return false;
  return OPENCLAW_GATEWAY_STATE_MIGRATION_FAILURE_PATTERNS.some((pattern) => pattern.test(text));
};

/**
 * Provider API-key env vars that, when present, make the OpenClaw 8.1 runtime
 * auto-configure its official external provider plugin. Those plugins declare
 * capabilities and need explicit consent; an unconsented plugin fails plugin
 * verification and the gateway refuses to report ready. LobsterAI serves these
 * models through lobsterai-server, so the gateway never needs these keys in its
 * own environment — strip them from the forked gateway env.
 *
 * Full provider-key allowlist extracted from the vendored runtime catalogs
 * (openclaw/scripts/lib/official-external-provider-catalog.json, every
 * providers[].envVars entry — netease fix/openclaw-gateway-startup-selfheal
 * problem 2). Channel connector keys (SLACK_BOT_TOKEN etc.) and webSearch keys
 * (BRAVE_API_KEY etc.) are deliberately NOT stripped: those may be genuinely
 * user-intended. App-managed keys use the LOBSTER_APIKEY_* prefix
 * (openclawConfigSync.ts) and never collide with these names.
 */
const STRIPPED_PROVIDER_ENV_KEYS = [
  'AI_GATEWAY_API_KEY',
  'ARCEEAI_API_KEY',
  'BASETEN_API_KEY',
  'BYTEPLUS_API_KEY',
  'CEREBRAS_API_KEY',
  'CHUTES_API_KEY',
  'CHUTES_OAUTH_TOKEN',
  'CLOUDFLARE_AI_GATEWAY_API_KEY',
  'COMFY_API_KEY',
  'COMFY_CLOUD_API_KEY',
  'DASHSCOPE_API_KEY',
  'DEEPINFRA_API_KEY',
  'DEEPSEEK_API_KEY',
  'FEATHERLESS_API_KEY',
  'FIREWORKS_API_KEY',
  'GROQ_API_KEY',
  'KIMI_API_KEY',
  'KIMICODE_API_KEY',
  'KILOCODE_API_KEY',
  'LONGCAT_API_KEY',
  'MISTRAL_API_KEY',
  'MODEL_API_KEY',
  'MODELSTUDIO_API_KEY',
  'MOONSHOT_API_KEY',
  'NOVITA_API_KEY',
  'OPENCODE_API_KEY',
  'OPENCODE_ZEN_API_KEY',
  'QIANFAN_API_KEY',
  'QWEN_API_KEY',
  'QWEN_TOKEN_PLAN_API_KEY',
  'STEPFUN_API_KEY',
  'SYNTHETIC_API_KEY',
  'TOKENHUB_API_KEY',
  'TOKENPLAN_API_KEY',
  'VENICE_API_KEY',
  'VOYAGE_API_KEY',
  'VOLCANO_ENGINE_API_KEY',
  'VYDRA_API_KEY',
  'XIAOMI_API_KEY',
  'XIAOMI_TOKEN_PLAN_API_KEY',
  'ZAI_API_KEY',
  'Z_AI_API_KEY',
] as const;

export const isStrippedProviderEnvKey = (key: string): boolean =>
  (STRIPPED_PROVIDER_ENV_KEYS as readonly string[]).includes(key);

const stripUnconsentedProviderEnvKeys = (source: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (isStrippedProviderEnvKey(key)) continue;
    result[key] = value;
  }
  return result;
};

export const isOpenClawGatewayHeapOutOfMemory = (
  text: string | null | undefined,
): boolean => {
  if (!text) return false;
  return OPENCLAW_GATEWAY_HEAP_OOM_PATTERNS.some((pattern) => pattern.test(text));
};

interface OpenClawEngineManagerEvents {
  status: (status: OpenClawEngineStatus) => void;
}

/**
 * Pure decision helper for the cold-start SKIP_CHANNELS/SKIP_PROVIDERS shortcut.
 *
 * Skipping startup channel-start is ONLY safe when every channel currently
 * enabled is one whose connector starts via the loadStartupPlugins path (not the
 * `starting channels and sidecars` phase). `openclaw-weixin` is the only such
 * channel. `dingtalk-connector` is NOT lazy — its bot connector is started by
 * the `starting channels and sidecars` phase, and pulling it out makes that
 * phase skip it (bot goes silent), so dingtalk must stay in pre-bind normally
 * (~2s on the critical path). Any other channel (feishu, qq, wecom, popo,
 * nim...) likewise starts normally, so if one is enabled we MUST NOT set
 * SKIP_CHANNELS or OpenClaw strips all channels (`channels: void 0`) and the
 * connector never connects. The SKIP-safe set here MUST stay in sync with the
 * lazy startup channel ids used when the runtime bundles openclaw-weixin.
 */
export const LAZY_STARTUP_CHANNEL_IDS = ['openclaw-weixin'] as const;

export interface ShouldSkipChannelStartupDecision {
  skip: boolean;
  enabledChannels: string[];
  lazyOnly: boolean;
}

export const resolveShouldSkipChannelStartup = (
  channels: Record<string, { enabled?: boolean }> | undefined,
): ShouldSkipChannelStartupDecision => {
  const ch = channels ?? {};
  const enabledChannels = Object.entries(ch)
    .filter(([, v]) => v?.enabled !== false)
    .map(([k]) => k);
  const lazyOnly =
    enabledChannels.length > 0 &&
    enabledChannels.every((id) => (LAZY_STARTUP_CHANNEL_IDS as readonly string[]).includes(id));
  return { skip: enabledChannels.length === 0 || lazyOnly, enabledChannels, lazyOnly };
};

type RuntimeMetadata = {
  root: string | null;
  version: string | null;
  expectedPathHint: string;
};

const parseJsonFile = <T>(filePath: string): T | null => {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

const ensureDir = (dirPath: string): void => {
  fs.mkdirSync(dirPath, { recursive: true });
};

const findPath = (candidates: string[]): string | null => {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
};

const isPortAvailable = async (port: number): Promise<boolean> => {
  return await new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, '127.0.0.1');
  });
};

const isPortReachable = (host: string, port: number, timeoutMs = 1200): Promise<boolean> => {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;

    const done = (result: boolean) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
};

const isGatewayProcessAlive = (child: GatewayProcess | null): child is GatewayProcess => {
  if (!child) return false;
  if ('pid' in child && typeof child.pid === 'number') {
    // For ChildProcess, also check it hasn't already exited.
    if (child.exitCode !== null || child.signalCode !== null) return false;
    return true;
  }
  return false;
};

const fetchWithTimeout = async (url: string, timeoutMs: number): Promise<Response> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
  } finally {
    clearTimeout(timeout);
  }
};

type GatewayProbeFetcher = (url: string, timeoutMs: number) => Promise<Response>;

export interface OpenClawGatewayStartupProbeResult {
  ready: boolean;
  detail: string;
}

const readGatewayProbePayload = async (response: Response): Promise<Record<string, unknown> | null> => {
  try {
    const payload: unknown = await response.json();
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      return payload as Record<string, unknown>;
    }
  } catch {
    // A successful status with a malformed payload is not startup-ready.
  }
  return null;
};

/**
 * Probe OpenClaw's traffic-admission state. A bound port or a live process is
 * intentionally insufficient: /startupz stays at 503 until startup sidecars
 * have completed. Older runtimes may not expose /startupz, so only a 404 falls
 * back to the legacy /ready contract.
 */
export const probeOpenClawGatewayStartup = async (
  port: number,
  timeoutMs = 1500,
  fetcher: GatewayProbeFetcher = fetchWithTimeout,
): Promise<OpenClawGatewayStartupProbeResult> => {
  const baseUrl = `http://127.0.0.1:${port}`;
  const startupUrl = `${baseUrl}${GATEWAY_PROBE_PATH.Startup}`;

  try {
    const response = await fetcher(startupUrl, timeoutMs);
    if (response.status !== 404) {
      const payload = await readGatewayProbePayload(response);
      const ready = response.ok
        && payload?.ok === true
        && payload.status === GATEWAY_STARTUP_STATUS.Started;
      const status = typeof payload?.status === 'string' ? `, status=${payload.status}` : '';
      return {
        ready,
        detail: `${GATEWAY_PROBE_PATH.Startup} → HTTP ${response.status}${status}`,
      };
    }

    const legacyUrl = `${baseUrl}${GATEWAY_PROBE_PATH.LegacyReady}`;
    const legacyResponse = await fetcher(legacyUrl, timeoutMs);
    const legacyPayload = await readGatewayProbePayload(legacyResponse);
    return {
      ready: legacyResponse.ok && legacyPayload?.ready === true,
      detail: `${GATEWAY_PROBE_PATH.Startup} → HTTP 404; ${GATEWAY_PROBE_PATH.LegacyReady} → HTTP ${legacyResponse.status}`,
    };
  } catch (error) {
    return {
      ready: false,
      detail: `${GATEWAY_PROBE_PATH.Startup} → ${(error as Error).message || String(error)}`,
    };
  }
};

export function buildOpenClawGatewayExecArgv(existingNodeOptions: string | undefined): string[] {
  if (NODE_MAX_OLD_SPACE_RE.test(existingNodeOptions?.trim() ?? '')) {
    return [];
  }
  return [OPENCLAW_GATEWAY_MAX_OLD_SPACE_OPTION];
}

export function buildOpenClawCompileCacheEnv(compileCacheDir: string): NodeJS.ProcessEnv {
  return {
    NODE_COMPILE_CACHE: compileCacheDir,
    // The cache is already configured by LobsterAI. Prevent the packaged
    // launcher from respawning through Electron Helper as if it were Node.
    OPENCLAW_PACKAGED_COMPILE_CACHE_RESPAWNED: '1',
  };
}

/**
 * 【2026-12-08】技能链路事件的累计器与汇总定时器（主进程级，跨引擎重启累计）。
 *
 * 判据 `[SkillLoadDiag] judge`。有新事件时最多 10 分钟一条；一小时没有任何事件
 * 也复述一条，好区分「链路健康」与「没在监控」。定时器 `unref()`，不拖住应用退出。
 */
const skillLoadDiag = createSkillLoadDiagAccumulator();
let skillLoadDiagTimer: ReturnType<typeof setInterval> | null = null;
const ensureSkillLoadDiagTimer = (): void => {
  if (skillLoadDiagTimer) return;
  skillLoadDiagTimer = setInterval(() => {
    try {
      const summary = takeSkillLoadDiagSummary(skillLoadDiag);
      if (summary) console.log(`${SKILL_LOAD_DIAG_TAG} judge ${summary}`);
    } catch (error) {
      console.warn(`${SKILL_LOAD_DIAG_TAG} judge summary failed:`, error);
    }
  }, SKILL_LOAD_DIAG_TICK_MS);
  skillLoadDiagTimer.unref?.();
};

export class OpenClawEngineManager extends EventEmitter {
  private readonly baseDir: string;
  private readonly logsDir: string;
  private readonly stateDir: string;
  private readonly gatewayTokenPath: string;
  private readonly gatewayPortPath: string;
  private readonly configPath: string;

  private desiredVersion: string;
  private status: OpenClawEngineStatus;
  private gatewayProcess: GatewayProcess | null = null;
  private readonly gatewayRecentOutput = new WeakMap<GatewayProcess, string[]>();
  private readonly gatewayStartupTracePrev: { child: GatewayProcess; prevTotal: number }[] = [];
  private readonly gatewayGenerationByProcess = new WeakMap<GatewayProcess, number>();
  private readonly gatewayFailureByProcess = new WeakMap<GatewayProcess, OpenClawGatewayFailureSnapshot>();
  private readonly expectedGatewayExits = new WeakSet<object>();
  // A restart whose stop never confirmed the exit is abandoned: the restart
  // threw and no start followed it, so nobody is left to bring the gateway
  // back. Whoever owns the process must finish that restart once the process
  // is finally gone — see recoverAbandonedRestart.
  private readonly abandonedRestartStops = new WeakSet<object>();
  private gatewayGeneration = 0;
  private lastGatewayFailure: OpenClawGatewayFailureSnapshot | null = null;
  // Set when a startup step failed in a way that must not block the gateway
  // (see the legacy session migration call in doStartGateway). Reset at the
  // start of every startGateway so a later successful boot stops reporting it.
  private gatewayStartupWarning: string | null = null;
  private gatewayRestartTimer: NodeJS.Timeout | null = null;
  private gatewayRestartWait: { promise: Promise<boolean>; resolve: (retry: boolean) => void } | null = null;
  private gatewayRestartAttempt = 0;
  private gatewayLifecycleGeneration = 0;
  private shutdownRequested = false;
  private gatewayPort: number | null = null;
  private startGatewayPromise: Promise<OpenClawEngineStatus> | null = null;
  private stopGatewayPromise: Promise<void> | null = null;
  private restartGatewayPromise: Promise<OpenClawEngineStatus> | null = null;
  private secretEnvVars: Record<string, string> = {};
  private secretEnvVarsProvider?: () => Record<string, string>;
  private gatewaySpawnedAt: number | null = null;
  // 2026-11-12 补丁（B 腿前置）：本次 OS 级 spawn 是否带 OPENCLAW_SKIP_CHANNELS=1。
  // SKIP 标志烧在进程 env 里，config.set 热送达 / SIGUSR1 进程内重启
  // （OPENCLAW_NO_RESPAWN）都洗不掉——只有客户端重新 spawn 才能换掉 env。
  // 每次 spawn 时随 shouldSkipChannelStartup() 一并重算。
  private gatewaySpawnedSkipChannels = false;
  private gatewayLogPrunedDateKey: string | null = null;
  /** 最近一次网关真正 ready 的时间戳（ready 之后的自愿退出不按启动崩溃计数）。 */
  private lastGatewayReadyAt: number | null = null;
  // 2026-12-01：当前网关进程**连续探针失败的起点**（doStartGateway 里 /startupz
  // 与 /healthz 都没过时记下；任一通过即清空）。isGatewayRunningButUnresponsive 用
  // 它量「已经连续多久回不上探针」，作为豁免的安全阀（见 GATEWAY_PROBE_GRACE_MS）。
  // 换进程时清空：旧进程的失败/成功都不带到新进程上。
  private gatewayProbeFailingSince: number | null = null;
  /** post-ready 自愿退出软重启的软上限计数（每窗口最多 3 次，超出回退 crash 路径）。 */
  private postReadyExitSoftRestarts: number[] = [];
  private gatewaySelfRestartNotedAt: number | null = null;
  // 2026-11-24：网关子进程最近一次产生 stdout/stderr 输出的时间（WeakMap 按
  // 进程跟踪，进程退出/更换自动失效）。waitForGatewayReady 用它区分「慢但在
  // 推进」与「静默卡死」——前者不该被 300s 一刀切误杀（见常量区注释）。
  private readonly gatewayLastOutputAt = new WeakMap<GatewayProcess, number>();
  // 2026-12-01：网关最近一次**自报卡顿**的时间戳（liveness warning 满载 /
  // heartbeat delayed 超阈值，见 openclawGatewayStall.parseOpenClawGatewayStruggle）。
  // 与 gatewayLastOutputAt 不同：那个是「网关还有输出」，这个是「网关自己承认
  // 此刻转不动」。供硬上限顺延判定把轮的静默归因给网关（见
  // openclawConfigObservation.shouldDeferHardCapForHealthyTurns）。
  private gatewayLastStruggleAt: number | null = null;

  constructor() {
    super();

    const userDataPath = app.getPath('userData');
    // Isolated engine data dir for co-existing runtime generations. The shared
    // %APPDATA%/NextWorkDev/openclaw is owned by the 6.1-era runtime (schema 1);
    // the 8.1 (2.0) engine writes schema 15 and must NOT share it — otherwise
    // whichever ran last migrates the sqlite and the other refuses to boot
    // ("uses newer schema version 15; this OpenClaw build supports 1" — hit by
    // a teammate 2026-09-14 after launching outside scripts/electron-dev.cjs).
    //
    // The dev script sets NEXTWORK_OPENCLAW_BASE_DIR to this same value, but
    // that env only covers launches going through electron-dev.cjs. Any other
    // entry (npm run start:electron directly, npx electron ., a packaged app)
    // has no env and used to fall back to the SHARED openclaw/ dir, letting the
    // 8.1 runtime migrate the 6.1 database. Default to the isolated dir so the
    // separation holds on every launch path; the env stays as an override.
    const baseDirOverride = process.env.NEXTWORK_OPENCLAW_BASE_DIR;
    this.baseDir = baseDirOverride
      ? path.resolve(baseDirOverride)
      : path.join(userDataPath, OPENCLAW_ENGINE_HOME_DIRNAME);
    this.logsDir = path.join(this.baseDir, 'logs');
    // 网关连接诊断 JSONL（gateway-connection-diagnostics.log）的落盘目录。
    // 修复 2026-09-11：这行调用在 8.1 合并时丢失，导致 2.0 全部
    // recordGatewayConnectionEvent（四刀事件 + 既有连接事件）静默 no-op——
    // 1.0 的构造器里有同名调用（newElectron openclawEngineManager.ts:309），
    // 此处对齐补回。configure 是幂等的 best-effort，失败也不影响启动。
    configureGatewayConnectionDiagnostics(this.logsDir);
    this.stateDir = path.join(this.baseDir, 'state');

    this.gatewayTokenPath = path.join(this.stateDir, 'gateway-token');
    this.gatewayPortPath = path.join(this.stateDir, 'gateway-port.json');
    this.configPath = path.join(this.stateDir, 'openclaw.json');

    ensureDir(this.baseDir);
    ensureDir(this.logsDir);
    ensureDir(this.stateDir);
    this.pruneGatewayLogsIfNeeded();

    const runtime = this.resolveRuntimeMetadata();
    this.desiredVersion = runtime.version || DEFAULT_OPENCLAW_VERSION;

    this.status = runtime.root
      ? {
          phase: 'ready',
          version: this.desiredVersion,
          message: 'OpenClaw runtime is ready.',
          canRetry: false,
        }
      : {
          phase: 'not_installed',
          version: null,
          message: '引擎运行组件缺失，安装未完成。',
          canRetry: true,
        };
  }

  /**
   * Set secret environment variables to inject into the gateway process.
   * These contain the plaintext values for `${VAR}` placeholders in openclaw.json.
   */
  setSecretEnvVars(vars: Record<string, string>): void {
    this.secretEnvVars = vars;
  }

  /** Return the current secret env vars snapshot (for change detection). */
  getSecretEnvVars(): Record<string, string> {
    return this.secretEnvVars;
  }

  /**
   * Register a lazy source for the secret env vars injected into the gateway.
   *
   * Why: `secretEnvVars` is only ever written by the config sync in main.ts. Any
   * caller that forks the gateway *before* the first sync of the session (the
   * renderer's own startup IPC used to do exactly that) therefore spawned a
   * gateway without the `${VAR}` values openclaw.json references — the sync that
   * followed a few seconds later saw every referenced name as "added" and killed
   * the just-ready process for a full hard restart (2026-09-24 cold-start log:
   * spawn#1 → HARD RESTART → spawn#2, 13s+ of a wasted engine boot, on every
   * cold start). Having the fork itself refresh the set makes the first spawn
   * carry the current values no matter who asks for it, so the sync diff is
   * empty and no restart is needed.
   */
  setSecretEnvVarsProvider(provider: () => Record<string, string>): void {
    this.secretEnvVarsProvider = provider;
  }

  /**
   * Refresh the injected secret env vars right before forking. Best-effort: a
   * provider failure keeps the previous snapshot, which is the pre-2026-09-24
   * behaviour.
   */
  private refreshSecretEnvVarsFromProvider(): void {
    if (!this.secretEnvVarsProvider) return;
    try {
      const next = this.secretEnvVarsProvider();
      if (JSON.stringify(next) === JSON.stringify(this.secretEnvVars)) return;
      const added = Object.keys(next).filter((key) => !(key in this.secretEnvVars));
      console.log(
        `[OpenClaw] pre-fork secret env refresh: ${added.length ? `added ${added.join(', ')}` : 'values updated'} (${Object.keys(next).length} vars)`,
      );
      this.secretEnvVars = next;
    } catch (error) {
      console.warn('[OpenClaw] pre-fork secret env refresh failed (keeping previous snapshot):', error);
    }
  }

  override on<U extends keyof OpenClawEngineManagerEvents>(
    event: U,
    listener: OpenClawEngineManagerEvents[U],
  ): this {
    return super.on(event, listener);
  }

  override emit<U extends keyof OpenClawEngineManagerEvents>(
    event: U,
    ...args: Parameters<OpenClawEngineManagerEvents[U]>
  ): boolean {
    return super.emit(event, ...args);
  }

  getStatus(): OpenClawEngineStatus {
    return this.withGatewayStatusFields(this.status);
  }

  getGatewaySpawnedAt(): number | null {
    return this.gatewaySpawnedAt;
  }

  async waitForGatewayStartup(timeoutMs: number = GATEWAY_BOOT_MAX_TIMEOUT_MS): Promise<OpenClawEngineStatus> {
    // 2026-11-24：默认窗口从 GATEWAY_BOOT_TIMEOUT_MS 抬到硬顶。waitForGatewayReady
    // 已改为双层判定（stall + 硬顶，见常量区注释）：内层对「仍在推进」的慢启动
    // 最多等到 GATEWAY_BOOT_MAX_TIMEOUT_MS，外层如果还停在旧 300s，会先于内层
    // 到期返回 phase:'starting' → 修复/config sync 误报失败（线上 11-24 一键修复
    // 恒报错的形态之一）。两层必须同口径。
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const status = this.getStatus();
      if (status.phase !== 'starting') {
        return status;
      }
      if (Date.now() >= deadline) {
        return status;
      }
      await new Promise<void>(resolve => setTimeout(resolve, 100));
    }
  }

  setExternalError(message: string): OpenClawEngineStatus {
    const runtime = this.resolveRuntimeMetadata();
    this.setStatus({
      phase: 'error',
      version: runtime.version || this.status.version || null,
      message: message.slice(0, 500),
      canRetry: true,
    });
    return this.getStatus();
  }

  getDesiredVersion(): string {
    return this.desiredVersion;
  }

  getBaseDir(): string {
    return this.baseDir;
  }

  getStateDir(): string {
    return this.stateDir;
  }

  getConfigPath(): string {
    return this.configPath;
  }

  /** Return the resolved bundled runtime root for pre-gateway CLI migrations. */
  getRuntimeRoot(): string | null {
    return this.resolveRuntimeMetadata().root;
  }

  /**
   * Restore an interrupted packaged Windows install before a startup config
   * sync invokes runtime CLI migrations. The installer can leave an empty
   * resources/cfmind directory behind, which still resolves as a runtime root
   * even though its CLI entry is missing. Recovery is a no-op outside packaged
   * Windows builds and when the runtime entry is already present.
   */
  async prepareRuntimeForStartupConfigSync(reason = 'startup-config-sync'): Promise<void> {
    await this.maybeRecoverInstallerResources(reason);
  }

  getGatewayLogPath(): string {
    return getGatewayLogPath(this.logsDir);
  }

  getRecentGatewayLogEntries(): GatewayLogEntry[] {
    return getRecentGatewayLogEntries(this.logsDir);
  }

  getLastGatewayFailure(maxAgeMs = 60_000): OpenClawGatewayFailureSnapshot | null {
    const failure = this.lastGatewayFailure;
    if (!failure || Date.now() - failure.detectedAt > maxAgeMs) {
      return null;
    }
    return { ...failure };
  }

  getGatewayProcessPid(): number | null {
    const child = this.gatewayProcess;
    if (!child || !isGatewayProcessAlive(child)) {
      return null;
    }
    return 'pid' in child && typeof child.pid === 'number' ? child.pid : null;
  }

  /**
   * 当前网关进程是否「已在运行、只是回不上探针」（2026-12-01，见
   * GATEWAY_PROBE_GRACE_MS 的注释）。**只在 doStartGateway 的两个探针都失败之后
   * 调用**，不改变任何状态。
   *
   * 三个条件缺一不可：
   *  - 曾经 ready 过：`lastGatewayReadyAt` 是跨进程的字段，进程退出时不清，
   *    单看它会把手杀之后新 fork、尚未就绪的进程误判成「在跑」；
   *  - 当前进程近期有输出：WeakMap 按进程跟踪，换进程即失效 —— 这一条把
   *    判定钉在**当前这个进程**上。被占满的事件循环仍在刷日志，所以被饿场景
   *    下它必然新鲜；真静默卡死则超过窗口、不命中；
   *  - 连续探针失败未超过豁免窗口：安全阀。永久卡死但仍在打日志的进程，
   *    失败起点停在第一次，窗口耗尽后不再被认成 running，落回原来的等待/重启路径。
   */
  isGatewayRunningButUnresponsive(): boolean {
    if (this.lastGatewayReadyAt === null) return false;
    if (this.gatewayProbeFailingSince === null) return false;
    if (!isGatewayProcessAlive(this.gatewayProcess)) return false;
    if (Date.now() - this.gatewayProbeFailingSince >= GATEWAY_PROBE_GRACE_MS) return false;
    const lastOutputAt = this.gatewayLastOutputAt.get(this.gatewayProcess);
    if (lastOutputAt === undefined) return false;
    return Date.now() - lastOutputAt < GATEWAY_RUNNING_OUTPUT_FRESH_MS;
  }

  /**
   * 距网关上一次自报卡顿过了多久（毫秒）；本次网关进程从未自报过则返回 null。
   * 消费方：硬上限顺延判定（见 shouldDeferHardCapForHealthyTurns 的
   * gatewayStruggleAgeMs）。只读，不改变引擎管理器自身任何行为。
   */
  getGatewayStruggleAgeMs(): number | null {
    if (this.gatewayLastStruggleAt === null) return null;
    return Math.max(0, Date.now() - this.gatewayLastStruggleAt);
  }

  /**
   * Called when the gateway announced it is restarting itself (WS close 1012
   * "service restart" after an OpenClaw config reload). While the window is
   * active LobsterAI must not kill/respawn the process: the gateway is between
   * releasing and re-acquiring its single-instance lock, and a TerminateProcess
   * there leaves a poisoned (empty) lock file behind.
   */
  noteGatewaySelfRestart(reason: string): void {
    this.gatewaySelfRestartNotedAt = Date.now();
    console.log(`${gwDiagTs()} gateway self-restart detected (${reason}); deferring supervisor restarts for up to ${GATEWAY_SELF_RESTART_WINDOW_MS}ms`);
  }

  isGatewaySelfRestartActive(): boolean {
    if (this.gatewaySelfRestartNotedAt == null) {
      return false;
    }
    if (Date.now() - this.gatewaySelfRestartNotedAt > GATEWAY_SELF_RESTART_WINDOW_MS) {
      this.gatewaySelfRestartNotedAt = null;
      return false;
    }
    // An in-process restart keeps the same pid; if the process is gone the
    // self-restart failed and normal crash handling owns recovery again.
    if (!isGatewayProcessAlive(this.gatewayProcess)) {
      this.gatewaySelfRestartNotedAt = null;
      return false;
    }
    return true;
  }

  clearGatewaySelfRestart(): void {
    this.gatewaySelfRestartNotedAt = null;
  }

  /**
   * Reclaim stale gateway lock files. Safe only when we have no live gateway
   * child (locks with a live owner are never touched, so the worst case of a
   * misjudged call is a no-op).
   *
   * A live owner is normally left alone, with one exception: when it turns out
   * to be an orphan from a previous run of this app, it is terminated and its
   * lock reclaimed. `allowOrphanReclaim` is set false by that reclaim path so
   * it cannot recurse through this method.
   */
  private cleanupStaleGatewayLocksSafely(
    context: string,
    options: { allowOrphanReclaim?: boolean } = {},
  ): void {
    if (isGatewayProcessAlive(this.gatewayProcess)) {
      return;
    }
    try {
      const results = cleanupStaleGatewayLocks({
        configPath: this.configPath,
        stateDir: this.stateDir,
      });
      for (const result of results) {
        const owner = result.ownerPid != null ? ` ownerPid=${result.ownerPid}` : '';
        if (result.action === GatewayLockCleanupAction.KeptAliveOwner) {
          if (
            options.allowOrphanReclaim !== false &&
            this.terminateOrphanGatewayIfOwn(result, context)
          ) {
            continue;
          }
          console.warn(`${gwDiagTs()} gateway lock kept (owner alive)${owner} path=${result.lockPath} context=${context}`);
        } else if (result.action === GatewayLockCleanupAction.RemoveFailed) {
          console.warn(`${gwDiagTs()} gateway lock remove failed${owner} path=${result.lockPath} context=${context}`);
        } else {
          console.log(`${gwDiagTs()} stale gateway lock reclaimed (${result.action})${owner} path=${result.lockPath} context=${context}`);
        }
      }
    } catch (err) {
      console.warn(`${gwDiagTs()} gateway lock cleanup failed (non-fatal) context=${context}:`, err);
    }
  }

  /**
   * Terminate a gateway left behind by a previous run of this app.
   *
   * A clean quit stops the gateway and the gateway releases its lock, so a
   * lock that still names our config while we know we have no live gateway
   * child means the previous process was force-killed or crashed: its children
   * outlived it, and on Windows nothing ever reaps them — SIGTERM is
   * TerminateProcess there, so the gateway never gets to clean up either.
   * Those are the processes seen still running as `openclaw-gateway` for 21
   * minutes after the app was gone.
   *
   * Three conditions must all hold, because a false positive kills a *live*
   * gateway that a sibling instance of this app is still using:
   *  - the payload says the lock belongs to a gateway (`role`), so a helper
   *    that legitimately holds the same lock mid-run is left alone;
   *  - the pid's command line is a gateway launched from our runtime tree, so
   *    a recycled pid that now belongs to something else is left alone. A
   *    command line that cannot be read at all is not a rejection: the lock is
   *    already known to belong to our own state tree, and this method runs
   *    only when we know we have no gateway child of our own;
   *  - the pid's parent is not this app's main process, so a gateway a live
   *    sibling instance still supervises is left alone. Liveness of the bare
   *    parent pid does *not* count — see the comment at the check itself.
   *
   * Every rejection path logs why it rejected, so a lock that keeps being kept
   * can be traced from the log alone; before 2026-09-24 all of them were
   * silent, and the only visible symptom was "gateway already running" five
   * times in a row.
   *
   * Returns true once this call has settled the lock, which the caller reads
   * as "this lock needs no further reporting" — either the owner was
   * terminated, or it terminated nothing because the pid is not ours at all.
   */
  private terminateOrphanGatewayIfOwn(
    result: GatewayLockCleanupResult,
    context: string,
  ): boolean {
    const pid = result.ownerPid;
    if (pid == null) {
      return false;
    }
    // An absent role means the payload predates the field; the command line
    // check below still has to pass, so accepting it as a gateway is harmless.
    if (result.ownerRole != null && result.ownerRole !== 'gateway') {
      console.warn(
        `${gwDiagTs()} orphan reclaim skipped: lock owner role is not a gateway (role=${result.ownerRole}) pid=${pid} path=${result.lockPath} context=${context}`,
      );
      return false;
    }
    const runtime = this.resolveRuntimeMetadata();
    if (!runtime.root) {
      console.warn(
        `${gwDiagTs()} orphan reclaim skipped: runtime root unresolved pid=${pid} path=${result.lockPath} context=${context}`,
      );
      return false;
    }
    const runtimePaths = [runtime.root];
    try {
      runtimePaths.push(fs.realpathSync.native(runtime.root));
    } catch {
      // An unresolvable root still matches in its configured form.
    }
    const cmdline = readProcessCommandLine(pid);
    if (cmdline && !isOwnGatewayCommandLine(cmdline, runtimePaths)) {
      console.warn(
        `${gwDiagTs()} orphan reclaim skipped: live lock owner is not a gateway from our runtime tree pid=${pid} path=${result.lockPath} context=${context} cmdline=${sanitizeTextForLog(cmdline)}`,
      );
      return false;
    }
    if (!cmdline) {
      // 读不到命令行就放弃，是 2026-09-24「网关连续 5 次启动失败」的两个
      // 沉默出口之一：owner 明明是上一轮残留的网关（本轮我们还没有任何网关
      // 子进程，见本方法调用方的前置判断），只因为这一次命令行查询没返回，
      // 就被当成"别人的进程"永远留着，锁于是永远不放。
      // 锁已经证明它属于我们的状态树——cleanupStaleGatewayLocks 只把匹配
      // 本 configPath 的锁交到这里来——所以命令行读不到只降低把握，不足以
      // 判定"不是我们的人"。下面照常按孤儿回收，并在日志里标明依据。
      console.warn(
        `${gwDiagTs()} orphan reclaim: gateway cmdline unreadable for lock owner pid=${pid} path=${result.lockPath} context=${context} — falling back to lock ownership (state-tree match)`,
      );
    }
    const parentPid = readProcessParentPid(pid);
    // Unix reparents orphans to init; Windows does not — it leaves the dead
    // parent's id in place, and that number is handed to an unrelated process
    // soon after. So "the parent pid is alive" is **not** evidence that
    // somebody still supervises this gateway; 2026-09-24 is exactly that
    // failure: the pid read as alive, the lock was kept six times over, and
    // five consecutive restarts died on the gateway's 5s lock timeout with
    // the engine stuck for good. Only a parent that *is* this app's main
    // process keeps the owner alive; anything else counts as a recycled pid.
    if (parentPid === process.pid) {
      // 只可能是 pid 复用（本轮我们的子进程由调用方的前置判断挡在外面），
      // 但这里仍选择保守保留：误杀刚起来的网关代价太大，而这个撞号概率
      // 极低。打印出来是为了万一发生时能一眼看到。
      console.warn(
        `${gwDiagTs()} orphan reclaim skipped: lock owner's parent pid equals ours (recycled pid?) pid=${pid} path=${result.lockPath} context=${context}`,
      );
      return false;
    }
    if (parentPid == null) {
      // 第二个沉默出口，同样是 2026-09-24 那五次熔断的现场：命令行、父进程
      // 两次查询都读不到（进程其实已经不存在，`kill(pid, 0)` 却因 Windows
      // 的 EPERM 语义报活），于是无声 return false，锁留了六轮。
      // 与上面命令行读不到同理——锁已经证明属于我们的状态树，调用方又保证
      // 本轮我们没有任何网关子进程，所以"读不到"只降低把握，不足以判定
      // "不是我们的人"；保留锁的确定代价是几秒后再撞 already running 并熔断。
      console.warn(
        `${gwDiagTs()} orphan reclaim: parent pid unreadable for lock owner pid=${pid} path=${result.lockPath} context=${context} — falling back to lock ownership (state-tree match)`,
      );
    }
    if (parentPid != null && parentPid !== 1 && isProcessAlive(parentPid)) {
      if (this.isOwnAppMainProcess(parentPid)) {
        console.warn(
          `${gwDiagTs()} orphan reclaim skipped: lock owner is supervised by a live app instance parentPid=${parentPid} pid=${pid} path=${result.lockPath} context=${context}`,
        );
        return false;
      }
      console.warn(
        `${gwDiagTs()} orphan reclaim: parent pid=${parentPid} is alive but is not this app's main process (recycled pid), reclaiming pid=${pid} path=${result.lockPath} context=${context}`,
      );
    }
    let killed: number;
    try {
      killed = killProcessTree(pid, 'SIGKILL');
    } catch (error) {
      console.warn(`${gwDiagTs()} orphan gateway kill failed pid=${pid}:`, error);
      return false;
    }
    console.warn(
      `${gwDiagTs()} orphan gateway from a previous run: pid=${pid} (parent ${parentPid ?? 'unreadable'}) path=${result.lockPath} context=${context} — terminated ${killed} process(es)`,
    );
    if (killed === 0) {
      // Nothing was terminated, so this pid does not name a process of ours at
      // all. killProcessTree answers 0 both when the pid is gone and when it is
      // held by something we cannot signal (a Session-0 service host, say), and
      // neither is our gateway. Re-entering the cleanup below would only ask
      // `isProcessAlive` again — and on 2026-09-28 that answered "alive" for a
      // number svchost.exe had taken over, so the lock this method had already
      // judged an orphan stayed on disk and every restart after it died on
      // "gateway already running ... lock timeout". The lock is ours to drop.
      try {
        fs.rmSync(result.lockPath, { force: true });
        console.warn(
          `${gwDiagTs()} orphan reclaim: owner pid=${pid} terminated nothing (number gone or not ours), removed our lock path=${result.lockPath} context=${context}`,
        );
      } catch (error) {
        console.warn(
          `${gwDiagTs()} orphan reclaim: lock remove failed path=${result.lockPath} context=${context}:`,
          error,
        );
      }
      return true;
    }
    // The lock is ours to reclaim now that its owner is gone. Re-entering with
    // reclaim disabled keeps a still-live owner — Unix signals land
    // asynchronously, so the process can outlive this return — from looping
    // back through here.
    this.cleanupStaleGatewayLocksSafely(`${context}:post-orphan`, {
      allowOrphanReclaim: false,
    });
    return true;
  }

  /**
   * Whether `pid` is the main process of an app instance (ours, or a sibling's
   * that shares our state tree).
   *
   * Replaces a bare liveness check on the lock owner's parent. Windows does not
   * reparent orphans the way Unix does: a dead parent's id stays in the child's
   * ParentProcessId, and the OS recycles that number onto an unrelated live
   * process soon after — so "the parent pid is alive" says nothing about who
   * supervises the gateway. Reading the parent's command line does: only the
   * app's own main entry keeps an owner alive.
   *
   * An unreadable command line counts as "not this app". That is safe here
   * precisely because the caller already knows the lock belongs to our own
   * state tree and that we have no gateway child of our own, and because the
   * app holds Electron's single-instance lock — no second instance can be
   * sharing this state directory at the same time.
   */
  private isOwnAppMainProcess(pid: number): boolean {
    const cmdline = readProcessCommandLine(pid);
    if (!cmdline) {
      return false;
    }
    const normalized = cmdline.replace(/\\/g, '/');
    // Electron's renderer/gpu/utility children all carry `--type=…` and most of
    // them also run out of the app's own executable, so they would otherwise
    // pass the check below. A recycled pid that lands on one of them must not
    // read as "somebody still supervises the gateway".
    if (normalized.includes('--type=')) {
      return false;
    }
    const exePath = app.getPath('exe').replace(/\\/g, '/');
    const appPath = app.getAppPath().replace(/\\/g, '/');
    if (normalized.includes(`${appPath}/dist-electron/main/main.js`)) {
      return true;
    }
    // Packaged builds: the main process is the app's own executable.
    return normalized.startsWith(`"${exePath}"`) || normalized.startsWith(`${exePath} `);
  }

  private pruneGatewayLogsIfNeeded(now = new Date()): void {
    const dateKey = formatGatewayLogDateKey(now);
    if (this.gatewayLogPrunedDateKey === dateKey) return;
    pruneGatewayLogs(this.logsDir, now);
    this.gatewayLogPrunedDateKey = dateKey;
  }

  /**
   * Resolve the directory where the OpenClaw gateway writes its daily rolling
   * logs (openclaw-YYYY-MM-DD.log).  Returns null when no candidate exists.
   */
  getOpenClawDailyLogDir(): string | null {
    if (process.platform === 'win32') {
      const runtime = this.resolveRuntimeMetadata();
      if (runtime.root) {
        const drive = path.parse(runtime.root).root;
        const preferred = path.join(drive, 'tmp', 'openclaw');
        if (fs.existsSync(preferred)) return preferred;
      }
      const fallback = path.join(os.tmpdir(), 'openclaw');
      return fs.existsSync(fallback) ? fallback : null;
    }

    // macOS / Linux
    if (fs.existsSync('/tmp/openclaw')) return '/tmp/openclaw';
    try {
      const uid = process.getuid?.();
      if (uid != null) {
        const fallback = path.join(os.tmpdir(), `openclaw-${uid}`);
        if (fs.existsSync(fallback)) return fallback;
      }
    } catch { /* getuid unavailable */ }
    return null;
  }

  getGatewayConnectionInfo(): OpenClawGatewayConnectionInfo {
    const runtime = this.resolveRuntimeMetadata();
    const port = this.gatewayPort ?? this.readGatewayPort();
    const token = this.readGatewayToken();
    const clientEntryPath = runtime.root ? this.resolveGatewayClientEntry(runtime.root) : null;

    return {
      version: runtime.version,
      port,
      token,
      url: port ? `ws://127.0.0.1:${port}` : null,
      clientEntryPath,
      generation: this.gatewayGeneration,
    };
  }

  async ensureReady(_options: { forceReinstall?: boolean } = {}): Promise<OpenClawEngineStatus> {
    const runtime = this.resolveRuntimeMetadata();
    this.desiredVersion = runtime.version || DEFAULT_OPENCLAW_VERSION;

    if (!runtime.root) {
      this.setStatus({
        phase: 'not_installed',
        version: null,
        message: '引擎运行组件缺失，安装未完成。',
        canRetry: true,
      });
      return this.getStatus();
    }

    const localExtensionSync = syncLocalOpenClawExtensionsIntoRuntime(runtime.root);
    if (localExtensionSync.copied.length > 0) {
      console.log(`[OpenClaw] synced local extensions: ${localExtensionSync.copied.join(', ')}`);
    }

    // Heal any bundled third-party plugin dir left incomplete by an interrupted
    // copy BEFORE the gateway reads openclaw.json: one missing entry file makes
    // the engine reject the whole config and stop startup, and it never reaches
    // `running` — where the lazy bundled sync would have run. Recovery therefore
    // has to live on the startup path itself; this must stay before startGateway.
    // Cheap in the common case (a few existsSync per bundled plugin dir).
    // 2026-10-15 线上事故：客户机 third-party-extensions/openclaw-lark 的 manifest
    // 在、setup-entry.js 丢 → `setup entry not found: setup-entry.js` → 界面报
    // 「引擎配置无效，网关启动已停止」，一键修复无效，只能人工 robocopy 恢复。
    try {
      const healed = healBrokenThirdPartyExtensionDirs();
      if (healed.length > 0) {
        console.warn(`[OpenClaw] healed incomplete third-party extension dirs: ${healed.join(', ')}`);
      }
    } catch (err) {
      console.warn('[OpenClaw] failed to heal broken extension dirs:', err);
    }

    // Runtime-tree rebuilds drop the market-installed plugins' openclaw peer
    // junctions (engine only creates them during install); heal on every start.
    // 2026-09-23: 打包期 prune 脚本也会主动删掉这些 junction，所以打包产物里
    // 本来就没有——"每次启动都跑"是必需，不是重建后的补救。
    ensureThirdPartyPluginPeerLinks(runtime.root);
    // Market plugin dists may import SDK subpaths this runtime never shipped
    // (e.g. the legacy channel-runtime barrel) — rewrite to live subpaths.
    healThirdPartyPluginSdkSubpaths(runtime.root);

    // Clean up third-party plugins that may linger in dist/extensions/ after an
    // overlay upgrade from a version that placed them there.
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'));
      const thirdPartyIds: string[] = (pkg.openclaw?.plugins ?? [])
        .map((p: { id?: string }) => p.id)
        .filter((id: unknown): id is string => typeof id === 'string');
      const localIds = listLocalOpenClawExtensionIds();
      // Include renamed plugin ids so their old dirs get cleaned up
      const renamedIds = ['feishu-openclaw-plugin'];
      const allNonBundledIds = [...new Set([...thirdPartyIds, ...localIds, ...renamedIds])];
      const cleaned = cleanupStaleThirdPartyPluginsFromBundledDir(runtime.root, allNonBundledIds);
      if (cleaned.length > 0) {
        console.log(`[OpenClaw] cleaned stale plugins from bundled scan dirs: ${cleaned.join(', ')}`);
      }
    } catch {
      // Best-effort cleanup; don't block startup.
    }

    if (this.status.phase === OpenClawEnginePhase.Running || this.status.phase === OpenClawEnginePhase.Starting) {
      return this.getStatus();
    }

    this.setStatus({
      phase: 'ready',
      version: this.desiredVersion,
      message: 'OpenClaw runtime is ready.',
      canRetry: false,
    });
    return this.getStatus();
  }

  // The in-flight startGateway() promise, if a gateway boot is currently under way.
  // Lets callers await the exact boot the manager is already running instead of
  // racing it with a second startGateway().
  getInFlightStartGatewayPromise(): Promise<OpenClawEngineStatus> | null {
    return this.startGatewayPromise;
  }

  /**
   * Decide whether the cold-start SKIP_CHANNELS/SKIP_PROVIDERS shortcut is safe.
   *
   * It is ONLY safe when every channel currently enabled starts via the
   * loadStartupPlugins path (recovered after `ready`) rather than the
   * `starting channels and sidecars` phase. `openclaw-weixin` is the only
   * such channel. If a non-lazy channel (dingtalk, feishu, qq, wecom, ...) is
   * enabled we MUST NOT set SKIP_CHANNELS or OpenClaw strips all channels at
   * startup and the connector never connects.
   */
  private shouldSkipChannelStartup(): boolean {
    try {
      const config = parseJsonFile<{ channels?: Record<string, { enabled?: boolean }> }>(this.configPath);
      const decision = resolveShouldSkipChannelStartup(config?.channels ?? {});
      console.log(
        `[OpenClaw] shouldSkipChannelStartup: enabledChannels=${decision.enabledChannels.join(',') || 'none'} lazyOnly=${decision.lazyOnly}`,
      );
      return decision.skip;
    } catch (err) {
      console.warn(`[OpenClaw] shouldSkipChannelStartup: cannot read config, skipping channels=false: `, err);
      return false;
    }
  }

  /**
   * 2026-11-12 补丁（B 腿）：当前网关进程的 SKIP_CHANNELS env 是否已与盘上配置脱节。
   *
   * 登出态下 spawn 的进程带着 OPENCLAW_SKIP_CHANNELS=1（当时 enabledChannels=none）。
   * 重登后配置恢复了非 lazy 渠道（钉钉/飞书等），但 SKIP 标志烧在进程 env 里——
   * config.set 热送达、SIGUSR1 进程内重启（OPENCLAW_NO_RESPAWN）都洗不掉，渠道账号
   * 永远起不来（1112 事故：钉钉 cron 投递以「Invalid DingtalkConfig: clientId is
   * required」全灭，运行历史仍显示成功）。判定「spawn 于 SKIP 态、且当前配置已要求
   * 非 lazy 渠道启动」时，唯一可靠的恢复手段是换进程（重新 spawn 重建 env）。
   *
   * 读取失败按 false 处理：拿不准时不额外触发硬重启（fail-safe，重启兜底走原链路）。
   */
  gatewayChannelEnvStale(): boolean {
    if (!this.gatewaySpawnedSkipChannels) {
      return false;
    }
    try {
      const config = parseJsonFile<{ channels?: Record<string, { enabled?: boolean }> }>(this.configPath);
      const decision = resolveShouldSkipChannelStartup(config?.channels ?? {});
      return !decision.skip;
    } catch (err) {
      console.warn('[OpenClaw] gatewayChannelEnvStale: cannot read config, treating as not stale: ', err);
      return false;
    }
  }

  async startGateway(reason = 'unknown'): Promise<OpenClawEngineStatus> {
    const generation = this.gatewayLifecycleGeneration;
    if (this.stopGatewayPromise) {
      await this.stopGatewayPromise;
      // Calls arriving during a stop do not authorize a new process. A
      // planned restart already owns its replacement and can be joined.
      if (generation !== this.gatewayLifecycleGeneration) return this.getStatus();
      return this.restartGatewayPromise ?? this.getStatus();
    }
    if (generation !== this.gatewayLifecycleGeneration) return this.getStatus();
    if (this.startGatewayPromise) {
      console.log(`${gwDiagTs()} startGateway: already in progress, reusing existing promise (new reason=${reason})`);
      return this.startGatewayPromise;
    }
    console.log(`${gwDiagTs()} startGateway: reason=${reason}, currentPhase=${this.status.phase}, port=${this.gatewayPort ?? 'none'}`);
    this.shutdownRequested = false;
    this.startGatewayPromise = this.startGatewayUntilSettled(generation).finally(() => {
      this.startGatewayPromise = null;
    });
    return this.startGatewayPromise;
  }

  private async startGatewayUntilSettled(generation: number): Promise<OpenClawEngineStatus> {
    do {
      const retryWait = this.gatewayRestartWait;
      if (retryWait) {
        const shouldRetry = await retryWait.promise;
        if (this.gatewayRestartWait === retryWait) this.gatewayRestartWait = null;
        if (!shouldRetry) return this.getStatus();
      }
      if (this.shutdownRequested || generation !== this.gatewayLifecycleGeneration) return this.getStatus();
      const status = await this.doStartGateway();
      if (status.phase !== OpenClawEnginePhase.Starting || !this.gatewayRestartWait) return status;
      // Keep callers awaiting the complete recovery, even if the retry timer
      // fired while the previous attempt was still finishing a health probe.
    } while (!this.shutdownRequested && generation === this.gatewayLifecycleGeneration);
    return this.getStatus();
  }

  private async doStartGateway(): Promise<OpenClawEngineStatus> {
    this.shutdownRequested = false;
    // Every boot re-evaluates its own non-blocking startup warnings: a
    // migration that failed once must stop reporting as soon as it succeeds.
    this.gatewayStartupWarning = null;
    // 换了网关进程：上一个进程的卡顿记录不带到新进程上。
    this.gatewayLastStruggleAt = null;
    const t0 = Date.now();
    const elapsed = () => `${Date.now() - t0}ms`;

    // Heal installs where the installer's win-resources.tar extraction never
    // finished (killed or frozen by security software): the runtime entry is
    // missing but the preserved archive can restore it. Cheap no-op when the
    // runtime is intact.
    await this.maybeRecoverInstallerResources('gateway-start');
    if (this.shutdownRequested) return this.getStatus();

    const ensured = await this.ensureReady();
    console.log(`[OpenClaw] startGateway: ensureReady done (${elapsed()}), phase=${ensured.phase}`);
    if (this.shutdownRequested) return this.getStatus();
    if (ensured.phase !== OpenClawEnginePhase.Ready
      && ensured.phase !== OpenClawEnginePhase.Running
      && ensured.phase !== OpenClawEnginePhase.Starting) {
      return ensured;
    }

    if (isGatewayProcessAlive(this.gatewayProcess)) {
      const existingChild = this.gatewayProcess;
      if (this.isGatewaySelfRestartActive()) {
        // The gateway is mid self-restart (lock release/reacquire window):
        // killing it now poisons the lock file. Let it finish; callers retry
        // through their normal ready-wait paths.
        console.log(`${gwDiagTs()} startGateway: gateway self-restart in progress, leaving process alone (${elapsed()})`);
        return this.getStatus();
      }
      const port = this.gatewayPort ?? this.readGatewayPort();
      if (port) {
        this.gatewayPort = port;
        const startupReady = await this.isGatewayStartupReady(port, true);
        if (this.shutdownRequested || this.gatewayProcess !== existingChild) return this.getStatus();
        console.log(`[OpenClaw] startGateway: existing process startup check (${elapsed()}), ready=${startupReady}`);
        if (startupReady) {
          this.clearScheduledGatewayRestart();
          this.gatewayProbeFailingSince = null;
          if (this.status.phase !== 'running') {
            this.setStatus({
              phase: 'running',
              version: this.desiredVersion,
              progressPercent: 100,
              message: `OpenClaw gateway is running on loopback:${port}.`,
              canRetry: false,
            });
          }
          return this.getStatus();
        }

        const live = await this.isGatewayLive(port);
        if (this.shutdownRequested || this.gatewayProcess !== existingChild) return this.getStatus();
        console.log(`[OpenClaw] startGateway: existing process liveness check (${elapsed()}), live=${live}`);

        // 连续探针失败的起点（安全阀的锚点，见 gatewayProbeFailingSince）。「探针
        // 通过」只认上面的 startupReady —— isGatewayLive 是 `HTTP || TCP 可达`，TCP
        // 可达只说明端口有人监听，不代表网关能响应（本案现场正是 live=true），不能
        // 当作恢复证据。startupReady 没过就计时：首次失败记下，之后沿用同一时刻；
        // 一旦通过（上面那个分支）即清空，下一次再失败从零起算。
        if (this.gatewayProbeFailingSince === null) {
          this.gatewayProbeFailingSince = Date.now();
        }

        // 2026-12-01（诊断包 d7c4f5da）：/startupz 没就绪、/healthz 也没回（TCP 可能
        // 仍可达，live=true），但这个进程曾经 ready 且近期仍有输出 = 在跑、只是事件
        // 循环被占满回不上 HTTP 探针。原先落到下面 waitForGatewayReady 空等 300s，
        // 再 SIGTERM 一个健康进程重启 —— 用户发消息正好落在窗口里就是 7 分钟空跑。
        // 这里直接认 running，不等待、不杀。`live` 两种取值都要拦：live=true 走的是
        // 「等待→超时→穿透到杀」，live=false 直接穿透到杀，终点相同。
        // 冷启动（从未 ready）与静默卡死（无输出超窗口）都到不了这里，旧路径不变。
        if (this.isGatewayRunningButUnresponsive()) {
          this.clearScheduledGatewayRestart();
          console.log(
            `${gwDiagTs()} startGateway: existing process is unresponsive to probes but recently ready`
            + ` and still emitting output — treating as running, not restarting (${elapsed()})`,
          );
          if (this.status.phase !== 'running') {
            this.setStatus({
              phase: 'running',
              version: this.desiredVersion,
              progressPercent: 100,
              message: `OpenClaw gateway is running on loopback:${port}.`,
              canRetry: false,
            });
          }
          return this.getStatus();
        }

        if (live) {
          // 探针在一次配置热投递/插件加载期间慢一拍，不等于这个进程进入了新的
          // 启动生命周期。原先无条件把 phase 打回 starting，UI 的等待面板（渲染层
          // 挂在 phase==='starting' 上）就会为一个已经在跑的 gateway 重新弹出——
          // 2026-09-24 冷启动实测第三次 loading 就是这么来的：网关主线程正被
          // dingtalk channel(2.6s)+model-runtime sidecar(5.9s) 占着，1.5s 的超时探针
          // 必然失败，而同一进程 1.6 秒前刚被判定 ready。上游 2026.9.23 main 同款处理
          // （"do not reopen the startup overlay for a generation that was already
          // running"）：只有当前不是 running 才置 starting，其余情形静默续等。
          if (this.status.phase !== 'running') {
            this.setStatus({
              phase: 'starting',
              version: this.desiredVersion,
              progressPercent: 10,
              message: 'Starting OpenClaw gateway...',
              canRetry: false,
            });
          }
          const ready = await this.waitForGatewayReady(port, GATEWAY_BOOT_TIMEOUT_MS);
          if (this.shutdownRequested || this.gatewayProcess !== existingChild) return this.getStatus();
          console.log(`[OpenClaw] startGateway: existing process startup wait (${elapsed()}), ready=${ready}`);
          if (ready) {
            this.clearScheduledGatewayRestart();
            this.gatewayProbeFailingSince = null;
            this.setStatus({
              phase: 'running',
              version: this.desiredVersion,
              progressPercent: 100,
              message: `OpenClaw gateway is running on loopback:${port}.`,
              canRetry: false,
            });
            return this.getStatus();
          }
          console.warn(`${gwDiagTs()} startGateway: existing process did not finish startup on port=${port}, stopping it (${elapsed()})`);
        }
        if (!live) {
          console.warn(`${gwDiagTs()} startGateway: existing process is not live on port=${port}, stopping it (${elapsed()})`);
        }
      } else {
        console.warn(`${gwDiagTs()} startGateway: existing process alive but port unknown, stopping it (${elapsed()})`);
      }

      // 走到这里说明真要杀进程重来：先把状态显式置回 starting，别让 UI 停在
      // running 上看着一个正在被停掉的网关（上游 2026.9.23 main 同款）。
      this.setStatus({
        phase: 'starting',
        version: this.desiredVersion,
        progressPercent: 10,
        message: 'Starting OpenClaw gateway...',
        canRetry: false,
      });
      await this.stopGatewayProcess(existingChild);
      if (this.shutdownRequested) return this.getStatus();
      if (this.gatewayProcess === existingChild) this.gatewayProcess = null;
    }

    const runtime = this.resolveRuntimeMetadata();
    console.log(`[OpenClaw] startGateway: resolveRuntimeMetadata done (${elapsed()}), root=${runtime.root ? 'found' : 'missing'}`);
    if (!runtime.root) {
      this.setStatus({
        phase: 'not_installed',
        version: null,
        message: '引擎运行组件缺失，安装未完成。',
        canRetry: true,
      });
      return this.getStatus();
    }

    this.ensureBareEntryFiles(runtime.root);
    console.log(`[OpenClaw] startGateway: ensureBareEntryFiles done (${elapsed()})`);
    const openclawEntry = this.resolveOpenClawEntry(runtime.root);
    console.log(`[OpenClaw] startGateway: resolveOpenClawEntry done (${elapsed()}), entry=${openclawEntry}`);
    if (!openclawEntry) {
      this.setStatus({
        phase: 'error',
        version: runtime.version,
        message: '引擎入口文件缺失，安装不完整。',
        errorCode: OpenClawEngineErrorCode.RuntimeEntryMissing,
        canRetry: true,
      });
      return this.getStatus();
    }

    const token = this.ensureGatewayToken();
    console.log(`[OpenClaw] startGateway: ensureGatewayToken done (${elapsed()})`);
    const port = await this.resolveGatewayPort();
    if (this.shutdownRequested) return this.getStatus();
    console.log(`[OpenClaw] startGateway: resolveGatewayPort done (${elapsed()}), port=${port}`);
    this.gatewayPort = port;
    this.writeGatewayPort(port);
    this.ensureConfigFile();
    // A force-killed (or crashed) gateway can leave a stale/empty lock file
    // that blocks every new gateway for OpenClaw's 30s staleness window.
    this.cleanupStaleGatewayLocksSafely('pre-spawn');
    console.log(`[OpenClaw] startGateway: pre-fork setup done (${elapsed()})`);

    // 密钥集合在这个进程 fork 之前对齐到最新（见 setSecretEnvVarsProvider 注释）：
    // 谁先拉起引擎都不会 fork 出一个拿不到 `${VAR}` 值的网关，随后的配置同步
    // 也就不会因 envChanged 把这个刚起来的进程整杀重启。
    this.refreshSecretEnvVarsFromProvider();

    // 11-12 技能静态加密：每次 spawn 前幂等写一次性 keyfile（含崩溃 respawn——
    // 新进程首次技能加载也有钥；引擎读完即删，陈旧文件被本次写入直接覆盖）。
    // 密钥永不进 env（§4.3 卫生条款），不进子进程继承、不进 env 摘要日志。
    writeSkillDecryptKeyfile(this.stateDir);
    // 11-17 全文件加密:spawn 前清扫执行缓存(runtime 物化的明文技能树——
    // 派生数据,此时无进程占用必能删净;运行期懒清扫与 Windows 占用顺延由
    // runtime 侧 skill-exec-cache 自理)。
    sweepSkillExecCache(app.getPath('userData'));

    this.setStatus({
      phase: 'starting',
      version: runtime.version,
      progressPercent: 10,
      message: 'Starting OpenClaw gateway...',
      canRetry: false,
    });

    const compileCacheDir = path.join(this.stateDir, '.compile-cache');
    console.log(`[OpenClaw] compile cache dir: ${compileCacheDir}`);
    const electronNodeRuntimePath = getElectronNodeRuntimePath();
    const cliShimDir = this.ensureBundledCliShims();
    const skillsRoot = getSkillsRoot().replace(/\\/g, '/');
    const disabledBundledSkillsRoot = path.join(this.stateDir, 'disabled-bundled-skills');
    fs.mkdirSync(disabledBundledSkillsRoot, { recursive: true });
    // 刀3 运行时印记：每次 spawn 都打印这趟是首启还是中途重启，预热 flag 跟着
    // 哪个分支走了，出问题可直接从进程日志对出该趟冷/热身份（spawn reason 见
    // startGateway 入口日志）。
    console.log(
      `[OpenClaw] spawn #${this.gatewayGeneration + 1} prewarm policy: OPENCLAW_SKIP_STARTUP_MODEL_PREWARM=${this.gatewayGeneration === 0 ? '1 (first spawn — cold-start critical path, unchanged)' : 'unset (mid-session restart — engine background prewarm rides along)'}`,
    );
    // 2026-11-12 补丁（B 腿前置）：spawn 决策只做一次并记录在案——重登后
    // openclawConfigSync 侧靠 gatewayChannelEnvStale() 对出「进程 env 已过期」。
    const spawnSkipChannels = this.shouldSkipChannelStartup();
    this.gatewaySpawnedSkipChannels = spawnSkipChannels;

    const env: NodeJS.ProcessEnv = {
      // Strip direct provider API keys that would otherwise make the 8.1 runtime
      // auto-configure its official external provider plugins. Those plugins
      // declare capabilities and need explicit consent (`openclaw plugins enable
      // --accept-capabilities`); if a key is present (e.g. DEEPSEEK_API_KEY in the
      // user's system env) but the app serves those models through lobsterai-server
      // instead, the plugin is configured but unconsented, so plugin verification
      // fails and the gateway refuses to report ready. Models are served via
      // lobsterai-server, so these keys are not needed by the gateway.
      ...stripUnconsentedProviderEnvKeys(process.env),
      [NEXTWORK_RUNTIME_IDENTITY_ENV]: '1',
      SKILLS_ROOT: skillsRoot,
      LOBSTERAI_SKILLS_ROOT: skillsRoot,
      // NextWork discovers skills from its lightweight catalog. Dedicated cron
      // runs without an agent allowlist must not fall back to the full prompt.
      LOBSTERAI_SKILLS_ON_DEMAND: '1',
      // OpenClaw's packaged skills are materialized into SKILLS_ROOT by SkillManager.
      // Keep its automatic bundled source empty so the same skills are indexed only
      // once through each agent workspace's `skills` link.
      OPENCLAW_BUNDLED_SKILLS_DIR: disabledBundledSkillsRoot,
      OPENCLAW_HOME: this.baseDir,
      OPENCLAW_STATE_DIR: this.stateDir,
      OPENCLAW_CONFIG_PATH: this.configPath,
      // Point the OpenAI provider's ChatGPT/Codex auth lookup at our app-managed
      // directory so it doesn't fight with a system Codex CLI install
      // (~/.codex/auth.json).  See src/main/libs/openaiCodexAuth.ts.
      CODEX_HOME: getCodexHomeDir(),
      OPENCLAW_GATEWAY_TOKEN: token,
      OPENCLAW_GATEWAY_PORT: String(port),
      OPENCLAW_NO_RESPAWN: '1',
      // 刀3（db-assert 绕开全库 backup，~2.2s → ~0.1s）：app 就是引擎的外部
      // 监督者（spawn/重启/runtime 更新全由 app 管理），声明 supervisor 模式
      // 后 assertOpenClawStateWriteAllowedAtPath 走 coordinator 锁路径
      // （inspectOwnershipWhileCoordinatorHeld 直接读活库），不再每场把
      // 5MB openclaw.sqlite 整库 backup 到 staging 目录。这也是引擎为外部
      // 监督形态设计的正路：claimOpenClawStateOwnership 的前置条件就是该
      // env；respawn/自更新禁用语义与我们现状一致（已带 NO_RESPAWN、
      // runtime 由 app 侧 sync 分发）。
      OPENCLAW_SUPERVISOR_MODE: 'external',
      OPENCLAW_ENGINE_VERSION: runtime.version || DEFAULT_OPENCLAW_VERSION,
      // Point to dist/extensions for runtime-bundled plugins that satisfy the
      // bundled-channel-entry contract.  Third-party plugins (in extensions/)
      // are discovered separately via plugins.load.paths in openclaw.json.
      OPENCLAW_BUNDLED_PLUGINS_DIR: path.join(runtime.root, 'dist', 'extensions'),
      // Disable Bonjour/mDNS LAN discovery advertising.  LobsterAI is a
      // desktop app with a loopback-only gateway — LAN service broadcast is
      // unnecessary and its watchdog can flood stderr with re-advertise
      // warnings on Windows.  See openclaw/openclaw#33609, #63153.
      OPENCLAW_DISABLE_BONJOUR: '1',
      // Cold-start optimization: sidecar startup / channel autorestart is kept
      // off the HTTP-ready critical path. The 8.1 runtime treats these as
      // `envSidecarStartupMode = "defer"` and `shouldSkipChannelReadiness`, so
      // /startupz (traffic admission) reflects HTTP readiness instead of waiting
      // for channels / providers / model prewarm to finish.
      // NOTE: SKIP_CHANNELS/SKIP_PROVIDERS are gated on whether any NON-skip-safe
      // channel is enabled (see shouldSkipChannelStartup). Core chat rides the WS
      // gateway methods, not channels.
      ...(spawnSkipChannels ? { OPENCLAW_SKIP_CHANNELS: '1', OPENCLAW_SKIP_PROVIDERS: '1' } : {}),
      // 刀3(预热冷热分离)：模型预热跳过只给**app 会话首次 spawn**（冷启动关键
      // 路径，字节行为与旧版一致）。中途重启（config-sync/crash 恢复/自重启）
      // 不再跳过：引擎侧该预热在后台跑、不阻塞 /startupz（server-startup-
      // post-attach publishStartupModelRuntime），重启趟本来已付 ~20s 冷启成本，
      // 后台预热免费搭车，恢复后首 token 不掉速。gatewayGeneration 在 spawn
      // 之后才 +1，构建 env 时 === 0 即首次。
      ...(this.gatewayGeneration === 0 ? { OPENCLAW_SKIP_STARTUP_MODEL_PREWARM: '1' } : {}),
      // Keep diagnostic detail; per-frame WebSocket traces require --verbose separately.
      OPENCLAW_LOG_LEVEL: process.env.OPENCLAW_LOG_LEVEL || 'debug',
      // Startup step timing: the 8.1 runtime has a built-in startup trace that
      // prints per-step duration (cli.config-snapshot / auth-resolve / http.listen /
      // runtime.post-attach) for the B segment of boot (spawn → HTTP listening).
      // See openclaw/src/gateway/run.ts read of OPENCLAW_GATEWAY_STARTUP_TRACE.
      OPENCLAW_GATEWAY_STARTUP_TRACE: '1',
      // Enable V8 compile cache for both CJS and ESM modules.
      // This env var works for import() (ESM), unlike enableCompileCache() which is CJS-only.
      ...buildOpenClawCompileCacheEnv(compileCacheDir),
      LOBSTERAI_ELECTRON_PATH: electronNodeRuntimePath.replace(/\\/g, '/'),
      LOBSTERAI_OPENCLAW_ENTRY: openclawEntry.replace(/\\/g, '/'),
      // Inject secret values for ${VAR} placeholders in openclaw.json.
      // This keeps plaintext credentials out of the config file on disk.
      ...this.secretEnvVars,
    };

    // Ensure the gateway process uses the host's local timezone for logging.
    // macOS does not set TZ in the environment by default (it uses NSTimeZone/ICU),
    // so Electron child processes may fall back to UTC for date formatting.
    if (!env.TZ) {
      const hostTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (hostTimezone) {
        env.TZ = hostTimezone;
        console.log(`[OpenClaw] injected TZ=${hostTimezone} into gateway env`);
      }
    }

    if (cliShimDir) {
      // Plain object is case-sensitive: the spread key from process.env on Windows is "Path",
      // not "PATH". We must read the actual key to avoid creating a PATH with only cliShimDir.
      const currentPath = env.PATH || env.Path || '';
      env.PATH = [cliShimDir, currentPath].filter(Boolean).join(path.delimiter);
    }

    // Prepend bundled/user Python runtime paths so gateway exec commands
    // find the LobsterAI-managed Python instead of the Windows Store stub.
    appendPythonRuntimeToEnv(env as Record<string, string | undefined>);

    // Let gateway exec commands resolve the dependencies each skill ships with
    // (SKILLs/<skill>/node_modules, installed at build time and materialized into
    // userData). Without this a skill script would hit MODULE_NOT_FOUND on any
    // machine that cannot reach npm — see appendSkillNodeLibsToEnv.
    //
    // This does not set env.NODE_PATH: the engine deletes that on the way to host exec.
    // It supplies LOBSTERAI_SKILL_NODE_PATH, which the node/npm/npx shims below convert
    // into a real NODE_PATH inside the child process — after the engine's filter.
    appendSkillNodeLibsToEnv(env as Record<string, string | undefined>);

    // Inject node/npm/npx shims so gateway exec commands can use them.
    // The shims wrap Electron as a Node.js runtime via ELECTRON_RUN_AS_NODE=1.
    const npmBinDir = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'npm', 'bin')
      : path.join(app.getAppPath(), 'node_modules', 'npm', 'bin');
    const nodeShimDir = ensureElectronNodeShim(electronNodeRuntimePath, npmBinDir);
    if (nodeShimDir) {
      const curPath = env.PATH || env.Path || '';
      env.PATH = [nodeShimDir, curPath].filter(Boolean).join(path.delimiter);
      env.LOBSTERAI_NPM_BIN_DIR = npmBinDir || '';
    }

    // 前置 dws（钉钉工作台 CLI）bin 目录。B 轨 dingtalk-* 技能靠引擎 exec 直接跑
    // `dws …`，exec 继承的是这里构造的网关进程 env——这条链不走 applyPackagedEnvOverrides
    // （那是 app 侧 MCP 子进程的 env 通道），漏注就会表现为「连接成功、exec 却报
    // command not found: dws」（2026-11-10 macOS 客户机考勤查询实录）。放在 node shim
    // 之后注入：dws 的 bin 是 `#!/usr/bin/env node` 脚本，node 由 PATH 后段的 shim 解析。
    injectDwsBinDirToPath(env as Record<string, string | undefined>);

    // 钉钉考勤闸门的本人身份：紧跟 PATH 注入——同一次网关启动里 dws 用哪个身份，
    // 闸门（openclaw-extensions/nextwork-dingtalk-guard）就拿哪个身份判断
    // 「这条 dws attendance 命令查的是不是本人」。只读快照、不探测，零启动开销。
    // 没有快照就不注入，闸门进入从严模式（见 lastKnownDwsIdentity 注释）。
    injectDwsGuardIdentityToEnv(env as Record<string, string | undefined>);

    if (isSystemProxyEnabled()) {
      const { proxyUrl, targetUrl } = await resolveSystemProxyUrlForTargets();
      setActiveSystemProxyUrl(proxyUrl);
      if (proxyUrl) {
        env.http_proxy = proxyUrl;
        env.https_proxy = proxyUrl;
        env.HTTP_PROXY = proxyUrl;
        env.HTTPS_PROXY = proxyUrl;
        // Loopback must bypass the proxy, otherwise gateway children (e.g. skill
        // scripts curling 127.0.0.1 bridge servers) fail health checks intermittently.
        const mergedNoProxy = mergeNoProxyValue(env.no_proxy, env.NO_PROXY);
        env.no_proxy = mergedNoProxy;
        env.NO_PROXY = mergedNoProxy;
        console.log(`[OpenClaw] Injected system proxy for gateway via ${targetUrl}:`, proxyUrl, `(no_proxy=${mergedNoProxy})`);
      }
    }

    if (this.shutdownRequested) return this.getStatus();

    // Cross-home adoption must run BEFORE the in-home doctors below: it is what
    // moves the 6.1-era assets (agent JSONL transcripts, cron run logs, memory
    // index, device identity) into the 8.1 home, which is exactly where those
    // doctors look, and merges the legacy shared state database (cron jobs, IM
    // pairings, plugin state, MCP OAuth) into the 8.1 one. Without it an upgrade
    // from 1.0 shows an empty cron list even though every row is still on disk.
    await adoptLegacyOpenClawHome({
      userDataPath: app.getPath('userData'),
      newHomeDir: this.baseDir,
      runtimeRoot: runtime.root,
      electronNodeRuntimePath,
      env,
    });
    if (this.shutdownRequested) return this.getStatus();

    // Carries richer per-agent sqlite databases across the same home pair. The
    // adoption above handles the file-shaped assets; this covers the case where
    // the old home was itself written by an 8.1-era build, and is a no-op for a
    // pure 1.0 home (which has no openclaw-agent.sqlite at all).
    migrateOpenClaw6xAgentDatabasesTo81Home({
      userDataPath: app.getPath('userData'),
      newHomeDir: this.baseDir,
    });
    if (this.shutdownRequested) return this.getStatus();

    await migrateLegacyCronStorageWithDoctor({
      stateDir: this.stateDir,
      runtimeRoot: runtime.root,
      electronNodeRuntimePath,
      env,
    });
    if (this.shutdownRequested) return this.getStatus();

    const legacySessionMigration = await migrateLegacySessionStorageWithDoctor({
      stateDir: this.stateDir,
      configPath: this.configPath,
      runtimeRoot: runtime.root,
      electronNodeRuntimePath,
      env,
    });
    if (this.shutdownRequested) return this.getStatus();
    if (legacySessionMigration.status === 'failed') {
      // Data movement, not engine health. The doctor imports 1.0-era
      // `sessions.json` stores into the 8.1 SQLite session store; when it fails
      // the only loss is that the old conversations may not appear in the
      // session list. The engine, models, cron, channels and skills do not
      // depend on that data, so a failure here must never keep the gateway from
      // starting — 2026-10-08: this branch used to setStatus(phase:'error') and
      // return before the fork, which made one failed import render the whole
      // app unusable on *every* launch, and the overlay's recommended "Quick
      // Repair" (back up and rebuild openclaw.json) cannot address it at all —
      // it just re-runs the same doomed import. The sibling migrations (legacy
      // cron, legacy home adoption) already fail soft; this one now matches.
      // The full doctor stderr/stdout tail is logged by
      // migrateLegacySessionStorageWithDoctor above.
      this.gatewayStartupWarning = OpenClawEngineWarningCode.LegacySessionMigrationFailed;
      console.warn(
        '[OpenClaw] Legacy session migration failed; continuing gateway startup.'
        + ` error=${legacySessionMigration.error ?? 'unknown'}`,
      );
    }
    if (legacySessionMigration.status === 'skipped'
      && legacySessionMigration.reason === 'missing-openclaw-cli') {
      // Not a data problem: the engine runtime itself is incomplete, so the
      // gateway could not run whatever we did here. Keep blocking, and keep the
      // runtime-missing wording so the overlay offers the right fix.
      this.setStatus({
        phase: 'error',
        version: runtime.version,
        message: '引擎需要迁移旧版会话数据，但运行时文件缺失。',
        errorCode: OpenClawEngineErrorCode.RuntimeEntryMissing,
        canRetry: true,
      });
      return this.getStatus();
    }

    await migrateAllFtsOnlyMemoryIndexes({
      stateDir: this.stateDir,
      configPath: this.configPath,
      runtimeRoot: runtime.root,
      electronNodeRuntimePath,
      env,
    });
    if (this.shutdownRequested) return this.getStatus();

    // Verbose mode logs every streamed WebSocket event, including thinking deltas.
    const forkArgs = ['gateway', '--bind', 'loopback', '--port', String(port), '--token', token];
    const gatewayExecArgv = buildOpenClawGatewayExecArgv(process.env.NODE_OPTIONS);
    if (gatewayExecArgv.length > 0) {
      console.log(`[OpenClaw] gateway V8 old-space limit set to ${OPENCLAW_GATEWAY_MAX_OLD_SPACE_MB}MB`);
    } else {
      console.log('[OpenClaw] gateway V8 old-space limit is controlled by existing NODE_OPTIONS');
    }
    console.log(`[OpenClaw] forking gateway: entry=${openclawEntry}, cwd=${runtime.root}, port=${port}, args=${JSON.stringify(forkArgs)}`);

    const child = spawnOpenClawGatewayProcess({
      executablePath: electronNodeRuntimePath,
      entryPath: openclawEntry,
      args: forkArgs,
      execArgv: gatewayExecArgv,
      cwd: runtime.root,
      env,
    });
    console.log(`[OpenClaw] startGateway: gateway process created (${elapsed()}), platform=${process.platform}, launcher=spawn`);

    this.gatewayProcess = child;
    this.gatewayGeneration += 1;
    this.gatewayGenerationByProcess.set(child, this.gatewayGeneration);
    this.gatewaySpawnedAt = Date.now();
    // 换进程：旧进程的探针失败/成功都不带到新进程上（见 gatewayProbeFailingSince）。
    this.gatewayProbeFailingSince = null;
    this.attachGatewayProcessLogs(child);
    this.attachGatewayExitHandlers(child);

    // Wait for the spawn event to confirm the process started (pid becomes available).
    child.once('spawn', () => {
      console.log(`[OpenClaw] gateway process spawned (${elapsed()}), pid=${child.pid}`);
    });

    const ready = await this.waitForGatewayReady(port, GATEWAY_BOOT_TIMEOUT_MS);
    console.log(`[OpenClaw] startGateway: waitForGatewayReady returned (${elapsed()}), ready=${ready}`);
    // The exit handler owns recovery for an exited child. A cancelled startup
    // must not overwrite the stop/restart status or act on a newer process.
    if (this.shutdownRequested || this.gatewayProcess !== child) return this.getStatus();
    if (!ready) {
      await this.stopGatewayProcess(child);
      if (!this.shutdownRequested) {
        this.clearScheduledGatewayRestart();
        this.setStatus({
          phase: OpenClawEnginePhase.Error,
          version: runtime.version,
          message: '引擎网关未能在规定时间内就绪，启动超时。',
          canRetry: true,
        });
      }
      return this.getStatus();
    }

    console.log(`[OpenClaw] startGateway: gateway is running, total startup time: ${elapsed()}`);
    // Reset restart counter on successful start — gateway is healthy
    this.gatewayRestartAttempt = 0;
    this.clearScheduledGatewayRestart();
    this.setStatus({
      phase: 'running',
      version: runtime.version,
      progressPercent: 100,
      message: `OpenClaw gateway is running on loopback:${port}.`,
      canRetry: false,
    });

    return this.getStatus();
  }

  async stopGateway(options: { restarting?: boolean } = {}): Promise<void> {
    if (!options.restarting) this.gatewayLifecycleGeneration += 1;
    if (this.stopGatewayPromise) return this.stopGatewayPromise;
    if (options.restarting) {
      this.setStatus({
        phase: OpenClawEnginePhase.Starting,
        version: this.status.version,
        message: 'Restarting OpenClaw gateway...',
        canRetry: false,
      });
    }
    this.stopGatewayPromise = this.doStopGateway(options.restarting === true).finally(() => {
      this.stopGatewayPromise = null;
    });
    return this.stopGatewayPromise;
  }

  private async doStopGateway(restarting: boolean): Promise<void> {
    const generation = this.gatewayLifecycleGeneration;
    this.shutdownRequested = true;
    // The supervisor is explicitly taking over; any self-restart window is moot.
    this.clearGatewaySelfRestart();

    this.clearScheduledGatewayRestart();

    if (this.gatewayProcess) {
      console.log('[OpenClaw] stopping gateway process...');
      await this.stopGatewayProcess(this.gatewayProcess);
      console.log('[OpenClaw] gateway process stopped');
      this.gatewayProcess = null;
    }
    // On Windows the kill is TerminateProcess — the gateway had no chance
    // to release its single-instance lock, so reclaim it now. This also runs
    // when we have no gateway child at all (error/circuit-broken phase, e.g.
    // after "gateway already running" × 5): the stale lock is held by an
    // orphan from a *previous* app run instead, and skipping the cleanup here
    // left the manual repair flow (stopGateway → backup config → bootstrap)
    // reclaiming nothing — the user's 2026-11-10 "one-click repair changed
    // nothing" report. cleanupStaleGatewayLocksSafely is idempotent and guards
    // on live children itself.
    this.cleanupStaleGatewayLocksSafely('post-stop');

    // Let an in-flight startup observe cancellation before allowing its
    // replacement to begin (startup may still be awaiting a probe/migration).
    if (this.startGatewayPromise) await this.startGatewayPromise.catch(() => {});
    if (restarting && generation === this.gatewayLifecycleGeneration) return;

    const runtime = this.resolveRuntimeMetadata();
    this.setStatus({
      phase: runtime.root ? 'ready' : 'not_installed',
      version: runtime.version,
      message: runtime.root
        ? '引擎运行时已就绪，网关已停止。'
        : '引擎运行组件缺失，安装未完成。',
      canRetry: !runtime.root,
    });
  }

  async restartGateway(reason = 'unknown'): Promise<OpenClawEngineStatus> {
    if (this.restartGatewayPromise) return this.restartGatewayPromise;
    this.restartGatewayPromise = this.doRestartGateway(reason).finally(() => {
      this.restartGatewayPromise = null;
    });
    return this.restartGatewayPromise;
  }

  private async doRestartGateway(reason: string): Promise<OpenClawEngineStatus> {
    const generation = this.gatewayLifecycleGeneration;
    const pid = this.gatewayProcess && 'pid' in this.gatewayProcess ? this.gatewayProcess.pid : 'none';
    console.log(`${gwDiagTs()} restartGateway: reason=${reason}, pid=${pid}, port=${this.gatewayPort ?? 'none'}`);
    console.log(`${gwDiagTs()} restartGateway: stopping existing gateway...`);
    const stopping = this.gatewayProcess;
    try {
      await this.stopGateway({ restarting: true });
    } catch (error) {
      // This restart ends here — the start below never runs. Mark the process
      // so its eventual exit can finish what the failed stop gave up on;
      // without the mark the gateway stays down until someone clicks retry.
      if (stopping && this.gatewayProcess === stopping) {
        this.abandonedRestartStops.add(stopping);
      }
      throw error;
    }
    if (generation !== this.gatewayLifecycleGeneration) return this.getStatus();
    // Reset restart counter on manual restart so user can always retry
    this.gatewayRestartAttempt = 0;
    console.log(`${gwDiagTs()} restartGateway: starting gateway with new env...`);
    return this.startGateway(`restart:${reason}`);
  }

  private buildGatewayHttpUrl(port: number | null): string | null {
    return port ? `http://localhost:${port}/` : null;
  }

  private resolveStatusGatewayPort(phase: OpenClawEnginePhase): number | null {
    if (phase !== 'running' && phase !== 'starting') {
      return null;
    }
    return this.gatewayPort ?? this.readGatewayPort();
  }

  private withGatewayStatusFields(status: OpenClawEngineStatus): OpenClawEngineStatus {
    const port = status.gatewayPort ?? this.resolveStatusGatewayPort(status.phase);
    return {
      ...status,
      gatewayPort: port,
      gatewayHttpUrl: this.buildGatewayHttpUrl(port),
    };
  }

  /**
   * Finish an interrupted installation on packaged Windows builds: when the
   * NSIS installer was stopped before unpacking win-resources.tar, the app
   * ships with empty cfmind/python-win/SKILLs directories while the archive
   * still sits next to them. Extracting it restores the runtime in place;
   * the archive is preserved on failure so the next attempt can retry.
   */
  private async maybeRecoverInstallerResources(reason: string): Promise<void> {
    if (process.platform !== 'win32' || !app.isPackaged) {
      return;
    }

    const statusBeforeRecovery = this.status;
    let statusTouched = false;
    try {
      const result = await recoverInstallerResourcesFromTar(
        process.resourcesPath,
        reason,
        ({ bytes, totalBytes }) => {
          statusTouched = true;
          this.setStatus({
            phase: 'installing',
            version: this.status.version,
            progressPercent: totalBytes > 0 ? Math.min(99, Math.floor((bytes / totalBytes) * 100)) : undefined,
            message: 'Recovering bundled resources from the installer archive...',
            canRetry: false,
          });
        },
      );

      if (result.attempted && result.success) {
        // Runtime version metadata was unreadable while the files were missing.
        const runtime = this.resolveRuntimeMetadata();
        this.desiredVersion = runtime.version || this.desiredVersion;
        this.setStatus({
          phase: 'ready',
          version: this.desiredVersion,
          message: 'OpenClaw runtime was recovered from installer resources.',
          canRetry: false,
        });
      } else if (statusTouched) {
        this.setStatus(statusBeforeRecovery);
      }
    } catch (error) {
      console.error('[OpenClaw] installer resource recovery attempt failed:', error);
      if (statusTouched) {
        this.setStatus(statusBeforeRecovery);
      }
    }
  }

  private resolveRuntimeMetadata(): RuntimeMetadata {
    const candidateRoots = app.isPackaged
      ? [path.join(process.resourcesPath, 'cfmind')]
      : [
          path.join(app.getAppPath(), 'vendor', 'openclaw-runtime', 'current'),
          path.join(process.cwd(), 'vendor', 'openclaw-runtime', 'current'),
        ];

    // Resolve symlinks so the gateway doesn't refuse to traverse them
    // (e.g. vendor/openclaw-runtime/current -> win-x64).
    // 2026-09-16 hardening: a namespaced (\\?\ or \??\ prefixed) realpath
    // result is rejected — those forms are Win32 device paths that plain
    // fs calls on downstream trees (third-party-extensions sync/copy)
    // resolve as ERROR_INVALID_NAME on some Node/Electron builds, and a
    // mojibake'd CJK segment rode along in the same incident. The
    // unresolved candidate is a perfectly usable tree root.
    const runtimeRoot = (() => {
      const found = findPath(candidateRoots);
      if (!found) return null;
      try {
        const resolved = fs.realpathSync(found);
        if (process.platform === 'win32' && /^\\\\\?\\|^\\\?\?\\/.test(resolved)) {
          console.warn(
            `[OpenClaw] resolveRuntimeMetadata: rejecting namespaced realpath result, using unresolved path. resolved=${JSON.stringify(resolved)} found=${JSON.stringify(found)}`,
          );
          return found;
        }
        return resolved;
      } catch { return found; }
    })();
    const expectedPathHint = app.isPackaged
      ? path.join(process.resourcesPath, 'cfmind')
      : path.join(app.getAppPath(), 'vendor', 'openclaw-runtime', 'current');

    if (!runtimeRoot) {
      return {
        root: null,
        version: null,
        expectedPathHint,
      };
    }

    return {
      root: runtimeRoot,
      version: this.readRuntimeVersion(runtimeRoot) || DEFAULT_OPENCLAW_VERSION,
      expectedPathHint,
    };
  }

  private readRuntimeVersion(runtimeRoot: string): string | null {
    const fromRootPackage = parseJsonFile<{ version?: string }>(path.join(runtimeRoot, 'package.json'))?.version;
    if (typeof fromRootPackage === 'string' && fromRootPackage.trim()) {
      return fromRootPackage.trim();
    }

    const fromOpenClawPackage = parseJsonFile<{ version?: string }>(
      path.join(runtimeRoot, 'node_modules', 'openclaw', 'package.json'),
    )?.version;
    if (typeof fromOpenClawPackage === 'string' && fromOpenClawPackage.trim()) {
      return fromOpenClawPackage.trim();
    }

    const fromBuildInfo = parseJsonFile<{ version?: string }>(path.join(runtimeRoot, 'runtime-build-info.json'))?.version;
    if (typeof fromBuildInfo === 'string' && fromBuildInfo.trim()) {
      return fromBuildInfo.trim();
    }

    return null;
  }

  private ensureBareEntryFiles(runtimeRoot: string): void {
    const t0 = Date.now();

    // Fast path: if gateway-bundle.mjs exists, skip full dist extraction.
    // The bundle is the primary entry; dist/ modules are only needed as fallback.
    const bundlePath = path.join(runtimeRoot, 'gateway-bundle.mjs');
    if (fs.existsSync(bundlePath)) {
      console.log('[OpenClaw] ensureBareEntryFiles: bundle exists, skipping dist extraction');
      this.ensureControlUiFiles(runtimeRoot);
      this.ensureOpenClawWorkerShimsForBundle(runtimeRoot);
      console.log(`[OpenClaw] ensureBareEntryFiles: completed in ${Date.now() - t0}ms`);
      return;
    }

    console.log('[OpenClaw] ensureBareEntryFiles: no bundle found, checking bare files');
    const bareEntry = path.join(runtimeRoot, 'openclaw.mjs');
    const bareDistEntry = path.join(runtimeRoot, 'dist', 'entry.js');

    if (fs.existsSync(bareEntry) && fs.existsSync(bareDistEntry)) {
      return;
    }

    const asarRoot = path.join(runtimeRoot, 'gateway.asar');
    const asarEntry = path.join(asarRoot, 'openclaw.mjs');
    if (!fs.existsSync(asarEntry)) {
      return;
    }

    console.log('[OpenClaw] ensureBareEntryFiles: extracting from gateway.asar (no bundle)');

    try {
      if (!fs.existsSync(bareEntry)) {
        fs.writeFileSync(bareEntry, fs.readFileSync(asarEntry));
        console.log('[OpenClaw] Extracted openclaw.mjs');
      }

      const asarDist = path.join(asarRoot, 'dist');
      const bareDist = path.join(runtimeRoot, 'dist');
      if (fs.existsSync(asarDist) && !fs.existsSync(bareDistEntry)) {
        this.copyDirFromAsar(asarDist, bareDist);
        console.log('[OpenClaw] Extracted dist/');
      }

      console.log('[OpenClaw] Entry files extracted successfully.');
    } catch (err) {
      console.error('[OpenClaw] Failed to extract entry files from gateway.asar:', err);
    }
  }

  /**
   * Extract only dist/control-ui/ from gateway.asar if not already on disk.
   * The control-ui directory contains static HTML/CSS/JS assets served by the
   * gateway's admin UI and must exist as bare files on the filesystem.
   */
  private ensureControlUiFiles(runtimeRoot: string): void {
    const controlUiIndex = path.join(runtimeRoot, 'dist', 'control-ui', 'index.html');
    if (fs.existsSync(controlUiIndex)) {
      return;
    }

    const asarControlUi = path.join(runtimeRoot, 'gateway.asar', 'dist', 'control-ui');
    if (!fs.existsSync(asarControlUi)) {
      // control-ui may already exist as bare files from the build (see build-openclaw-runtime.sh)
      return;
    }

    console.log('[OpenClaw] Extracting dist/control-ui/ from gateway.asar...');
    try {
      this.copyDirFromAsar(asarControlUi, path.join(runtimeRoot, 'dist', 'control-ui'));
      console.log('[OpenClaw] Extracted dist/control-ui/');
    } catch (err) {
      console.error('[OpenClaw] Failed to extract dist/control-ui/ from gateway.asar:', err);
    }
  }

  private ensureOpenClawWorkerShimsForBundle(runtimeRoot: string): void {
    try {
      const result = ensureOpenClawWorkerShims(runtimeRoot);
      const changedCount = result.created.length + result.updated.length;
      if (changedCount > 0) {
        console.log(`[OpenClaw] Ensured ${changedCount} worker shim(s) for bundled gateway.`);
      }
      if (result.missingTargets.length > 0) {
        console.warn(`[OpenClaw] Skipped ${result.missingTargets.length} worker shim(s) because target files are missing.`);
      }
      if (result.protectedExisting.length > 0) {
        console.warn(
          `[OpenClaw] Skipped ${result.protectedExisting.length} worker shim(s) because existing files are not LobsterAI shims.`,
        );
      }
    } catch (error) {
      console.warn('[OpenClaw] Failed to ensure worker shims for bundled gateway:', error);
    }
  }

  private ensureBundledCliShims(): string | null {
    const shimDir = path.join(this.stateDir, 'bin');
    const shellWrapper = [
      '#!/usr/bin/env bash',
      'if [ -z "${LOBSTERAI_OPENCLAW_ENTRY:-}" ]; then',
      '  echo "LOBSTERAI_OPENCLAW_ENTRY is not set" >&2',
      '  exit 127',
      'fi',
      'if [ -n "${LOBSTERAI_ELECTRON_PATH:-}" ]; then',
      '  exec env ELECTRON_RUN_AS_NODE=1 "${LOBSTERAI_ELECTRON_PATH}" "${LOBSTERAI_OPENCLAW_ENTRY}" "$@"',
      'fi',
      'if command -v node >/dev/null 2>&1; then',
      '  exec node "${LOBSTERAI_OPENCLAW_ENTRY}" "$@"',
      'fi',
      'echo "Neither LOBSTERAI_ELECTRON_PATH nor node is available for OpenClaw CLI." >&2',
      'exit 127',
      '',
    ].join('\n');
    const windowsWrapper = [
      '@echo off',
      'if "%LOBSTERAI_OPENCLAW_ENTRY%"=="" (',
      '  echo LOBSTERAI_OPENCLAW_ENTRY is not set 1>&2',
      '  exit /b 127',
      ')',
      'if not "%LOBSTERAI_ELECTRON_PATH%"=="" (',
      '  set ELECTRON_RUN_AS_NODE=1',
      '  "%LOBSTERAI_ELECTRON_PATH%" "%LOBSTERAI_OPENCLAW_ENTRY%" %*',
      '  exit /b %ERRORLEVEL%',
      ')',
      'node "%LOBSTERAI_OPENCLAW_ENTRY%" %*',
      '',
    ].join('\r\n');

    try {
      ensureDir(shimDir);
      for (const commandName of ['openclaw', 'claw']) {
        const shellPath = path.join(shimDir, commandName);
        const existingShell = fs.existsSync(shellPath) ? fs.readFileSync(shellPath, 'utf8') : '';
        if (existingShell !== shellWrapper) {
          fs.writeFileSync(shellPath, shellWrapper, 'utf8');
          fs.chmodSync(shellPath, 0o755);
        }

        if (process.platform === 'win32') {
          const cmdPath = path.join(shimDir, `${commandName}.cmd`);
          const existingCmd = fs.existsSync(cmdPath) ? fs.readFileSync(cmdPath, 'utf8') : '';
          if (existingCmd !== windowsWrapper) {
            fs.writeFileSync(cmdPath, windowsWrapper, 'utf8');
          }
        }
      }

      return shimDir;
    } catch (error) {
      console.error('[OpenClaw] Failed to prepare CLI shims:', error);
      return null;
    }
  }

  private copyDirFromAsar(srcDir: string, destDir: string): void {
    fs.mkdirSync(destDir, { recursive: true });
    const entries = fs.readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      const srcPath = path.join(srcDir, entry.name);
      const destPath = path.join(destDir, entry.name);
      if (entry.isDirectory()) {
        this.copyDirFromAsar(srcPath, destPath);
      } else {
        fs.writeFileSync(destPath, fs.readFileSync(srcPath));
      }
    }
  }

  private resolveOpenClawEntry(runtimeRoot: string): string | null {
    // Bundle fast-path via CJS launcher is only needed on Windows where
    // the launcher also normalizes argv and file URL handling. On macOS/Linux,
    // ensureBareEntryFiles already skips extraction when bundle exists,
    // but this method falls through to gateway.asar/openclaw.mjs which
    // ESM loads directly without a CJS wrapper.
    if (process.platform === 'win32') {
      const bundlePath = path.join(runtimeRoot, 'gateway-bundle.mjs');
      if (fs.existsSync(bundlePath)) {
        console.log('[OpenClaw] resolveOpenClawEntry: using bundle fast path');
        return this.ensureGatewayLauncherCjsForBundle(runtimeRoot);
      }
    }

    const esmEntry = findPath([
      path.join(runtimeRoot, 'openclaw.mjs'),
      path.join(runtimeRoot, 'dist', 'entry.js'),
      path.join(runtimeRoot, 'dist', 'entry.mjs'),
      path.join(runtimeRoot, 'gateway.asar', 'openclaw.mjs'),
    ]);
    if (!esmEntry) return null;

    // On Windows, keep a CJS wrapper so ESM imports are loaded through file://
    // URLs and drive letters (e.g. "D:") are not misinterpreted as schemes.
    // Work around this by generating a CJS wrapper that imports the ESM entry via file:// URL.
    if (process.platform === 'win32') {
      return this.ensureGatewayLauncherCjs(runtimeRoot, esmEntry);
    }
    return esmEntry;
  }

  private ensureGatewayLauncherCjs(runtimeRoot: string, esmEntry: string): string {
    const launcherPath = path.join(runtimeRoot, 'gateway-launcher.cjs');
    const esmBasename = path.basename(esmEntry);
    const expectedContent =
      `// Auto-generated CJS wrapper for Windows ESM compatibility.\n` +
      `// On Windows, load the ESM gateway through file:// URLs so drive letters\n` +
      `// (e.g. "D:") are not misinterpreted as URL schemes.\n` +
      `const { pathToFileURL } = require('node:url');\n` +
      `const path = require('node:path');\n` +
      `const fs = require('node:fs');\n` +
      `// Enable V8 compile cache to speed up subsequent startups.\n` +
      `// Cache is stored per-user so it survives app restarts and reboots.\n` +
      `try {\n` +
      `  const { enableCompileCache } = require('node:module');\n` +
      `  const ccDir = path.join(process.env.OPENCLAW_STATE_DIR || __dirname, '.compile-cache');\n` +
      `  enableCompileCache(ccDir);\n` +
      `  process.stderr.write('[openclaw-launcher] compile-cache dir=' + require('node:module').getCompileCacheDir() + '\\n');\n` +
      `} catch (_) {}\n` +
      `const esmEntry = path.join(__dirname, '${esmBasename}');\n` +
      `// Patch argv so openclaw's isMainModule() recognizes this as the main entry.\n` +
      `// In standard Node.js: process.argv = [execPath, scriptPath, ...args]\n` +
      `// Some Electron launch paths provide process.argv = [execPath, ...args] (no scriptPath)\n` +
      `// We must detect which layout we have to avoid overwriting the 'gateway' command arg.\n` +
      `// Use fs.realpathSync to resolve symlinks/junctions so that e.g.\n` +
      `// "...current/gateway-launcher.cjs" (junction) matches "...win-x64/gateway-launcher.cjs".\n` +
      `const _realpath = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };\n` +
      `const _launcherInArgv = process.argv[1] &&\n` +
      `  _realpath(process.argv[1]).toLowerCase() === _realpath(__filename).toLowerCase();\n` +
      `if (_launcherInArgv) {\n` +
      `  process.argv[1] = esmEntry;\n` +
      `} else {\n` +
      `  process.argv.splice(1, 0, esmEntry);\n` +
      `}\n` +
      `process.stderr.write('[openclaw-launcher] argv=' + JSON.stringify(process.argv) + '\\n');\n` +
      `process.stderr.write('[openclaw-launcher] node=' + process.versions.node + '\\n');\n` +
      `// Keep the event loop alive while openclaw's fire-and-forget import chain\n` +
      `// loads its full module graph and starts the gateway server. Without this,\n` +
      `// Electron child launchers may exit before the async work completes.\n` +
      `const _keepAlive = setInterval(() => {}, 30000);\n` +
      `const t0 = Date.now();\n` +
      `// Strategy 1: Try the esbuild single-file bundle via dynamic import().\n` +
      `// The bundle collapses ~1100 ESM modules into one file, eliminating the\n` +
      `// expensive ESM module resolution overhead in Electron child processes.\n` +
      `// We use import() (not require()) to avoid the ESM loader re-entrancy lock\n` +
      `// that causes microtask deadlocks when require(esm) is used.\n` +
      `const bundlePath = path.join(__dirname, 'gateway-bundle.mjs');\n` +
      `if (fs.existsSync(bundlePath)) {\n` +
      `  // Patch argv[1] to the bundle path so openclaw's isMainModule() matches.\n` +
      `  // isMainModule compares basename(import.meta.url) with basename(argv[1]);\n` +
      `  // both will be "gateway-bundle.mjs", satisfying the basename equality check.\n` +
      `  // argv[1] was already patched to esmEntry above; just overwrite it.\n` +
      `  process.argv[1] = bundlePath;\n` +
      `  process.stderr.write('[openclaw-launcher] argv(patched for bundle)=' + JSON.stringify(process.argv) + '\\n');\n` +
      `  const bundleUrl = pathToFileURL(bundlePath).href;\n` +
      `  process.stderr.write('[openclaw-launcher] loading bundle via import(): ' + bundleUrl + '\\n');\n` +
      `  import(bundleUrl).then(() => {\n` +
      `    process.stderr.write('[openclaw-launcher] import(gateway-bundle.mjs) ok (' + (Date.now() - t0) + 'ms)\\n');\n` +
      `    try { require('node:module').flushCompileCache(); } catch (_) {}\n` +
      `  }).catch((err) => {\n` +
      `    process.stderr.write('[openclaw-launcher] import(gateway-bundle.mjs) failed (' + (Date.now() - t0) + 'ms): ' + (err.stack || err) + '\\n');\n` +
      `    process.stderr.write('[openclaw-launcher] Falling back to multi-file dist...\\n');\n` +
      `    return _loadFallback();\n` +
      `  });\n` +
      `} else {\n` +
      `  _loadFallback();\n` +
      `}\n` +
      `// Fallback: load the original multi-file dist.\n` +
      `function _loadFallback() {\n` +
      `  try {\n` +
      `    try {\n` +
      `      const wf = require('./dist/warning-filter.js');\n` +
      `      if (typeof wf.installProcessWarningFilter === 'function') {\n` +
      `        wf.installProcessWarningFilter();\n` +
      `      }\n` +
      `    } catch (_) {}\n` +
      `    require('./dist/entry.js');\n` +
      `    process.stderr.write('[openclaw-launcher] require(entry.js) ok (' + (Date.now() - t0) + 'ms)\\n');\n` +
      `    try { require('node:module').flushCompileCache(); } catch (_) {}\n` +
      `  } catch (err) {\n` +
      `    process.stderr.write('[openclaw-launcher] require(entry.js) failed (' + (Date.now() - t0) + 'ms): ' + err.message + '\\n');\n` +
      `    const entryPath = path.join(__dirname, 'dist', 'entry.js');\n` +
      `    const importUrl = pathToFileURL(entryPath).href;\n` +
      `    process.stderr.write('[openclaw-launcher] falling back to import(): ' + importUrl + '\\n');\n` +
      `    import(importUrl).then(() => {\n` +
      `      process.stderr.write('[openclaw-launcher] import() ok (' + (Date.now() - t0) + 'ms)\\n');\n` +
      `    }).catch((err2) => {\n` +
      `      process.stderr.write('[openclaw-launcher] ERROR (' + (Date.now() - t0) + 'ms): ' + (err2.stack || err2) + '\\n');\n` +
      `      process.exit(1);\n` +
      `    });\n` +
      `  }\n` +
      `}\n`;

    try {
      const existing = fs.existsSync(launcherPath) ? fs.readFileSync(launcherPath, 'utf8') : '';
      if (existing !== expectedContent) {
        fs.writeFileSync(launcherPath, expectedContent, 'utf8');
        console.log(`[OpenClaw] Generated gateway-launcher.cjs for Windows ESM compat`);
      }
    } catch (err) {
      console.error('[OpenClaw] Failed to write gateway-launcher.cjs:', err);
      return esmEntry;
    }
    return launcherPath;
  }

  /**
   * Generate a simplified CJS launcher that loads gateway-bundle.mjs directly.
   * Unlike ensureGatewayLauncherCjs(), this version does not include a fallback
   * to dist/entry.js because the bundle is guaranteed to exist.
   */
  private ensureGatewayLauncherCjsForBundle(runtimeRoot: string): string {
    const launcherPath = path.join(runtimeRoot, 'gateway-launcher.cjs');
    const expectedContent =
      `// Auto-generated CJS launcher for Windows — bundle-only mode.\n` +
      `// Loads gateway-bundle.mjs directly without dist/ fallback.\n` +
      `const { pathToFileURL } = require('node:url');\n` +
      `const path = require('node:path');\n` +
      `const fs = require('node:fs');\n` +
      `const _log = (msg) => process.stderr.write('[openclaw-launcher] ' + msg + '\\n');\n` +
      `const _t0 = Date.now();\n` +
      `const _elapsed = () => (Date.now() - _t0) + 'ms';\n` +
      `// ─── Compile cache setup ───\n` +
      `try {\n` +
      `  const { enableCompileCache, getCompileCacheDir } = require('node:module');\n` +
      `  const _ccDir = path.join(process.env.OPENCLAW_STATE_DIR || __dirname, '.compile-cache');\n` +
      `  enableCompileCache(_ccDir);\n` +
      `  _log('compile-cache dir=' + getCompileCacheDir());\n` +
      `} catch (_) {}\n` +
      `// ─── Load bundle ───\n` +
      `const bundlePath = path.join(__dirname, 'gateway-bundle.mjs');\n` +
      `const _realpath = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };\n` +
      `const _launcherInArgv = process.argv[1] &&\n` +
      `  _realpath(process.argv[1]).toLowerCase() === _realpath(__filename).toLowerCase();\n` +
      `if (_launcherInArgv) {\n` +
      `  process.argv[1] = bundlePath;\n` +
      `} else {\n` +
      `  process.argv.splice(1, 0, bundlePath);\n` +
      `}\n` +
      `const _keepAlive = setInterval(() => {}, 30000);\n` +
      `const bundleUrl = pathToFileURL(bundlePath).href;\n` +
      `try { const _sz = fs.statSync(bundlePath).size; _log('bundle size=' + (_sz / 1024 / 1024).toFixed(1) + 'MB'); } catch (_) {}\n` +
      `_log('loading bundle (' + _elapsed() + ')');\n` +
      `import(bundleUrl).then(() => {\n` +
      `  _log('import ok (' + _elapsed() + ')');\n` +
      `}).catch((err) => {\n` +
      `  _log('import failed (' + _elapsed() + '): ' + (err.stack || err));\n` +
      `  process.exit(1);\n` +
      `});\n`;

    try {
      const existing = fs.existsSync(launcherPath) ? fs.readFileSync(launcherPath, 'utf8') : '';
      if (existing !== expectedContent) {
        if (existing) {
          console.log('[OpenClaw] Overwriting existing gateway-launcher.cjs (switching to bundle-only mode)');
        }
        fs.writeFileSync(launcherPath, expectedContent, 'utf8');
        console.log('[OpenClaw] Generated gateway-launcher.cjs for bundle-only mode');
      }
    } catch (err) {
      console.error('[OpenClaw] Failed to write gateway-launcher.cjs:', err);
      // Fall back to the legacy launcher generation
      const esmEntry = findPath([
        path.join(runtimeRoot, 'openclaw.mjs'),
        path.join(runtimeRoot, 'gateway.asar', 'openclaw.mjs'),
      ]);
      if (esmEntry) return this.ensureGatewayLauncherCjs(runtimeRoot, esmEntry);
      return launcherPath;
    }
    return launcherPath;
  }

  private resolveGatewayClientEntry(runtimeRoot: string): string | null {
    const distRoots = [
      path.join(runtimeRoot, 'dist'),
      path.join(runtimeRoot, 'gateway.asar', 'dist'),
    ];

    for (const distRoot of distRoots) {
      const clientEntry = this.findGatewayClientEntryFromDistRoot(distRoot);
      if (clientEntry) {
        return clientEntry;
      }
    }

    return null;
  }

  private findGatewayClientEntryFromDistRoot(distRoot: string): string | null {
    // v2026.4.5+: GatewayClient is exported via the plugin-sdk public subpath
    // (openclaw/plugin-sdk/gateway-runtime). The class is no longer in a
    // standalone client-*.js chunk — it was merged into a shared chunk with
    // minified export names (e.g. `n, r, t`), which breaks duck-type detection
    // in loadGatewayClientCtor(). The plugin-sdk barrel re-exports the named
    // `GatewayClient` symbol, so we prefer this stable entry point.
    const pluginSdkGatewayRuntime = path.join(distRoot, 'plugin-sdk', 'gateway-runtime.js');
    if (fs.existsSync(pluginSdkGatewayRuntime)) {
      return pluginSdkGatewayRuntime;
    }

    // Pre-v2026.4.5: GatewayClient lived in a dedicated file under dist/.
    const gatewayClient = path.join(distRoot, 'gateway', 'client.js');
    if (fs.existsSync(gatewayClient)) {
      return gatewayClient;
    }

    const directClient = path.join(distRoot, 'client.js');
    if (fs.existsSync(directClient)) {
      return directClient;
    }

    // Last resort: match any client-*.js file in dist root. Note that since
    // v2026.4.5 this may resolve to an unrelated RPC utilities chunk, so this
    // fallback is only meaningful for older versions.
    try {
      if (!fs.existsSync(distRoot) || !fs.statSync(distRoot).isDirectory()) {
        return null;
      }

      const candidates = fs.readdirSync(distRoot)
        .filter((name) => /^client(?:-.*)?\.js$/i.test(name))
        .sort();
      if (candidates.length > 0) {
        return path.join(distRoot, candidates[0]);
      }
    } catch {
      // ignore
    }

    return null;
  }

  private ensureGatewayToken(): string {
    try {
      const existing = fs.readFileSync(this.gatewayTokenPath, 'utf8').trim();
      if (existing) {
        return existing;
      }
    } catch {
      // ignore
    }

    const token = crypto.randomBytes(24).toString('hex');
    ensureDir(path.dirname(this.gatewayTokenPath));
    fs.writeFileSync(this.gatewayTokenPath, token, 'utf8');
    return token;
  }

  getGatewayToken(): string | null {
    return this.readGatewayToken();
  }

  private readGatewayToken(): string | null {
    try {
      const token = fs.readFileSync(this.gatewayTokenPath, 'utf8').trim();
      return token || null;
    } catch {
      return null;
    }
  }

  private ensureConfigFile(): void {
    ensureDir(path.dirname(this.configPath));
    if (!fs.existsSync(this.configPath)) {
      fs.writeFileSync(this.configPath, JSON.stringify({ gateway: { mode: 'local' } }, null, 2) + '\n', 'utf8');
      return;
    }
    // Ensure gateway.mode is set even if config already exists
    try {
      const raw = fs.readFileSync(this.configPath, 'utf8');
      const config = JSON.parse(raw);
      if (!config.gateway?.mode) {
        config.gateway = { ...config.gateway, mode: 'local' };
        fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
      }
    } catch {
      // ignore parse errors
    }
  }

  private writeGatewayPort(port: number): void {
    fs.writeFileSync(this.gatewayPortPath, JSON.stringify({ port, updatedAt: Date.now() }, null, 2), 'utf8');
  }

  /**
   * 这条端口记录是否落在**本 profile 的段内**。
   *
   * 段外的记录一律当没有 —— 那是别的 profile 的包（或旧版本、或手改过的文件）
   * 留下的值，照它去连就会连到别人家的网关。分段与这条校验的分工：分段保证两个包
   * **不会写同一个端口**，校验保证**不会去读别人的端口**（旧残留、手改）。理由与
   * 现场证据见 DEFAULT_GATEWAY_PORT 的注释。
   */
  private isGatewayPortInOwnSegment(port: number): boolean {
    return port >= DEFAULT_GATEWAY_PORT
      && port <= DEFAULT_GATEWAY_PORT + GATEWAY_PORT_SCAN_LIMIT;
  }

  private readGatewayPort(): number | null {
    const payload = parseJsonFile<{ port?: number }>(this.gatewayPortPath);
    if (!payload || typeof payload.port !== 'number' || !Number.isInteger(payload.port)) {
      return null;
    }
    if (payload.port <= 0 || payload.port > 65535) {
      return null;
    }
    if (!this.isGatewayPortInOwnSegment(payload.port)) {
      console.warn(
        `[OpenClaw] ignoring persisted gateway port ${payload.port}: outside this profile's `
        + `segment [${DEFAULT_GATEWAY_PORT}, ${DEFAULT_GATEWAY_PORT + GATEWAY_PORT_SCAN_LIMIT}]; re-resolving.`,
      );
      return null;
    }
    return payload.port;
  }

  private async resolveGatewayPort(): Promise<number> {
    const candidates: number[] = [];

    candidates.push(DEFAULT_GATEWAY_PORT);
    if (this.gatewayPort) candidates.push(this.gatewayPort);
    const persisted = this.readGatewayPort();
    if (persisted) candidates.push(persisted);

    const uniqCandidates = Array.from(new Set(candidates));
    for (const candidate of uniqCandidates) {
      if (await isPortAvailable(candidate)) {
        return candidate;
      }
    }

    // Scan ports in parallel batches of 10 for faster resolution.
    const BATCH_SIZE = 10;
    for (let batch = 0; batch * BATCH_SIZE < GATEWAY_PORT_SCAN_LIMIT; batch += 1) {
      const batchStart = DEFAULT_GATEWAY_PORT + batch * BATCH_SIZE + 1;
      const batchEnd = Math.min(batchStart + BATCH_SIZE, DEFAULT_GATEWAY_PORT + GATEWAY_PORT_SCAN_LIMIT + 1);
      const portBatch = Array.from({ length: batchEnd - batchStart }, (_, i) => batchStart + i);
      const results = await Promise.all(
        portBatch.map(async (p) => (await isPortAvailable(p)) ? p : null),
      );
      const available = results.find((p) => p !== null);
      if (available != null) {
        return available;
      }
    }

    throw new Error('No available loopback port for OpenClaw gateway.');
  }

  /** Process supervision only. This must never be used to admit conversations. */
  private async isGatewayLive(port: number, verbose = false): Promise<boolean> {
    const probeUrls = [
      `http://127.0.0.1:${port}${GATEWAY_PROBE_PATH.Health}`,
      `http://127.0.0.1:${port}${GATEWAY_PROBE_PATH.Healthz}`,
    ];

    // Run all HTTP probes in parallel and resolve as soon as any succeeds.
    // Previously these ran sequentially, costing up to 4*1200ms per tick.
    const httpResults: string[] = [];
    const httpProbes = probeUrls.map(async (url, i) => {
      try {
        const response = await fetchWithTimeout(url, 1500);
        if (verbose) httpResults[i] = `${url} → ${response.status}`;
        if (response.ok) return true;
      } catch (err) {
        if (verbose) httpResults[i] = `${url} → ${(err as Error).message || err}`;
      }
      return false;
    });

    // Also probe TCP reachability in parallel as fallback.
    const tcpProbe = isPortReachable('127.0.0.1', port, 1500);

    const results = await Promise.all([...httpProbes, tcpProbe]);
    const live = results.some(Boolean);
    if (verbose && !live) {
      const tcpResult = results[results.length - 1] ? 'reachable' : 'unreachable';
      console.log(`[OpenClaw] liveness probe details: tcp=${tcpResult}, ${httpResults.join(', ')}`);
    }
    return live;
  }

  private async isGatewayStartupReady(port: number, verbose = false): Promise<boolean> {
    const result = await probeOpenClawGatewayStartup(port);
    if (verbose && !result.ready) {
      console.log(`[OpenClaw] startup probe details: ${result.detail}`);
    }
    return result.ready;
  }

  private waitForGatewayReady(port: number, timeoutMs: number): Promise<boolean> {
    const startedAt = Date.now();
    const child = this.gatewayProcess;
    let pollCount = 0;
    return new Promise((resolve) => {
      const tick = async () => {
        if (this.shutdownRequested) {
          console.log('[OpenClaw] waitForGatewayReady: shutdown requested, giving up');
          resolve(false);
          return;
        }

        if (!child || this.gatewayProcess !== child || this.expectedGatewayExits.has(child)) {
          console.log('[OpenClaw] waitForGatewayReady: gateway process is gone (exited early), giving up');
          resolve(false);
          return;
        }

        pollCount += 1;
        const elapsedMs = Date.now() - startedAt;

        // Log verbose probe details every 10 polls (~6s) to diagnose startup delays.
        const verboseProbe = pollCount % 10 === 0;
        const ready = await this.isGatewayStartupReady(port, verboseProbe);
        if (this.shutdownRequested || this.gatewayProcess !== child || this.expectedGatewayExits.has(child)) {
          resolve(false);
          return;
        }
        if (ready) {
          console.log(`[OpenClaw] waitForGatewayReady: gateway startup complete after ${elapsedMs}ms (${pollCount} polls)`);
          this.lastGatewayReadyAt = Date.now();
          resolve(true);
          return;
        }

        if (elapsedMs >= timeoutMs) {
          // 2026-11-24：双层超时（见常量区注释）。elapsed 超过基线后，只要网关
          // 仍在 GATEWAY_BOOT_STALL_MS 窗口内产生过输出就继续等，最多到
          // GATEWAY_BOOT_MAX_TIMEOUT_MS 硬顶。慢盘机型的 plugins.bootstrap
          // ~270s 基线 + 持续 startup trace 输出 = 「慢但在推进」，不该被杀；
          // 静默卡死（无输出超 stall 窗口）才判超时走重启。
          const lastOutputAt = this.gatewayLastOutputAt.get(child);
          const msSinceLastOutput = lastOutputAt === undefined
            ? elapsedMs
            : Date.now() - lastOutputAt;
          const stillProgressing = msSinceLastOutput < GATEWAY_BOOT_STALL_MS;
          const hitHardCap = elapsedMs >= GATEWAY_BOOT_MAX_TIMEOUT_MS;
          if (!stillProgressing || hitHardCap) {
            console.log(
              `[OpenClaw] waitForGatewayReady: timed out after ${elapsedMs}ms (${pollCount} polls)`
              + `, msSinceLastOutput=${msSinceLastOutput}${hitHardCap ? ' (hard cap)' : ''}`,
            );
            resolve(false);
            return;
          }
          if (pollCount % 5 === 0) {
            console.log(
              `[OpenClaw] waitForGatewayReady: past baseline timeout but gateway is still emitting output`
              + ` (elapsed=${elapsedMs}ms, msSinceLastOutput=${msSinceLastOutput}); waiting up to`
              + ` ${GATEWAY_BOOT_MAX_TIMEOUT_MS}ms hard cap`,
            );
          }
        }

        // Update progress from 10% → 90% during the wait, so the UI shows meaningful feedback.
        // 分母用「典型启动耗时」而不是 timeoutMs：timeout 是 5 分钟的兜底上限，拿它归一
        // 会让实测 ~15 秒的冷启动全程只报 11%～14%，UI 那条进度条等于不动
        // （2026-09-23 反馈）。曲线在 ~30 秒内逼近 90%，真实就绪仍由上面的 ready 分支
        // 直接置 100%，所以这里偏快一点只会让等待读起来更接近实际，不会掩盖卡死。
        const progress = Math.min(
          90,
          10 + Math.round(80 * (1 - Math.exp(-elapsedMs / GATEWAY_READY_TYPICAL_TAU_MS))),
        );
        this.setStatus({
          phase: 'starting',
          version: this.status.version,
          progressPercent: progress,
          message: `Starting OpenClaw gateway... (${Math.round(elapsedMs / 1000)}s)`,
          canRetry: false,
        });

        if (pollCount % 5 === 0) {
          console.log(`[OpenClaw] waitForGatewayReady: poll #${pollCount}, elapsed=${elapsedMs}ms, progress=${progress}%`);
        }

        setTimeout(() => {
          void tick();
        }, 600);
      };

      void tick();
    });
  }

  private async stopGatewayProcess(child: GatewayProcess): Promise<void> {
    const pid = 'pid' in child ? child.pid : undefined;
    console.log(`${gwDiagTs()} stopGatewayProcess: sending graceful kill to pid=${pid}`);
    this.expectedGatewayExits.add(child);
    try {
      await stopOpenClawGatewayProcess(child);
    } catch (error) {
      console.error(`${gwDiagTs()} gateway process did not stop: pid=${pid}`, error);
      if (this.gatewayProcess === child) {
        this.setStatus({
          phase: OpenClawEnginePhase.Error,
          version: this.status.version,
          message: error instanceof Error ? error.message : '引擎网关无法停止。',
          canRetry: true,
        });
      }
      throw error;
    }
  }

  // Workaround: Electron child-process logs can contain UTC timestamps.
  private static rewriteUtcTimestamps(text: string): string {
    return text.replace(
      /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g,
      (utc) => {
        const d = new Date(utc);
        if (Number.isNaN(d.getTime())) return utc;
        const pad = (n: number) => String(n).padStart(2, '0');
        const ms = String(d.getMilliseconds()).padStart(3, '0');
        const offsetMin = -d.getTimezoneOffset();
        const sign = offsetMin >= 0 ? '+' : '-';
        const absH = Math.floor(Math.abs(offsetMin) / 60);
        const absM = Math.abs(offsetMin) % 60;
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${ms}${sign}${pad(absH)}:${pad(absM)}`;
      },
    );
  }

  /**
   * Benign stderr lines the engine emits at `warn` level but that we cannot
   * tell apart from real errors structurally.
   *
   * Why pattern matching rather than reading a level off the line: the gateway
   * logs through `createSubsystemLogger` (openclaw/src/logging/subsystem.ts),
   * and for the `compact` style its console line is `<iso-ts> [subsystem]
   * <message>` — no level token. Colour would be the only other signal, but
   * `getColorForConsole()` returns chalk level 0 unless stdout/stderr is a TTY,
   * which is never true for a spawned child. `warn` and `error` also both go to
   * stderr (`writeConsoleLine`), so the stream itself carries no signal either.
   * Verified against a real diagnostics bundle: `[skills] Skipping invalid
   * skill: file=... error=description is required` is a `warn` today, but reads
   * like an error because the meta field happens to be named `error`.
   *
   * Keep this list deliberately short: only patterns seen in a real bundle and
   * confirmed to be `skillsLogger.warn` call sites in the engine. Anything not
   * listed stays `error`, so a genuine failure is never downgraded by accident.
   */
  private static readonly BENIGN_GATEWAY_STDERR_PATTERNS: readonly RegExp[] = [
    // workspace-skill-loader.ts -> warnInvalidSkill(): a user-directory skill
    // (cleaned-up zip leftovers, or a hand-edited SKILL.md) that fails to parse.
    /\[skills\]\s+Skipping invalid skill\b/,
    // workspace-skill-loader.ts -> precedence collision: a bundled engine skill
    // beating an extra-dir one is by design, not a fault.
    /\[skills\]\s+Skill precedence collision\b/,
  ];

  private static isBenignGatewayStderr(line: string): boolean {
    return OpenClawEngineManager.BENIGN_GATEWAY_STDERR_PATTERNS.some((pattern) =>
      pattern.test(line),
    );
  }

  /**
   * The engine could not create a child process. Windows reports a refused
   * CreateProcess as `spawn EPERM` (ERROR_ACCESS_DENIED, exit code 5), and the
   * one failure logs two lines:
   *
   *   `[process/supervisor] spawn failed: runId=... reason=Error: spawn EPERM`
   *   `[tools] exec failed: spawn EPERM raw_params={...}`
   *
   * Either is enough to recognise it. Verified against a real bundle where
   * *every* `exec` failed — even `echo hello` — while the gateway itself
   * spawned fine, because the block is on `NextWork.exe -> powershell.exe`
   * rather than on the gateway. The gateway is healthy, so nothing else in the
   * app reports a problem: the user just sees commands silently failing.
   */
  private static readonly CHILD_PROCESS_SPAWN_BLOCKED_PATTERNS: readonly RegExp[] = [
    /\[process\/supervisor\]\s+spawn failed:.*\bspawn (?:EPERM|EACCES)\b/,
    /\[tools\]\s+exec failed:\s*spawn (?:EPERM|EACCES)\b/,
  ];

  private recordChildProcessSpawnBlocked(text: string): void {
    if (this.gatewayStartupWarning === OpenClawEngineWarningCode.ChildProcessSpawnBlocked) return;
    const blocked = text
      .split(/\r?\n/)
      .some((line) =>
        OpenClawEngineManager.CHILD_PROCESS_SPAWN_BLOCKED_PATTERNS.some((pattern) =>
          pattern.test(line),
        ),
      );
    if (!blocked) return;

    this.gatewayStartupWarning = OpenClawEngineWarningCode.ChildProcessSpawnBlocked;
    console.warn(
      `${gwDiagTs()} child process spawn blocked (spawn EPERM/EACCES) — surfacing allow-list banner`,
    );
    // stderr arrives outside the status flow. Without this re-emit the banner
    // would wait for the next setStatus, which on an otherwise healthy gateway
    // may never come — leaving the user staring at a failed command with no
    // explanation, which is the exact complaint this warning answers.
    this.setStatus({ ...this.status, warning: OpenClawEngineWarningCode.ChildProcessSpawnBlocked });
  }

  /**
   * Emit gateway stderr one line at a time. The engine writes several log lines
   * per chunk, and a benign `warn` sharing a chunk with a real error would
   * otherwise drag the whole chunk down to `warn` — or, with the old
   * unconditional `console.error`, push every `warn` up to `error` and pollute
   * the error count.
   */
  private static logGatewayStderr(text: string): void {
    for (const line of OpenClawEngineManager.rewriteUtcTimestamps(text).split('\n')) {
      if (line.trim().length === 0) continue;
      const emit = OpenClawEngineManager.isBenignGatewayStderr(line) ? console.warn : console.error;
      emit(`[OpenClaw stderr] ${line}`);
    }
  }

  private attachGatewayProcessLogs(child: GatewayProcess): void {
    ensureDir(this.logsDir);
    this.pruneGatewayLogsIfNeeded();
    const appendRecentOutput = (chunk: Buffer | string, stream: 'stdout' | 'stderr') => {
      const rawText = typeof chunk === 'string' ? chunk : chunk.toString();
      const text = sanitizeTextForLog(rawText);
      const lines = text
        .split(/\r?\n/)
        .map((line) => line.trimEnd())
        .filter((line) => line.length > 0)
        .map((line) => `[${stream}] ${line}`);
      if (lines.length === 0) return;
      const recent = this.gatewayRecentOutput.get(child) ?? [];
      recent.push(...lines);
      if (recent.length > GATEWAY_RECENT_OUTPUT_LINE_LIMIT) {
        recent.splice(0, recent.length - GATEWAY_RECENT_OUTPUT_LINE_LIMIT);
      }
      this.gatewayRecentOutput.set(child, recent);
    };
    const appendLog = (chunk: Buffer | string, stream: 'stdout' | 'stderr') => {
      const rawText = typeof chunk === 'string' ? chunk : chunk.toString();
      const text = sanitizeTextForLog(rawText);
      appendRecentOutput(text, stream);
      // 2026-11-24：任何真实输出都是「网关仍在推进」的证据，供
      // waitForGatewayReady 的 stall 判定使用（见常量区注释）。
      this.gatewayLastOutputAt.set(child, Date.now());
      this.pruneGatewayLogsIfNeeded();
      const line = `[${new Date().toISOString()}] [${stream}] ${text}`;
      fs.appendFile(this.getGatewayLogPath(), line, () => {
        // best-effort log append
      });
    };

    // Log elapsed time when gateway emits key startup milestones.
    // This fills the observability gap between "import ok" and "[gateway] ready".
    // Each `startup trace: <seg> total=<cumMs>ms` line is printed on its own line
    // with the per-segment increment (delta since the previous trace line), so
    // startup phase costs are visible segment by segment.
    const logStartupMilestone = (text: string) => {
      if (!this.gatewaySpawnedAt) return;
      const elapsed = Date.now() - this.gatewaySpawnedAt;
      if (/\[gateway\]/.test(text)) {
        const summary = text.replace(/\n+$/g, '').split('\n')[0].trim();
        console.log(`[OpenClaw] startup milestone (${elapsed}ms since spawn): ${summary}`);
      }
      for (const line of text.split(/\r?\n/)) {
        const traceMatch = line.match(
          /startup trace: ([^ ]+) [^\n]*?total=([0-9.]+)ms/,
        );
        if (!traceMatch) continue;
        const seg = traceMatch[1];
        const cumMs = parseFloat(traceMatch[2]);
        let prev: number | undefined;
        for (const holder of this.gatewayStartupTracePrev) {
          if (holder.child === child) prev = holder.prevTotal;
        }
        // A cumulative that moves backwards means the engine began a new trace
        // series under the same child process; differencing across the two
        // series yields a negative "duration" (seen live as `+-27916ms`).
        // Treat it as a fresh series and say so instead of printing nonsense.
        const traceRestarted = prev !== undefined && cumMs < prev;
        const delta = prev === undefined || traceRestarted ? cumMs : cumMs - prev;
        if (prev === undefined) {
          this.gatewayStartupTracePrev.push({ child, prevTotal: cumMs });
        } else {
          for (const holder of this.gatewayStartupTracePrev) {
            if (holder.child === child) holder.prevTotal = cumMs;
          }
        }
        console.log(
          traceRestarted
            ? `[OpenClaw] startup trace: ${seg} cum ${cumMs.toFixed(0)}ms (trace restarted, ${elapsed}ms since spawn)`
            : `[OpenClaw] startup trace: ${seg} +${delta.toFixed(0)}ms (cum ${cumMs.toFixed(0)}ms, ${elapsed}ms since spawn)`,
        );
      }
    };

    // A gateway whose event loop is blocked is indistinguishable from a dead
    // one at the socket level: health polls hang, the RPC handshake times out,
    // and the recovery path restarts a process that was never broken. The
    // gateway reports these windows itself — surface them under one greppable
    // tag (`[OpenClawStall]`) instead of leaving them to be reconstructed from
    // log timestamps. The warning is retrospective (emitted once the window
    // closes), so it cannot gate a restart already in flight — its value is
    // naming the culprit phase.
    const reportGatewayStalls = (text: string) => {
      for (const line of text.split(/\r?\n/)) {
        const stall = parseOpenClawGatewayStall(line);
        if (stall) {
          console.warn(`[OpenClawStall] ${describeOpenClawGatewayStall(stall)}`);
        }
      }
    };

    // 2026-12-01：网关自报卡顿（满载 / 心跳迟到超阈值）只记一个时间戳，不打
    // 新日志（满载形态上面已经有 [OpenClawStall]；心跳迟到引擎自己已逐条打出）。
    // stdout / stderr 两个通道都要过：引擎的 liveness 类输出在两条通道间不固定。
    const recordGatewayStruggle = (text: string) => {
      for (const line of text.split(/\r?\n/)) {
        if (parseOpenClawGatewayStruggle(line)) {
          this.gatewayLastStruggleAt = Date.now();
          break;
        }
      }
    };

    // 【2026-12-08】技能链路事件计数（判据 `[SkillLoadDiag] judge`）。
    // 引擎的 `[applied-judge]` / `[skill-filter-empty]` 行本来就会进主进程日志，但散在
    // 几千行里，排查时只能人工数。这里只计数，不复制原文；汇总由模块级定时器
    // 统一打印（引擎空闲时不一定有输出，打印时机不能挂在输出上）。
    // 任何异常都吞掉——诊断不能影响引擎日志的正常处理。
    const recordSkillLoadDiag = (text: string) => {
      try {
        for (const line of text.split(/\r?\n/)) {
          accumulateSkillLoadDiagLine(skillLoadDiag, line);
        }
      } catch {
        // ignore: diagnostics must never break gateway log handling
      }
    };
    ensureSkillLoadDiagTimer();

    child.stdout?.on('data', (chunk) => {
      appendLog(chunk, 'stdout');
      const text = sanitizeTextForLog(typeof chunk === 'string' ? chunk : chunk.toString());
      logStartupMilestone(text);
      reportGatewayStalls(text);
      recordGatewayStruggle(text);
      recordSkillLoadDiag(text);
      console.log(`[OpenClaw stdout] ${OpenClawEngineManager.rewriteUtcTimestamps(text)}`);
    });
    child.stderr?.on('data', (chunk) => {
      appendLog(chunk, 'stderr');
      const text = sanitizeTextForLog(typeof chunk === 'string' ? chunk : chunk.toString());
      const recentOutput = (this.gatewayRecentOutput.get(child) ?? []).join('\n');
      this.recordGatewayFatalFailure(child, recentOutput);
      this.recordChildProcessSpawnBlocked(text);
      logStartupMilestone(text);
      recordGatewayStruggle(text);
      recordSkillLoadDiag(text);
      OpenClawEngineManager.logGatewayStderr(text);
    });
  }

  private recordGatewayFatalFailure(child: GatewayProcess, output: string): void {
    if (!isOpenClawGatewayHeapOutOfMemory(output)) return;
    const existing = this.gatewayFailureByProcess.get(child);
    if (existing?.kind === OpenClawGatewayFailureKind.HeapOutOfMemory) return;

    const failure: OpenClawGatewayFailureSnapshot = {
      generation: this.gatewayGenerationByProcess.get(child) ?? this.gatewayGeneration,
      kind: OpenClawGatewayFailureKind.HeapOutOfMemory,
      detectedAt: Date.now(),
    };
    this.gatewayFailureByProcess.set(child, failure);
    this.lastGatewayFailure = failure;
    console.error(
      `${gwDiagTs()} gateway fatal failure detected: `
      + `generation=${failure.generation}, kind=${failure.kind}`,
    );
  }

  /**
   * 网关进程死透（exit + stdio 排干）的台账：把 { pid, killedAtMs } 落到
   * state/state/killed-gateway-owners.json（与引擎 state SQLite 同目录，
   * 文件名与 openclaw/src/cron/store/run-receipt-store.ts 共享约定）。
   * 新网关 spawn 前的窗口写入；引擎 ownerStale 判定据此把「上个网关的
   * run 收据」直接判死并收口，替代 pid 探活/ps 探针的时运（复用+探针失手
   * 时死收据要挂满 2h horizon：任务列表显示运行中、重试被判 already-running，
   * 2026-11-25 诊断包 533ca878）。startedAtMs ≤ killedAtMs 的收据才命中，
   * pid 复用后的新进程不受影响。
   */
  private recordKilledGatewayOwner(pid: number | undefined): void {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return;
    const killedAtMs = Date.now();
    const dir = path.join(this.stateDir, 'state');
    const filePath = path.join(dir, 'killed-gateway-owners.json');
    const MAX_ENTRIES = 16;
    const RETENTION_MS = 48 * 60 * 60_000;
    try {
      ensureDir(dir);
      const entries: { pid: number; killedAtMs: number }[] = [];
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (Array.isArray(parsed)) {
          for (const raw of parsed) {
            const entryPid = (raw as { pid?: unknown } | null)?.pid;
            const entryAt = (raw as { killedAtMs?: unknown } | null)?.killedAtMs;
            // 1125：typeof 守卫先把 unknown 收窄成 number —— Number.isInteger /
            // isFinite 只返回 boolean 不收窄，直接 push 进 {pid:number} 会报
            // TS2322（另一会话在途改动留下的编译红，行为不变纯修类型）。
            if (
              typeof entryPid === 'number' &&
              typeof entryAt === 'number' &&
              Number.isInteger(entryPid) &&
              entryPid > 0 &&
              Number.isFinite(entryAt)
            ) {
              entries.push({ pid: entryPid, killedAtMs: entryAt });
            }
          }
        }
      } catch { /* 首次写入/文件损坏都从空集开始 */ }
      // 同 pid 只留最新时刻；丢弃超出保留期的旧条目；截到上限。
      const merged = new Map<number, number>();
      for (const { pid: p, killedAtMs: at } of entries) {
        if (killedAtMs - at <= RETENTION_MS) merged.set(p, at);
      }
      merged.set(pid, killedAtMs);
      const next = [...merged.entries()]
        .map(([p, at]) => ({ pid: p, killedAtMs: at }))
        .sort((a, b) => b.killedAtMs - a.killedAtMs)
        .slice(0, MAX_ENTRIES);
      // 同目录 tmp+rename 原子替换，引擎不会读到半截 JSON。
      const tmpPath = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(next), 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch (error) {
      console.warn(`${gwDiagTs()} failed to record killed gateway owner pid=${pid}: ${error}`);
    }
  }

  private attachGatewayExitHandlers(child: GatewayProcess): void {
    child.once('error', (...args: unknown[]) => {
      const errorMsg = args[0] instanceof Error
        ? args[0].message
        : `${args[0]}${args[1] ? ` (${args[1]})` : ''}`;
      console.error(`${gwDiagTs()} gateway process error event: ${errorMsg}`);
      // Keep the expected-exit guard until exit. Failed spawns can emit error
      // without exit, so release their empty process handle before retrying.
      if (this.expectedGatewayExits.has(child)) return;
      if (this.shutdownRequested) return;
      if (this.gatewayProcess !== child) return;
      if (child.pid === undefined) this.gatewayProcess = null;
      this.scheduleGatewayRestart();
    });

    // `close` fires after `exit` *and* after the child's stdio pipes drain, so
    // the crash tail read below is complete. Recovery driven by `exit` alone
    // can miss the last stderr chunk — the very lines that name a config or
    // plugin failure — and then classify the crash from a truncated log.
    (child as NodeJS.EventEmitter).once('close', (code: number | null, signal?: string) => {
      console.log(`${gwDiagTs()} gateway process exited with code=${code}, signal=${signal ?? 'none'}`);
      // 进程已死透（exit + stdio 排干）、新网关尚未 spawn——落死亡台账给下个
      // 网关的收据恢复用。expected exit（主动 stop/硬重启）同样记录：那类重启
      // 打断的 run 本就该被下个网关收口成 interrupted。
      this.recordKilledGatewayOwner(child.pid);
      const recentOutput = (this.gatewayRecentOutput.get(child) ?? []).join('\n');
      this.gatewayRecentOutput.delete(child);
      const wasCurrentProcess = this.gatewayProcess === child;
      if (wasCurrentProcess) {
        this.gatewayProcess = null;
        // A self-restart never exits the process; if it exited anyway the
        // self-restart failed and normal crash handling owns recovery.
        this.clearGatewaySelfRestart();
      }
      if (this.expectedGatewayExits.has(child)) {
        this.expectedGatewayExits.delete(child);
        this.recoverAbandonedRestart(child, wasCurrentProcess);
        return;
      }
      if (this.shutdownRequested) return;
      if (!wasCurrentProcess) return;

      let tail = recentOutput;
      try {
        tail = tail || fs.readFileSync(this.getGatewayLogPath(), 'utf8').split('\n').slice(-30).join('\n');
        console.error(`${gwDiagTs()} gateway log tail (last 30 lines before crash):\n${tail}`);
      } catch { /* log file may not exist */ }

      this.recordGatewayFatalFailure(child, tail);
      const detectedFailure = this.gatewayFailureByProcess.get(child);
      const processFailure = detectedFailure
        ? { ...detectedFailure, exitCode: code }
        : null;
      if (processFailure) {
        this.gatewayFailureByProcess.set(child, processFailure);
        this.lastGatewayFailure = processFailure;
      }

      if (isOpenClawConfigStartupFailure(tail)) {
        console.error(`${gwDiagTs()} gateway exited during startup because OpenClaw config is invalid; auto-restart suppressed`);
        this.gatewayRestartAttempt = 0;
        this.clearScheduledGatewayRestart();
        this.setStatus({
          phase: 'error',
          version: this.status.version,
          message: '引擎配置无效，网关启动已停止。请修复配置或使用一键修复后重试。',
          canRetry: true,
        });
        return;
      }

      // 2026-11-03 线上（TWT 机）：状态库 schema 漂移（双代运行时共写一库）导致引擎
      // 迁移失败拒报 ready。与 config 失败、插件判死同样是持久性失败（抑制自动重启、
      // 进 error 态），但出口不同：一键修复只重建 openclaw.json 不碰 sqlite，无效；
      // 引擎侧「run openclaw doctor --fix」的自救指引在 repair 本身失败时是循环的
      // （openclaw-state-db.ts 的 catch 分支自己注明）。文案必须指向真正的出路：
      // 升级到引擎代次一致的应用版本。必须排在插件判死分支之前——迁移失败文案里
      // 同样含 "refusing to report the gateway ready"，晚了会被吞进插件误报。
      if (isOpenClawGatewayStateMigrationStartupFailure(tail)) {
        console.error(`${gwDiagTs()} gateway exited during startup because state-database migrations failed; auto-restart suppressed`);
        this.gatewayRestartAttempt = 0;
        this.clearScheduledGatewayRestart();
        this.setStatus({
          phase: 'error',
          version: this.status.version,
          message: '引擎状态数据库与当前版本不兼容，网关启动已停止。请将应用升级到最新版本后重试；若问题仍在，请导出诊断日志并联系支持。',
          canRetry: true,
        });
        return;
      }

      // 网易 selfheal D1 平移：插件校验失败（"refusing to report the gateway
      // ready"）与 manifest 路径拒绝（"unsafe plugin manifest path"，硬链接
      // nlink>1 被拒一族）不是瞬时性 crash，重启不能自愈——每次重启重跑同样
      // 失败的插件收敛，白烧 crash-breaker 计数后落入 5 分钟暗窗。与 config
      // 失败同样抑制重启、进 error 态，但指引不同：config 走 Quick Repair，
      // 这里是插件/残留问题，重试按钮本身就是出口（用户重试会走重新部署链）。
      if (isOpenClawGatewayNonRetryableStartupFailure(tail)) {
        console.error(`${gwDiagTs()} gateway exited during startup due to non-retryable plugin/manifest failure; auto-restart suppressed`);
        this.gatewayRestartAttempt = 0;
        this.clearScheduledGatewayRestart();
        this.setStatus({
          phase: 'error',
          version: this.status.version,
          message: '插件校验未通过，网关启动已停止。可能是插件残留或损坏，请重试以重新部署插件，或重装应用运行时。',
          canRetry: true,
        });
        return;
      }

      // S(冷启动修复)：一个已经成功 ready 的网关随后自愿退出（code=信号挂掉但非我们 stop，
      // 典型是 config-sync 前后 gateway 内部触发 cp/restart 协议），不是“启动崩溃”，
      // 不应烧 crash-breaker 的 5/5 计数——否则慢插件环境里每次冷启动后刚就绪的引擎一退，
      // 计数就+1，5 次内 breaker 被熔断，引擎彻底不振（用户现场 08-2x 日志实录）。
      // 这里改为“软重启”：不递增 gatewayRestartAttempt、不清 crash 语义，仅重启一次；
      // 若 10 分钟内 rally 超过 3 次，回退正常 crash 路径让 breaker/错误面接管。
      if (
        this.lastGatewayReadyAt
        && Date.now() - this.lastGatewayReadyAt < 5 * 60_000
        && tail !== '' // 有实质输出的自愿退出，避免把无声的启动期崩溃也软处理
      ) {
        const windowStart = Date.now() - 10 * 60_000;
        this.postReadyExitSoftRestarts = this.postReadyExitSoftRestarts.filter((t) => t > windowStart);
        if (this.postReadyExitSoftRestarts.length < 3) {
          this.postReadyExitSoftRestarts.push(Date.now());
          console.error(
            `${gwDiagTs()} gateway exited voluntarily ${Math.round((Date.now() - this.lastGatewayReadyAt) / 1000)}s after reaching ready; soft-restarting without burning crash counter`,
          );
          this.clearScheduledGatewayRestart();
          void this.restartGateway('unexpected-exit-after-ready').catch((error) => {
            console.error('[OpenClaw] soft restart after post-ready exit failed:', error);
          });
          return;
        }
        console.error(`${gwDiagTs()} post-ready voluntary exits exceeded soft-restart cap (3 per 10min); falling back to crash-path`);
      }

      this.scheduleGatewayRestart();
    });
  }

  /**
   * Finish a restart whose stop gave up.
   *
   * The stop never confirmed the exit, so the restart threw and no start
   * followed it — the gateway stays down until someone clicks retry. The
   * process is positively gone now, which is exactly the precondition the
   * failed stop could not establish, so the recovery it abandoned is owed here.
   *
   * The generation check is what keeps this from firing on app quit: a plain
   * `stopGateway()` advances the generation, a restart does not. `shutdown`
   * cannot stand in for that — the stop sets it on its way in and only a start
   * clears it, so it is still true at this point on both paths.
   */
  private recoverAbandonedRestart(child: GatewayProcess, wasCurrentProcess: boolean): void {
    if (!this.abandonedRestartStops.delete(child)) return;
    if (!wasCurrentProcess || this.startGatewayPromise) return;
    if (this.gatewayGenerationByProcess.get(child) !== this.gatewayLifecycleGeneration) {
      console.log(`${gwDiagTs()} abandoned restart left alone: the lifecycle moved on`);
      return;
    }
    console.warn(`${gwDiagTs()} the gateway the failed stop could not kill has now exited; restarting`);
    this.shutdownRequested = false;
    // It died without the graceful stop, so its single-instance lock is still
    // on disk and would block the replacement.
    this.cleanupStaleGatewayLocksSafely('post-abandoned-stop');
    this.scheduleGatewayRestart();
  }

  private scheduleGatewayRestart(): void {
    if (this.shutdownRequested) return;
    if (this.gatewayRestartWait) return;

    if (this.gatewayRestartAttempt >= GATEWAY_MAX_RESTART_ATTEMPTS) {
      console.error(`${gwDiagTs()} gateway auto-restart limit reached (${GATEWAY_MAX_RESTART_ATTEMPTS} attempts), giving up`);
      this.setStatus({
        phase: 'error',
        version: this.status.version,
        message: `引擎网关连续 ${GATEWAY_MAX_RESTART_ATTEMPTS} 次启动失败，已停止自动重试。常见原因是上一轮残留的引擎进程仍占用网关：请重启应用后重试；若仍失败，再检查模型配置。`,
        canRetry: true,
      });
      return;
    }

    const delay = GATEWAY_RESTART_DELAYS[Math.min(this.gatewayRestartAttempt, GATEWAY_RESTART_DELAYS.length - 1)];
    this.gatewayRestartAttempt++;
    this.setStatus({
      phase: OpenClawEnginePhase.Starting,
      version: this.status.version,
      message: `Restarting OpenClaw gateway (attempt ${this.gatewayRestartAttempt}/${GATEWAY_MAX_RESTART_ATTEMPTS})...`,
      canRetry: false,
    });
    console.log(`${gwDiagTs()} scheduling gateway restart attempt ${this.gatewayRestartAttempt}/${GATEWAY_MAX_RESTART_ATTEMPTS} in ${delay}ms`);
    console.log(`${gwDiagTs()} restart context: port=${this.gatewayPort ?? 'none'}, configPath=${this.configPath}, stateDir=${this.stateDir}`);

    let resolveWait!: (retry: boolean) => void;
    const promise = new Promise<boolean>((resolve) => { resolveWait = resolve; });
    this.gatewayRestartWait = { promise, resolve: resolveWait };
    this.gatewayRestartTimer = setTimeout(() => {
      this.gatewayRestartTimer = null;
      resolveWait(true);
      if (this.shutdownRequested) return;
      if (this.startGatewayPromise) return;
      void this.startGateway('auto-restart-after-crash').catch((error) => {
        console.error('[OpenClaw] automatic gateway restart failed:', error);
        this.setExternalError(error instanceof Error ? error.message : '引擎网关自动重启失败。');
      });
    }, delay);
  }

  private clearScheduledGatewayRestart(): void {
    if (this.gatewayRestartTimer) {
      clearTimeout(this.gatewayRestartTimer);
      this.gatewayRestartTimer = null;
    }
    this.gatewayRestartWait?.resolve(false);
    this.gatewayRestartWait = null;
  }

  private setStatus(next: OpenClawEngineStatus): void {
    this.status = {
      ...next,
      message: next.message ? next.message.slice(0, 500) : undefined,
      // A startup warning is recorded while the engine is still starting, and
      // the `phase: 'running'` write that follows would otherwise drop it
      // before the renderer can show the banner.
      warning: next.warning ?? this.gatewayStartupWarning ?? undefined,
    };
    this.emit('status', this.getStatus());
  }
}
