/**
 * Fixed-port binding for loopback services whose ports end up inside the
 * engine's openclaw.json (token proxy baseUrl, OpenAI-compat proxy baseUrl,
 * MCP bridge callbackUrl).
 *
 * Why fixed ports: those URLs make the config content change on every boot
 * when the ports are OS-assigned (`listen(0)`), and the engine hashes config
 * *content* (not mtime) for its startup migration checkpoint — so every boot
 * looked like a config change and re-ran the full preflight (~12.8s). Stable
 * ports keep openclaw.json byte-identical across restarts, letting the
 * checkpoint fast path hold. See
 * docs/development/2026-09-11-coldboot-analysis-app-config-sync.md (B1).
 */
import http from 'http';

import { APP_PROFILE } from '../appConstants';
import type { NextworkAppProfile } from '../../shared/runtimeEnvironment';

/**
 * 每个 app profile 独占一段端口。
 *
 * 2026-10-26「测试包与正式包要能同时开」（产品需求）：此前四个 profile 共用同一组
 * 基址，同机双开时后启动的那个包在这三个服务上必然撞车 —— 端口被占就降级到
 * `listen(0)`，于是 openclaw.json 里的 baseUrl 每次启动都不一样，引擎每轮都要跑
 * 完整 preflight。分段后两个包的候选链**在数值上不可能相交**，端口冲突从"靠抢占
 * 顺序"变成"结构上不发生"。
 *
 * 段长 32 远大于段内实际用掉的 9 个端口；调这里的数值等于改线上端口，别乱动。
 */
const LOOPBACK_PROFILE_SEGMENT_SPAN = 32;

/** 段序即端口序。 */
const LOOPBACK_PROFILE_SEGMENT_INDEX: Record<NextworkAppProfile, number> = {
  prod: 0,
  test: 1,
  'dev-prod': 2,
  dev: 3,
};

/** 段内布局：三个服务各 3 个候选，彼此相隔 3。 */
const LOOPBACK_SERVICE_OFFSETS = {
  openClawTokenProxy: 0,
  coworkOpenAICompatProxy: 3,
  mcpBridge: 6,
} as const;

export type LoopbackFixedPortBases = Record<keyof typeof LOOPBACK_SERVICE_OFFSETS, number>;

/** prod 段的首个基址 —— 生产上一直在用的值（token proxy 47880 / compat 47883 / bridge 47886），不要改。 */
const LOOPBACK_PROD_SEGMENT_START = 47_880;

/** Port bases for one profile; used by the module-level constant and by tests. */
export function loopbackPortBasesForProfile(profile: NextworkAppProfile): LoopbackFixedPortBases {
  const segmentStart = LOOPBACK_PROD_SEGMENT_START
    + LOOPBACK_PROFILE_SEGMENT_INDEX[profile] * LOOPBACK_PROFILE_SEGMENT_SPAN;

  return {
    openClawTokenProxy: segmentStart + LOOPBACK_SERVICE_OFFSETS.openClawTokenProxy,
    coworkOpenAICompatProxy: segmentStart + LOOPBACK_SERVICE_OFFSETS.coworkOpenAICompatProxy,
    mcpBridge: segmentStart + LOOPBACK_SERVICE_OFFSETS.mcpBridge,
  };
}

/** Port bases, three candidates each, ranges must not overlap. */
export const LOOPBACK_FIXED_PORT_BASES = loopbackPortBasesForProfile(APP_PROFILE);

const CANDIDATE_COUNT = 3;

/** The listen candidates for a base port: [base, base + 1, base + 2]. */
export function loopbackPortCandidates(basePort: number): number[] {
  return Array.from({ length: CANDIDATE_COUNT }, (_, index) => basePort + index);
}

/**
 * Which `listen` errors mean "this candidate is unusable, try the next one".
 *
 * - `EADDRINUSE` — the port is held by another process (the original and, until
 *   2026-10-26, only criterion).
 * - `EACCES` / `EPERM` — the port is **reserved by Windows**. `excludedportrange`
 *   hands whole blocks to the dynamic reservations of Hyper-V / WSL / Docker, and
 *   binding anywhere inside one comes back as WSAEACCES. Field evidence
 *   (2026-10-26, customer machine): a Hyper-V reservation had drifted onto
 *   47517-48121, covering all nine shipped candidates — token proxy
 *   (47880-47882), OpenAI-compat proxy (47883-47885), MCP bridge (47886-47888) —
 *   which surfaced as two unrelated-looking reports: the "subscribe / go buy"
 *   modal on send (the compat proxy never came up, so `resolveCurrentApiConfig`
 *   returned `hasConfig:false`) and "本地 AI 服务连接恢复失败" (the token proxy
 *   never came up). Rebooting did not help; winnat re-requests the same block.
 *
 * All three codes are the same thing semantically — this candidate won't bind —
 * so they must all fall through. The candidate chain ends with `listen(0)`, and
 * the OS never assigns a reserved port, so the chain always terminates
 * successfully. The cost is the one already accepted in this file's header: the
 * on-disk baseUrl changes, so the engine re-runs one full preflight.
 */
const FALLTHROUGH_LISTEN_ERROR_CODES: ReadonlySet<string> = new Set([
  'EADDRINUSE',
  'EACCES',
  'EPERM',
]);

/** Exported for tests; see FALLTHROUGH_LISTEN_ERROR_CODES for the reasoning. */
export function isFallthroughListenErrorCode(code: string | undefined): boolean {
  return code !== undefined && FALLTHROUGH_LISTEN_ERROR_CODES.has(code);
}

/**
 * Bind `server` on `host`, trying `candidates` in order. A candidate that
 * cannot be bound — busy (EADDRINUSE) or reserved by the OS (EACCES/EPERM, see
 * FALLTHROUGH_LISTEN_ERROR_CODES) — falls through to the next one; when every
 * candidate is unusable the server is bound on an OS-assigned port (listen(0))
 * — i.e. the pre-fix behavior, degrading to "one config rewrite this boot"
 * instead of a hard failure. Resolves with the bound port; rejects only on
 * errors that switching ports could not fix.
 */
export function listenWithLoopbackPortCandidates(
  server: http.Server,
  host: string,
  candidates: number[],
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const queue: number[] = [...candidates, 0];
    let settled = false;

    // Kept attached after settle so a post-listen server error stays handled
    // (silent here; callers attach their own logger once bound).
    const onError = (err: NodeJS.ErrnoException): void => {
      if (settled) return;
      if (isFallthroughListenErrorCode(err.code)) {
        tryNext();
        return;
      }
      settled = true;
      reject(err);
    };

    const onListening = (): void => {
      if (settled) return;
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      if (typeof port !== 'number') {
        settled = true;
        reject(new Error('Failed to read the bound loopback port'));
        return;
      }
      settled = true;
      resolve(port);
    };

    const tryNext = (): void => {
      if (settled) return;
      const port = queue.shift();
      if (port === undefined) {
        settled = true;
        reject(new Error('Exhausted loopback listen candidates'));
        return;
      }
      server.listen(port, host);
    };

    server.on('error', onError);
    server.on('listening', onListening);
    tryNext();
  });
}
