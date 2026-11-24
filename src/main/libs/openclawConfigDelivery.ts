import {
  OPENCLAW_PLUGIN_INDEX_MANAGED_KEYS,
  OpenClawEnginePhase,
} from '../../shared/openclawEngine/constants';
import {
  CONFIG_APPLICATION_CHECK_TIMEOUT_MS,
  confirmOpenClawConfigApplied,
  isOpenClawConfigApplied,
  type OpenClawConfigSnapshot,
} from './openclawConfigApplication';
import { logOpenClawConfigLockDiagnostics } from './openclawConfigDiagnostics';

/**
 * Reliable delivery of openclaw.json changes to a RUNNING gateway.
 *
 * Background: the hot-reload sync path used to write the config file and rely
 * entirely on the gateway's own file watcher to pick the change up. The watcher
 * can miss writes that land right after a gateway (re)start, leaving the
 * gateway validating against a stale in-memory config ("model not allowed"
 * on sessions.patch) until the next restart.
 *
 * This module pushes the already-written file content through the gateway's
 * `config.set` RPC instead. The gateway's reload evaluation diffs against its
 * LIVE (last-applied) config — not the file — so re-sending content that is
 * already on disk still hot-applies exactly what the live config is missing,
 * and is a harmless no-op when the watcher already caught up. The RPC response
 * is a positive ack: the reload evaluation completes before `ok` is returned.
 *
 * See specs/bugfixes/openclaw-config-hot-reload-delivery/.
 */

export const OpenClawConfigDeliveryMode = {
  /** Gateway acked config.set — the live config now matches the file. */
  Rpc: 'rpc',
  /** Gateway not running; delivery waits for readiness or the next start. */
  Skipped: 'skipped',
  /** RPC path failed; a deferred gateway restart guarantees convergence. */
  Fallback: 'fallback',
  /**
   * Gateway rejected the payload as invalid config. A restart cannot fix an
   * invalid payload (and would interrupt the user for nothing), so no restart
   * is scheduled — the failure is surfaced as an error instead.
   */
  Rejected: 'rejected',
  /**
   * The current on-disk target already matches a gateway snapshot whose
   * application is confirmed (read-back check, e.g. after a config.set timeout
   * or before writing). Nothing was written or the late success was verified, so
   * no restart is needed. (Upstream 0b9842a13.)
   */
  Applied: 'applied',
} as const;
export type OpenClawConfigDeliveryMode =
  typeof OpenClawConfigDeliveryMode[keyof typeof OpenClawConfigDeliveryMode];

/**
 * Reason prefix for deferred restarts scheduled by the fallback path. Their
 * only goal is "make the gateway load the already-on-disk config", so a
 * gateway self-restart satisfies them without a supervisor respawn.
 */
export const CONFIG_DELIVERY_FALLBACK_REASON_PREFIX = 'config-delivery-fallback:';

export type OpenClawConfigRpcClient = {
  request: <T = Record<string, unknown>>(
    method: string,
    params?: unknown,
    opts?: { expectFinal?: boolean; timeoutMs?: number | null },
  ) => Promise<T>;
};

export type OpenClawConfigDeliveryInput = {
  reason: string;
  gatewayPhase: OpenClawEnginePhase;
  /** Final on-disk config content (post enterprise merge). */
  readConfigFile: () => string;
  /** Config identity for startup delivery coalescing and read-only lock diagnostics. */
  configPath?: string;
  /**
   * Resolve a connected gateway RPC client, waiting for a starting gateway to
   * come up. Must resolve to null (not throw) when unavailable.
   */
  ensureRpcClient: () => Promise<OpenClawConfigRpcClient | null>;
  /** Schedule the existing workload-aware deferred gateway restart. */
  scheduleDeferredRestart: (reason: string) => void;
  nowMs?: () => number;
};

export type OpenClawConfigDeliveryResult = {
  mode: OpenClawConfigDeliveryMode;
  detail: string;
  restartScheduled: boolean;
  elapsedMs: number;
};

const CONFIG_GET_TIMEOUT_MS = 10_000;
const CONFIG_SET_TIMEOUT_MS = 15_000;
/** Rate limit for fallback-triggered auto restarts, guarding against loops. */
const FALLBACK_RESTART_MIN_INTERVAL_MS = 10 * 60 * 1000;
/**
 * 2026-11-10 投递吞单事故：限速窗内的 fallback 直接返回 restartScheduled=false，
 * 调用方拿到 Fallback 当作「已处理」，从此无人重试——盘上配置永远到不了网关
 * （twin 发布后 chat.send 报 Agent no longer exists）。现在限速吞单时调度一个
 * 「限速窗剩余时间 + 此缓冲」后的延迟重投；input 的闭包（readConfigFile /
 * ensureRpcClient）是活的，重投读到的就是最新盘上内容。连续失败有次数上限，
 * 放弃后留 error 日志（下次 sync / 网关重启仍会收敛）。
 */
const RATE_LIMIT_RETRY_BUFFER_MS = 2_000;
const RATE_LIMIT_RETRY_MAX = 6;

/**
 * 2026-11-24 治本（诊断包 b8eab9f1 / accb3f5c，TWT 测试机）：网关侧 config.set
 * 在 openclaw.json 文件锁竞争下要等锁 32~120s 才能给出定论（`file lock timeout`
 * UNAVAILABLE），客户端 15s RPC 超时先到 → fallback 立刻布防 deferred restart →
 * 300s 硬闸穿透活跃守卫，把跑了 5m04s、每几秒都有工具产出的健康轮整轮杀掉。
 * 锁竞争是**暂态**：锁持有者（另一写者/慢盘）迟早释放，重启换进程既释放不了
 * 别人的锁、还附带杀轮。所以 config.set 的超时/锁竞争形态先走「有界延迟重投」，
 * 重投耗尽仍失败才降级 fallback 布防重启——重投闭包读的是最新盘上内容，成功
 * 即收敛（Rpc/Applied），不存在 2026-11-10 那种限速吞单。
 */
const TRANSIENT_DELIVERY_RETRY_DELAY_MS = 30_000;
const TRANSIENT_DELIVERY_RETRY_MAX = 10;

let lastFallbackRestartAtMs = 0;
const pendingStartupDeliveries = new Map<string | undefined, OpenClawConfigDeliveryInput>();
let rateLimitRetryTimer: ReturnType<typeof setTimeout> | null = null;
let rateLimitRetryAttempts = 0;
let transientRetryTimer: ReturnType<typeof setTimeout> | null = null;
let transientRetryAttempts = 0;

const scheduleRateLimitedRedelivery = (
  input: OpenClawConfigDeliveryInput,
  delayMs: number,
): void => {
  // 已有重投在途：它触发时会读最新盘上内容，本次变更被同一投递覆盖。
  if (rateLimitRetryTimer) return;
  rateLimitRetryAttempts += 1;
  if (rateLimitRetryAttempts > RATE_LIMIT_RETRY_MAX) {
    console.error(
      `[ConfigDelivery] rate-limited redelivery abandoned after ${RATE_LIMIT_RETRY_MAX} attempts`
      + ` (reason=${input.reason}); config stays on disk until the next sync or gateway restart`,
    );
    return;
  }
  rateLimitRetryTimer = setTimeout(() => {
    rateLimitRetryTimer = null;
    console.log(
      `[ConfigDelivery] retrying rate-limited delivery`
      + ` (reason=${input.reason}, attempt ${rateLimitRetryAttempts}/${RATE_LIMIT_RETRY_MAX})`,
    );
    void deliverOpenClawConfigToGateway(input).then((result) => {
      // 重投成功即收敛，计数清零；失败会经由 fallback 再调度或放弃。
      if (result.mode === OpenClawConfigDeliveryMode.Rpc
        || result.mode === OpenClawConfigDeliveryMode.Applied) {
        rateLimitRetryAttempts = 0;
      }
    });
  }, delayMs);
  // 主进程常驻但别让测试或退出被这个 timer 拖住。
  rateLimitRetryTimer.unref?.();
  console.warn(
    `[ConfigDelivery] rate-limited; delayed redelivery scheduled in ${Math.round(delayMs / 1000)}s`
    + ` (reason=${input.reason}, attempt ${rateLimitRetryAttempts}/${RATE_LIMIT_RETRY_MAX})`,
  );
};

export function __resetOpenClawConfigDeliveryStateForTests(): void {
  lastFallbackRestartAtMs = 0;
  pendingStartupDeliveries.clear();
  if (rateLimitRetryTimer) {
    clearTimeout(rateLimitRetryTimer);
    rateLimitRetryTimer = null;
  }
  rateLimitRetryAttempts = 0;
  if (transientRetryTimer) {
    clearTimeout(transientRetryTimer);
    transientRetryTimer = null;
  }
  transientRetryAttempts = 0;
}

export async function flushPendingOpenClawConfigDelivery(
  configPath: string | undefined,
  gatewayPhase: OpenClawEnginePhase,
): Promise<OpenClawConfigDeliveryResult | null> {
  const pending = pendingStartupDeliveries.get(configPath);
  if (!pending || gatewayPhase !== OpenClawEnginePhase.Running) {
    return null;
  }
  return deliverOpenClawConfigToGateway({
    ...pending,
    reason: `gateway-ready:${pending.reason}`,
    gatewayPhase,
  });
}

const isBaseHashConflict = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  return /base hash|changed since last load/i.test(message);
};

const isConfigValidationRejection = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  // v2026.8.1 can wrap validation failures in an UNAVAILABLE RPC error.
  // Restarting cannot repair the rejected payload, regardless of the wrapper.
  return /invalid config|config validation failed|CONFIG_VALIDATION_FAILED|INVALID_REQUEST/i.test(message);
};

/**
 * A timed-out `config.set` is ambiguous: the write may have landed after we gave
 * up waiting. Classify it so the caller can attempt a bounded read-back before
 * degrading to a restart. (Upstream 0b9842a13 via `classifyDiagnosticError`.)
 */
const isConfigTimeout = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  return /timeout|timed out/i.test(message);
};

/**
 * 网关端 openclaw.json 锁竞争的定论判词（UNAVAILABLE: file lock timeout …
 * code=file_lock_timeout）。与 diagnoseLockFailure 的正则同口径：客户端 15s
 * RPC 超时之内能收到的网关明确答复就长这样；收到它 = 网关活着、只是拿不到锁。
 */
const isFileLockTimeoutError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  return /file[_ ]lock[_ ]timeout/i.test(message);
};

/**
 * 把暂态失败（锁竞争 / 客户端超时）转成一次有界延迟重投而不是立刻布防重启。
 * 返回 true = 已有重投在途或本次已排上（调用方据此返回 Fallback 但不布防）；
 * 返回 false = 重投预算耗尽，调用方应按原语义走 fallback（限速逻辑照常生效）。
 * 见 TRANSIENT_DELIVERY_RETRY_DELAY_MS 处的 2026-11-24 说明。
 */
const scheduleTransientRedelivery = (
  input: OpenClawConfigDeliveryInput,
  reason: string,
): boolean => {
  if (transientRetryTimer) {
    // 已有重投在途：它触发时会读最新盘上内容，本次变更被同一投递覆盖。
    console.log(`[ConfigDelivery] transient redelivery already in flight; latest change covered (reason=${reason})`);
    return true;
  }
  if (transientRetryAttempts >= TRANSIENT_DELIVERY_RETRY_MAX) {
    return false;
  }
  transientRetryAttempts += 1;
  transientRetryTimer = setTimeout(() => {
    transientRetryTimer = null;
    void deliverOpenClawConfigToGateway(input).then((result) => {
      // 重投成功即收敛，预算清零；仍暂态则再排（受同一 MAX 约束）。
      if (result.mode === OpenClawConfigDeliveryMode.Rpc
        || result.mode === OpenClawConfigDeliveryMode.Applied) {
        transientRetryAttempts = 0;
      }
    });
  }, TRANSIENT_DELIVERY_RETRY_DELAY_MS);
  // 主进程常驻但别让测试或退出被这个 timer 拖住。
  transientRetryTimer.unref?.();
  console.warn(
    `[ConfigDelivery] transient config.set failure; delayed redelivery scheduled in ${TRANSIENT_DELIVERY_RETRY_DELAY_MS / 1000}s`
    + ` (reason=${reason}, attempt ${transientRetryAttempts}/${TRANSIENT_DELIVERY_RETRY_MAX})`,
  );
  return true;
};

/**
 * Remove `plugins` keys the gateway's `config.set` schema rejects (they are
 * owned by the plugin index, not the config file — see
 * OPENCLAW_PLUGIN_INDEX_MANAGED_KEYS). The on-disk file tolerates them via a
 * load-time migration, but the RPC validation is strict, so leaving them in
 * turns every hot delivery into a guaranteed fallback restart. Returns the
 * input unchanged when there is nothing to strip or it is not JSON.
 */
export function stripPluginIndexManagedKeysFromRawConfig(raw: string): string {
  try {
    const config = JSON.parse(raw) as Record<string, unknown>;
    const plugins = config?.plugins;
    if (typeof plugins !== 'object' || plugins === null || Array.isArray(plugins)) {
      return raw;
    }
    const pluginsRecord = plugins as Record<string, unknown>;
    const managedKeys: readonly string[] = OPENCLAW_PLUGIN_INDEX_MANAGED_KEYS;
    if (!managedKeys.some((key) => key in pluginsRecord)) {
      return raw;
    }
    const cleaned = Object.fromEntries(
      Object.entries(pluginsRecord).filter(([key]) => !managedKeys.includes(key)),
    );
    if (Object.keys(cleaned).length === 0) {
      delete config.plugins;
    } else {
      config.plugins = cleaned;
    }
    return `${JSON.stringify(config, null, 2)}\n`;
  } catch {
    return raw;
  }
}

const describeError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 200);
};

type RpcClientAttempt = {
  client: OpenClawConfigRpcClient | null;
  error: unknown;
};

/**
 * One `ensureRpcClient` attempt, with a rejection reported as data rather than
 * thrown, so the caller can retry either failure shape uniformly.
 */
async function attemptRpcClient(
  ensureRpcClient: OpenClawConfigDeliveryInput['ensureRpcClient'],
): Promise<RpcClientAttempt> {
  try {
    return { client: await ensureRpcClient(), error: null };
  } catch (error) {
    return { client: null, error };
  }
}

async function requestConfigSet(
  client: OpenClawConfigRpcClient,
  raw: string,
): Promise<boolean> {
  const snapshot = await client.request<OpenClawConfigSnapshot>(
    'config.get',
    {},
    { timeoutMs: CONFIG_GET_TIMEOUT_MS },
  );
  const baseHash = typeof snapshot?.hash === 'string' && snapshot.hash.trim()
    ? snapshot.hash.trim()
    : undefined;
  // If the current target is already in effect (e.g. a previous set timed out
  // but actually landed), skip the write entirely instead of round-tripping the
  // gateway. Returns true to signal "applied, nothing sent".
  if (isOpenClawConfigApplied(snapshot, raw)) return true;
  await client.request(
    'config.set',
    { raw, ...(baseHash ? { baseHash } : {}) },
    { timeoutMs: CONFIG_SET_TIMEOUT_MS },
  );
  return false;
}

/**
 * Push the current config file content to a running gateway and return how the
 * delivery concluded. Never throws: transient failures degrade to the
 * deferred-restart fallback, while invalid payloads return `Rejected` so the
 * caller can surface the configuration error without restarting in a loop.
 */
export async function deliverOpenClawConfigToGateway(
  input: OpenClawConfigDeliveryInput,
): Promise<OpenClawConfigDeliveryResult> {
  const now = input.nowMs ?? Date.now;
  const startedAtMs = now();
  const finish = (
    mode: OpenClawConfigDeliveryMode,
    detail: string,
    restartScheduled = false,
  ): OpenClawConfigDeliveryResult => {
    const result: OpenClawConfigDeliveryResult = {
      mode,
      detail,
      restartScheduled,
      elapsedMs: now() - startedAtMs,
    };
    const log = mode === OpenClawConfigDeliveryMode.Rejected
      ? console.error
      : mode === OpenClawConfigDeliveryMode.Fallback ? console.warn : console.log;
    log(
      `[ConfigDelivery] mode=${result.mode} reason=${input.reason} detail=${result.detail}`
      + ` restartScheduled=${result.restartScheduled} elapsedMs=${result.elapsedMs}`,
    );
    return result;
  };

  const fallback = (detail: string): OpenClawConfigDeliveryResult => {
    const sinceLast = now() - lastFallbackRestartAtMs;
    if (sinceLast < FALLBACK_RESTART_MIN_INTERVAL_MS) {
      // 限速不能变成吞单：重新调度一次延迟热投递（见
      // RATE_LIMIT_RETRY_BUFFER_MS 的 2026-11-10 说明），而不是等一次
      // 永远不会来的下一次 sync。
      scheduleRateLimitedRedelivery(
        input,
        FALLBACK_RESTART_MIN_INTERVAL_MS - sinceLast + RATE_LIMIT_RETRY_BUFFER_MS,
      );
      return finish(
        OpenClawConfigDeliveryMode.Fallback,
        `${detail}; restart rate-limited (${Math.round(sinceLast / 1000)}s since last)`,
        false,
      );
    }
    lastFallbackRestartAtMs = now();
    input.scheduleDeferredRestart(`${CONFIG_DELIVERY_FALLBACK_REASON_PREFIX}${input.reason}`);
    return finish(OpenClawConfigDeliveryMode.Fallback, detail, true);
  };

  const diagnoseLockFailure = (error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    if (input.configPath && /file[_ ]lock[_ ]timeout/i.test(message)) {
      logOpenClawConfigLockDiagnostics(input.configPath, `config-delivery:${input.reason}`);
    }
  };

  if (input.gatewayPhase !== OpenClawEnginePhase.Running) {
    if (input.gatewayPhase === OpenClawEnginePhase.Starting) {
      pendingStartupDeliveries.set(input.configPath, input);
      return finish(
        OpenClawConfigDeliveryMode.Skipped,
        'gateway starting; delivery queued until gateway client is ready',
      );
    }
    return finish(
      OpenClawConfigDeliveryMode.Skipped,
      `gateway not running (phase=${input.gatewayPhase}); config loads at next start`,
    );
  }

  pendingStartupDeliveries.delete(input.configPath);

  let raw: string;
  try {
    raw = input.readConfigFile();
  } catch (error) {
    return fallback(`config file read failed: ${describeError(error)}`);
  }
  if (!raw.trim()) {
    return fallback('config file is empty');
  }
  raw = stripPluginIndexManagedKeysFromRawConfig(raw);

  // Retry once before degrading. `ensureRpcClient` gives up after a fixed
  // handshake window, and a gateway that stalls its event loop (e.g. a plugin
  // running a synchronous child process on the start path) blows straight
  // through it — field logs show the handshake completing 645ms after the wait
  // was abandoned. Once the client is connected the retry resolves immediately
  // off the adapter's already-settled ready promise, and when the gateway is
  // genuinely still stalled, waiting beats a restart that only replays it.
  let attempt = await attemptRpcClient(input.ensureRpcClient);
  if (!attempt.client) {
    attempt = await attemptRpcClient(input.ensureRpcClient);
  }
  const client = attempt.client;
  if (!client) {
    return fallback(
      attempt.error === null
        ? 'gateway client unavailable after retry'
        : `gateway client unavailable after retry: ${describeError(attempt.error)}`,
    );
  }

  try {
    const applied = await requestConfigSet(client, raw);
    if (applied) {
      return finish(OpenClawConfigDeliveryMode.Applied, 'current config application confirmed; write skipped');
    }
    return finish(OpenClawConfigDeliveryMode.Rpc, 'config.set acked');
  } catch (error) {
    diagnoseLockFailure(error);
    if (!isBaseHashConflict(error)) {
      if (isConfigValidationRejection(error)) {
        return finish(
          OpenClawConfigDeliveryMode.Rejected,
          `config.set rejected payload: ${describeError(error)}; restart skipped`,
        );
      }
      // 2026-11-24 治本：超时/锁竞争是暂态（见 scheduleTransientRedelivery）。
      // 网关在等 openclaw.json 锁（实测 32~120s）而客户端 15s 先放弃时，正确
      // 动作是耐心重投，不是布防一次会杀在飞轮的硬重启。锁竞争形态是网关的
      // 明确拒绝（必然未应用，无需确认）；纯超时仍先按原逻辑读回确认。
      const fileLockContention = isFileLockTimeoutError(error);
      if (fileLockContention || isConfigTimeout(error)) {
        if (!fileLockContention) {
          // A timeout is ambiguous: the set may have landed after we stopped
          // waiting. Confirm against the gateway before anything else —
          // an unnecessary restart here is exactly the loop this fix prevents.
          const applied = await confirmOpenClawConfigApplied({
            readConfigFile: () => stripPluginIndexManagedKeysFromRawConfig(input.readConfigFile()),
            readSnapshot: () => client.request<OpenClawConfigSnapshot>(
              'config.get',
              {},
              { timeoutMs: CONFIG_APPLICATION_CHECK_TIMEOUT_MS },
            ),
          });
          if (applied) {
            return finish(OpenClawConfigDeliveryMode.Applied, 'current config application confirmed after timeout');
          }
        }
        if (scheduleTransientRedelivery(input, input.reason)) {
          return finish(
            OpenClawConfigDeliveryMode.Fallback,
            `config.set failed (transient lock/busy): ${describeError(error)}`
            + `; delayed redelivery in ${TRANSIENT_DELIVERY_RETRY_DELAY_MS / 1000}s`
            + ` (attempt ${Math.min(transientRetryAttempts, TRANSIENT_DELIVERY_RETRY_MAX)}/${TRANSIENT_DELIVERY_RETRY_MAX})`,
            false,
          );
        }
        // 重投预算耗尽 → 按原语义降级 fallback（布防重启，限速照常）。
      }
      return fallback(`config.set failed: ${describeError(error)}`);
    }
    // Another writer (e.g. the gateway itself) touched the file between our
    // hash read and the set. Re-read the hash once and retry.
    try {
      const applied = await requestConfigSet(client, raw);
      if (applied) {
        return finish(OpenClawConfigDeliveryMode.Applied, 'current config application confirmed; write skipped');
      }
      return finish(OpenClawConfigDeliveryMode.Rpc, 'config.set acked after hash retry');
    } catch (retryError) {
      diagnoseLockFailure(retryError);
      if (!isBaseHashConflict(retryError) && isConfigValidationRejection(retryError)) {
        return finish(
          OpenClawConfigDeliveryMode.Rejected,
          `config.set rejected payload: ${describeError(retryError)}; restart skipped`,
        );
      }
      // hash 重试腿同样吃暂态判词（2026-11-24）：锁竞争/超时 → 延迟重投。
      if (isFileLockTimeoutError(retryError) || isConfigTimeout(retryError)) {
        if (scheduleTransientRedelivery(input, `${input.reason}:hash-retry`)) {
          return finish(
            OpenClawConfigDeliveryMode.Fallback,
            `config.set retry failed (transient lock/busy): ${describeError(retryError)}`
            + `; delayed redelivery in ${TRANSIENT_DELIVERY_RETRY_DELAY_MS / 1000}s`,
            false,
          );
        }
      }
      return fallback(`config.set retry failed: ${describeError(retryError)}`);
    }
  }
}
